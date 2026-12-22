import type { SolanaV1Config } from '../shared/types'
import bs58 from 'bs58'

/**
 * Legacy/v0 wire transactions prefix the message with a signature count and
 * signatures. SIMD-0385 starts with the v1 message and appends signatures.
 * In both cases the device signs exactly the serialized message.
 */
export interface ParsedSolanaTx {
  /** Offset of the first signature byte in the wire transaction. */
  sigStart: number
  /** Number of signatures. */
  sigCount: number
  /** Offset where the message portion starts. */
  messageStart: number
  /** Exclusive end of the bytes signed by every signer. */
  messageEnd: number
  /** True when the message begins with a version prefix. */
  isVersioned: boolean
}

/** Real-world Solana transactions have ≤20 signers; keep modest headroom. */
export const MAX_SIGNATURES = 32
export const SOLANA_V1_PREFIX = 0x81
const V1_MAX_WIRE_BYTES = 4096
const V1_MAX_SIGNATURES = 12
const MAX_DEVICE_MESSAGE_BYTES = 2048

export function solanaDeviceMessageSizeError(messageLength: number): string | undefined {
  if (messageLength > MAX_DEVICE_MESSAGE_BYTES) {
    return `This transaction is too large for the KeepKey. The message is ${messageLength} bytes and the device limit is ${MAX_DEVICE_MESSAGE_BYTES} bytes.`
  }
}

export class SolanaTxParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SolanaTxParseError'
  }
}

/** Parse the wire layout. Throws {@link SolanaTxParseError} on malformed input. */
export function parseSolanaTx(fullTx: Uint8Array): ParsedSolanaTx {
  if (fullTx.length === 0) {
    throw new SolanaTxParseError('Empty Solana transaction')
  }

  if (fullTx[0] === SOLANA_V1_PREFIX) {
    const { message, messageEnd } = parseV1(fullTx, true)
    return { sigStart: messageEnd, sigCount: message.header.numRequiredSignatures, messageStart: 0, messageEnd, isVersioned: true }
  }

  if ((fullTx[0] & 0x80) !== 0) {
    throw new SolanaTxParseError(
      'Malformed Solana transaction: first byte has high bit set. ' +
      'Expected compact-u16 signature count; got a value that looks like a ' +
      'versioned-message prefix placed before signatures.',
    )
  }

  // Every supported legacy/v0 signature count fits in one compact-u16 byte.
  const sigCount = fullTx[0]
  if (sigCount < 1 || sigCount > MAX_SIGNATURES) {
    throw new SolanaTxParseError(
      `Malformed Solana transaction: unreasonable signature count (${sigCount})`,
    )
  }

  const messageStart = 1 + sigCount * 64
  if (messageStart >= fullTx.length) {
    throw new SolanaTxParseError(
      'Malformed Solana transaction: signature section exceeds buffer length',
    )
  }

  if (fullTx[messageStart] === SOLANA_V1_PREFIX) {
    throw new SolanaTxParseError('Solana v1 signatures must follow the message')
  }
  const isVersioned = (fullTx[messageStart] & 0x80) !== 0

  return { sigStart: 1, sigCount, messageStart, messageEnd: fullTx.length, isVersioned }
}

/** Exact Ed25519 signing preimage, including the version prefix if present.
 * The returned view shares the transaction buffer. */
export function solanaMessageSlice(fullTx: Uint8Array, parsed: ParsedSolanaTx): Uint8Array {
  return fullTx.subarray(parsed.messageStart, parsed.messageEnd)
}

/** The same transaction with its recent blockhash replaced, for a message that only the wallet signs (one required
 * signature). A co-signed message, or one that does not parse, returns null: another signer's signature would no longer
 * match. A durable-nonce message also returns null: its blockhash is the nonce value. Every other byte is untouched, so
 * the instructions the device reviews are identical. */
export function replaceSolanaBlockhash(fullTx: Uint8Array, blockhash: Uint8Array): Uint8Array | null {
  if (blockhash.length !== 32) return null
  try {
    const message = solanaMessageSlice(fullTx, parseSolanaTx(fullTx))
    const parsed = parseSolanaMessage(message)
    if (parsed.header.numRequiredSignatures !== 1 || startsWithAdvanceNonce(parsed)) return null
    const offset = parsed.recentBlockhash.byteOffset - fullTx.byteOffset
    if (offset < 0 || offset + 32 > fullTx.length) return null
    const copy = Uint8Array.from(fullTx)
    copy.set(blockhash, offset)
    return copy
  } catch { return null }
}

// ── Structured message parsing ───────────────────────────────────────
//
// These types + `parseSolanaMessage` walk the message bytes produced by
// `solanaMessageSlice`, turning them into the structured form that the
// clear-signing decoder, UI, and (future) firmware Insight metadata path
// all consume.
//
// Wire layouts are lifted from the Solana SDK's `Message`/`MessageV0`
// serialization (see `solana-sdk/sdk/src/message`).
//
//     Legacy message = header(3) || accounts(compact-u16 + N*32) ||
//                      recent_blockhash(32) ||
//                      instructions(compact-u16 + N * Instruction)
//
//     V0 message     = 0x80 || header(3) || accounts(...) ||
//                      recent_blockhash(32) || instructions(...) ||
//                      alt_entries(compact-u16 + N * AltEntry)
//
//     Instruction = program_id_index(u8) ||
//                   account_indices(compact-u16 + N * u8) ||
//                   data(compact-u16 + N * u8)
//
//     AltEntry    = account_key(32) ||
//                   writable_indices(compact-u16 + N * u8) ||
//                   readonly_indices(compact-u16 + N * u8)

export interface SolanaMessageHeader {
  /** Total number of signers required by the tx. */
  numRequiredSignatures: number
  /** Of those signers, how many are readonly (cannot write state). */
  numReadonlySignedAccounts: number
  /** Of the non-signer accounts, how many are readonly. */
  numReadonlyUnsignedAccounts: number
}

export interface SolanaInstruction {
  /** Index into the expanded account list (static + ALT). */
  programIdIndex: number
  /** Per-instruction account indices; each indexes into the expanded account list. */
  accountIndices: number[]
  /** Raw instruction data bytes (caller decodes per program). */
  data: Uint8Array
}

export interface SolanaAltEntry {
  /** 32-byte Address Lookup Table account pubkey (raw bytes — caller base58-encodes for display). */
  accountKey: Uint8Array
  /** Indices into the ALT's address array that should be loaded as writable non-signers. */
  writableIndices: number[]
  /** Indices into the ALT's address array that should be loaded as readonly non-signers. */
  readonlyIndices: number[]
}

export interface ParsedSolanaMessage {
  version: 'legacy' | 'v0' | 'v1'
  config?: SolanaV1Config<bigint>
  header: SolanaMessageHeader
  /** Raw 32-byte pubkeys of the *static* accounts listed inline in the message. */
  staticAccounts: Uint8Array[]
  /** 32-byte recent blockhash. */
  recentBlockhash: Uint8Array
  instructions: SolanaInstruction[]
  /** ALT entries (v0 only). */
  altEntries: SolanaAltEntry[]
}

/** Only a single occurrence in the required static prefix selects a signer.
 * The fee payer may be a different party entirely. */
export function solanaSignerIndex(message: ParsedSolanaMessage, owner: string): number {
  const { numRequiredSignatures: n, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = message.header
  if (!owner || !n || numReadonlySignedAccounts >= n || n + numReadonlyUnsignedAccounts > message.staticAccounts.length) return -1
  let slot = -1
  for (let i = 0; i < message.staticAccounts.length; i++) {
    if (bs58.encode(message.staticAccounts[i]) !== owner) continue
    if (i >= n || slot !== -1) return -1
    slot = i
  }
  return slot
}

export function isSolanaWireSigner(rawTx: string, owner: string): boolean {
  try {
    const bytes = Uint8Array.from(Buffer.from(rawTx, 'base64'))
    const wire = parseSolanaTx(bytes)
    const message = parseSolanaMessage(solanaMessageSlice(bytes, wire))
    return wire.sigCount === message.header.numRequiredSignatures && solanaSignerIndex(message, owner) >= 0
  } catch { return false }
}

/**
 * Read a Solana compact-u16 (LEB128-style) at `offset`. Returns `[value,
 * nextOffset]`. Real messages almost always use 1 byte per count, but the
 * spec allows up to 3 bytes — we handle all three.
 */
function readCompactU16(bytes: Uint8Array, offset: number, strict = false): [number, number] {
  const b0 = bytes[offset]
  if (b0 === undefined) throw new SolanaTxParseError('Truncated compact-u16: expected byte 0')
  if (b0 < 0x80) return [b0, offset + 1]
  const b1 = bytes[offset + 1]
  if (b1 === undefined) throw new SolanaTxParseError('Truncated compact-u16: expected byte 1')
  if (b1 < 0x80) return [(b0 & 0x7f) | (b1 << 7), offset + 2]
  const b2 = bytes[offset + 2]
  if (b2 === undefined) throw new SolanaTxParseError('Truncated compact-u16: expected byte 2')
  if (strict && b2 > 3) throw new SolanaTxParseError('Invalid compact-u16: value exceeds 65535')
  return [(b0 & 0x7f) | ((b1 & 0x7f) << 7) | (b2 << 14), offset + 3]
}

/** Walk the v1 sections in wire order so that the same cursor identifies
 * the signed bytes and validates the exact length of the signature tail. */
function parseV1(bytes: Uint8Array, withSignatures: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  function take(size: number, section: string): Uint8Array {
    if (size > bytes.length - offset) throw new SolanaTxParseError(`Truncated Solana v1 ${section}`)
    const part = bytes.subarray(offset, offset + size)
    offset += size
    return part
  }

  const prefix = take(42, 'header')
  const [, numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts] = prefix
  const mask = view.getUint32(4, true)
  const recentBlockhash = prefix.subarray(8, 40)
  const instructionCount = prefix[40]
  const addressCount = prefix[41]
  if (numRequiredSignatures < 1 || numRequiredSignatures > V1_MAX_SIGNATURES) {
    throw new SolanaTxParseError(`Invalid Solana v1 signature count: ${numRequiredSignatures} (expected 1–12)`)
  }
  const signatureBytes = numRequiredSignatures * 64
  if (bytes.length + (withSignatures ? 0 : signatureBytes) > V1_MAX_WIRE_BYTES) {
    throw new SolanaTxParseError('Solana v1 transaction exceeds 4096 bytes')
  }
  if (addressCount > 64 || addressCount < numRequiredSignatures + numReadonlyUnsignedAccounts) {
    throw new SolanaTxParseError(`Invalid Solana v1 address count: ${addressCount}`)
  }
  if (numReadonlySignedAccounts >= numRequiredSignatures) throw new SolanaTxParseError('Invalid Solana v1 readonly signer count')
  if (instructionCount > 64) throw new SolanaTxParseError('Solana v1 instruction count exceeds 64')
  if ((mask & 3) === 1 || (mask & 3) === 2) throw new SolanaTxParseError('Solana v1 priority fee requires both fee bits')

  const staticAccounts = Array.from({ length: addressCount }, () => take(32, 'addresses'))
  if (new Set(staticAccounts.map(key => key.join(','))).size !== addressCount) {
    throw new SolanaTxParseError('Duplicate Solana v1 address')
  }

  const configWord = () => {
    take(4, 'config value')
    return view.getUint32(offset - 4, true)
  }
  let priorityFeeLamports = 0n
  if (mask & 3) {
    take(8, 'priority fee')
    priorityFeeLamports = view.getBigUint64(offset - 8, true)
  }
  const config: SolanaV1Config<bigint> = {
    mask, priorityFeeLamports,
    computeUnitLimit: mask & 4 ? configWord() : 0,
    loadedAccountsDataSizeLimit: mask & 8 ? configWord() : 0,
    heapSize: mask & 16 ? configWord() : 32768,
    additionalValues: {},
  }
  if (config.heapSize < 32768 || config.heapSize > 262144 || config.heapSize % 1024 !== 0) {
    throw new SolanaTxParseError('Invalid Solana v1 heap size')
  }
  for (let bit = 5; bit < 32; bit++) {
    if (mask & (1 << bit)) config.additionalValues[bit] = configWord()
  }

  const headers = take(instructionCount * 4, 'instruction headers')
  const instructions: SolanaInstruction[] = []
  for (let i = 0; i < headers.length; i += 4) {
    const programIdIndex = headers[i]
    const accountIndices = Array.from(take(headers[i + 1], 'instruction account indices'))
    if (programIdIndex >= addressCount || accountIndices.some(index => index >= addressCount)) {
      throw new SolanaTxParseError(`Solana v1 instruction ${i / 4}: program or account index out of range`)
    }
    const data = take(headers[i + 2] | (headers[i + 3] << 8), 'instruction data')
    instructions.push({ programIdIndex, accountIndices, data })
  }
  const messageEnd = offset
  if (withSignatures) take(signatureBytes, 'signatures')
  if (offset !== bytes.length) throw new SolanaTxParseError(`Trailing ${bytes.length - offset} byte(s) after Solana v1 ${withSignatures ? 'transaction' : 'message'}`)
  const message: ParsedSolanaMessage = {
    version: 'v1', header: { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts },
    staticAccounts, recentBlockhash, config, instructions, altEntries: [],
  }
  return { message, messageEnd }
}

/**
 * Parse a Solana message (the output of {@link solanaMessageSlice}, or any
 * standalone message payload) into its structural pieces. Throws
 * {@link SolanaTxParseError} on any layout inconsistency.
 */
export function parseSolanaMessage(bytes: Uint8Array, strictCompactU16 = false): ParsedSolanaMessage {
  if (bytes[0] === SOLANA_V1_PREFIX) return parseV1(bytes, false).message
  if (bytes.length < 3) {
    throw new SolanaTxParseError('Solana message too short for a header')
  }

  let offset = 0
  let version: 'legacy' | 'v0' = 'legacy'
  if ((bytes[0] & 0x80) !== 0) {
    const ver = bytes[0] & 0x7f
    if (ver !== 0) {
      throw new SolanaTxParseError(`Unsupported Solana message version: ${ver}`)
    }
    version = 'v0'
    offset = 1
  }

  if (bytes.length < offset + 3) {
    throw new SolanaTxParseError('Solana message truncated before header')
  }
  const header: SolanaMessageHeader = {
    numRequiredSignatures: bytes[offset],
    numReadonlySignedAccounts: bytes[offset + 1],
    numReadonlyUnsignedAccounts: bytes[offset + 2],
  }
  offset += 3

  // Static accounts
  let staticCount: number
  ;[staticCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
  if (staticCount < 1 || staticCount > 256) {
    // Solana's account_keys cap is 256 (accounts indexed by u8).
    throw new SolanaTxParseError(`Unreasonable static account count: ${staticCount}`)
  }
  if (offset + staticCount * 32 > bytes.length) {
    throw new SolanaTxParseError('Static accounts section exceeds message length')
  }
  const staticAccounts: Uint8Array[] = []
  for (let i = 0; i < staticCount; i++) {
    staticAccounts.push(bytes.subarray(offset, offset + 32))
    offset += 32
  }

  // Recent blockhash (32 bytes)
  if (offset + 32 > bytes.length) {
    throw new SolanaTxParseError('Message truncated before recent blockhash')
  }
  const recentBlockhash = bytes.subarray(offset, offset + 32)
  offset += 32

  // Instructions
  let ixCount: number
  ;[ixCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
  // A single instruction is at minimum 3 bytes (program_id_index(1) +
  // accountIndices compact-u16 for 0 (1) + data-length compact-u16 for 0 (1)).
  // Anything declaring more instructions than can possibly fit in the
  // remaining buffer is malformed — the per-iteration bounds checks below
  // would catch it too, but rejecting up-front avoids a pointless loop and
  // gives a clearer error.
  if (ixCount > (bytes.length - offset) / 3) {
    throw new SolanaTxParseError(
      `Instruction count ${ixCount} cannot fit in remaining ${bytes.length - offset} bytes`,
    )
  }
  const instructions: SolanaInstruction[] = []
  for (let i = 0; i < ixCount; i++) {
    if (offset + 1 > bytes.length) throw new SolanaTxParseError(`Instruction ${i}: truncated before program_id_index`)
    const programIdIndex = bytes[offset]
    offset += 1
    let acctCount: number
    ;[acctCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
    if (offset + acctCount > bytes.length) throw new SolanaTxParseError(`Instruction ${i}: truncated account indices`)
    const accountIndices = Array.from(bytes.subarray(offset, offset + acctCount))
    offset += acctCount
    let dataLen: number
    ;[dataLen, offset] = readCompactU16(bytes, offset, strictCompactU16)
    if (offset + dataLen > bytes.length) throw new SolanaTxParseError(`Instruction ${i}: truncated data`)
    const data = bytes.subarray(offset, offset + dataLen)
    offset += dataLen
    instructions.push({ programIdIndex, accountIndices, data })
  }

  // ALT entries (v0 only)
  const altEntries: SolanaAltEntry[] = []
  if (version === 'v0') {
    let altCount: number
    ;[altCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
    // Each ALT entry is minimum 34 bytes: account_key(32) + writable
    // compact-u16 for 0 (1) + readonly compact-u16 for 0 (1). Same rationale
    // as the instruction-count check above: up-front rejection of counts
    // that cannot possibly fit avoids a doomed loop.
    if (altCount > (bytes.length - offset) / 34) {
      throw new SolanaTxParseError(
        `ALT count ${altCount} cannot fit in remaining ${bytes.length - offset} bytes`,
      )
    }
    for (let i = 0; i < altCount; i++) {
      if (offset + 32 > bytes.length) throw new SolanaTxParseError(`ALT ${i}: truncated account_key`)
      const accountKey = bytes.subarray(offset, offset + 32)
      offset += 32
      let wCount: number
      ;[wCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
      if (offset + wCount > bytes.length) throw new SolanaTxParseError(`ALT ${i}: truncated writable indices`)
      const writableIndices = Array.from(bytes.subarray(offset, offset + wCount))
      offset += wCount
      let rCount: number
      ;[rCount, offset] = readCompactU16(bytes, offset, strictCompactU16)
      if (offset + rCount > bytes.length) throw new SolanaTxParseError(`ALT ${i}: truncated readonly indices`)
      const readonlyIndices = Array.from(bytes.subarray(offset, offset + rCount))
      offset += rCount
      altEntries.push({ accountKey, writableIndices, readonlyIndices })
    }
  }

  if (offset !== bytes.length) {
    throw new SolanaTxParseError(
      `Trailing ${bytes.length - offset} unparsed byte(s) in Solana message`,
    )
  }

  const expandedAccountCount = staticAccounts.length + altEntries.reduce(
    (count, entry) => count + entry.writableIndices.length + entry.readonlyIndices.length,
    0,
  )
  for (let i = 0; i < instructions.length; i++) {
    const instruction = instructions[i]
    if (instruction.programIdIndex >= expandedAccountCount) {
      throw new SolanaTxParseError(`Instruction ${i}: program id index ${instruction.programIdIndex} exceeds expanded account list`)
    }
    const invalid = instruction.accountIndices.find(index => index >= expandedAccountCount)
    if (invalid !== undefined) {
      throw new SolanaTxParseError(`Instruction ${i}: account index ${invalid} exceeds expanded account list`)
    }
  }

  return { version, header, staticAccounts, recentBlockhash, instructions, altEntries }
}

// ── Durable-nonce rewrite ─────────────────────────────────────────────

export const SOLANA_MAX_TX_BYTES = 1232
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const RECENT_BLOCKHASHES_SYSVAR = 'SysvarRecentB1ockHashes11111111111111111111'

/** True when instruction 0 is System AdvanceNonce: the message is a durable-nonce tx and its
 *  recentBlockhash is the nonce value, which must never be replaced. */
export function startsWithAdvanceNonce(msg: ParsedSolanaMessage): boolean {
  const first = msg.instructions[0]
  const program = first && msg.staticAccounts[first.programIdIndex]
  return !!program && bs58.encode(program) === SYSTEM_PROGRAM
    && first.data.length >= 4 && Buffer.from(first.data).readUInt32LE(0) === 4
}

export class SolanaNonceRewriteError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'SolanaNonceRewriteError'
  }
}

export interface PrependAdvanceNonceParams {
  nonceAccount: Uint8Array | string
  /** Current nonce value (the durable blockhash), 32 bytes or base58. */
  nonceValue: Uint8Array | string
  /** Nonce authority; must be the message's single signer (fee payer). */
  authority: Uint8Array | string
  /** Readonly lookup-table slots, as [altEntries index, position in its readonlyIndices],
   *  that the caller resolved to the System program. AdvanceNonce needs System as a
   *  static key and the runtime rejects a key loaded twice, so these slots are dropped
   *  and their references point at the static System key instead. */
  altSystemReadonly?: ReadonlyArray<readonly [number, number]>
}

function compactU16Bytes(value: number): number[] {
  const out: number[] = []
  do {
    let byte = value & 0x7f
    value >>= 7
    if (value) byte |= 0x80
    out.push(byte)
  } while (value)
  return out
}

function key32(v: Uint8Array | string, what: string): Uint8Array {
  const bytes = typeof v === 'string' ? bs58.decode(v) : v
  if (bytes.length !== 32) throw new SolanaNonceRewriteError('BAD_INPUT', `${what} must be 32 bytes`)
  return bytes
}

const sameKey = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** Serialize a parsed message back to message bytes (inverse of parseSolanaMessage). */
export function serializeSolanaMessage(m: ParsedSolanaMessage): Uint8Array {
  const out: number[] = []
  const push = (b: ArrayLike<number>) => { for (let i = 0; i < b.length; i++) out.push(b[i]) }
  if (m.version === 'v0') out.push(0x80)
  out.push(m.header.numRequiredSignatures, m.header.numReadonlySignedAccounts, m.header.numReadonlyUnsignedAccounts)
  push(compactU16Bytes(m.staticAccounts.length))
  for (const k of m.staticAccounts) push(k)
  push(m.recentBlockhash)
  push(compactU16Bytes(m.instructions.length))
  for (const ix of m.instructions) {
    out.push(ix.programIdIndex)
    push(compactU16Bytes(ix.accountIndices.length)); push(ix.accountIndices)
    push(compactU16Bytes(ix.data.length)); push(ix.data)
  }
  if (m.version === 'v0') {
    push(compactU16Bytes(m.altEntries.length))
    for (const e of m.altEntries) {
      push(e.accountKey)
      push(compactU16Bytes(e.writableIndices.length)); push(e.writableIndices)
      push(compactU16Bytes(e.readonlyIndices.length)); push(e.readonlyIndices)
    }
  }
  return Uint8Array.from(out)
}

export function parseWireOrMessage(input: Uint8Array): ParsedSolanaMessage {
  // A v0 message starts with 0x80, which is never a valid wire tx first byte.
  // A legacy message and a wire tx can both start with 0x01: try wire first.
  try {
    return parseSolanaMessage(solanaMessageSlice(input, parseSolanaTx(input)))
  } catch (wireErr) {
    try { return parseSolanaMessage(input) } catch { throw wireErr }
  }
}

/**
 * Rewrite a single-signer Solana transaction to use a durable nonce: the
 * nonce value becomes the recentBlockhash and SystemProgram.AdvanceNonce
 * becomes instruction 0. Returns an unsigned wire tx (one zeroed signature).
 *
 * Static accounts are re-ordered per the Solana layout (nonce account is a
 * writable non-signer; the recent-blockhashes sysvar and System program are
 * readonly non-signers); every instruction index at or past the insertion
 * point is shifted. ALT entries are unchanged except for the
 * `altSystemReadonly` slots, which are dropped (an entry left empty goes too):
 * ALT-resolved keys follow all static keys, so their indices shift. Callers
 * must not pass a nonce account or sysvar that is also loaded through an ALT
 * (not detectable without the table contents; the runtime rejects the duplicate).
 *
 * Throws {@link SolanaNonceRewriteError} for anything unsupported; callers
 * fall back to the original transaction.
 */
export function prependAdvanceNonce(wireTxOrMessage: Uint8Array, params: PrependAdvanceNonceParams): Uint8Array {
  const nonceAccount = key32(params.nonceAccount, 'nonceAccount')
  const nonceValue = key32(params.nonceValue, 'nonceValue')
  const authority = key32(params.authority, 'authority')

  let msg: ParsedSolanaMessage
  try { msg = parseWireOrMessage(wireTxOrMessage) } catch (e: any) {
    throw new SolanaNonceRewriteError('PARSE', `Cannot parse transaction: ${e?.message || e}`)
  }
  // serializeSolanaMessage writes legacy/v0 only; a SIMD-0385 v1 message keeps the provider tx.
  if (msg.version === 'v1') {
    throw new SolanaNonceRewriteError('UNSUPPORTED_VERSION', 'Durable nonce is not supported for Solana v1 messages')
  }
  const { header, staticAccounts: stat } = msg
  if (header.numRequiredSignatures !== 1 || header.numReadonlySignedAccounts !== 0) {
    throw new SolanaNonceRewriteError('MULTI_SIGNER', 'Durable nonce needs a single writable signer')
  }
  if (!sameKey(stat[0], authority)) {
    throw new SolanaNonceRewriteError('AUTHORITY_MISMATCH', 'Nonce authority is not the transaction signer')
  }
  if (sameKey(nonceAccount, authority)) {
    throw new SolanaNonceRewriteError('BAD_INPUT', 'Nonce account cannot be the signer')
  }

  // A provider tx that already starts with System AdvanceNonce is a durable-nonce
  // tx: prepending a second one would make the runtime reject it.
  if (startsWithAdvanceNonce(msg)) {
    throw new SolanaNonceRewriteError('ALREADY_DURABLE', 'The provider transaction already uses a durable nonce')
  }

  const S = stat.length
  const W = S - header.numReadonlyUnsignedAccounts // first readonly non-signer index
  const find = (k: Uint8Array) => stat.findIndex(a => sameKey(a, k))
  const isWritableNonSigner = (i: number) => i >= header.numRequiredSignatures && i < W

  // Nonce account: reuse only if already a writable non-signer.
  const nonceOld = find(nonceAccount)
  if (nonceOld !== -1 && !isWritableNonSigner(nonceOld)) {
    throw new SolanaNonceRewriteError('NONCE_ACCOUNT_CONFLICT', 'Nonce account already present with the wrong role')
  }
  const sysvarKey = bs58.decode(RECENT_BLOCKHASHES_SYSVAR)
  const sysvarOld = find(sysvarKey)
  if (sysvarOld !== -1 && sysvarOld < W) {
    throw new SolanaNonceRewriteError('SYSVAR_WRITABLE', 'Recent-blockhashes sysvar is writable in this transaction')
  }
  const systemKey = bs58.decode(SYSTEM_PROGRAM)
  const systemOld = find(systemKey)

  const insertNonce = nonceOld === -1
  const appended: Uint8Array[] = []
  if (sysvarOld === -1) appended.push(sysvarKey)
  if (systemOld === -1) appended.push(systemKey)

  const shiftStatic = insertNonce ? 1 : 0
  const newStatic = [...stat.slice(0, W), ...(insertNonce ? [nonceAccount] : []), ...stat.slice(W), ...appended]
  const idxOf = (k: Uint8Array) => newStatic.findIndex(a => sameKey(a, k))

  // Loaded (ALT) accounts follow the static keys: every writable slot, then every
  // readonly slot, each in entry order. Drop the System slots; later ones move up.
  const dropSlots = new Set((params.altSystemReadonly ?? []).map(([e, p]) => `${e}:${p}`))
  const dropped: number[] = [] // offsets into the loaded accounts
  let roOffset = msg.altEntries.reduce((n, e) => n + e.writableIndices.length, 0)
  const altEntries = msg.altEntries.flatMap((e, ei) => {
    const readonlyIndices = e.readonlyIndices.filter((_, p) => {
      if (!dropSlots.delete(`${ei}:${p}`)) return true
      dropped.push(roOffset + p)
      return false
    })
    roOffset += e.readonlyIndices.length
    return e.writableIndices.length || readonlyIndices.length ? [{ ...e, readonlyIndices }] : []
  })
  if (dropSlots.size) throw new SolanaNonceRewriteError('BAD_INPUT', 'altSystemReadonly names a slot the message does not have')
  const remap = (i: number) => {
    if (i < S) return i >= W ? i + shiftStatic : i
    const off = i - S
    if (dropped.includes(off)) return idxOf(systemKey)
    return newStatic.length + off - dropped.filter(d => d < off).length
  }

  const altCount = altEntries.reduce((n, e) => n + e.writableIndices.length + e.readonlyIndices.length, 0)
  if (newStatic.length + altCount > 256) {
    throw new SolanaNonceRewriteError('TOO_MANY_ACCOUNTS', 'Transaction would exceed 256 accounts')
  }

  const advance = {
    programIdIndex: idxOf(systemKey),
    accountIndices: [idxOf(nonceAccount), idxOf(sysvarKey), 0],
    data: Uint8Array.from([4, 0, 0, 0]),
  }
  const rewritten: ParsedSolanaMessage = {
    version: msg.version,
    header: {
      numRequiredSignatures: 1,
      numReadonlySignedAccounts: 0,
      numReadonlyUnsignedAccounts: header.numReadonlyUnsignedAccounts + appended.length,
    },
    staticAccounts: newStatic,
    recentBlockhash: nonceValue,
    instructions: [advance, ...msg.instructions.map(ix => ({
      programIdIndex: remap(ix.programIdIndex),
      accountIndices: ix.accountIndices.map(remap),
      data: ix.data,
    }))],
    altEntries,
  }
  const body = serializeSolanaMessage(rewritten)
  const out = new Uint8Array(1 + 64 + body.length)
  out[0] = 1
  out.set(body, 65)
  if (out.length > SOLANA_MAX_TX_BYTES) {
    throw new SolanaNonceRewriteError('TOO_LARGE', `Rewritten transaction is ${out.length} bytes (max ${SOLANA_MAX_TX_BYTES})`)
  }
  return out
}
