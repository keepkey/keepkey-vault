# macOS Release Signing SOP

This is the production procedure for KeepKey Vault macOS releases. Signing,
notarization, and checksum verification prove artifact identity; they do not
prove that an application can execute. Structural and runtime verification are
separate mandatory gates.

The order of all release steps is in [Vault malware audit](npm-malware-audit.md#release-steps). This
page explains the macOS part of it.

The supported deployment target is macOS 13.0 or later for both Apple Silicon
and Intel. Changing that floor is a product decision and must not be folded into
an emergency packaging repair.

## Stop conditions

Do not sign or publish a macOS artifact when any of these is true:

- the [npm malware audit](npm-malware-audit.md) is missing, stale, offline, incomplete or blocked
- an installed package, lifecycle hook or runtime version remains unexplained
- the complete application bundle has not passed `audit-macos-bundle.sh`;
- any Mach-O file lacks the advertised architecture;
- any Mach-O file requires a newer macOS than the declared release floor;
- the architecture's `node-hid` native prebuild is absent;
- the Electrobun core provenance, version, or SHA-256 is unknown;
- the packaged backend has not been launched on the target architecture;
- Apple Silicon has not passed a physical KeepKey connection test;
- the source commit, submodule pins, release version, and draft tag disagree;
- notarization, stapling, Gatekeeper assessment, or post-upload hashes fail.
- the configured Developer ID identity is not present in the active keychains.

If an architecture fails, withhold that architecture. Never publish a known-bad
binary merely because the other architecture is ready.

## Architecture contract

| Artifact | Required architecture | Deployment ceiling | Runtime test |
| --- | --- | --- | --- |
| `*-arm64.dmg` | every required Mach-O contains `arm64` | 13.0 | Apple Silicon Mac + device |
| `*-x86_64.dmg` | every required Mach-O contains `x86_64` | 13.0 | Native Intel CI |

Universal native libraries are acceptable when they contain the required
slice. Thin binaries for the other architecture are not.

The Intel application is currently derived from the ARM-built application.
Consequently, the source application must retain both Darwin `node-hid`
prebuilds until the two architecture-specific artifacts have been assembled.
The conversion must audit the complete result, not only `launcher` and `bun`.

## 1. Prepare the release commit

1. Work from a clean release branch based on the intended `develop` commit.
2. Confirm `projects/keepkey-vault/package.json` contains the intended version.
3. Confirm all submodule gitlinks point to reviewed canonical commits.
4. Before installing anything, [refresh all heads and review repository access](npm-malware-audit.md).
   Run `make audit-npm-release` and review dependency and hook changes.
5. After a pass, run `make release-install` and `make preflight` in the clean checkout.
6. Record the commit, submodule SHAs and npm reports in the release evidence.
7. Do not create a public release yet. The signed tag follows when the owner approves the commit,
   before anything gets signed.

## 2. Prepare and pin the Intel Electrobun core

The Intel core must be immutable and reproducible. Do not overwrite an existing
`electrobun-x64-core-vN` asset. Increment the tag for every rebuild and record:

- Electrobun source commit;
- Bun version and download SHA-256;
- build-host macOS and Xcode versions;
- deployment target;
- SHA-256 of the resulting core archive;
- architecture and minimum-OS report for every included Mach-O file.

Build the candidate with `make build-electrobun-x64-core`.

Before publishing it, verify `launcher`, `bun`, `extractor`,
`libNativeWrapper.dylib`, and `libasar.dylib`. Helper executables used by the
packaged application must either have x86_64 builds or be removed from the
Intel bundle. A vendored `libasar.dylib` is not trusted solely because its file
name contains `x64`; its load commands must pass the macOS 13 ceiling.

Only after review, publish a new, never-before-used core tag and update the
workflow to its exact tag and SHA-256. Asset replacement with `--clobber` is
forbidden for production core inputs.

## 3. Build unsigned candidates

Push the release branch and allow CI to assemble unsigned candidates. CI must
run this gate against each final application before packaging:

```bash
scripts/audit-macos-bundle.sh /path/to/keepkey-vault.app arm64 13.0
scripts/audit-macos-bundle.sh /path/to/keepkey-vault.app x86_64 13.0
```

The audit recursively checks Mach-O architecture and minimum OS versions, plus
the architecture-specific node-hid prebuild. A failed audit is a release
failure, not a warning.

The required `intel-smoke` job runs on GitHub's native `macos-15-intel`
runner. It imports the packaged node-hid module using the packaged Bun runtime
and launches the packaged application. This catches architecture, dyld, native
module, and immediate-startup failures. The physical KeepKey connection test
runs on Apple Silicon.

## 4. Sign locally

Signing credentials live in `.env` and must never be committed:

| Variable | Purpose |
| --- | --- |
| `ELECTROBUN_DEVELOPER_ID` | Developer ID certificate name |
| `ELECTROBUN_TEAMID` | Apple Team ID |
| `ELECTROBUN_APPLEID` | notarization Apple ID |
| `ELECTROBUN_APPLEIDPASS` | app-specific password |

Run `make sign-check`, then use:

- Intel CI artifact: `make sign-release-intel`
- locally built Apple Silicon artifact: `make build-signed`

`_sign-one-dmg` performs the structural audit before signing and again after
signing. `scripts/sign-macos-app.sh` signs native code inside-out and gives the
Bun runtime the JIT entitlements it requires. Never invoke `codesign --deep` as
a substitute for the signing script.

The entitlement set is in `projects/keepkey-vault/entitlements.plist`. Bun must
retain `com.apple.security.cs.allow-jit`. Camera authorization comes from
`NSCameraUsageDescription`; do not add the sandbox camera entitlement.

## 5. Verify the signed artifacts

On Apple Silicon:

1. Mount the final arm64 DMG on the physical Mac.
2. Copy Vault to `/Applications` and launch that exact copy.
3. Confirm the backend reaches ready state with no native-module error.
4. Connect a real KeepKey and confirm enumeration plus a non-signing public-key
   or address operation.
5. Quit and relaunch once with the device already attached.

For both architectures, mount the final DMG and verify signatures, notarization,
stapling, and Gatekeeper against its packaged app and disk image:

```bash
codesign --verify --deep --strict --verbose=2 /path/to/mounted/keepkey-vault.app
spctl --assess --type execute --verbose=4 /path/to/mounted/keepkey-vault.app
codesign --verify --verbose=2 KeepKey-Vault-<version>-<arch>.dmg
xcrun stapler validate KeepKey-Vault-<version>-<arch>.dmg
spctl --assess --type open --context context:primary-signature --verbose=4 KeepKey-Vault-<version>-<arch>.dmg
make verify-entitlements
```

For Intel, record the native CI run, the audited input archive SHA-256, and
the signed output SHA-256. Use the CI-tested archive as the input to signing.
For Apple Silicon, record the tester, hardware model, macOS version, device
firmware, artifact SHA-256, and result.

## 6. Publish safely

Repeat `make audit-npm` before publication and before promoting a prerelease.
Match the passing CI and local reports to this commit and the approved artifacts.
Changed inputs require another full audit and rebuild.

1. Keep the GitHub release as a draft until both desired architectures pass.
   CI must fail rather than upload to an existing public release with the same
   tag; a draft release cannot be used to repair or silently replace public
   assets.
2. Upload signed artifacts without making the release public.
3. Download every uploaded artifact again and compare SHA-256 with the tested
   local files.
4. Confirm filenames and update manifests identify the correct architecture.
   The Windows release artifact must be a directly runnable, Authenticode-signed
   `KeepKey-Vault-<version>-win-x64-setup.exe`; multipart installers and ZIP-only
   install flows fail the one-click release contract.
5. Confirm release notes state the tested OS floor and architectures.
6. Have a second operator review the evidence and approve prerelease publication.
7. Publish with `make publish-release`: a **prerelease**, never Latest, for platform smoke testing. Verify
   GitHub's `/releases/latest` endpoint still identifies the prior stable Vault
   release and not this candidate or an auxiliary Electrobun-core release.
8. Test the public prerelease downloads, including a version-pinned website
   download for every platform. Windows must be one click from the downloaded
   EXE; archive extraction is not an acceptable release flow.
9. After the recorded platform gates pass, rewrite the release notes for stable
   users, then promote the immutable release with the notes in the same command:
   `gh release edit v<VERSION> --repo keepkey/keepkey-vault --prerelease=false --latest --notes-file <stable-notes.md>`.
   The notes written in step 7 describe a candidate, but stable users receive the
   promoted release as an update. Remove the "prerelease" wording from the title
   and summary, and replace every check still described as pending with the
   result recorded in step 8. Do not rebuild or replace assets during promotion.
10. Verify `/releases/latest` now resolves to the promoted `v<VERSION>`, then
    download and hash-check the public assets once more. Confirm the published
    notes no longer call the release a prerelease.

Release notes may claim only checks that were actually performed. Use distinct
language for “signed/notarized,” “structurally audited,” and “runtime tested.”

## 7. Required release evidence

Store or attach:

- release source commit and submodule SHAs;
- npm source, installed, staged and bundle reports, hook review and access review
- CI run URL and conclusion;
- Intel-core provenance and SHA-256;
- recursive bundle-audit output for both architectures;
- codesign, notarization, stapler, and Gatekeeper results;
- physical-machine runtime test records;
- local, uploaded, and re-downloaded SHA-256 values;
- final release approver and publication time.

## Incident rule

If a published architecture is discovered to be non-runnable, immediately mark
or remove that asset, post a user-facing advisory, preserve the failing artifact
for analysis, and require a new versioned artifact. Do not silently replace a
public binary under the same filename or release input tag.
