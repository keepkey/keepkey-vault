import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { createSwapQuoteLeases, type NearZcashReviewPhase } from '../src/bun/swap-quote-lease'
import { nearOrderFixture } from './fixtures/near-swap-order-fixture'

const { terms, now, expected, status } = nearOrderFixture()
const { fromCaip, toCaip, from, recipient, amount, deposit } = expected
const request = { fromCaip, toCaip, amount, fromAddress: from, toAddress: recipient, slippageBps: 100 }
const pioneerOut = Number(terms.amountOut) / 1e18
const pioneer = { Quote: async () => ({ data: [{ integration: 'nearIntents', quote: {
  swapper: 'NEAR Intents', buyAmount: String(pioneerOut), amountOutMin: String(pioneerOut * 0.99),
  meta: { depositAddress: deposit },
  txs: [{ txParams: { to: deposit, recipientAddress: deposit, senderAddress: from, amount } }],
} }] }) }
const paths = { userData: '/tmp/kk-near-order-routing-unused' }
mock.module('electrobun/main', () => ({ Utils: { paths } }))
mock.module('electrobun/main/utils', () => ({ paths }))
mock.module('../src/bun/pioneer', () => ({
  getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture',
}))
const calls: string[] = []
let rejectOrder = false
let activityAt = Infinity, lookups = 0
let clock = now, session = 3
type Step = 'prepare' | 'queued' | 'order' | 'pczt' | 'status'
let onStep: (step: Step) => void
mock.module('../src/bun/txbuilder', () => ({
  normalizeBchAddress: (address: string) => address,
  buildTx: async () => ({ unsignedTx: { coin: 'Zcash', outputs: [{ address: deposit, amount: terms.amount }] } }),
  signTx: async () => { calls.push('plain'); throw Error('must never fall back') },
  broadcastTx: async () => { calls.push('broadcast'); return { txid: 'ab'.repeat(32) } },
}))
mock.module('../src/bun/txbuilder/zcash-transparent', () => ({
  signZcashTransparentTx: async (_wallet: unknown, _tx: unknown, { nearOrder }: any) => {
    expect(nearOrder.zatoshis).toBe(5000000n)
    expect(nearOrder.deposit).toBe(deposit)
    expect(nearOrder.refund).toBe(from)
    const proof = await nearOrder.prepare()
    expect(proof.payoutAddressN).toEqual([0x8000002c, 0x8000003c, 0x80000000, 0, 0])
    // Mirror withNearSwapOrder: a wait for the transport is still before 1714.
    onStep('queued')
    proof.assertCurrent()
    proof.sent()
    calls.push('order')
    if (rejectOrder) throw Error('Order cancelled')
    onStep('order')
    proof.assertCurrent() // 1714 acknowledged, before 1300
    calls.push('pczt')
    onStep('pczt')
    proof.assertCurrent() // both signature replies drained, before finalization
    return { serializedTx: 'fixture' }
  },
}))
const { executeSwap, getSwapQuote } = await import('../src/bun/swap')
const originalNow = Date.now, originalFetch = globalThis.fetch
beforeEach(() => {
  calls.length = 0
  rejectOrder = false
  lookups = 0
  activityAt = Infinity
  clock = now
  session = 3
  onStep = () => {}
  Date.now = () => clock
  globalThis.fetch = (async (url: any) => {
    expect(String(url)).toBe('https://1click.chaindefuser.com/v0/status?depositAddress=' + deposit)
    lookups++
    if (lookups === 3) onStep('prepare')
    if (lookups === 4) onStep('status')
    return Response.json(lookups >= activityAt ? { ...status, status: 'PROCESSING' } : status)
  }) as typeof fetch
})
afterEach(() => { Date.now = originalNow; globalThis.fetch = originalFetch })
async function setup({ maxAgeMs = 60_000, providerExpiry }: { maxAgeMs?: number; providerExpiry?: number } = {}) {
  const quote = await getSwapQuote(request, { capabilities: [38] })
  expect(quote.nearOrderReview?.amountOut).toBe(terms.amountOutFormatted)
  expect(quote.nearOrderReview?.minimum).toBe('0.022067689586487793')
  expect(quote.nearDepositIdentity?.verdict).toBe('verified')
  expect(JSON.stringify(quote)).not.toContain('managerSignature')
  if (providerExpiry !== undefined) quote.expiry = providerExpiry
  const leases = createSwapQuoteLeases(() => clock)
  const issued = leases.issue(request, quote, { chainId: 'zcash', decimals: 8 } as any,
    { chainId: 'ethereum' } as any, session, { quoteMaxAgeMs: maxAgeMs } as any)
  const input = { ...issued, fromChainId: 'zcash', toChainId: 'ethereum', amount, fromCaip, toCaip,
    nearOrderReview: undefined }
  const lease = leases.claim(input, session)
  expect(lease.params.nearOrderReview).toEqual(quote.nearOrderReview)
  const context: any = {
    wallet: { getPublicKeys: async () => [{ xpub: 'fixture' }] },
    getAllChains: () => CHAINS, getDeviceCapabilities: () => [38],
    checkOneClickSession: (phase?: NearZcashReviewPhase) => lease.beforeSign(session, 'swap', phase),
    nearPayoutEthAccount: recipient, pushSubStage: () => {},
    wrapSign: async (sign: () => Promise<any>) => { lease.beforeSign(session); return sign() },
  }
  return { params: lease.params, context }
}
test('ZEC to ETH pins the manager order, then verifies status before signing and broadcast', async () => {
  const { params, context } = await setup()
  await executeSwap(params, context)
  expect(calls).toEqual(['order', 'pczt', 'broadcast'])
  expect(lookups).toBe(4)
})
test('a rejected order never retries as a plain send', async () => {
  const { params, context } = await setup()
  rejectOrder = true
  await expect(executeSwap(params, context)).rejects.toThrow(/cancelled/i)
  expect(calls).toEqual(['order'])
})
test('a changed device or lost order cannot downgrade to a plain send', async () => {
  const { params, context } = await setup()
  await expect(executeSwap(params, { ...context, getDeviceCapabilities: () => [37] })).rejects.toThrow(/signed Zcash order/)
  await expect(executeSwap({ ...params, nearOrderReview: undefined }, context)).rejects.toThrow(/signed Zcash order/)
  expect(calls).toEqual([])
})
for (const n of [3, 4]) test('stops if the order is funded during review, check ' + n, async () => {
  const { params, context } = await setup()
  activityAt = n
  onStep = step => { if (step === 'pczt') clock += 65_000 }
  await expect(executeSwap(params, context)).rejects.toThrow(/activity|pending/i)
  expect(calls).toEqual(n === 3 ? [] : ['order', 'pczt'])
})

// Seconds since the quote was issued. The first two rows replay the observed
// review durations, including time already spent in the dialog before USB.
for (const [cap, start, order, pczt, statusRead] of [
  [60, 15, 24, 66, 66],
  [60, 56, 65, 75, 75],
  [30, 20, 30, 40, 41],
  [60, 5, 11, 59, 60],
]) test(`same pinned order completes once across the ${cap}s start window (${start}/${order}/${pczt}/${statusRead})`, async () => {
  const { params, context } = await setup({ maxAgeMs: cap * 1000 })
  const seconds = { prepare: start, queued: start, order, pczt, status: statusRead }
  clock = now + start * 1000
  onStep = step => { clock = now + seconds[step] * 1000 }
  await executeSwap(params, context)
  expect(calls).toEqual(['order', 'pczt', 'broadcast'])
  expect(lookups).toBe(4)
})

for (const maxAgeMs of [30_000, 60_000]) test(`transport queue cannot extend the ${maxAgeMs}ms start window`, async () => {
  const { params, context } = await setup({ maxAgeMs })
  onStep = step => { if (step === 'queued') clock += maxAgeMs }
  await expect(executeSwap(params, context)).rejects.toThrow(/quote has expired/i)
  expect(calls).toEqual([])
})

for (const at of ['queued', 'order', 'pczt', 'status'] as const) {
  test(`provider deadline still applies at ${at}`, async () => {
    const providerExpiry = Math.floor(now / 1000) + (at === 'queued' ? 15 : 90)
    const { params, context } = await setup({ providerExpiry })
    onStep = step => { if (step === at) clock = providerExpiry * 1000 }
    await expect(executeSwap(params, context)).rejects.toThrow(at === 'queued' ? /quote has expired/i : /NEAR_ZCASH_REVIEW_EXPIRED/)
    expect(calls).toEqual(at === 'queued' ? [] : at === 'order' ? ['order'] : ['order', 'pczt'])
  })
}

for (const at of ['prepare', 'pczt', 'status'] as const) test(`signed order deadline during ${at} takes precedence over later provider expiry`, async () => {
  const { params, context } = await setup({ providerExpiry: Math.floor(now / 1000) + 1800 })
  onStep = step => { if (step === at) clock = params.nearOrderReview!.expiresAt }
  await expect(executeSwap(params, context)).rejects.toThrow(at === 'prepare' ? /quote has expired/i : /NEAR_ZCASH_REVIEW_EXPIRED/)
  expect(calls).toEqual(at === 'prepare' ? [] : ['order', 'pczt'])
})

test('a new session after the order cannot start the PCZT', async () => {
  const { params, context } = await setup()
  onStep = step => { if (step === 'order') session++ }
  await expect(executeSwap(params, context)).rejects.toThrow(/session changed/i)
  expect(calls).toEqual(['order'])
})

test('loss of device support during the final status read blocks broadcast', async () => {
  const { params, context } = await setup()
  onStep = step => { if (step === 'status') context.getDeviceCapabilities = () => [37] }
  await expect(executeSwap(params, context)).rejects.toThrow(/KeepKey|capabilit/i)
  expect(calls).toEqual(['order', 'pczt'])
})
