#!/usr/bin/env python3
"""Call the Webpage Review project-token API with Python's standard library."""

import argparse
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


BASE_URL = "https://public-tools.hjc925.cloud/webpage-review"
ADMIN_ACTIONS = {"resolve", "reopen", "delete"}


class ReviewError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        raise argparse.ArgumentTypeError("expected an API ID of up to 64 characters")
    return value


def git(folder, *args):
    return subprocess.run(
        ["git", "-C", str(folder), *args],
        capture_output=True, text=True, encoding="utf-8", check=False,
    )


def load_token(args):
    folder = (args.project_root or Path.cwd()).resolve()
    try:
        checkout = git(folder, "rev-parse", "--show-toplevel")
        git_root = Path(checkout.stdout.rstrip()).resolve() if checkout.returncode == 0 else None
    except FileNotFoundError:
        git_root = None
    if git_root is None and any((path / ".git").exists() for path in (folder, *folder.parents)):
        raise ReviewError("could not verify the Git worktree for the token file")

    root = folder if args.project_root else git_root or folder
    secrets = root / ".secrets"
    token_path = secrets / "webpage-review-token.json"
    if args.project_id:
        named_token = secrets / f"webpage-review-token.{args.project_id}.json"
        if named_token.exists() or named_token.is_symlink():
            token_path = named_token
    if token_path.resolve() != token_path:
        raise ReviewError("the token path must stay in the project's own .secrets directory")
    if not token_path.is_file():
        raise ReviewError(f"project token file is missing: {token_path}")
    if git_root:
        relative = token_path.relative_to(git_root).as_posix()
        tracked = git(git_root, "ls-files", "--error-unmatch", "--", ":(literal)" + relative)
        ignored = git(git_root, "check-ignore", "-q", "--", relative)
        if tracked.returncode != 1 or ignored.returncode != 0:
            raise ReviewError("the project token file must be untracked and Git-ignored")

    fields = json.loads(token_path.read_text(encoding="utf-8-sig"))
    if not isinstance(fields, dict):
        raise ReviewError("the project token file must contain a JSON object")
    token = fields.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token):
        raise ReviewError("the project token file must contain a valid token string")
    project_id = identifier(fields.get("projectId"))
    if args.project_id and args.project_id != project_id:
        raise ReviewError("the credential file belongs to a different project")
    return fields


class ReviewAPI:
    def __init__(self, token):
        self.token = token
        self.opener = build_opener(NoRedirect())

    def request(self, method, route, expected=200, body=None, binary=False):
        headers = {"Authorization": f"Bearer {self.token}"}
        if isinstance(body, dict):
            body = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif body is not None:
            headers["Content-Type"] = "application/octet-stream"
        request = Request(BASE_URL + route, data=body, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=30) as response:
                if response.status != expected:
                    raise ReviewError(f"unexpected HTTP {response.status} from Webpage Review")
                content = response.read()
        except HTTPError as error:
            error.close()
            raise ReviewError(f"Webpage Review returned HTTP {error.code}") from None
        except (URLError, HTTPException, OSError):
            raise ReviewError("the request did not complete; check the target before retrying a write") from None
        if binary:
            return content
        return json.loads(content)


def read_session(api, fields):
    response = api.request("GET", "/api/session")
    project = response.get("project") or {}
    role = (response.get("session") or {}).get("role")
    if project.get("id") != fields["projectId"] or role not in {"reviewer", "admin"}:
        raise ReviewError("the API could not verify the token's project and role")
    if fields.get("isAdmin") is not (role == "admin"):
        print(f"Note: saved isAdmin differs from the verified {role} role.", file=sys.stderr)
    return {key: response[key] for key in ("project", "sites", "uploads", "algoVersion", "algoVersions")
            if key in response} | {"role": role}


def write_output(path, content):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(content)
    except OSError:
        path.unlink()
        raise


def anchor_payload(path):
    anchor = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(anchor, dict) or not isinstance(anchor.get("signals"), dict) or type(anchor.get("algoVersion")) is not int:
        raise ReviewError("the anchor file must contain signals and an integer algoVersion")
    return {"signals": anchor["signals"], "algoVersion": anchor["algoVersion"]}


def comment_payload(args, token):
    if args.body_file is None:
        return {"fileCount": args.file_count}
    body = args.body_file.read_text(encoding="utf-8-sig")
    if token in body:
        raise ReviewError("the comment text contains the project credential")
    return {"body": body}


def execute(args, api, session):
    action = args.action
    if action in ADMIN_ACTIONS and session["role"] != "admin":
        raise ReviewError(f"{action} requires a verified admin token")
    if action == "session":
        return session
    if action == "threads":
        params = {"url": args.url} if args.url else {"scope": "all"}
        return api.request("GET", "/api/threads?" + urlencode(params))
    if action == "download":
        payload = api.request("GET", f"/api/uploads/{args.upload_id}", binary=True)
        write_output(args.output, payload)
        return {"uploadId": args.upload_id, "bytes": len(payload)}
    if action == "attach":
        name = args.file.name
        limit = (session.get("uploads") or {}).get("maxFileBytes")
        if isinstance(limit, int) and args.file.stat().st_size > limit:
            raise ReviewError("the attachment exceeds the project's file size limit")
        payload = args.file.read_bytes()
        if api.token.encode("ascii") in payload:
            raise ReviewError("the attachment contains the project credential")
        route = f"/api/comments/{args.comment_id}/uploads?" + urlencode({"name": name})
        return api.request("POST", route, 201, payload)
    if action in {"create", "reply"}:
        body = comment_payload(args, api.token)
        if action == "create":
            body.update(url=args.url, anchorType="element" if args.anchor_file else "page")
            if args.anchor_file:
                body.update(anchor_payload(args.anchor_file))
            return api.request("POST", "/api/threads", 201, body)
        return api.request("POST", f"/api/threads/{args.thread_id}/comments", 201, body)

    thread = f"/api/threads/{args.thread_id}"
    if action == "delete":
        return api.request("DELETE", thread)
    if action == "repin":
        return api.request("POST", thread + "/repin", body=anchor_payload(args.anchor_file))
    return api.request("POST", f"{thread}/{action}")


def positive_count(value):
    count = int(value)
    if count < 1:
        raise argparse.ArgumentTypeError("expected a positive file count")
    return count


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-root", type=Path, help="folder containing the project's .secrets directory")
    parser.add_argument("--project-id", type=identifier, help="expected API project ID and optional token filename suffix")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("session", help="verify the token's project and role")
    threads = actions.add_parser("threads", help="list project threads or only those for one page")
    threads.add_argument("--url")
    download = actions.add_parser("download", help="download an attachment to a new file")
    download.add_argument("upload_id", type=identifier)
    download.add_argument("output", type=Path)
    attach = actions.add_parser("attach", help="attach one local file to a comment")
    attach.add_argument("comment_id", type=identifier)
    attach.add_argument("file", type=Path)
    for action, hint in (("create", "create a review thread"), ("reply", "post a reply to a thread")):
        command = actions.add_parser(action, help=hint)
        if action == "create":
            command.add_argument("url")
            command.add_argument("--anchor-file", type=Path)
        else:
            command.add_argument("thread_id", type=identifier)
        body = command.add_mutually_exclusive_group(required=True)
        body.add_argument("--body-file", type=Path)
        body.add_argument("--file-count", type=positive_count, help="create a comment for a planned attachment upload")
    for action in ("repin", "resolve", "reopen", "delete"):
        command = actions.add_parser(action, help=f"{action} an existing thread")
        command.add_argument("thread_id", type=identifier)
        if action == "repin":
            command.add_argument("anchor_file", type=Path)
    return parser.parse_args()


def public_result(value):
    if isinstance(value, dict):
        return {key: public_result(field) for key, field in value.items()
                if key.lower() not in {"token", "authorization", "boxpath"}}
    if isinstance(value, list):
        return [public_result(item) for item in value]
    return value


def main():
    args = parse_args()
    try:
        fields = load_token(args)
        api = ReviewAPI(fields["token"])
        result = execute(args, api, read_session(api, fields))
        print(json.dumps(public_result(result), indent=2).replace(fields["token"], "[redacted]"))
    except (ReviewError, argparse.ArgumentTypeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    except (ValueError, AttributeError, KeyError, OSError) as error:
        print(f"Error: unable to read or write a file or decode the API result ({type(error).__name__}).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
