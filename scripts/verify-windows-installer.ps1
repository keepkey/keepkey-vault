# Read-only check for both fresh downloads and a resumed signing session.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Installer,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$Sha256,
    [string]$Thumbprint = $(if ($env:KK_SIGN_THUMBPRINT) { $env:KK_SIGN_THUMBPRINT } else { '986AEBA61CF6616393E74D8CBD3A09E836213BAA' })
)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Installer
if ($file.PSIsContainer -or $file.Extension -ne '.exe' -or $file.Length -eq 0) {
    throw 'Expected the single Desktop installer EXE.'
}
$actual = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
if ($actual -ne $Sha256) { throw 'Installer digest differs from the signer record.' }
$sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $Thumbprint -or
    -not $sig.TimeStamperCertificate) {
    throw 'Expected a valid, timestamped signature from the approved release certificate.'
}
Write-Output ("Verified {0}, {1} bytes, signer {2}, SHA-256 {3}" -f $file.Name, $file.Length, $sig.SignerCertificate.Subject, $actual)
