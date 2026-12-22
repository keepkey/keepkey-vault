import { DEVICE_UNRESPONSIVE_MESSAGE } from './device-messages'
import type { DeviceStateInfo } from './types'
import { isPairTimeout, usbConnectionErrorKind } from './usb-connection-error'

export type DeviceView = 'flashing' | 'awaiting-replug-after-flash' | 'linux-udev-blocked' | 'no-device'
  | 'connecting' | 'cant-open' | 'not-answering' | 'wipe-pending' | 'pin-wait' | 'locked' | 'passphrase'
  | 'bootloader-official' | 'bootloader-inhouse' | 'bootloader-unrecognised' | 'bootloader-unknown'
  | 'bootloader-empty' | 'firmware-update' | 'bitcoin-only-locked' | 'not-set-up' | 'emulator-error' | 'error'

/** Describes the device. App phase separately owns wizard continuity, overlays and live portfolios. */
export function resolveDeviceView(d: DeviceStateInfo): DeviceView | null {
  if (d.updatePhase === 'flashing') return 'flashing'
  if (d.updatePhase === 'rebooting') return 'awaiting-replug-after-flash'
  if (d.linuxUdevPermissionDenied) return 'linux-udev-blocked'
  if (d.state === 'disconnected') return 'no-device'
  const kind = usbConnectionErrorKind(d.error)
  if (d.state === 'connected_unpaired' || d.state === 'error') {
    if (kind === 'reconnecting' || (d.state === 'connected_unpaired' && !d.error)) return 'connecting'
    if (kind === 'cant-open' || kind === 'in-use') return 'cant-open'
    if (kind === 'not-answering' || d.error === DEVICE_UNRESPONSIVE_MESSAGE ||
        (d.state === 'connected_unpaired' && isPairTimeout(d.error))) return 'not-answering'
    if (kind === 'wipe-pending' || d.wipePending) return 'wipe-pending'
    if (d.isEmulator || kind === 'emulator-stopped') return 'emulator-error'
    return 'error'
  }
  if (d.wipePending) return 'wipe-pending'
  switch (d.state) {
    case 'needs_pin': return d.pinUnlockWaiting && !d.pinPromptOpen ? 'pin-wait' : 'locked'
    case 'needs_passphrase': return 'passphrase'
    case 'bootloader':
      if (!d.firmwareHash || /^0+$/.test(d.firmwareHash)) return 'bootloader-empty'
      if (d.firmwareVerified) return 'bootloader-official'
      if (d.firmwareRelease) return 'bootloader-inhouse'
      return d.firmwareVerified === false ? 'bootloader-unrecognised' : 'bootloader-unknown'
    case 'needs_firmware': return 'firmware-update'
    case 'needs_init': return d.firmwareVariant === 'bitcoin-only-locked' ? 'bitcoin-only-locked' : 'not-set-up'
    case 'ready': return null
    default: return d.state satisfies never
  }
}
