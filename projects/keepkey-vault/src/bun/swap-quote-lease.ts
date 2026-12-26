import type { ExecuteSwapParams, SwapAsset, SwapQuote, SwapQuoteParams } from '../shared/types'
import type { SwapRisk } from '../shared/swap-risk'
import { canonicalizeCaip } from '../shared/swap-discovery'
import { CONFIRM_SLIPPAGE_BPS } from '../shared/slippage'
import { computeEffectiveSlippageBps } from '../shared/swap-warnings'
import { isNearIntentsPlainDepositSource, isNearIntentsRoute } from '../shared/swap-deposit-routing'
import { nearEthOrderDestination, NEAR_ZCASH_REVIEW_EXPIRED } from '../shared/near-swap-order'

/** Internal transport state only. Never take this from the execution request. */
export type NearZcashReviewPhase = 'start' | 'continue'

const assetKey = (value: string) => {
  const key = canonicalizeCaip(value)
  return key.startsWith('eip155:') ? key.toLowerCase() : key
}

const stable = (value: any): string => JSON.stringify(value, (_key, row) => row && typeof row === 'object' && !Array.isArray(row)
  ? Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))) : row)
const routeFields = ['memo', 'inboundAddress', 'router', 'expiry', 'expectedOutput', 'integration', 'swapper', 'relayTx'] as const
/** Device prompts that carry no rate (swap.ts wrapSign operations / protectSign
 * kinds): the ERC-20 approval and the ClearSign signer trust before it. Any
 * other step, including one added later, stays bound to the quote's age. */
const APPROVAL_STEPS = new Set(['approval', 'erc20Approve'])
const RATE_FREE_STEPS = new Set([...APPROVAL_STEPS, 'loadClearsignSigner'])

/** Wallet-session-local, immutable, bounded quotes. Claim synchronously before
 * any await, and recheck immediately before each device signature: the session
 * always, the age only for quote-bound steps. Pre-sign build failures can
 * retry; an attempted signature consumes the quote even if the device or
 * broadcast response is lost. */
export function createSwapQuoteLeases(now = Date.now, id = () => crypto.randomUUID()) {
  type Entry = { params: SwapQuoteParams; quote: SwapQuote; from: SwapAsset; to: SwapAsset; session: number; consumed: boolean }
  const entries = new Map<string, Entry>()
  let active: string | undefined
  function issue(params: SwapQuoteParams, quote: SwapQuote, from: SwapAsset, to: SwapAsset, session: number, risk: SwapRisk): SwapQuote {
    if (!Number.isFinite(Number(quote.expectedOutput)) || Number(quote.expectedOutput) <= 0
      || !Number.isFinite(Number(quote.minimumOutput)) || Number(quote.minimumOutput) < 0
      || Number(quote.minimumOutput) > Number(quote.expectedOutput)) throw new Error('Invalid swap output amounts. Get a new quote.')
    for (const [key, row] of entries) if (row.quote.quoteExpiresAt! <= now() && key !== active) entries.delete(key)
    while (entries.size >= 100) {
      const oldest = [...entries.keys()].find(key => key !== active)
      if (!oldest) throw new Error('Swap quote storage is busy')
      entries.delete(oldest)
    }
    const created = now()
    const expires = Math.min(created + risk.quoteMaxAgeMs, quote.expiry == null ? Infinity : quote.expiry * 1000,
      quote.oneClickReview?.expiresAt ?? Infinity, quote.nearOrderReview?.expiresAt ?? Infinity)
    if (!Number.isFinite(expires) || expires <= created) throw new Error('Swap quote has expired. Get a new quote.')
    // Pioneer's NEAR answer has no decimals. The tracker cannot settle a token without them.
    const near = quote.nearIntentsTracking
    const result = { ...quote, quoteId: id(), quoteCreatedAt: created, quoteExpiresAt: expires, risk,
      ...(near && { nearIntentsTracking: { ...near, sourceDecimals: near.sourceDecimals ?? from.decimals, destinationDecimals: near.destinationDecimals ?? to.decimals } }) }
    entries.set(result.quoteId, structuredClone({ params, quote: result, from, to, session, consumed: false }))
    return result
  }
  function claim(input: ExecuteSwapParams, session: number) {
    const row = input.quoteId ? entries.get(input.quoteId) : undefined
    if (!row) throw new Error('A fresh KeepKey Desktop quoteId is required. Get a new quote before executing.')
    let attempted = false, approved = false, finished = false
    let review: { expiresAt: number; monotonicEnd: number } | undefined
    const fresh = (currentSession: number, quoteBound = true) => {
      if (currentSession !== row.session) throw new Error('Wallet or API session changed. Get a new quote.')
      // Reaching the swap after an approval step means that approval was broadcast.
      if (quoteBound && now() >= row.quote.quoteExpiresAt!) throw new Error(approved
        ? 'The approval was sent, but the swap quote expired while it confirmed. Get a new quote to finish the swap.'
        : 'Swap quote has expired. Review a new quote before signing.')
    }
    fresh(session)
    if (row.consumed) throw new Error('This swap quote was already used. Check transaction history before retrying.')
    if (active) throw new Error('Another swap execution is already in progress.')
    const { params, quote, from, to } = row
    const same = (key: string, expected: unknown, actual: unknown) => {
      if (stable(actual) !== stable(expected)) throw new Error(`Swap quote mismatch: ${key}. Review a new quote.`)
    }
    same('fromCaip', assetKey(params.fromCaip), assetKey(input.fromCaip))
    same('toCaip', assetKey(params.toCaip), assetKey(input.toCaip))
    same('fromChainId', from.chainId, input.fromChainId)
    same('toChainId', to.chainId, input.toChainId)
    if (input.amount !== params.amount && input.amount !== quote.netFromAmount) throw new Error('Swap quote mismatch: amount. Review a new quote.')
    same('isMax', !!params.isMax, !!input.isMax)
    if (input.feeLevel != null) same('feeLevel', params.feeLevel ?? 5, input.feeLevel)
    if (input.fromAddressOverride != null) same('source address', params.fromAddress, input.fromAddressOverride)
    if (input.toAddressOverride != null) same('destination address', params.toAddress, input.toAddressOverride)
    if (input.receiveAccount != null) same('receive account', params.receiveAccount, input.receiveAccount)
    same('source account', params.fromEvmAddressIndex ?? 0, input.fromEvmAddressIndex ?? 0)
    same('source account path', params.fromPath ?? null, input.fromPath ?? null)
    if (input.tokenDecimals != null) same('token decimals', from.decimals, input.tokenDecimals)
    for (const key of routeFields) same(key, quote[key], input[key])
    if (quote.risk!.blocked) throw new Error('This route exceeds the 5% cost limit for trades of $1,000 or more.')
    if (quote.risk!.requiresAcknowledgment && input.riskAcknowledged !== true) throw new Error('Review and acknowledge the cost risk for this quote before signing.')
    // The dialog's high-slippage checkbox, enforced here so REST callers meet it too (audit v4 V1).
    if (computeEffectiveSlippageBps(quote.slippageBps, params.slippageBps ?? 0) > CONFIRM_SLIPPAGE_BPS && input.slippageAcknowledged !== true) {
      throw new Error(`Slippage tolerance above ${CONFIRM_SLIPPAGE_BPS / 100}% must be acknowledged (slippageAcknowledged) before signing.`)
    }
    const quoteId = input.quoteId
    active = quoteId
    return {
      quote: structuredClone(quote),
      params: structuredClone({ ...input, ...Object.fromEntries(routeFields.map(key => [key, quote[key]])), fromCaip: params.fromCaip, toCaip: params.toCaip, amount: quote.netFromAmount ?? params.amount,
        isMax: quote.netFromAmount ? false : params.isMax, feeLevel: params.feeLevel ?? 5, minimumOutput: quote.minimumOutput,
        fromAddressOverride: params.fromAddress, toAddressOverride: params.toAddress, receiveAccount: params.receiveAccount,
        tokenDecimals: from.decimals, oneClickReview: quote.oneClickReview, nearOrderReview: quote.nearOrderReview }) as ExecuteSwapParams,
      /** `step` is the wrapSign operation or protectSign kind about to prompt the device. */
      beforeSign(currentSession: number, step = 'swap', phase?: NearZcashReviewPhase) {
        if (finished || row.consumed || active !== quoteId) throw new Error('This swap review is no longer active.')
        // Only the very same order already handed to the KeepKey may outlive
        // the short price-preview window. A new device request must start fresh.
        fresh(currentSession, phase !== 'continue' && !RATE_FREE_STEPS.has(step))
        if (phase !== undefined) {
          const pinned = quote.nearOrderReview
          const zecDeposit = from.chainId === 'zcash' && !quote.relayTx
          const ethDeposit = from.chainId === 'ethereum' && to.chainId === nearEthOrderDestination(params.fromCaip, params.toCaip) &&
            quote.relayTx?.isDepositChannel &&
            quote.relayTx.chainId === 1 && quote.relayTx.data === '0x' && !quote.memo && !quote.router &&
            quote.relayTx.to.toLowerCase() === quote.inboundAddress.toLowerCase()
          if (step !== 'swap' || !(zecDeposit || ethDeposit) || !isNearIntentsRoute(quote) ||
              !pinned || !/^[a-f0-9]{64}$/.test(pinned.proofHash) || quote.oneClickReview) {
            throw new Error('Expected a verified NEAR swap order.')
          }
          if (phase === 'start') {
            if (review) throw new Error('The KeepKey already started reviewing this order.')
            const expiresAt = Math.min(pinned.expiresAt, quote.expiry == null ? Infinity : quote.expiry * 1000)
            const remaining = expiresAt - now()
            if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('Swap quote has expired. Get a new quote.')
            review = { expiresAt, monotonicEnd: performance.now() + remaining }
          } else {
            if (!review) throw new Error('The KeepKey has not started reviewing this order.')
            if (now() >= review.expiresAt || performance.now() >= review.monotonicEnd) {
              throw new Error(NEAR_ZCASH_REVIEW_EXPIRED + ' The order expired during review. KeepKey Desktop did not broadcast it.')
            }
          }
        }
        attempted = true
        approved ||= APPROVAL_STEPS.has(step)
      },
      finish(succeeded: boolean) {
        if (finished) return
        finished = true
        row.consumed ||= attempted || succeeded
        if (active === quoteId) active = undefined
      },
    }
  }
  // A read-only retry must not issue another order, renew the rate, consume
  // the quote, or accept an address supplied by the renderer.
  function nearDepositForRecheck(quoteId: string, session: number) {
    const row = entries.get(quoteId)
    if (!row || row.session !== session || row.consumed || active === quoteId || now() >= row.quote.quoteExpiresAt!
      || !isNearIntentsRoute(row.quote) || !isNearIntentsPlainDepositSource(row.params.fromCaip)
      || !row.quote.inboundAddress || row.quote.memo || row.quote.relayTx || row.quote.nearOrderReview) {
      throw new Error('NEAR deposit review unavailable. Get a new quote.')
    }
    return {
      fromCaip: row.params.fromCaip, toCaip: row.params.toCaip, depositAddress: row.quote.inboundAddress,
      amount: row.quote.netFromAmount ?? row.params.amount, expectedOutput: row.quote.expectedOutput, minimumOutput: row.quote.minimumOutput,
      from: row.params.fromAddress, recipient: row.params.toAddress,
    }
  }
  return { issue, claim, nearDepositForRecheck }
}
