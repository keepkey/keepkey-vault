/** The 7.17 alpha 1Click profile accepts only native ETH and this USDT on L1. */
export const ONE_CLICK_CAPABILITY = 37
export const ONE_CLICK_USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
export const ONE_CLICK_TOKENS = {
  eth: 'eip155:1/slip44:60',
  usdt: 'eip155:1/erc20:' + ONE_CLICK_USDT,
}
export function oneClickDirection(from: string, to: string): 'eth' | 'usdt' | undefined {
  from = from?.toLowerCase()
  to = to?.toLowerCase()
  if (from === ONE_CLICK_TOKENS.eth && to === ONE_CLICK_TOKENS.usdt) return 'eth'
  if (from === ONE_CLICK_TOKENS.usdt && to === ONE_CLICK_TOKENS.eth) return 'usdt'
}

/** The connected device advertises the wire operation. Version alone is insufficient. */
export function supportsOneClick(from: string, to: string, capabilities?: readonly number[]): boolean {
  return !!capabilities?.includes(ONE_CLICK_CAPABILITY) && !!oneClickDirection(from, to)
}

/** Only non-secret review information can leave the backend. The proof is
 * fetched independently again for signing and before any broadcast. */
export interface OneClickReview {
  proofHash: string
  expiresAt: number
  minimum: string
  amountOut: string
  withdrawFee?: string
  refundFee?: string
  slippageBps: number
}
