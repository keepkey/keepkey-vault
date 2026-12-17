import { useEffect, useState } from 'react'
import { marketPriceUsd } from '../../shared/market-price'
import { rpcRequest } from '../lib/rpc'

export { nativePriceFromBalance } from '../../shared/market-price'

/** Use the portfolio quote first. If missing, request only the public asset
 * identifier. A delayed result for a different asset must never be reused. */
export function useMarketPrice(caip?: string, portfolioPrice = 0): number {
  const [quote, setQuote] = useState<{ caip: string; price: number }>()
  const known = marketPriceUsd(portfolioPrice)
  const missing = known ? undefined : caip
  useEffect(() => {
    if (!missing) return
    let cancelled = false
    setQuote(undefined)
    rpcRequest('getMarketData', { caips: [missing] }, 15000)
      .then(result => {
        if (!cancelled) setQuote({ caip: missing, price: marketPriceUsd(result, missing) })
      })
      .catch(() => {}) // Offline and unpriced assets still support native entry.
    return () => { cancelled = true }
  }, [missing])
  return known || (quote && caip === quote.caip ? quote.price : 0)
}
