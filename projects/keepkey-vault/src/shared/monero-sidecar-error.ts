/** Thrown by the bun side when this build has no Monero sidecar (monero-cli), in English for the logs; the
 *  settings drawer shows it translated (KEEPKEY-245). Monero is never gated on it: the switch stays available
 *  and turning it on reports this error (feature flag + firmware only, see docs/handoffs/monero-linux-20261126). */
export const MONERO_SIDECAR_UNAVAILABLE = 'Monero is not available in this build: monero-cli is missing.'

/** The sidecar exists but could not be started (an unsafe MONERO_CLI_BIN, a spawn error): never reported as missing.
 *  The cause stays in the log. */
export const MONERO_SIDECAR_START_FAILED = 'Monero sidecar could not start.'

/** Fixed worker startup reply. Do not forward native errors or speculate about the cause. */
export const MONERO_TOOLS_UNAVAILABLE = 'Verified Monero host tools are unavailable'

/** Failures after the sidecar was spawned (KEEPKEY-256). The bun side keeps these English texts for the logs and for
 *  requests made while it runs; the switch and the Monero settings only meet them while starting it, so they show
 *  MONERO_SIDECAR_START_FAILED translated there. */
export const MONERO_SIDECAR_RUNTIME_ERRORS = {
  stopped: 'The Monero sidecar stopped',
  invalidData: 'The Monero sidecar returned invalid data',
  notReady: 'The Monero sidecar did not become ready',
  exited: 'The Monero sidecar exited',
  wasStopped: 'The Monero sidecar was stopped',
} as const

