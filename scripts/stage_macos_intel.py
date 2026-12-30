#!/usr/bin/env python3
"""Stage the native Intel CI signing input without putting unsigned code on a release."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

ARCHIVE = "stable-macos-x64-keepkey-vault.app.tar.zst"
SUMS = "SHA256SUMS-macos-x64.txt"
SMOKE = "Intel macOS packaged-app smoke test"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def api(repo, path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/{path}"]))


def one(items, description):
    items = list(items)
    require(len(items) == 1, f"Expected one {description}, found {len(items)}")
    return items[0]


def signing_input(repo, version, commit):
    tag = f"v{version}"
    draft = json.loads(subprocess.check_output([
        "gh", "release", "view", tag, "--repo", repo, "--json", "tagName,isDraft,targetCommitish",
    ]))
    require(draft["tagName"] == tag and draft["isDraft"] is True and draft["targetCommitish"] == commit,
            f"{tag} must be a draft for the checked-out commit {commit}")

    # Only the release workflow for this source can supply signing inputs.
    runs = api(repo, f"actions/runs?head_sha={commit}&status=success&per_page=100")
    run = one((r for r in runs["workflow_runs"]
               if r["path"] == ".github/workflows/build.yml" and r["head_sha"] == commit
               and (r.get("head_repository") or {}).get("full_name") == repo
               and r["head_branch"] in (f"release/{version}", tag)
               and r["event"] in ("push", "workflow_dispatch") and r["conclusion"] == "success"),
              f"successful release build for {tag} at {commit}")
    run_id = run["id"]
    jobs = api(repo, f"actions/runs/{run_id}/jobs?per_page=100")
    smoke = one((j for j in jobs["jobs"] if j["name"] == SMOKE), "Intel smoke test")
    require(smoke["head_sha"] == commit and smoke["conclusion"] == "success",
            f"Build {run_id} did not pass native Intel startup at {commit}")

    name = f"keepkey-vault-macos-x64-{commit}"
    artifacts = api(repo, f"actions/runs/{run_id}/artifacts?name={name}")
    artifact = one((a for a in artifacts["artifacts"] if a["name"] == name), f"Intel artifact for build {run_id}")
    source = artifact["workflow_run"]
    require(source["id"] == run_id and source["head_sha"] == commit and artifact["expired"] is False,
            f"Intel artifact of build {run_id} expired or belongs to another build")
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest") or ""),
            "Missing or malformed GitHub artifact digest")
    return artifact


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def stage(repo, artifact, output):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        bundle = Path(temp) / "intel.zip"
        with bundle.open("wb") as f:
            subprocess.run(["gh", "api", f"repos/{repo}/actions/artifacts/{artifact['id']}/zip"],
                           check=True, stdout=f)
        require("sha256:" + sha256(bundle) == artifact["digest"], "Intel ZIP differs from GitHub's digest")
        candidate = Path(temp) / ARCHIVE
        with zipfile.ZipFile(bundle) as z:
            require(sorted(z.namelist()) == [SUMS, ARCHIVE], "Unexpected files in the Intel artifact")
            with z.open(ARCHIVE) as source, candidate.open("wb") as target:
                shutil.copyfileobj(source, target)
            digest = sha256(candidate)
            require(z.read(SUMS).decode("ascii").splitlines() == [f"{digest}  {ARCHIVE}"],
                    "Intel archive differs from the checksum tested in CI")
        candidate.replace(output / ARCHIVE)
        print(f"Intel build {artifact['workflow_run']['id']}, artifact {artifact['id']}, {artifact['digest']}")
        print(f"{digest}  {ARCHIVE}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    version = json.loads(Path("projects/keepkey-vault/package.json").read_text())["version"]
    require(args.version == version, "Version does not match the checked-out Vault package")
    stage(args.repo, signing_input(args.repo, version, commit), args.output)


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        raise SystemExit(f"Cannot stage the Intel signing input: {error}")
