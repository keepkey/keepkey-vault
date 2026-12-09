import bs58 from 'bs58'
import { versionCompare } from '../shared/firmware-versions'
import type { ClearSignProtectionLevel, SigningRequestInfo, SolanaTxDecodedInfo, SolanaTxDecodedInstruction } from '../shared/types'
import type { ClearSignDescriptorEvidence } from '../shared/clearsign-report'
import type { EffectReport } from '../shared/transaction-effects'
import { hasCompleteCertifiedSolanaEnvelope, SOLANA_V1_MIN_FW, supportsCertifiedClearSign, supportsSolanaV1 } from './solana-certified-policy'
import {
  parseSolanaMessage,
  parseSolanaTx,
  SOLANA_V1_PREFIX,
  solanaDeviceMessageSizeError,
  solanaMessageSlice,
  type ParsedSolanaMessage,
  type SolanaInstruction,
} from './solana-tx'

import {
  SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM,
  MEMO_V2_PROGRAM, STAKE_PROGRAM, VOTE_PROGRAM, FIRMWARE_LAYOUTS, reviewSolanaRc15, solanaRc15ExposesInstructions,
  type SolanaRc15Review,
} from './solana-firmware-review'
const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111'

/**
 * This is deliberately an allowlist, not "anything the host registry knows".
 * Firmware has stricter semantics than the preview registry: for example,
 * unchecked SPL transfers and System createAccount are decoded for display but
 * intentionally remain opaque on-device.
 */
function firmwareClearSigns(instruction: SolanaTxDecodedInstruction): boolean {
  // Memo v2 intentionally has no instruction discriminator in the discovery
  // registry, so it is classified as a known program with an unknown ix even
  // though firmware safely renders the entire payload as text.
  if (
    instruction.programId === MEMO_V2_PROGRAM
    && instruction.status === 'known-program-unknown-ix'
  ) {
    return true
  }
  if (instruction.status !== 'known' || instruction.note) return false

  switch (instruction.programId) {
    case SYSTEM_PROGRAM:
      return instruction.instructionName === 'transfer'
        || instruction.instructionName === 'allocate'
    case TOKEN_PROGRAM:
      if (instruction.instructionName === 'transferChecked') {
        return instruction.accounts.length >= 4
      }
      // MintTo and Burn are opaque on 7.14.2 and on the released 7.15 and 7.16.
      return instruction.instructionName === 'closeAccount'
    case TOKEN_2022_PROGRAM:
      // Released firmware since 7.14.2 forces every Token-2022 instruction
      // opaque because extensions can add undisclosed hooks or fees.
      return false
    case STAKE_PROGRAM:
      return instruction.instructionName === 'delegateStake'
        || instruction.instructionName === 'deactivate'
    case ATA_PROGRAM:
      return instruction.instructionName === 'create'
    case COMPUTE_BUDGET_PROGRAM:
      return instruction.instructionName === 'setComputeUnitLimit'
        || instruction.instructionName === 'setComputeUnitPrice'
        || instruction.instructionName === 'setLoadedAccountsDataSizeLimit'
    default:
      return false
  }
}

/**
 * Decide whether an external REST Solana transaction needs explicit one-shot
 * opaque-signing consent. Provider-signed transaction metadata is verified (or
 * rejected without fallback) by firmware. Without it, mirror firmware's
 * clear-sign boundary conservatively so a richer host decoder cannot turn an
 * on-device opaque transaction into an implicitly approved request.
 */
export function requiresSolanaBlindSigningConsent(
  decoded: SolanaTxDecodedInfo | undefined,
  hasTransactionBoundMetadata: boolean,
  firmwareVersion?: string,
  rawTxBase64?: string,
): boolean {
  if (decoded?.deviceMessageSizeError) return true
  if (decoded?.version === 'v1' && !supportsSolanaV1(firmwareVersion)) return true
  if (supportsSolanaV1(firmwareVersion)) {
    if (!rawTxBase64) return true
    const { review } = solanaRc15WireReview(rawTxBase64)
    return review !== 'verified' && !(review === 'opaque' && hasTransactionBoundMetadata)
  }
  if (hasTransactionBoundMetadata) return false
  if (
    !decoded
    || decoded.staticAccountCount > 32
    || decoded.instructions.length === 0
    || decoded.instructions.length > 8
    || decoded.altPubkeys.length > 0
    || decoded.altResolutionIncomplete
  ) {
    return true
  }
  return decoded.instructions.some(ix =>
    (decoded.version === 'v1' && ix.programId === COMPUTE_BUDGET_PROGRAM) || !firmwareClearSigns(ix))
}

/** Proof material a REST caller attached to a Solana transaction. */
export interface SolanaDeviceMetadata {
  lutProof?: { signerKeyId?: number }
  schema?: { signerKeyId?: number }
  certificate?: string
}

/**
 * Will the device refuse this transaction unless AdvancedMode is on?
 *
 * The device is the enforcement: fsm_msgSolanaSignTx refuses an OPAQUE review
 * with "Enable AdvancedMode to blind-sign" whatever Vault shows. This gate is
 * UX, so the user enables AdvancedMode before approving rather than approving
 * and then being refused. It must never demand AdvancedMode for a transaction
 * the device clear-signs, because that pushes users to blind-sign ordinary
 * sends. So it answers true only when EVERY firmware build of the connected
 * version refuses (the builds in
 * __tests__/fixtures/solana/advanced-mode-firmware-verdicts.json), and false
 * wherever it cannot tell: an unknown version, a message Vault cannot parse,
 * or an encoding detail it does not mirror. A wrong false costs one refused
 * signature, which is what happened before this gate existed.
 */
export function solanaFirmwareRequiresAdvancedMode(
  rawTxBase64: string | undefined,
  firmwareVersion: string | undefined,
  metadata: SolanaDeviceMetadata = {},
): boolean {
  if (!rawTxBase64 || !firmwareVersion) return false
  const at = (version: string) => versionCompare(firmwareVersion, version) >= 0
  const certified = metadata.certificate !== undefined
    && (metadata.lutProof?.signerKeyId === 0x80 || metadata.schema?.signerKeyId === 0x80)
  if (supportsSolanaV1(firmwareVersion)) {
    const { review } = solanaRc15WireReview(rawTxBase64, metadata)
    if (review === 'malformed' || isRc15CertifiedRequest(metadata)) return false
    return review === 'opaque' || metadata.schema !== undefined
  }
  let review: 'opaque' | 'malformed' | undefined
  try {
    const full = new Uint8Array(Buffer.from(rawTxBase64, 'base64'))
    const messageBytes = solanaMessageSlice(full, parseSolanaTx(full))
    if (solanaDeviceMessageSizeError(messageBytes.length)) return false
    const message = parseSolanaMessage(messageBytes)
    // A supported certified schema is either verified or refused regardless of AdvancedMode.
    if (certified && supportsCertifiedClearSign(firmwareVersion) &&
      (message.version !== 'v1' || at(SOLANA_V1_MIN_FW))) return false
    review = predictFirmwareReview(message, at)
  } catch {
    return false
  }
  if (review === 'malformed') return false
  // From 7.16 a runtime-signer (slot 0-3) schema verifies only while
  // AdvancedMode is on (signed_metadata_verify_attestation: runtime signers are
  // all loaded ones), even on a transaction the device would clear-sign.
  // 7.14 has no schema field and the 7.15 release line only annotates an opaque
  // review with one, so before 7.16 the review decides. A runtime lutProof
  // never changes the review, which ignores it.
  if (metadata.schema !== undefined && !certified && at('7.16.0')) return true
  return review === 'opaque'
}

function isRc15CertifiedRequest(metadata: SolanaDeviceMetadata): boolean {
  return metadata.certificate !== undefined ||
    metadata.schema?.signerKeyId === 0x80 || metadata.lutProof?.signerKeyId === 0x80
}

/** Review the exact message sent by the wire signer, before certified proof
 * selection or account lookups. Future versions keep Desktop's unsupported path. */
function solanaRc15WireReview(
  rawTxBase64: string, metadata: SolanaDeviceMetadata = {}, signerAddress?: string,
): { review: SolanaRc15Review; reason?: string } {
  try {
    const full = Uint8Array.from(Buffer.from(rawTxBase64, 'base64'))
    const parsed = parseSolanaTx(full)
    const bytes = solanaMessageSlice(full, parsed)
    const sizeError = solanaDeviceMessageSizeError(bytes.length)
    if (sizeError) return { review: 'malformed', reason: sizeError }
    if (bytes[0] === SOLANA_V1_PREFIX && metadata.lutProof !== undefined) {
      return { review: 'malformed', reason: 'Solana v1 has no lookup tables and cannot carry a lookup proof' }
    }
    const message = parseSolanaMessage(bytes, true)
    if (parsed.sigCount !== message.header.numRequiredSignatures) {
      return { review: 'malformed', reason: 'Solana transaction signature count does not match the message header' }
    }
    if (signerAddress && !message.staticAccounts.slice(0, message.header.numRequiredSignatures)
      .some(key => bs58.encode(key) === signerAddress)) {
      return { review: 'malformed', reason: 'The selected KeepKey account is not a required signer for this Solana transaction' }
    }
    const review = reviewSolanaRc15(message)
    const certified = isRc15CertifiedRequest(metadata)
    const hasLookups = message.altEntries.length > 0
    if (certified && (!hasCompleteCertifiedSolanaEnvelope(metadata) || hasLookups !== Boolean(metadata.lutProof))) {
      return { review: 'malformed', reason: 'Incomplete certified Solana ClearSign proof' }
    }
    if (metadata.schema && (review === 'verified' || !solanaRc15ExposesInstructions(message) ||
      message.instructions.length === 0 || (hasLookups && !certified))) {
      return { review: 'malformed', reason: 'Solana instruction schema does not match this transaction' }
    }
    return review === 'malformed' ? { review, reason: 'KeepKey firmware refuses this Solana transaction' } : { review }
  } catch (error) {
    return { review: 'malformed', reason: error instanceof Error ? error.message : 'Malformed Solana transaction' }
  }
}

/** The non-certified review every firmware build at a version agrees on, if any. */
function predictFirmwareReview(
  message: ParsedSolanaMessage,
  at: (version: string) => boolean,
): 'opaque' | 'malformed' | undefined {
  const count = message.staticAccounts.length
  const keys = message.staticAccounts.map((key) => bs58.encode(key))
  if (message.version === 'v1' && (!at(SOLANA_V1_MIN_FW) ||
    message.instructions.some(ix => keys[ix.programIdIndex] === COMPUTE_BUDGET_PROGRAM))) return 'opaque'
  const external = message.instructions.some(
    (ix) => ix.programIdIndex >= count || ix.accountIndices.some((i) => i >= count),
  )
  // More than SOL_MAX_ACCOUNTS (32; 64 from 7.17) static keys: too many to
  // review, so every release treats it as OPAQUE (AdvancedMode). Only more than
  // 32 signers is MALFORMED: they cannot fit a Solana packet (solana.c oversized
  // key list).
  if (count > (at('7.17.0') ? 64 : 32)) return message.header.numRequiredSignatures > 32 ? 'malformed' : 'opaque'
  if (message.version !== 'v0') {
    if (external) return 'malformed'
  } else if (!at('7.15.0')) {
    // 7.14 reviews no v0 message, and cannot parse one that reaches a lookup
    // table or has more than eight instructions.
    return external || message.instructions.length > 8 ? 'malformed' : 'opaque'
  } else if (external || message.altEntries.length > 0) {
    // Lookup-table accounts are chain state the device cannot resolve.
    return 'opaque'
  }
  // 7.17 reviews up to 24 instructions, 7.16.0 twelve, older builds eight.
  const maxInstructions = at('7.17.0') ? 24 : at('7.16.0') ? 12 : 8
  if (message.instructions.length === 0 || message.instructions.length > maxInstructions) return 'opaque'
  return message.instructions.some((ix) => firmwareForcesOpaque(keys, ix, at, message.header.numRequiredSignatures)) ? 'opaque' : undefined
}

function firmwareForcesOpaque(
  keys: string[],
  ix: SolanaInstruction,
  at: (version: string) => boolean,
  signers: number,
): boolean {
  const program = keys[ix.programIdIndex]
  const data = Buffer.from(ix.data)
  // 7.14.2 and the released 7.16.0 decode only exact layouts, and refuse
  // every Token-2022 instruction, MintTo/Burn and a non-canonical ATA create.
  // The 7.15.0 builds disagree.
  const strict = (at('7.14.2') && !at('7.15.0')) || at('7.16.0')
  if (program === MEMO_V2_PROGRAM) return false
  if (program === ATA_PROGRAM) {
    // Create is empty data or [0]; CreateIdempotent ([1]) is reviewed from 7.15.
    const op = data.length === 0 ? 0 : data.length === 1 ? data[0] : -1
    if (op !== 0 && !(op === 1 && at('7.15.0'))) return true
    // Only a Create naming the System and SPL Token programs is reviewed.
    return strict && (
      ix.accountIndices.length < 6
      || keys[ix.accountIndices[4]] !== SYSTEM_PROGRAM
      || (keys[ix.accountIndices[5]] !== TOKEN_PROGRAM
        && !(at('7.17.0') && keys[ix.accountIndices[5]] === TOKEN_2022_PROGRAM))
    )
  }
  // 7.17 adds stake Initialize (0) and InitializeChecked (9).
  if (at('7.17.0') && program === STAKE_PROGRAM && data.length >= 4 && [0, 9].includes(data.readUInt32LE(0))) {
    if (keys[ix.accountIndices[1]] !== RENT_SYSVAR) return true
    return data.readUInt32LE(0) === 0
      ? data.length !== 116
      : data.length !== 4 || ix.accountIndices.length < 4 || ix.accountIndices[3] >= signers
  }
  const layouts = FIRMWARE_LAYOUTS[program]
  if (!layouts) return true
  const wide = program === SYSTEM_PROGRAM || program === STAKE_PROGRAM || program === VOTE_PROGRAM
  if (data.length < (wide ? 4 : 1)) return true
  const op = wide ? data.readUInt32LE(0) : data[0]
  const layout = layouts[op]
  if (!layout) return true
  if (strict) {
    const [length, minAccounts] = layout
    if (data.length !== length || ix.accountIndices.length < minAccounts) return true
    // Stake and Vote Authorize decode only the staker (0) or withdrawer (1) role.
    if ((program === STAKE_PROGRAM || program === VOTE_PROGRAM) && op === 1 && data.readUInt32LE(36) > 1) return true
  }
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) return false
  // From 7.14.2 every build refuses to clear-sign unchecked Transfer and
  // Approve (no mint) and SetAuthority. Token-2022 TransferChecked can run
  // transfer hooks: 7.17 reviews it only with no accounts beyond the four.
  const token2022 = program === TOKEN_2022_PROGRAM
  if (at('7.14.2') && ([3, 4, 6].includes(op)
    || (token2022 && op === 12 && (!at('7.17.0') || ix.accountIndices.length > 4)))) {
    return true
  }
  // Before 7.17, strict builds refuse every Token-2022 instruction.
  return strict && ((token2022 && !at('7.17.0')) || [7, 8, 14, 15].includes(op))
}

/**
 * Set the approval gates for a Solana transaction, for REST and WalletConnect
 * alike: the conservative one-shot consent, and AdvancedMode exactly where the
 * connected firmware requires it.
 */
export function applySolanaSigningGates(
  info: SigningRequestInfo,
  rawTxBase64: string | undefined,
  firmwareVersion: string | undefined,
  metadata: SolanaDeviceMetadata = {},
): void {
  info.firmwareVersion = firmwareVersion
  const rc15 = rawTxBase64 && supportsSolanaV1(firmwareVersion)
    ? solanaRc15WireReview(rawTxBase64, metadata, info.from) : undefined
  const refusal = rc15
    ? (rc15.reason ? { updateClearSigns: false, reason: rc15.reason } : undefined)
    : solanaFirmwareCannotSign(rawTxBase64, firmwareVersion)
  if (refusal) {
    info.firmwareCannotSign = true
    info.firmwareUpdateClearSigns = refusal.updateClearSigns
  }
  if (refusal?.reason) {
    info.firmwareCannotSignReason = refusal.reason
    info.requiresBlindSigningConsent = false
    info.requiresAdvancedMode = false
    info.needsBlindSigning = false
    info.deviceClearSigns = false
    return
  }
  if (rc15) {
    const certified = isRc15CertifiedRequest(metadata)
    info.solanaFirmwareNative = rc15.review === 'verified' && !certified && metadata.schema === undefined
    info.requiresBlindSigningConsent = rc15.review === 'opaque' && !certified
    info.requiresAdvancedMode = !certified && (rc15.review === 'opaque' || metadata.schema !== undefined)
  } else {
    info.requiresBlindSigningConsent = requiresSolanaBlindSigningConsent(
      info.solanaDecoded,
      metadata.lutProof !== undefined || metadata.schema !== undefined,
      firmwareVersion,
    )
    info.requiresAdvancedMode = info.solanaDecoded?.version === 'v1' && !firmwareVersion
      ? undefined : solanaFirmwareRequiresAdvancedMode(rawTxBase64, firmwareVersion, metadata)
  }
  if (info.requiresBlindSigningConsent || info.requiresAdvancedMode) info.needsBlindSigning = true
}

/** The newest release predictFirmwareReview mirrors. */
const NEWEST_MIRRORED_FW = '7.17.0'

/**
 * Report messages beyond the device limit and transactions only newer
 * firmware can sign. An update is helpful for review when the newer firmware
 * clear-signs the transaction.
 */
export function solanaFirmwareCannotSign(
  rawTxBase64: string | undefined, firmwareVersion: string | undefined,
): { updateClearSigns: boolean; reason?: string } | undefined {
  if (!rawTxBase64) return undefined
  if (supportsSolanaV1(firmwareVersion)) {
    const { reason } = solanaRc15WireReview(rawTxBase64)
    return reason ? { updateClearSigns: false, reason } : undefined
  }
  try {
    const full = new Uint8Array(Buffer.from(rawTxBase64, 'base64'))
    const messageBytes = solanaMessageSlice(full, parseSolanaTx(full))
    const reason = solanaDeviceMessageSizeError(messageBytes.length)
    if (reason) return { updateClearSigns: false, reason }
    if (!firmwareVersion) return undefined
    const message = parseSolanaMessage(messageBytes)
    const review = (fw: string) => predictFirmwareReview(message, (version) => versionCompare(fw, version) >= 0)
    if (review(firmwareVersion) !== 'malformed') return undefined
    const newest = review(NEWEST_MIRRORED_FW)
    return newest === 'malformed' ? undefined : { updateClearSigns: newest === undefined }
  } catch {
    return undefined
  }
}

/**
 * The report level for a Solana signing overlay, from what the device will
 * show. Call it after the gates. P4 when a certified envelope the device
 * verifies is attached, or when the firmware decodes every instruction itself;
 * otherwise host evidence only (P3 with a simulation, else P1) and `fallback`.
 */
export function solanaSigningVerdict(
  info: SigningRequestInfo, simulation: EffectReport, certified: boolean, fallback: ClearSignDescriptorEvidence,
): { requestedLevel: ClearSignProtectionLevel; descriptor: ClearSignDescriptorEvidence } {
  const c = info.solanaCertified
  if (!info.firmwareCannotSign && certified) return {
    requestedLevel: 'P4',
    descriptor: { source: 'certified', authenticated: true, format: 'KKSOLSC1', label: c ? `${c.programName} — ${c.instructionName}` : undefined },
  }
  const native = info.solanaFirmwareNative ??
    !requiresSolanaBlindSigningConsent(info.solanaDecoded, false, info.firmwareVersion)
  if (!info.firmwareCannotSign && !info.requiresAdvancedMode && native) return {
    requestedLevel: 'P4',
    descriptor: { source: 'native', authenticated: true, format: 'FIRMWARE_NATIVE' },
  }
  return { requestedLevel: simulation.status === 'success' ? 'P3' : 'P1', descriptor: fallback }
}
