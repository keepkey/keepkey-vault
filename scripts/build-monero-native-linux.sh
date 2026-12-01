#!/usr/bin/env bash
# Builds the linux-x64 Monero helpers (monero-host-adapter, libmonero_core_verify.so)
# inside the pinned ubuntu:22.04 image. CI and a local check run the exact same
# command, so their outputs must be byte-identical:
#
#   docker run --rm -v "$PWD:/src:ro" -v /path/to/xmr:/xmr -e KEEPKEY_BUILD_IMAGE="$IMAGE" \
#     "$IMAGE" bash /src/scripts/build-monero-native-linux.sh
#
# with IMAGE=ubuntu:22.04@sha256:<digest below>. The repository is mounted read-only
# at /src and everything is written under /xmr (archives/, ha/, vf/, out/). glibc 2.35
# is the Desktop's Linux floor. Packages come from a dated Ubuntu snapshot, so the
# toolchain does not move when jammy-updates does. They only compile; the final links
# keep glibc alone.
set -euo pipefail

SNAPSHOT=20261130T000000Z
JOBS=${JOBS:-8}

test -d /src/scripts && test -d /xmr || { echo "mount the repository at /src and a work directory at /xmr" >&2; exit 2; }
grep -q 'VERSION_ID="22.04"' /etc/os-release || { echo "run inside ubuntu:22.04" >&2; exit 2; }

export DEBIAN_FRONTEND=noninteractive
# The snapshot is served over https, which needs ca-certificates first; it does not
# take part in the build.
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates >/dev/null
cat > /etc/apt/sources.list <<EOF
deb https://snapshot.ubuntu.com/ubuntu/${SNAPSHOT} jammy main universe
deb https://snapshot.ubuntu.com/ubuntu/${SNAPSHOT} jammy-updates main universe
deb https://snapshot.ubuntu.com/ubuntu/${SNAPSHOT} jammy-security main universe
EOF
# --error-on=any: an unreachable snapshot must stop the build, not fall back to nothing.
apt-get update -qq --error-on=any
# zeromq, sodium and unbound satisfy Core's configure only.
apt-get install -y -qq --no-install-recommends \
  build-essential cmake perl python3 pkg-config \
  libzmq3-dev libsodium-dev libunbound-dev >/dev/null

mkdir -p /xmr/archives /xmr/out
python3 - <<'PY'
import hashlib, json, pathlib, urllib.request
root = pathlib.Path("/src/projects/keepkey-vault/monero-cli")
pins, sources = {}, {}
for name in ["host-adapter-manifest.json", "core-verifier-manifest.json"]:
    source = json.loads((root / name).read_text())["source"]
    pins.update(source["archivesSha256"]); sources.update(source.get("archiveSources", {}))
out = pathlib.Path("/xmr/archives")
for name, expected in sorted(pins.items()):
    path = out / name
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        urllib.request.urlretrieve(sources[name], path)
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    if actual != expected:
        raise SystemExit(f"{name}: sha256 {actual} is not the pinned {expected}")
    print("ok", expected, name)
PY

rm -rf /xmr/ha /xmr/vf /xmr/out/*
python3 /src/scripts/build-monero-host-adapter.py --target linux-x64 --jobs "$JOBS" \
  --archive-dir /xmr/archives --work-dir /xmr/ha --output /xmr/out/monero-host-adapter
cp /xmr/ha/result.json /xmr/out/host-adapter-result.json
python3 /src/scripts/build-monero-core-verifier.py --target linux-x64 --jobs "$JOBS" \
  --archive-dir /xmr/archives --work-dir /xmr/vf --output /xmr/out/libmonero_core_verify.so
cp /xmr/vf/result.json /xmr/out/core-verifier-result.json
sha256sum /xmr/out/monero-host-adapter /xmr/out/libmonero_core_verify.so
