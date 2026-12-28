import { constants, utils } from 'ethers'
import type { SafeTransaction } from '../shared/safe-multisig'

// Off-chain writes, pending transactions and messages share one multichain origin.
// https://docs.safe.global/core-api/safe-queue-service-migration
export const SAFE_QUEUE_API = 'https://api.safe.global/queue/api/v1'
export const safeHeaders = (key?: string) => ({
  'Content-Type': 'application/json',
  ...(key ? { Authorization: 'Bearer ' + key } : {}),
})

export interface QueueConfirmation { owner: string; signature?: string }
export interface PendingQueueTx extends Omit<SafeTransaction, 'data'> {
  safeTxHash: string
  safe: string
  data: string | null
  isExecuted: false
  submissionDate: string | null
  confirmations: QueueConfirmation[]
}

export function checkSafeHash(hash: unknown): asserts hash is string {
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Invalid Safe transaction hash')
}
export function checkChainId(chainId: number) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('Invalid Safe chain ID')
}

function decimal(raw: unknown): string {
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return raw
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return String(raw)
  throw new Error('Invalid Safe Queue Service integer')
}

function record(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) throw new Error('Invalid Safe Queue Service record')
  return raw as Record<string, unknown>
}

export function confirmations(raw: unknown): QueueConfirmation[] {
  if (!Array.isArray(raw)) throw new Error('Invalid Safe Queue Service confirmations')
  return raw.map(item => {
    const { owner, signature } = record(item)
    if (typeof owner !== 'string' || (signature != null && typeof signature !== 'string'))
      throw new Error('Invalid Safe Queue Service confirmation')
    return { owner: utils.getAddress(owner), ...(typeof signature === 'string' ? { signature } : {}) }
  })
}

/** Check the requested scope even on a hash lookup. The hash endpoint takes no chain parameter. */
export function queueIdentity(raw: unknown, chainId: number, safe: string | undefined, hash?: string) {
  const row = record(raw)
  const safeTxHash = row.safeTxHash
  checkSafeHash(safeTxHash)
  if (decimal(row.chainId) !== String(chainId) || typeof row.safe !== 'string'
    || (safe && utils.getAddress(row.safe) !== safe) || (hash && safeTxHash.toLowerCase() !== hash.toLowerCase()))
    throw new Error('Safe Queue Service returned a different chain, Safe or transaction hash')
  if (row.txHash !== null) checkSafeHash(row.txHash)
  return { row, safeTxHash, executed: row.txHash !== null }
}

export function pendingRow(raw: unknown, chainId: number, safe: string, floor: bigint): PendingQueueTx | null {
  const { row, safeTxHash, executed } = queueIdentity(raw, chainId, safe)
  if (executed) return null
  const nonce = decimal(row.nonce)
  if (BigInt(nonce) < floor) return null
  // The Queue Service serializes zero addresses as null. An absent field is not a zero.
  const address = (value: unknown) => {
    if (value === null) return constants.AddressZero
    if (typeof value !== 'string') throw new Error('Invalid Safe Queue Service address')
    return utils.getAddress(value)
  }
  const operation = Number(decimal(row.operation))
  if ((operation !== 0 && operation !== 1) || (row.data !== null && (typeof row.data !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(row.data))))
    throw new Error('Invalid Safe Queue Service operation or data')
  return {
    safe, safeTxHash, nonce, operation, to: address(row.to), data: row.data, value: decimal(row.value),
    safeTxGas: decimal(row.safeTxGas), baseGas: decimal(row.baseGas), gasPrice: decimal(row.gasPrice),
    gasToken: address(row.gasToken), refundReceiver: address(row.refundReceiver), isExecuted: false,
    submissionDate: typeof row.created === 'string' ? row.created : null, confirmations: confirmations(row.confirmations),
  }
}
