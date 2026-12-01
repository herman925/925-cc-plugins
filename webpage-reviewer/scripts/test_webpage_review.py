"""Regression checks using a disposable Git checkout and Webpage Review service."""

from contextlib import redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

import private_desktop
import webpage_review as review


class DisposableReview(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.headers.get("Authorization") != "Bearer " + self.server.token:
            self.send_error(401)
        elif self.path == "/api/session" and self.server.session_status != 200:
            self.send_error(self.server.session_status)
        elif self.path == "/api/session":
            self.respond({"project": {"id": self.server.returned_project, "name": "Fixture"},
                          "session": {"role": self.server.role}})
        else:
            self.respond({"echo": self.server.token, "threads": []})

    def do_POST(self):
        self.server.requests.append(self.path)
        if self.headers.get("Authorization") != "Bearer " + self.server.token:
            self.send_error(401)
        else:
            self.respond({"thread": {"status": "resolved"}})

    def respond(self, body):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())


class CredentialTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.git(self.root, "init", "-q")
        (self.root / ".gitignore").write_text(".secrets/\n", encoding="ascii")
        self.service = ThreadingHTTPServer(("127.0.0.1", 0), DisposableReview)
        self.service.token = "synthetic-" + secrets.token_hex(24) + '"\\'
        self.service.requests = []
        self.service.session_status = 200
        self.service.project = "fixture-project"
        self.service.returned_project = self.service.project
        self.service.role = "reviewer"
        thread = Thread(target=self.service.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.service.server_close)
        self.addCleanup(self.service.shutdown)
        endpoint = f"http://127.0.0.1:{self.service.server_port}"
        base_url = patch.object(review, "BASE_URL", endpoint)
        base_url.start()
        self.addCleanup(base_url.stop)
        self.path = review.token_path_for(self.root, self.service.project)

    def git(self, folder, *args):
        result = review.git(folder, *args)
        self.assertEqual(result.returncode, 0, result.stderr)

    def invoke(self, *arguments, checkout=None, project_root=None):
        argv = ["webpage_review.py", "--project-root", str(project_root or self.root),
                "--project-id", self.service.project]
        if checkout:
            argv += ["--checkout", str(checkout)]
        argv += arguments
        self.assertFalse(any(self.service.token in argument for argument in argv))
        output, errors = io.StringIO(), io.StringIO()
        with patch.object(sys, "argv", argv), redirect_stdout(output), redirect_stderr(errors):
            code = review.main()
        self.assert_private(output.getvalue(), errors.getvalue())
        return code, output.getvalue(), errors.getvalue()

    def assert_private(self, *streams):
        for stream in streams:
            self.assertFalse(self.service.token in stream)
            self.assertFalse(json.dumps(self.service.token)[1:-1] in stream)

    def seed(self, path=None, **fields):
        path = path or self.path
        path.parent.mkdir(exist_ok=True)
        saved = {"projectName": "Fixture", "projectId": self.service.project,
                 "token": self.service.token, "isAdmin": False} | fields
        path.write_text(json.dumps(saved), encoding="utf-8")

    def assert_saved(self, is_admin):
        stored = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(set(stored), {"projectName", "projectId", "token", "isAdmin"})
        self.assertEqual(stored["projectName"], "Fixture")
        self.assertEqual(stored["projectId"], self.service.project)
        self.assertIs(stored["isAdmin"], is_admin)
        self.assertTrue(stored["token"] == self.service.token)
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.git(self.root, "check-ignore", "-q", "--", str(self.path))
        if os.name == "nt":
            acl = subprocess.run(["icacls", str(self.path)], check=True, capture_output=True).stdout
            self.assertNotIn(b"(I)", acl)
            self.assertEqual(acl.count(b":(F)"), 1)
        else:
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

    def test_scoped_file_reused_before_prompt_and_reads_are_redacted(self):
        self.seed(review.token_path_for(self.root), token="unused-generic")
        self.seed()
        with patch.object(private_desktop, "prompt_token") as form:
            self.assertEqual(self.invoke("setup"), (0, "The saved Webpage Review token is already verified.\n", ""))
            code, output, _ = self.invoke("threads")
        form.assert_not_called()
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output)["echo"], "[redacted]")
        self.assertEqual(self.service.requests, ["/api/session", "/api/session", "/api/threads?scope=all"])

    def test_explicit_same_project_worktree_is_reused(self):
        self.git(self.root, "add", ".gitignore")
        self.git(self.root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
                 "commit", "-qm", "Fixture")
        checkout = self.root / "linked"
        self.git(self.root, "worktree", "add", "-qb", "linked", str(checkout))
        self.seed(review.token_path_for(checkout, self.service.project))
        self.seed(review.token_path_for(self.root), projectId="another-project")
        with patch.object(private_desktop, "prompt_token") as form:
            code, _, errors = self.invoke("setup", checkout=checkout)
        self.assertEqual(code, 0)
        self.assertIn("belongs to a different project", errors)
        form.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_unrelated_checkout_and_unavailable_project_fail_before_prompt(self):
        unrelated = self.root / "unrelated"
        unrelated.mkdir()
        self.git(unrelated, "init", "-q")
        with patch.object(private_desktop, "prompt_token") as form:
            self.assertIn("same Git repository", self.invoke("setup", checkout=unrelated)[2])
            self.assertIn("unavailable on this host", self.invoke("setup", project_root=self.root / "absent")[2])
        form.assert_not_called()

    def test_missing_status_and_cancel_do_not_save_or_request_api(self):
        self.assertIn("no saved token file", self.invoke("session")[2])
        with patch.object(private_desktop, "prompt_token", return_value=None) as form:
            self.assertEqual(self.invoke("setup"), (2, "Webpage Review token setup cancelled.\n", ""))
        form.assert_called_once_with(self.service.project, self.path, False, False)
        self.assertFalse(self.path.parent.exists())
        self.assertFalse(self.service.requests)

    def test_missing_ignored_directory_and_wrong_desktop_fail_closed(self):
        (self.root / ".gitignore").write_text(f".secrets/{self.path.name}\n", encoding="ascii")
        with patch.object(private_desktop, "prompt_token") as form:
            self.assertIn("directory to be Git-ignored", self.invoke("setup")[2])
        form.assert_not_called()
        (self.root / ".gitignore").write_text(".secrets/\n", encoding="ascii")
        with patch.object(private_desktop, "verify_local_desktop", side_effect=private_desktop.DesktopError(
                "the executing workspace has no verified interactive local Orca desktop")):
            self.assertIn("no verified interactive local Orca desktop", self.invoke("setup")[2])
        self.assertFalse(self.path.parent.exists())

    def test_new_token_is_verified_and_saved_with_exact_role(self):
        self.service.role = "admin"
        with patch.object(private_desktop, "prompt_token", return_value=self.service.token) as form:
            self.assertEqual(self.invoke("setup", "--require-admin"), (0, "Webpage Review token saved.\n", ""))
        form.assert_called_once_with(self.service.project, self.path, False, True)
        self.assert_saved(True)
        self.assertEqual(self.invoke("resolve", "thread-fixture")[0], 0)
        self.assertEqual(self.service.requests,
                         ["/api/session", "/api/session", "/api/threads/thread-fixture/resolve"])

    def test_wrong_project_or_role_is_never_saved(self):
        with patch.object(private_desktop, "prompt_token", return_value=self.service.token):
            self.assertIn("admin access is required", self.invoke("setup", "--require-admin")[2])
            self.seed(projectId="other-project")
            self.assertIn("belongs to a different project", self.invoke("setup")[2])
            self.path.unlink()
            self.service.returned_project = "other-project"
            self.assertIn("did not verify the token for the selected project", self.invoke("setup")[2])
        self.assertFalse(self.path.exists())

    def test_revoked_or_malformed_file_requires_explicit_replacement(self):
        self.seed()
        self.service.session_status = 410
        with patch.object(private_desktop, "prompt_token") as form:
            self.assertIn("expired or revoked", self.invoke("setup")[2])
            self.path.write_text("malformed", encoding="ascii")
            self.assertIn("could not be read as JSON", self.invoke("setup")[2])
        form.assert_not_called()
        self.assertEqual(self.path.read_text(encoding="ascii"), "malformed")
        self.service.session_status = 200
        with patch.object(private_desktop, "prompt_token", return_value=self.service.token) as form:
            self.assertEqual(self.invoke("setup", "--replace")[0], 0)
        form.assert_called_once_with(self.service.project, self.path, True, False)
        self.assert_saved(False)

    def test_file_created_after_prompt_is_preserved(self):
        def another_setup(*_):
            self.seed(token="another-saved-token")
            return self.service.token

        with patch.object(private_desktop, "prompt_token", side_effect=another_setup):
            self.assertIn("a saved token appeared", self.invoke("setup")[2])
        self.assertTrue(json.loads(self.path.read_text(encoding="utf-8"))["token"] == "another-saved-token")

    @unittest.skipUnless(os.environ.get("WEBPAGE_REVIEW_DESKTOP_TEST"), "requires active Windows Orca desktop")
    def test_real_desktop_dialog_save_cancel_and_persisted_history(self):
        from tkinter import simpledialog

        class MaskedDialog(simpledialog._QueryString):
            def body(dialog, master):
                entry = super().body(master)
                dialog.after(150, finish, dialog, entry)
                return entry

        def finish(dialog, entry):
            self.assertEqual(str(entry.cget("show")), "*")
            self.assertTrue(dialog.winfo_viewable())
            if cancel:
                dialog.cancel()
            else:
                entry.insert(0, self.service.token)
                dialog.ok()

        with patch.object(simpledialog, "_QueryString", MaskedDialog):
            cancel = True
            self.assertEqual(self.invoke("setup")[0], 2)
            self.assertFalse(self.path.exists())
            cancel = False
            self.assertEqual(self.invoke("setup")[0], 0)
        self.assert_saved(False)
        session_id = os.environ["ORCA_AGENT_SESSION_ID"]
        history = [("agent", "read", session_id)]
        if item := os.environ.get("WEBPAGE_REVIEW_TEST_ITEM"):
            history.append(("bot", "item", "show", item))
        for command in history:
            record = private_desktop.orca_local(*command)
            self.assertTrue(record.get("ok"))
            self.assert_private(json.dumps(record))


if __name__ == "__main__":
    unittest.main()
