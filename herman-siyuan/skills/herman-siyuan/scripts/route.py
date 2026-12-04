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
            if not sep or key not in {"notebook", "read_connection", "writer"} or key in fields or not value:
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
    elif args.unavailable:
        if not args.explicit_cli:
            parser.error("Sisyphus unavailable. CLI fallback requires an explicit user request.")
        route = {"cli": "cli-anything-siyuan"}
    else:
        route = {"connection": fields["read_connection"]}
    print(json.dumps({"notebook": fields["notebook"], **route}))


if __name__ == "__main__":
    main()
