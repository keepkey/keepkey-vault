import {paidProviderRefreshOptions,isColdProviderCache,createColdCacheEscalation,type ProviderRefreshReason} from '../shared/provider-refresh'

const coldCacheEscalation = createColdCacheEscalation()
import { withTimeout } from './engine-controller'
import { getPioneer } from './pioneer'
import { apiLogScanTxidExists, getApiLogScanMeta, insertApiLog, updateApiLogTxMeta } from './db'
import { btcFlowMissingSummary, btcOwnershipKey, pioneerBtcFlowSources, resolveBtcFlows, type BtcFlowCandidate, type BtcFlowResolution } from './btc-history-flow'

/** Lookups a Bitcoin scan left over its cap, for the caller to continue in the background
 *  (continueBtcFlows). `write` stores one proven amount the way the scan does (RAM row only
 *  for a hidden wallet) and returns its row. */
export type BtcFlowContinuationJob = {
  candidates: BtcFlowCandidate[]
  own: Map<string, string>
  owners: string
  lookup: (txid: string) => Promise<any | null>
  write: (txid: string, resolution: BtcFlowResolution) => RecentActivity | undefined
}
import { btcTaprootSupported, type ChainDef } from '../shared/chains'
import { isHistoryScanChain } from './history-scan-eligibility'
import { utxoAccountScriptPaths } from './chain-scan'
import { utxoDiscoveryKey } from './btc-backend/types'
import { getBtcBackend } from './btc-backend'
import { withNativeTxFee } from './txbuilder/cosmos'
import type { ActivityType, RecentActivity } from '../shared/types'

const PIONEER_TIMEOUT_MS = 60_000

export type ActivityHistoryScope = {
  deviceId: string
  walletId: string
}

export type ActivityHistoryRebuildOptions = {
  chainId?: string
  chainIds?: string[]
  includeHidden?: boolean
  dryRun?: boolean
  accountIndex?: number
  /** Bitcoin: scan these accounts (every one loaded for balances and Send), not only accountIndex. */
  accountIndices?: number[]
  /** Collect normalized RecentActivity rows into result.rows. Used with dryRun
   *  by hidden (passphrase) sessions: fetch live, return rows, write nothing. */
    collectRows?: boolean
    /** Bypass Pioneer's history cache (up to 5 min stale). The pending-tx watcher
    *  needs this — a cached page never contains the tx it is waiting for. */
    forceRefresh?: boolean
    refreshReason?: ProviderRefreshReason
  }

export type HistoryQuery = {
  caip: string
  pubkey: string
  label: string
  path?: string
  scriptType?: string
}

export type ActivityHistoryChainResult = {
  chainId: string
  symbol: string
  caip: string
  queries: Array<{
    label: string
    pubkeyPreview: string
    path?: string
    scriptType?: string
    txs: number
  }>
  txs: number
  inserted: number
  updated: number
  skippedNoTxid: number
  skippedDuplicate: number
  error?: string
  /** Some query answered with partial history (KEEPKEY-207): its transactions were kept without regressing stored
   *  rows, but this chain was not freshly scanned. Never set together with `error`. */
  partial?: boolean
}

export type ActivityHistoryRebuildResult = {
  scope: ActivityHistoryScope & { seedAddress?: string }
  dryRun: boolean
  scannedAt: number
  /** Present only when options.collectRows — normalized rows, never persisted here. */
  rows?: RecentActivity[]
  chains: ActivityHistoryChainResult[]
  totals: {
    chains: number
    queries: number
    txs: number
    inserted: number
    updated: number
    skippedNoTxid: number
    skippedDuplicate: number
    failedChains: number
    partialChains: number
  }
}

function previewKey(value: string): string {
  if (value.length <= 18) return value
  return `${value.slice(0, 10)}...${value.slice(-6)}`
}

function addressNListToBIP32(addressNList: number[]): string {
  return 'm/' + addressNList.map(n => n >= 0x80000000 ? `${n - 0x80000000}'` : String(n)).join('/')
}

function responseAddress(result: any): string {
  return (typeof result === 'string' ? result : result?.address || '').trim()
}

function normalizeTimestamp(tx: any): number {
  const raw = tx.timestamp ?? tx.blockTime ?? tx.time
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return Date.now()
  return n > 1_000_000_000_000 ? n : n * 1000
}

function normalizeActivityType(tx: any): ActivityType {
  const direction = String(tx.direction || '').toLowerCase()
  if (/(send|sent|out|outgoing|debit|withdraw)/.test(direction)) return 'send'
  if (/(receive|received|in|incoming|credit|deposit)/.test(direction)) return 'receive'
  const value = Number(tx.value)
  return Number.isFinite(value) && value < 0 ? 'send' : 'receive'
}

// Pioneer returns to/from as arrays of addresses (occasionally a string or
// {address} objects).
function addressList(field: any): string[] {
  if (!field) return []
  const arr = Array.isArray(field) ? field : [field]
  return arr
    .map(a => (typeof a === 'string' ? a : a?.address || a?.addr || ''))
    .map(s => String(s).trim())
    .filter(Boolean)
}

// Collapse to one display string: a single address, or "addr +N" when a tx
// fans out to several (common for UTXO change outputs).
function normalizeAddressField(field: any): string | undefined {
  const addrs = addressList(field)
  if (addrs.length === 0) return undefined
  if (addrs.length === 1) return addrs[0]
  return `${addrs[0]} +${addrs.length - 1}`
}

// EVM hex addresses are case-insensitive (EIP-55 is only a checksum); other
// account formats (lowercase bech32, case-sensitive base58) compare exactly.
function sameAccountAddress(a: string, b: string): boolean {
  const hex = /^0x[0-9a-f]{40}$/i
  return hex.test(a) && hex.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Chain families whose history query is the account address itself, in a
 *  single canonical form, so a tx sender can be compared with it. Hive queries
 *  by public key; TON and TRON addresses have several encodings. */
const SENDER_COMPARABLE_FAMILIES = new Set(['evm', 'cosmos', 'xrp', 'solana'])

/** The wallet's own address to compare tx senders with, or undefined when the
 *  provider's direction is all we can go by (UTXO xpubs, Hive, TON, TRON). */
export function historyOwnAddress(chain: Pick<ChainDef, 'chainFamily'>, queryPubkey: string): string | undefined {
  return SENDER_COMPARABLE_FAMILIES.has(chain.chainFamily) ? queryPubkey : undefined
}

/**
 * Type of a history tx from the wallet's side, and whether the wallet paid its
 * fee (audit v6 R5). The fee belongs to whoever sent the tx.
 *
 * Without ownAddress (see historyOwnAddress) or a sender in the record, the
 * provider's direction decides and a declared send keeps its fee.
 *
 * On cosmos, xrp and solana, from/to are message-level (a reward withdrawal is
 * from and to us; an SPL send may list our token account), so they only add a
 * fee: a receive from a tx we signed shows the fee we paid. The type stays the
 * provider's, and a declared send keeps its fee.
 *
 * On EVM, from is the tx signer and to the tx recipient, so:
 * - The fee is ours only when we sent the tx, even if the provider calls it a
 *   send: in an address-poisoning transferFrom the attacker sends and pays.
 * - A tx we sent to our own address is a self-send: a send, even when the
 *   provider calls it received. So is a 0-value tx we sent (our contract
 *   call), which keeps it in "Sent" and in the blind-signing prior-use count.
 * - A native row someone else sent that moved no value (a contract interaction
 *   or a 0-value "poisoning" transfer) is a contract call, never "Received 0".
 */
export function classifyHistoryTx(tx: any, ownAddress?: string, nativeCaip?: string): { type: ActivityType; walletPaidFee: boolean } {
  const direction = normalizeActivityType(tx)
  const self = String(tx?.direction || '').toLowerCase() === 'self'
  if (self) return { type: 'send', walletPaidFee: true }
  const senders = addressList(tx?.from)
  if (!ownAddress || senders.length === 0) return { type: direction, walletPaidFee: direction === 'send' }

  const ours = (field: any) => addressList(field).some(a => sameAccountAddress(a, ownAddress))
  const fromOwn = ours(tx.from)
  if (!/^0x[0-9a-f]{40}$/i.test(ownAddress)) return { type: direction, walletPaidFee: fromOwn || direction === 'send' }

  const nativeRow = !tx.caip || !nativeCaip || tx.caip === nativeCaip
  const zeroNative = nativeRow && tx.value != null && String(tx.value).trim() !== '' && Number(tx.value) === 0
  if (fromOwn && (zeroNative || ours(tx.to))) return { type: 'send', walletPaidFee: true }
  if (!fromOwn && zeroNative) return { type: 'contract', walletPaidFee: false }
  return { type: direction, walletPaidFee: fromOwn }
}

export function normalizeMeta(tx: any, activityType = normalizeActivityType(tx), chain?: ChainDef, walletPaidFee = activityType !== 'receive') {
  return {
    // Absent ≠ zero: a tx returned by the HISTORY endpoint is already on-chain.
    // Defaulting a missing field to 0 falsely renders "Unconfirmed" (red) forever
    // for chains whose history Pioneer doesn't annotate (e.g. Solana). undefined
    // → the UI shows no confirmation badge rather than a wrong negative claim.
    // A real mempool tx still arrives as an explicit 0 and is preserved.
    confirmations: typeof tx.confirmations === 'number' ? tx.confirmations : undefined,
    blockHeight: tx.blockHeight || tx.block_height || tx.height || 0,
    value: tx.value != null ? String(tx.value) : undefined,
    // THOR/Maya history reports the auth fee ('0'); the network charges its
    // native fee at the bank layer on every send (audit v4 H10). A fee the
    // wallet did not pay (someone else sent the tx) is not ours to show.
    walletPaidFee,
    fee: walletPaidFee ? withNativeTxFee(tx.fee != null ? String(tx.fee) : undefined, activityType, chain) : undefined,
    direction: activityType === 'send' ? 'sent' : activityType === 'contract' ? 'contract' : 'received',
    // Counterparties Pioneer already provides per tx — previously discarded, so
    // historical/received txs showed no addresses in the detail panel.
    to: normalizeAddressField(tx.to),
    from: normalizeAddressField(tx.from),
    ...tokenTransferMeta(tx, chain),
  }
}

/**
 * KEEPKEY-305: what a token transfer moved. The gateway's history row keeps the
 * queried (native) caip and puts the token in assetCaip/contract/symbol/decimals,
 * with `value` in the token's own units. Stored so Activity never reads those
 * units as the chain coin. `txKind` keeps the provider's type, so a token row
 * from an older gateway (no token info) is still recognisably not native.
 */
export function tokenTransferMeta(tx: any, chain?: ChainDef): { txKind?: string; assetCaip?: string; contract?: string; asset?: string; assetDecimals?: number } {
  const txKind = typeof tx?.type === 'string' && tx.type ? tx.type : undefined
  const assetCaip = typeof tx?.assetCaip === 'string' && tx.assetCaip.includes('/') ? tx.assetCaip : undefined
  const token = !!assetCaip && (!chain || assetCaip.toLowerCase() !== chain.caip.toLowerCase())
  const value = tx?.decimals
  const decimals = typeof value === 'number' ? value
    : typeof value === 'string' && /^(0|[1-9][0-9]?)$/.test(value) ? Number(value) : NaN
  return {
    ...(txKind ? { txKind } : {}),
    ...(token ? {
      assetCaip,
      ...(typeof tx.contract === 'string' && tx.contract ? { contract: assetCaip?.startsWith('eip155:') ? tx.contract.toLowerCase() : tx.contract } : {}),
      ...(typeof tx.symbol === 'string' && tx.symbol.trim() ? { asset: tx.symbol.trim().slice(0, 16) } : {}),
      ...(Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? { assetDecimals: decimals } : {}),
    } : {}),
  }
}

const historyTxId = (tx: any) => String(tx.txid || tx.hash || tx.txHash || '').trim()

/** Keep the wallet's token movements alongside the transaction even when the
 * provider returns the native transfer and each ERC-20 log as separate rows. */
export function historyTokenTransfers(txs: any[], chain: ChainDef, own: string) {
  const groups = new Map<string, NonNullable<RecentActivity['tokenTransfers']>>()
  if (chain.chainFamily !== 'evm') return groups
  for (const tx of txs) {
    const id = historyTxId(tx)
    const token = tokenTransferMeta(tx, chain)
    if (!id || !token.assetCaip || !/^\d+$/.test(String(tx.value ?? ''))) continue
    const fromOwn = addressList(tx.from).some(a => sameAccountAddress(a, own))
    const toOwn = addressList(tx.to).some(a => sameAccountAddress(a, own))
    if (!fromOwn && !toOwn) continue
    const transfers = groups.get(id) ?? []
    transfers.push({ assetCaip: token.assetCaip, asset: token.asset, assetDecimals: token.assetDecimals,
      amount: String(tx.value), direction: fromOwn ? 'send' : 'receive' })
    groups.set(id, transfers)
  }
  return groups
}

/** The error a caller gets for partial history: distinct from HISTORY_INCOMPLETE in the logs. */
export const partialHistoryMessage = (chainId: string) =>
  `History is partial for ${chainId}: kept what arrived, retrying for a fresh scan`

/** Thrown when a history answer is shaped wrong (no histories, wrong count, no transactions list). */
export const HISTORY_INCOMPLETE = 'History response is incomplete or stale'

/**
 * The transactions in a history answer, and whether the answer is partial (KEEPKEY-207).
 *
 * Partial = the provider flagged it stale, degraded, failed, still loading, or with an error for a query. Its
 * transactions are real but may be old or missing some: callers may keep them (without regressing stored rows),
 * never treat them as a fresh scan. A malformed answer still throws.
 */
export function unwrapHistory(resp: any, expectedQueries = 1): { txs: any[]; partial: boolean } {
  const outer = resp?.data || resp
  const data = Array.isArray(outer?.histories) ? outer : outer?.data
  const histories = data?.histories
  const degraded = (value: any) => value?.success === false || value?.meta?.degraded || value?.meta?.failures?.length || value?.meta?.staleChains?.length
  const flagged = (history: any) => !!history?.error || history?.fresh === false || history?.isStale === true || history?.loading === true
  if (!Array.isArray(histories) || histories.length !== expectedQueries) throw new Error(HISTORY_INCOMPLETE)
  // A query without a transactions list is only acceptable when the provider says why (it is partial).
  if (histories.some((history: any) => !Array.isArray(history?.transactions) && !flagged(history))) throw new Error(HISTORY_INCOMPLETE)
  const partial = !!(degraded(outer) || degraded(data) || histories.some(flagged))
  return { txs: histories.flatMap((history: any) => Array.isArray(history?.transactions) ? history.transactions : []), partial }
}

/** Fresh history only: anything partial or malformed throws (e.g. before trusting it as a payment scan). */
export function unwrapHistoryTransactions(resp: any, expectedQueries = 1): any[] {
  const { txs, partial } = unwrapHistory(resp, expectedQueries)
  if (partial) throw new Error(HISTORY_INCOMPLETE)
  return txs
}

export function verifiedNativeReceive(tx: any, nativeCaip: string): boolean {
  return /^(received|receive|incoming|credit|deposit)$/i.test(String(tx?.direction || ''))
    && String(tx?.type).toLowerCase() === 'transfer' && String(tx?.status).toLowerCase() !== 'failed' && tx?.caip === nativeCaip
    // Older UTXO history labels can infer received without ownership and use
    // total transaction outputs as value. Require an explicit owned-credit proof.
    && (!nativeCaip.startsWith('bip122:') || (tx?.valueSemantics === 'wallet_credit' && tx?.ownershipVerified === true))
    && Number.isFinite(Number(tx?.value)) && Number(tx.value) > 0
}

export async function deriveHistoryQueries(wallet: any, chain: ChainDef, accountIndex: number): Promise<HistoryQuery[]> {
  if (chain.chainFamily === 'utxo') {
    // History must cover the same accounts as balances and sending. Litecoin
    // includes legacy, wrapped/native SegWit and the historical m/44' native
    // branch; watching only its default m/84' account misses confirmations.
    const includeBitcoinTaproot = chain.id === 'bitcoin' && await btcTaprootSupported(wallet)
    const paths = utxoAccountScriptPaths(chain, accountIndex, includeBitcoinTaproot).map(entry => ({
      addressNList: entry.path,
      scriptType: entry.scriptType,
      label: `account-${accountIndex}-${entry.scriptType}-m${entry.path[0] - 0x80000000}`,
    }))

    const results = await wallet.getPublicKeys(paths.map(p => ({
      addressNList: p.addressNList,
      curve: 'secp256k1',
      coin: chain.coin,
      scriptType: p.scriptType,
      showDisplay: false,
    })))

    return paths
      .map((p, i) => ({
        caip: chain.caip,
        pubkey: results?.[i]?.xpub ? utxoDiscoveryKey(String(results[i].xpub), p.scriptType) : '',
        label: p.label,
        path: addressNListToBIP32(p.addressNList),
        scriptType: p.scriptType,
      }))
      .filter(q => q.pubkey)
  }

  if (chain.chainFamily === 'evm') {
    const result = await wallet.ethGetAddress({
      addressNList: chain.defaultPath,
      showDisplay: false,
      coin: 'Ethereum',
    })
    const pubkey = responseAddress(result)
    return pubkey ? [{
      caip: chain.caip,
      pubkey,
      label: 'default',
      path: addressNListToBIP32(chain.defaultPath),
    }] : []
  }

  const method = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
  if (typeof wallet[method] !== 'function') {
    throw new Error(`Wallet method unavailable: ${method}`)
  }

  const params: any = { addressNList: chain.defaultPath, showDisplay: false, coin: chain.coin }
  if (chain.scriptType) params.scriptType = chain.scriptType
  if (chain.chainFamily === 'ton') params.bounceable = false

  const result = await wallet[method](params)
  const pubkey = responseAddress(result)
  return pubkey ? [{
    caip: chain.caip,
    pubkey,
    label: 'default',
    path: addressNListToBIP32(chain.defaultPath),
    scriptType: chain.scriptType,
  }] : []
}

// Deriving history queries is a device round-trip per chain, and addresses never
// change for a wallet+chain+account. Repeat scans (the pending-tx watcher rescans
// every minute) reuse them instead of queueing USB traffic behind a signing
// prompt. Cleared on disconnect / passphrase prompt / seed change (index.ts).
const queryCache = new Map<string, HistoryQuery[]>()
export function clearHistoryQueryCache(): void { queryCache.clear() }

function selectChains(
  chains: ChainDef[],
  firmwareVersion: string | undefined,
  options: ActivityHistoryRebuildOptions,
): ChainDef[] {
  const requested = new Set([...(options.chainIds || []), ...(options.chainId ? [options.chainId] : [])])
  return chains
    .filter(chain => requested.size === 0 || requested.has(chain.id) || requested.has(chain.symbol))
    .filter(chain => isHistoryScanChain(chain, firmwareVersion, options.includeHidden))
}

export async function rebuildActivityHistory(params: {
  wallet: any
  scope: ActivityHistoryScope
  chains: ChainDef[]
    /** Explicit cached queries for watch-only scans. Never falls back to USB. */
    cachedQueries?: Record<string, HistoryQuery[]>
    firmwareVersion?: string
    options?: ActivityHistoryRebuildOptions
    /** False once the wallet session this scan started in is gone. A device derive
    *  can queue behind a PIN/passphrase prompt and return ANOTHER (hidden)
    *  wallet's addresses — nothing derived or fetched then may be cached or
    *  written. Not part of options: REST passes options straight from the body. */
    isCurrent?: () => boolean
    /** Every Bitcoin xpub of the wallet (discovery key, account path when known), or null while a saved
     *  account failed to load. A Bitcoin amount is shown only when the scan covered all of them;
     *  without this list (or with part of it) ownership is not proven and amounts stay empty. */
    btcWalletXpubs?: () => Array<{ pubkey: string; path?: string }> | null
    /** Receives the lookups left over the per-scan cap. Without it they wait for the next scan. */
    btcContinue?: (job: BtcFlowContinuationJob) => void
    /** The accounts added to a coin (shared/chain-accounts.ts), read beside its own address. */
    addedAccounts?: (chain: ChainDef) => Array<{ path: string; address: string }>
  }): Promise<ActivityHistoryRebuildResult> {
  const options = params.options || {}
  const dryRun = !!options.dryRun
  const collected: RecentActivity[] | undefined = options.collectRows ? [] : undefined
  const accountIndex = Math.max(0, Number.isInteger(options.accountIndex) ? options.accountIndex! : 0)
  const selectedChains = selectChains(params.chains, params.firmwareVersion, options)
  const pioneer = await getPioneer()
  const result: ActivityHistoryRebuildResult = {
    scope: {
      ...params.scope,
      seedAddress: params.scope.walletId.includes(':') ? params.scope.walletId.split(':').pop() : undefined,
    },
    dryRun,
    scannedAt: Date.now(),
    chains: [],
    totals: {
      chains: selectedChains.length,
      queries: 0,
      txs: 0,
      inserted: 0,
      updated: 0,
      skippedNoTxid: 0,
      skippedDuplicate: 0,
      failedChains: 0,
      partialChains: 0,
    },
  }

  for (const chain of selectedChains) {
    const chainResult: ActivityHistoryChainResult = {
      chainId: chain.id,
      symbol: chain.symbol,
      caip: chain.caip,
      queries: [],
      txs: 0,
      inserted: 0,
      updated: 0,
      skippedNoTxid: 0,
      skippedDuplicate: 0,
    }
    const seenTxids = new Set<string>()
    // Bitcoin: every xpub's rows first, then one amount per txid from the wallet's own side (KEEPKEY-276).
    const btcRows: Array<{ tx: any; txid: string; partial: boolean; queryPubkey: string }> | null = chain.id === 'bitcoin' ? [] : null

    const writeRow = (tx: any, txid: string, partial: boolean, queryPubkey: string, {
      flow, continuation = false, tokenTransfers,
    }: { flow?: BtcFlowResolution; continuation?: boolean; tokenTransfers?: RecentActivity['tokenTransfers'] }): RecentActivity => {
      const ownAddress = historyOwnAddress(chain, queryPubkey)
      let { type: activityType, walletPaidFee } = classifyHistoryTx(tx, ownAddress, chain.caip)
      let source = tx
      if (flow?.kind === 'flow') {
        activityType = flow.activityType
        walletPaidFee = flow.walletPaidFee
        source = { ...tx, value: flow.value, fee: flow.fee }
      }
      const timestamp = normalizeTimestamp(tx)
      const route = `history/${chain.id}`
      const meta: Record<string, any> = {
        ...normalizeMeta(source, activityType, chain, walletPaidFee),
        tokenTransfers,
        nativeReceiveVerified: verifiedNativeReceive(tx, chain.caip),
        chainId: chain.id,
        chainSymbol: chain.symbol,
        networkId: chain.networkId,
      }
      if (flow?.kind === 'unknown') meta.value = undefined
      else if (flow) meta.btcFlow = flow.marker
      const exists = apiLogScanTxidExists(txid, params.scope.deviceId, params.scope.walletId)
      // Same shape getRecentActivityFromLog produces for SCAN rows, so
      // the frontend renders session rows identically to persisted ones.
      const row: RecentActivity = {
          id: `live-${chain.id}-${txid}`,
          deviceId: params.scope.deviceId,
          walletId: params.scope.walletId,
          txid,
          chain: chain.symbol,
          chainId: chain.id,
          type: activityType,
          nativeReceiveVerified: meta.nativeReceiveVerified,
          source: 'scan',
          status: 'broadcast',
          createdAt: timestamp,
          confirmations: meta.confirmations,
          blockHeight: meta.blockHeight,
          amount: meta.value,
          fee: meta.fee,
          to: meta.to,
          from: meta.from,
          asset: meta.asset,
          assetCaip: meta.assetCaip,
          assetDecimals: meta.assetDecimals,
          txKind: meta.txKind,
          tokenTransfers,
      }
      if (collected && !continuation) collected.push(row)
      if (!dryRun) {
        if (params.isCurrent && !params.isCurrent()) throw new Error('Wallet session changed during scan')
        if (exists) {
          // A partial answer keeps the stored row, but a Bitcoin amount is replaced by this scan's
          // proof, or removed without one: a stored figure is never left looking proven.
          const replace = !flow ? undefined : flow.kind === 'flow'
            ? { keys: ['value', 'btcFlow', 'fee', 'walletPaidFee', 'direction'], activityType }
            : { keys: ['value', 'btcFlow'] }
          updateApiLogTxMeta(txid, meta, params.scope.deviceId, params.scope.walletId, {
            activityType,
            chain: chain.symbol,
            route,
            timestamp,
          }, { noRegress: partial, replace })
        } else {
          insertApiLog({
            ...params.scope,
            method: 'SCAN',
            route,
            timestamp,
            durationMs: 0,
            status: 200,
            appName: 'vault',
            txid,
            chain: chain.symbol,
            activityType,
            responseBody: meta,
          })
        }
      }
      if (!continuation) {
        if (exists) chainResult.updated++
        else chainResult.inserted++
      }
      return row
    }

    try {
      let queries = params.cachedQueries ? (params.cachedQueries[chain.id] || []) : undefined
      if (!queries) {
        // One cache entry per account: a newly added account is derived, never hidden by an older list.
        const indices = chain.id === 'bitcoin' && options.accountIndices?.length ? [...new Set(options.accountIndices)] : [accountIndex]
        queries = []
        for (const index of indices) {
          const cacheKey = `${params.scope.walletId}|${chain.id}|${index}`
          let accountQueries = queryCache.get(cacheKey)
          if (!accountQueries) {
            accountQueries = await deriveHistoryQueries(params.wallet, chain, index)
            if (params.isCurrent && !params.isCurrent()) throw new Error('Wallet session changed during scan')
            if (accountQueries.length) queryCache.set(cacheKey, accountQueries)
          }
          queries.push(...accountQueries)
        }
        for (const { path, address } of params.addedAccounts?.(chain) ?? []) queries.push({ caip: chain.caip, pubkey: address, label: 'default', path })
      }
      result.totals.queries += queries.length

      const btcBackend = btcRows ? getBtcBackend() : null
      let blockbookAddresses: Map<string, string> | null = new Map()
      for (const query of queries) {
        let txs: any[]
        let partial = false
        if (btcBackend && btcBackend.kind !== 'pioneer') {
          if (!btcBackend.transactionHistory) {
            throw new Error('Bitcoin Core provides balances and spendable outputs, but not full wallet history. Switch to Blockbook to import historical transactions.')
          }
          txs = await withTimeout(
            btcBackend.transactionHistory({ network: chain.networkId, xpub: query.pubkey, scriptType: query.scriptType }),
            PIONEER_TIMEOUT_MS,
            `BlockbookHistory(${query.label})`,
          )
          // Blockbook shares the queried account's address map across its rows.
          // Keep it even when every transaction is also listed by an earlier account.
          if (blockbookAddresses && txs.length) {
            const addresses = txs[0].ownAddresses
            if (!(addresses instanceof Map)) blockbookAddresses = null
            else for (const [address, path] of addresses) blockbookAddresses.set(address, path)
          }
        } else {
          const readHistory = (reason: ProviderRefreshReason) => withTimeout(
            pioneer.GetTransactionHistory(
              { queries: [{ pubkey: query.pubkey, caip: query.caip }], ...paidProviderRefreshOptions(reason) },
              options.forceRefresh ? { forceRefresh: true } : undefined,
            ),
            PIONEER_TIMEOUT_MS,
            `GetTransactionHistory(${chain.symbol}:${query.label})`,
          )
          let resp: any
          try {
            resp = await readHistory(options.refreshReason ?? 'manual')
          } catch (error) {
            // An automatic read finds the gateway's snapshot expired. A pushed deposit must not wait for the user to
            // open the wallet: do the one open the server asks for (bounded per wallet), then read as before.
            if (!isColdProviderCache(error) || (options.refreshReason ?? 'manual') !== 'automatic' || !coldCacheEscalation(`${params.scope.deviceId}:${params.scope.walletId}`)) throw error
            console.log(`[history] ${chain.id}: provider snapshot expired, opening the wallet once to refresh it`)
            resp = await readHistory('wallet-open')
          }
          ;({ txs, partial } = unwrapHistory(resp))
          if (partial) chainResult.partial = true
        }
        chainResult.queries.push({
          label: query.label,
          pubkeyPreview: previewKey(query.pubkey),
          path: query.path,
          scriptType: query.scriptType,
          txs: txs.length,
        })
        chainResult.txs += txs.length

        const transfers = historyTokenTransfers(txs, chain, query.pubkey)
        // A token log can arrive before the native transaction. Its sender
        // isn't necessarily the fee payer. Keep the native row in either order.
        const nativeRows = new Map<string, any>()
        if (transfers.size) {
          for (const tx of txs) {
            const id = historyTxId(tx)
            if (transfers.has(id) && !nativeRows.has(id) && tx.type !== 'token_transfer' && !tokenTransferMeta(tx, chain).assetCaip) {
              nativeRows.set(id, tx)
            }
          }
        }
        for (const tx of txs) {
          const txid = historyTxId(tx)
          if (!txid) {
            chainResult.skippedNoTxid++
            continue
          }
          if (seenTxids.has(txid)) {
            chainResult.skippedDuplicate++
            continue
          }
          seenTxids.add(txid)
          if (btcRows) btcRows.push({ tx, txid, partial, queryPubkey: query.pubkey })
          else writeRow(nativeRows.get(txid) ?? tx, txid, partial, query.pubkey, { tokenTransfers: transfers.get(txid) })
        }
      }

      if (btcRows?.length) {
        const pioneerSources = btcBackend?.kind === 'pioneer' ? pioneerBtcFlowSources(pioneer, chain.networkId) : null
        const walletXpubs = params.btcWalletXpubs?.() ?? null
        const scanned = new Set(queries.map(query => utxoDiscoveryKey(query.pubkey, query.scriptType)))
        const { resolutions, deferred, deferredCandidates, own, missing } = await resolveBtcFlows({
          candidates: btcRows.map(({ tx, txid }) => ({
            txid,
            confirmed: typeof tx.confirmations === 'number' && tx.confirmations > 0,
            serverProof: verifiedNativeReceive(tx, chain.caip),
            detail: tx.detail,
            recency: Number(tx.blockHeight || tx.block_height || tx.height) || normalizeTimestamp(tx),
          })),
          // Unknown xpubs (none passed, or a saved account failed to load): stored proofs are kept as they are.
          owners: walletXpubs?.length ? btcOwnershipKey(walletXpubs.map(xpub => xpub.pubkey)) : null,
          accountsComplete: !!walletXpubs?.length && walletXpubs.every(xpub => scanned.has(xpub.pubkey)),
          ownership: async () => pioneerSources ? pioneerSources.ownership(walletXpubs!) : blockbookAddresses,
          lookup: pioneerSources?.lookup,
          stored: dryRun ? undefined : txid => getApiLogScanMeta(txid, params.scope.deviceId, params.scope.walletId),
          isCurrent: params.isCurrent,
        })
        const missingLine = btcFlowMissingSummary(missing)
        if (missingLine) console.warn(`[history] bitcoin: ${missingLine}`)
        if (deferred) console.log(`[history] bitcoin: ${deferred} transaction amount(s) left for the next scan (lookup limit)`)
        for (const { tx, txid, partial, queryPubkey } of btcRows) writeRow(tx, txid, partial, queryPubkey, { flow: resolutions.get(txid) || { kind: 'unknown' } })
        if (deferredCandidates.length && own && pioneerSources && params.btcContinue && walletXpubs?.length) {
          const byTxid = new Map(btcRows.map(row => [row.txid, row]))
          params.btcContinue({
            candidates: deferredCandidates,
            own,
            owners: btcOwnershipKey(walletXpubs.map(xpub => xpub.pubkey)),
            lookup: pioneerSources.lookup,
            write: (txid, resolution) => {
              const row = byTxid.get(txid)
              return row ? writeRow(row.tx, txid, row.partial, row.queryPubkey, { flow: resolution, continuation: true }) : undefined
            },
          })
        }
      }
    } catch (err: any) {
      chainResult.error = err?.message || String(err)
      result.totals.failedChains++
    }
    if (chainResult.error) delete chainResult.partial
    else if (chainResult.partial) result.totals.partialChains++

    result.totals.txs += chainResult.txs
    result.totals.inserted += chainResult.inserted
    result.totals.updated += chainResult.updated
    result.totals.skippedNoTxid += chainResult.skippedNoTxid
    result.totals.skippedDuplicate += chainResult.skippedDuplicate
    result.chains.push(chainResult)
  }

  if (collected) result.rows = collected
  return result
}
