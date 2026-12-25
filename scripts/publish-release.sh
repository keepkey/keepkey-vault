#!/usr/bin/env bash
# Publishes the draft as a pre-release, after the owner said so. First it makes sure that people
# download what was audited and built: the tag, this checkout and the draft are one commit, the macOS
# files are the ones signed on this Mac, and nobody touched the Linux files after GitHub built them.
# usage: [DRY_RUN=1] [WITHOUT_WINDOWS=1] scripts/publish-release.sh <version> <owner/repo> <artifacts dir>
set -euo pipefail
TAG=v$1 REPO=$2 DIR=$3
stop() { echo "ERROR: $*"; exit 1; }

COMMIT=$(git rev-parse HEAD)
test -z "$(git status --porcelain)" || stop "local changes in this checkout"
test "$(git rev-parse "$TAG^{commit}")" = "$COMMIT" || stop "$TAG is not the commit checked out here"
BUILT=$(gh run list --repo "$REPO" --workflow build.yml --commit "$COMMIT" --event push --status success \
  --limit 1 --json createdAt,updatedAt --jq '.[0] | "\(.createdAt) \(.updatedAt)"')
[[ $BUILT == 20* ]] || stop "GitHub has no successful build of this commit"
read -r START END <<< "$BUILT"

ASSETS=$(gh api "repos/$REPO/releases" --paginate --jq ".[] | select(.tag_name == \"$TAG\" and .draft and .target_commitish == \"$COMMIT\")
  | .assets[] | \"\(.digest | ltrimstr(\"sha256:\")) \(.created_at) \(.updated_at) \(.name)\"")
test -n "$ASSETS" || stop "no draft $TAG made from this commit"
NEED="KeepKey-Vault-$1-arm64.dmg KeepKey-Vault-$1-x86_64.dmg KeepKey-Vault-x86_64.AppImage SHA256SUMS.txt"
# 1.7.9 went out while the Windows box was still packing its installer.
test -n "${WITHOUT_WINDOWS:-}" || NEED+=" KeepKey-Vault-$1-win-x64-setup.exe"
for need in $NEED; do
  grep -q " $need\$" <<< "$ASSETS" || stop "$need is missing on the draft"
done
while read -r hash created updated name; do
  case $name in
    SHA256SUMS*) ;;  # make release-sums checks these
    *macos*|*.dmg) test "$hash" = "$(shasum -a 256 "$DIR/$name" | cut -d' ' -f1)" || stop "$name is not the file signed on this Mac" ;;
    *linux*|*.AppImage|*.deb) [[ ! $created < $START && ! $updated > $END ]] || stop "$name was uploaded outside the build run ($updated)" ;;
    *-win-x64-setup.exe) echo "Compare with the Windows box: $hash  $name" ;;
    *) stop "unexpected file $name" ;;
  esac
done <<< "$ASSETS"
DRY_RUN=1 scripts/release-sums.sh "$TAG" "$REPO" > /dev/null || stop "make release-sums does not pass"
echo "$(wc -l <<< "$ASSETS" | tr -d ' ') files checked, all from ${COMMIT:0:9}"
test -z "${DRY_RUN:-}" || exit 0
gh release edit "$TAG" --repo "$REPO" --draft=false --prerelease
