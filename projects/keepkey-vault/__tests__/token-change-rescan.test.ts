// KEEPKEY-305 part 2: a USDC receive on BSC (0xf1c8…437e) had a balance but no Activity row, because EVM history
// reads are cache-only and the gateway never polls EVM addresses. A confirmed balance read that shows a token
// change nothing in Activity explains now runs ONE manual-policy history scan for that chain.
import { expect, test } from 'bun:test'
import { activityExplainsChange, changedTokenCaips, createTokenChangeRescan } from '../src/bun/token-change-rescan'
import type { ChainBalance, RecentActivity } from '../src/shared/types'

const USDT = 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
const USDC = 'eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
const T0 = 1_797_440_000_000
const token = (caip: string, balance: string) => ({ symbol: 'T', name: 'T', balance, balanceUsd: 0, priceUsd: 0, caip })
const bsc = (tokens: any[], updatedAt = T0): ChainBalance => ({ chainId: 'bsc', symbol: 'BNB', balance: '0.001', balanceUsd: 0.4, address: '0x946a', tokens, updatedAt, syncState: 'confirmed' } as any)
const before = bsc([token(USDT, '0.417232')])
const after = bsc([token(USDT, '0.417232'), token(USDC, '0.416665')], T0 + 60_000)
const row = (over: Partial<RecentActivity>): RecentActivity => ({ id: '1', chain: 'BNB', chainId: 'bsc', type: 'receive', source: 'scan', status: 'broadcast', createdAt: T0 + 30_000, ...over })

function harness(opts: { activity?: RecentActivity[]; scope?: () => string | null; evm?: boolean } = {}) {
	const timers: Array<{ fn: () => void; cleared: boolean }> = []
	const scans: string[] = []
	const rescan = createTokenChangeRescan({
		evmChainSymbol: id => opts.evm === false ? undefined : id === 'bsc' ? 'BNB' : undefined,
		scopeKey: opts.scope ?? (() => '1:wallet'),
		recentActivity: () => opts.activity ?? [],
		scan: async id => { scans.push(id) },
		setTimer: fn => { const t = { fn, cleared: false }; timers.push(t); return t as any },
		clearTimer: t => { (t as any).cleared = true },
	})
	const flush = () => { for (const t of timers.splice(0)) if (!t.cleared) t.fn() }
	return { rescan, scans, flush }
}

test('token diffs: a new, changed or gone token counts; native and unchanged ones do not', () => {
	expect(changedTokenCaips(before, after)).toEqual([USDC.replace('/erc20:', '/bep20:')])
	expect(changedTokenCaips(after, before)).toEqual([USDC.replace('/erc20:', '/bep20:')])
	expect(changedTokenCaips(before, bsc([token(USDT, '0.5')]))).toEqual([USDT.replace('/erc20:', '/bep20:')])
	expect(changedTokenCaips(before, bsc([token(USDT, '0.4172320')]))).toEqual([])
	expect(changedTokenCaips(bsc([]), bsc([{ ...token('eip155:56/slip44:60', '1'), type: 'native' }]))).toEqual([])
})

test('the missing USDC receipt: a token change with no Activity row runs one manual scan for the chain', () => {
	const { rescan, scans, flush } = harness({ activity: [row({ nativeReceiveVerified: true, txid: '0x0b23' })] })
	rescan.observe([{ previous: before, next: after }])
	expect(scans).toEqual([])            // debounced
	flush()
	expect(scans).toEqual(['bsc'])
})

test('several reads of the same change are debounced into one scan, and the same change never scans twice', () => {
	const { rescan, scans, flush } = harness()
	rescan.observe([{ previous: before, next: after }])
	rescan.observe([{ previous: before, next: after }])
	flush()
	rescan.observe([{ previous: before, next: after }])
	flush()
	expect(scans).toEqual(['bsc'])
	// A later, different change is a new change.
	rescan.observe([{ previous: after, next: bsc([token(USDT, '0.417232'), token(USDC, '1')], T0 + 120_000) }])
	flush()
	expect(scans).toEqual(['bsc', 'bsc'])
})

test('no scan when Activity already explains the change, or nothing changed, or it is not EVM, or the first read', () => {
	const explained = harness({ activity: [row({ type: 'receive', txid: '0xf1c8', assetCaip: USDC })] })
	explained.rescan.observe([{ previous: before, next: after }]); explained.flush()
	expect(explained.scans).toEqual([])

	const same = harness()
	same.rescan.observe([{ previous: before, next: bsc([token(USDT, '0.417232')], T0 + 60_000) }]); same.flush()
	expect(same.scans).toEqual([])

	const utxo = harness({ evm: false })
	utxo.rescan.observe([{ previous: before, next: after }]); utxo.flush()
	expect(utxo.scans).toEqual([])

	const first = harness()
	first.rescan.observe([{ previous: undefined, next: after }]); first.flush()
	expect(first.scans).toEqual([])
})

test('a wallet that changed before the debounce fired is never scanned', () => {
	let scope: string | null = '1:wallet'
	const { rescan, scans, flush } = harness({ scope: () => scope })
	rescan.observe([{ previous: before, next: after }])
	scope = '2:other-wallet'
	flush()
	expect(scans).toEqual([])
	const locked = harness({ scope: () => null })
	locked.rescan.observe([{ previous: before, next: after }]); locked.flush()
	expect(locked.scans).toEqual([])
})

test('what explains a change: a non-native row on the chain since the previous snapshot', () => {
	const chain = { id: 'bsc', symbol: 'BNB' }
	expect(activityExplainsChange([row({})], chain, T0)).toBe(true)
	expect(activityExplainsChange([row({ chainId: undefined, source: 'app', type: 'send' })], chain, T0)).toBe(true) // in-app send row
	expect(activityExplainsChange([row({ nativeReceiveVerified: true })], chain, T0)).toBe(false)                     // BNB receive
	expect(activityExplainsChange([row({ createdAt: T0 - 11 * 60_000 })], chain, T0)).toBe(false)                     // older than the snapshot
	expect(activityExplainsChange([row({ status: 'signed' })], chain, T0)).toBe(false)                                 // never broadcast
	expect(activityExplainsChange([row({ chainId: 'ethereum', chain: 'ETH' })], chain, T0)).toBe(false)
})

import { mock } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHAINS } from '../src/shared/chains'

test('verified native BNB still permits the USDC rescan after history is stored and read back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-rescan-review-'))
  const scope = { deviceId: 'fixture-device', walletId: 'fixture-wallet' }
  const chain = CHAINS.find(c => c.id === 'bsc')!
  const tx = { txid: '0x' + '1'.repeat(64), caip: chain.caip, type: 'transfer', direction: 'received',
    status: 'confirmed', confirmations: 1, value: '0.001', timestamp: T0 + 30_000 }
  mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
  mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))
  mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({
    GetTransactionHistory: async () => ({ data: { histories: [{ transactions: [tx] }] } }),
  }) }))
  const db = await import('../src/bun/db')
  try {
    db.initDb()
    const { rebuildActivityHistory } = await import('../src/bun/activity-history')
    const scan = await rebuildActivityHistory({
      wallet: {}, chains: [chain], scope, firmwareVersion: '7.14.2',
      cachedQueries: { bsc: [{ caip: chain.caip, label: 'fixture', pubkey: '0x' + '2'.repeat(40) }] },
      options: { chainId: 'bsc', collectRows: true },
    })
    expect(scan.totals.inserted).toBe(1)
    expect(scan.rows?.[0]).toMatchObject({ type: 'receive', nativeReceiveVerified: true })
    const persisted = db.getRecentActivityFromLog(50, 'bsc', scope.deviceId, scope.walletId)
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({ type: 'receive', chainId: 'bsc', txid: tx.txid })
    const { rescan, scans, flush } = harness({ activity: persisted })
    rescan.observe([{ previous: before, next: after }])
    flush()
    expect({ flag: persisted[0].nativeReceiveVerified, scans }).toEqual({ flag: true, scans: ['bsc'] })
  } finally {
    db.closeDb()
    rmSync(dir, { recursive: true, force: true })
    mock.restore()
  }
})

test('a failed token transaction cannot explain an incoming USDC balance', () => {
  const { rescan, scans, flush } = harness({ activity: [row({ status: 'failed', type: 'send', asset: 'USDC' })] })
  rescan.observe([{ previous: before, next: after }])
  flush()
  expect(scans).toEqual(['bsc'])
})

test('a one-unit change at 18 decimals still triggers a rescan', () => {
  const { rescan, scans, flush } = harness()
  rescan.observe([{ previous: bsc([token(USDC, '1.000000000000000000')]),
    next: bsc([token(USDC, '1.000000000000000001')], T0 + 60_000) }])
  flush()
  expect(scans).toEqual(['bsc'])
})

test('an unrelated USDT receipt does not hide a USDC change', () => {
  const { rescan, scans, flush } = harness({ activity: [row({ assetCaip: USDT })] })
  rescan.observe([{ previous: before, next: after }])
  flush()
  expect(scans).toEqual(['bsc'])
})

test('equivalent BSC namespaces and decimal formatting do not cause a scan', () => {
  const alternate = USDT.replace('/erc20:', '/bep20:')
  expect(changedTokenCaips(before, bsc([token(alternate, '00.417232000')]))).toEqual([])
})

test('successive one-unit changes at 18 decimals are distinct scan states', () => {
  const { rescan, scans, flush } = harness()
  const balances = ['1', '1.000000000000000001', '1.000000000000000002'].map(v => bsc([token(USDC, v)]))
  for (let i = 1; i < balances.length; i++) {
    rescan.observe([{ previous: balances[i - 1], next: balances[i] }])
    flush()
  }
  expect(scans).toEqual(['bsc', 'bsc'])
})
