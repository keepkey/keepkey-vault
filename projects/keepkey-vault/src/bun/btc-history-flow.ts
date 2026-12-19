/**
 * Bitcoin history amounts from the wallet's own side (KEEPKEY-276).
 *
 * A history provider row for an xpub can carry the total of every output of
 * the transaction, third parties' included, and the same txid shows up once
 * per xpub it touches. The amount shown is instead computed here, once per
 * txid, from the transaction's inputs and outputs and the used addresses of
 * EVERY xpub of the wallet, with buildFlowTx (the same flow the reports use):
 * received = own outputs, sent = paid out, internal = fee only, shared = net.
 *
 * Ownership must be proven, or no amount is shown: the address list of every
 * xpub must arrive complete, the transaction detail must arrive with exact
 * satoshi values, and the wallet's account list must be complete. Never a
 * provider total, never a figure from part of the accounts.
 *
 * Details come only from Pioneer's UTXO lookup (never a third-party explorer),
 * a few at a time and at most `maxLookups` per scan. A row computed with the
 * same set of xpubs after it confirmed is never looked up again; adding an
 * account changes that set, so its rows are computed again.
 *
 * Pure apart from the injected lookups: no DB, no device.
 */
import { createHash } from 'node:crypto'
import { buildFlowTx } from './report-btc-flow'
import { assertPioneerSuccess, normalizeUtxoLookupTx } from './btc-backend/normalize'
import { usedTokenListComplete } from './btc-backend/address-discovery'
import { utxoDiscoveryKey } from './btc-backend/types'
import type { BtcScriptType } from '../shared/types'

/** Stored in the row's metadata. Without it a Bitcoin scan row's amount is not shown. */
export type BtcFlowMarker =
  | { source: 'flow'; owners: string; confirmed: boolean }
  /** The provider proved the credit itself (valueSemantics wallet_credit + ownershipVerified). */
  | { source: 'server' }

export type BtcFlowResolution =
  | { kind: 'flow'; value: string; activityType: 'send' | 'receive'; fee?: string; walletPaidFee: boolean; marker: BtcFlowMarker }
  | { kind: 'server'; marker: BtcFlowMarker }
  /** Not proven: no amount. */
  | { kind: 'unknown' }

/**
 * The wallet's xpubs for the History ownership proof: the keys and the completeness the balance
 * uses (BtcAccountManager.balanceInventory), so History never proves with a set the balance would
 * call partial. Null while a saved account has not loaded; once the restore finishes, the next scan
 * proves the amounts that were left empty.
 */
export function walletOwnershipXpubs(
  inventory: { entries: Array<{ pubkey: string; scriptType: BtcScriptType }>; complete: boolean },
  pathOf: (xpub: string) => string | undefined,
): Array<{ pubkey: string; path?: string }> | null {
  if (!inventory.complete || !inventory.entries.length) return null
  return inventory.entries.map(entry => ({ pubkey: utxoDiscoveryKey(entry.pubkey, entry.scriptType), path: pathOf(entry.pubkey) }))
}

export const BTC_FLOW_MAX_LOOKUPS = 25
export const BTC_FLOW_CONCURRENCY = 3

/** Identifies the set of xpubs the ownership was proven against. */
export function btcOwnershipKey(pubkeys: string[]): string {
  return createHash('sha256').update([...new Set(pubkeys)].sort().join('\0')).digest('hex').slice(0, 16)
}

const SATS = /^(0|[1-9][0-9]{0,15})$/

/**
 * The used addresses of one xpub from a Pioneer GetPubkeyInfo answer (Blockbook
 * shape: tokens with name and path, change and spent addresses included, plus the
 * unused look-ahead). Null when the list cannot be trusted as complete: an error,
 * a token without name or path, a token outside the queried account, counts that
 * do not add up (usedTokenListComplete), or more than one page.
 */
export function ownAddressesFromPubkeyInfo(resp: any, accountPath?: string): Map<string, string> | null {
  try { assertPioneerSuccess(resp, 'GetPubkeyInfo') } catch { return null }
  const outer = resp?.data ?? resp
  const data = Array.isArray(outer?.tokens) ? outer : outer?.data
  const tokens = data?.tokens
  if (!Array.isArray(tokens)) return null
  if (Number(data?.totalPages) > 1) return null
  const prefix = accountPath ? `${accountPath.replace(/\/+$/, '')}/` : undefined
  const own = new Map<string, string>()
  for (const token of tokens) {
    const name = typeof token?.name === 'string' ? token.name.trim() : ''
    const path = typeof token?.path === 'string' ? token.path.trim() : ''
    if (!name || !path || (prefix && !path.startsWith(prefix))) return null
    own.set(name, path)
  }
  if (!usedTokenListComplete(data, tokens)) return null
  return own
}

/** The transaction in a Pioneer LookupUtxoTx answer, as sent (not yet checked); throws on a Pioneer failure. */
export function unwrapLookupTx(resp: any): any {
  assertPioneerSuccess(resp, 'LookupUtxoTx')
  const outer = resp?.data ?? resp
  return outer?.data ?? outer
}

/** The transaction from a Pioneer LookupUtxoTx answer, or null if it is not a complete, exact one. */
export function utxoTxFromLookup(resp: any, txid: string): any | null {
  let tx: any
  try { tx = unwrapLookupTx(resp) } catch { return null }
  return exactUtxoTx(tx, txid)
}

/**
 * The expected txid with every value as exact satoshis (normalizeUtxoLookupTx: the one unit
 * reading where the inputs add up to valueIn and inputs minus outputs to the fee); anything
 * else, a coinbase input with no value included, is not a proof.
 */
export function exactUtxoTx(tx: any, txid: string): any | null {
  // Only txid is compared: `hash` can be the witness hash, which differs for SegWit.
  if (tx?.txid && String(tx.txid).toLowerCase() !== txid.toLowerCase()) return null
  return normalizeUtxoLookupTx(tx)
}

/** The wallet's side of one transaction, or null when none of it is the wallet's. */
export function flowResolution(tx: any, own: Map<string, string>, owners: string, confirmed: boolean): BtcFlowResolution {
  const flow = buildFlowTx(tx, own)
  const touches = flow.rows.some(row => own.has(row.address))
  if (!touches) return { kind: 'unknown' }
  const marker: BtcFlowMarker = { source: 'flow', owners, confirmed }
  const fee = flow.fee != null ? String(flow.fee) : undefined
  if (flow.shared) {
    // Only the wallet's net change is known; its share of the fee is not.
    return { kind: 'flow', value: String(Math.abs(flow.net)), activityType: flow.net < 0 ? 'send' : 'receive', walletPaidFee: false, marker }
  }
  if (flow.dir === 'received') return { kind: 'flow', value: String(flow.amount), activityType: 'receive', walletPaidFee: false, marker }
  // Sent: the payment, plus the fee the wallet paid. Internal: a move between own addresses, fee only.
  return { kind: 'flow', value: String(flow.amount), activityType: 'send', fee, walletPaidFee: true, marker }
}

/** A stored row that needs no new lookup: computed after it confirmed, against the same xpubs. */
export function reusableStoredFlow(stored: any, owners: string): BtcFlowResolution | null {
  const marker = stored?.btcFlow
  if (marker?.source !== 'flow' || marker.owners !== owners || marker.confirmed !== true) return null
  return storedFlow(stored)
}

/**
 * When this scan cannot prove anything (accounts incomplete, no xpub list, an address list
 * or a lookup missing, the lookup limit reached), a proof stored earlier is kept as it is:
 * not proven now is not proven wrong. It is dropped only when the wallet's xpubs changed
 * (`owners` known and different); `owners` null means this scan does not know them.
 */
export function keptStoredFlow(stored: any, owners: string | null): BtcFlowResolution | null {
  const marker = stored?.btcFlow
  if (marker?.source !== 'flow' && marker?.source !== 'server') return null
  if (marker.source === 'flow' && owners !== null && marker.owners !== owners) return null
  return storedFlow(stored)
}

function storedFlow(stored: any): BtcFlowResolution | null {
  const marker = stored?.btcFlow as BtcFlowMarker
  if (!SATS.test(String(stored.value ?? ''))) return null
  const activityType = stored.direction === 'sent' ? 'send' : stored.direction === 'received' ? 'receive' : null
  if (!activityType) return null
  return {
    kind: 'flow', value: String(stored.value), activityType,
    ...(stored.fee != null ? { fee: String(stored.fee) } : {}),
    walletPaidFee: stored.walletPaidFee === true, marker,
  }
}

export type BtcFlowCandidate = {
  txid: string
  confirmed: boolean
  /** The provider already proved this is the wallet's credit. */
  serverProof: boolean
  /** Detail delivered with the history (Blockbook); otherwise it is looked up. */
  detail?: any
  /** Block time or height: lookups go most recent first, unconfirmed before all. */
  recency?: number
}

/**
 * Resolve the amount of each transaction. `ownership` is asked once, only when
 * some transaction needs computing; null there means not proven. `lookup` is
 * called at most `maxLookups` times, `concurrency` at a time; a failed or
 * over-the-cap lookup leaves that transaction without an amount, for the next scan.
 */
export async function resolveBtcFlows(input: {
  candidates: BtcFlowCandidate[]
  /** Hash of the wallet's xpubs; null when this scan does not know them. */
  owners: string | null
  /** False when the wallet's accounts are not all known (a saved account failed to load). */
  accountsComplete: boolean
  ownership: () => Promise<Map<string, string> | null>
  lookup?: (txid: string) => Promise<any | null>
  stored?: (txid: string) => any
  maxLookups?: number
  concurrency?: number
  isCurrent?: () => boolean
}): Promise<{
  resolutions: Map<string, BtcFlowResolution>
  lookups: number
  deferred: number
  /** Over the cap, most recent first: for continueBtcFlows, with the ownership already proven. */
  deferredCandidates: BtcFlowCandidate[]
  /** Left without an amount, by reason (counts only, for the log). */
  missing: BtcFlowMissing
  own: Map<string, string> | null
}> {
  const resolutions = new Map<string, BtcFlowResolution>()
  const storedRows = new Map<string, any>()
  const storedOf = (txid: string) => {
    if (!storedRows.has(txid)) storedRows.set(txid, input.stored?.(txid) ?? null)
    return storedRows.get(txid)
  }
  /** No proof now: keep a stored one for the same xpubs, else no amount. */
  const unavailable = (txid: string): BtcFlowResolution => keptStoredFlow(storedOf(txid), input.owners) || { kind: 'unknown' }
  const missing = emptyMissing()
  /** No proof now, for this reason; counted when the row is left without an amount. */
  const miss = (txid: string, reason: keyof BtcFlowMissing): BtcFlowResolution => {
    const resolution = unavailable(txid)
    if (resolution.kind === 'unknown') missing[reason]++
    return resolution
  }
  const owners = input.owners
  const pending: BtcFlowCandidate[] = []
  for (const candidate of input.candidates) {
    if (candidate.serverProof) { resolutions.set(candidate.txid, { kind: 'server', marker: { source: 'server' } }); continue }
    const reused = owners !== null ? reusableStoredFlow(storedOf(candidate.txid), owners) : null
    if (reused) { resolutions.set(candidate.txid, reused); continue }
    if (!input.accountsComplete || owners === null) { resolutions.set(candidate.txid, miss(candidate.txid, 'xpubsNotProven')); continue }
    pending.push(candidate)
  }
  let lookups = 0
  let deferred = 0
  const deferredCandidates: BtcFlowCandidate[] = []
  if (!pending.length) return { resolutions, lookups, deferred, deferredCandidates, own: null, missing }
  // Newest first: unconfirmed, then by block time or height, so the cap leaves the oldest for later.
  pending.sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || (b.recency ?? 0) - (a.recency ?? 0))

  let own: Map<string, string> | null = null
  try { own = await input.ownership() } catch { own = null }
  if (input.isCurrent && !input.isCurrent()) throw new Error('Wallet session changed during scan')
  if (!own || own.size === 0) {
    for (const candidate of pending) resolutions.set(candidate.txid, miss(candidate.txid, 'xpubsNotProven'))
    return { resolutions, lookups, deferred, deferredCandidates, own: null, missing }
  }
  const computed = (candidate: BtcFlowCandidate, detail: any): BtcFlowResolution => {
    const flow = flowResolution(detail, own!, owners!, candidate.confirmed)
    return flow.kind === 'unknown' ? miss(candidate.txid, 'notInAddressList') : flow
  }

  const maxLookups = Math.max(0, input.maxLookups ?? BTC_FLOW_MAX_LOOKUPS)
  const toLookup: BtcFlowCandidate[] = []
  for (const candidate of pending) {
    const detail = candidate.detail ? exactUtxoTx(candidate.detail, candidate.txid) : null
    if (detail) resolutions.set(candidate.txid, computed(candidate, detail))
    else if (candidate.detail) resolutions.set(candidate.txid, miss(candidate.txid, 'valuesDoNotClose'))
    else if (!input.lookup) resolutions.set(candidate.txid, miss(candidate.txid, 'lookupFailed'))
    else if (toLookup.length < maxLookups) toLookup.push(candidate)
    else { resolutions.set(candidate.txid, unavailable(candidate.txid)); deferred++; deferredCandidates.push(candidate) }
  }

  let next = 0
  const worker = async () => {
    while (next < toLookup.length && (!input.isCurrent || input.isCurrent())) {
      const candidate = toLookup[next++]
      lookups++
      let detail: any = null
      try { detail = await input.lookup!(candidate.txid) } catch { detail = null }
      const exact = detail ? exactUtxoTx(detail, candidate.txid) : null
      resolutions.set(candidate.txid, exact ? computed(candidate, exact) : miss(candidate.txid, detail ? 'valuesDoNotClose' : 'lookupFailed'))
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, input.concurrency ?? BTC_FLOW_CONCURRENCY), toLookup.length) }, worker))
  if (input.isCurrent && !input.isCurrent()) throw new Error('Wallet session changed during scan')
  return { resolutions, lookups, deferred, deferredCandidates, own, missing }
}

/**
 * The lookups a scan left over its cap, continued in the background in batches: no history
 * read again, ownership as the scan proved it. Each proven amount is written as it comes
 * (`write`), and `onBatch` gets the rows of each batch (Activity refresh, RAM store for a
 * hidden wallet). Stops when `isCurrent` turns false (session change, offline, network off,
 * a newer scan) or after `maxFailedBatches` batches in a row with no lookup answering. A
 * failed lookup writes nothing: the row keeps what the scan wrote, for the next scan.
 */
export async function continueBtcFlows<Row>(job: {
  candidates: BtcFlowCandidate[]
  own: Map<string, string>
  owners: string
  lookup: (txid: string) => Promise<any | null>
  write: (txid: string, resolution: BtcFlowResolution) => Row | undefined
  onBatch: (rows: Row[]) => void
  isCurrent: () => boolean
  batchSize?: number
  concurrency?: number
  maxFailedBatches?: number
}): Promise<{ resolved: number; stopped?: 'session' | 'errors'; missing: BtcFlowMissing }> {
  const batchSize = Math.max(1, job.batchSize ?? BTC_FLOW_MAX_LOOKUPS)
  const maxFailed = Math.max(1, job.maxFailedBatches ?? 2)
  let resolved = 0
  let failedBatches = 0
  const missing = emptyMissing()
  for (let start = 0; start < job.candidates.length; start += batchSize) {
    if (!job.isCurrent()) return { resolved, stopped: 'session', missing }
    const batch = job.candidates.slice(start, start + batchSize)
    const found: Array<{ txid: string; resolution: BtcFlowResolution }> = []
    let next = 0
    const worker = async () => {
      while (next < batch.length && job.isCurrent()) {
        const candidate = batch[next++]
        let detail: any = null
        try { detail = await job.lookup(candidate.txid) } catch { detail = null }
        const exact = detail ? exactUtxoTx(detail, candidate.txid) : null
        const resolution = exact ? flowResolution(exact, job.own, job.owners, candidate.confirmed) : null
        if (resolution?.kind === 'flow') found.push({ txid: candidate.txid, resolution })
        else missing[!detail ? 'lookupFailed' : !exact ? 'valuesDoNotClose' : 'notInAddressList']++
      }
    }
    await Promise.all(Array.from({ length: Math.min(Math.max(1, job.concurrency ?? BTC_FLOW_CONCURRENCY), batch.length) }, worker))
    if (!job.isCurrent()) return { resolved, stopped: 'session', missing }
    const rows = found.map(({ txid, resolution }) => job.write(txid, resolution)).filter((row): row is Row => row !== undefined)
    resolved += found.length
    if (rows.length) job.onBatch(rows)
    failedBatches = found.length ? 0 : failedBatches + 1
    if (failedBatches >= maxFailed) return { resolved, stopped: 'errors', missing }
  }
  return { resolved, missing }
}

export type BtcFlowMissing = { xpubsNotProven: number; lookupFailed: number; valuesDoNotClose: number; notInAddressList: number }
const emptyMissing = (): BtcFlowMissing => ({ xpubsNotProven: 0, lookupFailed: 0, valuesDoNotClose: 0, notInAddressList: 0 })

/** One short log line: how many rows were left without an amount and why. Counts only: no txid, address or xpub. */
export function btcFlowMissingSummary(missing: BtcFlowMissing): string | null {
  const parts = ([
    ['xpub not proven', missing.xpubsNotProven],
    ['lookup failed', missing.lookupFailed],
    ['values do not close', missing.valuesDoNotClose],
    ['not in the address list', missing.notInAddressList],
  ] as const).filter(([, count]) => count > 0)
  if (!parts.length) return null
  const total = parts.reduce((sum, [, count]) => sum + count, 0)
  return `${total} without amount (${parts.map(([reason, count]) => `${reason}: ${count}`).join(', ')})`
}

/** At most one continuation per wallet: starting one, or cancel(), retires the one before. */
export function createBtcFlowContinuations() {
  const generations = new Map<string, number>()
  const running = new Set<string>()
  return {
    start(key: string, run: (live: () => boolean) => Promise<unknown>): void {
      const generation = (generations.get(key) ?? 0) + 1
      generations.set(key, generation)
      const live = () => generations.get(key) === generation
      running.add(key)
      void run(live).catch(() => undefined).finally(() => { if (live()) running.delete(key) })
    },
    cancel(key: string): void {
      generations.set(key, (generations.get(key) ?? 0) + 1)
      running.delete(key)
    },
    isRunning: (key: string) => running.has(key),
  }
}

/** Pioneer lookups for resolveBtcFlows. Never a third-party explorer. */
export function pioneerBtcFlowSources(pioneer: any, network: string) {
  return {
    async ownership(queries: Array<{ pubkey: string; path?: string }>): Promise<Map<string, string> | null> {
      if (typeof pioneer?.GetPubkeyInfo !== 'function' || !queries.length) return null
      const own = new Map<string, string>()
      for (const query of queries) {
        // Any xpub whose list is missing or incomplete: ownership is not proven for the wallet.
        const part = ownAddressesFromPubkeyInfo(await pioneer.GetPubkeyInfo({ network, xpub: query.pubkey }), query.path)
        if (!part) return null
        for (const [address, path] of part) own.set(address, path)
      }
      return own
    },
    async lookup(txid: string): Promise<any | null> {
      const fn = pioneer?.LookupUtxoTx || pioneer?.UtxoLookup
      if (typeof fn !== 'function') return null
      // As sent: the caller checks it (exactUtxoTx), so a failed lookup and values that do not add up stay apart.
      return unwrapLookupTx(await fn.call(pioneer, { networkId: network, txid }))
    },
  }
}
