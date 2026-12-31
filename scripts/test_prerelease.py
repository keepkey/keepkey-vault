"""scripts/prerelease.sh against a fake gh: it publishes only a complete draft of the tagged commit."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("prerelease.sh")
FILES = """KeepKey-Vault-9.9.9-arm64.dmg KeepKey-Vault-9.9.9-x86_64.dmg KeepKey-Vault-9.9.9-win-x64-setup.exe
KeepKey-Vault-x86_64.AppImage keepkey-vault_9.9.9_amd64.deb linux-x64-keepkey-vault-Setup.tar.gz
stable-linux-x64-keepkey-vault.tar.zst stable-linux-x64-update.json stable-linux-x64-update-v2.json
stable-macos-arm64-keepkey-vault.app.tar.zst stable-macos-arm64-update.json stable-macos-arm64-update-v2.json
stable-macos-x64-keepkey-vault.app.tar.zst stable-macos-x64-update.json stable-macos-x64-update-v2.json""".split()
GH = """#!/bin/sh
case "$*" in
  *PATCH*) echo "$*" >> published ;;
  *per_page*) echo "$DRAFT" ;;
  *releases/7*) cat assets ;;
  *) exit 2 ;;
esac
"""


class Prerelease(unittest.TestCase):
    def run_it(self, files=FILES, draft="7 true COMMIT", sums="exit 0"):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "scripts").mkdir()
            shutil.copy(SCRIPT, root / "scripts")
            for name, text in (("scripts/release-sums.sh", "#!/bin/sh\n" + sums), ("gh", GH), ("git", "#!/bin/sh\necho COMMIT")):
                (root / name).write_text(text)
                (root / name).chmod(0o755)
            notes = root / "docs/release-notes/vault-9.9.9-draft.md"
            notes.parent.mkdir(parents=True)
            notes.write_text("notes")
            (root / "assets").write_text("\n".join(files))
            r = subprocess.run(["scripts/prerelease.sh", "9.9.9"], cwd=root, capture_output=True, text=True,
                               env={"PATH": f"{root}:{os.environ['PATH']}", "DRAFT": draft})
            published = root / "published"
            return r.returncode, r.stderr, published.read_text() if published.exists() else ""

    def test_publishes_a_complete_draft_as_a_prerelease_only(self):
        code, error, published = self.run_it()
        self.assertEqual(code, 0, error)
        for part in ("releases/7", "draft=false", "prerelease=true", "make_latest=false"):
            self.assertIn(part, published)

    def test_stops_without_publishing(self):
        for name in FILES:
            code, error, published = self.run_it([f for f in FILES if f != name])
            self.assertTrue(code and name in error and not published, name)
        for case in ({"draft": "7 false COMMIT"}, {"draft": "7 true OTHER"}, {"draft": ""},
                     {"draft": "7 true COMMIT\n8 true COMMIT"}, {"sums": "exit 1"}):
            code, _, published = self.run_it(**case)
            self.assertTrue(code and not published, case)


if __name__ == "__main__":
    unittest.main()
