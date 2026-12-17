import bs58 from 'bs58'
import { checkJupiterZRequest, checkOrderDeadline, readJupiterZOrder, verifySolanaSignature } from '../shared/solana-jupiterz'
import {
  solanaSignerIndex,
  parseSolanaMessage,
  type ParsedSolanaMessage,
  type ParsedSolanaTx,
  SOLANA_V1_PREFIX,
  parseSolanaTx,
  solanaDeviceMessageSizeError,
  solanaMessageSlice,
  SolanaTxParseError,
} from './solana-tx'
import { reviewSolanaRc15 } from './solana-firmware-review'
import { prepareSolanaX402DeviceMetadata } from './solana-x402'
import { findPromotedSolanaArtifact } from './clearsign-artifact-resolver'
import { SOLANA_V1_MIN_FW, supportsCertifiedClearSign, supportsSolanaV1 } from './solana-certified-policy'
import type { AltAccountFetcher } from './solana-alt'
import {
  resolveCanonicalLutAccounts,
  SOL_MAX_HOST_LUT_ACCOUNTS,
  supportsHostLutAccounts,
} from './solana-lut-resolver'

export type SolanaDeviceSigner = (params: any) => Promise<any>
export type SolanaAddressDeriver = (addressNList: number[]) => Promise<string>

/** Validate v1 device constraints before requesting approval or a signer address. */
export function validateSolanaV1SigningRequest(
  fullTx: Buffer, firmwareVersion?: string,
  metadata: { lutProof?: unknown; schema?: unknown; certificate?: unknown; x402?: unknown } = {},
  parsed?: ParsedSolanaTx,
): void {
  if (fullTx[0] !== SOLANA_V1_PREFIX) return
  const bytes = new Uint8Array(fullTx.buffer, fullTx.byteOffset, fullTx.length)
  const sizeError = solanaDeviceMessageSizeError((parsed ?? parseSolanaTx(bytes)).messageEnd)
  if (sizeError) throw new Error(sizeError)
  if (metadata.x402 !== undefined) throw new Error('x402 SVM exact payments require a v0 transaction without lookup tables')
  if (metadata.lutProof !== undefined) throw new Error('Solana v1 has no lookup tables and cannot carry a lookup proof')
  if ((metadata.schema || metadata.certificate) && !supportsSolanaV1(firmwareVersion)) {
    throw new Error(`Reviewing a Solana v1 instruction schema requires KeepKey firmware ${SOLANA_V1_MIN_FW} or newer`)
  }
}

/**
 * Route a serialized Solana transaction through the transaction-specific
 * firmware message and splice the returned signature into the original wire
 * transaction. The device receives the exact serialized message, while
 * metadata and one-shot opaque-signing consent are forwarded unchanged.
 *
 * With `altFetcher` and firmware 7.17.0+, a v0 message's lookup-table
 * accounts are resolved here and sent as `lutAccounts`, so the device can
 * decode the instructions (each resolved key marked as not verified by
 * KeepKey). It stays a blind sign on the device either way.
 */
export async function signSolanaWireTransaction(
  unsignedTx: any,
  signWithDevice: SolanaDeviceSigner,
  deriveSignerAddress: SolanaAddressDeriver,
  logPrefix = 'signTx:solana',
  getFirmwareVersion?: () => string | undefined,
  altFetcher?: AltAccountFetcher,
): Promise<any> {
  const fullTx = Buffer.from(
    typeof unsignedTx.rawTx === 'string'
      ? unsignedTx.rawTx
      : Buffer.from(unsignedTx.rawTx).toString('base64'),
    'base64',
  )

  let parsed
  try {
    parsed = parseSolanaTx(fullTx)
  } catch (err) {
    if (err instanceof SolanaTxParseError) throw new Error(`[${logPrefix}] ${err.message}`)
    throw err
  }

  const messageBytes = solanaMessageSlice(fullTx, parsed)
  if (fullTx[0] !== SOLANA_V1_PREFIX) {
    const sizeError = solanaDeviceMessageSizeError(messageBytes.length)
    if (sizeError) throw new Error(sizeError)
  }
  const firmwareVersion = getFirmwareVersion?.()
  validateSolanaV1SigningRequest(fullTx, firmwareVersion, unsignedTx, parsed)
  const rc15 = supportsSolanaV1(firmwareVersion)
  const message = parseSolanaMessage(messageBytes, rc15)
  if (rc15 && reviewSolanaRc15(message) === 'malformed') throw new Error('KeepKey firmware refuses this Solana transaction')
  // A promoted certified artifact is 7.16 authority material: older firmware
  // skips the fields, and the record would still say "certified".
  const order = readJupiterZOrder(Uint8Array.from(fullTx))
  if (order && (unsignedTx.schema || unsignedTx.certificate || unsignedTx.lutProof || unsignedTx.x402 ||
      unsignedTx.tokenInfo?.length || unsignedTx.tokenRecipientOwners?.length || unsignedTx.swapMetadata || unsignedTx.lutAccounts)) {
    throw new Error('JupiterZ orders require the original message without extra signing metadata')
  }
  if (order) checkOrderDeadline(order)
  const promoted = order || unsignedTx.schema || !supportsCertifiedClearSign(firmwareVersion) ? undefined : findPromotedSolanaArtifact(
    fullTx.toString('base64'), firmwareVersion,
  )
  const effectiveUnsignedTx = promoted ? {
    ...unsignedTx, schema: promoted.schema, certificate: promoted.certificate,
  } : unsignedTx
  if (message.header.numRequiredSignatures !== parsed.sigCount) {
    throw new Error(
      `[${logPrefix}] Signature count mismatch: wrapper declares ${parsed.sigCount}, ` +
      `message requires ${message.header.numRequiredSignatures}`,
    )
  }

  const addressNList = effectiveUnsignedTx.addressNList || effectiveUnsignedTx.address_n
  if (!Array.isArray(addressNList)) {
    throw new Error(`[${logPrefix}] addressNList is required to select the signer slot`)
  }
  const signerAddress = await deriveSignerAddress(addressNList)
  let signerPublicKey: Uint8Array
  try {
    signerPublicKey = bs58.decode(signerAddress)
  } catch {
    throw new Error(`[${logPrefix}] Invalid derived signer address`)
  }
  if (signerPublicKey.length !== 32) {
    throw new Error(
      `[${logPrefix}] Invalid derived signer address length ${signerPublicKey.length} (expected 32)`,
    )
  }

  // Required signers are the first N static message accounts. Find the slot
  // belonging to this address before asking the device to sign; slot zero may
  // already contain a cosigner signature in a multisig transaction.
  const signerIndex = solanaSignerIndex(message, signerAddress)
  if (order) checkJupiterZRequest(Uint8Array.from(fullTx), order, signerAddress, addressNList, false)
  if (signerIndex < 0) {
    throw new Error(
      `[${logPrefix}] Derived wallet account is not a required transaction signer or is ambiguous`,
    )
  }

  const x402Metadata = effectiveUnsignedTx.x402
    ? prepareSolanaX402DeviceMetadata(message, effectiveUnsignedTx.x402, signerPublicKey)
    : undefined
  const deviceParams: any = {
    ...effectiveUnsignedTx,
    ...(x402Metadata || {}),
    rawTx: Buffer.from(messageBytes).toString('base64'),
  }
  // Only Desktop's own resolution reaches the device, never a caller's list.
  delete deviceParams.lutAccounts
  const lutAccounts = await hostLutAccounts(message, deviceParams, altFetcher, firmwareVersion, logPrefix)
  if (lutAccounts) deviceParams.lutAccounts = lutAccounts
  console.debug(
    `[${logPrefix}] routing ${message.version} transaction ` +
    `through SolanaSignTx (${messageBytes.length}B message)`,
  )

  if (order) checkOrderDeadline(order)
  const result = await signWithDevice(deviceParams)
  if (order) checkOrderDeadline(order)
  if (!result?.signature) throw new Error('KeepKey returned no Solana transaction signature')

  const sigBytes: Uint8Array = result.signature instanceof Uint8Array
    ? result.signature
    : Buffer.from(result.signature, 'base64')
  if (sigBytes.length !== 64) {
    throw new Error(`[${logPrefix}] Unexpected signature length ${sigBytes.length}`)
  }

  if (!verifySolanaSignature(sigBytes, messageBytes, signerPublicKey)) {
    throw new Error('Invalid Solana signature for the selected account and original message')
  }

  const rawBytes = Buffer.from(fullTx)
  const slotOffset = parsed.sigStart + signerIndex * 64
  if (rawBytes.length < slotOffset + 64) {
    throw new Error(`[${logPrefix}] Raw tx too short to hold signer slot ${signerIndex}`)
  }
  for (let i = 0; i < 64; i++) rawBytes[slotOffset + i] = sigBytes[i]

  return {
    signature: sigBytes,
    serializedTx: rawBytes.toString('base64'),
    ...(promoted ? { clearSignPromotionBundleHash: promoted.bundleHash } : {}),
  }
}

/**
 * The host-resolved lookup accounts for firmware 7.17.0+, or undefined to
 * send the message as before. Never next to a LUT proof, schema or
 * certificate (the device refuses that mix). A resolution that fails, or
 * that the device would refuse, is dropped: the device then shows the
 * message as it did before 7.17.
 */
async function hostLutAccounts(
  message: ParsedSolanaMessage,
  deviceParams: any,
  altFetcher: AltAccountFetcher | undefined,
  firmwareVersion: string | undefined,
  logPrefix: string,
): Promise<Buffer[] | undefined> {
  if (!altFetcher || message.altEntries.length === 0) return undefined
  if (!supportsHostLutAccounts(firmwareVersion)) return undefined
  if (deviceParams.lutProof || deviceParams.schema || deviceParams.certificate) return undefined
  try {
    const { accounts } = await resolveCanonicalLutAccounts(message, altFetcher, SOL_MAX_HOST_LUT_ACCOUNTS)
    if (reviewSolanaRc15(message, accounts.map(account => Uint8Array.from(account))) === 'malformed') return undefined
    return accounts
  } catch (err: any) {
    console.warn(`[${logPrefix}] lookup accounts not sent to the device: ${err?.message || err}`)
    return undefined
  }
}
