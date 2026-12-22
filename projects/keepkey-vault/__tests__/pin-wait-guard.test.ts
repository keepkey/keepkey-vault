/**
 * Nothing but the answer reaches a KeepKey waiting for its PIN or passphrase.
 *
 * What firmware does with anything else in that wait (raw wire, 2026-11-06):
 *  - 7.17 (alpha + #1042/#1043 dylib): Failure 1 and the wait ENDS. A correct
 *    PinMatrixAck sent next gets "Unexpected message": the PIN is lost.
 *  - 7.16 (dylib): non-tiny messages get Failure 1 "Unknown message" and the wait
 *    CONTINUES; another wait's ack is ignored (pin_sm.c default: break). The
 *    request reading the wait takes that Failure as its reply while the device
 *    still waits.
 * Dev log 2026-11-06: an unlock request queued behind a seed-fingerprint
 * request that was waiting on the PIN landed in that wait every 240 s.
 *
 * The device here is scripted to behave like either firmware; hdwallet's
 * Transport and the engine are real. activeTransport is a hardware one unless
 * a test says otherwise: the guard and the PIN Cancel apply to USB/HID too.
 *
 * Run: bun test __tests__/pin-wait-guard.test.ts
 */
import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as core from '@keepkey/hdwallet-core'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import { Transport, create, type TransportDelegate } from '@keepkey/hdwallet-keepkey'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
const usbBus = Object.assign(new EventEmitter(), { getDeviceList: () => [] })
mock.module('usb', () => ({ usb: usbBus }))
const pinTestDir = mkdtempSync(join(tmpdir(), 'kk-pin-history-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: pinTestDir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: pinTestDir } }))

const { DEVICE_AWAITING_INPUT_MESSAGE, awaitingInput, guardInputWait, restRequest } = await import('../src/bun/device-gate')
const db = await import('../src/bun/db')
const { EngineController } = await import('../src/bun/engine-controller')
const { backgroundDeviceRead } = await import('../src/bun/device-operation')
const { wipeOwningDevice } = await import('../src/bun/device-wipe')

const T = Messages.MessageType
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const TINY = new Set<number>([T.MESSAGETYPE_PINMATRIXACK, T.MESSAGETYPE_PASSPHRASEACK, T.MESSAGETYPE_BUTTONACK,
  T.MESSAGETYPE_CANCEL, T.MESSAGETYPE_INITIALIZE])

function frame(type: number, body: Uint8Array = new Uint8Array()): Uint8Array {
  const f = new Uint8Array(64)
  f.set([0x3f, 0x23, 0x23, type >> 8, type & 255, 0, 0, 0, body.length])
  f.set(body, 9)
  return f
}
const failure = (code: Parameters<Messages.Failure['setCode']>[0], message: string) => {
  const m = new Messages.Failure(); m.setCode(code); m.setMessage(message)
  return frame(T.MESSAGETYPE_FAILURE, m.serializeBinary())
}
const features = (f: Partial<Messages.Features.AsObject> = {}) => {
  const m = new Messages.Features(); m.setMajorVersion(7); m.setMinorVersion(f.minorVersion ?? 17); m.setPatchVersion(f.patchVersion ?? 0); m.setInitialized(f.initialized ?? true)
  if (f.deviceId) m.setDeviceId(f.deviceId)
  if (f.wipeCodeProtection !== undefined) m.setWipeCodeProtection(f.wipeCodeProtection)
  m.setPinProtection(true); m.setPinCached(!!f.pinCached); m.setLabel(f.label ?? 'scripted')
  return frame(T.MESSAGETYPE_FEATURES, m.serializeBinary())
}

type Firmware = '7.17' | '7.16' | '7.14.2'
type Wait = 'pin' | 'passphrase' | 'button' | null

/** A locked KeepKey, scripted from the wire behaviour above. */
class ScriptedKeepKey implements TransportDelegate {
  received: Array<{ type: number; debug: boolean; wait: Wait }> = []
  wait: Wait = null
  locked = true
  open = true
  /** writeChunk settles this long after the device has replied (a slow USB write). */
  writeDelayMs = 0
  /** The next N reads fail as a USB I/O error would, transport left open. */
  failReads = 0
  /** ChangePin-like: a correct PIN is answered with the next PinMatrixRequest. */
  wrongPinsLeft = 0
  pinRequestsLeft = 1
  /** After 3+ wrong PINs: seed access gets no reply (the firmware counts down, reading no USB). */
  countdown = false
  /** Features arrive this long after GetFeatures. */
  featuresDelayMs = 0
  features: Partial<Messages.Features.AsObject> = {}
  out: Uint8Array[] = []
  private press: (() => void) | null = null
  constructor(readonly fw: Firmware = '7.17', readonly passphrase = false) {}
  async isOpened() { return this.open }
  async getDeviceID() { return 'scripted' }
  async connect() {}
  async tryConnectDebugLink() { return true }
  async disconnect() { this.open = false }
  pressButton() { this.press?.() }
  async writeChunk(buf: Uint8Array, debug?: boolean) {
    const type = (buf[3] << 8) | buf[4]
    this.received.push({ type, debug: !!debug, wait: this.wait })
    if (debug) {
      if (type === T.MESSAGETYPE_DEBUGLINKGETSTATE) this.out.push(frame(T.MESSAGETYPE_DEBUGLINKSTATE))
    } else if (this.wait === 'pin' || this.wait === 'passphrase') {
      this.inWait(type)
    } else if (this.wait === 'button') {
      if (type === T.MESSAGETYPE_BUTTONACK) {
        this.press = () => { this.press = null; this.wait = null; this.out.push(frame(T.MESSAGETYPE_SUCCESS)) }
      } else if (type === T.MESSAGETYPE_CANCEL) { this.wait = null; this.out.push(failure(4, 'Action cancelled by user')) }
    } else {
      this.topLevel(type)
    }
    if (this.writeDelayMs) await sleep(this.writeDelayMs)
  }
  private inWait(type: number) {
    const answer = this.wait === 'pin' ? T.MESSAGETYPE_PINMATRIXACK : T.MESSAGETYPE_PASSPHRASEACK
    if (type === answer) {
      if (this.wait === 'pin' && this.wrongPinsLeft-- > 0) {
        this.wait = null; this.out.push(failure(7, 'Invalid PIN')); return
      }
      if (this.wait === 'pin' && --this.pinRequestsLeft > 0) { this.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST)); return }
      if (this.wait === 'pin' && this.passphrase) { this.locked = false; this.wait = 'passphrase'; this.out.push(frame(T.MESSAGETYPE_PASSPHRASEREQUEST)); return }
      this.locked = false; this.wait = null; this.out.push(frame(T.MESSAGETYPE_SUCCESS))
    } else if (type === T.MESSAGETYPE_CANCEL) {
      this.out.push(this.wait === 'pin' ? failure(6, 'PIN Cancelled') : failure(4, 'Action cancelled by user')); this.wait = null
    } else if (type === T.MESSAGETYPE_INITIALIZE) {
      this.wait = null; this.out.push(features())
    } else if (TINY.has(type)) {
      if (this.fw === '7.17') { this.wait = null; this.out.push(failure(1, 'Unexpected message during protected wait')) }
      // 7.16: another wait's ack is read and ignored
    } else {
      this.out.push(failure(1, 'Unknown message'))
      if (this.fw === '7.17') this.wait = null
    }
  }
  private topLevel(type: number) {
    if (type === T.MESSAGETYPE_GETPUBLICKEY || type === T.MESSAGETYPE_ETHEREUMGETADDRESS) {
      if (this.locked && this.countdown) this.wait = null
      else if (this.locked) { this.wait = 'pin'; this.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST)) }
      else this.out.push(frame(T.MESSAGETYPE_SUCCESS))
    } else if (type === T.MESSAGETYPE_GETFEATURES || type === T.MESSAGETYPE_INITIALIZE) {
      const reply = features({ ...this.features, pinCached: !this.locked })
      if (this.featuresDelayMs) setTimeout(() => this.out.push(reply), this.featuresDelayMs)
      else this.out.push(reply)
    } else if (type === T.MESSAGETYPE_APPLYSETTINGS) {
      this.wait = 'button'; this.out.push(frame(T.MESSAGETYPE_BUTTONREQUEST))
    } else if (type === T.MESSAGETYPE_RECOVERYDEVICE) {
      this.out.push(frame(T.MESSAGETYPE_CHARACTERREQUEST))
    } else if (TINY.has(type) && type !== T.MESSAGETYPE_INITIALIZE) {
      this.out.push(type === T.MESSAGETYPE_CANCEL ? failure(4, 'Action cancelled') : failure(1, 'Unexpected message'))
    } else {
      this.out.push(frame(T.MESSAGETYPE_SUCCESS))
    }
  }
  async readChunk(): Promise<Uint8Array> {
    for (;;) {
      if (this.failReads > 0) { this.failReads--; throw new Error('LIBUSB_ERROR_IO') }
      if (!this.open) throw new Error('scripted device disconnected')
      const next = this.out.shift()
      if (next) return next
      await sleep(2)
    }
  }
  /** Types the device read while it was waiting for PIN/passphrase input. */
  inputWaitTraffic() { return this.received.filter(r => !r.debug && (r.wait === 'pin' || r.wait === 'passphrase')).map(r => r.type) }
}

async function guarded(device = new ScriptedKeepKey()) {
  const transport = await Transport.create(new core.Keyring(), device)
  guardInputWait(transport)
  return { device, transport: transport as any }
}

const gpk = () => {
  const m = new Messages.GetPublicKey(); m.setAddressNList([0x8000002c, 0x80000000, 0x80000000]); m.setCoinName('Bitcoin')
  return m
}
const pinAck = () => { const m = new Messages.PinMatrixAck(); m.setPin('1'); return m }
const passAck = () => { const m = new Messages.PassphraseAck(); m.setPassphrase(''); return m }
const send = (transport: any, type: number, msg: any) =>
  transport.call(type, msg, { omitLock: true, noWait: true }).then(() => null, (e: any) => e)
const bypass = (transport: any) => send(transport, T.MESSAGETYPE_GETFEATURES, new Messages.GetFeatures())
async function until(predicate: () => boolean, label: string, ms = 2000) {
  const deadline = Date.now() + ms
  while (!predicate() && Date.now() < deadline) await sleep(2)
  if (!predicate()) throw new Error(`Timed out waiting for ${label}`)
}

describe.each(['7.17', '7.16'] as const)('guardInputWait, %s firmware', (fw) => {
  test('a request that reaches the PIN wait is refused before the device sees it; the PIN still lands', async () => {
    const { device, transport } = await guarded(new ScriptedKeepKey(fw))
    const unlock = transport.call(T.MESSAGETYPE_GETPUBLICKEY, gpk(), { msgTimeout: core.LONG_TIMEOUT })
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    const refused = await bypass(transport)
    expect(refused?.status).toBe(423)
    expect(refused?.message).toBe(DEVICE_AWAITING_INPUT_MESSAGE)
    expect(await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck())).toBeNull()
    expect((await unlock).message_enum).toBe(T.MESSAGETYPE_SUCCESS)
    expect(device.inputWaitTraffic()).toEqual([T.MESSAGETYPE_PINMATRIXACK])
    expect(awaitingInput(transport)).toBeNull()
    expect((await transport.call(T.MESSAGETYPE_GETFEATURES, new Messages.GetFeatures())).message_enum).toBe(T.MESSAGETYPE_FEATURES)
  })

  test("the other wait's ack is refused: a stale passphrase in the PIN wait, a stale PIN in the passphrase wait", async () => {
    const { device, transport } = await guarded(new ScriptedKeepKey(fw, true))
    const unlock = transport.call(T.MESSAGETYPE_GETPUBLICKEY, gpk(), { msgTimeout: core.LONG_TIMEOUT })
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    expect((await send(transport, T.MESSAGETYPE_PASSPHRASEACK, passAck()))?.status).toBe(423)
    expect(awaitingInput(transport)).toBe('pin') // still guarded: the next intruder is refused too
    expect((await bypass(transport))?.status).toBe(423)
    expect(await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck())).toBeNull()
    await until(() => awaitingInput(transport) === 'passphrase', 'passphrase request')
    expect((await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck()))?.status).toBe(423)
    expect(await send(transport, T.MESSAGETYPE_PASSPHRASEACK, passAck())).toBeNull()
    expect((await unlock).message_enum).toBe(T.MESSAGETYPE_SUCCESS)
    expect(device.inputWaitTraffic()).toEqual([T.MESSAGETYPE_PINMATRIXACK, T.MESSAGETYPE_PASSPHRASEACK])
  })

  test('an answer with no wait open never goes out: no stray reply for the next caller', async () => {
    const { device, transport } = await guarded(new ScriptedKeepKey(fw))
    expect((await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck()))?.status).toBe(409)
    expect((await send(transport, T.MESSAGETYPE_PASSPHRASEACK, passAck()))?.status).toBe(409)
    expect(device.received).toEqual([])
    expect((await transport.call(T.MESSAGETYPE_GETFEATURES, new Messages.GetFeatures())).message_enum).toBe(T.MESSAGETYPE_FEATURES)
  })

  test('a reply that outruns the slow write of the answer keeps its new wait guarded', async () => {
    const device = new ScriptedKeepKey(fw)
    device.pinRequestsLeft = 2 // ChangePin: the first PIN is answered with the second request
    device.writeDelayMs = 30
    const { transport } = await guarded(device)
    const change = transport.call(T.MESSAGETYPE_GETPUBLICKEY, gpk(), { msgTimeout: core.LONG_TIMEOUT })
    await until(() => awaitingInput(transport) === 'pin', 'first PIN request')
    const answer = send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck())
    await until(() => device.wait === 'pin' && device.received.length === 2 && device.out.length === 0, 'second PIN request read')
    await answer
    expect(awaitingInput(transport)).toBe('pin')
    expect((await bypass(transport))?.status).toBe(423)
    device.writeDelayMs = 0
    await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck())
    expect((await change).message_enum).toBe(T.MESSAGETYPE_SUCCESS)
  })

  test('a wait whose read failed (USB I/O error, transport still open) is closed, and its reply consumed', async () => {
    const { device, transport } = await guarded(new ScriptedKeepKey(fw))
    const unlock = transport.call(T.MESSAGETYPE_GETPUBLICKEY, gpk(), { msgTimeout: core.LONG_TIMEOUT }).catch((e: any) => e)
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    device.failReads = 1 // the read waiting on the PIN fails; the device never hears of it
    expect((await unlock)?.message).toBe('LIBUSB_ERROR_IO')
    expect(device.inputWaitTraffic()).toEqual([T.MESSAGETYPE_CANCEL]) // the wait was closed...
    expect(device.wait).toBeNull()
    expect(device.out).toEqual([]) // ...and its "PIN Cancelled" read, not left for the next caller
    expect(awaitingInput(transport)).toBeNull()
    const again = transport.call(T.MESSAGETYPE_GETPUBLICKEY, gpk(), { msgTimeout: core.LONG_TIMEOUT })
    await until(() => awaitingInput(transport) === 'pin', 'fresh PIN request')
    await send(transport, T.MESSAGETYPE_PINMATRIXACK, pinAck())
    expect((await again).message_enum).toBe(T.MESSAGETYPE_SUCCESS)
  })
})

describe('guardInputWait: waits that are not PIN or passphrase are unchanged', () => {
  test('a confirm (ButtonRequest) wait passes traffic through, as before', async () => {
    const { device, transport } = await guarded()
    device.locked = false
    const settings = transport.call(T.MESSAGETYPE_APPLYSETTINGS, new Messages.ApplySettings(), { msgTimeout: core.LONG_TIMEOUT })
    await until(() => device.received.some(r => r.type === T.MESSAGETYPE_BUTTONACK), 'ButtonAck')
    expect(awaitingInput(transport)).toBeNull()
    expect(await bypass(transport)).toBeNull()
    device.pressButton()
    await settings.catch(() => {})
  })

  test('a recovery CharacterRequest passes traffic through, as before', async () => {
    const { device, transport } = await guarded()
    const recovery = transport.call(T.MESSAGETYPE_RECOVERYDEVICE, new Messages.RecoveryDevice(), { msgTimeout: core.LONG_TIMEOUT }).catch(() => {})
    await until(() => device.received.length === 1 && device.out.length === 0, 'CharacterRequest read')
    await sleep(10)
    expect(awaitingInput(transport)).toBeNull()
    expect(await bypass(transport)).toBeNull()
    void recovery
  })
})

describe.each(['7.17', '7.16'] as const)('EngineController on a USB/HID-like transport, %s firmware', (fw) => {
  async function engineWith(device: ScriptedKeepKey, activeTransport = 'webusb') {
    const transport = await Transport.create(new core.Keyring(), device)
    const wallet = create(transport)
    const engine = new EngineController()
    Object.assign(engine, { wallet, activeTransport, cachedFeatures: { initialized: true, pinProtection: true }, lastState: 'needs_pin' })
    ;(engine as any).attachTransportListeners()
    return { engine, wallet: wallet as any, transport: transport as any }
  }
  const swap = async (engine: any, device: ScriptedKeepKey) => {
    engine.clearWallet()
    const transport = await Transport.create(new core.Keyring(), device)
    Object.assign(engine, { wallet: create(transport), activeTransport: 'webusb', cachedFeatures: { initialized: true, pinProtection: true } })
    engine.attachTransportListeners()
  }

  test('locked PIN and passphrase states stay passive until explicit device intent', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(device)
    ;(engine as any).applyState('needs_pin')
    await sleep(20)
    ;(engine as any).applyState('needs_passphrase')
    await sleep(20)
    expect(engine.isLocked).toBe(true)
    expect(device.received).toEqual([])
  })

  // Release 1.6.7 behavior: a device that auto-locks while Vault is open shows no lock
  // screen; only an action that needs the KeepKey asks for the PIN.
  const btcXpub = [{ addressNList: [0x8000002c, 0x80000000, 0x80000000], coin: 'Bitcoin', scriptType: 'p2pkh', curve: 'secp256k1' }]
  test('a background read that finds the device auto-locked opens no lock screen', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, wallet, transport } = await engineWith(device)
    ;(engine as any).lastState = 'ready' // the device auto-locked since the last snapshot
    const prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    await expect(backgroundDeviceRead.run(true, () => wallet.getPublicKeys(btcXpub))).rejects.toBeDefined()
    await until(() => awaitingInput(transport) === null, 'cancelled PIN wait')
    expect(prompts).toEqual([])
    expect(engine.getDeviceState().state).toBe('needs_pin')
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY, T.MESSAGETYPE_CANCEL])
    // ...until an action needs the KeepKey: then the PIN prompt opens.
    let dispatched = false
    const action = engine.withDeviceOperation(async () => { dispatched = true }, { unlock: true })
    await until(() => prompts.length === 1, 'on-demand PIN prompt')
    expect(dispatched).toBe(false)
    await engine.sendPin('1'); await action
    expect(dispatched).toBe(true)
    expect(engine.getDeviceState().state).toBe('ready')
  })

  test('control: the same read outside a background context still opens the PIN prompt', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, wallet } = await engineWith(device)
    ;(engine as any).lastState = 'ready'
    const prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    const read = wallet.getPublicKeys(btcXpub).catch(() => null)
    await until(() => prompts.length === 1, 'PIN prompt')
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY])
    await engine.sendPin('1'); await read
  })

  test('concurrent explicit unlocks and the unlock button share one wire exchange', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    const first = engine.promptPin(), second = engine.promptPin(), manual = engine.requestDeviceUnlock()
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
    await engine.sendPin('1')
    await Promise.all([first, second, manual])
    expect(engine.getDeviceState().state).toBe('ready')
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
  })

  // Audit v4 H8: a REST call at launch can open the PIN wait before the webview
  // listens, so its pin-request push is lost. The UI's unlock request must get
  // the prompt again, not silently join the wait.
  test('the unlock request replays a PIN prompt the webview missed', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    const first = engine.promptPin()
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    const prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    const manual = engine.requestDeviceUnlock()
    await until(() => prompts.length === 1, 'replayed PIN prompt')
    expect(prompts).toEqual([{ type: 'current' }])
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
    await engine.sendPin('1')
    await Promise.all([first, manual])
    expect(engine.getDeviceState().state).toBe('ready')
  })

  test('a foreground REST request unlocks as Desktop, then resumes in its original context', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    let dispatched = false
    const request = restRequest.run({ whileLocked: false }, () => engine.withDeviceOperation(async () => {
      expect(restRequest.getStore()?.whileLocked).toBe(false)
      dispatched = true
    }, { unlock: true }))
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    expect(dispatched).toBe(false)
    await engine.sendPin('1'); await request
    expect(dispatched).toBe(true)
  })

  test('the manual unlock button waits for an operation already using the device', async () => {
    const device = new ScriptedKeepKey(fw); device.locked = false
    const { engine, transport } = await engineWith(device)
    ;(engine as any).lastState = 'ready'
    const release = await engine.acquireDeviceOperation()
    device.locked = true
    ;(engine as any).lastState = 'needs_pin'
    const manual = engine.requestDeviceUnlock()
    await sleep(20)
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETFEATURES])
    release()
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    await engine.sendPin('1'); await manual
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
  })

  test('a manual unlock that has not reported its PIN wait still finishes before device work', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    ;(engine as any).lastState = 'ready' // stale snapshot before the manual request reads PinMatrixRequest
    const manual = engine.promptPin()
    let dispatched = false
    const request = engine.withDeviceOperation(async () => { dispatched = true }, { unlock: true })
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    expect(dispatched).toBe(false)
    await engine.sendPin('1'); await Promise.all([manual, request])
    expect(dispatched).toBe(true)
  })

  test('cancelling during the post-flash delay never sends a later unlock request', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(device)
    ;(engine as any).unlockReadyAfter = Date.now() + 40
    const abort = new AbortController()
    const request = engine.acquireDeviceOperation({ unlock: true, signal: abort.signal })
    request.catch(() => {})
    await sleep(5); abort.abort()
    await expect(request).rejects.toMatchObject({ status: 499 })
    await sleep(60)
    expect(device.received).toEqual([])
  })

  test('an aborted countdown drains its eventual PIN request without showing a ghost prompt', async () => {
    const device = new ScriptedKeepKey(fw); device.countdown = true
    const { engine, transport } = await engineWith(device)
    const abort = new AbortController(), prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    const request = engine.acquireDeviceOperation({ signal: abort.signal, unlock: true })
    request.catch(() => {})
    await until(() => device.received.length === 1, 'unlock countdown')
    abort.abort()
    await expect(request).rejects.toMatchObject({ status: 499 })
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY])
    device.countdown = false; device.wait = 'pin'; device.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
    await until(() => device.received.some(r => r.type === T.MESSAGETYPE_CANCEL), 'abandoned PIN cancellation')
    await until(() => awaitingInput(transport) === null, 'cancel reply')
    expect(prompts).toEqual([])
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY, T.MESSAGETYPE_CANCEL])
  })

  // Support ticket 12-02 (Windows, 1024 s backoff): Cancel during the countdown
  // used to throw the whole wait away. The PIN request was already on the
  // device, so when its grid appeared Desktop cancelled it, and the next Unlock
  // started another full countdown. Unlock again now resumes that request.
  test('Unlock after a cancelled countdown resumes it: the grid opens the PIN prompt, no second countdown', async () => {
    const device = new ScriptedKeepKey(fw); device.countdown = true
    const { engine } = await engineWith(device)
    const prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    const first = engine.requestDeviceUnlock(); first.catch(() => {})
    await until(() => device.received.length === 1, 'unlock countdown')
    const started = engine.getDeviceState().unlockRequestedAt
    expect(typeof started).toBe('number')
    expect(engine.getDeviceState().unlockRequester).toBe('desktop')
    await engine.cancelDevicePrompt() // the user's Cancel while the KeepKey counts down
    expect(engine.getDeviceState().pinUnlockWaiting).toBe(false)
    expect(engine.getDeviceState().pinUnlockPaused).toBe(true)
    const resumed = engine.requestDeviceUnlock()
    expect(engine.getDeviceState().unlockRequestedAt).toBe(started)
    expect(engine.getDeviceState().pinUnlockWaiting).toBe(true)
    expect(engine.getDeviceState().pinUnlockPaused).toBe(false)
    device.countdown = false; device.wait = 'pin'; device.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
    await until(() => prompts.length === 1, 'PIN prompt after the countdown')
    await sleep(20)
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY]) // no Cancel, no second GetPublicKey
    await engine.sendPin('1')
    await Promise.all([first, resumed])
    expect(engine.getDeviceState().state).toBe('ready')
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
  })

  test('control: a cancelled countdown nobody resumes still drains its grid with Cancel', async () => {
    const device = new ScriptedKeepKey(fw); device.countdown = true
    const { engine, transport } = await engineWith(device)
    const prompts: unknown[] = []
    engine.on('pin-request', prompt => prompts.push(prompt))
    const first = engine.requestDeviceUnlock(); first.catch(() => {})
    await until(() => device.received.length === 1, 'unlock countdown')
    await engine.cancelDevicePrompt()
    device.countdown = false; device.wait = 'pin'; device.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
    await until(() => device.received.some(r => r.type === T.MESSAGETYPE_CANCEL), 'abandoned PIN cancellation')
    await until(() => awaitingInput(transport) === null, 'cancel reply')
    expect(prompts).toEqual([])
    expect(engine.getDeviceState().pinUnlockPaused).toBeFalsy()
  })

  test('a Desktop action behind a REST unlock is refused and its scoped Cancel cannot affect REST', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    const rest = engine.acquireDeviceOperation({ unlock: true })
    await until(() => awaitingInput(transport) === 'pin', 'REST PIN request')
    let dispatched = false
    await expect(engine.withDeviceOperation(async () => { dispatched = true }, {
      origin: 'desktop', unlock: true, rejectIfBusy: true,
    })).rejects.toMatchObject({ status: 409 })
    expect(engine.cancelDesktopDeviceOperation()).toBe(false)
    expect(device.received.some(r => r.type === T.MESSAGETYPE_CANCEL)).toBe(false)
    expect(awaitingInput(transport)).toBe('pin')
    await engine.sendPin('1'); (await rest)()
    await sleep(20)
    expect(dispatched).toBe(false)
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
  })

  test('scoped Desktop Cancel stops only its pending unlock before the original action dispatches', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    let dispatched = false
    const desktop = engine.withDeviceOperation(async () => { dispatched = true }, {
      origin: 'desktop', unlock: true, rejectIfBusy: true,
    })
    desktop.catch(() => {})
    await until(() => awaitingInput(transport) === 'pin', 'Desktop PIN request')
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    await expect(desktop).rejects.toMatchObject({ status: 499 })
    await until(() => awaitingInput(transport) === null, 'Desktop unlock cancellation')
    expect(dispatched).toBe(false)
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY, T.MESSAGETYPE_CANCEL])
  })

  test('scoped Cancel keeps an already-dispatched Desktop action owned until its handler drains', async () => {
    const device = new ScriptedKeepKey(fw); device.locked = false
    const { engine, wallet, transport } = await engineWith(device)
    ;(engine as any).lastState = 'ready'
    let drain!: () => void
    const drained = new Promise<void>(resolve => { drain = resolve })
    const desktop = engine.withDeviceOperation(async () => {
      device.locked = true
      try { await wallet.ethGetAddress({ addressNList: [1], showDisplay: false }) }
      catch (error) { await drained; throw error }
    }, { origin: 'desktop', unlock: true, rejectIfBusy: true })
    const result = desktop.then(() => null, error => error)
    await until(() => awaitingInput(transport) === 'pin', 'Desktop action PIN request')
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    await until(() => awaitingInput(transport) === null, 'owned PIN cancellation')
    await expect(engine.withDeviceOperation(async () => {}, {
      origin: 'desktop', unlock: true, rejectIfBusy: true,
    })).rejects.toMatchObject({ status: 409 })
    expect(engine.cancelDesktopDeviceOperation()).toBe(false) // the old owner was not replaced
    const abort = new AbortController()
    const rest = engine.acquireDeviceOperation({ signal: abort.signal, unlock: true })
    rest.catch(() => {})
    await sleep(10)
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(0)
    abort.abort(); await expect(rest).rejects.toMatchObject({ status: 499 })
    drain()
    expect((await result)?.message?.code).toBe(6)
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_CANCEL)).toHaveLength(1)
  })

  test('a retired Desktop action cannot cancel a replacement wallet prompt', async () => {
    const device = new ScriptedKeepKey(fw); device.locked = false
    const { engine } = await engineWith(device)
    ;(engine as any).lastState = 'ready'
    let finish!: () => void, started = false, cancellations = 0
    const pending = new Promise<void>(resolve => { finish = resolve })
    const desktop = engine.withDeviceOperation(async () => { started = true; await pending }, {
      origin: 'desktop', unlock: true, rejectIfBusy: true,
    })
    await until(() => started, 'Desktop dispatch')
    ;(engine as any).wallet = { transport: { awaitingInput: 'pin', userActionRequired: true } }
    engine.cancelDevicePrompt = async () => { cancellations++ }
    expect(engine.cancelDesktopDeviceOperation()).toBe(true)
    await sleep(10)
    expect(cancellations).toBe(0)
    finish(); await desktop
  })

  test('a wrong PIN retries the unlock without replaying another operation', async () => {
    const device = new ScriptedKeepKey(fw); device.wrongPinsLeft = 1
    const { engine, transport } = await engineWith(device)
    const unlock = engine.promptPin()
    await until(() => awaitingInput(transport) === 'pin', 'first PIN request')
    await engine.sendPin('wrong')
    await until(() => device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY).length === 2 && awaitingInput(transport) === 'pin', 'retry PIN request')
    await engine.sendPin('1'); await unlock
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(2)
    expect(engine.getDeviceState().state).toBe('ready')
  })

  test('aborting the foreground request cancels its unlock and never dispatches work', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    const abort = new AbortController()
    let operations = 0
    const request = engine.withDeviceOperation(async () => { operations++ }, { signal: abort.signal, unlock: true })
    request.catch(() => {})
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    abort.abort()
    await expect(request).rejects.toMatchObject({ status: 499 })
    await until(() => device.received.some(r => r.type === T.MESSAGETYPE_CANCEL), 'unlock cancellation')
    await sleep(20)
    expect(operations).toBe(0)
    expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
    expect(awaitingInput(transport)).toBeNull()
  })

  test('PIN entry unlocks, and a request bypassing the lock in the wait is refused', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    const unlock = engine.promptPin()
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    expect((await bypass(transport))?.status).toBe(423)
    await engine.sendPin('1')
    await unlock
    expect(engine.getDeviceState().state).toBe('ready')
    expect(device.inputWaitTraffic()).toEqual([T.MESSAGETYPE_PINMATRIXACK])
  })

  test('PIN then passphrase unlocks; a stale PIN in the passphrase wait is refused', async () => {
    const device = new ScriptedKeepKey(fw, true)
    const { engine, transport } = await engineWith(device)
    const unlock = engine.promptPin()
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    await engine.sendPin('1')
    await until(() => awaitingInput(transport) === 'passphrase', 'passphrase request')
    await expect(engine.sendPin('1')).rejects.toMatchObject({ status: 409 }) // the device asks for a passphrase, not a PIN
    await engine.sendPassphrase('')
    await unlock
    expect(device.inputWaitTraffic()).toEqual([T.MESSAGETYPE_PINMATRIXACK, T.MESSAGETYPE_PASSPHRASEACK])
  })

  test('Cancel reaches the PIN wait after another call cleared userActionRequired, and the queue behind it holds', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, wallet, transport } = await engineWith(device)
    const unlock = engine.promptPin().catch((e: any) => e)
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    const queued = wallet.getFeatures() // waits on hdwallet's call lock behind the PIN request
    transport.userActionRequired = false // what any completed call (a DebugLink read) leaves behind
    await engine.cancelDevicePrompt()
    expect(await unlock).toMatchObject({ status: 499, message: 'PIN entry cancelled' }) // the device's PinCancelled
    await queued
    expect(device.received.map(r => [r.type, r.wait])).toEqual([
      [T.MESSAGETYPE_GETPUBLICKEY, null], [T.MESSAGETYPE_CANCEL, 'pin'], [T.MESSAGETYPE_GETFEATURES, null],
    ])
  })

  test('a wipe during the PIN wait cancels it even after userActionRequired was cleared, then wipes', async () => {
    const device = new ScriptedKeepKey(fw)
    const { engine, transport } = await engineWith(device)
    ;(engine as any).applyState('needs_pin')
    void engine.promptPin().catch(() => {})
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    transport.userActionRequired = false
    await wipeOwningDevice(engine as any, (wipe) => wipe(), async () => {})
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY, T.MESSAGETYPE_CANCEL, T.MESSAGETYPE_WIPEDEVICE])
  })

  test("a dropped connection's prompt neither clears the next connection's prompt nor retries on it", async () => {
    const oldDevice = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(oldDevice)
    ;(engine as any).applyState('needs_pin')
    void engine.promptPin().catch(() => {}) // explicit unlock on the old connection
    await until(() => oldDevice.wait === 'pin', 'old PIN request')
    const device = new ScriptedKeepKey(fw)
    await swap(engine, device)
    ;(engine as any).applyState('needs_pin')
    void engine.promptPin().catch(() => {}) // explicit unlock on the new one
    await until(() => device.wait === 'pin', 'new PIN request')
    let prompts = 0
    const promptPin = engine.promptPin.bind(engine)
    engine.promptPin = () => { prompts++; return promptPin() }
    await oldDevice.disconnect() // the old prompt fails now
    await sleep(50)
    expect((engine as any).promptPinActive).toBe(true)
    await sleep(3300) // past the 3 s retry
    expect(prompts).toBe(0)
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY])
  }, 10_000)

  test("a passive passphrase state never requests input on either connection", async () => {
    const oldDevice = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(oldDevice)
    ;(engine as any).applyState('needs_passphrase') // passive state detection
    const device = new ScriptedKeepKey(fw)
    await swap(engine, device) // before that timer runs
    await sleep(50)
    expect(oldDevice.received).toEqual([])
    expect(device.received).toEqual([])
  })

  test('features the old connection read after its unlock never land in the next connection', async () => {
    const oldDevice = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(oldDevice)
    const unlock = engine.promptPin().catch((e: any) => e)
    await until(() => oldDevice.wait === 'pin', 'PIN request')
    oldDevice.featuresDelayMs = 100
    await engine.sendPin('1')
    // The unlock succeeded; its GetFeatures is now on the wire. Switch before the reply is read.
    await until(() => oldDevice.received.some(r => r.type === T.MESSAGETYPE_GETFEATURES), 'old GetFeatures')
    const device = new ScriptedKeepKey(fw)
    await swap(engine, device)
    ;(engine as any).lastState = 'disconnected'
    await unlock
    expect(engine.getDeviceState().state).toBe('disconnected')
    expect((engine as any).cachedFeatures?.label).toBeUndefined()
  })

  test('a PIN sent during the countdown is refused and leaves no flag behind', async () => {
    const device = new ScriptedKeepKey(fw)
    device.countdown = true
    const { engine, wallet, transport } = await engineWith(device)
    const errors: unknown[] = []
    engine.on('pin-error', (e: unknown) => errors.push(e))
    const unlock = engine.promptPin().catch(() => {})
    await until(() => device.received.length === 1, 'unlock request')
    await expect(engine.sendPin('1')).rejects.toMatchObject({ status: 409 })
    expect((engine as any).pinAwaitingResult).toBe(false)
    await expect(wallet.sendPin('1')).rejects.toMatchObject({ status: 409 }) // REST /system/recovery/pin's call
    await expect(wallet.sendPassphrase('')).rejects.toMatchObject({ status: 409 })
    expect(transport.userActionRequired).toBe(false)
    transport.emit(core.Events.FAILURE, { message: { code: 1, message: 'unrelated' } })
    expect(errors).toEqual([]) // not reported as a wrong PIN
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY])
    void unlock
  })

  test('a wipe after a refused PIN during the countdown still waits for the replug', async () => {
    const device = new ScriptedKeepKey(fw)
    device.countdown = true
    const { engine, wallet } = await engineWith(device)
    Object.assign(engine, { cachedFeatures: { initialized: true, pinProtection: true, deviceId: 'scripted-id' } })
    const unlock = engine.promptPin().catch(() => {})
    await until(() => device.received.length === 1, 'unlock request')
    await wallet.sendPin('1').catch(() => {})
    const outcome = await Promise.race([
      wipeOwningDevice(engine as any, (wipe) => wipe(), async () => {}).then((result) => result, (e: Error) => e.message),
      sleep(1000).then(() => 'hung'),
    ])
    expect(outcome).toBe('deferred') // scheduled, not a failure: the UI shows the replug step
    expect(device.received.map(r => r.type)).toEqual([T.MESSAGETYPE_GETPUBLICKEY]) // no Cancel into the countdown
    expect(engine.getDeviceState()).toMatchObject({ pinUnlockWaiting: true, pinPromptOpen: false, wipePending: 'replug' })
    engine.cancelDeferredWipe()
    expect(engine.getDeviceState().wipePending).toBeUndefined()
    device.countdown = false
    device.wait = 'pin'
    device.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
    await until(() => engine.getDeviceState().pinPromptOpen === true, 'device matrix')
    await engine.sendPin('1')
    await unlock
    expect(engine.getDeviceState()).toMatchObject({ state: 'ready', pinUnlockWaiting: false })
  })

  test.each(['same', 'different', 'cancelled', 'software', 'unrelated'] as const)('deferred wipe reconnect is safe when %s', async outcome => {
    const old = new ScriptedKeepKey(fw)
    const { engine } = await engineWith(old)
    Object.assign(engine, { cachedFeatures: { initialized: true, pinProtection: true, deviceId: 'test-original' } })
    const sendWipe = mock(async () => 'wiped' as const)
    engine.wipeDevice = sendWipe
    const handle = { deviceDescriptor: { idVendor: 0x2b24 } }
    Object.assign(engine, { activeWebUsbHandle: handle, fetchFirmwareManifest: async () => {}, syncState: async () => {} })
    await engine.start()
    expect(engine.deferWipeUntilReplug()).toBe(true)
    ;(engine as any).applyState('needs_pin')
    await sleep(5)
    expect(sendWipe).not.toHaveBeenCalled()
    if (outcome === 'unrelated') {
      usbBus.emit('detach', { ...handle })
      usbBus.emit('detach', { ...handle })
    } else if (outcome !== 'software') {
      usbBus.emit('detach', handle)
    }
    engine.stop()
    await swap(engine, new ScriptedKeepKey(fw))
    Object.assign(engine, { cachedFeatures: { initialized: true, pinProtection: true, deviceId: outcome === 'different' ? 'test-other' : 'test-original' } })
    ;(engine as any).applyState('needs_pin')
    if (outcome === 'cancelled') engine.cancelDeferredWipe()
    ;(engine as any).applyState('needs_pin')
    await sleep(5)
    expect(sendWipe).toHaveBeenCalledTimes(outcome === 'same' ? 1 : 0)
    if (outcome === 'software' || outcome === 'unrelated') {
      expect(engine.getDeviceState().wipePending).toBe('replug')
      engine.cancelDeferredWipe()
    }
    expect(engine.getDeviceState().wipePending).toBeUndefined()
  })

  test('a wipe during the passphrase wait cancels it even after userActionRequired was cleared', async () => {
    const device = new ScriptedKeepKey(fw, true)
    const { engine, transport } = await engineWith(device)
    const unlock = engine.promptPin().catch(() => {})
    await until(() => awaitingInput(transport) === 'pin', 'PIN request')
    await engine.sendPin('1')
    await until(() => awaitingInput(transport) === 'passphrase', 'passphrase request')
    transport.userActionRequired = false
    await wipeOwningDevice(engine as any, (wipe) => wipe(), async () => {})
    expect(device.received.map(r => r.type).slice(-2)).toEqual([T.MESSAGETYPE_CANCEL, T.MESSAGETYPE_WIPEDEVICE])
    void unlock
  })
})

test('7.14.2 persists only observed PIN failures per device and clears them after a successful PIN', async () => {
  // Upgrade a pre-feature database in place, preserving its existing rows.
  db.initDb()
  db.setSetting('pin-history-migration', 'preserve')
  db.getDb()!.exec('DROP TABLE pin_history')
  db.closeDb(); db.initDb()
  expect(db.getSetting('pin-history-migration')).toBe('preserve')
  const device = new ScriptedKeepKey('7.14.2')
  device.features = { minorVersion: 14, patchVersion: 2, deviceId: 'pin-test' }
  device.wrongPinsLeft = 1
  const transport = await Transport.create(new core.Keyring(), device)
  const wallet = create(transport)
  const engine = new EngineController()
  Object.assign(engine, { wallet, activeTransport: 'hid', cachedFeatures: await wallet.getFeatures(), lastState: 'needs_pin' })
  ;(engine as any).attachTransportListeners()
  try {
    expect(engine.getSupportDiagnostics().wipeCodeSet).toBe(false)
    ;(engine as any).lastState = 'ready'
    device.locked = false
    const release = await engine.acquireDeviceOperation()
    device.locked = true
    ;(engine as any).lastState = 'needs_pin'
    // A Desktop lease releases this queued REST request in its own context.
    const unlock = restRequest.run({ whileLocked: false }, () => engine.withDeviceOperation(async () => {}, { unlock: true }))
    release()
    await until(() => awaitingInput(transport) === 'pin', 'first PIN request')
    expect(engine.getDeviceState().unlockRequester).toBe('paired-app')
    expect(engine.getDeviceState().lastPinRequestAt).toBeGreaterThan(0)
    await engine.sendPin('wrong')
    await until(() => device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY).length === 2 && awaitingInput(transport) === 'pin', 'retry')
    const state = engine.getDeviceState()
    expect(state.desktopPinFailures).toBe(1)
    expect(state.lastWrongPinAt).toBe(state.lastFailure?.at)
    expect(state.lastFailure?.code).toBe(7)
    db.closeDb(); db.initDb()
    expect(db.readPinHistory('pin-test')?.count).toBe(1)
    expect(db.readPinHistory('another-device')).toBeUndefined()
    db.recordWrongPin('forgotten-device', Date.now())
    db.deleteDeviceSnapshot('forgotten-device')
    expect(db.readPinHistory('forgotten-device')).toBeUndefined()
    expect(db.readPinHistory('pin-test')?.count).toBe(1)
    await engine.sendPin('1'); await unlock
    expect(db.readPinHistory('pin-test')).toBeUndefined()
  } finally { db.closeDb(); rmSync(pinTestDir, { recursive: true, force: true }) }
})

test('7.14.2 reports an erased wallet only when subsequent Features confirm it for the same device', async () => {
  const device = new ScriptedKeepKey('7.14.2')
  // 7.14.2 emits optional field 25 with value false when a wipe code is set.
  device.features = { minorVersion: 14, patchVersion: 2, deviceId: 'wipe-test', wipeCodeProtection: false }
  device.wrongPinsLeft = 1
  const transport = await Transport.create(new core.Keyring(), device)
  const wallet = create(transport)
  const engine = new EngineController()
  Object.assign(engine, { wallet, activeTransport: 'hid', cachedFeatures: await wallet.getFeatures(), lastState: 'needs_pin' })
  ;(engine as any).attachTransportListeners()
  const unlock = engine.promptPin().catch(() => {})
  await until(() => awaitingInput(transport) === 'pin', 'first PIN request')
  expect(engine.getSupportDiagnostics().wipeCodeSet).toBe(true)
  device.features.initialized = false
  await engine.sendPin('wrong'); await unlock
  expect(engine.getDeviceState().state).toBe('needs_init')
  expect(engine.getDeviceState().erasedAfterPinFailure).toBe(true)
  ;(engine as any).cachedFeatures.deviceId = 'other'
  expect(engine.getDeviceState().erasedAfterPinFailure).toBeFalsy()
  expect(device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY)).toHaveLength(1)
})

/** KEEPKEY-296. Real EngineController and hdwallet. Only the device responses are scripted. */
class ReviewVerificationDevice extends ScriptedKeepKey {
  constructor(private readonly rejectPin: boolean) { super() }

  override async writeChunk(buf: Uint8Array, debug?: boolean) {
    const type = (buf[3] << 8) | buf[4]
    if (!debug && type === T.MESSAGETYPE_RECOVERYDEVICE) {
      this.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
      return
    }
    if (!debug && type === T.MESSAGETYPE_PINMATRIXACK) {
      this.out.push(this.rejectPin ? failure(7, 'Invalid PIN') : frame(T.MESSAGETYPE_CHARACTERREQUEST))
      return
    }
    await super.writeChunk(buf, debug)
  }
}

for (const { message, code, rejectPin } of [
  { message: 'Aborted', code: 4, rejectPin: false },
  { message: 'Not in Recovery mode', code: 1, rejectPin: false },
  { message: 'Invalid PIN', code: 7, rejectPin: true },
] as const) {
  test('KEEPKEY-296: PIN result is scoped to its challenge / ' + message, async () => {
    const device = new ReviewVerificationDevice(rejectPin)
    const transport = await Transport.create(new core.Keyring(), device)
    const engine = new EngineController()
    Object.assign(engine, { wallet: create(transport), activeTransport: 'webusb',
      cachedFeatures: { initialized: true, pinProtection: true, pinCached: true }, lastState: 'ready' })
    ;(engine as any).attachTransportListeners()
    const pinErrors: unknown[] = []
    let characters = 0, prompts = 0, results = 0
    engine.on('pin-error', (event: unknown) => pinErrors.push(event))
    engine.on('character-request', () => characters++)
    engine.on('pin-request', () => prompts++)
    engine.on('recovery-error', () => {})
    const verification = engine.verifySeed({ wordCount: 12 }).then(
      () => { results++ }, () => { results++ },
    )
    try {
      await until(() => prompts === 1, 'verification PIN prompt')
      await engine.sendPin('1')
      if (!rejectPin) {
        await until(() => characters === 1, 'character entry after successful PIN')
        device.out.push(failure(code, message))
      }
      await verification
      expect(results).toBe(1)
      expect(characters).toBe(rejectPin ? 0 : 1)
      expect(pinErrors).toEqual(rejectPin ? [{ code, message }] : [])
    } finally {
      device.open = false
    }
  })
}

test('KEEPKEY-295: one pending wait yields one usable prompt after the third wrong PIN', async () => {
  const device = new ScriptedKeepKey()
  device.wrongPinsLeft = 3
  const transport = await Transport.create(new core.Keyring(), device)
  const engine = new EngineController()
  Object.assign(engine, { wallet: create(transport), activeTransport: 'webusb',
    cachedFeatures: { initialized: true, pinProtection: true }, lastState: 'needs_pin' })
  ;(engine as any).attachTransportListeners()
  let prompts = 0
  engine.on('pin-request', () => prompts++)
  const unlock = engine.promptPin()
  unlock.catch(() => {})
  try {
    for (let count = 1; count <= 3; count++) {
      await until(() => prompts === count && awaitingInput(transport as any) === 'pin', 'next prompt')
      if (count === 3) device.countdown = true
      await engine.sendPin('1')
    }
    await until(() => device.received.filter(r => r.type === T.MESSAGETYPE_GETPUBLICKEY).length === 4, 'wait')
    const state = engine.getDeviceState()
    expect(state).toMatchObject({ state: 'needs_pin', pinUnlockWaiting: true, pinPromptOpen: false })
    expect(prompts).toBe(3)
    device.countdown = false
    device.wait = 'pin'
    device.out.push(frame(T.MESSAGETYPE_PINMATRIXREQUEST))
    await until(() => prompts === 4 && awaitingInput(transport as any) === 'pin', 'new prompt when wait ends')
    await engine.sendPin('1')
    await unlock
    expect(engine.getDeviceState().state).toBe('ready')
    expect(prompts).toBe(4)
  } finally {
    device.open = false
  }
})
