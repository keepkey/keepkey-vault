/** NFT cards as Desktop stores and shows them (KEEPKEY-215). */
export interface NftCard {
	networkId: string
	owner: string
	/** Solana mint, or EVM "<contract>:<tokenId>". */
	id: string
	contract?: string
	tokenId?: string
	standard: string
	name?: string
	symbol?: string
	collection?: string
	description?: string
	externalUrl?: string
	imageId?: string
	amount: string
	isSpam?: boolean
	meteora?: { position: string; pool: string; locked: boolean; valueUsd: number; tokens: Array<{ mint: string; symbol: string; amount: string; valueUsd: number }> }
	/** Added by hand: kept when a scan does not return it. */
	manual?: boolean
	/** A link the user typed for a hand-added NFT; shown as a link, never loaded by Desktop. */
	manualImageUrl?: string
}

/** The key hide / mark safe / rename use for an NFT (same tables as tokens). */
export const nftKey = (networkId: string, id: string) => `${networkId}/nft:${id}`.toLowerCase()

export interface NftView { items: NftCard[]; scannedAt: number | null; owner: string | null }
