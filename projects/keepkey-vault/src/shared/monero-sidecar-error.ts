/** Thrown by the bun side when this build has no Monero sidecar (monero-cli), in English for the logs; the
 *  settings drawer shows it translated (KEEPKEY-245). Monero is never gated on it: the switch stays available
 *  and turning it on reports this error (feature flag + firmware only, see docs/handoffs/monero-linux-20261126). */
export const MONERO_SIDECAR_UNAVAILABLE = 'Monero is not available in this build: monero-cli is missing.'

/** The sidecar exists but could not be started (an unsafe MONERO_CLI_BIN, a spawn error): never reported as missing.
 *  The cause stays in the log. */
export const MONERO_SIDECAR_START_FAILED = 'Monero sidecar could not start.'
