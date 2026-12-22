// A token Desktop can only show by its mint ("2kma6V") can be given a name;
// the name replaces the provider's symbol on every load until it is cleared.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-token-names-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')

beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const CAIP = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg'
const symbols = () => db.getCachedBalances('device')!.balances[0].tokens!.map(t => t.symbol)

test('a named token shows the name on cached and live reads until the name is cleared', () => {
  db.setCachedBalances('device', [{ chainId: 'solana', symbol: 'SOL', balance: '1', balanceUsd: 200, address: 'owner',
    tokens: [{ symbol: '2kma6V', name: 'Solana token', balance: '2099804', balanceUsd: 0, caip: CAIP } as any] } as any], undefined, Date.now())
  expect(symbols()).toEqual(['2kma6V'])
  db.setTokenName(CAIP, 'DQS')
  expect(symbols()).toEqual(['DQS'])
  // Live reads go through withTokenName with the stored names; case of the CAIP does not matter.
  expect(db.withTokenName({ caip: CAIP.toUpperCase(), symbol: '2kma6V', name: 'Solana token' }).symbol).toBe('DQS')
  db.setTokenName(CAIP, '')
  expect(symbols()).toEqual(['2kma6V'])
})

test('a user-named token is flagged, so the asset page keeps its rename pencil', () => {
  db.setTokenName(CAIP, 'DQS')
  expect(db.withTokenName({ caip: CAIP, symbol: '2kma6V', name: 'Solana token' }).customName).toBe(true)
  db.setTokenName(CAIP, '')
  expect((db.withTokenName({ caip: CAIP, symbol: '2kma6V', name: 'Solana token' }) as any).customName).toBeUndefined()
})

test('clearing a name survives an intervening live balance refresh', () => {
  const raw = { caip: CAIP, name: 'USD Coin', symbol: 'USDC', balance: '1', balanceUsd: 1 }
  db.setTokenName(CAIP, 'My USD')
  const live = db.withTokenName(raw)
  expect(live.symbol).toBe('My USD')
  db.setCachedBalances('rename-refresh-fixture', [{
    chainId: 'solana', symbol: 'SOL', balance: '1', balanceUsd: 200,
    address: 'fixture-owner', tokens: [live],
  } as any], undefined, Date.now())
  db.setTokenName(CAIP, '')
  db.closeDb()
  db.initDb()
  const reloaded = db.getCachedBalances('rename-refresh-fixture')!.balances[0].tokens![0]
  expect({ symbol: reloaded.symbol, named: !!reloaded.customName }).toEqual({ symbol: 'USDC', named: false })
})
