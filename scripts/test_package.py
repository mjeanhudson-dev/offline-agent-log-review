"""Release checks in a disposable folder. Run with python3 scripts/test_package.py."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


class PackagingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)
        self.repo = self.out / "test-tree"
        self.repo.mkdir()
        root = Path(__file__).resolve().parents[1]
        for name in ("README.md", "FINDINGS.md", "example.jsonl", "scripts/package.py",
                     "compare.html", "nomedia-check.html", "nomedia-compare.html",
                     "nomedia-mobile.html", "private-log-review.html", "private-folder-review.html"):
            target = self.repo / name
            target.parent.mkdir(exist_ok=True)
            shutil.copyfile(root / name, target)
        (self.repo / "index.html").write_bytes(b"<!doctype html><p>\x60\x60\x60\x60</p>")
        (self.repo / "src").mkdir()
        (self.repo / "src/app.js").write_bytes(b"// synthetic fixture\n")
        (self.repo / "src/private.js").write_bytes(b"exclude-me")
        (self.repo / "private.jsonl").write_bytes(b"exclude-me")
        self.zip_path = self.out / "offline-agent-log-review.zip"

    def generate(self, *args):
        return subprocess.run([sys.executable, "-I", "-B", str(self.repo / "scripts/package.py"), *args],
                              cwd=self.out, check=True, capture_output=True)

    def test_release(self):
        self.generate()
        self.assertFalse(self.zip_path.exists())
        self.generate("--output-dir", ".")
        first = self.zip_path.read_bytes()
        (self.repo / "index.html").touch()
        self.generate("--output-dir", ".")
        self.assertEqual(first, self.zip_path.read_bytes())
        with ZipFile(self.zip_path) as z:
            self.assertIn("src/app.js", z.namelist())
            self.assertNotIn("src/private.js", z.namelist())
            self.assertNotIn("private.jsonl", z.namelist())
            manifest = {line.split("  ")[1]: line.split("  ")[0]
                        for line in z.read("SHA256SUMS").decode().splitlines()}
            self.assertEqual(set(manifest), set(z.namelist()) - {"SHA256SUMS"})
            for name, digest in manifest.items():
                self.assertEqual(digest, hashlib.sha256(z.read(name)).hexdigest())
                self.assertEqual(z.read(name), (self.repo / name).read_bytes())
                if name.endswith(".html"):
                    self.assertIn(z.read(name), z.read("AI-HANDOFF.md"))
            records = json.loads(z.read("knowledge.json"))["records"]
            self.assertEqual([x["id"] for x in records[:6]], [f"K{i:02d}" for i in range(1, 7)])
            self.assertEqual(records[6]["id"], "F01")

    def test_reject_linked_input(self):
        try:
            (self.repo / "src/engine.js").symlink_to(self.repo / "src/private.js")
        except (NotImplementedError, OSError):
            self.skipTest("Symlinks unavailable")
        with self.assertRaises(subprocess.CalledProcessError):
            self.generate("--output-dir", ".")
        self.assertFalse(self.zip_path.exists())

    def test_missing_entry_page(self):
        (self.repo / "index.html").unlink()
        with self.assertRaises(subprocess.CalledProcessError):
            self.generate("--output-dir", ".")
        self.assertFalse(self.zip_path.exists())
        self.assertFalse((self.repo / "SHA256SUMS").exists())


if __name__ == "__main__":
    unittest.main()
