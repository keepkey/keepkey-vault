import { describe, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import bs58 from 'bs58'
import vectors from './fixtures/solana/v1-mainnet.json'
import blackjack from './fixtures/solana/soltoshidice-blackjack-join.json'
import relayDeposit from './fixtures/solana/relay-deposit-native-no-alt.json'
import { response as envelope } from './fixtures/solana/soltoshidice-join-certified-envelope.json'
import { parseSolanaTx, parseSolanaMessage, solanaMessageSlice } from '../src/bun/solana-tx'
import { signSolanaWireTransaction, validateSolanaV1SigningRequest } from '../src/bun/solana-signing'
import { resolveCanonicalLutAccounts } from '../src/bun/solana-lut-resolver'
import { createRpcAltFetcher, DEFAULT_SOLANA_RPC_ENDPOINT } from '../src/bun/solana-alt'
import { buildSolanaDecodedInfo } from '../src/bun/solana-clearsign'
import { signTx } from '../src/bun/txbuilder'
import { solanaTransferFeeLamports } from '../src/bun/txbuilder/solana'
import { CHAINS } from '../src/shared/chains'
import { buildSolanaMessageDecodedInfo } from '../src/bun/solana-message-preview'
import { applySolanaSigningGates, requiresSolanaBlindSigningConsent, solanaFirmwareRequiresAdvancedMode, solanaSigningVerdict } from '../src/bun/solana-consent'
import { certifiedSolanaProofApplies, prepareExternalSolanaProof } from '../src/bun/solana-certified-registry'
import { certifiedSolanaSchemaApplies, findLocalCertifiedSolanaMatch } from '../src/bun/solana-certified-match'
import { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } from '../src/bun/solana-certified-schema'
import { ATA_PROGRAM, STAKE_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from '../src/bun/solana-firmware-review'
import { editSolanaTx, parseSolanaWireMessage } from '../scripts/fixtures/solana-message'
import { normalizeSolanaSimulation } from '../src/bun/solana-effects'
import { solanaShownNatively } from '../src/bun/clearsign-native'
import { observeRestSolanaSigningPreview, summarizeClearSignObservations } from '../src/bun/clearsign-observation'
import { insertClearSignObservation } from '../src/bun/db'
import { buildClearSignReport } from '../src/shared/clearsign-report'
import { SOLANA_MAINNET_CAIP2 } from '../src/bun/solana-x402'
import { SolanaSignRequest } from '../src/bun/schemas'
import { assessSigningRisk } from '../src/shared/clearsign-risk'
import type { SigningRequestInfo } from '../src/shared/types'

// Unmodified messages from solana-replay-20261203/sample.txt. The capture
// removed the signature tail. Each fixture retains its source and shortsig.
const sample = (name: keyof typeof vectors) => Buffer.from(vectors[name].messageHex, 'hex')
const solanaPath = [0x8000002c, 0x800001f5, 0x80000000, 0x80000000]
const wire = (message: Buffer) => Buffer.concat([message, Buffer.alloc(message[1] * 64)])
const decode = (message: Buffer) => buildSolanaDecodedInfo(
  wire(message).toString('base64'), createRpcAltFetcher(DEFAULT_SOLANA_RPC_ENDPOINT),
)

describe('SIMD-0385 mainnet messages', () => {
  for (const name of Object.keys(vectors) as Array<keyof typeof vectors>) {
    test(name, () => {
      const bytes = sample(name), full = wire(bytes)
      const tx = parseSolanaTx(full)
      expect(tx).toMatchObject({ sigStart: bytes.length, messageStart: 0, sigCount: bytes[1], isVersioned: true })
      expect(solanaMessageSlice(full, tx)).toEqual(bytes)
      const message = parseSolanaMessage(bytes)
      expect(message.version).toBe('v1')
      expect(message.recentBlockhash).toEqual(bytes.subarray(8, 40))
      expect(message.staticAccounts[0]).toEqual(bytes.subarray(42, 74))
      expect(message.altEntries).toEqual([])
      expect(message.instructions.length).toBe(bytes[40])
    })
  }

  test('System transfer, fee and limits come from the signed bytes', async () => {
    const bytes = sample('transfer')
    expect(parseSolanaMessage(bytes).config).toMatchObject({
      mask: 12, priorityFeeLamports: 0n, computeUnitLimit: 150, loadedAccountsDataSizeLimit: 32768, heapSize: 32768,
    })
    const decoded = await decode(bytes)
    expect(decoded.config).toMatchObject({ priorityFeeLamports: '0', computeUnitLimit: 150 })
    expect(decoded.maxNetworkFeeLamports).toBe('5000')
    expect(decoded.instructions[0]).toMatchObject({ instructionName: 'transfer', args: [{ value: '1000' }] })
    const withPriorityFee = sample('unknown')
    expect((await decode(withPriorityFee)).maxNetworkFeeLamports).toBe('5101')
    expect(solanaTransferFeeLamports(wire(withPriorityFee).toString('base64'))).toBe(5101n)
    expect(solanaTransferFeeLamports(wire(sample('twoSigner')).toString('base64'))).toBe(
      10000n + parseSolanaMessage(sample('twoSigner')).config!.priorityFeeLamports,
    )
  })

  test('preview distinguishes the message from the transaction that contains it', () => {
    const bytes = sample('twoSigner')
    const preview = (data: Buffer) => buildSolanaMessageDecodedInfo(data.toString('hex'), { encoding: 'hex' })
    expect(preview(bytes).classification).toBe('solana-transaction-message')
    expect(preview(wire(bytes)).classification).toBe('solana-transaction')
  })

  test('reads a full u64, explicit heap size, and words for higher mask bits in order', () => {
    const bytes = sample('empty')
    bytes.writeUInt32LE(0x8000001f, 4)
    bytes.writeBigUInt64LE(0xffffffffffffffffn, 74)
    const words = Buffer.alloc(8)
    words.writeUInt32LE(65536)
    words.writeUInt32LE(1001, 4)
    expect(parseSolanaMessage(Buffer.concat([bytes, words])).config).toMatchObject({
      priorityFeeLamports: 0xffffffffffffffffn, heapSize: 65536, additionalValues: { 31: 1001 },
    })
  })
})

describe('invalid v1 transactions', () => {
  for (const [name, offset, value, error] of [
    ['zero signatures', 1, 0, /signature count/],
    ['13 signatures', 1, 13, /signature count/],
    ['readonly payer', 2, 1, /readonly signer/],
    ['too many readonly unsigned', 3, 3, /address count/],
    ['low fee bit only', 4, 1, /both fee bits/],
    ['high fee bit only', 4, 2, /both fee bits/],
    ['65 instructions', 40, 65, /instruction count/],
    ['65 addresses', 41, 65, /address count/],
    ['program index', 146, 3, /index out of range/],
    ['account index', 150, 3, /index out of range/],
  ] as const) {
    test(name, () => {
      const tx = wire(sample('transfer'))
      tx[offset] = value
      expect(() => parseSolanaTx(tx)).toThrow(error)
    })
  }

  test('explicit heap sizes must fit the protocol range and alignment', () => {
    for (const heapSize of [31744, 32769, 263168]) {
      const bytes = sample('empty')
      bytes.writeUInt32LE(31, 4)
      const heap = Buffer.alloc(4)
      heap.writeUInt32LE(heapSize)
      expect(() => parseSolanaTx(wire(Buffer.concat([bytes, heap])))).toThrow(/heap size/)
    }
  })

  test('duplicate addresses', () => {
    const tx = wire(sample('transfer'))
    tx.copy(tx, 74, 42, 74)
    expect(() => parseSolanaTx(tx)).toThrow(/Duplicate/)
  })

  test('every truncated prefix of a transfer is rejected', () => {
    const tx = wire(sample('transfer'))
    for (let n = 1; n < tx.length; n++) expect(() => parseSolanaTx(tx.subarray(0, n))).toThrow(/Truncated/)
  })

  test('trailing bytes and oversized network packets', () => {
    const tx = wire(sample('transfer'))
    expect(() => parseSolanaTx(Buffer.concat([tx, Buffer.alloc(1)]))).toThrow(/Trailing/)
    expect(() => parseSolanaTx(Buffer.concat([tx, Buffer.alloc(4097 - tx.length)]))).toThrow(/4096/)
  })

  test('a signature-count prefix cannot wrap a v1 message', () => {
    const bytes = sample('transfer')
    expect(() => parseSolanaTx(Buffer.concat([Buffer.from([1]), Buffer.alloc(64), bytes]))).toThrow(/must follow/)
  })
})

function signer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const address = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')
  return {
    publicKey, address,
    signMessage: (bytes: Buffer) => sign(null, bytes, privateKey),
    signRequest: async ({ rawTx }: { rawTx: string }) => ({ signature: sign(null, Buffer.from(rawTx, 'base64'), privateKey) }),
    addressForTestKey: async () => bs58.encode(address),
  }
}

test('a second signer signs the exact v1 message and preserves the existing first signature', async () => {
  const bytes = sample('twoSigner'), payer = signer(), cosigner = signer()
  payer.address.copy(bytes, 42)
  cosigner.address.copy(bytes, 74)
  const full = wire(bytes), firstSignature = payer.signMessage(bytes)
  firstSignature.copy(full, bytes.length)
  const result = await signSolanaWireTransaction(
    { rawTx: full, addressNList: solanaPath },
    cosigner.signRequest, cosigner.addressForTestKey,
  )
  const signed = Buffer.from(result.serializedTx, 'base64')
  expect(signed.subarray(0, bytes.length + 64)).toEqual(full.subarray(0, bytes.length + 64))
  expect(signed.length).toBe(full.length)
  expect(signed.subarray(bytes.length + 64)).toEqual(result.signature)
  expect(verify(null, bytes, payer.publicKey, signed.subarray(bytes.length, bytes.length + 64))).toBe(true)
  expect(verify(null, bytes, cosigner.publicKey, signed.subarray(bytes.length + 64))).toBe(true)
})

test('2048-byte device limit applies to the message independently of the tail', async () => {
  const key = signer()
  function sizedRequest(length: number) {
    const bytes = sample('unknown')
    key.address.copy(bytes, 42)
    // This capture has one 32-byte instruction payload. Extend its data.
    const header = 42 + 3 * 32 + 16
    bytes.writeUInt16LE(32 + length - bytes.length, header + 2)
    const full = wire(Buffer.concat([bytes, Buffer.alloc(length - bytes.length)]))
    return { rawTx: full, addressNList: solanaPath }
  }
  const atLimit = await signSolanaWireTransaction(sizedRequest(2048), key.signRequest, key.addressForTestKey)
  expect(atLimit.signature).toHaveLength(64)
  const tooLarge = /too large for the KeepKey.*2049.*2048/
  const oversized = sizedRequest(2049)
  await expect(signSolanaWireTransaction(oversized, key.signRequest, key.addressForTestKey)).rejects.toThrow(tooLarge)
  // The dispatcher can report the exact size even with no wallet connected.
  await expect(signTx(undefined, CHAINS.find(chain => chain.id === 'solana')!, oversized)).rejects.toThrow(tooLarge)
})

test('decode and approval predict review at 2048 bytes and refuse at 2049 bytes', async () => {
  const transfer = sample('transfer')
  const memoProgramIndex = transfer[41]
  const memoProgram = bs58.decode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
  const configStart = 42 + memoProgramIndex * 32
  const instructionStart = 146 // After the fixture's 16-byte v1 config.
  const memoHeaderStart = instructionStart + memoProgram.length + 4
  transfer[3]++ // Readonly unsigned accounts.
  transfer[40]++ // Instructions.
  transfer[41]++ // Static accounts.
  const prefix = Buffer.concat([
    transfer.subarray(0, configStart), memoProgram,
    transfer.subarray(configStart, instructionStart + 4),
    Buffer.from([memoProgramIndex, 0, 0, 0]), transfer.subarray(instructionStart + 4),
  ])
  const owner = bs58.encode(transfer.subarray(42, 74))
  const firmwareVersion = '7.17.0'
  const fallback = { source: 'none', authenticated: false } as const
  for (const messageLength of [2048, 2049]) {
    const memoLength = messageLength - prefix.length
    const bytes = Buffer.concat([prefix, Buffer.alloc(memoLength, 'm')])
    bytes.writeUInt16LE(memoLength, memoHeaderStart + 2)
    const raw = wire(bytes).toString('base64')
    const solanaDecoded = await decode(bytes)
    const decodedRequest: SigningRequestInfo = { id: 'size', method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana', solanaDecoded }
    const info = { ...decodedRequest }
    applySolanaSigningGates(info, raw, firmwareVersion)
    const risk = assessSigningRisk(info)!
    const simulation = normalizeSolanaSimulation(raw, owner, DEFAULT_SOLANA_RPC_ENDPOINT, undefined, { err: 'BlockhashNotFound' })
    const oversized = messageLength === 2049
    expect(info.firmwareCannotSign).toBe(oversized ? true : undefined)
    expect(requiresSolanaBlindSigningConsent(solanaDecoded, false, firmwareVersion, raw)).toBe(oversized)
    expect(info.requiresAdvancedMode).toBe(false)
    expect(risk.tier).toBe(oversized ? 'yellow' : 'green')
    expect(solanaSigningVerdict(info, simulation, false, fallback).requestedLevel).toBe(oversized ? 'P1' : 'P4')
    if (oversized) {
      const reason = /too large for the KeepKey.*2049.*2048/
      expect(solanaDecoded.deviceMessageSizeError).toMatch(reason)
      expect(risk.headline).toMatch(/cannot sign/)
      expect(risk.reasons.some(item => reason.test(item.text))).toBe(true)
      expect(solanaSigningVerdict(info, simulation, true, fallback).descriptor).toEqual(fallback)
      expect(solanaFirmwareRequiresAdvancedMode(raw, firmwareVersion, { schema: { signerKeyId: 1 } })).toBe(false)
      applySolanaSigningGates(decodedRequest, raw, undefined)
      expect(decodedRequest.firmwareCannotSign).toBe(true)
    }
  }
})

test('pre-approval validation refuses a REST v1 transaction with x402 metadata', () => {
  const bytes = sample('transfer')
  const tx = wire(bytes)
  const body = SolanaSignRequest.parse({
    raw_tx: tx.toString('base64'),
    x402: {
      scheme: 'exact', network: SOLANA_MAINNET_CAIP2, amount: '2000',
      asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      payTo: bs58.encode(bytes.subarray(74, 106)), maxTimeoutSeconds: 60,
      extra: { feePayer: bs58.encode(bytes.subarray(42, 74)) },
    },
  })
  expect(() => validateSolanaV1SigningRequest(Buffer.from(body.raw_tx, 'base64'), '7.17.0', body))
    .toThrow(/x402.*require a v0 transaction without lookup tables/)
})

test('blind consent and AdvancedMode follow the connected firmware', async () => {
  for (const name of ['transfer', 'unknown', 'empty'] as const) {
    const bytes = sample(name)
    const solanaDecoded = await decode(bytes)
    for (const version of ['7.16.0', '7.17.0']) {
      const info: SigningRequestInfo = { id: name, method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana', solanaDecoded }
      applySolanaSigningGates(info, wire(bytes).toString('base64'), version)
      const opaque = name !== 'transfer' || version === '7.16.0'
      expect(info.requiresBlindSigningConsent).toBe(opaque)
      expect(info.requiresAdvancedMode).toBe(opaque)
      expect(info.firmwareCannotSign).toBeUndefined()
    }
  }
})

test('ComputeBudget is a no-op even for a recognized price instruction', async () => {
  const captured = parseSolanaMessage(sample('budget'))
  const bytes = sample('transfer')
  const budget = captured.instructions[2]
  Buffer.from(captured.staticAccounts[budget.programIdIndex]).copy(bytes, 42 + 2 * 32)
  const header = 146
  bytes[header + 1] = 0
  bytes.writeUInt16LE(budget.data.length, header + 2)
  const message = Buffer.concat([bytes.subarray(0, header + 4), budget.data])
  const decoded = await decode(message)
  expect(decoded.instructions[0]).toMatchObject({ status: 'known', instructionName: 'No-op' })
  expect(decoded.instructions[0].note).toBeUndefined()
  expect(requiresSolanaBlindSigningConsent(decoded, false, '7.17.0', wire(message).toString('base64'))).toBe(true)
  expect(decoded.maxNetworkFeeLamports).toBe('5000')
  expect(solanaFirmwareRequiresAdvancedMode(wire(message).toString('base64'), '7.17.0')).toBe(true)
})

test('v1 refuses lookup proofs and has no keys to resolve via RPC', async () => {
  const bytes = sample('transfer')
  expect(() => validateSolanaV1SigningRequest(wire(bytes), '7.17.0', { lutProof: {} })).toThrow(/cannot carry a lookup proof/)
  await expect(resolveCanonicalLutAccounts(parseSolanaMessage(bytes), createRpcAltFetcher(DEFAULT_SOLANA_RPC_ENDPOINT)))
    .rejects.toThrow(/no address table lookups/)
})

test('a reusable certified schema matches the same instructions in v1, with no lookup proof', async () => {
  const original = Buffer.from(blackjack.rawTxBase64, 'base64')
  const m = parseSolanaMessage(solanaMessageSlice(original, parseSolanaTx(original)))
  expect(m.altEntries).toEqual([])
  const toV1 = (instructions: typeof m.instructions) => {
    const headers = instructions.map(ix => {
      const header = Buffer.from([ix.programIdIndex, ix.accountIndices.length, 0, 0])
      header.writeUInt16LE(ix.data.length, 2)
      return header
    })
    return Buffer.concat([
      Buffer.from([0x81, m.header.numRequiredSignatures, m.header.numReadonlySignedAccounts, m.header.numReadonlyUnsignedAccounts]),
      Buffer.alloc(4), m.recentBlockhash, Buffer.from([instructions.length, m.staticAccounts.length]), ...m.staticAccounts,
      ...headers, ...instructions.flatMap(ix => [Buffer.from(ix.accountIndices), ix.data]),
    ])
  }
  const bytes = toV1(m.instructions.filter(ix =>
    bs58.encode(m.staticAccounts[ix.programIdIndex]) !== 'ComputeBudget111111111111111111111111111111'))
  const key = signer()
  key.address.copy(bytes, 42)
  const raw = wire(bytes).toString('base64')
  const proof = { ...envelope, schema: { ...envelope.schema, payload: envelope.schema.payload.slice(2) } }
  const rc15 = { firmwareVersion: '7.17.0' }
  expect(certifiedSolanaProofApplies(raw, envelope.catalogKey, proof, rc15)).toBe(true)
  expect(certifiedSolanaProofApplies(wire(toV1(m.instructions)).toString('base64'), envelope.catalogKey, proof, rc15)).toBe(false)
  expect(await prepareExternalSolanaProof({ raw_tx: raw }, '7.16.0')).toBeUndefined()
  expect(solanaFirmwareRequiresAdvancedMode(raw, '7.16.0', proof)).toBe(true)
  expect(solanaFirmwareRequiresAdvancedMode(raw, '7.17.0', proof)).toBe(false)
  const request = { rawTx: raw, addressNList: solanaPath, schema: proof.schema, certificate: proof.certificate }
  await expect(signSolanaWireTransaction(request, key.signRequest, key.addressForTestKey, 'test', () => '7.16.0'))
    .rejects.toThrow(/schema requires KeepKey firmware 7.17.0/)
  const signed = await signSolanaWireTransaction(request, async (params) => {
    expect(params.schema).toEqual(proof.schema)
    expect(params.certificate).toBe(proof.certificate)
    expect(params.lutProof).toBeUndefined()
    expect(params.lutAccounts).toBeUndefined()
    return key.signRequest(params)
  }, key.addressForTestKey, 'test', () => '7.17.0')
  expect(verify(null, bytes, key.publicKey, signed.signature)).toBe(true)
})

test('an unknown v1 config word makes a native transfer opaque', () => {
  const bytes = sample('transfer')
  bytes[4] |= 0x20
  const directory = 146
  const message = Buffer.concat([bytes.subarray(0, directory), Buffer.alloc(4), bytes.subarray(directory)])
  const raw = wire(message).toString('base64')
  const info: SigningRequestInfo = { id: 'config', method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana' }
  applySolanaSigningGates(info, raw, '7.17.0')
  expect(info.firmwareCannotSign).toBeUndefined()
  expect(info.solanaFirmwareNative).toBe(false)
  expect(info.requiresBlindSigningConsent).toBe(true)
  expect(info.requiresAdvancedMode).toBe(true)
})

test('RC15 refuses a native USDC TransferChecked carrying two decimals', () => {
  for (const decimals of [2, 6]) {
    const raw = editSolanaTx(blackjack.rawTxBase64, (message) => {
      message.staticAccounts[8] = Buffer.from(bs58.decode('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'))
      message.staticAccounts[12] = Buffer.from(bs58.decode(TOKEN_PROGRAM))
      const data = Buffer.alloc(10)
      data[0] = 12
      data.writeBigUInt64LE(20n, 1)
      data[9] = decimals
      message.instructions = [{ programIdIndex: 12, accountIndices: [5, 8, 6, 0], data }]
    })
    const info: SigningRequestInfo = { id: 'usdc', method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana' }
    applySolanaSigningGates(info, raw, '7.17.0')
    expect(info.firmwareCannotSign).toBe(decimals === 2 ? true : undefined)
    expect(Boolean(info.solanaFirmwareNative)).toBe(decimals === 6)
  }
})

test('RC15 keeps the proof and local schema if a required signer can own the ATA', () => {
  const catalogKey = 'soltoshidiceBlackjackJoin'
  const proof = { ...envelope, schema: { ...envelope.schema, payload: envelope.schema.payload.slice(2) } }
  const rc15 = { firmwareVersion: '7.17.0' }
  const index = blackjack.expected.instructionIndex
  for (const [signerCount, ownerIndex, applies] of [[1, 0, true], [1, 1, false], [2, 3, false], [2, 1, true]] as const) {
    const raw = editSolanaTx(blackjack.rawTxBase64, (message) => {
      message.header[0] = signerCount
      message.staticAccounts[12] = Buffer.from(bs58.decode(TOKEN_PROGRAM))
      const ataProgramIndex = message.staticAccounts.push(Buffer.from(bs58.decode(ATA_PROGRAM))) - 1
      message.header[2]++
      message.instructions.splice(index, 0, {
        programIdIndex: ataProgramIndex, accountIndices: [0, 6, ownerIndex, 8, 7, 12], data: Buffer.of(1),
      })
    })
    const message = parseSolanaWireMessage(raw)
    if (signerCount === 2 && applies) {
      const [sponsor, owner] = message.staticAccounts.map(key => bs58.encode(key))
      expect(certifiedSolanaProofApplies(raw, catalogKey, proof, { ...rc15, signerAddress: owner })).toBe(true)
      expect(certifiedSolanaProofApplies(raw, catalogKey, proof, { ...rc15, signerAddress: sponsor })).toBe(false)
    }
    expect({
      proofApplies: certifiedSolanaProofApplies(raw, catalogKey, proof, rc15),
      localMatch: findLocalCertifiedSolanaMatch(message, rc15)?.catalogKey,
    }).toEqual({ proofApplies: applies, localMatch: applies ? catalogKey : undefined })
  }
})

test('RC15 certification can resolve the token program in an ATA companion', () => {
  const raw = editSolanaTx(blackjack.rawTxBase64, (message) => {
    message.version = 'v0'
    message.staticAccounts[12] = Buffer.from(bs58.decode(ATA_PROGRAM))
    message.altEntries = [{ accountKey: Buffer.alloc(32, 0x42), writableIndices: [], readonlyIndices: [0] }]
    message.instructions.splice(blackjack.expected.instructionIndex, 0, {
      programIdIndex: 12, accountIndices: [0, 6, 0, 8, 7, message.staticAccounts.length], data: Buffer.of(1),
    })
  })
  const message = parseSolanaWireMessage(raw)
  const rc15 = { firmwareVersion: '7.17.0', signerAddress: bs58.encode(message.staticAccounts[0]) }
  const catalogKey = 'soltoshidiceBlackjackJoin'
  const spec = CERTIFIED_SOLANA_CATALOG[catalogKey]
  const index = blackjack.expected.instructionIndex + 1
  expect(findLocalCertifiedSolanaMatch(message, rc15)).toMatchObject({ catalogKey, instructionIndex: index })
  const wrongStaticTokenProgram = editSolanaTx(raw, (value) => {
    value.instructions[blackjack.expected.instructionIndex].accountIndices[5] = 12
  })
  expect(findLocalCertifiedSolanaMatch(parseSolanaWireMessage(wrongStaticTokenProgram), rc15)).toBeUndefined()
  expect(certifiedSolanaSchemaApplies(message, spec, 0, rc15)).toBeUndefined()
  expect(certifiedSolanaSchemaApplies(message, spec, 1, rc15)).toBeUndefined()
  for (const tokenProgram of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    expect(certifiedSolanaSchemaApplies(message, spec, 1, { ...rc15, lutKeys: [tokenProgram] })).toBe(index)
  }
  const wrongLookupKey = bs58.encode(new Uint8Array(32).fill(0x99))
  expect(certifiedSolanaSchemaApplies(message, spec, 1, { ...rc15, lutKeys: [wrongLookupKey] })).toBeUndefined()
  expect(solanaFirmwareRequiresAdvancedMode(raw, rc15.firmwareVersion)).toBe(true)
  expect(requiresSolanaBlindSigningConsent(undefined, false, rc15.firmwareVersion, raw)).toBe(true)
})

for (const action of ['FreezeAccount', 'Assign'] as const) {
  test(`RC15 native ${action} agrees with the approval risk copy`, async () => {
    const raw = editSolanaTx(relayDeposit.rawTxBase64, (message) => {
      const [payer, account, mint] = message.staticAccounts
      if (action === 'Assign') {
        message.header = [1, 0, 1]
        message.staticAccounts = [payer, Buffer.from(bs58.decode(SYSTEM_PROGRAM))]
        const data = Buffer.concat([Buffer.of(1, 0, 0, 0), Buffer.from(bs58.decode(TOKEN_PROGRAM))])
        message.instructions = [{ programIdIndex: 1, accountIndices: [0], data }]
      } else {
        message.header = [1, 0, 2]
        message.staticAccounts = [payer, account, mint, Buffer.from(bs58.decode(TOKEN_PROGRAM))]
        message.instructions = [{ programIdIndex: 3, accountIndices: [1, 2, 0], data: Buffer.of(10) }]
      }
    })
    const preview = async (firmwareVersion: string, rawTx = raw) => {
      const info: SigningRequestInfo = {
        id: action, method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana',
        solanaDecoded: await buildSolanaDecodedInfo(rawTx, undefined, firmwareVersion),
      }
      applySolanaSigningGates(info, rawTx, firmwareVersion)
      return info
    }
    const info = await preview('7.17.0')
    expect(info.solanaFirmwareNative).toBe(true)
    const risk = assessSigningRisk(info)!
    expect(risk.reasons.some(({ text }) => /KeepKey does not recognize/.test(text))).toBe(false)
    expect(risk.reasons.some(({ level }) => level === 'high')).toBe(true)
    expect(risk.reasons.some(({ text }) => text.includes('Your KeepKey shows this'))).toBe(true)
    const mixed = await preview('7.17.0', editSolanaTx(raw, message => {
      message.instructions.push({ ...message.instructions[0], data: Buffer.of(255) })
    }))
    expect(mixed.solanaFirmwareNative).toBe(false)
    expect(assessSigningRisk(mixed)?.reasons.some(({ text }) => /KeepKey does not recognize/.test(text))).toBe(false)
    const legacy = await preview('7.16.0')
    expect(legacy.solanaDecoded?.instructions[0].status).toBe('known-program-unknown-ix')
    expect(assessSigningRisk(legacy)?.reasons.some(({ text }) => /KeepKey does not recognize/.test(text))).toBe(true)
  })
}

test('RC15 malformed transactions show refusal without a blind-sign warning', () => {
  const info: SigningRequestInfo = { id: 'malformed', method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana' }
  const malformed = 'AA=='
  applySolanaSigningGates(info, malformed, '7.16.0')
  expect(assessSigningRisk(info)?.reasons.some(({ text }) => text.includes('Nobody can check it for you.'))).toBe(true)

  applySolanaSigningGates(info, malformed, '7.17.0')
  expect(info).toMatchObject({ firmwareCannotSign: true, requiresAdvancedMode: false, requiresBlindSigningConsent: false })
  const risk = assessSigningRisk(info)!
  expect(risk.headline).toContain('cannot sign this')
  expect(risk.reasons.some(({ text }) => text.includes('will refuse this transaction'))).toBe(true)
  expect(risk.reasons.some(({ text }) => text.includes('Nobody can check it'))).toBe(false)
})

test('RC15 native coverage follows the firmware verdict for the submitted bytes and schema', async () => {
  const native = wire(sample('transfer')).toString('base64')
  const opaque = wire(sample('unknown')).toString('base64')
  expect(await solanaShownNatively(native, '7.17.0')).toBe(true)
  expect(await solanaShownNatively(native, '7.17.0', envelope.schema)).toBe(false)
  expect(await solanaShownNatively(opaque, '7.17.0')).toBe(false)
  expect(await solanaShownNatively('AA==', '7.17.0')).toBe(false)
})

for (const [role, name] of ['Staker', 'Withdrawer'].entries()) {
  test(`RC15 Stake Authorize explains the ${name} handover in the approval summary`, async () => {
    const newAuthority = bs58.decode(TOKEN_PROGRAM)
    const raw = editSolanaTx(relayDeposit.rawTxBase64, (message) => {
      const [payer, stake, , , system] = message.staticAccounts
      message.header = [1, 0, 2]
      message.staticAccounts = [payer, stake, system, Buffer.from(bs58.decode(STAKE_PROGRAM))]
      const data = Buffer.alloc(40)
      data.writeUInt32LE(1, 0)
      data.set(newAuthority, 4)
      data.writeUInt32LE(role, 36)
      message.instructions = [{ programIdIndex: 3, accountIndices: [1, 2, 0], data }]
    })
    const solanaDecoded = await buildSolanaDecodedInfo(raw, undefined, '7.17.0')
    const info: SigningRequestInfo = { id: name, method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana', solanaDecoded }
    applySolanaSigningGates(info, raw, '7.17.0')
    expect(info.solanaFirmwareNative).toBe(true)
    expect(solanaDecoded.instructions[0]).toMatchObject({
      instructionName: 'authorize',
      args: [{ name: 'newAuthority', type: 'pubkey', value: TOKEN_PROGRAM }, { name: 'role', value: name }],
    })
    const stakeAccount = bs58.encode(parseSolanaWireMessage(raw).staticAccounts[1])
    const withdrawal = role === 1 ? ' and lets that key withdraw the stake' : ''
    const reason = { level: 'high', text: `Gives ${TOKEN_PROGRAM} the ${name} role for stake account ${stakeAccount}${withdrawal}.` }
    expect(assessSigningRisk(info)?.reasons).toContainEqual(reason)

    info.solanaDecoded = await buildSolanaDecodedInfo(raw, undefined, '7.16.0')
    applySolanaSigningGates(info, raw, '7.16.0')
    expect(info.solanaDecoded.instructions[0].args).toEqual([])
    expect(assessSigningRisk(info)?.reasons).not.toContainEqual(reason)
  })
}

test('REST coverage keeps an RC15 service-certified preview pending device acceptance', async () => {
  const raw = blackjack.rawTxBase64
  const owner = bs58.encode(parseSolanaWireMessage(raw).staticAccounts[0])
  const proof = { ...envelope, schema: { ...envelope.schema, payload: envelope.schema.payload.slice(2) } }
  expect(certifiedSolanaProofApplies(raw, envelope.catalogKey, proof, { firmwareVersion: '7.17.0', signerAddress: owner })).toBe(true)
  const simulation = normalizeSolanaSimulation(raw, owner, DEFAULT_SOLANA_RPC_ENDPOINT, undefined, { err: 'BlockhashNotFound' })
  const info: SigningRequestInfo = {
    id: 'rest-preview', method: '/solana/sign-transaction', appName: 'Vault', chain: 'solana', from: owner,
    solanaDecoded: await buildSolanaDecodedInfo(raw),
  }
  for (const firmwareVersion of ['7.16.0', '7.17.0']) {
    applySolanaSigningGates(info, raw, firmwareVersion, proof)
    info.clearSignReport = buildClearSignReport({
      ...solanaSigningVerdict(info, simulation, true, { source: 'none', authenticated: false }), simulation,
    })
    expect(info.clearSignReport.protectionLevel).toBe('P4')
    const observation = insertClearSignObservation(observeRestSolanaSigningPreview(raw, info), { source: 'rest-api' })
    expect(observation).toMatchObject({ definitionSource: 'certified', authenticatedComponentCount: 0 })
    for (const outcome of ['pending', 'rejected', 'failed'] as const) {
      expect(summarizeClearSignObservations([{ ...observation, outcome }]).authenticatedRequests)
        .toBe(firmwareVersion === '7.17.0' ? 0 : 1)
    }
  }
})
