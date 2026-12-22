/** A custom token found by an unconfirmed read is kept in the stored row; nothing else from that read is. */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChainBalance } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'vault-custom-token-cache-'))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
const db = await import('../src/bun/db')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const device = 'fixture-device'
const GOLD = '0x2218b3908b2f33b75241397a26fb27383cd8b35c'
const usdc = { caip: 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', name: 'USD Coin', balance: '5', decimals: 6, balanceUsd: 5, networkId: 'eip155:8453' } as any
const gold = { caip: `eip155:8453/erc20:${GOLD}`, symbol: 'GOLD', name: 'DegenQuest Gold', balance: '1.2899', decimals: 18, balanceUsd: 1.51, networkId: 'eip155:8453' } as any
const stored: ChainBalance = { chainId: 'base', symbol: 'ETH', balance: '0.002', balanceUsd: 10, address: '0xowner', tokens: [usdc] }
const read = () => db.getCachedBalances(device)!.balances.find(b => b.chainId === 'base')!

test('a saved custom token from an unconfirmed read is kept; the chain figures and other tokens are not touched', () => {
  db.setCachedBalances(device, [stored], new Set(['base']))
  db.addCustomToken({ chainId: 'base', contractAddress: GOLD, symbol: 'GOLD', name: 'DegenQuest Gold', decimals: 18, networkId: 'eip155:8453' })
  // Unconfirmed (stale) read: native balance differs and an unsaved token appears. Only GOLD may land.
  const unsaved = { ...usdc, caip: 'eip155:8453/erc20:0x00000000000000000000000000000000000000aa', symbol: 'JUNK', balanceUsd: 999 }
  db.setCachedBalances(device, [{ ...stored, balance: '9', balanceUsd: 5000, syncState: 'stale', tokens: [usdc, gold, unsaved] }], new Set())
  const row = read()
  expect(row.tokens!.map(t => t.symbol).sort()).toEqual(['GOLD', 'USDC'])
  expect(row.balance).toBe('0.002')
  expect(row.balanceUsd).toBeCloseTo(11.51, 2)
})

test('an unsaved token alone changes nothing', () => {
  const before = JSON.stringify(read())
  db.setCachedBalances(device, [{ ...stored, syncState: 'stale', tokens: [usdc, { ...usdc, caip: 'eip155:8453/erc20:0x00000000000000000000000000000000000000bb', symbol: 'X' }] }], new Set())
  expect(JSON.stringify(read())).toBe(before)
})

test('a CONFIRMED read that omits the saved token keeps it, stamped local with the earlier time', () => {
  const t0 = Date.now() + 10_000, t1 = t0 + 10_000 // later than the rows written above
  db.setCachedBalances(device, [{ ...stored, tokens: [usdc, gold], updatedAt: t0 }], new Set(['base']), t0)
  db.setCachedBalances(device, [{ ...stored, tokens: [usdc], updatedAt: t1 }], new Set(['base']), t1)
  const goldRow = read().tokens!.find(t => t.symbol === 'GOLD')!
  expect(goldRow.balance).toBe('1.2899')
  expect(goldRow.local).toBe(true)
  expect(goldRow.localUpdatedAt).toBe(t0)
})
