import { expect, test } from 'bun:test'
import { resolveDeviceView } from '../src/shared/device-view'
import { DEVICE_RECONNECTING_MESSAGE, DEVICE_UNRESPONSIVE_MESSAGE, UNLOCK_TIMEOUT_MESSAGE, EMULATOR_UNLOCK_TIMEOUT_MESSAGE } from '../src/shared/device-messages'
import type { DeviceStateInfo } from '../src/shared/types'

const resolve = (d: Partial<DeviceStateInfo>) => resolveDeviceView({ state: 'disconnected', updatePhase: 'idle', ...d } as DeviceStateInfo)
const cases: [Partial<DeviceStateInfo>, string | null][] = [
  [{ updatePhase: 'flashing', linuxUdevPermissionDenied: true }, 'flashing'],
  [{ updatePhase: 'rebooting', state: 'needs_pin' }, 'awaiting-replug-after-flash'],
  [{ linuxUdevPermissionDenied: true }, 'linux-udev-blocked'],
  [{}, 'no-device'],
  [{ state: 'connected_unpaired' }, 'connecting'],
  [{ state: 'error', error: DEVICE_RECONNECTING_MESSAGE }, 'connecting'],
  [{ state: 'connected_unpaired', error: 'LIBUSB_ERROR_ACCESS' }, 'cant-open'],
  [{ state: 'connected_unpaired', error: 'Initialize timed out' }, 'not-answering'],
  [{ state: 'error', error: DEVICE_UNRESPONSIVE_MESSAGE }, 'not-answering'],
  [{ state: 'error', error: UNLOCK_TIMEOUT_MESSAGE }, 'not-answering'],
  [{ state: 'needs_pin', wipePending: 'replug', pinUnlockWaiting: true }, 'wipe-pending'],
  [{ state: 'needs_pin', pinUnlockWaiting: true }, 'pin-wait'],
  [{ state: 'needs_pin', pinUnlockPaused: true }, 'locked'],
  [{ state: 'needs_pin', pinUnlockWaiting: true, pinPromptOpen: true }, 'locked'],
  [{ state: 'needs_passphrase' }, 'passphrase'],
  [{ state: 'bootloader', firmwareHash: 'ab', firmwareVerified: true }, 'bootloader-official'],
  [{ state: 'bootloader', firmwareHash: 'ab', firmwareRelease: 'dev' }, 'bootloader-inhouse'],
  [{ state: 'bootloader', firmwareHash: 'ab', firmwareVerified: false }, 'bootloader-unrecognised'],
  [{ state: 'bootloader', firmwareHash: 'ab' }, 'bootloader-unknown'],
  [{ state: 'bootloader', firmwareHash: '0000' }, 'bootloader-empty'],
  [{ state: 'needs_firmware' }, 'firmware-update'],
  [{ state: 'needs_init', firmwareVariant: 'bitcoin-only-locked' }, 'bitcoin-only-locked'],
  [{ state: 'needs_init' }, 'not-set-up'],
  [{ state: 'error', error: EMULATOR_UNLOCK_TIMEOUT_MESSAGE }, 'emulator-error'],
  [{ state: 'error' }, 'error'],
  [{ state: 'ready' }, null],
]
for (const [device, expected] of cases) test(JSON.stringify(device), () => expect(resolve(device)).toBe(expected))
