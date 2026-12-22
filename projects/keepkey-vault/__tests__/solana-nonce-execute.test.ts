/**
 * Durable nonce through the real executeSwap / previewSwapBuild / setupSolanaNonce.
 * Own bun process (make test-solana): mock.module below must not leak into other files.
 * RPC replies, the signer and the broadcaster are SYNTHETIC test doubles; the
 * swap, nonce and rewrite code under test is real.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import bs58 from 'bs58'
import { createHash } from 'node:crypto'
import { CHAINS } from '../src/shared/chains'

mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-solana-nonce-test' } }))
const signed: any[] = []
const broadcasts: any[] = []
let signFails = false
let broadcastFails = false
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({}), getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
// Bun module mocks persist across test files. Restore the real dispatcher for the wire-limit tests.
const realTxb = { ...await import('../src/bun/txbuilder') }
afterAll(() => { mock.module('../src/bun/txbuilder', () => realTxb) })
mock.module('../src/bun/txbuilder', () => ({
  ...realTxb,
  signTx: async (_w: any, _c: any, tx: any) => {
    if (signFails) throw new Error('Action cancelled on device')
    signed.push(tx)
    return { signature: new Uint8Array(64).fill(1) }
  },
  broadcastTx: async (_p: any, _c: any, s: any) => {
    if (broadcastFails) throw new Error('network down')
    broadcasts.push(s)
    return { txid: 'TXID' }
  },
}))
const { executeSwap, previewSwapBuild, setupSolanaNonce } = await import('../src/bun/swap')
const {
  deriveNonceAddress, isNonceLocked, nonceSettled, getAmbiguousNonceTx, NONCE_ACCOUNT_SPACE, SYSTEM_PROGRAM,
  NONCE_RENT_LAMPORTS_HINT,
} = await import('../src/bun/solana-nonce')
const { parseSolanaTx, parseSolanaMessage, solanaMessageSlice, prependAdvanceNonce } = await import('../src/bun/solana-tx')
const relayFixture = (await import('./fixtures/solana/relay-deposit-native-no-alt.json')).default
const relayAltFixture = (await import('./fixtures/solana/relay-deposit-native-alt.json')).default
const { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } = await import('../src/bun/solana-certified-schema')

const rawTx = relayFixture.rawTxBase64
const messageOf = (b64: string) => {
  const wire = Buffer.from(b64, 'base64')
  return parseSolanaMessage(solanaMessageSlice(wire, parseSolanaTx(wire)))
}
const OWNER = bs58.encode(messageOf(rawTx).staticAccounts[0])
const ADDRESS = deriveNonceAddress(OWNER)
const NONCE_1 = bs58.encode(Buffer.alloc(32, 9))
const NONCE_2 = bs58.encode(Buffer.alloc(32, 10))
const originalFetch = globalThis.fetch

function nonceAccountReply(value: string) {
  const b = Buffer.alloc(NONCE_ACCOUNT_SPACE)
  b.writeUInt32LE(1, 0); b.writeUInt32LE(1, 4)
  Buffer.from(bs58.decode(OWNER)).copy(b, 8)
  Buffer.from(bs58.decode(value)).copy(b, 40)
  return { value: { data: [b.toString('base64'), 'base64'], owner: SYSTEM_PROGRAM, lamports: 1447680 } }
}

// Test state: what the (synthetic) chain says, and a controllable clock.
let onchainNonce = NONCE_1
let asked: string[] = []
let clock = 0
let sleeps = 0
let gate: Promise<void> | undefined
const rpc = async (method: string, params: unknown[]) => {
  if (method !== 'getAccountInfo') throw new Error(`unexpected RPC ${method}`)
  asked.push(String(params[0]))
  return params[0] === ADDRESS ? nonceAccountReply(onchainNonce) : { value: null }
}
const deps = () => ({
  rpc: rpc as any,
  hold: { now: () => clock, sleep: async (ms: number) => { sleeps++; clock += ms; if (gate) await gate }, capMs: 90_000, pollMs: 2_000 },
})

beforeEach(() => {
  signed.length = 0; broadcasts.length = 0; signFails = false; broadcastFails = false
  onchainNonce = NONCE_1; asked = []; clock = 0; sleeps = 0; gate = undefined
  // Provider tx is not certified: the certified lookup answers 422.
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'no match' }), { status: 422 })) as unknown as typeof fetch
})
afterEach(async () => { globalThis.fetch = originalFetch; await nonceSettled(ADDRESS) })

const wallet = { solanaGetAddress: async () => ({ address: OWNER }) }
const ctx = (extra: object = {}) => ({
  wallet, getAllChains: () => CHAINS, getEvmRpcSource: () => undefined, getBtcXpub: () => undefined,
  getAllBtcXpubs: () => [], wrapSign: (fn: any) => fn(), pushSubStage: () => {},
  getSolanaRpcEndpoint: () => 'http://unused', getFirmwareVersion: () => '7.16.0',
  solanaNonceDeps: deps(), ...extra,
}) as any
const params = (extra: object = {}): any => ({
  fromChainId: 'solana', toChainId: 'ethereum', fromCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
  toCaip: 'eip155:1/slip44:60', amount: '0.01', memo: '', inboundAddress: '', expectedOutput: '0.009',
  fromAddressOverride: OWNER, toAddressOverride: '0x2222222222222222222222222222222222222222',
  allowSolanaBlindSigning: true, relayTx: { serializedTx: rawTx }, ...extra,
})
const firstIxIsAdvanceNonce = (b64: string) => {
  const m = messageOf(b64)
  const ix = m.instructions[0]
  return bs58.encode(m.staticAccounts[ix.programIdIndex]) === SYSTEM_PROGRAM && Buffer.from(ix.data).readUInt32LE(0) === 4
}

test('execute (auto): the device signs the nonce tx, from the wallet owner, and the lock outlives the broadcast', async () => {
  let open!: () => void
  gate = new Promise<void>((r) => { open = r })
  const result = await executeSwap(params(), ctx())
  expect(result.solanaNonce).toEqual({ active: true })
  expect(signed).toHaveLength(1)
  expect(signed[0].rawTx).not.toBe(rawTx)
  expect(firstIxIsAdvanceNonce(signed[0].rawTx)).toBe(true)
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(NONCE_1)
  expect(broadcasts).toHaveLength(1)
  expect(new Set(asked)).toEqual(new Set([ADDRESS]))
  // Broadcast is done but the nonce is unchanged: a signed tx could still land.
  expect(isNonceLocked(ADDRESS)).toBe(true)
  onchainNonce = NONCE_2
  open()
  await nonceSettled(ADDRESS)
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(getAmbiguousNonceTx(ADDRESS)).toBeUndefined()
})

test('execute: solanaNonceMode off signs the provider bytes and never takes the lock', async () => {
  const result = await executeSwap(params({ solanaNonceMode: 'off' }), ctx())
  expect(signed[0].rawTx).toBe(rawTx)
  expect(result.solanaNonce?.active).toBe(false)
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(asked).toEqual([])
})

test('execute: the signing substage says nonce only when the device signs nonce bytes', async () => {
  const stages: string[] = []
  await executeSwap(params(), ctx({ pushSubStage: (st: string) => stages.push(st) }))
  expect(stages).toContain('swap-signing-nonce')
  expect(stages).not.toContain('swap-signing')
  onchainNonce = NONCE_2
  await nonceSettled(ADDRESS)
  const normal: string[] = []
  await executeSwap(params({ solanaNonceMode: 'off' }), ctx({ pushSubStage: (st: string) => normal.push(st) }))
  expect(normal).toContain('swap-signing')
  expect(normal).not.toContain('swap-signing-nonce')
})

test('execute: a swap the device declines frees the nonce at once', async () => {
  signFails = true
  await expect(executeSwap(params(), ctx())).rejects.toThrow(/cancel/i)
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(sleeps).toBe(0)
})

test('execute: a failure before signing (blind-sign refusal) frees the nonce at once', async () => {
  await expect(executeSwap(params({ allowSolanaBlindSigning: false }), ctx())).rejects.toThrow(/SOLANA_BLIND_SIGNING_REQUIRED/)
  expect(isNonceLocked(ADDRESS)).toBe(false)
})

test('execute: a broadcast that fails after signing keeps the lock until the nonce moves', async () => {
  let open!: () => void
  gate = new Promise<void>((r) => { open = r })
  broadcastFails = true
  await expect(executeSwap(params(), ctx())).rejects.toThrow(/network down/)
  expect(signed).toHaveLength(1)
  expect(isNonceLocked(ADDRESS)).toBe(true)
  onchainNonce = NONCE_2
  open()
  await nonceSettled(ADDRESS)
  expect(isNonceLocked(ADDRESS)).toBe(false)
})

test('execute: nonce unchanged for 90 s releases the lock and records that a signed tx may still be valid', async () => {
  await executeSwap(params(), ctx())
  await nonceSettled(ADDRESS)
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(clock).toBeGreaterThanOrEqual(90_000)
  expect(sleeps).toBe(45)
  expect(getAmbiguousNonceTx(ADDRESS)?.usedNonceValue).toBe(NONCE_1)
})

test('preview shows the nonce bytes, not the provider bytes, and does not take the lock', async () => {
  const built = await previewSwapBuild(params(), ctx())
  expect(built.unsignedTx.rawTx).not.toBe(rawTx)
  expect(firstIxIsAdvanceNonce(built.unsignedTx.rawTx)).toBe(true)
  expect(built.solanaNonce).toEqual({ active: true })
  expect(isNonceLocked(ADDRESS)).toBe(false)
  const off = await previewSwapBuild(params({ solanaNonceMode: 'off' }), ctx())
  expect(off.unsignedTx.rawTx).toBe(rawTx)
})

test('setup: refuses when the live rent differs from the rent the user agreed to, before the device is asked', async () => {
  const setupRpc = setupRpcOf({ rent: 1_500_000 })
  await expect(setupSolanaNonce(ctx(), '1447680', setupRpc)).rejects.toThrow(/agreed to/)
  expect(signed).toHaveLength(0)
})

test('setup: refuses a hostile rent figure and a missing consent', async () => {
  for (const rent of [0, 3 * 1_447_680 + 1, 10_000_000_000]) {
    await expect(setupSolanaNonce(ctx(), String(rent), setupRpcOf({ rent }))).rejects.toThrow(/outside the expected range/)
  }
  await expect(setupSolanaNonce(ctx(), undefined as any, setupRpcOf({ rent: 1_447_680 }))).rejects.toThrow(/agreed to/)
  expect(signed).toHaveLength(0)
})

test('setup: the agreed rent is the rent in the signed transaction, then reads back ready', async () => {
  // 535600 = mainnet getMinimumBalanceForRentExemption(80) on 12-10, after Solana cut rent.
  const out = await setupSolanaNonce(ctx(), '535600', setupRpcOf({ rent: 535_600 }))
  expect(out).toEqual({ address: ADDRESS, txid: 'TXID', rentLamports: '535600' })
  expect(signed).toHaveLength(1)
  const m = messageOf(signed[0].rawTx)
  expect(Buffer.from(m.instructions[0].data).readBigUInt64LE(4 + 32 + 8 + Buffer.byteLength('keepkey-durable-nonce'))).toBe(NONCE_RENT_LAMPORTS_HINT)
})

test('setup: a lamport-only account at the derived address does not block setup', async () => {
  const out = await setupSolanaNonce(ctx(), '1447680', setupRpcOf({ rent: 1_447_680, griefed: true }))
  expect(out.txid).toBe('TXID')
  expect(signed).toHaveLength(1)
})

// ── Durable nonce + fresh blockhash (combination rule) ──
// The blockhash is refreshed first, before the certified lookup: the LUT proof
// signs sha256(message), blockhash included. A nonce rewrite then overwrites the
// blockhash with the nonce value; a provider nonce tx is never refreshed.
const FRESH = bs58.encode(Buffer.alloc(32, 7))
let blockhashFetches = 0
let order: string[] = []
/** The transactions the ClearSign service was asked to certify (its proofs bind these bytes). */
let certifiedTxs: string[] = []
/** SYNTHETIC: the RPC answers getLatestBlockhash; the ClearSign service answers certified or 422.
 *  `lutKeys` adds a lookup-table proof with that many accounts (the real service signs it over
 *  sha256 of the message it was sent, blockhash included). */
function fetchOf(o: { certified: boolean; lutKeys?: number }) {
  blockhashFetches = 0; order = []; certifiedTxs = []
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init?.body || '{}'))
    if (body.method === 'getLatestBlockhash') {
      blockhashFetches++; order.push('blockhash')
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { blockhash: FRESH, lastValidBlockHeight: 100 } } }))
    }
    order.push('certify')
    certifiedTxs.push(body.rawTx)
    if (!o.certified) return new Response(JSON.stringify({ error: 'no match' }), { status: 422 })
    const payload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositNative).toString('hex')
    return new Response(JSON.stringify({
      classification: 'VERIFIED',
      schema: { payload: `0x${payload}`, signature: `0x${'22'.repeat(64)}`, signerKeyId: 0x80 },
      certificate: `0x${'33'.repeat(139)}`,
      ...(o.lutKeys ? { lutProof: {
        accounts: Array.from({ length: o.lutKeys }, (_, i) => Buffer.alloc(32, 0x60 + i).toString('base64')),
        signature: '44'.repeat(64), signerKeyId: 0x80,
      } } : {}),
    }), { status: 200 })
  }) as unknown as typeof fetch
}
const messageHash = (b64: string) => {
  const wire = Buffer.from(b64, 'base64')
  return createHash('sha256').update(solanaMessageSlice(wire, parseSolanaTx(wire))).digest('hex')
}
const sameInstructions = (a: string, b: string) =>
  expect(messageOf(a).instructions.map(ix => [ix.programIdIndex, ix.accountIndices, [...ix.data]]))
    .toEqual(messageOf(b).instructions.map(ix => [ix.programIdIndex, ix.accountIndices, [...ix.data]]))

test('combination (a): nonce active -> signed bytes carry the nonce value and AdvanceNonce first, never the fresh blockhash', async () => {
  fetchOf({ certified: false })
  const result = await executeSwap(params(), ctx())
  expect(result.solanaNonce).toEqual({ active: true })
  expect(signed).toHaveLength(1)
  expect(firstIxIsAdvanceNonce(signed[0].rawTx)).toBe(true)
  // The refresh runs first (consented blind sign: no certified lookup); the rewrite overwrites it with the nonce value.
  expect(order).toEqual(['blockhash'])
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(NONCE_1)
  onchainNonce = NONCE_2
})

test('combination (b): solanaNonceMode off -> fresh blockhash applied before the device, instructions untouched, no nonce lock', async () => {
  fetchOf({ certified: false })
  const result = await executeSwap(params({ solanaNonceMode: 'off' }), ctx())
  expect(result.solanaNonce?.active).toBe(false)
  expect(blockhashFetches).toBe(1)
  expect(signed).toHaveLength(1)
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(FRESH)
  expect(firstIxIsAdvanceNonce(signed[0].rawTx)).toBe(false)
  sameInstructions(signed[0].rawTx, rawTx)
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(asked).toEqual([])
  // Mode off cannot use a nonce: the refresh runs before the certified lookup, as before nonce existed.
  const off = await executeSwap(params({ solanaNonceMode: 'off', allowSolanaBlindSigning: false }), ctx({ isAdvancedModeEnabled: () => true }))
  expect(off.txid).toBe('TXID')
  expect(order.slice(-2)).toEqual(['blockhash', 'certify'])
})

test('combination (c): certified route -> nonce never applied, fresh blockhash applied, proof still attached', async () => {
  fetchOf({ certified: true })
  const result = await executeSwap(params({ allowSolanaBlindSigning: false }), ctx())
  expect(result.solanaNonce).toBeUndefined()
  expect(asked).toEqual([])
  expect(isNonceLocked(ADDRESS)).toBe(false)
  expect(signed).toHaveLength(1)
  expect(signed[0].schema).toBeDefined()
  expect(signed[0].certificate).toBeDefined()
  expect(firstIxIsAdvanceNonce(signed[0].rawTx)).toBe(false)
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(FRESH)
  sameInstructions(signed[0].rawTx, rawTx)
  expect(blockhashFetches).toBe(1)
})

test('combination (d): nonce setup required -> nothing signed or broadcast', async () => {
  fetchOf({ certified: false })
  const setup = ctx({ solanaNonceDeps: { ...deps(), rpc: setupRpcOf({ rent: 1_447_680 }) } })
  await expect(executeSwap(params(), setup)).rejects.toThrow(/SOLANA_NONCE_SETUP_REQUIRED/)
  expect(signed).toHaveLength(0)
  expect(broadcasts).toHaveLength(0)
  expect(isNonceLocked(ADDRESS)).toBe(false)
})

test('combination (e): certified lookup-table route in the default mode -> the proof was fetched over the exact bytes the device signs', async () => {
  // Real Relay depositNative v0 tx with one lookup table (three LUT indices -> three proof accounts).
  fetchOf({ certified: true, lutKeys: 3 })
  const altTx = relayAltFixture.rawTxBase64
  const altOwner = bs58.encode(messageOf(altTx).staticAccounts[0])
  const result = await executeSwap(
    params({ allowSolanaBlindSigning: false, fromAddressOverride: altOwner, relayTx: { serializedTx: altTx } }),
    ctx({ wallet: { solanaGetAddress: async () => ({ address: altOwner }) } }),
  )
  expect(result.solanaNonce).toBeUndefined()
  expect(signed).toHaveLength(1)
  expect(signed[0].lutProof?.accounts).toHaveLength(3)
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(FRESH)
  // The LUT proof signs sha256(message); firmware recomputes it over the signed bytes.
  expect(certifiedTxs).toHaveLength(1)
  expect(messageHash(signed[0].rawTx)).toBe(messageHash(certifiedTxs[0]))
  expect(order).toEqual(['blockhash', 'certify'])
  expect(asked).toEqual([])
})

test('combination (f): a provider tx that already uses a durable nonce keeps its nonce value in every mode', async () => {
  const PROVIDER_NONCE = bs58.encode(Buffer.alloc(32, 0x31))
  const durable = Buffer.from(prependAdvanceNonce(Buffer.from(rawTx, 'base64'), {
    nonceAccount: bs58.encode(Buffer.alloc(32, 0x32)), nonceValue: PROVIDER_NONCE, authority: OWNER,
  })).toString('base64')
  for (const mode of [undefined, 'auto', 'off'] as const) {
    signed.length = 0
    fetchOf({ certified: false })
    const result = await executeSwap(params({ solanaNonceMode: mode, relayTx: { serializedTx: durable } }), ctx())
    expect(result.solanaNonce?.active).toBe(false)
    if (mode !== 'off') expect(result.solanaNonce?.reason).toContain('ALREADY_DURABLE')
    expect(signed).toHaveLength(1)
    expect(signed[0].rawTx).toBe(durable)
    expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(PROVIDER_NONCE)
    expect(isNonceLocked(ADDRESS)).toBe(false)
  }
})

test('combination (g): a tx 7.17 firmware reviews natively gets no nonce and no setup prompt', async () => {
  // Plain System transfer from the wallet: RC15 decodes it, so it is not opaque.
  const transferData = Buffer.alloc(12); transferData.writeUInt32LE(2, 0); transferData.writeBigUInt64LE(1_000_000n, 4)
  const message = Buffer.concat([
    Buffer.from([1, 0, 1, 3]), bs58.decode(OWNER), Buffer.alloc(32, 0x44), bs58.decode(SYSTEM_PROGRAM),
    Buffer.alloc(32, 0x55), Buffer.from([1, 2, 2, 0, 1, transferData.length]), transferData,
  ])
  const transfer = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), message]).toString('base64')
  fetchOf({ certified: false })
  // No nonce account: a nonce attempt would throw SOLANA_NONCE_SETUP_REQUIRED.
  const setup = ctx({ getFirmwareVersion: () => '7.17.0', solanaNonceDeps: { ...deps(), rpc: setupRpcOf({ rent: 1_447_680 }) } })
  const result = await executeSwap(params({ allowSolanaBlindSigning: false, relayTx: { serializedTx: transfer } }), setup)
  expect(result.solanaNonce).toBeUndefined()
  expect(signed).toHaveLength(1)
  expect(firstIxIsAdvanceNonce(signed[0].rawTx)).toBe(false)
  expect(messageOf(signed[0].rawTx).instructions).toHaveLength(1)
  expect(bs58.encode(messageOf(signed[0].rawTx).recentBlockhash)).toBe(FRESH)
  expect(certifiedTxs).toEqual([])
  expect(isNonceLocked(ADDRESS)).toBe(false)
})

/** Nonce setup RPC: the account is absent (or lamport-only) until the setup tx is broadcast. */
function setupRpcOf(o: { rent: number; griefed?: boolean }) {
  return (async (method: string) => {
    if (method === 'getMinimumBalanceForRentExemption') return o.rent
    if (method === 'getBalance') return { value: 10_000_000 }
    if (method === 'getLatestBlockhash') return { value: { blockhash: NONCE_1 } }
    if (method === 'getAccountInfo') {
      if (broadcasts.length) return nonceAccountReply(NONCE_1)
      return o.griefed ? { value: { data: ['', 'base64'], owner: SYSTEM_PROGRAM, lamports: 890880 } } : { value: null }
    }
    throw new Error(`unexpected RPC ${method}`)
  }) as any
}
