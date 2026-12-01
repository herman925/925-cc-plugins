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
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


BASE_URL = "https://public-tools.hjc925.cloud/webpage-review"
ADMIN_ACTIONS = {"resolve", "reopen", "delete"}
SETUP_NEEDS_TOKEN = 3
MAX_TOKEN_LENGTH = 4096


class ReviewError(Exception):
    pass


class MissingToken(ReviewError):
    pass


class ReviewHTTPError(ReviewError):
    def __init__(self, status):
        super().__init__(f"Webpage Review returned HTTP {status}")
        self.status = status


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


def checkout_root(folder):
    if not folder.is_dir():
        raise ReviewError("the selected project folder is unavailable on this host")
    try:
        checkout = git(folder, "rev-parse", "--show-toplevel")
        git_root = Path(checkout.stdout.rstrip()).resolve() if checkout.returncode == 0 else None
    except FileNotFoundError:
        git_root = None
    if git_root is None and any((path / ".git").exists() for path in (folder, *folder.parents)):
        raise ReviewError("could not verify the Git worktree for the token file")
    return git_root


def same_repository(first, second):
    if first is None or second is None:
        return False
    for command in (("rev-parse", "--path-format=absolute", "--git-common-dir"),
                    ("remote", "get-url", "origin")):
        left = git(first, *command)
        right = git(second, *command)
        if left.returncode == right.returncode == 0 and left.stdout and left.stdout == right.stdout:
            return True
    return False


def project_locations(args):
    folder = (args.project_root or Path.cwd()).resolve()
    git_root = checkout_root(folder)
    root = folder if args.project_root else git_root or folder
    locations = [(root, git_root)]
    if args.checkout:
        if not args.project_id:
            raise ReviewError("--checkout requires the selected --project-id")
        checkout = args.checkout.resolve()
        other_git_root = checkout_root(checkout)
        if not same_repository(git_root, other_git_root):
            raise ReviewError("the explicit checkout could not be verified as the same Git repository")
        if checkout != root:
            locations.append((checkout, other_git_root))
    return locations


def token_path_for(root, project_id=None):
    suffix = f".{project_id}" if project_id else ""
    return root / ".secrets" / f"webpage-review-token{suffix}.json"


def check_token_path(token_path, git_root):
    if token_path.parent.resolve() != token_path.parent or token_path.resolve() != token_path:
        raise ReviewError("the token path must stay in the project's own .secrets directory")
    if git_root:
        relative = token_path.relative_to(git_root).as_posix()
        tracked = git(git_root, "ls-files", "--error-unmatch", "--", ":(literal)" + relative)
        ignored = git(git_root, "check-ignore", "-q", "--", relative)
        if tracked.returncode != 1 or ignored.returncode != 0:
            raise ReviewError("the project token file must be untracked and Git-ignored")


def check_setup_path(path, git_root):
    check_token_path(path, git_root)
    directory = path.parent.relative_to(git_root).as_posix() + "/"
    if git(git_root, "check-ignore", "-q", "--", directory).returncode != 0:
        raise ReviewError("token setup requires the project's .secrets directory to be Git-ignored")


def find_token(locations, project_id):
    for root, git_root in locations:
        paths = [token_path_for(root)]
        if project_id:
            paths.insert(0, token_path_for(root, project_id))
        for path in paths:
            try:
                status = path.lstat()
            except FileNotFoundError:
                continue
            check_token_path(path, git_root)
            return path, status
    raise MissingToken("no saved token file was found in the selected project locations")


def valid_token(token):
    return isinstance(token, str) and re.fullmatch(r"[!-~]+", token) is not None


def load_token(token_path, project_id):
    if not token_path.is_file():
        raise ReviewError("the selected token path is not a regular file")
    try:
        fields = json.loads(token_path.read_text(encoding="utf-8-sig"))
    except (ValueError, OSError):
        raise ReviewError("the saved token file could not be read as JSON") from None
    if not isinstance(fields, dict):
        raise ReviewError("the project token file must contain a JSON object")
    if not valid_token(fields.get("token")):
        raise ReviewError("the project token file must contain a valid token string")
    try:
        saved_id = identifier(fields.get("projectId"))
    except argparse.ArgumentTypeError:
        raise ReviewError("the saved token file has an invalid projectId") from None
    if project_id and project_id != saved_id:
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
            raise ReviewHTTPError(error.code) from None
        except (URLError, HTTPException, OSError):
            raise ReviewError("the request did not complete; check the target before retrying a write") from None
        if binary:
            return content
        try:
            return json.loads(content)
        except ValueError:
            raise ReviewError("Webpage Review returned an invalid JSON response") from None


def verify_session(api, project_id):
    try:
        response = api.request("GET", "/api/session")
    except ReviewHTTPError as error:
        reason = {
            401: "the token is unknown to Webpage Review (HTTP 401)",
            403: "the token was refused by Webpage Review (HTTP 403)",
            410: "the token is expired or revoked (HTTP 410)",
        }.get(error.status)
        if reason:
            raise ReviewError(reason) from None
        raise
    if not isinstance(response, dict):
        raise ReviewError("Webpage Review returned an invalid session")
    project = response.get("project")
    session = response.get("session")
    if not isinstance(project, dict) or project.get("id") != project_id:
        raise ReviewError("Webpage Review did not verify the token for the selected project")
    role = session.get("role") if isinstance(session, dict) else None
    if role not in ("reviewer", "admin"):
        raise ReviewError("Webpage Review did not verify a reviewer or admin role")
    return response, role


def verified_credential(locations, project_id, require_admin):
    problems = []
    for location in locations:
        try:
            path, _ = find_token([location], project_id)
            fields = load_token(path, project_id)
            api = ReviewAPI(fields["token"])
            response, role = verify_session(api, fields["projectId"])
            if require_admin and role != "admin":
                raise ReviewError("the saved token has reviewer access; admin access is required")
        except MissingToken:
            continue
        except ReviewError as error:
            problems.append(error)
        else:
            for problem in problems:
                print(f"Note: {problem}. The earlier saved file was kept.", file=sys.stderr)
            return api, fields, response, role
    if problems:
        raise problems[0]
    raise MissingToken("no saved token file was found in the selected project locations")


def session_result(response, role, fields):
    if fields.get("isAdmin") is not (role == "admin"):
        print(f"Note: saved isAdmin differs from the verified {role} role.", file=sys.stderr)
    return {key: response[key] for key in ("project", "sites", "uploads", "algoVersion", "algoVersions")
            if key in response} | {"role": role}


def file_version(status):
    return (status.st_dev, status.st_ino, status.st_size, status.st_mtime_ns, status.st_ctime_ns)


def save_token(path, fields, previous):
    path.parent.mkdir(mode=0o700, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".webpage-review-", dir=path.parent)
    temporary = Path(temporary)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            if os.name == "nt":
                from token_permissions import restrict_windows_file

                restrict_windows_file(temporary)
            json.dump(fields, output, indent=2)
            output.write("\n")
        if previous is None:
            try:
                os.link(temporary, path)
            except FileExistsError:
                raise ReviewError("a saved token appeared during setup; it was kept") from None
        else:
            try:
                current = file_version(path.lstat())
            except FileNotFoundError:
                current = None
            if current != file_version(previous):
                raise ReviewError("the saved token changed during setup; retry explicitly") from None
            os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def read_setup_token():
    if sys.stdin.isatty():
        raise ReviewError("token setup requires piped input from the agent")
    token = sys.stdin.read(MAX_TOKEN_LENGTH + 3).removesuffix("\n").removesuffix("\r")
    if len(token) > MAX_TOKEN_LENGTH or not valid_token(token):
        raise ReviewError("provide one valid Webpage Review token on standard input")
    return token


def setup_token(args, locations):
    previous = None
    if args.replace:
        try:
            path, previous = find_token(locations, args.project_id)
        except MissingToken:
            raise ReviewError("no saved token exists to replace") from None
        if not path.is_file():
            raise ReviewError("the selected token path is not a regular file")
    else:
        try:
            verified_credential(locations, args.project_id, args.require_admin)
        except MissingToken:
            path = token_path_for(locations[0][0], args.project_id)
        except ReviewError as error:
            raise ReviewError(f"{error}. The saved file was kept.") from None
        else:
            print("The saved Webpage Review token is already verified.")
            return 0

    if not args.project_id:
        raise ReviewError("token setup requires the selected --project-id")
    git_root = next(git_root for root, git_root in locations if root == path.parent.parent)
    if git_root is None:
        raise ReviewError("token setup requires a verified Git checkout on the executing host")
    check_setup_path(path, git_root)
    if args.check:
        if previous is None:
            print("No saved Webpage Review token was found.")
        else:
            print("The selected Webpage Review token file is ready to replace.")
        return SETUP_NEEDS_TOKEN

    token = read_setup_token()
    response, role = verify_session(ReviewAPI(token), args.project_id)
    if args.require_admin and role != "admin":
        raise ReviewError("the supplied token has reviewer access; admin access is required")
    name = response["project"].get("name")
    if not isinstance(name, str) or not name or token in name:
        raise ReviewError("Webpage Review returned an invalid project name")
    check_setup_path(path, git_root)
    if previous is None:
        try:
            find_token(locations, args.project_id)
        except MissingToken:
            pass
        else:
            raise ReviewError("a saved token appeared during setup; it was kept")
    save_token(path, {"projectName": name, "projectId": args.project_id, "token": token,
                      "isAdmin": role == "admin"}, previous)
    print("Webpage Review token saved.")
    return 0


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
    parser.add_argument("--checkout", type=Path, help="explicit same-repository checkout to check after the project root")
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("session", help="verify the token's project and role")
    setup = actions.add_parser("setup", help="verify and save a project token from standard input")
    setup.add_argument("--check", action="store_true", help="check reuse and setup eligibility without reading input")
    setup.add_argument("--replace", action="store_true", help="replace the selected saved token explicitly")
    setup.add_argument("--require-admin", action="store_true", help="require a verified admin token during setup")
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


def public_result(value, token):
    if isinstance(value, dict):
        return {key.replace(token, "[redacted]"): public_result(field, token) for key, field in value.items()
                if key.lower() not in {"token", "authorization", "boxpath"}}
    if isinstance(value, list):
        return [public_result(item, token) for item in value]
    if isinstance(value, str):
        return value.replace(token, "[redacted]")
    return value


def main():
    args = parse_args()
    try:
        locations = project_locations(args)
        if args.action == "setup":
            return setup_token(args, locations)
        api, fields, response, role = verified_credential(locations, args.project_id, args.action in ADMIN_ACTIONS)
        result = execute(args, api, session_result(response, role, fields))
        print(json.dumps(public_result(result, fields["token"]), indent=2))
    except (ReviewError, argparse.ArgumentTypeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    except (ValueError, AttributeError, KeyError, OSError) as error:
        print(f"Error: unable to read or write a file or decode the API result ({type(error).__name__}).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
