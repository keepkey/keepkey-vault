import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-bip85-metadata-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

test('BIP-85 metadata is scoped by wallet even if a fingerprint lookup fails', () => {
  const meta = { wordCount: 12 as const, index: 0, createdAt: 10, derivationPath: "m/83696968'/39'/0'/12'/0'" }
  for (const walletFingerprint of ['first', 'second']) {
    expect(db.saveBip85Seed({ ...meta, label: walletFingerprint, walletFingerprint })).toBe(true)
  }
  expect(db.saveBip85Seed({ ...meta, label: 'missing', walletFingerprint: '' })).toBe(false)
  expect(db.getBip85Seeds('')).toEqual([])
  db.deleteBip85Seed(12, 0, '')
  expect(db.getBip85Seeds('first').map(r => r.label)).toEqual(['first'])
  db.deleteBip85Seed(12, 0, 'first')
  expect(db.getBip85Seeds('first')).toEqual([])
  expect(db.getBip85Seeds('second').map(r => r.label)).toEqual(['second'])
})
