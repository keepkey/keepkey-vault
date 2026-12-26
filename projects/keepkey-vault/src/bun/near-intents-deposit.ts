import { keccak_256 } from '@noble/hashes/sha3'
import { base58, hex } from '@scure/base'
import { nearIntentsDepositFindings } from './swap-parsing'
import { oneClickOrigin, readNearDeposit, readNearEvmDeposit } from './near-deposit-identity'
import { validateAddress } from '../shared/address-validation'
import { baseUnitsToDecimalString } from '../shared/max-send'
import { canonicalSwapAmount } from '../shared/swap-amount'
import { nearSwapAsset } from '../shared/near-swap-order'
import { nearNetwork, oneClickAssetId, type NearDepositIdentity } from '../shared/near-deposit'
import { CHAINS } from '../shared/chains'
import { parseCaip } from '../shared/swap-discovery'

type SwapTerms = Pick<PlainDeposit, 'fromCaip' | 'toCaip' | 'amount' | 'expectedOutput' | 'minimumOutput'>

function isAsset(caip: string, id: string): boolean {
  const { chainCaip2, isToken, contractAddress = '' } = parseCaip(caip)
  if (!isToken) return !!nearSwapAsset(CHAINS.find(c => c.networkId === chainCaip2)?.caip ?? '')?.ids.includes(id)
  // A token ID holds the contract in hex or base58, or (Solana, Tron) the end of its keccak hash.
  const evm = caip.startsWith('eip155:')
  const raw = evm ? hex.decode(contractAddress.slice(2).toLowerCase()) : base58.decode(contractAddress)
  return oneClickOrigin(id) === nearNetwork(caip) &&
    (id.toLowerCase().includes(hex.encode(evm ? raw : keccak_256(raw).slice(-20))) || id.endsWith(base58.encode(raw)))
}

/** The signed order must be the swap on screen: both assets, the amount, the
 * output and the minimum. The formatted amounts are part of the signed text. */
export function isReviewedOrder(swap: SwapTerms, { quoteRequest: request, quote }: any): boolean {
  // The wallet pays the amount entered, so that one is exact.
  const paid = canonicalSwapAmount(String(swap.amount), 36)
  // Pioneer sends a floating point output and an unrounded minimum: about one unit may differ.
  const same = (shown: unknown, signed: string) =>
    Math.abs(Number(shown) * Number(quote.amountOut) / Number(quote.amountOutFormatted) - Number(signed)) < 1 + Number(signed) * 1e-12
  return isAsset(swap.fromCaip, request.originAsset) && isAsset(swap.toCaip, request.destinationAsset) &&
    paid !== null && paid === canonicalSwapAmount(String(quote.amountInFormatted), 36) &&
    same(swap.expectedOutput, quote.amountOut) && same(swap.minimumOutput, quote.minAmountOut)
}

/** Final check of a NEAR payment from any EVM network. This does not
 * grant hardware 1Click review. */
export async function assertNearEthDeposit(
  tx: { to?: string; data?: string; value?: string; chainId?: number }, from: string, recipient: string, swap: SwapTerms,
) {
  const record = await readNearEvmDeposit(tx, swap.fromCaip, swap.fromCaip.split('/')[0])
  if (record?.identity.verdict !== 'verified') {
    throw new Error('NEAR Intents: could not verify the 1Click signature for this Ethereum deposit address. Get a new quote.')
  }
  const { status, identity } = record
  // Checking a signed deposit alone cannot distinguish another user's order.
  // Reuse the preview checks for pending status, payout, refund and deadline.
  const { findings } = nearIntentsDepositFindings(status, { depositAddress: identity.address, from, recipient })
  const { quote } = status.quoteResponse
  if (quote.deadline != null && !(Date.parse(quote.deadline) > Date.now())) {
    throw new Error('NEAR Intents: quote expired. Get a new quote.')
  }
  // A canonical token transfer ends with its amount.
  const paid = parseCaip(swap.fromCaip).isToken ? '0x' + tx.data!.slice(-64) : tx.value || 0
  if (!from || !recipient || !isReviewedOrder(swap, status.quoteResponse) || BigInt(paid) !== BigInt(quote.amountIn) ||
      findings.some(f => f.severity === 'danger')) {
    throw new Error('NEAR Intents: the ETH deposit is no longer pending or does not match this swap. Get a new quote.')
  }
}

type PlainDeposit = {
  depositAddress: string; from: string; recipient: string; fromCaip: string; toCaip: string
  amount: string; expectedOutput: string; minimumOutput?: string
}

// A verified Litecoin to Bitcoin order must also match the quoted amounts.
// Returns the exact signed minimum, or nothing when a term differs.
function signedBitcoinPayout(expected: PlainDeposit, { quoteRequest: request, quote }: any) {
  const source = nearSwapAsset(expected.fromCaip), target = nearSwapAsset(expected.toCaip)
  if (source?.chain.id !== 'litecoin' || target?.chain.id !== 'bitcoin' ||
      request.swapType !== 'EXACT_INPUT' || request.depositMode !== 'SIMPLE' ||
      request.recipientType !== 'DESTINATION_CHAIN' || request.refundType !== 'ORIGIN_CHAIN' ||
      !validateAddress(expected.recipient, target.chain).valid) return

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
    const { originAsset, destinationAsset } = status.quoteResponse.quoteRequest
    if (identity.verdict === 'verified' && !verifyOrder && originAsset === 'nep141:ltc.omft.near' &&
        oneClickAssetId(destinationAsset) === '1cs_v1:btc:native:coin') {
      const signedMinimumOutput = signedBitcoinPayout(expected, status.quoteResponse)
      return signedMinimumOutput ? { ...identity, signedMinimumOutput } : { ...identity, verdict: 'unverified' }
    }
    if (identity.verdict === 'verified' && !verifyOrder && !isReviewedOrder(expected, status.quoteResponse)) {
      return { ...identity, verdict: 'unverified' }
    }
    verifyOrder?.(status)
    return identity
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.startsWith('NEAR Intents') || message.startsWith('NEAR 1Click')) throw error
    throw new Error(`NEAR Intents: failed to verify refund address with 1Click API: ${message}`)
  }
}
