import { expect, test } from 'bun:test'
import bs58 from 'bs58'
import fixture from '../../__tests__/fixtures/relay/solana-deposit-quote.json'
import type { ExecuteSwapParams } from '../shared/types'
import { planSolanaSwapReview } from './solana-two-step-swap'
import { relaySolanaTxMatchesDeposit } from './swap-parsing'
import { SOLANA_V1_PREFIX, serializeSolanaMessage } from './solana-tx'

const deposit = fixture.raw.steps[0].items[0].data
const { serializedTx, serializedTxLookup } = fixture
const key = (n: number) => new Uint8Array(32).fill(n)
const owner = bs58.encode(key(1))
const to = bs58.encode(key(2))
const policy = { endpoint: 'https://synthetic.invalid', checkSession: () => {}, relayDeposit: deposit }
const params = {
  fromChainId: 'solana', toChainId: 'ethereum', amount: '0.000000001', inboundAddress: to,
  fromCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501', toCaip: 'eip155:1/slip44:60',
  memo: '', expectedOutput: '1',
}
const transfer = {
  addressNList: [0x8000002c, 0x800001f5, 0x80000000],
  rawTx: Buffer.concat([Uint8Array.of(1), new Uint8Array(64), serializeSolanaMessage({
    version: 'legacy', recentBlockhash: key(7), altEntries: [], staticAccounts: [key(1), key(2), key(0)],
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    instructions: [{ programIdIndex: 2, accountIndices: [0, 1], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) }],
  })]).toString('base64'),
}
const review = (change: Partial<ExecuteSwapParams>, nonce = false) =>
  planSolanaSwapReview(policy, { ...params, ...change }, transfer, owner, '7.17.0', nonce)

test('Desktop-built deposits must match the quote exactly', () => {
  expect(review({})?.matches(transfer)).toBe(true)
  for (const change of [{ amount: '1' }, { memo: 'new' }, { inboundAddress: owner }]) {
    expect(() => review(change)).toThrow(/quoted deposit/)
  }
  expect(review({ isMax: true })).toBeUndefined()
  expect(review({ allowSolanaBlindSigning: true })).toBeUndefined()
  expect(review({}, true)).toBeUndefined()
  for (const tx of [
    { ...transfer, allowBlindSigning: true },
    { ...transfer, rawTx: Buffer.from([SOLANA_V1_PREFIX, 1]).toString('base64') },
  ]) expect(planSolanaSwapReview(policy, params, tx, owner, '7.17.0', false)).toBeUndefined()
  expect(planSolanaSwapReview(undefined, params, transfer, owner, '7.17.0', false)).toBeUndefined()
})

test('no refresh for serialized-only routes or an unverified provider', () => {
  const relayTx = { serializedTx, chainId: 0, to: '', value: '0', data: '' }
  for (const integration of ['Jupiter', 'Uniswap', 'relay']) {
    expect(review({ integration, relayTx })).toBeUndefined()
  }
})

test('Relay requires exact loaded keys, order and effective privileges', () => {
  const keys = deposit.instructions[0].keys
  const lut = [keys[3], keys[0]].map(k => Buffer.from(bs58.decode(k.pubkey)).toString('base64'))
  expect(relaySolanaTxMatchesDeposit(deposit, serializedTx, [])).toBe(true)
  expect(relaySolanaTxMatchesDeposit(deposit, serializedTxLookup, lut)).toBe(true)
  for (const malformed of [[], [lut[0]], [lut[1], lut[0]], [...lut, lut[0]], ['bad', lut[1]]]) {
    expect(relaySolanaTxMatchesDeposit(deposit, serializedTxLookup, malformed)).toBe(false)
  }
  for (const patch of [{ isSigner: true }, { isWritable: false }]) {
    const bad = structuredClone(deposit)
    Object.assign(bad.instructions[0].keys[3], patch)
    expect(relaySolanaTxMatchesDeposit(bad, serializedTx, [])).toBe(false)
    expect(relaySolanaTxMatchesDeposit(bad, serializedTxLookup, lut)).toBe(false)
  }
})
