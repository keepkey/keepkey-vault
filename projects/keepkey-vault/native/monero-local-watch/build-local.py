#!/usr/bin/env python3
"""Apple silicon experiment. Pinned Core sources, local static dependencies.
No downloads, release manifests, staging, signing or installation.
"""
import argparse
import hashlib
import json
import platform
import subprocess
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIFEST = HERE.parents[1] / "monero-cli/host-adapter-manifest.json"


def unpack(archives, work):
    hashes = json.loads(MANIFEST.read_text())["source"]["archivesSha256"]
    for name, subdir in {
        "monero-core-v0.18.5.4.tar.gz": ".",
        "monero-rapidjson.tar.gz": "external/rapidjson",
        "monero-randomx.tar.gz": "external/randomx",
        "monero-supercop.tar.gz": "external/supercop",
    }.items():
        source = archives / name
        with source.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != hashes[name]:
                raise ValueError("Incorrect Core source archive: " + name)
            stream.seek(0)
            with tarfile.open(fileobj=stream, mode="r:gz") as tar:
                for member in tar:
                    parts = Path(member.name).parts[1:]
                    if not parts:
                        continue
                    member.name = str(Path(*parts))
                    tar.extract(member, work / "core" / subdir, filter="data")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--archives", required=True, type=Path)
    ap.add_argument("--work-dir", required=True, type=Path, help="New directory outside the source tree")
    ap.add_argument("--prefix", type=Path, default=Path("/opt/homebrew"))
    ap.add_argument("--jobs", type=int, choices=range(1, 13), default=4)
    args = ap.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        ap.error("This experimental recipe is for Apple silicon only")
    work = args.work_dir.absolute()
    work.mkdir(mode=0o700, parents=True, exist_ok=False)
    unpack(args.archives, work)
    cache = work / "build"
    prefix = args.prefix.resolve()
    lib, ssl = prefix / "lib", prefix / "opt/openssl@3"
    options = {
        "CMAKE_PROJECT_monero_INCLUDE": HERE / "watch.cmake",
        "CMAKE_BUILD_TYPE": "Release", "CMAKE_POLICY_VERSION_MINIMUM": "3.5",
        "CMAKE_OSX_ARCHITECTURES": "arm64", "CMAKE_POSITION_INDEPENDENT_CODE": "ON",
        "BUILD_TESTS": "OFF", "BUILD_GUI_DEPS": "OFF", "BUILD_DOCUMENTATION": "OFF",
        "MANUAL_SUBMODULES": "ON", "USE_DEVICE_TREZOR": "OFF", "USE_READLINE": "OFF",
        "CMAKE_DISABLE_FIND_PACKAGE_HIDAPI": "TRUE", "MONERO_WALLET_CRYPTO_LIBRARY": "cn",
        "LAB_LIB": lib, "OPENSSL_ROOT_DIR": ssl, "OPENSSL_INCLUDE_DIR": ssl / "include",
        "OPENSSL_SSL_LIBRARY": ssl / "lib/libssl.a", "OPENSSL_CRYPTO_LIBRARY": ssl / "lib/libcrypto.a",
        "SODIUM_LIBRARY": lib / "libsodium.a", "ZMQ_LIB": lib / "libzmq.a",
        "UNBOUND_LIBRARIES": lib / "libunbound.a", "Boost_USE_STATIC_LIBS": "ON",
    }
    subprocess.run(["cmake", "-S", work / "core", "-B", cache,
                    *(f"-D{k}={v}" for k, v in options.items())], check=True)
    subprocess.run(["cmake", "--build", cache, "--target", "local_watch", "-j", str(args.jobs)], check=True)
    watch = work / "bin/watch"
    libraries = [line.strip().split(" (", 1)[0] for line in
                 subprocess.check_output(["otool", "-L", watch], text=True).splitlines()[1:]]
    if not libraries or any(not lib.startswith(("/System/Library/", "/usr/lib/")) for lib in libraries):
        raise ValueError("Unexpected dynamic dependency: " + str(libraries))
    print(json.dumps({"localExperiment": str(watch), "size": watch.stat().st_size,
                      "sha256": hashlib.sha256(watch.read_bytes()).hexdigest(),
                      "dynamicLibraries": libraries}, indent=2))


if __name__ == "__main__":
    main()
