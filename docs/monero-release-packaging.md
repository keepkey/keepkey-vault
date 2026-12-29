# Monero packaging for development and public releases

## Desktop 1.7.11

Monero is paused in public packages pending signed XMR firmware. Build the backend and UI together from `projects/keepkey-vault`. The [build entry point](../projects/keepkey-vault/scripts/build-app.ts) sets the target before either compiler runs.

| Command | XMR in UI and backend | Monero tools |
| --- | --- | --- |
| `bun run build` | Development opt-in | Includes staged tools |
| `bun run build:stable`, `bun run build:canary` | Disabled | Excluded |
| `bun run build:windows-release` | Disabled | Excluded even though the installer uses the unpacked Electrobun dev layout |

An existing opt-in cannot start a worker or node in a public build. The app leaves the preference, watch data, local blockchain and pending sends in place. It does not offer XMR addresses, sends or a firmware upgrade promise. A previous research emulator selection stays selected and unavailable until the user chooses another firmware.

The [release check](../projects/keepkey-vault/scripts/check-release-monero.ts) rejects a development backend or UI and any bundled worker, RPC, daemon, adapter, verifier or research emulator. It runs against the extracted release archive, the Intel Mac input before signing and the Windows app and installer stage. [Windows Setup](../scripts/installer.iss) removes only the nine application files shipped in 1.7.10 and their empty directories. The Windows build tests a fresh install and in-place upgrades with the old RPC present and already missing on a disposable hosted runner. Hardware, EV signing and Defender testing still require a signed build.

## Development

Use the [developer sidecar instructions](../projects/keepkey-vault/monero-cli/README.md). The [manual native workflow](../.github/workflows/monero-native.yml) retains native builds and reproducibility checks for Linux x64, Intel macOS and Windows x64. Run `make test-monero` from the repository root. The development build checks capability 31 on physical devices. The complete flow needs the managed wallet RPC, reviewed plan decoder and independent Core verifier before the app can offer a deposit address.

## Reviewed independent verifier

`projects/keepkey-vault/monero-cli/core-verifier-manifest.json` is the controlling record. The current macOS ARM64 verifier is built from Monero Core 0.18.5.4, with a **13.0 deployment target**, and exposes only `monero_core_verify` and `monero_core_plan_size`. Its only dynamic dependencies are Apple's `libc++` and `libSystem`. It contains no wallet-key, device transport, signing, or network entry point. The full plan ABI remains 7544 bytes, supporting up to four inputs and two signing outputs.

The native wrapper is checked in under `projects/keepkey-vault/native/monero-core-verifier/`. Core verification checks canonical transaction serialization, prefix, fee, reviewed rings, sorted key images, CLSAG signatures, and Bulletproof+ proofs. Desktop separately binds the returned output keys, amounts, commitments and payment-proof keys to the reviewed destination plan before relay.

The earlier research verifier linked Homebrew libraries and carried a 15.0 floor. It is not the packaged artifact. The new verifier and used Core/Boost/libsodium code are compiled for 13.0.

## Build and stage

The build script requires six explicitly supplied archives with SHA256 values recorded in the manifest: Core, RandomX, RapidJSON, SUPERCOP, Boost 1.90.0, and libsodium 1.0.22. It does not download, sign, access a device, or accept private wallet inputs.

```sh
python3 scripts/build-monero-core-verifier.py \
  --archive-dir /path/to/pinned-archives \
  --work-dir /path/to/empty-build-directory \
  --output /path/to/new/libmonero_core_verify.dylib
bun projects/keepkey-vault/scripts/stage-monero-core-verifier.ts \
  --source /path/to/reviewed/libmonero_core_verify.dylib
```

The build checks archive pins, exported symbols, deployment target, UUID and system-only dependencies, and records its actual hash and tool inputs. A changed compiler or changed native bytes need a new vector qualification and manifest pin. Staging accepts only the exact reviewed hash, size and regular-file permissions; build labels and adjacent JSON cannot authorize another artifact.

## Before restoring public support

- Qualify signed firmware that actually advertises signing capability 31. A version string alone is insufficient. Exercise address confirmation, monitoring, signing and reconnection on hardware.
- Verify pending transaction recovery on upgrade and enforce the complete receive and spend path on each supported platform. Include the reviewed native pins, licenses, macOS signing receipts and offline package smoke tests.
- Investigate the Windows Defender report against the exact signed distribution on clean and upgraded PCs with normal Windows protections. Firmware signing cannot resolve an antivirus decision about a separate executable.
- Review the release flags, installer cleanup and bundle checks together. Keep the development-only research emulators out of public packages.
