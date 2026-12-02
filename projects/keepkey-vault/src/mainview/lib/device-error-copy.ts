import { isPairTimeout, usbConnectionErrorKind, type UsbConnectionErrorKind } from '../../shared/usb-connection-error'

/** nav-namespace keys for the splash device-error dialog, with their English defaults. */
export interface DeviceErrorCopy { status: string; hint: string; statusDefault: string; hintDefault: string }

const copy = (status: string, statusDefault: string, hint: string, hintDefault: string): DeviceErrorCopy => ({ status, hint, statusDefault, hintDefault })

// The reason in plain words, then what to do. A KeepKey that may be counting
// down after wrong PINs is never told to replug: that starts the wait again.
const BY_KIND: Record<UsbConnectionErrorKind, DeviceErrorCopy> = {
	'in-use': copy('deviceErrorInUse', 'Another app is using your KeepKey',
		'deviceErrorInUseHint', 'Close other wallet apps or browser tabs connected to it, then unplug and replug your KeepKey.'),
	disconnected: copy('deviceErrorDisconnected', 'Your KeepKey was disconnected',
		'deviceErrorDisconnectedHint', 'Plug it back in. If it keeps dropping, try another cable or USB port.'),
	'not-responding': copy('deviceErrorNotResponding', 'Your KeepKey stopped responding',
		'deviceErrorNotRespondingHint', 'Unplug and replug your KeepKey. If it happens again, try another cable or USB port.'),
	// Error screens do not retry by themselves, so the user presses Retry once.
	'not-answering': copy('deviceErrorNotAnswering', "Your KeepKey isn't answering yet",
		'deviceErrorWaitHint', 'Leave it plugged in: if its screen says "Previous PIN Failures: Wait", unplugging starts the wait again. When it shows its PIN grid or home screen, press Retry once.'),
	reconnecting: copy('deviceErrorReconnecting', 'Reconnecting to your KeepKey',
		'deviceErrorReconnectingHint', 'Leave it plugged in. Desktop is opening the connection again.'),
	'wipe-pending': copy('deviceErrorWipePending', 'A wipe is waiting on your KeepKey',
		'deviceErrorWipePendingHint', 'Confirm the wipe on your KeepKey. If Desktop asked you to replug it, unplug it and plug it back in.'),
	unknown: copy('deviceErrorUnknown', "Can't connect to your KeepKey", 'tryUnplugging', 'Try unplugging and replugging your KeepKey.'),
}

// Pairing timed out on the claimed screen, which keeps retrying: mostly a KeepKey
// counting down after wrong PINs. It answers nothing until the wait ends.
const PAIR_TIMEOUT = copy('deviceErrorNotAnswering', "Your KeepKey isn't answering yet",
	'deviceErrorNotAnsweringHint', 'If its screen says "Previous PIN Failures: Wait", leave it plugged in and keep this window open: Desktop connects by itself when the wait ends. Unplugging starts the wait again. If the KeepKey shows no countdown, try another cable or USB port.')

/** `retrying`: the claimed screen, where the engine retries pairing by itself. */
export function deviceErrorCopy(error: string | null | undefined, retrying = false): DeviceErrorCopy {
	if (retrying && isPairTimeout(error)) return PAIR_TIMEOUT
	return BY_KIND[usbConnectionErrorKind(error)]
}
