import { getStoredPairings, storePairing, removePairing, clearPairings, touchPairing } from './db'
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
  /** Last successful auth — drives LRU eviction + sliding-TTL expiry. */
  lastUsedOn?: number
  /** Request Origin captured by the server at pair time ('' = sent no Origin, a
   *  local app). Undefined only for pairings made before origins were stored. */
  origin?: string
}

interface PairedClient {
  apiKey: string
  info: PairingInfo
}

/** Result of an approved pairing. `reused` = an existing live key for the same
 *  identity was returned instead of minting a new one. */
export interface PairResult {
  apiKey: string
  reused: boolean
}

const MAX_KEYS = 20
/** API key TTL: keys idle longer than this expire. Measured against last use
 *  (sliding expiry), so an actively-used key never ages out. */
const KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Pending-pair auto-reject window. Matches the SDK's POST /auth/pair timeout
 *  (SIGNING_TIMEOUT_MS = 600s) so a slow-to-approve user isn't dropped while
 *  the client is still waiting. */
const PAIR_TIMEOUT_MS = 600_000
/** Throttle recency write-backs so the auth hot path doesn't hit SQLite on
 *  every request. In-memory recency is always current; the DB lags by ≤1h. */
const RECENCY_PERSIST_MS = 60 * 60 * 1000

/** Identity key for dedup: a clientId is authoritative; otherwise fall back to
 *  the (name,url,imageUrl) triple the client self-reports. */
function identityKey(info: PairingInfo): string {
  // The origin is part of identity: the same name from another origin never gets the existing key.
  const origin = info.origin === undefined ? 'unknown' : `o:${info.origin}`
  if (info.clientId) return `cid:${info.clientId}\0${origin}`
  return `app:${info.name}\0${info.url}\0${info.imageUrl}\0${origin}`
}

export class AuthStore {
  private keys = new Map<string, PairedClient>()
  private accounts = new Map<string, number[]>()
  private pendingPair: { info: PairingInfo; waiters: Array<{ resolve: (r: PairResult) => void; reject: (err: Error) => void }>; timer: Timer } | null = null
  private pendingSigningRequests = new Map<string, { resolve: (ok: boolean) => void; timer: Timer }>()

  constructor() {
    this.reloadPairings()
  }

  /** Reload persisted pairings from DB. Safe to call multiple times.
   *  Collapses duplicate rows for the same identity (keeping the most recently
   *  used / added), so historical churn doesn't leave the list unbounded. */
  reloadPairings() {
    try {
      const stored = getStoredPairings()
      // One-time dedup sweep: group by identity, keep the freshest, drop the rest.
      const best = new Map<string, PairedAppInfo>()
      const recency = (r: PairedAppInfo) => Math.max(r.lastUsedOn ?? 0, r.addedOn ?? 0)
      for (const row of stored) {
        const id = identityKey(row)
        const prev = best.get(id)
        if (!prev || recency(row) > recency(prev)) best.set(id, row)
      }
      const keep = new Set([...best.values()].map(r => r.apiKey))
      for (const row of stored) {
        if (!keep.has(row.apiKey)) { removePairing(row.apiKey); continue }
        if (!this.keys.has(row.apiKey)) {
          this.keys.set(row.apiKey, {
            apiKey: row.apiKey,
            info: { name: row.name, url: row.url, imageUrl: row.imageUrl, addedOn: row.addedOn, clientId: row.clientId, lastUsedOn: row.lastUsedOn, origin: row.origin },
          })
        }
      }
      const dropped = stored.length - keep.size
      if (stored.length) console.log(`[auth] Loaded ${keep.size} persisted pairings${dropped ? ` (collapsed ${dropped} duplicate(s))` : ''}`)
    } catch {
      // Expected before DB init — silent
    }
  }

  /** Find a live (non-expired) pairing matching this identity, if any. */
  private findLiveByIdentity(info: PairingInfo): PairedClient | null {
    const id = identityKey(info)
    const now = Date.now()
    for (const entry of this.keys.values()) {
      if (identityKey(entry.info) !== id) continue
      const last = entry.info.lastUsedOn ?? entry.info.addedOn ?? 0
      if (!last || now - last > KEY_TTL_MS) continue
      return entry
    }
    return null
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
        this.pendingPair = { info, waiters: [waiter], timer }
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

  approvePairing(): string | null {
    if (!this.pendingPair) return null
    const { info, waiters, timer } = this.pendingPair
    clearTimeout(timer)
    this.pendingPair = null

    // Idempotent: if this identity already has a live key, reuse it (refreshing
    // recency) instead of minting a duplicate. User still approved, so this is
    // safe — it just stops the paired-apps list from growing without bound.
    const existing = this.findLiveByIdentity(info)
    if (existing) {
      existing.info.lastUsedOn = Date.now()
      // If the client supplied a clientId this time but the stored row predates
      // it, adopt it so future matches are by stable id.
      if (info.clientId && !existing.info.clientId) existing.info.clientId = info.clientId
      this.persistPairing(existing)
      for (const w of waiters) w.resolve({ apiKey: existing.apiKey, reused: true })
      return existing.apiKey
    }

    this.evictIfFull()
    const apiKey = crypto.randomUUID()
    const now = Date.now()
    const enriched: PairingInfo = { ...info, addedOn: now, lastUsedOn: now }
    const client = { apiKey, info: enriched }
    this.keys.set(apiKey, client)
    this.persistPairing(client)
    for (const w of waiters) w.resolve({ apiKey, reused: false })
    return apiKey
  }

  private persistPairing(client: PairedClient) {
    const i = client.info
    storePairing(client.apiKey, { name: i.name, url: i.url, imageUrl: i.imageUrl, addedOn: i.addedOn!, clientId: i.clientId, lastUsedOn: i.lastUsedOn ?? i.addedOn, origin: i.origin })
  }

  rejectPairing(): void {
    if (!this.pendingPair) return
    const { waiters, timer } = this.pendingPair
    clearTimeout(timer)
    this.pendingPair = null
    for (const w of waiters) w.reject(new Error('Pairing rejected by user'))
  }

  /** Direct pair — only for internal/trusted callers (NOT exposed via REST) */
  pair(info: PairingInfo): string {
    const existing = this.findLiveByIdentity(info)
    if (existing) {
      existing.info.lastUsedOn = Date.now()
      this.persistPairing(existing)
      return existing.apiKey
    }
    this.evictIfFull()
    const apiKey = crypto.randomUUID()
    const now = Date.now()
    const client = { apiKey, info: { ...info, addedOn: now, lastUsedOn: now } }
    this.keys.set(apiKey, client)
    this.persistPairing(client)
    return apiKey
  }

  revoke(apiKey: string): boolean {
    const deleted = this.keys.delete(apiKey)
    if (deleted) removePairing(apiKey)
    return deleted
  }

  revokeAll(): void {
    this.keys.clear()
    clearPairings()
  }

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
    // Sliding TTL — expire keys idle longer than KEY_TTL_MS, measured against
    // last use. Legacy pairings without any timestamp are treated as expired
    // (fail-closed) to prevent permanently grandfathered trust.
    const now = Date.now()
    const last = found.info.lastUsedOn ?? found.info.addedOn
    if (!last || now - last > KEY_TTL_MS) {
      this.keys.delete(found.apiKey)
      removePairing(found.apiKey)
      return null
    }
    // Refresh recency (in-memory always; persist throttled so the hot path
    // doesn't write SQLite on every request). Keeps active keys alive and feeds
    // LRU eviction.
    const prevPersisted = found.info.lastUsedOn ?? 0
    found.info.lastUsedOn = now
    if (now - prevPersisted > RECENCY_PERSIST_MS) touchPairing(found.apiKey, now)
    return found
  }

  /** True when a live pairing was made from this browser Origin (CORS allowlist). */
  hasPairedOrigin(origin: string): boolean {
    if (!origin) return false
    const now = Date.now()
    for (const entry of this.keys.values()) {
      const last = entry.info.lastUsedOn ?? entry.info.addedOn ?? 0
      if (entry.info.origin === origin && last && now - last <= KEY_TTL_MS) return true
    }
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

  /** Evict the least-recently-used key when at capacity. LRU (not FIFO) so an
   *  actively-used key is never dropped just because it was paired first. */
  private evictIfFull() {
    if (this.keys.size < MAX_KEYS) return
    let lruKey: string | null = null
    let lruRecency = Infinity
    for (const entry of this.keys.values()) {
      const r = entry.info.lastUsedOn ?? entry.info.addedOn ?? 0
      if (r < lruRecency) { lruRecency = r; lruKey = entry.apiKey }
    }
    if (lruKey) {
      this.keys.delete(lruKey)
      removePairing(lruKey)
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
    if (!entry) throw new HttpError(401, 'Invalid or expired API key — re-pair via POST /auth/pair')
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
