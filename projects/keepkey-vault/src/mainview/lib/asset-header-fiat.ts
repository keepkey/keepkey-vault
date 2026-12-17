/**
 * The fiat figures beside the asset page's native balance. The chain's
 * balanceUsd includes its tokens, so next to "0 BNB" it read as the BNB's
 * value. The native amount gets the native value; the chain total shows only
 * when tokens make it differ, and then it is labelled as the total.
 */
export function assetHeaderFiat({ nativeBalanceUsd, chainTotalUsd, tokensUsd }: {
	/** Native-only USD from the balance row, when the backend sent it. */
	nativeBalanceUsd?: number
	/** The chain's USD total shown on the page (tokens included, spam excluded). */
	chainTotalUsd: number
	/** USD of the listed tokens. */
	tokensUsd: number
}): { nativeUsd: number | null; totalUsd: number | null } {
	const finite = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
	const nativeUsd = finite(nativeBalanceUsd) ? Math.max(0, nativeBalanceUsd)
		: tokensUsd <= 0 && finite(chainTotalUsd) ? Math.max(0, chainTotalUsd)
		: null
	const total = finite(chainTotalUsd) ? chainTotalUsd : 0
	// A cent of rounding is not a second figure.
	const totalUsd = total > 0 && (nativeUsd === null || Math.abs(total - nativeUsd) >= 0.005) ? total : null
	return { nativeUsd: nativeUsd !== null && nativeUsd > 0 ? nativeUsd : null, totalUsd }
}
