/**
 * Setup asks the user to unplug (to reach the bootloader). A cached portfolio
 * from ANY earlier device switched on watch-only at that moment, and the
 * watch-only screen rendered before setup, unmounting the wizard mid-OOB and
 * mid-update (v1.5.3+). The setup lock must win.
 *
 * Run: bun test __tests__/app-phase.test.ts
 */
import { describe, expect, test } from 'bun:test'
import { autoUnlockKey, bootloaderView, deviceLockPresentation, resolveAppPhase, retainLivePortfolioSession, showWatchOnly, unlockErrorText, watchOnlyEndsForDevice } from '../src/shared/app-phase'

const base = { state: 'disconnected', oobLock: false, isClaimed: false, firmwareSkipped: false, wizardComplete: false }

describe('setup lock vs watch-only', () => {
  test('unplugging during setup keeps the wizard, even with a cached portfolio', () => {
    const phase = resolveAppPhase({ ...base, oobLock: true })
    expect(phase).toBe('setup')
    expect(showWatchOnly(true, phase)).toBe(false)
  })

  test('the lock also beats a transient claim error', () => {
    expect(resolveAppPhase({ ...base, state: 'connected_unpaired', isClaimed: true, oobLock: true })).toBe('setup')
  })

  test('outside setup, an unplugged device with a cache shows watch-only', () => {
    const phase = resolveAppPhase(base)
    expect(phase).toBe('splash')
    expect(showWatchOnly(true, phase)).toBe(true)
    expect(showWatchOnly(false, phase)).toBe(false)
  })
})

describe('resolveAppPhase', () => {
  test('device states', () => {
    expect(resolveAppPhase({ ...base, state: 'needs_firmware' })).toBe('setup')
    expect(resolveAppPhase({ ...base, state: 'bootloader' })).toBe('setup')
    expect(resolveAppPhase({ ...base, state: 'needs_init' })).toBe('setup')
    expect(resolveAppPhase({ ...base, state: 'ready' })).toBe('ready')
    expect(resolveAppPhase({ ...base, state: 'needs_pin' })).toBe('splash')
    expect(resolveAppPhase({ ...base, state: 'needs_firmware', firmwareSkipped: true })).toBe('ready')
    expect(resolveAppPhase({ ...base, state: 'needs_init', wizardComplete: true })).toBe('splash')
  })

  test('bootloader mode with nothing to install asks for a replug instead of looping setup', () => {
    expect(resolveAppPhase({ ...base, state: 'bootloader', bootloaderIdle: true })).toBe('leave-bootloader')
    expect(resolveAppPhase({ ...base, state: 'bootloader', bootloaderIdle: true, wizardComplete: true })).toBe('leave-bootloader')
    // A running setup (e.g. "Firmware Update Complete, replug") keeps the wizard.
    expect(resolveAppPhase({ ...base, state: 'bootloader', bootloaderIdle: true, oobLock: true })).toBe('setup')
    // Something to install: setup as before.
    expect(resolveAppPhase({ ...base, state: 'bootloader', bootloaderIdle: false })).toBe('setup')
  })
})

describe('bootloaderView: what a KeepKey in bootloader mode is shown instead of setup', () => {
  // As getDeviceState reports it: hash hex, the verdict from the release table,
  // and needsFirmwareUpdate from the installed version (table, else snapshot).
  const official = { state: 'bootloader', firmwareHash: 'ca'.repeat(32), firmwareVerified: true, firmwareRelease: 'v7.14.2', needsFirmwareUpdate: false, needsBootloaderUpdate: false }

  test('official firmware, up to date: replug', () => {
    expect(bootloaderView(official)).toBe('official')
  })

  test('official firmware with an update to install: setup, as before', () => {
    expect(bootloaderView({ ...official, needsFirmwareUpdate: true })).toBeNull()
    expect(bootloaderView({ ...official, needsBootloaderUpdate: true })).toBeNull()
  })

  test('custom firmware whose snapshot version is at or above the latest is not "official, up to date"', () => {
    const custom = { ...official, firmwareHash: 'cd'.repeat(32), firmwareVerified: false, firmwareRelease: undefined }
    expect(bootloaderView(custom)).toBe('unrecognised')
    // Older or unknown version: the same view, which leads with the official install.
    expect(bootloaderView({ ...custom, needsFirmwareUpdate: true })).toBe('unrecognised')
  })

  test('a recognised in-house build (suffixed tag) is its own view', () => {
    expect(bootloaderView({ ...official, firmwareVerified: false, firmwareRelease: 'v7.14.0-zcash', needsFirmwareUpdate: true })).toBe('in-house')
  })

  test('no firmware: an all-zero or empty hash', () => {
    for (const firmwareHash of ['0'.repeat(64), '', undefined]) {
      expect(bootloaderView({ ...official, firmwareHash, firmwareVerified: undefined, firmwareRelease: undefined, needsFirmwareUpdate: true })).toBe('no-firmware')
    }
  })

  test('the session factory flag is not tied to a device: it never hides the keep/replug exit', () => {
    // A new KeepKey's setup keeps the wizard through its own oobLock; the flag can
    // still be set from another KeepKey seen earlier (a 7.17 RC with no snapshot, say).
    const unknown = { ...official, firmwareHash: 'ab'.repeat(32), firmwareVerified: false, firmwareRelease: undefined, factoryFirmware: true }
    expect(bootloaderView({ ...unknown, needsFirmwareUpdate: true })).toBe('unrecognised')
    expect(bootloaderView({ ...unknown, needsFirmwareUpdate: false })).toBe('unrecognised')
    expect(resolveAppPhase({ ...base, state: 'bootloader', oobLock: true, bootloaderIdle: true })).toBe('setup')
  })

  test('only bootloader mode has a bootloader view', () => {
    for (const state of ['needs_firmware', 'needs_init', 'ready', 'disconnected']) expect(bootloaderView({ ...official, state })).toBeNull()
  })
})

describe('browsing an already opened wallet while its device is locked', () => {
  const ready = { state: 'ready', deviceId: 'device-a', activeTransport: 'webusb', initialized: true, isHiddenWallet: false }
  const locked = { ...ready, state: 'needs_pin' }
  const opened = retainLivePortfolioSession(null, ready)

  test('a cold locked connection cannot open the portfolio', () => {
    expect(retainLivePortfolioSession(null, locked)).toBeNull()
    expect(resolveAppPhase({ ...base, state: 'needs_pin', lockedPortfolioAvailable: false })).toBe('splash')
  })

  test('a PIN lock keeps the same live portfolio, with its normal device actions', () => {
    expect(retainLivePortfolioSession(opened, locked)).toEqual(opened)
    const phase = resolveAppPhase({ ...base, state: 'needs_pin', lockedPortfolioAvailable: true })
    expect(phase).toBe('ready')
    expect(showWatchOnly(false, phase)).toBe(false)
  })

  test('a device, transport, or wallet-mode change cannot inherit the open portfolio', () => {
    expect(retainLivePortfolioSession(opened, { ...locked, deviceId: 'device-b' })).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, activeTransport: 'emulator' })).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, isHiddenWallet: true })).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, deviceId: undefined })).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, activeTransport: null })).toBeNull()
  })

  test('every transition is reduced, including a quick replug of the same device', () => {
    let session = opened
    for (const state of ['disconnected', 'connected_unpaired', 'needs_pin']) {
      session = retainLivePortfolioSession(session, { ...ready, state })
    }
    expect(session).toBeNull()
    expect(retainLivePortfolioSession(session, ready)).toEqual(opened)
  })

  test('passphrase, seed-purge, and setup boundaries invalidate a previously opened wallet', () => {
    for (const state of ['needs_passphrase', 'needs_init', 'needs_firmware', 'bootloader', 'error']) {
      const session = retainLivePortfolioSession(opened, { ...ready, state })
      expect(session).toBeNull()
      expect(retainLivePortfolioSession(session, locked)).toBeNull()
    }
    // wallet-data-purged clears the RAM-only session before the next device push.
    expect(retainLivePortfolioSession(null, locked)).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, initialized: false })).toBeNull()
    expect(retainLivePortfolioSession(opened, { ...locked, wipePending: 'confirm' })).toBeNull()
  })

  test('a hidden wallet may keep only its current in-memory view through a PIN lock', () => {
    const hidden = { ...ready, isHiddenWallet: true }
    const session = retainLivePortfolioSession(null, hidden)
    expect(retainLivePortfolioSession(session, { ...hidden, state: 'needs_pin' })).toEqual(session)
    expect(retainLivePortfolioSession(session, { ...hidden, state: 'needs_passphrase' })).toBeNull()
  })

  test('locked continuity never overrides setup, claim, passphrase, or disconnect precedence', () => {
    const retained = { ...base, lockedPortfolioAvailable: true }
    expect(resolveAppPhase({ ...retained, state: 'needs_pin', oobLock: true })).toBe('setup')
    expect(resolveAppPhase({ ...retained, state: 'needs_pin', isClaimed: true })).toBe('claimed')
    for (const state of ['needs_passphrase', 'disconnected', 'connected_unpaired', 'error']) {
      expect(resolveAppPhase({ ...retained, state })).toBe('splash')
    }
    expect(resolveAppPhase({ ...retained, state: 'needs_init' })).toBe('setup')
  })
})

describe('a KeepKey plugged in locked unlocks without a click', () => {
  const locked = { phase: 'splash' as const, state: 'needs_pin', deviceId: 'KK1', activeTransport: 'webusb' }
  test('the PIN and then the passphrase prompt open on their own, once per connection', () => {
    expect(autoUnlockKey(locked)).toBe('KK1:webusb')
    expect(autoUnlockKey({ ...locked, state: 'needs_passphrase' })).toBe('KK1:webusb')
    expect(autoUnlockKey({ ...locked, activeTransport: 'hid' })).toBe('KK1:hid') // a new connection asks again
  })
  test('never over a pending wipe, setup, or a portfolio the device locked while open', () => {
    expect(autoUnlockKey({ ...locked, wipePending: 'confirm' })).toBeNull()
    expect(autoUnlockKey({ ...locked, wipePending: 'replug' })).toBeNull()
    expect(autoUnlockKey({ ...locked, phase: 'setup' })).toBeNull()
    expect(autoUnlockKey({ ...locked, phase: 'ready' })).toBeNull() // auto-lock timer: the banner offers Unlock
  })
  test('only a locked device that is fully identified', () => {
    for (const state of ['disconnected', 'connected_unpaired', 'ready', 'error', 'needs_init']) expect(autoUnlockKey({ ...locked, state })).toBeNull()
    expect(autoUnlockKey({ ...locked, deviceId: undefined })).toBeNull()
    expect(autoUnlockKey({ ...locked, activeTransport: null })).toBeNull()
  })
})

describe('view-only with the same KeepKey plugged in (audit v4 H3)', () => {
  test('locked device keeps its view-only wallet open', () => {
    expect(watchOnlyEndsForDevice('dev1', { state: 'needs_pin', deviceId: 'dev1' })).toBe(false)
    expect(watchOnlyEndsForDevice('dev1', { state: 'needs_passphrase', deviceId: 'dev1' })).toBe(false)
  })
  test('unlocked device takes over', () => {
    expect(watchOnlyEndsForDevice('dev1', { state: 'ready', deviceId: 'dev1' })).toBe(true)
    expect(watchOnlyEndsForDevice('dev1', { state: 'ready', deviceId: 'dev2' })).toBe(false)
  })
})

describe('Unlock button error text (audit v4 V8)', () => {
  test('a cancelled PIN entry shows nothing under Unlock', () => {
    expect(unlockErrorText(new Error('PIN entry cancelled'), 'fallback')).toBeNull()
    expect(unlockErrorText(new Error('KeepKey request cancelled'), 'fallback')).toBeNull()
    expect(unlockErrorText({ status: 499, message: 'anything' }, 'fallback')).toBeNull()
  })
  test('a real failure shows its text, or the fallback when it has none', () => {
    expect(unlockErrorText(new Error('Invalid PIN'), 'fallback')).toBe('Invalid PIN')
    expect(unlockErrorText(new Error(''), 'fallback')).toBe('fallback')
    expect(unlockErrorText(undefined, 'fallback')).toBe('fallback')
  })
})

describe('PIN surface on the current App route', () => {
  const options = { preReady: true, pinType: null, wipeDeferred: false, passphraseRequested: false } as const

  test('a cold lock, a firmware wait, and its current matrix occupy the same inline card', () => {
    expect(deviceLockPresentation({ ...options, view: 'locked' })).toBe('inline')
    expect(deviceLockPresentation({ ...options, view: 'pin-wait' })).toBe('inline')
    expect(deviceLockPresentation({ ...options, view: 'locked', pinType: 'current' })).toBe('inline')
  })

  test('a previously opened portfolio stays readable at idle and shows active requests on top', () => {
    const portfolio = { ...options, preReady: false } as const
    expect(deviceLockPresentation({ ...portfolio, view: 'locked' })).toBeNull()
    expect(deviceLockPresentation({ ...portfolio, view: 'pin-wait' })).toBe('overlay')
    expect(deviceLockPresentation({ ...portfolio, view: 'locked', pinType: 'current' })).toBe('overlay')
    expect(deviceLockPresentation({ ...portfolio, view: 'locked', passphraseRequested: true })).toBeNull()
  })

  test('setup and settings own their requested matrices, and a deferred wipe survives a replug', () => {
    for (const pinType of ['new-first', 'new-second'] as const) {
      expect(deviceLockPresentation({ ...options, preReady: false, view: null, pinType })).toBe('overlay')
    }
    expect(deviceLockPresentation({ ...options, view: 'wipe-pending', wipeDeferred: true })).toBe('inline')
    expect(deviceLockPresentation({ ...options, preReady: false, view: 'wipe-pending', wipeDeferred: true })).toBe('overlay')
    expect(deviceLockPresentation({ ...options, view: 'no-device' })).toBeNull()
  })
})
