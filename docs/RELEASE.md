# KeepKey Desktop release

**One release owner on the Mac controls publication.** CI stages Linux. The Mac and Windows operators sign and test their own builds. A second operator reviews the complete set. No one publishes from the GitHub UI. A green build or a signed Git tag is only an intermediate step.

Run commands from the clean release checkout. Use the official repository (`public` in the examples). `make release-status` lists missing files without changing GitHub. A missing draft can also mean the account lacks repository write access.

## 1. Prepare one commit

1. Start with reviewed `develop`, or an explicitly approved maintenance base plus reviewed fixes. Use a fresh patch version for any replacement of public binaries. Start `release/X.Y.Z`, update only the version in `projects/keepkey-vault/package.json` and write `docs/release-notes/vault-X.Y.Z-draft.md`. Commit the reviewed changes before pushing. Use the actual three-part version below.
2. Review [pins](submodule-pinning-sop.md), lock changes, package sources, install hooks and current dependency advisories before installing from trusted locks. Keep the [certified emulator](emulator-release-sop.md) separate from firmware. Run the release tests and record the dependency review and bundle audit. In the signed-in Mac session check Developer ID and notary access with `make notary-check`. Keep credentials out of source, CI and logs.
3. Run the live preflight. Stop on failure. After the owner approves starting CI, push just the release branch.

```sh
v=$(node -p "require('./projects/keepkey-vault/package.json').version")
test "$(git branch --show-current)" = "release/$v" &&
  make preflight &&
  git push --no-follow-tags --no-recurse-submodules -u public "release/$v"
```

## 2. Check CI and sign the tag

Run `make release-check-arm` on the Apple Silicon Mac while GitHub builds Intel, Windows and Linux. Put GitHub’s host Bun version (`BUN_VERSION` in `.github/workflows/build.yml`) first in `PATH`. Use this same checkout for the tag, Mac uploads and release review.

**Disconnect physical KeepKeys for this check.** The packaged app can request a public address from a connected device before it switches to the emulator. Allow about 30 minutes. Reconnect the test device for physical qualification in step 3.

The command makes a clean clone of the commit and builds the unsigned app. It runs unit, localization, PIN, Zcash and bundle checks, then briefly opens the app with a throwaway wallet. It records a pass in `artifacts/release/vX.Y.Z/<commit>/arm-check.json`. The tag check, Mac uploads, `make release-ready` and `make prerelease` require that result for the current commit. A source change requires a fresh check.

**Before pushing PIN, emulator or Zcash changes**, run `make test-emu-certified` on a Mac with the [pinned emulator](emulator-release-sop.md) staged. Pull requests run Linux tests. The full local release check includes the emulator tests again.

Wait for the release branch **push** build, including native Intel startup and the Windows signing rehearsal. CI creates a **HOLD** draft with exactly six Linux files. Raw signing inputs stay in Actions. The owner runs the following once on the verified commit.

```sh
make release-tag-check &&
  git tag -s "v$v" -m "KeepKey Desktop $v" HEAD &&
  git verify-tag "v$v" &&
  git push --no-follow-tags --no-recurse-submodules public "refs/tags/v$v"
```

If interrupted, inspect the tag before resuming. Never force, recreate or move it. Freeze the branch and build inputs. A new build after tagging needs a new version.

## 3. Sign and test in parallel

| Operator | Work on this exact tag | Return to release owner |
|---|---|---|
| [Mac](SIGNING.md) | Qualify the local ARM candidate with a physical KeepKey. Run `make build-signed SMOKE_PACKAGED_PIN=1`, test the installed DMG, then `make upload-dmg`. Run `make sign-release-intel` using the native CI input. Keep both sets of local outputs. | Both signature and notarization results, physical test, Intel CI run and input hash |
| [Windows](WINDOWS-BUILD-AND-SIGN.md#a-release-sign-githubs-build) | On the token PC run `python -I scripts\sign_windows_release.py` from a clean checkout of the signed tag. Test the draft EXE including Smart App Control on an enforcement machine. | The printed `WINDOWS_SHA256`, Authenticode, timestamp, installer and runtime results |
| Linux tester | Download the draft AppImage and Debian package. Check installation, launch, relaunch and device detection on supported x64 systems. | OS versions, file hashes and results |

Stop if any platform fails. Preserve the evidence. Never upload an unsigned substitute or patch a public asset. For an interrupted draft upload, compare the exact files with the owner and resume only missing verified files.

## 4. Review, then prerelease

On the signing Mac run `make release-ready WINDOWS_SHA256=<digest-from-token-PC>` with the actual hex digest. This is the only normal checksum step. It verifies the source, tag, workflow, both local Mac outputs, the Windows digest and Linux provenance. It downloads and checks the files, prepares the four checksum lists in the private draft and verifies **19 files** in total. The breakdown is eight Mac files, one EXE, six Linux files and four checksum lists. A matching rerun is read only on GitHub.

The owner and second operator review `artifacts/release/vX.Y.Z/<commit>/notes.md`, `review.json`, the audit records and device results. Record who tested what, on which OS, at what time, against which digest, and the second operator’s approval of the printed review ID. Keep private logs, device identifiers and credentials out of Git and release notes.

**Only with explicit owner approval**, run `make prerelease APPROVE=<review-id> REVIEWER=<second-operator-login>`. The reviewer login records the owner’s attestation of independent approval. The command checks the reviewed snapshot again, publishes that draft as a prerelease, confirms Latest stayed put and rechecks all public downloads. If the connection drops, inspect GitHub first. Once public, use `make release-verify` to retry verification without publishing again.

## 5. Qualify the public downloads

Check version-pinned keepkey.com downloads on both Macs, Windows and Linux. Compare hashes with the review. Record clean install, upgrade and relaunch, including Defender results on the Windows test PCs. Any release problem stops promotion. Mark affected downloads and issue an advisory with the owner. Preserve originals for analysis and cut a new version for binary changes.

Stable promotion requires **separate owner approval** after the public tests. Use the same assets, replace the prerelease title and notes with tested results, then verify Latest and download hashes again. Use reviewed PRs from the release branch to `master` and from `master` to `develop`. No direct push to either.

See the [1.7.11 retrospective](release-notes/vault-1.7.11-retro.md) for the failure this process addresses.
