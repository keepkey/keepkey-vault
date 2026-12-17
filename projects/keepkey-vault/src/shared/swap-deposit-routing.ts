/** Nu7 PCZT output admission supports pay-to-address scripts. Swap routing
 * instructions require OP_RETURN, which the current hardware path cannot sign. */
export const ZCASH_SWAP_MEMO_UNSUPPORTED = 'This Zcash swap route requires an on-chain routing memo, which this KeepKey Desktop/firmware combination cannot send. Choose a memo-free route or another source asset.'

// Pioneer can return a direct integration or a swapper behind an aggregator.
export function isNearIntentsRoute(route: { swapper?: string; integration?: string }): boolean {
  // Keep the accepted labels in sync with the provider badge. A provider
  // name only selects the verification path. It is never proof of identity.
  return [route.swapper, route.integration].some(label => typeof label === 'string' &&
    /^(near|nearintents|near1click)$/.test(label.toLowerCase().replace(/[\s_.-]/g, '')))
}

/** Source chains whose NEAR Intents deposit is a plain transfer to a registered
 * address. These namespaces have native/token transfer builders; EVM deposits
 * use a prebuilt transaction instead. getSwapQuote verifies the refund address
 * for exactly this set, so a namespace added here is covered there too. */
export function isNearIntentsPlainDepositSource(fromCaip: string): boolean {
  return /^(bip122|solana|ripple|tron):/.test(fromCaip)
}

/** A plain transfer is executable only for providers that registered the
 * destination off chain. Keep parser, preview and execution on the same rule. */
export function isPlainSwapDeposit(params: {
  fromCaip: string; inboundAddress?: string; memo?: string; swapper?: string; integration?: string
}): boolean {
  if (!params.inboundAddress || params.memo) return false
  if (params.swapper === 'Chainflip') return params.fromCaip.startsWith('bip122:')
  if (!isNearIntentsRoute(params)) return false
  // Unsupported namespaces never fall through.
  return isNearIntentsPlainDepositSource(params.fromCaip)
}
