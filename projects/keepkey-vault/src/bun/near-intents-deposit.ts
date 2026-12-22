import { nearIntentsDepositFindings } from './swap-parsing'
import { depositVerdict, readNearDeposit, readNearEvmDeposit } from './near-deposit-identity'
import { signedOneClickDeposit } from './one-click-signature'
import { validateAddress } from '../shared/address-validation'
import { baseUnitsToDecimalString } from '../shared/max-send'
import { canonicalSwapAmount } from '../shared/swap-amount'
import { nearSwapAsset } from '../shared/near-swap-order'
import type { NearDepositIdentity } from '../shared/near-deposit'
import { ONE_CLICK_TOKENS } from '../shared/near-oneclick'

/** Source-side verification for a NEAR native ETH payment. This does not
 * grant hardware 1Click review or certify the destination asset or rate. */
export async function assertNearEthDeposit(
  tx: { to?: string; data?: string; value?: string; chainId?: number }, from: string, recipient: string,
) {
  const record = await readNearEvmDeposit(tx, ONE_CLICK_TOKENS.eth, 'eip155:1')
  if (record?.identity.verdict !== 'verified') {
    throw new Error('NEAR Intents: could not verify the 1Click signature for this Ethereum deposit address. Get a new quote.')
  }
  const { status, identity } = record
  // Checking a signed deposit alone cannot distinguish another user's order.
  // Reuse the preview checks for pending status, payout, refund and deadline.
  const { findings } = nearIntentsDepositFindings(status, { depositAddress: identity.address, from, recipient })
  const { quoteRequest, quote } = status.quoteResponse
  if (quote.deadline != null && !(Date.parse(quote.deadline) > Date.now())) {
    throw new Error('NEAR Intents: quote expired. Get a new quote.')
  }
  if (!from || !recipient || quoteRequest.originAsset !== 'nep141:eth.omft.near' ||
      findings.some(f => f.severity === 'danger')) {
    throw new Error('NEAR Intents: the ETH deposit is no longer pending or does not match this swap. Get a new quote.')
  }
}

type PlainDeposit = {
  depositAddress: string; from: string; recipient: string; fromCaip: string; toCaip: string
  amount: string; expectedOutput: string; minimumOutput?: string
}

// https://github.com/defuse-protocol/one-click-sdk-typescript/issues/25
// 1Click can echo the legacy Bitcoin identifier while signing its native ID.
// Only reconcile an external native BTC payout on this plain UTXO route.
// Keep the raw provider record, the generic verifier and hardware proofs intact.
function signedBitcoinPayout(expected: PlainDeposit, reply: any) {
  const source = nearSwapAsset(expected.fromCaip), target = nearSwapAsset(expected.toCaip)
  const request = reply?.quoteRequest, quote = reply?.quote
  if (source?.chain.id !== 'litecoin' || source.chain.caip !== expected.fromCaip ||
      target?.chain.id !== 'bitcoin' || target.chain.caip !== expected.toCaip ||
      request?.destinationAsset !== 'nep141:btc.omft.near' || !source.ids.includes(request.originAsset) ||
      request.swapType !== 'EXACT_INPUT' || request.depositMode !== 'SIMPLE' ||
      request.recipientType !== 'DESTINATION_CHAIN' || request.refundType !== 'ORIGIN_CHAIN' ||
      !validateAddress(expected.recipient, target.chain).valid) return

  const proof = signedOneClickDeposit({ ...reply, quoteRequest: { ...request, destinationAsset: '1cs_v1:btc:native:coin' } })
  if (!proof || depositVerdict(proof, expected.depositAddress, expected.fromCaip) !== 'verified') return

  // Compare integer amounts against the wallet's quote, including the net
  // amount on MAX. No floating point rounding of either principal.
  const units = (raw: unknown) => typeof raw === 'string' && /^[1-9][0-9]{0,77}$/.test(raw) ? BigInt(raw) : 0n
  const input = units(quote.amountIn), output = units(quote.amountOut), minimum = units(quote.minAmountOut)
  if (!input || !output || !minimum || minimum > output || request.amount !== quote.amountIn ||
      canonicalSwapAmount(expected.amount, source.decimals) !== baseUnitsToDecimalString(input, source.decimals) ||
      canonicalSwapAmount(expected.expectedOutput, target.decimals) !== baseUnitsToDecimalString(output, target.decimals)) return

  // Pioneer may report a fractional satoshi calculated from the tolerance.
  // Accept only the signed floor or that exact calculation, never an arbitrary lower minimum.
  const bps = request.slippageTolerance
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000 || minimum < output * BigInt(10_000 - bps) / 10_000n) return
  const floor = baseUnitsToDecimalString(minimum, target.decimals)
  if (!expected.minimumOutput) return
  if (canonicalSwapAmount(expected.minimumOutput, target.decimals) !== floor &&
      (minimum !== output * BigInt(10_000 - bps) / 10_000n ||
       expected.minimumOutput !== String(Number(expected.expectedOutput) * (1 - bps / 100 / 100)))) return
  return floor
}

/** A plain deposit has no on-chain swap instruction. Check its independently
 * registered refund and payout before returning a quote AND before building
 * an execution submitted over RPC/REST. A prior quote check is not a lease. */
export async function assertNearIntentsPlainDeposit(
  expected: PlainDeposit, verifyOrder?: (status: unknown) => void,
): Promise<NearDepositIdentity & { signedMinimumOutput?: string }> {
  const bare = (address: string) => address.startsWith('bitcoincash:')
    ? address.slice('bitcoincash:'.length) : address
  const from = bare(expected.from.trim())
  if (!from || !expected.depositAddress || !expected.recipient.trim()) {
    throw new Error('NEAR Intents: missing deposit, sender or recipient — cannot verify refund and payout safety.')
  }
  try {
    const { status, identity, httpStatus, failure } = await readNearDeposit(expected.depositAddress, expected.fromCaip)
    if (failure) throw failure
    if (!status) {
      if (httpStatus && httpStatus >= 400) {
        throw new Error(`NEAR Intents: 1Click returned ${httpStatus} for deposit address — cannot verify refund address. Do not proceed.`)
      }
      throw new Error('NEAR Intents: failed to verify refund address with 1Click API. Get a new quote.')
    }
    const rawRefund = status?.quoteResponse?.quoteRequest?.refundTo
    const refund = typeof rawRefund === 'string' ? rawRefund.trim() : ''
    if (!refund) {
      throw new Error('NEAR Intents: 1Click response missing quoteRequest.refundTo — cannot verify refund safety.')
    }
    if (bare(refund) !== from) {
      throw new Error(`NEAR Intents 1Click refundTo mismatch — 1Click has "${rawRefund}" but your wallet address is "${expected.from}". Do not proceed: a refund would not return to your wallet.`)
    }
    const memo = status?.quoteResponse?.quote?.depositMemo
    if (memo != null && String(memo).trim() !== '') {
      throw new Error('NEAR Intents: this deposit requires a memo/destination tag, which KeepKey Desktop does not send with a plain deposit. Do not proceed: the deposit would not be credited.')
    }
    if (status?.quoteResponse?.quoteRequest?.depositType !== 'ORIGIN_CHAIN') {
      throw new Error('NEAR Intents: 1Click deposit is not on the source chain. Get a new quote.')
    }
    const verification = nearIntentsDepositFindings(status, {
      ...expected, from, recipient: expected.recipient.trim(),
    })
    const unsafe = verification.findings.find(finding => finding.severity === 'danger')
    if (unsafe) throw new Error(`NEAR Intents: ${unsafe.message}`)
    if (verification.limitations.length > 0) {
      throw new Error('NEAR Intents: cannot confirm deposit details with 1Click. Get a new quote.')
    }
    // A provider can retire a deposit before the requested deadline.
    const { deadline, timeWhenInactive } = status.quoteResponse.quote
    if ([deadline, timeWhenInactive].some(limit => limit != null &&
      (typeof limit !== 'string' || !(Date.parse(limit) > Date.now())))) {
      throw new Error('NEAR Intents: this deposit has expired or its deadline is invalid. Get a new quote.')
    }
    if (identity.verdict === 'mismatch') {
      throw new Error('NEAR Intents: signed deposit address or network mismatch. Do not sign.')
    }
    if (identity.verdict === 'unverified' && !verifyOrder) {
      const signedMinimumOutput = signedBitcoinPayout(expected, status.quoteResponse)
      if (signedMinimumOutput) return { ...identity, verdict: 'verified', signedMinimumOutput }
    }
    verifyOrder?.(status)
    return identity
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.startsWith('NEAR Intents') || message.startsWith('NEAR 1Click')) throw error
    throw new Error(`NEAR Intents: failed to verify refund address with 1Click API: ${message}`)
  }
}
