// After a day the app asks once more about a swap nobody looked at, for every saved wallet. The answer is saved for each
// of them, but only the open wallet's screen hears it: another wallet's payout must not hold back this one's balance.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SwapHistoryRecord } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'vault-swap-cleanup-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (operation: Promise<any>) => operation }))
mock.module('../src/bun/pioneer', () => ({ getPioneerApiBase: () => 'https://fixture.invalid', getPioneer: async () => ({
  CreatePendingSwap: async () => ({}), GetPendingSwap: async () => ({ data: { status: 'completed', confirmations: 9, buyAsset: { amount: '0.0003' } } }) }) }))
const originalFetch = globalThis.fetch
const db = await import('../src/bun/db')
const tracker = await import('../src/bun/swap-tracker')
beforeAll(() => { db.initDb(); globalThis.fetch = (async () => { throw new Error('No network in this test') }) as any })
afterAll(() => { globalThis.fetch = originalFetch; db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

test('an old swap of another wallet is updated without a word to the open wallet', async () => {
  const old = Date.now() - 25 * 60 * 60 * 1000
  const swap = (owner: string): SwapHistoryRecord => ({ id: owner, deviceId: 'device', walletId: 'device:' + owner, txid: '0x' + owner,
    fromAsset: 'ETH.ETH', toAsset: 'BTC.BTC', fromSymbol: 'ETH', toSymbol: 'BTC', fromChainId: 'ethereum', toChainId: 'bitcoin',
    fromAmount: '0.01', quotedOutput: '0.0003', minimumOutput: '0.0002', slippageBps: 100, feeBps: 30, feeOutbound: '0',
    integration: 'shapeshiftSwap', memo: '', inboundAddress: '0xrouter', status: 'pending', createdAt: old, updatedAt: old, estimatedTimeSeconds: 4 })
  for (const owner of ['0xopen', '0xother']) db.insertSwapHistory(swap(owner))
  const heard: string[] = []
  await tracker.initSwapTracker((message, data) => { heard.push(`${message} ${data.txid}`) }, { getDeviceId: () => 'device', getWalletId: () => 'device:0xopen' })
  await tracker.cleanupStalePendingSwaps()
  expect(['0xopen', '0xother'].map(owner => db.getSwapHistoryByTxid('0x' + owner, 'device', 'device:' + owner)?.status)).toEqual(['completed', 'completed'])
  expect(heard).toContain('swap-complete 0x0xopen')
  expect(heard.filter(line => line.endsWith('0x0xother'))).toEqual([])
})
