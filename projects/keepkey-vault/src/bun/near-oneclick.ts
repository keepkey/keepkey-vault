import { createHash } from 'node:crypto'
import { utils } from 'ethers'
import { ONE_CLICK_CAPABILITY, ONE_CLICK_USDT, oneClickDirection, type OneClickReview } from '../shared/near-oneclick'
import type { SwapQuote, SwapQuoteParams, ExecuteSwapParams } from '../shared/types'
import { readNearDeposit } from './near-deposit-identity'
import { signedOneClickProof } from './one-click-signature'

const ETH = 'nep141:eth.omft.near'
const USDT = 'nep141:eth-' + ONE_CLICK_USDT + '.omft.near'
const UINT64 = 0xffff_ffff_ffff_ffffn
const str = (value: unknown): value is string => typeof value === 'string'
export function requireOneClick(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('NEAR 1Click — ' + reason + '. Get a new quote before signing.')
}
function utc(value: unknown) {
  requireOneClick(str(value) && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, 'Invalid order time')
  return Date.parse(value)
}
export function address(value: unknown) {
  requireOneClick(str(value) && /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0{40}$/.test(value), 'Invalid Ethereum address')
  return value.toLowerCase()
}
function amount(value: unknown, allowZero = false) {
  requireOneClick(str(value) && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= UINT64 &&
    (allowZero || BigInt(value) > 0n), 'Amount outside the supported range')
  return BigInt(value)
}
function units(value: string, decimals: number) {
  requireOneClick(str(value) && /^\d{1,28}(?:\.\d{1,36})?$/.test(value), 'Invalid swap amount')
  return BigInt(utils.parseUnits(value, decimals).toString())
}
function onlyKeys(item: any, names: string[]) {
  requireOneClick(item && typeof item === 'object' && !Array.isArray(item)
    && Object.keys(item).every(k => names.includes(k)), 'Unsupported provider fields')
}
export interface OneClickExpected {
  fromCaip: string; toCaip: string; from: string; recipient: string; amount: string
  deposit?: string; expectedOutput?: string; minimum?: string; slippageBps?: number; deadline?: string
}
export function oneClickAssets(fromCaip: string, toCaip: string) {
  const side = oneClickDirection(fromCaip, toCaip)
  requireOneClick(side, 'Only ETH and USDT on Ethereum mainnet are supported')
  return side === 'eth'
    ? { token: false, input: ETH, output: USDT, inDecimals: 18, outDecimals: 6 }
    : { token: true, input: USDT, output: ETH, inDecimals: 6, outDecimals: 18 }
}

export function verifyOneClickOrder(reply: any, expected: OneClickExpected, now = Date.now()) {
  const assets = oneClickAssets(expected.fromCaip, expected.toCaip)
  const owner = address(expected.from)
  const proof = signedOneClickProof(reply)
  requireOneClick(proof && proof.projection.length <= 1536 && /^ed25519:/.test(reply.signature), 'Invalid manager signature')
  const { quoteRequest: req, quote: q } = reply
  onlyKeys(reply, ['quoteRequest','quote','timestamp','signature','correlationId'])
  onlyKeys(req, ['dry','swapType','slippageTolerance','originAsset','destinationAsset','amount','depositType','refundType',
    'recipientType','refundTo','recipient','deadline','appFees','confidentiality','depositMode','insured','quoteWaitingTimeMs',
    'referral','virtualChainRecipient','virtualChainRefundRecipient'])
  onlyKeys(q, ['amountIn','amountInFormatted','amountInUsd','amountOut','amountOutFormatted','amountOutUsd',
    'minAmountIn','minAmountOut','depositAddress','deadline','timeWhenInactive','timeEstimate','withdrawFee','refundFee'])
  requireOneClick(req.depositMode === 'SIMPLE' && Array.isArray(req.appFees) && !req.appFees.length &&
    req.confidentiality === 'public' && [undefined,false].includes(req.insured) &&
    [undefined,0].includes(req.quoteWaitingTimeMs) && req.referral == null &&
    req.virtualChainRecipient == null && req.virtualChainRefundRecipient == null, 'Unsupported order options or fees')
  requireOneClick(req.dry === false && req.swapType === 'EXACT_INPUT' && req.depositType === 'ORIGIN_CHAIN' &&
    req.refundType === 'ORIGIN_CHAIN' && req.recipientType === 'DESTINATION_CHAIN' &&
    req.originAsset === assets.input && req.destinationAsset === assets.output, 'Changed route')
  requireOneClick(address(expected.recipient) === owner && address(req.refundTo) === owner && address(req.recipient) === owner,
    'Payment, refund and recipient must use the same Ethereum account')
  const deposit = address(q.depositAddress)
  requireOneClick(deposit !== owner && deposit !== ONE_CLICK_USDT &&
    (expected.deposit === undefined || deposit === address(expected.deposit)), 'Wrong deposit address')
  const input = amount(q.amountIn), output = amount(q.amountOut), minimum = amount(q.minAmountOut)
  const bps = req.slippageTolerance
  requireOneClick(Number.isInteger(bps) && bps >= 0 && bps <= 500 &&
    (expected.slippageBps === undefined || bps === expected.slippageBps) &&
    Number.isInteger(q.timeEstimate) && q.timeEstimate > 0 && q.timeEstimate <= 86400, 'Unsupported slippage or estimate')
  requireOneClick(amount(req.amount) === input && amount(q.minAmountIn) === input &&
    units(expected.amount, assets.inDecimals) === input && minimum <= output &&
    minimum >= output * BigInt(10000 - bps) / 10000n, 'Changed amounts or minimum')
  if (expected.expectedOutput !== undefined) requireOneClick(units(expected.expectedOutput, assets.outDecimals) === output, 'Changed output')
  if (expected.minimum !== undefined) requireOneClick(units(expected.minimum, assets.outDecimals) === minimum, 'Changed minimum')
  if (q.refundFee !== undefined) requireOneClick(amount(q.refundFee, true) < input, 'Invalid refund fee')
  if (q.withdrawFee !== undefined) amount(q.withdrawFee, true)
  for (const field of ['amountInFormatted','amountOutFormatted','amountInUsd','amountOutUsd']) {
    requireOneClick(str(q[field]) && /^\d+(?:\.\d+)?$/.test(q[field]), 'Invalid formatted amount')
  }
  const issued = utc(reply.timestamp), inactive = utc(q.timeWhenInactive), deadline = utc(q.deadline)
  const requestDeadline = utc(req.deadline)
  const expiresAt = Math.min(issued + 60_000, inactive, deadline, requestDeadline)
  requireOneClick((expected.deadline === undefined || expected.deadline === req.deadline) &&
    issued < inactive && inactive <= deadline && issued <= now + 5000 && now < expiresAt, 'Order expired or time changed')
  const humanOut = (value: bigint) => utils.formatUnits(value.toString(), assets.outDecimals)
  const review: OneClickReview = {
    proofHash: createHash('sha256').update(proof.projection).update(proof.managerSignature).digest('hex'),
    minimum: humanOut(minimum), amountOut: humanOut(output), expiresAt, slippageBps: bps,
    withdrawFee: q.withdrawFee === undefined ? undefined : humanOut(BigInt(q.withdrawFee)),
    refundFee: q.refundFee === undefined ? undefined : utils.formatUnits(q.refundFee, assets.inDecimals),
  }
  return { proof, owner, assets, input, deposit, review }
}

export type OneClickOrder = ReturnType<typeof verifyOneClickOrder>
export function verifyOneClickStatus(status: any, expected: OneClickExpected, pinned: OneClickReview, now = Date.now()) {
  const details = status?.swapDetails
  requireOneClick(status?.status === 'PENDING_DEPOSIT' && details &&
    (details.depositedAmount === null || details.depositedAmount === '0') &&
    ['originChainTxHashes','nearTxHashes','destinationChainTxHashes','intentHashes'].every(k =>
      Array.isArray(details[k]) && details[k].length === 0), 'Order has activity or its status cannot be confirmed')
  const order = verifyOneClickOrder(status.quoteResponse, expected, now)
  const { review } = order
  requireOneClick(review.proofHash === pinned.proofHash && now < pinned.expiresAt &&
    review.expiresAt === pinned.expiresAt && review.minimum === pinned.minimum &&
    review.amountOut === pinned.amountOut && review.slippageBps === pinned.slippageBps &&
    review.withdrawFee === pinned.withdrawFee && review.refundFee === pinned.refundFee,
    'Quote changed during review')
  return order
}

export function oneClickPayment(order: OneClickOrder) {
  return order.assets.token ? {
    to: ONE_CLICK_USDT, data: '0xa9059cbb' + order.deposit.slice(2).padStart(64, '0') + order.input.toString(16).padStart(64, '0'),
    value: '0', gasLimit: '80000',
  } : { to: order.deposit, value: order.input.toString(), gasLimit: '21000', data: '0x' }
}

export async function quoteOneClick(params: SwapQuoteParams, capabilities: readonly number[] | undefined,
  slippageBps: number): Promise<SwapQuote> {
  requireOneClick(capabilities?.includes(ONE_CLICK_CAPABILITY), 'The device does not support 1Click review')
  requireOneClick(!params.fromEvmAddressIndex && address(params.fromAddress) === address(params.toAddress), 'Use Ethereum account 1 for both sides')
  requireOneClick(Number.isInteger(slippageBps) && slippageBps > 0 && slippageBps <= 500, 'Choose a slippage tolerance up to 5%')
  const assets = oneClickAssets(params.fromCaip, params.toCaip)
  const requested = amount(units(params.amount, assets.inDecimals).toString()).toString()
  const deadline = new Date(Date.now() + 15 * 60_000).toISOString()
  const body = { dry: false, swapType: 'EXACT_INPUT', slippageTolerance: slippageBps,
    originAsset: assets.input, destinationAsset: assets.output, amount: requested, depositType: 'ORIGIN_CHAIN',
    refundType: 'ORIGIN_CHAIN', recipientType: 'DESTINATION_CHAIN',
    refundTo: params.fromAddress, recipient: params.toAddress, deadline }
  const response = await fetch('https://1click.chaindefuser.com/v0/quote', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000), redirect: 'error', credentials: 'omit', cache: 'no-store',
  })
  requireOneClick(response.ok, 'Could not obtain a signed order')
  const reply = await response.json() as any
  const expected = { fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount,
    from: params.fromAddress, recipient: params.toAddress, deadline, slippageBps }
  const order = verifyOneClickOrder(reply, expected)
  const { review, deposit } = order
  const record = await readNearDeposit(deposit, params.fromCaip)
  verifyOneClickStatus(record.status, { ...expected, deposit }, review)
  return {
    integration: 'nearIntents', swapper: 'NEAR Intents', nearIntentsDepositAddress: deposit,
    inboundAddress: deposit, nearIntentsRefundTo: params.fromAddress, nearDepositIdentity: record.identity,
    memo: '', expectedOutput: review.amountOut, minimumOutput: review.minimum, minimumOutputSource: 'quote',
    oneClickReview: review, estimatedTime: reply.quote.timeEstimate,
    requestedSlippageBps: slippageBps, slippageBps, quotedSlippageBps: slippageBps,
    expiry: Math.floor(review.expiresAt / 1000),
    fees: { affiliate: '0', outbound: review.withdrawFee ?? '', totalBps: 0,
      items: [{ kind: 'provider', label: 'Withdrawal fee included in output', assetCaip: params.toCaip,
        symbol: assets.token ? 'ETH' : 'USDT', decimals: assets.outDecimals, amount: review.withdrawFee }] },
    relayTx: { ...oneClickPayment(order), chainId: 1, isDepositChannel: true },
  }
}

/** A Pioneer-sourced 1Click order must pass the same review as a direct order. */
export async function bindOneClickQuote(params: SwapQuoteParams, quote: SwapQuote, slippageBps: number) {
  requireOneClick(quote.relayTx && !quote.router && !quote.memo && !params.fromEvmAddressIndex,
    'This route needs a direct 1Click payment')
  const deposit = quote.nearIntentsDepositAddress || quote.inboundAddress
  requireOneClick(deposit, 'Missing deposit address')
  const record = await readNearDeposit(deposit, params.fromCaip)
  const expected = { fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount,
    from: params.fromAddress, recipient: params.toAddress, deposit, expectedOutput: quote.expectedOutput, slippageBps }
  const { review } = verifyOneClickOrder(record.status?.quoteResponse, expected)
  const order = verifyOneClickStatus(record.status, expected, review)
  const payment = oneClickPayment(order)
  const tx = quote.relayTx
  requireOneClick(address(tx.to) === payment.to && tx.data.toLowerCase() === payment.data &&
    BigInt(tx.value) === BigInt(payment.value) && Number(tx.chainId) === 1, 'The proposed payment differs from the signed deposit')
  quote.relayTx = { ...payment, chainId: 1, isDepositChannel: true }
  quote.oneClickReview = review
  quote.inboundAddress = order.deposit
  quote.minimumOutput = review.minimum
  quote.minimumOutputSource = 'quote'
  quote.nearDepositIdentity = record.identity
  quote.nearIntentsDepositAddress = order.deposit
  quote.expiry = Math.min(quote.expiry ?? Infinity, Math.floor(review.expiresAt / 1000))
}

export function oneClickExpectation(params: ExecuteSwapParams, from: string): OneClickExpected {
  const binding = params.oneClickReview
  requireOneClick(binding && params.toAddressOverride && !params.memo && !params.router &&
    !params.fromEvmAddressIndex && params.inboundAddress, 'The approved 1Click quote is missing')
  return { fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount, from,
    recipient: params.toAddressOverride, deposit: params.inboundAddress,
    expectedOutput: params.expectedOutput, minimum: binding.minimum, slippageBps: binding.slippageBps }
}
