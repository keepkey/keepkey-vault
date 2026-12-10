/**
 * prependAdvanceNonce: durable-nonce rewrite of a Solana message.
 * Synthetic fixtures are labeled SYNTHETIC; the Jupiter case uses the real
 * mainnet message in fixtures/solana/jupiter-v0-lookup-tables.json.
 *
 * Run: make test-solana
 */
import { describe, expect, test } from 'bun:test'
import bs58 from 'bs58'
import fixture from './fixtures/solana/jupiter-v0-lookup-tables.json'
import v1Vectors from './fixtures/solana/v1-mainnet.json'
import {
  parseSolanaMessage, parseSolanaTx, solanaMessageSlice, prependAdvanceNonce,
  serializeSolanaMessage, SolanaNonceRewriteError, type ParsedSolanaMessage,
} from '../src/bun/solana-tx'

const k = (n: number) => new Uint8Array(32).fill(n)
const SYS = new Uint8Array(32)
const SYSVAR = bs58.decode('SysvarRecentB1ockHashes11111111111111111111')
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const cat = (...p: Array<Uint8Array | number[]>) => Buffer.concat(p.map((x) => Buffer.from(x)))
const wire = (message: Uint8Array) => cat([1], new Uint8Array(64), message)
const NONCE = k(0xaa)
const NV = k(0xbb)
const P = k(1)
const params = { nonceAccount: NONCE, nonceValue: NV, authority: P }

function msgOf(out: Uint8Array): ParsedSolanaMessage {
  return parseSolanaMessage(solanaMessageSlice(out, parseSolanaTx(out)))
}

/** Expanded account view: static keys, then ALT writable, then ALT readonly. */
function resolved(m: ParsedSolanaMessage): string[] {
  const out = m.staticAccounts.map(hex)
  for (const e of m.altEntries) for (const i of e.writableIndices) out.push(`alt:${hex(e.accountKey)}:${i}`)
  for (const e of m.altEntries) for (const i of e.readonlyIndices) out.push(`alt:${hex(e.accountKey)}:${i}`)
  return out
}

function expectIxPreserved(before: ParsedSolanaMessage, after: ParsedSolanaMessage) {
  const rb = resolved(before), ra = resolved(after)
  expect(after.instructions.length).toBe(before.instructions.length + 1)
  before.instructions.forEach((ix, n) => {
    const nx = after.instructions[n + 1]
    expect(ra[nx.programIdIndex]).toBe(rb[ix.programIdIndex])
    expect(nx.accountIndices.map((i) => ra[i])).toEqual(ix.accountIndices.map((i) => rb[i]))
    expect(hex(nx.data)).toBe(hex(ix.data))
  })
}

// SYNTHETIC: System transfer P -> D, keys [P, D, System]
const transferData = [2, 0, 0, 0, 0xe8, 0x03, 0, 0, 0, 0, 0, 0]
const legacyMsg = cat([1, 0, 1, 3], k(1), k(2), SYS, k(9), [1, 2, 2, 0, 1, 12], transferData)

describe('prependAdvanceNonce (synthetic hand-computed)', () => {
  test('legacy: byte-exact output', () => {
    const out = prependAdvanceNonce(wire(legacyMsg), params)
    // keys become [P, D, NONCE, System, Sysvar]; header ro-unsigned 1 -> 2
    const expected = cat(
      [1], new Uint8Array(64),
      [1, 0, 2, 5], k(1), k(2), NONCE, SYS, SYSVAR, NV,
      [2],
      [3, 3, 2, 4, 0, 4, 4, 0, 0, 0], // AdvanceNonce: prog 3, accts [2,4,0], data u32 4
      [3, 2, 0, 1, 12], transferData, // original transfer, System remapped 2 -> 3
    )
    expect(hex(out)).toBe(hex(expected))
  })

  test('accepts a bare message and base58 inputs', () => {
    const a = prependAdvanceNonce(wire(legacyMsg), params)
    const b = prependAdvanceNonce(legacyMsg, {
      nonceAccount: bs58.encode(NONCE), nonceValue: bs58.encode(NV), authority: bs58.encode(P),
    })
    expect(hex(b)).toBe(hex(a))
  })

  test('roundtrips through parseSolanaMessage with nonce as blockhash and zeroed signature', () => {
    const out = prependAdvanceNonce(wire(legacyMsg), params)
    expect(out[0]).toBe(1)
    expect(out.subarray(1, 65).every((x) => x === 0)).toBe(true)
    const m = msgOf(out)
    expect(hex(m.recentBlockhash)).toBe(hex(NV))
    expect(hex(serializeSolanaMessage(m))).toBe(hex(out.subarray(65)))
    expectIxPreserved(parseSolanaMessage(legacyMsg), m)
  })

  test('v0 with ALT: byte-exact and ALT indices shift', () => {
    const ALT = k(0x55)
    // keys [P, D, System]; ALT: writable [7] (expanded 3), readonly [9] (expanded 4)
    const v0 = cat([0x80, 1, 0, 1, 3], k(1), k(2), SYS, k(9), [1, 2, 4, 0, 1, 3, 4, 12], transferData,
      [1], ALT, [1, 7], [1, 9])
    const out = prependAdvanceNonce(wire(v0), params)
    const expected = cat(
      [1], new Uint8Array(64),
      [0x80, 1, 0, 2, 5], k(1), k(2), NONCE, SYS, SYSVAR, NV,
      [2],
      [3, 3, 2, 4, 0, 4, 4, 0, 0, 0],
      [3, 4, 0, 1, 5, 6, 12], transferData, // ALT keys 3,4 -> 5,6
      [1], ALT, [1, 7], [1, 9],
    )
    expect(hex(out)).toBe(hex(expected))
    expectIxPreserved(parseSolanaMessage(v0), msgOf(out))
  })

  test('dedup: nonce, sysvar and System already present are reused', () => {
    // keys [P, NONCE(w), SYS(ro), SYSVAR(ro)]
    const m = cat([1, 0, 2, 4], P, NONCE, SYS, SYSVAR, k(9), [1, 2, 2, 0, 1, 12], transferData)
    const out = prependAdvanceNonce(m, params)
    const parsed = msgOf(out)
    expect(parsed.staticAccounts.length).toBe(4)
    expect(parsed.header.numReadonlyUnsignedAccounts).toBe(2)
    expect(parsed.instructions[0]).toMatchObject({ programIdIndex: 2, accountIndices: [1, 3, 0] })
    expectIxPreserved(parseSolanaMessage(m), parsed)
  })

  test('property: instructions resolve to the same pubkeys across layouts', () => {
    const ALT1 = k(0x61), ALT2 = k(0x62)
    for (let wr = 0; wr <= 3; wr++) for (let ro = 0; ro <= 3; ro++) for (const v0 of [false, true]) {
      const keys = [k(1), ...Array.from({ length: wr }, (_, i) => k(0x10 + i)), ...Array.from({ length: ro }, (_, i) => k(0x20 + i))]
      const alts = v0 ? [[ALT1, [3, 4], [8]], [ALT2, [1], [2, 5]]] as const : []
      const total = keys.length + alts.reduce((n, a) => n + a[1].length + a[2].length, 0)
      const ixs = [0, 1].map((n) => [n + 2, [0, n, total - 1, keys.length, Math.max(0, keys.length - 1), total - 2 - n]] as const)
      const body = cat(
        v0 ? [0x80] : [], [1, 0, ro], [keys.length], ...keys, k(7),
        [ixs.length], ...ixs.map(([p, a]) => cat([Math.min(p, keys.length - 1), a.length], a.map((x) => Math.max(0, Math.min(x, total - 1))), [2, 9, 8])),
        ...(v0 ? [[alts.length], ...alts.map(([key, w, r]) => cat(key, [w.length], w, [r.length], r))] : []),
      )
      const before = parseSolanaMessage(body)
      expectIxPreserved(before, msgOf(prependAdvanceNonce(body, params)))
    }
  })
})

describe('prependAdvanceNonce (real Jupiter v0 swap)', () => {
  const message = Buffer.from(fixture.messageHex, 'hex')
  const payer = message.subarray(5, 37)
  const before = parseSolanaMessage(message)

  test('rewrites the real message and preserves every instruction', () => {
    const out = prependAdvanceNonce(wire(message), { ...params, authority: payer })
    const after = msgOf(out)
    expect(after.version).toBe('v0')
    expect(after.altEntries.length).toBe(before.altEntries.length)
    expect(hex(after.recentBlockhash)).toBe(hex(NV))
    expectIxPreserved(before, after)
  })
})

describe('prependAdvanceNonce (System loaded through a lookup table)', () => {
  const ALT = k(0x55), PROG = k(0x70)
  // SYNTHETIC: keys [P, D, PROG(ro)]; ALT writable [7] (expanded 3), readonly [9, 4]
  // (expanded 4, 5). The caller resolved readonly slot 0 (index 9) to the System program.
  const v0 = cat([0x80, 1, 0, 1, 3], k(1), k(2), PROG, k(9), [1, 2, 5, 0, 1, 3, 4, 5, 1, 7],
    [1], ALT, [1, 7], [2, 9, 4])

  test('byte-exact: the System slot is dropped and points at the static System key', () => {
    const out = prependAdvanceNonce(wire(v0), { ...params, altSystemReadonly: [[0, 0]] })
    const expected = cat(
      [1], new Uint8Array(64),
      [0x80, 1, 0, 3, 6], k(1), k(2), NONCE, PROG, SYSVAR, SYS, NV,
      [2],
      [5, 3, 2, 4, 0, 4, 4, 0, 0, 0], // AdvanceNonce: System is static key 5
      [3, 5, 0, 1, 6, 5, 7, 1, 7], // ALT w7 -> 6, System -> 5, ALT r4 -> 7
      [1], ALT, [1, 7], [1, 4],
    )
    expect(hex(out)).toBe(hex(expected))
  })

  test('an entry left with no slots is removed (the runtime rejects an empty one)', () => {
    const ALT2 = k(0x56)
    // keys [P, D, PROG(ro)]; ALT1 writable [7] (3); ALT2 readonly [0] (4) = System
    const m = cat([0x80, 1, 0, 1, 3], k(1), k(2), PROG, k(9), [1, 2, 3, 0, 3, 4, 0],
      [2], ALT, [1, 7], [0], ALT2, [0], [1, 0])
    const after = msgOf(prependAdvanceNonce(m, { ...params, altSystemReadonly: [[1, 0]] }))
    expect(after.altEntries.map((e) => hex(e.accountKey))).toEqual([hex(ALT)])
    expect(after.instructions[1].accountIndices.map((i) => hex(after.staticAccounts[i] ?? new Uint8Array()))).toEqual([hex(P), '', hex(SYS)])
    expect(after.instructions[1].accountIndices[1]).toBe(after.staticAccounts.length) // ALT1 w7 follows the static keys
  })

  test('a slot the message does not have is refused', () => {
    for (const slot of [[0, 2], [1, 0]] as const) {
      expect(() => prependAdvanceNonce(wire(v0), { ...params, altSystemReadonly: [slot] })).toThrow(/altSystemReadonly/)
    }
  })
})

describe('prependAdvanceNonce (rejections)', () => {
  const code = (fn: () => unknown) => {
    try { fn() } catch (e) {
      expect(e).toBeInstanceOf(SolanaNonceRewriteError)
      return (e as SolanaNonceRewriteError).code
    }
    return 'NO_THROW'
  }

  test('multi-signer', () => {
    const m = cat([2, 0, 1, 3], k(1), k(3), k(2), k(9), [0])
    expect(code(() => prependAdvanceNonce(m, params))).toBe('MULTI_SIGNER')
  })

  test('authority is not the signer', () => {
    expect(code(() => prependAdvanceNonce(legacyMsg, { ...params, authority: k(4) }))).toBe('AUTHORITY_MISMATCH')
  })

  test('nonce present as readonly', () => {
    const m = cat([1, 0, 1, 2], P, NONCE, k(9), [0])
    expect(code(() => prependAdvanceNonce(m, params))).toBe('NONCE_ACCOUNT_CONFLICT')
  })

  test('over 1232 bytes', () => {
    const big = cat([1, 0, 1, 3], k(1), k(2), SYS, k(9), [1, 2, 2, 0, 1], [0x80 | (1020 & 0x7f), 1020 >> 7], new Uint8Array(1020))
    expect(wire(big).length).toBeLessThanOrEqual(1232)
    expect(code(() => prependAdvanceNonce(big, params))).toBe('TOO_LARGE')
  })

  test('over 256 accounts', () => {
    const n = 254
    const keys = [k(1), ...Array.from({ length: n - 1 }, (_, i) => cat([0xc0, i], new Uint8Array(30)))]
    const m = cat([1, 0, 0], [0xfe, 1], ...keys, k(9), [0])
    expect(code(() => prependAdvanceNonce(m, params))).toBe('TOO_MANY_ACCOUNTS')
  })

  test('instruction 0 is already System AdvanceNonce', () => {
    const once = prependAdvanceNonce(wire(legacyMsg), params)
    expect(code(() => prependAdvanceNonce(once, params))).toBe('ALREADY_DURABLE')
    // A System Transfer first (tag 2) is not a nonce tx.
    expect(code(() => prependAdvanceNonce(wire(legacyMsg), params))).toBe('NO_THROW')
  })

  test('unparseable input', () => {
    expect(code(() => prependAdvanceNonce(new Uint8Array([1, 2]), params))).toBe('PARSE')
  })

  test('a SIMD-0385 v1 message keeps the provider tx (the serializer writes legacy/v0 only)', () => {
    expect(code(() => prependAdvanceNonce(Buffer.from(v1Vectors.transfer.messageHex, 'hex'), params))).toBe('UNSUPPORTED_VERSION')
  })
})
