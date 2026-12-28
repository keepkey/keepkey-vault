// KEEPKEY-310: a Base send went out at 0.006 gwei (Pioneer's quote) while the network's base
// fee was 0.0066–0.0079 gwei. Base, Optimism and Arbitrum now sign over the live base fee.
// Real builder with fake Pioneer replies; no device, network or signing.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as pioneerEvm from '../src/bun/pioneer-evm'
import * as evm from '../src/bun/txbuilder/evm'
import { CHAINS } from '../src/shared/chains'
import { GAS_PRICE_ERROR, networkGasPriceGwei } from '../src/shared/gas-price-errors'

const { buildEvmTx } = evm
const from = '0x000000000000000000000000000000000000bEEF'
const to = '0x000000000000000000000000000000000000dEaD'
const usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const L2S = ['base', 'optimism', 'arbitrum']
const BASE_FEE = 7_800_000n // 0.0078 gwei
const FLOOR = 11_700_000n // × 1.5

const chain = (id: string) => CHAINS.find(c => c.id === id)!
const word = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}`
const answer = (data: unknown) => async () => ({ data: { success: true, data } })

function pioneer(quote: string | Record<string, string>, EvmReadRpc: any = answer(word(BASE_FEE))) {
  const reads: any[] = []
  return {
    reads,
    // The recipient's code is a separate read (evm-recipient-gas.test.ts): a plain wallet here.
    EvmReadRpc: (body: any) => body.method === 'eth_getCode' ? answer('0x')() : (reads.push(body), EvmReadRpc(body)),
    GetGasPriceByNetwork: async () => ({ data: typeof quote === 'string' ? { average: quote } : quote }),
    GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
    GetBalanceAddressByNetwork: async () => ({ data: { balance: '10' } }),
    GetTokenBalance: async () => ({ data: '1000' }),
  }
}
const send = (p: any, id: string, extra: Record<string, unknown> = {}) =>
  buildEvmTx(p, chain(id), { to, amount: '0.01', fromAddress: from, ...extra })
const token = (id: string) => ({ amount: '5', caip: `eip155:${chain(id).chainId}/erc20:${usdc}`, tokenDecimals: 6 })

let originalFetch: typeof fetch
beforeEach(() => { originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error('offline') }) as unknown as typeof fetch })
afterEach(() => { globalThis.fetch = originalFetch })

describe('sends are never signed under the live base fee', () => {
  for (const id of L2S) for (const [level, feeLevel] of [['slow', 1], ['normal', 5], ['fast', 10]] as const) {
    test(`${id} ${level}: quote 0.006, base fee 0.0078 gwei → 0.0117, native and USDC`, async () => {
      for (const extra of [{}, token(id)]) {
        const tx = await send(pioneer('0.006'), id, { feeLevel, ...extra })
        expect(BigInt(tx.gasPrice)).toBe(FLOOR)
        expect(Number(tx.fee)).toBeCloseTo(Number(BigInt(tx.gasLimit) * FLOOR) / 1e18, 18)
      }
    })
  }

  test('a quote over the floor is signed as before, at every level', async () => {
    for (const [feeLevel, wei] of [[1, 20_000_000n], [5, 20_000_000n], [10, 30_000_000n]] as const) {
      expect(BigInt((await send(pioneer('0.02'), 'base', { feeLevel })).gasPrice)).toBe(wei)
    }
  })

  test('the headroom is rounded up', async () => {
    expect(BigInt((await send(pioneer('0.006', answer(word(7_800_001n))), 'base')).gasPrice)).toBe(11_700_002n)
  })

  test('Max reserves gas at the raised price', async () => {
    const tx = await send(pioneer('0.006'), 'arbitrum', { amount: '0', isMax: true })
    const fee = BigInt(tx.gasLimit) * FLOOR
    expect(BigInt(tx.value)).toBe(10n ** 19n - (fee * 110n + 99n) / 100n)
  })

  test('the base fee is read while the quote is still loading', async () => {
    let quoteReady!: () => void
    const p = pioneer('0.006')
    const quote = new Promise<any>(resolve => { quoteReady = () => resolve({ data: { average: '0.006' } }) })
    const building = send({ ...p, GetGasPriceByNetwork: () => quote }, 'base')
    await Promise.resolve()
    const readsBeforeQuote = p.reads.length
    quoteReady()
    await building
    expect(readsBeforeQuote).toBe(1)
  })
})

describe('no usable base fee, no transaction', () => {
  const bad: [string, any][] = [
    ['read fails', async () => { throw new Error('timeout') }],
    ['read is refused', async () => ({ data: { success: false, error: 'execution reverted' } })],
    ['zero', answer(word(0n))],
    ['empty', answer('0x')],
    ['short word', answer('0x7704c0')],
    ['long word', answer(`${word(BASE_FEE)}00`)],
    ['not a string', answer(7_800_000)],
    ['over the price the call offered', answer(`0x${'f'.repeat(64)}`)],
  ]
  test.each(bad)('%s', async (_name, read) => {
    for (const id of L2S) for (const extra of [{}, { gasPriceGwei: '0.02' }]) {
      await expect(send(pioneer('0.006', read), id, extra)).rejects.toThrow(GAS_PRICE_ERROR.quoteUnavailable)
    }
  })
  test('a Pioneer without EvmReadRpc', async () => {
    await expect(send({ ...pioneer('0.006'), EvmReadRpc: undefined }, 'base')).rejects.toThrow(GAS_PRICE_ERROR.quoteUnavailable)
  })
})

describe('custom gas price', () => {
  test('under the base fee is refused and the error names the base fee', async () => {
    for (const id of L2S) {
      await expect(send(pioneer('0.006'), id, { gasPriceGwei: '0.0077' })).rejects.toThrow(`${GAS_PRICE_ERROR.tooLow} (~0.0078 gwei)`)
    }
  })
  test('at or over the base fee is signed as typed', async () => {
    expect(BigInt((await send(pioneer('0.006'), 'base', { gasPriceGwei: '0.0078' })).gasPrice)).toBe(BASE_FEE)
    expect(BigInt((await send(pioneer('0.006'), 'base', { gasPriceGwei: '0.02' })).gasPrice)).toBe(20_000_000n)
  })
  test.each(L2S)('%s uses the actual base fee even when the quote is over twice as high', async (id) => {
    for (const extra of [{}, token(id)]) {
      const build = (gasPriceGwei: string) => send(pioneer('0.02'), id, { ...extra, gasPriceGwei })
      expect(BigInt((await build('0.0078')).gasPrice)).toBe(BASE_FEE)
      expect(BigInt((await build('0.009')).gasPrice)).toBe(9_000_000n)
      await expect(build('0.007799999')).rejects.toThrow(`${GAS_PRICE_ERROR.tooLow} (~0.0078 gwei)`)
      await expect(build('0.2')).rejects.toThrow(GAS_PRICE_ERROR.tooHigh)
    }
  })
  test('the default price is accepted as custom, even when the quote is far under the base fee', async () => {
    for (const id of L2S) for (const quote of ['0.006', '0.0001']) {
      const typed = String(Number(BigInt((await send(pioneer(quote), id)).gasPrice)) / 1e9)
      expect(BigInt((await send(pioneer(quote), id, { gasPriceGwei: typed })).gasPrice)).toBe(FLOOR)
    }
  })
  test('10x the network price is still refused', async () => {
    await expect(send(pioneer('0.006'), 'base', { gasPriceGwei: '0.078' })).rejects.toThrow(GAS_PRICE_ERROR.tooHigh)
  })
})

describe('the price the send form suggests (getFees)', () => {
  // What the Custom field shows: the getFees answer through the form's own formatter.
  const shown = async (p: any, id: string) => networkGasPriceGwei(await evm.suggestedGasPrice(p, chain(id)), chain(id).chainId)

  test('the Normal suggestion keeps all wei when copied into the custom field', async () => {
    for (const id of L2S) for (const base of [7_800_001n, 1_000_000_001n]) {
      const p = pioneer('0.006', answer(word(base)))
      const price = await shown(p, id)
      expect(price).toBe(base === 7_800_001n ? '0.011700002' : '1.500000002')
      expect(BigInt((await send(p, id, { gasPriceGwei: price! })).gasPrice)).toBe(BigInt((await send(p, id)).gasPrice))
    }
  })

  test('is the price a Normal send signs, and the builder accepts it when typed', async () => {
    for (const id of L2S) for (const quote of ['0.006', { average: '0.006', fast: '0.007' }, '0.02']) {
      const suggested = await shown(pioneer(quote), id)
      const normal = await send(pioneer(quote), id)
      expect(suggested).toBe(quote === '0.02' ? '0.02' : '0.0117')
      expect(BigInt((await send(pioneer(quote), id, { gasPriceGwei: suggested! })).gasPrice)).toBe(BigInt(normal.gasPrice))
    }
  })
  test('there is no suggestion when the base fee or the quote is unreadable', async () => {
    for (const id of L2S) {
      await expect(shown(pioneer('0.006', async () => { throw new Error('timeout') }), id)).rejects.toThrow('timeout')
      await expect(shown(pioneer('0.006', answer(word(0n))), id)).rejects.toThrow('invalid base fee')
      await expect(shown(pioneer('NaN'), id)).rejects.toThrow('no gas price')
    }
  })
  test('other networks pass the Pioneer answer through, with no base fee read', async () => {
    const quote = { slow: '1', average: '2', fast: '3' }
    const p = pioneer(quote)
    for (const id of ['ethereum', 'polygon', 'bsc', 'avalanche']) expect(await evm.suggestedGasPrice(p, chain(id))).toBe(quote)
    expect(p.reads).toEqual([])
  })
  test('getFees uses it, with both reads under the Pioneer timeout', () => {
    const index = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
    const getFees = index.slice(index.indexOf('getFees: async'), index.indexOf('isEvmContract: async'))
    expect(getFees).toContain('withTimeout(suggestedGasPrice(pioneer, chain), PIONEER_TIMEOUT_MS')
    expect(getFees).not.toContain('pioneer.GetGasPriceByNetwork(')
  })
})

describe('other networks are unchanged', () => {
  const huge = answer(word(900_000_000_000n)) // would raise any of them if it were read
  test.each([['ethereum', '0.075', 75_000_000n], ['polygon', '5', 30_000_000_000n], ['bsc', '0.1', 100_000_000n], ['avalanche', '0.8', 1_000_000_000n]] as const)(
    '%s neither reads the base fee nor changes price', async (id, quote, wei) => {
      const p = pioneer(quote, huge)
      expect(BigInt((await send(p, id)).gasPrice)).toBe(wei)
      expect(p.reads).toEqual([])
    })
  test('a custom network keeps its own RPC price, even with the Base chain id', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      const { method } = JSON.parse(init.body)
      const result = { eth_gasPrice: '0x5b8d80', eth_getTransactionCount: '0x1', eth_getBalance: '0x8ac7230489e80000', eth_estimateGas: '0x5208' }[method as string]
      return Response.json({ jsonrpc: '2.0', id: 1, result })
    }) as unknown as typeof fetch
    const p = pioneer('1', huge)
    expect(BigInt((await send(p, 'base', { rpcUrl: 'https://rpc.example' })).gasPrice)).toBe(6_000_000n)
    expect(p.reads).toEqual([])
  })
})

test('the read runs BASEFEE in an eth_call with an override, and never sends the user address', async () => {
  const p = pioneer('0.006')
  expect(await pioneerEvm.pioneerBaseFee(p, 'eip155:8453')).toBe(BASE_FEE)
  await send(p, 'base')
  expect(p.reads).toHaveLength(2)
  for (const { networkId, method, params: [call, block, overrides] } of p.reads) {
    expect([networkId, method, block]).toEqual(['eip155:8453', 'eth_call', 'latest'])
    expect(call.gas).toBe('0x186a0')
    expect(BigInt(call.gasPrice)).toBeGreaterThan(0n) // geth answers 0 without one
    expect(overrides[call.to]).toEqual({ code: '0x4860005260206000f3' })
    expect(BigInt(overrides[call.from].balance)).toBeGreaterThanOrEqual(BigInt(call.gas) * BigInt(call.gasPrice))
  }
  expect(JSON.stringify(p.reads).toLowerCase()).not.toContain(from.slice(2).toLowerCase())
})
