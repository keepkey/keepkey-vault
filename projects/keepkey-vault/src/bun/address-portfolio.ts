import type { TokenBalance } from '../shared/types'
import { ALL_EVM, type AddressHolding, type AddressPortfolio } from '../shared/dashboard-tiles'
import { normalizeAssetCaip } from '../shared/balance-reconciliation'
import { categorizeTokens } from '../shared/spamFilter'

type Chain = { id: string; caip: string; networkId: string; symbol: string; coin: string; chainFamily: string; hidden?: boolean }
type Defi = { displayName?: string; protocol?: string; networkId: string; balanceUsd: number; illiquid?: boolean; icon?: string }
export type AddressSnapshot = { entries: any[]; defi: Defi[]; failed: boolean }

const MAX_HOLDINGS = 40, FRESH_MS = 5 * 60_000

/** Where to look: the tile's own network, or every built-in EVM network for `eip155:*`. */
export function addressChains(networkId: string, chains: Chain[]): Chain[] {
  if (networkId === ALL_EVM) return chains.filter(c => c.chainFamily === 'evm' && !c.hidden && !c.id.startsWith('evm-custom-'))
  const own = chains.find(c => c.networkId === networkId && !c.hidden) ?? chains.find(c => c.networkId === networkId)
  return own ? [own] : []
}

/** One address's coins, trusted tokens and DeFi, largest first. Spam and pool-priced tokens are left out, as in the wallet's own totals. */
export function buildAddressPortfolio(chains: Chain[], snapshots: AddressSnapshot[], parseToken: (entry: any) => TokenBalance, isToken: (entry: any) => boolean, overrides: Map<string, 'visible' | 'hidden'>, asOf: number): AddressPortfolio {
  const byNetwork = new Map(chains.map(c => [c.networkId.toLowerCase(), c])), natives = new Map<string, AddressHolding>(), tokens = new Map<string, TokenBalance>()
  for (const entry of snapshots.flatMap(s => s.entries)) {
    const chain = byNetwork.get(String(entry?.caip || '').split('/')[0].toLowerCase()), amount = Number(entry?.balance)
    if (!chain || !Number.isFinite(amount) || amount <= 0) continue
    // The request named one address, so a repeated row is the same holding, not a second one.
    if (isToken(entry)) { const tok = parseToken(entry), key = normalizeAssetCaip(tok.caip); if (!tokens.has(key)) tokens.set(key, tok) }
    else if (!natives.has(chain.id)) natives.set(chain.id, { caip: chain.caip, symbol: chain.symbol, name: chain.coin, networkId: chain.networkId, amount: String(entry.balance), usd: Number(entry.valueUsd) || 0 })
  }
  const { clean, unpriced } = categorizeTokens([...tokens.values()], overrides)
  const holdings: AddressHolding[] = [
    ...natives.values(),
    ...[...clean, ...unpriced].map(t => ({ caip: t.caip, symbol: t.symbol, name: t.name, networkId: byNetwork.get(t.caip.split('/')[0].toLowerCase())!.networkId, amount: t.balance, usd: Number(t.balanceUsd) || 0, ...(t.icon ? { icon: t.icon } : {}) })),
    ...snapshots.flatMap(s => s.defi).filter(d => !d.illiquid && Number(d.balanceUsd) >= 0.01 && byNetwork.has(String(d.networkId).toLowerCase()))
      .map(d => ({ symbol: d.displayName || d.protocol || 'DeFi', name: d.protocol || '', networkId: byNetwork.get(d.networkId.toLowerCase())!.networkId, usd: d.balanceUsd, defi: true, ...(d.icon ? { icon: d.icon } : {}) })),
  ].sort((a, b) => b.usd - a.usd)
  return { usd: holdings.reduce((sum, h) => sum + h.usd, 0), holdings: holdings.slice(0, MAX_HOLDINGS), count: holdings.length, incomplete: snapshots.some(s => s.failed), asOf }
}

/** Keeps each address for five minutes and shares a read in flight, so a dashboard of tiles stays cheap. */
export function createAddressPortfolioReader(read: (networkId: string, address: string) => Promise<AddressPortfolio>, now = Date.now) {
  const kept = new Map<string, AddressPortfolio>(), running = new Map<string, Promise<AddressPortfolio>>()
  return (networkId: string, address: string, force = false): Promise<AddressPortfolio> => {
    const key = `${networkId}|${networkId.startsWith('eip155:') ? address.toLowerCase() : address}`, last = kept.get(key)
    if (last && !force && !last.incomplete && now() - last.asOf < FRESH_MS) return Promise.resolve(last)
    let job = running.get(key)
    if (!job) {
      job = read(networkId, address).then(next => {
        // A read that got nothing back must not replace a good one.
        if (next.incomplete && last && !next.holdings.length) return last
        kept.set(key, next); return next
      }).finally(() => running.delete(key))
      running.set(key, job)
    }
    return job
  }
}
