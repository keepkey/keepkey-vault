/** Fixed English errors the Monero switch and node settings can get from the bun side (KEEPKEY-256). The bun side
 *  throws these as they are (logs, tests); the settings UI shows them translated (lib/monero-toggle-error.ts).
 *  The missing / could-not-start sidecar errors live in monero-sidecar-error.ts (KEEPKEY-245). */
export const MONERO_ERRORS = {
  signing: 'Monero signing requires the monero-signing capability on KeepKey.',
  offlineEnable: 'Turn off offline mode before enabling Monero',
  enabledBoolean: 'Monero requires an enabled boolean',
  nodeMode: 'Choose a local or remote Monero node',
  daemonUrl: 'Enter a valid Monero daemon URL',
  daemonScheme: 'Use HTTPS for a remote daemon, or HTTP for a local daemon, without embedded credentials',
  restoreHeight: 'Restore height must be a nonnegative whole number',
  nodeSyncing: 'This node is still syncing. Choose another node or try again later.',
  nodeTimeout: 'The node did not respond within 10 seconds.',
  nodeTls: 'The node TLS certificate could not be verified.',
  nodeUnreachable: 'Could not reach a Monero mainnet node at this address. Check the URL and try again.',
  heightUnreachable: 'The Monero node could not be reached to read its current height',
  heightMissing: 'The Monero node did not report its current height',
} as const

/** "The node returned HTTP 503." — the status is the only variable part. */
export const moneroNodeHttpError = (status: string | number) => `The node returned HTTP ${status}.`
export const MONERO_NODE_HTTP_PATTERN = /^The node returned HTTP ([45][0-9]{2})\.$/

/** assertOnline's message starts with this (bun/offline-policy.ts OFFLINE_OPERATION_ERROR). */
export const OFFLINE_ERROR_PREFIX = 'OFFLINE: '
