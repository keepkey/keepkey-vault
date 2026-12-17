import type { TokenBalance } from './types'
import { normalizeAssetCaip } from './balance-reconciliation'

/** Custom tokens are local data: a saved token the gateway returns is stamped with the time it confirmed it, and a
 *  saved token the gateway leaves out keeps its last stored balance and stamp. Never invents a figure. */
export function withLocalTokens(
  previous: TokenBalance[] | undefined,
  incoming: TokenBalance[] | undefined,
  savedCaips: ReadonlySet<string>,
  confirmedAt: number | undefined,
): TokenBalance[] {
  const seen = new Set<string>()
  const out = (incoming ?? []).map(token => {
    const key = normalizeAssetCaip(token.caip)
    seen.add(key)
    if (!savedCaips.has(key)) return token
    if (confirmedAt === undefined) {
      return previous?.find(t => t.local && normalizeAssetCaip(t.caip) === key) ?? token
    }
    return { ...token, local: true, localUpdatedAt: confirmedAt }
  })
  for (const token of previous ?? []) {
    if (token.local && !seen.has(normalizeAssetCaip(token.caip)) && savedCaips.has(normalizeAssetCaip(token.caip))) out.push(token)
  }
  return out
}

export const savedCustomCaips = (tokens: Array<{ networkId: string; contractAddress: string }>): Set<string> =>
  new Set(tokens.map(t => normalizeAssetCaip(`${t.networkId}/erc20:${t.contractAddress}`)))
