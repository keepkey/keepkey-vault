/**
 * Whether the providers gave a token a real identity. A token they can't name
 * shows as a placeholder or as the start of its contract/mint (e.g. "2kma6V");
 * only such a token offers a rename on the asset page, plus one the user
 * already named (so the name can be changed or cleared).
 */
export type TokenIdentity = { caip?: string; symbol: string; name: string; customName?: boolean; providerSymbol?: string }

/** True when the gateway gave no real identity: no symbol, or a placeholder, or just the start of the contract/mint. */
export function genericTokenInfo(token: { caip?: string; symbol: string; name: string }): boolean {
	const id = (token.caip || '').split(':').pop() || ''
	return !token.symbol || token.symbol === '???' || !token.name || token.name === 'Unknown Token' || token.name === 'Solana token'
		|| (id.length > 6 && token.symbol === id.slice(0, 6))
}

/** The rename pencil: for a token without a provider name, or one that already carries the user's name. */
export function canRenameToken(token: TokenIdentity, localName?: string): boolean {
	if (localName === '') return genericTokenInfo({ ...token, symbol: token.providerSymbol ?? token.symbol })
	return !!token.customName || !!localName || genericTokenInfo(token)
}

/** An empty local override means the user cleared it before the next refresh. */
export function displayTokenSymbol(token: TokenIdentity, localName?: string): string {
	if (localName === undefined) return token.symbol
	return localName || token.providerSymbol || token.symbol
}
