import { describe, expect, test } from 'bun:test'
import bs58 from 'bs58'
import { MEMO_V2_PROGRAM } from './solana-firmware-review'
import { matchesNativeSolanaTransfer, NativeSolanaSends } from './solana-native-send'
import { serializeSolanaMessage, type ParsedSolanaMessage } from './solana-tx'

const key = (n: number) => new Uint8Array(32).fill(n)
const owner = bs58.encode(key(1))
const to = bs58.encode(key(2))
const amount = '1.000000001'
const params = { chainId: 'solana', to, amount }
const lifetime = { blockhash: bs58.encode(key(9)), lastValidBlockHeight: 101, minContextSlot: 3 }
const endpoint = 'https://rpc.test.invalid'
const session = { owner, endpoint, checkSession: () => {} }

function transfer(memo?: string, edit?: (msg: ParsedSolanaMessage) => void) {
  const data = Buffer.alloc(12)
  data.writeUInt32LE(2, 0)
  data.writeBigUInt64LE(1_000_000_001n, 4)
  const message: ParsedSolanaMessage = {
    version: 'legacy', recentBlockhash: key(7), altEntries: [],
    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
    staticAccounts: [key(1), key(2), key(0)],
    instructions: [{ programIdIndex: 2, accountIndices: [0, 1], data: Uint8Array.from(data) }],
  }
  if (memo) {
    message.header.numReadonlyUnsignedAccounts++
    message.staticAccounts.push(bs58.decode(MEMO_V2_PROGRAM))
    message.instructions.push({ programIdIndex: 3, accountIndices: [], data: Uint8Array.from(Buffer.from(memo)) })
  }
  edit?.(message)
  const wire = Buffer.concat([Uint8Array.of(1), new Uint8Array(64), serializeSolanaMessage(message)])
  return { rawTx: wire.toString('base64'), addressNList: [0x8000002c, 0x800001f5, 0x80000000, 0x80000000] }
}

describe('Desktop native Solana transfer eligibility', () => {
  test('one legacy/v0 System transfer, exact optional memo and exact MAX balance less fee', () => {
    const note = transfer('exact 🐟', msg => { msg.version = 'v0'; msg.instructions[1].accountIndices = [0] })
    expect(matchesNativeSolanaTransfer(transfer(), owner, to, amount, false)).toBe(true)
    expect(matchesNativeSolanaTransfer(note, owner, to, amount, false, 'exact 🐟')).toBe(true)
    expect(matchesNativeSolanaTransfer(note, owner, to, amount, false, 'exact 🐠')).toBe(false)
    expect(matchesNativeSolanaTransfer(note, owner, to, amount, false)).toBe(false)
    expect(matchesNativeSolanaTransfer(transfer(), owner, to, '1.000005001', true)).toBe(true)
    expect(matchesNativeSolanaTransfer(transfer(), owner, to, amount, true)).toBe(false)
    expect(matchesNativeSolanaTransfer(transfer(), owner, to, amount + '1', false)).toBe(false)
    expect(matchesNativeSolanaTransfer(transfer(), to, owner, amount, false)).toBe(false)
    expect(matchesNativeSolanaTransfer(transfer(), owner, bs58.encode(key(8)), amount, false)).toBe(false)
  })

  test('no additional instructions, keys, authority, nonce, signer, lookup, metadata or existing signature', () => {
    const malformed = [
      transfer(undefined, m => { m.instructions.push(m.instructions[0]) }),
      transfer(undefined, m => { m.staticAccounts.push(key(5)) }),
      transfer(undefined, m => { m.instructions[0].accountIndices = [1, 0] }),
      transfer(undefined, m => { m.instructions[0].data[0] = 4 }),
      transfer(undefined, m => { m.staticAccounts[2] = key(6) }),
      transfer(undefined, m => { m.header.numRequiredSignatures = 2 }),
      transfer(undefined, m => { m.header.numReadonlyUnsignedAccounts = 0 }),
      transfer(undefined, m => {
        m.version = 'v0'
        m.altEntries.push({ accountKey: key(3), writableIndices: [], readonlyIndices: [0] })
      }),
      { ...transfer(), allowBlindSigning: true },
      { ...transfer(), rawTx: 'bad' },
    ]
    const signed = Buffer.from(transfer().rawTx, 'base64')
    signed[64] = 1
    malformed.push({ ...transfer(), rawTx: signed.toString('base64') })
    for (const tx of malformed) expect(matchesNativeSolanaTransfer(tx, owner, to, amount, false)).toBe(false)
  })
})

describe('in-app Solana send review and broadcast', () => {
  test('SendForm preserves the review and signed transaction IDs through the JSON RPC boundary', () => {
    const script = new URL('../../__tests__/support/send-form-solana.tsx', import.meta.url).pathname
    const run = Bun.spawnSync([process.execPath, script, JSON.stringify({ owner, to, amount, tx: transfer() })], {
      cwd: new URL('../../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    })
    if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
    expect(run.stdout.toString()).toContain('Solana send checked')
  }, 35000)

  test('unrelated requests stay on the ordinary path and wrong builds fail closed', () => {
    const sends = new NativeSolanaSends()
    const tx = transfer()
    expect(sends.claim(tx)).toBeUndefined()
    for (const request of [{ ...params, caip: 'solana:chain/spl:mint' }, { ...params, isSwapDeposit: true }]) {
      expect(sends.issue(request, tx, session)).toBe(tx)
    }
    expect(() => sends.issue({ ...params, amount: '1' }, tx, session)).toThrow(/does not match/)
    expect(() => sends.issue({ ...params, amount: '0', isMax: true }, tx, session)).toThrow(/does not match/)
  })

  test('one use, bound to the original bytes, signer path, metadata and active session', () => {
    const sends = new NativeSolanaSends()
    for (const patch of [{ rawTx: transfer('extra').rawTx }, { addressNList: [1] }, { schema: {} }]) {
      const ticket = sends.issue(params, transfer(), session)
      expect(() => sends.claim({ ...ticket, ...patch })).toThrow(/changed or expired/)
      expect(() => sends.claim(ticket)).toThrow(/changed or expired/)
    }
    let active = true
    const ticket = sends.issue(params, transfer(), { ...session, checkSession: () => { if (!active) throw Error('stale') } })
    expect(() => sends.claim(transfer())).toThrow(/changed or expired/)
    active = false
    expect(() => sends.claim(ticket)).toThrow(/stale/)
    expect(() => sends.claim(ticket)).toThrow(/changed or expired/)
  })

  test('only the refreshed signed wire proceeds, with its backend lifetime and current session', async () => {
    const sends = new NativeSolanaSends()
    let active = true
    const ticket = sends.issue(params, transfer(), { ...session, checkSession: () => { if (!active) throw Error('stale') } })
    const review = sends.claim(ticket)!
    expect(review.unsignedTx).toEqual(transfer())
    const result = { signature: new Uint8Array(64), serializedTx: 'refreshed-wire', lifetime }
    const signedTx = sends.complete(review, result)
    expect(signedTx).not.toHaveProperty('lifetime')
    const request = { ...params, fromAddress: owner, signedTx }
    const verify = async (url: string, value: typeof lifetime) => {
      expect(url).toBe(endpoint)
      expect(value).toEqual(lifetime)
    }
    for (const patch of [
      { fromAddress: to }, { to: owner }, { chainId: 'other' },
      { signedTx: { ...signedTx, serializedTx: ticket.rawTx } }, { signedTx: result },
    ]) await expect(sends.beforeBroadcast({ ...request, ...patch }, verify)).rejects.toThrow(/changed or expired/)
    await expect(sends.beforeBroadcast(request, async () => { throw Error('bad hash') })).rejects.toThrow(/bad hash/)
    await expect(sends.beforeBroadcast(request, async () => { active = false })).rejects.toThrow(/stale/)
    active = true
    await sends.beforeBroadcast(request, verify)
    await expect(sends.beforeBroadcast(request, verify)).rejects.toThrow(/changed or expired/)
  })
})
