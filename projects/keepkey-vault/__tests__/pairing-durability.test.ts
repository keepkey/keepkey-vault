/** Approved pairings last until the user removes them: no idle expiry, no
 *  silent eviction, no startup collapse; re-pairs reuse keys; rejected keys get
 *  a reason. Real AuthStore + SQLite in a temp profile. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-pairing-durability-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
const db = await import('../src/bun/db')
const { AuthStore, MAX_PAIRED_APPS, TOO_MANY_PAIRED_APPS } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')

const DAY = 24 * 60 * 60 * 1000
const sha = (k: string) => createHash('sha256').update(k).digest('hex')
const rows = () => db.getDb()!.query('SELECT api_key AS apiKey, name, origin, client_id AS clientId, added_on AS addedOn, last_used_on AS lastUsedOn FROM paired_apps').all() as any[]
const lastUsed = (k: string) => (db.getDb()!.query('SELECT last_used_on AS v FROM paired_apps WHERE api_key = ?').get(k) as any)?.v
const app = (name: string, extra: Record<string, unknown> = {}) => ({ name, url: '', imageUrl: '', origin: '', ...extra })
async function approve(auth: InstanceType<typeof AuthStore>, info: any) {
  const pending = auth.requestPair(info)
  auth.approvePairing()
  return pending
}
const bearer = (k: string) => new Request('http://127.0.0.1:1646/x', { headers: { Authorization: `Bearer ${k}` } })
const rejection = (auth: InstanceType<typeof AuthStore>, k: string) => { try { auth.requireAuth(bearer(k)); return null } catch (e: any) { return e } }

let logs: string[] = []
const realLog = console.log, realWarn = console.warn
beforeAll(() => { db.initDb() })
beforeEach(() => {
  db.getDb()!.run('DELETE FROM paired_apps'); db.getDb()!.run('DELETE FROM revoked_pairings')
  logs = []
  console.log = (...a: any[]) => { logs.push(a.join(' ')) }
  console.warn = (...a: any[]) => { logs.push(a.join(' ')) }
})
afterEach(() => { console.log = realLog; console.warn = realWarn; setSystemTime() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

// ── a) no idle expiry ──────────────────────────────────────────────────
test('a key unused for a year still works', () => {
  const old = Date.now() - 400 * DAY
  db.storePairing('year-old-key', { name: 'Claude Code', url: '', imageUrl: '', addedOn: old, lastUsedOn: old, origin: '' })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(auth.validate('year-old-key')?.info.name).toBe('Claude Code')
  expect(rows().length).toBe(1)
})

test('legacy rows without a last-used time are valid and get one on load', () => {
  const added = Date.now() - 90 * DAY
  db.getDb()!.run('INSERT INTO paired_apps (api_key, name, url, image_url, added_on) VALUES (?, ?, ?, ?, ?)', ['legacy-key', 'Pioneer Vault', '', '', added])
  db.getDb()!.run('INSERT INTO paired_apps (api_key, name, url, image_url, added_on) VALUES (?, ?, ?, ?, ?)', ['legacy-zero', 'swap-review', '', '', 0])
  const auth = new AuthStore(); auth.reloadPairings()
  expect(lastUsed('legacy-key')).toBe(added)
  expect(lastUsed('legacy-zero')).toBeGreaterThan(Date.now() - 60_000)
  expect(auth.validate('legacy-key')).not.toBeNull()
  expect(auth.validate('legacy-zero')).not.toBeNull()
  expect(auth.hasPairedOrigin('https://never.example')).toBe(false)
})

test('a browser origin stays allowed for CORS however long it sat unused', () => {
  const old = Date.now() - 400 * DAY
  db.storePairing('site-key', { name: 'swaps.pro', url: 'https://swaps.pro', imageUrl: '', addedOn: old, lastUsedOn: old, origin: 'https://swaps.pro' })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(auth.hasPairedOrigin('https://swaps.pro')).toBe(true)
})

// ── b) no silent eviction: refuse at the cap ───────────────────────────
function fillToCap() {
  const now = Date.now()
  for (let i = 0; i < MAX_PAIRED_APPS; i++) db.storePairing(`cap-key-${i}`, { name: `app ${i}`, url: '', imageUrl: '', addedOn: now - i * DAY, lastUsedOn: now - i * DAY, origin: '' })
  const auth = new AuthStore(); auth.reloadPairings(); return auth
}

test('the cap is generous and a new app at the cap is refused, never evicting anyone', async () => {
  expect(MAX_PAIRED_APPS).toBeGreaterThanOrEqual(200)
  const auth = fillToCap()
  expect(auth.wouldExceedCap(app('newcomer'))).toBe(true)
  const pending = auth.requestPair(app('newcomer'))
  expect(() => auth.approvePairing()).toThrow(TOO_MANY_PAIRED_APPS)
  await expect(pending).rejects.toMatchObject({ status: 409, message: TOO_MANY_PAIRED_APPS })
  expect(rows().length).toBe(MAX_PAIRED_APPS)
  for (let i = 0; i < MAX_PAIRED_APPS; i++) expect(auth.validate(`cap-key-${i}`)).not.toBeNull()
  expect(TOO_MANY_PAIRED_APPS).toContain('Settings → Paired Apps')
  expect(logs.some(l => l.includes("'newcomer'") && /too many paired apps/i.test(l))).toBe(true)
})

test('declining a prompt that is at the cap tells the app why', async () => {
  const auth = fillToCap()
  const pending = auth.requestPair(app('newcomer'))
  auth.rejectPairing()
  await expect(pending).rejects.toMatchObject({ status: 409, message: TOO_MANY_PAIRED_APPS })
})

test('an already-paired app can still re-pair at the cap (its key is reused)', async () => {
  const auth = fillToCap()
  expect(auth.wouldExceedCap(app('app 7'))).toBe(false)
  expect(await approve(auth, app('app 7'))).toEqual({ apiKey: 'cap-key-7', reused: true })
})

test('POST /auth/pair at the cap: the prompt says so, approving answers 409 with the reason', async () => {
  const auth = fillToCap()
  let prompt: any
  const server = startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test', onPairRequest: (i: any) => { prompt = i }, onPairDismissed: () => {} } as any, '127.0.0.1')
  try {
    const res = fetch(`http://127.0.0.1:${server.port}/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'newcomer' }) })
    while (!prompt) await Bun.sleep(5)
    expect(prompt.atCapacity).toBe(true)
    expect(() => auth.approvePairing()).toThrow()
    const r = await res
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe(TOO_MANY_PAIRED_APPS)
    expect(rows().length).toBe(MAX_PAIRED_APPS)
  } finally { server.stop(true) }
})

// ── c) startup keeps every live key ────────────────────────────────────
test('duplicate rows for one identity all survive a restart', () => {
  const now = Date.now()
  db.storePairing('dup-old', { name: 'rest-api-test', url: 'http://localhost', imageUrl: '', addedOn: now - 5 * DAY, lastUsedOn: now - 5 * DAY })
  db.storePairing('dup-new', { name: 'rest-api-test', url: 'http://localhost', imageUrl: '', addedOn: now, lastUsedOn: now, origin: '' })
  db.storePairing('dup-new2', { name: 'rest-api-test', url: 'http://localhost', imageUrl: '', addedOn: now, lastUsedOn: now - DAY, origin: '' })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(rows().length).toBe(3)
  for (const k of ['dup-old', 'dup-new', 'dup-new2']) expect(auth.validate(k)).not.toBeNull()
})

// ── d) identity reuse ──────────────────────────────────────────────────
test('a CLI re-pair reuses the key of a legacy (no origin recorded) pairing', async () => {
  db.storePairing('legacy-cli', { name: 'KeepKey Browser Agent', url: 'https://docs.keepkey.com/docs/bex/mcp', imageUrl: '', addedOn: Date.now() - 10 * DAY })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(await approve(auth, app('KeepKey Browser Agent', { url: 'https://docs.keepkey.com/docs/bex/mcp' }))).toEqual({ apiKey: 'legacy-cli', reused: true })
  expect(rows().length).toBe(1)
})

test('browser origins stay strictly bound: an extension never gets a local or other-origin key', async () => {
  db.storePairing('legacy-bex', { name: 'KeepKey Browser Extension', url: '', imageUrl: '', addedOn: Date.now() })
  db.storePairing('site-a', { name: 'Same Name', url: '', imageUrl: '', addedOn: Date.now(), origin: 'https://a.example' })
  const auth = new AuthStore(); auth.reloadPairings()
  const ext = await approve(auth, app('KeepKey Browser Extension', { origin: 'chrome-extension://dajbdedapcflmaaojleehmafomgjcdoh' }))
  expect(ext.reused).toBe(false); expect(ext.apiKey).not.toBe('legacy-bex')
  const b = await approve(auth, app('Same Name', { origin: 'https://b.example' }))
  expect(b.reused).toBe(false)
  const local = await approve(auth, app('Same Name'))
  expect(local.reused).toBe(false); expect(local.apiKey).not.toBe('site-a')
})

test('a clientId beats the name: renamed app reuses, another install does not', async () => {
  db.storePairing('cid-key', { name: 'Old Name', url: '', imageUrl: '', addedOn: Date.now(), clientId: 'install-1', origin: '' })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(await approve(auth, app('New Name', { clientId: 'install-1' }))).toEqual({ apiKey: 'cid-key', reused: true })
  expect((await approve(auth, app('New Name', { clientId: 'install-2' }))).reused).toBe(false)
  // Another install under the old name never falls back to the name match.
  expect((await approve(auth, app('Old Name', { clientId: 'install-3' }))).reused).toBe(false)
})

test('a client that starts sending a clientId adopts its old name-matched key', async () => {
  db.storePairing('named-key', { name: 'rest-api-test', url: 'http://localhost', imageUrl: '', addedOn: Date.now() })
  const auth = new AuthStore(); auth.reloadPairings()
  expect(await approve(auth, app('rest-api-test', { url: 'http://localhost', clientId: 'keepkey-vault-rest-api-test' }))).toEqual({ apiKey: 'named-key', reused: true })
  expect(rows()[0].clientId).toBe('keepkey-vault-rest-api-test')
  expect(await approve(auth, app('rest-api-test', { url: 'http://localhost', clientId: 'keepkey-vault-rest-api-test' }))).toEqual({ apiKey: 'named-key', reused: true })
})

// ── e) recency write throttle ──────────────────────────────────────────
test('recency is written at most hourly, measured from the last DB write', () => {
  const t0 = new Date('2026-12-01T00:00:00Z').getTime()
  setSystemTime(new Date(t0))
  db.storePairing('busy-key', { name: 'BEX', url: '', imageUrl: '', addedOn: t0 - 2 * 60 * 60 * 1000, lastUsedOn: t0 - 2 * 60 * 60 * 1000 })
  const auth = new AuthStore(); auth.reloadPairings()
  auth.validate('busy-key'); expect(lastUsed('busy-key')).toBe(t0)
  setSystemTime(new Date(t0 + 40 * 60 * 1000)); auth.validate('busy-key'); expect(lastUsed('busy-key')).toBe(t0)
  // Used every 40 minutes: the write after the last one is still due once an hour has passed since it.
  setSystemTime(new Date(t0 + 80 * 60 * 1000)); auth.validate('busy-key'); expect(lastUsed('busy-key')).toBe(t0 + 80 * 60 * 1000)
})

// ── f) revocation tombstones and reasons ───────────────────────────────
test('a revoked key gets 401 naming the app, the date and the reason; no key is stored', async () => {
  setSystemTime(new Date('2026-12-01T10:30:00Z'))
  const auth = new AuthStore(); auth.reloadPairings()
  const { apiKey } = await approve(auth, app('Claude Code', { clientId: 'claude-code' }))
  expect(auth.revoke(apiKey, 'removed in KeepKey Desktop')).toBe(true)
  const err = rejection(auth, apiKey)
  expect(err?.status).toBe(401)
  expect(err.message).toBe("This key for 'Claude Code' was revoked on 2026-12-01 10:30 UTC (removed in KeepKey Desktop)")
  // Survives a restart, and the tombstone holds only a hash.
  const after = new AuthStore(); after.reloadPairings()
  expect(rejection(after, apiKey).message).toContain("was revoked on 2026-12-01")
  const stored = JSON.stringify(db.getDb()!.query('SELECT * FROM revoked_pairings').all())
  expect(stored).toContain(sha(apiKey)); expect(stored).not.toContain(apiKey)
})

test('an unknown key says it is not paired with this Desktop build', () => {
  const auth = new AuthStore(); auth.reloadPairings()
  const err = rejection(auth, 'f0e1d2c3-0000-4000-8000-000000000000')
  expect(err?.status).toBe(401)
  expect(err.message).toBe("This key isn't paired with this KeepKey Desktop (it may belong to another KeepKey Desktop build, e.g. dev vs installed)")
})

test('adds, revokes, refusals and rejected keys are logged by name and hash prefix, never the key', async () => {
  const auth = new AuthStore(); auth.reloadPairings()
  const { apiKey } = await approve(auth, app('Logger App'))
  await approve(auth, app('Logger App'))
  auth.revoke(apiKey, 'removed in KeepKey Desktop')
  rejection(auth, apiKey); rejection(auth, 'f0e1d2c3-0000-4000-8000-000000000001')
  const prefix = sha(apiKey).slice(0, 8)
  const mine = logs.filter(l => l.startsWith('[auth]'))
  expect(mine.some(l => /paired/.test(l) && l.includes("'Logger App'") && l.includes(prefix))).toBe(true)
  expect(mine.some(l => /reused/.test(l) && l.includes(prefix))).toBe(true)
  expect(mine.some(l => /revoked/.test(l) && l.includes("'Logger App'") && l.includes(prefix) && l.includes('removed in KeepKey Desktop'))).toBe(true)
  expect(mine.some(l => /rejected/.test(l) && l.includes(prefix))).toBe(true)
  expect(mine.some(l => /rejected/.test(l) && l.includes(sha('f0e1d2c3-0000-4000-8000-000000000001').slice(0, 8)))).toBe(true)
  expect(logs.join('\n')).not.toContain(apiKey)
  expect(logs.join('\n')).not.toContain('f0e1d2c3-0000-4000-8000-000000000001')
})

test('DELETE /auth/pair tombstones the key; GET /auth/pair and /mcp then explain why', async () => {
  setSystemTime(new Date('2026-12-01T08:00:00Z'))
  const auth = new AuthStore(); auth.reloadPairings()
  const { apiKey } = await approve(auth, app('Agent X'))
  const server = startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test' } as any, '127.0.0.1')
  try {
    const base = `http://127.0.0.1:${server.port}`
    const h = { Authorization: `Bearer ${apiKey}` }
    expect((await (await fetch(`${base}/auth/pair`, { method: 'DELETE', headers: h })).json()).revoked).toBe(true)
    const get = await fetch(`${base}/auth/pair`, { headers: h })
    expect(get.status).toBe(401)
    expect((await get.json()).message).toBe("This key for 'Agent X' was revoked on 2026-12-01 08:00 UTC (the app unpaired itself)")
    const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    expect(mcp.status).toBe(401)
    expect((await mcp.json()).error).toContain("This key for 'Agent X' was revoked")
  } finally { server.stop(true) }
})

// ── g) approval is bound to the request on screen ─────────────────────
test('Connect approves only the request the prompt showed; another one pending is not approved', async () => {
  const auth = new AuthStore(); auth.reloadPairings()
  let prompt: any
  const server = startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test', onPairRequest: (i: any) => { prompt = i }, onPairDismissed: () => {} } as any, '127.0.0.1')
  try {
    const ac = new AbortController()
    const first = fetch(`http://127.0.0.1:${server.port}/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Shown app' }), signal: ac.signal }).catch(() => null)
    while (!prompt) await Bun.sleep(5)
    const shown = prompt.requestId
    expect(typeof shown).toBe('string')
    // The shown request is withdrawn and another app's request takes its place before the click lands.
    ac.abort(); await first
    while (auth.getPendingPair()) await Bun.sleep(5)
    const other = auth.requestPair(app('Unseen app'))
    other.catch(() => {})
    expect(auth.approvePairing(shown)).toBeNull()
    auth.rejectPairing(shown)
    expect(auth.getPendingPair()?.name).toBe('Unseen app')
    expect(rows().length).toBe(0)
    expect(auth.approvePairing(auth.pendingRequestId()!)).toBeTruthy()
  } finally { server.stop(true) }
})

// ── h) a web page cannot flood the log with rejected keys ──────────────
test('random bearers sent to GET /auth/pair write a bounded number of log lines', async () => {
  const auth = new AuthStore(); auth.reloadPairings()
  const server = startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test' } as any, '127.0.0.1')
  try {
    for (let i = 0; i < 50; i++) {
      const r = await fetch(`http://127.0.0.1:${server.port}/auth/pair`, { headers: { Authorization: `Bearer ${crypto.randomUUID()}`, Origin: 'https://evil.example' } })
      expect(r.status).toBe(401)
    }
    expect(logs.filter(l => l.startsWith('[auth] rejected')).length).toBeLessThanOrEqual(1)
  } finally { server.stop(true) }
})

function engine() {
  const e: any = Object.assign(new EventEmitter(), { wallet: {}, isEmulator: false, isPassphraseWallet: false, isSyncing: false,
    getDeviceState: () => ({ state: 'ready', deviceId: 'pairing-durability', firmwareVersion: '7.17.0', capabilities: [] }) })
  Object.defineProperty(e, 'isLocked', { get: () => false })
  return e
}
