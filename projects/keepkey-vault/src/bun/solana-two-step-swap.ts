import type { ExecuteSwapParams, RelaySolanaDeposit } from '../shared/types'
import { parseCaip } from '../shared/swap-discovery'
import { hasCompleteCertifiedSolanaEnvelope, supportsCertifiedClearSign } from './solana-certified-policy'
import { certifiedSolanaProofApplies, findCertifiedSolanaProof } from './solana-certified-registry'
import { matchesNativeSolanaTransfer } from './solana-native-send'
import { relaySolanaTxMatchesDeposit } from './swap-parsing'
import { SOLANA_V1_PREFIX } from './solana-tx'

/** Issued by the local Desktop quote lease, never read from caller options. */
export interface SolanaSwapReview {
  checkSession: () => void
  /** Remains mandatory on a REST request even if the deposit uses standard review. */
  checkRestSession?: () => void
  endpoint: string
  relayDeposit?: RelaySolanaDeposit
}

export function planSolanaSwapReview(
  policy: SolanaSwapReview | undefined, params: ExecuteSwapParams, tx: any, owner: string,
  firmwareVersion: string | undefined, nonceActive: boolean,
) {
  if (!policy || nonceActive || params.allowSolanaBlindSigning || tx?.allowBlindSigning ||
      !params.fromCaip.startsWith('solana:') || !tx?.rawTx) return

  if (Buffer.from(tx.rawTx, 'base64')[0] === SOLANA_V1_PREFIX) return
  if (!params.relayTx) {
    // Desktop builds this transfer to an inbound address from the claimed
    // quote. Never relax the recipient, amount, memo or quote lifetime.
    if (params.isMax || !params.fromCaip.endsWith('/slip44:501') || !params.inboundAddress) return
    const matches = (candidate: any) => matchesNativeSolanaTransfer(candidate, owner, params.inboundAddress, params.amount, false, params.memo)
    if (!matches(tx)) throw new Error('The Solana transfer does not match the quoted deposit')
    return { ...policy, matches, refreshEvidence: undefined }
  }

  // Relay provided the instructions to compile and the device must be able
  // to certify them. A pre-serialized message alone grants no rebuild rights.
  const deposit = policy.relayDeposit
  if (params.integration?.toLowerCase() !== 'relay' || !deposit || !params.relayTx.serializedTx ||
      !supportsCertifiedClearSign(firmwareVersion) || !hasCompleteCertifiedSolanaEnvelope(tx)) return
  const catalog = parseCaip(params.fromCaip).isToken ? 'relayDepositToken' : 'relayDepositNative'
  const matches = (candidate: any) => relaySolanaTxMatchesDeposit(deposit, candidate.rawTx, candidate.lutProof?.accounts ?? [])
    && certifiedSolanaProofApplies(candidate.rawTx, catalog, candidate, { firmwareVersion, signerAddress: owner })
  if (!matches(tx)) throw new Error('Could not verify the quoted Relay deposit')
  return {
    ...policy,
    matches,
    refreshEvidence: async (rawTx: string) => {
      const proof = await findCertifiedSolanaProof(rawTx, catalog)
      if (!proof || !matches({ rawTx, ...proof })) throw new Error('Could not certify the refreshed Relay deposit')
      return proof
    },
  }
}
