/**
 * The device refuses an attached description because the transaction does not
 * match it: Desktop signs the SAME transaction once more with no description,
 * so firmware with the per-transaction NOT VERIFIED review (capability 33)
 * reviews it itself. Firmware strings: keepkey-firmware alpha 8e68fe72f
 * (lib/firmware/ethereum.c, lib/firmware/fsm_msg_ethereum.h).
 *
 * Vectors (fixtures/definition-refusal-retry.json): three Base Aerodrome
 * classic Router calls as sent, each with a 43-byte trailing suffix, and a
 * 37-byte WETH withdraw (one trailing byte). The wallet is faked; no device.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { utils, Wallet } from 'ethers'
import vectors from './fixtures/definition-refusal-retry.json'
import typedFixture from '../src/bun/erc7730-typed-data.fixtures.json'
import batch5 from './fixtures/clearsign-batch5-test/real-legs.json'
import batch10A from './fixtures/clearsign-production-erc7730-batch10-A.json'
import { trustTestRoot } from './support/clearsign-test-root'
import { KeepKeyHDWallet, Transport } from '@keepkey/hdwallet-keepkey'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'

// Frozen Bun installs can give Transport a nested copy of hdwallet-core.
// Use its constructor for the strict identity check even with two module paths.
const transportRequire = createRequire(import.meta.resolve('@keepkey/hdwallet-keepkey'))
const core: typeof import('@keepkey/hdwallet-core') = transportRequire('@keepkey/hdwallet-core')

// The REST server's engine-controller import needs these outside the app bundle.
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-definition-refusal-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const {
  CERTIFIED_METADATA_MISMATCH_MESSAGE, forgetRefusedErc7730Definitions, isCertifiedMetadataRefusal, isErc7730Refusal,
  resolveErc7730ForCall, signWithErc7730Fallback, withErc7730TypedData,
} = await import('../src/bun/erc7730-resolver')
const { erc7730CalldataSkipReason, supportsErc7730EmbeddedCalls, supportsErc7730TypedData } = await import('../src/shared/erc7730-support')
const { startRestApi } = await import('../src/bun/rest-api')
const { signedTxReview } = await import('../src/bun/signed-tx-review')
const { findCertifiedEvmSchemaSpec } = await import('../src/bun/evm-certified-schema')

const CAPS_UNVERIFIED = [1, 4, 33]
const CAPS_OLD = [1, 4]
const FLAT = 'Certified description invalid or not for this tx'
// FailureType (types.proto): SyntaxError 3, ActionCancelled 4, PIN 5..7, Other 9.
const failure = (code: number, message: string) => ({ message_type: 'FAILURE', message_enum: 3, message: { code, message }, from_wallet: true })

const PATH = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
const hex = (n: string) => `0x${BigInt(n).toString(16)}`
const asMsg = (v: { chainId: number; to: string; value: string; data: string }) => ({
  addressNList: PATH, chainId: v.chainId, to: v.to, value: hex(v.value), data: v.data,
  nonce: '0x7', gasLimit: '0x3d090', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100',
})
const ALL = { ...vectors.aerodrome, wethWithdraw: vectors.wethWithdraw }
const CERTIFIED = { signedPayload: new Uint8Array([0x4b, 0x4b, 0x01]), keyId: 0x80 }
const CATALOG = { primaryDefinitionId: '0x' + '11'.repeat(32), definitions: [] }

beforeEach(() => forgetRefusedErc7730Definitions())

/** A fake device that refuses any attached description with `refusal`, then answers `then`. */
function device(refusal: unknown, then: () => unknown = () => ({ serialized: '0xf8' })) {
  const sent: any[] = []
  const sign = async (m: any) => {
    sent.push(structuredClone(m))
    if (sent.length === 1) throw refusal
    const next = then()
    if (next instanceof Error || (next as any)?.message_type === 'FAILURE') throw next
    return next
  }
  return { sent, sign }
}

describe('the vectors', () => {
  it('Aerodrome calls carry a 43-byte suffix ending 8021...8021, so no definition is ever attached', async () => {
    for (const v of Object.values(vectors.aerodrome)) {
      const bytes = (v.data.length - 2) / 2
      expect((bytes - 4) % 32).toBe(11)
      expect(v.data.endsWith('80218021802180218021802180218021')).toBe(true)
      expect(erc7730CalldataSkipReason(v.data)).toBe('arguments are not whole 32-byte words')
      expect(erc7730CalldataSkipReason(v.data, true)).toBe('arguments are not whole 32-byte words')
      const urls: string[] = []
      const impl = (async (url: any) => { urls.push(String(url)); return Response.json({}) }) as unknown as typeof fetch
      expect(await resolveErc7730ForCall({ ...v, firmwareVersion: '7.17.0', capabilities: CAPS_UNVERIFIED }, impl)).toBeUndefined()
      expect(urls).toEqual([])
    }
  })

  it('WETH withdraw is withdraw(uint256) plus one trailing 0x50 byte', () => {
    expect(vectors.wethWithdraw.data.slice(0, 10)).toBe('0x2e1a7d4d')
    expect((vectors.wethWithdraw.data.length - 2) / 2).toBe(37)
    expect(vectors.wethWithdraw.data.endsWith('50')).toBe(true)
  })
})

describe('flat certified metadata refused (Failure_Other, SignTx)', () => {
  for (const [name, v] of Object.entries(ALL)) {
    it(`${name}: capability-33 firmware signs the same transaction once more with no description`, async () => {
      for (const refusal of [failure(9, FLAT), new Error(FLAT)]) {
        const msg = { ...asMsg(v), txMetadata: CERTIFIED }
        const d = device(refusal)
        const gated: unknown[] = []
        const result = await signWithErc7730Fallback(msg, d.sign, (p) => { gated.push(p) }, '[test]', undefined, CAPS_UNVERIFIED)
        expect(result).toEqual({ serialized: '0xf8' })
        expect(d.sent).toHaveLength(2)
        expect(d.sent[0].txMetadata).toBeDefined()
        const { txMetadata: _m, ...fields } = msg
        // Every transaction field identical; no description of any kind.
        expect(d.sent[1]).toEqual(fields)
        expect('txMetadata' in d.sent[1]).toBe(false)
        expect('erc7730' in d.sent[1]).toBe(false)
        // The device's NOT VERIFIED review is the gate: no second approval.
        expect(gated).toEqual([])
      }
    })
  }

  it('the signed batch 10-A WETH withdraw on the 37-byte call: Desktop resolves none; a caller\'s copy refused is signed once more bare', async () => {
    // Desktop's own spec is the 36-byte call only, so it never attaches this entry here.
    expect(findCertifiedEvmSchemaSpec(vectors.wethWithdraw.chainId, vectors.wethWithdraw.to, vectors.wethWithdraw.data)).toBeUndefined()
    const entry = batch10A.entries.find((e: any) => e.kind === 1 && e.entry_hex.startsWith(`0500000001${vectors.wethWithdraw.to.slice(2)}2e1a7d4d`)) as any
    const msg = { ...asMsg(vectors.wethWithdraw), txMetadata: { signedPayload: `0x${entry.certified_payload_hex}`, keyId: 0x80 } }
    const d = device(failure(9, FLAT))
    expect(await signWithErc7730Fallback(msg, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED)).toEqual({ serialized: '0xf8' })
    expect(d.sent.map((m) => m.txMetadata?.signedPayload)).toEqual([`0x${entry.certified_payload_hex}`, undefined])
    expect(d.sent[1]).toEqual(asMsg(vectors.wethWithdraw))
  })

  it('strips an ERC-7730 catalog riding with the metadata too', async () => {
    const msg = { ...asMsg(vectors.wethWithdraw), txMetadata: CERTIFIED, erc7730: CATALOG }
    const d = device(failure(9, FLAT))
    await signWithErc7730Fallback(msg, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED)
    expect(d.sent[1]).toEqual(asMsg(vectors.wethWithdraw))
  })

  it('firmware without capability 33: a plain error, no retry, never AdvancedMode', async () => {
    for (const caps of [CAPS_OLD, undefined]) {
      const d = device(failure(9, FLAT))
      const run = signWithErc7730Fallback({ ...asMsg(vectors.wethWithdraw), txMetadata: CERTIFIED }, d.sign, undefined, '[test]', undefined, caps)
      await expect(run).rejects.toThrow(CERTIFIED_METADATA_MISMATCH_MESSAGE)
      await run.catch((e) => expect((e as Error).message).not.toMatch(/advanced/i))
      expect(d.sent).toHaveLength(1)
    }
    expect(CERTIFIED_METADATA_MISMATCH_MESSAGE).toContain('the certified description did not match this transaction')
  })

  it('a failure on the retry propagates; exactly one retry', async () => {
    for (const second of [failure(4, 'Signing cancelled by user'), failure(9, FLAT), new Error('Device disconnected')]) {
      const d = device(failure(9, FLAT), () => second)
      const run = signWithErc7730Fallback({ ...asMsg(vectors.wethWithdraw), txMetadata: CERTIFIED }, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED)
      await expect(run).rejects.toBe(second)
      expect(d.sent).toHaveLength(2)
    }
  })

  it('the flat string is matched exactly, and only with metadata attached', async () => {
    expect(isCertifiedMetadataRefusal(failure(9, FLAT))).toBe(true)
    expect(isCertifiedMetadataRefusal(failure(4, FLAT))).toBe(false)
    expect(isCertifiedMetadataRefusal(new Error('Certified description invalid'))).toBe(false)
    expect(isErc7730Refusal(failure(9, FLAT))).toBe(false)
    // An ERC-7730-only message never treats it as its own refusal.
    const d = device(failure(9, FLAT))
    await expect(signWithErc7730Fallback({ ...asMsg(vectors.wethWithdraw), erc7730: CATALOG }, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED))
      .rejects.toMatchObject({ message: { message: FLAT } })
    expect(d.sent).toHaveLength(1)
  })
})

describe('ERC-7730 definition refusals retry without the definition', () => {
  const REFUSALS: Array<[number, string]> = [
    [3, 'Invalid ERC-7730 execution program'], // l.1380, the Aerodrome trailing-bytes case
    [3, 'ERC-7730 definition does not match transaction'], // l.1445
    [3, 'Unable to start ERC-7730 verification'], // l.1452
    [3, 'ERC-7730 definition does not match typed data'], // l.2539
    [3, 'ERC-7730 calldata does not match definition'], // preload SyntaxError <reason>
    [9, 'AdvancedMode required for ERC-7730'], // preload refusal, AdvancedMode off
  ]
  for (const [code, text] of REFUSALS) {
    it(`"${text}"`, async () => {
      expect(isErc7730Refusal(failure(code, text))).toBe(true)
      const msg = { ...asMsg(vectors.aerodrome.addLiquidity), erc7730: CATALOG }
      const d = device(failure(code, text))
      expect(await signWithErc7730Fallback(msg, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED)).toEqual({ serialized: '0xf8' })
      expect(d.sent).toHaveLength(2)
      expect(d.sent[1]).toEqual(asMsg(vectors.aerodrome.addLiquidity))
    })
  }
})

describe('never retried', () => {
  const NOT_REFUSALS: Array<[string, unknown]> = [
    ['ActionCancelled', failure(4, 'Signing cancelled by user')],
    ['ActionCancelled with definition text', failure(4, 'ERC-7730 definition does not match transaction')],
    ['"Data arrived in a shape..." (fails with or without a description)', failure(3, 'Data arrived in a shape the device will not sign')],
    ['PIN cancelled', failure(6, 'PIN cancelled')],
    ['PIN invalid', failure(7, 'Invalid PIN')],
    ['PIN expected with refusal text', failure(5, FLAT)],
    ['busy (409)', Object.assign(new Error('KeepKey is busy with another request. Wait for it to finish, then try again.'), { status: 409 })],
    ['disconnect', new Error('Device disconnected')],
  ]
  for (const [name, thrown] of NOT_REFUSALS) {
    it(name, async () => {
      expect(isErc7730Refusal(thrown)).toBe(false)
      for (const attached of [{ txMetadata: CERTIFIED }, { erc7730: CATALOG }]) {
        const d = device(thrown)
        await expect(signWithErc7730Fallback({ ...asMsg(vectors.wethWithdraw), ...attached }, d.sign, () => { throw new Error('gate ran') }, '[test]', undefined, CAPS_UNVERIFIED))
          .rejects.toBe(thrown)
        expect(d.sent).toHaveLength(1)
      }
    })
  }
})

/**
 * What Desktop really catches: the pinned hdwallet's ethSignTx against a
 * scripted device that answers EthereumSignTx with Failure(code, text). Its
 * transport turns ActionCancelled into core.ActionCancelled ("Action
 * cancelled"); ethSignTx rethrows any other Failure as new Error(text), with
 * no code, so only the text can tell a PIN failure from a refusal.
 */
async function hdwalletFailure(code: number, text: string): Promise<unknown> {
  let pending: number[] = []
  const outbox: Uint8Array[] = []
  const failureFrame = () => {
    const f = new Messages.Failure()
    f.setCode(code as any)
    f.setMessage(text)
    const body = f.serializeBinary()
    const first = new Uint8Array(64)
    first.set([0x3f, 0x23, 0x23])
    new DataView(first.buffer).setUint16(3, Messages.MessageType.MESSAGETYPE_FAILURE)
    new DataView(first.buffer).setUint32(5, body.length)
    first.set(body.slice(0, 55), 9)
    const out = [first]
    for (let i = 55; i < body.length; i += 63) {
      const next = new Uint8Array(64)
      next[0] = 0x3f
      next.set(body.slice(i, i + 63), 1)
      out.push(next)
    }
    return out
  }
  const transport = new Transport(new core.Keyring(), {
    isOpened: async () => true,
    getDeviceID: async () => 'scripted-failure',
    connect: async () => undefined,
    disconnect: async () => undefined,
    writeChunk: async (chunk: Uint8Array) => {
      pending.push(...Array.from(chunk.slice(1)))
      const length = new DataView(Uint8Array.from(pending.slice(0, 8)).buffer).getUint32(4)
      if (pending.length < 8 + length) return
      pending = []
      outbox.push(...failureFrame())
    },
    readChunk: async () => {
      const next = outbox.shift()
      if (!next) throw new Error('host read with nothing queued')
      return next
    },
  } as any)
  const quiet = console.error
  console.error = () => {}
  try {
    await new KeepKeyHDWallet(transport).ethSignTx(asMsg(vectors.wethWithdraw) as any)
  } catch (e) {
    return e
  } finally {
    console.error = quiet
  }
  throw new Error('the scripted device signed')
}

describe('the real hdwallet error shape (no failure code reaches Desktop)', () => {
  test('ActionCancelled is core.ActionCancelled; every other Failure is new Error(text)', async () => {
    const cancelled = await hdwalletFailure(4, 'ERC-7730 definition does not match transaction')
    expect(cancelled).toBeInstanceOf(core.ActionCancelled)
    expect((cancelled as Error).message).toBe('Action cancelled')
    expect(isErc7730Refusal(cancelled)).toBe(false)
    expect(isCertifiedMetadataRefusal(cancelled)).toBe(false)
    const flat = await hdwalletFailure(9, FLAT)
    expect(flat).toBeInstanceOf(Error)
    expect((flat as Error).message).toBe(FLAT)
    expect((flat as any).code).toBeUndefined()
    expect((flat as any).message.code).toBeUndefined()
  })

  // Firmware strings: pin_sm.c (PinCancelled 6, PinInvalid 7), ethereum.c and
  // fsm_msg_ethereum.h ActionCancelled "Signing cancelled by user".
  const NOT_REFUSALS: Array<[number, string]> = [
    [4, 'Signing cancelled by user'],
    [4, 'ERC-7730 definition does not match transaction'],
    [6, 'PIN Cancelled'],
    [6, 'PIN must be at least 1 digit consisting of numbers from 1 to 9'],
    [7, 'Invalid PIN'],
    [3, 'Data arrived in a shape the device will not sign'],
  ]
  for (const [code, text] of NOT_REFUSALS) {
    test(`never retried: Failure ${code} "${text}"`, async () => {
      const thrown = await hdwalletFailure(code, text)
      expect(isErc7730Refusal(thrown)).toBe(false)
      expect(isCertifiedMetadataRefusal(thrown)).toBe(false)
      for (const attached of [{ txMetadata: CERTIFIED }, { erc7730: CATALOG }]) {
        const d = device(thrown)
        await expect(signWithErc7730Fallback({ ...asMsg(vectors.wethWithdraw), ...attached }, d.sign, () => { throw new Error('gate ran') }, '[test]', undefined, CAPS_UNVERIFIED))
          .rejects.toBe(thrown)
        expect(d.sent).toHaveLength(1)
      }
    })
  }

  test('with the code gone, a PIN or cancel text is never a refusal, whatever else it says', () => {
    for (const text of ['Invalid PIN for ERC-7730 definition', 'PIN Cancelled (ERC-7730)', 'ERC-7730 review cancelled']) {
      expect(isErc7730Refusal(new Error(text))).toBe(false)
    }
  })

  for (const [code, text, refused] of [[9, FLAT, 'txMetadata'], [3, 'Invalid ERC-7730 execution program', 'erc7730']] as const) {
    test(`retried once without the description: Failure ${code} "${text}"`, async () => {
      const thrown = await hdwalletFailure(code, text)
      const msg = { ...asMsg(vectors.wethWithdraw), ...(refused === 'txMetadata' ? { txMetadata: CERTIFIED } : { erc7730: CATALOG }) }
      const d = device(thrown)
      expect(await signWithErc7730Fallback(msg, d.sign, undefined, '[test]', undefined, CAPS_UNVERIFIED)).toEqual({ serialized: '0xf8' })
      expect(d.sent[1]).toEqual(asMsg(vectors.wethWithdraw))
    })
  }
})

describe('typed-data and embedded-call (CoW EthFlow) definitions: firmware 7.17.0+ by version', () => {
  it('typed data: nothing requested below 7.17.0, whatever the capabilities', async () => {
    for (const firmwareVersion of ['7.16.0', '7.16.9', '7.15.2']) {
      expect(supportsErc7730TypedData(firmwareVersion, CAPS_UNVERIFIED)).toBe(false)
      const urls: string[] = []
      const impl = (async (url: any) => { urls.push(String(url)); return Response.json(typedFixture.definition) }) as unknown as typeof fetch
      const params = { addressNList: PATH, typedData: typedFixture.typedData }
      expect(await withErc7730TypedData(params, { firmwareVersion, capabilities: CAPS_UNVERIFIED }, impl)).toBe(params)
      expect(urls).toEqual([])
    }
    expect(supportsErc7730TypedData('7.17.0', CAPS_OLD)).toBe(true)
  })

  it('formatter flags and embedded calls (CoW EthFlow createOrder) only from 7.17.0', () => {
    expect(supportsErc7730EmbeddedCalls('7.16.9')).toBe(false)
    expect(supportsErc7730EmbeddedCalls(undefined)).toBe(false)
    expect(supportsErc7730EmbeddedCalls('7.17.0')).toBe(true)
  })
})

// ── REST /eth/sign-transaction uses the fallback ─────────────────────────────

const FROM = '0x1111111111111111111111111111111111111111'
const W = vectors.wethWithdraw
const BODY = {
  addressNList: PATH, from: FROM, to: W.to, data: W.data, value: '0x0',
  chainId: W.chainId, nonce: '0x7', gas: '0x30000', gasPrice: '0x1',
  // A caller-supplied kind-1 description (REST's first metadata source).
  txMetadata: { signedPayload: '0x4b4b01', keyId: 0x80 },
}

const originalFetch = globalThis.fetch
beforeAll(() => {
  db.initDb()
  db.setSetting('evm_simulation_rpc_urls', JSON.stringify({ [String(W.chainId)]: 'http://127.0.0.1:9/' }))
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url)
    if (u.startsWith('http://127.0.0.1:')) return originalFetch(url, init)
    return Response.json({ classification: 'OPAQUE', code: 'NOT_IN_SIGNED_CATALOG' }, { status: 422 })
  }) as unknown as typeof fetch
})
afterAll(() => { globalThis.fetch = originalFetch; db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

async function restSign(capabilities: number[], body: Record<string, unknown> = BODY) {
  const sent: any[] = []
  const cards: any[] = []
  const updates: any[] = []
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: false, currentSeedEthAddress: FROM,
    getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.17.0', capabilities, deviceId: 'definition-refusal-test' }),
    getCachedFeaturesSnapshot: () => undefined,
    wallet: {
      ethGetAddress: async () => FROM,
      getFeatures: async () => ({ majorVersion: 7, minorVersion: 17, patchVersion: 0, policiesList: [{ policyName: 'AdvancedMode', enabled: false }] }),
      ethSignTx: async (m: any) => {
        sent.push(structuredClone(m))
        if (m.txMetadata) throw failure(9, FLAT)
        return { v: 37, r: '0x01', s: '0x02', serialized: '0xf8' }
      },
    },
  })
  const auth: any = { requireAuth: () => ({ name: 'dapp', url: 'https://dapp.example' }), extractBearerToken: () => 'test', validate: () => true, getAccount: () => undefined }
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
    onSigningRequest: async (info: any) => { cards.push(info.id); return { approved: true } as any },
    onSigningDismissed: () => {},
    onSigningUpdated: (info: any) => { updates.push(structuredClone(info)) },
  } as any, '127.0.0.1')
  try {
    const res = await originalFetch(`http://127.0.0.1:${server.port}/eth/sign-transaction`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' }, body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() as any, sent, cards, updates }
  } finally {
    server.stop(true)
  }
}

describe('REST /eth/sign-transaction', () => {
  test('capability-33 firmware: the refused description is dropped and the same tx signed once more, with no second card', async () => {
    const r = await restSign(CAPS_UNVERIFIED)
    expect(r.status).toBe(200)
    expect(r.sent).toHaveLength(2)
    expect(r.sent[0].txMetadata).toBeDefined()
    const { txMetadata: _m, ...fields } = r.sent[0]
    expect(r.sent[1]).toEqual(fields)
    expect(r.cards).toHaveLength(1)
  }, 30_000)

  test('older firmware: the clear error, signed once', async () => {
    const r = await restSign(CAPS_OLD)
    expect(r.status).not.toBe(200)
    expect(JSON.stringify(r.body)).toContain('the certified description did not match this transaction')
    expect(r.sent).toHaveLength(1)
    expect(r.cards).toHaveLength(1)
    expect(r.updates).toHaveLength(0)
  }, 30_000)
})

/** While the device signs without the refused description, the overlay (still
 *  in its confirm phase) shows the bare call under the approved card's id. */
function expectBareCardOnScreen(cardId: string, updates: any[], signedReport: any) {
  expect(updates).toHaveLength(1)
  const [shown] = updates
  expect(shown.id).toBe(cardId)
  expect(shown.certifiedEvmSchema).toBeUndefined()
  expect(shown.calldataDecoded?.signedInsightBlob).toBeUndefined()
  expect(shown.unverifiedOnDevice).toBe(true)
  expect(shown.clearSignReport.protectionLevel).toBe(signedReport.protectionLevel)
  expect(shown.clearSignReport.descriptor).toMatchObject({ source: 'none', authenticated: false })
}

// A certified kind-1 description the card showed at P4 (OpolisPay payPayroll,
// batch 5 TEST service answer under its TEST root), refused by the device.
describe('a refused certified description is not reported or recorded as shown', () => {
  const leg = batch5.legs.L01
  let restoreRoot = () => {}
  let restFetch: typeof fetch
  beforeAll(() => {
    restoreRoot = trustTestRoot(batch5.testRootPublicKey)
    restFetch = globalThis.fetch
    globalThis.fetch = (async (url: any, init?: any) => {
      const u = String(url)
      if (u.startsWith('http://127.0.0.1:')) return originalFetch(url, init)
      if (u.endsWith('/v1/evm/schema')) return Response.json(leg.service)
      return Response.json({ classification: 'OPAQUE', code: 'NOT_IN_SIGNED_CATALOG' }, { status: 422 })
    }) as unknown as typeof fetch
    db.setSetting('evm_simulation_rpc_urls', JSON.stringify({ [String(leg.tx.chainId)]: 'http://127.0.0.1:9/' }))
  })
  afterAll(() => { globalThis.fetch = restFetch; restoreRoot() })

  test('REST, capability-33 firmware: the response report and the history say it was signed without the description', async () => {
    const r = await restSign(CAPS_UNVERIFIED, {
      addressNList: PATH, from: FROM, to: leg.tx.to, data: leg.tx.data, value: leg.tx.value,
      chainId: leg.tx.chainId, nonce: '0x7', gas: '0x7a120', gasPrice: '0x1',
    })
    expect(r.status).toBe(200)
    // The card was built on the certified description; the device refused it.
    expect(r.sent.map((m) => Boolean(m.txMetadata))).toEqual([true, false])
    const report = r.body.clearSignReport
    expect(report.protectionLevel).not.toBe('P4')
    expect(report.descriptor).toMatchObject({ source: 'none', authenticated: false })
    expect(report.limitations.map((l: any) => l.code)).toContain('CERTIFIED_DESCRIPTION_REFUSED')
    expect(r.cards).toHaveLength(1)
    expectBareCardOnScreen(r.cards[0], r.updates, report)
    // The history record for this txid: not the certified (or native) card.
    const review = db.getSignedTxReview(`eip155:${leg.tx.chainId}`, utils.keccak256('0xf8'), 'definition-refusal-test', `definition-refusal-test:${FROM}`)
    expect(review?.signedHow).toBe('blind')
    // Nor the coverage record.
    const observation = db.getDb()!.query(`SELECT protection_level, definition_source, outcome FROM clearsign_observations ORDER BY created_at DESC LIMIT 1`).get() as any
    expect(observation).toMatchObject({ definition_source: 'none', outcome: 'signed' })
    expect(observation.protection_level).not.toBe('P4')
  }, 30_000)

  test('WalletConnect, capability-33 firmware: the history and the observation say it was signed without the description', async () => {
    const { WalletConnectManager } = await import('../src/bun/walletconnect')
    // A throwaway key stands in for the device so the signer check passes; nothing is broadcast.
    const key = new Wallet('0x' + '22'.repeat(32))
    const sent: any[] = []
    const recorded: any[] = []
    const refused: unknown[][] = []
    const authenticated: unknown[] = []
    const cards: any[] = []
    const updates: any[] = []
    const manager: any = new WalletConnectManager({
      getEvmAddressInfo: () => ({ address: key.address, addressIndex: 0 }),
      getFirmwareVersion: () => '7.16.0',
      getDeviceCapabilities: () => CAPS_UNVERIFIED,
      getAdvancedModeEnabled: () => false,
      getEvmSimulationEndpoint: () => 'http://127.0.0.1:9/',
      recordClearSignObservation: () => 'observation',
      authenticateClearSignObservation: (...a: unknown[]) => { authenticated.push(a) },
      finalizeClearSignObservation: () => {},
      refuseClearSignObservationDefinition: (...a: unknown[]) => { refused.push(a) },
      recordSignedTx: (_chainId: number, _serialized: string, shown: any, signedMsg: any) => { recorded.push({ shown, signedMsg }) },
      requestSigningApproval: async (info: any) => { cards.push(info.id); return true },
      ethSignTx: async (m: any) => {
        sent.push(structuredClone(m))
        if (m.txMetadata) throw failure(9, FLAT)
        return { serialized: await key.signTransaction({ chainId: m.chainId, nonce: Number(m.nonce), gasLimit: m.gasLimit, gasPrice: m.gasPrice, to: m.to, value: m.value, data: m.data }) }
      },
      dismissSigning: () => {},
      updateSigning: (info: any) => { updates.push(structuredClone(info)) },
      log: () => {},
    } as any)
    const serialized = await manager.signTransaction({
      from: key.address, to: leg.tx.to, data: leg.tx.data, value: leg.tx.value,
      chainId: `0x${leg.tx.chainId.toString(16)}`, nonce: '0x7', gas: '0x7a120', gasPrice: '0x1',
    }, PATH, 'test-dapp', leg.tx.chainId, false)
    expect(typeof serialized).toBe('string')
    expect(sent.map((m) => Boolean(m.txMetadata))).toEqual([true, false])
    expect(recorded).toHaveLength(1)
    const { shown, signedMsg } = recorded[0]
    expect(signedMsg.txMetadata).toBeUndefined()
    expect(shown.certifiedEvmSchema).toBeUndefined()
    expect(shown.clearSignReport.protectionLevel).not.toBe('P4')
    expect(shown.clearSignReport.descriptor).toMatchObject({ source: 'none', authenticated: false })
    expect(signedTxReview(shown, signedMsg).signedHow).toBe('blind')
    expect(authenticated).toEqual([])
    expect(refused).toEqual([['observation', shown.clearSignReport.protectionLevel]])
    expect(cards).toHaveLength(1)
    expectBareCardOnScreen(cards[0], updates, shown.clearSignReport)
  }, 30_000)
})
