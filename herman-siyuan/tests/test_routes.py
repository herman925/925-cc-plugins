import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "skills/herman-siyuan/scripts/route.py"


class TestProfile(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.profile = Path(temp.name) / ".config/herman-siyuan/profile.md"
        self.profile.parent.mkdir(parents=True)
        self.env = {**os.environ, "HOME": temp.name, "USERPROFILE": temp.name}

    def route(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], env=self.env,
                              capture_output=True, text=True, check=False)

    def test_missing_configuration(self):
        self.assertNotEqual(self.route("read").returncode, 0)
        self.profile.write_text("notebook: Sample Garden\n")
        self.assertNotEqual(self.route("read").returncode, 0)

    def test_read_and_explicit_fallback(self):
        self.profile.write_text("notebook: Sample Garden\nread_connection: garden-reader\n")
        self.assertEqual(json.loads(self.route("read").stdout),
                         {"notebook": "Sample Garden", "connection": "garden-reader"})
        self.assertNotEqual(self.route("read", "--unavailable").returncode, 0)
        result = self.route("read", "--unavailable", "--explicit-cli")
        self.assertEqual(json.loads(result.stdout)["cli"], "cli-anything-siyuan")

    def test_writer_handoff(self):
        profile = "notebook: Sample Garden\nread_connection: garden-reader\n"
        self.profile.write_text(profile)
        self.assertNotEqual(self.route("write", "--authorized").returncode, 0)
        self.profile.write_text(profile + "writer: garden-editor\n")
        self.assertNotEqual(self.route("write").returncode, 0)
        result = self.route("write", "--authorized")
        self.assertEqual(json.loads(result.stdout),
                         {"notebook": "Sample Garden", "writer": "garden-editor"})


if __name__ == "__main__":
    unittest.main()
