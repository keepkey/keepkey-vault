/**
 * POST /utxo/sign-transaction is validated before the approval card opens.
 *
 * A request the handler would refuse (bad path, bad multisig cosigner suffix,
 * wrong shape) used to open the approval card first and return 400 only after
 * the user approved, which teaches users to approve without reading. Now:
 *   - an invalid request is 400 with the handler's own message, and the card never opens,
 *     even with BTC multisig on (a bad cosigner suffix, as in the QA test on a real KeepKey);
 *   - multisig while the feature is off keeps its 403 "enable it" message;
 *   - a locked wallet is not asked to unlock for an invalid request;
 *   - a valid request still opens the card exactly once;
 *   - an empty body still gets the gate's probe error (rest-sign-gating.test.ts relies on it).
 *
 * The wallet and device transport are in memory.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { btcSignTx } from '@keepkey/hdwallet-keepkey/dist/bitcoin'
import type { BTCSignTxKK, BTCWallet } from '@keepkey/hdwallet-core'
import type { Transport } from '@keepkey/hdwallet-keepkey/dist/transport'
import { MessageType, TxAck, TxRequest } from '@keepkey/device-protocol/lib/messages_pb'
import { RequestType, OutputScriptType, TxOutputType, TxRequestDetailsType, TxRequestSerializedType } from '@keepkey/device-protocol/lib/types_pb'
import { utxoPreview } from '../src/shared/utxoPreview'


mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-utxo-preapproval-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { HttpError } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')
const S = await import('../src/bun/schemas')
const { validationErrorMessage } = await import('../src/bun/validate')
const { BTC_MULTISIG_SETTING, BTC_MULTISIG_DISABLED } = await import('../src/bun/btc-psbt/multisig-feature')

const H = 0x80000000
const BIP84 = [H + 84, H, H, 0, 0]
const output = { address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: '1000', addressType: 'spend' }
const input = (extra: Record<string, unknown> = {}) => ({ txid: 'a'.repeat(64), vout: 0, amount: '5000', scriptType: 'p2wpkh', addressNList: BIP84, ...extra })
const multisig = (suffix: number[]) => ({ m: 2, pubkeys: [{ xpub: 'xpub-a', addressNList: [0, 0] }, { xpub: 'xpub-b', addressNList: suffix }], signatures: ['', ''] })

beforeAll(() => { db.initDb() })
afterEach(() => { db.setSetting(BTC_MULTISIG_SETTING, '0') })
const multisigOn = () => db.setSetting(BTC_MULTISIG_SETTING, '1')
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

type Sign = (tx: BTCSignTxKK) => Promise<{ serializedTx: string; signatures: string[] }>
async function post(body: unknown, { locked = false, sign }: { locked?: boolean; sign?: Sign } = {}) {
  const state = { approvals: 0, signed: 0, card: undefined as ReturnType<typeof utxoPreview> }
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: false, isLocked: locked,
    getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.14.2', deviceId: 'utxo-preapproval' }),
    getCachedFeaturesSnapshot: () => undefined,
    wallet: { btcSignTx: async (tx: BTCSignTxKK) => { state.signed++; return sign!(tx) } },
  })
  const auth: any = {
    requireAuth: (req: Request) => {
      if (!req.headers.get('authorization')) throw new HttpError(401, 'Unauthorized')
      return { name: 'UTXO pre-approval test', url: 'https://wallet.example.invalid' }
    },
    extractBearerToken: (req: Request) => req.headers.get('authorization')?.replace(/^Bearer /, '') ?? null,
    validate: () => true,
    getAccount: () => undefined,
  }
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
    onSigningRequest: async (request: { rawRequestBody: unknown }) => {
      state.approvals++
      state.card = utxoPreview(request.rawRequestBody)
      return { approved: !!sign }
    },
    onSigningDismissed: () => {},
  } as any, '127.0.0.1')
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/utxo/sign-transaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as any, ...state }
  } finally { server.stop(true) }
}

describe('POST /utxo/sign-transaction before the approval card', () => {
  const hardenedSuffix = { coin: 'Bitcoin', inputs: [input({ scriptType: 'p2wsh', multisig: multisig([H, 0]) })], outputs: [output] }
  // Multisig cases run with BTC multisig on, as in the QA test on a real KeepKey.
  const invalid: [string, unknown, boolean?][] = [
    ['multisig on, a hardened cosigner suffix', hardenedSuffix, true],
    ['multisig on, a 9-level cosigner suffix', { coin: 'Bitcoin', inputs: [input({ scriptType: 'p2wsh', multisig: multisig([0, 0, 0, 0, 0, 0, 0, 0, 0]) })], outputs: [output] }, true],
    ['multisig on, a bad cosigner suffix on a change output', { coin: 'Bitcoin', inputs: [input()], outputs: [{ ...output, multisig: multisig([H]) }] }, true],
    ['an input path element of 2^32', { coin: 'Bitcoin', inputs: [input({ addressNList: [H + 84, H, H, 0, 2 ** 32] })], outputs: [output] }],
    ['a memo with a payment address', { inputs: [input()], outputs: [{ ...output, amount: '0', opReturnData: btoa('invoice') }] }],
    ['a payment with a derivation path', { inputs: [input()], outputs: [{ ...output, addressNList: BIP84 }] }],
    ['an amount that would lose precision on the wire', { inputs: [input()], outputs: [{ ...output, amount: '9007199254740993' }] }],
    ['no outputs', { coin: 'Bitcoin', inputs: [input()], outputs: [] }],
    ['inputs that are not a list', { coin: 'Bitcoin', inputs: 'all of them', outputs: [output] }],
    ['a memo beside the outputs of more than 80 bytes', { inputs: [input()], outputs: [output], opReturnData: 'é'.repeat(41) }],
    ['two different memos', { inputs: [input()], outputs: [output, { amount: '0', opReturnData: btoa('one') }], opReturnData: 'two' }],
    ['a memo beside the outputs that is not text', { inputs: [input()], outputs: [output], opReturnData: { type: 'Buffer', data: [61] } }],
  ]

  for (const [name, body, withMultisig] of invalid) {
    test(`${name}: 400 with the handler's message, and the card never opens`, async () => {
      if (withMultisig) multisigOn()
      const r = await post(body)
      expect(r.status).toBe(400)
      const parsed = S.UtxoSignTransactionRequest.safeParse(body)
      expect(parsed.success).toBe(false)
      expect(r.data.error).toBe(validationErrorMessage((parsed as any).error))
      expect(r.approvals).toBe(0)
      expect(r.signed).toBe(0)
    })
  }

  test('a valid request still opens the card once (rejected here, so nothing is signed)', async () => {
    const r = await post({ coin: 'Bitcoin', inputs: [input()], outputs: [output] })
    expect(r.approvals).toBe(1)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('Signing rejected by user')
    expect(r.signed).toBe(0)
  })

  for (const coin of [undefined, 'BitcoinCash']) {
    test(`the approval card lists every encoded payment and the memo (${coin ?? 'default coin'})`, async () => {
      const addresses = coin === 'BitcoinCash'
        ? ['qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a', 'qr95sy3j9xwd2ap32xkykttr4cvcu7as4y0qverfuy']
        : [output.address, '1BoatSLRHtKNngkdXEeobR76b53LETtpyT']
      const account = coin ? [H + 44, H + 145, H] : BIP84.slice(0, 3)
      const scriptType = coin ? 'p2pkh' : 'p2wpkh'
      const body = { coin, inputs: [input({ scriptType, addressNList: [...account, 0, 0] })], outputs: [
        { address: addresses[0], amount: '1000', opReturnData: null },
        { amount: '0', opReturnData: btoa('invoice 42') },
        { address: addresses[1], amount: '2000' },
        { addressNList: [...account, 1, 0], amount: '1800', scriptType, isChange: true },
      ] }
      // Request each current output from the pinned adapter just as a device
      // does. Decode its protobuf bytes independently of Vault's classifier.
      const outputs: TxOutputType[] = []
      const transport = {
        lockDuring: (fn: () => Promise<unknown>) => fn(),
        call: (messageType: number, message: TxAck) => {
          if (messageType === MessageType.MESSAGETYPE_TXACK) {
            const ack = TxAck.deserializeBinary(message.serializeBinary())
            outputs.push(...ack.getTx()!.getOutputsList())
          }
          const request = new TxRequest()
          if (outputs.length < body.outputs.length) {
            const details = new TxRequestDetailsType()
            details.setRequestIndex(outputs.length)
            request.setRequestType(RequestType.TXOUTPUT)
            request.setDetails(details)
          } else {
            request.setRequestType(RequestType.TXFINISHED)
            const serialized = new TxRequestSerializedType()
            serialized.setSignatureIndex(0)
            serialized.setSignature(Uint8Array.of(1))
            request.setSerialized(serialized)
          }
          return { message_enum: MessageType.MESSAGETYPE_TXREQUEST, proto: request }
        },
      }
      const supportedWallet = { btcSupportsCoin: () => true } as unknown as BTCWallet
      const r = await post(body, { sign: tx => btcSignTx(supportedWallet, transport as unknown as Transport, tx) })
      expect(r.status).toBe(200)
      expect(r.signed).toBe(1)
      expect(r.approvals).toBe(1)
      const payments = outputs.filter(out => out.getScriptType() === OutputScriptType.PAYTOADDRESS && out.hasAddress())
      expect(payments).toHaveLength(2)
      const ticker = coin ? 'BCH' : 'BTC'
      expect(r.card?.sends).toEqual(payments.map(payment => ({
        address: payment.getAddress(), amount: `${(payment.getAmount()! / 1e8).toFixed(8)} ${ticker}`,
      })))
      const memos = outputs.filter(out => out.getScriptType() === OutputScriptType.PAYTOOPRETURN)
      expect(memos).toHaveLength(1)
      expect(r.card?.memo).toBe(new TextDecoder().decode(memos[0].getOpReturnData_asU8()))
      expect(r.card?.change).toEqual([`0.00001800 ${ticker}`])
    })
  }

  // SwapKit, the released ShapeShift adapter and the Pioneer SDK put a swap memo beside the outputs, as plain text.
  // Desktop dropped it without a word, and the deposit was signed with no instructions.
  test('a memo beside the outputs is on the card and in the transaction, once', async () => {
    const memo = '=:ETH.ETH:0x73d0385F4d8E00C5e6504C6030F47BF6212736A8:12050496:keep:30'
    const asked: any[] = []
    const send = (outputs: unknown[], opReturnData?: unknown) => post({ coin: 'Bitcoin', inputs: [input()], outputs, opReturnData },
      { sign: async tx => { asked.push(tx); return { serializedTx: '00', signatures: [] } } })
    const memos = () => asked.at(-1).outputs.filter((o: any) => o.opReturnData).map((o: any) => atob(o.opReturnData))
    expect((await send([output], memo)).card?.memo).toBe(memo)
    expect(memos()).toEqual([memo])
    expect(asked.at(-1).outputs[0].address).toBe(output.address)
    expect(asked.at(-1).opReturnData).toBeUndefined()
    await send([output, { amount: '0', opReturnData: btoa(memo) }], memo)
    expect(memos()).toEqual([memo])
    for (const none of [undefined, null, '']) {
      await send([output], none)
      expect(asked.at(-1).outputs).toHaveLength(1)
    }
  })

  test('an input amount sent as a number reaches the signer as text, as it compares it with the previous transaction', async () => {
    const asked: any[] = []
    await post({ coin: 'Bitcoin', inputs: [input({ amount: 5000 }), input({ vout: 1 })], outputs: [output] },
      { sign: async tx => { asked.push(tx); return { serializedTx: '00', signatures: [] } } })
    expect(asked[0].inputs.map((i: any) => i.amount)).toEqual(['5000', '5000'])
  })

  test('multisig on, a valid multisig request still opens the card once', async () => {
    multisigOn()
    const r = await post({ coin: 'Bitcoin', inputs: [input({ scriptType: 'p2wsh', multisig: multisig([0, 5]) })], outputs: [output] })
    expect(r.approvals).toBe(1)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('Signing rejected by user')
  })

  test('multisig off: an invalid multisig request keeps the "enable it" 403, and the card never opens', async () => {
    const r = await post(hardenedSuffix)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe(BTC_MULTISIG_DISABLED)
    expect(r.approvals).toBe(0)
  })

  test('a locked wallet: an invalid request is 400 without asking to unlock; a valid one still needs the unlock', async () => {
    const bad = await post({ coin: 'Bitcoin', inputs: [input()], outputs: [] }, { locked: true })
    expect(bad.status).toBe(400)
    expect(bad.approvals).toBe(0)
    const good = await post({ coin: 'Bitcoin', inputs: [input()], outputs: [output] }, { locked: true })
    expect(good.status).toBe(423)
    expect(good.approvals).toBe(0)
  })

  test('an empty body keeps the gate\'s probe error, not a validation error', async () => {
    const r = await post({})
    expect(r.status).toBe(400)
    expect(r.data.error).toMatch(/^Missing signing payload/)
    expect(r.approvals).toBe(0)
  })
})
