import { describe, it, expect } from 'bun:test'
import bs58 from 'bs58'
import {
  deriveNonceAddress, parseNonceAccount, getNonceStatus, buildNonceSetupTx, withNonceLock,
  NONCE_ACCOUNT_SPACE, SYSTEM_PROGRAM, NONCE_RENT_LAMPORTS_HINT, NONCE_RENT_LAMPORTS_MAX, holdNonceUntilUsed,
  tryAcquireNonceLock, getAmbiguousNonceTx, type NonceRpc,
} from './solana-nonce'
import { parseSolanaTx, parseSolanaMessage, solanaMessageSlice } from './solana-tx'

const OWNER = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T'
const OWNER2 = '11111111111111111111111111111112'
const OTHER = bs58.encode(Buffer.alloc(32, 7))
const BLOCKHASH = bs58.encode(Buffer.alloc(32, 9))

function nonceData(opts: { state?: number; authority?: string; nonce?: Uint8Array } = {}): string {
  const b = Buffer.alloc(NONCE_ACCOUNT_SPACE)
  b.writeUInt32LE(1, 0) // version: current
  b.writeUInt32LE(opts.state ?? 1, 4)
  Buffer.from(bs58.decode(opts.authority ?? OWNER)).copy(b, 8)
  Buffer.from(opts.nonce ?? Buffer.alloc(32, 5)).copy(b, 40)
  b.writeBigUInt64LE(5000n, 72)
  return b.toString('base64')
}

// SYNTHETIC: shaped like getAccountInfo(encoding=base64) results, not recorded from mainnet.
const acct = (data: string, owner = SYSTEM_PROGRAM) => ({ value: { data: [data, 'base64'], owner, lamports: 1447680 } })
const rpcOf = (byMethod: Record<string, any>): NonceRpc => async (m) => {
  const v = byMethod[m]
  if (v instanceof Error) throw v
  return v
}

describe('deriveNonceAddress', () => {
  // Known answers computed independently with @solana/web3.js 1.98.4:
  // PublicKey.createWithSeed(owner, 'keepkey-durable-nonce', SystemProgram.programId)
  it('matches web3.js createWithSeed', () => {
    expect(deriveNonceAddress(OWNER)).toBe('DmbuCC29r6SwMehYZPiMdZk4qZyWfay4XstotDynxaHF')
    expect(deriveNonceAddress(OWNER2)).toBe('6BXrcUNqDjfNCBiGhyBAGhzphcAVKLU6MApG8LBCFLf4')
  })
})

describe('parseNonceAccount', () => {
  it('reads the 80-byte layout', () => {
    const p = parseNonceAccount(Buffer.from(nonceData(), 'base64'))
    expect(p).toMatchObject({ version: 1, state: 1, authority: OWNER, lamportsPerSignature: 5000n })
    expect(p.nonceValue).toBe(bs58.encode(Buffer.alloc(32, 5)))
  })
  it('rejects wrong length', () => {
    expect(() => parseNonceAccount(Buffer.alloc(79))).toThrow()
  })
})

describe('getNonceStatus', () => {
  const addr = deriveNonceAddress(OWNER)
  it('ready', async () => {
    const r = await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: acct(nonceData()) }))
    expect(r).toEqual({ status: 'ready', address: addr, nonceValue: bs58.encode(Buffer.alloc(32, 5)), authority: OWNER })
  })
  it('missing when the account does not exist', async () => {
    expect(await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: { value: null } }))).toEqual({ status: 'missing', address: addr })
  })
  it('invalid: uninitialized, foreign authority, foreign owner program, bad size', async () => {
    for (const result of [
      acct(nonceData({ state: 0 })),
      acct(nonceData({ authority: OTHER })),
      acct(nonceData(), OTHER),
      acct(Buffer.alloc(10).toString('base64')),
    ]) {
      expect((await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: result }))).status).toBe('invalid')
    }
  })
  it('a lamport-only System account (griefing) is missing with a note, not invalid', async () => {
    const r = await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: { value: { data: ['', 'base64'], owner: SYSTEM_PROGRAM, lamports: 890880 } } }))
    expect(r).toMatchObject({ status: 'missing', address: addr })
    expect((r as any).note).toContain('890880')
  })
  it('an empty account owned by another program stays invalid', async () => {
    const r = await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: { value: { data: ['', 'base64'], owner: OTHER, lamports: 1 } } }))
    expect(r.status).toBe('invalid')
  })
  it('unavailable on RPC failure or malformed response, never ready', async () => {
    expect((await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: new Error('HTTP 503') }))).status).toBe('unavailable')
    expect((await getNonceStatus(OWNER, '', rpcOf({ getAccountInfo: {} }))).status).toBe('unavailable')
  })
  it('requests confirmed commitment', async () => {
    let params: any
    await getNonceStatus(OWNER, '', async (_m, p) => { params = p; return { value: null } })
    expect(params[1].commitment).toBe('confirmed')
  })
})

describe('buildNonceSetupTx', () => {
  const rpcFor = (balance: number): NonceRpc => rpcOf({
    getMinimumBalanceForRentExemption: 1447680,
    getBalance: { value: balance },
    getLatestBlockhash: { value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1 } },
  })

  it('builds CreateAccountWithSeed + InitializeNonceAccount', async () => {
    const r = await buildNonceSetupTx(OWNER, '', rpcFor(10_000_000))
    if (r.sufficient !== true) throw new Error('expected sufficient')
    expect(r.address).toBe(deriveNonceAddress(OWNER))
    const wire = Buffer.from(r.txBase64, 'base64')
    const tx = parseSolanaTx(wire)
    expect(tx.sigCount).toBe(1)
    const msg = parseSolanaMessage(solanaMessageSlice(wire, tx))
    expect(msg.version).toBe('legacy')
    expect(bs58.encode(msg.recentBlockhash)).toBe(BLOCKHASH)
    expect(msg.header).toEqual({ numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 3 })
    const keys = msg.staticAccounts.map((k) => bs58.encode(k))
    expect(keys[0]).toBe(OWNER)
    expect(keys[1]).toBe(r.address)
    expect(msg.instructions).toHaveLength(2)
    // Instruction data equals web3.js SystemProgram.createNonceAccount (1.98.4) with
    // lamports 1447680, seed 'keepkey-durable-nonce', authority = owner.
    expect(Buffer.from(msg.instructions[0].data).toString('hex')).toBe(
      '03000000321cfa5add185e8893a5fd88013ec4d7e122ded46354cadff50d956395e75b60' +
      '15000000000000006b6565706b65792d64757261626c652d6e6f6e6365' +
      '00171600000000005000000000000000' + '00'.repeat(32))
    expect(Buffer.from(msg.instructions[1].data).toString('hex')).toBe(
      '06000000321cfa5add185e8893a5fd88013ec4d7e122ded46354cadff50d956395e75b60')
    expect(msg.instructions.map((i) => keys[i.programIdIndex])).toEqual([SYSTEM_PROGRAM, SYSTEM_PROGRAM])
    expect(msg.instructions[0].accountIndices).toEqual([0, 1])
    expect(msg.instructions[1].accountIndices).toEqual([1, 3, 4])
  })

  it('refuses a zero or above-ceiling rent figure, accepts the live mainnet rent and the bounds', async () => {
    const rentRpc = (rent: number): NonceRpc => rpcOf({
      getMinimumBalanceForRentExemption: rent, getBalance: { value: 100_000_000_000 },
      getLatestBlockhash: { value: { blockhash: BLOCKHASH } },
    })
    for (const rent of [0, Number(NONCE_RENT_LAMPORTS_MAX) + 1, 50_000_000_000]) {
      const r = await buildNonceSetupTx(OWNER, '', rentRpc(rent))
      expect({ rent, sufficient: r.sufficient }).toEqual({ rent, sufficient: undefined })
      expect((r as any).unavailable).toMatch(/outside the expected range/)
    }
    // 535600 = mainnet getMinimumBalanceForRentExemption(80) on 12-10, after the
    // rent cut; 1447680 = the pre-cut figure. Both must still set up.
    for (const rent of [1, 535_600, Number(NONCE_RENT_LAMPORTS_HINT), 1_447_680, Number(NONCE_RENT_LAMPORTS_MAX)]) {
      expect((await buildNonceSetupTx(OWNER, '', rentRpc(rent))).sufficient).toBe(true)
    }
  })

  it('refuses when the live rent differs from the consented rent, accepts when equal', async () => {
    const r = await buildNonceSetupTx(OWNER, '', rpcFor(10_000_000), 1_447_681n)
    expect(r.sufficient).toBeUndefined()
    expect((r as any).unavailable).toMatch(/agreed to/)
    expect((await buildNonceSetupTx(OWNER, '', rpcFor(10_000_000), 1_447_680n)).sufficient).toBe(true)
  })

  it('reports insufficient balance with needed/have', async () => {
    expect(await buildNonceSetupTx(OWNER, '', rpcFor(1_000_000))).toEqual({ sufficient: false, needed: 1_452_680n, have: 1_000_000n })
  })

  it('unavailable on RPC failure', async () => {
    const r = await buildNonceSetupTx(OWNER, '', rpcOf({ getMinimumBalanceForRentExemption: new Error('boom') }))
    expect(r).toMatchObject({ sufficient: undefined })
    expect((r as any).unavailable).toContain('boom')
  })
})

describe('withNonceLock', () => {
  it('rejects a concurrent holder and releases afterwards, even on throw', async () => {
    let inner: any
    const first = await withNonceLock('A', async () => {
      inner = await withNonceLock('A', async () => 'never')
      return 1
    })
    expect(first).toEqual({ busy: false, value: 1 })
    expect(inner).toEqual({ busy: true })
    await expect(withNonceLock('A', async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(await withNonceLock('A', async () => 2)).toEqual({ busy: false, value: 2 })
  })
})

describe('holdNonceUntilUsed (injected clock and RPC)', () => {
  const ADDR = deriveNonceAddress(OWNER)
  const USED = bs58.encode(Buffer.alloc(32, 5))
  const setup = (nonceAt: (polls: number) => string | 'missing' | Error) => {
    let t = 0, polls = 0
    const rpc: NonceRpc = async () => {
      const v = nonceAt(polls)
      if (v instanceof Error) throw v
      if (v === 'missing') return { value: null }
      return acct(nonceData({ nonce: bs58.decode(v) }))
    }
    const sleep = async (ms: number) => { t += ms; polls++ }
    const release = () => { released++ }
    let released = 0
    return { rpc, sleep, now: () => t, release, released: () => released, polls: () => polls, clock: () => t }
  }

  it('holds while the nonce is unchanged, releases once it differs', async () => {
    const h = setup((n) => (n >= 3 ? bs58.encode(Buffer.alloc(32, 6)) : USED))
    expect(tryAcquireNonceLock(ADDR)).not.toBeNull()
    const out = await holdNonceUntilUsed({ address: ADDR, owner: OWNER, endpoint: '', usedNonceValue: USED, release: h.release }, h)
    expect(out).toBe('used')
    expect(h.polls()).toBe(3)
    expect(h.released()).toBe(1)
    expect(getAmbiguousNonceTx(ADDR)).toBeUndefined()
  })

  it('rpc failures do not release; the cap does, and records the ambiguity', async () => {
    const h = setup(() => new Error('rpc down'))
    const out = await holdNonceUntilUsed({ address: 'CAP', owner: OWNER, endpoint: '', usedNonceValue: USED, release: h.release }, h)
    expect(out).toBe('cap')
    expect(h.clock()).toBe(90_000)
    expect(h.released()).toBe(1)
    expect(getAmbiguousNonceTx('CAP')).toMatchObject({ usedNonceValue: USED })
  })

  it('an unchanged nonce at the cap records the ambiguity too; a vanished account releases early', async () => {
    const same = setup(() => USED)
    expect(await holdNonceUntilUsed({ address: 'SAME', owner: OWNER, endpoint: '', usedNonceValue: USED, release: same.release }, same)).toBe('cap')
    const gone = setup(() => 'missing')
    expect(await holdNonceUntilUsed({ address: 'GONE', owner: OWNER, endpoint: '', usedNonceValue: USED, release: gone.release }, gone)).toBe('used')
    expect(gone.polls()).toBe(1)
  })
})
