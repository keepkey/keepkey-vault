#!/usr/bin/env bash
# Audit the unsigned archive Hutch packed. Usage: audit-macos-archive.sh <arm64|x86_64> <macOS floor>
set -euo pipefail
cd "$(dirname "$0")/.."
ARCH="$1"
SUFFIX=$([ "$ARCH" = x86_64 ] && echo x64 || echo arm64)
PACKAGED_BUN_VERSION=$(sed -n "s/^  PACKAGED_BUN_VERSION: '\(.*\)'$/\1/p" .github/workflows/build.yml)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
zstd -d -q "projects/keepkey-vault/artifacts/stable-macos-$SUFFIX-keepkey-vault.app.tar.zst" -o "$WORK/app.tar"
tar xf "$WORK/app.tar" -C "$WORK/"
APP=$(find "$WORK" -name "*.app" -maxdepth 1 | head -1)
test -n "$APP"
# Every Mach-O (launcher, core, native wrapper, update manager, helpers,
# native modules, sidecars): this architecture and macOS floor.
./scripts/audit-macos-bundle.sh "$APP" "$ARCH" "$2"
# Regression guard from the macOS 12 crash: no resign-swizzle.
SYMBOLS=$(nm "$APP/Contents/MacOS/libNativeWrapper.dylib" 2>/dev/null)
if grep -q "resignKeyWindow" <<<"$SYMBOLS"; then
  echo "ERROR: libNativeWrapper.dylib contains resign-swizzle symbols (will crash on macOS 12)"
  exit 1
fi
BUN_REPORTED=$("$APP/Contents/MacOS/bun" --version)
[ -n "$PACKAGED_BUN_VERSION" ] && [ "$BUN_REPORTED" = "$PACKAGED_BUN_VERSION" ] || {
  echo "ERROR: packaged Bun is $BUN_REPORTED, expected $PACKAGED_BUN_VERSION"; exit 1; }
echo "Packaged Bun $BUN_REPORTED"
