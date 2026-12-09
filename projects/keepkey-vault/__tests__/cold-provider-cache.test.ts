/** A pushed deposit must not wait for the user: when the gateway's provider snapshot has expired, an automatic
 *  history read opens the wallet once (paid), then reads as before. Bounded per wallet. */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHAINS } from '../src/shared/chains'
import { createColdCacheEscalation, isColdProviderCache } from '../src/shared/provider-refresh'

// The error shape the gateway client threw in the real log (12-09 16:07:13Z).
const cold = () => Object.assign(new Error('Conflict'), { status: 409, statusCode: 409, response: { status: 409, body: { error: { code: 'zerion_error', message: 'No cached provider snapshot; open the wallet or refresh explicitly' } } } })

test('only the expired-snapshot 409 counts as a cold cache', () => {
  expect(isColdProviderCache(cold())).toBe(true)
  expect(isColdProviderCache(Object.assign(new Error('Conflict'), { status: 409, response: { body: { error: { message: 'something else' } } } }))).toBe(false)
  expect(isColdProviderCache(Object.assign(new Error('x'), { status: 500, response: { body: { error: { message: 'No cached provider snapshot' } } } }))).toBe(false)
  expect(isColdProviderCache(null)).toBe(false)
})

test('one escalation per wallet per window', () => {
  let t = 0
  const allow = createColdCacheEscalation(() => t, 1000)
  expect(allow('w1')).toBe(true); expect(allow('w1')).toBe(false); expect(allow('w2')).toBe(true)
  t = 1001; expect(allow('w1')).toBe(true)
})

const dir = mkdtempSync(join(tmpdir(), 'vault-cold-cache-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const calls: string[] = []
let coldNow = true
mock.module('../src/bun/engine-controller', () => ({ withTimeout: async (promise: Promise<any>) => promise }))
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({ GetTransactionHistory: async (body: any) => {
  calls.push(body.providerRefreshPolicy)
  if (body.providerRefreshPolicy === 'cache-only' && coldNow) throw cold()
  return { data: { histories: [{ transactions: [] }] } }
} }) }))
const db = await import('../src/bun/db')
const { rebuildActivityHistory, clearHistoryQueryCache } = await import('../src/bun/activity-history')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const ltc = CHAINS.find(chain => chain.id === 'litecoin')!
const scan = (walletId: string, refreshReason: any) => {
  clearHistoryQueryCache()
  return rebuildActivityHistory({ wallet: null, scope: { deviceId: 'dev', walletId }, chains: [ltc], firmwareVersion: '7.16.0',
    cachedQueries: { litecoin: [{ caip: ltc.caip, pubkey: 'xpub-fixture', label: 'fixture' }] }, options: { chainId: 'litecoin', collectRows: true, refreshReason } })
}

test('an automatic scan hits the expired snapshot, opens the wallet once, and succeeds; the next one is not escalated again', async () => {
  const first = await scan('dev:0xa', 'automatic')
  expect(first.chains[0].error).toBeUndefined()
  expect(calls).toEqual(['cache-only', 'on-demand'])
  calls.length = 0
  const second = await scan('dev:0xa', 'automatic')
  expect(calls).toEqual(['cache-only']) // inside the window: fails as before, retried later by the watch backoff
  expect(second.chains[0].error).toBeTruthy()
})

test('a manual scan is never retried (it already opened the wallet) and a different wallet gets its own escalation', async () => {
  calls.length = 0
  await scan('dev:0xb', 'manual')
  expect(calls).toEqual(['on-demand'])
  calls.length = 0
  await scan('dev:0xc', 'automatic')
  expect(calls).toEqual(['cache-only', 'on-demand'])
})
