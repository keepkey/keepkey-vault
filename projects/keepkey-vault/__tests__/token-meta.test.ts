// An unlisted token shows as its mint and is SCAM until the user marks it safe. From then on its real name, symbol and
// icon are saved locally when the gateway sends them, and shown again when a later answer is generic or the token is gone.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-token-meta-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')

beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const CAIP = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:F2wxssLqsvoEDPk9RG7gds2UQn8jbjLHAZwe9vySxrBn'
const generic = { caip: CAIP, symbol: 'F2wxss', name: 'Solana token', decimals: 6 }
const real = { caip: CAIP, symbol: 'USDPR', name: 'Perpetual Reserve of Solana', decimals: 6, icon: 'https://example.test/usdpr.png' }

test('nothing is saved or filled in until the user marks the token safe', () => {
  expect(db.withTokenName(real)).toEqual(real)
  expect(db.withTokenName(generic)).toEqual(generic)
})

test('after "not scam" the real info is kept and fills in a generic or missing answer', () => {
  db.setTokenVisibility(CAIP, 'visible')
  expect(db.withTokenName(generic)).toEqual(generic) // nothing saved yet: shown as the gateway sent it
  expect(db.withTokenName(real)).toEqual(real) // real info arrives: saved
  expect(db.withTokenName(generic)).toEqual({ ...generic, symbol: 'USDPR', name: 'Perpetual Reserve of Solana', icon: real.icon })
  expect(db.withTokenName({ ...real, caip: CAIP.toLowerCase(), icon: undefined }).icon).toBe(real.icon)
})

test('the saved info survives a cache drop and a newer real answer replaces it', () => {
  db.setTokenVisibility(CAIP, 'visible') // drops the in-memory cache
  expect(db.withTokenName(generic).symbol).toBe('USDPR')
  expect(db.withTokenName({ ...real, name: 'Perpetual Reserve' }).name).toBe('Perpetual Reserve')
  expect(db.withTokenName(generic).name).toBe('Perpetual Reserve')
})

test('a hidden token and a user-typed name are left alone', () => {
  db.setTokenName(CAIP, 'MINE')
  expect(db.withTokenName({ ...real, symbol: 'USDPR' }).symbol).toBe('MINE')
  db.setTokenName(CAIP, '')
  db.setTokenVisibility(CAIP, 'hidden')
  expect(db.withTokenName(generic)).toEqual(generic)
})
