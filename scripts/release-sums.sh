#!/usr/bin/env bash
# Regenerate a release's checksum files from the bytes it actually serves:
# SHA256SUMS.txt (every shippable file) and one SHA256SUMS-<platform>.txt per
# platform that has files (macos, linux-x64, windows). Checks every line
# against GitHub's own asset digest, uploads them, and deletes any other
# SHA256SUMS-*.txt on the release, so no checksum file can outlive the bytes
# it describes (v1.7.6's -linux-x64 file listed a Linux build that had been
# replaced).
#
# CI starts the draft with Linux downloads. The Mac signing targets add
# their own archives, manifests and installers before the final checksum pass.
# `make sign-release-intel` runs this; run it again after the Windows installer
# is uploaded.
#
# It uploads only into a draft. The one published-release use, adding the
# Windows installer's line after publishing, needs ALLOW_PUBLISHED=1.
#
# A changed hash in an existing per-platform file stops the run. Run DRY_RUN
# first, then set ACCEPT_CHANGED to the platforms whose files were rebuilt on
# purpose (e.g. ACCEPT_CHANGED=linux-x64); any other change still stops it.
#
# usage: [DRY_RUN=1] [ALLOW_PUBLISHED=1] [ACCEPT_CHANGED="<platform> ..."] scripts/release-sums.sh <tag> [owner/repo]
set -euo pipefail
TAG=$1
REPO=${2:-keepkey/keepkey-vault}

# Drafts have no tag yet, so find the release by tag_name in the list.
release_draft_state() {
  gh api "repos/$REPO/releases" --paginate --jq ".[] | select(.tag_name==\"$TAG\") | .draft"
}
DRAFT=$(release_draft_state)
if [ "$DRAFT" != true ] && [ -z "${DRY_RUN:-}" ] && [ -z "${ALLOW_PUBLISHED:-}" ]; then
  echo "ERROR: $TAG on $REPO is missing or not a draft; refusing to replace its checksum files."
  echo "If the release is published and only the Windows installer was added, rerun with ALLOW_PUBLISHED=1."
  exit 1
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Drafts have no tag yet, so find the release by tag_name in the list.
gh api "repos/$REPO/releases" --paginate \
  --jq ".[] | select(.tag_name==\"$TAG\") | .assets[] | \"\(.digest // \"\" | sub(\"sha256:\";\"\"))  \(.name)\"" \
  > "$WORK/digests"
# Electrobun 2.x names stable installers without the channel prefix
# (linux-x64-keepkey-vault-Setup.tar.gz); update manifests are metadata, not listed.
# Never use a missing digest as a field separator. Preserve the asset name
# even when GitHub hasn't finished processing it. Reject duplicate, unsafe
# or ambiguous names before any upload or deletion.
LC_ALL=C awk '
  {
    name = $0
    sub(/^[^ ]*  /, "", name)
    if (name == $0 || name !~ /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/ || seen[name]++) {
      print "ERROR: invalid or duplicate release asset name" > "/dev/stderr"; exit 1
    }
    if (name !~ /\.(dmg|exe|AppImage|deb)$|^stable-.*\.(tar\.zst|tar\.gz)$|-Setup\.tar\.gz$/) next
    if (length($1) != 64 || $1 ~ /[^a-f0-9]/ || NF != 2) {
      print "ERROR: missing or malformed GitHub digest for " name > "/dev/stderr"; exit 1
    }
    print name
  }' "$WORK/digests" > "$WORK/shippable"
NAMES=$(sort "$WORK/shippable")
test -n "$NAMES" || { echo "ERROR: no shippable assets on $TAG"; exit 1; }

# An unsigned CI input used to share the Intel updater's filename. Never
# describe a lone Mac archive as a release download, even for a dry run.
# Each architecture ships independently. The signing SOP verifies signatures.
for arch in arm64 x64; do
  prefix="stable-macos-$arch"
  archive="$prefix-keepkey-vault.app.tar.zst"
  grep -qxF "$archive" "$WORK/shippable" || continue
  dmg_arch=$arch
  [ "$arch" != x64 ] || dmg_arch=x86_64
  for file in "KeepKey-Vault-${TAG#v}-$dmg_arch.dmg" "$prefix-update.json" "$prefix-update-v2.json"; do
    awk -v f="$file" '$2 == f { found = 1 } END { exit !found }' "$WORK/digests" || {
      echo "ERROR: $archive is missing its companion $file. Verify the signed Mac uploads before regenerating checksums."
      exit 1
    }
  done
done

DOWNLOADS=()
for name in $NAMES; do
  DOWNLOADS+=("$name")
  for attempt in 1 2 3; do
    gh release download "$TAG" --repo "$REPO" --pattern "$name" --dir "$WORK/files" --clobber && break
    [ "$attempt" = 3 ] && { echo "ERROR: could not download $name"; exit 1; }
    sleep $((attempt * 5))
  done
done
(cd "$WORK/files" && shasum -a 256 -- "${DOWNLOADS[@]}" > ../SHA256SUMS.txt)

# Every shippable file belongs to exactly one platform file. A name no pattern
# knows stops the run, so a new platform cannot ship without its checksums.
PLATFORMS="macos linux-x64 windows"
platform_pattern() {
  case $1 in
    macos) echo '\.dmg$|^stable-macos-' ;;
    linux-x64) echo '(x86_64|x64)\.AppImage$|_amd64\.deb$|^linux-x64-|^stable-linux-x64-' ;;
    windows) echo '\.exe$|^stable-win-' ;;
  esac
}
for name in $NAMES; do
  owners=0
  for p in $PLATFORMS; do
    printf '%s\n' "$name" | grep -qE "$(platform_pattern "$p")" && owners=$((owners + 1))
  done
  test "$owners" = 1 || { echo "ERROR: $name matches $owners platform checksum files; update platform_pattern in $0"; exit 1; }
done
UPLOAD=("$WORK/SHA256SUMS.txt")
for p in $PLATFORMS; do
  RE=$(platform_pattern "$p") awk '$2 ~ ENVIRON["RE"]' "$WORK/SHA256SUMS.txt" > "$WORK/SHA256SUMS-$p.txt"
  if [ -s "$WORK/SHA256SUMS-$p.txt" ]; then
    UPLOAD+=("$WORK/SHA256SUMS-$p.txt")
  else
    rm "$WORK/SHA256SUMS-$p.txt"
  fi
done
# Per-platform files already on the release that this run did not rebuild.
STALE=$(awk '$2 ~ /^SHA256SUMS-.*\.txt$/ {print $2}' "$WORK/digests" | while read -r f; do
  test -f "$WORK/$f" || echo "$f"
done)

# The downloaded bytes must hash to GitHub's digest before anything is published.
test "$(awk '{ print $2 }' "$WORK/SHA256SUMS.txt")" = "$NAMES" || {
  echo "ERROR: incomplete checksum coverage"; exit 1
}
bad=0
while read -r hash name; do
  grep -qxF "$hash  $name" "$WORK/digests" || { echo "MISMATCH: $name"; bad=1; }
done < "$WORK/SHA256SUMS.txt"
test "$bad" = 0 || { echo "ERROR: downloaded bytes do not match GitHub's asset digests; nothing uploaded"; exit 1; }

# An existing per-platform file is a record made where the bytes were built
# (the Windows one comes from the signing machine). If a file it lists now
# hashes differently, the bytes on the release changed: say so, and replace the
# record only when ACCEPT_CHANGED names that platform (a deliberate rebuild).
# A file that is simply no longer listed is reported but does not stop the run.
changed=0
for p in $PLATFORMS; do
  f=SHA256SUMS-$p.txt
  test -f "$WORK/$f" || continue
  awk -v f="$f" '$2 == f { found = 1 } END { exit !found }' "$WORK/digests" || continue
  gh release download "$TAG" --repo "$REPO" --pattern "$f" --dir "$WORK/old" --clobber
  LC_ALL=C awk -v f="$f" 'NR == FNR { now[$2] = $1; next }
    # Windows writes a BOM and CRLF. A line starts with its hash, so drop
    # whatever precedes the first hex digit (the BOM, as bytes or as a character).
    { sub(/^[^0-9a-fA-F]+/, ""); sub(/\r$/, "") }
    NF == 0 { next }
    !($2 in now) { print "DROPPED " f ": " $2 " is no longer listed"; next }
    now[$2] != $1 { print "CHANGED " f ": " $2 " now hashes to " now[$2] " (was " $1 ")" }' \
    "$WORK/$f" "$WORK/old/$f" > "$WORK/report-$p"
  cat "$WORK/report-$p"
  if grep -q '^CHANGED ' "$WORK/report-$p"; then
    case " ${ACCEPT_CHANGED:-} " in
      *" $p "*) echo "ACCEPTED: $f changes (ACCEPT_CHANGED)" ;;
      *) changed="$changed $p" ;;
    esac
  fi
done
if [ "$changed" != 0 ] && [ -z "${DRY_RUN:-}" ]; then
  echo "ERROR: the release's bytes no longer match its per-platform checksum files (CHANGED above); nothing uploaded."
  echo "If those platforms were rebuilt on purpose, run: ACCEPT_CHANGED=\"${changed#0 }\" make release-sums VERSION=${TAG#v}"
  exit 1
fi

if [ -n "${DRY_RUN:-}" ]; then
  for f in "${UPLOAD[@]}"; do echo "== $(basename "$f")"; cat "$f"; done
  for f in $STALE; do echo "== would delete $f"; done
  echo "DRY_RUN: verified, nothing uploaded"
  exit 0
fi
# Downloading every platform can take minutes. A draft may have gone public.
if [ "$DRAFT" = true ] && [ "$(release_draft_state)" != true ]; then
  echo "ERROR: $TAG is no longer a draft. No checksums uploaded."
  exit 1
fi
gh release upload "$TAG" --repo "$REPO" --clobber "${UPLOAD[@]}"
for f in $STALE; do gh release delete-asset "$TAG" "$f" --repo "$REPO" --yes; done
echo "Uploaded to $TAG: $(for f in "${UPLOAD[@]}"; do basename "$f"; done | tr '\n' ' ')($(wc -l < "$WORK/SHA256SUMS.txt" | tr -d ' ') files, all match GitHub's digests)${STALE:+; deleted: $STALE}"
