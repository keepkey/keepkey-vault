/**
 * Bootloader mode, as the real engine reports it. The device sends only the
 * bootloader version and the installed firmware's hash; Features' version
 * fields are the BOOTLOADER's. The installed firmware's version comes from the
 * release table, else from a firmware-mode snapshot with the same hash.
 *
 * Owner's observation: a KeepKey on custom firmware (7.17 RC) in bootloader
 * mode got the "official firmware, up to date, replug" screen, because the
 * snapshot version (>= latest) was all the screen looked at.
 *
 * Run: bun test __tests__/bootloader-state.test.ts
 */
import { describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: { useKeyring: () => ({}) } }))
mock.module('usb', () => ({ usb: new EventEmitter() }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/tmp/kk-bootloader-state-unused' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/kk-bootloader-state-unused' } }))

// Firmware-mode snapshots this computer saved, by the hash the device reported.
const snapshots = new Map<string, any>()
const realDb = await import('../src/bun/db')
mock.module('../src/bun/db', () => ({ ...realDb, getSnapshotFeaturesByFirmwareHash: (hash: string) => snapshots.get(hash) ?? null }))

const { EngineController } = await import('../src/bun/engine-controller')
const { bootloaderView } = await import('../src/shared/app-phase')

const MULTI_7142 = 'caa53bd48e7a6c1f01dcf20ac434cefad0d72ea93a7b0ca688072f36a19d68df'
const ZCASH_UNSIGNED = '8ed86d578019f127998215268b75165b92c52948647a8b31949e4f311d695d3d'
const RC_717 = 'cd'.repeat(32) // a 7.17 release candidate: not in the release table

function inBootloader(firmwareHash: string) {
  const engine = new EngineController()
  const [major, minor, patch] = ((engine as any).latestBootloader as string).split('.').map(Number)
  Object.assign(engine, {
    lastState: 'bootloader',
    cachedFeatures: { bootloaderMode: true, majorVersion: major, minorVersion: minor, patchVersion: patch, firmwareHash },
  })
  return { state: engine.getDeviceState(), bootloader: `${major}.${minor}.${patch}` }
}

describe('installed firmware version in bootloader mode', () => {
  test('an official release: the table names it; firmwareVersion stays the bootloader', () => {
    const { state, bootloader } = inBootloader(MULTI_7142)
    expect(state.firmwareVersion).toBe(bootloader)
    expect(state.installedFirmwareVersion).toBe('7.14.2')
    expect(state.firmwareVerified).toBe(true)
  })

  test('custom firmware seen earlier in firmware mode: the snapshot names it, never official', () => {
    snapshots.set(RC_717, { majorVersion: 7, minorVersion: 17, patchVersion: 0, firmwareHash: RC_717 })
    const { state } = inBootloader(RC_717)
    expect(state.installedFirmwareVersion).toBe('7.17.0')
    expect(state.firmwareVerified).toBe(false)
    snapshots.clear()
  })

  test('custom firmware never seen: version unknown, not the bootloader version', () => {
    const { state } = inBootloader(RC_717)
    expect(state.installedFirmwareVersion).toBeUndefined()
  })
})

describe('which bootloader view the real engine state gets', () => {
  test('official and current: the replug view', () => {
    expect(bootloaderView(inBootloader(MULTI_7142).state)).toBe('official')
  })

  test('custom firmware newer than the latest release is not "official, up to date"', () => {
    snapshots.set(RC_717, { majorVersion: 7, minorVersion: 17, patchVersion: 0, firmwareHash: RC_717 })
    const { state } = inBootloader(RC_717)
    expect(state.needsFirmwareUpdate).toBe(false) // why the old screen said "up to date"
    expect(bootloaderView(state)).toBe('unrecognised')
    snapshots.clear()
  })

  test('a recognised in-house build is a developer build', () => {
    expect(bootloaderView(inBootloader(ZCASH_UNSIGNED).state)).toBe('in-house')
  })

  test('no firmware on flash', () => {
    expect(bootloaderView(inBootloader('00'.repeat(32)).state)).toBe('no-firmware')
  })
})
