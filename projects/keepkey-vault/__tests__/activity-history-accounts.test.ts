import { expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { createTxWatch } from '../src/bun/tx-watch'

// Isolated suite with an in-memory provider. No USB, renderer, DB or network.
const requests: Array<{ body: any; options: any }> = []
mock.module('../src/bun/db', () => ({ apiLogScanTxidExists: () => false, getApiLogScanMeta: () => null, insertApiLog: () => { throw new Error('No DB writes in dry run') }, updateApiLogTxMeta: () => { throw new Error('No DB writes in dry run') } }))
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({ GetTransactionHistory: async (body: any, options: any) => {
  requests.push({ body, options })
  return { data: { histories: [{ transactions: body.queries[0].pubkey === 'p2sh-p2wpkh:49:0' ? [{ txid: 'wrapped-send', confirmations: 1, direction: 'outgoing', value: '0.1', timestamp: 1700000000 }] : [] }] } }
} }) }))
const { deriveHistoryQueries, rebuildActivityHistory, clearHistoryQueryCache, verifiedNativeReceive, unwrapHistoryTransactions, unwrapHistory } = await import('../src/bun/activity-history')
const ltc = CHAINS.find(chain => chain.id === 'litecoin')!
const bitcoin = CHAINS.find(chain => chain.id === 'bitcoin')!
const wallet = { getPublicKeys: async (paths: any[]) => paths.map(path => ({ xpub: `${path.scriptType}:${path.addressNList[0] - 0x80000000}:${path.addressNList[2] - 0x80000000}` })) }

test('Litecoin history scans standard account scripts and historical native SegWit on the selected account', async () => {
  const queries = await deriveHistoryQueries(wallet, ltc, 3)
  expect(queries.map(query => [query.scriptType, query.path])).toEqual([
    ['p2pkh', "m/44'/2'/3'"], ['p2sh-p2wpkh', "m/49'/2'/3'"], ['p2wpkh', "m/84'/2'/3'"], ['p2wpkh', "m/44'/2'/3'"],
  ])
  expect(new Set(queries.map(query => query.pubkey)).size).toBe(4)
})

test('a wrapped Litecoin send reaches confirmation tracking through four forced history queries', async () => {
  clearHistoryQueryCache(); requests.length = 0
  let tick!: () => void
  const confirmations: string[] = []
  const watcher = createTxWatch({ scanChain: async () => (await rebuildActivityHistory({ wallet, chains: [ltc], scope: { deviceId: 'fixture', walletId: 'fixture:wallet' },
    options: { chainId: 'litecoin', forceRefresh: true, dryRun: true, collectRows: true } })).rows || [],
    onConfirmed: chain => confirmations.push(chain), requiredConfs: () => 1,
    setTimer: run => { tick = run; return 1 }, clearTimer: () => {},
  })
  watcher.watch('litecoin', 'wrapped-send'); tick()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(requests).toHaveLength(4)
  expect(requests.every(request => request.options?.forceRefresh === true)).toBe(true)
  expect(confirmations).toEqual(['litecoin'])
  expect(watcher.size()).toBe(0)
})

test('Bitcoin Taproot history remains gated by actual device support', async () => {
  expect(await deriveHistoryQueries(wallet, bitcoin, 0)).toHaveLength(3)
  const supported = await deriveHistoryQueries({ ...wallet, btcSupportsScriptType: async () => true }, bitcoin, 0)
  expect(supported).toHaveLength(4)
  expect(supported[3]).toMatchObject({ scriptType: 'p2tr', path: "m/86'/0'/0'", pubkey: 'tr(p2tr:86:0)' })
  expect(await deriveHistoryQueries({ ...wallet, btcSupportsScriptType: async () => { throw new Error('Unsupported') } }, bitcoin, 0)).toHaveLength(3)
})
test('only explicit plain native receipts are safe for an incoming payment notification', () => {
  const tx = { caip: ltc.caip, direction: 'received', type: 'transfer', value: '0.1', status: 'confirmed', ownershipVerified: true, valueSemantics: 'wallet_credit' }
  expect(verifiedNativeReceive(tx, ltc.caip)).toBe(true)
  for (const change of [{ direction: 'self' }, { direction: undefined }, { direction: 'sent' }, { type: 'token_transfer' }, { caip: 'eip155:1/slip44:60' }, { value: '0' }, { status: 'failed' }, { ownershipVerified: undefined }, { valueSemantics: undefined }]) {
    expect(verifiedNativeReceive({ ...tx, ...change }, ltc.caip)).toBe(false)
  }
})
test('partial, stale and malformed history cannot count as a fresh payment scan', () => {
  expect(unwrapHistoryTransactions({ data: { histories: [{ transactions: [] }] } })).toEqual([])
  for (const data of [{}, { success: false, histories: [] }, { meta: { degraded: true }, histories: [] },
    { histories: [{}] }, { histories: [] }, { histories: [{ transactions: [] }, { transactions: [] }] },
    { data: { histories: [{ transactions: [] }], meta: { degraded: true } } },
    { histories: [{ error: 'upstream failed' }] }, { histories: [{ fresh: false }] }, { histories: [{ isStale: true }] }]) {
    expect(() => unwrapHistoryTransactions({ data })).toThrow('incomplete or stale')
  }
})

test('KEEPKEY-207: partial history keeps its transactions and says it is partial; malformed history still throws', () => {
  const tx = { txid: 'a' }
  expect(unwrapHistory({ data: { histories: [{ transactions: [tx] }] } })).toEqual({ txs: [tx], partial: false })
  for (const data of [{ success: false, histories: [{ transactions: [tx] }] }, { meta: { degraded: true }, histories: [{ transactions: [tx] }] },
    { meta: { staleChains: ['ltc'] }, histories: [{ transactions: [tx] }] }, { data: { histories: [{ transactions: [tx] }], meta: { degraded: true } } },
    { histories: [{ transactions: [tx], fresh: false }] }, { histories: [{ transactions: [tx], isStale: true }] }, { histories: [{ transactions: [tx], loading: true }] }]) {
    expect(unwrapHistory({ data })).toEqual({ txs: [tx], partial: true })
  }
  // A failed query with no list: partial, nothing to keep.
  expect(unwrapHistory({ data: { histories: [{ error: 'upstream failed' }] } })).toEqual({ txs: [], partial: true })
  for (const data of [{}, { histories: [] }, { histories: [{}] }, { success: false, histories: [] }, { histories: [{ transactions: [] }, { transactions: [] }] }]) {
    expect(() => unwrapHistory({ data })).toThrow('incomplete or stale')
  }
})

