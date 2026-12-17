import { normalizeAssetCaip } from '../shared/balance-reconciliation'
import type { ChainBalance, RecentActivity } from '../shared/types'

/**
 * KEEPKEY-305 (missing receipt): EVM history reads are cache-only unless the user
 * opens the wallet or refreshes, and the gateway's realtime monitor never polls
 * EVM addresses. A token that arrived after the cached history page therefore had
 * a balance but no Activity row until a manual scan. When a confirmed balance
 * read shows a token balance change on an EVM chain and Activity has nothing that
 * explains it, run ONE manual-policy history scan for that chain.
 */

/** Raw token balances by lowercased CAIP; zero balances are left out. */
function tokenBalances(balance: Pick<ChainBalance, 'tokens'> | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const token of balance?.tokens || []) {
    if (!token?.caip || token.type === 'native') continue
    const raw = String(token.balance).trim()
    if (!/^\d+(?:\.\d+)?$/.test(raw)) continue
    const [whole, fraction = ''] = raw.split('.')
    const unit = whole.replace(/^0+(?=\d)/, '')
    const sub = fraction.replace(/0+$/, '')
    if (unit !== '0' || sub) out.set(normalizeAssetCaip(token.caip), sub ? unit + '.' + sub : unit)
  }
  return out
}

/** The CAIPs whose balance differs between two snapshots (new, gone or changed). */
export function changedTokenCaips(previous: Pick<ChainBalance, 'tokens'> | undefined, next: Pick<ChainBalance, 'tokens'>): string[] {
  const before = tokenBalances(previous), after = tokenBalances(next)
  const changed = new Set<string>()
  for (const [caip, amount] of after) if (!before.has(caip) || before.get(caip) !== amount) changed.add(caip)
  for (const caip of before.keys()) if (!after.has(caip)) changed.add(caip)
  return [...changed].sort()
}

/** Identifies one token state of a chain, so the same change never triggers twice. */
function tokenSignature(balance: Pick<ChainBalance, 'tokens'>): string {
  return [...tokenBalances(balance)].sort(([a], [b]) => a.localeCompare(b)).map(([caip, amount]) => `${caip}=${amount}`).join(',')
}

/** Clock skew and block time between a tx and the balance read that first saw it. */
export const ACTIVITY_MATCH_SLACK_MS = 10 * 60_000

/**
 * Whether Activity already explains a token change since `since`: a row on the
 * chain at or after the previous snapshot that is not a verified native receive
 * (that one moved the chain coin, not a token) and that reached the chain.
 */
export function activityExplainsChange(rows: RecentActivity[], chain: { id: string; symbol?: string }, since: number, changed?: Iterable<string>): boolean {
  // In-app rows can lack chainId and carry only the chain symbol.
  const candidates = rows.filter(row => (row.chainId ? row.chainId === chain.id : !!chain.symbol && row.chain === chain.symbol) && Number.isFinite(row.createdAt) && row.createdAt >= since - ACTIVITY_MATCH_SLACK_MS
    && (row.status === 'broadcast' || row.status === 'completed')
    && !(row.type === 'receive' && row.nativeReceiveVerified === true))
  if (!changed) return candidates.length > 0
  // One receipt can only explain a change in that same asset. A row with
  // no token identity warrants the extra scan rather than hiding a receipt.
  const assets = new Set(candidates.map(row => normalizeAssetCaip(row.assetCaip)).filter(Boolean))
  return [...changed].every(caip => assets.has(caip))
}

type Observed = { previous: ChainBalance | undefined; next: ChainBalance }
type Pending = { changed: Set<string>; scope: string; signature: string; since: number; timer: ReturnType<typeof setTimeout> }

export function createTokenChangeRescan(deps: {
  /** The chain's symbol when it is an EVM chain, else undefined. */
  evmChainSymbol: (chainId: string) => string | undefined
  /** Wallet/session identity: a scan is never run for a wallet that is no longer current. */
  scopeKey: () => string | null
  recentActivity: (chainId: string) => RecentActivity[]
  /** The existing per-chain history scan, with the manual (on-demand) provider policy. */
  scan: (chainId: string) => Promise<unknown>
  delayMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  log?: (message: string) => void
}) {
  const setTimer = deps.setTimer ?? setTimeout
  const clearTimer = deps.clearTimer ?? clearTimeout
  const delayMs = deps.delayMs ?? 5_000
  const pending = new Map<string, Pending>()
  /** The last token state already handled per chain (scope-qualified). */
  const handled = new Map<string, string>()

  function fire(chainId: string) {
    const entry = pending.get(chainId)
    pending.delete(chainId)
    if (!entry || entry.scope !== deps.scopeKey()) return
    const key = `${entry.scope}:${chainId}`
    if (handled.get(key) === entry.signature) return
    handled.set(key, entry.signature)
    try { if (activityExplainsChange(deps.recentActivity(chainId), { id: chainId, symbol: deps.evmChainSymbol(chainId) }, entry.since, entry.changed)) return } catch { /* unreadable activity: scan */ }
    deps.log?.(`[token-change-rescan] ${chainId}: token balance changed with no activity row; one manual history scan`)
    deps.scan(chainId).catch(error => {
      if (handled.get(key) === entry.signature) handled.delete(key)
      deps.log?.(`[token-change-rescan] ${chainId} scan failed: ${error instanceof Error ? error.message : error}`)
    })
  }

  /** Called with each chain balance a confirmed read just wrote, and the snapshot it replaced. */
  function observe(rows: Observed[]) {
    const scope = deps.scopeKey()
    if (!scope) return
    for (const { previous, next } of rows) {
      const chainId = next?.chainId
      // No previous snapshot = first sight of this wallet: the wallet-open history read covers it.
      if (!chainId || !previous || previous.chainId !== chainId || !deps.evmChainSymbol(chainId)) continue
      const changed = new Set(changedTokenCaips(previous, next))
      if (!changed.size) continue
      const signature = tokenSignature(next)
      if (handled.get(`${scope}:${chainId}`) === signature) continue
      const prior = pending.get(chainId)
      if (prior) clearTimer(prior.timer)
      // Keep the earliest baseline while debouncing several reads of one change.
      const since = prior && prior.scope === scope ? Math.min(prior.since, previous.updatedAt ?? 0) : previous.updatedAt ?? 0
      if (prior?.scope === scope) for (const caip of prior.changed) changed.add(caip)
      pending.set(chainId, { changed, scope, signature, since, timer: setTimer(() => fire(chainId), delayMs) })
    }
  }

  function reset() {
    for (const entry of pending.values()) clearTimer(entry.timer)
    pending.clear(); handled.clear()
  }

  return { observe, reset }
}
