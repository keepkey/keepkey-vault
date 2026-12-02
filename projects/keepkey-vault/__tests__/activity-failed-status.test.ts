import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Audit v9 V9-8: a tx that failed on chain must read "Failed" in the activity
// list, and a later history rescan must not turn it back into "Broadcasted".
const dir = mkdtempSync(join(tmpdir(), 'vault-activity-failed-'))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const session = await import('../src/bun/session-activity')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const wallet = { deviceId: 'fixture-device', walletId: 'fixture-wallet' }
const rows = () => db.getRecentActivityFromLog(undefined, undefined, wallet.deviceId, wallet.walletId)
const scanMeta = { chainId: 'tron', chainSymbol: 'TRX', value: '5' }
const scan = (txid: string) => db.insertApiLog({ ...wallet, method: 'SCAN', route: 'history/tron', timestamp: Date.now(), durationMs: 0, status: 200,
  appName: 'vault', txid, chain: 'TRX', activityType: 'send', responseBody: scanMeta } as any)
const send = (txid: string) => db.insertApiLog({ ...wallet, method: 'RPC', route: 'broadcast', timestamp: Date.now(), durationMs: 1, status: 200,
  appName: 'vault', txid, chain: 'TRX', activityType: 'broadcast', responseBody: { chainId: 'tron', chainSymbol: 'TRX', value: '5', to: 'T-recipient' } } as any)

test('a tx marked failed on chain reads Failed, merged across the in-app and scan rows', () => {
  const txid = 'a1'.repeat(32)
  send(txid); scan(txid)
  expect(rows().find(r => r.txid === txid)?.status).toBe('broadcast')
  db.markApiLogTxFailed(txid, 'TRX', wallet.deviceId, wallet.walletId)
  const matches = rows().filter(r => r.txid === txid)
  expect(matches).toHaveLength(1)
  expect(matches[0].status).toBe('failed')
})

test('a scan row that arrives after the failure does not hide it (REST broadcast rows take the scan amount)', () => {
  const txid = 'e5'.repeat(32)
  // An external client's broadcast logs no amount; the merge takes the scan row's fields.
  db.insertApiLog({ ...wallet, method: 'POST', route: '/api/v2/tx/broadcast', timestamp: Date.now(), durationMs: 1, status: 200,
    appName: 'external-app', txid, chain: 'TRX', activityType: 'broadcast', responseBody: { chainId: 'tron', chainSymbol: 'TRX' } } as any)
  db.markApiLogTxFailed(txid, 'TRX', wallet.deviceId, wallet.walletId)
  scan(txid)
  const matches = rows().filter(r => r.txid === txid)
  expect(matches).toHaveLength(1)
  expect(matches[0]).toMatchObject({ status: 'failed', amount: '5', appName: 'external-app' })
})

test('a history rescan does not undo a failure the chain reported', () => {
  const txid = 'b2'.repeat(32)
  scan(txid)
  db.markApiLogTxFailed(txid, 'TRX', wallet.deviceId, wallet.walletId)
  db.updateApiLogTxMeta(txid, { ...scanMeta, confirmations: 3 }, wallet.deviceId, wallet.walletId, { chain: 'TRX', route: 'history/tron' })
  const row = rows().find(r => r.txid === txid)
  expect(row?.status).toBe('failed')
  expect(row?.confirmations).toBe(3)
})

test('another wallet\'s row with the same txid is not touched', () => {
  const txid = 'c3'.repeat(32)
  scan(txid)
  db.markApiLogTxFailed(txid, 'TRX', wallet.deviceId, 'other-wallet')
  expect(rows().find(r => r.txid === txid)?.status).toBe('broadcast')
})

test('hidden sessions: a rescan row does not undo a failed status either', () => {
  const row = { id: 'x', txid: 'd4'.repeat(32), chain: 'TRX', chainId: 'tron', type: 'send', source: 'scan', status: 'broadcast', createdAt: 1 } as any
  session.addSessionActivity([{ ...row, status: 'failed' }])
  session.addSessionActivity([{ ...row, confirmations: 2 }])
  expect(session.getSessionActivity()[0]).toMatchObject({ status: 'failed', confirmations: 2 })
  session.clearSessionActivity()
})
