/**
 * Durable nonce through the real executeSwap / previewSwapBuild / setupSolanaNonce.
 * Own bun process (make test-solana): mock.module below must not leak into other files.
 * RPC replies, the signer and the broadcaster are SYNTHETIC test doubles; the
 * swap, nonce and rewrite code under test is real.
 */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import bs58 from 'bs58'
import { CHAINS } from '../src/shared/chains'

mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-solana-nonce-test' } }))
const signed: any[] = []
const broadcasts: any[] = []
let signFails = false
let broadcastFails = false
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({}), getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
const realTxb = await import('../src/bun/txbuilder')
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
const { parseSolanaTx, parseSolanaMessage, solanaMessageSlice } = await import('../src/bun/solana-tx')
const relayFixture = (await import('./fixtures/solana/relay-deposit-native-no-alt.json')).default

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
  for (const rent of [0, 1, 3 * 1_447_680 + 1, 10_000_000_000]) {
    await expect(setupSolanaNonce(ctx(), String(rent), setupRpcOf({ rent }))).rejects.toThrow(/outside the expected range/)
  }
  await expect(setupSolanaNonce(ctx(), undefined as any, setupRpcOf({ rent: 1_447_680 }))).rejects.toThrow(/agreed to/)
  expect(signed).toHaveLength(0)
})

test('setup: the agreed rent is the rent in the signed transaction, then reads back ready', async () => {
  const out = await setupSolanaNonce(ctx(), '1447680', setupRpcOf({ rent: 1_447_680 }))
  expect(out).toEqual({ address: ADDRESS, txid: 'TXID', rentLamports: '1447680' })
  expect(signed).toHaveLength(1)
  const m = messageOf(signed[0].rawTx)
  expect(Buffer.from(m.instructions[0].data).readBigUInt64LE(4 + 32 + 8 + Buffer.byteLength('keepkey-durable-nonce'))).toBe(NONCE_RENT_LAMPORTS_HINT)
})

test('setup: a lamport-only account at the derived address does not block setup', async () => {
  const out = await setupSolanaNonce(ctx(), '1447680', setupRpcOf({ rent: 1_447_680, griefed: true }))
  expect(out.txid).toBe('TXID')
  expect(signed).toHaveLength(1)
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
