// Offline Ed25519 test vectors. Synthetic keys and blockhashes, no device or network.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { SolanaTransferReviews, solanaRestSupport } from './solana-rest-two-step'
import { serializeSolanaMessage, type ParsedSolanaMessage } from './solana-tx'
import { signSolanaTwoStep, solanaTwoStepAvailable, verifySolanaLifetime } from './solana-two-step'

const originalFetch = globalThis.fetch
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const key = (n: number) => new Uint8Array(32).fill(n)
const signer = Uint8Array.from(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'))
const owner = bs58.encode(signer)
const endpoint = 'https://synthetic.invalid'
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const addressNList = [0x8000002c, 0x800001f5, 0x80000000, 0x80000000]
const message = (version: 'legacy' | 'v0', block: number, edit?: (m: ParsedSolanaMessage) => void) => {
  const m: ParsedSolanaMessage = {
    version, recentBlockhash: key(block), altEntries: [],
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    staticAccounts: [signer, key(2), key(0)],
    instructions: [{ programIdIndex: 2, accountIndices: [0, 1], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) }],
  }
  edit?.(m)
  return serializeSolanaMessage(m)
}
const wire = (bytes: Uint8Array, sig = new Uint8Array(64)) => Buffer.concat([Uint8Array.of(1), sig, bytes]).toString('base64')
const vector = (bytes: Uint8Array) => Uint8Array.from(sign(null, bytes, privateKey))
let calls: string[], simulations: string[], finalReview: string[], slot: number
let override: (method: string, result: any) => any
beforeEach(() => {
  calls = []; simulations = []; finalReview = []; slot = 100
  override = (_method, result) => result
  globalThis.fetch = (async (url: any, options: any) => {
    expect(url).toBe(endpoint)
    const { method, params } = JSON.parse(options.body)
    calls.push(method)
    let result: any
    switch (method) {
      case 'getGenesisHash': result = genesis; break
      case 'getLatestBlockhash':
        expect(params[0]).toEqual({ commitment: 'confirmed', minContextSlot: 100 })
        result = { context: { slot: ++slot }, value: { blockhash: bs58.encode(key(9)), lastValidBlockHeight: 250 } }
        break
      case 'getFeeForMessage': result = { context: { slot }, value: 5000 }; break
      case 'simulateTransaction':
        expect(params[1].replaceRecentBlockhash).toBe(false)
        simulations.push(params[0])
        result = { context: { slot }, value: {
          err: null, preBalances: [10000, 0, 1], postBalances: [4999, 1, 1], fee: 5000,
          preTokenBalances: [], postTokenBalances: [], innerInstructions: [], logs: [],
        } }
        break
      case 'getBlockHeight': result = 155; break
      case 'isBlockhashValid':
        expect(params[0]).toBe(bs58.encode(key(9)))
        expect(params[1].minContextSlot).toBe(101)
        result = { context: { slot }, value: true }; break
      default: throw new Error('Unexpected RPC ' + method)
    }
    return Response.json({ result: override(method, result) })
  }) as unknown as typeof fetch
})
afterEach(() => { globalThis.fetch = originalFetch })

type Refresh = () => Promise<{ rawTx: string }>
const setup = (version: 'legacy' | 'v0' = 'legacy') => {
  const original = message(version, 7)
  const next = message(version, 9)
  const wallet = {
    solanaGetAddress: async () => ({ address: owner }),
    solanaSignTxTwoStep: async (start: { rawTx: string }, cluster: Uint8Array, refresh: Refresh) => {
      expect(bs58.encode(cluster)).toBe(genesis)
      expect(start.rawTx).toBe(Buffer.from(original).toString('base64'))
      expect(calls).not.toContain('getLatestBlockhash')
      const final = await refresh()
      expect(final.rawTx).toBe(Buffer.from(next).toString('base64'))
      return { signature: vector(next) }
    },
  }
  const input = {
    wallet, endpoint, owner, unsignedTx: { rawTx: wire(original), addressNList },
    checkSession: () => {}, reviewFinal: async (tx: { rawTx: string }) => { finalReview.push(tx.rawTx) },
  }
  return { input, original, next, wallet }
}

for (const version of ['legacy', 'v0'] as const) test('review → refresh → verify final ' + version + ' wire', async () => {
  const { input, original, next } = setup(version)
  const result = await signSolanaTwoStep(input)
  expect(simulations).toEqual([wire(original), wire(next)])
  expect(finalReview).toEqual([wire(next)])
  expect(input.unsignedTx.rawTx).toBe(wire(original))
  expect(result.serializedTx).toBe(wire(next, vector(next)))
  expect(result.lifetime).toEqual({ blockhash: bs58.encode(key(9)), lastValidBlockHeight: 250, minContextSlot: 101 })
  await verifySolanaLifetime(endpoint, result.lifetime)
  expect(calls.filter(m => m === 'isBlockhashValid')).toHaveLength(2)
  override = (m, r) => m === 'getBlockHeight' ? 250 : r
  await expect(verifySolanaLifetime(endpoint, result.lifetime)).rejects.toThrow(/expired/)
})

test('requires both device and transport support, never emulator', () => {
  const { wallet } = setup()
  expect(solanaTwoStepAvailable(wallet, [36], false)).toBe(true)
  expect(solanaTwoStepAvailable(wallet, [35], false)).toBe(false)
  expect(solanaTwoStepAvailable(wallet, undefined, false)).toBe(false)
  expect(solanaTwoStepAvailable({}, [36], false)).toBe(false)
  expect(solanaTwoStepAvailable(wallet, [36], true)).toBe(false)
})

test('rejects old-message signatures, premature results, cancellation and duplicate refresh', async () => {
  const { wallet, input, original } = setup()
  wallet.solanaSignTxTwoStep = async (_tx, _cluster, refresh) => { await refresh(); return { signature: vector(original) } }
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/Invalid signature/)
  wallet.solanaSignTxTwoStep = async () => ({ signature: vector(original) })
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/Missing Solana refresh/)
  wallet.solanaSignTxTwoStep = async () => { throw new Error('cancelled') }
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/cancelled/)
  wallet.solanaSignTxTwoStep = async (_tx, _cluster, refresh) => { slot = 100; await refresh(); await refresh(); throw new Error('unreachable') }
  slot = 100
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/already requested/)
})

test('fails before review on malformed, opaque, nonce, co-signed or unsupported requests', async () => {
  const { input, original } = setup()
  for (const patch of [
    { rawTx: wire(original, vector(original)) }, { rawTx: wire(original) + '\n' }, { addressNList: [0, 0, 0] },
    { rawTx: wire(message('legacy', 7, m => { m.header.numRequiredSignatures = 2 })) },
    { rawTx: wire(message('v0', 7, m => { m.staticAccounts[2] = key(4) })) },
    { rawTx: wire(message('legacy', 7, m => { m.instructions[0].data[0] = 4 })) },
    { allowBlindSigning: true }, { schema: { signerKeyId: 1 } }, { lookupTableAccounts: ['arbitrary'] },
  ]) {
    await expect(signSolanaTwoStep({ ...input, unsignedTx: { ...input.unsignedTx, ...patch } as any })).rejects.toThrow()
  }
  input.wallet.solanaGetAddress = async () => ({ address: bs58.encode(key(4)) })
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/account changed/)
  expect(calls).toEqual([])
})

const failures: Record<string, (method: string, result: any) => any> = {
  'wrong network': (m, r) => m === 'getGenesisHash' ? bs58.encode(key(33)) : r,
  'unchanged blockhash': (m, r) => m === 'getLatestBlockhash' ? { ...r, value: { ...r.value, blockhash: bs58.encode(key(7)) } } : r,
  'stale RPC context': (m, r) => m === 'getLatestBlockhash' ? { ...r, context: { slot: 99 } } : r,
  'invalid blockhash': (m, r) => m === 'isBlockhashValid' ? { ...r, value: false } : r,
  'changed fee': (m, r) => m === 'getFeeForMessage' && slot > 100 ? { ...r, value: 5001 } : r,
  'changed balance': (m, r) => m === 'simulateTransaction' && slot > 100 ? { ...r, value: { ...r.value, postBalances: [4000] } } : r,
  'failed simulation': (m, r) => m === 'simulateTransaction' ? { ...r, value: { ...r.value, err: 'reverted' } } : r,
  'missing simulation balances': (m, r) => m === 'simulateTransaction' ? { ...r, value: { ...r.value, postBalances: null } } : r,
}
for (const [name, mutate] of Object.entries(failures)) test('stops at ' + name, async () => {
  override = mutate
  await expect(signSolanaTwoStep(setup().input)).rejects.toThrow()
})

test('enforces session after final review and rejects changed certification', async () => {
  const { input } = setup()
  input.checkSession = () => { if (finalReview.length) throw new Error('quote expired') }
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/quote expired/)
  slot = 100; calls = []; finalReview = []
  const proof = { schema: { payload: 'aa', signature: 'bb', signerKeyId: 128 }, certificate: 'cc' }
  await expect(signSolanaTwoStep({
    ...input, unsignedTx: { ...input.unsignedTx, ...proof },
    refreshEvidence: async () => ({ ...proof, certificate: 'dd' }),
  })).rejects.toThrow(/proof identity/)
})

test('late refresh cannot create an observation or reach a second device step', async () => {
  const { input, wallet } = setup()
  let late!: Promise<unknown>
  wallet.solanaSignTxTwoStep = async (_start, _cluster, refresh) => {
    late = refresh().catch(e => e)
    throw new Error('transport timed out')
  }
  await expect(signSolanaTwoStep(input)).rejects.toThrow(/timed out/)
  expect((await late as Error).message).toContain('review ended')
  expect(finalReview).toHaveLength(0)
  expect(simulations).toHaveLength(1)
})


const restFixture = () => {
  let now = 1000
  const { wallet, original, next } = setup()
  const reviews = new SolanaTransferReviews(() => now)
  const state = {
    wallet, epoch: 1, client: {}, connection: {}, deviceId: 'fixture', transport: 'hid',
    ready: true, capabilities: [36], hidden: false, seed: 'wallet-A', endpoint, emulator: false,
  }
  const body = { raw_tx: wire(original), owner, recipient: bs58.encode(key(2)), address_n: [...addressNList], lamports: '1' }
  const prepare = async () => {
    const response = await reviews.prepare(body, () => state)
    calls = [] // count only network requests issued by the signing step
    return response
  }
  return { reviews, state, body, prepare, next, expire: () => { now += 120000 } }
}

test('native REST review returns distinct fingerprints and the exact verified final wire', async () => {
  const { state, prepare, next, reviews, body } = restFixture()
  expect(solanaRestSupport(state)).toEqual({ version: 1, available: true, capability: 36, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' })
  const { reviewId, clearSignReport } = await prepare()
  // Neither caller-owned input nor the card copy can change stored terms.
  body.lamports = '2'
  body.address_n[2]++
  const originalFingerprint = clearSignReport.transactionFingerprint
  clearSignReport.transactionFingerprint = 'bad'
  const review = reviews.claim({ reviewId }, () => state)
  expect(review.transfer.lamports).toBe('1')
  review.transfer.raw_tx = 'malformed'
  expect(() => reviews.claim({ reviewId }, () => state)).toThrow()
  const result = await review.sign()
  expect(result.originalFingerprint).toBe(originalFingerprint)
  expect(result.clearSignReport.transactionFingerprint).not.toBe(originalFingerprint)
  expect(result.serializedTx).toBe(wire(next, vector(next)))
  expect(result.clearSignReport.simulation.stateReference.endpoint).not.toContain(endpoint)
  expect(calls.filter(m => m === 'isBlockhashValid')).toHaveLength(2)
  await expect(review.sign()).rejects.toThrow(/attempted/)
})

test('prepare rejects sender, recipient, amount, path, co-signing, arbitrary metadata or unsafe simulation', async () => {
  const { body, reviews, state } = restFixture()
  for (const change of [
    { lamports: '2' }, { lamports: '01' }, { recipient: owner }, { owner: bs58.encode(key(3)) }, { address_n: [1, 2, 3, 4] },
    { raw_tx: wire(message('v0', 7)) }, { raw_tx: wire(message('legacy', 7), vector(message('legacy', 7))) },
    { allowBlindSigning: true }, { schema: {} }, { blockhash: 'replaced' },
  ]) await expect(reviews.prepare({ ...body, ...change }, () => state)).rejects.toThrow()
  expect(calls).toHaveLength(0)
  override = (m, r) => m === 'simulateTransaction' ? { ...r, value: { ...r.value, postBalances: [4000] } } : r
  await expect(reviews.prepare(body, () => state)).rejects.toThrow(/amount and fee/)
})

test('REST ticket belongs to one paired client and expires even after being claimed', async () => {
  const { state, expire, reviews, prepare } = restFixture()
  const { reviewId } = await prepare()
  expect(() => reviews.claim({ reviewId }, () => ({ ...state, client: {} }))).toThrow()
  expect(() => reviews.claim({ reviewId, raw_tx: 'override' }, () => state)).toThrow()
  const valid = reviews.claim({ reviewId }, () => state)
  expire()
  await expect(valid.sign()).rejects.toThrow(/expired/)
  expect(calls).toHaveLength(0)
})

test('changing device, wallet, capability, passphrase, RPC or session invalidates the prepared transfer', async () => {
  for (const change of [
    { wallet: {} }, { deviceId: 'other' }, { transport: 'webusb' }, { connection: {} }, { emulator: true },
    { seed: 'other' }, { hidden: true }, { endpoint: 'https://other.invalid' }, { epoch: 2 }, { ready: false }, { capabilities: [] },
  ]) {
    const { state, reviews, prepare } = restFixture()
    const { reviewId } = await prepare()
    Object.assign(state, change)
    expect(() => reviews.claim({ reviewId }, () => state)).toThrow(/changed/)
    expect(calls).toHaveLength(0)
  }
})

test('a changed pre-approved fee is refused before the first device review', async () => {
  const { state, prepare, reviews } = restFixture()
  const { reviewId } = await prepare()
  let started = false
  state.wallet.solanaSignTxTwoStep = async () => { started = true; throw new Error('unexpected signing') }
  override = (m, r) => m === 'getFeeForMessage' ? { ...r, value: 6000 }
    : m === 'simulateTransaction' ? { ...r, value: { ...r.value, postBalances: [3999], fee: 6000 } } : r
  await expect(reviews.claim({ reviewId }, () => state).sign()).rejects.toThrow(/fee changed/)
  expect(started).toBe(false)
})
