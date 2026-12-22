import { utils } from 'ethers'
import { evmAddressPath, zcashTransparentReceivePath } from '../shared/chains'
import { nearEthOrderDestination, supportsNearEthOrder } from '../shared/near-swap-order'
import { isNearIntentsRoute } from '../shared/swap-deposit-routing'
import type { ExecuteSwapParams, SwapQuote, SwapQuoteParams } from '../shared/types'
import { address, requireOneClick } from './near-oneclick'
import { fetchNearSwapOrder, nearOrderSession, type NearUtxoPayout } from './near-swap-order'
import type { SwapContext, SwapWallet } from './swap'

const identity = (deposit: string) => ({ address: deposit, network: 'eip155:1', verdict: 'verified' as const })

/** This profile only permits a direct, native Ethereum mainnet deposit. The
 * signed input is exact, even if the quote was originally requested via MAX. */
function payment(tx: { chainId?: number; to?: string; data?: string; value?: string } | undefined,
  deposit: string, amount: string) {
  requireOneClick(tx?.chainId === 1 && tx.data === '0x' && address(tx.to) === address(deposit) &&
    typeof tx.value === 'string' && /^(?:0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(tx.value) &&
    utils.parseUnits(amount, 18).eq(tx.value) && BigInt(tx.value) > 0n, 'Payment differs from the signed ETH deposit')
}

export async function bindNearEthOrder(params: SwapQuoteParams, quote: SwapQuote, slippageBps: number) {
  const tx = quote.relayTx
  requireOneClick(nearEthOrderDestination(params.fromCaip, params.toCaip) && isNearIntentsRoute(quote) &&
    tx?.isDepositChannel && !tx.serializedTx &&
    !quote.oneClickReview && !quote.router && !quote.memo, 'Expected a direct 1Click ETH payment')
  const deposit = tx.to
  // Some Pioneer responses omit the implicit network or supply a string ID.
  // Only normalize at quote intake. The signed origin and transaction must
  // independently resolve to Ethereum mainnet.
  const chainId: unknown = tx.chainId
  requireOneClick(chainId === undefined || chainId === 1 || chainId === '1' || chainId === '0x1',
    'Expected an Ethereum mainnet deposit')
  payment({ ...tx, chainId: 1, data: tx.data === '' ? '0x' : tx.data }, deposit, params.amount)
  for (const candidate of [quote.inboundAddress, quote.nearIntentsDepositAddress]) {
    requireOneClick(!candidate || address(candidate) === address(deposit), 'Conflicting deposit addresses')
  }
  requireOneClick(!quote.nearIntentsRefundTo || address(quote.nearIntentsRefundTo) === address(params.fromAddress),
    'Conflicting refund addresses')
  const { proofHash, expiresAt, amountOut, minimum, slippageBps: signedBps } = await fetchNearSwapOrder({
    fromCaip: params.fromCaip, toCaip: params.toCaip, from: params.fromAddress, recipient: params.toAddress,
    deposit, amount: params.amount, expectedOutput: quote.expectedOutput, pioneerQuote: true,
    minimum: quote.minimumOutputSource === 'quote' ? quote.minimumOutput : undefined, slippageBps,
  })
  quote.nearOrderReview = { proofHash, expiresAt, amountOut, minimum, slippageBps: signedBps }
  quote.inboundAddress = quote.nearIntentsDepositAddress = deposit
  quote.nearDepositIdentity = identity(deposit)
  quote.expectedOutput = amountOut
  quote.minimumOutput = minimum
  quote.minimumOutputSource = 'quote'
  // Build a native transfer from the checked terms. Do not inherit contract
  // metadata, gas overrides or an approval from an aggregator.
  quote.relayTx = { chainId: 1, to: deposit, value: tx.value, data: '0x', isDepositChannel: true, gasLimit: '21000' }
}

export function nearEthPlan(params: ExecuteSwapParams, from: string, recipient: string | undefined, ctx: SwapContext,
  verifiedPayout?: NearUtxoPayout) {
  const capable = () => supportsNearEthOrder(params.fromCaip, params.toCaip, ctx.getDeviceCapabilities?.())
  const pinned = params.nearOrderReview
  const near = isNearIntentsRoute(params)
  if (params.fromChainId === 'zcash') return
  if (!pinned && !(near && capable())) return
  requireOneClick(near && capable() && pinned && recipient && !params.oneClickReview &&
    params.fromChainId === 'ethereum' && params.toChainId === nearEthOrderDestination(params.fromCaip, params.toCaip) &&
    params.relayTx?.isDepositChannel && !params.relayTx.serializedTx && !params.router && !params.memo &&
    !params.runtimeProvider && params.expectedOutput === pinned.amountOut, 'A signed ETH order and compatible KeepKey are required')
  const deposit = params.inboundAddress
  payment(params.relayTx, deposit, params.amount)
  const expected = { fromCaip: params.fromCaip, toCaip: params.toCaip, from, recipient, deposit,
    amount: params.amount, expectedOutput: pinned.amountOut, minimum: pinned.minimum, slippageBps: pinned.slippageBps }
  const session = nearOrderSession(expected, pinned, capable, ctx.checkOneClickSession)
  const refundAddressN = evmAddressPath(params.fromEvmAddressIndex ?? 0)
  // Firmware independently derives both supplied paths. Omit unknown or
  // external payouts so the device displays its external recipient warning.
  const payout = params.toChainId === 'zcash' && recipient.startsWith('t1') && ctx.nearPayoutZecAccount === recipient
    ? { payoutAddressN: zcashTransparentReceivePath(0), payoutScriptType: 0 } : verifiedPayout

  function checkTx(tx: any) {
    payment(tx, deposit, expected.amount)
    requireOneClick(Array.isArray(tx.addressNList) && tx.addressNList.length === refundAddressN.length &&
      refundAddressN.every((part, i) => tx.addressNList[i] === part) &&
      !tx.toAddressNList && !tx.txMetadata && !tx.erc7730 && !tx.accessList && !tx.tokenShortcut &&
      !tx.addressType && !tx.txType && BigInt(tx.gasLimit) === 21_000n, 'Unexpected ETH signer, fee limit or metadata')
  }
  return {
    proofHash: pinned.proofHash,
    refresh: session.refresh,
    async preview(tx: any) {
      checkTx(tx)
      await fetchNearSwapOrder(expected, pinned)
      return identity(deposit)
    },
    async sign(wallet: SwapWallet, tx: any, sent: () => void) {
      const { withNearSwapOrder } = await import('./near-swap-order-wire')
      const proof = await session.prepare(sent)
      checkTx(tx)
      const signed = await withNearSwapOrder(wallet as unknown as Parameters<typeof withNearSwapOrder>[0], {
        ...proof, signingMessage: 58, refundAddressN, ...payout,
      }, signer => signer.ethSignTx(tx))
      // Verify the returned envelope before the final status check and broadcast.
      requireOneClick(signed?.serialized, 'No signed ETH payment returned')
      const parsed = utils.parseTransaction(signed.serialized)
      payment({ ...parsed, value: parsed.value.toString() }, deposit, expected.amount)
      requireOneClick(address(parsed.from) === address(from) && parsed.gasLimit.eq(tx.gasLimit) &&
        BigInt(parsed.nonce) === BigInt(tx.nonce) && !parsed.accessList?.length &&
        (tx.maxFeePerGas !== undefined
          ? parsed.type === 2 && parsed.maxFeePerGas?.eq(tx.maxFeePerGas) &&
            parsed.maxPriorityFeePerGas?.eq(tx.maxPriorityFeePerGas)
          : !parsed.type && parsed.gasPrice?.eq(tx.gasPrice)), 'Signed ETH payment differs from the reviewed transaction')
      return signed
    },
  }
}
