import { describe, test, expect } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { utils as ethersUtils } from 'ethers'

import {
  buildLutAttestationPreimage,
  signCertifiedSolanaLutAttestation,
  SOL_MAX_LUT_ACCOUNTS,
  verifyCertifiedSolanaLutAttestation,
} from './solana-certified-lut'
import { buildAlphaCertificateBody, inspectAlphaCertificateBody, verifyAlphaRootSignature } from './clearsign-alpha-ceremony'
import { EXTENDED_CERTIFIED_SOLANA_LUT_MAX } from './solana-certified-policy'
import production from '../../__tests__/fixtures/clearsign-production-catalog-batch1.json'

// The production Solana scope-501 certificate (2026-10-16 ceremony). Public
// data only — contains no private key material.
const SOLANA_CERT_HEX = production.certificates['501']

describe('buildLutAttestationPreimage', () => {
  test('matches firmware layout: 25-byte tag + 32-byte hash + LE32 count + accounts', () => {
    const hash = randomBytes(32)
    const accounts = [randomBytes(32), randomBytes(32)]
    const preimage = buildLutAttestationPreimage(hash, accounts)
    expect(preimage.length).toBe(25 + 32 + 4 + 64)
    expect(preimage.subarray(0, 25).toString('ascii')).toBe('KeepKeySolanaTxAccounts/1')
    expect(preimage.subarray(25, 57)).toEqual(hash)
    expect(preimage.readUInt32LE(57)).toBe(2)
    expect(preimage.subarray(61, 93)).toEqual(accounts[0])
    expect(preimage.subarray(93, 125)).toEqual(accounts[1])
  })

  test('rejects zero, over-cap, and malformed accounts', () => {
    const hash = randomBytes(32)
    expect(() => buildLutAttestationPreimage(hash, [])).toThrow()
    expect(() => buildLutAttestationPreimage(hash, Array.from({ length: SOL_MAX_LUT_ACCOUNTS + 1 }, () => randomBytes(32)))).toThrow()
    expect(() => buildLutAttestationPreimage(hash, [randomBytes(31)])).toThrow()
    expect(() => buildLutAttestationPreimage(randomBytes(31), [randomBytes(32)])).toThrow()
  })
})

describe('signCertifiedSolanaLutAttestation', () => {
  test('signs an extended lookup proof without changing its wire format or commitment', () => {
    const root = new ethersUtils.SigningKey(randomBytes(32))
    const delegate = new ethersUtils.SigningKey(randomBytes(32))
    const rootPublicKey = root.compressedPublicKey.slice(2)
    const { signedBodyHex, expectedMessageHashHex } =
      buildAlphaCertificateBody('Test lookup delegate', 1818806400, 501, delegate.compressedPublicKey)
    const body = inspectAlphaCertificateBody(signedBodyHex, expectedMessageHashHex)
    const rootSignature = ethersUtils.joinSignature(root.signDigest(`0x${body.signingDigest}`))
    const { certificateHex } = verifyAlphaRootSignature(body, rootSignature, rootPublicKey)
    const messageHash = randomBytes(32)
    const accounts = Array.from({ length: 20 }, () => randomBytes(32))
    const limit = EXTENDED_CERTIFIED_SOLANA_LUT_MAX
    expect(() => signCertifiedSolanaLutAttestation(certificateHex, delegate.privateKey, messageHash, accounts, rootPublicKey))
      .toThrow(/1-8/)
    const { lutSignature } = signCertifiedSolanaLutAttestation(
      certificateHex, delegate.privateKey, messageHash, accounts, rootPublicKey, limit,
    )
    expect(verifyCertifiedSolanaLutAttestation(certificateHex, messageHash, accounts, lutSignature, rootPublicKey, limit))
      .toBe(true)
    expect(verifyCertifiedSolanaLutAttestation(
      certificateHex, messageHash, [...accounts].reverse(), lutSignature, rootPublicKey, limit,
    )).toBe(false)
  })

  test('accepts the real Solana-scoped certificate but rejects a mismatched private key', () => {
    const wrongKey = randomBytes(32).toString('hex')
    expect(() => signCertifiedSolanaLutAttestation(SOLANA_CERT_HEX, wrongKey, randomBytes(32), [randomBytes(32)]))
      .toThrow(/does not match the certificate's delegate/)
  })
})
