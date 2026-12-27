// What a KeepKey in bootloader mode is shown (BootloaderModeView). Chakra is replaced by
// plain elements that keep the styling props, and t() returns the English default, so the
// test reads what the user would see.
import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const element = (tag: string) => ({ children, as: _as, ...props }: any) => React.createElement(tag,
  Object.fromEntries(Object.entries(props).filter(([, v]) => typeof v === 'string').map(([k, v]) => [/^(aria-|role|title)/.test(k) ? k : `data-${k.toLowerCase()}`, v])), children)
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), Text: element('span'), Button: element('button') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({
  t: (_key: string, o: any = {}) => String(o.defaultValue ?? _key).replace(/{{(\w+)}}/g, (_, k) => String(o[k])),
}) }))

const { BootloaderModeView } = await import('../src/mainview/components/BootloaderModeView')

const device = {
  updatePhase: 'idle' as const, installedFirmwareVersion: '7.14.2', installedBitcoinOnly: false, firmwareHash: 'ca'.repeat(32),
  firmwareRelease: 'v7.14.2', needsFirmwareUpdate: false, bootloaderVersion: '2.1.4', bootloaderVerified: true,
}
const render = (view: any, d: Partial<typeof device> | Record<string, unknown> = {}) =>
  renderToStaticMarkup(<BootloaderModeView view={view} device={{ ...device, ...d } as any} onInstall={() => {}} />)
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')
const PRIMARY = 'data-bg="var(--gold-fill)"'
const REPLUG = 'Unplug your KeepKey and plug it back in without holding the button.'

describe('official firmware, up to date', () => {
  const html = render('official')
  test('update mode, the version with an Official badge, replug without the button', () => {
    expect(text(html)).toContain('Your KeepKey is in update mode')
    expect(text(html)).toContain('Firmware v7.14.2 Official')
    expect(text(html)).toContain(REPLUG)
  })
  test('nothing to install', () => {
    expect(html).not.toContain('Install official firmware')
  })
  test('a Bitcoin-only device says so', () => {
    expect(text(render('official', { installedFirmwareVersion: '7.14.3', installedBitcoinOnly: true }))).toContain('v7.14.3 Bitcoin-only Official')
  })
  test('while a flash runs it claims nothing about the firmware', () => {
    const flashing = text(render('official', { updatePhase: 'flashing' }))
    expect(flashing).not.toContain('up to date')
    expect(flashing).not.toContain('v7.14.2')
  })
})

describe('recognised in-house build', () => {
  const html = render('in-house', { installedFirmwareVersion: '7.14.0', firmwareRelease: 'v7.14.0-zcash', needsFirmwareUpdate: true })
  test('calm: a developer build, not an official release', () => {
    expect(text(html)).toContain('Your KeepKey is in update mode')
    expect(text(html)).toContain('developer build (v7.14.0-zcash)')
    expect(text(html)).toContain('Developer build')
    expect(text(html)).not.toContain('isn\'t an official')
    expect(html).not.toContain('var(--rose)')
  })
  test('offers official firmware and keeping this one', () => {
    expect(html).toContain('Install official firmware')
    expect(text(html)).toContain(`Or keep this firmware: ${REPLUG}`)
  })
})

describe('unrecognised firmware', () => {
  test('version at or above the latest: says plainly it is not an official KeepKey firmware, with the hash', () => {
    const html = render('unrecognised', { installedFirmwareVersion: undefined, firmwareRelease: undefined, firmwareHash: 'cd'.repeat(32), needsFirmwareUpdate: false })
    expect(text(html)).toContain('This isn\'t an official KeepKey firmware')
    expect(text(html)).toContain('Firmware version unknown Not recognised')
    expect(text(html)).toContain(`${'cd'.repeat(8)}…`)
  })

  test('older or unknown version: the table starts at 6.0.0, so factory and 5.x official are only "can\'t confirm"', () => {
    const shown = text(render('unrecognised', { installedFirmwareVersion: '4.0.0', firmwareRelease: undefined, needsFirmwareUpdate: true }))
    expect(shown).toContain('KeepKey Desktop can\'t confirm this firmware')
    expect(shown).not.toContain('isn\'t an official')
    expect(shown).toContain('older official release')
  })

  test('version at or above the latest (a 7.17 RC): keep it first, install official second', () => {
    const html = render('unrecognised', { installedFirmwareVersion: '7.17.0', firmwareRelease: undefined, needsFirmwareUpdate: false })
    const shown = text(html)
    expect(shown).toContain('v7.17.0 Not recognised')
    expect(shown.indexOf(`To keep this firmware: ${REPLUG}`)).toBeGreaterThan(-1)
    expect(shown.indexOf(`To keep this firmware: ${REPLUG}`)).toBeLessThan(shown.indexOf('Install official firmware'))
    expect(html).not.toContain(PRIMARY) // install is not the main action
    expect(shown).toContain('can erase the wallet on this KeepKey')
  })

  test('older or unknown version: install official first, and keeping it is still offered', () => {
    const html = render('unrecognised', { installedFirmwareVersion: '7.10.0', firmwareRelease: undefined, needsFirmwareUpdate: true })
    const shown = text(html)
    expect(html).toContain(PRIMARY)
    expect(shown.indexOf('Install official firmware')).toBeLessThan(shown.indexOf(`Or keep this firmware: ${REPLUG}`))
    expect(shown).toContain('can erase the wallet on this KeepKey')
  })
})

describe('while a flash runs', () => {
  test('never says to unplug, and offers no install over it', () => {
    for (const [view, needsFirmwareUpdate] of [['official', false], ['in-house', true], ['unrecognised', false], ['unrecognised', true], ['no-firmware', true]] as const) {
      const html = render(view, { updatePhase: 'flashing', firmwareRelease: view === 'in-house' ? 'v7.14.0-zcash' : undefined, needsFirmwareUpdate })
      expect(text(html)).not.toContain('Unplug')
      expect(html).not.toContain('Install official firmware')
    }
  })
  test('after the flash, while it reboots, every view says to replug', () => {
    for (const view of ['official', 'in-house', 'unrecognised', 'no-firmware']) {
      expect(text(render(view, { updatePhase: 'rebooting' }))).toContain(REPLUG)
    }
  })
})

describe('no firmware', () => {
  const html = render('no-firmware', { installedFirmwareVersion: undefined, firmwareRelease: undefined, firmwareHash: '0'.repeat(64), needsFirmwareUpdate: true })
  test('install official; installing erases any wallet left on it; recovery sentence ready', () => {
    expect(text(html)).toContain('Your KeepKey has no firmware')
    expect(text(html)).toContain('Installing erases any wallet still on this KeepKey, so have your recovery sentence ready.')
    expect(html).toContain(PRIMARY)
    expect(html).toContain('Install official firmware')
  })
  test('never claims a firmware version, and never the bootloader version as one', () => {
    expect(text(html)).not.toContain('Firmware v')
    expect(text(html)).toContain('Bootloader v2.1.4 Official')
  })
})

describe('bootloader verdict has three values', () => {
  test('official / not recognised / unknown (no manifest)', () => {
    expect(text(render('official', { bootloaderVerified: true }))).toContain('Bootloader v2.1.4 Official')
    expect(text(render('official', { bootloaderVerified: false }))).toContain('Bootloader v2.1.4 Not recognised')
    const unknown = text(render('official', { bootloaderVerified: undefined }))
    expect(unknown).toContain('Bootloader v2.1.4 Unknown')
    expect(unknown).not.toContain('Not recognised')
  })
})
