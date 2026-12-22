import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { confirmedDeviceCipher, type CipherWallet } from './password-device'
import { FILE_VAULT_LIMIT, type FileVaultAction, type FileVaultResult } from '../shared/file-vault'

// Version 1. The header (magic, version, random ID and nonce) is authenticated.
// The original filename and length are inside the ciphertext, followed by a 16-byte GCM tag.
const MAGIC = Uint8Array.of(0x4b, 0x4b, 0x56, 0x46, 1)
const ID = 16, NONCE = 12, TAG = 16
const HEADER = MAGIC.length + ID + NONCE
const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()
const invalid = () => new Error('Invalid vault file')

function filename(value: string) {
  const name = encoder.encode(value)
  // A filename in an imported vault is data, never a path or an alternate data stream.
  if (!name.length || name.length > 230 || value !== basename(value) || /[. ]$/.test(value) ||
      /[\\/<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) || decoder.decode(name) !== value) throw invalid()
  return name
}

function validHeader(input: Uint8Array) {
  if (input.length < HEADER + TAG + 2 || input.length > FILE_VAULT_LIMIT + HEADER + TAG + 231 ||
      !MAGIC.every((byte, i) => byte === input[i])) throw invalid()
  return input.subarray(0, HEADER)
}

function newHeader() {
  const header = new Uint8Array(HEADER)
  header.set(MAGIC)
  header.set(randomBytes(ID + NONCE), MAGIC.length)
  return header
}

// Stable domain and path m/10016'/13'/1'. Never reuse password-bank or disk-image keys.
async function fileKey(wallet: CipherWallet, header: Uint8Array): Promise<Uint8Array> {
  const label = 'KeepKey file v1 ' + Buffer.from(header.subarray(MAGIC.length, MAGIC.length + ID)).toString('hex')
  const response = await confirmedDeviceCipher(wallet, [0x80002720, 0x8000000d, 0x80000001], label)
  if (typeof response === 'string' && !/^[A-Za-z0-9+/]{43}=$/.test(response)) throw invalid()
  const material = typeof response === 'string' ? Buffer.from(response, 'base64') : response
  if (!(material instanceof Uint8Array)) throw invalid()
  try {
    if (material.length !== 32 || !material.some(Boolean)) throw invalid()
    const hash = createHash('sha256').update('KeepKey/file-vault/v1\0')
      .update(new Uint8Array(material.buffer, material.byteOffset, material.length)).digest()
    return new Uint8Array(hash.buffer, hash.byteOffset, hash.length)
  } finally { material.fill(0) }
}

function encrypt(header: Uint8Array, key: Uint8Array, bytes: Uint8Array, name: string) {
  const named = filename(name)
  const cipher = createCipheriv('aes-256-gcm', key, header.subarray(-NONCE))
  cipher.setAAD(header)
  const result = new Uint8Array(HEADER + 1 + named.length + bytes.length + TAG)
  result.set(header)
  let offset = HEADER
  for (const block of [cipher.update(Uint8Array.of(named.length)), cipher.update(named), cipher.update(bytes), cipher.final(), cipher.getAuthTag()]) {
    result.set(block, offset)
    offset += block.length
  }
  return result
}

function decrypt(header: Uint8Array, key: Uint8Array, bytes: Uint8Array) {
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(-NONCE))
  decipher.setAAD(header)
  decipher.setAuthTag(bytes.subarray(-TAG))
  const decoded = decipher.update(bytes.subarray(HEADER, -TAG))
  try {
    // Do not use any plaintext, even the name, before verifying the entire file.
    if (decipher.final().length || !decoded[0] || decoded.length < 1 + decoded[0]) throw invalid()
    const body = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.length)
    const name = decoder.decode(body.subarray(1, 1 + decoded[0]))
    filename(name)
    const data = body.subarray(1 + decoded[0])
    if (data.length > FILE_VAULT_LIMIT) throw invalid()
    body.fill(0, 0, body.length - data.length)
    return { name, data }
  } catch (error) {
    decoded.fill(0)
    throw error
  }
}

async function readOneFile(path: string, max: number) {
  if (!isAbsolute(path)) throw invalid()
  const original = await lstat(path)
  if (!original.isFile() || original.size > max) throw invalid()
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  const bytes = new Uint8Array(original.size)
  try {
    const before = await file.stat()
    if (!before.isFile() || before.dev !== original.dev || before.ino !== original.ino || before.size !== bytes.length) throw invalid()
    let pos = 0
    while (pos < bytes.length) {
      const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) throw invalid()
      pos += bytesRead
    }
    const after = await file.stat()
    if (before.mtimeMs !== after.mtimeMs || after.size !== bytes.length) throw invalid()
    return bytes
  } catch (error) { bytes.fill(0); throw error }
  finally { await file.close() }
}

async function saveCopy(dir: string, name: string, bytes: Uint8Array, check: () => void) {
  if (!isAbsolute(dir) || !(await lstat(dir)).isDirectory()) throw invalid()
  if (await realpath(dir) !== dir) throw invalid()
  const path = join(dir, name)
  check()
  const file = await open(path, 'wx', 0o600)
  try {
    check()
    await file.writeFile(bytes)
    await file.sync()
    check()
  } catch (error) {
    // Only remove the incomplete copy we just created.
    const own = await file.stat().catch(() => null)
    const now = await lstat(path).catch(() => null)
    if (own && now?.isFile() && own.dev === now.dev && own.ino === now.ino) await unlink(path).catch(() => {})
    throw error
  } finally { await file.close() }
}

type Session = { wallet: CipherWallet; current(): boolean }
type UI = {
  enabled(): boolean
  session(): Session | null
  pick(directory: boolean, action: FileVaultAction): Promise<string[]>
  confirm(action: FileVaultAction, input: string, output: string): Promise<boolean>
}

/** Native dialogs supply both paths. The renderer supplies an action and receives only a status. */
export function createFileVault(ui: UI) {
  let busy = false
  return async (action: FileVaultAction): Promise<FileVaultResult> => {
    if (!ui.enabled()) return 'disabled'
    if (busy) return 'busy'
    if (action !== 'encrypt' && action !== 'decrypt') return 'invalid'
    const session = ui.session()
    if (!session || !session.current()) return 'device'
    const check = () => { if (!ui.enabled() || !session.current()) throw invalid() }
    let input: Uint8Array | undefined, key: Uint8Array | undefined, output: Uint8Array | undefined
    busy = true
    try {
      const files = await ui.pick(false, action)
      if (files.length !== 1 || !files[0]) return 'cancelled'
      check()
      const sealing = action === 'encrypt'
      const source = files[0]
      if (sealing) filename(basename(source))
      input = await readOneFile(source, FILE_VAULT_LIMIT + (sealing ? 0 : HEADER + TAG + 231))
      const header = sealing ? newHeader() : validHeader(input)
      check()
      const folders = await ui.pick(true, action)
      if (folders.length !== 1 || !folders[0]) return 'cancelled'
      if (!isAbsolute(folders[0]) || !(await lstat(folders[0])).isDirectory()) return 'invalid'
      const folder = await realpath(folders[0])
      check()
      key = await fileKey(session.wallet, header)
      check()
      let name: string
      if (sealing) {
        name = 'KeepKey-' + Buffer.from(header.subarray(MAGIC.length, MAGIC.length + ID)).toString('hex') + '.kkvault'
        output = encrypt(header, key, input, basename(source))
      } else {
        const recovered = decrypt(header, key, input)
        output = recovered.data
        name = 'Recovered-' + recovered.name
      }
      key.fill(0)
      input.fill(0)
      if (!await ui.confirm(action, source, join(folder, name))) return 'cancelled'
      check()
      await saveCopy(folder, name, output, check)
      return 'saved'
    } catch (error: any) {
      if (!session.current()) return 'device'
      if (error?.code === 'EEXIST') return 'exists'
      if (error?.message === 'Invalid vault file' || error?.code === 'ERR_OSSL_EVP_BAD_DECRYPT' ||
          /authenticate data/i.test(error?.message || '')) return 'invalid'
      return 'failed'
    } finally {
      key?.fill(0)
      input?.fill(0)
      output?.fill(0)
      busy = false
    }
  }
}
