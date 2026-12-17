import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// vault.db caches xpubs, addresses and balances: its folder must be 700 and the
// DB with its WAL/SHM journals 600, for new installs and for folders left 755/644
// by older versions.
const root = mkdtempSync(join(tmpdir(), 'vault-data-perms-'))
const paths = { userData: join(root, 'unset') }
mock.module('electrobun/bun', () => ({ Utils: { paths } }))
mock.module('electrobun/main/utils', () => ({ paths }))
const db = await import('../src/bun/db')
const { ensurePrivateDataDir, restrictDbFiles, DB_FILES } = await import('../src/bun/data-permissions')

const mode = (p: string) => statSync(p).mode & 0o777
const posix = process.platform !== 'win32'
let umask = 0
// The default umask most desktops use; without the fix it yields 755/644.
beforeAll(() => { umask = process.umask(0o022) })
afterAll(() => { db.closeDb(); process.umask(umask); rmSync(root, { recursive: true, force: true }) })

function expectPrivate(dir: string) {
  // The app folder above the channel folder (com.keepkey.vault/stable) too.
  expect(`app ${mode(dirname(dir)).toString(8)}`).toBe('app 700')
  expect(mode(dir).toString(8)).toBe('700')
  for (const name of DB_FILES) {
    expect(existsSync(join(dir, name))).toBe(true)
    expect(`${name} ${mode(join(dir, name)).toString(8)}`).toBe(`${name} 600`)
  }
}

test.skipIf(!posix)('a new install creates a 700 data folder and 600 DB files', () => {
  paths.userData = join(root, 'new', 'com.keepkey.vault', 'stable')
  db.initDb()
  expect(db.getDb()).not.toBeNull()
  expectPrivate(paths.userData)
  db.closeDb()
})

test.skipIf(!posix)('an existing 755/644 install is tightened and keeps its data', () => {
  const dir = paths.userData = join(root, 'old', 'com.keepkey.vault', 'stable')
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  const old = new Database(join(dir, 'vault.db'))
  old.exec('PRAGMA journal_mode = WAL')
  old.exec('CREATE TABLE kept (v TEXT)')
  old.run('INSERT INTO kept VALUES (?)', ['xpub-fixture'])
  // Kept open while Vault starts: a clean close would remove the WAL/SHM files.
  for (const name of DB_FILES) chmodSync(join(dir, name), 0o644)
  chmodSync(dir, 0o755)
  chmodSync(dirname(dir), 0o755)

  db.initDb()
  old.close(false)
  expectPrivate(dir)
  expect((db.getDb()!.query('SELECT v FROM kept').get() as { v: string }).v).toBe('xpub-fixture')
  db.closeDb()
})

test.skipIf(!posix)('a factory reset recreates the DB with the same permissions', () => {
  paths.userData = join(root, 'reset', 'com.keepkey.vault', 'stable')
  // factoryResetDb also deletes ~/.keepkey/zcash_wallet.db: point it at the temp folder.
  const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = process.env.USERPROFILE = join(root, 'home')
  try {
    db.initDb()
    db.factoryResetDb()
    expectPrivate(paths.userData)
  } finally {
    db.closeDb()
    for (const [k, v] of Object.entries(home)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
})

test('on Windows the helpers create the folder and change no modes', () => {
  ensurePrivateDataDir(join(root, 'win-new', 'stable'), 'win32')
  expect(existsSync(join(root, 'win-new', 'stable'))).toBe(true)
  const dir = join(root, 'win', 'stable')
  mkdirSync(dir, { recursive: true, mode: 0o755 })
  const file = join(dir, 'vault.db')
  new Database(file).close()
  const before = [mode(dir), mode(file)]
  ensurePrivateDataDir(dir, 'win32')
  restrictDbFiles(dir, 'win32')
  expect([mode(dir), mode(file)]).toEqual(before)
})

test('missing journal files are not an error', () => {
  const dir = join(root, 'nojournal')
  ensurePrivateDataDir(dir)
  expect(() => restrictDbFiles(dir)).not.toThrow()
})

test.skipIf(!posix)('an unrelated temporary parent keeps its original permissions', () => {
  const parent = join(root, 'unrelated-temp-parent')
  mkdirSync(parent, { recursive: true })
  chmodSync(parent, 0o755)
  const profile = join(parent, 'vault-cosigner-id')
  ensurePrivateDataDir(profile)
  expect(mode(profile)).toBe(0o700)
  expect(mode(parent)).toBe(0o755)
})
