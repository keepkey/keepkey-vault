# Windows x64 handoff · compact installer and Monero

**Branch** [`spike/windows-compact-monero`](https://github.com/keepkey/keepkey-vault/tree/spike/windows-compact-monero) in `keepkey/keepkey-vault`. Base `f5ec03eec1d5c3acff16d5b4ed7edb8c0cdd0863`. Build both profiles from the same tip and record the full SHA. The version still reads 1.7.10. Only a local unsigned test build is requested. Leave production signing, releases, tags and distribution alone.

**Deliver two independent results.** Measure the actual installer and verify the installed app. Separately report whether Defender detected anything. The compact build **still ships the same upstream wallet RPC and daemon**. The [native wallet experiment](README.md#direct-core-wallet-experiment) is a separate macOS fixture and must stay outside this test package. No Windows result has been recorded yet.

## 1. Build agent — prepare a fresh checkout

Use a disposable Windows x64 build machine with the normal protections active and no signing token, real wallet, device or existing Vault installation. Use a new checkout and PowerShell session per profile. The build replaces `C:\tmp\kkc` (compact) or `C:\tmp\kk` (standard) and the corresponding release directory. Reserve those paths exclusively for this experiment. A normal push or the regular [build workflow](../../../.github/workflows/build.yml) alone will not compile compact.

Match the `windows-unsigned` job. Use PowerShell 7.4+ for the commands below, Git for Windows, authenticated `gh` with artifact read access, Node 20, Yarn Classic, **host Bun 1.3.14**, Python 3.11+, curl, GPG with gpgv, protoc, Rust/MSVC with Windows SDK, Zig 0.15.1 and Inno Setup 6.7. Use the pinned Hutch 0.29.0 (`scripts\hutch-windows.ps1 -Install` on a fresh build machine) and its packaged Bun 1.4.4. Start from an empty parent directory.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$profileName = 'compact'  # repeat in a fresh session and checkout with 'standard'
$stage = if ($profileName -eq 'compact') { 'C:\tmp\kkc' } else { 'C:\tmp\kk' }
if (Test-Path -LiteralPath $stage) { throw "Reserved build path in use: $stage" }
git clone --single-branch --branch spike/windows-compact-monero https://github.com/keepkey/keepkey-vault.git vault
Set-Location vault
git rev-parse HEAD
git status --short
git submodule update --init modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun
git -C modules/proto-tx-builder submodule update --init osmosis-frontend
node scripts/stage-pinned-emulator.mjs
$inputs = (New-Item -ItemType Directory -Path "..\inputs-$profileName").FullName
```

The [v1.7.10 build](https://github.com/keepkey/keepkey-vault/actions/runs/52022124898) used the same device-protocol gitlink and both Windows native helper pins. The following ZIP hashes are from GitHub Actions for that run. Binary redirection requires PowerShell 7.4+. Stop on any download, digest, preparation or policy failure.

```powershell
function Expand-VerifiedBuildInput([long]$ArtifactId, [string]$Expected, [string]$Destination) {
    $zip = Join-Path $inputs "$ArtifactId.zip"
    gh api "repos/keepkey/keepkey-vault/actions/artifacts/$ArtifactId/zip" > $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Expected) { throw "Wrong artifact $ArtifactId" }
    Expand-Archive -LiteralPath $zip -DestinationPath $Destination
}
Expand-VerifiedBuildInput 17941246443 '67c33b1d9014180598bc8d9496909af10e0b6370e06ad2191fabd1ec4ebaea37' 'modules\device-protocol\lib'
Expand-VerifiedBuildInput 17940607118 '8a62da62a527323adff779f37510991c241d36328f3232be4dce643d2a4ea3d9' "$inputs\native"
```

If the artifacts expire, reproduce the relevant [source job](../../../.github/workflows/build.yml). `device-protocol-lib` expires 29 December 2026 at 23:03 UTC. Run `make device-protocol-build` on Linux at this checkout's revision and copy `modules/device-protocol/lib` for gitlink `339fb9cf49374f5ce138b0cde9faa13f4224ca5a`. `monero-native-win32-x64` expires 9 January 2027 at 23:04 UTC. Rebuild it under MSYS2 UCRT64 and place its two reviewed files in `$inputs\native`. Retain the original pins and all verification steps.

```powershell
if (!(Test-Path modules\device-protocol\lib\messages_pb.js)) { throw 'Missing compiled protocol' }
Push-Location modules\proto-tx-builder
yarn install --frozen-lockfile
yarn tsc -p .
Pop-Location
Push-Location projects\keepkey-vault
python monero-cli/prepare.py
bun scripts/stage-monero-adapter.ts --require --source "$inputs\native\monero-host-adapter.exe"
bun scripts/stage-monero-core-verifier.ts --source "$inputs\native\monero_core_verify.dll"
$env:MONERO_CORE_VERIFY_DIR = (Resolve-Path monero-device-bundle).Path
$env:KEEPKEY_REQUIRE_MONERO_SIDECAR = '1'
bun --no-env-file --no-install test __tests__/monero-compact.test.ts __tests__/monero-release-assets.test.ts -t 'Windows|deterministic worker|staged worker'
if ($profileName -eq 'standard') {
    $zip = Join-Path $inputs 'bun-baseline.zip'
    curl.exe -fsSL -o $zip https://github.com/oven-sh/bun/releases/download/bun-v1.3.14/bun-windows-x64-baseline.zip
    if ((Get-FileHash $zip).Hash -ne '538f9c846355d9e847b2671bc00c47da4229a0befb24df3282b739770f3b475f') { throw 'Wrong baseline Bun' }
    Expand-Archive -LiteralPath $zip -DestinationPath $inputs
    $env:MONERO_BUILD_BUN = "$inputs\bun-windows-x64-baseline\bun.exe"
    bun run monero:build
}
Pop-Location
```

Expect seven selected tests to pass, including the real staged helper case. The missing-tools test deliberately exercises a failure. Stop if the staged case skips.

## 2. Build, check and measure

Use the fresh source path. `-SkipBuild` and `-FromStage` cannot produce this variant. The child PowerShell runs with its usual native exit-code handling for robocopy.

```powershell
if ($profileName -eq 'compact') {
    pwsh -NoProfile -File scripts\build-windows-production.ps1 -Compact -SkipSign -KeepStage
    $setup = (Get-Item release-windows-compact\KeepKey-Vault-1.7.10-win-x64-compact-setup.exe).FullName
} else {
    pwsh -NoProfile -File scripts\build-windows-production.ps1 -SkipSign -KeepStage
    $setup = (Get-Item release-windows\KeepKey-Vault-1.7.10-win-x64-setup.exe).FullName
}
$checker = 'docs\handoffs\windows-compact-monero-20261227\verify_payload.py'
$reference = Join-Path $inputs "$profileName-stage.json"
python -I $checker stage $profileName $stage $setup $reference
Get-FileHash -Algorithm SHA256 -LiteralPath $reference
Get-AuthenticodeSignature -LiteralPath $setup | Select-Object Status
```

Run this block on the short stage. Repeat it on a clean installation after the file comparison below, changing `$app` to `Join-Path $installed 'Resources\app'`. Use the same source revision and host Bun to reproduce the worker digest.

```powershell
$app = Join-Path $stage 'Resources\app'
$flags = @()
if ($profileName -eq 'compact') { $flags = @('--compact') }
Push-Location projects\keepkey-vault
bun --no-env-file --no-install scripts/check-monero-bundle.ts $app --require @flags
bun --no-env-file --no-install monero-cli/package-smoke.ts "--app-dir=$app" @flags
if ($profileName -eq 'compact') { bun --no-env-file --no-install scripts/check-compact-codec.ts $app }
Pop-Location
```

Pass requires the real Windows DLL to report a **7,544-byte plan**, the worker to report `packagedSidecarReady=true`, `walletConfigured=false`, `toolsOverrideUsed=false` and version `0.18.5.4`, and the compact transaction codec check to succeed. Compact uses `monero-cli.js` and the installed Bun. Standard uses `monero-cli.exe` and bundles the offline runtime in setup. Neither may contain both workers. Record the two setup hashes, raw bytes, MiB (bytes / 1,048,576), persistent payload sizes and file counts. Compare `100 × (1 − compact bytes / standard bytes)` with the [74.1% estimate](README.md#recompression-experiment). The 109.54 MiB compact figure is a projection.

## 3. Windows 10 and 11 agents — install and observe

Use isolated snapshots and a normal user. Keep Defender, SmartScreen and application control active. Check the setup and reference SHA-256 values against the builder's report before running anything. A policy block on an unsigned test file is a separate outcome from a detection on the RPC. Stop that run, keep quarantine intact and report the blocker. No exclusions, restores, signing workarounds or public uploads.

Use the same commit in a separate checkout. Set `$profileName`, `$setup`, `$reference` and `$checker` as above to the matching local paths. Record `Get-MpComputerStatus` engine and intelligence versions and the test start time before installation. Install interactively with launch unchecked, or use the silent test below. Run the comparison **before first launch**.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$installed = Join-Path $env:LOCALAPPDATA 'Programs\KeepKeyVault'
if (Test-Path $installed) { throw 'Use a clean snapshot for this test' }
$setupProcess = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT','/NORESTART','/SP-' -Wait -PassThru
if ($setupProcess.ExitCode -ne 0) { throw "Setup exit $($setupProcess.ExitCode)" }
python -I $checker installed $profileName $installed $setup $reference
```

[The checker](verify_payload.py) compares every persistent file described by Inno's `[Files]` rules, including nested modules. It also validates four Monero helpers against the checkout. It excludes the temporary runtime installer and Inno's own uninstaller. It reads no wallet directories and executes no packaged binaries. An exact file match alone cannot establish a Defender verdict.

| Case | Expected observation |
| --- | --- |
| Current system WebView2, then per-user WebView2 | Both clean setups install, pass the checks and open Vault beyond the splash. Test compact offline with the runtime already present. |
| Absent runtime and stale registration, separate disposable snapshots | Compact explains the requirement, makes no download and stops before changing the app. Check silent failure and compare any previous installation with its pre-test manifest. Standard can supply its own runtime offline. |
| Standard → compact → standard, same user | Only the selected worker remains. Confirm desktop startup each way. Report any residual `osmosis-frontend/public` assets separately. The spike deletes only the old worker on upgrade. Use clean installs for the size comparison. |
| Ordinary startup, opt-in and shutdown | Leave Monero off first. The app should start without spawning a wallet or node. Exercise only public fixtures or an isolated test chain for opt-in. Confirm clean worker shutdown. Record untested cases if the rig lacks fixtures. No real account, key import, signing or relay. |
| Defender during preparation, packaging, install and launch | Record the first affected phase and exact file. If quarantine occurs, stop. Use the synthetic missing-tools test for the failure path. Do not retrieve a quarantined file. |

## 4. Return one record per machine and profile

Use `PASS`, `FAIL`, `BLOCKED` or `NOT RUN` for each case. Include the first failing command and a short redacted error. Keep binaries and full logs inside the lab. Report unsigned test results separately from any later production signing and application-control qualification.

```text
Branch SHA / profile / UTC / Windows build / CPU / host Bun / packaged Bun / Hutch / Inno
Setup bytes / MiB / SHA-256 / Authenticode status / manifest SHA-256
Payload bytes / file count / stage vs installed / four helper hashes / worker bytes and hash
ABI / worker handshake / codec / offline / missing runtime / silent / upgrades / launch / opt-in / shutdown
Defender engine / security intelligence / phase / detection or none observed / action / redacted path
Failures, untested cases and next owner
```

The original report names `Trojan:Win32/Wacatac.A!ml`, ID `2147735504`, on `Resources\app\monero-tools\monero-wallet-rpc.exe`. Expected SHA-256 for these reviewed bytes is `11112433f043b0cad8093d2e2abbd15bbe1914b40929f41d1f90798e7d436239`. Follow [Defender triage](defender.md#triage-for-release-engineering) for events 1116/1117. Share only the relevant redacted fields. A mismatch is an escalation. An undetected run applies only to that tested environment and intelligence version.
