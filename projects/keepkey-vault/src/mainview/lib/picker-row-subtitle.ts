/**
 * The quiet line under an asset row in the swap picker.
 *
 * In a list of one network (the TO step's "Assets on <Chain>", or the FROM list
 * filtered to one network) the chain is already said twice — by the header and
 * by the badge on every logo — so the row leaves it out, and a token name that
 * merely repeats it ("Binance Bridged USDT BNB Smart Chain", "USDC on Base", "DAI (Base)")
 * loses that tail. A list across networks keeps the chain on every row: there
 * it is what tells two USDTs apart.
 */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "USDC on Base" / "USDC Base" / "USDC (Base)" → "USDC" for chainName "Base"; anything else unchanged. */
export function stripChainSuffix(name: string, chainName: string): string {
	const chain = chainName.trim()
	if (!chain) return name
	const stripped = name.replace(new RegExp(`\\s+(?:(?:on\\s+)?${escapeRe(chain)}|\\(${escapeRe(chain)}\\))\\s*$`, 'i'), '').trim()
	return stripped || name
}

export function pickerRowSubtitle({ name, chainName, kind, singleChain }: {
	name: string
	chainName: string
	/** "native" or "token", already translated. */
	kind: string
	/** Every row of the list is on this one network. */
	singleChain: boolean
}): string {
	if (!singleChain) {
		// "ETH · Base · native", never "Base · Base": the name is left out when it is the network's.
		return [name !== chainName ? name : null, chainName, kind].filter(Boolean).join(' · ')
	}
	const shown = name === chainName ? '' : stripChainSuffix(name, chainName)
	return [shown || null, kind].filter(Boolean).join(' · ')
}
