import { parseSolanaTx, parseSolanaMessage, solanaMessageSlice, SOLANA_V1_PREFIX } from '../solana-tx'
import { balanceErrorMessage } from '../../shared/send-balance-errors'

export const SOLANA_LAMPORTS_PER_SIGNATURE = 5000n
const SOLANA_DECIMALS = 9

export function solanaNetworkFeeLamports(requiredSignatures: number, priorityFeeLamports: bigint): bigint {
  return BigInt(requiredSignatures) * SOLANA_LAMPORTS_PER_SIGNATURE + priorityFeeLamports
}

/** Fee displayed for a Pioneer-built transfer. V1 specifies the priority fee in its message. */
export function solanaTransferFeeLamports(rawTxBase64: string): bigint {
  const wire = Uint8Array.from(Buffer.from(rawTxBase64, 'base64'))
  if (wire[0] !== SOLANA_V1_PREFIX) return SOLANA_LAMPORTS_PER_SIGNATURE
  const tx = parseSolanaTx(wire)
  const message = parseSolanaMessage(solanaMessageSlice(wire, tx))
  return solanaNetworkFeeLamports(tx.sigCount, message.config!.priorityFeeLamports)
}

function decimalAmountToBaseUnits(amount: string, decimals: number): bigint {
  const normalized = String(amount || '').trim()
  if (!/^\d*(?:\.\d*)?$/.test(normalized) || normalized === '' || normalized === '.') {
    throw new Error(balanceErrorMessage('invalidAmount', { amount }))
  }
  const parts = normalized.split('.')
  const whole = parts[0] || '0'
  const frac = (parts[1] || '').slice(0, decimals).padEnd(decimals, '0')
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac)
}

export function solanaTransferLamportsForAmount(amount: string, isMax = false): bigint {
  const lamports = decimalAmountToBaseUnits(amount, SOLANA_DECIMALS)
  if (!isMax) return lamports
  if (lamports <= SOLANA_LAMPORTS_PER_SIGNATURE) {
    throw new Error(balanceErrorMessage('solanaMaxSwap'))
  }
  return lamports - SOLANA_LAMPORTS_PER_SIGNATURE
}
