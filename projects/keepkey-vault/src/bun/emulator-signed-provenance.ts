import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { EMULATOR_RECEIPT_FILENAME, certifiedEmulatorSourceSha256, reviewedEmulatorReceiptSource } from '../shared/emulator-receipt'

// Replaced exactly once in the built Windows entry by the release signer.
// No runtime environment variable, adjacent file or imported build supplies this pin.
const signedWindowsEmulator = 'KK_SIGNED_EMULATOR_SHA256_0000000000000000000000000000000000000000000000000000000000000000'

/** Match bytes at the real app path to the signed macOS receipt or the
 * Windows digest embedded in this executable code during packaging. */
export function reviewedBundledEmulatorSourceSha256(loadedPath: string | null, loadedSha256: string | null): string | null {
  if (!loadedPath || !loadedSha256) return null
  const filename = process.platform === 'darwin' ? 'libkkemu.dylib'
    : process.platform === 'win32' ? 'libkkemu.dll' : null
  if (!filename) return null
  try {
    const codeDirectory = realpathSync(import.meta.dir)
    const bundleDirectory = resolve(codeDirectory, '../emulator')
    if (realpathSync(bundleDirectory) !== bundleDirectory) return null
    const bundledPath = join(bundleDirectory, filename)
    if (!lstatSync(bundledPath).isFile() || realpathSync(loadedPath) !== realpathSync(bundledPath)
      || dirname(realpathSync(bundledPath)) !== bundleDirectory) return null
    const actualSha256 = createHash('sha256').update(new Uint8Array(readFileSync(bundledPath))).digest('hex')
    if (actualSha256 !== loadedSha256) return null
    if (filename === 'libkkemu.dll') {
      return signedWindowsEmulator === 'KK_SIGNED_EMULATOR_SHA256_' + actualSha256
        ? certifiedEmulatorSourceSha256(filename) : null
    }
    const receiptPath = join(bundleDirectory, EMULATOR_RECEIPT_FILENAME)
    const receiptStat = lstatSync(receiptPath)
    if (!receiptStat.isFile() || receiptStat.size > 8192) return null
    return reviewedEmulatorReceiptSource(JSON.parse(readFileSync(receiptPath, 'utf8')), filename, actualSha256)
  } catch { return null }
}
