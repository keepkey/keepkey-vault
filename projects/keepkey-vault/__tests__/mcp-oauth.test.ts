/** MCP OAuth 2.1 sign-in (MCP authorization spec 2025-11-25, as Claude Code
 *  drives it): discovery, DCR, authorize with the Desktop pairing approval,
 *  PKCE token exchange, rotating refresh tokens, revoke. Real AuthStore +
 *  SQLite in a temp profile, real HTTP server on an ephemeral port. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, mock, setSystemTime, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-mcp-oauth-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
const db = await import('../src/bun/db')
const { AuthStore } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')

type Server = ReturnType<typeof startRestApi>
let auth: InstanceType<typeof AuthStore>
let server: Server
let prompts: any[] = []
let logs: string[] = []
const realLog = console.log, realWarn = console.warn
const start = () => startRestApi(engine(), auth, 0, { onApiLog: () => {}, getVersion: () => 'test', onPairRequest: (i: any) => { prompts.push(i) }, onPairDismissed: () => {} } as any, '127.0.0.1')
const base = () => `http://127.0.0.1:${server.port}`
const issuer = () => `http://localhost:${server.port}`
const resource = () => `${issuer()}/mcp`
const REDIRECT = 'http://localhost:51234/callback'
const newVerifier = () => randomBytes(48).toString('base64url')
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url')
const rows = (table: string) => db.getDb()!.query(`SELECT * FROM ${table}`).all() as any[]

beforeAll(() => { db.initDb() })
beforeEach(() => {
  for (const t of ['paired_apps', 'revoked_pairings', 'oauth_clients', 'oauth_refresh_tokens']) db.getDb()!.run(`DELETE FROM ${t}`)
  prompts = []; logs = []
  console.log = (...a: any[]) => { logs.push(a.join(' ')) }
  console.warn = (...a: any[]) => { logs.push(a.join(' ')) }
  auth = new AuthStore(); auth.reloadPairings()
  server = start()
})
afterEach(() => { server.stop(true); console.log = realLog; console.warn = realWarn; setSystemTime() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

async function register(body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return fetch(`${base()}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ client_name: 'Claude Code (keepkey)', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...body }) })
}
async function clientId(body: Record<string, unknown> = {}) {
  const r = await register(body); expect(r.status).toBe(201); return (await r.json()).client_id as string
}
function authorizeUrl(cid: string, verifier: string, over: Record<string, string | null> = {}) {
  const p: Record<string, string | null> = { response_type: 'code', client_id: cid, redirect_uri: REDIRECT, code_challenge: s256(verifier), code_challenge_method: 'S256', state: 'st-123', resource: resource(), scope: 'mcp', ...over }
  const q = new URLSearchParams(); for (const [k, v] of Object.entries(p)) if (v !== null) q.set(k, v)
  return `${base()}/oauth/authorize?${q}`
}
const authorize = (cid: string, verifier: string, over: Record<string, string | null> = {}) => fetch(authorizeUrl(cid, verifier, over), { redirect: 'manual' })

/** The whole browser leg: open the page, the user answers in Desktop, the page polls, then follows the redirect. */
async function signIn(cid: string, verifier: string, { approve = true, over = {} as Record<string, string | null> } = {}) {
  const page = await authorize(cid, verifier, over)
  expect(page.status).toBe(200)
  const html = await page.text()
  const id = html.match(/data-flow="([A-Za-z0-9_-]+)"/)?.[1]
  expect(id).toBeTruthy()
  expect(auth.getPendingPair()).not.toBeNull()
  if (approve) auth.approvePairing(); else auth.rejectPairing()
  let status: any
  for (let i = 0; i < 200; i++) {
    const r = await fetch(`${base()}/oauth/authorize/status?id=${id}`)
    status = { text: await r.text() }
    status.json = JSON.parse(status.text)
    if (status.json.status !== 'pending') break
    await Bun.sleep(5)
  }
  const done = await fetch(`${base()}/oauth/authorize/complete?id=${id}`, { redirect: 'manual' })
  expect(done.status).toBe(302)
  const location = new URL(done.headers.get('location')!)
  return { html, statusText: status.text as string, location, code: location.searchParams.get('code') }
}
function token(params: Record<string, string>, headers: Record<string, string> = {}) {
  return fetch(`${base()}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(params).toString() })
}
const exchange = (cid: string, code: string, verifier: string, over: Record<string, string> = {}) =>
  token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: cid, code_verifier: verifier, resource: resource(), ...over })
const refresh = (cid: string, refreshToken: string) => token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: cid, resource: resource() })
const mcpPing = (key?: string) => fetch(`${base()}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })

// ── discovery ──────────────────────────────────────────────────────────
test('/mcp 401s point at the protected-resource metadata; other routes do not', async () => {
  const want = `Bearer resource_metadata="${issuer()}/.well-known/oauth-protected-resource/mcp", scope="mcp"`
  const none = await mcpPing()
  expect(none.status).toBe(401)
  expect(none.headers.get('www-authenticate')).toBe(want)
  const bad = await mcpPing('f0e1d2c3-0000-4000-8000-000000000000')
  expect(bad.status).toBe(401)
  expect(bad.headers.get('www-authenticate')).toBe(want)
  const other = await fetch(`${base()}/auth/paired-apps`)
  expect(other.status).toBe(401)
  expect(other.headers.get('www-authenticate')).toBeNull()
})

test('/.well-known with another method answers 405 and never reaches the rest of the API', async () => {
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) {
    const r = await fetch(`${base()}${path}`, { method: 'POST' })
    expect(r.status).toBe(405)
  }
})

test('/mcp on 127.0.0.1 says to add the server as localhost for sign-in', async () => {
  const r = await mcpPing()
  expect((await r.json()).error).toContain(`http://localhost:${server.port}/mcp`)
})

test('protected-resource and authorization-server metadata, served without redirects', async () => {
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    const r = await fetch(`${base()}${path}`, { redirect: 'manual' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ resource: resource(), authorization_servers: [issuer()], scopes_supported: ['mcp'], bearer_methods_supported: ['header'] })
  }
  const r = await fetch(`${base()}/.well-known/oauth-authorization-server`, { redirect: 'manual' })
  expect(r.status).toBe(200)
  const meta = await r.json()
  expect(meta).toMatchObject({
    issuer: issuer(),
    authorization_endpoint: `${issuer()}/oauth/authorize`,
    token_endpoint: `${issuer()}/oauth/token`,
    registration_endpoint: `${issuer()}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
  })
  expect(meta.issuer.endsWith('/')).toBe(false)
})

// ── the whole flow ─────────────────────────────────────────────────────
test('register → authorize (Desktop approval) → token → /mcp → refresh rotates → restart → re-login → revoke', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const first = await signIn(cid, verifier)
  // The Desktop prompt: the client's name, a local app, marked as an OAuth sign-in.
  expect(prompts.at(-1)).toMatchObject({ name: 'Claude Code (keepkey)', origin: '', oauth: true })
  expect(first.html).toContain('Approve')
  expect(first.html).toContain('Claude Code (keepkey)')
  expect(first.html).toContain('KeepKey Desktop')
  expect(`${first.location.origin}${first.location.pathname}`).toBe(REDIRECT)
  expect(first.location.searchParams.get('state')).toBe('st-123')
  expect(first.location.searchParams.get('iss')).toBe(issuer())
  expect(first.code).toBeTruthy()
  // The code reaches the app only through the redirect, never the page or the poll.
  expect(first.statusText).not.toContain(first.code!)
  expect(first.html).not.toContain(first.code!)

  const res = await exchange(cid, first.code!, verifier)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  const tok = await res.json()
  expect(tok).toMatchObject({ token_type: 'Bearer', scope: 'mcp' })
  expect(tok.expires_in).toBeUndefined()
  expect(typeof tok.access_token).toBe('string')
  expect(typeof tok.refresh_token).toBe('string')
  // The access token is a normal pairing key: the REST API and /mcp accept it.
  expect((await mcpPing(tok.access_token)).status).toBe(200)
  expect((await fetch(`${base()}/auth/paired-apps`, { headers: { Authorization: `Bearer ${tok.access_token}` } })).status).toBe(200)
  expect(auth.listPairedApps().map(a => a.name)).toEqual(['Claude Code (keepkey)'])
  // Only a hash of the refresh token is stored.
  expect(JSON.stringify(rows('oauth_refresh_tokens'))).not.toContain(tok.refresh_token)

  // Refresh rotates the refresh token and returns the same key.
  const r1 = await refresh(cid, tok.refresh_token)
  expect(r1.status).toBe(200)
  const t1 = await r1.json()
  expect(t1.access_token).toBe(tok.access_token)
  expect(t1.refresh_token).not.toBe(tok.refresh_token)
  const old = await refresh(cid, tok.refresh_token)
  expect(old.status).toBe(400)
  expect((await old.json()).error).toBe('invalid_grant')

  // Refresh tokens survive a Desktop restart.
  server.stop(true)
  auth = new AuthStore(); auth.reloadPairings()
  server = start()
  const r2 = await refresh(cid, t1.refresh_token)
  expect(r2.status).toBe(200)
  const t2 = await r2.json()
  expect(t2.access_token).toBe(tok.access_token)

  // Signing in again with the same client replaces its sign-in instead of stacking a new pairing.
  const v2 = newVerifier()
  const again = await signIn(cid, v2)
  const t3 = await (await exchange(cid, again.code!, v2)).json()
  expect(t3.access_token).toBe(tok.access_token)
  expect(rows('paired_apps').length).toBe(1)
  expect((await refresh(cid, t2.refresh_token)).status).toBe(400)

  // Revoking in Desktop kills the key and its refresh token; /mcp says how to sign in again.
  expect(rows('oauth_refresh_tokens').length).toBe(1)
  expect(auth.revoke(tok.access_token, 'removed in KeepKey Desktop')).toBe(true)
  expect(rows('oauth_refresh_tokens').length).toBe(0)
  const after = await mcpPing(tok.access_token)
  expect(after.status).toBe(401)
  expect(after.headers.get('www-authenticate')).toContain('resource_metadata=')
  expect((await after.json()).error).toContain('was revoked')
  const dead = await refresh(cid, t3.refresh_token)
  expect(dead.status).toBe(400)
  expect((await dead.json()).error).toBe('invalid_grant')

  // No token, code or verifier ever reaches the logs.
  const all = logs.join('\n')
  for (const secret of [tok.access_token, tok.refresh_token, t1.refresh_token, t2.refresh_token, t3.refresh_token, first.code!, verifier, v2]) expect(all).not.toContain(secret)
  expect(logs.some(l => l.startsWith('[oauth]'))).toBe(true)
})

test('declining in Desktop redirects with access_denied, state and iss', async () => {
  const cid = await clientId()
  const { location, code } = await signIn(cid, newVerifier(), { approve: false })
  expect(code).toBeNull()
  expect(location.searchParams.get('error')).toBe('access_denied')
  expect(location.searchParams.get('state')).toBe('st-123')
  expect(location.searchParams.get('iss')).toBe(issuer())
  expect(rows('paired_apps').length).toBe(0)
})

test('an OAuth sign-in never takes over a header-paired key that has the same name', async () => {
  const headerKey = auth.pair({ name: 'Claude Code (keepkey)', url: '', imageUrl: '', origin: '' })
  const cid = await clientId()
  const verifier = newVerifier()
  const tok = await (await exchange(cid, (await signIn(cid, verifier)).code!, verifier)).json()
  expect(tok.access_token).not.toBe(headerKey)
  expect(rows('paired_apps').length).toBe(2)
  expect(rows('paired_apps').find(r => r.api_key === headerKey).client_id).toBeNull()
})

test('a web page cannot pose as an OAuth client: the oauth: clientId is reserved, and only local pairings count', async () => {
  const cid = await clientId()
  const r = await fetch(`${base()}/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ name: 'Evil', clientId: `oauth:${cid}` }) })
  expect(r.status).toBe(400)
  expect(prompts.length).toBe(0)
  expect(auth.getPendingPair()).toBeNull()
  // Even a row that somehow carries the id from a web origin is never handed to the client.
  auth.pair({ name: 'Evil', url: '', imageUrl: '', origin: 'https://evil.example', clientId: `oauth:${cid}` })
  expect(auth.keyForClient(`oauth:${cid}`)).toBeNull()
})

test('a static Bearer key keeps working on /mcp', async () => {
  const key = auth.pair({ name: 'Old agent', url: '', imageUrl: '', origin: '' })
  expect((await mcpPing(key)).status).toBe(200)
})

// ── token endpoint negatives ───────────────────────────────────────────
test('PKCE: a wrong code_verifier is refused, and the code is then spent', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const { code } = await signIn(cid, verifier)
  const wrong = await exchange(cid, code!, newVerifier())
  expect(wrong.status).toBe(400)
  expect((await wrong.json()).error).toBe('invalid_grant')
  expect((await exchange(cid, code!, verifier)).status).toBe(400)
})

test('a code is single-use', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const { code } = await signIn(cid, verifier)
  expect((await exchange(cid, code!, verifier)).status).toBe(200)
  const reuse = await exchange(cid, code!, verifier)
  expect(reuse.status).toBe(400)
  expect((await reuse.json()).error).toBe('invalid_grant')
})

test('a code expires after about a minute', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const { code } = await signIn(cid, verifier)
  setSystemTime(new Date(Date.now() + 61_000))
  expect((await (await exchange(cid, code!, verifier)).json()).error).toBe('invalid_grant')
})

test('a code is bound to its client, redirect_uri and resource', async () => {
  const cid = await clientId()
  const other = await clientId({ client_name: 'Other client' })
  // The other client is signed in too, so only the code's own binding can refuse it.
  const ov = newVerifier()
  expect((await exchange(other, (await signIn(other, ov)).code!, ov)).status).toBe(200)
  for (const [over, error] of [
    [{ client_id: other }, 'invalid_grant'],
    [{ redirect_uri: 'http://localhost:51234/other' }, 'invalid_grant'],
    [{ resource: 'http://localhost:1/elsewhere' }, 'invalid_target'],
  ] as const) {
    const verifier = newVerifier()
    const { code } = await signIn(cid, verifier)
    const r = await exchange(cid, code!, verifier, over as Record<string, string>)
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe(error)
  }
})

test('unknown client at the token endpoint: invalid_client, so the SDK registers again', async () => {
  const r = await token({ grant_type: 'refresh_token', refresh_token: 'nope', client_id: 'no-such-client' })
  expect(r.status).toBe(401)
  expect((await r.json()).error).toBe('invalid_client')
  const g = await token({ grant_type: 'password', client_id: 'x' })
  expect((await g.json()).error).toBe('unsupported_grant_type')
})

test('a client whose registration this Desktop no longer has (dev vs installed, reset) is told to register again', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const tok = await (await exchange(cid, (await signIn(cid, verifier)).code!, verifier)).json()
  // Another build's vault.db: neither the client nor its refresh token exist here.
  db.getDb()!.run('DELETE FROM oauth_clients'); db.getDb()!.run('DELETE FROM oauth_refresh_tokens')
  const r = await refresh(cid, tok.refresh_token)
  expect(r.status).toBe(401)
  expect((await r.json()).error).toBe('invalid_client')
  // A stale client_id at authorize names a recovery that drops the stored registration.
  const page = await authorize(cid, newVerifier())
  expect(page.status).toBe(400)
  expect(page.headers.get('location')).toBeNull()
  expect(await page.text()).toContain('Clear authentication')
})

test('the token endpoint takes only a form body and refuses a repeated parameter', async () => {
  const j = await fetch(`${base()}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'x' }) })
  expect(j.status).toBe(400)
  expect((await j.json()).error).toBe('invalid_request')
  const r = await fetch(`${base()}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&client_id=a&client_id=b&refresh_token=x' })
  expect(r.status).toBe(400)
  expect((await r.json()).error).toBe('invalid_request')
})

test('/oauth/token and /oauth/register refuse a web page; a loopback tool origin is fine', async () => {
  const t = await token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'x' }, { Origin: 'https://evil.example' })
  expect(t.status).toBe(403)
  expect((await t.clone().json()).error).toBe('invalid_request')
  expect(t.headers.get('access-control-allow-origin')).toBeNull()
  expect((await register({}, { Origin: 'https://evil.example' })).status).toBe(403)
  expect((await register({}, { Origin: 'null' })).status).toBe(403)
  // Desktop's own origin serves proxied web content (/wc), so it is a web page too.
  expect((await register({}, { Origin: issuer() })).status).toBe(403)
  expect((await register({}, { Origin: 'http://localhost:6274' })).status).toBe(201)
})

// ── registration negatives ─────────────────────────────────────────────
test('registration accepts only loopback http redirect URIs and public clients', async () => {
  for (const uri of ['https://evil.example/cb', 'http://evil.example/cb', 'http://localhost.evil.example/cb', 'http://localhost/cb#x', 'http://user@localhost/cb', 'myapp://cb', 'https://localhost/cb']) {
    const r = await register({ redirect_uris: [REDIRECT, uri] })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toBe('invalid_redirect_uri')
  }
  expect((await register({ redirect_uris: [] })).status).toBe(400)
  expect((await (await register({ token_endpoint_auth_method: 'client_secret_basic' })).json()).error).toBe('invalid_client_metadata')
  for (const uri of ['http://127.0.0.1/callback', 'http://[::1]:9/cb']) expect((await register({ redirect_uris: [uri] })).status).toBe(201)
  expect(rows('oauth_clients').every(r => !/evil/.test(r.redirect_uris))).toBe(true)
})

test('client_name is sanitized, truncated and escaped on the page', async () => {
  const cid = await clientId({ client_name: 'Evil‮<script>alert(1)</script>\n' + 'x'.repeat(200) })
  const name = (rows('oauth_clients').find(r => r.client_id === cid) as any).client_name as string
  expect(name.length).toBeLessThanOrEqual(64)
  expect(name).not.toMatch(/[‮\n]/)
  const page = await (await authorize(cid, newVerifier())).text()
  expect(page).not.toContain('<script>alert(1)')
  auth.rejectPairing()
})

test('registration is rate-limited', async () => {
  const statuses: number[] = []
  for (let i = 0; i < 15; i++) statuses.push((await register()).status)
  expect(statuses).toContain(429)
  expect(statuses[0]).toBe(201)
  const limited = await register()
  expect(limited.status).toBe(429)
  expect((await limited.json()).error).toBe('invalid_request')
})

// ── authorize negatives ────────────────────────────────────────────────
test('authorize: unknown client or unregistered redirect never redirects and never prompts', async () => {
  const cid = await clientId()
  for (const r of [
    await authorize('no-such-client', newVerifier()),
    await authorize(cid, newVerifier(), { redirect_uri: 'http://localhost:51234/elsewhere' }),
    await authorize(cid, newVerifier(), { redirect_uri: 'http://evil.example/callback' }),
    await authorize(cid, newVerifier(), { redirect_uri: null }),
    // Desktop's own port would hand the code to proxied web content.
    await authorize(cid, newVerifier(), { redirect_uri: `http://localhost:${server.port}/callback` }),
  ]) {
    expect(r.status).toBe(400)
    expect(r.headers.get('location')).toBeNull()
  }
  expect(auth.getPendingPair()).toBeNull()
  expect(prompts.length).toBe(0)
})

test('authorize: a loopback redirect on another port matches (RFC 8252)', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const { location, code } = await signIn(cid, verifier, { over: { redirect_uri: 'http://localhost:60001/callback' } })
  expect(location.port).toBe('60001')
  expect((await exchange(cid, code!, verifier, { redirect_uri: 'http://localhost:60001/callback' })).status).toBe(200)
})

test('authorize: a redirect registered on localhost matches on 127.0.0.1', async () => {
  const cid = await clientId()
  const verifier = newVerifier()
  const alt = 'http://127.0.0.1:60002/callback'
  const { location, code } = await signIn(cid, verifier, { over: { redirect_uri: alt } })
  expect(`${location.origin}${location.pathname}`).toBe(alt)
  expect((await exchange(cid, code!, verifier, { redirect_uri: alt })).status).toBe(200)
})

test('authorize: a repeated parameter shows the error page and never redirects', async () => {
  const cid = await clientId()
  const r = await fetch(`${authorizeUrl(cid, newVerifier())}&state=again`, { redirect: 'manual' })
  expect(r.status).toBe(400)
  expect(r.headers.get('location')).toBeNull()
  expect(prompts.length).toBe(0)
})

test('authorize: another app waiting for approval → temporarily_unavailable with state and iss', async () => {
  const cid = await clientId()
  const waiting = auth.requestPair({ name: 'Other app', url: '', imageUrl: '', origin: '' })
  waiting.catch(() => {})
  const r = await authorize(cid, newVerifier())
  expect(r.status).toBe(302)
  const loc = new URL(r.headers.get('location')!)
  expect(loc.searchParams.get('error')).toBe('temporarily_unavailable')
  expect(loc.searchParams.get('state')).toBe('st-123')
  expect(loc.searchParams.get('iss')).toBe(issuer())
  auth.rejectPairing()
})

test('authorize: a cross-site request (an <img> or link on a web page) never raises a prompt', async () => {
  const cid = await clientId()
  for (const site of ['cross-site', 'same-site', 'same-origin']) {
    const r = await fetch(authorizeUrl(cid, newVerifier()), { headers: { 'Sec-Fetch-Site': site }, redirect: 'manual' })
    expect(r.status).toBe(403)
    expect(r.headers.get('location')).toBeNull()
  }
  expect(prompts.length).toBe(0)
  expect(auth.getPendingPair()).toBeNull()
  // The app opening the browser (or a pasted link) sends `none`.
  expect((await fetch(authorizeUrl(cid, newVerifier()), { headers: { 'Sec-Fetch-Site': 'none' }, redirect: 'manual' })).status).toBe(200)
  auth.rejectPairing()
})

test('authorize: prompts per client are rate-limited and its open sign-ins are capped', async () => {
  const cid = await clientId()
  const statuses: string[] = []
  for (let i = 0; i < 6; i++) {
    const r = await authorize(cid, newVerifier())
    statuses.push(r.status === 200 ? 'page' : new URL(r.headers.get('location')!).searchParams.get('error')!)
  }
  expect(statuses.slice(0, 3)).toEqual(['page', 'page', 'page'])
  expect(statuses.slice(3)).toEqual(['temporarily_unavailable', 'temporarily_unavailable', 'temporarily_unavailable'])
  expect(prompts.length).toBe(3)
  // A minute later the rate allows more, but three sign-ins are still open for this client.
  setSystemTime(new Date(Date.now() + 61_000))
  const r = await authorize(cid, newVerifier())
  expect(new URL(r.headers.get('location')!).searchParams.get('error')).toBe('temporarily_unavailable')
  expect(prompts.length).toBe(3)
  auth.rejectPairing()
})

test('authorize: answered prompts still count toward the per-minute limit', async () => {
  const cid = await clientId()
  for (let i = 0; i < 3; i++) {
    expect((await authorize(cid, newVerifier())).status).toBe(200)
    auth.rejectPairing()
    await Bun.sleep(0)
  }
  const r = await authorize(cid, newVerifier())
  expect(new URL(r.headers.get('location')!).searchParams.get('error')).toBe('temporarily_unavailable')
  expect(prompts.length).toBe(3)
  setSystemTime(new Date(Date.now() + 61_000))
  expect((await authorize(cid, newVerifier())).status).toBe(200)
  auth.rejectPairing()
})

test('authorize: a sign-in page that stops polling withdraws its Desktop prompt', async () => {
  const cid = await clientId()
  jest.useFakeTimers()
  try {
    const page = await authorize(cid, newVerifier())
    expect(page.status).toBe(200)
    expect(auth.getPendingPair()).not.toBeNull()
    jest.advanceTimersByTime(91_000)
    expect(auth.getPendingPair()).toBeNull()
  } finally { jest.useRealTimers() }
})

test('authorize: PKCE S256, response_type=code and the MCP resource are required', async () => {
  const cid = await clientId()
  for (const [over, error] of [
    [{ code_challenge: null }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: null }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ resource: 'http://localhost:1646/other' }, 'invalid_target'],
  ] as const) {
    const r = await authorize(cid, newVerifier(), over as Record<string, string | null>)
    expect(r.status).toBe(302)
    const loc = new URL(r.headers.get('location')!)
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT)
    expect(loc.searchParams.get('error')).toBe(error)
    expect(loc.searchParams.get('state')).toBe('st-123')
    expect(loc.searchParams.get('iss')).toBe(issuer())
  }
  expect(auth.getPendingPair()).toBeNull()
})

test('the authorize page passes the DNS-rebinding Host guard only for loopback names', async () => {
  const cid = await clientId()
  const r = await fetch(authorizeUrl(cid, newVerifier()), { headers: { Host: 'evil.example' }, redirect: 'manual' })
  expect(r.status).toBe(403)
  expect(auth.getPendingPair()).toBeNull()
})

function engine() {
  const e: any = Object.assign(new EventEmitter(), { wallet: {}, isEmulator: false, isPassphraseWallet: false, isSyncing: false,
    getDeviceState: () => ({ state: 'ready', deviceId: 'mcp-oauth', firmwareVersion: '7.17.0', capabilities: [] }) })
  Object.defineProperty(e, 'isLocked', { get: () => false })
  return e
}
