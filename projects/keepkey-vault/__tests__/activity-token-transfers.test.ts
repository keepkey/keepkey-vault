// KEEPKEY-305: a BEP-20 USDT receive showed in Activity as "Received 0.41723209 BNB ($174.13)":
// token base units read with BNB's decimals and priced at BNB's price.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHAINS } from '../src/shared/chains'

const dir = mkdtempSync(join(tmpdir(), 'vault-token-activity-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => { throw new Error('No network in this suite') } }))
mock.module('../src/mainview/lib/rpc', () => ({ rpcRequest: async () => { throw new Error('no RPC in this test') }, onRpcMessage: () => () => {} }))
const { classifyHistoryTx, normalizeMeta, verifiedNativeReceive } = await import('../src/bun/activity-history')
// Other suites mock '../src/bun/db' process-wide; a distinct specifier loads the real module.
const db = await import('../src/bun/db.ts?token-activity')
const { activityAmount, nativePriceByChain } = await import('../src/mainview/components/ActivityPanel')

beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const bsc = CHAINS.find(c => c.id === 'bsc')!
const wallet = '0x946a06552b99e1fea7a19d6400aad748967b2bef'
const USDT = 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
// The gateway's history row for the receive (Zerion BEP-20 fixture, as the gateway now emits it).
const usdtReceive = {
	txid: `0x${'b'.repeat(64)}`, caip: bsc.caip, networkId: 'eip155:56', direction: 'received', type: 'token_transfer', status: 'confirmed',
	timestamp: 1_765_800_000, blockHeight: 139_700_000, from: ['0x8894e0a0c962cb723c1976a4421c95949be2d4e3'], to: [wallet],
	value: '417232090000000000', fee: '0', assetCaip: USDT, contract: '0x55d398326f99059ff775485246999027b3197955', symbol: 'USDT', decimals: 18,
}
const meta = (tx: any) => {
	const { type, walletPaidFee } = classifyHistoryTx(tx, wallet, bsc.caip)
	return { type, meta: { ...normalizeMeta(tx, type, bsc, walletPaidFee), nativeReceiveVerified: verifiedNativeReceive(tx, bsc.caip), chainId: bsc.id, chainSymbol: bsc.symbol, networkId: bsc.networkId } }
}
// BNB at $417 (the $174.13 of the bug), USDT at $1.
const prices = nativePriceByChain([{ chainId: 'bsc', symbol: 'BNB', balance: '1', balanceUsd: 418, nativeBalanceUsd: 417, address: wallet,
	tokens: [{ symbol: 'USDT', name: 'Tether USD', balance: '0.4172', balanceUsd: 0.4172, priceUsd: 1, caip: USDT }] } as any])

test('the scan keeps what a token transfer moved: its caip, symbol, contract and decimals', () => {
	const { type, meta: m } = meta(usdtReceive)
	expect(type).toBe('receive')
	expect(m).toMatchObject({ value: '417232090000000000', txKind: 'token_transfer', assetCaip: USDT, asset: 'USDT', assetDecimals: 18,
		contract: '0x55d398326f99059ff775485246999027b3197955', nativeReceiveVerified: false })
})

test('the stored row reads back as a USDT receive with its decimals, priced as USDT', () => {
	const { type, meta: m } = meta(usdtReceive)
	db.insertApiLog({ deviceId: 'dev', walletId: 'w', method: 'SCAN', route: 'history/bsc', timestamp: 1_765_800_000_000, durationMs: 0, status: 200,
		appName: 'vault', txid: usdtReceive.txid, chain: 'BNB', activityType: type, responseBody: m } as any)
	const [row] = db.getRecentActivityFromLog(10, undefined, 'dev', 'w')
	expect(row).toMatchObject({ chain: 'BNB', chainId: 'bsc', type: 'receive', amount: '417232090000000000', asset: 'USDT', assetCaip: USDT, assetDecimals: 18, txKind: 'token_transfer' })
	const shown = activityAmount(row, bsc, prices, 'bsc') as any
	expect(shown.symbol).toBe('USDT')
	expect(shown.amount).toBe('0.41723209')
	expect(shown.usd).toBe('$0.42')
})

test('a token with no known price shows no USD, never the chain coin\'s', () => {
	const shown = activityAmount({ amount: '417232090000000000', source: 'scan', asset: 'USDT', assetCaip: USDT, assetDecimals: 18, txKind: 'token_transfer' }, bsc, { bsc: 417 }, 'bsc') as any
	expect(shown).toMatchObject({ amount: '0.41723209', symbol: 'USDT', usd: null })
})

test('a token transfer without token info (older gateway) reads "Token transfer": no native amount or USD', () => {
	expect(activityAmount({ amount: '417232090000000000', source: 'scan', txKind: 'token_transfer' }, bsc, prices, 'bsc')).toEqual({ token: true })
	expect(activityAmount({ amount: '417232090000000000', source: 'scan', assetCaip: USDT, txKind: 'token_transfer' }, bsc, prices, 'bsc')).toEqual({ token: true })
	const { meta: m } = meta({ ...usdtReceive, assetCaip: undefined, contract: undefined, symbol: undefined, decimals: undefined })
	expect(m.txKind).toBe('token_transfer')
	expect('assetCaip' in m).toBe(false)
})

test('a native BNB receive is unchanged: BNB, chain decimals, BNB price', () => {
	const { meta: m } = meta({ ...usdtReceive, txid: `0x${'c'.repeat(64)}`, type: 'transfer', value: '1000000000000000', assetCaip: undefined, contract: undefined, symbol: undefined, decimals: undefined })
	expect(m.nativeReceiveVerified).toBe(true)
	expect('assetCaip' in m).toBe(false)
	const shown = activityAmount({ amount: m.value, source: 'scan', txKind: m.txKind }, bsc, prices, 'bsc') as any
	expect(shown).toMatchObject({ amount: '0.001', symbol: 'BNB', usd: '$0.42' })
})

test('an assetCaip equal to the chain\'s native caip is native', () => {
	const { meta: m } = meta({ ...usdtReceive, type: 'transfer', assetCaip: bsc.caip })
	expect('assetCaip' in m).toBe(false)
})

test('absent or malformed token decimals never turn raw units into a price', () => {
  for (const decimals of [null, '', '  ', false, true, '0x12', '18.0', '1e1', [18], 37, -1, 0.01]) {
    const { meta: m } = meta({ ...usdtReceive, decimals })
    const shown = activityAmount({
      amount: m.value, source: 'scan', asset: m.asset, assetCaip: m.assetCaip,
      assetDecimals: m.assetDecimals, txKind: m.txKind,
    }, bsc, prices, 'bsc')
    expect(shown).toEqual({ token: true })
  }
})

test('BSC balance and activity aliases resolve the same token price', () => {
  const balancePrices = nativePriceByChain([{
    chainId: 'bsc', symbol: 'BNB', balance: '1', balanceUsd: 418, nativeBalanceUsd: 417,
    address: wallet, tokens: [{ ...usdtReceive, caip: USDT.replace('/erc20:', '/bep20:'), priceUsd: 1 }],
  } as any])
  const shown = activityAmount({
    amount: usdtReceive.value, source: 'scan', asset: 'USDT', assetCaip: USDT,
    assetDecimals: 18, txKind: 'token_transfer',
  }, bsc, balancePrices, 'bsc')
  expect(shown).toMatchObject({ symbol: 'USDT', amount: '0.41723209', usd: '$0.42' })
})

test('the integer zero and canonical decimal strings remain valid precisions', () => {
  for (const decimals of [0, '0', '18']) {
    expect((meta({ ...usdtReceive, decimals }).meta as any).assetDecimals).toBe(Number(decimals))
  }
})
