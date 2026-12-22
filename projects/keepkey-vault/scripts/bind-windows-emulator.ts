/** Release-only. Pin the signed DLL in the built Bun entry before packaging.
 * The signer verifies the Authenticode chain and thumbprint between phases.
 * Windows does not authenticate a JSON file lying next to a signed DLL. */
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { certifiedEmulatorSourceSha256 } from '../src/shared/emulator-receipt'

const pin = 'KK_SIGNED_EMULATOR_SHA256_'
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
function readRegular(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file')
  return new Uint8Array(readFileSync(path))
}

/** Cover every byte of the PE image including section gaps and overlay. Only
 * the checksum, certificate-directory entry, and final certificate can change.
 * The pristine image can gain up to seven zero bytes of alignment padding. */
export function windowsImageIdentity(bytes: Uint8Array, signed: boolean): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  const pe = u32(60)
  const opt = pe + 24
  if (u16(0) !== 0x5a4d || pe < 64 || u32(pe) !== 0x4550 || u16(pe + 4) !== 0x8664 ||
      u16(pe + 20) < 152 || u16(opt) !== 0x20b || u32(opt + 108) < 5) {
    throw new Error('Invalid x64 emulator image')
  }
  const start = u32(opt + 144)
  const size = u32(opt + 148)
  if (signed) {
    if (start < opt + u16(pe + 20) || start % 8 || size < 16 || size % 8 ||
        start + size !== bytes.length || Math.ceil(u32(start) / 8) * 8 !== size ||
        u16(start + 4) !== 0x200 || u16(start + 6) !== 2) {
      throw new Error('Expected a single final Authenticode signature')
    }
  } else if (start || size) throw new Error('Expected an unsigned emulator')
  const imageSize = signed ? start : Math.ceil(bytes.length / 8) * 8
  const image = new Uint8Array(imageSize)
  image.set(bytes.subarray(0, imageSize))
  image.fill(0, opt + 64, opt + 68)
  image.fill(0, opt + 144, opt + 152)
  return sha(image)
}

export function measurePristineEmulator(path: string): string {
  const bytes = readRegular(path)
  if (basename(path) !== 'libkkemu.dll' || sha(bytes) !== certifiedEmulatorSourceSha256('libkkemu.dll')) {
    throw new Error('Expected the certified Windows emulator build input')
  }
  return windowsImageIdentity(bytes, false)
}

export function bindWindowsEmulator(entry: string, path: string, before: string, verifiedSha: string) {
  const bytes = readRegular(path)
  const actual = sha(bytes)
  if (basename(path) !== 'libkkemu.dll' || actual !== verifiedSha || windowsImageIdentity(bytes, true) !== before) {
    throw new Error('Emulator changed during signing or signature verification')
  }
  const data = readRegular(entry)
  const code = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  const marker = pin + '0'.repeat(64)
  const index = code.indexOf(marker)
  if (index === -1 || index !== code.lastIndexOf(marker)) throw new Error('Expected exactly one unbound emulator pin')
  const result = code.replace(marker, pin + actual)
  if (new TextEncoder().encode(result).length !== data.length) throw new Error('Invalid Bun entry encoding')
  writeFileSync(entry, result)
  if (readFileSync(entry, 'utf8') !== result) throw new Error('Failed to bind the signed emulator')
}

if (import.meta.main) {
  const [operation, dll, entry, before, verifiedSha] = process.argv.slice(2)
  if (operation === '--measure' && dll) console.log(measurePristineEmulator(dll))
  else if (operation === '--bind' && dll && entry && before && verifiedSha) bindWindowsEmulator(entry, dll, before, verifiedSha)
  else throw new Error('Expected --measure DLL or --bind DLL ENTRY PRISTINE_IMAGE_HASH SIGNED_FILE_HASH')
}
