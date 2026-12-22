import { afterEach, expect, mock, test } from 'bun:test'
import { oneClickFixture, sides } from './fixtures/near-oneclick'

// Exercise route selection and the signed order verifier together. No direct
// quote, hardware access, or live traffic is needed for these expired fixtures.
let routes: unknown[] = []
const pioneer = { Quote: mock(async () => ({ data: routes })) }
mock.module('../src/bun/pioneer', () => ({
  getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture',
}))
const paths = { userData: '/tmp/kk-oneclick-routing-unused' }
mock.module('electrobun/main', () => ({ Utils: { paths } }))
mock.module('electrobun/main/utils', () => ({ paths }))
const { getSwapQuote } = await import('../src/bun/swap')

const originalFetch = globalThis.fetch
const originalNow = Date.now
afterEach(() => {
  globalThis.fetch = originalFetch
  Date.now = originalNow
  pioneer.Quote.mockClear()
  routes = []
})

function fixture(side: typeof sides[number], integrationOnly = false) {
  const { spec, now, status, order, tx } = oneClickFixture(side)
  Date.now = () => now
  const calls: string[] = []
  const lookup = 'GET https://1click.chaindefuser.com/v0/status?depositAddress=' + spec.deposit
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    // The ordinary EVM route selector may look for a token description.
    if (String(url).endsWith('/v1/evm/schema')) return new Response(null, { status: 404 })
    const call = (init?.method ?? 'GET') + ' ' + url
    calls.push(call)
    if (call !== lookup) throw new Error('Unexpected request')
    return Response.json(status)
  }) as typeof fetch

  const txParams = { chainId: 1, to: tx.to, data: tx.data, value: tx.value, recipientAddress: spec.deposit }
  const quote = {
    swapper: integrationOnly ? undefined : 'NEAR Intents',
    buyAmount: order.review.amountOut, amountOutMin: order.review.minimum,
    txs: [{ txParams }],
  }
  const integration = integrationOnly ? 'nearIntents' : 'shapeshiftSwap'
  routes = [{ integration, quote }]
  const request = (capabilities: number[] = [37], toCaip = spec.toCaip) => getSwapQuote({
    fromCaip: spec.fromCaip, toCaip, amount: spec.amount,
    fromAddress: spec.from, toAddress: spec.recipient, slippageBps: spec.slippageBps,
  }, { firmwareVersion: '7.17.0', capabilities })
  return { request, quote, txParams, status, order, lookup, calls }
}

for (const side of sides) {
  for (const integrationOnly of [false, true]) {
    test(`automatic 1Click from ${side} via NEAR ${integrationOnly ? 'integration' : 'swapper'}`, async () => {
      const { request, order, lookup, calls } = fixture(side, integrationOnly)
      const result = await request()
      expect(pioneer.Quote).toHaveBeenCalledTimes(1)
      expect(calls).toEqual([lookup])
      expect(result.router).toBeUndefined()
      expect(result.inboundAddress).toBe(order.deposit)
      expect(result.nearDepositIdentity?.verdict).toBe('verified')
      expect(result.oneClickReview).toEqual(order.review)
      expect(result.relayTx?.isDepositChannel).toBe(true)
    })
  }
}

test('the firmware version alone does not enable 1Click', async () => {
  const { request, calls } = fixture('eth')
  const result = await request([])
  expect(result.swapper).toBe('NEAR Intents')
  expect(result.oneClickReview).toBeUndefined()
  expect(calls).toEqual([])
})

test('a NEAR route outside the firmware ETH and USDT profile stays unchanged', async () => {
  const { request, calls } = fixture('eth')
  const result = await request([37], 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')
  expect(result.swapper).toBe('NEAR Intents')
  expect(result.oneClickReview).toBeUndefined()
  expect(calls).toEqual([])
})

test('a competing NEAR quote does not override a selected non-NEAR route', async () => {
  const { request, quote, calls } = fixture('eth')
  routes.push({ integration: 'shapeshiftSwap', quote: { ...quote, swapper: 'Chainflip', buyAmount: '42' } })
  const result = await request()
  expect(result.swapper).toBe('Chainflip')
  expect(result.oneClickReview).toBeUndefined()
  expect(calls).toEqual([])
})

test('a real router cannot be silently dropped from the NEAR payment', async () => {
  const { request, quote, calls } = fixture('usdt')
  Object.assign(quote, { router: '0x2222222222222222222222222222222222222222' })
  await expect(request()).rejects.toThrow(/direct 1Click payment/)
  expect(calls).toEqual([])
})

test('a bad signature refuses the quote without a direct order or a downgrade', async () => {
  const { request, status, calls, lookup } = fixture('eth')
  status.quoteResponse.quote.amountOut = '1'
  await expect(request()).rejects.toThrow(/Invalid manager signature/)
  expect(calls).toEqual([lookup])
})

test('a token payment differing from the signed deposit is refused', async () => {
  const { request, txParams, calls, lookup } = fixture('usdt')
  txParams.data = '0xa9059cbb' + '0'.repeat(128)
  await expect(request()).rejects.toThrow(/differs from the signed deposit/)
  expect(calls).toEqual([lookup])
})

test('the NEAR 1Click display alias also requires a verified order for a supported pair', async () => {
  const { request, quote, status } = fixture('eth')
  quote.swapper = 'NEAR 1Click'
  expect((await request()).oneClickReview).toBeDefined()
  status.quoteResponse.quote.amountOut = '1'
  await expect(request()).rejects.toThrow(/Invalid manager signature/)
})
