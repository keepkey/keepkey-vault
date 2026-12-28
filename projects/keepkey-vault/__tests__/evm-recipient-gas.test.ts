// KEEPKEY-324: a Base send to an EIP-7702 wallet failed because its gas limit was the fixed
// 21,000 of a plain transfer; it used 21,055. The fee was lost.
// Real builder with fake Pioneer replies; no device, network or signing.
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildEvmTx } from '../src/bun/txbuilder/evm'
import { CHAINS } from '../src/shared/chains'
import { l1DataFeeBufferWei } from '../src/shared/max-send'
import { describeBalanceError } from '../src/shared/send-balance-errors'
import { SUPPORTED_LANGUAGES } from '../src/mainview/i18n/languages'

const from = '0x000000000000000000000000000000000000bEEF'
const to = '0x000000000000000000000000000000000000dEaD'
const token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const EIP7702 = `0xef0100${'63'.repeat(20)}`
const CONTRACT = '0x6080604052'
const BALANCE = 10n ** 19n
const memoGas = (memo: string) => BigInt(Buffer.byteLength(memo)) * 16n

const chain = (id: string) => CHAINS.find(c => c.id === id)!
const ok = (data: unknown) => ({ data: { success: true, data } })
const refused = (error: string) => ({ data: { success: false, error } })
// The block's own gasUsed is there on purpose: only the call's may be read.
const simulated = (gasUsed: unknown, status: unknown = '0x1') =>
  ok([{ gasUsed: '0xffffff', calls: [{ status, returnData: '0x', gasUsed, logs: [] }] }])
const gas = (n: number | bigint) => `0x${n.toString(16)}`

function pioneer({ code = ok('0x') as any, simulate = refused('unexpected simulation') as any } = {}) {
  const reads: any[] = []
  const reply = async (r: any) => { if (r instanceof Error) throw r; return r }
  return {
    reads,
    simulations: () => reads.filter(r => r.method === 'eth_simulateV1').map(r => r.params[0].blockStateCalls[0]),
    EvmReadRpc: async (body: any) => {
      if (body.method === 'eth_call') return ok(`0x${(3_000_000).toString(16).padStart(64, '0')}`) // base fee
      reads.push(body)
      if (body.method === 'eth_getCode') return reply(code)
      return reply(typeof simulate === 'function' ? simulate(body.params[0].blockStateCalls[0].calls[0]) : simulate)
    },
    GetGasPriceByNetwork: async () => ({ data: { average: '1' } }),
    GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
    GetBalanceAddressByNetwork: async () => ({ data: { balance: '10' } }),
    GetTokenBalance: async () => ({ data: '1000' }),
  }
}
const send = (p: any, extra: Record<string, unknown> = {}, id = 'base') =>
  buildEvmTx(p, chain(id), { to, amount: '0.01', fromAddress: from, ...extra })
const limit = async (p: any, extra: Record<string, unknown> = {}, id = 'base') => BigInt((await send(p, extra, id)).gasLimit)

let originalFetch: typeof fetch
let warn: ReturnType<typeof spyOn>
beforeEach(() => {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async () => { throw new Error('offline') }) as unknown as typeof fetch
  warn = spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { globalThis.fetch = originalFetch; warn.mockRestore() })

describe('a recipient without code', () => {
  test('keeps the 21,000 limit, plus the memo, and is not simulated', async () => {
    const p = pioneer()
    expect(await limit(p)).toBe(21_000n)
    expect(await limit(p, { memo: 'hello' })).toBe(21_000n + memoGas('hello'))
    expect(p.reads.map(r => [r.networkId, r.method, r.params])).toEqual(Array(2).fill(['eip155:8453', 'eth_getCode', [to, 'latest']]))
  })
})

describe('a recipient with code', () => {
  test('an EIP-7702 wallet that uses 21,055 gets a limit over it', async () => {
    const p = pioneer({ code: ok(EIP7702), simulate: simulated(gas(21_055)) })
    expect(await limit(p)).toBe(31_583n)
  })
  test('a contract that uses more gets 1.5x its own gasUsed, not the block\'s', async () => {
    expect(await limit(pioneer({ code: ok(CONTRACT), simulate: simulated(gas(200_000)) }))).toBe(300_000n)
  })
  test('the real sender, value and memo are simulated, and the memo floor is kept', async () => {
    const memo = 'm'.repeat(2_000) // floor 53,000, over 1.5x the simulated gas
    const p = pioneer({ code: ok(CONTRACT), simulate: simulated(gas(22_000)) })
    const tx = await send(p, { memo })
    expect(BigInt(tx.gasLimit)).toBe(21_000n + memoGas(memo))
    expect(p.simulations()).toEqual([{
      stateOverrides: { [from]: { balance: `0x${BALANCE.toString(16)}` } },
      calls: [{ from, to, value: '0x2386f26fc10000', data: tx.data }],
    }])
    expect(tx.data).toBe(`0x${Buffer.from(memo).toString('hex')}`)
  })
  test('the fee shown and the balance check use the raised limit', async () => {
    const p = () => pioneer({ code: ok(CONTRACT), simulate: simulated(gas(200_000)) })
    expect(Number((await send(p())).fee)).toBeCloseTo(300_000 * 1e9 / 1e18, 18)
    // 10 ETH - 0.0002 ETH covers 21,000 gas at 1 gwei, but not 300,000.
    await expect(send(p(), { amount: '9.9998' })).rejects.toThrow('Insufficient funds')
    expect(await limit(pioneer(), { amount: '9.9998' })).toBe(21_000n)
  })
  test('Max checks the final value after reserving gas at the raised limit', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: simulated(gas(200_000)) })
    const tx = await send(p, { amount: '0', isMax: true })
    expect(p.simulations()).toHaveLength(2)
    expect(BigInt(p.simulations()[0].calls[0].value)).toBeLessThan(BALANCE)
    expect(p.simulations()[1].calls[0]).toEqual({ from, to, value: gas(BigInt(tx.value)), gas: gas(BigInt(tx.gasLimit)), data: tx.data })
    expect(BigInt(tx.value)).toBe(BALANCE - 300_000n * 10n ** 9n * 11n / 10n - l1DataFeeBufferWei('base'))
  })
  test('Max stops when the amount after fees falls below the minimum deposit', async () => {
    // At 1 gwei the 21k reserve fits. Raising the gas limit to 300k crosses the threshold.
    const deposit = BALANCE - l1DataFeeBufferWei('base') - 100_000n * 10n ** 9n
    const p = pioneer({ code: ok(CONTRACT), simulate: ({ value }: { value: string }) =>
      simulated(gas(200_000), BigInt(value) >= deposit ? '0x1' : '0x0') })
    await expect(send(p, { amount: '0', isMax: true })).rejects.toThrow('after fees')
    expect(p.simulations()).toHaveLength(2)
  })
  test('an unavailable or inconsistent final Max simulation cannot approve a different amount', async () => {
    for (const answer of [new Error('timeout'), simulated(gas(100_000)), simulated(undefined), ok([])]) {
      const p = pioneer({ code: ok(EIP7702), simulate: ({ gas: cap }: { gas?: string }) =>
        cap ? answer : simulated(gas(30_000)) })
      await expect(send(p, { amount: '0', isMax: true })).rejects.toThrow('after fees')
      expect(p.simulations()).toHaveLength(2)
    }
  })
  test('an unchanged typed limit needs just one Max simulation with the net value', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: simulated(gas(30_000)) })
    const tx = await send(p, { amount: '0', isMax: true, gasLimit: '50000', memo: 'test' })
    expect(p.simulations()).toHaveLength(1)
    expect(BigInt(p.simulations()[0].calls[0].value)).toBe(BigInt(tx.value))
    expect(p.simulations()[0].calls[0].data).toBe(tx.data)
  })
  test('a failed Max estimate for a known contract asks for an explicit amount', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: refused('unavailable') })
    await expect(send(p, { amount: '0', isMax: true })).rejects.toThrow('after fees')
    expect(p.simulations()).toHaveLength(1)
  })
  test('an unverified Max transfer is explained in every language', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: refused('unavailable') })
    const message = await send(p, { amount: '0', isMax: true }).then(() => '', e => e.message)
    expect(describeBalanceError(message, (key: string) => key)).toBe('evmMaxUnverified')
    const texts = SUPPORTED_LANGUAGES.map(code =>
      JSON.parse(readFileSync(new URL(`../src/mainview/i18n/locales/${code}/send.json`, import.meta.url), 'utf8')).evmMaxUnverified)
    expect(texts.every(Boolean)).toBe(true)
    expect(new Set(texts).size).toBe(SUPPORTED_LANGUAGES.length)
  })
  test('a typed limit is raised to the minimum when lower and kept when higher', async () => {
    const p = () => pioneer({ code: ok(EIP7702), simulate: simulated(gas(21_055)) })
    expect(await limit(p(), { gasLimit: '21000' })).toBe(31_583n)
    expect(await limit(p(), { gasLimit: '90000' })).toBe(90_000n)
  })
})

describe('a transfer the recipient refuses', () => {
  const p = () => pioneer({ code: ok(CONTRACT), simulate: simulated(gas(28_123), '0x0') })
  const message = async (extra = {}) => send(p(), extra).then(() => 'built', e => e.message as string)
  test('is refused before signing, also with a typed limit or Max', async () => {
    for (const extra of [{}, { gasLimit: '500000' }, { amount: '0', isMax: true }]) expect(await message(extra)).toContain('refuses this transfer')
  })
  test('is explained in every language', async () => {
    expect(describeBalanceError(await message(), (key: string) => key)).toBe('evmRecipientRefuses')
    const texts = SUPPORTED_LANGUAGES.map(code =>
      JSON.parse(readFileSync(new URL(`../src/mainview/i18n/locales/${code}/send.json`, import.meta.url), 'utf8')).evmRecipientRefuses)
    expect(texts.every(Boolean)).toBe(true)
    expect(new Set(texts).size).toBe(15)
  })
})

describe('when the cost cannot be known, the safe limit is signed and logged', () => {
  test.each([['read fails', new Error('timeout')], ['read refused', refused('no nodes')], ['not hex', ok('contract')], ['null', ok(null)], ['odd hex', ok('0x123')]] as [string, any][])(
    'recipient code: %s', async (_name, code) => {
      const p = pioneer({ code })
      expect(await limit(p)).toBe(100_000n)
      expect(await limit(p, { memo: 'hello' })).toBe(100_000n + memoGas('hello'))
      expect(p.simulations()).toEqual([])
      expect(warn).toHaveBeenCalled()
    })
  test.each([
    ['refused (Avalanche answers 403)', refused('bad response (status=403)')], ['read fails', new Error('timeout')],
    ['no result', ok(null)], ['no calls', ok([{ gasUsed: '0x5208' }])], ['no status', simulated('0x5208', null)], ['unknown status', simulated('0x5208', '0x2')],
    ['no gasUsed', simulated(undefined)], ['gasUsed not hex', simulated('lots')], ['gasUsed under a plain transfer', simulated('0x1')],
    ['gasUsed not plausible', simulated('0x8f0d180')],
  ] as [string, any][])('simulation: %s', async (_name, simulate) => {
    for (const id of ['base', 'avalanche']) expect(await limit(pioneer({ code: ok(EIP7702), simulate }), {}, id)).toBe(100_000n)
    expect(warn).toHaveBeenCalled()
  })
  test('a typed limit under it is raised, over it is kept', async () => {
    const p = () => pioneer({ code: new Error('timeout') })
    expect(await limit(p(), { gasLimit: '50000' })).toBe(100_000n)
    expect(await limit(p(), { gasLimit: '150000' })).toBe(150_000n)
  })
  test('a simulation as slow as on Optimism and Polygon (about 6 s) is still used', async () => {
    const { readRecipientCode, recipientGasLimit } = await import('../src/bun/txbuilder/evm-recipient-gas')
    const slow = (data: any) => ({ EvmReadRpc: () => new Promise(resolve => setTimeout(() => resolve(data), 9_000)) })
    const tx = { code: CONTRACT, from, to, value: 1n, balance: 1n, data: '0x', floor: 21_000n, requested: null }
    jest.useFakeTimers()
    try {
      const accepted = recipientGasLimit(slow(simulated(gas(200_000))), 'eip155:10', tx)
      const refusal = recipientGasLimit(slow(simulated(gas(28_123), '0x0')), 'eip155:10', tx).then(() => 'built', e => e.message)
      const code = readRecipientCode(slow(ok(CONTRACT)), 'eip155:10', to) // its own cap is shorter
      jest.advanceTimersByTime(9_000)
      expect(await accepted).toBe(300_000n)
      expect(await refusal).toContain('refuses this transfer')
      expect(await code).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })
  test('a read that never answers does not hold the send', async () => {
    const { readRecipientCode, recipientGasLimit } = await import('../src/bun/txbuilder/evm-recipient-gas')
    const stuck = { EvmReadRpc: () => new Promise(() => {}) }
    expect(await readRecipientCode(stuck, 'eip155:8453', to, 20)).toBeNull()
    const tx = { code: CONTRACT, from, to, value: 1n, balance: 1n, data: '0x', floor: 21_000n, requested: null }
    expect(await recipientGasLimit(stuck, 'eip155:8453', tx, 20)).toBe(100_000n)
  })
})

describe('Monad charges the limit and reports it as gasUsed', () => {
  test('Max uses the exact amount net of the fixed cap in a single call', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: simulated('0x186a0') })
    const tx = await send(p, { amount: '0', isMax: true }, 'monad')
    expect(p.simulations()).toHaveLength(1)
    expect(p.simulations()[0].calls[0]).toEqual({ from, to, value: gas(BigInt(tx.value)), gas: gas(BigInt(tx.gasLimit)), data: tx.data })
  })
  // Without a cap its nodes answer 150,000,000 for any transfer.
  test('the limit that will be signed is what is simulated, never 1.5x the answer', async () => {
    const p = pioneer({ code: ok(CONTRACT), simulate: simulated('0x186a0') })
    expect(await limit(p, {}, 'monad')).toBe(100_000n)
    expect(await limit(p, { gasLimit: '400000' }, 'monad')).toBe(400_000n)
    expect(p.simulations().map(s => s.calls[0].gas)).toEqual(['0x186a0', '0x61a80'])
  })
  test('a transfer that fails at that limit is refused', async () => {
    await expect(send(pioneer({ code: ok(CONTRACT), simulate: simulated('0x186a0', '0x0') }), {}, 'monad')).rejects.toThrow('refuses this transfer')
  })
})

describe('unchanged sends make neither read', () => {
  const p = () => pioneer({ code: ok(CONTRACT), simulate: simulated(gas(200_000)) })
  test('tokens', async () => {
    const q = p()
    expect(await limit(q, { amount: '5', caip: `eip155:8453/erc20:${token}`, tokenDecimals: 6 })).toBe(100_000n)
    expect(q.reads).toEqual([])
  })
  test('Arbitrum', async () => {
    const q = p()
    expect(await limit(q, {}, 'arbitrum')).toBe(30_000n)
    expect(q.reads).toEqual([])
  })
  test('custom networks', async () => {
    globalThis.fetch = (async (_url: any, init: any) => {
      const { method } = JSON.parse(init.body)
      const result = { eth_gasPrice: '0x3b9aca00', eth_getTransactionCount: '0x1', eth_getBalance: '0x8ac7230489e80000', eth_estimateGas: '0x5208' }[method as string]
      return Response.json({ jsonrpc: '2.0', id: 1, result })
    }) as unknown as typeof fetch
    const q = p()
    expect(await limit(q, { rpcUrl: 'https://rpc.example' })).toBe(25_200n) // its own estimate + 20%
    expect(q.reads).toEqual([])
  })
})
