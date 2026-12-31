#!/usr/bin/env python3
"""One controlled path from a complete Desktop draft to a prerelease. Never promotes Latest."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

REPO = "keepkey/keepkey-vault"
APP = Path("projects/keepkey-vault")
ARTIFACTS = APP / "artifacts"
SUMS = {"SHA256SUMS.txt", "SHA256SUMS-linux-x64.txt", "SHA256SUMS-macos.txt", "SHA256SUMS-windows.txt"}
DRAFT_JOB = "Create Draft Release"
REQUIRED = {
    DRAFT_JOB, "Intel macOS packaged-app smoke test", "Windows signing rehearsal",
    "Windows x64 (unsigned build check)", "Build (macOS x64)", "Build (Linux x64)",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def api(path, *, patch=None):
    cmd = ["gh", "api", f"repos/{REPO}/{path}"]
    if patch is not None:
        cmd.extend(["--method", "PATCH", "--input", "-"])
    return json.loads(subprocess.check_output(cmd, input=json.dumps(patch).encode() if patch else None))


def unique(items, label):
    items = list(items)
    require(len(items) == 1, f"Expected one {label}, found {len(items)}")
    return items[0]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def inventory(version):
    prefix = f"KeepKey-Vault-{version}"
    mac = {f"{prefix}-{arch}.dmg" for arch in ("arm64", "x86_64")}
    linux = {"KeepKey-Vault-x86_64.AppImage", f"keepkey-vault_{version}_amd64.deb",
             "linux-x64-keepkey-vault-Setup.tar.gz"}
    for target, files, suffix in (("linux-x64", linux, ""), ("macos-arm64", mac, ".app"), ("macos-x64", mac, ".app")):
        files.update(f"stable-{target}-{end}" for end in
                     (f"keepkey-vault{suffix}.tar.zst", "update.json", "update-v2.json"))
    return {"linux-x64": linux, "macos": mac, "windows": {f"{prefix}-win-x64-setup.exe"}}


def assets_by_name(release, groups, *, final=False):
    assets = {}
    for a in release["assets"]:
        name = a["name"]
        require(name not in assets, f"Duplicate asset {name}")
        require(a["state"] == "uploaded" and a["size"] > 0 and re.fullmatch(r"sha256:[a-f0-9]{64}", a["digest"] or ""),
                f"Unfinished asset or missing SHA-256 for {name}")
        assets[name] = a
    payload = set.union(*groups.values())
    missing = (payload | SUMS if final else payload) - assets.keys()
    extra = assets.keys() - (payload | SUMS)
    require(not missing and not extra,
            f"Missing {', '.join(sorted(missing)) or 'none'}. Unexpected {', '.join(sorted(extra)) or 'none'}.")
    return assets


def checksums(groups, assets):
    # Same byte order and coverage as release-sums.sh. Manifests are independently downloaded.
    def lines(names):
        return "".join(f"{assets[n]['digest'][7:]}  {n}\n" for n in sorted(names) if not n.endswith(".json")).encode()
    expected = {f"SHA256SUMS-{platform}.txt": lines(names) for platform, names in groups.items()}
    expected["SHA256SUMS.txt"] = lines(set.union(*groups.values()))
    return expected


def find_release(tag):
    pages = json.loads(output("gh", "api", f"repos/{REPO}/releases?per_page=100", "--paginate", "--slurp"))
    return unique((r for page in pages for r in page if r["tag_name"] == tag), f"GitHub release for {tag}")


def build(version, commit):
    branch = f"release/{version}"
    runs = api(f"actions/runs?head_sha={commit}&event=push&per_page=100")
    require(runs["total_count"] == len(runs["workflow_runs"]), "Incomplete build history")
    run = unique((r for r in runs["workflow_runs"] if r["head_sha"] == commit and r["head_branch"] == branch
                  and r["event"] == "push" and r["path"] == ".github/workflows/build.yml"
                  and (r.get("head_repository") or {}).get("full_name") == REPO), f"push build of {branch} at {commit}")
    require(run["conclusion"] == "success", f"Build {run['id']} is incomplete or failed")
    result = api(f"actions/runs/{run['id']}/jobs?per_page=100")
    jobs = result["jobs"]
    require(len(jobs) == result["total_count"] and REQUIRED <= {j["name"] for j in jobs}
            and all(j["head_sha"] == commit and j["conclusion"] == "success" for j in jobs),
            "Incomplete or unsuccessful build, native smoke test, Windows rehearsal or draft job")
    return run["id"], unique((j for j in jobs if j["name"] == DRAFT_JOB), DRAFT_JOB)


def check_clean():
    require(not output("git", "status", "--porcelain", "--ignore-submodules=none", "--", ".",
                       ":(exclude)modules/keepkey-firmware"), "Dirty release checkout")


def check_checkout(version, commit):
    require(output("git", "branch", "--show-current") == f"release/{version}", "Use the release branch")
    check_clean()
    require(api(f"git/ref/heads/release/{version}")["object"]["sha"] == commit, "Release branch moved")


def ci_bun():
    # The host Bun of GitHub's jobs. A newer one hides failures these tests exist to catch.
    return re.search(r"^  BUN_VERSION: '([\d.]+)'$", Path(".github/workflows/build.yml").read_text(), re.M)[1]


def check_arm(commit, record):
    """Apple Silicon ships from this Mac, so its checks run here, in a fresh unsigned clone."""
    check_clean()
    bun = ci_bun()
    require(output("bun", "--version") == bun, f"Put Bun {bun} first in PATH. GitHub runs these tests with it")
    record.unlink(missing_ok=True)
    # Nothing of this checkout reaches the clone: no .env, Apple login, build output or Makefile exports.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG", "SSH_AUTH_SOCK") if k in os.environ}
    env["CI"] = "true"
    started = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory(prefix="kk-arm-") as d:
        clone = str(Path(d).resolve() / "vault")
        subprocess.run(["git", "clone", "--quiet", "--no-local", "--no-checkout", ".", clone], check=True)
        subprocess.run(["git", "-C", clone, "checkout", "--quiet", "--detach", commit], check=True)
        subprocess.run(["make", "-C", clone, "arm-checks"], env=env, check=True)
    require(output("git", "rev-parse", "HEAD") == commit, "HEAD moved during the checks")
    record.parent.mkdir(parents=True, exist_ok=True)
    record.write_text(json.dumps({"commit": commit, "bun": bun, "passed": True,
                                  "started": started.isoformat(timespec="seconds"),
                                  "finished": datetime.now(timezone.utc).isoformat(timespec="seconds")}, indent=2) + "\n")
    print(f"Apple Silicon checks passed for {commit}. Record {record}")


def require_arm(commit, record):
    require(record.is_file(), "No Apple Silicon result for this commit. Run make release-check-arm in this checkout")
    result = json.loads(record.read_text())
    require(result["passed"] is True and result["commit"] == commit and result["bun"] == ci_bun(),
            "The Apple Silicon result is for another commit or Bun. Run make release-check-arm")


def check_tag(commit, tag):
    ref = api(f"git/ref/tags/{tag}")["object"]
    require(ref["type"] == "tag" and ref["sha"] == output("git", "rev-parse", f"refs/tags/{tag}"),
            "Missing or different signed tag")
    signed = api("git/tags/" + ref["sha"])
    require(signed["tag"] == tag and signed["object"]["type"] == "commit" and signed["object"]["sha"] == commit
            and signed["verification"]["verified"] is True, "GitHub could not verify the tag at this commit")
    subprocess.run(["git", "verify-tag", tag], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return ref["sha"]


def check_draft(release, tag, commit):
    require(release["draft"] is True and release["tag_name"] == tag and release["target_commitish"] == commit,
            f"{tag} must still be a private draft for {commit}")


def latest():
    current = api("releases/latest")
    return [current["id"], current["tag_name"]]


def snapshot(release, assets):
    return {"release_id": release["id"], "commit": release["target_commitish"], "tag": release["tag_name"],
            "assets": {n: [a["id"], a["size"], a["digest"]] for n, a in assets.items()}}


def verify_inputs(version, groups, assets, job, windows_hash):
    exe = next(iter(groups["windows"]))
    require(re.fullmatch("[a-f0-9]{64}", windows_hash) and assets[exe]["digest"] == "sha256:" + windows_hash,
            "Supply WINDOWS_SHA256 from the signed installer on the token PC. It must match the draft.")
    for name in groups["linux-x64"]:
        a = assets[name]
        require(a["uploader"]["login"] == "github-actions[bot]" and
                job["started_at"] <= a["created_at"] <= a["updated_at"] <= job["completed_at"],
                f"{name} did not come from the verified Linux draft job")
    for name in groups["macos"]:
        path = ARTIFACTS / name
        require(path.is_file() and not path.is_symlink() and "sha256:" + file_digest(path) == assets[name]["digest"],
                f"{name} differs from this Mac's output")
    for arch, label in (("arm64", "arm64"), ("x64", "x86_64")):
        archive = ARTIFACTS / f"stable-macos-{arch}-keepkey-vault.app.tar.zst"
        dmg = ARTIFACTS / f"KeepKey-Vault-{version}-{label}.dmg"
        subprocess.run([sys.executable, "-I", "scripts/regenerate-macos-update-manifests.py",
                        "--version", version, "--arch", arch, "--archive", archive, "--check"], check=True)
        subprocess.run(["scripts/verify-macos-dmg.sh", dmg, archive], check=True)


def download(tag, assets, names):
    # Avoid retaining executable downloads. Only small JSON manifests are parsed.
    manifests = {}
    with tempfile.TemporaryDirectory() as d:
        for name in sorted(names):
            path = Path(d) / name
            print("Checking", name, flush=True)
            subprocess.run(["gh", "release", "download", tag, "--repo", REPO, "--pattern", name,
                            "--dir", d], check=True)
            a = assets[name]
            require(path.stat().st_size == a["size"] and "sha256:" + file_digest(path) == a["digest"],
                    f"Download mismatch for {name}")
            if name.endswith(".json"):
                require(a["size"] < 1024 * 1024, f"Oversized manifest {name}")
                manifests[name] = json.loads(path.read_bytes())
            path.unlink()
    return manifests


def check_manifests(version, manifests):
    for platform, arch in (("macos", "arm64"), ("macos", "x64"), ("linux", "x64")):
        prefix = f"stable-{platform}-{arch}"
        suffix = ".app" if platform == "macos" else ""
        for fmt in ("", "-v2"):
            manifest = manifests[f"{prefix}-update{fmt}.json"]
            require(manifest["schemaVersion"] == 1 and manifest["hash"] and manifest["version"] == version
                    and manifest["platform"] == platform and manifest["arch"] == arch
                    and manifest["channel"] == "stable" and manifest["identifier"] == "com.keepkey.vault"
                    and manifest["artifact"]["file"] == f"{prefix}-keepkey-vault{suffix}.tar.zst",
                    f"Wrong update destination for {prefix}{fmt}")
            if fmt:
                require(manifest["hash"] == manifests[f"{prefix}-update.json"]["hash"]
                        and re.fullmatch("[a-f0-9]{64}", manifest["artifact"]["tarSha256"])
                        and manifest["artifact"]["tarSize"] > 0, f"Invalid streaming manifest for {prefix}")


def release_notes(version, assets):
    notes = Path(f"docs/release-notes/vault-{version}-draft.md").read_text().rstrip()
    require(f"KeepKey Desktop {version}" in notes and "prerelease" in notes.lower()
            and "macOS 13" in notes and "Windows" in notes and "Linux" in notes,
            "Review the versioned Desktop prerelease notes and supported platforms")
    table = ["", "## Verify the download", "", "Compare your installer’s SHA-256 with this table or the attached checksum files.",
             "", "| Installer | SHA-256 |", "|---|---|"]
    for name, asset in sorted(assets.items()):
        if name.endswith((".exe", ".dmg", ".deb", ".AppImage", "-Setup.tar.gz")):
            table.append(f"| `{name}` | `{asset['digest'][7:]}` |")
    return notes + "\n" + "\n".join(table) + "\n"


def review_id(record):
    return digest(json.dumps(record, sort_keys=True).encode())[:16]


def verify_checksums(groups, assets):
    for name, content in checksums(groups, assets).items():
        require(assets[name]["digest"] == "sha256:" + digest(content) and assets[name]["size"] == len(content),
                f"{name} does not describe the final downloads")


def fresh(record, *, public=False):
    require(latest() == record["previous_latest"], "Latest changed. Stop and review the release state.")
    r = api(f"releases/{record['release_id']}")
    if public:
        require(r["draft"] is False and r["prerelease"] is True, "Expected a public prerelease")
    else:
        check_draft(r, record["tag"], record["commit"])
    require(snapshot(r, assets_by_name(r, inventory(record["tag"][1:]), final=True)) == record["release"],
            "Release changed since verification. Stop and review the current assets.")
    return r


def ready(version, release, commit, tag_sha, run_id, job, windows_hash):
    tag = f"v{version}"
    check_draft(release, tag, commit)
    groups = inventory(version)
    before = assets_by_name(release, groups)
    verify_inputs(version, groups, before, job, windows_hash)
    notes = release_notes(version, before)
    # Check the draft again after the potentially slow Gatekeeper checks.
    r = api(f"releases/{release['id']}")
    check_draft(r, tag, commit)
    require(snapshot(r, assets_by_name(r, groups)) == snapshot(release, before), "Draft changed during Mac verification")
    # The existing checksum tool downloads and verifies each binary and compares any previous signer record.
    # If all four lists already match, rerunning ready only reads GitHub.
    expected = checksums(groups, before)
    complete = all(before.get(n, {}).get("digest") == "sha256:" + digest(data) for n, data in expected.items())
    env = dict(os.environ, LC_ALL="C")
    for key in ("ALLOW_PUBLISHED", "ACCEPT_CHANGED"):
        env.pop(key, None)
    if complete:
        env["DRY_RUN"] = "1"
    subprocess.run(["bash", "scripts/release-sums.sh", tag, REPO], env=env, check=True)
    final = api(f"releases/{release['id']}")
    check_draft(final, tag, commit)
    assets = assets_by_name(final, groups, final=True)
    initial = snapshot(release, before)["assets"]
    checked = snapshot(final, assets)["assets"]
    require(all(initial[n] == checked[n] for n in initial.keys() - SUMS), "Payload changed during checksum generation")
    verify_checksums(groups, assets)
    # Manifests and checksum files are intentionally outside SHA256SUMS.txt coverage.
    check_manifests(version, download(tag, assets, (n for n in assets if n.endswith((".json", ".txt")))))
    record = {"tag": tag, "commit": commit, "signed_tag": tag_sha, "build": run_id,
              "release_id": final["id"], "release": snapshot(final, assets),
              "previous_latest": latest(), "notes_sha256": digest(notes.rstrip().encode())}
    fresh(record)
    return record, notes


def verify_public(record):
    r = fresh(record, public=True)
    require(digest(r["body"].replace("\r\n", "\n").rstrip().encode()) == record["notes_sha256"],
            "Published notes differ from the review")
    assets = assets_by_name(r, inventory(record["tag"][1:]), final=True)
    check_manifests(record["tag"][1:], download(record["tag"], assets, assets))
    fresh(record, public=True)
    print(f"Public files verified. Latest remains {record['previous_latest'][1]}. Record website and device tests separately.")


def publish(record, approval, reviewer, notes):
    require(approval == review_id(record), "Approval does not match the reviewed release")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}", reviewer), "Supply the second operator's GitHub login")
    actor = output("gh", "api", "user", "--jq", ".login")
    require(actor and actor.lower() != reviewer.lower(), "The second reviewer must differ from the publisher")
    require(digest(notes.rstrip().encode()) == record["notes_sha256"], "Release notes changed after review")
    fresh(record)
    data = {"name": "KeepKey Desktop " + record["tag"] + " prerelease", "body": notes,
            "draft": False, "prerelease": True, "make_latest": "false"}
    # Target the reviewed draft ID, never a fresh lookup by tag or a replacement release.
    result = api(f"releases/{record['release_id']}", patch=data)
    require(result["id"] == record["release_id"] and result["draft"] is False and result["prerelease"] is True,
            "Unexpected publication result. Inspect GitHub before taking further action.")
    print(f"Published {record['tag']} as a prerelease. Verifying public downloads now.", flush=True)
    return {"publisher": actor, "reviewer": reviewer, "review_id": approval, "published_at": result["published_at"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["status", "check-arm", "before-tag", "draft", "ready", "prerelease", "verify"])
    action = parser.parse_args().action
    require(action not in ("ready", "prerelease") or not os.environ.get("DRY_RUN"),
            "DRY_RUN requested. Use make release-status for a read-only inventory")
    os.umask(0o077)
    version = json.loads((APP / "package.json").read_text())["version"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "Expected a Desktop version")
    tag, commit = "v" + version, output("git", "rev-parse", "HEAD")
    folder = Path("artifacts/release") / tag / commit
    receipt = folder / "review.json"
    arm = folder / "arm-check.json"
    print(f"{tag} at {commit} on {REPO}", flush=True)
    if action == "check-arm":
        check_arm(commit, arm)
        return
    if action == "verify":
        record = json.loads(receipt.read_text())
        require((record["tag"], record["commit"]) == (tag, commit), "Wrong release receipt")
        verify_public(record)
        return

    release = find_release(tag)
    groups = inventory(version)
    if action == "status":
        print("Draft" if release["draft"] else "Public", "target", release["target_commitish"], "Latest", latest()[1])
        for platform, names in {**groups, "checksums": SUMS}.items():
            missing = names - {a["name"] for a in release["assets"] if a["state"] == "uploaded" and a["digest"]}
            print(platform, "missing " + ", ".join(sorted(missing)) if missing else "present")
        print("Inventory only. See docs/RELEASE.md for verification and approval.")
        return

    check_draft(release, tag, commit)
    check_checkout(version, commit)
    require_arm(commit, arm)
    run_id, job = build(version, commit)
    if action == "before-tag":
        assets_by_name(release, {"linux-x64": groups["linux-x64"]})
        require(len(release["assets"]) == len(groups["linux-x64"]), "Unexpected files on the initial draft")
        require(not any(r["ref"] == "refs/tags/" + tag for r in api("git/matching-refs/tags/" + tag)),
                "A remote tag already exists. Never move a signed release tag.")
        print(f"Build {run_id} and the initial draft match {commit}. Owner may sign {tag}.")
        return
    tag_sha = check_tag(commit, tag)
    if action == "draft":
        print(f"Private draft, signed tag and build {run_id} match.")
        return
    if action == "ready":
        record, notes = ready(version, release, commit, tag_sha, run_id, job,
                              os.environ.get("WINDOWS_SHA256", "").lower())
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "notes.md").write_text(notes)
        receipt.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n")
        print(f"Draft verified. Review {folder}/notes.md and {receipt} with the hardware evidence.")
        print(f"Review ID {review_id(record)}. Nothing published.")
        return

    record = json.loads(receipt.read_text())
    require((record["tag"], record["commit"], record["signed_tag"], record["build"], record["release_id"]) ==
            (tag, commit, tag_sha, run_id, release["id"]), "Source, build or release changed. Repeat release-ready.")
    assets = assets_by_name(release, groups, final=True)
    verify_checksums(groups, assets)
    notes = release_notes(version, assets)
    require((folder / "notes.md").read_text() == notes, "Reviewed notes have changed")
    result = publish(record, os.environ.get("APPROVE", ""), os.environ.get("REVIEWER", ""), notes)
    (folder / "publication.json").write_text(json.dumps(result, indent=2) + "\n")
    verify_public(record)


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, TypeError, OSError, subprocess.SubprocessError) as exc:
        sys.exit(f"STOP. {exc}. Check GitHub state before retrying. See docs/RELEASE.md.")
