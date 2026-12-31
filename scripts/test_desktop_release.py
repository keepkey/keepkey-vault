"""Offline release rehearsal. Real source, GitHub, signing tools and assets are never touched."""
import contextlib
import copy
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("desktop", Path(__file__).with_name("desktop_release.py"))
desktop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desktop)

VERSION, TAG, HEAD = "1.7.12", "v1.7.12", "a" * 40
SIGNED = "b" * 40


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.callback(os.umask, os.umask(0o077))
        tmp = stack.enter_context(tempfile.TemporaryDirectory())
        stack.callback(os.chdir, os.getcwd())
        os.chdir(tmp)
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        stack.enter_context(patch.dict(os.environ, {}, clear=True))
        stack.enter_context(patch.object(desktop, "output", self.output))
        stack.enter_context(patch.object(desktop, "api", self.api))
        stack.enter_context(patch.object(desktop.subprocess, "run", self.command))
        stack.enter_context(patch.object(desktop.subprocess, "check_output", side_effect=AssertionError("unexpected call")))
        desktop.ARTIFACTS.mkdir(parents=True)
        (desktop.APP / "package.json").write_text(json.dumps({"version": VERSION}))
        self.notes = Path(f"docs/release-notes/vault-{VERSION}-draft.md")
        self.notes.parent.mkdir(parents=True)
        self.notes.write_text(f"# KeepKey Desktop {VERSION} prerelease\nmacOS 13, Linux, Windows")
        self.groups = desktop.inventory(VERSION)
        self.assets = {}
        self.files = {}
        self.commands = []
        self.patches = []
        self.downloads = []
        self.verified = True
        self.refs = []
        self.latest = {"id": 1, "tag_name": "v1.7.10"}
        self.release = {"tag_name": TAG, "id": 2, "draft": True, "prerelease": True, "target_commitish": HEAD}
        self.jobs = [{"name": n, "head_sha": HEAD, "conclusion": "success", "started_at": "10", "completed_at": "20"}
                     for n in sorted(desktop.REQUIRED)]
        self.run = {"head_sha": HEAD, "head_branch": "release/" + VERSION, "event": "push",
                    "path": ".github/workflows/build.yml", "id": 42,
                    "head_repository": {"full_name": desktop.REPO}, "conclusion": "success"}
        for name in sorted(set.union(*self.groups.values())):
            data = name.encode()
            if name.endswith(".json"):
                _, os_name, arch, _ = name.split("-", 3)
                suffix = ".app" if os_name == "macos" else ""
                info = {"file": f"stable-{os_name}-{arch}-keepkey-vault{suffix}.tar.zst"}
                if name.endswith("-v2.json"):
                    info.update(tarSha256="f" * 64, tarSize=123)
                data = json.dumps(dict(schemaVersion=1, version=VERSION, platform=os_name, arch=arch, identifier="com.keepkey.vault",
                                       hash="test", channel="stable", artifact=info)).encode()
            self.add(name, data)
            if name in self.groups["macos"]:
                (desktop.ARTIFACTS / name).write_bytes(data)
        self.exe = next(iter(self.groups["windows"]))
        os.environ["WINDOWS_SHA256"] = desktop.digest(self.files[self.exe]).upper()
        self.receipt = Path("artifacts/release") / TAG / HEAD / "review.json"
        workflow = Path(".github/workflows/build.yml")
        workflow.parent.mkdir(parents=True)
        workflow.write_text("env:\n  BUN_VERSION: '1.3.14'\n")
        self.bun, self.dirty, self.arm_fails = "1.3.14", "", False
        self.arm = self.receipt.with_name("arm-check.json")
        self.arm.parent.mkdir(parents=True)
        self.arm.write_text(json.dumps({"commit": HEAD, "bun": "1.3.14", "passed": True}))

    def add(self, name, data):
        self.files[name] = data
        self.assets[name] = dict(id=len(self.assets) + 1, name=name, state="uploaded", size=len(data),
                                 digest="sha256:" + desktop.digest(data), uploader={"login": "github-actions[bot]"},
                                 created_at="11", updated_at="12")

    def response(self):
        return copy.deepcopy(dict(self.release, assets=list(self.assets.values())))

    def output(self, *args):
        if args == ("bun", "--version"):
            return self.bun
        if args[:2] == ("git", "status"):
            return self.dirty
        if args[:2] == ("git", "branch"):
            return self.run["head_branch"]
        if args[:2] == ("git", "rev-parse"):
            return HEAD if args[2] == "HEAD" else SIGNED
        if args[:3] == ("gh", "api", "user"):
            return "owner"
        if args[:2] == ("gh", "api") and "--slurp" in args:
            return json.dumps([[self.response()]])
        raise AssertionError(args)

    def api(self, path, *, patch=None):
        if path == "releases/2":
            if patch:
                self.patches.append(patch)
                self.release.update(patch, published_at="2026-12-30T22:08:09Z")
            return self.response()
        if path == "releases/latest":
            return self.latest
        if path.startswith("git/ref/heads/"):
            return {"object": {"sha": HEAD}}
        if path.startswith("git/matching-refs/tags/"):
            return self.refs
        if path.startswith("git/ref/tags/"):
            return {"object": {"sha": SIGNED, "type": "tag"}}
        if path == "git/tags/" + SIGNED:
            return {"tag": TAG, "object": {"sha": HEAD, "type": "commit"}, "verification": {"verified": self.verified}}
        if path.startswith("actions/runs?"):
            return {"total_count": 1, "workflow_runs": [self.run]}
        if path.startswith("actions/runs/42/jobs?"):
            return {"jobs": self.jobs, "total_count": len(self.jobs)}
        raise AssertionError(path)

    def command(self, cmd, **options):
        self.commands.append(cmd)
        self.assertTrue(options.get("check"))
        if cmd[0] == "make":
            self.assertEqual(cmd[1:2] + cmd[3:], ["-C", "arm-checks"])
            self.arm_env = options["env"]
            if self.arm_fails:
                raise desktop.subprocess.CalledProcessError(2, cmd)
        elif cmd[:2] == ["git", "clone"] or cmd[3:4] == ["checkout"]:
            pass
        elif cmd[0] == "bash":
            self.assertTrue(self.release["draft"])
            self.assertEqual(cmd[1:], ["scripts/release-sums.sh", TAG, desktop.REPO])
            if not options["env"].get("DRY_RUN"):
                for name, data in desktop.checksums(self.groups, self.assets).items():
                    self.add(name, data)
        elif cmd[:3] == ["gh", "release", "download"]:
            name = cmd[cmd.index("--pattern") + 1]
            self.downloads.append(name)
            (Path(cmd[-1]) / name).write_bytes(self.files[name])
        elif cmd[0] not in ("scripts/verify-macos-dmg.sh", sys.executable) and cmd[:2] != ["git", "verify-tag"]:
            raise AssertionError(cmd)

    def step(self, action):
        with patch.object(sys, "argv", ["desktop_release.py", action]):
            desktop.main()

    def review(self):
        self.step("ready")
        receipt = json.loads(self.receipt.read_text())
        os.environ.update(APPROVE=desktop.review_id(receipt), REVIEWER="second-operator")
        return receipt

    def test_complete_release_requires_two_distinct_steps(self):
        receipt = self.review()
        self.assertEqual(len(receipt["release"]["assets"]), 19)
        self.assertEqual(len(self.downloads), 10)  # 6 manifests + 4 sums, remaining 9 checked by release-sums.
        self.assertEqual(sum(cmd[0] == "scripts/verify-macos-dmg.sh" for cmd in self.commands), 2)
        self.assertFalse(self.patches)
        self.assertEqual(self.review(), receipt)
        self.downloads.clear()
        self.step("prerelease")
        self.assertEqual(len(self.patches), 1)
        self.assertEqual(self.patches[0]["make_latest"], "false")
        self.assertIs(self.patches[0]["prerelease"], True)
        self.assertIs(self.patches[0]["draft"], False)
        self.assertIn(self.exe, self.patches[0]["body"])
        self.assertCountEqual(self.downloads, self.assets)
        self.step("verify")
        with self.assertRaises(ValueError):
            self.step("prerelease")
        self.assertEqual(len(self.patches), 1)

    def test_initial_draft_and_tag_eligibility(self):
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            self.step("before-tag")
        self.assets = {n: self.assets[n] for n in self.groups["linux-x64"]}
        self.step("before-tag")
        self.refs.append({"ref": "refs/tags/" + TAG})
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.step("before-tag")
        self.assertFalse(self.patches)

    def test_no_tag_or_review_without_the_apple_silicon_result(self):
        good = json.loads(self.arm.read_text())
        for bad in ({"commit": "c" * 40}, {"bun": "1.5.0"}, {"passed": False}):
            self.arm.write_text(json.dumps({**good, **bad}))
            for action in ("before-tag", "draft", "ready", "prerelease"):
                with self.subTest(bad=bad, action=action), self.assertRaisesRegex(ValueError, "release-check-arm"):
                    self.step(action)
        self.arm.unlink()
        for action in ("before-tag", "draft", "ready", "prerelease"):
            with self.subTest(action=action), self.assertRaisesRegex(ValueError, "release-check-arm"):
                self.step(action)
        self.assertFalse(self.commands or self.patches)

    def test_arm_check_records_only_a_clean_pass_without_apple_login(self):
        self.dirty = " M Makefile"
        with self.assertRaisesRegex(ValueError, "Dirty"):
            self.step("check-arm")
        self.dirty, self.bun = "", "1.5.0"
        with self.assertRaisesRegex(ValueError, "1.3.14"):
            self.step("check-arm")
        self.assertFalse(self.commands)
        self.bun, self.arm_fails = "1.3.14", True
        with self.assertRaises(desktop.subprocess.CalledProcessError):
            self.step("check-arm")
        self.assertFalse(self.arm.exists())  # A failure also removes an earlier pass.
        self.arm_fails = False
        secrets = {"ELECTROBUN_APPLEIDPASS": "x", "HUTCH_ELECTROBUN_DEVKIT_ROOT": "/other", "MAKEFLAGS": "-n", "PATH": "/bin"}
        with patch.dict(os.environ, secrets):
            self.step("check-arm")
        self.assertEqual(self.arm_env, {"PATH": "/bin", "CI": "true"})
        self.assets = {n: self.assets[n] for n in self.groups["linux-x64"]}
        self.step("before-tag")

    def test_dry_run_cannot_write(self):
        os.environ["DRY_RUN"] = "1"
        self.step("status")
        for action in ("ready", "prerelease"):
            with self.assertRaisesRegex(ValueError, "DRY_RUN"):
                self.step(action)
        self.assertEqual(self.commands, [])
        self.assertEqual(self.patches, [])

    def test_1711_incident_and_every_missing_file_stop_before_upload(self):
        original = self.assets.copy()
        for name in original:
            with self.subTest(name=name):
                self.assets = original.copy()
                del self.assets[name]
                with self.assertRaisesRegex(ValueError, "Missing"):
                    self.step("ready")
        self.assets = {k: v for k, v in original.items()
                       if k not in self.groups["macos"] or k == "stable-macos-x64-keepkey-vault.app.tar.zst"}
        for name in desktop.SUMS:
            self.add(name, b"checksums for incomplete set")
        self.assertEqual(len(self.assets), 12)
        with self.assertRaisesRegex(ValueError, "arm64.dmg"):
            self.step("ready")
        self.assertFalse(any(c[0] == "bash" for c in self.commands))
        self.assertFalse(self.patches)

    def test_bad_tag_wrong_branch_failed_rehearsal_and_public_target(self):
        self.verified = False
        with self.assertRaisesRegex(ValueError, "verify the tag"):
            self.step("ready")
        self.verified = True
        for rec, fields in [(self.run, {"event": "workflow_dispatch"}), (self.run, {"head_sha": "0" * 40}),
                            (self.release, {"draft": False}), (self.release, {"target_commitish": "main"}),
                            (next(j for j in self.jobs if j["name"] == "Windows signing rehearsal"), {"conclusion": "failure"})]:
            with patch.dict(rec, fields), self.assertRaises(ValueError):
                self.step("ready")
        self.assertFalse(self.patches)

    def test_mismatched_local_mac_windows_or_replaced_linux(self):
        with patch.dict(os.environ, {"WINDOWS_SHA256": ""}), self.assertRaisesRegex(ValueError, "token PC"):
            self.step("ready")
        with patch.dict(self.assets[self.exe], {"digest": "sha256:" + HEAD + "0" * 24}), self.assertRaises(ValueError):
            self.step("ready")
        with patch.dict(self.assets[next(iter(self.groups["linux-x64"]))], {"updated_at": "21"}), self.assertRaises(ValueError):
            self.step("ready")
        (desktop.ARTIFACTS / next(iter(self.groups["macos"]))).write_text("different")
        with self.assertRaisesRegex(ValueError, "differs"):
            self.step("ready")
        self.assertFalse(any(c[0] == "bash" for c in self.commands))

    def test_unknown_duplicate_and_unfinished_assets(self):
        for name in ["raw.zip", "stale.dmg", "SHA256SUMS-macos-x64.txt"]:
            with patch.dict(self.assets):
                self.add(name, b"x")
                with self.assertRaisesRegex(ValueError, "Unexpected"):
                    self.step("ready")
        for field, value in [("digest", None), ("size", 0), ("state", "new"), ("name", self.exe)]:
            other = next(iter(self.groups["macos"]))
            with patch.dict(self.assets[other], {field: value}), self.assertRaises(ValueError):
                self.step("ready")
        self.assertFalse(self.patches)

    def test_bad_manifest_or_download(self):
        name = "stable-linux-x64-update.json"
        self.add(name, self.files[name].replace(b"linux", b"macos"))
        with self.assertRaisesRegex(ValueError, "destination"):
            self.step("ready")
        self.files[name] = b"tampered"
        with self.assertRaisesRegex(ValueError, "Download mismatch"):
            self.step("ready")
        self.assertFalse(self.receipt.exists())

    def test_explicit_approval_and_review_snapshot(self):
        self.review()
        for fields in [{"APPROVE": ""}, {"APPROVE": "another-review"}, {"REVIEWER": ""},
                       {"REVIEWER": "OWNER"}]:
            with patch.dict(os.environ, fields), self.assertRaises(ValueError):
                self.step("prerelease")
        for obj, fields in [(self.assets[self.exe], {"id": 999}), (self.latest, {"tag_name": TAG}),
                            (self.assets["SHA256SUMS.txt"], {"digest": "sha256:" + "0" * 64})]:
            with patch.dict(obj, fields), self.assertRaises(ValueError):
                self.step("prerelease")
        self.notes.write_text(self.notes.read_text() + "\nChanged since approval")
        with self.assertRaisesRegex(ValueError, "notes"):
            self.step("prerelease")
        self.assertFalse(self.patches)

    def test_wrong_public_bytes_stop_without_republishing(self):
        self.review()
        self.files[self.exe] = b"wrong"
        with self.assertRaisesRegex(ValueError, "Download mismatch"):
            self.step("prerelease")
        self.assertTrue(self.receipt.with_name("publication.json").is_file())
        with self.assertRaisesRegex(ValueError, "Download mismatch"):
            self.step("verify")
        self.assertEqual(len(self.patches), 1)


if __name__ == "__main__":
    unittest.main()
