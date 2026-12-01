/**
 * MCP OAuth 2.1 sign-in (MCP authorization spec 2025-11-25), so an MCP client
 * such as Claude Code needs only the URL. It finds this server from the /mcp 401
 * (RFC 9728 → RFC 8414), registers itself (RFC 7591, public clients only), and
 * the user approves the sign-in with the same Desktop pairing prompt that
 * POST /auth/pair raises.
 *
 * The access token IS a normal pairing key: it never expires, every existing
 * auth check applies, and Settings → Paired Apps removes it. A client has one
 * rotating refresh token, stored as a sha256 only; it survives restarts and dies
 * with its pairing (AuthStore.revoke). Signing in again with the same client_id
 * reuses that client's pairing instead of adding another.
 *
 * Plain http on loopback; the DNS-rebinding Host guard in rest-api.ts runs
 * first. Never log a token, code or verifier.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { keyTag, OAUTH_CLIENT_PREFIX, type AuthStore, type PairingInfo } from './auth'
import type { PairingRequestInfo } from '../shared/types'
import { getOAuthClient, storeOAuthClient, getOAuthRefreshToken, storeOAuthRefreshToken, deleteOAuthRefreshToken } from './db'

export const MCP_SCOPE = 'mcp'
const CODE_TTL_MS = 60_000
/** A sign-in page that stops polling (tab closed) withdraws its Desktop prompt.
 *  Generous, because browsers throttle timers in background tabs. */
const POLL_GRACE_MS = 90_000
/** Sign-in pages nobody finished are forgotten after this (the prompt itself times out at 10 min). */
const FLOW_TTL_MS = 15 * 60_000
const REGISTRATIONS_PER_MINUTE = 10
/** Desktop prompts one client may raise a minute, as POST /auth/pair allows per origin. */
const PROMPTS_PER_MINUTE = 3
/** Unanswered sign-ins one client may have open (each holds a waiter on the prompt). */
const OPEN_FLOWS_PER_CLIENT = 3
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export const oauthIssuer = (port: number) => `http://localhost:${port}`
export const mcpResource = (port: number) => `${oauthIssuer(port)}/mcp`
export const mcpWwwAuthenticate = (port: number) => `Bearer resource_metadata="${oauthIssuer(port)}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPE}"`

export interface OAuthCallbacks {
  onPairRequest?: (info: PairingRequestInfo) => void
  onPairDismissed?: () => void
}

interface Flow {
  clientId: string
  clientName: string
  redirectUri: string
  state: string | null
  challenge: string
  createdOn: number
  result?: { approved: true } | { approved: false; reason: string }
  abort: AbortController
  watchdog?: Timer
}

const random = () => randomBytes(32).toString('base64url')
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const portOf = (u: URL) => u.port || '80'
const repeated = (p: URLSearchParams) => [...new Set(p.keys())].some(k => p.getAll(k).length > 1)

/** An http URL on a loopback name (RFC 8252 §7.3), with no credentials or fragment. */
function loopbackUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2048 || raw.includes('#')) return null
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' && LOOPBACK_NAMES.has(u.hostname) && !u.username && !u.password ? u : null
  } catch { return null }
}

/** Registered and requested redirects match ignoring the port (RFC 8252 §7.3) and
 *  which loopback name is used (clients have switched between localhost and 127.0.0.1). */
const sameRedirect = (registered: string, requested: URL) => {
  const r = new URL(registered)
  return r.pathname === requested.pathname && r.search === requested.search
}

/** A browser request from a web page. Local tools send no Origin; a loopback dev tool
 *  is fine, except Desktop's own origin, which serves proxied web content (/wc). */
function fromWebPage(req: Request, port: number): boolean {
  const origin = req.headers.get('origin')
  if (origin === null) return false
  const u = loopbackUrl(origin)
  return !u || portOf(u) === String(port)
}

function cleanName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 64).trim() : ''
  return s || 'MCP client'
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const a = new TextEncoder().encode(createHash('sha256').update(verifier).digest('base64url'))
  const b = new TextEncoder().encode(challenge)
  return a.length === b.length && timingSafeEqual(a, b)
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache' },
})

function oauthError(error: string, description: string, status = 400): Response {
  console.log(`[oauth] ${error}: ${description}`)
  return json({ error, error_description: description }, status)
}

function page(status: number, title: string, body: string, script = ''): Response {
  const nonce = random()
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#e8e8ea;font:16px/1.5 -apple-system,system-ui,sans-serif}main{max-width:32rem;padding:2rem}h1{font-size:1.35rem;margin:0 0 .75rem}p{color:#b4b4ba;margin:.5rem 0}b{color:#fff}</style>
</head><body>${body}${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  })
}

const errorPage = (status: number, message: string) =>
  page(status, 'KeepKey Desktop sign-in', `<main><h1>KeepKey Desktop sign-in</h1><p>${escapeHtml(message)}</p></main>`)

export function createOAuth(auth: AuthStore, callbacks?: OAuthCallbacks) {
  const flows = new Map<string, Flow>()
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; expires: number }>()
  let registrations: number[] = []
  const prompts = new Map<string, number[]>()

  function redirectTo(to: { redirectUri: string; state: string | null }, params: Record<string, string>, port: number): Response {
    const u = new URL(to.redirectUri)
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    if (to.state !== null) u.searchParams.set('state', to.state)
    u.searchParams.set('iss', oauthIssuer(port))
    return new Response(null, { status: 302, headers: { Location: u.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
  }

  function armWatchdog(flow: Flow) {
    clearTimeout(flow.watchdog)
    if (!flow.result) flow.watchdog = setTimeout(() => flow.abort.abort(), POLL_GRACE_MS)
  }

  function prune(now: number) {
    for (const [id, flow] of flows) if (now - flow.createdOn > FLOW_TTL_MS) { flow.abort.abort(); clearTimeout(flow.watchdog); flows.delete(id) }
    for (const [code, entry] of codes) if (entry.expires < now) codes.delete(code)
    for (const [id, times] of prompts) if (times.every(t => now - t >= 60_000)) prompts.delete(id)
  }

  async function register(req: Request, port: number): Promise<Response> {
    if (fromWebPage(req, port)) return oauthError('invalid_request', 'Registration is not available to web pages', 403)
    const now = Date.now()
    registrations = registrations.filter(t => now - t < 60_000)
    if (registrations.length >= REGISTRATIONS_PER_MINUTE) return oauthError('invalid_request', 'Too many registrations, try again in a minute', 429)
    const body = await req.json().catch(() => null) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) return oauthError('invalid_client_metadata', 'Expected a JSON object')
    const uris = body.redirect_uris
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(u => loopbackUrl(u))) {
      return oauthError('invalid_redirect_uri', 'redirect_uris must be http://localhost, 127.0.0.1 or [::1] URLs')
    }
    const subset = (v: unknown, allowed: string[]) => v === undefined || (Array.isArray(v) && v.every(x => allowed.includes(x)))
    if ((body.token_endpoint_auth_method ?? 'none') !== 'none') return oauthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported')
    if (!subset(body.grant_types, ['authorization_code', 'refresh_token']) || !subset(body.response_types, ['code'])) {
      return oauthError('invalid_client_metadata', 'Only the authorization_code and refresh_token grants are supported')
    }
    const clientId = random()
    const clientName = cleanName(body.client_name)
    storeOAuthClient(clientId, clientName, uris as string[], now)
    registrations.push(now)
    console.log(`[oauth] registered '${clientName}' (client ${clientId.slice(0, 8)})`)
    return json({
      client_id: clientId, client_id_issued_at: Math.floor(now / 1000), client_name: clientName, redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }, 201)
  }

  function authorize(req: Request, url: URL, port: number): Response {
    const p = url.searchParams
    // An app opening the browser, or a pasted link, is `none`; anything else means a web
    // page (an <img>, a link, a script) sent the browser here, so no Desktop prompt.
    const site = req.headers.get('sec-fetch-site')
    if (site !== null && site !== 'none') return errorPage(403, 'This sign-in link was opened from a web page. Start the sign-in again from your app.')
    // Until the redirect is proven, errors are shown here and never sent anywhere.
    if (repeated(p)) return errorPage(400, 'This sign-in link repeats a parameter. Start the sign-in again from your app.')
    const client = getOAuthClient(p.get('client_id') || '')
    // The app holds a registration from another KeepKey Desktop build (dev vs installed) or from
    // before a reset; signing in again repeats it, so name the step that drops it.
    if (!client) return errorPage(400, "This KeepKey Desktop doesn't know this app's sign-in (it may come from another KeepKey Desktop build, or from before a reset). In Claude Code, run /mcp, choose keepkey, then Clear authentication, and sign in again. In other apps, remove the KeepKey server and add it again.")
    const requested = loopbackUrl(p.get('redirect_uri'))
    if (!requested || portOf(requested) === String(port) || !client.redirectUris.some(r => sameRedirect(r, requested))) {
      return errorPage(400, "The app's return address doesn't match the one it registered. Start the sign-in again from your app.")
    }
    const back = { redirectUri: p.get('redirect_uri')!, state: p.get('state') }
    const fail = (error: string, description: string) => { console.log(`[oauth] ${error}: ${description}`); return redirectTo(back, { error, error_description: description }, port) }
    if (p.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported')
    const challenge = p.get('code_challenge') || ''
    if (p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required')
    const resource = p.get('resource')
    if (resource !== null && resource !== mcpResource(port)) return fail('invalid_target', `resource must be ${mcpResource(port)}`)

    const now = Date.now()
    prune(now)
    const recent = (prompts.get(client.clientId) || []).filter(t => now - t < 60_000)
    let open = 0
    for (const flow of flows.values()) if (flow.clientId === client.clientId && !flow.result) open++
    if (recent.length >= PROMPTS_PER_MINUTE || open >= OPEN_FLOWS_PER_CLIENT) {
      return fail('temporarily_unavailable', 'Too many sign-in attempts; finish or close the open ones, then try again in a minute')
    }
    const info: PairingInfo = { name: client.clientName, url: '', imageUrl: '', clientId: OAUTH_CLIENT_PREFIX + client.clientId, origin: '' }
    const abort = new AbortController()
    let pending: ReturnType<AuthStore['requestPair']>
    try {
      pending = auth.requestPair(info, abort.signal)
    } catch (err: any) {
      return fail(err?.status === 429 ? 'temporarily_unavailable' : 'server_error', err?.message || 'Sign-in failed')
    }
    prompts.set(client.clientId, [...recent, now])
    const id = random()
    const flow: Flow = { ...back, clientId: client.clientId, clientName: client.clientName, challenge, createdOn: now, abort }
    flows.set(id, flow)
    armWatchdog(flow)
    callbacks?.onPairRequest?.({ name: info.name, url: '', imageUrl: '', origin: '', atCapacity: auth.wouldExceedCap(info), oauth: true, requestId: auth.pendingRequestId()! })
    console.log(`[oauth] sign-in for '${client.clientName}' is waiting for approval`)
    pending.then(
      () => { flow.result = { approved: true }; console.log(`[oauth] sign-in for '${client.clientName}' approved`) },
      (err: any) => { flow.result = { approved: false, reason: err?.message || 'Declined in KeepKey Desktop' }; console.log(`[oauth] sign-in for '${client.clientName}' not approved: ${flow.result.reason}`) },
    ).finally(() => {
      clearTimeout(flow.watchdog)
      if (!auth.getPendingPair()) callbacks?.onPairDismissed?.()
    })

    const name = escapeHtml(client.clientName)
    return page(200, 'Approve in KeepKey Desktop', `<main data-flow="${id}">
<h1>Approve <b>${name}</b> in KeepKey Desktop</h1>
<p id="msg">Switch to KeepKey Desktop and choose <b>Connect app</b> to sign ${name} in. This page continues by itself.</p>
<noscript><p>This page needs JavaScript to continue.</p></noscript>
</main>`, `const id=${JSON.stringify(id)};
async function poll(){try{const r=await fetch('/oauth/authorize/status?id='+id,{cache:'no-store'});const s=(await r.json()).status;if(s!=='pending'){document.getElementById('msg').textContent='Returning to the app…';location.replace('/oauth/authorize/complete?id='+id);return}}catch(e){}setTimeout(poll,1000)}
poll()`)
  }

  function status(url: URL): Response {
    const flow = flows.get(url.searchParams.get('id') || '')
    if (!flow) return json({ status: 'gone' })
    armWatchdog(flow)
    return json({ status: flow.result ? 'done' : 'pending' })
  }

  /** The only place a code appears: the Location of this redirect, minted on the way out. */
  function complete(url: URL, port: number): Response {
    const id = url.searchParams.get('id') || ''
    const flow = flows.get(id)
    if (!flow) return errorPage(400, 'This sign-in has expired. Start it again from your app.')
    if (!flow.result) return errorPage(409, 'Still waiting for approval in KeepKey Desktop.')
    flows.delete(id)
    if (!flow.result.approved) return redirectTo(flow, { error: 'access_denied', error_description: flow.result.reason }, port)
    const code = random()
    codes.set(code, { clientId: flow.clientId, redirectUri: flow.redirectUri, challenge: flow.challenge, expires: Date.now() + CODE_TTL_MS })
    return redirectTo(flow, { code }, port)
  }

  function issue(client: { clientId: string; clientName: string }, apiKey: string, what: string): Response {
    const refreshToken = random()
    storeOAuthRefreshToken(client.clientId, sha256(refreshToken), Date.now())
    console.log(`[oauth] ${what} '${client.clientName}' ${keyTag(apiKey)}`)
    return json({ access_token: apiKey, token_type: 'Bearer', refresh_token: refreshToken, scope: MCP_SCOPE })
  }

  async function token(req: Request, port: number): Promise<Response> {
    if (fromWebPage(req, port)) return oauthError('invalid_request', 'The token endpoint is not available to web pages', 403)
    if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/x-www-form-urlencoded')) {
      return oauthError('invalid_request', 'Send the token request as application/x-www-form-urlencoded')
    }
    const p = new URLSearchParams(await req.text())
    if (repeated(p)) return oauthError('invalid_request', 'A parameter is repeated')
    const resource = p.get('resource')
    if (resource !== null && resource !== mcpResource(port)) return oauthError('invalid_target', `resource must be ${mcpResource(port)}`)
    const clientId = p.get('client_id') || ''
    const grant = p.get('grant_type')

    if (grant === 'authorization_code') {
      const client = getOAuthClient(clientId)
      if (!client) return oauthError('invalid_client', 'Unknown client_id; register again', 401)
      const code = p.get('code') || ''
      const entry = codes.get(code)
      codes.delete(code) // single use, whatever happens next
      if (!entry || entry.expires < Date.now() || entry.clientId !== clientId || entry.redirectUri !== p.get('redirect_uri')) {
        return oauthError('invalid_grant', 'The authorization code is invalid, expired, already used, or was issued for another client or redirect_uri')
      }
      if (!pkceMatches(p.get('code_verifier') || '', entry.challenge)) return oauthError('invalid_grant', 'code_verifier does not match the code_challenge')
      const apiKey = auth.keyForClient(OAUTH_CLIENT_PREFIX + clientId)
      if (!apiKey) return oauthError('invalid_grant', 'The pairing for this sign-in was removed in KeepKey Desktop; sign in again')
      return issue(client, apiKey, 'signed in')
    }

    if (grant === 'refresh_token') {
      // An unknown client must hear invalid_client: on invalid_grant the MCP SDK re-authorizes
      // with the same stale client_id, which can never succeed; on invalid_client it registers again.
      const client = getOAuthClient(clientId)
      if (!client) return oauthError('invalid_client', 'Unknown client_id (another KeepKey Desktop build, or before a reset); register again', 401)
      const presented = p.get('refresh_token') || ''
      const row = presented ? getOAuthRefreshToken(sha256(presented)) : null
      if (!row || row.clientId !== clientId) {
        return oauthError('invalid_grant', "This refresh token isn't valid here (removed, or replaced by a newer sign-in); sign in again")
      }
      const apiKey = auth.keyForClient(OAUTH_CLIENT_PREFIX + clientId)
      if (!apiKey) {
        deleteOAuthRefreshToken(clientId)
        return oauthError('invalid_grant', 'The pairing for this sign-in was removed in KeepKey Desktop; sign in again')
      }
      return issue(client, apiKey, 'refreshed')
    }

    return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token')
  }

  /** Answers the OAuth and well-known routes; null for any other path. */
  async function handle(req: Request, url: URL, port: number): Promise<Response | null> {
    const { pathname: path } = url
    const method = req.method
    const issuer = oauthIssuer(port)
    if (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource') {
      if (method !== 'GET') return json({ error: 'GET only' }, 405)
      return json({ resource: mcpResource(port), authorization_servers: [issuer], scopes_supported: [MCP_SCOPE], bearer_methods_supported: ['header'] })
    }
    if (path === '/.well-known/oauth-authorization-server') {
      if (method !== 'GET') return json({ error: 'GET only' }, 405)
      return json({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/oauth/token`,
        registration_endpoint: `${issuer}/oauth/register`,
        scopes_supported: [MCP_SCOPE],
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
      })
    }
    if (!path.startsWith('/oauth/')) return null
    if (method === 'OPTIONS') return new Response(null, { status: 204 }) // deliberately no CORS grant
    if (path === '/oauth/register' && method === 'POST') return register(req, port)
    if (path === '/oauth/token' && method === 'POST') return token(req, port)
    if (path === '/oauth/authorize' && method === 'GET') return authorize(req, url, port)
    if (path === '/oauth/authorize/status' && method === 'GET') return status(url)
    if (path === '/oauth/authorize/complete' && method === 'GET') return complete(url, port)
    return json({ error: 'Not found' }, 404)
  }

  return { handle }
}
