/** KEEPKEY-278: an unconfirmed single-chain read never makes an EVM owner row forget its native or tokens. */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-evm-stale-owner-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { EvmAddressManager } = await import('../src/bun/evm-addresses')
const { mergeUnconfirmedOwnerBalance } = await import('../src/shared/evm-owner-balance')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const OWNER = '0xowner0'
const BSC = 'bsc'
const USDT: any = { caip: 'eip155:56/bep20:0x55d398326f99059ff775485246999027b3197955', symbol: 'USDT', name: 'Tether', balance: '0.4172', balanceUsd: 0.4172, priceUsd: 1 }
const USDC: any = { caip: 'eip155:56/bep20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', symbol: 'USDC', name: 'USD Coin', balance: '0.4167', balanceUsd: 0.4167, priceUsd: 1 }
const wallet = { ethGetAddress: async ({ addressNList }: any) => ({ address: `0xowner${addressNList[2] - 0x80000000}` }) }
const T0 = 1_800_000_000_000

const confirmed = { chainId: BSC, symbol: 'BNB', balance: '0.001', balanceUsd: 0.6 + 0.4172 + 0.4167, nativeBalanceUsd: 0.6, tokens: [USDT, USDC], syncState: 'confirmed' as const, updatedAt: T0, confirmedAssetCaips: ['eip155:56/slip44:60', USDT.caip, USDC.caip] }

/** The steps getChainBalance runs for one owner (bun/index.ts): previous row, reset, merge, write. */
function singleChainRead(m: InstanceType<typeof EvmAddressManager>, readAt: number, incoming: any, onChainNative?: string) {
  const previous = m.getAddressChainBalance(OWNER, BSC)
  m.resetBalances(BSC, readAt)
  m.setAddressChainBalance(OWNER, BSC, mergeUnconfirmedOwnerBalance(previous ?? m.getAddressChainBalance(OWNER, BSC), incoming, onChainNative))
  return m.getAddressChainBalance(OWNER, BSC)!
}

test('after a confirmed snapshot, a stale read with native 0 and one token keeps 0.001 BNB and both tokens, shown as Cached, and is not stored', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  m.setAddressChainBalance(OWNER, BSC, confirmed)
  const row = singleChainRead(m, T0 + 10, { chainId: BSC, symbol: 'BNB', balance: '0', balanceUsd: 0.4172, nativeBalanceUsd: 0, tokens: [USDT], syncState: 'stale', updatedAt: T0 + 10, confirmedAssetCaips: [] })
  expect(row.balance).toBe('0.001')
  expect(row.nativeBalanceUsd).toBe(0.6)
  expect(row.tokens?.map(t => t.symbol).sort()).toEqual(['USDC', 'USDT'])
  expect(row.balanceUsd).toBeCloseTo(0.6 + 0.4172 + 0.4167, 6)
  // AssetPage shows "Cached · <time>" for syncState 'stale' (AssetPage.tsx sync chip), never "Synced".
  expect(row.syncState).toBe('stale')
  expect(row.confirmedAssetCaips).toEqual([])
  // Only the confirmed figure is stored.
  const stored = db.loadEvmOwnerBalances(OWNER).find(r => r.chainId === BSC)
  expect(stored?.balance.balance).toBe('0.001')
  expect(stored?.balance.syncState).toBe('confirmed')
  expect(stored?.balance.tokens?.length).toBe(2)
})

test('a stale read with an on-chain native uses the chain figure at the known price', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  m.setAddressChainBalance(OWNER, BSC, confirmed)
  const row = singleChainRead(m, T0 + 20, { chainId: BSC, symbol: 'BNB', balance: '0', balanceUsd: 0, nativeBalanceUsd: 0, syncState: 'degraded', updatedAt: T0 + 20 }, '0.002')
  expect(row.balance).toBe('0.002')
  expect(row.nativeBalanceUsd).toBeCloseTo(1.2, 6)
  expect(row.tokens?.length).toBe(2)
  expect(row.syncState).toBe('degraded')
})

test('a confirmed read that drops a token removes it: no zombie tokens', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  m.setAddressChainBalance(OWNER, BSC, confirmed)
  const row = singleChainRead(m, T0 + 30, { chainId: BSC, symbol: 'BNB', balance: '0.001', balanceUsd: 0.6 + 0.4172, nativeBalanceUsd: 0.6, tokens: [USDT], syncState: 'confirmed', updatedAt: T0 + 30, confirmedAssetCaips: ['eip155:56/slip44:60', USDT.caip] })
  expect(row.tokens?.map(t => t.symbol)).toEqual(['USDT'])
  expect(row.syncState).toBe('confirmed')
  expect(db.loadEvmOwnerBalances(OWNER).find(r => r.chainId === BSC)?.balance.tokens?.map(t => t.symbol)).toEqual(['USDT'])
  // A later stale read cannot bring the dropped token back.
  const after = singleChainRead(m, T0 + 40, { chainId: BSC, symbol: 'BNB', balance: '0', balanceUsd: 0, nativeBalanceUsd: 0, syncState: 'stale', updatedAt: T0 + 40 })
  expect(after.tokens?.map(t => t.symbol)).toEqual(['USDT'])
  expect(after.balance).toBe('0.001')
})

test('a stale read is never persisted, even with a positive figure', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  m.setAddressChainBalance('0xowner0', 'polygon', { chainId: 'polygon', symbol: 'POL', balance: '5', balanceUsd: 1, nativeBalanceUsd: 1, syncState: 'stale', updatedAt: T0 })
  expect(db.loadEvmOwnerBalances('0xowner0').find(r => r.chainId === 'polygon')).toBeUndefined()
})

test('getChainBalance merges every EVM owner row through mergeUnconfirmedOwnerBalance and checks unconfirmed natives on chain', () => {
  const src = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('async function getChainBalance('), src.indexOf('let activitySessionEpoch'))
  expect(body).toContain('mergeUnconfirmedOwnerBalance(previousOwnerRows.get(')
  expect(body).toContain('getEvmBalance(chain.networkId, pubkey)')
  // Every owner write in the single-chain path goes through the merge.
  expect(body.match(/evmAddresses\.setAddressChainBalance\(/g)?.length).toBe(1)
})

test('a stale token alias cannot double the same BSC contract', () => {
  const incoming = { ...USDT, caip: USDT.caip.replace('/bep20:', '/erc20:') }
  const row = mergeUnconfirmedOwnerBalance(
    { ...confirmed, tokens: [USDT] },
    { ...confirmed, syncState: 'stale', tokens: [incoming] },
  )
  expect(row.tokens?.map(t => t.caip)).toEqual([incoming.caip])
  expect(row.balanceUsd).toBeCloseTo(confirmed.nativeBalanceUsd + USDT.balanceUsd)
})

test('an omitted custom token retains the time it was actually observed', async () => {
  const m = new EvmAddressManager()
  await m.initialize(wallet)
  const token = {
    ...USDC,
    caip: USDC.caip.replace('/bep20:', '/erc20:'),
    contractAddress: USDC.caip.split(':').pop(),
    networkId: 'eip155:56', chainId: BSC, decimals: 18,
  }
  const observed = T0 + 86_400_000
  db.addCustomToken(token)
  try {
    m.setAddressChainBalance(OWNER, BSC, { ...confirmed, tokens: [token], updatedAt: observed })
    expect(db.loadLocalTokenBalances(OWNER, BSC)[0]?.localUpdatedAt).toBe(observed)
    const later = observed + 3_600_000
    const row = singleChainRead(m, later, { ...confirmed, tokens: undefined, syncState: 'stale', updatedAt: later })
    expect(row.tokens?.[0]?.localUpdatedAt).toBe(observed)
    expect(db.loadLocalTokenBalances(OWNER, BSC)[0]?.localUpdatedAt).toBe(observed)
  } finally {
    db.removeCustomToken(BSC, token.contractAddress)
  }
})
