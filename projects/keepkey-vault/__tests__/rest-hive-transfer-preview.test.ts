/**
 * Audit v9 V9-6: the approval card for POST /hive/sign-transfer shows the
 * amount the device signs. amount is integer milli-units (1.000 HIVE = 1000),
 * so the card formats it with 3 decimals and its asset symbol, and the Hive
 * body never goes through the EVM preview.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-hive-transfer-preview-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { startRestApi } = await import('../src/bun/rest-api')

// Every request the preview makes beyond the test's own call to the server.
const outbound: string[] = []
const realFetch = globalThis.fetch
beforeAll(() => {
  db.initDb(); db.setSetting('hive_enabled', '1')
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input)
    if (!url.includes('/hive/sign-transfer')) { outbound.push(url); throw new Error('network is outside this test') }
    return realFetch(input, init)
  }) as typeof fetch
})
afterAll(() => { globalThis.fetch = realFetch; db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

async function preview(body: Record<string, unknown>) {
  let shown: any
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: false, isLocked: false,
    getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.17.0', deviceId: 'hive-transfer-preview' }),
    getCachedFeaturesSnapshot: () => undefined,
    wallet: { hiveSignTx: async () => { throw new Error('a rejected request never reaches the device') } },
  })
  const auth: any = {
    requireAuth: () => ({ name: 'hive test', url: 'https://wallet.example.invalid' }),
    extractBearerToken: () => 'test', validate: () => true, getAccount: () => undefined,
  }
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
    onSigningRequest: async (info: any) => { shown = info; return { approved: false } },
    onSigningDismissed: () => {},
  } as any, '127.0.0.1')
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/hive/sign-transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify({ ref_block_num: 1, ref_block_prefix: 2, expiration: 1_900_000_000, from: 'alice', to: 'bob', ...body }),
    })
    expect(res.status).toBe(403)
    return shown
  } finally { server.stop(true) }
}

test.each([
  [{ amount: 1000 }, '1 HIVE'],
  [{ amount: 1500, asset_symbol: 'HIVE' }, '1.5 HIVE'],
  [{ amount: 1, asset_symbol: 'HBD' }, '0.001 HBD'],
  [{ amount: 123_456_789 }, '123456.789 HIVE'],
])('%j is shown as %s', async (body, value) => {
  const shown = await preview(body)
  expect(shown.chain).toBe('hive')
  expect(shown.value).toBe(value)
  expect(shown.from).toBe('alice')
  expect(shown.to).toBe('bob')
})

test('the EVM preview never runs on a Hive body', async () => {
  outbound.length = 0
  const shown = await preview({ amount: 1000, memo: 'rent', to: '0x' + '11'.repeat(20), data: '0xa9059cbb' })
  expect(outbound).toEqual([])
  expect(shown.data).toBeUndefined()
  expect(shown.chainId).toBeUndefined()
  expect(shown.calldataDecoded).toBeUndefined()
  expect(shown.needsBlindSigning).toBeUndefined()
  expect(shown.clearSignReport).toBeUndefined()
})
