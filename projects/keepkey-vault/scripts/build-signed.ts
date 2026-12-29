#!/usr/bin/env bun
/**
 * Release wrapper for the stable and canary channels. Keep development
 * Monero artifacts out even if they are staged in the same checkout.
 */
import { join, resolve } from 'node:path'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { buildElectrobun } from './build-electrobun'
import { writeZcashNu7Manifest } from './write-zcash-nu7-manifest'
import { verifyEmulatorBeforeSigning, writeEmulatorSigningReceipt } from './write-emulator-signing-receipt'
import { createMacosSigningShim } from './macos-signing/shim'
import pkg from '../package.json'

const env = process.argv[2] || 'stable'
if (!['stable', 'canary'].includes(env)) throw new Error('Signed builds require the stable or canary channel.')
let emulatorSource: string | undefined
let emulatorReceiptSource: string | undefined
let zcashSource: string | undefined

// Record the bytes that will actually ship. Local signing uses disposable
// copies so the reviewed source inputs retain their original checksums.
const zcashExecutable = process.platform === 'win32' ? 'zcash-cli.exe' : 'zcash-cli'
const zcashInput = resolve(import.meta.dir, '..', 'zcash-cli', 'target', 'release', zcashExecutable)
if (existsSync(zcashInput)) {
  let manifestBinary = zcashInput
  if (process.platform === 'darwin' && process.env.CI !== 'true') {
    const developer = process.env.ELECTROBUN_DEVELOPER_ID
    const team = process.env.ELECTROBUN_TEAMID
    if (!developer || !team) throw new Error('Developer ID and Team ID are required for the Zcash helper signature.')
    zcashSource = join('_build', '_signed_zcash', zcashExecutable)
    manifestBinary = resolve(import.meta.dir, '..', zcashSource)
    mkdirSync(resolve(import.meta.dir, '..', '_build', '_signed_zcash'), { recursive: true })
    copyFileSync(zcashInput, manifestBinary)
    const signed = Bun.spawnSync(['codesign', '--force', '--verbose', '--timestamp', '--options', 'runtime',
      '--sign', `Developer ID Application: ${developer} (${team})`, manifestBinary], { stdout: 'inherit', stderr: 'inherit' })
    if (signed.exitCode !== 0) process.exit(signed.exitCode ?? 1)
  }
  writeZcashNu7Manifest(manifestBinary)
}

// Stable/canary packages for supported emulator hosts must never silently ship
// without the certified library pinned in the Vault bundle manifest.
if (process.platform === 'darwin' || process.platform === 'win32') {
  const lib = process.platform === 'win32' ? 'libkkemu.dll' : 'libkkemu.dylib'
  const staged = join(import.meta.dir, '..', 'emulator-bundle', lib)
  if (!existsSync(staged)) {
    console.error(`[release] Missing bundled emulator: ${staged}`)
    console.error('[release] Run make stage-pinned-emulator to stage the artifact pinned by Vault.')
    process.exit(1)
  }

  const reviewedSource = verifyEmulatorBeforeSigning(staged)

  // Apple notarization requires every embedded Mach-O to carry a timestamped
  // Developer ID signature. Verify-certified-emulator runs before this wrapper
  // in the release target, so sign a disposable copy and leave the immutable
  // certified artifact untouched for reproducible hash checks.
  if (process.platform === 'darwin' && process.env.CI !== 'true') {
    const developer = process.env.ELECTROBUN_DEVELOPER_ID
    const team = process.env.ELECTROBUN_TEAMID
    if (!developer || !team) {
      console.error('[release] ELECTROBUN_DEVELOPER_ID and ELECTROBUN_TEAMID are required for the emulator signature.')
      process.exit(1)
    }
    emulatorSource = join('_build', '_signed_emulator', lib)
    const signedCopy = join(import.meta.dir, '..', emulatorSource)
    mkdirSync(join(import.meta.dir, '..', '_build', '_signed_emulator'), { recursive: true })
    copyFileSync(staged, signedCopy)
    const signed = Bun.spawnSync([
      'codesign', '--force', '--verbose', '--timestamp', '--options', 'runtime',
      '--sign', `Developer ID Application: ${developer} (${team})`, signedCopy,
    ], { stdout: 'inherit', stderr: 'inherit' })
    if (signed.exitCode !== 0) process.exit(signed.exitCode ?? 1)
    writeEmulatorSigningReceipt(signedCopy, reviewedSource)
    emulatorReceiptSource = join('_build', '_signed_emulator', 'nu7-emulator-receipt.json')
  }
}

if (process.env.KEEPKEY_INCLUDE_MONERO_EMULATOR === '1') {
  console.error('[release] The Monero research emulator is a development artifact; its signing and deployment target are not release-certified.')
  process.exit(1)
}

const buildEnvironment = {
  ...process.env,
  ...(emulatorSource ? { KEEPKEY_EMULATOR_SOURCE: emulatorSource } : {}),
  ...(emulatorReceiptSource ? { KEEPKEY_EMULATOR_RECEIPT_SOURCE: emulatorReceiptSource } : {}),
  ...(zcashSource ? { KEEPKEY_ZCASH_CLI_SOURCE: zcashSource } : {}),
  KEEPKEY_BUILD_TARGET: env,
}

// Hutch force-re-signs native code. Preserve only the exact, pre-signed
// bytes whose checksums our runtime receipts record; it still signs all other
// native code and the outer app itself, then packs its own update artifacts.
const projectRoot = resolve(import.meta.dir, '..')
const helpers: { bundleRelativePath: string; signedSourcePath: string }[] = []
if (emulatorSource) helpers.push({ bundleRelativePath: 'Contents/Resources/app/emulator/libkkemu.dylib', signedSourcePath: resolve(projectRoot, emulatorSource) })
if (zcashSource) helpers.push({ bundleRelativePath: 'Contents/Resources/app/zcash-cli', signedSourcePath: resolve(projectRoot, zcashSource) })
const signing = helpers.length ? createMacosSigningShim({
  bundlePath: join(projectRoot, '_build', `${env}-macos-${process.arch}`, `${env === 'stable' ? pkg.name : `${pkg.name}-${env}`}.app`),
  helpers,
  environment: buildEnvironment,
}) : null
try {
  buildElectrobun(env, signing?.environment ?? buildEnvironment)
} finally {
  signing?.cleanup()
}
