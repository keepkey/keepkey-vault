/**
 * Plain-language classification of the raw USB/transport error the engine
 * reports in DeviceStateInfo.error (libusb codes from node-usb, WebUSB/HID
 * DOMException text, errno names). The UI shows the reason and what to do;
 * the raw code stays visible as a detail for support.
 */
import * as M from './device-messages'

/** 'not-answering': no reply yet, maybe a wrong-PIN countdown, so never advise a replug.
 * 'not-responding': the connection is stuck and a replug frees it.
 * 'cant-open': pairing retries ran out; another app or the OS may hold it. */
export type UsbConnectionErrorKind = 'in-use' | 'disconnected' | 'not-responding' | 'not-answering' | 'reconnecting' | 'wipe-pending' | 'cant-open' | 'emulator-stopped' | 'unknown'

/** The engine's own messages, by identity: their words ("timed out", "stopped
 * answering") would otherwise be read as a dead cable. */
function engineMessageKind(raw: string): UsbConnectionErrorKind | undefined {
  switch (raw) {
    case M.UNLOCK_TIMEOUT_MESSAGE: return 'not-answering'
    case M.EMULATOR_UNLOCK_TIMEOUT_MESSAGE: return 'emulator-stopped'
    case M.DEVICE_RECONNECTING_MESSAGE: return 'reconnecting'
    case M.DEVICE_UNRESPONSIVE_MESSAGE: return 'not-responding'
    case M.WIPE_BUSY_MESSAGE: case M.WIPE_REPLUG_PENDING_MESSAGE: case M.WIPE_AFTER_REPLUG_MESSAGE: return 'wipe-pending'
    case M.WIPE_UNREACHABLE_MESSAGE: return 'not-responding'
  }
  // Retries ran out before the device ever opened: the first error says why.
  // Timeouts retry without limit, so a first timeout means it was most likely
  // counting down after wrong PINs, and one other error ended the retries.
  if (raw.startsWith(M.PAIR_GAVE_UP_MESSAGE)) return isPairTimeout(raw.split('First error:')[1]) ? 'not-answering' : 'cant-open'
  // Paired, but Initialize got no reply: what a KeepKey counting down after
  // wrong PINs looks like when Desktop starts (or restarts) mid-wait.
  if (raw.startsWith(M.DEVICE_READ_FAILED_PREFIX) && /\btimed out\b/i.test(raw)) return 'not-answering'
  return undefined
}

const PATTERNS: [UsbConnectionErrorKind, RegExp][] = [
  // Another process holds the interface (KeepKey Desktop/Bridge, a browser tab
  // using WebUSB), or the OS refused the open.
  ['in-use', /LIBUSB_ERROR_(?:ACCESS|BUSY)|\bEACCES\b|\bEBUSY\b|permission denied|access denied|unable to claim interface|resource busy|already (?:open|in use)/i],
  ['disconnected', /LIBUSB_ERROR_(?:NO_DEVICE|NOT_FOUND)|\bENODEV\b|\bENXIO\b|device (?:was )?(?:disconnected|unplugged|not found)|no device selected/i],
  ['not-responding', /LIBUSB_ERROR_(?:TIMEOUT|PIPE|IO|OVERFLOW|INTERRUPTED)|\bETIMEDOUT\b|\bEPIPE\b|\bEIO\b|transfer (?:error|timed out)|timed out|not responding/i],
]

export function usbConnectionErrorKind(raw: string | null | undefined): UsbConnectionErrorKind {
  if (!raw) return 'unknown'
  const own = engineMessageKind(raw)
  if (own) return own
  for (const [kind, pattern] of PATTERNS) if (pattern.test(raw)) return kind
  return 'unknown'
}

/** Pairing got no answer in time: what a KeepKey counting down after wrong PINs
 * looks like (it reads no USB until the wait ends). Desktop keeps retrying it. */
export function isPairTimeout(raw: string | null | undefined): boolean {
  // A fresh ping can time out during the same PIN countdown as Initialize.
  return !!raw && !/after multiple attempts/i.test(raw) && (
    /\btimed out\b/i.test(raw) || /^KeepKey did not answer within \d+ms while reconnecting$/.test(raw)
  )
}
