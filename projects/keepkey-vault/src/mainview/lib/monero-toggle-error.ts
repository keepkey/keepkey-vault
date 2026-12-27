import { MONERO_SIDECAR_RUNTIME_ERRORS, MONERO_SIDECAR_START_FAILED, MONERO_SIDECAR_UNAVAILABLE, MONERO_TOOLS_UNAVAILABLE } from "../../shared/monero-sidecar-error"
import { MONERO_ERRORS, MONERO_NODE_HTTP_PATTERN, OFFLINE_ERROR_PREFIX } from "../../shared/monero-errors"

type Translate = (text: string, values?: Record<string, string | number>) => string

/** The Monero errors the bun side throws for the switch and the node settings, translated (KEEPKEY-245, KEEPKEY-256).
 *  Each text is a literal so sync-i18n extracts it. Anything else is returned as it came, or null. */
function knownMoneroError(message: string, uiText: Translate): string | null {
	switch (message) {
		case MONERO_SIDECAR_UNAVAILABLE: return uiText("Monero is not available in this build: monero-cli is missing.")
		case MONERO_SIDECAR_START_FAILED: return uiText("Monero sidecar could not start.")
		case MONERO_TOOLS_UNAVAILABLE: return uiText("Vault could not verify or start the Monero wallet tools. Leave any quarantined files in place and contact support.")
		case MONERO_ERRORS.offlineEnable: return uiText("Turn off offline mode before enabling Monero")
		case MONERO_ERRORS.signing: return uiText("Monero signing requires the monero-signing capability on KeepKey.")
		case MONERO_ERRORS.enabledBoolean: return uiText("Monero requires an enabled boolean")
		case MONERO_ERRORS.nodeMode: return uiText("Choose a local or remote Monero node")
		case MONERO_ERRORS.daemonUrl: return uiText("Enter a valid Monero daemon URL")
		case MONERO_ERRORS.daemonScheme: return uiText("Use HTTPS for a remote daemon, or HTTP for a local daemon, without embedded credentials")
		case MONERO_ERRORS.restoreHeight: return uiText("Restore height must be a nonnegative whole number")
		case MONERO_ERRORS.nodeSyncing: return uiText("This node is still syncing. Choose another node or try again later.")
		case MONERO_ERRORS.nodeTimeout: return uiText("The node did not respond within 10 seconds.")
		case MONERO_ERRORS.nodeTls: return uiText("The node TLS certificate could not be verified.")
		case MONERO_ERRORS.nodeUnreachable: return uiText("Could not reach a Monero mainnet node at this address. Check the URL and try again.")
		case MONERO_ERRORS.heightUnreachable: return uiText("The Monero node could not be reached to read its current height")
		case MONERO_ERRORS.heightMissing: return uiText("The Monero node did not report its current height")
	}
	// The switch and the settings only meet the sidecar's runtime failures while starting it.
	if ((Object.values(MONERO_SIDECAR_RUNTIME_ERRORS) as string[]).includes(message)) return uiText("Monero sidecar could not start.")
	const http = MONERO_NODE_HTTP_PATTERN.exec(message)
	if (http) return uiText("The node returned HTTP {{status}}.", { status: http[1] })
	// assertOnline adds the operation in English; the translated text says what to do instead.
	if (message.startsWith(OFFLINE_ERROR_PREFIX)) return uiText("KeepKey Desktop is in offline mode. Turn it off to use Monero.")
	return null
}

const messageOf = (error: unknown) => error instanceof Error ? error.message.trim() : ""

/** What the Monero switch shows when turning it on or off fails. */
export function moneroToggleError(error: unknown, uiText: Translate): string {
	const message = messageOf(error)
	return knownMoneroError(message, uiText) ?? (message || uiText("Unable to change Monero setting"))
}

/** What the Monero node settings show when a node action fails, including a sidecar that is missing on this build.
 *  `fallback` (already translated) replaces the default when the error has no message. */
export function moneroNodeError(error: unknown, uiText: Translate, fallback?: string): string {
	const message = messageOf(error)
	return knownMoneroError(message, uiText) ?? (message || fallback || uiText("Unable to update the Monero node"))
}
