# macOS signing and verification

Background for the Mac part of the [release procedure](RELEASE.md). The Make targets do these checks themselves.

The supported deployment target is macOS 13.0 or later for both Apple Silicon
and Intel. Changing that floor is a product decision and must not be folded into
an emergency packaging repair.

## Architecture contract

| Artifact | Required architecture | Deployment ceiling | Runtime test |
| --- | --- | --- | --- |
| `*-arm64.dmg` | every required Mach-O contains `arm64` | 13.0 | Packaged emulator PIN smoke on arm64 |
| `*-x86_64.dmg` | every required Mach-O contains `x86_64` | 13.0 | Native Intel CI |

Universal native libraries are acceptable when they contain the required
slice. Thin binaries for the other architecture are not.

## 1. Build location

### Keep the builder’s account name private

Local builds can embed the checkout path in JavaScript and the home directory in native code.
Use a clean, owner-only directory outside the home folder for the build, the CEF wrapper and Zig caches.
Rust accepts `--remap-path-prefix` in `RUSTFLAGS` for the home directory and checkout.

## 2. Bundle audit

GitHub audits the unsigned Intel build and `make release-test` the Apple Silicon one. By hand:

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
module, and immediate-startup failures.

## 3. Sign locally

Signing credentials live in `.env` and must never be committed:

| Variable | Purpose |
| --- | --- |
| `ELECTROBUN_DEVELOPER_ID` | Developer ID certificate name |
| `ELECTROBUN_TEAMID` | Apple Team ID |
| `ELECTROBUN_APPLEID` | notarization Apple ID |
| `ELECTROBUN_APPLEIDPASS` | app-specific password |

- `make build-signed upload-dmg` builds, signs, notarizes and uploads the Apple Silicon files.
- `make sign-release-intel` does the same with GitHub's Intel build. Run it after `build-signed`, never at the same time.

`_sign-one-dmg` performs the structural audit before signing and again after
signing. `scripts/sign-macos-app.sh` signs native code inside-out and gives the
Bun runtime the JIT entitlements it requires. Never invoke `codesign --deep` as
a substitute for the signing script.

The entitlement set is in `projects/keepkey-vault/entitlements.plist`. Bun must
retain `com.apple.security.cs.allow-jit`. Camera authorization comes from
`NSCameraUsageDescription`; do not add the sandbox camera entitlement.

## 4. Check a signed DMG by hand

The upload targets run `scripts/verify-macos-dmg.sh`. To look into a problem:

```bash
codesign --verify --deep --strict --verbose=2 /path/to/mounted/keepkey-vault.app
spctl --assess --type execute --verbose=4 /path/to/mounted/keepkey-vault.app
codesign --verify --verbose=2 KeepKey-Vault-<version>-<arch>.dmg
xcrun stapler validate KeepKey-Vault-<version>-<arch>.dmg
spctl --assess --type open --context context:primary-signature --verbose=4 KeepKey-Vault-<version>-<arch>.dmg
make verify-entitlements
```

## Incident rule

If a public download fails to launch, hold promotion, mark the affected platform and coordinate an advisory with the owner. Preserve the files and tag. Binary changes require a new version.
