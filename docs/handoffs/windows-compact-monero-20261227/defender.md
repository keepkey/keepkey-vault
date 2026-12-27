# Windows Defender investigation

27 December 2026 • KeepKey Vault / KeepKey Desktop for Windows x64

## Finding

Treat the alert as unresolved. The report names `Trojan:Win32/Wacatac.A!ml`, threat ID `2147735504`, at `%LOCALAPPDATA%\Programs\KeepKeyVault\Resources\app\monero-tools\monero-wallet-rpc.exe`. That file is the wallet RPC program. The separate node executable is `monerod.exe`.

The RPC in the signed 1.7.8 installer matched the digest recorded when the Windows build prepared the official Monero binaries, including in the [1.7.10 Windows build](https://github.com/keepkey/keepkey-vault/actions/runs/52022124898/job/160862894790). This makes a false positive plausible. [Monero warns that security software can flag its executables](https://www.getmonero.org/downloads/index.html). [Microsoft’s detection page](https://www.microsoft.com/en-us/wdsi/threats/malware-encyclopedia-description?name=Trojan%3AWin32%2FWacatac.A%21ml&threatid=2147735504) describes a threat category. It supplies no verdict on this particular hash.

The report lacks a Vault version, installer digest and affected-file digest. No Windows host or current Defender scan was available. The current signed installer and upstream Windows ZIP could not be independently fetched here. The byte examination covered the signed 1.7.8 installer. For 1.7.10 the evidence is the published asset digest and CI records. Neither a matching release hash nor an installer signature alone establishes safety on the reporting machine.

## Evidence and trust boundaries

1. Matched the [published 1.7.8 installer digest](https://github.com/keepkey/keepkey-vault/releases/expanded_assets/v1.7.8) against a local 443,798,008-byte copy. Checked its Authenticode content signature, KEY HODLERS LLC certificate thumbprint `986AEBA61CF6616393E74D8CBD3A09E836213BAA` and DigiCert timestamp of 2026-12-21 21:38:24 UTC offline. No live revocation check was performed.
2. Read its Inno 6.7 file table, unpacked the selected files without running any Windows code and verified the extracted file hashes. The outer installer and the Vault worker are signed. The Windows packaging script deliberately preserves the exact upstream and reviewed bytes of the four helpers below. It excludes them from additional Authenticode signing. See [the signing policy](../../../scripts/build-windows-production.ps1).
3. Verified the repository's [pinned release hash list](../../../projects/keepkey-vault/monero-cli/vendor-source/hashes.txt) with GPG using the [Monero-published fingerprint](https://www.getmonero.org/resources/user-guides/verification-allos-advanced.html) `81AC591FE9C4B65C5806AFC3F0AF4D462A0BDF92`. The [upstream archive digest](https://github.com/monero-project/monero/releases/tag/v0.18.5.4) applies to the ZIP. [Vault preparation](../../../projects/keepkey-vault/monero-cli/prepare.py) authenticates the archive before extraction, then computes the individual hashes. The CI preparation logs from 1.7.5 through 1.7.10 recorded the same wallet RPC digest.
4. Checked the extracted helper bytes against their build metadata and the native adapter and verifier manifests. The Windows verifier load was simulated on macOS for this layout test. The real macOS verifier was loaded and tested separately.

| Object | SHA-256 |
| --- | --- |
| [1.7.8 signed setup](https://github.com/keepkey/keepkey-vault/releases/expanded_assets/v1.7.8) | `f3961fda26f89cd4b28a575c92f6acb9a17cb77491fce3eb50d6358bb0391a68` |
| [1.7.10 signed setup, published](https://github.com/keepkey/keepkey-vault/releases) | `967f4a5fe44f40e87ec62146b46861e3567ffce0f5a2b71f5b7461324aa73282` |
| Monero CLI Windows x64 0.18.5.4 ZIP | `1ccac3b476ba75bf6dfdfa848f6520a79b64cdf3457a160eaa0dad82d5a2a042` |
| **monero-wallet-rpc.exe**, 39,785,503 bytes | `11112433f043b0cad8093d2e2abbd15bbe1914b40929f41d1f90798e7d436239` |
| monerod.exe | `08a63d368e6443ac4359434d3d816f2b9663fa457c7e2bc158684e4d34e8f2a5` |
| monero-host-adapter.exe | `2f1aaa0eec66bbc341b769885fe3e87da4affdde09ba4c0986b522ac9262a78c` |
| monero_core_verify.dll | `a31aad03f8a7dc10cf5ac812ec1928dda6ce858e51e9df09c0c3357cb6f24fee` |

### Why users see this with Monero off

[Electrobun](../../../projects/keepkey-vault/electrobun.config.ts) stages the Monero files when prepared. [Inno](../../../scripts/installer.iss) copies the resources during installation. Monero is opt-in at runtime, so a file can be scanned during installation even if nobody enables the feature. The existing [watch wallet service](../../../projects/keepkey-vault/monero-cli/src/wallet.ts) uses a private local wallet RPC with a random port, authentication and a temporary watch-only wallet. It is separate from the blockchain node.

I reproduced the missing-file path using a disposable staging directory. The worker failed before a monitoring key was requested. The old manager treated the worker's explicit negative handshake as invalid data and the settings panel displayed a generic startup failure. This spike recognizes only the fixed missing-or-unverifiable-tools response and gives safe localized guidance. Other unexpected child messages stay generic. It also [pins Windows file digests independently](../../../projects/keepkey-vault/monero-cli/windows-tools.json) in addition to checking adjacent metadata. Updating Monero now requires reviewing both extracted Windows hashes again.

## Triage for release engineering

- Keep Defender active and the original quarantine intact. Ask for the exact Vault version and download source, time with timezone, detection name, redacted path and Defender engine and security intelligence versions. Request only the relevant fields from [Defender events 1116 and 1117](https://learn.microsoft.com/en-us/defender-endpoint/troubleshoot-microsoft-defender-antivirus), if available. Do not collect wallet files, wallet logs, addresses, view keys or recovery words.
- For the original downloaded installer, compare the [SHA-256](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/get-filehash) with the matching release and check the [Authenticode signature](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-authenticodesignature). These read-only examples assume the named file is already present. If the RPC is absent, leave it quarantined.

```powershell
$setup = '.\KeepKey-Vault-1.7.10-win-x64-setup.exe'
Get-FileHash -LiteralPath $setup -Algorithm SHA256 | Select-Object -ExpandProperty Hash
Get-AuthenticodeSignature -LiteralPath $setup |
  Select-Object Status, @{Name='Signer';Expression={$_.SignerCertificate.Subject}}
$rpc = Join-Path $env:LOCALAPPDATA 'Programs\KeepKeyVault\Resources\app\monero-tools\monero-wallet-rpc.exe'
if (Test-Path -LiteralPath $rpc -PathType Leaf) {
  Get-FileHash -LiteralPath $rpc -Algorithm SHA256 | Select-Object -ExpandProperty Hash
}
Get-MpComputerStatus |
  Select-Object AMEngineVersion, AntivirusSignatureVersion, AntivirusSignatureLastUpdated
```

- If the installer signature is invalid, the source is unexpected, or a version-specific hash differs, stop testing that copy, pause use of the affected installation and escalate to the security team. Investigate the release and host separately.
- For matching bytes, reproduce on a clean Windows x64 test host with current Defender protections active. Record setup and file hashes, action, timestamp and detection metadata. Compare an independently verified current release with the binary extracted from the signed upstream ZIP in controlled release engineering. Do not ask a user to retrieve a quarantined file.
- Submit any matching false-positive candidate through [Microsoft's software developer channel](https://www.microsoft.com/en-us/wdsi/filesubmission) after authorization. Use the verified upstream or release-engineering copy and include no wallet material. Keep the submission ID and retest on updated security intelligence before communicating a resolution.

## Suggested support reply

> Thanks for reporting the Defender alert. Please leave the file in quarantine and keep Defender enabled. We’re investigating the Monero wallet component included with Vault. Could you share the Vault version, where you downloaded it, the approximate time of the alert, and a cropped screenshot of the detection name and action with your username removed? If you still have the original installer, its SHA-256 would help us identify the build. Please don’t send wallet data, logs, recovery words, or the quarantined file.

## Draft for Microsoft review

> We develop KeepKey Vault, published by KEY HODLERS LLC. A Windows user reported that Microsoft Defender quarantined the bundled monero-wallet-rpc.exe as Trojan:Win32/Wacatac.A!ml (2147735504). Please review the classification for the matching file. Vault uses Monero’s upstream watch-only wallet RPC for opt-in monitoring. Our Windows CI records SHA-256 11112433f043b0cad8093d2e2abbd15bbe1914b40929f41d1f90798e7d436239 for the executable from Monero CLI 0.18.5.4 x64. We also verified that digest in our signed 1.7.8 package. The upstream release is https://github.com/monero-project/monero/releases/tag/v0.18.5.4. We preserve the upstream binary unchanged and sign the installer. Please advise whether the detection is correct or requires a security intelligence update.

Add the verified affected version, installer digest, current reproduction environment and date before submission. Neither draft has been sent.
