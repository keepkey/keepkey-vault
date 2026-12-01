#!/usr/bin/env python3
"""Print what a reviewer pins for one platform's Monero helpers, and fail on a pin mismatch.

Usage: report-monero-native.py PLATFORM OUT_DIR
OUT_DIR holds the two helpers and the build scripts' host-adapter-result.json and
core-verifier-result.json. Once the manifests pin PLATFORM, any byte difference fails
(the reproducibility gate); before that it prints a warning with the values to pin.
"""
import hashlib
import json
import pathlib
import sys

platform, out = sys.argv[1], pathlib.Path(sys.argv[2])
root = pathlib.Path(__file__).resolve().parent.parent / "projects/keepkey-vault/monero-cli"
failed = False
for manifest, result in [("host-adapter-manifest.json", "host-adapter-result.json"),
                         ("core-verifier-manifest.json", "core-verifier-result.json")]:
    built = json.loads((out / result).read_text())
    path = out / pathlib.Path(built["path"]).name
    sha, size = hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_size
    print(json.dumps({"file": path.name, "sha256": sha, "size": size,
                      **{key: built[key] for key in ["dependencies", "exports", "glibcMax", "droppedLinkInputs", "compiler",
                                                     "glibc", "image", "debPackages", "sdkVersion"] if key in built}}, indent=2))
    pin = json.loads((root / manifest).read_text())["files"].get(platform)
    if not pin:
        print(f"::warning::{manifest} has no {platform} entry yet. Review, then pin {path.name}: sha256 {sha}, size {size}")
    elif pin["filename"] != path.name or pin["sha256"] != sha or pin["size"] != size:
        print(f"::error::{path.name} is {sha} ({size} bytes), not the reviewed pin {pin['sha256']} ({pin['size']} bytes)")
        failed = True
sys.exit(1 if failed else 0)
