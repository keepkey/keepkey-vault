import { createHash } from 'node:crypto'
import bs58 from 'bs58'
import { SOLANA_USDC_MINT } from '../shared/solana-token-identities'
import type { ParsedSolanaMessage, SolanaInstruction } from './solana-tx'

export const SYSTEM_PROGRAM = '11111111111111111111111111111111'
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111'
export const MEMO_V2_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
export const STAKE_PROGRAM = 'Stake11111111111111111111111111111111111111'
export const VOTE_PROGRAM = 'Vote111111111111111111111111111111111111111'

const TOKEN_LAYOUTS: Record<number, [dataLength: number, minAccounts: number]> = {
  3: [9, 3], 4: [9, 3], 5: [1, 2], 6: [3, 2], 7: [9, 3], 8: [9, 3], 9: [1, 3],
  10: [1, 3], 11: [1, 3], 12: [10, 4], 14: [10, 3], 15: [10, 3], 17: [1, 1],
}
export const FIRMWARE_LAYOUTS: Record<string, Record<number, [dataLength: number, minAccounts: number]>> = {
  [SYSTEM_PROGRAM]: { 0: [52, 2], 1: [36, 1], 2: [12, 2], 4: [4, 3], 5: [12, 5], 6: [36, 3], 7: [36, 2], 8: [12, 1] },
  [TOKEN_PROGRAM]: TOKEN_LAYOUTS,
  [TOKEN_2022_PROGRAM]: TOKEN_LAYOUTS,
  [STAKE_PROGRAM]: { 1: [40, 3], 2: [4, 6], 3: [12, 3], 4: [12, 5], 5: [4, 3], 7: [4, 5] },
  [VOTE_PROGRAM]: { 1: [40, 3], 3: [12, 3], 4: [4, 3], 5: [5, 2] },
  [COMPUTE_BUDGET_PROGRAM]: { 1: [5, 0], 2: [5, 0], 3: [9, 0], 4: [5, 0] },
}

export const SOLANA_RC15_MAX_INSTRUCTIONS = 24
export const SOLANA_RC15_MAX_ACCOUNTS = 64

const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111'
const MAX_COMPUTE_UNITS = 1_400_000n
const MAX_U64 = 0xffff_ffff_ffff_ffffn

function seededAccountMatches(message: ParsedSolanaMessage, keys: string[], ix: SolanaInstruction, data: Buffer): boolean {
  const accounts = ix.accountIndices
  if (data.length < 92 || accounts.length < 2 || accounts.length > 3) return false
  const seedLength = data.readBigUInt64LE(36)
  if (seedLength > 32n || data.length !== 92 + Number(seedLength)) return false
  const baseIndex = accounts.length === 3 ? accounts[2] : accounts[0]
  const base = ix.data.subarray(4, 36)
  if (baseIndex >= message.header.numRequiredSignatures || keys[baseIndex] !== bs58.encode(base)) return false
  const seed = ix.data.subarray(44, 44 + Number(seedLength))
  if (seed.some(byte => byte < 0x21 || byte > 0x7d)) return false
  const owner = ix.data.subarray(60 + Number(seedLength))
  const derived = createHash('sha256').update(base).update(seed).update(owner).digest()
  return bs58.encode(Uint8Array.from(derived)) === keys[accounts[1]]
}

/**
 * RC15 parse_instruction_section. Opaque instructions still have a device
 * decoder. A schema may only describe an instruction that stays unknown.
 */
export function decodeSolanaRc15Instruction(
  message: ParsedSolanaMessage, keys: string[], ix: SolanaInstruction,
): 'verified' | 'opaque' | 'unknown' {
  const program = keys[ix.programIdIndex]
  const accounts = ix.accountIndices
  if (accounts.some(index => index >= keys.length)) return 'unknown'
  if (program === MEMO_V2_PROGRAM) return 'verified'
  const data = Buffer.from(ix.data)
  if (program === ATA_PROGRAM) {
    const create = data.length === 0 || (data.length === 1 && (data[0] === 0 || data[0] === 1))
    return create && accounts.length >= 6 && keys[accounts[4]] === SYSTEM_PROGRAM &&
      (keys[accounts[5]] === TOKEN_PROGRAM || keys[accounts[5]] === TOKEN_2022_PROGRAM) ? 'verified' : 'unknown'
  }
  if (program === COMPUTE_BUDGET_PROGRAM && message.version === 'v1') return 'unknown'
  const wide = program === SYSTEM_PROGRAM || program === STAKE_PROGRAM || program === VOTE_PROGRAM
  if (data.length < (wide ? 4 : 1)) return 'unknown'
  const op = wide ? data.readUInt32LE(0) : data[0]
  if (program === SYSTEM_PROGRAM && op === 3) {
    return seededAccountMatches(message, keys, ix, data) ? 'verified' : 'unknown'
  }
  if (program === STAKE_PROGRAM && (op === 0 || op === 9)) {
    const valid = keys[accounts[1]] === RENT_SYSVAR && (op === 0
      ? data.length === 116 && accounts.length >= 2
      : data.length === 4 && accounts.length >= 4 && accounts[3] < message.header.numRequiredSignatures)
    return valid ? 'verified' : 'unknown'
  }
  if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) {
    if (op === 6) {
      return accounts.length >= 2 && ((data.length === 3 && data[2] === 0) ||
        (data.length === 35 && data[2] === 1)) ? 'opaque' : 'unknown'
    }
  }
  const layout = FIRMWARE_LAYOUTS[program]?.[op]
  if (!layout || data.length !== layout[0] || accounts.length < layout[1]) return 'unknown'
  if ((program === STAKE_PROGRAM || program === VOTE_PROGRAM) && op === 1 && data.readUInt32LE(36) > 1) return 'unknown'
  if ((program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) &&
    ([3, 4, 7, 8, 14, 15].includes(op) || (program === TOKEN_2022_PROGRAM && op === 12 && accounts.length > 4))) {
    return 'opaque'
  }
  return 'verified'
}

export function solanaLookupCount(message: ParsedSolanaMessage): number {
  return message.altEntries.reduce((count, entry) => count + entry.writableIndices.length + entry.readonlyIndices.length, 0)
}

export function solanaLookupSlotsRepeat(message: ParsedSolanaMessage): boolean {
  const seen = new Set<string>()
  for (const entry of message.altEntries) {
    const table = bs58.encode(entry.accountKey)
    for (const index of [...entry.writableIndices, ...entry.readonlyIndices]) {
      const slot = `${table}:${index}`
      if (seen.has(slot)) return true
      seen.add(slot)
    }
  }
  return false
}

export function solanaRc15StructureValid(message: ParsedSolanaMessage): boolean {
  const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = message.header
  return numReadonlySignedAccounts < numRequiredSignatures &&
    numRequiredSignatures + numReadonlyUnsignedAccounts <= message.staticAccounts.length &&
    message.instructions.every(ix => ix.programIdIndex < message.staticAccounts.length) &&
    message.altEntries.every(entry => entry.writableIndices.length + entry.readonlyIndices.length > 0)
}

export function solanaRc15ExposesInstructions(message: ParsedSolanaMessage): boolean {
  return message.instructions.length <= SOLANA_RC15_MAX_INSTRUCTIONS && !((message.config?.mask ?? 0) & ~31)
}

/** RC15 rejects duplicate prices or limits while decoding, then checks the
 * displayed fee for overflow. An unknown ComputeBudget instruction makes the
 * fee indeterminate in a native/opaque review. Certified reviews use the cap
 * as their default and include the base fee in their overflow check. */
export function solanaRc15FeeValid(
  message: ParsedSolanaMessage, keys: string[], certified = false,
): boolean {
  const base = certified ? BigInt(message.header.numRequiredSignatures) * 5000n : 0n
  if (message.version === 'v1') return (message.config?.priorityFeeLamports ?? 0n) + base <= MAX_U64
  let price: bigint | undefined
  let limit: bigint | undefined
  let defaultLimit = 0n
  let determined = true
  for (const ix of message.instructions) {
    if (keys[ix.programIdIndex] !== COMPUTE_BUDGET_PROGRAM) {
      defaultLimit += 200_000n
      continue
    }
    const data = Buffer.from(ix.data)
    if (ix.accountIndices.some(index => index >= keys.length)) {
      determined = false
    } else if (data.length === 9 && data[0] === 3) {
      if (price !== undefined) return false
      price = data.readBigUInt64LE(1)
    } else if (data.length === 5 && data[0] === 2) {
      if (limit !== undefined) return false
      limit = BigInt(data.readUInt32LE(1))
    } else if (data.length !== 5 || (data[0] !== 1 && data[0] !== 4)) {
      determined = false
    }
    defaultLimit += 3_000n
  }
  if (price === undefined || (!certified && !determined)) return true
  const requestedLimit = limit ?? (certified ? MAX_COMPUTE_UNITS : defaultLimit)
  const cappedLimit = requestedLimit > MAX_COMPUTE_UNITS ? MAX_COMPUTE_UNITS : requestedLimit
  return (price * cappedLimit + 999_999n) / 1_000_000n + base <= MAX_U64
}

export type SolanaRc15Review = 'verified' | 'opaque' | 'malformed'

/** The signing policy without a schema. Resolved keys are optional, untrusted
 * host LUT data in runtime order, never authority to clear-sign. */
export function reviewSolanaRc15(
  message: ParsedSolanaMessage, hostKeys: readonly Uint8Array[] = [],
): SolanaRc15Review {
  if (!solanaRc15StructureValid(message)) return 'malformed'
  const staticKeys = message.staticAccounts.map(key => bs58.encode(key))
  const keys = [...staticKeys, ...hostKeys.map(key => bs58.encode(key))]
  if (hostKeys.length > 0 && (
    message.version !== 'v0' || hostKeys.length !== solanaLookupCount(message) ||
    keys.length > SOLANA_RC15_MAX_ACCOUNTS || hostKeys.some(key => key.length !== 32) ||
    hostKeys.some((_, i) => keys.indexOf(keys[staticKeys.length + i]) !== staticKeys.length + i) ||
    solanaLookupSlotsRepeat(message)
  )) return 'malformed'
  if (staticKeys.length > SOLANA_RC15_MAX_ACCOUNTS || !solanaRc15ExposesInstructions(message)) return 'opaque'
  if (!solanaRc15FeeValid(message, keys)) return 'malformed'
  let opaque = message.instructions.length === 0 || message.altEntries.length > 0
  for (const ix of message.instructions) {
    const decoded = decodeSolanaRc15Instruction(message, keys, ix)
    const mintIndex = ix.accountIndices[1]
    if (decoded === 'verified' && keys[ix.programIdIndex] === TOKEN_PROGRAM &&
      ix.data[0] === 12 && mintIndex < staticKeys.length && keys[mintIndex] === SOLANA_USDC_MINT && ix.data[9] !== 6) {
      return 'malformed'
    }
    if (decoded !== 'verified') opaque = true
  }
  return opaque ? 'opaque' : 'verified'
}
