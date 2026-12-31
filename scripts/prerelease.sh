#!/usr/bin/env bash
# Publish the signed draft as a pre-release: every file present, checksums from the real bytes, never Latest.
# usage: scripts/prerelease.sh <version> [owner/repo]
set -euo pipefail
V=$1
REPO=${2:-keepkey/keepkey-vault}
TAG="v$V"
NOTES="docs/release-notes/vault-$V-draft.md"
stop() { echo "STOP: $*" >&2; exit 1; }

test -s "$NOTES" || stop "write $NOTES first"
COMMIT=$(git rev-parse -q --verify "$TAG^{commit}") || stop "tag $TAG first"

find_draft() {
  gh api "repos/$REPO/releases?per_page=100" --paginate \
    --jq ".[] | select(.tag_name == \"$TAG\") | \"\(.id) \(.draft) \(.target_commitish)\""
}
FOUND=$(find_draft)
ID=${FOUND%% *}
[ "$FOUND" = "$ID true $COMMIT" ] || stop "need exactly one draft of $TAG at $COMMIT, found: ${FOUND:-none}"

# v1.7.11 went public without its Mac installers.
WANT="KeepKey-Vault-$V-arm64.dmg KeepKey-Vault-$V-x86_64.dmg KeepKey-Vault-$V-win-x64-setup.exe
KeepKey-Vault-x86_64.AppImage keepkey-vault_${V}_amd64.deb linux-x64-keepkey-vault-Setup.tar.gz"
for p in linux-x64:keepkey-vault macos-arm64:keepkey-vault.app macos-x64:keepkey-vault.app; do
  WANT="$WANT stable-${p%%:*}-${p#*:}.tar.zst stable-${p%%:*}-update.json stable-${p%%:*}-update-v2.json"
done
HAVE=$(gh api "repos/$REPO/releases/$ID" --jq '.assets[] | select(.state == "uploaded" and .size > 0) | .name')
MISSING=
for f in $WANT; do grep -qxF "$f" <<<"$HAVE" || MISSING="$MISSING $f"; done
[ -z "$MISSING" ] || stop "the draft lacks:$MISSING"

"$(dirname "$0")/release-sums.sh" "$TAG" "$REPO"

gh api --method PATCH "repos/$REPO/releases/$ID" -F draft=false -F prerelease=true -f make_latest=false \
  -f name="KeepKey Desktop $TAG" -F body=@"$NOTES" --jq '"Published \(.html_url) prerelease=\(.prerelease)"'
