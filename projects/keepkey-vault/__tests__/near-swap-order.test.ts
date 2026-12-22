import { describe, expect, test } from 'bun:test'
import { nearOrderFixture as fixture, ZEC, ETH, BASE } from './fixtures/near-swap-order-fixture'
import { fetchNearSwapOrder, nearUtxoPayout, verifyNearSwapOrder } from '../src/bun/near-swap-order'
import { CHAINS } from '../src/shared/chains'
import { swapReceiveRequest } from '../src/shared/swap-receive'
import { supportsNearSwapOrder } from '../src/shared/near-swap-order'
import { ONE_CLICK_TOKENS } from '../src/shared/near-oneclick'
import { oneClickFixture, sides } from './fixtures/near-oneclick'
import samples from './fixtures/near-swap-order.json'

describe('NEAR wire 1714 payout paths', () => {
  const bitcoin = CHAINS.find(c => c.id === 'bitcoin')!
  const litecoin = CHAINS.find(c => c.id === 'litecoin')!
  for (const [scriptType, purpose, wire] of [
    ['p2pkh', 44, 0], ['p2sh-p2wpkh', 49, 4], ['p2wpkh', 84, 3], ['p2tr', 86, 5],
  ] as const) test(scriptType + ' uses the protocol input script enum and matching BIP path', () => {
    for (const chain of scriptType === 'p2tr' ? [bitcoin] : [bitcoin, litecoin]) {
      const accountIndex = chain === bitcoin ? 2 : 0
      const request = swapReceiveRequest(chain, { scriptType, accountIndex })
      expect(nearUtxoPayout(request)).toEqual({ payoutScriptType: wire,
        payoutAddressN: [0x80000000 + purpose, chain === bitcoin ? 0x80000000 : 0x80000002, 0x80000000 + accountIndex, 0, 0] })
    }
  })
  test('unsupported scripts and out-of-range accounts never become payout paths', () => {
    expect(() => swapReceiveRequest(litecoin, { scriptType: 'p2tr', accountIndex: 0 })).toThrow()
    expect(() => swapReceiveRequest(litecoin, { scriptType: 'p2wpkh', accountIndex: 1 })).toThrow()
    expect(() => swapReceiveRequest(bitcoin, { scriptType: 'p2wpkh', accountIndex: 2 ** 32 })).toThrow()
  })
})

describe('NEAR wire 1714 order validation', () => {
  for (const id of Object.keys(samples) as (keyof typeof samples)[]) {
    test(id + ' reproduces the exact firmware projection and signature', () => {
      const { terms, signature, now, status, expected } = fixture(id)
      const verified = verifyNearSwapOrder(status, expected, undefined, now)
      expect(new TextDecoder().decode(verified.projection)).toBe(JSON.stringify(terms, Object.keys(terms).sort()))
      expect(Buffer.from(verified.managerSignature).toString('hex')).toBe(signature)
      expect(verified.amountOut).toBe(expected.expectedOutput)
      expect(verified.slippageBps).toBe(expected.slippageBps)
      expect(verified.expiresAt).toBe(now + 599_000)
    })
  }
  for (const side of sides) {
    test(side + ' on Ethereum also matches the pinned production manager', () => {
      const { reply, status, order, spec, now } = oneClickFixture(side)
      const result = verifyNearSwapOrder(status, { ...spec, expectedOutput: reply.quote.amountOutFormatted }, undefined, now)
      expect(result.projection).toEqual(order.proof.projection)
      expect(result.managerSignature).toEqual(order.proof.managerSignature)
    })
  }
  test('binds the exact ZEC payment and ETH output through signing despite Pioneer number conversion', () => {
    const { now, expected, status } = fixture()
    const pioneer = { ...expected, pioneerQuote: true, expectedOutput: '0.022290595541906863', minimum: '0.022067689586487794' }
    const order = verifyNearSwapOrder(status, pioneer, undefined, now)
    expect(order.amountOut).toBe('0.022290595541906862')
    expect(order.minimum).toBe('0.022067689586487793')
    const exact = { ...expected, minimum: order.minimum }
    expect(verifyNearSwapOrder(status, exact, order, now + 90_000).proofHash).toBe(order.proofHash)
    expect(() => verifyNearSwapOrder(status, pioneer, order, now)).toThrow(/output/)
    expect(() => verifyNearSwapOrder(status, { ...pioneer, minimum: '0.022' }, undefined, now)).toThrow(/minimum/)
    for (const change of [{ amount: '0.05000001' }, { amount: '0.04999999' }, { expectedOutput: pioneer.expectedOutput },
      { minimum: pioneer.minimum }, { from: expected.deposit }, { deposit: expected.from }, { recipient: '0x' + '12'.repeat(20) },
      { slippageBps: 99 }, { fromCaip: ETH }, { toCaip: BASE }, { toCaip: ONE_CLICK_TOKENS.usdt }]) {
      expect(() => verifyNearSwapOrder(status, { ...exact, ...change }, order, now)).toThrow()
    }
    for (const change of [{ proofHash: '00'.repeat(32) }, { expiresAt: order.expiresAt + 1 },
      { amountOut: '1' }, { minimum: '0' }, { slippageBps: 500 }]) {
      expect(() => verifyNearSwapOrder(status, exact, { ...order, ...change }, now)).toThrow(/changed/)
    }
  })
  test('ignores app fee metadata in payment math and rejects unknown order extensions', () => {
    const { status, reply, expected, now } = fixture('eth-zec-fee')
    const check = () => verifyNearSwapOrder(status, expected, undefined, now)
    const original = check()
    reply.quoteRequest.appFees = [{ recipient: 'keepkey.near', fee: 30 }]
    expect(check().proofHash).toBe(original.proofHash)
    expect(check().minimum).toBe('0.02125917')
    for (const changes of [{ appFees: [{}] }, { appFees: [{ recipient: 'keepkey.near', fee: 501 }] },
      { dry: true }, { depositMode: 'MEMO' }, { extra: 'other' }, { referral: 'other' }, { insured: true },
      { refundType: 'INTENTS' }, { recipientType: 'INTENTS' }, { virtualChainRecipient: 'other' }]) {
      const order = { ...reply, quoteRequest: { ...reply.quoteRequest, ...changes } }
      expect(() => verifyNearSwapOrder({ ...status, quoteResponse: order }, expected, undefined, now)).toThrow()
    }
    reply.quote.depositMemo = 'required'
    expect(check).toThrow()
  })
  test('rejects wrong manager, altered terms, activity and stale or future orders', () => {
    const { status, expected, reply, now } = fixture()
    const check = (s: unknown = status, time = now) => verifyNearSwapOrder(s, expected, undefined, time)
    for (const change of [{ amountOut: '1' }, { minAmountOut: '1' }, { refundFee: '1' },
      { depositAddress: expected.from }, { amountInFormatted: '5' }]) {
      expect(() => check({ ...status, quoteResponse: { ...reply, quote: { ...reply.quote, ...change } } })).toThrow(/signature/)
    }
    expect(() => check({ ...status, quoteResponse: { ...reply, signature: fixture('eth-base').reply.signature } })).toThrow(/signature/)
    for (const change of [{ depositedAmount: '1' }, { depositedAmount: undefined }, { originChainTxHashes: ['x'] },
      { intentHashes: ['x'] }, { nearTxHashes: ['x'] }, { destinationChainTxHashes: ['x'] }, { intentHashes: undefined }]) {
      expect(() => check({ ...status, swapDetails: { ...status.swapDetails, ...change } })).toThrow(/activity/)
    }
    expect(() => check({ ...status, status: 'SUCCESS' })).toThrow()
    expect(() => check(status, now + 599_000)).toThrow()
    expect(() => check(status, now - 6_001)).toThrow()
    reply.quoteRequest.deadline = new Date(now).toISOString()
    expect(() => check()).toThrow(/expired/)
  })
  test('rejects wrong networks, unknown contracts and unsupported sending paths', () => {
    expect(supportsNearSwapOrder(ZEC, ETH)).toBe(true)
    expect(supportsNearSwapOrder(ETH, ZEC)).toBe(true)
    for (const caip of [ZEC, 'eip155:11155111/slip44:60', 'eip155:1/erc20:0x' + '12'.repeat(20), ETH + '/extra']) {
      expect(supportsNearSwapOrder(ZEC, caip)).toBe(false)
    }
  })
  test('rechecks fresh status on the fixed origin and rejects duplicate keys and oversized replies', async () => {
    const { expected, status, now } = fixture()
    const saved = globalThis.fetch, clock = Date.now
    let body = JSON.stringify(status), calls = 0
    try {
      Date.now = () => now
      globalThis.fetch = (async (url: unknown, options: RequestInit) => {
        expect(url).toBe('https://1click.chaindefuser.com/v0/status?depositAddress=' + expected.deposit)
        expect(options).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' })
        calls++
        return new Response(body)
      }) as typeof fetch
      const order = await fetchNearSwapOrder(expected)
      order.assertCurrent()
      await fetchNearSwapOrder(expected, order)
      expect(calls).toBe(2)
      body = '{"statu\\u0073":"SUCCESS",' + body.slice(1)
      await expect(fetchNearSwapOrder(expected, order)).rejects.toThrow(/Duplicate/)
      body = ' '.repeat(32_769)
      await expect(fetchNearSwapOrder(expected, order)).rejects.toThrow(/Oversized/)
      body = '{"partial":'
      await expect(fetchNearSwapOrder(expected, order)).rejects.toThrow(/Could not confirm deposit status/)
      Date.now = () => order.expiresAt
      expect(order.assertCurrent).toThrow(/expired/)
    } finally {
      globalThis.fetch = saved
      Date.now = clock
    }
  })
})
