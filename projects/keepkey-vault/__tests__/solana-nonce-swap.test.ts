import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import bs58 from 'bs58'

import { buildRelaySolanaSwapTx, buildRelaySolanaUnsignedTx, setupSolanaNonce } from '../src/bun/swap'
import { deriveNonceAddress, NONCE_ACCOUNT_SPACE, SYSTEM_PROGRAM, RECENT_BLOCKHASHES_SYSVAR, type NonceRpc } from '../src/bun/solana-nonce'
import { parseAltAccountData, type AltAccountFetcher } from '../src/bun/solana-alt'
import { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } from '../src/bun/solana-certified-schema'
import { parseSolanaTx, parseSolanaMessage, solanaMessageSlice } from '../src/bun/solana-tx'
import { SOLANA_NONCE_SETUP_REQUIRED } from '../src/shared/types'
import { SOLANA_SIGN_SECONDS } from '../src/shared/solana-sign-window'
import relayFixture from './fixtures/solana/relay-deposit-native-no-alt.json'
import relayAltFixture from './fixtures/solana/relay-deposit-native-alt.json'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const PATH = [0x8000002c, 0x800001f5, 0x80000000, 0x80000000]
const FW = '7.16.0'
const rawTx = relayFixture.rawTxBase64
const messageOf = (b64: string) => {
  const wire = Buffer.from(b64, 'base64')
  return parseSolanaMessage(solanaMessageSlice(wire, parseSolanaTx(wire)))
}
const OWNER = bs58.encode(messageOf(rawTx).staticAccounts[0])
const params: any = { fromCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501', relayTx: { serializedTx: rawTx } }
const NONCE_VALUE = bs58.encode(Buffer.alloc(32, 9))

// SYNTHETIC RPC replies shaped like getAccountInfo/getBalance results; not recorded from mainnet.
function nonceAccountReply(authority = OWNER) {
  const b = Buffer.alloc(NONCE_ACCOUNT_SPACE)
  b.writeUInt32LE(1, 0); b.writeUInt32LE(1, 4)
  Buffer.from(bs58.decode(authority)).copy(b, 8)
  Buffer.from(bs58.decode(NONCE_VALUE)).copy(b, 40)
  return { value: { data: [b.toString('base64'), 'base64'], owner: SYSTEM_PROGRAM, lamports: 1447680 } }
}
const rpcOf = (replies: Record<string, any>): NonceRpc => async (m) => {
  const v = replies[m]
  if (v instanceof Error) throw v
  return v
}
const readyRpc = rpcOf({ getAccountInfo: nonceAccountReply() })
const ctxOf = (rpc: NonceRpc, extra: object = {}) => ({ owner: OWNER, endpoint: 'http://unused', rpc, ...extra })

function certifiedService() {
  const payload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositNative).toString('hex')
  globalThis.fetch = (async () => new Response(JSON.stringify({
    classification: 'VERIFIED',
    schema: { payload: `0x${payload}`, signature: `0x${'22'.repeat(64)}`, signerKeyId: 0x80 },
    certificate: `0x${'33'.repeat(139)}`,
  }), { status: 200 })) as unknown as typeof fetch
}
function uncertifiedService() {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'no match' }), { status: 422 })) as unknown as typeof fetch
}

describe('durable nonce at swap level', () => {
  test('a certified route keeps the provider tx byte for byte (firmware RC18 rejects AdvanceNonce)', async () => {
    certifiedService()
    const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    expect(built.unsignedTx.rawTx).toBe(rawTx)
    expect(built.unsignedTx.schema).toBeDefined()
    expect(built.nonce).toBeUndefined()
    expect(built.release).toBeUndefined()
  })

  test('an opaque route gets AdvanceNonce first, the nonce as blockhash, and every old instruction after it', async () => {
    uncertifiedService()
    const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    try {
      expect(built.nonce).toEqual({ active: true })
      const before = messageOf(rawTx)
      const after = messageOf(built.unsignedTx.rawTx)
      expect(bs58.encode(after.recentBlockhash)).toBe(NONCE_VALUE)
      expect(after.instructions.length).toBe(before.instructions.length + 1)
      expect(bs58.encode(after.staticAccounts[after.instructions[0].programIdIndex])).toBe(SYSTEM_PROGRAM)
      expect(built.unsignedTx.rawTx).not.toBe(rawTx)
      expect(built.unsignedTx.schema).toBeUndefined()
    } finally { built.release?.() }
  })

  test('without a nonce context the existing entry point is unchanged', async () => {
    uncertifiedService()
    const unsigned = await buildRelaySolanaUnsignedTx(params, PATH, FW)
    expect(unsigned.rawTx).toBe(rawTx)
  })

  test('a missing nonce account throws NONCE_SETUP_REQUIRED with rent numbers before anything is signed', async () => {
    uncertifiedService()
    const rpc = rpcOf({
      getAccountInfo: { value: null }, getMinimumBalanceForRentExemption: 1447680,
      getBalance: { value: 5_000_000 }, getLatestBlockhash: { value: { blockhash: NONCE_VALUE } },
    })
    const err: Error = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(rpc)).then(() => { throw new Error('should throw') }, (e) => e)
    expect(err.message.startsWith(SOLANA_NONCE_SETUP_REQUIRED)).toBe(true)
    expect(JSON.parse(err.message.slice(SOLANA_NONCE_SETUP_REQUIRED.length))).toEqual({
      address: deriveNonceAddress(OWNER), rentLamports: '1447680', feeLamports: '5000',
    })
  })

  test('preview reports setup-required without throwing and shows the provider tx', async () => {
    uncertifiedService()
    const rpc = rpcOf({
      getAccountInfo: { value: null }, getMinimumBalanceForRentExemption: 1447680,
      getBalance: { value: 5_000_000 }, getLatestBlockhash: { value: { blockhash: NONCE_VALUE } },
    })
    const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(rpc, { preview: true }))
    expect(built.unsignedTx.rawTx).toBe(rawTx)
    expect(built.nonce?.active).toBe(false)
  })

  test('the user choosing normal mode keeps the provider tx and says why', async () => {
    uncertifiedService()
    const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc, { mode: 'off' }))
    expect(built.unsignedTx.rawTx).toBe(rawTx)
    expect(built.nonce).toEqual({ active: false, reason: expect.stringContaining('normal mode') })
  })

  test('invalid, unavailable and under-funded states fall back with a plain reason, never a fake value', async () => {
    uncertifiedService()
    const cases: Array<[string, NonceRpc, RegExp]> = [
      ['wrong authority', rpcOf({ getAccountInfo: nonceAccountReply(bs58.encode(Buffer.alloc(32, 3))) }), /authority/],
      ['rpc failure', rpcOf({ getAccountInfo: new Error('boom') }), /boom/],
      ['balance', rpcOf({
        getAccountInfo: { value: null }, getMinimumBalanceForRentExemption: 1447680,
        getBalance: { value: 1000 }, getLatestBlockhash: { value: { blockhash: NONCE_VALUE } },
      }), /needs .* and holds 1000/],
    ]
    for (const [name, rpc, reason] of cases) {
      const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(rpc))
      expect({ name, raw: built.unsignedTx.rawTx }).toEqual({ name, raw: rawTx })
      expect(built.nonce?.active).toBe(false)
      expect(built.nonce?.reason).toMatch(reason)
      expect(built.release).toBeUndefined()
    }
  })

  test('a signer that is not the fee payer falls back (single-signer only)', async () => {
    uncertifiedService()
    const other = bs58.encode(Buffer.alloc(32, 4))
    const rpc = rpcOf({ getAccountInfo: nonceAccountReply(other) })
    const built = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(rpc, { owner: other }))
    expect(built.unsignedTx.rawTx).toBe(rawTx)
    expect(built.nonce?.reason).toMatch(/AUTHORITY_MISMATCH/)
  })

  test('one nonce, one in-flight swap: the second falls back until the first releases', async () => {
    uncertifiedService()
    const first = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    expect(first.release).toBeDefined()
    const second = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    expect(second.unsignedTx.rawTx).toBe(rawTx)
    expect(second.nonce?.reason).toMatch(/already using/)
    // A preview never holds the lock.
    const preview = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc, { preview: true }))
    expect(preview.nonce?.reason).toMatch(/already using/)
    first.release!()
    const third = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    expect(third.nonce?.active).toBe(true)
    third.release!()
    const previewFree = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc, { preview: true }))
    expect(previewFree.nonce?.active).toBe(true)
    expect(previewFree.release).toBeUndefined()
    const after = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    expect(after.nonce?.active).toBe(true)
    after.release!()
  })
})

// SYNTHETIC v0 tx signed by OWNER: [OWNER, DEST, SYSTEM(ro)] + one lookup table (writable idx 0, readonly idx 1).
function v0TxWithAlt() {
  const k = (n: number) => Buffer.alloc(32, n)
  const msg = Buffer.concat([
    Buffer.from([0x80, 1, 0, 1, 3]), Buffer.from(bs58.decode(OWNER)), k(2), Buffer.from(bs58.decode(SYSTEM_PROGRAM)), k(9),
    Buffer.from([1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 0xe8, 3, 0, 0, 0, 0, 0, 0]),
    Buffer.from([1]), k(0x61), Buffer.from([1, 0, 1, 1]),
  ])
  return Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]).toString('base64')
}
const tableOf = (addrs: string[]) => {
  const d = Buffer.alloc(56 + 32 * addrs.length)
  d.writeUInt32LE(1, 0)
  addrs.forEach((a, i) => Buffer.from(bs58.decode(a)).copy(d, 56 + 32 * i))
  return d
}
const altOf = (addrs: string[], owner = 'AddressLookupTab1e1111111111111111111111111'): AltAccountFetcher =>
  async (keys) => keys.map(() => ({ data: tableOf(addrs), owner }))
const harmless = [bs58.encode(Buffer.alloc(32, 0x31)), bs58.encode(Buffer.alloc(32, 0x32))]
const altParams = () => ({ ...params, relayTx: { serializedTx: v0TxWithAlt() } })

describe('rewrite refusals that need the chain or the provider tx', () => {
  test('a provider tx that already starts with AdvanceNonce keeps its bytes and says so', async () => {
    uncertifiedService()
    const first = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    const already = { ...params, relayTx: { serializedTx: first.unsignedTx.rawTx } }
    first.release!()
    const built = await buildRelaySolanaSwapTx(already, PATH, FW, ctxOf(readyRpc))
    expect(built.unsignedTx.rawTx).toBe(first.unsignedTx.rawTx)
    expect(built.nonce?.active).toBe(false)
    expect(built.nonce?.reason).toMatch(/ALREADY_DURABLE/)
    expect(built.release).toBeUndefined()
  })

  test('a lookup table that loads the System program writable, the sysvar or the nonce account falls back: alt-conflict', async () => {
    uncertifiedService()
    const nonceAddr = deriveNonceAddress(OWNER)
    for (const [name, hit] of [['system', SYSTEM_PROGRAM], ['sysvar', RECENT_BLOCKHASHES_SYSVAR], ['nonce', nonceAddr]]) {
      for (const slot of [0, 1]) { // writable index and readonly index
        if (name === 'system' && slot === 1) continue // readonly System is rewritten: see the real Relay table below
        const addrs = [...harmless]; addrs[slot] = hit
        const built = await buildRelaySolanaSwapTx(altParams(), PATH, FW, ctxOf(readyRpc, { altFetcher: altOf(addrs) }))
        expect({ name, slot, raw: built.unsignedTx.rawTx }).toEqual({ name, slot, raw: altParams().relayTx.serializedTx })
        expect(built.nonce?.reason).toMatch(/alt-conflict/)
        expect(built.release).toBeUndefined()
      }
    }
  })

  test('a lookup table that loads none of them is rewritten', async () => {
    uncertifiedService()
    const built = await buildRelaySolanaSwapTx(altParams(), PATH, FW, ctxOf(readyRpc, { altFetcher: altOf(harmless) }))
    try { expect(built.nonce).toEqual({ active: true }) } finally { built.release?.() }
  })

  test('a lookup table that cannot be read never lets the rewrite happen blind: alt-unresolved', async () => {
    uncertifiedService()
    const fetchers: Record<string, AltAccountFetcher> = {
      throws: async () => { throw new Error('rpc 429') },
      missing: async (keys) => keys.map(() => null),
      wrongOwner: altOf(harmless, SYSTEM_PROGRAM),
      indexOutOfRange: altOf(harmless.slice(0, 1)),
    }
    for (const [name, altFetcher] of Object.entries(fetchers)) {
      const built = await buildRelaySolanaSwapTx(altParams(), PATH, FW, ctxOf(readyRpc, { altFetcher }))
      expect({ name, raw: built.unsignedTx.rawTx }).toEqual({ name, raw: altParams().relayTx.serializedTx })
      expect(built.nonce?.reason).toMatch(/alt-unresolved/)
      expect(built.release).toBeUndefined()
    }
  })
})

// REAL: a Relay depositNative tx and the whole lookup table it uses, pinned from
// mainnet (fixture). Index 14 of that table is the System program, loaded readonly.
describe('real Relay lookup table that loads the System program', () => {
  const fx = relayAltFixture
  const altRaw = fx.rawTxBase64
  const altOwner = bs58.encode(messageOf(altRaw).staticAccounts[0])
  const tableData = new Uint8Array(Buffer.from(fx.lookupTableAccount.dataBase64, 'base64'))
  const relayTable: AltAccountFetcher = async (keys) => keys.map(() => ({ data: tableData, owner: fx.lookupTableAccount.owner }))
  const altSwap = { ...params, relayTx: { serializedTx: altRaw } }
  // 535600 = mainnet getMinimumBalanceForRentExemption(80) on 12-10.
  const missingRpc = rpcOf({
    getAccountInfo: { value: null }, getMinimumBalanceForRentExemption: 535600,
    getBalance: { value: 5_000_000 }, getLatestBlockhash: { value: { blockhash: NONCE_VALUE } },
  })
  /** Every account each instruction touches, with lookup-table slots resolved. */
  const touched = (b64: string) => {
    const m = messageOf(b64)
    const addrs = parseAltAccountData(tableData)
    const keys = [
      ...m.staticAccounts.map((a) => bs58.encode(a)),
      ...m.altEntries.flatMap((e) => e.writableIndices.map((i) => addrs[i])),
      ...m.altEntries.flatMap((e) => e.readonlyIndices.map((i) => addrs[i])),
    ]
    return { keys, ixs: m.instructions.map((ix) => [keys[ix.programIdIndex], ...ix.accountIndices.map((i) => keys[i])]) }
  }

  test('the table really carries the System program at a readonly index of this tx', () => {
    expect(parseAltAccountData(tableData)[14]).toBe(SYSTEM_PROGRAM)
    expect(messageOf(altRaw).altEntries[0].readonlyIndices).toContain(14)
  })

  test('the swap takes the nonce, and every old instruction resolves to the same accounts', async () => {
    uncertifiedService()
    const built = await buildRelaySolanaSwapTx(altSwap, PATH, FW,
      ctxOf(rpcOf({ getAccountInfo: nonceAccountReply(altOwner) }), { owner: altOwner, altFetcher: relayTable }))
    try {
      expect(built.nonce).toEqual({ active: true })
      const before = touched(altRaw), after = touched(built.unsignedTx.rawTx)
      expect(after.ixs.slice(1)).toEqual(before.ixs)
      expect(after.ixs[0]).toEqual([SYSTEM_PROGRAM, deriveNonceAddress(altOwner), RECENT_BLOCKHASHES_SYSVAR, altOwner])
      // The runtime rejects a key loaded twice: System is now static only.
      expect(after.keys.filter((k) => k === SYSTEM_PROGRAM)).toHaveLength(1)
      expect(new Set(after.keys).size).toBe(after.keys.length)
    } finally { built.release?.() }
  })

  test('with no nonce account yet, this tx asks for the one-time setup', async () => {
    uncertifiedService()
    const err: Error = await buildRelaySolanaSwapTx(altSwap, PATH, FW, ctxOf(missingRpc, { owner: altOwner, altFetcher: relayTable }))
      .then(() => { throw new Error('should throw') }, (e) => e)
    expect(err.message.startsWith(SOLANA_NONCE_SETUP_REQUIRED)).toBe(true)
  })

  test('setup is never asked for a tx the rewrite would refuse anyway', async () => {
    uncertifiedService()
    const ready = await buildRelaySolanaSwapTx(params, PATH, FW, ctxOf(readyRpc))
    const alreadyDurable = ready.unsignedTx.rawTx
    ready.release!()
    const cases: Array<[string, any, object, RegExp]> = [
      ['sysvar in a lookup table', altParams(), { altFetcher: altOf([harmless[0], RECENT_BLOCKHASHES_SYSVAR]) }, /alt-conflict/],
      ['unreadable lookup table', altParams(), { altFetcher: async () => { throw new Error('rpc 429') } }, /alt-unresolved/],
      ['already durable', { ...params, relayTx: { serializedTx: alreadyDurable } }, {}, /ALREADY_DURABLE/],
      ['signer is not the fee payer', params, { owner: bs58.encode(Buffer.alloc(32, 4)) }, /AUTHORITY_MISMATCH/],
    ]
    for (const [name, p, extra, reason] of cases) {
      const built = await buildRelaySolanaSwapTx(p, PATH, FW, ctxOf(missingRpc, extra))
      expect({ name, raw: built.unsignedTx.rawTx }).toEqual({ name, raw: p.relayTx.serializedTx })
      expect({ name, reason: built.nonce?.reason }).toEqual({ name, reason: expect.stringMatching(reason) })
      expect(built.release).toBeUndefined()
    }
  })
})

// NOT a rendered test (the Solana swap review is not drivable in the existing
// SwapDialog harness): it only pins that the three notes exist and use catalog keys.
describe('SwapDialog nonce notes (structure only)', () => {
  const dialog = readFileSync(new URL('../src/mainview/components/SwapDialog.tsx', import.meta.url), 'utf8')
  const en = JSON.parse(readFileSync(new URL('../src/mainview/i18n/locales/en/swap.json', import.meta.url), 'utf8'))
  test('inactive nonce reason, unsent-stays-valid and max-SOL notes are present with catalog keys', () => {
    expect(dialog).toContain('data-solana-nonce-reason')
    expect(dialog).toContain("!previewBuild.solanaNonce.active && !previewBuild.solanaNonce.setupRequired")
    expect(dialog).toContain('data-solana-nonce-max-note')
    expect(en.nonceNormalMode).toBe('Normal mode: {{reason}}')
    expect(en.nonceActiveNote).toMatch(/not sent stays valid until the nonce is used/)
    expect(en.nonceSetupMaxNote).toBeDefined()
  })

  // REAL: mainnet getRecentPerformanceSamples on 12-10 gave 276, 280 and 278 slots
  // per 60 s, and a blockhash lives 150 blocks: about 32 s, not a minute.
  test('normal-mode copy never promises longer than a blockhash lives', () => {
    const windowSeconds = 150 * 60 / ((276 + 280 + 278) / 3)
    expect(SOLANA_SIGN_SECONDS).toBeLessThanOrEqual(windowSeconds)
    const ui = JSON.parse(readFileSync(new URL('../src/mainview/i18n/locales/en/ui.json', import.meta.url), 'utf8'))
    const swapTs = readFileSync(new URL('../src/bun/swap.ts', import.meta.url), 'utf8')
    const copy = [
      en.nonceWindowNormal, en.nonceSigningBody,
      ...Object.values(ui).filter((v: any) => /solana/i.test(v) && /expire/i.test(v)) as string[],
      ...swapTs.match(/'The Solana transaction expired[^']*'|`The Solana transaction expired[^`]*`/g) ?? [],
    ]
    expect(copy.length).toBe(4)
    for (const text of copy) {
      expect({ text, minute: /minute/i.test(text) }).toEqual({ text, minute: false })
      const secs = [...text.matchAll(/(\d+)\s*(?:s\b|second)/g)].map((m) => Number(m[1]))
      for (const s of secs) expect({ text, s, ok: s <= windowSeconds }).toEqual({ text, s, ok: true })
    }
    expect(dialog).toContain('SOLANA_SIGN_SECONDS')
  })
})

describe('REST swap execute', () => {
  test('solanaNonceMode is validated and defaults to off for headless callers', async () => {
    const S = await import('../src/bun/schemas')
    const base = {
      quoteId: 'q', fromChainId: 'solana', toChainId: 'ethereum', fromCaip: 'a', toCaip: 'b', amount: '1',
      memo: '', inboundAddress: '', expectedOutput: '1',
    }
    expect(S.SwapExecuteHeadlessRequest.safeParse({ ...base, solanaNonceMode: 'auto' }).success).toBe(true)
    expect(S.SwapExecuteHeadlessRequest.safeParse({ ...base, solanaNonceMode: 'yes' }).success).toBe(false)
    const rest = readFileSync(new URL('../src/bun/rest-swap.ts', import.meta.url), 'utf8')
    expect(rest).toContain("executeSwapHeadless({ solanaNonceMode: 'off', ...body }")
  })
})

describe('setupSolanaNonce', () => {
  const chain = { id: 'solana', chainFamily: 'solana', coin: 'Solana', defaultPath: PATH }
  const wallet = (signed: string[] = []) => ({
    getPublicKeys: async () => null, ethSignTx: async () => ({}),
    solanaGetAddress: async () => ({ address: OWNER }),
    solanaSignTx: async () => { signed.push('sig'); return { signature: new Uint8Array(64).fill(1) } },
  }) as any
  const ctxFor = (w: any) => ({
    wallet: w, getAllChains: () => [chain], getEvmRpcSource: () => undefined, getBtcXpub: () => undefined,
    getAllBtcXpubs: () => [], wrapSign: (fn: any) => fn(), pushSubStage: () => {},
    getSolanaRpcEndpoint: () => 'http://unused',
  }) as any

  test('an existing valid nonce account is idempotent: nothing is signed', async () => {
    const signed: string[] = []
    const out = await setupSolanaNonce(ctxFor(wallet(signed)), '1447680', readyRpc)
    expect(out).toEqual({ address: deriveNonceAddress(OWNER) })
    expect(signed).toEqual([])
  })

  test('an invalid account at the nonce address is refused, not overwritten', async () => {
    const signed: string[] = []
    const rpc = rpcOf({ getAccountInfo: nonceAccountReply(bs58.encode(Buffer.alloc(32, 3))) })
    await expect(setupSolanaNonce(ctxFor(wallet(signed)), '1447680', rpc)).rejects.toThrow(/authority/)
    expect(signed).toEqual([])
  })

  test('an under-funded wallet is refused before the device is asked', async () => {
    const signed: string[] = []
    const rpc = rpcOf({
      getAccountInfo: { value: null }, getMinimumBalanceForRentExemption: 1447680,
      getBalance: { value: 10 }, getLatestBlockhash: { value: { blockhash: NONCE_VALUE } },
    })
    await expect(setupSolanaNonce(ctxFor(wallet(signed)), '1447680', rpc)).rejects.toThrow(/Not enough SOL/)
    expect(signed).toEqual([])
  })

  test('an RPC failure is surfaced, never treated as ready', async () => {
    const rpc = rpcOf({ getAccountInfo: new Error('rpc down') })
    await expect(setupSolanaNonce(ctxFor(wallet()), '1447680', rpc)).rejects.toThrow(/rpc down/)
  })
})
