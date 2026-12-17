// Shared classification of device-signing failures into actionable, user-facing
// messages.
//
// Why this exists: every signing flow (Send, Staking, Name registration) used to
// surface the raw error from hdwallet/the device — typically a cryptic
// "failed to sign transaction" — with no recovery guidance. The most common
// real cause is a stale or unresponsive device session, especially right after
// a firmware update (the KeepKey does NOT auto-reboot; it needs a manual
// unplug/replug). Users were left stranded with reads working but signing dead.
//
// This helper recognises the device-communication / disconnect class of errors
// and tells the user exactly what to do. For anything it doesn't recognise it
// preserves the underlying detail but still appends a reconnect hint, since
// reconnecting is always a safe recovery step for a hardware signer.

type Translate = (key: string, opts: { defaultValue: string; ns?: 'send' | 'common' }) => string

// User cancelled / rejected on the device — not a failure, don't nag them.
const CANCEL_PATTERNS = [/cancel/i, /reject/i, /denied/i]

// The device refused the recipient it was asked to sign for (e.g. firmware
// "Invalid THORChain recipient address"). Reconnecting won't help: the address
// has to be fixed.
const ADDRESS_PATTERNS = [/invalid\b[\w\s-]*\b(recipient|destination address)\b/i]

// The webview stopped waiting for its own RPC reply. The KeepKey may still be
// showing its confirm screen, so this is not a dead device.
const CLIENT_TIMEOUT = /^RPC request timed out/i

// Device is unreachable or in a bad/stale session (transport/USB/timeout/etc).
const DEVICE_PATTERNS = [
	/disconnect/i,
	/no device|device not|device unavailable|device is not/i,
	/\busb\b/i,
	/libusb/i,
	/transport/i,
	/\bpipe\b/i,
	/timed?\s*out|timeout/i,
	/econnreset/i,
	/enodev/i,
	/\beio\b/i,
	/endpoint/i,
	/not responding/i,
	/failed to (open|claim)|cannot (open|read|claim)/i,
]

export type DeviceErrorKind = 'cancelled' | 'invalidAddress' | 'noAnswer' | 'deviceLost' | 'other'

/** Which recovery a device failure needs, for address verification. Uses the same patterns as
 *  describeSigningError below; verify-address-error.test.ts checks the two stay in step. */
export function classifyDeviceError(e: unknown): DeviceErrorKind {
	const raw = deviceErrorText(e)
	if (CANCEL_PATTERNS.some(r => r.test(raw))) return 'cancelled'
	if (ADDRESS_PATTERNS.some(r => r.test(raw))) return 'invalidAddress'
	if (CLIENT_TIMEOUT.test(raw)) return 'noAnswer'
	if (DEVICE_PATTERNS.some(r => r.test(raw))) return 'deviceLost'
	return 'other'
}

export function deviceErrorText(e: unknown): string {
	return ((e as any)?.message ?? String(e ?? '')).toString().trim()
}

/**
 * Turn a thrown signing error into a localized, actionable message.
 * Pass the component's `t` so the strings live in i18n (English defaults inline
 * until translated).
 */
export function describeSigningError(e: unknown, t: Translate): string {
	const raw = ((e as any)?.message ?? String(e ?? '')).toString().trim()

	if (CANCEL_PATTERNS.some(r => r.test(raw))) {
		// Shared by Send, Staking and Names: these three live in `common`, not in each caller's namespace (audit v6 U7).
		return t('signingCancelled', { ns: 'common', defaultValue: 'Transaction cancelled on your KeepKey.' })
	}

	if (ADDRESS_PATTERNS.some(r => r.test(raw))) {
		return t('signingInvalidAddress', {
			ns: 'send',
			defaultValue: 'Your KeepKey rejected the recipient address. Check the address and try again.',
		})
	}

	if (CLIENT_TIMEOUT.test(raw)) {
		return t('signingNoAnswer', {
			ns: 'send',
			defaultValue: 'No answer from your KeepKey yet. Check its screen: confirm or cancel there, then try again.',
		})
	}

	if (DEVICE_PATTERNS.some(r => r.test(raw))) {
		return t('signingDeviceLost', {
			ns: 'common',
			defaultValue:
				'Your KeepKey stopped responding. Unplug it, plug it back in, then restart the app and try again — this is often needed right after a firmware update.',
		})
	}

	const detail = raw || t('signingFailed', { defaultValue: 'Signing failed' })
	const hint = t('signingReconnectHint', {
		ns: 'common',
		defaultValue:
			'Still failing? Unplug your KeepKey, reconnect it, then restart the app and try again.',
	})
	return `${detail}\n\n${hint}`
}
