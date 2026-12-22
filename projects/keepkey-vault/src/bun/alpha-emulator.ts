import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// BitHighlander/keepkey-firmware CI 49829860286, artifact 17015282089.
// A separate selectable simulator. It never replaces the certified default.
export const ALPHA_REVISION = '007881311631db017218a6d706edf28bb30fb8d6'
export const ALPHA_SHA256 = '3d00049450e8f9d86cfc6e70cc55e74bc22f99c01209288264f44b11e76bd256'
export const ALPHA_LABEL = '7.17.0 alpha · 007881311 · NEAR 1Click'
export const ALPHA_FILE = 'libkkemu-macos-arm64.dylib'

/** The picker resolves this ID only from the audited build locations. An
 * imported library or a different build cannot opt itself into root trust. */
export function pinnedAlphaRoot(selectedId: string | null, loadedSha256: string, override?: string) {
  if (selectedId !== ALPHA_SHA256 || loadedSha256 !== ALPHA_SHA256 || override) return null
  return 'production' as const
}

export function assertAlphaEmulator(file: string) {
  if (!lstatSync(file).isFile() ||
    createHash('sha256').update(new Uint8Array(readFileSync(file))).digest('hex') !== ALPHA_SHA256) {
    throw new Error('The 1Click alpha emulator failed its integrity check.')
  }
}

export function alphaEmulatorBuild(importDir: string, platform: string, arch: string, selected: string | null) {
  if (platform !== 'darwin' || arch !== 'arm64') return
  // Only the app's own resources or the project's own staged source.
  for (const path of [resolve(importDir, '..', 'emulator', 'alpha', ALPHA_FILE),
    resolve(importDir, '..', '..', 'emulator-bundle', 'alpha', ALPHA_FILE)]) {
    try {
      assertAlphaEmulator(path)
      return { id: ALPHA_SHA256, label: ALPHA_LABEL, version: '7.17.0', path, selected: selected === ALPHA_SHA256 }
    } catch { /* absent or tampered */ }
  }
}
