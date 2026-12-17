import type { SigningRequestInfo } from './types'

/** Features.capabilities value (messages.proto). The vendored protobuf has no
 *  name for it yet; the decoder keeps the number in capabilitiesList. */
export const CAPABILITY_UNVERIFIED_TX_CONFIRM = 33

/** With AdvancedMode off, this firmware signs an unrecognised EVM, Solana or
 *  TRON transaction after its own "NOT VERIFIED" warning instead of refusing. */
export const confirmsUnverifiedTx = (capabilities?: readonly number[]) =>
  capabilities?.includes(CAPABILITY_UNVERIFIED_TX_CONFIRM) === true

const TX_METHOD = /^\/(eth|solana|tron)\/(sign-transaction|sign-and-send)(-blind)?$/

/** Mark an approval card whose transaction such a device signs as unverified:
 *  the card warns and asks for neither AdvancedMode nor one-shot consent.
 *  Messages, typed data, hashes and TON keep their gates. */
export function markUnverifiedTx(info: SigningRequestInfo, capabilities: readonly number[] | undefined): void {
  const isTx = TX_METHOD.test(info.method)
    || (info.method === '/api/v2/swap/execute-solana-two-step' && info.chain === 'solana')
    || (info.method === '/api/v2/swap/execute' && /^(eip155|solana|tron):/.test(info.chain ?? ''))
  if (!isTx || !confirmsUnverifiedTx(capabilities)) return
  // On this firmware the only EVM "cannot sign" is a Safe call whose definition
  // was refused with AdvancedMode off, which it now signs after the warning.
  if (info.method.startsWith('/eth/')) delete info.firmwareCannotSign
  info.unverifiedOnDevice = !info.firmwareCannotSign
    && !!(info.needsBlindSigning || info.requiresAdvancedMode || info.requiresBlindSigningConsent)
}
