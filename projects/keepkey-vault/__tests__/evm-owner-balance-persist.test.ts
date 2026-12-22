/** Every tracked EVM address keeps its last stored balance across restarts and failed refreshes. */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-evm-owner-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { EvmAddressManager } = await import('../src/bun/evm-addresses')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const wallet = { ethGetAddress: async ({ addressNList }: any) => ({ address: `0xowner${addressNList[2] - 0x80000000}` }) }
const real = { chainId: 'eip155:1', symbol: 'ETH', balance: '1.5', balanceUsd: 3000, nativeBalanceUsd: 3000, syncState: 'confirmed' as const, updatedAt: 1_700_000_000_000 }

test('a second address keeps its stored balance after a restart, marked stale with its own timestamp', async () => {
  const first = new EvmAddressManager()
  await first.initialize(wallet); await first.addIndex(wallet, 1)
  first.setAddressChainBalance('0xowner1', 'eip155:1', real)
  const restarted = new EvmAddressManager()
  const set = await restarted.initialize(wallet)
  const row = set.addresses.find(a => a.addressIndex === 1)?.chainBalances?.['eip155:1']
  expect(row?.balance).toBe('1.5'); expect(row?.syncState).toBe('stale'); expect(row?.updatedAt).toBe(real.updatedAt)
})

test('a refresh that clears the in-memory row falls back to the stored figure; a degraded read is never stored', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  m.setAddressChainBalance('0xowner1', 'eip155:1', { ...real, balance: '0', balanceUsd: 0, syncState: 'degraded', updatedAt: real.updatedAt + 1 })
  m.resetBalances('eip155:1', real.updatedAt + 2)
  const row = (m as any).addresses.find((a: any) => a.addressIndex === 1)?.chainBalances?.['eip155:1']
  expect(row?.balance).toBe('1.5')
})

test('a passphrase session neither reads nor writes stored balances', async () => {
  const m = new EvmAddressManager(); m.canPersist = () => false
  await m.initialize(wallet)
  expect((m as any).addresses[0].chainBalances).toEqual({})
  m.setAddressChainBalance('0xowner0', 'eip155:1', real)
  expect(db.loadEvmOwnerBalances('0xowner0')).toEqual([])
})

test('a saved custom token is stored locally per owner, survives the gateway omitting it, and goes when the token is removed', () => {
  const GOLD = '0x2218b3908b2f33b75241397a26fb27383cd8b35c'
  db.addCustomToken({ chainId: 'base', contractAddress: GOLD, symbol: 'GOLD', name: 'Gold', decimals: 18, networkId: 'eip155:8453' })
  const gold: any = { caip: `eip155:8453/erc20:${GOLD}`, symbol: 'GOLD', name: 'Gold', balance: '1.29', balanceUsd: 1.5, priceUsd: 1, contractAddress: GOLD, networkId: 'eip155:8453' }
  const m = new EvmAddressManager()
  return m.initialize(wallet).then(async () => {
    await m.addIndex(wallet, 1)
    m.setAddressChainBalance('0xowner1', 'base', { chainId: 'base', symbol: 'ETH', balance: '0.1', balanceUsd: 200, nativeBalanceUsd: 200, syncState: 'confirmed', updatedAt: 1_800_000_000_000, tokens: [gold] })
    // later the gateway omits it
    m.setAddressChainBalance('0xowner1', 'base', { chainId: 'base', symbol: 'ETH', balance: '0.1', balanceUsd: 200, nativeBalanceUsd: 200, syncState: 'confirmed', updatedAt: 1_800_000_100_000, tokens: [] })
    const rows = db.loadLocalTokenBalances('0xowner1', 'base')
    expect(rows.map(t => t.symbol)).toEqual(['GOLD'])
    expect(rows[0]).toMatchObject({ balance: '1.29', local: true, localUpdatedAt: 1_800_000_000_000 })
    db.removeCustomToken('base', GOLD)
    expect(db.loadLocalTokenBalances('0xowner1', 'base')).toEqual([])
  })
})
