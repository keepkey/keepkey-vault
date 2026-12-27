import { expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'

// KEEPKEY-276: without wallet watches, History scans the same Bitcoin accounts as the
// balance. In-memory provider; no USB, DB writes or network.
const scanned: string[] = []
mock.module('../src/bun/db', () => ({ apiLogScanTxidExists: () => false, getApiLogScanMeta: () => null, insertApiLog: () => { throw new Error('No DB writes in dry run') }, updateApiLogTxMeta: () => { throw new Error('No DB writes in dry run') } }))
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({ GetTransactionHistory: async (body: any) => {
  scanned.push(...body.queries.map((query: any) => query.pubkey))
  return { data: { histories: body.queries.map(() => ({ transactions: [] })) } }
} }) }))
const { rebuildActivityHistory, clearHistoryQueryCache } = await import('../src/bun/activity-history')
const bitcoin = CHAINS.find(chain => chain.id === 'bitcoin')!
const litecoin = CHAINS.find(chain => chain.id === 'litecoin')!
const derived: number[] = []
const wallet = { getPublicKeys: async (paths: any[]) => paths.map(path => {
  derived.push(path.addressNList[2] - 0x80000000)
  return { xpub: `${path.scriptType}:${path.addressNList[2] - 0x80000000}` }
}) }
const scope = { deviceId: 'fixture', walletId: 'fixture:wallet' }
const scan = (chains: any[], options: Record<string, unknown>) => rebuildActivityHistory({ wallet, chains, scope, options: { dryRun: true, collectRows: true, forceRefresh: true, ...options } as any })
const accountsIn = (keys: string[]) => [...new Set(keys.map(key => Number(key.split(':').at(-1))))].sort()

test('Bitcoin History covers every loaded account, not only account 0', async () => {
  clearHistoryQueryCache(); scanned.length = 0
  await scan([bitcoin], { chainId: 'bitcoin', accountIndices: [0, 1] })
  expect(accountsIn(scanned)).toEqual([0, 1])
  expect(scanned).toHaveLength(6)
})

test('an account added after a scan is derived, never hidden by the cached list', async () => {
  clearHistoryQueryCache(); scanned.length = 0; derived.length = 0
  await scan([bitcoin], { chainId: 'bitcoin', accountIndices: [0] })
  expect(accountsIn(scanned)).toEqual([0])
  scanned.length = 0; derived.length = 0
  await scan([bitcoin], { chainId: 'bitcoin', accountIndices: [0, 1] })
  expect(accountsIn(scanned)).toEqual([0, 1])
  // Account 0 comes from the cache; only the new account touches the device.
  expect([...new Set(derived)]).toEqual([1])
})

test('without accountIndices, and on other chains, the scan keeps its single account', async () => {
  clearHistoryQueryCache(); scanned.length = 0
  await scan([bitcoin], { chainId: 'bitcoin' })
  expect(accountsIn(scanned)).toEqual([0])
  clearHistoryQueryCache(); scanned.length = 0
  await scan([litecoin], { chainId: 'litecoin', accountIndices: [0, 1] })
  expect(accountsIn(scanned)).toEqual([0])
})

test('accounts added to THORChain are scanned at their saved address, without asking the KeepKey', async () => {
  const thor = CHAINS.find(chain => chain.id === 'thorchain')!
  let asked = 0
  const device = { ...wallet, thorchainGetAddress: async () => { asked++; return 'thor-own' } }
  clearHistoryQueryCache(); scanned.length = 0
  await rebuildActivityHistory({ wallet: device, chains: [thor], scope,
    addedAccounts: chain => chain.id === 'thorchain' ? [{ path: "m/44'/931'/1'/0/0", address: 'thor-one' }, { path: "m/44'/931'/0'/0/7", address: 'thor-odd' }] : [],
    options: { dryRun: true, collectRows: true, forceRefresh: true, chainId: 'thorchain' } })
  expect(scanned).toEqual(['thor-own', 'thor-one', 'thor-odd'])
  expect(asked).toBe(1)
})
