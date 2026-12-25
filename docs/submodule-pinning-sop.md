# Submodule Pinning SOP — KeepKey Vault v11

## Overview

The Vault release build depends on 4 git submodules under `modules/`. Each must
be pinned to a known-good commit on a well-defined branch before any release
branch is cut. Drift between submodule state and the pinned commit is the #1
source of "works on my machine" build failures.

`modules/keepkey-firmware` is intentionally not a Vault release gate. Do not
inspect, clean, checkout, reset, fetch, or re-pin it while preparing a Vault
release. Its branch, version, nested submodules, CI state, and gitlink drift are
outside the desktop release decision.

The emulator shipped inside Vault is a separate release artifact gate. A Vault
release must contain the approved `libkkemu` artifact set, but that requirement
never authorizes changing the firmware gitlink. See
[`docs/emulator-release-sop.md`](./emulator-release-sop.md).

## Submodule Inventory

| Module | Repo | Expected Branch | Purpose |
|--------|------|-----------------|---------|
| **hdwallet** | `keepkey/hdwallet` | `master` or `fix/vault-witness-parents-717` for Desktop 1.7.8 | HD wallet core and KeepKey adapter |
| **proto-tx-builder** | `BitHighlander/proto-tx-builder` | `main` | Cosmos/Thorchain/Maya TX builder (`@keepkey/proto-tx-builder`) |
| **device-protocol** | `keepkey/device-protocol` | `up/release-protocol` for 7.17 until upstream release | Vault and standalone HDWallet pin the same upstream Git commit |
| **electrobun** | `BitHighlander/electrobun` | `keepkey/launcher-env-uaf-fix` | Desktop framework (v1.18.1 + KeepKey launcher fixes). macOS launchers come from prebuilt cores, see below |

Ignored for Vault releases:

| Module | Repo | Purpose |
|--------|------|---------|
| **keepkey-firmware** | `BitHighlander/keepkey-firmware` | Firmware source and development fixtures. Never reconcile or re-pin it during a Vault release. The separately certified bundled emulator artifacts have their own gate. |

## Pre-Release Pinning Checklist

Run this BEFORE creating a `release/X.Y.Z` branch:

```bash
cd keepkey-stack/projects/keepkey-vault-v11

# 1. Fetch Vault release-gated submodules only
for mod in modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun; do
  git -C "$mod" fetch --all --prune 2>/dev/null || true
done

# 2. Check release-gated submodules
for mod in modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun; do
  pinned=$(git ls-tree HEAD "$mod" | awk '{print substr($3,1,12)}')
  actual=$(cd "$mod" && git rev-parse --short=12 HEAD)
  branch=$(cd "$mod" && git branch --show-current 2>/dev/null || echo "detached")
  dirty=$(cd "$mod" && git status --porcelain | wc -l | tr -d ' ')
  match="OK"; [ "$pinned" != "$actual" ] && match="DRIFT"
  echo "$mod: [$match] pinned=$pinned actual=$actual branch=$branch dirty=$dirty"
done
```

**All release-gated modules must show `[OK]` and `dirty=0` before cutting a
release branch. Do not include `modules/keepkey-firmware` in this check.**

```bash
# 3. Verify CI is green on every pinned commit
echo ""
echo "=== CI Status on Pinned Commits ==="
declare -A REPOS=(
  ["modules/hdwallet"]="keepkey/hdwallet"
  ["modules/proto-tx-builder"]="BitHighlander/proto-tx-builder"
  ["modules/device-protocol"]="keepkey/device-protocol"
  ["modules/electrobun"]="BitHighlander/electrobun"
)
for mod in "${!REPOS[@]}"; do
  repo="${REPOS[$mod]}"
  sha=$(cd "$mod" && git rev-parse HEAD)
  # Check GitHub check-runs on the pinned commit
  result=$(gh api "repos/$repo/commits/$sha/check-runs" --jq '
    if .total_count == 0 then "⚠️  NO CI"
    elif ([.check_runs[] | select(.conclusion == "failure")] | length) > 0 then "❌ FAILED: " + ([.check_runs[] | select(.conclusion == "failure") | .name] | join(", "))
    elif ([.check_runs[] | select(.conclusion == "success")] | length) == .total_count then "✅ ALL GREEN"
    else "⏳ PENDING: " + ([.check_runs[] | select(.conclusion != "success") | "\(.name):\(.status)"] | join(", "))
    end' 2>/dev/null || echo "⚠️  API error")
  echo "$mod ($repo): $result"
done
```

**CI gate rules:**
- ✅ ALL GREEN: proceed
- ⏳ PENDING: wait for completion
- ❌ FAILED: STOP — do not release with failing CI on any submodule
- ⚠️ NO CI: acceptable only for repos documented without workflows; it is not
  acceptable for `keepkey/device-protocol`

**Current CI coverage:**

| Repo | Workflows | Notes |
|------|-----------|-------|
| keepkey/hdwallet | CI on PRs and pushes to `master` | Vault's Linux test job also builds and runs the pinned standalone HDWallet suite before installing Vault. Verify that job and the Vault host contracts. A preview check alone provides no build or test coverage. |
| BitHighlander/proto-tx-builder | none on the pin | Accepted (`PREFLIGHT_NO_CI_OK` in the Makefile). Vault CI builds it |
| keepkey/device-protocol | Protocol CI | Require green checks on the exact commit available from the canonical upstream branch. |
| BitHighlander/electrobun | none on the pin | Accepted (`PREFLIGHT_NO_CI_OK`). Vault CI's Intel smoke test boots the packaged app |

## Per-Module Rules

### hdwallet (`keepkey/hdwallet`)

- Pin to `keepkey/hdwallet` on `master`. For Desktop 1.7.8 use the reviewed
  [integration branch](./qa/desktop-1.7.8.md#reproduce-the-candidate) on the
  same upstream repository. Check for fixes on `master` in either case.
- Retain the lodash/rxjs removal commit (`179c5668`).
- Verify the exact HDWallet gitlink with a clean standalone install and the Vault
  host/submodule contract suite.

### proto-tx-builder (`BitHighlander/proto-tx-builder` `main`)

- Must be on `main` HEAD
- Stay on the fork. `keepkey/proto-tx-builder` calls `createFeegrantAminoConverters`,
  which the `@cosmjs/stargate` 0.28.13 shipped in the app does not export (it is
  misspelled "Freegrant"); the fork's `f12f8c3` falls back. Upstream passes unit
  tests but breaks every Cosmos/THORChain/Maya/Osmosis signature in the packaged
  app. Moving upstream needs that fallback upstream first.
- Verify: `cd modules/proto-tx-builder && git log --oneline origin/main -1`

### device-protocol (`keepkey/device-protocol`)

While firmware 7.17 awaits upstream release, use the head of
[`up/release-protocol`](https://github.com/keepkey/device-protocol/tree/up/release-protocol).
[PR #127](https://github.com/keepkey/device-protocol/pull/127) stays open for
firmware upstreaming. Desktop can pin the upstream commit now.

1. Resolve the branch head with
   `git ls-remote --exit-code https://github.com/keepkey/device-protocol refs/heads/up/release-protocol`.
   Pin that full 40-character SHA in Vault's `modules/device-protocol` gitlink.
   Keep the same upstream URL and branch in `.gitmodules`.
2. In `keepkey/hdwallet`, set `@keepkey/device-protocol` in
   `packages/hdwallet-keepkey/package.json` and the root `yarn.lock` to
   `https://github.com/keepkey/device-protocol.git#<full SHA>`. Use that same SHA
   for the resolved Git dependency. Avoid floating branch references and
   npm aliases to a fork.
3. Pin Vault's `modules/hdwallet` to the reviewed HDWallet commit. In `bun.lock`,
   the three KeepKey adapter records declare the Git source from step 2.
   Vault's direct dependency, override and resolved nested protocol entries
   must all use `file:../../modules/device-protocol`. Check them after lockfile
   regeneration with a fresh `bun install --frozen-lockfile`.
4. Run `make preflight` from Vault. It verifies the live protocol head and the
   HDWallet manifest and lock. If the branch advances before release, review
   the changes, update both pins together and rerun the checks. Reproduce a
   prior build with its recorded gitlinks.

**Verify generated bindings** in a clean checkout. On macOS or Linux, build
`modules/device-protocol/lib` with `make device-protocol-build`. Install standalone
HDWallet with `yarn install --frozen-lockfile`. Compare the generated protocol
files resolved by the KeepKey adapter with the submodule build. Check both
consumers with the [candidate tests](./qa/desktop-1.7.8.md) and verify the
same capability and message IDs in the packaged backend. Compiled HDWallet
JavaScript can be identical with different runtime bindings.

**Windows** uses `lib/` generated on Linux from the same protocol gitlink.
Stage those files before compiling HDWallet and bundling Vault, as in the
[build workflow](../.github/workflows/build.yml). The Windows production script
calls [the HDWallet installer](../scripts/install-windows-hdwallet.mjs) to
provide the generated package to Yarn and compare its installed files byte
for byte. An earlier plain Yarn install would invoke the Git dependency's
`prepare` step, whose protoc plugins require a Unix build environment.

After the firmware release and upstream merge, move the canonical branch
back to `master` in the next candidate. Update the checks and pins together.
If switching to a published package, compare its generated bindings and
protocol definitions with a build of the exact upstream commit. Only the
package name and version may differ.

### keepkey-firmware (ignored for Vault releases)

- Not a desktop Vault release gate.
- Do not run firmware status, version, branch, behind/ahead, CI, or recursive
  nested-submodule checks during Vault release prep.
- Never checkout, reset, clean, fetch, merge, or re-pin this submodule to make a
  Vault release pass.
- A missing or incorrect bundled emulator stops the Vault release at the
  emulator artifact gate; it is not repaired by changing this gitlink.
- Firmware changes and emulator artifact production happen in their own
  workflow, outside the Vault release procedure.

### electrobun (`BitHighlander/electrobun` `keepkey/launcher-env-uaf-fix`)

- Pin to `keepkey/launcher-env-uaf-fix` (v1.18.1 + 4 launcher fixes). In a local
  clone `origin` may be upstream blackboardsh; the fork is a separate remote.
- macOS launchers do NOT come from this pin: arm64 uses the certified core in
  `emulator-bundle/manifest.json`, Intel uses `electrobun-x64-core-v7`
  (`X64_CORE_TAG` in build.yml). The pin builds Linux and Windows.
- Before publishing a new Intel core (`make publish-electrobun-x64-core`), merge
  `af641fab` ("avoid Intel macOS path join crash", on `launcher-env-lifetime`)
  into the pinned branch: without it Zig 0.13 miscompiles the launcher for x86_64.
- Upstream is now v2 (launcher rewritten); moving there is a migration, not a re-pin.

## CRITICAL: Check for Upstream Fixes Before Release

**Lesson learned (2026-04-03):** hdwallet was pinned to `9b7b98af` while master
had moved to `92ea4dae` with critical transport fixes (Osmosis/Ethereum/Binance
message type registration). The vault shipped with a broken Osmosis address
derivation for months because the pin wasn't updated.

**Before every release, check every Vault release-gated submodule for commits
behind upstream:**

```bash
echo "=== Commits behind canonical branches ==="
for pair in \
  "modules/hdwallet|master" \
  "modules/proto-tx-builder|main" \
  "modules/device-protocol|up/release-protocol" \
  "modules/electrobun|keepkey/launcher-env-uaf-fix"; do
  mod=${pair%%|*}
  branch=${pair##*|}
  (cd "$mod" && git fetch origin "$branch" 2>/dev/null)
  behind=$(cd "$mod" && git rev-list --count HEAD..origin/"$branch" 2>/dev/null)
  if [ "$behind" -gt 0 ]; then
    echo "⚠️  $mod: $behind commits behind origin/$branch"
    (cd "$mod" && git log --oneline HEAD..origin/"$branch")
  else
    echo "✅ $mod: up to date with origin/$branch"
  fi
  echo ""
done
```

**If ANY release-gated submodule is behind, review the missing commits.** Bug fixes and
transport/protocol changes MUST be pulled before release. Feature commits
can be deferred if they introduce risk.

**This check is separate from the pinning check.** A submodule can show `[OK]`
(pinned commit matches checkout) while being behind upstream (pinned to an
old commit). Both checks must pass.

## How to Re-Pin a Submodule

```bash
# 1. Enter the submodule and checkout the desired commit/branch
cd modules/<name>
git checkout <branch>
git pull

# 2. Return to vault root and stage the new pin
cd ../..
git add modules/<name>
git commit -m "chore: pin <name> to <branch> HEAD (<short-hash>)"
```

## How to Verify Pinning After Checkout

```bash
git submodule update --init modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun
git submodule status modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun
# No '+' prefix = pinned commit matches checkout
# '+' prefix = DRIFT — submodule is on a different commit than pinned
```

## Integration with Release Process

The release skill (`~/.claude/skills/keepkey-vault-release/SKILL.md`) Step 1 (Pre-flight
Checks) must include the pinning checklist above. The release branch MUST NOT be
created until all release-gated submodules show `[OK]` and `dirty=0`.

### Release Branch Gate

Before `git checkout -b release/X.Y.Z develop`:

1. Run the pinning checklist (all OK, all clean)
2. **Run the canonical-branch-behind check** — review and pull any bug fixes
3. Verify Vault and standalone HDWallet pin the same canonical protocol head and resolve matching generated bindings.
4. Verify `electrobun` is on the configured BitHighlander release branch HEAD
5. Verify the HDWallet gitlink is available from the reviewed branch on `keepkey/hdwallet`.
6. Do not inspect or modify `modules/keepkey-firmware`.
7. Run the bundled emulator artifact gate in `docs/emulator-release-sop.md`.
8. Before installing dependencies, complete the [npm malware audit](npm-malware-audit.md).
   Refresh all heads, run `make audit-npm-release` and review the hook changes.
   Repeat on the final release commit and after any pin or lock change.
9. Run `make build-stable` to confirm the build succeeds with the reviewed pins.

### Post-Release

After release is published:
- Do NOT update submodule pins on the release branch
- Feature-branch submodule updates go to `develop` only
- If a hotfix requires a submodule change, document it in the release notes

## Historical pins (2026-10-28, v1.6.7)

For the 7.17 protocol and Desktop 1.7.8, see the [candidate pins](./qa/desktop-1.7.8.md#reproduce-the-candidate).

| Module | Pinned To | Branch | Status |
|--------|-----------|--------|--------|
| hdwallet | `b9dadcfd` | keepkey `master` | head of master, CI 5/5 |
| proto-tx-builder | `f12f8c39` | BitHighlander `main` | fork kept (see above), no CI |
| device-protocol | `bd340910` | keepkey `master` | head of master, CI 10/10; npm `@bithighlander/device-protocol@7.20.0` byte-identical except name/version |
| electrobun | `7a9bc757` | BitHighlander `keepkey/launcher-env-uaf-fix` | no CI; Intel core v7 separate |

Require `make preflight` to end with "ALL GATES PASSED" and record the
standalone and packaged verification results separately.

`modules/keepkey-firmware` is intentionally omitted. Its pin is not inventory
for a Vault release and must not be changed by this SOP.
