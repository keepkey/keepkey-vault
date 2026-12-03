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

  test('a pairing timeout keeps retrying past the limit and never says to replug', () => {
    const engine = engineAtRetryLimit('WebUSB pairRawDevice timed out after 10000ms')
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

// The UI side, checked in source like device-wipe.test.ts does for PinEntry;
// the real clicks are covered by the Windows hardware handoff.
describe('PIN window during the countdown', () => {
  const read = (rel: string) => Bun.file(new URL(rel, import.meta.url)).text()
  test('Cancel while counting down asks first; only "Stop anyway" cancels', async () => {
    const pad = await read('../src/mainview/components/device/PinEntry.tsx')
    expect(pad).toContain('onClick={deviceAsking ? onCancel : () => setConfirmStop(true)}')
    expect(pad).toMatch(/onClick=\{\(\) => setConfirmStop\(false\)\}>\s*\{t\("pin\.keepWaiting"/)
    expect(pad).toMatch(/onClick=\{onCancel\}>\s*\{t\("pin\.stopAnyway"/)
  })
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
