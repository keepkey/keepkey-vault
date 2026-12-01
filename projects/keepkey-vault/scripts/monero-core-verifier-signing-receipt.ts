#!/usr/bin/env bun
/**
 * For scripts/sign-macos-app.sh, which re-signs every dylib in an assembled app (the
 * Intel release path). codesign changes the Core verifier's bytes, so the raw-hash pin
 * no longer matches and Desktop needs the signed-byte receipt, sealed by the outer app
 * signature (the receipt the Apple silicon build writes in build-signed.ts).
 *
 *   --check  before signing: the bundled verifier is the reviewed raw bytes, or a signed
 *            copy whose existing receipt names exactly these bytes.
 *   --record after signing: write the receipt for the newly signed bytes.
 *
 * The platform is passed explicitly: an Intel app is often signed on an Apple silicon Mac.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkMoneroCoreVerifierReceipt, checkRawMoneroCoreVerifier, moneroCoreVerifierArtifact,
  moneroCoreVerifierReceipt, moneroCoreVerifierSha256, MONERO_CORE_VERIFIER_RECEIPT,
} from '../src/bun/monero-core-verifier-artifact'

export function checkBundledVerifier(directory: string, platform: string): boolean {
  const artifact = moneroCoreVerifierArtifact(platform)
  if (!artifact) return false
  const library = join(directory, artifact.filename), receipt = join(directory, MONERO_CORE_VERIFIER_RECEIPT)
  if (checkRawMoneroCoreVerifier(library, platform)) return true
  try {
    return existsSync(receipt) && checkMoneroCoreVerifierReceipt(JSON.parse(readFileSync(receipt, 'utf8')), moneroCoreVerifierSha256(library), platform)
  } catch { return false }
}

export function recordSignedVerifier(directory: string, platform: string): string {
  const artifact = moneroCoreVerifierArtifact(platform)
  if (!artifact) throw new Error(`No reviewed Monero Core verifier for ${platform}`)
  const receipt = join(directory, MONERO_CORE_VERIFIER_RECEIPT)
  const value = moneroCoreVerifierReceipt(moneroCoreVerifierSha256(join(directory, artifact.filename)), platform)
  writeFileSync(receipt, JSON.stringify(value, null, 2) + '\n', { mode: 0o644 })
  return receipt
}

if (import.meta.main) {
  const [mode, directory, platform] = process.argv.slice(2)
  if (!['--check', '--record'].includes(mode) || !directory || !platform) {
    throw new Error('Usage: bun scripts/monero-core-verifier-signing-receipt.ts --check|--record DIRECTORY PLATFORM')
  }
  if (mode === '--check') {
    if (!checkBundledVerifier(directory, platform)) {
      console.error('ERROR: the bundled Monero Core verifier is neither the reviewed bytes nor a receipted signed copy')
      process.exit(1)
    }
  } else {
    console.log(recordSignedVerifier(directory, platform))
  }
}
