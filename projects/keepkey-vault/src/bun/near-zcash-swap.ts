import { evmAddressPath } from '../shared/chains'
import { NEAR_SWAP_ORDER_CAPABILITY, nearSwapAsset, supportsNearSwapOrder } from '../shared/near-swap-order'
import { isNearIntentsRoute } from '../shared/swap-deposit-routing'
import type { ExecuteSwapParams, SwapQuote, SwapQuoteParams } from '../shared/types'
import { requireOneClick } from './near-oneclick'
import { nearOrderSession, verifyNearSwapOrder, type NearUtxoPayout } from './near-swap-order'
import type { NearZcashReviewPhase } from './swap-quote-lease'
import type { ZcashTransparentDependencies } from './txbuilder/zcash-transparent'

/** Verify the very same status response as the refund and payout checks.
 * Only the digest and display terms go into the wallet-session quote lease. */
export function bindNearZcashOrder(params: SwapQuoteParams, quote: SwapQuote, status: unknown, slippageBps: number) {
  // Pioneer also exposes the plain UTXO deposit in its generic router field.
  // Accept that alias only when it matches the precise signed recipient.
  const deposit = quote.inboundAddress
  requireOneClick(isNearIntentsRoute(quote) && !quote.memo && !quote.relayTx && (!quote.router || quote.router === deposit) &&
    deposit && (!quote.nearIntentsDepositAddress || quote.nearIntentsDepositAddress === deposit) &&
    nearSwapAsset(params.fromCaip)?.chain.id === 'zcash', 'Unexpected Zcash deposit route')
  const { proofHash, expiresAt, amountOut, minimum, slippageBps: signedBps } = verifyNearSwapOrder(status, {
    fromCaip: params.fromCaip, toCaip: params.toCaip, from: params.fromAddress, recipient: params.toAddress,
    deposit, amount: params.amount, expectedOutput: quote.expectedOutput, pioneerQuote: true,
    minimum: quote.minimumOutputSource === 'quote' ? quote.minimumOutput : undefined, slippageBps,
  })
  quote.nearOrderReview = { proofHash, expiresAt, amountOut, minimum, slippageBps: signedBps }
  quote.expectedOutput = amountOut
  quote.minimumOutput = minimum
  quote.minimumOutputSource = 'quote'
}

export function nearZcashPlan(params: ExecuteSwapParams, from: string, recipient: string, context: {
  getDeviceCapabilities?: () => readonly number[] | undefined
  checkOneClickSession?: (phase?: NearZcashReviewPhase) => void
  nearPayoutEthAccount?: string | null
}, verifiedPayout?: NearUtxoPayout) {
  const pinned = params.nearOrderReview
  const route = isNearIntentsRoute(params) && params.fromChainId === 'zcash'
  const capable = () => context.getDeviceCapabilities?.()?.includes(NEAR_SWAP_ORDER_CAPABILITY)
  if (!pinned && !(route && capable())) return
  requireOneClick(route && pinned && capable() && !params.oneClickReview && !params.memo &&
    (!params.router || params.router === params.inboundAddress) &&
    !params.relayTx && !params.runtimeProvider && params.expectedOutput === pinned.amountOut &&
    nearSwapAsset(params.fromCaip)?.chain.id === 'zcash' && supportsNearSwapOrder(params.fromCaip, params.toCaip),
    'A signed Zcash order and a compatible KeepKey are required')
  const expected = {
    fromCaip: params.fromCaip, toCaip: params.toCaip, from, recipient, deposit: params.inboundAddress,
    amount: params.amount, expectedOutput: pinned.amountOut, minimum: pinned.minimum, slippageBps: pinned.slippageBps,
  }
  const { prepare, refresh } = nearOrderSession(expected, pinned, capable, context.checkOneClickSession)
  // Only claim a device path if it is the active wallet's verified address.
  // For external recipients firmware requires a separate payout review.
  const payoutAddressN = nearSwapAsset(params.toCaip)?.chain.chainFamily === 'evm' &&
    context.nearPayoutEthAccount?.toLowerCase() === recipient.toLowerCase() ? evmAddressPath(0) : undefined
  const payment = (zatoshis: bigint, sent: () => void): NonNullable<ZcashTransparentDependencies['nearOrder']> => ({
    deposit: expected.deposit, refund: from, zatoshis,
    async prepare() {
      return { ...await prepare(sent), payoutAddressN, ...verifiedPayout }
    },
  })
  return { payment, refresh, proofHash: pinned.proofHash }
}
