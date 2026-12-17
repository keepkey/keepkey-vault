import type { ChainBalance } from './types'

/** Extract a USD quote from every GetMarketInfo response shape seen in production. */
export function marketPriceUsd(response: any, caip?: string): number {
  // pioneer-client returns `{ data: result.body }`, while the HTTP body itself
  // is `{ data: [price], success: true }`. Unwrap those transport envelopes
  // before accepting either today's numeric row or the older object row.
  let row = response
  for (let depth = 0; depth < 3 && row && !Array.isArray(row) && typeof row === 'object' && 'data' in row; depth++) {
    row = row.data
  }
  if (caip && row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, caip)) row = row[caip]
  if (Array.isArray(row)) row = row[0]
  if (caip && row?.caip && row.caip !== caip) return 0
  const raw = typeof row === 'number' || typeof row === 'string'
    ? row
    : (row?.priceUsd ?? row?.price ?? row?.valueUsd ?? 0)
  if (typeof raw !== 'string' && typeof raw !== 'number') return 0
  const price = Number(raw)
  return Number.isFinite(price) && price > 0 ? price : 0
}

/** A total that includes tokens or DeFi positions cannot price the gas asset. */
export function nativePriceFromBalance(balance?: ChainBalance): number {
  if (!balance || balance.fiatValueState === 'unavailable') return 0
  const total = balance.nativeBalanceUsd ?? (balance.tokens?.length || balance.defiPositions?.length ? 0 : balance.balanceUsd)
  const units = Number(balance.balance)
  return units > 0 ? marketPriceUsd(total / units) : 0
}
