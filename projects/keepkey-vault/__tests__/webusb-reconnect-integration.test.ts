/**
 * Exercise automatic reconnect with the real engine, hdwallet adapter,
 * transport and Node WebUSB delegate. Only the USB bus and endpoints are fake.
 * No native USB access, wallet files or network access.
 */
import { expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import { Adapter } from '@keepkey/hdwallet-keepkey'
import { TransportDelegate, type Device } from '@keepkey/hdwallet-keepkey-nodewebusb/dist/transport'
import { createReconnectBudget } from '../src/bun/device-timeout'
import { restRequest } from '../src/bun/device-gate'
import { backgroundDeviceRead, deviceOperationContext } from '../src/bun/device-operation'

mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), {
  getDeviceList: () => [{ deviceDescriptor: { idVendor: 0x2b24, idProduct: 2 } }],
}) }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({ getDevice: async () => undefined }) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/tmp/kk-reconnect-unused' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/kk-reconnect-unused' } }))
const { EngineController } = await import('../src/bun/engine-controller')

const T = Messages.MessageType
const INIT = T.MESSAGETYPE_INITIALIZE
const STATUS = T.MESSAGETYPE_GETFEATURES
const PING = T.MESSAGETYPE_PING
const SIGN = T.MESSAGETYPE_SIGNMESSAGE

function report(type: number, body: Uint8Array) {
  const data = Buffer.alloc(64)
  data.set([0x3f, 0x23, 0x23, type >> 8, type & 255, 0, 0, 0, body.length])
  data.set(body, 9)
  return data
}

function features(deviceId: string, unlocked = false) {
  const message = new Messages.Features()
  message.setDeviceId(deviceId)
  message.setInitialized(true)
  message.setPinProtection(true)
  message.setPinCached(unlocked)
  message.setMajorVersion(7)
  message.setMinorVersion(17)
  message.setPatchVersion(0)
  return report(T.MESSAGETYPE_FEATURES, message.serializeBinary())
}

type Completion = (error: Error | null, buffer: Buffer, actualLength: number) => void

/** One cached node-usb object, even across multiple adapter sessions. */
class CachedDevice {
  readonly vendorId = 0x2b24
  readonly productId = 2
  constructor(readonly serialNumber = 'FIXTURE') {}
  readonly configuration = {}
  readonly bus = { open: false, pending: false, prematureClose: 0, cancelled: 0, resets: 0 }
  readonly requests: number[] = []
  readonly pings: string[] = []
  readonly replies: Buffer[] = []
  readonly late: Buffer[] = []
  readonly silence: (number | null)[] = [] // null lets the next request through.
  onCancel?: () => void
  featuresId?: string
  holdConfirmation = false

  get opened() { return this.bus.open }
  async open() {
    if (this.opened || this.bus.pending) throw new Error('Old USB handle is still active')
    this.bus.open = true
  }
  async claimInterface() {}
  async close() {
    if (this.bus.pending) {
      this.bus.prematureClose++
      throw new Error("Can't close device with a pending request")
    }
    this.bus.open = false
  }
  async reset() {
    this.bus.resets++
    if (this.bus.pending) return new Promise<void>(() => {})
  }

  private receive(buffer: Buffer) {
    const type = buffer.readUInt16BE(3)
    this.requests.push(type)
    if (type === SIGN && this.holdConfirmation) {
      this.replies.push(report(T.MESSAGETYPE_BUTTONREQUEST, new Messages.ButtonRequest().serializeBinary()))
      return
    }
    const silent = this.silence[0] === type
    if (silent || this.silence[0] === null) this.silence.shift()
    const response = new Messages.Success()
    if (type === PING) {
      const nonce = Messages.Ping.deserializeBinary(buffer.subarray(9, 9 + buffer.readUInt32BE(5))).getMessage()!
      this.pings.push(nonce)
      response.setMessage(nonce)
    }
    const reply = type === INIT || type === STATUS
      ? features(silent ? 'STALE' : this.featuresId ?? this.serialNumber, type === STATUS && this.holdConfirmation)
      : report(T.MESSAGETYPE_SUCCESS, response.serializeBinary())
    if (silent) this.late.push(reply)
    else this.replies.push(...this.late.splice(0), reply)
  }

  // Mirror node-usb's WebUSBDevice transferAsync dispatch. Cancellation is
  // asynchronous: libusb still owns the buffer until the callback arrives.
  async transferIn(number: number, length: number) {
    const data = await this.getEndpoint(number | 0x80).transferAsync(length)
    return { status: 'ok', data: new DataView(Uint8Array.from(data as Buffer).buffer) }
  }
  async transferOut(number: number, data: ArrayBuffer) {
    const bytesWritten = await this.getEndpoint(number).transferAsync(Buffer.from(data))
    return { status: 'ok', bytesWritten }
  }
  getEndpoint(address: number) {
    const input = address === 0x81
    const makeTransfer = (_timeout: number, done: Completion) => {
      let pending: Buffer | undefined
      return {
        submit: (buffer: Buffer) => {
          if (!this.opened || this.bus.pending) throw new Error('Transfer outside its owning session')
          if (!input) this.receive(buffer)
          const reply = input ? this.replies.shift() : buffer
          if (!reply) {
            pending = buffer
            this.bus.pending = true
            return
          }
          if (input) buffer.set(reply)
          queueMicrotask(() => done(null, buffer, reply.length))
        },
        cancel: () => {
          if (!pending) throw new Error('No transfer to cancel')
          const buffer = pending
          pending = undefined
          setTimeout(() => {
            this.bus.pending = false
            this.bus.cancelled++
            this.onCancel?.()
            done(new Error('LIBUSB_TRANSFER_CANCELLED'), buffer, 0)
          }, 15)
          return true
        },
      }
    }
    return {
      address, direction: input ? 'in' : 'out', timeout: 0, makeTransfer,
      transferAsync: (arg: number | Buffer) => new Promise<number | Buffer>((resolve, reject) => {
        makeTransfer(0, (error, buf, n) => error ? reject(error) : resolve(input ? buf.subarray(0, n) : n))
          .submit(typeof arg === 'number' ? Buffer.alloc(arg) : arg)
      }),
    }
  }
}

function fixture() {
  const device = new CachedDevice()
  const nextDevices: CachedDevice[] = []
  const engine = new EngineController() as any
  engine.webUsbAdapter = Adapter.fromDelegate({
    async getDevice() { return (nextDevices.shift() ?? device) as unknown as Device },
    async getTransportDelegate(raw: Device) { return new TransportDelegate(raw) },
  }).useKeyring(engine.keyring)
  engine.timeoutReconnectDelayMs = 1 // Start reconnect before the cancellation callback arrives.
  const states: string[] = []
  engine.on('state-change', (state: { state: string }) => states.push(state.state))
  return { device, engine, states, nextDevices }
}

async function recovered(engine: any, device: CachedDevice, cancelled: number) {
  const deadline = Date.now() + 14_000
  while (engine.lastState !== 'needs_pin' && !engine.usbNeedsReplug && Date.now() < deadline) {
    await Bun.sleep(20)
  }
  expect(device.bus).toEqual({ open: true, pending: false, prematureClose: 0, cancelled, resets: 0 })
  expect(device.replies).toEqual([])
  expect(device.late).toEqual([])
  expect(engine.getDeviceState()).toMatchObject({ state: 'needs_pin', deviceId: device.serialNumber })
  expect(engine.getDeviceState().usbNeedsReplug).toBeFalsy()
}

for (const stage of ['pairing', 'post-pair']) {
  test(`a timed-out ${stage} Initialize drains its delayed Features before the automatic retry`, async () => {
    const { engine, device, states } = fixture()
    try {
      if (stage === 'post-pair') device.silence.push(null) // Adapter's Initialize succeeds first.
      device.silence.push(INIT)
      await engine.syncState()
      await recovered(engine, device, 1)
      expect(states).toContain('connected_unpaired')
      expect(states).not.toContain('error')
      const beforeRetry = stage === 'pairing' ? [INIT] : [INIT, INIT]
      expect(device.requests).toEqual([...beforeRetry, PING, INIT, INIT])
    } finally { engine.stop() }
  }, 25_000)
}

test('GetFeatures and a missed recovery ping both drain before reuse, only a fresh echo permits pairing', async () => {
  const { engine, device, states } = fixture()
  try {
    await engine.syncState()
    const old = engine.wallet.transport
    device.silence.push(STATUS, PING)
    await expect(old.call(STATUS, new Messages.GetFeatures(), { msgTimeout: 50 })).rejects.toThrow(/timed out/)
    expect(engine.wallet).toBeNull()
    await recovered(engine, device, 2)
    expect(states.slice(-2)).toEqual(['connected_unpaired', 'needs_pin'])
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, PING, INIT, INIT])
    expect(new Set(device.pings).size).toBe(2)
    expect(engine.wallet.transport).not.toBe(old)
    // A late close from the previous owner must leave the new session alone.
    await old.disconnect()
    const fresh = await engine.wallet.getFeatures()
    expect(fresh.deviceId).toBe('FIXTURE')
  } finally { engine.stop() }
}, 20_000)

test('automatic reconnect does not replay an interrupted signing command', async () => {
  const { engine, device } = fixture()
  try {
    await engine.syncState()
    device.silence.push(SIGN)
    await expect(engine.wallet.transport.call(SIGN, new Messages.SignMessage(), { msgTimeout: 50 })).rejects.toThrow(/timed out/)
    await recovered(engine, device, 1)
    expect(device.requests).toEqual([INIT, INIT, SIGN, PING, INIT, INIT])
  } finally { engine.stop() }
}, 20_000)

test('recovering on another KeepKey cannot clear the original device’s pending resync', async () => {
  const { engine, device, nextDevices } = fixture()
  const other = new CachedDevice('ALTERNATE')
  try {
    await engine.syncState()
    device.silence.push(STATUS)
    nextDevices.push(other)
    await expect(engine.wallet.transport.call(STATUS, new Messages.GetFeatures(), { msgTimeout: 50 })).rejects.toThrow(/timed out/)
    await recovered(engine, other, 0)
    expect(device.late).toHaveLength(1)
    // Both devices remained attached. Discovery now selects the first again.
    await engine.retryConnect()
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, INIT, INIT])
    await recovered(engine, device, 1)
  } finally { engine.stop() }
}, 20_000)

test('a GetFeatures timeout inside syncState respects an exhausted reconnect budget', async () => {
  const { engine, device } = fixture()
  try {
    await engine.syncState()
    // ClearSession invalidates hdwallet's cache so syncState must query the device.
    await engine.wallet.clearSession()
    engine.reconnectBudget = createReconnectBudget({ max: 0 })
    device.silence.push(STATUS)
    await engine.syncState()
    expect(device.requests).toEqual([INIT, INIT, T.MESSAGETYPE_CLEARSESSION, STATUS])
    expect(engine.getDeviceState().state).toBe('error')
    expect(engine.wallet).toBeNull()
    expect(engine.retryTimer).toBeNull()
  } finally { engine.stop() }
}, 10_000)

async function loseIdleStatus(engine: any, device: CachedDevice, ...missed: number[]) {
  await engine.syncState()
  // Model an unlocked session without running the portfolio or seed probes.
  engine.lastState = 'ready'
  engine.cachedFeatures.pinCached = true
  engine.resyncTimeoutMs = 80
  device.silence.push(STATUS, ...missed)
  await expect(engine.wallet.transport.call(STATUS, new Messages.GetFeatures(), { msgTimeout: 50 })).rejects.toThrow(/timed out/)
  expect(engine.wallet).toBeNull()
}

async function stopped(engine: any) {
  const deadline = Date.now() + 3500
  while (engine.lastState !== 'error' && Date.now() < deadline) await Bun.sleep(10)
  expect(engine.lastState).toBe('error')
  expect(engine.wallet).toBeNull()
  expect(engine.retryTimer).toBeNull()
  expect(engine.discoveryPollTimer).toBeNull()
}

test('an idle Features backlog drains before any new OUT and the new pairing requires a fresh echo', async () => {
  const { engine, device } = fixture()
  try {
    const fragment = Buffer.alloc(64)
    fragment[0] = 0x3f
    let drainedBeforePing = false
    device.onCancel = () => {
      if (device.bus.cancelled === 1) {
        // Only continuation frames survived the interrupted read.
        device.late.length = 0
        device.replies.push(fragment, fragment)
      } else if (device.bus.cancelled === 2) {
        drainedBeforePing = device.requests.at(-1) === STATUS && !device.replies.length
      }
    }
    await loseIdleStatus(engine, device)
    await recovered(engine, device, 2)
    expect(drainedBeforePing).toBe(true)
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, INIT, INIT])
  } finally { engine.stop() }
})

test('established silent device exhausts three automatic handshakes and manual Retry still checks the nonce', async () => {
  const { engine, device } = fixture()
  try {
    await loseIdleStatus(engine, device, PING, PING, PING)
    await stopped(engine)
    expect(engine.retryCount).toBe(3)
    expect(engine.reconnectBudget.remaining()).toBe(0)
    expect(engine.getSupportDiagnostics().firstError).toContain('while reconnecting')
    expect(device.bus).toMatchObject({ open: false, pending: false, prematureClose: 0, resets: 0 })
    await engine.syncState() // an incidental state refresh cannot bypass the stop
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, PING, PING])
    await engine.retryConnect()
    await recovered(engine, device, 5)
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, PING, PING, PING, INIT, INIT])
    expect(new Set(device.pings).size).toBe(4)
  } finally { engine.stop() }
})

test('the idle drain stops at a human prompt without issuing Ping, Cancel or Initialize', async () => {
  const { engine, device } = fixture()
  try {
    device.onCancel = () => device.replies.push(report(T.MESSAGETYPE_BUTTONREQUEST, new Uint8Array()))
    await loseIdleStatus(engine, device)
    await stopped(engine)
    expect(device.requests).toEqual([INIT, INIT, STATUS])
    expect(device.bus.open).toBe(false)
  } finally { engine.stop() }
})

test('a changed Features identity on the recovering handle is never published', async () => {
  const { engine, device, states } = fixture()
  try {
    await loseIdleStatus(engine, device)
    device.featuresId = 'CHANGED'
    await stopped(engine)
    expect(engine.getDeviceState().deviceId).toBeUndefined()
    expect(states.filter(s => s === 'needs_pin')).toHaveLength(1)
    expect(states).not.toContain('ready')
  } finally { engine.stop() }
})

test('a transport timeout during post-PIN identity verification retires the stale wallet', async () => {
  const { engine, device } = fixture()
  try {
    await engine.syncState()
    engine.promptPinActive = true
    engine.pinUnlock = { wallet: engine.wallet, checkingIdentity: true }
    engine.timeoutReconnectDelayMs = 60_000
    const type = T.MESSAGETYPE_GETPUBLICKEY
    device.silence.push(type)
    await expect(engine.wallet.transport.call(type, new Messages.GetPublicKey(), { msgTimeout: 50 })).rejects.toThrow(/timed out/)
    expect(engine.wallet).toBeNull()
    expect(engine.retryTimer).not.toBeNull()
    expect(device.requests).toEqual([INIT, INIT, type])
  } finally { engine.stop() }
})

async function waitForRecovery(engine: any) {
  const end = Date.now() + 2500
  while (engine.lastState === 'connected_unpaired' && Date.now() < end) await Bun.sleep(5)
  expect(engine.lastState).toBe('needs_pin')
}

test('held confirmation: a timed-out Desktop action cannot veto the new wallet Initialize', async () => {
  const { engine, device } = fixture()
  try {
    await engine.syncState()
    engine.lastState = 'ready'
    engine.cachedFeatures.pinCached = true
    engine.resyncTimeoutMs = 80
    device.holdConfirmation = true
    const ack = T.MESSAGETYPE_BUTTONACK
    device.silence.push(ack, PING)
    const transport = engine.wallet.transport
    // Exercise the real nested ButtonAck call with an accelerated human wait.
    const call = transport.call.bind(transport)
    transport.call = (type: number, message: unknown, options: any) =>
      call(type, message, type === ack ? { ...options, msgTimeout: 50 } : options)
    await expect(engine.withDeviceOperation(() => transport.call(SIGN, new Messages.SignMessage()),
      { origin: 'desktop', unlock: true, rejectIfBusy: true })).rejects.toThrow(/timed out/)
    await waitForRecovery(engine)
    expect(device.requests).toEqual([INIT, INIT, STATUS, SIGN, ack, T.MESSAGETYPE_CANCEL, PING, PING, INIT, INIT])
    expect(engine.wallet.transport).not.toBe(transport)
    expect(device.bus.prematureClose).toBe(0)
    expect(device.bus.resets).toBe(0)
  } finally { engine.stop() }
})

test('reconnection does not inherit the timed-out REST request or the background reader', async () => {
  const { engine, device } = fixture()
  try {
    await engine.syncState()
    const original = engine.wallet.transport
    const scopes: unknown[] = []
    engine.on('state-change', () => scopes.push([restRequest.getStore(), backgroundDeviceRead.getStore(), deviceOperationContext.getStore()]))
    device.silence.push(STATUS)
    let writes = 0
    const action = () => original.call(STATUS, new Messages.GetFeatures(), { msgTimeout: 50 })
    await expect(backgroundDeviceRead.run(true, () => restRequest.run({
      whileLocked: true, onDeviceWrite: () => { writes++ },
      assertCurrent: () => { if (engine.wallet?.transport !== original) throw new Error('retired requester') },
    }, action))).rejects.toThrow(/timed out/)
    await waitForRecovery(engine)
    expect(writes).toBe(1)
    expect(scopes.length).toBeGreaterThanOrEqual(2)
    expect(scopes.every(entry => (entry as unknown[]).every(v => v === undefined))).toBe(true)
    expect(device.requests).toEqual([INIT, INIT, STATUS, PING, INIT, INIT])
  } finally { engine.stop() }
})

test('an expired button on the first device cannot send Cancel to a different USB handle', async () => {
  const { engine, device, nextDevices } = fixture()
  const other = new CachedDevice('OTHER')
  try {
    await engine.syncState()
    engine.lastState = 'ready'
    engine.cachedFeatures.pinCached = true
    engine.desktopOperation = { wallet: engine.wallet, dispatched: true }
    nextDevices.push(other)
    engine.handleTransportTimeout(engine.wallet.transport, { request: 'BUTTONACK', message: 'timed out' })
    await waitForRecovery(engine)
    expect(device.requests).toEqual([INIT, INIT])
    expect(other.requests).toEqual([PING, INIT, INIT])
    expect(engine.getDeviceState().deviceId).toBe('OTHER')
  } finally { engine.stop() }
})

for (const path of ['WebUSB', 'HID']) {
  test(`a different KeepKey with an open prompt cannot be cancelled or initialized via ${path}`, async () => {
    const { engine, device, nextDevices } = fixture()
    const other = new CachedDevice('OTHER')
    try {
      await engine.syncState()
      engine.lastState = 'ready'
      engine.cachedFeatures.pinCached = true
      engine.desktopOperation = { wallet: engine.wallet, dispatched: true }
      other.replies.push(report(T.MESSAGETYPE_BUTTONREQUEST, new Messages.ButtonRequest().serializeBinary()))
      nextDevices.push(other)
      if (path === 'HID') {
        engine.hidAdapter = engine.webUsbAdapter
        engine.webUsbAdapter = { getDevice: async () => undefined }
      }
      engine.handleTransportTimeout(engine.wallet.transport, { request: 'BUTTONACK', message: 'timed out' })
      const deadline = Date.now() + 2000
      while (engine.lastState === 'connected_unpaired' && !engine.retryCount && Date.now() < deadline) await Bun.sleep(5)
      expect(other.requests).toEqual([PING])
      expect(device.requests).toEqual([INIT, INIT])
      expect(other.bus.open).toBe(false)
      await stopped(engine)
    } finally { engine.stop() }
  })
}
