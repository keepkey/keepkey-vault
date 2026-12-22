import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFileVault } from '../src/bun/file-vault'
import { FILE_VAULT_LIMIT } from '../src/shared/file-vault'
import { FILE_VAULT } from '../src/shared/flags'

let folder: string, source: string
const original = 'synthetic file · no real wallet data'
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'file-vault-'))
  source = join(folder, 'datos-α.txt')
  await writeFile(source, original)
})
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

function fixture() {
  const f = { enabled: true, current: true, source, dest: folder, output: '', token: 1, cancel: false,
    changeDuringCipher: false, calls: 0, picks: 0, labels: [] as string[], reply: new Uint8Array(0) }
  const vault = createFileVault({
    enabled: () => f.enabled,
    session: () => ({
      current: () => f.current,
      wallet: { cipherKeyValue: async p => {
        f.calls++
        expect(p.addressNList).toEqual([0x80002720, 0x8000000d, 0x80000001])
        expect(p.askOnEncrypt && p.askOnDecrypt && p.encrypt).toBe(true)
        expect(p.key).toMatch(/^KeepKey file v1 [0-9a-f]{32}$/)
        f.labels.push(p.key)
        if (f.changeDuringCipher) f.current = false
        f.reply = Uint8Array.from(createHash('sha256').update(String(f.token)).update(p.key).digest())
        return f.reply
      } },
    }),
    pick: async directory => { f.picks++; return [directory ? f.dest : f.source] },
    confirm: async (_, input, output) => {
      expect(input).toEqual(f.source)
      f.output = output
      return !f.cancel
    },
  })
  return { f, vault }
}

describe('single-file vault', () => {
  test('disabled builds expose no filesystem action, mount, deletion or disk RPC', async () => {
    const { f, vault } = fixture()
    f.enabled = FILE_VAULT
    expect(await vault('encrypt')).toBe('disabled')
    expect(f.calls + f.picks).toBe(0)
    const app = await Bun.file('src/bun/index.ts').text()
    const schema = await Bun.file('src/shared/rpc-schema.ts').text()
    expect(app + schema).not.toMatch(/createDesktopVolumeStore|getVolumeInventory|unlockVolumeImage|deleteVolumeImage|openVolumeEncryptionSettings/)
    expect(app).toContain('enabled: () => FILE_VAULT')
  })

  test('new independent files round trip, hide the name and never clobber an existing export', async () => {
    const { f, vault } = fixture()
    expect(await vault('encrypt')).toBe('saved')
    const first = f.output
    expect(first.endsWith('.kkvault')).toBe(true)
    expect(f.reply.every(x => x === 0)).toBe(true)
    expect(await readFile(source, 'utf8')).toBe(original)
    const sealed = await readFile(first)
    expect(sealed.includes(original)).toBe(false)
    expect(sealed.includes('datos')).toBe(false)
    if (process.platform !== 'win32') expect((await lstat(first)).mode & 0o777).toBe(0o600)
    expect(await vault('encrypt')).toBe('saved')
    expect(f.labels[0]).not.toBe(f.labels[1])
    expect(f.output).not.toBe(first)
    f.source = first
    expect(await vault('decrypt')).toBe('saved')
    expect(f.labels[2]).toBe(f.labels[0])
    expect(await readFile(f.output, 'utf8')).toBe(original)
    await writeFile(f.output, 'existing content')
    expect(await vault('decrypt')).toBe('exists')
    expect(await readFile(f.output, 'utf8')).toBe('existing content')
  })

  test('rejects a wrong wallet or changes to version, ID, nonce, ciphertext and tag before export', async () => {
    const { f, vault } = fixture()
    expect(await vault('encrypt')).toBe('saved')
    f.source = f.output
    f.output = ''
    const encoded = await readFile(f.source)
    f.token++
    expect(await vault('decrypt')).toBe('invalid')
    f.token--
    for (const offset of [0, 4, 6, 22, 37, encoded.length - 1]) {
      const bytes = Uint8Array.from(encoded)
      bytes[offset] ^= 0x08
      await writeFile(f.source, bytes)
      expect(await vault('decrypt')).toBe('invalid')
    }
    expect(f.output).toBe('')
    expect((await readdir(folder)).length).toBe(2)
  })

  test('cancellation, an overlapping request or a wallet change produces no new file', async () => {
    const { f, vault } = fixture()
    f.source = ''
    expect(await vault('encrypt')).toBe('cancelled')
    f.source = source
    f.cancel = true
    const busy = vault('encrypt')
    expect(await vault('encrypt')).toBe('busy')
    expect(await busy).toBe('cancelled')
    f.cancel = false
    f.changeDuringCipher = true
    expect(await vault('encrypt')).toBe('device')
    expect(f.reply.every(x => x === 0)).toBe(true)
    expect((await readdir(folder)).length).toBe(1)
  })

  test('empty files and arbitrary binary bytes round trip in a fresh vault session', async () => {
    for (const [i, bytes] of [new Uint8Array(0), new Uint8Array([0, 10, 255, 210, 128, 13])].entries()) {
      const { f, vault } = fixture()
      f.source = join(folder, 'binary-' + i)
      await writeFile(f.source, bytes)
      expect(await vault('encrypt')).toBe('saved')
      const fresh = fixture()
      fresh.f.source = f.output
      expect(await fresh.vault('decrypt')).toBe('saved')
      expect(Uint8Array.from(await readFile(fresh.f.output))).toEqual(bytes)
    }
  })

  test('rejects oversized and non-regular files before a device request', async () => {
    const { f, vault } = fixture()
    f.source = folder
    expect(await vault('encrypt')).toBe('invalid')
    if (process.platform !== 'win32') {
      f.source = join(folder, 'input.link')
      await symlink(source, f.source)
      expect(await vault('encrypt')).toBe('invalid')
    }
    f.source = source
    await truncate(source, FILE_VAULT_LIMIT + 1)
    expect(await vault('encrypt')).toBe('invalid')
    expect(f.calls).toBe(0)
  })
})
