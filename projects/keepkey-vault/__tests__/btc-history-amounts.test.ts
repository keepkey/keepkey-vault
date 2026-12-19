/**
 * KEEPKEY-276 (done_when): a redacted fixture shows the correct received, spent and
 * remaining amounts across History, Audit, Receive and Send, after restore and restart.
 *
 * Synthetic data only: keys from a public BIP-39 test mnemonic, made-up address
 * labels and txids. The "indexer" below answers like Pioneer, including its flaw:
 * a history row carries the total of every output of the tx, and a tx shows once
 * per xpub it touches. No device, network, signing or broadcast.
 */
import { EventEmitter } from 'node:events'
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from 'bip39'
import { formatPath, toSlip132 } from '../src/bun/btc-psbt/codec'

const dir = mkdtempSync(join(tmpdir(), 'vault-btc-history-amounts-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))

// ── The fixture ──────────────────────────────────────────────────────
const H = 0x80000000
const MASTER = HDKey.fromMasterSeed(new Uint8Array(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')))
const xpubOf = (account: number) => toSlip132(MASTER.derive(`m/84'/0'/${account}'`).publicExtendedKey, 'p2wpkh')
const ADDR: Record<string, { account: number; path: string }> = {
  'fx-a0-r0': { account: 0, path: "m/84'/0'/0'/0/0" },
  'fx-a0-c0': { account: 0, path: "m/84'/0'/0'/1/0" },
  'fx-a0-c1': { account: 0, path: "m/84'/0'/0'/1/1" },
  'fx-a1-r0': { account: 1, path: "m/84'/0'/1'/0/0" },
  'fx-a1-r1': { account: 1, path: "m/84'/0'/1'/0/1" },
  'fx-a1-c0': { account: 1, path: "m/84'/0'/1'/1/0" },
}
const txid = (n: number) => `${n}`.padStart(2, '0').repeat(32)
const vin = (address: string, value: number, from = 'ff'.repeat(32), n = 0) => ({ txid: from, vout: n, addresses: [address], isAddress: true, value: String(value) })
const vout = (address: string, value: number, n: number) => ({ n, addresses: [address], isAddress: true, value: String(value) })
type FxTx = { txid: string; vin: any[]; vout: any[]; fees: string; value: string; valueIn: string; blockHeight: number; confirmations: number; blockTime: number }
const total = (rows: any[]) => String(rows.reduce((sum, row) => sum + Number(row.value), 0))
const tx = (n: number, ins: any[], outs: any[], fee: number): FxTx =>
  ({ txid: txid(n), vin: ins, vout: outs.map((o, i) => ({ ...o, n: i })), fees: String(fee), value: total(outs), valueIn: total(ins), blockHeight: 800_000 + n, confirmations: 100 - n, blockTime: 1_700_000_000 + n * 600 })

/** LookupUtxoTx as the server answers the app's registered key: inputs in BTC as JSON numbers,
 *  outputs, fees, value and valueIn still sats strings, plus a hash field. Never mutates the fixture. */
const keyedLookup = (t: FxTx) => ({ ...t, hash: t.txid, vin: t.vin.map(row => ({ ...row, value: Number(row.value) / 1e8 })) })

// Received 50,000 from a third party, whose change goes back to them.
const T1 = tx(1, [vin('fx-ext-payer', 100_000)], [vout('fx-a0-r0', 50_000, 0), vout('fx-ext-payer-change', 49_000, 1)], 1_000)
// Received 30,000 on account 1.
const T2 = tx(2, [vin('fx-ext-payer2', 40_000)], [vout('fx-a1-r0', 30_000, 0), vout('fx-ext-payer2-change', 9_500, 1)], 500)
// Sent 20,000; change in the same account.
const T3 = tx(3, [vin('fx-a0-r0', 50_000, txid(1), 0)], [vout('fx-ext-shop', 20_000, 0), vout('fx-a0-c0', 29_000, 1)], 1_000)
// Internal: account 0 -> account 1, fee only.
const T4 = tx(4, [vin('fx-a0-c0', 29_000, txid(3), 1)], [vout('fx-a1-r1', 28_500, 0)], 500)
// Sent 10,000 from account 1; change lands in the OTHER account.
const T5 = tx(5, [vin('fx-a1-r0', 30_000, txid(2), 0)], [vout('fx-ext-shop2', 10_000, 0), vout('fx-a0-c1', 19_000, 1)], 1_000)
// Shared with a third-party input: only the wallet's net change (-8,500) is known.
const T6 = tx(6, [vin('fx-a1-r1', 28_500, txid(4), 0), vin('fx-ext-peer', 100_000)], [vout('fx-ext-out', 60_000, 0), vout('fx-a1-c0', 20_000, 1), vout('fx-ext-peer-back', 48_000, 2)], 500)
const BASE_TXS = [T1, T2, T3, T4, T5, T6]
const TXS = BASE_TXS
// Unspent: fx-a0-c1 19,000 (T5) and fx-a1-c0 20,000 (T6). Every other own output is already spent.
const REMAINING = 39_000

const EXPECTED: Record<string, { type: string; amount: string; fee?: string }> = {
  [T1.txid]: { type: 'receive', amount: '50000' },
  [T2.txid]: { type: 'receive', amount: '30000' },
  [T3.txid]: { type: 'send', amount: '20000', fee: '1000' },
  [T4.txid]: { type: 'send', amount: '0', fee: '500' },
  [T5.txid]: { type: 'send', amount: '10000', fee: '1000' },
  [T6.txid]: { type: 'send', amount: '8500' },
}

/** Every xpub the wallet derives: Legacy, SegWit and Native SegWit for accounts 0 and 1 (funds only on Native). */
const PURPOSE = { p2pkh: 44, 'p2sh-p2wpkh': 49, p2wpkh: 84 } as const
const KEYS = [0, 1].flatMap(account => (Object.keys(PURPOSE) as Array<keyof typeof PURPOSE>).map(scriptType => {
  const raw = MASTER.derive(`m/${PURPOSE[scriptType]}'/0'/${account}'`).publicExtendedKey
  return { account, scriptType, purpose: PURPOSE[scriptType], key: scriptType === 'p2pkh' ? raw : toSlip132(raw, scriptType) }
}))
const GAP = 21

/** Pioneer-shaped indexer over the fixture, keyed by xpub. GetPubkeyInfo answers like the real
 *  server: used addresses plus the unused look-ahead (transfers 0); a never-used xpub reports its
 *  whole look-ahead as usedTokens, with txs 0. */
function indexer(opts: { failPubkeyInfo?: number; partialHistory?: boolean; txs?: FxTx[]; keyed?: boolean } = {}) {
  const TXS = opts.txs ?? BASE_TXS
  const accountOf = new Map([0, 1].map(a => [xpubOf(a), a]))
  const touches = (t: FxTx, account: number) => [...t.vin, ...t.vout].some(r => ADDR[r.addresses[0]]?.account === account)
  const spent = new Set(TXS.flatMap(t => t.vin.map(i => `${i.txid}:${i.vout}`)))
  const calls = { lookups: 0, pubkeyInfo: 0, history: 0 }
  const pioneer = {
    calls,
    GetTransactionHistory: async (body: any) => {
      calls.history++
      const account = accountOf.get(body.queries[0].pubkey)
      const rows = account === undefined ? [] : TXS.filter(t => touches(t, account)).map(t => {
        const ownIn = t.vin.some(r => ADDR[r.addresses[0]]?.account === account)
        const allOwnOut = t.vout.every(r => ADDR[r.addresses[0]])
        return {
          txid: t.txid, caip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', type: 'transfer', status: 'confirmed',
          direction: ownIn ? (allOwnOut ? 'self' : 'sent') : 'received',
          // The flaw: the total of every output of the tx, third parties' included.
          value: String(t.vout.reduce((s, r) => s + Number(r.value), 0)),
          fee: t.fees, confirmations: t.confirmations, blockHeight: t.blockHeight, timestamp: t.blockTime,
        }
      })
      return { data: { histories: [{ transactions: rows, ...(opts.partialHistory ? { fresh: false } : {}) }] } }
    },
    GetPubkeyInfo: async ({ xpub }: any) => {
      calls.pubkeyInfo++
      const k = KEYS.find(row => row.key === xpub)
      if (!k) return { data: { success: false, error: 'unknown xpub' } }
      if (k.scriptType === 'p2wpkh' && k.account === opts.failPubkeyInfo) throw new Error('GetPubkeyInfo 503')
      const funded = k.scriptType === 'p2wpkh'
      const used = funded ? Object.entries(ADDR).filter(([, a]) => a.account === k.account)
        .map(([name, a]) => ({ name, path: a.path, transfers: TXS.filter(t => [...t.vin, ...t.vout].some(r => r.addresses[0] === name)).length }))
        .filter(token => token.transfers > 0) : []
      const gap = [0, 1].flatMap(change => {
        const top = Math.max(-1, ...used.map(t => t.path.split('/')).filter(p => p[4] === String(change)).map(p => Number(p[5])))
        return Array.from({ length: GAP }, (_, i) => ({ name: `fx-gap-${k.account}-${k.purpose}-${change}-${top + 1 + i}`, path: `m/${k.purpose}'/0'/${k.account}'/${change}/${top + 1 + i}`, transfers: 0 }))
      })
      const tokens = [...used, ...gap].map(t => ({ type: 'XPUBAddress', standard: 'XPUBAddress', decimals: 8, ...t }))
      const txs = funded ? TXS.filter(t => touches(t, k.account)).length : 0
      // Without the key a never-used xpub reports its look-ahead as usedTokens; with it, usedTokens is absent.
      const usedTokens = used.length || (opts.keyed ? undefined : tokens.length)
      return { data: { success: true, data: { txs, ...(usedTokens === undefined ? {} : { usedTokens }), tokens } } }
    },
    LookupUtxoTx: async ({ txid: id }: any) => {
      calls.lookups++
      const found = TXS.find(t => t.txid === id)
      return { data: found ? { success: true, data: opts.keyed ? keyedLookup(found) : found } : { success: false, error: 'not found' } }
    },
    ListUnspent: async ({ xpub }: any) => {
      const account = accountOf.get(xpub)
      if (account === undefined) return { data: [] }
      return { data: TXS.flatMap(t => t.vout.map(o => ({ t, o }))).filter(({ t, o }) => ADDR[o.addresses[0]]?.account === account && !spent.has(`${t.txid}:${o.n}`))
        .map(({ t, o }) => ({ txid: t.txid, vout: o.n, value: o.value, confirmations: t.confirmations, address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', path: ADDR[o.addresses[0]].path, hex: '00' })) }
    },
    GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 5 } }),
  }
  return pioneer
}

let pioneer = indexer()
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer }))

const db = await import('../src/bun/db')
const accounts: any = await import('../src/bun/btc-accounts')
const { rebuildActivityHistory, clearHistoryQueryCache } = await import('../src/bun/activity-history')
const { buildUtxoTx } = await import('../src/bun/txbuilder/utxo')
const { PioneerBackend } = await import('../src/bun/btc-backend/pioneer')
const { auditUtxoAccount } = await import('../src/bun/audit-utxo')
const { utxoDiscoveryKey } = await import('../src/bun/btc-backend/types')
const { CHAINS, utxoAccountScriptPaths: _unused } = await import('../src/shared/chains') as any
const { utxoAccountScriptPaths, pathToBip32 } = await import('../src/bun/chain-scan')
const flowModule: any = await import('../src/bun/btc-history-flow')
const { buildFlowTx } = await import('../src/bun/report-btc-flow')
db.initDb()
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const BITCOIN = CHAINS.find((chain: any) => chain.id === 'bitcoin')!
const wallet = {
  btcSupportsScriptType: async (_coin: string, scriptType: string) => scriptType !== 'p2tr',
  getPublicKeys: async (paths: any[]) => paths.map((p) => {
    const xpub = MASTER.derive(formatPath(p.addressNList)).publicExtendedKey
    return { xpub: p.scriptType === 'p2pkh' ? xpub : toSlip132(xpub, p.scriptType) }
  }),
}

let n = 0
let scope = { deviceId: '', walletId: '' }
beforeEach(() => {
  n++
  scope = { deviceId: `fx-device-${n}`, walletId: `fx-device-${n}:wallet` }
  pioneer = indexer()
  clearHistoryQueryCache()
})

function manager() {
  const mgr = new accounts.BtcAccountManager()
  mgr.setSavedAccountSource(accounts.cachedBtcAccountSource({
    deviceId: () => scope.deviceId, isPassphraseWallet: () => false, session: () => ['s'], readCache: db.getCachedPubkeys,
  }))
  return mgr
}
// The same rule index.ts uses: the balance's keys and completeness.
const walletXpubs = (mgr: any) => () => {
  const paths = new Map(mgr.getAllXpubMeta().map((x: any) => [x.xpub, pathToBip32(x.path)]))
  return flowModule.walletOwnershipXpubs(mgr.balanceInventory(BITCOIN.caip), (xpub: string) => paths.get(xpub))
}
const indices = (mgr: any) => mgr.toAccountSet().accounts.map((a: any) => a.accountIndex)
const scan = (mgr: any, { options, ...extra }: Record<string, any> = {}) => rebuildActivityHistory({
  wallet, scope, chains: [BITCOIN],
  options: { chainId: 'bitcoin', forceRefresh: true, accountIndices: indices(mgr), ...(options || {}) },
  btcWalletXpubs: walletXpubs(mgr), ...extra,
} as any)
const history = () => Object.fromEntries(db.getRecentActivityFromLog(undefined, undefined, scope.deviceId, scope.walletId)
  .filter(row => row.chainId === 'bitcoin').map(row => [row.txid, { type: row.type, amount: row.amount, ...(row.fee !== undefined ? { fee: row.fee } : {}) }]))
const remaining = (rows: Record<string, { type: string; amount?: string; fee?: string }>) =>
  Object.values(rows).reduce((sum, r) => sum + (r.type === 'receive' ? 1 : -1) * Number(r.amount) - Number(r.fee || 0), 0)

async function twoAccountWallet() {
  const mgr = manager()
  await mgr.initialize(wallet)
  await mgr.addAccount(wallet)
  accounts.saveBtcAccountXpubs(mgr, (xpub: string, scriptType: string) => db.saveCachedPubkey(scope.deviceId, 'bitcoin', xpub, xpub, '', scriptType))
  return mgr
}

describe('History: one amount per transaction, from the wallet\'s own side', () => {
  test('received, spent, internal, change in either account and a shared tx; remaining matches the unspent outputs', async () => {
    const mgr = await twoAccountWallet()
    const result = await scan(mgr)
    expect(result.chains[0].error).toBeUndefined()
    const rows = history()
    expect(rows).toEqual(EXPECTED)
    expect(remaining(rows)).toBe(REMAINING)
    // Received / spent totals, in sats.
    expect(Object.values(rows).filter(r => r.type === 'receive').reduce((s, r) => s + Number(r.amount), 0)).toBe(80_000)
    expect(Object.values(rows).filter(r => r.type === 'send').reduce((s, r) => s + Number(r.amount), 0)).toBe(38_500)
  })

  test('after a restart (new manager, same DB) the restored accounts give the same amounts with no new lookups', async () => {
    await scan(await twoAccountWallet())
    const before = history()
    clearHistoryQueryCache()
    pioneer = indexer()
    const restarted = manager()
    await restarted.initialize(wallet)
    expect(indices(restarted)).toEqual([0, 1])
    await scan(restarted)
    expect(history()).toEqual(before)
    expect(pioneer.calls.lookups).toBe(0)
  })

  test('adding account 1 later recomputes the rows already corrected with account 0 alone', async () => {
    const mgr = manager()
    await mgr.initialize(wallet)
    await scan(mgr)
    // With only account 0, the move to account 1 is a payment out of this wallet.
    expect(history()[T4.txid]).toEqual({ type: 'send', amount: '28500', fee: '500' })
    await mgr.addAccount(wallet)
    clearHistoryQueryCache()
    await scan(mgr)
    expect(history()).toEqual(EXPECTED)
  })

  test('a stored provider total is not shown before the rescan, and is fixed by it even from a partial answer', async () => {
    const mgr = await twoAccountWallet()
    db.insertApiLog({ ...scope, method: 'SCAN', route: 'history/bitcoin', timestamp: Date.now(), durationMs: 0, status: 200, appName: 'vault',
      txid: T1.txid, chain: 'BTC', activityType: 'receive', responseBody: { value: '99000', chainId: 'bitcoin', chainSymbol: 'BTC', direction: 'received' } })
    expect(history()[T1.txid].amount).toBeUndefined()
    pioneer = indexer({ partialHistory: true })
    await scan(mgr)
    expect(history()[T1.txid]).toEqual(EXPECTED[T1.txid])
  })

  test('one xpub whose address list fails: no amount at all, never a figure from part of the accounts', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ failPubkeyInfo: 1 })
    await scan(mgr)
    const rows = history()
    expect(Object.keys(rows)).toHaveLength(TXS.length)
    expect(Object.values(rows).every(r => r.amount === undefined)).toBe(true)
  })

  test('a row corrected after it confirmed is reused: no lookup and no address list needed again', async () => {
    const mgr = await twoAccountWallet()
    await scan(mgr)
    pioneer = indexer({ failPubkeyInfo: 1 })
    await scan(mgr)
    expect(history()).toEqual(EXPECTED)
    expect(pioneer.calls.lookups).toBe(0)
    expect(pioneer.calls.pubkeyInfo).toBe(0)
  })

  test('no proof now is not proof of a wrong amount: a stored proof survives a scan with a saved account not loaded, and a partial rebuild', async () => {
    const mgr = await twoAccountWallet()
    await scan(mgr)
    expect(history()).toEqual(EXPECTED)
    // A saved account failed to load at boot: the wallet's xpubs are not known.
    pioneer = indexer({ failPubkeyInfo: 1 })
    await scan(mgr, { btcWalletXpubs: () => null })
    expect(history()).toEqual(EXPECTED)
    // A caller with only account 0 and no complete inventory keeps existing proofs.
    clearHistoryQueryCache()
    await rebuildActivityHistory({ wallet, scope, chains: [BITCOIN], options: { chainId: 'bitcoin', forceRefresh: true } } as any)
    expect(history()).toEqual(EXPECTED)
    expect(pioneer.calls.lookups).toBe(0)
  })

  test('an unconfirmed proof is kept when this scan cannot prove it again (address list or lookup failing)', async () => {
    const mgr = await twoAccountWallet()
    const confirmations = TXS.map(t => t.confirmations)
    for (const t of TXS) t.confirmations = 0
    try {
      await scan(mgr)
      expect(history()).toEqual(EXPECTED)
      pioneer = indexer({ failPubkeyInfo: 1 })
      await scan(mgr)
      expect(history()).toEqual(EXPECTED)
      pioneer = indexer()
      pioneer.LookupUtxoTx = async () => { throw new Error('503') }
      await scan(mgr)
      expect(history()).toEqual(EXPECTED)
    } finally {
      TXS.forEach((t, i) => { t.confirmations = confirmations[i] })
    }
  })

  test('a proof for other xpubs is dropped when the new one cannot be made', async () => {
    const mgr = manager()
    await mgr.initialize(wallet)
    await scan(mgr)
    expect(history()[T4.txid].amount).toBe('28500')
    await mgr.addAccount(wallet)
    clearHistoryQueryCache()
    pioneer = indexer({ failPubkeyInfo: 1 })
    await scan(mgr)
    // Proven for account 0 alone; with account 1 added that figure is no longer the wallet's.
    expect(Object.values(history()).every(r => r.amount === undefined)).toBe(true)
  })

  test('the proof is stored with a hash of the xpub set, never the xpubs', async () => {
    const mgr = await twoAccountWallet()
    await scan(mgr)
    const stored = db.getApiLogScanMeta(T1.txid, scope.deviceId, scope.walletId)!
    expect(stored.btcFlow).toMatchObject({ source: 'flow', confirmed: true })
    expect(stored.btcFlow.owners).toMatch(/^[0-9a-f]{16}$/)
    const body = JSON.stringify(stored)
    for (const x of mgr.getAllXpubMeta()) expect(body).not.toContain(x.xpub)
  })

  test('an old provider total without proof is never kept, even by a scan that cannot prove anything', async () => {
    const mgr = await twoAccountWallet()
    db.insertApiLog({ ...scope, method: 'SCAN', route: 'history/bitcoin', timestamp: Date.now(), durationMs: 0, status: 200, appName: 'vault',
      txid: T1.txid, chain: 'BTC', activityType: 'receive', responseBody: { value: '99000', chainId: 'bitcoin', chainSymbol: 'BTC', direction: 'received' } })
    await scan(mgr, { btcWalletXpubs: () => null })
    expect(history()[T1.txid].amount).toBeUndefined()
    expect(db.getApiLogScanMeta(T1.txid, scope.deviceId, scope.walletId)!.value).toBeUndefined()
  })

  test('a tx proven before it confirmed is computed again once confirmed, then reused', async () => {
    const mgr = await twoAccountWallet()
    const confirmations = T1.confirmations
    T1.confirmations = 0
    try { await scan(mgr) } finally { T1.confirmations = confirmations }
    expect(db.getApiLogScanMeta(T1.txid, scope.deviceId, scope.walletId)!.btcFlow.confirmed).toBe(false)
    pioneer = indexer()
    await scan(mgr)
    expect(pioneer.calls.lookups).toBe(1)
    expect(db.getApiLogScanMeta(T1.txid, scope.deviceId, scope.walletId)!.btcFlow.confirmed).toBe(true)
    expect(history()).toEqual(EXPECTED)
    pioneer = indexer()
    await scan(mgr)
    expect(pioneer.calls.lookups).toBe(0)
  })

  test('a tx proven before it confirmed that then drops out of history keeps its amount and is never marked confirmed', async () => {
    const mgr = await twoAccountWallet()
    const confirmations = T1.confirmations
    T1.confirmations = 0
    try { await scan(mgr) } finally { T1.confirmations = confirmations }
    // Replaced or evicted: the next answers no longer list it.
    const at = TXS.indexOf(T1)
    TXS.splice(at, 1)
    try {
      pioneer = indexer()
      await scan(mgr)
    } finally { TXS.splice(at, 0, T1) }
    expect(history()[T1.txid]).toEqual(EXPECTED[T1.txid])
    expect(db.getApiLogScanMeta(T1.txid, scope.deviceId, scope.walletId)!.btcFlow.confirmed).toBe(false)
  })

  test('a saved account that failed to load (no wallet xpub list) leaves every amount empty', async () => {
    const mgr = await twoAccountWallet()
    await scan(mgr, { btcWalletXpubs: () => null })
    expect(Object.values(history()).every(r => r.amount === undefined)).toBe(true)
  })

  test('a saved account that failed to load leaves the amounts empty; once a refresh restores it, the next scan proves them', async () => {
    await twoAccountWallet()
    const restarted = manager()
    const busyAccount1 = { ...wallet, getPublicKeys: async (paths: any[]) => {
      if (paths.some(p => p.addressNList[2] === 0x80000001)) throw new Error('device busy')
      return wallet.getPublicKeys(paths)
    } }
    await restarted.initialize(busyAccount1)
    expect(restarted.restoreIncomplete).toBe(true)
    expect(walletXpubs(restarted)()).toBeNull()
    await scan(restarted)
    expect(Object.values(history()).every(r => r.amount === undefined)).toBe(true)
    let changed = 0
    restarted.on('change', () => { changed++ })
    await restarted.refreshForBalance(wallet)
    expect(restarted.restoreIncomplete).toBe(false)
    expect(changed).toBe(1)
    await scan(restarted)
    expect(history()).toEqual(EXPECTED)
  })

  test('a hidden wallet gets the amounts in RAM and writes nothing', async () => {
    const mgr = await twoAccountWallet()
    const result = await scan(mgr, { options: { dryRun: true, collectRows: true } })
    expect(Object.fromEntries(result.rows!.map(r => [r.txid, { type: r.type, amount: r.amount, ...(r.fee !== undefined ? { fee: r.fee } : {}) }]))).toEqual(EXPECTED)
    expect(history()).toEqual({})
    // No row is a notified receipt: only a provider-proven credit is.
    expect(result.rows!.some(r => r.nativeReceiveVerified)).toBe(false)
  })
})

describe('Audit, Receive and Send agree with History after restore and restart', () => {
  test('per-account balances, next receive address and a MAX send', async () => {
    await scan(await twoAccountWallet())
    const restarted = manager()
    await restarted.initialize(wallet)

    // Audit: each account's combined total from the balance server.
    const unspent = async (key: string) => ((await pioneer.ListUnspent({ xpub: key })).data as any[]).reduce((s, u) => s + Number(u.value), 0)
    const audited: number[] = []
    for (const level of [0, 1]) {
      const paths = utxoAccountScriptPaths(BITCOIN, level, false)
      const found = await auditUtxoAccount(BITCOIN, level, paths, wallet.getPublicKeys as any, async (owners) => ({
        entries: await Promise.all(owners.map(async o => ({ caip: o.caip, pubkey: o.pubkey, balance: String((await unspent(o.pubkey)) / 1e8), valueUsd: 0 }))),
      }))
      expect(found.balanceError).toBe(false)
      audited.push(Math.round(Number(found.native) * 1e8))
    }
    expect(audited).toEqual([19_000, 20_000])
    expect(audited[0] + audited[1]).toBe(REMAINING)
    expect(remaining(history())).toBe(REMAINING)

    // Receive: account 1 hands out its next unused address, after r0 and r1.
    const acct1 = restarted.getAllXpubMeta().find((x: any) => x.accountIndex === 1 && x.scriptType === 'p2wpkh')
    expect(await PioneerBackend.addressIndices!({ network: BITCOIN.networkId, xpub: acct1.xpub, scriptType: 'p2wpkh' })).toMatchObject({ receiveIndex: 2, changeIndex: 1 })

    // Send: MAX spends exactly the remaining coins, each on its own account path.
    const selected = restarted.getSelectedXpub()
    const built: any = await buildUtxoTx(pioneer, BITCOIN, {
      to: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: '0', isMax: true,
      xpub: selected.xpub, allXpubs: restarted.getSpendableXpubs(), scriptTypeOverride: selected.scriptType, accountPath: selected.path,
    } as any)
    expect(built.inputs.reduce((s: number, i: any) => s + Number(i.amount), 0)).toBe(REMAINING)
    expect(built.inputs.map((i: any) => i.addressNList).sort((a: number[], b: number[]) => a[2] - b[2]))
      .toEqual([[84 + H, H, H, 1, 1], [84 + H, H, H + 1, 1, 0]])
  })
})

describe('More transactions than one scan may look up (a restored wallet)', () => {
  // 60 more receipts, all newer than T1..T6: 66 lookups against a cap of 25 per scan.
  const BULK = Array.from({ length: 60 }, (_, i) => tx(10 + i, [vin('fx-ext-payer', 2_000)], [vout('fx-a0-r0', 1_000, 0), vout('fx-ext-payer-change', 900, 1)], 100))
  const ALL = [...BASE_TXS, ...BULK]
  const ALL_EXPECTED = { ...EXPECTED, ...Object.fromEntries(BULK.map(t => [t.txid, { type: 'receive', amount: '1000' }])) }
  const runJob = (job: any, extra: Record<string, any> = {}) => flowModule.continueBtcFlows({ ...job, isCurrent: () => true, onBatch: () => {}, ...extra })

  test('the scan looks up the newest first; the rest continue in batches without reading the history again', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ txs: ALL })
    let job: any
    await scan(mgr, { btcContinue: (next: any) => { job = next } })
    expect(pioneer.calls.lookups).toBe(25)
    const newest = [...ALL].sort((a, b) => b.blockHeight - a.blockHeight).slice(0, 25).map(t => t.txid)
    const shown = history()
    expect(newest.every(id => shown[id].amount === '1000')).toBe(true)
    expect(job.candidates).toHaveLength(41)
    const historyReads = pioneer.calls.history
    const batches: number[] = []
    const result = await runJob(job, { onBatch: (rows: any[]) => batches.push(rows.length) })
    expect(result).toMatchObject({ resolved: 41 })
    expect(batches).toEqual([25, 16])
    expect(pioneer.calls.history).toBe(historyReads)
    expect(history()).toEqual(ALL_EXPECTED)
    // A later rescan has nothing left to look up.
    pioneer = indexer({ txs: ALL })
    await scan(mgr)
    expect(pioneer.calls.lookups).toBe(0)
  })

  test('it stops when the session ends, leaving the rest for the next scan', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ txs: ALL })
    let job: any
    await scan(mgr, { btcContinue: (next: any) => { job = next } })
    let live = true
    const result = await runJob(job, { onBatch: () => { live = false }, isCurrent: () => live })
    expect(result).toMatchObject({ resolved: 25, stopped: 'session' })
    expect(Object.values(history()).filter(r => r.amount === undefined)).toHaveLength(16)
  })

  test('it stops after two batches in a row with no answer', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ txs: ALL })
    let job: any
    await scan(mgr, { btcContinue: (next: any) => { job = next } })
    let calls = 0
    const result = await runJob({ ...job, lookup: async () => { calls++; throw new Error('503') } }, { batchSize: 10 })
    expect(result).toMatchObject({ resolved: 0, stopped: 'errors' })
    expect(calls).toBe(20)
  })

  test('a hidden wallet continues in RAM only', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ txs: ALL })
    let job: any
    const result = await scan(mgr, { options: { dryRun: true, collectRows: true }, btcContinue: (next: any) => { job = next } })
    const rows = new Map(result.rows!.map(r => [r.txid, r]))
    await runJob(job, { onBatch: (batch: any[]) => { for (const r of batch) rows.set(r.txid, r) } })
    expect(Object.fromEntries([...rows.values()].map(r => [r.txid, { type: r.type, amount: r.amount, ...(r.fee !== undefined ? { fee: r.fee } : {}) }]))).toEqual(ALL_EXPECTED)
    expect(history()).toEqual({})
  })

  test('a cancelled batch starts no further lookups', async () => {
    let current = true
    let calls = 0
    const result = await flowModule.continueBtcFlows({
      candidates: BASE_TXS.map(t => ({ txid: t.txid, confirmed: true })), own: new Map(), owners: 'test',
      concurrency: 1, isCurrent: () => current,
      lookup: async () => { calls++; current = false; return null },
      write: () => { throw new Error('Stale write') }, onBatch: () => {},
    })
    expect(result.stopped).toBe('session')
    expect(calls).toBe(1)
  })

  test('one continuation per wallet: a new one or a new scan retires the old one', async () => {
    const continuations = flowModule.createBtcFlowContinuations()
    const lives: Array<() => boolean> = []
    const hold = () => new Promise(() => {})
    continuations.start('wallet-a', (live: () => boolean) => { lives.push(live); return hold() })
    continuations.start('wallet-b', (live: () => boolean) => { lives.push(live); return hold() })
    expect(lives.map(live => live())).toEqual([true, true])
    continuations.start('wallet-a', (live: () => boolean) => { lives.push(live); return hold() })
    expect(lives.map(live => live())).toEqual([false, true, true])
    continuations.cancel('wallet-a')
    expect(lives.map(live => live())).toEqual([false, true, false])
  })
})

describe('Both shapes the server answers LookupUtxoTx in (without and with the app key)', () => {
  test('with the key (inputs in BTC numbers) History gets the same exact amounts: receive, send with change, internal, shared', async () => {
    const mgr = await twoAccountWallet()
    pioneer = indexer({ keyed: true })
    await scan(mgr)
    expect(history()).toEqual(EXPECTED)
    expect(remaining(history())).toBe(REMAINING)
  })

  for (const keyed of [false, true]) {
    test(`a tx whose only output is 0 (all to the fee, like OP_RETURN 0) gets its amount ${keyed ? 'with' : 'without'} the key`, async () => {
      const burn = tx(40, [vin('fx-a0-r0', 8_521, T1.txid, 0)], [vout('fx-ext-op-return', 0, 0)], 8_521)
      const mgr = await twoAccountWallet()
      pioneer = indexer({ keyed, txs: [...BASE_TXS, burn] })
      await scan(mgr)
      expect(history()[burn.txid]).toEqual({ type: 'send', amount: '0', fee: '8521' })
      const rest = { ...history() }
      delete rest[burn.txid]
      expect(rest).toEqual(EXPECTED)
    })
  }

  test('the background continuation reads the keyed shape too', async () => {
    const bulk = Array.from({ length: 30 }, (_, i) => tx(10 + i, [vin('fx-ext-payer', 2_000)], [vout('fx-a0-r0', 1_000, 0), vout('fx-ext-payer-change', 900, 1)], 100))
    const mgr = await twoAccountWallet()
    pioneer = indexer({ keyed: true, txs: [...BASE_TXS, ...bulk] })
    let job: any
    await scan(mgr, { btcContinue: (next: any) => { job = next } })
    expect(job.candidates).toHaveLength(11)
    expect(await flowModule.continueBtcFlows({ ...job, isCurrent: () => true, onBatch: () => {} })).toMatchObject({ resolved: 11 })
    expect(history()).toEqual({ ...EXPECTED, ...Object.fromEntries(bulk.map(t => [t.txid, { type: 'receive', amount: '1000' }])) })
  })

  // Reports: Bitcoin.com is tried first on mainnet; Pioneer's txDetail is the fallback, read here
  // on a non-mainnet network so no explorer is called.
  const OTHER_NETWORK = 'bip122:000000000933ea01ad0ee984209779ba'
  const ownSide = (detail: any) => {
    const own = new Map(Object.entries(ADDR).map(([name, a]) => [name, a.path]))
    const flow = buildFlowTx(detail, own)
    return { dir: flow.dir, amount: flow.amount, fee: flow.fee, net: flow.net }
  }
  for (const keyed of [false, true]) {
    test(`report fallback (txDetail) gives exact sats ${keyed ? 'with' : 'without'} the key`, async () => {
      pioneer = indexer({ keyed })
      const sent = await PioneerBackend.txDetail!({ network: OTHER_NETWORK, txid: T3.txid })
      expect(sent.vin.map((row: any) => row.value)).toEqual(T3.vin.map(row => row.value))
      expect(ownSide(sent)).toEqual({ dir: 'sent', amount: 20_000, fee: 1_000, net: -21_000 })
      const received = await PioneerBackend.txDetail!({ network: OTHER_NETWORK, txid: T1.txid })
      expect(ownSide(received)).toMatchObject({ dir: 'received', amount: 50_000 })
      const internal = await PioneerBackend.txDetail!({ network: OTHER_NETWORK, txid: T4.txid })
      expect(ownSide(internal)).toMatchObject({ dir: 'internal', fee: 500 })
    })
  }

  test('report fallback fails, never returns a wrong value, when the values do not close', async () => {
    pioneer = indexer({ keyed: true })
    pioneer.LookupUtxoTx = async () => ({ data: { success: true, data: { ...keyedLookup(T3), fees: '999' } } })
    await expect(PioneerBackend.txDetail!({ network: OTHER_NETWORK, txid: T3.txid })).rejects.toThrow()
  })
})

test('Blockbook retains both accounts when the destination lists only a shared transaction', async () => {
  const { setBtcNodeConfig, setBtcNodeDeviceEligible } = await import('../src/bun/btc-backend')
  const originalFetch = globalThis.fetch
  try {
    setBtcNodeConfig({ type: 'blockbook', url: 'https://fixture.invalid' })
    setBtcNodeDeviceEligible(true)
    globalThis.fetch = (async (url: string) => {
      const name = url.includes('/source?') ? 'fx-a0-c0' : 'fx-a1-r1'
      const tokens = [{ standard: 'XPUBAddress', name, path: ADDR[name].path, transfers: 1 }]
      return Response.json({ tokens, usedTokens: 1, transactions: [T4] })
    }) as typeof fetch
    const keys = ['source', 'destination']
    const result = await rebuildActivityHistory({
      wallet: null, scope, chains: [BITCOIN],
      cachedQueries: { bitcoin: keys.map(pubkey => ({ pubkey, caip: BITCOIN.caip, label: pubkey })) },
      btcWalletXpubs: () => keys.map(pubkey => ({ pubkey })),
      options: { collectRows: true, dryRun: true },
    })
    expect(result.rows).toHaveLength(1)
    expect(result.rows![0]).toMatchObject({ type: 'send', amount: '0', fee: '500' })
  } finally {
    globalThis.fetch = originalFetch
    setBtcNodeDeviceEligible(false)
    setBtcNodeConfig(null)
  }
})

test('REST rebuild resolves fresh Bitcoin rows with the loaded accounts', async () => {
  const mgr = await twoAccountWallet()
  const { startRestApi } = await import('../src/bun/rest-api')
  const engine = Object.assign(new EventEmitter(), {
    wallet, currentSeedEthAddress: scope.walletId.split(':')[1], isPassphraseWallet: false,
    getDeviceState: () => ({ state: 'ready', deviceId: scope.deviceId, firmwareVersion: '7.17.0' }),
    getCachedFeaturesSnapshot: () => undefined,
  })
  const auth = { requireAuth: () => ({ name: 'test' }), extractBearerToken: () => 'test', validate: () => true }
  const server = startRestApi(engine as any, auth as any, 0, {
    onApiLog: () => {}, getVersion: () => 'test',
    prepareBitcoinHistory: async () => ({ accountIndices: indices(mgr), btcWalletXpubs: walletXpubs(mgr) }),
  } as any, '127.0.0.1')
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/activity/rebuild`, {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: 'bitcoin' }),
    })
    expect(await response.json()).toMatchObject({ totals: { failedChains: 0 } })
    expect(history()).toEqual(EXPECTED)
  } finally { server.stop(true) }
})
