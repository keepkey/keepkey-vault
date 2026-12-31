# Windows Build & Signing SOP

Use the [Desktop release procedure](RELEASE.md) for handoffs and publication.
For setup and troubleshooting see [machine setup](WINDOWS-DEV-SETUP.md),
[build issues](WINDOWS-BUILD-QUIRKS.md) and [runtime issues](WINDOWS-QUIRKS.md).

## A release: sign GitHub's build

GitHub builds and tests the Windows app of every release. The PC with the token only signs it.
After the owner’s tag verifies on GitHub, plug in the token. Replace X.Y.Z with the version and run from a fresh location in PowerShell. The signer empties `C:\tmp\kk`. Check that staging folder first.

```powershell
git clone --depth 1 --branch vX.Y.Z https://github.com/keepkey/keepkey-vault.git C:\kk-X.Y.Z
cd C:\kk-X.Y.Z
python -I scripts\sign_windows_release.py
```

Type the token's PIN when it asks. The command ends with `DONE` when the installer is on the draft release,
or with `STOP` and the reason. After a `STOP` or a lost connection run the same command again: it goes on with
what is finished. It never replaces a file on the draft and never touches a public release.

It needs Git, `gh` (logged in), Python 3.9+, Bun, the Windows SDK, Inno Setup 6 and the token. It installs
nothing. What it does, with the UTC time of every line in `release-windows\<commit>\log.txt`:

1. Checks that the tag is signed and is the commit checked out here, that GitHub has a green build of it and
   that its release is still a draft.
2. Downloads that build (`ci-windows-app`), compares its SHA-256 with GitHub's and unpacks it to `C:\tmp\kk`.
3. Runs `build-windows-production.ps1 -FromStage`: signs all programs, packs the installer and checks its
   signature and timestamp.
4. Uploads the installer, then compares GitHub's SHA-256 with the file on this PC.

Send the owner the final `WINDOWS_SHA256` line and the PC test evidence. The Windows operator never publishes,
changes checksums on GitHub or marks a release Latest. A resumed run rechecks the local Authenticode signature
and timestamp before upload. Use this read-only check against the copy downloaded from the draft and again on
the public download. Use the signer’s original digest, supplied independently of the download.

```powershell
.\scripts\verify-windows-installer.ps1 -Installer $downloadedExe -Sha256 $signerDigest
```

Run the checklist below before publication, including a PC with Smart App Control in enforcement mode.
Record clean installation and upgrade over 1.7.10, Defender status and the installed app’s version. On upgrade
check whether the old Monero RPC was already absent and verify the tools are absent afterwards. Keep quarantined
files in place. Use disposable test profiles and leave security settings unchanged. Report the filename, product,
stage, event ID and detection name for any alert. Keep user paths, wallets, PINs and raw logs private.

GitHub rehearses steps 2 and 3 with every build, on a fresh Windows and with a throwaway certificate (job
*Windows signing rehearsal*). Tag only when that job is green.

---

## Building on the PC instead

For local troubleshooting only. A release needs a successful build of the exact commit on GitHub. Everything below describes this way. It is driven by
**one PowerShell script**: [`scripts/build-windows-production.ps1`](../scripts/build-windows-production.ps1).

---

## TL;DR

```powershell
# From the repo root (PowerShell 5.1+), USB EV signing token plugged in:
# For a local troubleshooting build, sign in to GitHub CLI and stage the certified emulator.
node .\scripts\stage-pinned-emulator.mjs
if ($LASTEXITCODE) { throw 'Certified emulator staging failed.' }
.\scripts\preflight-windows.ps1 -Strict
.\scripts\build-windows-production.ps1
```

Output: `release-windows\KeepKey-Vault-<version>-win-x64-setup.exe` and
`SHA256SUMS-windows.txt`. Inno invokes the signing tool during compilation so
the temporary setup engine and uninstaller are signed before embedding.

To rebuild the installer from an existing build tree without rebuilding sources:

```powershell
.\scripts\build-windows-production.ps1 -SkipBuild
```

To produce an unsigned test build (no token required):

```powershell
.\scripts\build-windows-production.ps1 -SkipSign
```

---

## Prerequisites

A fully provisioned build machine. If this is a fresh box, follow [`WINDOWS-DEV-SETUP.md`](./WINDOWS-DEV-SETUP.md) first.

**Tools** (all must be on PATH or in their standard install location):
- Bun, Yarn, Git, Node.js, Python and an authenticated GitHub CLI (`gh`)
- Windows SDK (provides `signtool.exe`)
- Inno Setup 6 (provides `ISCC.exe`)
- Zig compiler (`winget install zig.zig`) — builds the launcher wrapper EXE
- Rust + cargo — builds the `zcash-cli` sidecar
- `cmd.exe` and `robocopy` — present on every Windows install

**Signing artifacts**:
- USB EV code-signing token plugged in and unlocked (PIN entered at least once in this session — the script triggers signtool which prompts when needed)
- Certificate visible in either `Cert:\CurrentUser\My` or `Cert:\LocalMachine\My`
- Default thumbprint baked into the script is the KEY HODLERS LLC EV cert (`986AEBA61CF6616393E74D8CBD3A09E836213BAA`). To use a different cert, set `$env:KK_SIGN_THUMBPRINT` or pass `-Thumbprint`.

**Repo state**:
- Clean checkout on the release branch (e.g. `release/X.Y.Z`) with all expected submodules initialized — the script handles submodule init itself, but a dirty tree will produce a dirty build
- `modules/device-protocol/lib/messages_pb.js` **must exist** (see [The device-protocol pitfall](#the-device-protocol-pitfall) below)
- Stage `projects/keepkey-vault/emulator-bundle/libkkemu.dll` with
  `node scripts/stage-pinned-emulator.mjs` from this checkout. It verifies the
  [certified archive](emulator-release-sop.md), receipt and library hashes
  against the pinned manifest. The build rejects a missing/non-PE DLL and verifies that
  Electrobun copied the exact SHA-256 into the app. The signing pass also
  checks the PE image against that input and verifies the Authenticode
  signer. It embeds the signed DLL digest in the built Bun entry, then
  updates the build hash before packaging. The adjacent receipt is for
  auditing only on Windows. Use a fresh build to repeat a signing run.

---

## What the script does (step by step)

The script is one continuous flow. Each step exits hard on failure unless explicitly marked tolerant. Refer to line numbers in `scripts/build-windows-production.ps1` if you need to debug a specific stage.

### 1. Pre-flight checks (lines ~205-252)
Verifies `signtool`, `ISCC`, `git`, `bun`, `yarn` are reachable. Loads the EV cert by thumbprint and warns if it expires in under 30 days. Fails fast with actionable messages if anything is missing.

### 2. Submodule init (lines ~258-267)
Only initializes the modules the build actually needs:
- `modules/hdwallet`
- `modules/proto-tx-builder`
- `modules/device-protocol`

The Windows build uses the emulator certified separately from device firmware.
For a local build, stop if staging or verification fails. For release signing,
use the matching `ci-windows-app` input as described in the [release procedure](RELEASE.md).
The signing script checks the DLL and signs the copy inside the app.

### 3. device-protocol `lib/` verification (lines ~269-283)
Checks that `modules/device-protocol/lib/messages_pb.js` is present. If missing, the script aborts with instructions. This file is gitignored — see [The device-protocol pitfall](#the-device-protocol-pitfall).

### 4. Dependency builds (lines ~285-304)
- `bun install` inside `modules/proto-tx-builder`
- `yarn install && yarn build` inside `modules/hdwallet`
- `bun install` inside `projects/keepkey-vault` (tolerates ENOENT on deeply nested `file:` deps — `collect-externals.ts` resolves these later)

### 5. zcash-cli sidecar (lines ~306-316)
`cargo build --release` inside `projects/keepkey-vault/zcash-cli`. If the directory is missing, Zcash shielded features are silently disabled in the resulting build (non-fatal).

### 6. Electrobun build (lines ~318-321)
`bun run build` — produces `_build/dev-win-x64/keepkey-vault-dev/`. Build channel is patched from `dev` to `stable` at runtime (line ~325) because Electrobun's native `--env=stable` produces a macOS-style bundle on Windows.

**Bundled Bun must be a non-AVX-safe baseline build.** `electrobun.config.ts` pins `build.bunVersion` (≥ `1.3.14`) so the build downloads a known-good Bun instead of whatever ships with the pinned Electrobun. On Windows the override always fetches `bun-windows-x64-baseline.zip` (the baseline/non-AVX variant). This is the second half of the non-AVX launch fix: the `-mcpu=baseline` wrapper (step 9) lets the app *reach* `bun.exe`, and a baseline Bun ≥ 1.3.14 (baseline WebKit + the JSC AVX-gating fix) ensures `bun.exe` itself runs on no-AVX CPUs. Bun 1.3.9 (the old Electrobun 1.13.1 default) sits inside an upstream non-AVX regression window — do not ship it. **Verify after build:** the bundled `bun.exe` banner reads `Bun v<ver> ... Windows x64 (baseline)` with `<ver>` ≥ 1.3.14, and the bundle's `version.json` records the same. See §5 of [`windows-non-avx-launcher-crash.md`](./windows-non-avx-launcher-crash.md).

### 7. Bulk signing (lines ~360-396)
Scans `*.exe`, `*.dll`, and `*.node` under `bin/` and `Resources/`; native `.node` addons and Bun `.bin` shims are skipped because they are not signable PE files. The wrapper EXE (`KeepKeyVault.exe`) is rebuilt and signed later in step 9.

Skip patterns (treated as success):
- `.node` files — signtool doesn't support native addon binaries
- Files under `.bin\` — Bun shims with `.exe` extension are shell scripts, not real PE
- Files already validly signed (no double-sign)

**Failure handling**: any unexpected signing failure aborts the run unless `-AllowSignFailures` is passed. Mixed signed/unsigned in a release would trigger SmartScreen on the unsigned binaries and break enterprise allowlists.

### 8. Icon prep (lines ~402-462)
Converts the renamed-PNG `Resources/app.ico` to a real multi-size ICO (16/32/48/256px) using `System.Drawing`. `LoadImageW` at runtime can't load PNGs disguised as ICO, so this step is required for the title bar / taskbar icon.

### 9. Build wrapper EXE + rcedit + re-sign (lines ~464-588)
- Compiles `scripts/wrapper-launcher.zig` to `KeepKeyVault.exe` via Zig (`-target x86_64-windows -mcpu=baseline -O ReleaseSmall --subsystem windows`)
  - **`-mcpu=baseline` is load-bearing — do not drop it.** Without it Zig defaults to `-mcpu=native` and compiles the wrapper for the *build box's* CPU (AVX2), baking a VEX `vmovdqa` into `main()`'s prologue. On a no-AVX CPU (e.g. Intel Pentium Silver N5030 "Gemini Lake", SSE4.2 only) the app dies instantly at launch with `0xC000001D STATUS_ILLEGAL_INSTRUCTION` at `KeepKeyVault.exe+0x1b96`, before `bun.exe` ever runs. `baseline` = x86-64-v1, runs everywhere. See [`windows-non-avx-launcher-crash.md`](./windows-non-avx-launcher-crash.md).
  - **Verify baseline after build:** disassemble the produced `KeepKeyVault.exe` and confirm **zero** AVX/VEX instructions (`vmov*`, `vxor*`, `vpxor`, …); the byte sequence `c5 f9 7f` must be absent. PE sanity: `.text` VSize ≈ `0x5A46` (baseline), not `0x5CB6` (the AVX build that shipped in 1.4.3).
- Copies the DPI manifest next to the wrapper
- Runs `rcedit` to embed the icon into the wrapper and `launcher.exe`
- **Re-signs** both rcedit-modified EXEs — `rcedit` invalidates Authenticode signatures because `BeginUpdateResource` modifies the `.rsrc` section. Without this, the user-launched binary ships unsigned.

### 10. MAX_PATH staging (lines ~597-614)
The build tree has paths >260 chars (deep `node_modules`). Inno Setup silently skips such files. Workaround: use `robocopy` to stage everything into `C:\tmp\kk` first. Do not pass `/256`; that disables robocopy long-path support.

### 11. Inno Setup compile + installer sign (lines ~616-657)
`ISCC` produces `release-windows\KeepKey-Vault-<version>-win-x64-setup.exe`, then `signtool` signs the installer itself. The WebView2 bootstrapper is bundled into the installer and runs at install time (required on Windows 10).

### 12. Checksums (lines ~661-680)
The signing PC writes a local `SHA256SUMS-windows.txt` alongside the installer.
The Mac owner compares the signer’s digest to the draft and runs the single checksum step in [RELEASE.md](RELEASE.md).

## The device-protocol pitfall

`modules/device-protocol/lib/` is `.gitignore`d. The compiled protobuf files (`messages_pb.js`) only exist if built locally. **You cannot build `device-protocol` on Windows out of the box** — its `build:postprocess` step uses BSD `sed`, which is not present on Windows.

The script fails fast with this message:

```
FATAL: modules/device-protocol/lib/messages_pb.js is MISSING
This file is gitignored and must be built before the Windows build runs.
```

**Three ways to get `lib/`**:

1. **Build it on macOS / Linux**, then copy `modules/device-protocol/lib/` to the Windows machine. This is what the script docstring suggests. Works but is annoying.

2. **Use WSL** on the same Windows box:
   ```bash
   wsl
   cd /mnt/c/Users/<you>/kk/keepkey-vault/modules/device-protocol
   npm install
   npm run build
   exit
   ```
   The `lib/` directory is shared between WSL and Windows because of the `/mnt/c` path.

3. **Use Git Bash** with a real `sed` (Git Bash ships GNU sed):
   ```bash
   cd modules/device-protocol
   npm install
   npm run build
   ```
   Verify with `ls lib/messages_pb.js` afterward. This is the lightest-weight option and works on most setups.

After the file exists once, subsequent builds reuse it. Commit-or-don't is a separate policy question — currently we don't commit it.

---

## Smart App Control: sign Inno's internal engine

**This shipped broken in 1.4.11.** A normal single-file Inno installer
(`UseSetupLdr=yes`, the default) is a self-extractor: at runtime it unpacks an
**unsigned** `setup.tmp` engine into `%TEMP%\is-*` and executes it. **Smart App
Control (SAC)** and WDAC block unsigned code, so on any Windows 11 machine with
SAC on (the default on many clean installs) the installer dies immediately with
"Setup failed to initialize" (exit code 1) and logs **CodeIntegrity 3077/3033**
in `Microsoft-Windows-CodeIntegrity/Operational`. The outer `setup.exe` being
EV-signed does not help — SAC evaluates the extracted `setup.tmp` on its own, and
that file was not signed by the old post-build-only signing flow.

**The fix:** restore the normal single-file x64 loader and configure Inno's
`SignTool` during compilation. Inno then signs Setup, its extracted temporary
engine, and the generated uninstaller before embedding them. Signing only the
finished EXE after ISCC returns is not sufficient and is a release failure.

**The app itself is SAC-clean** — every shipped binary (`KeepKeyVault.exe`,
`launcher.exe`, `bin\bun.exe`, DLLs) is EV-signed and runs under SAC without a
block. Only the installer's extracted `setup.tmp` was the problem.

> **You MUST test the installer on a machine with Smart App Control ON (Enforce)
> before every release.** SAC-off machines install fine even with the broken
> single-exe — that is exactly how 1.4.11 slipped through (the 1.4.7 smoke test
> ran on a SAC-off box). Verify no 3077/3033 appears:
> ```powershell
> Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-CodeIntegrity/Operational';Id=3077,3033;StartTime=(Get-Date).AddMinutes(-5)}
> # (also confirm SAC is actually on: (Get-MpComputerStatus).SmartAppControlState -eq 'On')
> ```

Full incident write-up: [`docs/incidents/1.4.11-smart-app-control-installer-block.md`](./incidents/1.4.11-smart-app-control-installer-block.md).

---

## Verifying the release

After the script finishes, verify everything before uploading:

```powershell
$out = "release-windows"

# 1. Installer is signed
$installer = Get-ChildItem "$out\*.exe" | Select-Object -First 1
Get-AuthenticodeSignature $installer.FullName | Format-List
# Status should be: Valid

# 2. The signature includes a timestamp counter-signature
signtool verify /pa /v $installer.FullName
# Look for "The signature is timestamped"

# 3. SHA256SUMS-windows matches
Get-Content "$out\SHA256SUMS-windows.txt"
(Get-FileHash $installer.FullName -Algorithm SHA256).Hash.ToLower()
# Should match
```

**End-to-end smoke**:
1. Run the installer on a fresh Windows VM (or a machine that's never had KeepKey Vault installed)
2. Confirm the install dir is `%LOCALAPPDATA%\Programs\KeepKeyVault\` with no spaces
3. Plug in a KeepKey and verify the splash advances to the dashboard
4. Open `%LOCALAPPDATA%\com.keepkey.vault\vault-backend.log` and confirm the `[Boot] platform=win32` line appears at the top (the sync logger from 1.2.14 — if it's missing, the worker died early)

---

## Common failures

### `signtool: 0x8009200D` or "no certificates found"
The USB EV token isn't reachable. Re-plug the token, unlock it with the management software (SafeNet / Sectigo Code Signing tool), then re-run.

### `signtool: 0x80096004` or timestamp errors
DigiCert is rate-limiting or down. The script now retries Sectigo and GlobalSign automatically — if all three fail, wait 5 minutes and re-run.

### `Inno Setup compilation failed`
Almost always a MAX_PATH issue. Inno silently drops files; the compile fails when a needed file is missing. Confirm `$ShortStage` was populated:

```powershell
(Get-ChildItem -Recurse -File "C:\tmp\kk" | Measure-Object).Count
# Should be ~13,000+ files
```

If the count is low, robocopy hit a problem. Run it manually with full output:

```powershell
robocopy "projects\keepkey-vault\_build\dev-win-x64\keepkey-vault-dev" "C:\tmp\kk" /E
```

### `FATAL: modules/device-protocol/lib/messages_pb.js is MISSING`
See [The device-protocol pitfall](#the-device-protocol-pitfall) above.

### `Failed to compile wrapper EXE with Zig`
Zig not on PATH or not installed. `winget install zig.zig` and reopen the PowerShell session.

### Wrapper EXE has wrong icon / "unknown publisher"
This used to happen because `rcedit` invalidated the wrapper signature after signing. The script now re-signs after rcedit. If you see it on a current build, the re-sign step (line ~575) failed silently — check the build log for `[ERROR] Failed to sign: KeepKeyVault.exe`.

### App installs but shows no window
Most likely WebView2 is missing on Windows 10. The installer should have run the WebView2 bootstrapper (`MicrosoftEdgeWebview2Setup.exe`). Check `Add or Remove Programs` for "Microsoft Edge WebView2 Runtime"; if absent, run the bootstrapper manually.

For deeper diagnosis read `%LOCALAPPDATA%\com.keepkey.vault\vault-backend.log` and `HANDOFF-1.2.14-WIN10-WATCHDOG-CRASH.md` (sync logger details).

---

## Re-signing an existing installer

If you need to re-sign a pre-built installer (cert rotation, missed timestamp, etc.):

```powershell
$signtool = "C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"
$thumb    = "986AEBA61CF6616393E74D8CBD3A09E836213BAA"
$ts       = "http://timestamp.digicert.com"

& $signtool sign /sha1 $thumb /fd sha256 /tr $ts /td sha256 `
    /d "KeepKey Vault Installer" `
    "release-windows\KeepKey-Vault-<version>-win-x64-setup.exe"

# Verify
& $signtool verify /pa /v "release-windows\KeepKey-Vault-<version>-win-x64-setup.exe"
```

---

## Script parameters reference

| Param | Default | Purpose |
|---|---|---|
| `-SkipBuild` | off | Reuse existing `_build/`; only sign + package |
| `-SkipSign` | off | Build + package without signing (test builds) |
| `-FromStage` | off | Build nothing: sign the app in `C:\tmp\kk` and pack it. `sign_windows_release.py` calls it with GitHub's build |
| `-KeepStage` | off | Leave the finished app in `C:\tmp\kk`. GitHub's build uploads it from there |
| `-Thumbprint` | hardcoded | Cert thumbprint override; also reads `$env:KK_SIGN_THUMBPRINT` |
| `-TimestampUrls` | digicert/sectigo/globalsign | First-success retry list; pass a custom array if your CA is different |
| `-OutputDir` | `release-windows` | Final artifact directory |
| `-AllowSignFailures` | off | Don't abort on signing errors (for iteration on a non-signing machine) |

---

## Release checklist

For a release signed with `sign_windows_release.py` only the tests of the installer are left. The other lines are
for a build made on the PC, before tagging and uploading:

- [ ] Working tree is clean on the release branch (`git status` is empty)
- [ ] `package.json` version matches the intended release
- [ ] `modules/device-protocol/lib/messages_pb.js` is present
- [ ] Matching CI DLL is staged at `projects\keepkey-vault\emulator-bundle\libkkemu.dll`
- [ ] EV token plugged in, unlocked, certificate visible
- [ ] Run `.\scripts\preflight-windows.ps1 -Strict`
- [ ] Run `.\scripts\build-windows-production.ps1`
- [ ] **Non-AVX:** `KeepKeyVault.exe` disassembles to **0** AVX/VEX instructions (`.text` VSize ≈ `0x5A46`; `c5 f9 7f` absent) — see step 9
- [ ] **Non-AVX:** bundled `bun.exe` banner reads `Windows x64 (baseline)` and version ≥ 1.3.14 — see step 6
- [ ] Verify the single-file installer signature via `signtool verify /pa /v`
- [ ] **Smart App Control:** download and run the installer EXE on a machine with **SAC ON (Enforce)** — installs with **no** CodeIntegrity 3077/3033. This is mandatory and non-negotiable; SAC-off machines are NOT a valid test.
- [ ] Smoke-test the installer on a clean Windows VM
- [ ] **No-window recovery:** exercise a controlled startup failure where the native wrapper runs but no Vault window appears. After 30 seconds, confirm a native “KeepKey Vault could not open” message appears, the splash closes, and the clipboard contains only the version, platform, `no application window` failure, launcher state, and exit code. Paste it into a text editor and confirm the message directs the tester to `keepkey.com/support`. It must not contain a username, filesystem path, environment variable, wallet/device identifier, address, xpub, transaction data, credential, or log contents.
- [ ] **No-window privacy:** repeat the recovery test with networking disabled. The same support message and clipboard report must work; confirm the wrapper makes no telemetry request and sends no report automatically.
- [ ] **Non-AVX (if hardware available):** app launches past the splash on a no-AVX CPU (Gemini Lake N5030/N4020) instead of `0xC000001D`
- [ ] Compare `SHA256SUMS-windows.txt` against the installer EXE hash
- [ ] Give the Mac release owner the independently verified EXE hash and the completed test record. Hold the draft on any mismatch.
- [ ] Run the installed app, pair a real device, confirm `vault-backend.log` has the expected boot lines
- [ ] Add an emulator without dropping a DLL. Confirm firmware 7.17.0.
- [ ] Inspect the installed DLL with Get-AuthenticodeSignature and Get-FileHash.
      Confirm the expected signer and the same SHA-256 in the packaged Bun entry.
      With disposable fixtures, check a reviewed ClearSign transaction and the
      Zcash NU7 readiness gate. Cancel at device review without broadcasting.
      Record the build, DLL hash and result. A signed installer is required.
- [ ] With an **initialized Windows emulator**, run the 64 KB Randomness Audit; progress must reach 100%, the report must render, and the emulator poll thread must remain responsive. Run it twice and confirm the two sample SHA-256 values differ. A frozen audit or transport timeout blocks release.
- [ ] On the emulator, run certified ETH→SOL ClearSign; labelled review appears and no Advanced Mode prompt is shown
