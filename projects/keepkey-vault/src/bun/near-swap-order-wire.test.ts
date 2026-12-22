import { expect, test } from 'bun:test'
import { Keyring } from '@keepkey/hdwallet-core'
import { KeepKeyHDWallet, Transport } from '@keepkey/hdwallet-keepkey'
import { Failure, GetFeatures, Success } from '@keepkey/device-protocol/lib/messages_pb'
import { EthereumSignTx, EthereumTxRequest } from '@keepkey/device-protocol/lib/messages-ethereum_pb'
import { ZcashTransparentAck, ZcashTransparentSigned, ZcashSignedPCZT } from '@keepkey/device-protocol/lib/messages-zcash_pb'
import { encodeNearSwapOrder, withNearSwapOrder, type NearSwapOrderProof } from './near-swap-order-wire'
import { deviceOperationContext } from './device-operation'
import { gateRestWrites, guardInputWait } from './device-gate'
import { watchTransportTimeouts } from './device-timeout'
import { buildCertificationRequest, type AddressBookCertification } from './addressbook-clearsign'
import { installNativeContactProof, nativeContactProof } from './native-contact-proof'
// @ts-ignore CJS dependency
import bs58check from 'bs58check'
import fixture from '../../zcash-cli/tests/fixtures/transparent-nu7-request.json'

function proof(): NearSwapOrderProof {
  return {
    managerSignature: new Uint8Array(64).fill(0xa5), projection: new TextEncoder().encode('{}'),
    payoutAddressN: [0x8000002c, 0x80000085, 0x80000000, 0, 0], payoutScriptType: 0,
    refundAddressN: [0x8000002c, 0x8000003c, 0x80000000, 0, 0], refundScriptType: 0,
  }
}

test('1714 matches protoc --encode=NearSwapOrder from device-protocol c5bf9706, including both explicit zero script types', () => {
  expect(Buffer.from(encodeNearSwapOrder(proof())).toString('hex')).toBe(
    '08011240' + 'a5'.repeat(64) + '1a027b7d2211ac8080800885818080088080808008000028003211ac80808008bc80808008808080800800003800')
  const { managerSignature, projection } = proof()
  expect(Buffer.from(encodeNearSwapOrder({ managerSignature, projection })).toString('hex')).toBe('08011240' + 'a5'.repeat(64) + '1a027b7d')
  expect(() => encodeNearSwapOrder({ ...proof(), projection: new Uint8Array(1536) })).not.toThrow()
})

test('invalid wire fields fail before a device exchange', () => {
  for (const invalid of [
    { managerSignature: new Uint8Array(63) }, { managerSignature: new Uint8Array(65) },
    { projection: new Uint8Array(0) }, { projection: new Uint8Array(1537) },
    { payoutAddressN: Array(9).fill(1) }, { payoutAddressN: [1.5] }, { payoutAddressN: [2 ** 32] },
    { refundAddressN: [-1] }, { refundAddressN: Array(3) }, { payoutScriptType: 2 }, { refundScriptType: -1 },
  ]) expect(() => encodeNearSwapOrder({ ...proof(), ...invalid })).toThrow('Invalid NEAR 1Click')
})

// Real hdwallet framing, locks, error mapping and PCZT requests. Only synthetic
// single-packet replies are scripted. There is no USB or network delegate.
function device(onOrder?: () => void, response = 2) {
  const frames: { type: number; body: Buffer }[] = []
  let pending: number[] = []
  const queue: Uint8Array[] = []
  function reply(type: number, message: { serializeBinary(): Uint8Array }) {
    const body = message.serializeBinary()
    const b = Buffer.alloc(64)
    b.set([0x3f, 0x23, 0x23])
    b.writeUInt16BE(type, 3)
    b.writeUInt32BE(body.length, 5)
    b.set(body, 9)
    queue.push(new Uint8Array(b))
  }
  const transport = new Transport(new Keyring(), {
    isOpened: async () => true, getDeviceID: async () => 'synthetic', connect: async () => {}, disconnect: async () => {},
    async writeChunk(chunk: Uint8Array) {
      pending.push(...chunk.slice(1))
      const frame = Buffer.from(pending)
      const size = frame.readUInt32BE(4)
      if (pending.length < 8 + size) return
      const type = frame.readUInt16BE(2)
      frames.push({ type, body: frame.subarray(8, 8 + size) })
      pending = []
      if (type === 1714) {
        onOrder?.()
        if (response === 3) {
          const cancelled = new Failure()
          cancelled.setCode(4)
          return reply(3, cancelled)
        }
        return reply(response, new Success())
      }
      if (type === 58) return reply(59, new EthereumTxRequest())
      if (type === 1300 || type === 1310) {
        const ack = new ZcashTransparentAck()
        if (type === 1300) ack.setNextOutputIndex(0)
        else ack.setNextInputIndex(0)
        return reply(1311, ack)
      }
      if (type === 1306) {
        const signatures = new ZcashTransparentSigned()
        signatures.setSignaturesList([Uint8Array.of(0x30, 0x01)])
        reply(1307, signatures)
        return reply(1303, new ZcashSignedPCZT())
      }
      if (type === 55) return reply(2, new Success())
      throw new Error('Unexpected test request ' + type)
    },
    async readChunk() {
      const next = queue.shift()
      if (!next) throw new Error('Unexpected test read')
      return next
    },
  })
  return { frames, wallet: new KeepKeyHDWallet(transport), types: () => frames.map(f => f.type) }
}

// The SDK and generated messages use different google-protobuf declarations.
const signEth = (w: Parameters<typeof withNearSwapOrder>[0]) => w.transport.call(58, new EthereumSignTx(), { msgTimeout: 1000 })
const features = (w: Parameters<typeof withNearSwapOrder>[0]) => w.transport.call(55, new GetFeatures(), {})
const ethOrder = () => ({ ...proof(), signingMessage: 58 as const })

function pcztRequest() {
  const input = fixture.transparent_inputs[0]
  return {
    ...fixture, transparent_outputs: [fixture.transparent_outputs[0]],
    transparent_inputs: [{ index: 0, addressNList: input.address_path, prevoutTxid: input.prevout_txid,
      prevoutIndex: input.prevout_index, sequence: input.sequence, amount: input.amount, scriptPubkey: input.script_pubkey }],
  }
}

test('PCZT follows 1714 immediately, keeps the SDK input/output exchange and drains both final replies', async () => {
  const d = device()
  const originalCall = d.wallet.transport.call
  const request = pcztRequest()
  const result = await withNearSwapOrder(d.wallet, proof(), w => w.zcashSignPczt(request, ''))
  expect((result as any)._transparentSignatures).toEqual(['3001'])
  expect(d.types()).toEqual([1714, 1300, 1310, 1306])
  expect(d.wallet.transport.call).toBe(originalCall)
  expect(d.frames[0].body).toEqual(Buffer.from(encodeNearSwapOrder(proof())))
})

test('a matching native contact cannot insert metadata between order and PCZT under Vault guards', async () => {
  const d = device()
  const request = pcztRequest()
  const address = bs58check.encode(Buffer.from('1cb8' + request.transparent_outputs[0].script_pubkey.slice(6, 46), 'hex'))
  const contacts = [{ network: 'bip122:00040fe8ec8471911baa1db1266ea15d', destinationType: 4,
    destination: Buffer.from(address).toString('hex'), label: 'Synthetic deposit' }]
  const certificate: AddressBookCertification = {
    version: 1, revision: 1, contacts, root: buildCertificationRequest(contacts, 1).root.toString('hex'),
    signature: '55'.repeat(64), publicKey: '02' + '44'.repeat(32), certifiedAt: 1,
  }
  expect(nativeContactProof(certificate, [request], 'zcashSignPczt')).toBeDefined()
  installNativeContactProof(d.wallet, () => ({ enabled: true, passphrase: false, capabilities: [32, 38], certificate }))
  const transport = d.wallet.transport
  watchTransportTimeouts(transport, () => { throw new Error('unexpected timeout') })
  gateRestWrites(transport, () => ({ wipeInProgress: false, wipeOnReconnect: false, locked: false }))
  guardInputWait(transport)
  const original = d.wallet.zcashSignPczt
  await withNearSwapOrder(d.wallet, proof(), w => w.zcashSignPczt(request, ''))
  expect(d.types()).toEqual([1714, 1300, 1310, 1306])
  expect(d.wallet.zcashSignPczt).toBe(original)
})

test('an unrelated feature read queues behind 1714 and EthereumSignTx on the real transport', async () => {
  let other: Promise<unknown> | undefined
  const d = device(() => { other = features(d.wallet) })
  const atSend: number[][] = []
  const result = await withNearSwapOrder(d.wallet, { ...ethOrder(), sent: () => atSend.push(d.types()) }, signEth)
  expect(atSend).toEqual([[]])
  expect(result.message_enum).toBe(59)
  await other
  expect(d.types()).toEqual([1714, 58, 55])
})

test('a mismatched signing command, feature read or missing request never preloads an order', async () => {
  const d = device()
  await expect(withNearSwapOrder(d.wallet, proof(), signEth)).rejects.toThrow('Unexpected device')
  await expect(withNearSwapOrder(d.wallet, ethOrder(), features)).rejects.toThrow('Unexpected device')
  await expect(withNearSwapOrder(d.wallet, proof(), async () => undefined)).rejects.toThrow('Unexpected device')
  expect(d.types()).toEqual([])
})

test('only an explicit Success authorizes signing and device cancellation propagates', async () => {
  const wrong = device(undefined, 59)
  await expect(withNearSwapOrder(wrong.wallet, ethOrder(), signEth)).rejects.toThrow('did not accept')
  expect(wrong.types()).toEqual([1714])
  const rejected = device(undefined, 3)
  await expect(withNearSwapOrder(rejected.wallet, ethOrder(), signEth)).rejects.toThrow()
  expect(rejected.types()).toEqual([1714])
})

test('a cancelled operation or expired order stops before the signing message', async () => {
  const abort = new AbortController()
  const d = device(() => abort.abort(new Error('cancelled operation')))
  await expect(withNearSwapOrder(d.wallet, { ...ethOrder(), signal: abort.signal }, signEth)).rejects.toThrow('cancelled operation')
  expect(d.types()).toEqual([1714])
  let expired = false
  const stale = device(() => { expired = true })
  const assertCurrent = () => { if (expired) throw new Error('expired order') }
  await expect(withNearSwapOrder(stale.wallet, { ...ethOrder(), assertCurrent }, signEth)).rejects.toThrow('expired order')
  expect(stale.types()).toEqual([1714])
  const retired = device()
  await expect(deviceOperationContext.run({ assertCurrent }, () => withNearSwapOrder(retired.wallet, ethOrder(), signEth))).rejects.toThrow('expired order')
  expect(retired.types()).toEqual([])
})

test('the protected wallet cannot issue a second signing start or be reused outside its lock', async () => {
  const d = device()
  let saved!: KeepKeyHDWallet
  await expect(withNearSwapOrder(d.wallet, ethOrder(), async w => {
    saved = w
    await signEth(w)
    return signEth(w)
  })).rejects.toThrow('Unexpected device')
  await expect(signEth(saved)).rejects.toThrow('Unexpected device')
  expect(d.types()).toEqual([1714, 58])
})
