"""Offline regression tests for the Intel signing input and Linux-only draft."""
from contextlib import redirect_stdout
from hashlib import sha256
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from textwrap import dedent
import unittest
from unittest.mock import patch
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("intel", HERE / "stage_macos_intel.py")
intel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(intel)
COMMIT = "a" * 40
REPO = "example/vault"
NAME = f"keepkey-vault-macos-x64-{COMMIT}"


class IntelInput(unittest.TestCase):
    def setUp(self):
        self.draft = dict(tagName="v9.9.9", isDraft=True, targetCommitish=COMMIT)
        self.build = dict(id=12, head_sha=COMMIT, path=".github/workflows/build.yml",
                        head_branch="release/9.9.9", head_repository={"full_name": REPO},
                        event="push", conclusion="success")
        self.job = dict(name=intel.SMOKE, head_sha=COMMIT, conclusion="success")
        self.artifact = dict(id=34, name=NAME, expired=False, workflow_run={"id": 12, "head_sha": COMMIT},
                             digest="sha256:" + "1" * 64)
        self.builds = [self.build]
        self.artifacts = [self.artifact]

    def lookup(self):
        def gh(args):
            self.assertEqual(args[0], "gh")
            if args[1:4] == ["release", "view", "v9.9.9"]:
                return json.dumps(self.draft)
            self.assertEqual(args[1], "api")
            return json.dumps({
                f"repos/{REPO}/actions/runs?head_sha={COMMIT}&status=success&per_page=100": {"workflow_runs": self.builds},
                f"repos/{REPO}/actions/runs/12/jobs?per_page=100": {"jobs": [self.job]},
                f"repos/{REPO}/actions/runs/12/artifacts?name={NAME}": {"artifacts": self.artifacts},
            }[args[2]])

        with patch.object(subprocess, "check_output", gh):
            return intel.signing_input(REPO, "9.9.9", COMMIT)

    def test_only_native_smoke_build_on_the_draft_commit(self):
        self.builds.append({**self.build, "path": ".github/workflows/test.yml"})
        self.assertEqual(self.lookup(), self.artifact)
        for record, key, wrong in [
            (self.draft, "isDraft", False), (self.draft, "targetCommitish", "other"),
            (self.build, "event", "pull_request"), (self.build, "head_branch", "master"),
            (self.build, "head_sha", "other"), (self.build, "head_repository", {"full_name": "fork/vault"}),
            (self.job, "conclusion", "skipped"), (self.job, "head_sha", "other"),
            (self.artifact, "expired", True), (self.artifact, "workflow_run", {"id": 13, "head_sha": COMMIT}),
            (self.artifact, "digest", None), (self.artifact, "name", "other"),
        ]:
            with self.subTest(key=key, wrong=wrong), patch.dict(record, {key: wrong}):
                with self.assertRaises(ValueError):
                    self.lookup()

    def test_ambiguous_build_or_artifact(self):
        self.builds.append(self.build)
        with self.assertRaises(ValueError):
            self.lookup()
        self.builds.pop()
        self.artifacts.append(self.artifact)
        with self.assertRaises(ValueError):
            self.lookup()

    def test_verify_zip_and_archive_before_replacing_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            archive = output / intel.ARCHIVE
            archive.write_bytes(b"old")
            payload = b"tested on Intel"
            sums = f"{sha256(payload).hexdigest()}  {intel.ARCHIVE}\n"
            for problem in ["zip", "archive", "extra file", None]:
                data = io.BytesIO()
                with ZipFile(data, "w") as bundle:
                    bundle.writestr(intel.ARCHIVE, b"wrong" if problem == "archive" else payload)
                    bundle.writestr(intel.SUMS, sums)
                    if problem == "extra file":
                        bundle.writestr("../outside", b"unexpected")
                self.artifact["digest"] = "sha256:" + sha256(data.getvalue()).hexdigest()

                def fetch(args, check, stdout):
                    self.assertTrue(check)
                    self.assertEqual(args, ["gh", "api", f"repos/{REPO}/actions/artifacts/34/zip"])
                    stdout.write(b"wrong" if problem == "zip" else data.getvalue())

                with self.subTest(problem=problem), patch.object(subprocess, "run", fetch), redirect_stdout(io.StringIO()):
                    if problem:
                        with self.assertRaises(ValueError):
                            intel.stage(REPO, self.artifact, output)
                        self.assertEqual(archive.read_bytes(), b"old")
                    else:
                        intel.stage(REPO, self.artifact, output)
                        self.assertEqual(archive.read_bytes(), payload)
                    self.assertEqual(list(output.iterdir()), [archive])


class DraftAssets(unittest.TestCase):
    def setUp(self):
        workflow = (HERE.parent / ".github/workflows/build.yml").read_text()
        self.release = workflow.split("\n  release:\n", 1)[1]

    def release_step(self, name):
        script = self.release.split("      - name: " + name, 1)[1]
        return dedent(script.split("        run: |\n", 1)[1].split("\n      - name:", 1)[0])

    def run_step(self, *, page="[]", refs="[]", branch="release/9.9.9", corrupt=False):
        script = self.release_step("Create a private prerelease draft once")
        files = {"KeepKey-Vault-x86_64.AppImage", "keepkey-vault_9.9.9_amd64.deb",
                 "linux-x64-keepkey-vault-Setup.tar.gz", "stable-linux-x64-keepkey-vault.tar.zst",
                 "stable-linux-x64-update.json", "stable-linux-x64-update-v2.json"}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            package = root / "projects/keepkey-vault/package.json"
            package.parent.mkdir(parents=True)
            package.write_text('{"version":"9.9.9"}')
            source = root / "linux"
            source.mkdir()
            payload = b"test contents"
            for name in files | {intel.ARCHIVE, "unsigned.exe", "helper.dmg", "unrelated.txt"}:
                (source / name).write_bytes(payload)
            (source / "SHA256SUMS-linux-x64.txt").write_text(
                "".join(f"{sha256(payload).hexdigest()}  {name}\n" for name in sorted(files)))
            if corrupt:
                (source / "stable-linux-x64-update.json").write_text("changed")
            gh = root / "gh"
            gh.write_text("""#!/bin/sh
set -eu
case "$1 $2" in
  "api "*/releases*) test -n "$PAGE" && echo "$PAGE" || exit 1 ;;
  "api "*/matching-refs/*) test -n "$REFS" && echo "$REFS" || exit 1 ;;
  "release create") printf '%s\\n' "$@" > ../create ;;
  *) exit 2 ;;
esac
""")
            gh.chmod(0o755)
            result = subprocess.run(["bash", "-c", script], cwd=tmp, capture_output=True,
                                    env={"PATH": tmp + os.pathsep + os.environ["PATH"], "GITHUB_SHA": COMMIT,
                                         "GITHUB_REF_NAME": branch, "GITHUB_REPOSITORY": REPO,
                                         "PAGE": page, "REFS": refs})
            created = root / "create"
            self.assertEqual(created.exists(), result.returncode == 0, result.stderr)
            return created.read_text().splitlines() if created.exists() else [], files, result.stderr

    def test_release_lookup_fails_closed(self):
        for case in ({"page": ""}, {"page": "malformed"}, {"refs": ""},
                     {"page": '[{"tag_name":"v9.9.9","id":1,"draft":true}]'},
                     {"page": '[{"tag_name":"v9.9.9","id":1,"draft":false}]'},
                     {"refs": '[{"ref":"refs/tags/v9.9.9"}]'}, {"branch": "release/1.7.11"}, {"corrupt": True}):
            with self.subTest(case=case):
                self.assertFalse(self.run_step(**case)[0])

    def test_draft_excludes_unsigned_inputs_even_if_mixed_with_linux(self):
        self.assertIn("name: keepkey-vault-linux-x64-${{ github.sha }}", self.release)
        self.assertNotIn("pattern: keepkey-vault-*", self.release)
        self.assertIn("github.event_name == 'push'", self.release)
        self.assertIn("windows-signing-rehearsal]", self.release)
        args, files, errors = self.run_step()
        self.assertEqual(args[:3], ["release", "create", "v9.9.9"], errors)
        self.assertEqual(args[args.index("--target") + 1], COMMIT)
        for flag in ("--draft", "--prerelease", "--latest=false"):
            self.assertIn(flag, args)
        self.assertNotIn("--clobber", args)
        self.assertEqual(set(args[args.index("--notes") + 2:]), files)


if __name__ == "__main__":
    unittest.main()
