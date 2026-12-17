import { expect, mock, test } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { DeviceStateInfo } from '../src/shared/types'
import { resolveDeviceView, type DeviceView } from '../src/shared/device-view'

const element = (tag: string) => ({ children, as, type, role, 'aria-label': label }: any) =>
  React.createElement(as || tag, { type, role, 'aria-label': label }, children)
mock.module('../src/mainview/lib/rpc', () => ({ rpcRequest: async () => {}, rpcFire: () => {} }))
mock.module('../src/mainview/components/AssetIcon', () => ({ AssetIcon: () => null }))
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Text: element('span'), Flex: element('div'), Button: element('button') }))
mock.module('../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (s: string) => s }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o: any = {}) =>
  (o.defaultValue || k).replace(/{{(\w+)}}/g, (_m: string, name: string) => String(o[name])) }) }))
const { DeviceStatusCard } = await import('../src/mainview/components/device/DeviceStatusCard')
function render(d: Partial<DeviceStateInfo>, compact = false) {
  const device = { state: 'disconnected', updatePhase: 'idle', ...d } as DeviceStateInfo
  return renderToStaticMarkup(<DeviceStatusCard view={resolveDeviceView(device)!} device={device} compact={compact} onInstall={() => {}} />)
    .replace(/&#x27;/g, "'").replace(/&quot;/g, '"')
}

const views: Record<DeviceView, [Partial<DeviceStateInfo>, string]> = {
  flashing: [{ updatePhase: 'flashing' }, 'Do not disconnect'],
  'awaiting-replug-after-flash': [{ updatePhase: 'rebooting' }, 'until its screen asks you to unplug'],
  'linux-udev-blocked': [{ linuxUdevPermissionDenied: true }, 'Linux is blocking access'],
  'no-device': [{}, 'Searching for KeepKey'],
  connecting: [{ state: 'connected_unpaired' }, 'connecting'],
  'cant-open': [{ state: 'connected_unpaired', error: 'LIBUSB_ERROR_ACCESS' }, "Can't open"],
  'not-answering': [{ state: 'connected_unpaired', error: 'Initialize timed out' }, 'Desktop connects by itself'],
  'wipe-pending': [{ state: 'needs_pin', wipePending: 'replug' }, 'plug it back in to wipe'],
  'pin-wait': [{ state: 'needs_pin', pinUnlockWaiting: true, unlockRequestedAt: Date.now() }, 'Waiting for your KeepKey to ask for the PIN'],
  locked: [{ state: 'needs_pin' }, 'Unlock your KeepKey'],
  passphrase: [{ state: 'needs_passphrase' }, 'Passphrase required'],
  'bootloader-official': [{ state: 'bootloader', bootloaderMode: true, firmwareHash: 'abc', firmwareVerified: true, installedFirmwareVersion: '7.14.2', firmwareVersion: '2.1.4' }, '7.14.2 · Official'],
  'bootloader-inhouse': [{ state: 'bootloader', firmwareHash: 'abc', firmwareRelease: 'dev' }, 'developer build'],
  'bootloader-unrecognised': [{ state: 'bootloader', firmwareHash: 'abc', firmwareVerified: false }, "isn't an official"],
  'bootloader-unknown': [{ state: 'bootloader', firmwareHash: 'abc' }, "can't confirm"],
  'bootloader-empty': [{ state: 'bootloader' }, 'have your recovery sentence ready'],
  'firmware-update': [{ state: 'needs_firmware' }, 'A firmware update is available'],
  'bitcoin-only-locked': [{ state: 'needs_init', firmwareVariant: 'bitcoin-only-locked' }, 'Reinstall Bitcoin-only firmware'],
  'not-set-up': [{ state: 'needs_init' }, 'Choose your setup method'],
  'emulator-error': [{ state: 'error', error: 'The emulator stopped waiting for its PIN. Stop and start the emulator, or switch wallets, to unlock it again.' }, 'The emulator stopped waiting'],
  error: [{ state: 'error', error: 'unexpected' }, 'unexpected'],
}
for (const [view, [device, expected]] of Object.entries(views)) test(view, () => {
  const html = render(device)
  expect(html).toContain(expected)
  expect(html).toContain('<summary')
  expect(html).toContain('aria-label=')
  expect(html).toContain('Get help with this</button>')
})
test('missing version and pre-flash facts never appear as current firmware', () => {
  const missing = render({ state: 'needs_pin', firmwareVersion: '0.0.0', bootloaderVersion: '0.0.0' })
  expect(missing).not.toContain('0.0.0')
  const updating = render({ updatePhase: 'flashing', firmwareVersion: '7.14.2', firmwareVerified: true })
  expect(updating).not.toContain('7.14.2')
  expect(updating).not.toContain('Official')
})

test('cached identity is marked last connected and the card shows unknown facts', () => {
  const html = render({ lastFirmwareModeIdentity: { label: 'Office', disconnectedAt: Date.now() }, usbDeviceCount: 2 })
  expect(html).toContain('Last connected as Office')
  expect(html).toContain('More than one KeepKey')
  expect(html).toContain('Unknown')
})
test('setup chrome includes observed erasure without claiming why it happened', () => {
  const html = render({ state: 'needs_init', erasedAfterPinFailure: true }, true)
  expect(html).toContain('was erased after the PIN entry')
  expect(html).not.toContain('<details')
})

test('an unmatched bootloader hash labels the snapshot version as last seen', () => {
  const html = render({ state: 'bootloader', bootloaderMode: true, firmwareHash: 'abc',
    firmwareVerified: false, installedFirmwareVersion: '7.14.2', firmwareVersion: '2.1.4' })
  expect(html).toContain('Last seen: 7.14.2')
  expect(html).not.toContain('2.1.4 · Not recognised')
})
test('wizard status carries the live device name, firmware and transport', () => {
  const html = render({ state: 'needs_init', label: 'Office', firmwareVersion: '7.14.2', activeTransport: 'webusb' }, true)
  expect(html).toContain('Office')
  expect(html).toContain('7.14.2')
  expect(html).toContain('WEBUSB')
})

test('the compact post-flash instruction waits for the on-device prompt', () => {
  expect(render({ updatePhase: 'rebooting' }, true)).toContain('until its screen asks you to unplug')
})

test('a quarantined USB handle requires a fresh connection only after a PIN countdown ends', () => {
  const stuck = { state: 'connected_unpaired', error: 'INITIALIZE timed out after 5000 ms', usbNeedsReplug: true } as const
  const html = render(stuck)
  expect(html).toContain('leave it plugged in until the countdown ends')
  expect(html).toContain('Once the device is idle, unplug it and plug it back in')
  expect(html).not.toContain('connects by itself')
  expect(render({ ...stuck, state: 'error' })).toContain('Once the device is idle, unplug it and plug it back in')
  expect(render({ ...stuck, usbNeedsReplug: false })).toContain('connects by itself')
  expect(render({ ...stuck, updatePhase: 'flashing' })).toContain('Do not disconnect')
  expect(render({ ...stuck, state: 'disconnected' })).not.toContain('Once the device is idle')
})
