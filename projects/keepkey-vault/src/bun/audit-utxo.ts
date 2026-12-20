import type { ChainDef } from '../shared/chains'
import type { AuditDerivedAddress, ChainBalance } from '../shared/types'
import { portfolioBalanceSyncState } from '../shared/balance-display-state'
import { pathToBip32 } from './chain-scan'
import { utxoDiscoveryKey } from './btc-backend/types'
import { confirmedPortfolioNativeMatches, type PortfolioKey } from './watch-only-portfolio'

type DerivedKey = PortfolioKey & { sourcePubkey: string }
type ScriptPath = { scriptType: string; path: number[] }
type Derive = (requests: { addressNList: number[]; coin: string; scriptType: string; curve: string }[]) => Promise<Array<{ xpub?: string } | null>>

export async function deriveUtxoKeys(chain: ChainDef, paths: ScriptPath[], derive: Derive): Promise<DerivedKey[]> {
  const rows = await derive(paths.map(sp => ({ addressNList: sp.path, scriptType: sp.scriptType, coin: chain.coin, curve: 'secp256k1' })))
  const keys = paths.map(({ scriptType, path }, i) => {
    const xpub = rows?.[i]?.xpub
    if (typeof xpub !== 'string' || !xpub.trim()) throw new Error('Incomplete account keys')
    return { chainId: chain.id, caip: chain.caip, symbol: chain.symbol, networkId: chain.networkId,
      pubkey: utxoDiscoveryKey(xpub, scriptType), sourcePubkey: xpub, path: pathToBip32(path), scriptType }
  })
  if (!keys.length || rows.length !== keys.length || new Set(keys.map(k => k.pubkey)).size !== keys.length) {
    throw new Error('Ambiguous account keys')
  }
  return keys
}

/** Validate the complete batch before the first write. The wallet can
 * change during the device prompt, including a same-handle passphrase switch. */
export async function trackUtxoKeys(chain: ChainDef, paths: ScriptPath[], deps: {
  derive: Derive
  isCurrentStandardWallet: () => boolean
  save: (key: DerivedKey) => void
}) {
  if (!deps.isCurrentStandardWallet()) throw new Error('Cannot save this wallet’s accounts')
  const keys = await deriveUtxoKeys(chain, paths, deps.derive)
  if (!deps.isCurrentStandardWallet()) throw new Error('Wallet changed while adding account')
  for (const key of keys) deps.save(key)
  return keys
}

type Snapshot = { entries: any[]; meta?: Parameters<typeof portfolioBalanceSyncState>[0] }
type Query = (owners: Array<{ caip: string; pubkey: string }>) => Promise<Snapshot>

/** A Bitcoin custom path and the path inspector both query one address.
 * Require the same owner and freshness evidence as an account scan. Only
 * a confirmed zero for that address may be displayed as empty. */
export function verifiedBitcoinAddressBalance(chain: ChainDef, address: string, { entries, meta }: Snapshot) {
  if (chain.id !== 'bitcoin' || !address.trim() || !Array.isArray(entries) || portfolioBalanceSyncState(meta) !== 'confirmed') return null
  // This is a single address query. No account breakdown is published.
  const key: PortfolioKey = { chainId: chain.id, caip: chain.caip, networkId: chain.networkId,
    symbol: chain.symbol, pubkey: address, path: '', scriptType: '' }
  const { aggregate } = confirmedPortfolioNativeMatches([key], entries, new Set())
  return aggregate ? { native: aggregate.balance, hasBalance: aggregate.balance !== '0' } : null
}

export async function auditUtxoAccount(chain: ChainDef, level: number, paths: ScriptPath[], derive: Derive, query: Query): Promise<AuditDerivedAddress> {
  // No single address or derivation path represents the sum of every script.
  const result: AuditDerivedAddress = {
    level, pathStr: `Account #${level} combined total`, address: '', symbol: chain.symbol,
    native: '', hasBalance: false, balanceError: true, explorerUrl: null,
  }
  try {
    const keys = await deriveUtxoKeys(chain, paths, derive)
    result.xpubs = keys.map(key => ({ xpub: key.sourcePubkey, scriptType: key.scriptType, pathStr: key.path }))
    const { entries, meta } = await query(keys.map(({ caip, pubkey }) => ({ caip, pubkey })))
    if (portfolioBalanceSyncState(meta) !== 'confirmed') return result
    const { aggregate } = confirmedPortfolioNativeMatches(keys, entries, new Set())
    if (!aggregate) return result
    result.xpubs.forEach((x, i) => { x.balance = aggregate.breakdown[i].balance })
    result.native = aggregate.balance
    result.hasBalance = result.native !== '0'
    result.balanceError = false
  } catch {
    // Keep the failed level visible. Provider and device errors can include private identifiers.
  }
  return result
}

/** Verify the actual refreshed chain breakdown, even for account zero which is
 * already tracked by default. Never treat the cache write as balance evidence. */
export function refreshedAccount(keys: PortfolioKey[], row: ChainBalance) {
  if (!keys.length || row.syncState !== 'confirmed' || row.txPending) return null
  const parts = keys.map(key => row.breakdown?.find(part => row.chainId === key.chainId
    && part.path === key.path && part.scriptType === key.scriptType && part.xpub === key.sourcePubkey))
  if (parts.some(part => !part)) return null
  return parts.map(part => ({ pathStr: part!.path, scriptType: part!.scriptType, balance: part!.balance }))
}

/** True only when the account key's own address list, as the provider returns
 * it for that xpub, contains this exact path with at least one transfer. A
 * branch total can't prove this: it may hold other coins while the found
 * address sits past the provider's gap limit and is never counted or spent. */
export function accountKeyCoversAddress(tokens: unknown, pathStr: string): boolean {
  if (!Array.isArray(tokens) || !pathStr) return false
  const norm = (p: string) => p.trim().replace(/h/g, "'")
  const want = norm(pathStr)
  return tokens.some(token => {
    if (!token || typeof token !== 'object') return false
    // The exact path and a transfer decide, never the spelling: Litecoin P2SH has two (3... and M...),
    // and a token's name can differ from its address field.
    const { path, transfers } = token as { path?: unknown; transfers?: unknown }
    return typeof path === 'string' && norm(path) === want && Number(transfers) > 0
  })
}

/** The account key (same script type and account path) a found address
 * belongs to, or null when the address is not on one of the tracked keys. */
export function accountKeyForAddress<K extends { path: string; scriptType: string }>(keys: K[], addressNList: number[], scriptType: string | undefined): K | null {
  if (addressNList.length !== 5 || !scriptType) return null
  const account = pathToBip32(addressNList.slice(0, 3))
  return keys.find(key => key.path === account && key.scriptType === scriptType) ?? null
}

export type AuditFind = { addressNList: number[]; scriptType: 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' }
const AUDIT_FIND_SCRIPTS = new Set(['p2pkh', 'p2sh-p2wpkh', 'p2wpkh'])

/** The find sent by the UI, checked before use: a full 5-level path of uint32 integers and a
 *  script type Audit checks. Anything else is rejected. */
export function assertAuditFind(find: unknown): AuditFind {
  const value = find as { addressNList?: unknown; scriptType?: unknown } | null
  const path = value?.addressNList
  const level = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff
  if (!value || typeof value !== 'object' || !Array.isArray(path) || path.length !== 5 || !path.every(level)
    || typeof value.scriptType !== 'string' || !AUDIT_FIND_SCRIPTS.has(value.scriptType)) {
    throw new Error('Invalid address to check')
  }
  return { addressNList: [...path] as number[], scriptType: value.scriptType as AuditFind['scriptType'] }
}

/** The address-list lookup gets its own deadline, well inside the UI's RPC timeout, so a slow
 *  provider ends as "couldn't confirm" (null), not as a generic timeout. */
export const AUDIT_ADDRESS_LOOKUP_TIMEOUT_MS = 20_000

/** Whether a found address is counted by its tracked account key: true or
 * false from the provider's address list, null when the lookup failed. */
export async function auditAddressCovered(
  keys: Array<PortfolioKey & { sourcePubkey: string }>,
  find: AuditFind,
  lookup: (discoveryKey: string) => Promise<{ tokens?: unknown; usedTokens?: number; txs?: number; totalPages?: number } | undefined>,
): Promise<boolean | null> {
  const key = accountKeyForAddress(keys, find.addressNList, find.scriptType)
  if (!key) return false
  let info: Awaited<ReturnType<typeof lookup>>
  try { info = await lookup(key.pubkey) } catch {
    // Chain id only: never the key or the address (a provider error can carry the request URL).
    console.warn(`[audit] ${key.chainId}: address list lookup failed`)
    return null
  }
  if (!info || !Array.isArray(info.tokens)) return null
  if (accountKeyCoversAddress(info.tokens, pathToBip32(find.addressNList))) return true
  // A hit is evidence even in a partial response. Absence requires a complete
  // list: count distinct used paths so duplicates cannot hide a missing path.
  if (info.totalPages != null && info.totalPages !== 1) return null
  const usedPaths = new Set<string>()
  for (const token of info.tokens) {
    const transfers = token?.transfers
    if (typeof token?.path !== 'string' || !token.path.trim() ||
      !/^[0-9]+$/.test(String(transfers))) return null
    if (Number(transfers) > 0) usedPaths.add(token.path.trim().replace(/h/g, "'"))
  }
  // Some providers include unused look-ahead addresses in usedTokens for
  // a never-used account. A contradictory or truncated count is still unknown.
  if (info.usedTokens != null && (!Number.isSafeInteger(info.usedTokens) || info.usedTokens < 0)) return null
  if (info.txs === 0 && usedPaths.size === 0) {
    return info.usedTokens == null || info.usedTokens <= info.tokens.length ? false : null
  }
  if (info.usedTokens !== usedPaths.size || (info.txs != null && info.txs > 0 && usedPaths.size === 0)) return null
  return false
}
