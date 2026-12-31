# Desktop build dependency pins

Follow [RELEASE.md](RELEASE.md) for the release order. The repository gitlinks, manifests and live preflight govern the version being built.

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
| **hdwallet** | `keepkey/hdwallet` | Reviewed pin including current `master` | HD wallet core and KeepKey adapter |
| **proto-tx-builder** | `BitHighlander/proto-tx-builder` | `main` | Cosmos/Thorchain/Maya TX builder (`@keepkey/proto-tx-builder`) |
| **device-protocol** | `keepkey/device-protocol` | `up/release-protocol` for 7.17 until upstream release | Vault and standalone HDWallet pin the same upstream Git commit |
| **electrobun** | `keepkey/electrobun` | `keepkey/2.x` | Pinned Electrobun source and release devkits |

Ignored for Vault releases:

| Module | Repo | Purpose |
|--------|------|---------|
| **keepkey-firmware** | `BitHighlander/keepkey-firmware` | Firmware source and development fixtures. Never reconcile or re-pin it during a Vault release. The separately certified bundled emulator artifacts have their own gate. |

## Before pushing

Use a clean release worktree. Initialize just the build modules and the nested codec checkout.

```sh
make submodules
git -C modules/proto-tx-builder submodule update --init osmosis-frontend
```

Run `make preflight` after the build inputs are ready and again on the final commit.
It checks the pins, local changes, current canonical heads, hosted checks, emulator, artifacts,
host contracts and TypeScript. Missing network evidence is a stop. Record the four exact gitlinks,
nested Osmosis SHA and results. Resolve drift in a reviewed change before tagging.

**Current CI coverage:**

| Repo | Workflows | Notes |
|------|-----------|-------|
| keepkey/hdwallet | CI on PRs and pushes to `master` | Vault's Linux test job also builds and runs the pinned standalone HDWallet suite before installing Vault. Verify that job and the Vault host contracts. A preview check alone provides no build or test coverage. |
| BitHighlander/proto-tx-builder | none on the pin | Accepted (`PREFLIGHT_NO_CI_OK` in the Makefile). Vault CI builds it |
| keepkey/device-protocol | Protocol CI | Require green checks on the exact commit available from the canonical upstream branch. |
| keepkey/electrobun | CI on the release pin | Require its checks and the Desktop native Intel smoke test. |

## Per-Module Rules

### hdwallet (`keepkey/hdwallet`)

- Pin a reviewed commit from `keepkey/hdwallet` that includes current `master` and resolves the same protocol commit as Desktop. The 1.7.12 maintenance branch keeps the reviewed `fix/vault-1.7.11-protocol` pin.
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

### Electrobun

Use the `keepkey/2.x` head in `keepkey/electrobun`. Keep the devkit built from this pin and its SHA-256 manifest with the release evidence. Require all native helpers to respect the deployment floor. Use [Mac signing and verification](SIGNING.md) for the final package.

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

## Release freeze

Resolve all dependency changes before signing the tag. Never move a tagged branch to update a dependency. Apply later fixes on a new candidate and bring them back to `develop` through review.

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
