import type { BtcAddressIndices, BtcBackendKind } from './types'
import { isAccountIndex } from '../../shared/bip32-account'

/** Parse Blockbook/Pioneer address tokens into the first indexes after the
 * highest used receive and change addresses. Malformed paths never advance an
 * index. This is intentionally pure so the privacy-critical selection rule can
 * be exhaustively fixture-tested without a network client. */
export function addressIndicesFromTokens(tokens: unknown, source: BtcBackendKind): BtcAddressIndices {
  let maxReceive = -1
  let maxChange = -1

  if (Array.isArray(tokens)) {
    for (const token of tokens) {
      if (!token || typeof token !== 'object') continue
      const { path, transfers } = token as { path?: unknown; transfers?: unknown }
      if (typeof path !== 'string' || Number(transfers) <= 0) continue
      const match = /(?:^|\/)([01])\/(\d+)$/.exec(path)
      if (!match) continue
      const index = Number(match[2])
      // An index from 2^31 up is not a real unhardened address (audit v6 H8).
      if (!isAccountIndex(index)) continue
      if (match[1] === '0') maxReceive = Math.max(maxReceive, index)
      else maxChange = Math.max(maxChange, index)
    }
  }

  return {
    receiveIndex: maxReceive + 1,
    changeIndex: maxChange + 1,
    discoveryAvailable: true,
    source,
  }
}

/**
 * Whether an xpub's address list is complete, from the answer's own counts. A used
 * xpub must list at least `usedTokens` addresses with transfers. A never-used one has
 * none, and the indexer then reports its whole look-ahead list as `usedTokens`: that
 * is complete only when it says it has no transactions (`txs` 0) and lists them all.
 * No used address with transactions, or without `txs`, is not proven.
 */
export function usedTokenListComplete(data: any, tokens: any[]): boolean {
  const used = tokens.filter(token => Number(token?.transfers) > 0).length
  const usedTokens = typeof data?.usedTokens === 'number' ? data.usedTokens : undefined
  if (used === 0) return data?.txs != null && Number(data.txs) === 0 && (usedTokens === undefined || tokens.length >= usedTokens)
  return usedTokens === undefined || used >= usedTokens
}
