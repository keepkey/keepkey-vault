/**
 * Token filter — discovery-list based.
 * Any token whose CAIP is not in the pioneer-discovery catalog is treated as
 * unknown/spam and hidden. User overrides take absolute precedence.
 */

import type { TokenBalance } from './types'
import { hasNoPrice } from './price-state'
import { assetData } from '@pioneer-platform/pioneer-discovery'

// Build once at module load for O(1) lookups.
const _arr: Array<{ assetId: string }> = Array.isArray(assetData)
	? assetData
	: Object.values(assetData as object)
const DISCOVERY_SET = new Set<string>(_arr.map(a => a.assetId.toLowerCase()))

// Gateway-native ledger tokens (exact CAIP, case-sensitive). Shown whatever their
// price state — HBD is unpriced by owner decision D6 and shows "No price".
const LEDGER_TOKENS = new Set(['hive:beeab0de/token:HBD'])

// A priced token outside discovery is only trusted when the price came from an
// exact-contract listing. Any other priced source (pools, aggregators) goes to
// review, outside totals (D13). Names are the gateway's priceSource values
// (gateway container/src/pricing/sources.ts and token-price.ts).
const TRUSTED_PRICE_SOURCES = new Set(['coingecko-mapping', 'coingecko-token-price'])

export type SpamLevel = 'confirmed' | 'possible' | null

export interface SpamResult {
	isSpam: boolean
	level: SpamLevel
	reason: string
}

/**
 * Returns whether a token should be hidden.
 * User overrides (from token_visibility DB table) take absolute precedence.
 * All other tokens are checked against the discovery catalog.
 */
export function detectSpamToken(
	token: TokenBalance,
	userOverride?: 'visible' | 'hidden' | null,
): SpamResult {
	if (userOverride === 'visible') return { isSpam: false, level: null, reason: 'User marked as safe' }
	if (userOverride === 'hidden') return { isSpam: true, level: 'confirmed', reason: 'User marked as hidden' }

	const caip = (token.caip || '').toLowerCase()
	if (!caip) return { isSpam: false, level: null, reason: 'No CAIP' }

	// Synthetic tokens injected by the vault that will never appear in the discovery catalog.
	if (caip.includes('/orchard:')) return { isSpam: false, level: null, reason: 'Synthetic shielded token' }
	if (LEDGER_TOKENS.has(token.caip)) return { isSpam: false, level: null, reason: 'Native ledger token' }

	// THORChain/Maya bank-module tokens (TCY, RUJI, secured assets) use a
	// `/denom:` caip. They're protocol-defined assets — not arbitrarily
	// deployable like ERC-20s, so a counterfeit "TCY" can't exist. The discovery
	// catalog doesn't list them yet; allowlist them so they aren't flagged spam.
	if (caip.includes('/denom:') && (caip.startsWith('cosmos:thorchain-') || caip.startsWith('cosmos:mayachain-'))) {
		return { isSpam: false, level: null, reason: 'THORChain/Maya native bank token' }
	}

	// Discovery emits BSC tokens as /bep20:; Pioneer portfolio returns /erc20: for the same assets.
	const lookupCaip = caip.replace(/^eip155:56\/erc20:/, 'eip155:56/bep20:')
	if (DISCOVERY_SET.has(lookupCaip)) return { isSpam: false, level: null, reason: 'In discovery catalog' }

	// Not in discovery. Only a gateway price state can lift that; legacy rows stay spam.
	// Indicative and pool-priced rows are shown but stay suspect ('possible'): a thin
	// pool is exactly what a fake "USDT" airdrop has.
	if (token.priceState === 'indicative') return { isSpam: true, level: 'possible', reason: 'Indicative price, not in discovery' }
	if (token.priceState === 'priced') {
		return TRUSTED_PRICE_SOURCES.has(token.priceSource ?? '')
			? { isSpam: false, level: null, reason: 'Priced by exact contract' }
			: { isSpam: true, level: 'possible', reason: 'Priced from a pool, not in discovery: review' }
	}
	return { isSpam: true, level: 'confirmed', reason: 'Not in discovery catalog' }
}

/**
 * Split a token array into buckets. Only `clean` is counted in totals.
 * - spam: confirmed spam, auto-hidden. A token the user marked safe is always clean.
 * - review: priced from a pool but not in discovery; shown outside totals.
 * - indicative: a thin-market price; shown as "≈ $X", never counted.
 * - unpriced: no price (or a failed lookup with no stale price); shown as "No price".
 * - zeroValue: priced at 0. A legacy row (no priceState) buckets as it always has:
 *   balanceUsd > 0 (or an illiquid indicative value) is clean, otherwise zeroValue.
 */
export function categorizeTokens(
	tokens: TokenBalance[],
	overrides?: Map<string, 'visible' | 'hidden'>,
) {
	const clean: TokenBalance[] = []
	const spam: TokenBalance[] = []
	const zeroValue: TokenBalance[] = []
	const indicative: TokenBalance[] = []
	const unpriced: TokenBalance[] = []
	const review: TokenBalance[] = []

	for (const t of tokens) {
		const override = overrides?.get((t.caip || '').toLowerCase()) ?? null
		// Marked safe means shown, even with no price (a game token, a new listing).
		if (override === 'visible') { clean.push(t); continue }
		const result = detectSpamToken(t, override)

		if (result.isSpam && result.level === 'confirmed') {
			spam.push(t)
		} else if (t.priceState === 'indicative') {
			indicative.push(t)
		} else if (result.isSpam) {
			review.push(t)
		} else if (hasNoPrice(t)) {
			unpriced.push(t)
		} else if ((t.balanceUsd ?? 0) === 0 && !(t.illiquid && (t.indicativeValueUsd ?? 0) > 0)) {
			zeroValue.push(t)
		} else {
			clean.push(t)
		}
	}

	return { clean, spam, zeroValue, indicative, unpriced, review }
}
