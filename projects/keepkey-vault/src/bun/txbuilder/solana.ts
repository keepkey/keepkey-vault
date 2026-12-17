import { deriveAssociatedTokenAddress } from '../solana-x402'
import { serializeSolanaMessage, parseSolanaTx, parseSolanaMessage, solanaMessageSlice, SOLANA_V1_PREFIX } from '../solana-tx'
import bs58 from 'bs58'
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

const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'])

/** The token program (SPL Token or Token-2022) a built transfer calls, or undefined when it calls neither. */
export function solanaTransferTokenProgram(rawTxBase64: string): string | undefined {
  const wire = Uint8Array.from(Buffer.from(rawTxBase64, 'base64'))
  const message = parseSolanaMessage(solanaMessageSlice(wire, parseSolanaTx(wire)))
  for (const instruction of message.instructions) {
    const program = message.staticAccounts[instruction.programIdIndex]
    const id = program && bs58.encode(program)
    if (id && TOKEN_PROGRAMS.has(id)) return id
  }
  return undefined
}

/** MAX sends spend a single verified token account. A fetched balance alone
 * cannot prove that the builder paid the intended account or amount. */
export function verifySplMaxTransfer(rawTx: string, expected: {
  program: string, mint: string, owner: string, to: string, units: bigint, decimals: number, memo?: string
}): Uint8Array {
  const fail = (): never => { throw new Error('SPL transaction does not match the requested MAX transfer. Refresh and rebuild.') }
  const wire = Buffer.from(rawTx, 'base64')
  if (wire.length > 1232 || wire.toString('base64') !== rawTx || !TOKEN_PROGRAMS.has(expected.program)) fail()
  const raw = Uint8Array.from(wire)
  const tx = parseSolanaTx(raw)
  const bytes = solanaMessageSlice(raw, tx)
  const message = parseSolanaMessage(bytes, true)
  const keys = message.staticAccounts.map(key => bs58.encode(key))
  if (tx.sigCount !== 1 || wire.subarray(tx.sigStart, tx.sigStart + 64).some(b => b !== 0) ||
    message.header.numRequiredSignatures !== 1 || message.header.numReadonlySignedAccounts !== 0 ||
    message.altEntries.length || keys[0] !== expected.owner || new Set(keys).size !== keys.length ||
    (message.version !== 'v1' && !Buffer.from(bytes).equals(serializeSolanaMessage(message)))) fail()

  const source = associatedTokenAccount(expected.owner, expected.mint, expected.program)
  const destination = associatedTokenAccount(expected.to, expected.mint, expected.program)
  let transferred = false, created = false, memo = false, price = false, limit = false
  for (const ix of message.instructions) {
    const program = keys[ix.programIdIndex]
    const accounts = ix.accountIndices.map(index => keys[index])
    const matches = (...want: string[]) => accounts.length === want.length && accounts.every((account, i) => account === want[i])
    const data = Buffer.from(ix.data)
    if (program === expected.program) {
      if (transferred) fail()
      if (data[0] === 3 && data.length === 9) {
        if (!matches(source, destination, expected.owner)) fail()
      } else if (data[0] === 12 && data.length === 10) {
        if (!matches(source, expected.mint, destination, expected.owner) || data[9] !== expected.decimals) fail()
      } else fail()
      if (data.readBigUInt64LE(1) !== expected.units) fail()
      transferred = true
    } else if (program === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL') {
      if (created || transferred || !matches(expected.owner, destination, expected.to, expected.mint,
        '11111111111111111111111111111111', expected.program) ||
        !(data.length === 0 || (data.length === 1 && (data[0] === 0 || data[0] === 1)))) fail()
      created = true
    } else if (program === 'ComputeBudget111111111111111111111111111111') {
      if (accounts.length || message.version === 'v1') fail()
      if (data[0] === 2 && data.length === 5 && !limit) limit = true
      else if (data[0] === 3 && data.length === 9 && !price) price = true
      else fail()
    } else if (program === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') {
      if (memo || !expected.memo || !(matches() || matches(expected.owner)) ||
        !data.equals(new TextEncoder().encode(expected.memo))) fail()
      memo = true
    } else fail()
  }
  if (!transferred || memo !== !!expected.memo) fail()
  return bytes
}

export function associatedTokenAccount(owner: string, mint: string, program: string): string {
  return bs58.encode(deriveAssociatedTokenAddress(bs58.decode(owner), bs58.decode(mint), bs58.decode(program)))
}
