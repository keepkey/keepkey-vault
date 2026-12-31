# macOS signing and verification

Follow the [Desktop release procedure](RELEASE.md) for the order of operations and approvals.
This guide covers the two Mac builds. Signing establishes identity. The hardware and runtime checks establish that people can use each build.

The supported deployment target is macOS 13.0 or later for both Apple Silicon
and Intel. Changing that floor is a product decision and must not be folded into
an emergency packaging repair.

## Stop conditions

Do not sign or publish a macOS artifact when any of these is true:

- the complete application bundle has not passed `audit-macos-bundle.sh`;
- any Mach-O file lacks the advertised architecture;
- any Mach-O file requires a newer macOS than the declared release floor;
- the architecture's `node-hid` native prebuild is absent;
- the Electrobun devkit provenance, version, or SHA-256 is unknown;
- the packaged backend has not been launched on the target architecture;
- Apple Silicon has not passed a physical KeepKey connection test;
- the source commit, submodule pins, release version, and draft tag disagree;
- notarization, stapling, Gatekeeper assessment, or post-upload hashes fail
- the configured Developer ID identity is not present in the active keychains.

Hold the entire draft if either architecture fails. Preserve failing inputs for diagnosis.

## Architecture contract

| Artifact | Required architecture | Deployment ceiling | Runtime test |
| --- | --- | --- | --- |
| `*-arm64.dmg` | every required Mach-O contains `arm64` | 13.0 | Apple Silicon Mac + device |
| `*-x86_64.dmg` | every required Mach-O contains `x86_64` | 13.0 | Native Intel CI |

Universal native libraries are acceptable when they contain the required
slice. Thin binaries for the other architecture are not.

## 1. Establish provenance

Use the approved release checkout, package version and four [build pins](submodule-pinning-sop.md).
Record the successful release branch push run, source SHA and matching signed tag. The Intel build is native x86_64.
Both Mac devkits come from the reviewed `keepkey/electrobun` gitlink. The old standalone Intel core release tags are obsolete.

## 2. Verify the devkit and emulator

Record the devkit manifest, fork SHA, deployment target and toolchain from the release run. The local ARM build uses
`make electrobun-macos-helpers` and the same source pin. `make build-signed` verifies its release devkit before completing.
Follow the [emulator checks](emulator-release-sop.md) for both architectures. Never substitute a local emulator override.

## 3. Build unsigned candidates

CI assembles unsigned test inputs. Run the corresponding native audit against each candidate.
On Apple Silicon, `make release-check-arm` does this in its own temporary clone of the commit, with isolated test data. GitHub has no Apple Silicon job.
Exercise the packaged application with a physical test KeepKey before production signing. A USB listing alone is insufficient.
Keep unsigned files out of the signing checkout.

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

Run `make notary-check` in the authenticated Mac session. With the signed tag and draft verified, use the following targets.

- `make sign-release-intel` pulls the smoke-tested Intel ZIP from Actions, verifies both hashes, signs, notarizes and uploads the four Intel files.
- `make build-signed SMOKE_PACKAGED_PIN=1` builds the Apple Silicon app locally. Use `make upload-dmg` after testing the signed DMG.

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

Return to [the release owner’s review step](RELEASE.md#4-review-then-prerelease).
`make upload-dmg` stages the verified ARM files. `make sign-release-intel` stages the four Intel files.
Use neither target against a public release. The owner verifies all platforms together, with a second operator,
before publishing a prerelease. Stable promotion requires a separate decision and preserves every public file.

## 7. Required release evidence

Store or attach:

- release source commit and submodule SHAs;
- CI run URL and conclusion;
- Intel devkit provenance, native CI input SHA-256 and signed output SHA-256;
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
