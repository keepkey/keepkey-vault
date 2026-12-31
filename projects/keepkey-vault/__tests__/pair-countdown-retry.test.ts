import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('usb', () => ({ usb: new EventEmitter() }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/tmp/kk-pair-countdown-unused' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/kk-pair-countdown-unused' } }))

const { EngineController } = await import('../src/bun/engine-controller')

// A KeepKey counting down after wrong PINs (1024 s at 10 failures on 7.14.2)
// reads no USB, so pairing times out. Desktop used to give up after ~2 min and
// say "Unplug and re-plug", which starts the whole wait again (ticket 12-02).
function engineAtRetryLimit(lastError: string) {
  const engine = new EngineController() as any
  engine.lastError = lastError
  engine.retryCount = 24
  engine.syncState = () => {}
  return engine
}

test('a disconnected firmware-mode label is marked historical for five minutes only', () => {
  const engine = new EngineController() as any
  engine.cachedFeatures = { label: 'Office', bootloaderMode: false }
  engine.clearWallet()
  const last = engine.getDeviceState().lastFirmwareModeIdentity
  expect(last?.label).toBe('Office')
  expect(engine.getDeviceState().label).toBeUndefined()
  engine.cachedFeatures = { label: 'Replacement', bootloaderMode: true }
  engine.clearWallet()
  expect(engine.getDeviceState().lastFirmwareModeIdentity).toEqual(last)
  // A suspended machine can wake after expiry, before a timer callback runs.
  engine.lastFirmwareModeIdentity = { ...last, disconnectedAt: Date.now() - 5 * 60_000 }
  expect(engine.getDeviceState().lastFirmwareModeIdentity).toBeUndefined()
  engine.stop()
})

describe('pairing retries while the KeepKey does not answer', () => {
  test('a stuck USB indication reaches the UI and clears on a normal retry or disconnect', async () => {
    const engine = new EngineController() as any
    const changes: any[] = []
    engine.on('state-change', (state: any) => changes.push(state))
    const timeout = { usbDetected: true, keepKeyOnBus: true, error: 'INITIALIZE timed out after 5000 ms' }
    try {
      engine.initializeWallet = async () => ({ ...timeout, usbNeedsReplug: true })
      await engine.syncState()
      expect(changes.at(-1)).toMatchObject({ state: 'connected_unpaired', usbNeedsReplug: true })
      engine.clearRetry()
      engine.initializeWallet = async () => timeout
      await engine.syncState()
      expect(changes.at(-1).usbNeedsReplug).toBeFalsy()
      engine.clearRetry()
      engine.initializeWallet = async () => ({ ...timeout, usbNeedsReplug: true })
      await engine.syncState()
      expect(changes.at(-1).usbNeedsReplug).toBe(true)
      engine.updateState('disconnected')
      expect(changes.at(-1).usbNeedsReplug).toBeFalsy()
    } finally {
      engine.clearRetry()
      engine.stop()
    }
  })

  test('support diagnostics drop the previous pairing failure on manual reconnect', async () => {
    const engine = new EngineController() as any
    engine.syncState = () => {}
    engine.lastState = 'connected_unpaired'
    engine.lastError = 'EACCES old connection'
    engine.scheduleRetry()
    expect(engine.getSupportDiagnostics().firstError).toBe(engine.lastError)
    await engine.retryConnect()
    expect(engine.getSupportDiagnostics().firstError).toBeUndefined()
    engine.stop()
  })

  test.each([
    'WebUSB pairRawDevice timed out after 10000ms',
    'KeepKey did not answer within 5000ms while reconnecting',
  ])('keeps retrying past the limit without recommending a replug for %s', error => {
    const engine = engineAtRetryLimit(error)
    engine.scheduleRetry()
    expect(engine.lastState).not.toBe('error')
    expect(engine.retryTimer).not.toBeNull()
    expect(String(engine.lastError)).not.toMatch(/unplug|re-plug/i)
    engine.clearRetry()
  })

  test('a stuck handle that only a replug frees still gives up and says to replug', async () => {
    const { deviceErrorCopy } = await import('../src/mainview/lib/device-error-copy')
    const engine = engineAtRetryLimit('Your KeepKey is not responding. Unplug it and plug it back in.')
    engine.scheduleRetry()
    expect(engine.lastState).toBe('error')
    expect(deviceErrorCopy(engine.lastError).hintDefault).toMatch(/unplug and replug/i)
    engine.clearRetry()
  })

  test('the give-up message and the PIN unlock timeout are not treated as a countdown', async () => {
    const { isPairTimeout } = await import('../src/shared/usb-connection-error')
    expect(isPairTimeout('WebUSB pairRawDevice timed out after 10000ms')).toBe(true)
    expect(isPairTimeout('HID pairRawDevice timed out after 10000ms')).toBe(true)
    expect(isPairTimeout('Could not connect to KeepKey after multiple attempts. First error: WebUSB pairRawDevice timed out after 10000ms')).toBe(false)
    expect(isPairTimeout('Your KeepKey is not responding. Unplug it and plug it back in.')).toBe(false)
    expect(isPairTimeout('LIBUSB_ERROR_BUSY')).toBe(false)
    expect(isPairTimeout(null)).toBe(false)
  })

  test('giving up keeps the first error and reads as "can\'t open", not "not answering"', async () => {
    const { usbConnectionErrorKind } = await import('../src/shared/usb-connection-error')
    const engine = new EngineController() as any
    engine.syncState = () => {}
    engine.lastError = 'LIBUSB_ERROR_ACCESS'
    engine.scheduleRetry() // first retry
    engine.lastError = 'Unable to claim interface.'
    engine.retryCount = 24
    engine.scheduleRetry()
    expect(engine.lastState).toBe('error')
    expect(engine.lastError).toContain('after multiple attempts')
    expect(engine.lastError).toContain('LIBUSB_ERROR_ACCESS')
    expect(usbConnectionErrorKind(engine.lastError)).toBe('cant-open')
    engine.clearRetry()
  })

  // Timeouts retry without limit, but only the newest error is checked: one
  // BUSY after 24 timeouts gives up. The first error says it was counting down.
  test('giving up after pairing timeouts reads as "not answering" and never says to replug', async () => {
    const { usbConnectionErrorKind } = await import('../src/shared/usb-connection-error')
    const engine = new EngineController() as any
    engine.syncState = () => {}
    engine.lastError = 'WebUSB pairRawDevice timed out after 10000ms'
    for (let i = 0; i < 30; i++) engine.scheduleRetry()
    expect(engine.lastState).not.toBe('error')
    engine.lastError = 'LIBUSB_ERROR_BUSY'
    engine.scheduleRetry()
    expect(engine.lastState).toBe('error')
    expect(engine.lastError).toContain('First error: WebUSB pairRawDevice timed out')
    expect(usbConnectionErrorKind(engine.lastError)).toBe('not-answering')
    expect(String(engine.lastError)).not.toMatch(/unplug|re-plug/i)
    engine.clearRetry()
  })

  test('control: another app holding the KeepKey still gives up after the limit', () => {
    const engine = engineAtRetryLimit('LIBUSB_ERROR_BUSY')
    engine.scheduleRetry()
    expect(engine.lastState).toBe('error')
    engine.clearRetry()
  })
})

// The rendered Stop and Resume controls are exercised in pin-entry-deferred-wipe.test.tsx.
describe('PIN window during the countdown', () => {
  const read = (rel: string) => Bun.file(new URL(rel, import.meta.url)).text()
  test('Unlock stays available while a cancelled countdown can be resumed', async () => {
    const app = await read('../src/mainview/App.tsx')
    expect(app).toContain('const unlockBusy = unlocking && !unlockPaused')
    expect(app).toContain('const showUnlockButton = !unlockBusy &&')
    expect(app).toContain('if (unlockPaused) void rpcRequest("requestDeviceUnlock", undefined, 0)')
  })
  test('the automatic-wait hint names the firmware 7.14.2 screen', async () => {
    const nav = JSON.parse(await read('../src/mainview/i18n/locales/en/nav.json'))
    expect(nav.deviceErrorNotAnsweringHint).toMatch(/leave it plugged in/)
    expect(nav.deviceErrorNotAnsweringHint).toContain('Previous PIN Failures: Wait') // the 7.14.2 screen text
  })
})

/** KEEPKEY-295. Keep waiting on the same quarantined handle and only pair a fresh one.
 * Simulates the host callbacks on restart. No USB calls or firmware wait. */
test('KEEPKEY-295: an INITIALIZE timeout survives handle quarantine and a new handle pairs', async () => {
  const { usb } = await import('usb')
  const listDevices = usb.getDeviceList
  Object.assign(usb, { getDeviceList: () => [{ deviceDescriptor: { idVendor: 0x2B24 } }] })
  const engine = new EngineController() as any
  const { isUnreleasable } = await import('../src/bun/webusb-recovery')
  const { isPairTimeout } = await import('../src/shared/usb-connection-error')
  let pairCalls = 0
  let stillCountingDown = true
  const handle = {
    opened: false,
    async close() { if (!stillCountingDown) this.opened = false },
    async reset() {},
  }
  engine.hidAdapter = { getDevice: async () => undefined }
  engine.webUsbAdapter = {
    getDevice: async () => handle,
    pairRawDevice: async () => {
      pairCalls++
      handle.opened = true
      if (stillCountingDown) throw new Error('INITIALIZE timed out after 5000 ms')
      return { transport: {} }
    },
  }
  engine.syncState = () => {}
  try {
    const first = await engine.initializeWallet()
    expect(isPairTimeout(first.error)).toBe(true)
    expect(first.usbNeedsReplug).toBe(true)
    expect(isUnreleasable(handle)).toBe(true)
    engine.lastError = first.error
    engine.scheduleRetry()
    expect(engine.retryTimer).not.toBeNull()
    engine.clearRetry()
    for (let attempt = 2; attempt <= 27; attempt++) {
      const later = await engine.initializeWallet()
      expect(isPairTimeout(later.error)).toBe(true)
      expect(later.usbNeedsReplug).toBe(true)
      engine.lastError = later.error
      engine.scheduleRetry()
      expect(engine.retryTimer).not.toBeNull()
      engine.clearRetry()
    }
    expect(pairCalls).toBe(1)
    expect(engine.lastState).not.toBe('error')
    stillCountingDown = false
    const replacement = { ...handle, opened: false }
    engine.webUsbAdapter.getDevice = async () => replacement
    const result = await engine.initializeWallet()
    expect(result.wallet).toBeDefined()
    expect(result.usbNeedsReplug).toBeFalsy()
    expect(pairCalls).toBe(2)
    expect(isUnreleasable(handle)).toBe(true)
  } finally {
    Object.assign(usb, { getDeviceList: listDevices })
    engine.clearRetry()
  }
}, 10_000)

// HDWallet throws a decoded Failure event. Its message is itself an object.
// A failure in support reporting used to skip cleanup until the next retry.
test('a firmware failure releases the WebUSB session and permits a fresh attempt', async () => {
  const { usb } = await import('usb')
  const original = usb.getDeviceList
  Object.assign(usb, { getDeviceList: () => [{ deviceDescriptor: { idVendor: 0x2b24 } }] })
  const engine = new EngineController() as any
  let closes = 0
  let attempts = 0
  const handle = {
    opened: false,
    getEndpoint() {},
    async close() { closes++; this.opened = false },
    async reset() {},
  }
  engine.hidAdapter = { getDevice: async () => undefined }
  engine.webUsbAdapter = {
    getDevice: async () => handle,
    pairRawDevice: async () => {
      handle.opened = true
      if (++attempts === 1) {
        throw { message_type: 'FAILURE', message_enum: 3, message: { code: 9, message: 'Device refused initialization' }, from_wallet: true }
      }
      return { transport: {} }
    },
  }
  try {
    const { resolveDeviceView } = await import('../src/shared/device-view')
    await engine.syncState()
    engine.clearRetry()
    const state = engine.getDeviceState()
    expect(resolveDeviceView(state)).toBe('error')
    expect(state.error).toBe('Device refused initialization')
    expect(closes).toBe(1)
    expect(handle.opened).toBe(false)
    const second = await engine.initializeWallet()
    expect(second.wallet).toBeDefined()
    expect(attempts).toBe(2)
    const events = engine.supportEvents.snapshot()
    expect(events).toContainEqual(expect.objectContaining({
      type: 'transport', transport: 'webusb', result: 'failed', error: expect.objectContaining({ kind: 'unknown' }),
    }))
    expect(JSON.stringify(events)).not.toContain('Device refused initialization')
  } finally {
    Object.assign(usb, { getDeviceList: original })
    engine.clearRetry()
    const { forceReleaseWebUsb } = await import('../src/bun/webusb-recovery')
    await forceReleaseWebUsb(handle)
  }
})

test('HID firmware failures return text and retain the permission diagnostic', async () => {
  const { usb } = await import('usb')
  const original = usb.getDeviceList
  Object.assign(usb, { getDeviceList: () => [{ deviceDescriptor: { idVendor: 0x2b24 } }] })
  const engine = new EngineController() as any
  engine.webUsbAdapter = { getDevice: async () => undefined }
  engine.hidAdapter = {
    getDevice: async () => ({}),
    pairRawDevice: async () => { throw { message: { code: 9, message: 'EACCES denied for a test device' } } },
  }
  try {
    const result = await engine.initializeWallet()
    expect(result.error).toBe('EACCES denied for a test device')
    expect(result.permissionDenied).toBe(true)
    expect(engine.supportEvents.snapshot()).toContainEqual(expect.objectContaining({
      type: 'transport', transport: 'hid', result: 'failed', error: { kind: 'in-use', code: 'EACCES' },
    }))

    engine.hidAdapter.pairRawDevice = async () => { throw { message: { code: 9 } } }
    const withoutText = await engine.initializeWallet()
    expect(withoutText.error).toBe('Device pairing failed (code 9)')
    expect(withoutText.permissionDenied).toBe(false)
  } finally {
    Object.assign(usb, { getDeviceList: original })
    engine.clearRetry()
  }
})
