"""Select a configured SiYuan route without connecting to a notebook."""
import argparse
import json
from pathlib import Path
import re


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("read", "write"))
    parser.add_argument("--unavailable", action="store_true")
    parser.add_argument("--explicit-cli", action="store_true")
    parser.add_argument("--authorized", action="store_true")
    args = parser.parse_args()
    path = Path.home() / ".config" / "herman-siyuan" / "profile.md"
    fields = {}
    try:
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            if not line.strip():
                continue
            key, sep, value = line.partition(":")
            value = value.strip()
            if not sep or key not in {"notebook", "read_connection", "writer", "writer_workflow"} or key in fields or not value:
                parser.error("Invalid profile field. See the profile guide.")
            fields[key] = value
    except (OSError, UnicodeError):
        parser.error("Cannot read ~/.config/herman-siyuan/profile.md. See the profile guide.")
    if not fields.get("notebook") or not re.fullmatch(r"[\w-]+", fields.get("read_connection", ""), re.ASCII):
        parser.error("Supply notebook and a named read_connection. See the profile guide.")
    if args.operation == "write":
        if not args.authorized or not fields.get("writer"):
            parser.error("A write requires user authorization and a configured writer.")
        route = {"writer": fields["writer"]}
        writer = Path(fields["writer"])
        if "writer_workflow" in fields:
            guide = Path(fields["writer_workflow"])
            if not guide.is_absolute() or guide.suffix.lower() != ".md" or not guide.is_file():
                parser.error("writer_workflow must select an existing absolute Markdown file.")
            route["workflow"] = str(guide)
        if writer.is_absolute():
            if not writer.is_file():
                parser.error("The configured writer file is unavailable.")
            if "workflow" not in route:
                candidates = {folder / "SKILL.md" for folder in (writer.parent, writer.parent.parent)}
                guides = [guide for guide in candidates if guide.is_file()]
                if len(guides) != 1:
                    parser.error("Set writer_workflow to the writer's trusted companion guide.")
                route["workflow"] = str(guides[0])
        elif not re.fullmatch(r"[\w.-]+(?::[\w.-]+)*", fields["writer"], re.ASCII):
            parser.error("Supply a registered workflow name or an absolute writer path.")
    elif args.unavailable:
        if not args.explicit_cli:
            parser.error("Sisyphus unavailable. CLI fallback requires an explicit user request.")
        route = {"cli": "cli-anything-siyuan"}
    else:
        route = {"connection": fields["read_connection"]}
    print(json.dumps({"notebook": fields["notebook"], **route}))


if __name__ == "__main__":
    main()
