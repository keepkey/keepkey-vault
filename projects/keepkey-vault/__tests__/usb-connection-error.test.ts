import { describe, expect, test } from 'bun:test'
import { usbConnectionErrorKind, type UsbConnectionErrorKind } from '../src/shared/usb-connection-error'
import * as M from '../src/shared/device-messages'
import { TransportTimeoutError } from '@keepkey/hdwallet-keepkey'

describe('usbConnectionErrorKind', () => {
  test('access and busy errors mean another app holds the KeepKey', () => {
    for (const raw of ['LIBUSB_ERROR_ACCESS', 'Error: LIBUSB_ERROR_BUSY', 'EACCES: permission denied', 'Unable to claim interface.'])
      expect(usbConnectionErrorKind(raw)).toBe('in-use')
  })
  test('missing-device errors mean it was unplugged', () => {
    for (const raw of ['LIBUSB_ERROR_NO_DEVICE', 'LIBUSB_ERROR_NOT_FOUND', 'The device was disconnected.'])
      expect(usbConnectionErrorKind(raw)).toBe('disconnected')
  })
  test('transfer failures mean it stopped responding', () => {
    for (const raw of ['LIBUSB_ERROR_TIMEOUT', 'LIBUSB_ERROR_PIPE', 'LIBUSB_ERROR_IO', 'transfer timed out'])
      expect(usbConnectionErrorKind(raw)).toBe('not-responding')
  })
  test('a stuck WebUSB handle means it stopped responding', () => {
    expect(usbConnectionErrorKind('Your KeepKey is not responding. Unplug it and plug it back in.')).toBe('not-responding')
  })
  test('anything else stays unknown, including empty input', () => {
    expect(usbConnectionErrorKind('Firmware returned an unexpected message')).toBe('unknown')
    expect(usbConnectionErrorKind(null)).toBe('unknown')
    expect(usbConnectionErrorKind('')).toBe('unknown')
  })
})

// The engine's own messages are classified by identity before the regex: the
// regex read "Timed out" in the PIN unlock timeout as a dead cable and told the
// user to replug, which restarts a wrong-PIN countdown (design 12-02, slice 1).
describe("the engine's own messages", () => {
  const giveUp = (first: string) => `${M.PAIR_GAVE_UP_MESSAGE} First error: ${first}`
  const table: [string, string, UsbConnectionErrorKind][] = [
    ['UNLOCK_TIMEOUT', M.UNLOCK_TIMEOUT_MESSAGE, 'not-answering'],
    ['EMULATOR_UNLOCK_TIMEOUT', M.EMULATOR_UNLOCK_TIMEOUT_MESSAGE, 'emulator-stopped'],
    // hdwallet's TransportTimeoutError wording (transport.js) after Desktop restarted mid-wait.
    ['initialize timeout', `${M.DEVICE_READ_FAILED_PREFIX}${String(new TransportTimeoutError('Initialize', 5000))}`, 'not-answering'],
    ['initialize timeout (engine deadline)', `${M.DEVICE_READ_FAILED_PREFIX}Error: initialize timed out after 10000ms`, 'not-answering'],
    ['DEVICE_RECONNECTING', M.DEVICE_RECONNECTING_MESSAGE, 'reconnecting'],
    ['DEVICE_UNRESPONSIVE', M.DEVICE_UNRESPONSIVE_MESSAGE, 'not-responding'],
    // Retries ran out before the device ever opened: "can't open" (another app
    // or the OS), unless the first error was a pairing timeout: a countdown.
    ['pairing gave up, first error busy', giveUp('LIBUSB_ERROR_BUSY'), 'cant-open'],
    ['pairing gave up, first error disconnect', giveUp('LIBUSB_ERROR_NO_DEVICE'), 'cant-open'],
    ['pairing gave up, first error unknown', giveUp('Firmware returned an unexpected message'), 'cant-open'],
    ['pairing gave up, first error a pairing timeout', giveUp('WebUSB pairRawDevice timed out after 10000ms'), 'not-answering'],
    ['pairing gave up (no first error)', M.PAIR_GAVE_UP_MESSAGE, 'cant-open'],
    ['WIPE_BUSY', M.WIPE_BUSY_MESSAGE, 'wipe-pending'],
    ['WIPE_REPLUG_PENDING', M.WIPE_REPLUG_PENDING_MESSAGE, 'wipe-pending'],
    ['WIPE_AFTER_REPLUG', M.WIPE_AFTER_REPLUG_MESSAGE, 'wipe-pending'],
    ['WIPE_UNREACHABLE', M.WIPE_UNREACHABLE_MESSAGE, 'not-responding'],
  ]
  for (const [name, raw, kind] of table) test(`${name} -> ${kind}`, () => expect(usbConnectionErrorKind(raw)).toBe(kind))

  test('every exported message is in the table', () => {
    const covered = new Set(table.map(([, raw]) => raw))
    for (const [name, value] of Object.entries(M)) {
      if (name === 'DEVICE_READ_FAILED_PREFIX' || name === 'PAIR_GAVE_UP_MESSAGE') continue
      expect(covered.has(value)).toBe(true)
    }
  })

  test('a read failure that is not a timeout falls through to the regex', () => {
    expect(usbConnectionErrorKind(`${M.DEVICE_READ_FAILED_PREFIX}Error: LIBUSB_ERROR_NO_DEVICE`)).toBe('disconnected')
  })
})
