// What the splash error dialog tells the user. A KeepKey counting down after
// wrong PINs reads no USB; unplugging it starts the whole wait again (1024 s at
// 10 failures). The PIN unlock timeout and a restart mid-wait used to say
// "Unplug and replug" (design 12-02, slice 1).
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TransportTimeoutError } from '@keepkey/hdwallet-keepkey'
import { deviceErrorCopy } from '../src/mainview/lib/device-error-copy'
import * as M from '../src/shared/device-messages'
import { SUPPORTED_LANGUAGES } from '../src/mainview/i18n/languages'

const nav = (language: string) => JSON.parse(readFileSync(path.join(import.meta.dir, `../src/mainview/i18n/locales/${language}/nav.json`), 'utf8'))
const en = nav('en')
const shown = (error: string, retrying = false) => {
  const copy = deviceErrorCopy(error, retrying)
  return { title: en[copy.status], hint: en[copy.hint], copy }
}
const REPLUG = /unplug|replug|re-plug|reconnect/i
// What Desktop stores when Initialize gets no reply: hdwallet's real wording.
const INITIALIZE_TIMEOUT = `${M.DEVICE_READ_FAILED_PREFIX}${String(new TransportTimeoutError('Initialize', 5000))}`
const giveUp = (first: string) => `${M.PAIR_GAVE_UP_MESSAGE} First error: ${first}`
const PAIR_TIMEOUT = 'WebUSB pairRawDevice timed out after 10000ms'

describe('device error dialog copy', () => {
  for (const [name, error] of [
    ['PIN unlock timeout', M.UNLOCK_TIMEOUT_MESSAGE],
    ['initialize timeout (Desktop restarted mid-wait)', INITIALIZE_TIMEOUT],
    ['pairing gave up after timing out (counting down)', giveUp(PAIR_TIMEOUT)],
  ]) test(`${name}: stay plugged in, wait for the PIN grid or home screen, then Retry once`, () => {
    const { title, hint } = shown(error)
    expect(title).toBe("Your KeepKey isn't answering yet")
    expect(hint).toStartWith('Leave it plugged in')
    expect(hint).toContain('PIN grid or home screen, press Retry once')
    expect(hint.replace('unplugging starts the wait again', '')).not.toMatch(REPLUG)
  })

  test('the raw unlock-timeout detail gives the same advice', () => {
    expect(M.UNLOCK_TIMEOUT_MESSAGE).toContain('Leave it plugged in')
    expect(M.UNLOCK_TIMEOUT_MESSAGE.replace('unplugging starts any PIN wait again', '')).not.toMatch(REPLUG)
  })

  test('reconnecting by itself: no replug advice', () => {
    const { title, hint } = shown(M.DEVICE_RECONNECTING_MESSAGE)
    expect(title).toBe('Reconnecting to your KeepKey')
    expect(hint).not.toMatch(REPLUG)
  })

  test('pairing gave up: the can\'t-open copy, not "isn\'t answering", and it does not blame another app', () => {
    for (const first of ['LIBUSB_ERROR_ACCESS', 'LIBUSB_ERROR_NO_DEVICE', 'Firmware returned an unexpected message']) {
      const { title, hint } = shown(giveUp(first))
      expect(title).toBe("Can't open your KeepKey")
      expect(hint).toContain('Another app or your computer may be holding it')
    }
  })

  test('the emulator timing out is not told to replug a KeepKey', () => {
    const { title, hint } = shown(M.EMULATOR_UNLOCK_TIMEOUT_MESSAGE)
    expect(title).toBe('The emulator stopped waiting for its PIN')
    expect(hint).not.toMatch(REPLUG)
  })

  test('the retrying claimed screen keeps its own countdown copy for a pairing timeout', () => {
    const { title, hint } = shown('WebUSB pairRawDevice timed out after 10000ms', true)
    expect(title).toBe("Your KeepKey isn't answering yet")
    expect(hint).toContain('Desktop connects by itself')
  })

  test('control: a stuck connection still says to replug', () => {
    expect(shown(M.DEVICE_UNRESPONSIVE_MESSAGE).hint).toMatch(/replug/i)
    expect(shown('LIBUSB_ERROR_PIPE').hint).toMatch(/replug/i)
  })

  test('the English catalog matches every default', () => {
    for (const error of [M.UNLOCK_TIMEOUT_MESSAGE, M.DEVICE_RECONNECTING_MESSAGE, M.DEVICE_UNRESPONSIVE_MESSAGE, M.WIPE_BUSY_MESSAGE,
      M.EMULATOR_UNLOCK_TIMEOUT_MESSAGE, giveUp('LIBUSB_ERROR_BUSY'), 'LIBUSB_ERROR_BUSY', 'LIBUSB_ERROR_NO_DEVICE', 'something else']) {
      const { copy } = shown(error)
      expect(en[copy.status]).toBe(copy.statusDefault)
      expect(en[copy.hint]).toBe(copy.hintDefault)
    }
    expect(en[shown('WebUSB pairRawDevice timed out', true).copy.hint]).toBe(shown('WebUSB pairRawDevice timed out', true).copy.hintDefault)
  })

  test('stuck USB recovery advice is present in every language', () => {
    for (const language of SUPPORTED_LANGUAGES) expect(nav(language).deviceErrorStuckUsbHint).toBeTruthy()
  })

  test('the stay-plugged-in copy is translated in every language', () => {
    for (const error of [M.UNLOCK_TIMEOUT_MESSAGE, M.DEVICE_RECONNECTING_MESSAGE, M.WIPE_AFTER_REPLUG_MESSAGE,
      M.EMULATOR_UNLOCK_TIMEOUT_MESSAGE, giveUp('LIBUSB_ERROR_BUSY')]) {
      const { copy } = shown(error)
      for (const language of SUPPORTED_LANGUAGES) {
        expect(nav(language)[copy.status]).toBeTruthy()
        expect(nav(language)[copy.hint]).toBeTruthy()
      }
    }
  })
})

// The whole dialog: the "Error code" line shows the raw error, and hdwallet's
// timeout ends with "Unplug and reconnect your KeepKey before trying again."
// Under a "leave it plugged in" hint that was opposite advice on one card.
const element = (tag: string) => ({ children }: any) => React.createElement(tag, null, children)
mock.module('../src/mainview/lib/rpc', () => ({ rpcRequest: async () => {}, rpcFire: () => {} }))
mock.module('../src/mainview/components/AssetIcon', () => ({ AssetIcon: () => null }))
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), Text: element('span'), Button: element('button') }))
mock.module('../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (text: string) => text }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: any) => o?.defaultValue?.replace('{{code}}', o.code) ?? key }) }))

describe('device error dialog as shown', () => {
  const dialog = async (error: string) => {
    const { DeviceStatusCard } = await import('../src/mainview/components/device/DeviceStatusCard')
    const { resolveDeviceView } = await import('../src/shared/device-view')
    const device = { state: 'error', updatePhase: 'idle', error } as any
    return renderToStaticMarkup(React.createElement(DeviceStatusCard, { device, view: resolveDeviceView(device)! }))
      .replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
  }
  for (const [name, error] of [
    ['initialize timeout', INITIALIZE_TIMEOUT],
    ['pairing gave up after timing out', giveUp(PAIR_TIMEOUT)],
  ]) test(`${name}: nothing on the card says to replug`, async () => {
    const text = await dialog(error)
    expect(text).toContain('Leave it plugged in')
    expect(text).toContain('Error code:')
    expect(text).toContain('timed out') // the raw reason stays for support
    expect(text.replace('unplugging starts the wait again', '')).not.toMatch(REPLUG)
  })
  test('an unresponsive KeepKey may be waiting for a PIN', async () => {
    expect(await dialog(M.DEVICE_UNRESPONSIVE_MESSAGE)).toContain('Leave it plugged in')
  })
})
