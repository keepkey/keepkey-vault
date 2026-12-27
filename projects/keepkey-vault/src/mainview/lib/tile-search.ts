/** What the "Add a tile" search finds. Pure, no I/O. */
import { CHAINS, type ChainDef } from '../../shared/chains'
import { validateAddress } from '../../shared/address-validation'
import { networkDisplayName, type AssetEntry } from '../../shared/swap-discovery'

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean)

/** True when every word of the query is somewhere in the text, in any order. */
export function matchesAll(query: string, ...text: Array<string | undefined>): boolean {
  const all = text.join(' ').toLowerCase()
  return words(query).every(word => all.includes(word))
}

/** "usdc base" finds USDC on Base. An exact symbol comes first, then one that
 *  starts with a word; within each, `entries` keeps the order it came in. */
export function searchTokens(entries: AssetEntry[], query: string): AssetEntry[] {
  const terms = words(query)
  if (!terms.length) return entries
  const ranked: AssetEntry[][] = [[], [], []]
  for (const entry of entries) {
    if (!matchesAll(query, entry.symbol, entry.name, networkDisplayName(entry.chainId), entry.caip)) continue
    const symbol = entry.symbol.toLowerCase()
    ranked[terms.includes(symbol) ? 0 : terms.some(term => symbol.startsWith(term)) ? 1 : 2].push(entry)
  }
  return ranked.flat()
}

/** Families whose addresses we can check. Anything else would match every text. */
const CHECKED = new Set<ChainDef['chainFamily']>(['utxo', 'evm', 'cosmos', 'xrp', 'solana', 'tron', 'ton'])

/** The networks a pasted address can be on, or why it is none: a mistyped one must not be saved. */
export function networksForAddress(text: string, chains: ChainDef[] = CHAINS): { chains: ChainDef[]; mistyped: boolean } {
  const address = text.trim()
  if (address.length < 25 || /\s/.test(address)) return { chains: [], mistyped: false }
  let mistyped = false
  const valid = chains.filter(chain => {
    if (chain.hidden || !CHECKED.has(chain.chainFamily)) return false
    const result = validateAddress(address, chain)
    if (result.error === 'invalidChecksum' || result.error === 'invalidEvmChecksum') mistyped = true
    return result.valid
  })
  return { chains: valid, mistyped: mistyped && !valid.length }
}
