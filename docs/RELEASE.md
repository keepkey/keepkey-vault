# KeepKey Desktop release

Test locally, publish a signed pre-release, test it on devices, make it Latest. The owner decides each push, tag, publish and promotion.
No other sign-offs, records or checklists. A new check needs the owner's OK first.

## 1. Test locally

On `release/X.Y.Z`, with the version in `projects/keepkey-vault/package.json` and `docs/release-notes/vault-X.Y.Z-draft.md` committed:

```sh
make preflight      # pins, contracts, types
make release-test   # all tests and an unsigned build of this commit, about 30 min
git push -u public release/X.Y.Z
```

`release-test` can run while GitHub builds Intel, Windows and Linux. Do not use a plugged-in KeepKey while the packaged app opens at the end: it connects to it.
The push creates a private draft with the Linux files. If GitHub had no machine for a job, `gh run rerun <run> --failed`.

## 2. Sign and publish the pre-release

When both are green, the owner tags the pushed commit:

```sh
git tag -s vX.Y.Z -m "KeepKey Desktop X.Y.Z" && git push public vX.Y.Z
```

| Where | Command |
|---|---|
| Mac | `make build-signed upload-dmg`, then `make sign-release-intel` |
| Windows PC with the token, at the same time | `python -I scripts\sign_windows_release.py` ([setup](WINDOWS-BUILD-AND-SIGN.md)) |
| Mac, when both are done | `make prerelease` |

Each command checks its own signatures and stops with the reason. `make prerelease` stops if a file is missing, writes the checksums from the uploaded bytes and publishes. It never changes Latest.
After the tag, never rebuild or replace a file: a fix is a new version.

## 3. Test on devices

All device testing happens here, on the public files of the pre-release. For Apple Silicon, Intel, Windows and Linux:

- Clean install, and upgrade from the current Latest with settings kept. Windows: also with Smart App Control on.
- Pair a KeepKey on the firmware customers have. Receive shows the same address as the device.
- Unplug, plug in, quit, reopen.
- What the release notes say changed.

## 4. Make it Latest

The owner:

```sh
gh release edit vX.Y.Z --repo keepkey/keepkey-vault --prerelease=false --latest
```

Then pull requests from `release/X.Y.Z` to `master` and from `master` to `develop`.

More: [Mac signing](SIGNING.md), [Windows](WINDOWS-BUILD-AND-SIGN.md), [emulator](emulator-release-sop.md), [pins](submodule-pinning-sop.md).
