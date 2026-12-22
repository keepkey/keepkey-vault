/**
 * Signed EVM v2 clear-sign schemas, looked up per transaction.
 *
 * A v2 schema describes ONE (chain, contract, selector): the method name and
 * the labelled args, each one 32-byte ABI word. It carries no amounts and no
 * transaction hash, so a single signature covers every future call to that
 * method — the device decodes the values out of the calldata it is about to
 * sign. That is why this can be a static registry at all, unlike the v1
 * per-transaction blobs which must commit to a sighash.
 *
 * Attaching a schema does not weaken anything: firmware still verifies the
 * signature against a trusted ClearSign key, still requires the declared arg
 * widths to account for the calldata exactly, and for a payable call still
 * shows the native amount screen. A wrong or unsigned schema is refused, not
 * silently trusted.
 */
import { DEFAULT_CLEARSIGN_SERVICE_URL } from './solana-certified-registry'
import { deploymentMismatch, verifyPublishedReview } from './clearsign-review'
import { snapshotEvmIdentities } from './clearsign-live-auditor'
import { getEvmSimulationEndpoint } from './evm-simulation-config'
import type { ClearSignDefinitionReview } from '../shared/clearsign-report'
import { certifiedBodyRefused } from '../shared/certified-evm-envelope'
import {
  buildEvmDecoderBody,
  CERTIFIED_METADATA_KEY_ID,
  ERC20_APPROVE,
  evmEntryId,
  findCertifiedEvmSchemaSpec, describeOpolisCall, isOpolisTarget,
  findEvmNameRecord,
  type EvmNameRecord,
  selectingToken,
  findReviewedUniversalRouter,
  certifiedEvmEnvelopeVerifies,
  isCertifiedEvmMetadata,
  reviewedSwapTokens,
  UR_METHOD,
  type EvmSchemaSpec,
  buildEvmSchemaBody,
} from './evm-certified-schema'
import { buildTokenSchema, firmwareTokenSymbol, tokenCallShape } from './evm-token-schema'
import { findPromotedEvmArtifact } from './clearsign-artifact-resolver'
import { runtimeEvmSighash } from './uniswap-runtime-envelope'
import { firmwareClearSigns } from './calldata-decoder'
import { supportsCertifiedClearSign } from './solana-certified-policy'
import { versionCompare } from '../shared/firmware-versions'

export { isCertifiedEvmMetadata }

export interface SignedEvmSchema {
  method: string
  keyId: number
  /** 0x-prefixed hex — the format hdwallet's ethSignTx expects. */
  signedPayload: string
  /** 4 + 32*num_args; firmware requires the calldata to match exactly. */
  expectedCalldataLength?: number
  source?: 'local-test' | 'certified-service' | 'promoted-local'
  /** Present only for a locally reviewed, identity-bound promotion. */
  bundleHash?: string
  /** Verified definition approvals, when the service published this definition. */
  definitionReview?: ClearSignDefinitionReview
}

/**
 * The spender of a standard 68-byte ERC-20 approve whose spender word is a
 * clean address (high 12 bytes zero), else undefined. It is the only argument
 * the schema service ever sees: it picks the Permit2-pinned or generic entry.
 */
export function approveSpender(data: string | undefined): string | undefined {
  const calldata = String(data || '').replace(/^0x/i, '').toLowerCase()
  if (calldata.length !== 136 || `0x${calldata.slice(0, 8)}` !== ERC20_APPROVE) return undefined
  const word = calldata.slice(8, 72)
  return /^0{24}[0-9a-f]{40}$/.test(word) ? `0x${word.slice(24)}` : undefined
}

/** The worker's catalog id for a spec (clearsign-worker evmEntryId). */
export function evmCatalogEntryId(spec: Pick<EvmSchemaSpec, 'chainId' | 'contract' | 'selector' | 'args'>): string {
  return evmEntryId(spec).toLowerCase()
}

/** Fetch a KeepKey-certified v3 envelope from the isolated signer service. */
/** Measures the live deployment for a reviewed contract (injectable for tests). */
export type MeasureDeployment = (chainId: number, contract: string, signal?: AbortSignal) => Promise<unknown>
export const measureLiveDeployment: MeasureDeployment = async (chainId, contract, signal) =>
  (await snapshotEvmIdentities(contract.toLowerCase(), getEvmSimulationEndpoint(chainId), signal)).identities

export async function findCertifiedEvmSchema(
  chainId: number | undefined,
  to: string | undefined,
  data: string | undefined,
  measure: MeasureDeployment = measureLiveDeployment,
  value?: unknown,
): Promise<SignedEvmSchema | undefined> {
  if (isOpolisTarget(chainId, to, data) && !describeOpolisCall(chainId, to, data, value)) return undefined
  try {
    return await fetchCertifiedEvmSchema(chainId, to, data, measure)
  } catch (error: any) {
    if (!(error instanceof ReviewLookupError)) throw error
    // A published review that fails verification is never shown or used; the
    // call keeps the blind path it had before review lookups existed.
    console.warn(`[clearsign] published review rejected: ${error.message}`)
    return undefined
  }
}

class ReviewLookupError extends Error {}

/** When each measure last found a pinned proxy unchanged. A match holds for
 * PINNED_DEPLOYMENT_TTL_MS so a preview and its signature do not re-measure;
 * a change or a failed read is never remembered and is measured again. */
const PINNED_DEPLOYMENT_TTL_MS = 5 * 60_000
const pinnedMatchedAt = new WeakMap<MeasureDeployment, Map<string, number>>()

/** Why the live deployment differs from the pinned one (an upgrade, or it
 * could not be read), or undefined when it is the audited code. */
async function pinnedDeploymentChanged(chainId: number, contract: string,
  pinned: NonNullable<EvmSchemaSpec['deployment']>, measure: MeasureDeployment): Promise<string | undefined> {
  const key = `${chainId}:${contract.toLowerCase()}`
  const matched = pinnedMatchedAt.get(measure) ?? new Map<string, number>()
  pinnedMatchedAt.set(measure, matched)
  if (Date.now() - (matched.get(key) ?? -Infinity) < PINNED_DEPLOYMENT_TTL_MS) return undefined
  let changed: string | undefined
  try {
    changed = deploymentMismatch(pinned, await measure(chainId, contract))
  } catch (error: any) {
    changed = `the deployment could not be measured (${error?.message || 'RPC failed'})`
  }
  if (changed) matched.delete(key)
  else matched.set(key, Date.now())
  return changed
}

async function fetchCertifiedEvmSchema(
  chainId: number | undefined,
  to: string | undefined,
  data: string | undefined,
  measure: MeasureDeployment,
): Promise<SignedEvmSchema | undefined> {
  let spec = findCertifiedEvmSchemaSpec(chainId, to, data)
  const calldata = String(data || '').replace(/^0x/i, '')
  const selector = `0x${calldata.slice(0, 8).toLowerCase()}`
  const length = calldata.length / 2
  const tokenCandidate = /^[0-9a-f]+$/i.test(calldata) && tokenCallShape(Number(chainId), String(to || ''), selector, length)
  // Anything else is a lookup for a published, human-reviewed definition. It
  // is best-effort: a slow or unavailable service must leave the call on its
  // existing blind path, never block signing.
  const reviewLookup = !spec && !tokenCandidate
  const fail = (message: string): never => { throw reviewLookup ? new ReviewLookupError(message) : new Error(message) }
  // No certificate never blocks signing: the call goes to the device without
  // one and the device applies its own policy (AdvancedMode for a call it
  // cannot describe). A certificate that arrives but does not match still fails.
  const unavailable = (reason: string): undefined => {
    if (!reviewLookup) console.warn(`[clearsign] no certified description for ${spec?.method || 'token call'} (${reason}); device policy applies`)
    return undefined
  }
  if (reviewLookup && (!/^[0-9a-f]+$/i.test(calldata) || length < 4 || !/^0x[0-9a-f]{40}$/i.test(String(to || '')))) return undefined
  // A proxy's signed description covers its audited implementation only.
  if (spec?.deployment) {
    const changed = await pinnedDeploymentChanged(spec.chainId, spec.contract, spec.deployment, measure)
    if (changed) return unavailable(changed)
  }
  const base = String(process.env.CLEARSIGN_SERVICE_URL || DEFAULT_CLEARSIGN_SERVICE_URL)
    .trim()
    .replace(/\/+$/, '')

  // Only an approve's spender, or a per-token entry's token, leaves the
  // host (each selects the entry).
  const spender = approveSpender(data)
  const token = spec ? selectingToken(selector, calldata) : undefined
  let response: Response
  try {
    response = await fetch(`${base}/v1/evm/schema`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The service only needs the reviewed call shape. Do not send recipients,
      // order IDs, amounts, or any other calldata arguments off the host.
      body: JSON.stringify({
        chainId,
        contract: to,
        selector,
        calldataLength: length,
        ...(spender ? { spender } : {}),
        ...(token ? { token } : {}),
      }),
      signal: AbortSignal.timeout(reviewLookup ? 3_000 : 10_000),
    })
  } catch (error: any) {
    return unavailable(error?.message || 'connection failed')
  }
  let result: any
  try {
    result = await response.json()
  } catch {
    return unavailable(`HTTP ${response.status} without valid JSON`)
  }
  if (!response.ok) return unavailable(result?.error || result?.code || `HTTP ${response.status}`)

  let review: ClearSignDefinitionReview | undefined
  if (reviewLookup) {
    try {
      const verified = verifyPublishedReview(result?.review,
        { chainId: Number(chainId), contract: String(to), selector, calldataLength: length })
      spec = verified.spec
      review = verified.review
      // The device renders the envelope, not this JSON: the reviewed schema must
      // be byte-identical to the signed body or nothing from the review is shown.
      const envelope = Buffer.from(String(result.signedPayload || '').replace(/^0x/i, ''), 'hex')
      if (!envelope.subarray(140, -65).equals(buildEvmSchemaBody(spec) as Uint8Array)) {
        throw new Error('ClearSign review schema differs from the signed envelope')
      }
      // The audit covers one deployment. An upgrade (new implementation) or a
      // redeploy changes the measured code, and the call goes back to blind
      // signing until it is re-audited. Unmeasurable counts as changed.
      const changed = deploymentMismatch(review.auditedIdentities, await measure(Number(chainId), String(to)))
      if (changed) throw new Error(`review no longer applies: ${changed}; re-audit required`)
    } catch (error: any) {
      throw new ReviewLookupError(error?.message || 'invalid published review')
    }
  } else if (!spec) {
    const token = result?.tokenIdentity
    if (!token || token.chainId !== chainId || String(token.contract).toLowerCase() !== String(to).toLowerCase()
      || token.source !== 'pioneer-discovery' || !/^[0-9a-f]{64}$/.test(token.sourceSha256)) {
      throw new Error('ClearSign service returned an invalid token identity')
    }
    // A symbol the device cannot show (USD+, USDC.e) has no usable description.
    if (!firmwareTokenSymbol(token.symbol)) return unavailable(`token symbol ${JSON.stringify(token.symbol)} is not shown by firmware`)
    spec = buildTokenSchema(Number(chainId), String(to), selector, length, token)
    // Bind displayed symbol/scale to the actual signed schema, never just JSON.
    const envelope = Buffer.from(String(result.signedPayload || '').replace(/^0x/i, ''), 'hex')
    if (!envelope.subarray(140, -65).equals(buildEvmSchemaBody(spec))) {
      throw new Error('ClearSign token identity differs from the signed schema')
    }
  }

  const candidate = {
    signedPayload: result?.signedPayload,
    keyId: result?.keyId,
  }
  if (!isCertifiedEvmMetadata(candidate)) {
    fail('ClearSign verification service returned a non-certified payload')
  }
  const certificateEnvelope = Buffer.from(String(result.signedPayload).replace(/^0x/i, ''), 'hex')
  if (certificateEnvelope.readUInt32BE(3) !== chainId) {
    fail(`ClearSign certificate is not authorized for chain ${chainId}; a chain-scoped root certificate is required`)
  }
  if (
    result?.classification !== 'VERIFIED' ||
    result?.chainId !== spec.chainId ||
    String(result?.contract || '').toLowerCase() !== spec.contract.toLowerCase() ||
    String(result?.selector || '').toLowerCase() !== spec.selector.toLowerCase() ||
    result?.method !== spec.method ||
    result?.expectedCalldataLength !== spec.expectedCalldataLength ||
    result?.keyId !== CERTIFIED_METADATA_KEY_ID ||
    // Older workers omit `entry`; when present it must be the entry we expect
    // (e.g. the Permit2-pinned approve, not the generic one).
    (result?.entry !== undefined && String(result.entry).toLowerCase() !== evmCatalogEntryId(spec))
  ) {
    fail('ClearSign verification service response does not match the requested schema')
  }
  // The device shows the signed body, the card shows this spec: same bytes or nothing.
  if (!certificateEnvelope.subarray(140, -65).equals(buildEvmSchemaBody(spec) as Uint8Array)) {
    fail('ClearSign verification service signed a different schema than the requested one')
  }
  // The device would refuse it: never attached, so the card never shows it as clear-signed.
  if (!certifiedEvmEnvelopeVerifies(result.signedPayload)) {
    console.warn(`[clearsign] certified ${spec.method} for chain ${chainId} ${to} does not verify to the trusted ClearSign root; not attached`)
    return undefined
  }
  return {
    method: spec.method,
    keyId: CERTIFIED_METADATA_KEY_ID,
    signedPayload: result.signedPayload,
    expectedCalldataLength: spec.expectedCalldataLength,
    source: 'certified-service',
    ...(review ? { definitionReview: review } : {}),
  }
}

const serviceBase = () => String(process.env.CLEARSIGN_SERVICE_URL || DEFAULT_CLEARSIGN_SERVICE_URL).trim().replace(/\/+$/, '')

/**
 * Fetch a certified 0x07 Uniswap swap entry for (router, selector) naming
 * exactly `tokens`. Undefined (no request) unless the router and every token
 * are reviewed locally; undefined on 422. Only the router, selector and token
 * addresses leave the host: no amounts, recipients or calldata. The returned
 * body must be byte-identical to the one built here from the same reviewed
 * table, so the service cannot substitute a token identity.
 */
export async function findCertifiedUniswapSwap(
  chainId: number,
  router: string,
  selector: string,
  tokens: string[],
): Promise<Pick<SignedEvmSchema, 'method' | 'keyId' | 'signedPayload'> | undefined> {
  const reviewed = findReviewedUniversalRouter(chainId, router)
  const identities = reviewedSwapTokens(chainId, tokens)
  if (!reviewed || !identities) return undefined
  const expectedBody = buildEvmDecoderBody(chainId, reviewed.address, selector, identities)
  let response: Response
  try {
    response = await fetch(`${serviceBase()}/v1/evm/swap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chainId, contract: reviewed.address, selector, tokens: identities.map((t) => t.address) }),
      signal: AbortSignal.timeout(3_000),
    })
  } catch (error: any) {
    throw new Error(`ClearSign verification service is unavailable: ${error?.message || 'connection failed'}`)
  }
  let result: any
  try {
    result = await response.json()
  } catch {
    throw new Error(`ClearSign verification service returned HTTP ${response.status} without valid JSON`)
  }
  if (!response.ok) {
    if (response.status === 422) return undefined
    throw new Error(`ClearSign verification service returned HTTP ${response.status}: ${result?.error || 'request failed'}`)
  }
  if (!isCertifiedEvmMetadata({ signedPayload: result?.signedPayload, keyId: result?.keyId })) {
    throw new Error('ClearSign verification service returned a non-certified payload')
  }
  // 0x03 | certificate(139) | body | r,s,v(65)
  const payload = Buffer.from(String(result.signedPayload).replace(/^0x/i, ''), 'hex')
  if (
    result?.classification !== 'VERIFIED' ||
    result?.chainId !== chainId ||
    String(result?.entry || '').toLowerCase() !== `eip155:${chainId}:${reviewed.address}:uniswap-ur` ||
    payload.length !== 1 + 139 + expectedBody.length + 65 ||
    !payload.subarray(140, 140 + expectedBody.length).equals(expectedBody)
  ) {
    throw new Error('ClearSign verification service response does not match the requested swap entry')
  }
  if (!certifiedEvmEnvelopeVerifies(result.signedPayload)) {
    console.warn(`[clearsign] certified swap entry for chain ${chainId} ${reviewed.address} does not verify to the trusted ClearSign root; not attached`)
    return undefined
  }
  return {
    method: UR_METHOD,
    keyId: CERTIFIED_METADATA_KEY_ID,
    signedPayload: result.signedPayload,
  }
}

/**
 * The certified 0x06 name record for an address in CERTIFIED_EVM_NAMES, from
 * the ClearSign service. Only that address and chain leave the host.
 * Undefined on any failure: a name is optional and never blocks signing.
 */
export async function findCertifiedEvmName(
  record: EvmNameRecord,
  tag = '[clearsign]',
): Promise<Pick<SignedEvmSchema, 'keyId' | 'signedPayload'> | undefined> {
  try {
    const response = await fetch(`${serviceBase()}/v1/evm/name`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chainId: record.chainId, address: record.address }),
      signal: AbortSignal.timeout(3_000),
    })
    const result: any = await response.json()
    const metadata = { signedPayload: result?.signedPayload, keyId: result?.keyId }
    if (
      !response.ok ||
      result?.classification !== 'VERIFIED' ||
      result?.chainId !== record.chainId ||
      String(result?.address || '').toLowerCase() !== record.address ||
      result?.keyId !== CERTIFIED_METADATA_KEY_ID ||
      !isCertifiedEvmMetadata(metadata) ||
      !certifiedEvmEnvelopeVerifies(metadata.signedPayload)
    ) {
      console.warn(`${tag} no certified name for ${record.address} on chain ${record.chainId}: ${result?.error || response.status}`)
      return undefined
    }
    return metadata
  } catch (error: any) {
    console.warn(`${tag} ClearSign name lookup failed: ${error?.message || error}`)
    return undefined
  }
}

/** The first firmware that shows a certified 0x06 name beside the spender of
 *  an approve it decodes natively (keepkey-firmware #1020). 7.16 ignores a
 *  name record in SignTx. */
export const APPROVE_SPENDER_NAME_MIN_FW = '7.17.0'

/**
 * The spender's certified name record for an ERC-20 approve the firmware
 * shows natively (token in its own table, no value), on 7.17.0 or later.
 * The native screens already show the token and amount, so the name replaces
 * the generic token schema in the one metadata slot, as a contact label does
 * for a native send. Any other call, or no name, returns undefined.
 */
export async function findNativeApproveSpenderName(
  chainId: number | undefined,
  to: string | undefined,
  data: string | undefined,
  firmwareVersion: string | undefined,
  value?: unknown,
): Promise<SignedEvmSchema | undefined> {
  if (!firmwareVersion || versionCompare(firmwareVersion, APPROVE_SPENDER_NAME_MIN_FW) < 0) return undefined
  if (!supportsCertifiedClearSign(firmwareVersion)) return undefined
  const spender = approveSpender(data)
  if (!spender || !firmwareClearSigns(to, data, chainId, firmwareVersion, value)) return undefined
  const record = findEvmNameRecord(chainId, spender)
  const name = record && await findCertifiedEvmName(record, '[approve]')
  if (!record || !name) return undefined
  return { method: `approve (spender: ${record.name})`, ...name, source: 'certified-service' }
}

export async function resolveEvmSchema(
  chainId: number | undefined,
  to: string | undefined,
  data: string | undefined,
  certifiedMetadataSupported = true,
  /** The device's firmware: an entry whose certified body it refuses (0x04
   *  before 7.17.0; unknown firmware counts as refusing) is never returned. */
  firmwareVersion?: string,
  /** The transaction's value: an approve that carries one is not native. */
  value?: unknown,
): Promise<SignedEvmSchema | undefined> {
  // Older firmware may not handle EthereumTxMetadata at all. The caller's
  // ordinary Advanced Mode policy gate still applies.
  if (!certifiedMetadataSupported) return undefined
  const shown = (entry: SignedEvmSchema | undefined) =>
    entry && !certifiedBodyRefused(entry.signedPayload, firmwareVersion) ? entry : undefined
  if (isOpolisTarget(chainId, to, data) && !describeOpolisCall(chainId, to, data, value)) return undefined
  const promoted = findPromotedEvmArtifact(chainId, to, data)
  if (promoted) return shown({ ...promoted, keyId: CERTIFIED_METADATA_KEY_ID, source: 'promoted-local' })
  const named = await findNativeApproveSpenderName(chainId, to, data, firmwareVersion, value)
  if (named) return named
  if (isOpolisTarget(chainId, to, data) && firmwareClearSigns(to, data, chainId, firmwareVersion, value)) return undefined
  return shown(await findCertifiedEvmSchema(chainId, to, data, undefined, value))
}

/** Resolve a reviewed description bound to this complete transaction. Used
 * for dynamic router programs whose safety-defining fields exceed the device's
 * initial calldata chunk. */
export async function resolveCertifiedEvmTransaction(tx: any): Promise<SignedEvmSchema | undefined> {
  if (Number(tx?.chainId) !== 42161
    || String(tx?.to || '').toLowerCase() !== '0x2d01411773c8c24805306e89a41f7855c3c4fe65'
    || !String(tx?.data || '').toLowerCase().startsWith('0x3593564c')) return undefined
  const base = String(process.env.CLEARSIGN_SERVICE_URL || DEFAULT_CLEARSIGN_SERVICE_URL).trim().replace(/\/+$/, '')
  const response = await fetch(`${base}/v1/evm/transaction`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(tx), signal: AbortSignal.timeout(10_000),
  })
  const result: any = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`ClearSign transaction description unavailable: ${result?.error || `HTTP ${response.status}`}`)
  if (!isCertifiedEvmMetadata({ signedPayload: result?.signedPayload, keyId: result?.keyId })
    || result?.classification !== 'VERIFIED' || result?.chainId !== 42161
    || String(result?.contract).toLowerCase() !== String(tx.to).toLowerCase()
    || String(result?.selector).toLowerCase() !== '0x3593564c'
    || String(result?.txHash).toLowerCase() !== `0x${runtimeEvmSighash(tx).toString('hex')}`) {
    throw new Error('ClearSign transaction response does not match the transaction being approved')
  }
  return { method: String(result.method), keyId: CERTIFIED_METADATA_KEY_ID,
    signedPayload: String(result.signedPayload), source: 'certified-service' }
}
