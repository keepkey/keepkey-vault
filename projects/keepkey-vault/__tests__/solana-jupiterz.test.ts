import { describe, test, expect, spyOn, afterEach } from 'bun:test'
import { fixtures } from './fixtures/solana/jupiterz.json'
import { readJupiterZOrder, checkJupiterZRequest, checkOrderDeadline, verifySolanaSignature } from '../src/shared/solana-jupiterz'
import { jupiterZBuildMatched, awaitSolanaApproval } from '../src/bun/solana-rfq'
import { signSolanaWireTransaction } from '../src/bun/solana-signing'

const bytes = (i: number) => Buffer.from(fixtures[i].request.raw_tx, 'base64')
const expiresAt = Date.UTC(2030, 0, 1)
const path = fixtures[0].request.address_n
const originalNow = Date.now
afterEach(() => { Date.now = originalNow })

describe('JupiterZ native review eligibility', () => {
  for (const [i, f] of fixtures.entries()) {
    const sol = f.direction === 'SOL to USDC'
    test(f.direction + (f.makerSigned ? ' signed maker' : ' empty maker'), () => {
      Date.now = () => expiresAt - 1
      const b = bytes(i)
      const order = readJupiterZOrder(b)!
      expect(order).toMatchObject({
        pay: sol ? '0.5 SOL' : '70 USDC', receive: sol ? '70 USDC' : '0.5 SOL',
        maker: f.maker, taker: f.taker, makerSigned: f.makerSigned,
        messageSha256: f.messageSha256, expiresAt, feeLamports: '15000', priorityLamports: '5000',
      })
      checkJupiterZRequest(b, order, f.taker, path, f.makerSigned)
      if (!f.makerSigned) expect(() => checkJupiterZRequest(b, order, f.taker, path, true)).toThrow('Missing maker')
      expect(() => checkJupiterZRequest(b, order, f.maker, path, false)).toThrow('taker')
      expect(() => checkJupiterZRequest(b, order, f.taker, [...path.slice(0, 3), 0], false)).toThrow('taker')
      expect(() => checkJupiterZRequest(b, order, f.taker, [path[0], path[0], path[2]], false)).toThrow('taker')
      expect(() => checkOrderDeadline(order, expiresAt)).toThrow('expired')
      expect(() => checkOrderDeadline(order, Number.NaN)).toThrow('expired')
    })
  }

  for (const i of [0, 2]) {
    const f = fixtures[i]
    test(f.direction + ' rejects changes to every key, header, index, opcode, extension or lookup count', () => {
      const b = bytes(i)
      // v0 message begins at 129. Skip only the blockhash and the variable
      // price, limit, amounts and expiry. Check all 12 static keys bytewise.
      const hash = 129 + 5 + 12 * 32
      const price = hash + 32 + 5
      const limit = price + 8 + 4
      const pay = b.length - 30
      for (let j = 129; j < b.length; ++j) {
        if ((j >= hash && j < hash + 32) || (j >= price && j < price + 8) ||
            (j >= limit && j < limit + 4) || (j >= pay && j < pay + 24)) continue
        const changed = Buffer.from(b)
        changed[j] ^= 1
        expect(readJupiterZOrder(changed)).toBeUndefined()
      }
      const dup = Buffer.from(b)
      dup.copy(dup, 166, 134, 166)
      expect(readJupiterZOrder(dup)).toBeUndefined()
      expect(readJupiterZOrder(b.subarray(0, -1))).toBeUndefined()
      expect(readJupiterZOrder(Buffer.concat([b, Buffer.from([0])]))).toBeUndefined()
      for (const j of [price, pay, pay + 8, pay + 16]) {
        const changed = Buffer.from(b)
        changed.writeBigUInt64LE(0n, j)
        expect(readJupiterZOrder(changed)).toBeUndefined()
      }
      b.writeUInt32LE(1_400_001, limit)
      expect(readJupiterZOrder(b)).toBeUndefined()
      b.writeUInt32LE(1_400_000, limit)
      b.writeBigUInt64LE((1n << 64n) - 1n, price)
      expect(readJupiterZOrder(b)).toBeUndefined()
    })
    test(f.direction + ' uses exact integers and rounds priority up', () => {
      const b = bytes(i)
      b.writeBigUInt64LE(1n, 555)
      b.writeUInt32LE(1, 567)
      b.writeBigUInt64LE((1n << 64n) - 1n, b.length - 30)
      b.writeBigUInt64LE(1n, b.length - 22)
      expect(readJupiterZOrder(b)).toMatchObject({
        feeLamports: '10001', priorityLamports: '1',
        pay: i === 0 ? '18446744073.709551615 SOL' : '18446744073709.551615 USDC',
        receive: i === 0 ? '0.000001 USDC' : '0.000000001 SOL',
      })
    })
    test(f.direction + ' requires a fresh maker signature over any changed amount or blockhash', () => {
      Date.now = () => expiresAt - 1
      for (const offset of [518, bytes(i).length - 30, bytes(i).length - 22]) {
        const b = bytes(i + 1)
        b[offset] ^= 1
        const order = readJupiterZOrder(b)!
        expect(order.messageSha256).not.toBe(f.messageSha256)
        expect(() => checkJupiterZRequest(b, order, f.taker, path, false)).toThrow('Invalid maker')
      }
    })
  }

  test('rejects trivial keys even for an identity signature', () => {
    const key = new Uint8Array(32)
    const sig = new Uint8Array(64)
    sig[0] = key[0] = 1
    expect(verifySolanaSignature(sig, bytes(1).subarray(129), key)).toBe(false)
  })

  test('never sends a website order to the device with extra signing metadata', async () => {
    Date.now = () => expiresAt - 1
    for (const extra of ['schema', 'certificate', 'lutProof', 'x402', 'tokenInfo', 'tokenRecipientOwners', 'swapMetadata', 'lutAccounts']) {
      let calls = 0
      await expect(signSolanaWireTransaction(
        { rawTx: fixtures[1].request.raw_tx, addressNList: path, [extra]: [{}] },
        async () => { ++calls }, async () => { ++calls; return fixtures[1].taker },
      )).rejects.toThrow('without extra signing metadata')
      expect(calls).toBe(0)
    }
  })

  test('recognizes only matching Full build revision and hash pairs', () => {
    for (const [revision, hash] of [
      ['dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e', '2dd21faa0089f84fdd01890729b0901af995751e33d3f7d735b0edafab2c86d9'],
      ['0ea746ac7dc06101bec8f7b401df13f42d2b6253', '25ea36ef4b8617fbd26bcacd3d2a0b5004f261a98dc8df3bcdc08dc7f22ff28c'],
      ['d36397cf4797245c3b56f02065f4f8c71a966b22', '3a868282d0ebe09c673e0bb1ac68e5f2a7eecbd9ce60f20a0eec685b71f202c9'],
    ]) {
      const f = { revision: Buffer.from(revision), firmwareHash: Buffer.from(hash, 'hex') }
      expect(jupiterZBuildMatched(f)).toBe(true)
      expect(jupiterZBuildMatched({ revision: f.revision.toString('base64'), firmwareHash: f.firmwareHash.toString('base64') })).toBe(true)
      expect(jupiterZBuildMatched({ ...f, revision: '0'.repeat(40) })).toBe(false)
      expect(jupiterZBuildMatched({ ...f, firmwareHash: '0'.repeat(64) })).toBe(false)
    }
    expect(jupiterZBuildMatched({ majorVersion: 7, minorVersion: 17, patchVersion: 0, capabilitiesList: [33, 36] })).toBe(false)
    expect(jupiterZBuildMatched(null)).toBe(false)
  })

  test('aborts the pending host decision at expiry and refuses even a late yes', async () => {
    const order = { ...readJupiterZOrder(bytes(0))!, expiresAt: Date.now() + 40 }
    const result = awaitSolanaApproval(order, new AbortController().signal, signal => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(true), { once: true })
    }))
    await expect(result).rejects.toMatchObject({ status: 409, details: { code: 'SOLANA_ORDER_EXPIRED' } })
  })

  test('aborting one review does not cancel a second order', async () => {
    const one = new AbortController()
    const other = new AbortController()
    const order = readJupiterZOrder(bytes(2))!
    const cleanup = spyOn(one.signal, 'removeEventListener')
    const result = awaitSolanaApproval(order, one.signal, signal => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(true), { once: true })
      one.abort()
    }))
    await expect(result).rejects.toMatchObject({ status: 499 })
    expect(cleanup).toHaveBeenCalledTimes(1)
    cleanup.mockRestore()
    await expect(awaitSolanaApproval(order, other.signal, async signal => !signal.aborted)).resolves.toBe(true)
  })
})
