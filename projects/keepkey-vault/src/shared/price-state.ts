import type { PriceState, TokenBalance } from './types'

const PRICE_STATES = new Set<string>(['priced', 'indicative', 'unpriced', 'failed'])

/** A non-negative finite number, or undefined. Never turns a missing value into 0. */
function nonNegative(value: unknown): number | undefined {
	if (value === null || value === undefined || value === '') return undefined
	const n = Number(value)
	return Number.isFinite(n) && n >= 0 ? n : undefined
}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined

/** The price fields of a gateway/Pioneer portfolio token entry.
 *  - A row without a known priceState is legacy: balanceUsd/priceUsd pass through
 *    as before and priceSource is 'pioneer-legacy'.
 *  - 'indicative' and 'unpriced' rows never carry a counted value: totals read
 *    balanceUsd only, so it is forced to 0 here.
 *  - 'failed' keeps the server's value (a stale priced value, or 0). */
export function tokenPriceFields(tok: any): Pick<TokenBalance,
	'balanceUsd' | 'priceUsd' | 'priceState' | 'priceSource' | 'priceReason' | 'liquidityUsd'
	| 'illiquid' | 'indicativePriceUsd' | 'indicativeValueUsd' | 'rawAmount' | 'scaledUiMultiplier'> {
	const priceState = PRICE_STATES.has(tok.priceState) ? tok.priceState as PriceState : undefined
	const counted = priceState !== 'indicative' && priceState !== 'unpriced'
	const indicative = tok.illiquid === true || priceState === 'indicative'
	const liquidityUsd = nonNegative(tok.liquidityUsd)
	const priceReason = text(tok.priceReason)
	const rawAmount = typeof tok.rawAmount === 'string' && /^\d+$/.test(tok.rawAmount) ? tok.rawAmount : undefined
	const scaledUiMultiplier = nonNegative(tok.scaledUiMultiplier)
	return {
		balanceUsd: counted ? Number(tok.valueUsd ?? 0) : 0,
		priceUsd: counted ? Number(tok.priceUsd ?? 0) : 0,
		...(priceState ? { priceState } : {}),
		priceSource: priceState ? text(tok.priceSource) : 'pioneer-legacy',
		...(priceReason ? { priceReason } : {}),
		...(liquidityUsd !== undefined ? { liquidityUsd } : {}),
		...(tok.illiquid === true ? { illiquid: true } : {}),
		...(indicative ? { indicativePriceUsd: nonNegative(tok.indicativePriceUsd) ?? 0, indicativeValueUsd: nonNegative(tok.indicativeValueUsd) ?? 0 } : {}),
		...(rawAmount ? { rawAmount } : {}),
		...(scaledUiMultiplier ? { scaledUiMultiplier } : {}),
	}
}

/** Shown as "No price": the gateway found none, or the lookup failed with no stale price. */
export function hasNoPrice(tok: Pick<TokenBalance, 'priceState' | 'balanceUsd'>): boolean {
	return tok.priceState === 'unpriced' || (tok.priceState === 'failed' && !((tok.balanceUsd ?? 0) > 0))
}
