"""Measure Windows setup, then compare a clean install with the exact Inno source. Python 3.11+."""
import argparse
import hashlib
import json
from pathlib import Path
import stat
import subprocess

ROOT = Path(__file__).resolve().parents[3]
PROJECT = ROOT / "projects/keepkey-vault"
APP = "Resources/app/"
WEBVIEW = "MicrosoftEdgeWebView2RuntimeInstallerX64.exe"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def helper_pins():
    cli = PROJECT / "monero-cli"
    tools = read_json(cli / "windows-tools.json")
    pins = {
        APP + "monero-tools/monero-wallet-rpc.exe": tools["walletRpcSha256"],
        APP + "monero-tools/monerod.exe": tools["daemonSha256"],
    }
    for name, folder in [("host-adapter", "monero-tools"), ("core-verifier", "monero-device")]:
        pin = read_json(cli / f"{name}-manifest.json")["files"]["win32-x64"]
        pins[APP + folder + "/" + pin["filename"]] = pin["sha256"]
    return pins


def fingerprint(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"Expected a regular file at {path.name}")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"bytes": info.st_size, "sha256": digest}


def walk(directory):
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"Unexpected directory link at {directory.name}")
    for path in directory.iterdir():
        if path.is_dir():
            yield from walk(path)
        else:
            yield path


def inventory(root, compact, installed):
    # Only the persistent [Files] entries in installer.iss. Ignore Inno's own uninstaller.
    files = {name: fingerprint(root / name) for name in ["KeepKeyVault.exe", "KeepKeyVault.exe.manifest"]}
    for folder in ["bin", "Resources"]:
        for path in walk(root / folder):
            files[path.relative_to(root).as_posix()] = fingerprint(path)
    if (root / WEBVIEW).exists() != (not installed and not compact):
        raise ValueError("Unexpected WebView2 redistributable layout")
    worker = APP + ("monero-cli.js" if compact else "monero-cli.exe")
    other = APP + ("monero-cli.exe" if compact else "monero-cli.js")
    if other in files:
        raise ValueError(f"Unexpected worker {other}")
    frontend = APP + "node_modules/@keepkey/proto-tx-builder/osmosis-frontend/"
    if compact and any(name.startswith(frontend + "public/") for name in files):
        raise ValueError("Compact tree contains website assets")
    pins = helper_pins()
    for name in [worker, "bin/bun.exe", "Resources/version.json", APP + "bun/index.js",
                 frontend + "src/proto/generated/codecimpl.js", *pins]:
        if not files.get(name, {}).get("bytes"):
            raise ValueError(f"Missing or empty {name}")
    for name, digest in pins.items():
        if files[name]["sha256"] != digest:
            raise ValueError(f"Reviewed hash mismatch for {name}")
    return files, {name: files[name] for name in [worker, "bin/bun.exe", *pins]}


def compare(reference, report, files):
    for key in ("commit", "version", "profile", "setup"):
        if report[key] != reference["report"][key]:
            raise ValueError(f"Stage and install have different {key}")
    expected = reference["files"]
    changed = sorted(k for k in expected.keys() | files.keys() if expected.get(k) != files.get(k))
    if changed:
        raise ValueError(f"{len(changed)} missing, extra or changed payload files. First five: {changed[:5]}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["stage", "installed"])
    parser.add_argument("profile", choices=["compact", "standard"])
    parser.add_argument("root", type=Path, help="Inno staging or installed directory containing KeepKeyVault.exe")
    parser.add_argument("setup", type=Path)
    parser.add_argument("reference", type=Path, help="New manifest for stage, existing manifest for installed")
    args = parser.parse_args()
    installed = args.mode == "installed"
    compact = args.profile == "compact"
    version = read_json(PROJECT / "package.json")["version"]
    suffix = "-compact" if compact else ""
    if args.setup.name != f"KeepKey-Vault-{version}-win-x64{suffix}-setup.exe":
        parser.error("Unexpected setup filename for this version and profile")
    files, components = inventory(args.root, compact, installed)
    if read_json(args.root / "Resources/version.json")["version"] != version:
        parser.error("App version disagrees with package.json")
    report = {
        "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "version": version, "profile": args.profile, "setup": fingerprint(args.setup),
        "payload_files": len(files), "payload_bytes": sum(item["bytes"] for item in files.values()),
        "components": components,
    }
    if not report["setup"]["bytes"]:
        parser.error("Empty setup")
    if installed:
        compare(read_json(args.reference), report, files)
    else:
        with args.reference.open("x", encoding="utf-8") as stream:
            json.dump({"report": report, "files": files}, stream, sort_keys=True)
    print(json.dumps({"verified": args.mode, **report}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"STOP: {exc}") from None
