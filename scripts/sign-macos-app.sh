#!/usr/bin/env bash
set -euo pipefail

# sign-macos-app.sh — Sign a macOS .app bundle with entitlements
#
# Single source of truth for signing. Used by:
#   - make sign-release (via _sign-one-dmg)
#   - Can also be called standalone for re-signing
#
# Usage: scripts/sign-macos-app.sh <path-to.app> <entitlements.plist>
#
# Environment:
#   ELECTROBUN_DEVELOPER_ID  — Developer ID certificate name
#   ELECTROBUN_TEAMID        — Apple Team ID
#
# Signing order (inside-out, per Apple requirements):
#   1. Native addons (.node, .dylib, .so) in Resources/ — no entitlements
#      Monero helpers in Resources/app/ — worker WITH entitlements; RPC without
#      Record the modified RPC checksum before the outer application signature
#      Zcash helper — verify the staged pair, sign, then refresh its manifest
#      Other executable Mach-O in Resources/ (update manager, zcash-cli) — none
#   2. All Mach-O binaries in MacOS/ — each WITH entitlements
#   3. The .app bundle itself — WITH entitlements
#   4. Verify signature
#   5. Spot-check bun has allow-jit (prevents SIGTRAP crashes)
#
# Why individual signing matters:
#   codesign on a bundle only applies --entitlements to the main executable
#   (CFBundleExecutable = launcher). The bun binary needs allow-jit for JIT
#   compilation. Without it, macOS kills bun with SIGTRAP on launch.

APP_PATH="${1:?Usage: sign-macos-app.sh <app-path> <entitlements.plist>}"
ENTITLEMENTS="${2:?Usage: sign-macos-app.sh <app-path> <entitlements.plist>}"

# --- Validation ---
: "${ELECTROBUN_DEVELOPER_ID:?Set ELECTROBUN_DEVELOPER_ID}"
: "${ELECTROBUN_TEAMID:?Set ELECTROBUN_TEAMID}"
[ -d "$APP_PATH" ] || { echo "ERROR: $APP_PATH is not a directory"; exit 1; }
[ -f "$ENTITLEMENTS" ] || { echo "ERROR: $ENTITLEMENTS not found"; exit 1; }

IDENTITY="Developer ID Application: $ELECTROBUN_DEVELOPER_ID ($ELECTROBUN_TEAMID)"
MACOS_DIR="$APP_PATH/Contents/MacOS"
RESOURCES_DIR="$APP_PATH/Contents/Resources"
SIGNING_SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MONERO_RPC="$RESOURCES_DIR/app/monero-tools/monero-wallet-rpc"
MONERO_DAEMON="$RESOURCES_DIR/app/monero-tools/monerod"
MONERO_METADATA="$RESOURCES_DIR/app/monero-tools/monero-tools.json"
MONERO_WORKER="$RESOURCES_DIR/app/monero-cli"
MONERO_ADAPTER="$RESOURCES_DIR/app/monero-tools/monero-host-adapter"
MONERO_VERIFIER_DIR="$RESOURCES_DIR/app/monero-device"
MONERO_VERIFIER_PLATFORM=""
MONERO_RECEIPT_TOOL="$SIGNING_SCRIPTS_DIR/../projects/keepkey-vault/scripts/monero-core-verifier-signing-receipt.ts"
ZCASH_WORKER="$RESOURCES_DIR/app/zcash-cli"
EMULATOR_LIBRARY="$RESOURCES_DIR/app/emulator/libkkemu.dylib"
EMULATOR_REVIEWED_SOURCE_SHA=""
MONERO_SIGN_RECEIPT_DIR=""
trap 'if [ -n "$MONERO_SIGN_RECEIPT_DIR" ]; then rm -rf "$MONERO_SIGN_RECEIPT_DIR"; fi' EXIT

sign_file() {
  local path="$1"; shift
  codesign --force --timestamp --sign "$IDENTITY" --options runtime "$@" "$path"
}

# Authenticate the staged RPC against its prepared metadata before signing can
# change its bytes. Raw archive authentication belongs to the preparation step;
# the final app signature seals this receipt and the post-sign runtime checksum.
if [ -e "$MONERO_RPC" ] || [ -e "$MONERO_METADATA" ] || [ -e "$MONERO_WORKER" ] || [ -e "$MONERO_ADAPTER" ]; then
  [ -f "$MONERO_RPC" ] && [ -f "$MONERO_METADATA" ] && [ -f "$MONERO_WORKER" ] || {
    echo "ERROR: incomplete bundled Monero tools"; exit 1;
  }
  for f in "$MONERO_RPC" "$MONERO_WORKER"; do
    file -b "$f" | grep -q 'Mach-O' || { echo "ERROR: Monero helper is not a Mach-O binary"; exit 1; }
  done
  MONERO_SIGN_RECEIPT_DIR="$(mktemp -d)"
  python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" verify \
    --rpc "$MONERO_RPC" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/receipt.json"
  if [ -e "$MONERO_ADAPTER" ]; then
    file -b "$MONERO_ADAPTER" | grep -q 'Mach-O' || { echo "ERROR: Monero adapter is not a Mach-O binary"; exit 1; }
    python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" verify --field hostAdapter \
      --rpc "$MONERO_ADAPTER" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/adapter.json"
  fi
  if [ -e "$MONERO_DAEMON" ]; then
    file -b "$MONERO_DAEMON" | grep -q 'Mach-O' || { echo "ERROR: Monero node is not a Mach-O binary"; exit 1; }
    python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" verify --field daemon \
      --rpc "$MONERO_DAEMON" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/daemon.json"
  fi
fi

# The Core verifier is a dylib, so the Resources pass below re-signs it. Check it now,
# while its bytes are still the reviewed ones (or a receipted signed copy), and record
# the signed-byte receipt after signing; the outer app signature then seals it.
if compgen -G "$MONERO_VERIFIER_DIR/*.dylib" > /dev/null; then
  case "$(lipo -archs "$MONERO_VERIFIER_DIR"/*.dylib)" in
    arm64) MONERO_VERIFIER_PLATFORM=darwin-arm64 ;;
    x86_64) MONERO_VERIFIER_PLATFORM=darwin-x64 ;;
    *) echo "ERROR: unexpected Monero Core verifier architecture"; exit 1 ;;
  esac
  "${BUN_EXECUTABLE:-bun}" "$MONERO_RECEIPT_TOOL" --check "$MONERO_VERIFIER_DIR" "$MONERO_VERIFIER_PLATFORM"
fi

if [ -f "$ZCASH_WORKER" ]; then
  "${BUN_EXECUTABLE:-bun}" "$SIGNING_SCRIPTS_DIR/../projects/keepkey-vault/scripts/write-zcash-nu7-manifest.ts" --verify "$ZCASH_WORKER"
fi

if [ -f "$EMULATOR_LIBRARY" ]; then
  EMULATOR_VERIFY_MODE="--verify"
  if [ -f "$RESOURCES_DIR/app/emulator/nu7-emulator-receipt.json" ]; then
    codesign --verify --deep --strict "$APP_PATH"
    EMULATOR_VERIFY_MODE="--verify-sealed"
  fi
  EMULATOR_REVIEWED_SOURCE_SHA=$("${BUN_EXECUTABLE:-bun}" "$SIGNING_SCRIPTS_DIR/../projects/keepkey-vault/scripts/write-emulator-signing-receipt.ts" "$EMULATOR_VERIFY_MODE" "$EMULATOR_LIBRARY")
fi

# --- 1. Native addons in Resources/ (no entitlements) ---
if [ -d "$RESOURCES_DIR" ]; then
  echo "  Signing native addons in Resources/..."
  while IFS= read -r -d '' f; do
    echo "    $(basename "$f")"
    sign_file "$f"
  done < <(find "$RESOURCES_DIR" -type f \( -name "*.node" -o -name "*.dylib" -o -name "*.so" \) -print0 2>/dev/null)
fi

if [ -n "$MONERO_VERIFIER_PLATFORM" ]; then
  echo "  Recording the signed Monero Core verifier receipt..."
  codesign --verify --strict "$MONERO_VERIFIER_DIR"/*.dylib
  "${BUN_EXECUTABLE:-bun}" "$MONERO_RECEIPT_TOOL" --record "$MONERO_VERIFIER_DIR" "$MONERO_VERIFIER_PLATFORM"
fi

# Extensionless executables in Resources are not included in the addon glob.
# The compiled Bun worker needs JIT entitlements; stock RPC is a native helper.
if [ -n "$MONERO_SIGN_RECEIPT_DIR" ]; then
  echo "  Signing Monero helpers and recording the runtime checksum..."
  sign_file "$MONERO_WORKER" --entitlements "$ENTITLEMENTS"
  sign_file "$MONERO_RPC"
  codesign --verify --strict "$MONERO_RPC"
  python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" record \
    --rpc "$MONERO_RPC" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/receipt.json"
  if [ -e "$MONERO_DAEMON" ]; then
    python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" verify --field daemon \
      --rpc "$MONERO_DAEMON" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/daemon.json"
    sign_file "$MONERO_DAEMON"
    codesign --verify --strict "$MONERO_DAEMON"
    python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" record --field daemon \
      --rpc "$MONERO_DAEMON" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/daemon.json"
  fi
fi

if [ -n "$MONERO_SIGN_RECEIPT_DIR" ] && [ -e "$MONERO_ADAPTER" ]; then
  python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" verify --field hostAdapter \
    --rpc "$MONERO_ADAPTER" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/adapter.json"
  sign_file "$MONERO_ADAPTER"
  codesign --verify --strict "$MONERO_ADAPTER"
  python3 "$SIGNING_SCRIPTS_DIR/monero-signing-metadata.py" record --field hostAdapter \
    --rpc "$MONERO_ADAPTER" --metadata "$MONERO_METADATA" --receipt "$MONERO_SIGN_RECEIPT_DIR/adapter.json"
fi

# Every other executable Mach-O in Resources: the Electrobun 2.x update manager
# (Resources/uninstall), zcash-cli on Apple Silicon. Native helpers, no entitlements.
if [ -d "$RESOURCES_DIR" ]; then
  while IFS= read -r -d '' f; do
    case "$f" in
      *.node|*.dylib|*.so|"$MONERO_WORKER"|"$MONERO_RPC"|"$MONERO_DAEMON"|"$MONERO_ADAPTER"|"$ZCASH_WORKER") continue ;;
    esac
    file -b "$f" 2>/dev/null | grep -q 'Mach-O' || continue
    echo "    ${f#"$RESOURCES_DIR"/}"
    sign_file "$f"
  done < <(find "$RESOURCES_DIR" -type f -perm -u+x -print0 2>/dev/null)
fi

# --- 2. All Mach-O in MacOS/ — WITH entitlements ---
if [ -f "$ZCASH_WORKER" ]; then
  echo "  Signing Zcash helper and recording the final runtime checksum..."
  sign_file "$ZCASH_WORKER"
  "${BUN_EXECUTABLE:-bun}" "$SIGNING_SCRIPTS_DIR/../projects/keepkey-vault/scripts/write-zcash-nu7-manifest.ts" "$ZCASH_WORKER"
fi

echo "  Signing MacOS/ binaries with entitlements..."
# Libraries must be signed before the launcher that loads them. Intel CI
# bundles contain unsigned libraries, unlike a locally signed arm64 build.
if [ -d "$MACOS_DIR" ]; then
  for pass in dylib exe; do
    for f in "$MACOS_DIR"/*; do
      [ -f "$f" ] || continue
      case "$f" in *.dylib) [ "$pass" = dylib ] || continue ;; *) [ "$pass" = exe ] || continue ;; esac
      file -b "$f" 2>/dev/null | grep -q "Mach-O" || continue
      echo "    $(basename "$f") (+ entitlements)"
      sign_file "$f" --entitlements "$ENTITLEMENTS"
    done
  done
fi

# --- 3. Sign .app bundle ---
if [ -n "$EMULATOR_REVIEWED_SOURCE_SHA" ]; then
  "${BUN_EXECUTABLE:-bun}" "$SIGNING_SCRIPTS_DIR/../projects/keepkey-vault/scripts/write-emulator-signing-receipt.ts" --record "$EMULATOR_LIBRARY" "$EMULATOR_REVIEWED_SOURCE_SHA"
fi
echo "  Signing .app bundle..."
sign_file "$APP_PATH" --entitlements "$ENTITLEMENTS"

# --- 4. Verify ---
echo "  Verifying signature..."
codesign --verify --deep --strict "$APP_PATH"

# --- 5. Spot-check: bun MUST have allow-jit ---
BUN_BIN="$MACOS_DIR/bun"
if [ -f "$BUN_BIN" ]; then
  ENTITLEMENTS_OUT="$(codesign -d --entitlements :- "$BUN_BIN" 2>&1 || true)"
  if echo "$ENTITLEMENTS_OUT" | grep -q "invalid entitlements blob"; then
    echo ""
    echo "FATAL: bun binary has an invalid entitlements blob."
    echo "macOS will ignore invalid entitlements, causing SIGTRAP crashes."
    echo "$ENTITLEMENTS_OUT"
    exit 1
  fi
  if ! echo "$ENTITLEMENTS_OUT" | grep -q "allow-jit"; then
    echo ""
    echo "FATAL: bun binary is missing allow-jit entitlement!"
    echo "This will cause SIGTRAP crashes at runtime."
    echo "Check that entitlements.plist contains com.apple.security.cs.allow-jit"
    exit 1
  fi
  echo "  bun: allow-jit confirmed"
fi

echo "  Signing complete."
