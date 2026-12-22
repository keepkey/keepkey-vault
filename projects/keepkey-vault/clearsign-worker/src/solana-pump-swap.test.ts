import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { utils } from 'ethers'
import bs58 from 'bs58'
import { buildAlphaCertificateBody, inspectAlphaCertificateBody, verifyAlphaRootSignature } from '../../src/bun/clearsign-alpha-ceremony'
import { verifyCertifiedSolanaLutAttestation } from '../../src/bun/solana-certified-lut'
import { findLocalCertifiedSolanaMatch } from '../../src/bun/solana-certified-match'
import {
  PUMP_SWAP_DEPLOYMENT_SLOT, PUMP_SWAP_PROGRAM_DATA, pumpSwapSellApprovalRequest, verifyPumpSwapSellApproval,
} from '../../src/bun/solana-pump-swap-approval'
import { CERTIFIED_SOLANA_CATALOG } from '../../src/bun/solana-certified-schema'
import { parseSolanaMessage } from '../../src/bun/solana-tx'
import { deriveAssociatedTokenAddress } from '../../src/bun/solana-x402'
import worker from './index'
import productionIssuer from './guarded-solana-issuer'
import { issueReviewedPumpSwapSellProof } from './solana-pump-swap'

const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest()
const key = (value: string) => Buffer.from(bs58.decode(value))
const SALE = CERTIFIED_SOLANA_CATALOG.pumpSwapV3Sell
const TOKEN = key('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const TOKEN_2022 = key('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const WSOL = key('So11111111111111111111111111111111111111112')
const trader = hash('synthetic trader')
const mint = hash('synthetic mint')
const keys = [
  trader, Buffer.from(deriveAssociatedTokenAddress(trader, mint, TOKEN_2022)),
  Buffer.from(deriveAssociatedTokenAddress(trader, WSOL, TOKEN)),
  mint, WSOL, TOKEN_2022, TOKEN, Buffer.alloc(32),
  key('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
  key('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'),
  key('pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ'),
  key(SALE.programId),
  ...Array.from({ length: 27 }, (_, i) => hash(`synthetic account ${i}`)),
]
const lookups = keys.slice(19)

test('the isolated production issuer stays closed until the existing root approves the route', async () => {
  const response = await productionIssuer.fetch(new Request('https://issuer.invalid/v1/solana/certify', {
    method: 'POST',
    body: '{}',
  }), { CLEARSIGN_PUMP_SWAP_SELL_REVIEW_SIGNATURE: '00'.repeat(64) + '1b' })
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ classification: 'UNAVAILABLE' })
})

function syntheticSale(options: { buy?: boolean; payout?: number } = {}) {
  const accounts = Array.from({ length: 35 }, (_, i) => i + 4)
  for (const [slot, index] of [
    [1, 0], [3, 3], [4, 4], [5, 1], [6, options.payout ?? 2],
    [11, 5], [12, 6], [13, 7], [14, 8], [16, 9], [23, 10], [24, 6],
  ]) accounts[slot] = index
  const data = Buffer.alloc(26)
  SALE.discriminator.copy(data)
  data.writeBigUInt64LE(250n, 8)
  data.writeBigUInt64LE(10_000n, 16)
  data[24] = Number(!!options.buy)
  return Buffer.concat([
    Buffer.from([0x80, 1, 0, 16, 19]), ...keys.slice(0, 19), hash('synthetic blockhash'),
    Buffer.from([2, 8, 6, 0, 2, 0, 4, 7, 6, 1, 1]),
    Buffer.from([11, accounts.length, ...accounts, data.length]), data,
    Buffer.from([1]), hash('synthetic lookup table'),
    Buffer.from([20, ...lookups.map((_, i) => i), 0]),
  ])
}

test('the guarded sale gets its own schema-bound proof only for the audited deployment and payout', async () => {
  const root = new utils.SigningKey(hash('synthetic proof root'))
  const delegate = new utils.SigningKey(hash('synthetic proof delegate'))
  const rootPublicKey = root.compressedPublicKey.slice(2)
  const delegatePublicKey = delegate.compressedPublicKey.slice(2)
  const approval = pumpSwapSellApprovalRequest(delegatePublicKey)
  const signature = utils.joinSignature(root.signDigest(approval.digest)).slice(2)
  expect(verifyPumpSwapSellApproval(rootPublicKey, delegatePublicKey, signature)).toBe(true)
  expect(verifyPumpSwapSellApproval(delegatePublicKey, delegatePublicKey, signature)).toBe(false)
  expect(verifyPumpSwapSellApproval(rootPublicKey, rootPublicKey, signature)).toBe(false)
  const { signedBodyHex, expectedMessageHashHex } = buildAlphaCertificateBody('PumpSwap test', 1818806400, 501, delegate.compressedPublicKey)
  const body = inspectAlphaCertificateBody(signedBodyHex, expectedMessageHashHex)
  const { certificateHex } = verifyAlphaRootSignature(body, utils.joinSignature(root.signDigest(`0x${body.signingDigest}`)), rootPublicKey)
  const signer = { certificate: certificateHex, delegateKey: delegate.privateKey, rootPublicKey }
  const rpc = { CLEARSIGN_SOLANA_RPC_ENDPOINT: 'https://test.invalid' }
  const bytes = syntheticSale()
  expect(findLocalCertifiedSolanaMatch(parseSolanaMessage(bytes), { maxLutAccounts: 20 })).toBeUndefined()
  expect(findLocalCertifiedSolanaMatch(parseSolanaMessage(bytes), { maxLutAccounts: 20, allowGuardedSchema: true })?.catalogKey).toBe('pumpSwapV3Sell')
  const declined = await worker.fetch(new Request('https://test.invalid/v1/solana/certify', {
    method: 'POST',
    body: JSON.stringify({
      catalogKey: 'pumpSwapV3Sell', guardedSchema: true, maxLutAccounts: 20,
      rawTx: Buffer.concat([Buffer.from([1]), Buffer.alloc(64), bytes]).toString('base64'),
    }),
  }), {})
  expect(declined.status).toBe(422)

  const program = Buffer.concat([Buffer.from([2, 0, 0, 0]), key(PUMP_SWAP_PROGRAM_DATA)])
  const data = Buffer.alloc(45)
  data.writeUInt32LE(3)
  data.writeBigUInt64LE(BigInt(PUMP_SWAP_DEPLOYMENT_SLOT), 4)
  data[12] = 1
  key('7gZufwwAo17y5kg8FMyJy2phgpvv9RSdzWtdXiWHjFr8').copy(data, 13)
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async (_url, init) => {
    calls++
    const { params } = JSON.parse(String(init?.body))
    expect(params).toEqual([
      [SALE.programId, PUMP_SWAP_PROGRAM_DATA],
      { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 45 }, minContextSlot: 472798782 },
    ])
    const value = [program, data].map((bytes, i) => ({
      owner: 'BPFLoaderUpgradeab1e11111111111111111111111',
      executable: i === 0,
      data: [bytes.toString('base64'), 'base64'],
    }))
    return Response.json({ result: { context: { slot: 472798800 }, value } })
  }) as typeof fetch
  try {
    const issue = (message: Buffer) => issueReviewedPumpSwapSellProof(rpc, message, lookups, signer)
    expect((await issue(syntheticSale({ buy: true }))).error).toMatch(/unreviewed/)
    expect((await issue(syntheticSale({ payout: 20 }))).error).toMatch(/unreviewed/)
    expect(calls).toBe(0)
    const proof = await issue(bytes)
    expect(proof.error).toBeUndefined()
    const signature = proof.lutProof!.lutSignature
    const schemaHash = hash(Buffer.from(proof.schema!.schemaPayload.slice(2), 'hex'))
    const verify = (schema?: Buffer) =>
      verifyCertifiedSolanaLutAttestation(certificateHex, hash(bytes), lookups, signature, rootPublicKey, 20, schema)
    expect(verify(schemaHash)).toBe(true)
    expect(verify()).toBe(false)
    expect(verify(hash('other schema'))).toBe(false)
    data.writeBigUInt64LE(BigInt(PUMP_SWAP_DEPLOYMENT_SLOT) + 1n, 4)
    expect((await issue(bytes)).error).toMatch(/deployment/)
  } finally {
    globalThis.fetch = original
  }
})

test('the separate issuer stops before provisioning or network access on the standard build', async () => {
  const { default: issuer } = await import('./guarded-solana-issuer')
  const { GUARDED_SOLANA_ISSUER } = await import('../../src/shared/flags')
  const response = await issuer.fetch(new Request('https://test.invalid/v1/solana/certify', {
    method: 'POST', body: '{}',
  }), {})
  expect(response.status).toBe(503)
  expect((await response.json() as any).error).toContain(GUARDED_SOLANA_ISSUER ? 'pending' : 'disabled')
})
