/**
 * Messages the engine itself puts in DeviceStateInfo.error (and the wipe's
 * outcomes). Shared so usb-connection-error.ts can classify them by identity
 * instead of guessing from words like "timed out" (design 12-02, slice 1).
 */

/** Shown when a KeepKey keeps timing out after Desktop reopened it on its own. */
export const DEVICE_UNRESPONSIVE_MESSAGE = 'Your KeepKey stopped answering. Unplug it, plug it back in and enter your PIN.'
export const DEVICE_RECONNECTING_MESSAGE = 'Your KeepKey stopped answering. Reconnecting…'
/** Pairing gave up; the engine appends the first error of the retries. No advice
 * here: it is shown as the error code under the dialog's own hint, and a replug
 * would restart a wrong-PIN countdown. */
export const PAIR_GAVE_UP_MESSAGE = 'Could not connect to KeepKey after multiple attempts.'
/** Prefix of the error when the device paired but did not answer Initialize. */
export const DEVICE_READ_FAILED_PREFIX = 'Failed to read device: '

/** The unlock waited its whole deadline for the PIN grid. The KeepKey may still
 * be counting down after wrong PINs: a replug would start that wait again. */
export const UNLOCK_TIMEOUT_MESSAGE =
  "Your KeepKey didn't ask for its PIN in time. Leave it plugged in: unplugging starts any PIN wait again. " +
  'When it shows its PIN grid or home screen, press Retry once.'
export const EMULATOR_UNLOCK_TIMEOUT_MESSAGE =
  'The emulator stopped waiting for its PIN. Stop and start the emulator, or switch wallets, to unlock it again.'

export const WIPE_BUSY_MESSAGE = 'KeepKey is busy: a wipe is waiting for confirmation on the device'
export const WIPE_REPLUG_PENDING_MESSAGE = 'KeepKey is busy: a wipe is waiting for the device to be unplugged and plugged back in'
export const WIPE_AFTER_REPLUG_MESSAGE =
  "Your KeepKey can't hear Desktop right now: after wrong PINs it makes you wait before it listens again. " +
  'Unplug it and plug it back in. Desktop will ask it to wipe as soon as it reconnects; confirm on the KeepKey.'
export const WIPE_UNREACHABLE_MESSAGE = "Your KeepKey isn't answering. Unplug it, plug it back in, and try the wipe again."
