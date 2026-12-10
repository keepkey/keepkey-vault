/**
 * Durable-nonce account support for opaque (non-certified) Solana swaps.
 *
 * WHY: a blind-sign review on the device can outlast a blockhash (~60-90 s).
 * A durable nonce replaces the blockhash with a value that stays valid until
 * the nonce is advanced, so a slow review cannot expire the transaction.
 *
 * Account: ONE deterministic nonce account per wallet, created with
 * CreateAccountWithSeed (base = owner, seed = NONCE_SEED, owner program =
 * System). No extra keypair: the owner signs once, authority = the owner.
 *
 * This module only reads state and builds the one-time setup transaction.
 * Setup is blind-signed on the device (firmware does not parse
 * CreateAccountWithSeed), so callers MUST get explicit user consent first and
 * state the rent (`NONCE_RENT_LAMPORTS_HINT`, refundable) — never run it
 * silently. Every failure here returns a status with a plain reason; nothing
 * is ever reported as ready on an RPC failure.
 *
 * ONE NONCE = ONE IN-FLIGHT TX: signing a new tx against the same nonce value
 * invalidates any older signed tx; `withNonceLock` serialises rewrites.
 */

import bs58 from 'bs58'
import { createHash } from 'node:crypto'
import { prependAdvanceNonce, parseWireOrMessage, SolanaNonceRewriteError } from './solana-tx'
import { createRpcAltFetcher, resolveAlts, type AltAccountFetcher } from './solana-alt'

/** Fixed seed: the address is a pure function of the owner. */
export const NONCE_SEED = 'keepkey-durable-nonce'
export const NONCE_ACCOUNT_SPACE = 80
/** Rent-exempt minimum for 80 bytes on mainnet (12-10: 535,600; it was
 *  1,447,680 before Solana cut rent). Display hint only — the setup tx always
 *  uses the RPC's live getMinimumBalanceForRentExemption. Never a floor: rent
 *  is set by the network and has fallen, and a deposit too small to be
 *  rent-exempt makes the whole setup tx fail on chain, so nothing moves. */
export const NONCE_RENT_LAMPORTS_HINT = 535_600n
/** A rent figure above this is not believed: a hostile RPC could otherwise
 *  name any deposit and the setup tx would move it. 3x the pre-cut rent. */
export const NONCE_RENT_LAMPORTS_MAX = 4_343_040n
/** Base fee for a single-signature transaction. */
const FEE_LAMPORTS = 5_000n

export const SYSTEM_PROGRAM = '11111111111111111111111111111111'
export const RECENT_BLOCKHASHES_SYSVAR = 'SysvarRecentB1ockHashes11111111111111111111'
export const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111'

/** JSON-RPC call; injectable so tests replay responses without the network. */
export type NonceRpc = (method: string, params: unknown[]) => Promise<any>

export function defaultNonceRpc(endpoint: string): NonceRpc {
  return async (method, params) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`RPC ${method} HTTP ${res.status}`)
    const json: any = await res.json()
    if (json.error) throw new Error(`RPC ${method}: ${json.error.message || 'error'}`)
    return json.result
  }
}

const COMMITMENT = { commitment: 'confirmed' }

/** Same derivation as web3.js PublicKey.createWithSeed: sha256(base || seed || ownerProgram). */
export function deriveNonceAddress(owner: string): string {
  const h = createHash('sha256')
    .update(bs58.decode(owner))
    .update(Buffer.from(NONCE_SEED, 'utf8'))
    .update(bs58.decode(SYSTEM_PROGRAM))
    .digest()
  return bs58.encode(h)
}

export interface ParsedNonceAccount {
  version: number
  state: number
  authority: string
  nonceValue: string
  lamportsPerSignature: bigint
}

/** 80-byte layout: version u32 | state u32 (1 = initialized) | authority 32 | nonce 32 | lamportsPerSig u64. */
export function parseNonceAccount(data: Uint8Array): ParsedNonceAccount {
  if (data.length !== NONCE_ACCOUNT_SPACE) {
    throw new Error(`nonce account data is ${data.length} bytes, expected ${NONCE_ACCOUNT_SPACE}`)
  }
  const buf = Buffer.from(data)
  return {
    version: buf.readUInt32LE(0),
    state: buf.readUInt32LE(4),
    authority: bs58.encode(buf.subarray(8, 40)),
    nonceValue: bs58.encode(buf.subarray(40, 72)),
    lamportsPerSignature: buf.readBigUInt64LE(72),
  }
}

export type NonceStatus =
  | { status: 'ready'; address: string; nonceValue: string; authority: string }
  /** `note` is set when a lamport-only (System-owned, empty) account already sits at the address. */
  | { status: 'missing'; address: string; note?: string }
  | { status: 'invalid'; address: string; reason: string }
  | { status: 'unavailable'; reason: string }

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function getNonceStatus(
  owner: string,
  rpcEndpoint: string,
  rpc: NonceRpc = defaultNonceRpc(rpcEndpoint),
): Promise<NonceStatus> {
  let address: string
  try { address = deriveNonceAddress(owner) } catch { return { status: 'unavailable', reason: 'invalid owner address' } }
  let result: any
  try {
    result = await rpc('getAccountInfo', [address, { ...COMMITMENT, encoding: 'base64' }])
  } catch (e) {
    return { status: 'unavailable', reason: `could not read nonce account: ${errMsg(e)}` }
  }
  const value = result?.value
  if (value === null) return { status: 'missing', address }
  if (!value || !Array.isArray(value.data) || typeof value.data[0] !== 'string') {
    return { status: 'unavailable', reason: 'unexpected getAccountInfo response' }
  }
  if (value.owner !== SYSTEM_PROGRAM) {
    return { status: 'invalid', address, reason: 'nonce address is owned by another program' }
  }
  // Someone can send lamports to the derived address (griefing). An empty
  // System-owned account is not a nonce account, but it does not block setup.
  if (value.data[0] === '') {
    return { status: 'missing', address, note: `an empty account holding ${value.lamports ?? 'some'} lamports already exists at this address` }
  }
  let parsed: ParsedNonceAccount
  try { parsed = parseNonceAccount(Buffer.from(value.data[0], 'base64')) } catch (e) {
    return { status: 'invalid', address, reason: errMsg(e) }
  }
  if (parsed.state !== 1) return { status: 'invalid', address, reason: 'nonce account is not initialized' }
  if (parsed.authority !== owner) {
    return { status: 'invalid', address, reason: 'nonce authority is not this wallet' }
  }
  return { status: 'ready', address, nonceValue: parsed.nonceValue, authority: parsed.authority }
}

// --- setup transaction -----------------------------------------------------

function compactU16(n: number): number[] {
  const out: number[] = []
  while (true) {
    const b = n & 0x7f
    n >>= 7
    if (n === 0) { out.push(b); return out }
    out.push(b | 0x80)
  }
}

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b }

export type NonceSetup =
  | {
      sufficient: true
      address: string
      /** Unsigned wire tx (1 zeroed signature slot), base64. */
      txBase64: string
      rentLamports: bigint
      feeLamports: bigint
    }
  | { sufficient: false; needed: bigint; have: bigint }
  | { sufficient: undefined; unavailable: string }

/**
 * CreateAccountWithSeed + InitializeNonceAccount(authority = owner), legacy
 * message, single signer. Returns {sufficient:false} when the owner cannot
 * cover rent + fee, and {unavailable} on any RPC failure.
 */
export async function buildNonceSetupTx(
  owner: string,
  rpcEndpoint: string,
  rpc: NonceRpc = defaultNonceRpc(rpcEndpoint),
  /** The deposit the user agreed to; setup is refused if the live rent differs. */
  consentedRentLamports?: bigint,
): Promise<NonceSetup> {
  let rent: bigint, have: bigint, blockhash: string
  try {
    const rentRes = await rpc('getMinimumBalanceForRentExemption', [NONCE_ACCOUNT_SPACE, COMMITMENT])
    const balRes = await rpc('getBalance', [owner, COMMITMENT])
    const bhRes = await rpc('getLatestBlockhash', [COMMITMENT])
    if (typeof rentRes !== 'number' || typeof balRes?.value !== 'number' || typeof bhRes?.value?.blockhash !== 'string') {
      return { sufficient: undefined, unavailable: 'unexpected RPC response while preparing nonce setup' }
    }
    rent = BigInt(rentRes)
    have = BigInt(balRes.value)
    blockhash = bhRes.value.blockhash
  } catch (e) {
    return { sufficient: undefined, unavailable: `could not prepare nonce setup: ${errMsg(e)}` }
  }
  if (rent <= 0n || rent > NONCE_RENT_LAMPORTS_MAX) {
    return { sufficient: undefined, unavailable: `The RPC reported a nonce account deposit of ${rent} lamports, outside the expected range 1 to ${NONCE_RENT_LAMPORTS_MAX}. Nothing was prepared.` }
  }
  if (consentedRentLamports !== undefined && rent !== consentedRentLamports) {
    return { sufficient: undefined, unavailable: `The deposit is now ${rent} lamports, not the ${consentedRentLamports} you agreed to. Nothing was signed; start the setup again to review the new amount.` }
  }
  const needed = rent + FEE_LAMPORTS
  if (have < needed) return { sufficient: false, needed, have }

  const address = deriveNonceAddress(owner)
  const ownerKey = bs58.decode(owner)
  // Account order: owner (w,signer), nonce (w), system (r), recentBlockhashes (r), rent (r).
  const keys = [ownerKey, bs58.decode(address), bs58.decode(SYSTEM_PROGRAM),
    bs58.decode(RECENT_BLOCKHASHES_SYSVAR), bs58.decode(RENT_SYSVAR)]
  const seed = Buffer.from(NONCE_SEED, 'utf8')
  const createData = Buffer.concat([u32(3), ownerKey, u64(BigInt(seed.length)), seed, u64(rent),
    u64(BigInt(NONCE_ACCOUNT_SPACE)), bs58.decode(SYSTEM_PROGRAM)])
  const initData = Buffer.concat([u32(6), ownerKey])
  const ix = (programIdx: number, accts: number[], data: Buffer) =>
    [programIdx, ...compactU16(accts.length), ...accts, ...compactU16(data.length), ...data]

  const message = Buffer.from([
    1, 0, 3, // 1 signer, 0 readonly signed, 3 readonly unsigned
    ...compactU16(keys.length), ...Buffer.concat(keys),
    ...bs58.decode(blockhash),
    ...compactU16(2),
    ...ix(2, [0, 1], createData),
    ...ix(2, [1, 3, 4], initData),
  ])
  const wire = Buffer.concat([Buffer.from(compactU16(1)), Buffer.alloc(64), message])
  return { sufficient: true, address, txBase64: wire.toString('base64'), rentLamports: rent, feeLamports: FEE_LAMPORTS }
}

// --- one in-flight rewrite per nonce ---------------------------------------

const inFlight = new Set<string>()

export const isNonceLocked = (address: string) => inFlight.has(address)

/** Take the lock for this nonce address, or null when another swap holds it.
 *  The caller must call the returned release exactly once. */
export function tryAcquireNonceLock(address: string): (() => void) | null {
  if (inFlight.has(address)) return null
  inFlight.add(address)
  let released = false
  return () => { if (!released) { released = true; inFlight.delete(address) } }
}

/**
 * Run `fn` holding the lock for this nonce address. Resolves `{busy:true}`
 * without running `fn` if another swap holds it — callers then fall back to
 * the provider's original tx. Released even if `fn` throws.
 */
export async function withNonceLock<T>(
  address: string,
  fn: () => Promise<T>,
): Promise<{ busy: false; value: T } | { busy: true }> {
  const release = tryAcquireNonceLock(address)
  if (!release) return { busy: true }
  try { return { busy: false, value: await fn() } } finally { release() }
}

// --- lock lifetime ----------------------------------------------------------

/** A signed nonce tx stays valid until the nonce is used, so the lock outlives
 *  the broadcast: it ends when the on-chain nonce value changes, when the swap
 *  failed before anything was signed, or at this cap. */
export const NONCE_HOLD_CAP_MS = 90_000
export const NONCE_POLL_MS = 2_000

/** Injectable for tests: RPC, clock and sleep. */
export interface NonceHoldDeps {
  rpc?: NonceRpc
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  capMs?: number
  pollMs?: number
}

/** Set when the cap expired with the nonce unchanged: a signed tx may still be valid. */
const ambiguous = new Map<string, { usedNonceValue: string; at: number }>()
export const getAmbiguousNonceTx = (address: string) => ambiguous.get(address)

const settling = new Map<string, Promise<unknown>>()
/** Resolves when the background hold for this nonce address has ended. */
export const nonceSettled = (address: string): Promise<unknown> => settling.get(address) ?? Promise.resolve()

/**
 * Poll the nonce at confirmed commitment until its value differs from the one
 * the signed tx used (the tx landed, or another tx advanced it), then release.
 * Always releases, including on cap expiry (then recording the ambiguity).
 * Runs in the background: callers do not await it.
 */
export function holdNonceUntilUsed(
  args: { address: string; owner: string; endpoint: string; usedNonceValue: string; release: () => void },
  deps: NonceHoldDeps = {},
): Promise<'used' | 'cap'> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const cap = deps.capMs ?? NONCE_HOLD_CAP_MS
  const poll = deps.pollMs ?? NONCE_POLL_MS
  const run = async (): Promise<'used' | 'cap'> => {
    try {
      const start = now()
      while (now() - start < cap) {
        await sleep(poll)
        const st = await getNonceStatus(args.owner, args.endpoint, deps.rpc)
        // A vanished or re-owned account can no longer be advanced by the old tx.
        if (st.status === 'ready' ? st.nonceValue !== args.usedNonceValue : st.status !== 'unavailable') return 'used'
      }
      ambiguous.set(args.address, { usedNonceValue: args.usedNonceValue, at: now() })
      console.warn(`[solana-nonce] ${args.address}: nonce unchanged after ${cap} ms; a signed transaction may still be valid`)
      return 'cap'
    } finally {
      args.release()
    }
  }
  const p = run()
  settling.set(args.address, p)
  void p.then(() => { if (settling.get(args.address) === p) settling.delete(args.address) }, () => {})
  return p
}

// --- swap-time decision -----------------------------------------------------

export type NonceRewrite =
  /** Final bytes use the durable nonce. `release` frees the one-in-flight lock;
   *  hold it until the tx is broadcast or abandoned. */
  | { kind: 'rewritten'; rawTx: string; address: string; nonceValue: string; release: () => void }
  /** Provider tx stays as quoted; `reason` is plain text for the user. */
  | { kind: 'fallback'; reason: string }
  /** No nonce account yet. Nothing may be signed until the user consents. */
  | { kind: 'setup-required'; address: string; rentLamports: bigint; feeLamports: bigint }

const FALLBACK_PREFIX = 'Durable nonce not used: '
const fallback = (reason: string): NonceRewrite => ({ kind: 'fallback', reason: FALLBACK_PREFIX + reason })

/**
 * Decide how an opaque (non-certified) Solana swap tx is signed. Never throws
 * for an environmental problem: every failure falls back to the provider tx
 * with a reason. `mode: 'off'` is the user's "use normal mode instead".
 */
export async function planNonceRewrite(
  rawTxBase64: string,
  owner: string,
  rpcEndpoint: string,
  mode: 'auto' | 'off' = 'auto',
  rpc: NonceRpc = defaultNonceRpc(rpcEndpoint),
  altFetcher: AltAccountFetcher = createRpcAltFetcher(rpcEndpoint),
): Promise<NonceRewrite> {
  if (mode === 'off') return fallback('normal mode was chosen for this swap')
  const status = await getNonceStatus(owner, rpcEndpoint, rpc)
  if (status.status === 'unavailable') return fallback(status.reason)
  if (status.status === 'invalid') return fallback(status.reason)
  // What a lookup table loads cannot be seen offline: read the tables, never
  // rewrite blind. Checked before the setup offer, so no setup for a tx that cannot take the nonce.
  const alt = await altConflict(rawTxBase64, status.address, altFetcher)
  if (alt.reason) return fallback(alt.reason)
  const rewrite = (nonceValue: string) => prependAdvanceNonce(new Uint8Array(Buffer.from(rawTxBase64, 'base64')), {
    nonceAccount: status.address, nonceValue, authority: owner, altSystemReadonly: alt.systemReadonly,
  })
  const refusal = (e: unknown) => fallback(e instanceof SolanaNonceRewriteError ? `${e.message} (${e.code})` : errMsg(e))
  if (status.status === 'missing') {
    // Never ask for the setup (a blind signature and a deposit) for a tx the
    // rewrite would refuse anyway: dry-run it with a stand-in nonce value.
    try { rewrite(status.address) } catch (e) { return refusal(e) }
    const setup = await buildNonceSetupTx(owner, rpcEndpoint, rpc)
    if (setup.sufficient === undefined) return fallback(setup.unavailable)
    if (!setup.sufficient) {
      return fallback(`the wallet needs ${setup.needed} lamports for the one-time setup and holds ${setup.have}`)
    }
    return { kind: 'setup-required', address: status.address, rentLamports: setup.rentLamports, feeLamports: setup.feeLamports }
  }
  const prior = ambiguous.get(status.address)
  if (prior && prior.usedNonceValue !== status.nonceValue) ambiguous.delete(status.address)
  const release = tryAcquireNonceLock(status.address)
  if (!release) return fallback('another swap is already using the nonce account')
  try {
    const out = rewrite(status.nonceValue)
    return { kind: 'rewritten', rawTx: Buffer.from(out).toString('base64'), address: status.address, nonceValue: status.nonceValue, release }
  } catch (e) {
    release()
    return refusal(e)
  }
}

/** `reason` when a lookup table could carry the recent-blockhashes sysvar, the nonce
 *  account or a writable System program (or cannot be read). Readonly System slots
 *  (Relay's table has one) come back in `systemReadonly` for the rewrite to drop. */
async function altConflict(rawTxBase64: string, nonceAddress: string, fetcher: AltAccountFetcher): Promise<{ reason?: string; systemReadonly: Array<[number, number]> }> {
  const systemReadonly: Array<[number, number]> = []
  let msg
  try { msg = parseWireOrMessage(new Uint8Array(Buffer.from(rawTxBase64, 'base64'))) } catch { return { systemReadonly } } // the rewrite reports PARSE
  if (msg.altEntries.length === 0) return { systemReadonly }
  const tableKeys = msg.altEntries.map((e) => bs58.encode(e.accountKey))
  let tables: Map<string, string[]>
  try { tables = await resolveAlts(tableKeys, fetcher) } catch (e) {
    return { reason: `alt-unresolved: lookup tables could not be read (${errMsg(e)})`, systemReadonly }
  }
  const watched = new Set([SYSTEM_PROGRAM, RECENT_BLOCKHASHES_SYSVAR, nonceAddress])
  const conflict = { reason: 'alt-conflict: a lookup table loads an account the nonce rewrite also needs', systemReadonly }
  for (const [ei, e] of msg.altEntries.entries()) {
    const addrs = tables.get(bs58.encode(e.accountKey))
    if (!addrs) return { reason: 'alt-unresolved: a lookup table in this transaction could not be read', systemReadonly }
    const all = [...e.writableIndices, ...e.readonlyIndices]
    if (all.some((i) => addrs[i] === undefined)) return { reason: 'alt-unresolved: a lookup table index is out of range', systemReadonly }
    if (e.writableIndices.some((i) => watched.has(addrs[i]))) return conflict
    for (const [p, i] of e.readonlyIndices.entries()) {
      if (addrs[i] === SYSTEM_PROGRAM) systemReadonly.push([ei, p])
      else if (watched.has(addrs[i])) return conflict
    }
  }
  return { systemReadonly }
}
