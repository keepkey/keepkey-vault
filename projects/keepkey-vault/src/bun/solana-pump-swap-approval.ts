import { createHash } from 'node:crypto'
import { utils } from 'ethers'
import { CERTIFIED_SOLANA_CATALOG, serializeSolanaSchema } from './solana-certified-schema'

export const PUMP_SWAP_SELL_KEY = 'pumpSwapV3Sell'
export const PUMP_SWAP_SELL_SCHEMA_SHA256 = '62c45c6283f2ed4797dbd5fb88c35000723f9293974876e7740515ed4533c774'
export const PUMP_SWAP_PROGRAM_DATA = '5RWm5iSZx3XgcEQgEjdj7QYRsSRUhfHcAZE6fVKrNxhx'
export const PUMP_SWAP_DEPLOYMENT_SLOT = 454846926
export const PUMP_SWAP_PROGRAM_DATA_SHA256 = '047e03912f00bccadb5d0eeaf50dba15359257d7fa116c3c7db0f032b59ba6bd'
// Public delegate in the existing production Solana (501) certificate.
export const PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY = '028b96e9b9502f879cc60f2b8d491474e13c051c79bc49f20ec06f0e1c237638fa'

export function reviewedPumpSwapSellSchema(): Buffer {
  const payload = serializeSolanaSchema(CERTIFIED_SOLANA_CATALOG[PUMP_SWAP_SELL_KEY])
  if (createHash('sha256').update(new Uint8Array(payload)).digest('hex') !== PUMP_SWAP_SELL_SCHEMA_SHA256) {
    throw new Error('PumpSwap sale schema differs from the reviewed payload')
  }
  return payload
}

/** Dedicated EIP-712 domain. A review is valid only for this issuer and
 * policy, independently of the root's existing delegation certificates. */
export function pumpSwapSellApprovalRequest(delegatePublicKey: string) {
  reviewedPumpSwapSellSchema()
  const domain = { name: 'KeepKey ClearSign Route Approval', version: '1' }
  const types = { SolanaRouteApproval: [
    { name: 'scope', type: 'uint32' },
    { name: 'catalogKey', type: 'string' },
    { name: 'schemaSha256', type: 'bytes32' },
    { name: 'routerProgramData', type: 'string' },
    { name: 'routerProgramDataSha256', type: 'bytes32' },
    { name: 'deploymentSlot', type: 'uint64' },
    { name: 'lookupProofDomain', type: 'string' },
    { name: 'delegatePublicKey', type: 'bytes' },
  ] }
  const approval = {
    scope: 501,
    catalogKey: PUMP_SWAP_SELL_KEY,
    schemaSha256: `0x${PUMP_SWAP_SELL_SCHEMA_SHA256}`,
    routerProgramData: PUMP_SWAP_PROGRAM_DATA,
    routerProgramDataSha256: `0x${PUMP_SWAP_PROGRAM_DATA_SHA256}`,
    deploymentSlot: PUMP_SWAP_DEPLOYMENT_SLOT,
    lookupProofDomain: 'KeepKeySolanaTxAccounts/2',
    delegatePublicKey: `0x${delegatePublicKey}`,
  }
  return {
    domain, types, approval,
    domainHash: utils._TypedDataEncoder.hashDomain(domain),
    messageHash: utils._TypedDataEncoder.from(types).hash(approval),
    digest: utils._TypedDataEncoder.hash(domain, types, approval),
  }
}

export function verifyPumpSwapSellApproval(rootPublicKey: string, delegatePublicKey: string, signature?: string): boolean {
  if (!signature || !/^[0-9a-f]{128}(1b|1c)$/i.test(signature)) return false
  try {
    const { digest } = pumpSwapSellApprovalRequest(delegatePublicKey)
    const recovered = utils.recoverPublicKey(digest, `0x${signature}`)
    return utils.computePublicKey(recovered, true).slice(2).toLowerCase() === rootPublicKey
  } catch {
    return false
  }
}
