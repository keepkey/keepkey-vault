import { createHash, createPublicKey, verify } from 'node:crypto'
import { base58 } from '@scure/base'
import { oneClickAssetId } from '../shared/near-deposit'

// @defuse-protocol/one-click-sdk-typescript 0.1.26, src/quote-signature.ts.
// Pin the production key locally. Never accept a key from a status/quote or RPC.
const ONE_CLICK_KEY = 'reYaWhvwu8Jzo3WUM3zhn6VrhuMEF4eADL17qtRVifc'
const requiredRequest = ['dry', 'swapType', 'slippageTolerance', 'originAsset', 'depositType',
  'destinationAsset', 'amount', 'refundTo', 'refundType', 'recipient', 'recipientType']
const optionalRequest = ['quoteWaitingTimeMs', 'referral', 'virtualChainRecipient',
  'virtualChainRefundRecipient', 'customRecipientMsg']
const requiredQuote = ['amountIn', 'amountInFormatted', 'amountInUsd', 'minAmountIn',
  'amountOut', 'amountOutFormatted', 'amountOutUsd', 'minAmountOut', 'depositAddress']
const optionalQuote = ['depositMemo', 'deadline', 'timeWhenInactive', 'timeEstimate', 'refundFee', 'withdrawFee']

/** The non-dry SDK projection is flat. quote.deadline replaces the request
 * deadline even when absent. Never trust fields excluded from this projection. */
export function signedOneClickDeposit(response: unknown, trustedKey = ONE_CLICK_KEY):
  { address: string; originAsset: string } | undefined {
  const proof = signedOneClickProof(response, trustedKey)
  if (proof) return { address: proof.address, originAsset: proof.originAsset }
}

export function signedOneClickProof(response: unknown, trustedKey = ONE_CLICK_KEY) {
  try {
    const { quoteRequest: request, quote, timestamp, signature } = response as Record<string, any>
    // Dry signatures don't cover depositAddress. A shared address requiring a
    // memo cannot identify a destination by address alone.
    if (request.dry !== false || request.depositType !== 'ORIGIN_CHAIN'
      || typeof request.originAsset !== 'string' || !request.originAsset
      || typeof quote.depositAddress !== 'string' || !/^[A-Za-z0-9:]{1,160}$/.test(quote.depositAddress)
      || (quote.depositMemo != null && quote.depositMemo !== '')
      || typeof timestamp !== 'string' || !timestamp
      || typeof signature !== 'string' || !/^(ed25519:)?[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) return

    const flat: Record<string, unknown> = { timestamp }
    for (const key of requiredRequest) flat[key] = request[key]
    for (const key of optionalRequest) if (request[key]) flat[key] = request[key]
    for (const key of requiredQuote) flat[key] = quote[key]
    for (const key of optionalQuote) if (quote[key]) flat[key] = quote[key]
    for (const value of Object.values(flat)) {
      if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isSafeInteger(value)) return
    }
    const encoded = base58.decode(signature.replace(/^ed25519:/, ''))
    if (encoded.length > 64) return
    // Some 1Click replies encode the signature as an integer, dropping leading zeroes.
    const sig = new Uint8Array(64)
    sig.set(encoded, 64 - encoded.length)
    const rawKey = base58.decode(trustedKey)
    if (rawKey.length !== 32) return
    const der = Buffer.alloc(44)
    der.write('302a300506032b6570032100', 'hex') // Ed25519 SPKI
    der.set(rawKey, 12)
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' })
    // The signed ID of a renamed coin can differ from the echoed one. Both name
    // the same coin, so accept either and return the exact bytes that were signed.
    const payload = [flat, { ...flat, originAsset: oneClickAssetId(flat.originAsset), destinationAsset: oneClickAssetId(flat.destinationAsset) }]
      .map(fields => JSON.stringify(fields, Object.keys(fields).sort()))
      .find(text => verify(null, Buffer.from(base58.encode(Uint8Array.from(createHash('sha256').update(text).digest()))), key, sig))
    if (!payload) return
    return { address: quote.depositAddress as string, originAsset: request.originAsset as string,
      projection: new TextEncoder().encode(payload), managerSignature: Uint8Array.from(sig) }
  } catch {
    return undefined
  }
}
