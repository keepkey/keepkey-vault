/** Real EngineController + hdwallet signer/transport; scripted memory-only wire.
 * Run in isolation because native device adapters are mocked before import. */
import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { deviceOperationContext } from '../src/bun/device-operation'
import * as core from '@keepkey/hdwallet-core'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import * as Ethereum from '@keepkey/device-protocol/lib/messages-ethereum_pb'
import { Transport, create, type TransportDelegate } from '@keepkey/hdwallet-keepkey'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('usb', () => ({ usb: new EventEmitter() }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/tmp/kk-desktop-cancellation-unused' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/kk-desktop-cancellation-unused' } }))
const { EngineController } = await import('../src/bun/engine-controller')
const { restRequest } = await import('../src/bun/device-gate')

const T = Messages.MessageType
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}
const sleep = (ms = 2) => new Promise(resolve => setTimeout(resolve, ms))
async function until(check: () => boolean) {
  const end = Date.now() + 2000
  while (!check() && Date.now() < end) await sleep()
  expect(check()).toBe(true)
}
const signParams = { addressNList: [0x8000002c, 0x8000003c, 0x80000000, 0, 0], message: '0x6869' }
const desktopOptions = { origin: 'desktop' as const, unlock: true, rejectIfBusy: true }

class MemoryKeepKey implements TransportDelegate {
  readonly received: number[] = []
  private replies: Uint8Array[] = []
  private open = true
  holdSign = false
  rejectOnCancel = false
  constructor(readonly deviceId = 'synthetic-a') {}
  async isOpened() { return this.open }
  async getDeviceID() { return this.deviceId }
  async connect() {}
  async tryConnectDebugLink() { return false }
  async disconnect() { this.open = false }
  reply(type: number, message: { serializeBinary(): Uint8Array }) {
    const payload = message.serializeBinary()
    const frame = new Uint8Array(8 + payload.length)
    frame.set([0x23, 0x23, type >> 8, type & 255])
    new DataView(frame.buffer).setUint32(4, payload.length)
    frame.set(payload, 8)
    for (let offset = 0; offset < frame.length; offset += 63) {
      const packet = new Uint8Array(64)
      packet[0] = 0x3f
      packet.set(frame.slice(offset, offset + 63), 1)
      this.replies.push(packet)
    }
  }
  requestButton() { this.reply(T.MESSAGETYPE_BUTTONREQUEST, new Messages.ButtonRequest()) }
  finishSign() {
    const signature = new Ethereum.EthereumMessageSignature()
    signature.setAddress(new Uint8Array(20).fill(0x11))
    signature.setSignature(new Uint8Array(65).fill(0x22))
    this.reply(T.MESSAGETYPE_ETHEREUMMESSAGESIGNATURE, signature)
  }
  async writeChunk(packet: Uint8Array) {
    const type = (packet[3] << 8) | packet[4]
    this.received.push(type)
    if (type === T.MESSAGETYPE_GETFEATURES) {
      const features = new Messages.Features()
      features.setMajorVersion(7); features.setMinorVersion(17); features.setPatchVersion(0)
      features.setInitialized(true); features.setDeviceId(this.deviceId)
      this.reply(T.MESSAGETYPE_FEATURES, features)
    } else if (type === T.MESSAGETYPE_ETHEREUMSIGNMESSAGE && !this.holdSign) this.finishSign()
    else if (type === T.MESSAGETYPE_CANCEL && this.rejectOnCancel) {
      const refusal = new Messages.Failure()
      refusal.setCode(4)
      refusal.setMessage('Action cancelled')
      this.reply(T.MESSAGETYPE_FAILURE, refusal)
    }
    // ButtonAck is deliberately held until finishSign(), like a physical button.
  }
  async readChunk() {
    while (this.open) {
      const next = this.replies.shift()
      if (next) return next
      await sleep()
    }
    throw new Error('Synthetic transport closed')
  }
}

async function fixture() {
  const device = new MemoryKeepKey()
  const transport = await Transport.create(new core.Keyring(), device)
  const wallet = create(transport)
  const engine = new EngineController()
  Object.assign(engine, { wallet, activeTransport: 'webusb', lastState: 'ready', seedEthAddress: 'seed-a',
    cachedFeatures: { initialized: true, deviceId: device.deviceId, majorVersion: 7, minorVersion: 17, patchVersion: 0 } })
  ;(engine as any).attachTransportListeners()
  return { engine, device, transport, wallet }
}

describe('Desktop cancellation fences future device dispatch', () => {
  // Opt in with KK_EMU_DYLIB. The signer uses an invented outpoint on an
  // in-memory emulator. No button approval, USB device or broadcaster.
  if (process.env.KK_EMU_DYLIB) test('firmware cancels display and Litecoin payment prompts and accepts the next request', async () => {
    const { EmuHarness } = await import('../tests/emulator/harness')
    const h = new EmuHarness(true)
    try {
      await h.boot()
      await h.connect()
      expect((await h.getFeatures()).initialized).toBe(false)
      await h.loadSeed(Array(12).fill('all').join(' '))
      const wallet = h.wallet!
      const features = await h.getFeatures()
      const engine = new EngineController()
      Object.assign(engine, { wallet, activeTransport: 'emulator', lastState: 'ready', cachedFeatures: features, seedEthAddress: 'fixture' })
      ;(engine as any).attachTransportListeners()
      const prompts = {
        display: () => wallet.btcGetAddress({
          addressNList: [0x8000002c, 0x80000002, 0x80000000, 0, 0],
          coin: 'Litecoin', scriptType: core.BTCInputScriptType.SpendAddress, showDisplay: true,
        }),
        payment: () => wallet.btcSignTx({
          coin: 'Litecoin',
          inputs: [{
            txid: '42'.repeat(32), vout: 0, amount: '25001000',
            addressNList: [0x80000054, 0x80000002, 0x80000000, 0, 0],
            scriptType: core.BTCInputScriptType.SpendWitness,
          }],
          outputs: [{ address: 'ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9', amount: '25000000' }],
        }),
      }
      for (const [swapQuoteId, request] of Object.entries(prompts)) for (const delay of [0, 150]) {
        const shown = deferred()
        engine.once('button-request', shown.resolve)
        const pending = engine.withDeviceOperation(request, { ...desktopOptions, swapQuoteId }).then(() => 'confirmed',
          (e: any) => e?.message?.message ?? e?.message ?? String(e))
        await Promise.race([shown.promise, pending.then(reason => { throw new Error(reason) })])
        if (delay) await sleep(delay)
        expect(engine.cancelDesktopDeviceOperation(swapQuoteId)).toBe(true)
        expect(await pending).toMatch(/cancel/i)
        expect((await wallet.getFeatures()).deviceId).toBe(features.deviceId)
      }
    } finally { h.shutdown() }
  }, 30000)

  test('a late cancel cannot claim to recall a submission in progress', async () => {
    const { engine } = await fixture()
    await engine.withDeviceOperation(async () => {
      const owner = deviceOperationContext.getStore()!
      owner.setBroadcasting!(true)
      expect(engine.cancelDesktopDeviceOperation('active')).toBe(false)
      owner.assertCurrent()
      owner.setBroadcasting!(false)
      expect(engine.cancelDesktopDeviceOperation()).toBe(false)
      expect(engine.cancelDesktopDeviceOperation('active')).toBe(true)
      expect(() => owner.assertCurrent()).toThrow('cancelled')
    }, { ...desktopOptions, swapQuoteId: 'active' })
  })

  for (const timing of ['before button', 'during button', 'flag cleared'] as const) {
    test(`swap cancellation ${timing} sends one Cancel and drains the original reader`, async () => {
      const { engine, wallet, device, transport } = await fixture()
      device.holdSign = true
      device.rejectOnCancel = true
      const work = engine.withDeviceOperation(() => wallet.ethSignMessage(signParams),
        { ...desktopOptions, swapQuoteId: 'current' }).then(() => 'signed', () => 'rejected')
      try {
        await until(() => device.received.includes(T.MESSAGETYPE_ETHEREUMSIGNMESSAGE))
        if (timing === 'before button') expect(engine.cancelDesktopDeviceOperation('current')).toBe(true)
        device.requestButton()
        await until(() => device.received.includes(T.MESSAGETYPE_BUTTONACK))
        if (timing === 'flag cleared') transport.userActionRequired = false
        if (timing !== 'before button') expect(engine.cancelDesktopDeviceOperation('current')).toBe(true)
        await until(() => device.received.includes(T.MESSAGETYPE_CANCEL))
        expect(await work).toBe('rejected')
        expect(device.received.slice(-2)).toEqual([T.MESSAGETYPE_BUTTONACK, T.MESSAGETYPE_CANCEL])
        expect((await wallet.getFeatures()).majorVersion).toBe(7)
      } finally { await device.disconnect(); await work }
    })
  }

  test('Cancel for a waiting swap never dismisses the active owner', async () => {
    const { engine, wallet, device } = await fixture()
    device.holdSign = true
    const work = engine.withDeviceOperation(() => wallet.ethSignMessage(signParams), { ...desktopOptions, swapQuoteId: 'active' })
    await until(() => device.received.includes(T.MESSAGETYPE_ETHEREUMSIGNMESSAGE))
    device.requestButton()
    await until(() => device.received.includes(T.MESSAGETYPE_BUTTONACK))
    const cancelled = engine.cancelDesktopDeviceOperation('other')
    device.finishSign()
    await work
    expect(cancelled).toBe(false)
    expect(device.received).not.toContain(T.MESSAGETYPE_CANCEL)
  })

  test('Cancel during asynchronous preflight prevents the real hdwallet sign write', async () => {
    const { engine, wallet, device } = await fixture()
    const entered = deferred(), preflight = deferred()
    const work = engine.withDeviceOperation(async () => {
      entered.resolve(); await preflight.promise
      return wallet.ethSignMessage(signParams)
    }, desktopOptions)
    const outcome = work.then(value => value, error => error)
    await entered.promise
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    preflight.resolve()
    const result = await outcome
    expect(device.received).toEqual([T.MESSAGETYPE_GETFEATURES])
    expect(result).toMatchObject({ status: 499 })
  })

  test('an earlier admitted read does not authorize a sign started after Cancel', async () => {
    const { engine, wallet, device } = await fixture()
    const entered = deferred(), preflight = deferred()
    const work = engine.withDeviceOperation(async () => {
      await wallet.getFeatures()
      entered.resolve(); await preflight.promise
      return wallet.ethSignMessage(signParams)
    }, desktopOptions)
    const outcome = work.then(value => value, error => error)
    await entered.promise
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    preflight.resolve()
    const result = await outcome
    expect(device.received).toEqual([T.MESSAGETYPE_GETFEATURES, T.MESSAGETYPE_GETFEATURES])
    expect(result).toMatchObject({ status: 499 })
  })

  test('a later lockDuring block gets a fresh admission check', async () => {
    const { engine, transport, device } = await fixture()
    const entered = deferred(), preflight = deferred()
    const work = engine.withDeviceOperation(async () => {
      await transport.lockDuring(() => transport.call(T.MESSAGETYPE_GETFEATURES, new Messages.GetFeatures(), { omitLock: true }))
      entered.resolve(); await preflight.promise
      return transport.lockDuring(() => transport.call(T.MESSAGETYPE_ETHEREUMSIGNMESSAGE, new Ethereum.EthereumSignMessage(), { omitLock: true }))
    }, desktopOptions)
    const outcome = work.then(value => value, error => error)
    await entered.promise
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    preflight.resolve()
    const result = await outcome
    expect(device.received).toEqual([T.MESSAGETYPE_GETFEATURES, T.MESSAGETYPE_GETFEATURES])
    expect(result).toMatchObject({ status: 499 })
  })

  test('an admitted signing exchange drains its automatic ack before a separate REST owner enters', async () => {
    const { engine, wallet, device } = await fixture()
    device.holdSign = true
    const work = engine.withDeviceOperation(() => wallet.ethSignMessage(signParams), desktopOptions)
    await until(() => device.received.includes(T.MESSAGETYPE_ETHEREUMSIGNMESSAGE))
    // The first write is already on the wire; the button request has not arrived.
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    let restEntered = false
    const rest = restRequest.run({ whileLocked: false }, async () => {
      const release = await engine.acquireDeviceOperation()
      try { restEntered = true; await wallet.getFeatures() } finally { release() }
    })
    device.requestButton()
    await until(() => device.received.includes(T.MESSAGETYPE_BUTTONACK))
    expect(restEntered).toBe(false)
    await expect(engine.withDeviceOperation(async () => {}, desktopOptions)).rejects.toMatchObject({ status: 409 })
    device.finishSign()
    expect((await work).signature).toBe('0x' + '22'.repeat(65))
    await rest
    expect(restEntered).toBe(true)
    expect(device.received.filter(type => type === T.MESSAGETYPE_CANCEL)).toHaveLength(0)
  })

  test('a protocol reply cannot admit a cancelled action into a new raw signing flow', async () => {
    const { engine, transport, device } = await fixture()
    const entered = deferred(), preflight = deferred()
    const work = engine.withDeviceOperation(async () => {
      entered.resolve(); await preflight.promise
      await transport.call(T.MESSAGETYPE_BUTTONACK, new Messages.ButtonAck(), { omitLock: true, noWait: true })
      return transport.call(T.MESSAGETYPE_ETHEREUMSIGNMESSAGE, new Ethereum.EthereumSignMessage(), { omitLock: true })
    }, desktopOptions)
    const outcome = work.then(value => value, error => error)
    await entered.promise
    engine.cancelDesktopDeviceOperation(); preflight.resolve()
    const result = await outcome
    expect(device.received).toEqual([T.MESSAGETYPE_GETFEATURES, T.MESSAGETYPE_BUTTONACK])
    expect(result).toMatchObject({ status: 499 })
  })

  test.each(['wallet', 'deviceId', 'seed'] as const)('a retired %s cannot start signing after asynchronous preparation', async retired => {
    const { engine, device } = await fixture()
    const entered = deferred(), preflight = deferred()
    const work = engine.withDeviceOperation(async () => {
      entered.resolve(); await preflight.promise
      return engine.wallet!.ethSignMessage(signParams)
    }, desktopOptions)
    const outcome = work.then(value => value, error => error)
    await entered.promise
    let replacement: MemoryKeepKey | undefined
    if (retired === 'wallet') {
      replacement = new MemoryKeepKey('synthetic-b')
      const transport = await Transport.create(new core.Keyring(), replacement)
      Object.assign(engine, { wallet: create(transport), cachedFeatures: { deviceId: replacement.deviceId }, seedEthAddress: 'seed-b' })
      ;(engine as any).attachTransportListeners()
    } else if (retired === 'deviceId') (engine as any).cachedFeatures.deviceId = 'synthetic-b'
    else (engine as any).seedEthAddress = 'seed-b'
    preflight.resolve()
    const result = await outcome
    expect(device.received).toEqual([T.MESSAGETYPE_GETFEATURES])
    expect(replacement?.received ?? []).toEqual([])
    expect(result).toMatchObject({ status: 409 })
  })
})
