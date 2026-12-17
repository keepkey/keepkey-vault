/** Run in its own Bun process, like solana-nonce-execute.test.ts. Exercise
 * executeSwap, quote binding, proof lookup and lifetime verification offline.
 * The signer and broadcaster are test doubles. No keys or device are used. */
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import bs58 from 'bs58'
import fixture from './fixtures/relay/solana-deposit-quote.json'
import { CHAINS } from '../src/shared/chains'
import { assessSwapRisk } from '../src/shared/swap-risk'
import type { SwapAsset } from '../src/shared/types'
import { createSwapQuoteLeases } from '../src/bun/swap-quote-lease'
import { assertRelayOrderRecipient, parseQuoteResponse } from '../src/bun/swap-parsing'
import { replaceSolanaBlockhash } from '../src/bun/solana-tx'
import { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } from '../src/bun/solana-certified-schema'
import type { SwapContext } from '../src/bun/swap'

const endpoint = 'https://rpc.test.invalid'
const owner = fixture.raw.details.sender
// The captured order used a burn address, which executeSwap correctly refuses.
const payout = '0x2222222222222222222222222222222222222222'
const first = new Uint8Array(32).fill(6)
const fresh = new Uint8Array(32).fill(7)
const signature = new Uint8Array(64).fill(31)
const lifetime = { blockhash: bs58.encode(fresh), lastValidBlockHeight: 200, minContextSlot: 50 }
const replace = (rawTx: string, hash: Uint8Array) =>
  Buffer.from(replaceSolanaBlockhash(Uint8Array.from(Buffer.from(rawTx, 'base64')), hash)!).toString('base64')
const initialWire = replace(fixture.serializedTx, first)
const refreshedWire = replace(fixture.serializedTx, fresh)
const proofs: string[] = [], ordinary: string[] = [], reviewed: string[] = [], submissions: string[] = []
const methods: string[] = []
let now: number
let failure: 'refresh' | 'schema' | 'instructions' | 'lease' | 'lifetime' | 'submission' | 'receipt' | 'missing proof' | 'lost session' | undefined

mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-solana-two-step-unused' } }))
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({}), getPioneerApiBase: () => endpoint, getQueryKey: () => 'fixture' }))
// Bun module mocks persist across test files. Restore the real dispatcher for the wire-limit tests.
const builder = { ...await import('../src/bun/txbuilder') }
afterAll(() => { mock.module('../src/bun/txbuilder', () => builder) })
mock.module('../src/bun/txbuilder', () => ({
  ...builder,
  signTx: async (_wallet: unknown, _chain: unknown, tx: any) => {
    ordinary.push(tx.rawTx)
    return { serializedTx: 'one-step-fixture' }
  },
  broadcastTx: async (_pioneer: unknown, _chain: unknown, tx: any) => {
    submissions.push(tx.serializedTx)
    if (failure === 'submission') throw Error('Blockhash not found')
    return { txid: failure === 'receipt' ? 'fixture-id' : bs58.encode(signature) }
  },
}))
const coordinator = await import('../src/bun/solana-two-step')
mock.module('../src/bun/solana-two-step', () => ({
  ...coordinator,
  signSolanaTwoStep: async (input: Parameters<typeof coordinator.signSolanaTwoStep>[0]) => {
    input.checkSession()
    reviewed.push(input.unsignedTx.rawTx)
    expect(input.owner).toBe(owner)
    expect(input.endpoint).toBe(endpoint)
    expect(input.unsignedTx.certificate).toBeDefined()
    if (failure === 'schema') throw Error('Invalid Solana instruction schema')
    let rawTx = replace(input.unsignedTx.rawTx, fresh)
    const evidence = await input.refreshEvidence!(rawTx)
    if (failure === 'instructions') {
      const wire = Buffer.from(rawTx, 'base64')
      wire[wire.length - 2] ^= 1 // last order-id byte before the empty v0 lookup list
      rawTx = wire.toString('base64')
    }
    await input.reviewFinal({ ...input.unsignedTx, ...evidence, rawTx })
    return { signature, serializedTx: 'fixture:' + rawTx, lifetime }
  },
}))
const { executeSwap } = await import('../src/bun/swap')
const originalFetch = globalThis.fetch
beforeEach(() => {
  now = 1_000_000
  failure = undefined
  proofs.length = ordinary.length = reviewed.length = submissions.length = methods.length = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/v1/solana/certify')) {
      expect(body.catalogKey).toBe('relayDepositNative')
      proofs.push(body.rawTx)
      if ((failure === 'refresh' && proofs.length === 2) || failure === 'missing proof' || failure === 'lost session') {
        return Response.json({ error: 'no match' }, { status: 422 })
      }
      return Response.json({
        classification: 'VERIFIED',
        schema: { payload: serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositNative).toString('hex'),
          signature: '22'.repeat(64), signerKeyId: 0x80 },
        certificate: '33'.repeat(139),
      })
    }
    expect(url).toBe(endpoint)
    methods.push(body.method)
    switch (body.method) {
      case 'getLatestBlockhash':
        return Response.json({ result: { context: { slot: 10 }, value: { blockhash: bs58.encode(first), lastValidBlockHeight: 160 } } })
      case 'getGenesisHash': return Response.json({ result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' })
      case 'getBlockHeight': return Response.json({ result: failure === 'lifetime' ? 200 : 150 })
      case 'isBlockhashValid':
        expect(body.params[0]).toBe(lifetime.blockhash)
        if (failure === 'lease') now += 60_000
        return Response.json({ result: { context: { slot: 51 }, value: true } })
      default: throw Error('Unexpected Solana request ' + body.method)
    }
  }) as unknown as typeof fetch
})
afterEach(() => { globalThis.fetch = originalFetch })

async function run(withPolicy = true) {
  const request = { fromAddress: owner, toAddress: payout, amount: '0.1', fromCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
    toCaip: 'eip155:1/slip44:60', slippageBps: 100 }
  const raw = structuredClone(fixture.raw)
  raw.details.recipient = payout
  const quote = parseQuoteResponse([{ integration: 'relay', quote: {
    source: 'relay', swapper: 'Relay', amountOut: '0.003', amountOutMin: '0.00298', relayRequestId: raw.requestId, raw,
    txs: [{ type: 'SOLANA', chain: request.fromCaip.split('/')[0],
      txParams: { serializedTx: fixture.serializedTx, senderAddress: owner, recipientAddress: payout } }],
  } }], request)
  quote.relayOrderRecipient = assertRelayOrderRecipient(quote, payout)
  const leases = createSwapQuoteLeases(() => now)
  const risk = assessSwapRisk({ inputAmount: 0.1, expectedAmount: 0.003, minimumAmount: 0.00298,
    fromPriceUsd: 90, toPriceUsd: 3000, sameAssetUnits: false })
  const issued = leases.issue(request, quote, { chainId: 'solana', decimals: 9 } as SwapAsset,
    { chainId: 'ethereum', decimals: 18 } as SwapAsset, 1, risk)
  const lease = leases.claim({ ...issued, fromCaip: request.fromCaip, toCaip: request.toCaip,
    amount: request.amount, fromChainId: 'solana', toChainId: 'ethereum', solanaNonceMode: 'off' }, 1)
  const checkSession = () => lease.beforeSign(1, 'swap')
  const ctx: SwapContext = {
    wallet: {} as SwapContext['wallet'], getAllChains: () => CHAINS, getEvmRpcSource: () => undefined,
    getBtcXpub: () => undefined, getAllBtcXpubs: () => [], pushSubStage: () => {},
    getSolanaRpcEndpoint: () => endpoint, getFirmwareVersion: () => '7.17.0',
    wrapSign: fn => { checkSession(); return fn() },
    getDeviceCapabilities: () => [33, 36],
    solanaSwapReview: withPolicy ? {
      endpoint, checkSession, relayDeposit: lease.quote.relayOrder?.solanaDeposit ?? undefined,
      checkRestSession: () => { if (failure === 'lost session' && ordinary.length) throw Error('REST session changed') },
    } : undefined,
  }
  let ok = false
  try {
    const result = await executeSwap(lease.params, ctx)
    ok = true
    return result
  } finally { lease.finish(ok) }
}

test('a certified Relay deposit certifies both messages and submits only the refreshed result', async () => {
  const result = await run()
  expect(result.txid).toBe(bs58.encode(signature))
  expect(result.solanaNonce).toBeUndefined()
  expect(proofs).toEqual([initialWire, refreshedWire])
  expect(reviewed).toEqual([initialWire])
  expect(ordinary).toEqual([])
  expect(submissions).toEqual(['fixture:' + refreshedWire])
  expect(methods).toContain('isBlockhashValid')
})

test('failed recertification or a device schema refusal cannot downgrade to another signing path', async () => {
  failure = 'refresh'
  await expect(run()).rejects.toThrow(/certify the refreshed Relay deposit/)
  expect(proofs).toEqual([initialWire, refreshedWire])
  failure = 'schema'
  await expect(run()).rejects.toThrow(/Invalid Solana instruction schema/)
  expect(reviewed).toHaveLength(2)
  expect(ordinary).toEqual([])
  expect(submissions).toEqual([])
})

test('expiry of the quote during the final validity check prevents submission', async () => {
  failure = 'lease'
  await expect(run()).rejects.toThrow(/quote has expired/)
  expect(reviewed).toEqual([initialWire])
  expect(methods).toContain('isBlockhashValid')
  expect(submissions).toEqual([])
})

test('the final review rejects a changed order ID even after a successful proof refresh', async () => {
  failure = 'instructions'
  await expect(run()).rejects.toThrow(/refreshed Solana deposit changed/)
  expect(proofs).toEqual([initialWire, refreshedWire])
  expect(ordinary).toEqual([])
  expect(submissions).toEqual([])
})

test('a stale final blockhash prevents submission even with a valid quote', async () => {
  failure = 'lifetime'
  await expect(run()).rejects.toThrow(/blockhash expired/)
  expect(submissions).toEqual([])
})

test('a lost submission response does not trigger retry or claim nothing moved', async () => {
  failure = 'submission'
  await expect(run()).rejects.toThrow(/Check transaction history/)
  expect(submissions).toEqual(['fixture:' + refreshedWire])
  expect(ordinary).toEqual([])
})

test('without an initial proof the deposit uses standard review from the outset', async () => {
  failure = 'missing proof'
  await run()
  expect(proofs).toEqual([initialWire])
  expect(ordinary).toEqual([initialWire])
  expect(reviewed).toEqual([])
  expect(submissions).toEqual(['one-step-fixture'])
})

test('standard review still checks the REST session before submitting', async () => {
  failure = 'lost session'
  await expect(run()).rejects.toThrow(/REST session changed/)
  expect(ordinary).toEqual([initialWire])
  expect(reviewed).toEqual([])
  expect(submissions).toEqual([])
})

test('without the local policy the existing one-step route stays unchanged', async () => {
  await run(false)
  expect(reviewed).toEqual([])
  expect(ordinary).toEqual([initialWire])
  expect(proofs).toEqual([initialWire])
  expect(submissions).toEqual(['one-step-fixture'])
  expect(methods).toEqual(['getLatestBlockhash'])
})

test('an unrelated transaction ID cannot mark the refreshed deposit as submitted', async () => {
  failure = 'receipt'
  await expect(run()).rejects.toThrow(/could not be confirmed/)
  expect(submissions).toEqual(['fixture:' + refreshedWire])
  expect(ordinary).toHaveLength(0)
})
