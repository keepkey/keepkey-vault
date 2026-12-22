import { createHash } from 'node:crypto'
import { base58 } from '@scure/base'
import { InputScriptType } from '@keepkey/device-protocol/lib/types_pb'
import { validateAddress } from '../shared/address-validation'
import { CHAINS } from '../shared/chains'
import { MAX_SLIPPAGE_BPS } from '../shared/slippage'
import { nearSwapAsset, supportsNearSwapOrder, type NearSwapAsset, type NearSwapOrderReview } from '../shared/near-swap-order'
import type { NearZcashReviewPhase } from './swap-quote-lease'
import { signedOneClickProof } from './one-click-signature'
import type { swapReceiveRequest } from '../shared/swap-receive'

export { supportsNearSwapOrder }
export type { NearSwapOrderReview }

/** Only called with the path that reproduced the leased payout on the wallet.
 * Wire 1714 uses InputScriptType, not the transaction output enum. */
export function nearUtxoPayout(request: ReturnType<typeof swapReceiveRequest>) {
  const scripts = {
    p2pkh: InputScriptType.SPENDADDRESS, 'p2sh-p2wpkh': InputScriptType.SPENDP2SHWITNESS,
    p2wpkh: InputScriptType.SPENDWITNESS, p2tr: InputScriptType.SPENDTAPROOT,
  }
  return { payoutAddressN: request.addressNList, payoutScriptType: scripts[request.scriptType] }
}
export type NearUtxoPayout = ReturnType<typeof nearUtxoPayout>

export interface NearSwapOrderExpected {
  fromCaip: string
  toCaip: string
  from: string
  recipient: string
  deposit: string
  amount: string
  expectedOutput: string
  minimum?: string
  slippageBps: number
  deadline?: string
  /** Only while replacing Pioneer's floating estimates with the signed amounts. */
  pioneerQuote?: boolean
}

export interface VerifiedNearSwapOrder extends NearSwapOrderReview {
  projection: Uint8Array
  managerSignature: Uint8Array
  assertCurrent: () => void
}

const MAX_AGE_MS = 600_000
const MAX_BYTES = 32_768

function requireOrder(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('NEAR 1Click — ' + reason + '. Get a new quote before signing.')
}

function utc(value: unknown) {
  requireOrder(typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, 'Invalid order time')
  return Date.parse(value)
}

function raw(value: unknown, zero = false) {
  requireOrder(typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value) &&
    (zero || value !== '0'), 'Invalid base-unit amount')
  return BigInt(value)
}

function decimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && value.replace('.', '').length <= 78
}

function matches(value: unknown, units: bigint, decimals: number) {
  if (!decimal(value)) return false
  const [integer, fraction = ''] = value.split('.')
  return !/[1-9]/.test(fraction.slice(decimals)) &&
    BigInt(integer + fraction.slice(0, decimals).padEnd(decimals, '0')) === units
}

function human(units: bigint, decimals: number) {
  const value = units.toString().padStart(decimals + 1, '0')
  return (value.slice(0, -decimals) + '.' + value.slice(-decimals)).replace(/\.?0+$/, '')
}

function address(value: unknown, asset: NearSwapAsset, payout = false) {
  requireOrder(typeof value === 'string' && /^[A-Za-z0-9._:-]{1,255}$/.test(value), 'Invalid order address')
  const chain = asset.chain.id === 'zcash' && payout && value.startsWith('u1')
    ? CHAINS.find(c => c.id === 'zcash-shielded') : asset.chain
  requireOrder(chain && validateAddress(value, chain).valid, 'Invalid address for this network')
  if (chain.chainFamily === 'evm') {
    requireOrder(!/^0x0{40}$/.test(value), 'Invalid zero address')
    return value.toLowerCase()
  }
  return chain.id === 'bitcoincash' ? value.replace(/^bitcoincash:/, '') : value
}

function onlyKeys(value: unknown, allowed: string[]): asserts value is Record<string, any> {
  requireOrder(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(k => allowed.includes(k)), 'Unexpected order fields')
}

/** Use Vault's pinned production Ed25519 manager key and SDK projection. Wire
 * 1714 consumes the exact verified bytes, never a second serialization. */
function managerProof(reply: Record<string, any>) {
  const signature = reply.signature
  requireOrder(typeof signature === 'string' && /^ed25519:[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature),
    'Invalid manager signature')
  const sig = base58.decode(signature.slice(8))
  requireOrder(sig.length <= 64 && base58.encode(sig) === signature.slice(8), 'Invalid signature encoding')
  // Some 1Click replies encode the signature as an integer, dropping leading zeroes.
  const padded = new Uint8Array(64)
  padded.set(sig, 64 - sig.length)
  const proof = signedOneClickProof({ ...reply, signature: 'ed25519:' + base58.encode(padded) })
  requireOrder(proof && proof.projection.length <= 1536, 'Invalid manager signature or oversized order')
  return proof
}

type Pin = Pick<NearSwapOrderReview, 'proofHash' | 'expiresAt'> & Partial<NearSwapOrderReview>

/** A signed deposit alone does not bind the payout, refund, reviewed amounts
 * or the payment's network to the swap the user selected. Check all of them. */
export function verifyNearSwapOrder(status: any, expected: NearSwapOrderExpected, pinned?: Pin,
  now = Date.now()): VerifiedNearSwapOrder {
  const source = nearSwapAsset(expected.fromCaip), target = nearSwapAsset(expected.toCaip)
  requireOrder(source && target && supportsNearSwapOrder(expected.fromCaip, expected.toCaip), 'Unsupported route')
  const details = status?.swapDetails
  requireOrder(status?.status === 'PENDING_DEPOSIT' && details &&
    (details.depositedAmount === null || details.depositedAmount === '0') &&
    ['originChainTxHashes', 'nearTxHashes', 'destinationChainTxHashes', 'intentHashes'].every(k =>
      Array.isArray(details[k]) && details[k].length === 0), 'Order is no longer pending or has activity')
  const reply = status.quoteResponse
  onlyKeys(reply, ['quoteRequest', 'quote', 'timestamp', 'signature', 'correlationId'])
  const { quoteRequest: req, quote: q } = reply
  onlyKeys(req, ['dry', 'swapType', 'slippageTolerance', 'originAsset', 'destinationAsset', 'amount',
    'depositType', 'refundType', 'recipientType', 'refundTo', 'recipient', 'deadline', 'appFees', 'confidentiality',
    'depositMode', 'insured', 'quoteWaitingTimeMs', 'referral', 'virtualChainRecipient', 'virtualChainRefundRecipient'])
  onlyKeys(q, ['amountIn', 'amountInFormatted', 'amountInUsd', 'amountOut', 'amountOutFormatted', 'amountOutUsd',
    'minAmountIn', 'minAmountOut', 'depositAddress', 'deadline', 'timeWhenInactive', 'timeEstimate', 'withdrawFee', 'refundFee'])

  // The manager signs the referral and net quote amounts. appFees is unsigned
  // metadata, never an additional payment or an adjustment to a signed amount.
  requireOrder(req.depositMode === 'SIMPLE' && req.confidentiality === 'public' &&
    [undefined, false].includes(req.insured) && [undefined, 0].includes(req.quoteWaitingTimeMs) &&
    (req.referral == null || req.referral === 'keepkey') && req.virtualChainRecipient == null &&
    req.virtualChainRefundRecipient == null && Array.isArray(req.appFees) &&
    (req.appFees.length === 0 || (req.referral === 'keepkey' && req.appFees.length === 1)), 'Unsupported order options')
  for (const fee of req.appFees) {
    onlyKeys(fee, ['recipient', 'fee'])
    requireOrder(typeof fee.recipient === 'string' && /^[A-Za-z0-9._:-]{1,255}$/.test(fee.recipient) &&
      Number.isInteger(fee.fee) && fee.fee > 0 && fee.fee <= 500, 'Invalid app fee')
  }
  requireOrder(req.dry === false && req.swapType === 'EXACT_INPUT' && req.depositType === 'ORIGIN_CHAIN' &&
    req.refundType === 'ORIGIN_CHAIN' && req.recipientType === 'DESTINATION_CHAIN' &&
    source.ids.includes(req.originAsset) && target.ids.includes(req.destinationAsset), 'Changed route or asset')
  const { projection, managerSignature } = managerProof(reply)
  const deposit = address(q.depositAddress, source), refund = address(req.refundTo, source)
  requireOrder(deposit === address(expected.deposit, source) && deposit !== refund && deposit !== source.contract,
    'Wrong deposit address')
  requireOrder(refund === address(expected.from, source) &&
    address(req.recipient, target, true) === address(expected.recipient, target, true), 'Wrong refund or payout address')

  const input = raw(q.amountIn), output = raw(q.amountOut), minimum = raw(q.minAmountOut)
  const bps = req.slippageTolerance
  requireOrder(Number.isInteger(expected.slippageBps) && expected.slippageBps <= MAX_SLIPPAGE_BPS &&
    Number.isInteger(bps) && bps >= 0 && bps <= expected.slippageBps &&
    Number.isInteger(q.timeEstimate) && q.timeEstimate > 0 && q.timeEstimate <= 86_400, 'Invalid slippage or estimate')
  requireOrder(raw(req.amount) === input && raw(q.minAmountIn) === input && matches(expected.amount, input, source.decimals) &&
    matches(q.amountInFormatted, input, source.decimals) && matches(q.amountOutFormatted, output, target.decimals) &&
    decimal(q.amountInUsd) && decimal(q.amountOutUsd), 'Changed amount or token precision')
  requireOrder(minimum <= output && minimum >= output * BigInt(10_000 - bps) / 10_000n, 'Unsafe minimum output')
  if (q.refundFee !== undefined) requireOrder(raw(q.refundFee, true) < input, 'Invalid refund fee')
  if (q.withdrawFee !== undefined) raw(q.withdrawFee, true)

  // Pioneer uses Number(BigInt(...)) / 10**decimals, then a floating estimate
  // for amountOutMin. Only accept that exact representation at quote intake.
  const pioneer = expected.pioneerQuote === true && !pinned
  const estimate = Number(output) / 10 ** target.decimals
  requireOrder(matches(expected.expectedOutput, output, target.decimals) ||
    (pioneer && expected.expectedOutput === String(estimate)), 'Changed output')
  requireOrder(expected.minimum === undefined || matches(expected.minimum, minimum, target.decimals) ||
    (pioneer && expected.minimum === String(estimate * (1 - expected.slippageBps / 100 / 100))), 'Changed minimum')

  const issued = utc(reply.timestamp), inactive = utc(q.timeWhenInactive), deadline = utc(q.deadline)
  const requestDeadline = utc(req.deadline)
  requireOrder((expected.deadline === undefined || expected.deadline === req.deadline) &&
    issued < inactive && inactive <= deadline && issued < requestDeadline, 'Invalid order deadline')
  const expiresAt = Math.min(issued + MAX_AGE_MS, inactive, deadline, requestDeadline)
  const proofHash = createHash('sha256').update(projection).update(managerSignature).digest('hex')
  const amountOut = human(output, target.decimals), minimumOut = human(minimum, target.decimals)
  if (pinned) requireOrder(proofHash === pinned.proofHash && expiresAt === pinned.expiresAt &&
    (pinned.minimum === undefined || pinned.minimum === minimumOut) &&
    (pinned.amountOut === undefined || pinned.amountOut === amountOut) &&
    (pinned.slippageBps === undefined || pinned.slippageBps === bps), 'Order changed during review')
  const started = performance.now()
  const fresh = (time: number) => requireOrder(time >= issued - 5_000 && time < expiresAt &&
    performance.now() - started < expiresAt - now, 'Order expired or clock changed')
  fresh(now)
  return { projection, managerSignature, proofHash, expiresAt, amountOut, minimum: minimumOut,
    slippageBps: bps, assertCurrent: () => fresh(Date.now()) }
}

/** Bound provider input before parsing. JSON.parse collapses duplicate fields,
 * so count actual key tokens and compare with the parsed document. */
async function readStatus(response: Response) {
  requireOrder(response.status === 200 && response.body, 'Could not confirm deposit status')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(MAX_BYTES)
  let used = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      requireOrder(used + value.length <= MAX_BYTES, 'Oversized deposit status')
      bytes.set(value, used)
      used += value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used))
  let keys = 0
  const value = JSON.parse(text, (_, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) keys += Object.keys(item).length
    return item
  })
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:?)/g)) if (token[1]) keys--
  requireOrder(keys === 0, 'Duplicate field in deposit status')
  return value
}

export async function fetchNearSwapOrder(expected: NearSwapOrderExpected, pinned?: Pin): Promise<VerifiedNearSwapOrder> {
  const asset = nearSwapAsset(expected.fromCaip)
  requireOrder(asset && supportsNearSwapOrder(expected.fromCaip, expected.toCaip), 'Unsupported route')
  address(expected.deposit, asset)
  let status: unknown
  try {
    const response = await fetch('https://1click.chaindefuser.com/v0/status?depositAddress=' + encodeURIComponent(expected.deposit),
      { signal: AbortSignal.timeout(8000), redirect: 'error', credentials: 'omit', cache: 'no-store' })
    status = await readStatus(response)
  } catch (error) {
    // A transport or parse error can contain the deposit URL or provider data.
    if (error instanceof Error && error.message.startsWith('NEAR 1Click — ')) throw error
    throw new Error('NEAR 1Click — Could not confirm deposit status. Get a new quote before signing.')
  }
  return verifyNearSwapOrder(status, expected, pinned)
}

export function nearOrderSession(expected: NearSwapOrderExpected, pinned: NearSwapOrderReview,
  capable: () => boolean | undefined, checkSession?: (phase?: NearZcashReviewPhase) => void) {
  // Only sent() inside the exclusive transport lock can begin the review.
  // Waiting for the device, validation and quote preparation still pay the
  // initial age check. No continuation is accepted for another attempt.
  let started = false
  const check = (phase?: NearZcashReviewPhase) => {
    requireOrder(checkSession && capable(), 'The KeepKey changed')
    checkSession(phase ?? (started ? 'continue' : undefined))
    requireOrder(Date.now() < pinned.expiresAt, 'The order expired')
  }
  const refresh = async () => {
    check()
    try {
      return await fetchNearSwapOrder(expected, pinned)
    } finally {
      // The deadline can also pass while the final status read is in flight.
      check()
    }
  }
  async function prepare(sent: () => void) {
    requireOrder(!started, 'This order is already in review')
    const order = await refresh()
    return {
      managerSignature: order.managerSignature, projection: order.projection,
      sent() {
        requireOrder(!started, 'This order is already in review')
        check('start')
        started = true
        sent()
      },
      assertCurrent() { check(); order.assertCurrent() },
    }
  }
  return { prepare, refresh, proofHash: pinned.proofHash }
}
