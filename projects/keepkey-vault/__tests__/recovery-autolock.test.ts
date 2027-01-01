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
  function verifyFixture(autoLockDelayMs: number | undefined, settingsError?: string, dryRunError?: string) {
    const f = fixture({ initialized: true, settingsError })
    f.internal.wallet.getFeatures = async () => ({ initialized: true, autoLockDelayMs })
    f.internal.wallet.transport.call = async (type: number) => {
      f.calls.push([type === MESSAGETYPE_VERIFYMESSAGE ? 'wake' : 'dryRun', type])
      if (type === MESSAGETYPE_VERIFYMESSAGE) throw { message: { code: 8, message: 'Invalid signature' } }
      if (dryRunError) throw new Error(dryRunError)
    }
    const run = async () => ({
      outcome: await f.engine.verifySeed({ wordCount: 24 }).then(() => 'ok', (e: Error) => e.message),
      calls: f.calls.map(c => c[0]), busy: f.internal.verifyInProgress,
    })
    return { ...f, run }
  }

  test('a short auto-lock becomes 1 hour before the dry run; nothing is asked after the result', async () => {
    for (const error of [undefined, 'Action cancelled', 'Invalid mnemonic']) {
      const f = verifyFixture(600_000, undefined, error)
      expect(await f.run()).toEqual({ outcome: error ?? 'ok', calls: ['applySettings', 'wake', 'dryRun'], busy: false })
      expect(f.calls[0][1]).toEqual({ autoLockDelayMs: DEFAULT_AUTO_LOCK_MS })
    }
  })

  test('1 hour or longer is left alone', async () => {
    for (const ms of [DEFAULT_AUTO_LOCK_MS, RECOVERY_AUTO_LOCK_MS, undefined]) {
      expect(await verifyFixture(ms).run()).toEqual({ outcome: 'ok', calls: ['wake', 'dryRun'], busy: false })
    }
  })

  test('a "no" on the KeepKey starts no check; firmware that caps the delay still gets one', async () => {
    const no = await verifyFixture(600_000, 'Apply settings cancelled').run()
    expect(no).toEqual({ outcome: expect.stringContaining('confirm the 1 hour auto-lock'), calls: ['applySettings'], busy: false })
    const capped = await verifyFixture(600_000, 'Auto-lock delay must be at most 600 s').run()
    expect(capped).toEqual({ outcome: 'ok', calls: ['applySettings', 'wake', 'dryRun'], busy: false })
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
