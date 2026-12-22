/** Audit v9 V9-14: a pairing prompt whose client went away is withdrawn, so it
 *  no longer blocks every other app with 429 until it expires; and the
 *  POST /auth/pair socket is not closed by the server's idle timeout while
 *  the user decides. */
import { afterAll, afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-pair-cancel-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { AuthStore, PAIR_TIMEOUT_MS } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')

let stop: (() => void) | undefined
beforeAll(() => { db.initDb() })
afterEach(() => { stop?.(); stop = undefined })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const appInfo = (name: string) => ({ name, url: 'https://app.example.invalid', imageUrl: '', origin: '' })
const engine = () => {
  const e: any = Object.assign(new EventEmitter(), { wallet: {}, isEmulator: false, isPassphraseWallet: false, isSyncing: false,
    getDeviceState: () => ({ state: 'ready', deviceId: 'pair-cancel', firmwareVersion: '7.17.0', capabilities: [] }) })
  Object.defineProperty(e, 'isLocked', { get: () => false })
  return e
}

test('the only waiter going away withdraws the prompt, so another app can pair', async () => {
  const auth = new AuthStore()
  const gone = new AbortController()
  const first = auth.requestPair(appInfo('first'), gone.signal)
  expect(() => auth.requestPair(appInfo('second'))).toThrow('already pending')
  gone.abort()
  await expect(first).rejects.toMatchObject({ status: 499 })
  expect(auth.getPendingPair()).toBeNull()
  const second = auth.requestPair(appInfo('second'))
  auth.approvePairing()
  expect((await second).reused).toBe(false)
})

test('one of two coalesced waiters going away keeps the prompt for the other', async () => {
  const auth = new AuthStore()
  const gone = new AbortController()
  const leaving = auth.requestPair(appInfo('same'), gone.signal)
  const staying = auth.requestPair(appInfo('same'))
  gone.abort()
  await expect(leaving).rejects.toMatchObject({ status: 499 })
  expect(auth.getPendingPair()?.name).toBe('same')
  auth.approvePairing()
  expect(typeof (await staying).apiKey).toBe('string')
})

test('KEEPKEY-237: an unanswered prompt expires after 2 minutes and frees the slot', async () => {
  expect(PAIR_TIMEOUT_MS).toBe(120_000)
  const realSetTimeout = globalThis.setTimeout
  const timers: { fn: () => void, ms: number }[] = []
  globalThis.setTimeout = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return 0 }) as any
  const auth = new AuthStore()
  let abandoned: Promise<unknown>
  try { abandoned = auth.requestPair(appInfo('abandoned')) } finally { globalThis.setTimeout = realSetTimeout }
  expect(timers.map(t => t.ms)).toEqual([120_000])
  expect(() => auth.requestPair(appInfo('other'))).toThrow('already pending')
  timers[0].fn()
  await expect(abandoned!).rejects.toThrow('Pairing request timed out')
  expect(auth.getPendingPair()).toBeNull()
  const other = auth.requestPair(appInfo('other'))
  auth.approvePairing()
  expect((await other).reused).toBe(false)
})

test('a request already cancelled never opens a prompt', () => {
  const auth = new AuthStore()
  const gone = new AbortController()
  gone.abort()
  expect(() => auth.requestPair(appInfo('late'), gone.signal)).toThrow()
  expect(auth.getPendingPair()).toBeNull()
})

test('an app that closes its POST /auth/pair connection withdraws the prompt on screen', async () => {
  let prompts = 0, dismissed = 0
  const auth = new AuthStore()
  const server = startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test',
    onPairRequest: () => { prompts++ }, onPairDismissed: () => { dismissed++ } } as any, '127.0.0.1')
  stop = () => server.stop(true)
  const client = new AbortController()
  const pending = fetch(`http://127.0.0.1:${server.port}/auth/pair`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: client.signal,
    body: JSON.stringify({ name: 'Gone app', url: 'https://gone.example.invalid' }),
  }).catch(() => undefined)
  while (!auth.getPendingPair()) await Bun.sleep(5)
  expect(prompts).toBe(1)
  client.abort()
  await pending
  for (let i = 0; i < 200 && auth.getPendingPair(); i++) await Bun.sleep(5)
  expect(auth.getPendingPair()).toBeNull()
  expect(dismissed).toBe(1)
})

test('POST /auth/pair lifts the idle timeout for its own request', async () => {
  const auth = new AuthStore()
  const timeouts: number[] = []
  let route: ((req: Request, server: any) => Promise<Response>) | undefined
  const fakeServer = { hostname: '127.0.0.1', port: 0, timeout: (_req: Request, seconds: number) => { timeouts.push(seconds) },
    requestIP: () => ({ address: '127.0.0.1' }), stop() {}, upgrade() { return false } }
  const serve = Bun.serve
  Bun.serve = ((configuration: any) => { route = configuration.fetch; return fakeServer }) as typeof Bun.serve
  try { startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test' } as any, '127.0.0.1') }
  finally { Bun.serve = serve }
  const response = route!(new Request('http://127.0.0.1:1646/auth/pair', {
    method: 'POST', headers: { Host: '127.0.0.1:1646', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Slow approver', url: 'https://slow.example.invalid' }),
  }), fakeServer)
  while (!auth.getPendingPair()) await Bun.sleep(5)
  expect(timeouts).toEqual([0])
  auth.rejectPairing()
  await response
})
