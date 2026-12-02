// What the splash error dialog tells the user. A KeepKey counting down after
// wrong PINs reads no USB; unplugging it starts the whole wait again (1024 s at
// 10 failures). The PIN unlock timeout and a restart mid-wait used to say
// "Unplug and replug" (design 12-02, slice 1).
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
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

describe('device error dialog copy', () => {
  for (const [name, error] of [
    ['PIN unlock timeout', M.UNLOCK_TIMEOUT_MESSAGE],
    ['initialize timeout (Desktop restarted mid-wait)', `${M.DEVICE_READ_FAILED_PREFIX}Error: initialize timed out after 10000ms`],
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

  test('pairing gave up: the can\'t-open copy, not "isn\'t answering"', () => {
    expect(shown(`${M.PAIR_GAVE_UP_MESSAGE} First error: LIBUSB_ERROR_ACCESS`).title).toBe('Another app is using your KeepKey')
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
      'LIBUSB_ERROR_BUSY', 'LIBUSB_ERROR_NO_DEVICE', 'something else']) {
      const { copy } = shown(error)
      expect(en[copy.status]).toBe(copy.statusDefault)
      expect(en[copy.hint]).toBe(copy.hintDefault)
    }
    expect(en[shown('WebUSB pairRawDevice timed out', true).copy.hint]).toBe(shown('WebUSB pairRawDevice timed out', true).copy.hintDefault)
  })

  test('the stay-plugged-in copy is translated in every language', () => {
    for (const error of [M.UNLOCK_TIMEOUT_MESSAGE, M.DEVICE_RECONNECTING_MESSAGE, M.WIPE_AFTER_REPLUG_MESSAGE]) {
      const { copy } = shown(error)
      for (const language of SUPPORTED_LANGUAGES) {
        expect(nav(language)[copy.status]).toBeTruthy()
        expect(nav(language)[copy.hint]).toBeTruthy()
      }
    }
  })
})
