import { z } from 'zod'
import { containsRecoveryWords } from './support-note'

const state = z.enum([
  'disconnected',
  'connected_unpaired',
  'error',
  'bootloader',
  'needs_firmware',
  'needs_init',
  'needs_pin',
  'needs_passphrase',
  'ready',
])
const requester = z.enum(['desktop', 'paired-app'])
const count = z.number().int().nonnegative().safe()
const transport = z.enum(['hid', 'webusb', 'tcp', 'emulator'])
const kind = z.enum([
  'in-use',
  'disconnected',
  'not-responding',
  'not-answering',
  'reconnecting',
  'wipe-pending',
  'cant-open',
  'emulator-stopped',
  'unknown',
])
export const errorCode = z.enum([
  'LIBUSB_ERROR_ACCESS',
  'LIBUSB_ERROR_BUSY',
  'LIBUSB_ERROR_NO_DEVICE',
  'LIBUSB_ERROR_NOT_FOUND',
  'LIBUSB_ERROR_TIMEOUT',
  'LIBUSB_ERROR_PIPE',
  'LIBUSB_ERROR_IO',
  'LIBUSB_ERROR_OVERFLOW',
  'LIBUSB_ERROR_INTERRUPTED',
  'EACCES',
  'EBUSY',
  'ENODEV',
  'ENXIO',
  'ETIMEDOUT',
  'EPIPE',
  'EIO',
])
const error = z.strictObject({ kind, code: errorCode.optional() })
export const deviceEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.enum(['attach', 'detach', 'pin-request', 'wipe-sent', 'wipe-deferred', 'timeout']),
    at: count,
  }),
  z.strictObject({
    type: z.literal('transport'),
    at: count,
    transport,
    result: z.enum(['opened', 'failed']),
    error: error.optional(),
  }),
  z.strictObject({ type: z.literal('state'), at: count, from: state, to: state }),
  z.strictObject({ type: z.literal('unlock'), at: count, requester }),
  z.strictObject({ type: z.literal('failure'), at: count, code: count.optional() }),
  z.strictObject({ type: z.literal('reconnect'), at: count, remaining: count }),
])
export type DeviceEvent = z.infer<typeof deviceEventSchema>
const version = z
  .string()
  .regex(/^v?\d+(?:\.\d+){1,4}(?:-(?:beta|alpha|dev|rc|zcash|bitcoin-only)[.-]?\d*)?$/i)
const note = z
  .string()
  .max(500)
  .refine((value) => !containsRecoveryWords(value))
export const supportOptionsSchema = z.strictObject({
  includeLabel: z.boolean(),
  includeDeviceTag: z.boolean(),
  note,
})
export type SupportOptions = z.infer<typeof supportOptionsSchema>
const verdict = z.enum(['official', 'in-house', 'unofficial', 'unknown'])
export const supportReportSchema = z.strictObject({
  schema: z.literal('kk-desktop-support/1'),
  createdAt: count,
  app: z.strictObject({
    version: version.optional(),
    channel: z.enum(['dev', 'canary', 'stable', 'beta', 'alpha', 'nightly']).optional(),
    platform: z.enum(['win32', 'darwin', 'linux']),
    release: z
      .string()
      .regex(/^\d+(?:\.\d+){0,4}$/)
      .optional(),
    arch: z.enum(['x64', 'arm64', 'ia32', 'arm']).optional(),
    offline: z.boolean(),
    apiBridge: z.boolean(),
    customServer: z.boolean(),
  }),
  state,
  updatePhase: z.enum(['idle', 'entering_bootloader', 'flashing', 'rebooting']),
  deviceView: z
    .enum([
      'flashing',
      'awaiting-replug-after-flash',
      'linux-udev-blocked',
      'no-device',
      'connecting',
      'cant-open',
      'not-answering',
      'wipe-pending',
      'pin-wait',
      'locked',
      'passphrase',
      'bootloader-official',
      'bootloader-inhouse',
      'bootloader-unknown',
      'bootloader-unrecognised',
      'bootloader-empty',
      'firmware-update',
      'bitcoin-only-locked',
      'not-set-up',
      'emulator-error',
      'error',
      'ready',
    ])
    .optional(),
  appPhase: z.enum(['splash', 'claimed', 'setup', 'ready', 'leave-bootloader']).optional(),
  connection: z.strictObject({
    transport: transport.nullable(),
    usbSeen: z.boolean().optional(),
    usbProductId: count.optional(),
    retryCount: count,
    reconnectsLeft: count,
    linuxUdevBlocked: z.boolean(),
  }),
  firmware: z.strictObject({
    version: version.optional(),
    release: version.optional(),
    latest: version.optional(),
    verdict,
    signaturesVerified: z.boolean().optional(),
    variant: z.enum(['bitcoin-only', 'multi-chain']).optional(),
    hashPrefix: z
      .string()
      .regex(/^[a-f0-9]{16}$/)
      .optional(),
    needsUpdate: z.boolean().optional(),
  }),
  bootloader: z.strictObject({
    version: version.optional(),
    release: version.optional(),
    verdict,
    needsUpdate: z.boolean().optional(),
    manifest: z.enum(['bundled', 'remote', 'fallback']),
  }),
  device: z.strictObject({
    deviceTag: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .optional(),
    label: z.string().max(64).optional(),
    model: z.enum(['K1-14AM', 'KeepKey']).optional(),
    initialized: z.boolean().optional(),
    pinSet: z.boolean().optional(),
    passphraseOn: z.boolean().optional(),
    pinCached: z.boolean().optional(),
    wipeCodeSet: z.boolean().optional(),
    wipePending: z.enum(['replug', 'confirm']).optional(),
    emulator: z.boolean(),
  }),
  pin: z.strictObject({
    waiting: z.boolean(),
    waitingSeconds: count.optional(),
    lastMeasuredWaitSeconds: count.optional(),
    wrongPinsObserved: count.optional(),
    minutesSinceLastWrongPin: count.optional(),
    unlockTimedOut: z.boolean(),
  }),
  errors: z.strictObject({
    last: error.optional(),
    first: error.optional(),
    lastFailure: z.strictObject({ at: count, code: count.optional() }).optional(),
  }),
  usbCheck: z
    .strictObject({
      seen: z.boolean().optional(),
      cause: z.enum(['A', 'B', 'C', 'detected', 'not-present', 'unknown', 'non-windows']),
      present: z.boolean().optional(),
      driver: z.enum(['WinUSB', 'other', 'none']).optional(),
      badCache: z.boolean().optional(),
      probeFailed: z.boolean().optional(),
      pnpStatus: z.enum(['OK', 'ERROR', 'DEGRADED', 'UNKNOWN']).optional(),
    })
    .optional(),
  events: z.array(deviceEventSchema).max(50),
  note: note.optional(),
})
export type SupportReport = z.infer<typeof supportReportSchema>
export type SupportPreview = { text: string; json: SupportReport }
