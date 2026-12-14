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
