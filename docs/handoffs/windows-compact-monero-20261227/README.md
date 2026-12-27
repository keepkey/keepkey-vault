# A smaller Windows installer and a local Monero wallet experiment

27 December 2026 • Spike on `f5ec03eec1d5c3acff16d5b4ed7edb8c0cdd0863` (public/develop, immediately after v1.7.10)

**Windows agents** — [Build both profiles, compare the installed files and record Defender results](WINDOWS.md). Real Windows results are pending.

**Recommendation.** Qualify the compact installer as a separate download for machines with WebView2. Keep the current self-contained offline installer available. The size experiment projects **109.54 MiB**, down 74.1% from 423.24 MiB. The compact profile still contains the reported wallet RPC. Its Defender classification requires a separate review. See the [evidence, triage steps and drafts](defender.md).

A second, isolated experiment successfully scanned an offline Monero chain through Core's `wallet2` directly. This could replace the wallet RPC and its export decoder for monitoring. The 10.71 MiB result is for Apple silicon. The worker accepts exactly one public fixture identity and cannot sign or broadcast. It is deliberately outside Vault's package.

## What grew

The signed [1.7.8 Windows setup](https://github.com/keepkey/keepkey-vault/releases/expanded_assets/v1.7.8) is 443,798,008 bytes, or 443.8 decimal MB. The [1.7.10 release](https://github.com/keepkey/keepkey-vault/releases) also lists a 423 MB setup. The measured inventory below comes from 1.7.8. The 1.7.10 Windows build has the same 15,637-file count and an almost identical payload size.

| Windows build before final signing | Offline runtime, MiB | Setup, MiB |
| --- | ---: | ---: |
| [1.7.1](https://github.com/keepkey/keepkey-vault/actions/runs/44036127661/job/133879551977) | 205.2 | 301.47 |
| [1.7.2](https://github.com/keepkey/keepkey-vault/actions/runs/45130013374/job/137543445541) | 280.5 | 376.96 |
| [1.7.4](https://github.com/keepkey/keepkey-vault/actions/runs/45880422758/job/140118305021) | 280.7 | 377.28 |
| [1.7.5](https://github.com/keepkey/keepkey-vault/actions/runs/46836152122/job/143407108033) | 280.7 | 421.96 |
| [1.7.6](https://github.com/keepkey/keepkey-vault/actions/runs/47269486280/job/144861459146) | 281.0 | 422.34 |
| [1.7.7](https://github.com/keepkey/keepkey-vault/actions/runs/49365302943/job/151987070038) | 281.7 | 423.14 |
| [1.7.8](https://github.com/keepkey/keepkey-vault/actions/runs/50895560775/job/157249992899) | 281.5 | 423.18 |
| [1.7.9](https://github.com/keepkey/keepkey-vault/actions/runs/51829098921/job/160249251229) | 281.5 | 423.18 |
| [1.7.10](https://github.com/keepkey/keepkey-vault/actions/runs/52022124898/job/160862894790) | 281.5 | 423.20 |

The increase of 75.49 MiB in 1.7.2 tracks the larger Microsoft runtime. The next jump of 44.68 MiB in 1.7.5 coincides with packaging Monero. The logs use PowerShell's binary megabyte. The signed and unsigned setup sizes differ slightly.

### Inventory from the signed installer

| Component | Unpacked MiB | Approximate contribution to setup, MiB |
| --- | ---: | ---: |
| Offline WebView2 installer, temporary | 281.53 | 281.43 |
| Vault Bun runtime | 109.70 | 39.37 |
| Monero worker, including another Bun runtime | 93.29 | 23.96 |
| Monero wallet RPC | 37.94 | 6.05 |
| Local monerod | 29.69 | 5.51 |
| Monero adapter, Core verifier and notices | 51.00 | 8.94 |
| External JS dependencies, 15,421 files | 100.50 | 19.39 |
| UI and report fonts | 48.35 | 22.49 |
| Backend and Zcash | 47.17 | 9.94 |
| Emulator, firmware and other Vault files | 14.29 | 3.08 |
| Setup engine, tables, signatures and other overhead | — | 3.09 |

The WebView2 redistributable alone contributes 66.5% of the download. It is extracted to a temporary location. All Monero components together contribute 44.46 MiB in setup and 211.92 MiB installed. The flagged file accounts for about 1.43% of the download. The actual installed app files sum to 531.93 MiB, excluding filesystem allocation, user data and system runtimes.

### Recompression experiment

| Scenario | Unpacked app MiB | Setup MiB | Interpretation |
| --- | ---: | ---: | --- |
| Original signed setup | 531.93 | 423.24 | Measured |
| Existing WebView2, all app files unchanged | 531.93 | 141.86 | Recompressed control |
| Existing WebView2, shared runtime worker, trim public website files | 429.72 | 109.54 | Compact estimate |
| Compact minus wallet RPC and export decoder | 357.01 | 97.71 | Lower bound before adding any new native wallet engine |

The file contributions were measured at the decompressed file boundaries of Inno's single solid LZMA2 stream. A shared dictionary makes individual marginal savings approximate. [measure.py](measure.py) independently recompresses the relevant file ranges with the original 8 MiB dictionary, the new worker bytes and the original 3,236,980-byte setup overhead. The control is within 0.05 MiB of subtracting the observed WebView2 contribution directly. Production metadata, the changed backend, compiler and signing can move the final figures. No new Windows setup was compiled or signed.

To reproduce the size estimates with Python 3.11+ and the published 1.7.8 setup, run from the repository root. The script rejects any other installer hash. It writes no executable.

```sh
SETUP=/path/to/KeepKey-Vault-1.7.8-win-x64-setup.exe
MEASURE=docs/handoffs/windows-compact-monero-20261227/measure.py
WORKER=$(mktemp)
(cd projects/keepkey-vault && bun --no-env-file --no-install build monero-cli/src/main.ts --target=bun --format=esm) > "$WORKER"
python3 -I "$MEASURE" "$SETUP" control
python3 -I "$MEASURE" "$SETUP" compact --worker "$WORKER"
python3 -I "$MEASURE" "$SETUP" before-native --worker "$WORKER"
```

## Compact Windows profile

The [Windows build script](../../../scripts/build-windows-production.ps1) adds an explicit `-Compact` switch. It requires a fresh app build and the same prepared, reviewed Windows helpers as the normal package. Use a clean Windows checkout with the release prerequisites from [build.yml](../../../.github/workflows/build.yml) and [Monero packaging](../../monero-release-packaging.md). For a local unsigned packaging trial only, run the following in PowerShell.

```powershell
.\scripts\build-windows-production.ps1 -Compact -SkipSign
```

- Output is `release-windows-compact/KeepKey-Vault-<version>-win-x64-compact-setup.exe`. The standard build keeps its existing name, separate staging area and offline WebView2 installer. No publisher, release workflow or update feed was switched to the new profile.
- [Compact setup](../../../scripts/installer.iss) checks both EdgeUpdate registrations and the corresponding installed WebView2 executable before making installation changes. An absent or stale runtime stops setup with guidance to use full setup or install WebView2. There is no background download. See [Microsoft's distribution guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) and [Inno's PrepareToInstall contract](https://jrsoftware.org/ishelp/topic_scriptevents.htm).
- [The worker](../../../projects/keepkey-vault/scripts/compact-monero-worker.ts) is a 65,488-byte JS file in the measured build. It runs in a separate process using the existing packaged Bun. An explicit build directory keeps its SHA-256 stable across caller directories. [The launcher](../../../projects/keepkey-vault/src/bun/monero-compact.ts) checks the digest embedded in the backend, restricts the environment and resolves the tools directly from the app. This detects stale or changed worker files. The digest in writable app resources cannot establish integrity if the backend itself is replaced.
- The release gate rebuilds the module, rejects mixed profiles, verifies the native assets and probes the 7,544-byte Core plan ABI. A separate startup check requires the reviewed adapter. Switching profiles retires only the obsolete worker filename. The existing offline release path still requires its original worker.
- The compact build removes only the 164 files under `@keepkey/proto-tx-builder/osmosis-frontend/public` from that package. It keeps `src/proto/generated/codecimpl.js`. A [stage check](../../../projects/keepkey-vault/scripts/check-compact-codec.ts) loads the transaction builder with packaged Bun and round-trips a coin with an exact 64-bit amount.

## Direct Core wallet experiment

[watch.cpp](../../../projects/keepkey-vault/native/monero-local-watch/watch.cpp) links Monero Core 0.18.5.4 and speaks bounded newline-delimited JSON over pipes. It creates a watch-only wallet in memory, checks that the disposable view key belongs to the public fixture, queries an offline loopback fakechain, refreshes and exports public output metadata in Vault's existing format. No wallet RPC listener, wallet files, external wallet service, USB transport or spending keys are involved. All amount and ownership calculations use Core.

The process accepts only the identity from the [public fixture](../../../projects/keepkey-vault/monero-cli/fixtures/host-adapter/README.md). Its limits include 10,000 chain heights, 64 outputs and a 64 KiB reply. It refuses malformed, duplicate or extra fields. The different fork schedule is enabled only after the offline fakechain check. This restriction must stay in the lab. The worker never advertises sending. Without device-generated key images the observed sum can include spent funds.

| macOS arm64 tool | Bytes | MiB |
| --- | ---: | ---: |
| Existing official wallet RPC | 28,599,228 | 27.27 |
| Existing reviewed host adapter | 10,343,872 | 9.86 |
| Local watch prototype | 11,232,744 | 10.71 |

The prototype is 71% smaller than the two existing helpers combined for this platform. It omits major functionality. A fresh build using Core's default optimization and size optimization on the entry point was smaller than applying size optimization to the whole build (11,991,512 bytes). It dynamically links only IOKit, libc++ and libSystem. The four Core source archives are pinned. The local static Homebrew dependencies are outside the release supply-chain qualification. No Windows native size is inferred from these results.

### Reproduce the offline smoke test

Use an Apple silicon development machine with Xcode, CMake, Python 3.12+, Bun, GPG and local static libraries for Boost, OpenSSL 3, libsodium, ZeroMQ, Unbound, libevent and nghttp2. The [local build](../../../projects/keepkey-vault/native/monero-local-watch/build-local.py) verifies the four `monero-*.tar.gz` inputs against the [adapter manifest](../../../projects/keepkey-vault/monero-cli/host-adapter-manifest.json) and requires a new work directory. Stage the verified Mac CLI tools as usual. The optional comparison additionally needs the reviewed host adapter. All commands below use disposable public test data.

```sh
cd projects/keepkey-vault
LAB=native/monero-local-watch
OUT=$(mktemp -d)/build
python3 "$LAB/build-local.py" --archives /path/to/monero-core-archives --work-dir "$OUT"
bun --no-env-file --no-install "$LAB/smoke.ts" "$OUT/bin/watch"
bun --no-env-file --no-install "$LAB/smoke.ts" "$OUT/bin/watch" --compare
```

[The harness](../../../projects/keepkey-vault/native/monero-local-watch/smoke.ts) launches a verified local daemon in a new directory with peers, updates and DNS checkpoints disabled. The ordinary run requires only the daemon and its metadata as external Monero tools. The optional comparison separately runs the compact JS worker, official wallet RPC and reviewed adapter with the same public identity. It never connects to a public node, opens a saved wallet, touches hardware or broadcasts a transaction.

**What passed.** The worker rejected invalid identities, extra fields, oversized input, private key requests, reconfiguration, signing and relay. It scanned the empty chain, identified three test block rewards, matched the reference amount and all output fields, and recovered just the last two payments from restore height 2. In one session it saw a fourth payment, removed it after a reorganization and ignored two blocks for an unrelated address. The worker directory remained empty. The same scan passed in a separate folder with no RPC or host adapter present.

**Local storage.** The node is a separate dependency. Vault's [current estimate](../../../projects/keepkey-vault/src/shared/monero-node.ts) is 105 GiB for the pruned chain, plus a 25 GiB free-space reserve. A smaller installer cannot eliminate chain storage. Retain local scanning by default. A user-selected remote daemon is a separate privacy decision. Never send the view key to a public service.

## Verification and remaining work

- Bun 1.4.4 on macOS arm64. The 31-file Monero regression run passed 462 tests. The five additional public-fixture HID cases passed on rerun with their matching anonymous-flash firmware emulator and test libraries. All 467 cases passed across the two runs. The verifier and signing tests cover the existing path. No real hardware was used.
- Targeted strict TypeScript check passed. The Windows release-signing tests passed 10 cases and the Monero signing metadata tests passed 18. The compact and standard copy maps each selected nine Monero files using the real extracted Windows assets. The Windows DLL call was simulated. The macOS verifier load and packaged worker startup checks were real. The Windows transaction builder's JS also passed a round trip without the public image folder on macOS Bun.
- Before offering compact setup, run the actual Windows x64 build and signing path on Windows 10 and 11. Verify the final payload, digital signatures, measured size, desktop startup, ABI probe, opt-in Monero scan and upgrade in both directions. Exercise per-user and system WebView2, missing and stale runtime registrations, silent setup and an offline machine. A failed preflight must leave the previous install intact. Test with ordinary Defender protection active. The lab does not establish a clean Defender verdict.
- Keep the native wallet outside the app until qualified on Windows, macOS and Linux with reviewed reproducible pins and dependency notices. Extend parity tests to ordinary confidential transfers, subaddresses, recovery scans, large wallets, pool state, stale tips, cancellation and repeated reorgs. Prove device key-image import and spent-output accounting before displaying balances. Preserve the hardware authorization, transaction planning, independent verifier, change validation and pending-broadcast recovery gates. Exercise full sends on an isolated test chain before considering production use.
