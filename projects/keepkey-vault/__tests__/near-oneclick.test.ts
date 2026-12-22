import { describe, test, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { verifyOneClickOrder, verifyOneClickStatus } from '../src/bun/near-oneclick'
import { encodeOneClick, oneClickRoute, signOneClickWire } from '../src/bun/near-oneclick-sign'
import { oneClickFixture, sides } from './fixtures/near-oneclick'

describe('1Click mainnet deposit review', () => {
  for (const side of sides) for (const legacy of [false, true]) {
    test(side + (legacy ? ' legacy' : ' type 2') + ' matches firmware wire and independent digest', () => {
      const { tx, order, expected } = oneClickFixture(side, legacy)
      const { bytes, digest } = encodeOneClick(tx, order)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(expected.wire)
      expect(digest).toBe('0x' + expected.digest)
    })
  }
  test('requires signed terms and a pending, unused, current order', () => {
    const { reply, spec, now, order, status } = oneClickFixture('eth')
    const check = (s: any, t = now) => verifyOneClickStatus(s, spec, order.review, t)
    expect(check(status).review).toEqual(order.review)
    expect(() => check(status, order.review.expiresAt)).toThrow()
    expect(() => check(status, now - 7000)).toThrow()
    for (const change of [{ depositedAmount: '1' }, { originChainTxHashes: [1] }, { intentHashes: [1] },
      { destinationChainTxHashes: [1] }, { nearTxHashes: [1] }, { intentHashes: undefined }]) {
      expect(() => check({ ...status, swapDetails: { ...status.swapDetails, ...change } })).toThrow()
    }
    expect(() => check({ ...status, status: 'SUCCESS' })).toThrow()
    for (const change of [{ recipient: spec.deposit }, { from: spec.deposit }, { deposit: spec.from },
      { slippageBps: 99 }, { amount: '0.030000000000000001' }, { expectedOutput: '0' }, { minimum: '0' },
      { fromCaip: 'eip155:10/slip44:60' }, { toCaip: spec.fromCaip }]) {
      expect(() => verifyOneClickOrder(reply, { ...spec, ...change }, now)).toThrow()
    }
    for (const change of [{ insured: true }, { appFees: [{}] }, { depositMode: 'MEMO' }, { unknown: true }]) {
      expect(() => verifyOneClickOrder({ ...reply, quoteRequest: { ...reply.quoteRequest, ...change } }, spec, now)).toThrow()
    }
    reply.quote.minAmountOut = '1'
    expect(() => check(status)).toThrow(/signature/)
  })
  test('rejects changed payment, approval, chain, account, nonce and fees before transport', () => {
    const { tx, order } = oneClickFixture('usdt')
    for (const change of [{ gasPrice: '1' }, { maxPriorityFeePerGas: '2000000001' }, { maxFeePerGas: '1000000000000' },
      { nonce: '9007199254740992' }, { gasLimit: '44999' }, { gasLimit: '200001' }, { value: '1' }, { type: 1 },
      { chainId: 10 }, { txMetadata: {} }, { addressNList: [...tx.addressNList.slice(0, 4), 1] },
      { to: order.owner }, { data: tx.data.replace('a9059cbb', '095ea7b3') }, { data: tx.data + '00' }]) {
      expect(() => encodeOneClick({ ...tx, ...change }, order)).toThrow()
    }
  })
  test('missing capabilities, downgraded quote, device refusal and incomplete responses stop here', async () => {
    const { tx, order, spec } = oneClickFixture('eth')
    const params = { ...spec, integration: 'nearIntents', relayTx: { isDepositChannel: true }, oneClickReview: order.review } as any
    expect(oneClickRoute(params, [37])).toBe(true)
    expect(() => oneClickRoute(params, [])).toThrow()
    expect(() => oneClickRoute({ ...params, oneClickReview: undefined }, [37])).toThrow()
    let calls = 0
    const refused = { call: async (id: number) => { calls++; expect(id).toBe(1713); throw new Error('denied') } }
    await expect(signOneClickWire(refused, tx, order)).rejects.toThrow('denied')
    expect(calls).toBe(1)
    await expect(signOneClickWire({ call: async () => ({ message_enum: 2 } as any) }, tx, order)).rejects.toThrow()
  })
})
