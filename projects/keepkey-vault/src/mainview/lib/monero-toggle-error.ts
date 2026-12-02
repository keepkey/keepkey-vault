import { MONERO_SIDECAR_START_FAILED, MONERO_SIDECAR_UNAVAILABLE } from "../../shared/monero-sidecar-error"

type Translate = (text: string) => string

/** What the Monero switch shows when turning it on or off fails (KEEPKEY-245): the sidecar errors translated
 *  (missing, or present but could not start); any other error as it came. */
export function moneroToggleError(error: unknown, uiText: Translate): string {
	const message = error instanceof Error ? error.message.trim() : ""
	if (message === MONERO_SIDECAR_UNAVAILABLE) return uiText("Monero is not available in this build: monero-cli is missing.")
	if (message === MONERO_SIDECAR_START_FAILED) return uiText("Monero sidecar could not start.")
	return message || uiText("Unable to change Monero setting")
}
