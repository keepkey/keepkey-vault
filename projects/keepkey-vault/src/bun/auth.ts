import { createHash, randomUUID } from 'node:crypto'
import { getStoredPairings, storePairing, removePairing, touchPairing, storeRevokedPairing, getRevokedPairing, deleteOAuthRefreshToken } from './db'
import type { PairedAppInfo } from '../shared/types'

/** HTTP-aware error with status code — caught by rest-api error handler.
 *  `details` is an optional structured payload returned alongside the error
 *  message (e.g. `{ boc, txid }` so a caller can retry broadcast without
 *  re-signing). */
export class HttpError extends Error {
  status: number
  details?: unknown
  constructor(status: number, message: string, details?: unknown) {
    super(message)
    this.status = status
    if (details !== undefined) this.details = details
  }
}

export interface PairingInfo {
  name: string
  url: string
  imageUrl: string
  addedOn?: number
  /** Stable per-install id; preferred over (name,url,imageUrl) for identity. */
  clientId?: string
  /** Last successful auth (shown to the user; never expires a key). */
  lastUsedOn?: number
  /** Request Origin captured by the server at pair time ('' = sent no Origin, a
   *  local app). Undefined only for pairings made before origins were stored. */
  origin?: string
}

interface PairedClient {
  apiKey: string
  info: PairingInfo
  /** When lastUsedOn was last written to the DB (recency write throttle). */
  persistedOn?: number
}

/** Result of an approved pairing. `reused` = an existing live key for the same
 *  identity was returned instead of minting a new one. */
export interface PairResult {
  apiKey: string
  reused: boolean
}

/** A key the user approved is valid until the user (or the app) removes it:
 *  no idle expiry, no eviction. At this many pairings a NEW app is refused. */
export const MAX_PAIRED_APPS = 200
export const TOO_MANY_PAIRED_APPS = 'Too many paired apps — remove unused ones in KeepKey Desktop → Settings → Paired Apps'
/** Pending-pair auto-reject window. Matches the SDK's POST /auth/pair timeout
 *  (SIGNING_TIMEOUT_MS = 600s) so a slow-to-approve user isn't dropped while
 *  the client is still waiting. */
const PAIR_TIMEOUT_MS = 600_000
/** Throttle recency write-backs so the auth hot path doesn't hit SQLite on
 *  every request. In-memory recency is always current; the DB lags by ≤1h. */
const RECENCY_PERSIST_MS = 60 * 60 * 1000

/** Log tag for a key: a sha256 prefix, never the key. */
const keyHash = (apiKey: string) => createHash('sha256').update(apiKey).digest('hex')
export const keyTag = (apiKey: string) => `sha256:${keyHash(apiKey).slice(0, 8)}`
/** A pairing made by an MCP OAuth sign-in has clientId `oauth:<client_id>`. */
export const OAUTH_CLIENT_PREFIX = 'oauth:'
const utcMinute = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

/** Identity key for dedup: a clientId is authoritative; otherwise fall back to
 *  the (name,url,imageUrl) triple the client self-reports. */
function identityKey(info: PairingInfo): string {
  // A browser origin is part of identity: the same name from another origin never
  // gets the existing key. No origin recorded (pairings made before origins were
  // stored) and '' (a non-browser caller) are the same local identity.
  const origin = info.origin ? `o:${info.origin}` : 'local'
  if (info.clientId) return `cid:${info.clientId}\0${origin}`
  return `app:${info.name}\0${info.url}\0${info.imageUrl}\0${origin}`
}

export class AuthStore {
  private keys = new Map<string, PairedClient>()
  private accounts = new Map<string, number[]>()
  /** `id` names this request to the prompt, so a click approves only what it showed. */
  private pendingPair: { id: string; info: PairingInfo; waiters: Array<{ resolve: (r: PairResult) => void; reject: (err: Error) => void }>; timer: Timer } | null = null
  private pendingSigningRequests = new Map<string, { resolve: (ok: boolean) => void; timer: Timer }>()

  constructor() {
    this.reloadPairings()
  }

  /** Reload persisted pairings from DB. Safe to call multiple times. Every row
   *  is kept: duplicates for one identity are harmless, and deleting one would
   *  revoke a key some client may still hold. Legacy rows without timestamps get
   *  them here; they stay valid. */
  reloadPairings() {
    try {
      const stored = getStoredPairings()
      const now = Date.now()
      for (const row of stored) {
        if (this.keys.has(row.apiKey)) continue
        const info: PairingInfo = { name: row.name, url: row.url, imageUrl: row.imageUrl, addedOn: row.addedOn, clientId: row.clientId, lastUsedOn: row.lastUsedOn, origin: row.origin }
        const client: PairedClient = { apiKey: row.apiKey, info, persistedOn: row.lastUsedOn }
        if (!info.addedOn || !info.lastUsedOn) {
          info.addedOn ||= now
          info.lastUsedOn ||= info.addedOn
          this.persistPairing(client)
        }
        this.keys.set(row.apiKey, client)
      }
      if (stored.length) console.log(`[auth] Loaded ${stored.length} persisted pairings`)
    } catch {
      // Expected before DB init — silent
    }
  }

  /** The pairing to reuse for this identity: an exact match, else (for a client
   *  that now sends a clientId) a name-matched row that never had one. Most
   *  recently used wins when several rows share the identity. */
  private findByIdentity(info: PairingInfo): PairedClient | null {
    // An entry with a clientId has a cid: identity, so the name fallback only ever matches rows without one.
    const pick = (id: string) => {
      let best: PairedClient | null = null
      for (const entry of this.keys.values()) {
        if (identityKey(entry.info) !== id) continue
        if (!best || (entry.info.lastUsedOn ?? 0) > (best.info.lastUsedOn ?? 0)) best = entry
      }
      return best
    }
    // An OAuth sign-in never adopts a header-paired key that happens to share its name.
    const fallback = info.clientId && !info.clientId.startsWith(OAUTH_CLIENT_PREFIX)
    return pick(identityKey(info)) ?? (fallback ? pick(identityKey({ ...info, clientId: undefined })) : null)
  }

  /** True when approving this app would need a new key and the cap is reached. */
  wouldExceedCap(info: PairingInfo): boolean {
    return this.keys.size >= MAX_PAIRED_APPS && !this.findByIdentity(info)
  }

  /** Queue a pairing request — must be approved via approvePairing().
   *  Concurrent requests for the SAME identity coalesce onto one prompt and
   *  resolve with the same key; a different identity while one is pending is
   *  rejected with 429. When `signal` aborts (the client closed its
   *  connection) that waiter is dropped; the last one leaving withdraws the
   *  prompt, so a vanished client no longer blocks other apps until timeout. */
  requestPair(info: PairingInfo, signal?: AbortSignal): Promise<PairResult> {
    if (this.pendingPair && identityKey(this.pendingPair.info) !== identityKey(info)) {
      throw new HttpError(429, 'A pairing request is already pending')
    }
    if (signal?.aborted) throw new HttpError(499, 'Pairing request cancelled')
    if (!this.pendingPair && this.wouldExceedCap(info)) console.log(`[auth] pairing '${info.name}' can't be approved: too many paired apps (${this.keys.size}/${MAX_PAIRED_APPS})`)
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject }
      if (this.pendingPair) {
        this.pendingPair.waiters.push(waiter)
      } else {
        const timer = setTimeout(() => {
          if (this.pendingPair?.info === info) {
            const waiters = this.pendingPair.waiters
            this.pendingPair = null
            for (const w of waiters) w.reject(new Error('Pairing request timed out'))
          }
        }, PAIR_TIMEOUT_MS)
        this.pendingPair = { id: randomUUID(), info, waiters: [waiter], timer }
      }
      signal?.addEventListener('abort', () => {
        const pending = this.pendingPair
        const index = pending ? pending.waiters.indexOf(waiter) : -1
        if (!pending || index < 0) return
        pending.waiters.splice(index, 1)
        if (!pending.waiters.length) {
          clearTimeout(pending.timer)
          this.pendingPair = null
        }
        reject(new HttpError(499, 'Pairing request cancelled'))
      }, { once: true })
    })
  }

  getPendingPair(): PairingInfo | null {
    return this.pendingPair?.info ?? null
  }

  /** The id the prompt echoes back to approvePairing/rejectPairing. */
  pendingRequestId(): string | null {
    return this.pendingPair?.id ?? null
  }

  /** Approve the pending request. With `requestId`, only if it is still the one
   *  the prompt showed (it may have been withdrawn and replaced meanwhile). */
  approvePairing(requestId?: string): string | null {
    if (!this.pendingPair || (requestId !== undefined && requestId !== this.pendingPair.id)) return null
    const { info, waiters, timer } = this.pendingPair
    clearTimeout(timer)
    this.pendingPair = null

    let result: PairResult
    try {
      result = this.issueKey(info)
    } catch (err: any) {
      for (const w of waiters) w.reject(err)
      throw err
    }
    for (const w of waiters) w.resolve(result)
    return result.apiKey
  }

  /** Reuse this identity's key, or mint a new one. Never evicts: at the cap a
   *  new app is refused (409) and every existing key stays valid. */
  private issueKey(info: PairingInfo): PairResult {
    const now = Date.now()
    // Idempotent: if this identity already has a key, reuse it (refreshing
    // recency) instead of minting a duplicate. The user still approved.
    const existing = this.findByIdentity(info)
    if (existing) {
      existing.info.lastUsedOn = now
      // A client that now sends a clientId adopts it, so future matches are by stable id.
      if (info.clientId && !existing.info.clientId) existing.info.clientId = info.clientId
      this.persistPairing(existing)
      console.log(`[auth] reused pairing '${existing.info.name}' ${keyTag(existing.apiKey)}`)
      return { apiKey: existing.apiKey, reused: true }
    }
    if (this.keys.size >= MAX_PAIRED_APPS) {
      console.log(`[auth] refused pairing '${info.name}': too many paired apps (${this.keys.size}/${MAX_PAIRED_APPS})`)
      throw new HttpError(409, TOO_MANY_PAIRED_APPS)
    }
    const apiKey = crypto.randomUUID()
    const client: PairedClient = { apiKey, info: { ...info, addedOn: now, lastUsedOn: now } }
    this.keys.set(apiKey, client)
    this.persistPairing(client)
    console.log(`[auth] paired '${info.name}' (${info.origin || 'local'}) ${keyTag(apiKey)}`)
    return { apiKey, reused: false }
  }

  private persistPairing(client: PairedClient) {
    const i = client.info
    storePairing(client.apiKey, { name: i.name, url: i.url, imageUrl: i.imageUrl, addedOn: i.addedOn!, clientId: i.clientId, lastUsedOn: i.lastUsedOn ?? i.addedOn, origin: i.origin })
    client.persistedOn = i.lastUsedOn ?? i.addedOn
  }

  rejectPairing(requestId?: string): void {
    if (!this.pendingPair || (requestId !== undefined && requestId !== this.pendingPair.id)) return
    const { info, waiters, timer } = this.pendingPair
    clearTimeout(timer)
    this.pendingPair = null
    // A prompt that could not be approved anyway tells the app the real reason.
    const tooMany = this.wouldExceedCap(info)
    console.log(`[auth] pairing '${info.name}' declined${tooMany ? ' (too many paired apps)' : ''}`)
    for (const w of waiters) w.reject(tooMany ? new HttpError(409, TOO_MANY_PAIRED_APPS) : new Error('Pairing rejected by user'))
  }

  /** Direct pair — only for internal/trusted callers (NOT exposed via REST) */
  pair(info: PairingInfo): string {
    return this.issueKey(info).apiKey
  }

  /** Remove a key. A tombstone (sha256 of the key, name, reason, time) lets a
   *  later 401 say what happened. */
  revoke(apiKey: string, reason: string): boolean {
    const entry = this.keys.get(apiKey)
    if (!entry) return false
    this.keys.delete(apiKey)
    removePairing(apiKey)
    storeRevokedPairing(keyHash(apiKey), entry.info.name, reason, Date.now())
    // An OAuth sign-in's refresh token dies with its pairing.
    if (entry.info.clientId?.startsWith(OAUTH_CLIENT_PREFIX)) deleteOAuthRefreshToken(entry.info.clientId.slice(OAUTH_CLIENT_PREFIX.length))
    console.log(`[auth] revoked '${entry.info.name}' ${keyTag(apiKey)} (${reason})`)
    return true
  }

  revokeAll(reason: string): void {
    for (const apiKey of [...this.keys.keys()]) this.revoke(apiKey, reason)
  }

  /** Why a presented key is not valid here, for the 401 body. A revoked key is
   *  logged once; unknown keys (any website can send random ones to GET /auth/pair)
   *  at most once a minute. */
  rejectionReason(apiKey: string): string {
    const tombstone = getRevokedPairing(keyHash(apiKey))
    const tag = keyTag(apiKey)
    if (tombstone) {
      if (!this.loggedRevoked.has(tag)) {
        this.loggedRevoked.add(tag)
        console.log(`[auth] rejected key ${tag}: revoked ('${tombstone.name}')`)
      }
      return `This key for '${tombstone.name}' was revoked on ${utcMinute(tombstone.revokedOn)} (${tombstone.reason})`
    }
    const now = Date.now()
    if (now - this.unknownLoggedOn >= 60_000) {
      this.unknownLoggedOn = now
      console.log(`[auth] rejected key ${tag}: not paired here`)
    }
    return "This key isn't paired with this KeepKey Desktop (it may belong to another KeepKey Desktop build, e.g. dev vs installed)"
  }

  /** Bounded by the number of tombstones. */
  private loggedRevoked = new Set<string>()
  private unknownLoggedOn = 0

  validate(apiKey: string): PairedClient | null {
    // Constant-time scan: iterate all keys to prevent timing-based key guessing.
    // Map.get() would return faster for misses, leaking whether a prefix matches.
    let found: PairedClient | null = null
    for (const [storedKey, entry] of this.keys) {
      if (storedKey.length === apiKey.length && this.timingSafeEqual(storedKey, apiKey)) {
        found = entry
      }
    }
    if (!found) return null
    // A user-approved key never expires. Refresh recency in memory always; the
    // DB write is throttled against the last write (not the last use), so a key
    // used every few minutes is still written once an hour.
    const now = Date.now()
    found.info.lastUsedOn = now
    if (now - (found.persistedOn ?? 0) > RECENCY_PERSIST_MS) {
      touchPairing(found.apiKey, now)
      found.persistedOn = now
    }
    return found
  }

  /** The live local key paired under this clientId (most recently used), without
   *  touching recency. A browser-origin row never counts, whatever clientId it carries. */
  keyForClient(clientId: string): string | null {
    let best: PairedClient | null = null
    for (const entry of this.keys.values()) {
      if (entry.info.clientId !== clientId || entry.info.origin !== '') continue
      if (!best || (entry.info.lastUsedOn ?? 0) > (best.info.lastUsedOn ?? 0)) best = entry
    }
    return best?.apiKey ?? null
  }

  /** True when a pairing was made from this browser Origin (CORS allowlist). */
  hasPairedOrigin(origin: string): boolean {
    if (!origin) return false
    for (const entry of this.keys.values()) if (entry.info.origin === origin) return true
    return false
  }

  /** Constant-time string comparison to prevent timing attacks */
  private timingSafeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false
    const bufA = Buffer.from(a)
    const bufB = Buffer.from(b)
    // Use Bun's crypto.timingSafeEqual (Node-compatible)
    try {
      return require('crypto').timingSafeEqual(bufA, bufB)
    } catch {
      // Fallback: constant-time XOR comparison
      let result = 0
      for (let i = 0; i < bufA.length; i++) result |= bufA[i] ^ bufB[i]
      return result === 0
    }
  }

  /** Queue a signing request — must be approved/rejected by the user */
  requestSigningApproval(id: string, timeoutMs = 15 * 60_000): Promise<boolean> {
    // Cap pending requests to prevent memory exhaustion
    if (this.pendingSigningRequests.size >= 50) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingSigningRequests.delete(id)
        resolve(false)
      }, timeoutMs)
      this.pendingSigningRequests.set(id, { resolve, timer })
    })
  }

  approveSigningRequest(id: string): boolean {
    const entry = this.pendingSigningRequests.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.pendingSigningRequests.delete(id)
    entry.resolve(true)
    return true
  }

  rejectSigningRequest(id: string): boolean {
    const entry = this.pendingSigningRequests.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.pendingSigningRequests.delete(id)
    entry.resolve(false)
    return true
  }

  extractBearerToken(req: Request): string | null {
    const header = req.headers.get('Authorization')
    if (!header) return null
    const match = header.match(/^Bearer\s+(.+)$/i)
    return match ? match[1] : null
  }

  requireAuth(req: Request): PairedClient {
    const token = this.extractBearerToken(req)
    if (!token) throw new HttpError(401, 'No bearer token — pair first via POST /auth/pair')
    const entry = this.validate(token)
    if (!entry) throw new HttpError(401, this.rejectionReason(token))
    return entry
  }

  /** List all currently paired apps with their API keys */
  listPairedApps(): PairedAppInfo[] {
    const result: PairedAppInfo[] = []
    for (const [apiKey, entry] of this.keys) {
      result.push({
        apiKey,
        name: entry.info.name,
        url: entry.info.url,
        imageUrl: entry.info.imageUrl,
        addedOn: entry.info.addedOn || 0,
        origin: entry.info.origin,
      })
    }
    return result
  }

  /** Resolve imageUrl for a bearer token (returns empty string if not paired) */
  resolveImageUrl(req: Request): string {
    const token = this.extractBearerToken(req)
    if (!token) return ''
    const entry = this.validate(token)
    return entry?.info?.imageUrl || ''
  }

  saveAccount(address: string, addressNList: number[]): void {
    this.accounts.set(address.toLowerCase(), addressNList)
  }

  getAccount(address: string): { addressNList: number[] } {
    const addressNList = this.accounts.get(address.toLowerCase())
    if (!addressNList) throw new HttpError(400, `Unrecognized address: ${address}`)
    return { addressNList }
  }
}
