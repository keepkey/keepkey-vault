// KKEMU_7142=/absolute/path/to/kkemu bun test tests/emulator/15-device-state-7142.test.ts
// The 7.14.2 standalone emulator uses UDP. Its dylib predates kkemu_start.
import { expect, mock, test } from 'bun:test'
import { createSocket } from 'node:dgram'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Keyring } from '@keepkey/hdwallet-core'
import { create, Transport } from '@keepkey/hdwallet-keepkey'
import { DebugLinkState, MessageType as T } from '@keepkey/device-protocol/lib/messages_pb'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('usb', () => ({ usb: new EventEmitter() }))
let scratch: string
mock.module('electrobun/main/utils', () => ({ paths: { get userData() { return scratch } } }))
mock.module('electrobun/main', () => ({ Utils: { paths: { get userData() { return scratch } } } }))
const { EngineController } = await import('../../src/bun/engine-controller')
const { initDb, closeDb } = await import('../../src/bun/db')
const executable = process.env.KKEMU_7142


async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 15000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label)
    await sleep(5)
  }
}

function frame(type: number, payload: number[] = []) {
  const data = Buffer.alloc(64)
  data.set([63, 35, 35, type >> 8, type & 255, 0, 0, 0, payload.length, ...payload])
  return data
}

test.skipIf(!executable)('7.14.2 accepts a corrected PIN and preserves a later countdown across Cancel and Unlock', async () => {
  scratch = mkdtempSync(join(tmpdir(), 'kk-desktop-7142-'))
  const main = createSocket('udp4')
  const debug = createSocket('udp4')
  const mainFrames: Buffer[] = [], debugFrames: Buffer[] = []
  let child: ReturnType<typeof Bun.spawn> | undefined
  try {
    initDb()
    main.bind(0, '127.0.0.1')
    await once(main, 'listening')
    debug.bind(0, '127.0.0.1')
    await once(debug, 'listening')
    const port = 20000 + Math.floor(Math.random() * 20000)
    main.connect(port, '127.0.0.1')
    debug.connect(port + 1, '127.0.0.1')
    await Promise.all([once(main, 'connect'), once(debug, 'connect')])
    main.on('message', msg => mainFrames.push(msg))
    debug.on('message', msg => debugFrames.push(msg))
    child = Bun.spawn([executable!], { cwd: scratch, env: { ...process.env, KEEPKEY_UDP_PORT: String(port), SDL_VIDEODRIVER: 'dummy' }, stdout: 'ignore', stderr: 'inherit' })
    // Start in empty flash. Never open a HID/USB transport.
    let pong = false
    for (let attempt = 0; attempt < 100 && !pong; attempt++) {
      if (child.exitCode != null) throw new Error('kkemu exited during startup')
      // An early UDP send can get ECONNREFUSED before the emulator binds.
      if (attempt === 0) await sleep(250)
      main.send(Buffer.from('PINGPING'))
      await sleep(30)
      pong = mainFrames.shift()?.toString() === 'PONGPONG'
    }
    expect(pong).toBe(true)
    let connected = true
    const delegate = {
      isOpened: async () => connected, getDeviceID: async () => 'test-7142',
      connect: async () => {}, disconnect: async () => { connected = false }, tryConnectDebugLink: async () => true,
      async writeChunk(data: Uint8Array, debugLink?: boolean) {
        const socket = debugLink ? debug : main
        await new Promise<void>((resolve, reject) => socket.send(data, err => err ? reject(err) : resolve()))
      },
      async readChunk(debugLink?: boolean) {
        const queue = debugLink ? debugFrames : mainFrames
        await until(() => !connected || queue.length > 0, 'emulator packet')
        if (!connected) throw new Error('test transport disconnected')
        const reply = queue.shift()!
        if (!debugLink && reply[1] === 35 && reply[2] === 35 && reply.readUInt16BE(3) === T.MESSAGETYPE_BUTTONREQUEST) {
          debug.send(frame(T.MESSAGETYPE_DEBUGLINKDECISION, [8, 1]))
        }
        return reply
      },
    }
    const transport = await Transport.create(new Keyring(), delegate)
    const wallet = create(transport)
    const initial = await wallet.getFeatures()
    expect([initial.majorVersion, initial.minorVersion, initial.patchVersion]).toEqual([7, 14, 2])
    expect(initial.initialized).toBe(false)
    await wallet.loadDevice({ mnemonic: 'all all all all all all all all all all all all', pin: '1', label: '7142 test' })
    await wallet.clearSession()
    const features = await wallet.getFeatures()
    expect(features.pinCached).toBe(false)
    const engine = new EngineController()
    Object.assign(engine, { wallet, activeTransport: 'webusb', cachedFeatures: features, lastState: 'needs_pin' })
    ;(engine as any).attachTransportListeners()
    let prompts = 0
    engine.on('pin-request', () => prompts++)
    const firstUnlock = engine.requestDeviceUnlock()
    firstUnlock.catch(() => {})
    await until(() => prompts === 1, 'first PIN grid')
    await engine.sendPin('11')
    await until(() => prompts === 2, 'retry PIN grid')
    expect(engine.getDeviceState().desktopPinFailures).toBe(1)
    debug.send(frame(T.MESSAGETYPE_DEBUGLINKGETSTATE))
    const first = await delegate.readChunk(true)
    expect(first.readUInt16BE(3)).toBe(T.MESSAGETYPE_DEBUGLINKSTATE)
    const length = first.readUInt32BE(5)
    const chunks = [first.subarray(9)]
    while (55 + (chunks.length - 1) * 63 < length) chunks.push((await delegate.readChunk(true)).subarray(1))
    const matrix = DebugLinkState.deserializeBinary(Buffer.concat(chunks).subarray(0, length)).getMatrix()!
    expect(matrix.split('').sort().join('')).toBe('123456789')
    await engine.sendPin(String(matrix.indexOf('1') + 1))
    await firstUnlock
    expect(engine.getDeviceState().state).toBe('ready')
    expect(engine.getDeviceState().desktopPinFailures).toBeUndefined()
    await wallet.clearSession()
    Object.assign(engine, { cachedFeatures: await wallet.getFeatures(), lastState: 'needs_pin' })
    const unlock = engine.requestDeviceUnlock()
    unlock.catch(() => {})
    for (let attempt = 3; attempt <= 5; attempt++) {
      await until(() => prompts === attempt, 'PIN request ' + attempt)
      await engine.sendPin('11')
    }
    await until(() => !!engine.getDeviceState().pinUnlockWaiting && !engine.getDeviceState().pinPromptOpen, 'retry countdown')
    await sleep(200)
    expect(prompts).toBe(5)
    expect(engine.getDeviceState().desktopPinFailures).toBe(3)
    expect(engine.getDeviceState().lastFailure?.code).toBe(7)
    const started = engine.getDeviceState().unlockRequestedAt
    expect(typeof started).toBe('number')
    await engine.cancelDevicePrompt()
    expect(engine.getDeviceState().pinUnlockPaused).toBe(true)
    engine.requestDeviceUnlock().catch(() => {})
    expect(engine.getDeviceState().pinUnlockWaiting).toBe(true)
    expect(engine.getDeviceState().unlockRequestedAt).toBe(started)
    // v7.14.2 standalone kkemu doesn't start the board tick. The countdown's
    // eventual PIN grid is exercised by the scripted transport and on hardware.
    await transport.disconnect()
  } finally {
    child?.kill()
    if (child) await child.exited
    main.close()
    debug.close()
    closeDb()
    rmSync(scratch, { recursive: true, force: true })
  }
}, 120000)
