import type { TokenBalance } from './types'

/**
 * KEEPKEY-279: a Solana portfolio read can come back "confirmed" with SOL and
 * no SPL tokens when the provider's token-account read failed (the gateway
 * skips a failed getTokenAccountsByOwner silently). Taken at face value, USDC
 * (with its mint and decimals) vanished from Portfolio and Send.
 *
 * A held SPL token the read left out is therefore checked on chain before it is
 * dropped: still held → kept at the on-chain amount; on-chain zero → dropped
 * (really gone, no zombie token); the check itself failed → the last verified
 * row is kept and reported as unverified.
 */

const SPL_CAIP = /^solana:[^/]+\/(?:token|spl):([1-9A-HJ-NP-Za-km-z]{32,44})$/

export const splMint = (caip: string | undefined): string | undefined => SPL_CAIP.exec(caip || '')?.[1]

export async function retainHeldSplTokens(
	previous: TokenBalance[] | undefined,
	incoming: TokenBalance[] | undefined,
	readOnChain: (mint: string) => Promise<{ amount: string; decimals: number }>,
): Promise<{ tokens: TokenBalance[] | undefined; keptUsd: number; unverified: string[] }> {
	const present = new Set((incoming || []).map(token => splMint(token.caip)).filter(Boolean))
	const kept: TokenBalance[] = []
	const unverified: string[] = []
	for (const token of previous || []) {
		const mint = splMint(token.caip)
		if (!mint || present.has(mint) || !(Number(token.balance) > 0)) continue
		present.add(mint)
		try {
			const direct = await readOnChain(mint)
			const amount = Number(direct.amount)
			if (!(amount > 0)) continue
			kept.push({ ...token, balance: direct.amount, decimals: direct.decimals, balanceUsd: amount * (token.priceUsd || 0) })
		} catch {
			kept.push(token)
			unverified.push(token.caip)
		}
	}
	const tokens = kept.length ? [...(incoming || []), ...kept] : incoming
	return { tokens, keptUsd: kept.reduce((sum, token) => sum + (token.balanceUsd || 0), 0), unverified }
}
