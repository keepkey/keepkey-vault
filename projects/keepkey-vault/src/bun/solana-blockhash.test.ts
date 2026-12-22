import { describe, expect, test } from 'bun:test'
import { parseSolanaMessage, parseSolanaTx, prependAdvanceNonce, replaceSolanaBlockhash, solanaMessageSlice } from './solana-tx'

const key = (n: number) => new Uint8Array(32).fill(n)
/** Legacy tx: `signers` required signatures, one transfer-like instruction. */
function legacyTx(signers: number, blockhash: Uint8Array): Uint8Array {
  const accounts = [key(1), key(2), key(3)]
  const message = [signers, 0, 1, accounts.length, ...accounts.flatMap(a => [...a]), ...blockhash, 1, 2, 2, 0, 1, 4, 1, 2, 3, 4]
  return Uint8Array.from([signers, ...new Uint8Array(signers * 64), ...message])
}

describe('replaceSolanaBlockhash', () => {
  test('a single-signer message gets the new blockhash and nothing else changes', () => {
    const tx = legacyTx(1, key(9)), fresh = key(7)
    const out = replaceSolanaBlockhash(tx, fresh)!
    const before = parseSolanaMessage(solanaMessageSlice(tx, parseSolanaTx(tx)))
    const after = parseSolanaMessage(solanaMessageSlice(out, parseSolanaTx(out)))
    expect([...after.recentBlockhash]).toEqual([...fresh])
    expect(after.instructions).toEqual(before.instructions)
    expect(after.staticAccounts).toEqual(before.staticAccounts)
    expect(out.length).toBe(tx.length)
    expect([...tx.subarray(0, 100)]).toEqual([...legacyTx(1, key(9)).subarray(0, 100)]) // input not mutated
  })
  test('a co-signed message is refused, a bad hash or garbage returns null', () => {
    expect(replaceSolanaBlockhash(legacyTx(2, key(9)), key(7))).toBeNull()
    expect(replaceSolanaBlockhash(legacyTx(1, key(9)), new Uint8Array(31))).toBeNull()
    expect(replaceSolanaBlockhash(Uint8Array.from([1, 2, 3]), key(7))).toBeNull()
  })
  test('a durable-nonce message is refused: its blockhash is the nonce value', () => {
    const nonce = key(9)
    const durable = prependAdvanceNonce(legacyTx(1, key(8)), { nonceAccount: key(5), nonceValue: nonce, authority: key(1) })
    expect(replaceSolanaBlockhash(durable, key(7))).toBeNull()
    // CONTROL: the same instructions without AdvanceNonce first are refreshed.
    expect(replaceSolanaBlockhash(legacyTx(1, key(8)), key(7))).not.toBeNull()
  })
})

describe('solanaTransferTokenProgram', () => {
  test('reads the token program a built transfer calls', async () => {
    const { solanaTransferTokenProgram } = await import('./txbuilder/solana')
    // The real transfer that failed with "incorrect program id": the gateway built it for the classic program.
    const tx = 'AclwYhzN1pEUC+syuZqvFhA17aXxOc9MuEHwPdj0MHkOfiZSYCuNEynmUVsTitCpGq7XXN2BRKBdhPSW/3bhgQsBAAQG7Dl5pNxrQBvQRRcaGJ8mhW+rnqt1VgIU+XKy7cFkMA/S+OqFo/zgjDYlIY0WJFSN8Lgq7HqF1cbZIdZMG43hVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAjJclj04kifG7PRApFI4NgwtaE5na/xCEBI572Nvp+FnQg1hXxWHEO6EGR4ockfVz36CjbAbNyURDWM30hCVuvQbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpNC1H/6RqPV4ZVu75uipCXhVzGauEdZTchV4QkFS80bICAwYAAQAEAgUBAQUEAQQBAAoMQEtMAAAAAAAG'
    expect(solanaTransferTokenProgram(tx)).toBe('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
    expect(solanaTransferTokenProgram(Buffer.from(legacyTx(1, key(9))).toString('base64'))).toBeUndefined()
  })
})
