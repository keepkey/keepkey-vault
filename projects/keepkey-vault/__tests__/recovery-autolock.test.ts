import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'events'

// Real controller, no native USB, no device I/O.
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({
  HIDKeepKeyAdapter: { useKeyring: () => ({}) },
}))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({
  NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) },
}))
mock.module('usb', () => ({ usb: new EventEmitter() }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/tmp/kk-recovery-autolock-unused' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/kk-recovery-autolock-unused' } }))

const { EngineController } = await import('../src/bun/engine-controller')
const { MESSAGETYPE_VERIFYMESSAGE, MESSAGETYPE_RECOVERYDEVICE } = (await import('@keepkey/device-protocol/lib/messages_pb')).MessageType
const { DEFAULT_AUTO_LOCK_MS, RECOVERY_AUTO_LOCK_MS } = await import('../src/shared/flags')

// Firmware 7.14.2 aborts a cipher recovery when the STORED auto-lock delay runs
// out (10 min on a wiped device); the delay inside RecoveryDevice is only
// written at the end. So the longer delay must reach the device first.
function fixture(opts: { settingsError?: string | Error; recoverErrors?: string[]; initialized?: boolean } = {}) {
  const engine = new EngineController()
  const internal = engine as any
  const calls: Array<[string, unknown]> = []
  const recoverErrors = [...(opts.recoverErrors ?? [])]
  const features = { initialized: false, majorVersion: 7, minorVersion: 14, patchVersion: 2, deviceId: 'fixture-only' }
  internal.wallet = {
    transport: new EventEmitter(),
    applySettings: async (s: unknown) => {
      calls.push(['applySettings', s])
      if (opts.settingsError) throw typeof opts.settingsError === 'string' ? new Error(opts.settingsError) : opts.settingsError
    },
    recover: async (r: any) => {
      calls.push(['recover', r.autoLockDelayMs])
      const err = recoverErrors.shift()
      if (err) throw new Error(err)
    },
    getFeatures: async () => features,
  }
  internal.activeTransport = 'webusb'
  internal.cachedFeatures = { ...features, initialized: opts.initialized ?? false }
  engine.on('recovery-error', () => {})
  return { engine, internal, calls }
}

const RECOVER = { wordCount: 24 as const, pin: true, passphrase: false }

describe('recovery auto-lock', () => {
  test('sets the long auto-lock before RecoveryDevice, recovery still commits the default', async () => {
    const { engine, internal, calls } = fixture()
    await engine.recoverDevice(RECOVER)
    expect(calls).toEqual([
      ['applySettings', { autoLockDelayMs: RECOVERY_AUTO_LOCK_MS }],
      ['recover', DEFAULT_AUTO_LOCK_MS],
    ])
    expect(internal.setupInProgress).toBe(false)
  })

  test('a refused or rejected ApplySettings never blocks the recovery', async () => {
    for (const settingsError of ['Apply settings cancelled', 'Unknown message', 'Auto-lock delay must be at most 600 s']) {
      const { engine, calls } = fixture({ settingsError })
      await engine.recoverDevice(RECOVER)
      expect(calls.map(c => c[0])).toEqual(['applySettings', 'recover'])
    }
  })

  test('the capped-firmware retry does not ask for the setting twice', async () => {
    const { engine, calls } = fixture({
      settingsError: 'Auto-lock delay must be at most 600 s',
      recoverErrors: ['Auto-lock delay must be at most 600 s'],
    })
    await engine.recoverDevice(RECOVER)
    expect(calls).toEqual([
      ['applySettings', { autoLockDelayMs: RECOVERY_AUTO_LOCK_MS }],
      ['recover', DEFAULT_AUTO_LOCK_MS],
      ['recover', undefined],
    ])
  })

  test('a set-up wallet is never asked to change its lock', async () => {
    const { engine, calls } = fixture({ initialized: true, recoverErrors: ['Device is already initialized'] })
    await expect(engine.recoverDevice(RECOVER)).rejects.toThrow('already initialized')
    expect(calls.map(c => c[0])).toEqual(['recover'])
  })

  test('a transport timeout on the auto-lock prompt is not hidden as "recovering anyway"', async () => {
    const { TransportTimeoutError } = await import('@keepkey/hdwallet-keepkey/dist/transport')
    const { engine, internal, calls } = fixture({ settingsError: new TransportTimeoutError('ApplySettings', 300000) as Error })
    await expect(engine.recoverDevice(RECOVER)).rejects.toThrow()
    expect(calls.map(c => c[0])).toEqual(['applySettings'])
    expect(internal.setupInProgress).toBe(false)
  })

  test('a word-not-found restart does not ask for the setting again', async () => {
    const { engine, calls } = fixture({ recoverErrors: ['Word not found'] })
    await engine.recoverDevice(RECOVER)
    expect(calls.map(c => c[0])).toEqual(['applySettings', 'recover', 'recover'])
  }, 10_000)
})

describe('seed verification auto-lock', () => {
  test('a dry run never changes the stored auto-lock, and always releases the device', async () => {
    for (const error of [undefined, 'Action cancelled', 'Invalid mnemonic']) {
      const { engine, internal, calls } = fixture({ initialized: true })
      internal.wallet.getFeatures = async () => ({ initialized: true, autoLockDelayMs: 60_000 })
      internal.wallet.transport.call = async (type: number) => {
        calls.push([type === MESSAGETYPE_VERIFYMESSAGE ? 'wake' : 'dryRun', type])
        if (type === MESSAGETYPE_VERIFYMESSAGE) throw { message: { code: 8, message: 'Invalid signature' } }
        if (error) throw new Error(error)
      }
      const outcome = await engine.verifySeed({ wordCount: 24 }).then(() => 'ok', (e: Error) => e.message)
      expect({ outcome, calls, busy: internal.verifyInProgress }).toEqual({ outcome: error ?? 'ok', calls: [['wake', MESSAGETYPE_VERIFYMESSAGE], ['dryRun', MESSAGETYPE_RECOVERYDEVICE]], busy: false })
    }
  })

  test('a KeepKey that does not answer the wake-up gets no dry run', async () => {
    const { TransportTimeoutError } = await import('@keepkey/hdwallet-keepkey/dist/transport')
    const { engine, internal, calls } = fixture({ initialized: true })
    internal.wallet.transport.call = async (type: number) => { calls.push(['call', type]); throw new TransportTimeoutError('VerifyMessage', 5000) }
    await expect(engine.verifySeed({ wordCount: 24 })).rejects.toThrow()
    expect(calls).toEqual([['call', MESSAGETYPE_VERIFYMESSAGE]])
    expect(internal.verifyInProgress).toBe(false)
  })
})

describe('REST recover-device', () => {
  // The REST route drives the wallet directly (no engine harness): check the
  // order in its source.
  test('stores the long auto-lock before RecoveryDevice', async () => {
    const src = await Bun.file(new URL('../src/bun/rest-api.ts', import.meta.url)).text()
    const route = src.slice(src.indexOf("'/system/initialize/recover-device'"), src.indexOf("'/system/initialize/load-device'"))
    const settings = route.indexOf('applySettings({ autoLockDelayMs: RECOVERY_AUTO_LOCK_MS })')
    expect(settings).toBeGreaterThan(-1)
    expect(settings).toBeLessThan(route.indexOf('wallet.recover('))
    expect(route.indexOf("getDeviceState().state === 'needs_init'")).toBeLessThan(settings)
  })
})
