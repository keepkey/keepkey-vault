import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import bs58 from 'bs58'

import {
  applyRestSolanaSigningGates,
  certifiedSolanaProofApplies,
  routeExternalSolanaTransaction,
  type CertifiedSolanaProof,
} from '../src/bun/solana-certified-registry'
import { solanaFirmwareRequiresAdvancedMode } from '../src/bun/solana-consent'
import { CAPABILITY_SOLANA_CERTIFIED_LUT_20 } from '../src/bun/solana-certified-policy'
import { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } from '../src/bun/solana-certified-schema'
import { buildSolanaDecodedInfo } from '../src/bun/solana-clearsign'
import { editSolanaTx } from '../scripts/fixtures/solana-message'
import { syntheticPumpBuy } from '../scripts/fixtures/solana-pump'
import joinFixture from './fixtures/solana/soltoshidice-blackjack-join.json'
import ceeloFixture from './fixtures/solana/soltoshidice-ceelo-bet.json'
import relayAltFixture from './fixtures/solana/relay-deposit-native-alt.json'
import relayFixture from './fixtures/solana/relay-deposit-native-no-alt.json'
import type { SigningRequestInfo } from '../src/shared/types'

const originalFetch = globalThis.fetch
const originalServiceUrl = process.env.CLEARSIGN_SERVICE_URL

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalServiceUrl === undefined) delete process.env.CLEARSIGN_SERVICE_URL
  else process.env.CLEARSIGN_SERVICE_URL = originalServiceUrl
})

describe('routeExternalSolanaTransaction (REST pre-approval auto-lookup)', () => {
  // Real SoltoshiDICE "Blackjack join" from a dapp: unknown program, so the
  // host (and firmware) would otherwise treat it as opaque.
  const joinRawTx = joinFixture.rawTxBase64
  const joinPayload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.soltoshidiceBlackjackJoin).toString('hex')
  const noAlts = async (): Promise<never> => { throw new Error('transaction has no lookup tables') }
  const decoded = (rawTx: string) => buildSolanaDecodedInfo(rawTx, noAlts)

  function certifiedJoinResponse(edit: (body: any) => void = () => {}): Response {
    const body = {
      catalogKey: 'soltoshidiceBlackjackJoin',
      classification: 'VERIFIED',
      schema: { payload: `0x${joinPayload}`, signature: `0x${'22'.repeat(64)}`, signerKeyId: 0x80 },
      certificate: `0x${'33'.repeat(139)}`,
      tokenInfo: [{ mint: '4nCmpwne7hCoWTSpAd54uENmCgHJrHTyn4DMPCEMpump', symbol: 'SDICE', decimals: 6, signature: '55'.repeat(64), signerKeyId: 0x80 }],
    }
    edit(body)
    return new Response(JSON.stringify(body), { status: 200 })
  }

  /** Count service calls; every call would get a complete certified envelope. */
  function countingService() {
    const calls: any[] = []
    globalThis.fetch = (async (_input: any, init: any) => {
      calls.push(JSON.parse(init.body))
      return certifiedJoinResponse()
    }) as unknown as typeof fetch
    return calls
  }

  test('the real join routes certified: no one-shot consent, no AdvancedMode', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const calls = countingService()
    const route = await routeExternalSolanaTransaction(await decoded(joinRawTx), { raw_tx: joinRawTx }, '7.16.0')
    // Sent only after the local catalog match, with that entry's key.
    expect(calls).toEqual([{ rawTx: joinRawTx, catalogKey: 'soltoshidiceBlackjackJoin' }])
    expect(route.requiresBlindSigningConsent).toBe(false)
    expect(route.certifiedProof?.schema.payload).toBe(joinPayload)
    expect(route.certifiedProof?.certificate).toHaveLength(278)
    expect(route.certifiedProof?.tokenInfo?.[0].symbol).toBe('SDICE')
  })

  test('requires the device capability before requesting an extended lookup proof', async () => {
    const rawTx = editSolanaTx(joinRawTx, (message) => {
      message.version = 'v0'
      message.altEntries = [{
        accountKey: Buffer.alloc(32, 0x71),
        writableIndices: Array.from({ length: 20 }, (_, index) => index),
        readonlyIndices: [],
      }]
      message.instructions[2].accountIndices[1] = message.staticAccounts.length
    })
    const accounts = Array.from({ length: 20 }, (_, index) => Buffer.alloc(32, index + 1).toString('base64'))
    const requests: unknown[] = []
    globalThis.fetch = (async (_input: any, init: any) => {
      requests.push(JSON.parse(init.body))
      return certifiedJoinResponse((body) => {
        body.lutProof = { accounts, signature: '44'.repeat(64), signerKeyId: 0x80 }
      })
    }) as unknown as typeof fetch

    expect(await routeExternalSolanaTransaction(undefined, { raw_tx: rawTx }, '7.17.0'))
      .toEqual({ requiresBlindSigningConsent: true })
    expect(requests).toHaveLength(0)
    const route = await routeExternalSolanaTransaction(
      undefined, { raw_tx: rawTx }, '7.17.0', undefined, [CAPABILITY_SOLANA_CERTIFIED_LUT_20],
    )
    const { GUARDED_SOLANA_ISSUER } = await import('../src/shared/flags')
    if (!GUARDED_SOLANA_ISSUER) {
      expect(requests).toHaveLength(0)
      expect(route).toEqual({ requiresBlindSigningConsent: true })
      return
    }
    expect(requests).toEqual([{ rawTx, catalogKey: 'soltoshidiceBlackjackJoin', maxLutAccounts: 20 }])
    expect(route.requiresBlindSigningConsent).toBe(false)
    expect(route.certifiedProof?.lutProof?.accounts).toHaveLength(20)
  })

  test('REST gates judge AdvancedMode on the certified envelope when one routes', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const gates = async (respond: () => Promise<Response>) => {
      globalThis.fetch = respond as unknown as typeof fetch
      const info = { id: 'x', method: '/solana/sign-transaction' } as SigningRequestInfo
      info.solanaDecoded = await decoded(joinRawTx)
      const proof = await applyRestSolanaSigningGates(info, { raw_tx: joinRawTx }, '7.16.0')
      return {
        certified: proof !== undefined,
        consent: info.requiresBlindSigningConsent,
        advancedMode: info.requiresAdvancedMode,
        blind: info.needsBlindSigning === true,
      }
    }
    // The device clear-signs the join from the certified envelope on 7.16.0.
    expect(await gates(async () => certifiedJoinResponse()))
      .toEqual({ certified: true, consent: false, advancedMode: false, blind: false })
    // The same transaction without an envelope is opaque on the device.
    expect(await gates(async () => new Response(JSON.stringify({ classification: 'OPAQUE', error: 'no match' }), { status: 422 })))
      .toEqual({ certified: false, consent: true, advancedMode: true, blind: true })
    // CONTROL: judged on the caller's (absent) material instead of the
    // envelope, the certified join would still demand AdvancedMode.
    expect(solanaFirmwareRequiresAdvancedMode(joinRawTx, '7.16.0', {})).toBe(true)
  })

  test('transactions the device would refuse on the certified path stay opaque and never leave the machine', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const calls = countingService()
    const joinWithAtaCreate = editSolanaTx(joinRawTx, (m) => {
      m.staticAccounts.push(Buffer.from(bs58.decode('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')))
      m.header[2]++
      m.instructions.splice(2, 0, { programIdIndex: m.staticAccounts.length - 1, accountIndices: [0, 6, 6, 8, 7, 12], data: Buffer.from([1]) })
    })
    // A buy whose wrapped SOL is closed to someone other than the signer.
    const pumpBuy = editSolanaTx(syntheticPumpBuy().rawTx, (m) => { m.instructions[8].accountIndices = [5, 6, 0] })
    for (const rawTx of [joinWithAtaCreate, pumpBuy]) {
      expect(await routeExternalSolanaTransaction(await decoded(rawTx), { raw_tx: rawTx }, '7.16.0'))
        .toEqual({ requiresBlindSigningConsent: true })
    }
    expect(calls).toHaveLength(0)
  })

  test('an unrelated dapp transaction is never sent to the service', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const calls = countingService()
    // The join's bytes with another program, and another instruction tag.
    const otherProgram = editSolanaTx(joinRawTx, (m) => { m.staticAccounts[11] = Buffer.alloc(32, 0x77) })
    const otherInstruction = editSolanaTx(joinRawTx, (m) => { m.instructions[2].data[0] = 0x52 })
    for (const rawTx of [otherProgram, otherInstruction]) {
      const decodedOther = await decoded(rawTx)
      expect(decodedOther.hasUnknownProgram).toBe(true)
      expect(await routeExternalSolanaTransaction(decodedOther, { raw_tx: rawTx }, '7.16.0'))
        .toEqual({ requiresBlindSigningConsent: true })
    }
    expect(calls).toHaveLength(0)
  })

  test('no match, an unavailable service, or an envelope the device would not apply keep the opaque path', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const cases: Array<() => Promise<Response>> = [
      async () => new Response(JSON.stringify({ classification: 'OPAQUE', error: 'no match' }), { status: 422 }),
      async () => new Response(JSON.stringify({ classification: 'UNAVAILABLE' }), { status: 503 }),
      async () => { throw new Error('connect ECONNREFUSED') },
      async () => new Response('not json', { status: 200 }),
      async () => certifiedJoinResponse((body) => { body.schema.signerKeyId = 1 }),
      // Not the reviewed schema the local rule was checked against.
      async () => certifiedJoinResponse((body) => {
        body.schema.payload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositNative).toString('hex')
      }),
      // A LUT proof for a message without lookup tables.
      async () => certifiedJoinResponse((body) => {
        body.lutProof = { accounts: [Buffer.alloc(32, 0x11).toString('base64')], signature: '44'.repeat(64), signerKeyId: 0x80 }
      }),
    ]
    for (const respond of cases) {
      globalThis.fetch = respond as unknown as typeof fetch
      const route = await routeExternalSolanaTransaction(await decoded(joinRawTx), { raw_tx: joinRawTx }, '7.16.0')
      expect(route).toEqual({ requiresBlindSigningConsent: true })
    }

    // The join with one lookup-table index. The device needs exactly one
    // proof key per serialized LUT index: no proof, or a surplus key, is a
    // hard certified failure (solana_certifiedLutShapeMatches, and the
    // trusted vs serialized LUT count check in solana_parseVersionedTx).
    const joinWithLut = editSolanaTx(joinRawTx, (m) => {
      m.version = 'v0'
      m.altEntries = [{ accountKey: Buffer.alloc(32, 0x42), writableIndices: [3], readonlyIndices: [] }]
    })
    const lutProof = (keys: number) => ({
      accounts: Array.from({ length: keys }, (_, i) => Buffer.alloc(32, 0x60 + i).toString('base64')),
      signature: '44'.repeat(64),
      signerKeyId: 0x80,
    })
    const lutCases: Array<[string, () => Promise<Response>]> = [
      // A message with lookup tables but an envelope without a LUT proof.
      ['missing lutProof', async () => certifiedJoinResponse()],
      // One key more than the message's LUT indices.
      ['2 keys for 1 index', async () => certifiedJoinResponse((body) => { body.lutProof = lutProof(2) })],
    ]
    for (const [, respond] of lutCases) {
      globalThis.fetch = respond as unknown as typeof fetch
      const route = await routeExternalSolanaTransaction(await decoded(joinWithLut), { raw_tx: joinWithLut }, '7.16.0')
      expect(route).toEqual({ requiresBlindSigningConsent: true })
    }
    // Control: the exact proof routes certified.
    globalThis.fetch = (async () => certifiedJoinResponse((body) => { body.lutProof = lutProof(1) })) as unknown as typeof fetch
    const exact = await routeExternalSolanaTransaction(await decoded(joinWithLut), { raw_tx: joinWithLut }, '7.16.0')
    expect(exact.requiresBlindSigningConsent).toBe(false)
    expect(exact.certifiedProof?.lutProof?.accounts).toHaveLength(1)
  })

  test('never contacts the service for older firmware, caller metadata, or native clear-signs', async () => {
    const calls = countingService()
    expect(await routeExternalSolanaTransaction(await decoded(joinRawTx), { raw_tx: joinRawTx }, '7.15.9'))
      .toEqual({ requiresBlindSigningConsent: true })
    expect(await routeExternalSolanaTransaction(await decoded(joinRawTx), { raw_tx: joinRawTx }, undefined))
      .toEqual({ requiresBlindSigningConsent: true })
    // Caller-supplied material is forwarded to firmware unchanged instead.
    expect(await routeExternalSolanaTransaction(await decoded(joinRawTx), {
      raw_tx: joinRawTx, schema: { payload: 'aa', signature: 'bb', signerKeyId: 1 },
    }, '7.16.0')).toEqual({ requiresBlindSigningConsent: false })
    expect(await routeExternalSolanaTransaction(await decoded(joinRawTx), {
      raw_tx: joinRawTx, certificate: '33'.repeat(139),
    }, '7.16.0')).toEqual({ requiresBlindSigningConsent: true })
    // A native System transfer never leaves the machine.
    const joinDecoded = await decoded(joinRawTx)
    const nativeOnly = { ...joinDecoded, instructions: joinDecoded.instructions.slice(0, 2) }
    expect(await routeExternalSolanaTransaction(nativeOnly, { raw_tx: joinRawTx }, '7.16.0'))
      .toEqual({ requiresBlindSigningConsent: false })
    expect(calls).toHaveLength(0)
  })
})

describe('the live SoltoshiDICE Cee-lo bet routes certified', () => {
  const ceeloRawTx = ceeloFixture.rawTxBase64
  const ceeloPayload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.soltoshidiceCeeloBet).toString('hex')
  const noAlts = async (): Promise<never> => { throw new Error('transaction has no lookup tables') }
  const decoded = (rawTx: string) => buildSolanaDecodedInfo(rawTx, noAlts)

  function certifiedBetResponse(edit: (body: any) => void = () => {}): Response {
    const body = {
      catalogKey: 'soltoshidiceCeeloBet',
      classification: 'VERIFIED',
      schema: { payload: `0x${ceeloPayload}`, signature: `0x${'22'.repeat(64)}`, signerKeyId: 0x80 },
      certificate: `0x${'33'.repeat(139)}`,
      tokenInfo: [{ mint: '4nCmpwne7hCoWTSpAd54uENmCgHJrHTyn4DMPCEMpump', symbol: 'SDICE', decimals: 6, signature: '55'.repeat(64), signerKeyId: 0x80 }],
    }
    edit(body)
    return new Response(JSON.stringify(body), { status: 200 })
  }

  test('the device clear-signs it: no one-shot consent, no AdvancedMode', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const calls: any[] = []
    globalThis.fetch = (async (_input: any, init: any) => {
      calls.push(JSON.parse(init.body))
      return certifiedBetResponse()
    }) as unknown as typeof fetch
    const info = { id: 'ceelo', method: '/solana/sign-transaction' } as SigningRequestInfo
    info.solanaDecoded = await decoded(ceeloRawTx)
    // The bet's program is unknown to the host decoder, so without an
    // envelope this is an opaque blind sign.
    expect(info.solanaDecoded.hasUnknownProgram).toBe(true)
    const proof = await applyRestSolanaSigningGates(info, { raw_tx: ceeloRawTx }, '7.16.0')
    expect(calls).toEqual([{ rawTx: ceeloRawTx, catalogKey: 'soltoshidiceCeeloBet' }])
    expect(proof?.schema.payload).toBe(ceeloPayload)
    expect(proof?.tokenInfo?.[0]).toMatchObject({ symbol: 'SDICE', decimals: 6 })
    expect(info.requiresBlindSigningConsent).toBe(false)
    expect(info.requiresAdvancedMode).toBe(false)
    expect(info.needsBlindSigning).not.toBe(true)
    // CONTROL: the same bet without an envelope stays a blind sign.
    globalThis.fetch = (async () => new Response(JSON.stringify({ classification: 'OPAQUE', error: 'no match' }), { status: 422 })) as unknown as typeof fetch
    const opaque = { id: 'ceelo2', method: '/solana/sign-transaction' } as SigningRequestInfo
    opaque.solanaDecoded = await decoded(ceeloRawTx)
    expect(await applyRestSolanaSigningGates(opaque, { raw_tx: ceeloRawTx }, '7.16.0')).toBeUndefined()
    expect(opaque.requiresAdvancedMode).toBe(true)
    expect(opaque.needsBlindSigning).toBe(true)
  })

  test('the Blackjack schema cannot certify the bet, nor the Cee-lo schema the join', async () => {
    process.env.CLEARSIGN_SERVICE_URL = 'http://127.0.0.1:1647'
    const joinPayload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.soltoshidiceBlackjackJoin).toString('hex')
    globalThis.fetch = (async () => certifiedBetResponse((body) => { body.schema.payload = joinPayload })) as unknown as typeof fetch
    expect(await routeExternalSolanaTransaction(await decoded(ceeloRawTx), { raw_tx: ceeloRawTx }, '7.16.0'))
      .toEqual({ requiresBlindSigningConsent: true })
    globalThis.fetch = (async () => certifiedBetResponse()) as unknown as typeof fetch
    expect(await routeExternalSolanaTransaction(await decoded(joinFixture.rawTxBase64), { raw_tx: joinFixture.rawTxBase64 }, '7.16.0'))
      .toEqual({ requiresBlindSigningConsent: true })
  })
})

describe('swap.ts: a Relay certified proof is attached only when the device will apply it', () => {
  const relayPayload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositNative).toString('hex')
  const proof = (lutKeys?: number, payload = relayPayload): CertifiedSolanaProof => ({
    ...(lutKeys === undefined ? {} : {
      lutProof: {
        accounts: Array.from({ length: lutKeys }, (_, i) => Buffer.alloc(32, 0x60 + i).toString('base64')),
        signature: '44'.repeat(64),
        signerKeyId: 0x80,
      },
    }),
    schema: { payload, signature: '22'.repeat(64), signerKeyId: 0x80 },
    certificate: '33'.repeat(139),
  })

  test('real Relay deposits apply with the exact envelope', () => {
    expect(certifiedSolanaProofApplies(relayFixture.rawTxBase64, 'relayDepositNative', proof())).toBe(true)
    // Three LUT indices (writable [2], readonly [1, 14]): three proof keys.
    expect(certifiedSolanaProofApplies(relayAltFixture.rawTxBase64, 'relayDepositNative', proof(3))).toBe(true)
  })

  test('an envelope the device would refuse falls back to the consent path', () => {
    // A companion the certified review does not allow (an unknown program).
    const withUnknownCompanion = editSolanaTx(relayFixture.rawTxBase64, (m) => {
      m.staticAccounts.push(Buffer.alloc(32, 0x77))
      m.header[2]++
      m.instructions.push({ programIdIndex: m.staticAccounts.length - 1, accountIndices: [], data: Buffer.from([1]) })
    })
    expect(certifiedSolanaProofApplies(withUnknownCompanion, 'relayDepositNative', proof())).toBe(false)
    // LUT proof shape: missing, short, surplus, or on a self-contained message.
    for (const lutKeys of [undefined, 2, 4]) {
      expect(certifiedSolanaProofApplies(relayAltFixture.rawTxBase64, 'relayDepositNative', proof(lutKeys))).toBe(false)
    }
    expect(certifiedSolanaProofApplies(relayFixture.rawTxBase64, 'relayDepositNative', proof(1))).toBe(false)
    // Not the reviewed schema for the requested catalog entry, or not a catalog entry.
    const tokenPayload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG.relayDepositToken).toString('hex')
    expect(certifiedSolanaProofApplies(relayFixture.rawTxBase64, 'relayDepositNative', proof(undefined, tokenPayload))).toBe(false)
    expect(certifiedSolanaProofApplies(relayFixture.rawTxBase64, 'relayDepositToken', proof(undefined, tokenPayload))).toBe(false)
    expect(certifiedSolanaProofApplies(relayFixture.rawTxBase64, 'noSuchEntry', proof())).toBe(false)
    expect(certifiedSolanaProofApplies('not a transaction', 'relayDepositNative', proof())).toBe(false)
  })

  test('swap.ts drops a fetched proof the device would not apply before attaching it', () => {
    const swap = readFileSync(new URL('../src/bun/swap.ts', import.meta.url), 'utf8')
    const fetched = swap.indexOf('certifiedProof = await findCertifiedSolanaProof(rawTx, catalogKey)')
    const guard = swap.indexOf('if (certifiedProof && !certifiedSolanaProofApplies(rawTx, catalogKey, certifiedProof,')
    const attached = swap.indexOf('schema: certifiedProof.schema, certificate: certifiedProof.certificate')
    expect(fetched).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(fetched)
    expect(swap.slice(guard, guard + 400)).toContain('certifiedProof = undefined')
    expect(attached).toBeGreaterThan(guard)
    // The check uses the swap's own signing address, and only when the device derived it.
    expect(swap).toContain('certifiedSolanaProofApplies(rawTx, catalogKey, certifiedProof, { firmwareVersion, signerAddress })')
    expect(swap).toContain('{ signerAddress: derivedFromAddress, freshBlockhashEndpoint:')
    expect(swap).toContain('resolveRelayCertifiedProof(params, rawTx, firmwareVersion, signing.signerAddress)')
  })

  test('a consented retry carries no schema or certificate, so a refused proof cannot loop', async () => {
    const { buildRelaySolanaUnsignedTx } = await import('../src/bun/swap')
    let asked = 0
    globalThis.fetch = (async () => { asked++; throw new Error('offline') }) as unknown as typeof fetch
    const params: any = {
      fromCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501', relayTx: { serializedTx: relayFixture.rawTxBase64 },
    }
    const retry = await buildRelaySolanaUnsignedTx({ ...params, allowSolanaBlindSigning: true }, [0x8000002c, 0x800001f5, 0x80000000, 0x80000000], '7.16.0')
    expect(retry.allowBlindSigning).toBe(true)
    expect(retry).not.toHaveProperty('schema')
    expect(retry).not.toHaveProperty('certificate')
    expect(retry).not.toHaveProperty('lutProof')
    expect(asked).toBe(0)
    // Without consent the certified service is still asked first.
    const first = await buildRelaySolanaUnsignedTx(params, [0x8000002c, 0x800001f5, 0x80000000, 0x80000000], '7.16.0')
    expect(first.allowBlindSigning).toBe(false)
    expect(asked).toBeGreaterThan(0)
  })

  test('Desktop ships no runtime-slot Solana schema: Relay is certified or goes to consent', () => {
    // Pre-signed KKSOLSC1 payloads in the source tree (base64 "KKSOLSC1") were
    // CI-test-key schemas for runtime slot 3. Test keys never ship.
    const shipped = new Bun.Glob('src/**/*.{ts,tsx,json}')
    for (const file of shipped.scanSync({ cwd: new URL('..', import.meta.url).pathname })) {
      if (/\.test\.tsx?$/.test(file)) continue
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
      expect({ file, kksolsc1: text.includes('S0tTT0xTQzE') }).toEqual({ file, kksolsc1: false })
    }
    const swap = readFileSync(new URL('../src/bun/swap.ts', import.meta.url), 'utf8')
    expect(swap).not.toContain('findSolanaSchema')
    // The only Solana schema the swap attaches is the certified proof's.
    expect(swap.match(/\bschema: /g)).toEqual(['schema: '])
  })

  test('no shipped signed entry names any key but the certified delegate (0x80)', () => {
    // Test keys sign runtime slots 1-3 (the CI key used slot 3). Any signed
    // entry in shipped src must be under the KeepKey-certified delegate.
    const certified = (v: unknown) => v === 0x80 || v === '0x80' || v === '128'
    const offenders: string[] = []
    const walk = (node: unknown, file: string, at: string) => {
      if (Array.isArray(node)) return node.forEach((x, i) => walk(x, file, `${at}[${i}]`))
      if (!node || typeof node !== 'object') return
      const o = node as Record<string, unknown>
      const signed = 'signedPayload' in o || 'signature' in o || 'payload' in o
      for (const k of ['keyId', 'signerKeyId']) {
        // Values only: an API schema that merely documents the field is not an entry.
        if (signed && k in o && (typeof o[k] !== 'object' || o[k] === null) && !certified(o[k])) offenders.push(`${file}${at}.${k}=${String(o[k])}`)
      }
      for (const [k, v] of Object.entries(o)) walk(v, file, `${at}.${k}`)
    }
    const root = new URL('..', import.meta.url).pathname
    for (const file of new Bun.Glob('src/**/*.json').scanSync({ cwd: root })) {
      walk(JSON.parse(readFileSync(`${root}${file}`, 'utf8')), file, '')
    }
    expect(offenders).toEqual([])
    // The CI-key EVM registry and its lookup are gone.
    expect(existsSync(`${root}src/bun/evm-schemas-local.json`)).toBe(false)
    expect(readFileSync(`${root}src/bun/evm-schema-registry.ts`, 'utf8')).not.toContain('findEvmSchema(')
  })
})
