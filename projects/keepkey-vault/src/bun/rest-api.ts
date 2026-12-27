import {hasMultisigSigningData,btcMultisigEnabled,BTC_MULTISIG_DISABLED,deviceScriptType} from './btc-psbt/multisig-feature'
import { signUtxoTx, validateZcashTransparentPlan } from './txbuilder/zcash-transparent'
import type { EngineController } from './engine-controller'
import { takeDeviceRefusal } from './device-refusal'
import { withPermit2SpenderName } from './permit2-spender-name'
import type { AuthStore } from './auth'
import { deviceAddress, publicKeyScriptType } from './wallet-result'
import { HttpError, OAUTH_CLIENT_PREFIX } from './auth'
import { WIPE_BUSY_MESSAGE, WIPE_REPLUG_PENDING_MESSAGE, WIPE_AFTER_REPLUG_MESSAGE } from './device-wipe'
import { DEVICE_LOCKED_MESSAGE, restRequest } from './device-gate'
import { WalletCacheSession, WalletSessionChangedError, WalletSessionMap } from './wallet-session-cache'
import type { SigningRequestInfo, ApiLogEntry, MoneroSendReview, MoneroStatus } from '../shared/types'
import { MoneroError } from './monero-wire'
import { MoneroWalletPolicyError } from '../shared/monero-wallet-policy'
import { formatXmrAtomic } from '../shared/monero-address'
import { applyTronSigningPreview } from './tron-preview'
import { applyTonSigningPreview, checkTonTransfer, tonRawTxBytes } from './ton-preview'
import { deviceErrorMessage } from '../shared/device-error'
import { DEFAULT_PIONEER_API_BASE } from '../shared/pioneer-server'
import { bnFormat } from '../shared/hive-device-screens'
import type { ClearSignEvent } from '../shared/types'
import { createHash } from 'crypto'
import { networkInterfaces } from 'os'
import { decodeEIP712 } from './eip712-decoder'
import { addSeaportCreatorFee } from './seaport-creator-fee'
import { addSeaportItemContracts } from './seaport-item-contracts'
import { attachErc7730TypedDefinition, normalizeEvmChainId, recognizedTypedDataSpender, applyTypedDataSigningGate } from './evm-signing-preview'
import { buildEvmReportForTx, buildTypedDataReport, evmSigningVerdict, prepareEvmTxSigningInfo, withoutCertifiedDescription, withoutErc7730Description, withoutErc7730TypedDescription } from './evm-presign-report'
import { describeErc7730Call } from './erc7730-describe'
import { signWithErc7730Fallback } from './erc7730-resolver'
import { signTypedDataWithFeatures } from './typed-data-sign'
import { CHAINS, isChainSupported, hiveRolePath, evmChainLabel } from '../shared/chains'
import { getEvmSimulationEndpoint } from './evm-simulation-config'
import { prepareRestEvmTransaction, restEvmHardwareMessage } from './rest-evm-transaction'
import { addContractFacts, addTokenDecimals } from './contract-facts'
import { versionCompare, HIVE_OPERATIONS_MIN_FIRMWARE, firmwareSupportsHiveOperations } from '../shared/firmware-versions'
import { THORCHAIN_BANK_TOKEN_MIN_FW } from '../shared/swap-support-matrix'
import { HIVE_POSTING_AUTHORITY, isBitcoinOnlyVariant, DEFAULT_AUTO_LOCK_MS, RECOVERY_AUTO_LOCK_MS } from '../shared/flags'
import {
  initializeOrchardFromDevice, exportOrchardFvk, scanOrchardNotes, getShieldedBalance,
  buildShieldedTx, finalizeShieldedTx, broadcastShieldedTx,
  ensureFvkLoaded, displayOrchardAddressOnDevice, sendShielded,
} from './txbuilder/zcash-shielded'
import { isSidecarReady, getCachedFvk } from './zcash-sidecar'
import { swaggerJson } from './api-docs-spec'
import * as S from './schemas'
import { parseRequest, validateResponse, validationErrorMessage } from './validate'
import { assertXrpMemoSupported } from './xrp-memo'
import { SIGNING_ROUTES, SOLANA_SWAP_TWO_STEP_ROUTE, requiredSigningFields } from './signing-routes'
import {
  bitcoinOnlyActivityList,
  bitcoinOnlyBalanceList,
  bitcoinOnlyChainList,
  bitcoinOnlyCoinList,
  bitcoinOnlyPublicKeyPathAllowed,
  bitcoinOnlyRejection,
} from './bitcoin-only-boundary'
import { handleV2DataRoute } from './rest-pioneer'
import { toTxBuildResponse, validateTxBuildRequest } from './rest-tx-build'
import { createSignedTxRegistry } from './signed-tx-registry'
import { handleSwapRoute } from './rest-swap'
import { handleSweepRoute } from './rest-sweep'
import { isOfflineNetworkRoute } from './offline-policy'
import { handleLedgerRoute } from './rest-ledger'
import { listDashboards, savedDeviceLabel, listDashboardTiles, getSetting, findApiLogs, getApiLogById, getRecentActivityFromLog, getSwapHistory, getSwapHistoryByTxid, getSwapHistoryStats, getCachedBalances, getCachedPubkeys, getAllTokenVisibility, getTokensByVisibility, setTokenVisibility, removeTokenVisibility, insertClearSignEvent, insertClearSignObservation, finalizeClearSignObservation, authenticateClearSignObservation, refuseClearSignObservationDefinition, getClearSignCoverageSummary, getLegacyClearSignRows, getClearSignAuditJobs, getClearSignAuditJob, getClearSignAuditEvidence, enqueueClearSignAuditDemand, saveClearSignPromotionBundle, addClearSignPromotionReview, getClearSignPromotion, revokeClearSignPromotion, saveVerifiedClearSignArtifact, getVerifiedClearSignArtifacts, revokeVerifiedClearSignArtifact } from './db'
import { dashboardsSnapshot } from './dashboard-snapshot'
import { detectSpamToken } from '../shared/spamFilter'
import { rebuildActivityHistory, type ActivityHistoryRebuildOptions, type BtcFlowContinuationJob } from './activity-history'
import { addedAccounts } from './chain-accounts'
import type { SwapTrackingStatus } from '../shared/types'
import { checkJupiterZRequest, readJupiterZOrder, type JupiterZOrder } from '../shared/solana-jupiterz'
import { awaitSolanaApproval, jupiterZBuildMatched, requireLiveOrder, simulateOrder } from './solana-rfq'
import { isSolanaWireSigner, parseSolanaTx, SolanaTxParseError } from './solana-tx'
import { signSolanaWireTransaction, validateSolanaV1SigningRequest } from './solana-signing'
import { buildSolanaDecodedInfo } from './solana-clearsign'
import { buildSolanaMessageDecodedInfo, solanaSignerChangedError } from './solana-message-preview'
import { ethMessagePreview } from './eth-message-preview'
import bs58 from 'bs58'
import { assessSigningRisk } from '../shared/clearsign-risk'
import { certifiedSolanaLutMax, supportsGuardedSolanaSchema } from './solana-certified-policy'
import { applyRestSolanaSigningGates, buildRestSolanaSignRequest, type CertifiedSolanaProof } from './solana-certified-registry'
import { requiresSolanaBlindSigningConsent, solanaFirmwareRequiresAdvancedMode, solanaFirmwareCannotSign } from './solana-consent'
import { certifiedTokenIdentities, describeCertifiedSolanaTransaction } from './solana-certified-describe'
import { simulateSolanaHoldings } from './solana-outflow'
import { SolanaTransferReviews, solanaRestSupport, checkContext as checkSolanaContext } from './solana-rest-two-step'
import { applySolanaSigningGates, solanaSigningVerdict } from './solana-consent'
import { createRpcAltFetcher, DEFAULT_SOLANA_RPC_ENDPOINT } from './solana-alt'
import { utxoDiscoveryKey } from './btc-backend/types'
import {
  buildTonTransfer,
  assembleTonSignedBoc,
  computeTonBodyHash,
  getTonSeqno,
  getTonWalletState,
  broadcastTonBoc,
  type TonBuildResult,
} from './txbuilder/ton'
import { usb } from 'usb'
import { handleMcpRequest } from './mcp'
import { onBexOpen, onBexClose, onBexMessage } from './bex-bridge'
import { simulateEvmEffects } from './evm-effects'
import { simulateSolanaEffects } from './solana-effects'
import { buildClearSignReport, solanaDecodedReportFindings } from '../shared/clearsign-report'
import { uniswapReportFindingsWithState } from './uniswap-report'
import { classifyEffectExposure, observeEvmCall, observeEvmTypedData, observeMalformedSolanaTransaction, observeRestSolanaSigningPreview, observeSigningInfo, observeSolanaTransaction } from './clearsign-observation'
import { auditUnknownClearSignShape } from './clearsign-live-auditor'
import { clearSignIdentityHash, evaluateClearSignPromotion } from './clearsign-promotion'
import { compilePromotedClearSignArtifact } from './clearsign-artifact-compiler'
import { createClearSignFixturePlan } from './clearsign-fixture-plan'
import { replayLegacyClearSignRows } from './clearsign-legacy-replay'
import { importPromotedClearSignArtifact } from './clearsign-artifact-import'
import { resolvePromotedSolanaArtifact } from './clearsign-artifact-resolver'
import { deviceFingerprint, trustRuntimeSigner, type RuntimeEvmSigner } from './evm-runtime-metadata'
import { nameProviderOnCard, resolveProviderTxMetadata } from './clearsign-providers'
import { supportsCertifiedClearSign, supportsSolanaV1 } from './solana-certified-policy'
import { measureLiveDeployment, resolveEvmSchema } from './evm-schema-registry'
import { findContractRating } from './clearsign-review'
import { formatFeatures } from './features-format'
import { recordSignedEvmTx, signedTxActivityTxid } from './signed-tx-review'
import { createOAuth, mcpResource, mcpWwwAuthenticate } from './oauth'

export interface EmuSigningDetails {
  operation: string
  /** Human label override for the operation header (e.g. "Token Approval"). */
  opLabel?: string
  chain?: string
  to?: string
  /** Label for the `to` row — "To" (default), "Spender", "Contract", "Validator". */
  toLabel?: string
  value?: string
  fee?: string
  memo?: string
}

export interface SigningApprovalDecision {
  approved: boolean
  timedOut?: boolean
  /** Explicit Vault UI consent for this request only. */
  allowBlindSigning?: boolean
}

/** Activity fields for a REST response's audit row. `meta` is merged into the
*  stored response body — getRecentActivityFromLog reads chainId/chainSymbol/
*  value/to from there. */
export type RestActivityTag = { txid?: string; chain?: string; activityType?: string; meta?: Record<string, unknown> }

export interface RestApiCallbacks {
  getSyncDiagnostics?: () => unknown
  onApiLog: (entry: ApiLogEntry) => void
  /** Activity rows changed outside onApiLog (e.g. a REST history rebuild). */
  onActivityChanged?: () => void
  /** Load the same Bitcoin account inventory used for a desktop history scan. */
  prepareBitcoinHistory?: (walletId: string, isCurrent: () => boolean, dryRun: boolean) => Promise<{
    accountIndices?: number[]
    btcWalletXpubs: () => Array<{ pubkey: string; path?: string }> | null
    btcContinue?: (job: BtcFlowContinuationJob) => void
  }>
  /** Current wallet-session stamp. Captured at request start and carried on the
  *  log entry, so a request that outlives its session (unplug, passphrase
  *  switch) is never attributed to the next wallet. */
  getSessionEpoch?: () => number
  /** networkId → chain over the FULL list (built-in + user-added chains). */
  resolveChain?: (networkId: string) => import('../shared/chains').ChainDef | undefined
  onSigningRequest: (info: SigningRequestInfo, signal?: AbortSignal) => Promise<SigningApprovalDecision>
  onSigningDismissed?: (id: string) => void
  /** Replace the approved card on screen (same id) once the device signs
   *  something other than what it described: keeps the confirm-on-device phase. */
  onSigningUpdated?: (info: SigningRequestInfo) => void
  /** `oauth` = an MCP OAuth sign-in from a local app (oauth.ts). `requestId` goes back to
   *  approvePairing/rejectPairing so a click acts only on what it showed. */
  onPairRequest: (info: import('../shared/types').PairingRequestInfo) => void
  /** A device policy is being applied (POST /system/apply-policies). */
  onPolicyApplied?: (policy: { policyName?: unknown; enabled?: unknown }) => void
  onPairDismissed?: () => void
  getVersion: () => string
  /** Wrap a signing/display op for the emulator (pre-writes confirmations, interactive approve) */
  emuSigningOp?: (fn: () => Promise<any>, details: EmuSigningDetails) => Promise<any>
  /** Read the latest SwapDialog UI state mirror (set by /api/v2/swap/state) */
  getSwapUiState?: () => { state: import('../shared/types').SwapUiState; updatedAt: number }
  /** Firmware-filtered swap asset list — mirrors the RPC getSwapAssets so REST
   *  clients never see assets the connected device's firmware can't sign. */
  getDeviceSwapAssets?: () => Promise<import('../shared/types').SwapAsset[]>
  resolveSwapAsset?: (key: string) => Promise<import('../shared/types').SwapAsset | null>
  /** Push a swap-cmd to the WebView (used by /api/v2/swap/{open,set,requote,advance,close}) */
  sendSwapCmd?: (cmd: import('../shared/types').SwapUiCommand) => void
  /** Headless swap quote (BEX swap epic) — same engine as the dialog, no GUI.
   *  Wraps getSwapQuote + reserve/net-amount re-quote. Used by POST /api/v2/swap/quote. */
  getSwapQuoteHeadless?: (params: import('../shared/types').SwapQuoteParams) => Promise<import('../shared/types').SwapQuote>
  /** After local approval of the quote, sign on the device, broadcast and track.
   *  Used by POST /api/v2/swap/execute. */
  executeSwapHeadless?: (params: import('../shared/types').ExecuteSwapParams) => Promise<import('../shared/types').SwapResult>
  /** Separate approved entry point. The session check is created locally before the overlay opens. */
  executeSolanaSwapHeadless?: (params: import('../shared/types').ExecuteSwapParams, checkSession: () => void) => Promise<import('../shared/types').SwapResult>
  /** Demand-only provider status refresh for a previously scoped swap. */
  refreshSwapStatus?: (txid: string, scope: { deviceId: string; walletId: string }, rescan: boolean) => Promise<import('../shared/types').PendingSwap | null>
  /** Build a native send for POST /api/v2/tx/build with the same body the RPC
   *  buildTx runs (buildTxForCurrentWallet). Desktop derives the sender. */
  buildTxHeadless?: (request: import('./rest-tx-build').TxBuildHeadlessRequest) => Promise<import('../shared/types').BuildTxResult>
  /** Validate saved quote terms before opening the REST approval card. The
   * executor revalidates after human approval and before each signature. */
  validateSwapExecutionHeadless?: (params: import('../shared/types').ExecuteSwapParams) => import('../shared/types').ExecuteSwapParams
  /** Fail-closed pre-send preflight for the headless Zcash send/shield/deshield
   *  paths. Mirrors the RPC flow: prove the cached Orchard FVK belongs to the
   *  CONNECTED device (purges stale sidecar state + re-derives on mismatch) and
   *  refresh the note set to chain tip. Throws to abort BEFORE signing, so a
   *  stale-DB / device-swap can never build from old notes and fail late. */
  zcashPreSendGate?: (account: number) => Promise<void>
  /** Fail-closed Zcash wallet identity check for read-only balance paths.
   *  Proves the cached Orchard FVK belongs to the connected device before
   *  exposing any shielded balance from the local sidecar database. */
  zcashVerifyWallet?: (account: number) => Promise<void>
  /** Schedule delayed post-tx Orchard rescans (shield/deshield/z2z) so the
   *  local note DB reconciles with the chain without user action. */
  zcashSchedulePostTxRescans?: () => void
  /** Desktop's own Monero wallet (the monero* RPCs). Absent, or `unavailable()`
   *  naming a reason (build flag, Settings, offline, firmware that cannot sign
   *  XMR), and every /monero/ route answers 501 before any wallet, approval or
   *  sidecar call: XMR is sign or nothing. */
  monero?: {
    unavailable: () => string | undefined
    getStatus: () => Promise<MoneroStatus>
    getAddress: (params: { showDisplay: boolean; minor: number }) => Promise<{ address: string; minor: number }>
    prepareSend: (params: { address: string; amountAtomic?: string; max?: boolean }) => Promise<MoneroSendReview>
    send: (params: { prepareId: string }) => Promise<{ txid: string }>
  }
  /** Returns initialized Pioneer client (for debug endpoints) */
  getPioneer?: () => Promise<any>
  /** Returns the active Pioneer API base URL */
  getPioneerApiBase?: () => string
}

/** A Host header naming this machine's loopback, with an optional port (the API listens on loopback only). */
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i

/** Routes any web page may call: reachability probes and the pairing entry (the user approves each pairing). */
const OPEN_CORS_PATHS = new Set(['/api/health', '/api/v1/health', '/api/v1/health/fast', '/info/ping', '/system/info/ping', '/auth/pair'])
const EXTENSION_ORIGIN = /^(?:chrome-extension|moz-extension|safari-web-extension):\/\/[^/]+$/i

/** CORS is granted only to browser extensions, to origins that paired, and on the open routes above.
 * A page with no grant can still send a request but cannot read the answer (or clear the PNA preflight). */
function buildCorsHeaders(req: Request | undefined, isPairedOrigin: (origin: string) => boolean): Record<string, string> {
  const origin = req?.headers.get('origin')
  const headers: Record<string, string> = { 'Vary': 'Origin' }
  if (!origin || !req) return headers
  const path = new URL(req.url).pathname
  if (!EXTENSION_ORIGIN.test(origin) && !OPEN_CORS_PATHS.has(path) && !isPairedOrigin(origin)) return headers
  // Bearer-token auth (no cookies), so credentials are never allowed.
  // Private-Network-Access headers required for https → localhost (WKWebView, Chrome 104+).
  return {
    ...headers,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Access-Control-Request-Private-Network, X-KeepKey-Device-Access',
    'Access-Control-Allow-Private-Network': 'true',
  }
}

/** Metadata and scoped cache hits never unlock. A device cache miss or deliberate
 * operation acquires the request's serialized lease before asking for its PIN. */
async function requireWallet(engine: EngineController, { whileLocked = false } = {}) {
  const wallet = engine.wallet
  if (!wallet) throw new HttpError(503, 'No device connected')
  const checkWipe = () => {
    if (engine.wipeInProgress) throw new HttpError(409, WIPE_BUSY_MESSAGE)
    if (engine.wipeOnReconnect) throw new HttpError(409, WIPE_REPLUG_PENDING_MESSAGE)
  }
  checkWipe()
  const rest = restRequest.getStore()
  if (rest) rest.whileLocked = whileLocked
  if (!whileLocked) {
    if (rest?.cachedOnly) throw new HttpError(423, 'Device access is required; unlock KeepKey to load this account', { code: 'DEVICE_ACCESS_REQUIRED' })
    await rest?.acquireDevice?.()
    checkWipe()
    if (engine.wallet !== wallet) throw new WalletSessionChangedError()
    if (engine.isLocked) throw new HttpError(423, DEVICE_LOCKED_MESSAGE)
  }
  return wallet
}

const KEEPKEY_VENDOR_ID = 0x2B24

function usbIdHex(value: number | null | undefined): string | null {
  if (typeof value !== 'number') return null
  return `0x${value.toString(16).padStart(4, '0')}`
}

function listUsbDevicesForAdmin() {
  return usb.getDeviceList().map((device: any) => {
    const descriptor = device.deviceDescriptor || {}
    const vendorId = typeof descriptor.idVendor === 'number' ? descriptor.idVendor : null
    const productId = typeof descriptor.idProduct === 'number' ? descriptor.idProduct : null
    return {
      busNumber: typeof device.busNumber === 'number' ? device.busNumber : null,
      deviceAddress: typeof device.deviceAddress === 'number' ? device.deviceAddress : null,
      portNumbers: Array.isArray(device.portNumbers) ? device.portNumbers : [],
      vendorId,
      vendorIdHex: usbIdHex(vendorId),
      productId,
      productIdHex: usbIdHex(productId),
      deviceClass: typeof descriptor.bDeviceClass === 'number' ? descriptor.bDeviceClass : null,
      deviceSubClass: typeof descriptor.bDeviceSubClass === 'number' ? descriptor.bDeviceSubClass : null,
      deviceProtocol: typeof descriptor.bDeviceProtocol === 'number' ? descriptor.bDeviceProtocol : null,
      usbVersion: typeof descriptor.bcdUSB === 'number' ? usbIdHex(descriptor.bcdUSB) : null,
      deviceVersion: typeof descriptor.bcdDevice === 'number' ? usbIdHex(descriptor.bcdDevice) : null,
      manufacturerIndex: typeof descriptor.iManufacturer === 'number' ? descriptor.iManufacturer : null,
      productIndex: typeof descriptor.iProduct === 'number' ? descriptor.iProduct : null,
      serialNumberIndex: typeof descriptor.iSerialNumber === 'number' ? descriptor.iSerialNumber : null,
      isKeepKey: vendorId === KEEPKEY_VENDOR_ID,
    }
  })
}

/**
 * Parse a hex string into a Buffer with explicit validation.
 *
 * `Buffer.from(str, 'hex')` silently truncates on the first non-hex char
 * or odd length, which surfaces downstream as "wrong-length signature"
 * errors that don't point at the actual bug. This helper rejects bad
 * input up front with a clear 400.
 */
function parseHex(input: string, label: string, expectedBytes?: number): Buffer {
  const stripped = input.replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]*$/.test(stripped)) {
    throw new HttpError(400, `${label}: invalid hex (non-hex characters)`)
  }
  if (stripped.length % 2 !== 0) {
    throw new HttpError(400, `${label}: invalid hex (odd-length string, must be even)`)
  }
  if (expectedBytes !== undefined && stripped.length !== expectedBytes * 2) {
    throw new HttpError(400, `${label}: expected ${expectedBytes} bytes, got ${stripped.length / 2}`)
  }
  return Buffer.from(stripped, 'hex')
}

/** Decode a `message` body field per `is_text` (default UTF-8, false = hex bytes). */
function decodeMessageBody(message: string, isText: boolean | undefined, label: string): Buffer {
  return isText === false ? parseHex(message, `${label}.message (is_text=false)`) : Buffer.from(message, 'utf8')
}

type SignatureBytes = Uint8Array | string
type SignedMessage = { publicKey: SignatureBytes; signature: SignatureBytes }
type SignedAddress = { address: string; signature: SignatureBytes }

/** Single-shot Uint8Array → hex serializer used by every signing handler. */
function toHex(value: Uint8Array | string): string {
  return value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value
}

/** SLIP44 coin type → KeepKey firmware coin name (must match firmware coin table) */
const SLIP44_TO_COIN: Record<number, string> = {
  0: 'Bitcoin', 2: 'Litecoin', 3: 'Dogecoin', 5: 'Dash',
  20: 'DigiByte', 60: 'Ethereum', 118: 'Cosmos', 144: 'Ripple',
  145: 'BitcoinCash', 195: 'Tron', 501: 'Solana', 607: 'Ton', 931: 'Rune',
}

/** Ticker/symbol → firmware coin name. Callers may send 'BTC' but firmware needs 'Bitcoin'. */
const TICKER_TO_COIN: Record<string, string> = {
  BTC: 'Bitcoin', LTC: 'Litecoin', DOGE: 'Dogecoin', DASH: 'Dash',
  DGB: 'DigiByte', ETH: 'Ethereum', ATOM: 'Cosmos', XRP: 'Ripple',
  BCH: 'BitcoinCash', TRX: 'Tron', SOL: 'Solana', TON: 'Ton', RUNE: 'Rune',
}

const DEFAULT_SOLANA_ADDRESS_N = [0x8000002C, 0x800001F5, 0x80000000, 0x80000000]

function pickAddressNList(body: any, fallback: number[]): number[] {
  return Array.isArray(body?.addressNList)
    ? body.addressNList
    : Array.isArray(body?.address_n)
      ? body.address_n
      : fallback
}

function formatAddressNPath(addressNList: number[]): string {
  return 'm/' + addressNList.map((n) => {
    const hardened = n >= 0x80000000
    return `${hardened ? n - 0x80000000 : n}${hardened ? "'" : ''}`
  }).join('/')
}

/**
 * True when a decoded string is human-readable enough to show as the message
 * in the approval overlay. Empty strings and ones dominated by control
 * characters (NUL, etc.) return false so the UI falls back to the raw-hex view
 * + "not readable" warning instead of rendering a blank/ambiguous message.
 * Common whitespace (\n, \r, \t) is allowed.
 */
function isMostlyPrintable(text: string): boolean {
  if (!text) return false
  let printable = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if (code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20) printable++
  }
  return printable / [...text].length >= 0.8
}

// ── Features cache (10s TTL, matches keepkey-desktop) ──────────────────
let featuresCache: { timestamp: number; data: any } | null = null
let featuresInflight: Promise<any> | null = null
const FEATURES_TTL_MS = 10_000
// The device queue can be parked on a PIN or button prompt for minutes. Past
// this, callers get the engine's last-known features instead of hanging.
const FEATURES_BUSY_MS = 3_000

async function getCachedFeatures(wallet: any, snapshot?: any): Promise<any> {
  if (featuresCache && (Date.now() - featuresCache.timestamp) < FEATURES_TTL_MS) {
    return featuresCache.data
  }
  // Single-flight: concurrent callers share one device read instead of each
  // queueing another behind whatever holds the device (a retry storm otherwise).
  if (!featuresInflight) {
    const sessionKey = walletCacheSession.key('features', null)
    featuresInflight = wallet.getFeatures()
      .then((features: any) => {
        walletCacheSession.assertCurrent(sessionKey)
        // Stamp on completion: a slow read stamped at start arrived already expired.
        featuresCache = { timestamp: Date.now(), data: features }
        return features
      })
      .finally(() => { featuresInflight = null })
  }
  if (!snapshot) return featuresInflight
  return Promise.race([featuresInflight, new Promise(r => setTimeout(() => r(snapshot), FEATURES_BUSY_MS))])
}

/** Clear features cache (call on device disconnect) */
export function clearFeaturesCache() {
  featuresCache = null
}

// ── Public key cache (capped) ─────────────────────────────────────────
const walletCacheSession = new WalletCacheSession()
const pubkeyCache = new WalletSessionMap<any>(walletCacheSession)

// ── Address cache (capped) ────────────────────────────────────────────
const addressCache = new WalletSessionMap<string>(walletCacheSession)

/** Derivations are scoped to the active wallet session, including seed changes. */
function scopedKey(engine: EngineController, prefix: string, body: unknown, wallet: unknown): string {
  // Request parsing can yield while the engine replaces the wallet handle.
  if (wallet !== engine.wallet) throw new WalletSessionChangedError()
  return walletCacheSession.key(prefix, body)
}

/** Invalidate both related caches and reject their in-flight derivations. */
export function clearPubkeyCache() {
  walletCacheSession.invalidate()
}

export function clearAddressCache() {
  walletCacheSession.invalidate()
}

// ── UI lifecycle signal ────────────────────────────────────────────────
// The WebView signals `setUiActive(true)` on mount and `setUiActive(false)`
// on unload. We use the active→inactive transition to flush caches so a
// later re-open cannot serve entries the user might assume were re-derived.
// Note: access control for these endpoints is handled by `auth.requireAuth`
// (paired-app API key) plus per-device cache scoping via `scopedKey`; we do
// NOT gate on UI visibility, because paired apps (e.g. the browser extension)
// must be able to refresh pubkeys after a device reconnect even when the
// Vault window is closed.
let uiActive = false

/** Called from RPC handler when the WebView signals its state. */
export function setUiActive(active: boolean, _viewDeviceId: string | null = null) {
  const wasActive = uiActive
  uiActive = active
  if (!active && wasActive) {
    // UI just closed — flush caches so next session can't serve stale pubkeys.
    clearPubkeyCache()
    clearAddressCache()
    clearFeaturesCache()
  }
}

/** Called from RPC handler on periodic heartbeat from the WebView.
 *  Retained as a no-op so the RPC contract with the frontend stays stable;
 *  cache lifecycle is driven entirely by `setUiActive` transitions now. */
export function uiHeartbeat(_viewDeviceId: string | null = null) {
  // intentionally empty
}

// ── Cosmos-family amino signing helper ─────────────────────────────────
// Older @keepkey/keepkey-sdk releases call these legacy Desktop paths.
const AMINO_DEPOSIT_ALIASES = new Map([
  ['/thorchain/sign-amino-desposit', '/thorchain/sign-amino-deposit'],
  ['/mayachain/sign-amino-desposit', '/mayachain/sign-amino-deposit'],
])

async function cosmosAminoSign(
  wallet: any,
  auth: AuthStore,
  body: any,
  walletMethod: string,
  defaultDenom: string,
  defaultFeeAmount: string,
  defaultGas: string,
  wrapper?: (fn: () => Promise<any>) => Promise<any>,
): Promise<any> {
  const { signDoc, signerAddress } = body

  // Default fee if not provided
  if (!signDoc.fee || !signDoc.fee.amount || signDoc.fee.amount.length === 0) {
    signDoc.fee = {
      amount: [{ denom: defaultDenom, amount: defaultFeeAmount }],
      gas: defaultGas,
    }
  }

  const msgs = signDoc.msgs || signDoc.msg || []
  if (!Array.isArray(msgs) || msgs.length === 0) throw new HttpError(400, 'signDoc must contain at least one message (msgs or msg)')

  const tx = {
    account_number: String(signDoc.account_number),
    chain_id: signDoc.chain_id,
    fee: signDoc.fee,
    memo: signDoc.memo || '',
    msg: msgs,
    signatures: [],
    sequence: signDoc.sequence,
  }

  const addressNList = await findCosmosAddressNList(wallet, auth, walletMethod.replace(/SignTx$/, '') as CosmosAminoChain, signerAddress)

  const input = {
    tx,
    addressNList,
    chain_id: tx.chain_id,
    account_number: tx.account_number,
    sequence: tx.sequence,
  }

  const callFn = () => (wallet as any)[walletMethod](input)
  const response = wrapper ? await wrapper(callFn) : await callFn()

  return {
    signature: response?.signatures?.[0] ?? response?.signature,
    serialized: response?.serialized,
    signed: signDoc,
  }
}

// ── Account scanning (cache first, then the first 5 accounts) ─────────
async function findAddressNList(
  wallet: any,
  auth: AuthStore,
  fromAddress: string,
  coinType: number,
  getAddress: string,
): Promise<number[]> {
  const lower = fromAddress.toLowerCase()

  // Check cache first
  try {
    return auth.getAccount(lower).addressNList
  } catch { /* not cached */ }

  // Scan first 5 account indices
  for (let i = 0; i < 5; i++) {
    const addressNList = [0x8000002C, 0x80000000 + coinType, 0x80000000 + i, 0, 0]
    const result = await wallet[getAddress]({ addressNList, showDisplay: false })
    const addr = (typeof result === 'string' ? result : result?.address || '').toLowerCase()
    if (addr) {
      auth.saveAccount(addr, addressNList)
      if (addr === lower) return addressNList
    }
  }
  throw new HttpError(400, `Could not find addressNList for ${fromAddress} (scanned 5 accounts)`)
}

function findEthAddressNList(wallet: any, auth: AuthStore, fromAddress: string): Promise<number[]> {
  return findAddressNList(wallet, auth, fromAddress, 60, 'ethGetAddress')
}

/** SLIP-44 coin type per amino route family (chains.ts defaultPath). */
const COSMOS_AMINO_COIN_TYPE = { cosmos: 118, osmosis: 118, thorchain: 931, mayachain: 931 } as const
type CosmosAminoChain = keyof typeof COSMOS_AMINO_COIN_TYPE

function findCosmosAddressNList(wallet: any, auth: AuthStore, chain: CosmosAminoChain, signerAddress: string): Promise<number[]> {
  return findAddressNList(wallet, auth, signerAddress, COSMOS_AMINO_COIN_TYPE[chain], `${chain}GetAddress`)
}

// ── Serve swagger.json (bundled with the backend, see api-docs-spec.ts) ──
export function getSwagger(): string {
  return swaggerJson()
}

// Swagger UI comes from the CDN at an exact version with Subresource Integrity: the docs page runs on the wallet API's
// own origin and holds the developer's API key, so a changed or hijacked file must not run there (audit v6 D1).
// To upgrade, take a release at least two weeks old, check the unpkg files match the npm tarball, and update both hashes.
export const SWAGGER_UI_VERSION = '5.34.1'
const SWAGGER_UI_BASE = `https://unpkg.com/swagger-ui-dist@${SWAGGER_UI_VERSION}`
export const SWAGGER_UI_CSS = { href: `${SWAGGER_UI_BASE}/swagger-ui.css`, integrity: 'sha384-4c3vsE5f+trhFyHrFrLM1fFGUn531NIaC7dcqEWIJdoRQJ5CkJbSuSCwXLpaS1KF' }
export const SWAGGER_UI_JS = { src: `${SWAGGER_UI_BASE}/swagger-ui-bundle.js`, integrity: 'sha384-XFYN47VzPiDY6qPtxYKg0nqUeW/upo20xf1j2SUE7gT/i35FJB4cuS/71Iegzk8Z' }

// ── Branded Swagger UI HTML ───────────────────────────────────────────
export function getSwaggerUiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>KeepKey Desktop &mdash; Developer Center</title>
  <link rel="stylesheet" href="${SWAGGER_UI_CSS.href}" integrity="${SWAGGER_UI_CSS.integrity}" crossorigin="anonymous" referrerpolicy="no-referrer" />
  <style>
    *{box-sizing:border-box}
    body{margin:0;background:#0d1117;color:#e0e0e0;font-family:system-ui,-apple-system,sans-serif}

    .kk-header{background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);border-bottom:2px solid #C0A860;padding:16px 24px;display:flex;align-items:center;justify-content:space-between}
    .kk-header-left{display:flex;align-items:center;gap:12px}
    .kk-header h1{margin:0;color:#C0A860;font-size:20px;font-weight:700}
    .kk-header .sub{color:#8a8a9a;font-size:13px}
    .kk-status{display:flex;align-items:center;gap:8px}
    .kk-status .dot{width:8px;height:8px;border-radius:50%;background:#555}
    .kk-status span{color:#8a8a9a;font-size:12px}
    .kk-status .key-badge{background:rgba(34,197,94,.15);color:#22c55e;padding:2px 8px;border-radius:4px;font-size:11px;font-family:'SF Mono',Menlo,monospace}

    .kk-tabs{display:flex;gap:0;background:#161b22;border-bottom:1px solid #30363d;padding:0 24px;flex-wrap:wrap}
    .kk-tab{padding:12px 20px;cursor:pointer;font-size:14px;font-weight:500;color:#8a8a9a;border-bottom:2px solid transparent;transition:color .15s,border-color .15s;user-select:none}
    .kk-tab:hover{color:#e0e0e0}
    .kk-tab.active{color:#C0A860;border-bottom-color:#C0A860}
    .kk-tab.locked{opacity:.4;cursor:default;pointer-events:none}

    .kk-panel{display:none}
    .kk-panel.active{display:block}

    /* ── Guide ──────────────────────────────── */
    .guide{max-width:820px;margin:0 auto;padding:32px 24px;line-height:1.7}
    .guide h2{color:#C0A860;font-size:22px;margin:32px 0 12px;font-weight:600;border-bottom:1px solid #30363d;padding-bottom:8px}
    .guide h2:first-child{margin-top:0}
    .guide h3{color:#e0e0e0;font-size:16px;margin:24px 0 8px}
    .guide p{color:#b0b0c0;margin:8px 0}
    .guide code{background:#161b22;padding:2px 6px;border-radius:4px;font-family:'SF Mono',Menlo,monospace;font-size:13px;color:#C0A860}
    .guide pre{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px;overflow-x:auto;margin:12px 0;position:relative}
    .guide pre code{background:none;padding:0;color:#e0e0e0;display:block;white-space:pre}
    .kw{color:#ff7b72}.str{color:#a5d6ff}.cmt{color:#8b949e}.fn{color:#d2a8ff}.num{color:#79c0ff}
    .steps{display:grid;grid-template-columns:40px 1fr;gap:12px;margin:16px 0}
    .sn{width:32px;height:32px;border-radius:50%;background:rgba(192,168,96,.15);color:#C0A860;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0}
    .sc{padding-top:4px}
    .chains{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;margin:12px 0}
    .chip{background:#161b22;border:1px solid #30363d;border-radius:6px;padding:8px 12px;font-size:13px;text-align:center}
    .chip .cl{color:#e0e0e0;font-weight:500}.chip .cs{color:#8a8a9a;font-size:11px}
    .note{background:rgba(192,168,96,.08);border-left:3px solid #C0A860;padding:12px 16px;border-radius:0 6px 6px 0;margin:16px 0}
    .note strong{color:#C0A860}
    .note.warn{border-left-color:#eab308;background:rgba(234,179,8,.08)}
    .note.warn strong{color:#eab308}
    .guide table{width:100%;border-collapse:collapse;margin:12px 0}
    .guide th{text-align:left;color:#8a8a9a;font-size:12px;text-transform:uppercase;letter-spacing:.05em;padding:8px 12px;border-bottom:1px solid #30363d}
    .guide td{padding:8px 12px;border-bottom:1px solid #1c2128;color:#b0b0c0;font-size:13px}
    .guide td code{font-size:12px}

    /* ── Pair panel ─────────────────────────── */
    .pair-wrap{max-width:500px;margin:40px auto;padding:0 24px}
    .pair-card{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:32px}
    .pair-card h2{color:#C0A860;margin:0 0 4px;font-size:18px}
    .pair-card .desc{color:#8a8a9a;font-size:13px;margin-bottom:20px}
    .pair-card label{display:block;color:#b0b0c0;font-size:13px;margin-bottom:6px;font-weight:500}
    .pair-card input{width:100%;padding:10px 12px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#e0e0e0;font-size:14px;margin-bottom:16px;outline:none}
    .pair-card input:focus{border-color:#C0A860}
    .pair-btn{width:100%;padding:12px;background:#C0A860;color:#0d1117;border:none;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;transition:background .15s}
    .pair-btn:hover{background:#d4bc6a}
    .pair-btn:disabled{opacity:.5;cursor:not-allowed}
    .pair-result{margin-top:16px;padding:12px;border-radius:6px;font-size:13px;font-family:'SF Mono',Menlo,monospace;word-break:break-all}
    .pair-result.ok{background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.3);color:#22c55e}
    .pair-result.err{background:rgba(248,81,73,.1);border:1px solid rgba(248,81,73,.3);color:#f85149}
    .pair-sep{margin-top:20px;padding-top:20px;border-top:1px solid #30363d}
    .pair-row{display:flex;gap:8px}
    .pair-row input{margin-bottom:0;flex:1}
    .vfy-btn{padding:10px 16px;background:transparent;border:1px solid #30363d;border-radius:6px;color:#C0A860;font-size:13px;cursor:pointer;white-space:nowrap}
    .vfy-btn:hover{border-color:#C0A860}
    .paired-banner{background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.25);border-radius:8px;padding:16px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between}
    .paired-banner .left{display:flex;align-items:center;gap:10px}
    .paired-banner .dot{width:8px;height:8px;border-radius:50%;background:#22c55e}
    .paired-banner .info{font-size:13px;color:#22c55e}
    .paired-banner .info .key{font-family:'SF Mono',Menlo,monospace;font-size:11px;color:#8a8a9a;margin-top:2px}
    .unpair-btn{background:transparent;border:1px solid rgba(248,81,73,.3);color:#f85149;padding:6px 12px;border-radius:4px;font-size:12px;cursor:pointer}
    .unpair-btn:hover{background:rgba(248,81,73,.1)}

    /* ── Locked gate ────────────────────────── */
    .lock-gate{max-width:500px;margin:60px auto;text-align:center;padding:0 24px}
    .lock-gate h2{color:#C0A860;font-size:20px;margin-bottom:8px}
    .lock-gate p{color:#8a8a9a;font-size:14px;margin-bottom:20px}
    .lock-gate .go-pair{display:inline-block;padding:10px 24px;background:#C0A860;color:#0d1117;border-radius:6px;font-weight:600;cursor:pointer;font-size:14px;text-decoration:none;border:none}
    .lock-gate .go-pair:hover{background:#d4bc6a}

    /* ── Swagger overrides ──────────────────── */
    .swagger-ui{background:#0d1117}
    .swagger-ui .topbar{display:none}
    .swagger-ui .scheme-container{background:#0d1117;box-shadow:none}
    .swagger-ui .btn.authorize,.swagger-ui .authorization__btn{display:none !important}
    .swagger-ui .info .title{color:#e0e0e0}
    .swagger-ui .info p,.swagger-ui .info li{color:#b0b0c0}
    .swagger-ui .opblock-tag{color:#e0e0e0 !important;border-bottom-color:#30363d !important}
    .swagger-ui .opblock{border-color:#30363d;background:rgba(255,255,255,.02)}
    .swagger-ui .opblock .opblock-summary{border-color:#30363d}
    .swagger-ui .opblock .opblock-summary-description{color:#b0b0c0}
    .swagger-ui .opblock .opblock-summary-method{font-weight:700}
    .swagger-ui .opblock.opblock-get .opblock-summary-method{background:#2563EB}
    .swagger-ui .opblock.opblock-post .opblock-summary-method{background:#C0A860;color:#000}
    .swagger-ui .opblock.opblock-get{background:rgba(37,99,235,.06);border-color:rgba(37,99,235,.25)}
    .swagger-ui .opblock.opblock-post{background:rgba(192,168,96,.06);border-color:rgba(192,168,96,.25)}
    .swagger-ui .btn{border-radius:4px}
    .swagger-ui .btn.execute{background:#C0A860;color:#000;border:none}
    .swagger-ui .btn.execute:hover{background:#d4bc6a}
    .swagger-ui .model-box,.swagger-ui .models{background:rgba(255,255,255,.02)}
    .swagger-ui .model{color:#b0b0c0}
    .swagger-ui table thead tr th{color:#b0b0c0;border-bottom-color:#30363d}
    .swagger-ui table tbody tr td{color:#e0e0e0;border-bottom-color:#1c2128}
    .swagger-ui .parameter__name{color:#e0e0e0}
    .swagger-ui .parameter__type{color:#C0A860}
    .swagger-ui input[type=text],.swagger-ui textarea,.swagger-ui select{background:#0d1117;color:#e0e0e0;border-color:#30363d}
    .swagger-ui .loading-container .loading::after{color:#C0A860}
    .swagger-ui section.models{border-color:#30363d}
    .swagger-ui section.models h4{color:#e0e0e0}
    .swagger-ui .response-col_status{color:#e0e0e0}
    .swagger-ui .response-col_description{color:#b0b0c0}
    .swagger-ui .responses-inner h4,.swagger-ui .responses-inner h5{color:#e0e0e0}
    .swagger-ui .opblock-description-wrapper p{color:#b0b0c0}
    .swagger-ui .opblock-section-header{background:rgba(255,255,255,.02)}
    .swagger-ui .opblock-section-header h4{color:#e0e0e0}
    .swagger-ui .highlight-code{background:#161b22}
    .swagger-ui .microlight{background:#161b22 !important;color:#e0e0e0 !important}
  </style>
</head>
<body>

  <div class="kk-header">
    <div class="kk-header-left">
      <svg width="32" height="32" viewBox="0 0 100 100" fill="none">
        <rect width="100" height="100" rx="16" fill="#C0A860"/>
        <path d="M30 70V30h10v15l15-15h14L52 47l18 23H56L43 53l-3 3v14H30z" fill="#1a1a2e"/>
      </svg>
      <div>
        <h1>KeepKey Desktop &mdash; Developer Center</h1>
        <span class="sub">Build on the KeepKey hardware wallet</span>
      </div>
    </div>
    <div class="kk-status">
      <div class="dot" id="sd"></div>
      <span id="st">checking&hellip;</span>
      <span class="key-badge" id="kb" style="display:none"></span>
    </div>
  </div>

  <div class="kk-tabs" id="tabs">
    <div class="kk-tab" data-tab="pair">Pair App</div>
    <div class="kk-tab" data-tab="guide">Getting Started</div>
    <div class="kk-tab" data-tab="examples">Examples</div>
    <div class="kk-tab" data-tab="explorer">API Explorer</div>
  </div>

  <!-- ═══ Pair App (default) ═══ -->
  <div class="kk-panel" id="panel-pair">
    <div class="pair-wrap">
      <div class="pair-card">
        <div id="paired-banner" style="display:none" class="paired-banner">
          <div class="left"><div class="dot"></div><div class="info">Paired<div class="key" id="paired-key"></div></div></div>
          <button class="unpair-btn" onclick="doUnpair()">Disconnect</button>
        </div>
        <h2 id="pair-title">Pair a New App</h2>
        <p class="desc" id="pair-desc">Register your application with the vault. Approve the pairing on your KeepKey device.</p>

        <div id="pair-form">
          <label for="pn">App Name</label>
          <input id="pn" placeholder="My Trading Bot" />
          <label for="pi">Icon URL <span style="color:#8a8a9a">(optional)</span></label>
          <input id="pi" placeholder="https://example.com/icon.png" />
          <button class="pair-btn" id="pb" onclick="doPair()">Pair App</button>
          <div id="pr"></div>

          <div class="pair-sep">
            <label for="ek">Already have a key?</label>
            <div class="pair-row">
              <input id="ek" placeholder="Paste API key&hellip;" />
              <button class="vfy-btn" onclick="doVerify()">Use Key</button>
            </div>
            <div id="vr"></div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- ═══ Getting Started ═══ -->
  <div class="kk-panel" id="panel-guide">
    <div class="guide">
      <h2>Quick Start</h2>
      <p>KeepKey Desktop exposes a local REST API on <code>localhost:1646</code>.
         Any app &mdash; web, mobile, CLI, or bot &mdash; can pair and interact
         with the hardware wallet.</p>
      <div class="steps">
        <div class="sn">1</div><div class="sc"><strong>Enable the API bridge</strong><p>KeepKey Desktop &rarr; Settings &rarr; toggle <em>API Bridge</em> on.</p></div>
        <div class="sn">2</div><div class="sc"><strong>Pair your app</strong><p><code>POST /auth/pair</code> with your app name. Approve on device. Get a bearer token.</p></div>
        <div class="sn">3</div><div class="sc"><strong>Make API calls</strong><p>Include the token in the <code>Authorization: Bearer ...</code> header.</p></div>
      </div>

      <h2>SDK Quick Start</h2>
<pre><code><span class="kw">import</span> { KeepKeySdk } <span class="kw">from</span> <span class="str">'@keepkey/keepkey-sdk'</span>

<span class="cmt">// Auto-pairs if no key saved</span>
<span class="kw">const</span> sdk = <span class="kw">await</span> KeepKeySdk.<span class="fn">create</span>({
  <span class="str">serviceName</span>: <span class="str">'My App'</span>,
  <span class="str">serviceImageUrl</span>: <span class="str">'https://example.com/icon.png'</span>,
})

<span class="cmt">// Get ETH address</span>
<span class="kw">const</span> { address } = <span class="kw">await</span> sdk.address.<span class="fn">ethGetAddress</span>({
  <span class="str">address_n</span>: [<span class="num">0x8000002C</span>, <span class="num">0x8000003C</span>, <span class="num">0x80000000</span>, <span class="num">0</span>, <span class="num">0</span>],
  <span class="str">show_display</span>: <span class="kw">true</span>,
})</code></pre>

      <h2>Supported Chains</h2>
      <div class="chains">
        <div class="chip"><div class="cl">Bitcoin</div><div class="cs">P2PKH / P2SH / SegWit</div></div>
        <div class="chip"><div class="cl">Ethereum</div><div class="cs">EIP-1559 / EIP-712</div></div>
        <div class="chip"><div class="cl">Cosmos</div><div class="cs">Amino + Protobuf</div></div>
        <div class="chip"><div class="cl">THORChain</div><div class="cs">Swap / Deposit</div></div>
        <div class="chip"><div class="cl">Mayachain</div><div class="cs">Swap / Deposit</div></div>
        <div class="chip"><div class="cl">Osmosis</div><div class="cs">LP / IBC / Swap</div></div>
        <div class="chip"><div class="cl">Solana</div><div class="cs">SPL tokens</div></div>
        <div class="chip"><div class="cl">XRP</div><div class="cs">Payments</div></div>
        <div class="chip"><div class="cl">TRON</div><div class="cs">TRC-20</div></div>
        <div class="chip"><div class="cl">TON</div><div class="cs">Jettons</div></div>
        <div class="chip"><div class="cl">Zcash</div><div class="cs">Shielded (Orchard)</div></div>
        <div class="chip"><div class="cl">EVM Chains</div><div class="cs">Polygon, Arb, OP, &hellip;</div></div>
      </div>

      <h2>Authentication</h2>
      <p>All endpoints except health, ping, docs, and spec require a bearer token:</p>
<pre><code><span class="kw">curl</span> http://localhost:1646/api/device/features \\
  -H <span class="str">"Authorization: Bearer YOUR_API_KEY"</span></code></pre>
      <div class="note">
        <strong>Device approval required</strong> &mdash; signing operations
        block until the user confirms or rejects on the KeepKey.
      </div>

      <h2>AI Agents (MCP)</h2>
      <p>AI agents connect over the Model Context Protocol at
         <code>POST /mcp</code> (JSON-RPC, not REST) to inspect wallet state and
         drive the KeepKey browser extension. Add it once, without a header and
         at user scope so every project shares it:</p>
<pre><code><span class="kw">claude</span> mcp add --transport http --scope user keepkey http://localhost:1646/mcp</code></pre>
      <p>Then run <code>/mcp</code> in Claude Code to sign in, and approve the
         request in KeepKey Desktop. The config holds only the URL. The sign-in
         is a paired app like any other, with the same access as a pairing key;
         remove it in Settings &rarr; Paired Apps to sign the app out.</p>
      <p>Fallback for clients without MCP OAuth sign-in: pair with
         <code>POST /auth/pair</code> using a fixed <code>name</code> and
         <code>clientId</code> (a re-pair then returns the same key), and send it
         as a header:</p>
<pre><code><span class="kw">claude</span> mcp add --transport http --scope user keepkey http://localhost:1646/mcp \\
  --header <span class="str">"Authorization: Bearer YOUR_API_KEY"</span></code></pre>
      <p>The tool catalog is served live from the extension &mdash; call
         <code>tools/list</code> for the source of truth. Full docs:
         <a href="https://docs.keepkey.com/docs/bex/mcp">docs.keepkey.com/docs/bex/mcp</a></p>

      <h2>Clear Signing</h2>
      <p>EVM contract calls are decoded on-device in human-readable form:</p>
      <table>
        <thead><tr><th>Type</th><th>Device display</th></tr></thead>
        <tbody>
          <tr><td>ERC-20 transfer</td><td>Token, amount, recipient</td></tr>
          <tr><td>ERC-20 approve</td><td>Token, spender, allowance</td></tr>
          <tr><td>DEX swaps</td><td>Input/output tokens, amounts</td></tr>
          <tr><td>EIP-712 typed data</td><td>Domain, message fields</td></tr>
          <tr><td>Unknown calldata</td><td>Raw hex + 4-byte selector</td></tr>
        </tbody>
      </table>

      <h2>Key Endpoints</h2>
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>Description</th><th>Timeout</th></tr></thead>
        <tbody>
          <tr><td><code>GET</code></td><td><code>/api/health</code></td><td>Health &amp; version</td><td>5s</td></tr>
          <tr><td><code>POST</code></td><td><code>/auth/pair</code></td><td>Pair app (device approval)</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/system/info/get-features</code></td><td>Device info, firmware</td><td>30s</td></tr>
          <tr><td><code>POST</code></td><td><code>/addresses/eth</code></td><td>Derive ETH address</td><td>30s</td></tr>
          <tr><td><code>POST</code></td><td><code>/eth/sign-transaction</code></td><td>Sign EVM transaction</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/eth/sign-typed-data</code></td><td>Sign EIP-712</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/utxo/sign-transaction</code></td><td>Sign Bitcoin/UTXO tx</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/cosmos/sign-amino</code></td><td>Sign Cosmos amino</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/solana/sign-transaction</code></td><td>Sign Solana tx</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/api/zcash/shielded/display-address</code></td><td>Display device-derived Orchard UA</td><td>600s</td></tr>
          <tr><td><code>POST</code></td><td><code>/api/pubkeys/batch</code></td><td>Batch public keys</td><td>30s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/activity/recent</code></td><td>Wallet-facing recent activity (auth) — rebuilt tx history + swaps, current wallet scope only</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/activity</code></td><td>Raw signing/API audit log (auth) — filter by route/txid/chain/activityType/since/until</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/activity/:id</code></td><td>Single audit entry with full request/response bodies (auth)</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/swaps</code></td><td>Swap history (auth) — filter by status/asset/fromDate/toDate/limit/offset</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/dashboard</code></td><td>Shared dashboards (auth, read-only) — each with its token/address/KeepKey/vault tiles: labels, notes, links and last known value</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/swaps/stats</code></td><td>Aggregate counts: total/completed/failed/refunded/pending (auth)</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/swaps/:txid</code></td><td>Single swap record with full fee + memo + status detail (auth)</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/swap/availability/:caip</code></td><td>Picker classification for one CAIP-19 (debug) — assessment + provider list + reason (auth)</td><td>5s</td></tr>
          <tr><td><code>GET</code></td><td><code>/api/v1/swap/discovery</code></td><td>Search the unified asset universe (~30k); filter by ?q=&amp;status=&amp;limit= (auth)</td><td>5s</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <!-- ═══ Examples ═══ -->
  <div class="kk-panel" id="panel-examples">
    <div class="guide">
      <div id="examples-gate" class="lock-gate" style="display:none">
        <h2>Pair First</h2>
        <p>You need an API key to try the examples. Pair your app to get started.</p>
        <button class="go-pair" onclick="switchTab('pair')">Go to Pair App</button>
      </div>
      <div id="examples-content">
        <h2>ETH &mdash; Simple Transfer</h2>
<pre><code><span class="cmt">// POST /eth/sign-transaction</span>
{
  <span class="str">"addressNList"</span>: [<span class="num">2147483692</span>, <span class="num">2147483708</span>, <span class="num">2147483648</span>, <span class="num">0</span>, <span class="num">0</span>],
  <span class="str">"nonce"</span>: <span class="str">"0x01"</span>,
  <span class="str">"gasLimit"</span>: <span class="str">"0x5208"</span>,
  <span class="str">"maxFeePerGas"</span>: <span class="str">"0x1dcd65000"</span>,
  <span class="str">"maxPriorityFeePerGas"</span>: <span class="str">"0x540ae480"</span>,
  <span class="str">"value"</span>: <span class="str">"0x2c68af0bb14000"</span>,
  <span class="str">"to"</span>: <span class="str">"0x12eC06288EDD7Ae2CC41A843fE089237fC7354F0"</span>,
  <span class="str">"chainId"</span>: <span class="num">1</span>,
  <span class="str">"data"</span>: <span class="str">""</span>
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('eth/sign-transaction',{addressNList:[2147483692,2147483708,2147483648,0,0],nonce:'0x01',gasLimit:'0x5208',maxFeePerGas:'0x1dcd65000',maxPriorityFeePerGas:'0x540ae480',value:'0x2c68af0bb14000',to:'0x12eC06288EDD7Ae2CC41A843fE089237fC7354F0',chainId:1,data:''})">Try it</button>

        <h2>ETH &mdash; ERC-20 Transfer</h2>
<pre><code><span class="cmt">// POST /eth/sign-transaction</span>
{
  <span class="str">"addressNList"</span>: [<span class="num">2147483692</span>, <span class="num">2147483708</span>, <span class="num">2147483648</span>, <span class="num">0</span>, <span class="num">0</span>],
  <span class="str">"nonce"</span>: <span class="str">"0x01"</span>,
  <span class="str">"gasLimit"</span>: <span class="str">"0x14"</span>,
  <span class="str">"gasPrice"</span>: <span class="str">"0x14"</span>,
  <span class="str">"value"</span>: <span class="str">"0x00"</span>,
  <span class="str">"to"</span>: <span class="str">"0x41e5560054824ea6b0732e656e3ad64e20e94e45"</span>,  <span class="cmt">// token contract</span>
  <span class="str">"chainId"</span>: <span class="num">1</span>,
  <span class="str">"data"</span>: <span class="str">"0xa9059cbb0000000000000000000000001d8ce9022f6284c3a5c317f8f34620107d727445000000000000000000000000000000000000000000000000000000000bebc200"</span>
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('eth/sign-transaction',{addressNList:[2147483692,2147483708,2147483648,0,0],nonce:'0x01',gasLimit:'0x14',gasPrice:'0x14',value:'0x00',to:'0x41e5560054824ea6b0732e656e3ad64e20e94e45',chainId:1,data:'0xa9059cbb0000000000000000000000001d8ce9022f6284c3a5c317f8f34620107d727445000000000000000000000000000000000000000000000000000000000bebc200'})">Try it</button>

        <h2>ETH &mdash; Sign Message</h2>
<pre><code><span class="cmt">// POST /eth/sign</span>
{
  <span class="str">"address"</span>: <span class="str">"0x3f2329C9ADFbcCd9A84f52c906E936A42dA18CB8"</span>,
  <span class="str">"message"</span>: <span class="str">"0x48656c6c6f20576f726c64"</span>  <span class="cmt">// "Hello World"</span>
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('eth/sign',{address:'0x3f2329C9ADFbcCd9A84f52c906E936A42dA18CB8',message:'0x48656c6c6f20576f726c64'})">Try it</button>

        <h2>ETH &mdash; Get Address</h2>
<pre><code><span class="cmt">// POST /addresses/eth</span>
{
  <span class="str">"address_n"</span>: [<span class="num">2147483692</span>, <span class="num">2147483708</span>, <span class="num">2147483648</span>, <span class="num">0</span>, <span class="num">0</span>],
  <span class="str">"show_display"</span>: <span class="kw">true</span>
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('addresses/eth',{address_n:[2147483692,2147483708,2147483648,0,0],show_display:true})">Try it</button>

        <h2>Cosmos &mdash; Transfer</h2>
<pre><code><span class="cmt">// POST /cosmos/sign-amino</span>
{
  <span class="str">"signerAddress"</span>: <span class="str">"cosmos15cenya0tr7nm3tz2wn3h3zwkht2rxrq7q7h3dj"</span>,
  <span class="str">"signDoc"</span>: {
    <span class="str">"chain_id"</span>: <span class="str">"cosmoshub-4"</span>,
    <span class="str">"account_number"</span>: <span class="str">"16359"</span>,
    <span class="str">"sequence"</span>: <span class="str">"17"</span>,
    <span class="str">"fee"</span>: { <span class="str">"amount"</span>: [{ <span class="str">"amount"</span>: <span class="str">"100"</span>, <span class="str">"denom"</span>: <span class="str">"uatom"</span> }], <span class="str">"gas"</span>: <span class="str">"100000"</span> },
    <span class="str">"memo"</span>: <span class="str">""</span>,
    <span class="str">"msgs"</span>: [{
      <span class="str">"type"</span>: <span class="str">"cosmos-sdk/MsgSend"</span>,
      <span class="str">"value"</span>: {
        <span class="str">"amount"</span>: [{ <span class="str">"amount"</span>: <span class="str">"1000"</span>, <span class="str">"denom"</span>: <span class="str">"uatom"</span> }],
        <span class="str">"from_address"</span>: <span class="str">"cosmos15cenya0tr7nm3tz2wn3h3zwkht2rxrq7q7h3dj"</span>,
        <span class="str">"to_address"</span>: <span class="str">"cosmos1qjwdyn56ecagk8rjf7crrzwcyz6775cj89njn3"</span>
      }
    }]
  }
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('cosmos/sign-amino',{signerAddress:'cosmos15cenya0tr7nm3tz2wn3h3zwkht2rxrq7q7h3dj',signDoc:{chain_id:'cosmoshub-4',account_number:'16359',sequence:'17',fee:{amount:[{amount:'100',denom:'uatom'}],gas:'100000'},memo:'',msgs:[{type:'cosmos-sdk/MsgSend',value:{amount:[{amount:'1000',denom:'uatom'}],from_address:'cosmos15cenya0tr7nm3tz2wn3h3zwkht2rxrq7q7h3dj',to_address:'cosmos1qjwdyn56ecagk8rjf7crrzwcyz6775cj89njn3'}}]}})">Try it</button>

        <h2>THORChain &mdash; Transfer</h2>
<pre><code><span class="cmt">// POST /thorchain/sign-amino-transfer</span>
{
  <span class="str">"signerAddress"</span>: <span class="str">"thor1ls33ayg26kmltw7jjy55p32ghjna09zp74t4az"</span>,
  <span class="str">"signDoc"</span>: {
    <span class="str">"chain_id"</span>: <span class="str">"thorchain-mainnet-v1"</span>,
    <span class="str">"account_number"</span>: <span class="str">"17"</span>,
    <span class="str">"sequence"</span>: <span class="str">"2"</span>,
    <span class="str">"fee"</span>: { <span class="str">"amount"</span>: [{ <span class="str">"amount"</span>: <span class="str">"3000"</span>, <span class="str">"denom"</span>: <span class="str">"rune"</span> }], <span class="str">"gas"</span>: <span class="str">"200000"</span> },
    <span class="str">"memo"</span>: <span class="str">""</span>,
    <span class="str">"msgs"</span>: [{
      <span class="str">"type"</span>: <span class="str">"thorchain/MsgSend"</span>,
      <span class="str">"value"</span>: {
        <span class="str">"amount"</span>: [{ <span class="str">"amount"</span>: <span class="str">"100"</span>, <span class="str">"denom"</span>: <span class="str">"rune"</span> }],
        <span class="str">"from_address"</span>: <span class="str">"thor1ls33ayg26kmltw7jjy55p32ghjna09zp74t4az"</span>,
        <span class="str">"to_address"</span>: <span class="str">"thor1wy58774wagy4hkljz9mchhqtgk949zdwwe80d5"</span>
      }
    }]
  }
}</code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('thorchain/sign-amino-transfer',{signerAddress:'thor1ls33ayg26kmltw7jjy55p32ghjna09zp74t4az',signDoc:{chain_id:'thorchain-mainnet-v1',account_number:'17',sequence:'2',fee:{amount:[{amount:'3000',denom:'rune'}],gas:'200000'},memo:'',msgs:[{type:'thorchain/MsgSend',value:{amount:[{amount:'100',denom:'rune'}],from_address:'thor1ls33ayg26kmltw7jjy55p32ghjna09zp74t4az',to_address:'thor1wy58774wagy4hkljz9mchhqtgk949zdwwe80d5'}}]}})">Try it</button>

        <h2>Device &mdash; Get Features</h2>
<pre><code><span class="cmt">// POST /system/info/get-features</span>
<span class="cmt">// (no body required)</span></code></pre>
        <button class="pair-btn" style="max-width:200px;margin:8px 0 24px" onclick="tryExample('system/info/get-features',{})">Try it</button>

        <!-- Result display -->
        <div id="try-result" style="display:none">
          <h3 style="color:#C0A860">Response</h3>
          <pre><code id="try-result-body"></code></pre>
        </div>
      </div>
    </div>
  </div>

  <!-- ═══ API Explorer ═══ -->
  <div class="kk-panel" id="panel-explorer">
    <div id="explorer-gate" class="lock-gate" style="display:none">
      <h2>Pair First</h2>
      <p>Pair your app to unlock the interactive API explorer with your bearer token pre-filled.</p>
      <button class="go-pair" onclick="switchTab('pair')">Go to Pair App</button>
    </div>
    <div id="swagger-ui"></div>
  </div>

  <script src="${SWAGGER_UI_JS.src}" integrity="${SWAGGER_UI_JS.integrity}" crossorigin="anonymous" referrerpolicy="no-referrer"></script>
  <script>
    var STORAGE_KEY='kk_dev_apikey'
    var swaggerLoaded=false

    function getKey(){return localStorage.getItem(STORAGE_KEY)||''}
    function setKey(key){
      if(key)localStorage.setItem(STORAGE_KEY,key);else localStorage.removeItem(STORAGE_KEY)
      swaggerLoaded=false
      document.getElementById('swagger-ui').innerHTML=''
      refreshUI()
    }

    /* ── Timeout helper (AbortSignal.timeout fallback) ── */
    function timeoutSignal(ms){
      if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(ms)
      var c=new AbortController()
      setTimeout(function(){c.abort()},ms)
      return c.signal
    }

    /* ── Tab switching ───────────────────────── */
    function switchTab(name){
      document.querySelectorAll('.kk-tab').forEach(function(x){x.classList.remove('active')})
      document.querySelectorAll('.kk-panel').forEach(function(x){x.classList.remove('active')})
      var tab=document.querySelector('[data-tab="'+name+'"]')
      if(tab)tab.classList.add('active')
      document.getElementById('panel-'+name).classList.add('active')
      if(name==='explorer')loadSwagger()
    }
    document.querySelectorAll('.kk-tab').forEach(function(t){
      t.addEventListener('click',function(){
        if(t.classList.contains('locked'))return
        switchTab(t.dataset.tab)
      })
    })

    /* ── Load Swagger with live key lookup ────── */
    function loadSwagger(){
      var key=getKey()
      if(!key){
        document.getElementById('explorer-gate').style.display='block'
        document.getElementById('swagger-ui').style.display='none'
        return
      }
      document.getElementById('explorer-gate').style.display='none'
      document.getElementById('swagger-ui').style.display='block'
      if(swaggerLoaded)return
      if(typeof SwaggerUIBundle==='undefined'){
        // The pinned Swagger UI did not load: offline, or its bytes no longer match the integrity hash (then the
        // browser blocks it on purpose). Say so instead of leaving an empty page.
        document.getElementById('swagger-ui').textContent='The API explorer could not load (Swagger UI ${SWAGGER_UI_VERSION} from unpkg.com). Check your connection and reload. The spec is at /spec/swagger.json.'
        return
      }
      swaggerLoaded=true
      SwaggerUIBundle({
        url:'/spec/swagger.json',
        dom_id:'#swagger-ui',
        deepLinking:true,
        presets:[SwaggerUIBundle.presets.apis],
        layout:'BaseLayout',
        requestInterceptor:function(req){
          var live=getKey()
          if(live)req.headers['Authorization']='Bearer '+live
          return req
        }
      })
    }

    /* ── Health status polling ────────────────── */
    function checkHealth(){
      fetch('/api/health',{signal:timeoutSignal(3000)})
        .then(function(r){return r.json()})
        .then(function(d){
          document.getElementById('sd').style.background=d.connected?'#22c55e':'#eab308'
          document.getElementById('st').textContent=d.connected
            ?'device connected \u2014 v'+(d.version||'')
            :'no device'
        })
        .catch(function(){
          document.getElementById('sd').style.background='#f85149'
          document.getElementById('st').textContent='offline'
        })
    }
    checkHealth();setInterval(checkHealth,10000)

    /* ── UI refresh based on key state ───────── */
    function refreshUI(){
      var key=getKey()
      var kb=document.getElementById('kb')
      var banner=document.getElementById('paired-banner')
      var form=document.getElementById('pair-form')
      var title=document.getElementById('pair-title')
      var desc=document.getElementById('pair-desc')
      var exGate=document.getElementById('examples-gate')
      var exContent=document.getElementById('examples-content')
      var lockedTabs=document.querySelectorAll('[data-tab="examples"],[data-tab="explorer"]')
      if(key){
        kb.style.display='inline';kb.textContent='paired'
        banner.style.display='flex'
        document.getElementById('paired-key').textContent=key.slice(0,8)+'...'
        form.style.display='none'
        title.textContent='Connected'
        desc.textContent='Your app is paired. Use the Examples and API Explorer tabs.'
        if(exGate){exGate.style.display='none';exContent.style.display='block'}
        lockedTabs.forEach(function(t){t.classList.remove('locked')})
      }else{
        kb.style.display='none'
        banner.style.display='none'
        form.style.display='block'
        title.textContent='Pair a New App'
        desc.textContent='Register your application with the vault. Approve the pairing on your KeepKey device.'
        if(exGate){exGate.style.display='block';exContent.style.display='none'}
        lockedTabs.forEach(function(t){t.classList.add('locked')})
      }
    }

    /* ── Pair ─────────────────────────────────── */
    function doPair(){
      var name=document.getElementById('pn').value.trim()
      if(!name)return
      var btn=document.getElementById('pb'),res=document.getElementById('pr')
      btn.disabled=true;btn.textContent='Approve on device\u2026'
      res.className='pair-result';res.textContent=''
      fetch('/auth/pair',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:name,imageUrl:document.getElementById('pi').value.trim()||undefined})
      })
      .then(function(r){return r.json()})
      .then(function(d){
        if(d.apiKey){
          res.className='pair-result ok';res.textContent='Paired! Key: '+d.apiKey
          setKey(d.apiKey)
        }else{
          res.className='pair-result err';res.textContent=d.error||'Pairing rejected'
        }
      })
      .catch(function(e){res.className='pair-result err';res.textContent='Error: '+e.message})
      .finally(function(){btn.disabled=false;btn.textContent='Pair App'})
    }

    function doVerify(){
      var key=document.getElementById('ek').value.trim()
      if(!key)return
      var res=document.getElementById('vr')
      fetch('/auth/pair',{headers:{'Authorization':'Bearer '+key}})
        .then(function(r){return r.json()})
        .then(function(d){
          res.style.marginTop='12px'
          if(d.paired){
            res.className='pair-result ok'
            res.textContent='Valid \u2014 paired as "'+(d.name||'unknown')+'"'
            setKey(key)
          }else{
            res.className='pair-result err'
            res.textContent=d.message||'This key is not paired'
          }
        })
        .catch(function(e){
          res.className='pair-result err';res.textContent='Error: '+e.message
          res.style.marginTop='12px'
        })
    }

    function doUnpair(){
      setKey('')
      switchTab('pair')
    }

    /* ── Try examples ────────────────────────── */
    function tryExample(endpoint,body){
      var key=getKey()
      if(!key){switchTab('pair');return}
      var rd=document.getElementById('try-result')
      var rb=document.getElementById('try-result-body')
      rd.style.display='block'
      rb.textContent='Sending... (approve on device if prompted)'
      fetch('/'+endpoint,{
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
        body:JSON.stringify(body),
        signal:timeoutSignal(120000)
      })
      .then(function(r){
        if(!r.ok)return r.text().then(function(t){
          try{return JSON.parse(t)}catch(e){throw new Error(r.status+': '+t.slice(0,200))}
        })
        return r.json()
      })
      .then(function(d){rb.textContent=JSON.stringify(d,null,2)})
      .catch(function(e){rb.textContent='Error: '+e.message})
      rd.scrollIntoView({behavior:'smooth'})
    }

    /* ── Init ─────────────────────────────────── */
    refreshUI()
    if(getKey()){switchTab('guide')}else{switchTab('pair')}
  </script>
</body>
</html>`
}

/** Convert addressNList to BIP32 string, e.g. [0x8000002C, 0x80000000, 0x80000000] → "m/44'/0'/0'" */
function addressNListToBIP32(addressNList: number[]): string {
  return 'm/' + addressNList.map(n => n >= 0x80000000 ? `${n - 0x80000000}'` : String(n)).join('/')
}

/** Start time for uptime calculation */
const startTime = Date.now()

/** Route prefix → chain symbol for activity tracking */
// Shielded flows are invisible to history scans (z-addresses touch no
// transparent output), so the vault's own record is the only one. Same row the
// in-app logZcashShieldedActivity writes; `shielded` tells the backend not to
// wait for the tx in transparent history.
function zcashActivity(activityType: 'broadcast' | 'shield' | 'unshield', result: any, amountZat?: number, to?: string): RestActivityTag | undefined {
  const txid = typeof result?.txid === 'string' && result.txid ? result.txid : undefined
  if (!txid) return undefined
  const value = typeof amountZat === 'number' ? zatToZec(amountZat) : undefined
  return { txid, chain: 'ZEC', activityType, meta: { value, to, chainId: 'zcash', chainSymbol: 'ZEC', shielded: true } }
}

/** Zatoshis as a ZEC decimal string (1 ZEC = 1e8 zatoshis), trailing zeros dropped. */
function zatToZec(zat: number): string {
  return (zat / 1e8).toFixed(8).replace(/\.?0+$/, '')
}

const ZCASH_SHIELD_ROUTE = '/api/zcash/shielded/shield'

/** Why a shielded send / deshield / shield body would be refused, or undefined.
 *  Checked before the approval card and again by each handler. amount is
 *  zatoshis, capped at the 21M ZEC supply so a near-u64::MAX value never
 *  reaches the sidecar's `amount + fee` add (REST-01). The sidecar/FVK/scan
 *  state is single-account, so a non-zero account would silently spend from
 *  account 0's state. */
function zcashShieldedRequestError(path: string, body: any): string | undefined {
  const amountOk = typeof body?.amount === 'number' && Number.isInteger(body.amount) && body.amount > 0 && body.amount <= 2_100_000_000_000_000
  if (path === ZCASH_SHIELD_ROUTE) {
    if (!amountOk) return 'amount (positive integer zatoshis, <= 21M ZEC) is required'
  } else if (!body?.recipient || !amountOk) {
    return 'recipient (string) and amount (positive integer zatoshis, <= 21M ZEC) are required'
  }
  if ((body.account ?? 0) !== 0) return 'Only account 0 is supported; multi-account shielded sends are not implemented'
  return undefined
}

/** The approval card for a shielded send / deshield / shield: the amount in
 *  ZEC, the full recipient and the memo. A shield pays this wallet itself. */
function zcashSigningPreview(path: string, body: any): Pick<SigningRequestInfo, 'chain' | 'to' | 'value' | 'data'> {
  const value = `${zatToZec(body.amount)} ZEC`
  if (path === ZCASH_SHIELD_ROUTE) {
    const to = "This wallet's shielded (Orchard) address"
    return { chain: 'zcash', to, value, data: `Zcash shield (transparent to shielded)\namount: ${value}\nto: ${to}` }
  }
  const to = String(body.recipient)
  if (path === '/api/zcash/shielded/deshield') {
    return { chain: 'zcash', to, value, data: `Zcash unshield (shielded to transparent)\namount: ${value}\nto: ${to}` }
  }
  return { chain: 'zcash', to, value, data: `Zcash shielded send\namount: ${value}\nto: ${to}\nmemo: ${body.memo || '(none)'}` }
}

const MONERO_SEND_ROUTE = '/monero/send'
export const MONERO_NOT_IN_BUILD = 'Monero is not enabled in this KeepKey Desktop build'

/** The approval card for a Monero send: the review the wallet prepared under
 *  this prepareId, which is exactly what the device will be asked to sign. */
function moneroSigningPreview(review: MoneroSendReview): Pick<SigningRequestInfo, 'chain' | 'to' | 'value' | 'data'> {
  const value = formatXmrAtomic(review.amountAtomic)
  return { chain: 'monero', to: review.recipient, value, data: [
    'Monero send',
    `amount: ${value}`,
    `network fee: ${formatXmrAtomic(review.feeAtomic)}`,
    `total: ${formatXmrAtomic(review.totalAtomic)}`,
    `to: ${review.recipient}`,
    `change (back to this wallet): ${formatXmrAtomic(review.changeAtomic)}`,
  ].join('\n') }
}

const ROUTE_TO_CHAIN: Record<string, string> = {
  eth: 'ETH', utxo: 'BTC', cosmos: 'ATOM', osmosis: 'OSMO',
  thorchain: 'RUNE', mayachain: 'CACAO', xrp: 'XRP',
  solana: 'SOL', tron: 'TRX', ton: 'TON', hive: 'HIVE',
}

/** The addresses the app's REST API listens on: loopback only, both families.
 *  Clients call http://localhost:1646, which macOS resolves to ::1 first, so a
 *  ::1 left free could be taken by another program that then answers them. A
 *  host without IPv6 loopback has no ::1 to bind or to be called on. */
export function restApiLoopbackHosts(): string[] {
  const hasIpv6Loopback = Object.values(networkInterfaces()).some(list => list?.some(a => a.internal && a.address === '::1'))
  return hasIpv6Loopback ? ['127.0.0.1', '::1'] : ['127.0.0.1']
}

export interface RestApiServer {
  port: number
  hostnames: string[]
  stop(closeActiveConnections?: boolean): void
}

/** `hostname` unset is the app: every loopback address, never the wildcard. On
 *  the wildcard, macOS lets another program bind 127.0.0.1:1646 or [::1]:1646
 *  too (before or after us) and that program answers the requests clients send
 *  there. Throws if any address is already held: Desktop never shares its port.
 *  Tests pass '127.0.0.1'. */
export function startRestApi(engine: EngineController, auth: AuthStore, port = 1646, callbacks?: RestApiCallbacks, hostname?: string): RestApiServer {
  const corsHeaders = (req?: Request) => buildCorsHeaders(req, origin => auth.hasPairedOrigin(origin))
  const oauth = createOAuth(auth, callbacks)
  /** Pair prompts per origin in the last minute (a page cannot flood the user with prompts). */
  const pairAttempts = new Map<string, number[]>()
  // Split-flow shielded sends: the sidecar's /broadcast reply carries no reliable
  // txid ("" when a node already had the tx), so the activity row takes the
  // authoritative one from the matching /finalize. The sidecar holds a single
  // pending PCZT, so one slot suffices.
  let lastShieldedFinalize: { rawTx: string; txid: string; sessionEpoch?: number } | undefined
  // The last Monero send prepared over REST. The wallet keeps one prepared send
  // too, so a newer prepare (here or in Desktop) replaces this one.
  let moneroReview: MoneroSendReview | undefined
  /** Desktop's Monero wallet, or 501 with why XMR is off. */
  const moneroWallet = () => {
    const monero = callbacks?.monero
    const reason = monero ? monero.unavailable() : MONERO_NOT_IN_BUILD
    if (reason || !monero) throw new HttpError(501, reason || MONERO_NOT_IN_BUILD)
    return monero
  }
  /** The wallet's own refusals (not connected, syncing, review expired, bad address) reach the caller as 409. */
  const moneroCall = async <T,>(run: () => Promise<T>): Promise<T> => {
    try { return await run() } catch (error) {
      if (error instanceof MoneroError || error instanceof MoneroWalletPolicyError) throw new HttpError(409, error.message)
      throw error
    }
  }
  // What this vault signed over REST, per wallet session — /api/v2/tx/broadcast
  // lists only those as activity (see signed-tx-registry.ts).
  const signedTxs = createSignedTxRegistry()
  const solanaTransferReviews = new SolanaTransferReviews()
  const swapStatusReads = new Map<string, Promise<import('../shared/types').PendingSwap | null>>()
  const getWalletDbScope = (): { deviceId: string; walletId: string } | null => {
    const deviceId = engine.getDeviceState().deviceId
    if (!deviceId) return null
    const seedId = engine.currentSeedEthAddress?.toLowerCase()
    if (!seedId) return null
    return { deviceId, walletId: `${deviceId}:${seedId}` }
  }

  const recordRestClearSignEvent = (
    event: Omit<ClearSignEvent, 'id' | 'createdAt' | 'deviceId' | 'firmwareVersion'>,
  ) => {
    if (engine.isPassphraseWallet) return
    const device = engine.getDeviceState()
    insertClearSignEvent({ ...event, deviceId: device.deviceId, firmwareVersion: device.firmwareVersion })
  }

  walletCacheSession.bind(engine, clearFeaturesCache)

  /**
   * Wrap a device operation for emulator safety.
   * When the emulator is active, signing/display ops trigger firmware's
   * confirm_helper() — a blocking C loop inside kkemu_poll(). Without the
   * wrapper, the JS event loop freezes permanently (83% CPU spin).
   */
  function emuWrap<T>(fn: () => Promise<T>, details: EmuSigningDetails, condition = true): Promise<T> {
    if (condition && engine.isEmulator && callbacks?.emuSigningOp) {
      return callbacks.emuSigningOp(fn, details) as Promise<T>
    }
    return fn()
  }

  /** True when the connected device runs bitcoin-only firmware. */
  function deviceIsBitcoinOnly(): boolean {
    return isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
  }

  /** Return 501 if firmware doesn't meet the chain's minFirmware requirement. */
  /** Normalize showDisplay to boolean (undefined → false). */
  function showDisplay(requested: boolean | undefined): boolean {
    return requested ?? false
  }

  const ZCASH_SEND_ROUTES = new Set(['/api/zcash/shielded/send', '/api/zcash/shielded/shield', '/api/zcash/shielded/deshield'])
  const listen = (host: string, onPort: number) => Bun.serve({
    port: onPort,
    hostname: host,
    maxRequestBodySize: 1024 * 1024, // 1 MB max (addresses/signing payloads are small)
    // Keep Bun's default idle timeout for the server as a whole (so idle/
    // unauthenticated connections still get reaped) — but lift it per-request
    // for human-gated device operations below, where the response legitimately
    // blocks while the user confirms on the device. Without that, Bun closes
    // the socket mid-confirm ("other side closed" → the device cancels the
    // confirm and returns home), which killed the second consecutive sign.
    // Every request runs tagged, so its device writes are checked when they happen (device-gate.ts).
    fetch(req, server) { return restRequest.run({ whileLocked: false, cachedOnly: req.headers.get('X-KeepKey-Device-Access') === 'cached' }, async () => {
      const url = new URL(req.url)
      const requestedPath = url.pathname
      const method = req.method
      // Resolve aliases before signing timeouts, approval and dispatch.
      const path = method === 'POST'
        ? AMINO_DEPOSIT_ALIASES.get(requestedPath) ?? requestedPath
        : requestedPath
      const requestStart = Date.now()
      // DNS-rebinding guard: a rebound site reaches 127.0.0.1 under its own name, so its Host is never loopback.
      if (!LOOPBACK_HOST.test(req.headers.get('host') || '')) {
        return new Response(JSON.stringify({ error: 'Host not allowed' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
      }
      // When this request could first have reached the device (set once the
      // approval card is answered); a device Failure before that is not ours.
      let deviceWorkStart = requestStart
      const sessionEpoch = callbacks?.getSessionEpoch?.()
      let releaseDevice: (() => void) | undefined
      let acquiringDevice: Promise<void> | undefined
      let deviceWorkStarted = false
      let order: JupiterZOrder | undefined
      let orderSignal: AbortSignal | undefined
      let timingId: string | undefined
      const markOrder = (stage: string) => {
        if (timingId) console.debug('[JupiterZ]', timingId, stage, Date.now() - requestStart, 'ms')
      }
      let leaseWallet: unknown
      let leaseEpoch: number | undefined
      const assertSession = (expectedWallet?: unknown) => {
        if (expectedWallet && expectedWallet !== engine.wallet) throw new WalletSessionChangedError()
        if (req.signal.aborted) throw new HttpError(499, 'Device request cancelled')
        if (sessionEpoch !== callbacks?.getSessionEpoch?.()) throw new WalletSessionChangedError()
      }
      const requestContext = restRequest.getStore()!
      requestContext.assertCurrent = assertSession
      requestContext.onDeviceWrite = () => { deviceWorkStarted = true }
      const cancelOwnedDevice = () => {
        if (releaseDevice && deviceWorkStarted && engine.wallet === leaseWallet
          && callbacks?.getSessionEpoch?.() === leaseEpoch && !engine.wipeInProgress && !engine.exclusiveHolder) {
          void Promise.resolve(restRequest.exit(() => engine.cancelDevicePrompt?.())).catch(() => {})
        }
      }
      req.signal.addEventListener('abort', cancelOwnedDevice, { once: true })
      requestContext.acquireDevice = () => {
        if (!acquiringDevice) acquiringDevice = (async () => {
          assertSession()
          // Older test adapters have no coordinator; their original lock check remains.
          if (typeof engine.acquireDeviceOperation !== 'function') return
          server.timeout(req, 0) // Human input must not inherit the ordinary 10-second idle limit.
          releaseDevice = await engine.acquireDeviceOperation({ signal: orderSignal ?? req.signal, unlock: true })
          leaseWallet = engine.wallet
          leaseEpoch = callbacks?.getSessionEpoch?.()
          assertSession()
        })()
        return acquiringDevice.then(() => assertSession())
      }

      // Human-gated device ops (signing + the clear-sign trust confirm) block
      // the socket while the user presses the physical button. Disable the idle
      // timeout for just these requests, not the whole server. Zcash shielded
      // sends also prove for ~15 s per batch before the device prompt.
      if (method === 'POST' && (SIGNING_ROUTES.has(path) || path === '/eth/clearsign/load-signer'
        || ZCASH_SEND_ROUTES.has(path))) {
        server.timeout(req, 0)
      }

      // Fail before auth approval UI, stale-state reads, network access, and
      // device dispatch. Dedicated altcoin feature families are rejected for
      // every HTTP method; generic POST routes are rejected by requested coin.
      // Malformed bodies continue to normal schema validation instead of being
      // misreported as BTC-only.
      if (deviceIsBitcoinOnly()) {
        let boundaryBody: Record<string, unknown> | undefined
        if ((method === 'POST' && path.startsWith('/api/v2/'))
          || path === '/addresses/utxo'
          || path === '/utxo/sign-transaction'
          || path === '/system/info/get-public-key') {
          boundaryBody = await req.clone().json().catch(() => undefined)
        }
        const rejection = bitcoinOnlyRejection(method, path, boundaryBody)
        if (rejection) return new Response(JSON.stringify({ error: rejection }),
          { status: 501, headers: { 'Content-Type': 'application/json', ...corsHeaders(req) } })
      }

      // Resolve app info from bearer token (or 'public')
      const resolveAppInfo = (): { appName: string; imageUrl: string; paired: boolean; origin?: string } => {
        const token = auth.extractBearerToken(req)
        if (!token) return { appName: 'public', imageUrl: '', paired: false }
        const entry = auth.validate(token)
        return { appName: entry?.info?.name || 'paired', imageUrl: entry?.info?.imageUrl || '', paired: !!entry, origin: entry?.info?.origin }
      }

      // Request-scoped body capture (set by POST handlers before json() is called)
      let reqBody: any = undefined
      // This request's coverage observation (signing routes); json() closes it on success.
      let activeClearSignObservationId: string | undefined

      // Per-request response helpers (capture req for CORS origin check)
      const json = (data: unknown, status = 200, activity?: RestActivityTag) => {
        const resp = new Response(JSON.stringify(data), {
          status, headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
        })
        // Auto-detect activity type from route if not explicitly provided
        let resolvedActivity = activity
        if (!resolvedActivity && method === 'POST' && SIGNING_ROUTES.has(path) && status >= 200 && status < 300) {
          const chainForRoute = ROUTE_TO_CHAIN[path.split('/')[1]]
          if (chainForRoute) resolvedActivity = { chain: chainForRoute, activityType: 'sign', txid: signedTxActivityTxid(path, data) }
        }
        if (method === 'POST' && SIGNING_ROUTES.has(path) && status >= 200 && status < 300) signedTxs.remember(data, sessionEpoch)
        // A signing route answers 2xx only with the device's signature.
        if (activeClearSignObservationId && method === 'POST' && SIGNING_ROUTES.has(path) && status >= 200 && status < 300) {
          finalizeClearSignObservation(activeClearSignObservationId, 'signed')
        }
        // Log the request with body + response + duration.
        // Sanitize: strip sensitive fields from signing payloads to prevent
        // leaking signatures, transaction data, or typed-data content to audit log.
        //
        // The audit-log read endpoints don't get logged — otherwise each read
        // would persist the full prior history into a new row, recursively
        // ballooning response_body across repeated reads.
        // The client cipher route carries a wrapping key in its body (encrypt)
        // and response (decrypt): never persist either.
        const skipAuditLog = path.startsWith('/api/v1/activity') || path.startsWith('/api/v1/ledger') || path === '/docs' || path === '/admin/info' || path === '/auth/pair' || path === '/system/cipher-key-value'
        if (callbacks?.onApiLog && !skipAuditLog) {
          const { appName, imageUrl } = resolveAppInfo()
          // Audit logs are stored locally (SQLite) on the user's own machine,
          // so the signing *inputs* (message, typedData, calldata, etc.) must
          // be preserved verbatim — they're the exact thing a user needs to
          // replay when debugging "what did I just sign?". Redacting them
          // would defeat the audit log's primary purpose.
          //
          // The signed *outputs* (signature blob, serialized tx) are already
          // returned to the dApp in the response body and don't add debug
          // value when duplicated in the log, so we still trim those to keep
          // log rows compact.
          // Note: 'signature' is intentionally NOT trimmed — at ~130 chars it's small,
          // and the audit log is the only place to retrieve a prior signature for
          // regression debugging (recover-and-compare) without re-issuing the sign.
          const SENSITIVE_OUTPUT_KEYS = new Set([
            'apiKey', 'reviewId', 'serialized', 'serializedTx', 'signedTx', 'signed', 'signedPayload',
          ])
          const trimOutputs = (obj: any, depth = 0): any => {
            if (!obj || typeof obj !== 'object' || depth > 8) return obj
            if (Array.isArray(obj)) {
              if (obj.length > 50) return `[trimmed ${obj.length} items]`
              return obj.map(v => trimOutputs(v, depth + 1))
            }
            const out: any = {}
            for (const [k, v] of Object.entries(obj)) {
              if (SENSITIVE_OUTPUT_KEYS.has(k)) { out[k] = '[trimmed]'; continue }
              out[k] = (v && typeof v === 'object') ? trimOutputs(v, depth + 1) : v
            }
            return out
          }
          // Even a partially signed order is sensitive. Log status and duration only.
          const privateSolana = path === '/solana/sign-transaction' || path === '/solana/decode-transaction' ||
            path === '/solana/sign-transfer-two-step' || path === '/solana/two-step/prepare' ||
            (path === '/clearsign/report' && reqBody?.chain === 'solana')
          callbacks.onApiLog({
            // Keep the client's spelling visible in the audit log.
            method, route: requestedPath, timestamp: requestStart,
            durationMs: Date.now() - requestStart,
            status, appName, imageUrl: imageUrl || undefined,
            requestBody: privateSolana ? undefined : reqBody,
              responseBody: privateSolana ? undefined : resolvedActivity?.meta ? { ...trimOutputs(data), ...resolvedActivity.meta } : trimOutputs(data),
              txid: privateSolana ? undefined : resolvedActivity?.txid,
              chain: resolvedActivity?.chain,
                activityType: resolvedActivity?.activityType,
                sessionEpoch,
              })
        }
        return resp
      }

      // Firmware gate for chain routes. Lives INSIDE the request scope because
      // it returns via the per-request json() helper (CORS + audit logging) —
      // defined at server scope it threw "json is not defined" the moment the
      // gate actually fired (observed on POST /addresses/hive).
      function requireChainSupport(chainId: string): Response | null {
        const chain = CHAINS.find(c => c.id === chainId)
        if (!chain?.minFirmware) return null
        const fw = engine.getDeviceState().firmwareVersion
        if (!fw || !isChainSupported(chain, fw)) {
          return json({ error: `${chain.symbol} requires firmware ≥ ${chain.minFirmware} (device has ${fw ?? 'unknown'})` }, 501)
        }
        return null
      }

      // Retired password routes stop before the API request recorder.
      if (path === '/api/v1/passwords' || path.startsWith('/api/v1/passwords/')) {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }

      // ── MCP agent bridge (EPIC_mcp_agent_bridge.md, keepkey-client) ──
      // LOOPBACK + LOCAL-AGENT ONLY, handled BEFORE the shared CORS/OPTIONS
      // path below so /mcp owns its own preflight and never inherits the
      // permissive wildcard CORS the rest of the (bearer-authed) API uses.
      //
      // A loopback peer IP is NOT a trust boundary against web pages: a
      // fetch() from ANY site the user visits has peer 127.0.0.1 because the
      // browser runs locally. /mcp carries no bearer token (so `claude mcp
      // add` stays zero-config), so browsers are excluded two other ways:
      //   1. reject any non-local Origin — the MCP Streamable-HTTP
      //      DNS-rebinding defense. A local CLI agent sends no Origin; every
      //      browser request (incl. a DNS-rebound public page pointing at
      //      127.0.0.1) carries one.
      //   2. never emit ACAO:* / Allow-Private-Network on /mcp — without them
      //      a browser can neither read the response nor clear Chrome's PNA
      //      preflight. The BEX Agent-mode toggle is a second gate, not the only one.
      // /bex-bridge stays token-gated (the extension is a chrome-extension://
      // origin needing a valid pairing key; https→ws://localhost is
      // mixed-content-blocked for web pages regardless).
      if (path === '/mcp' || path === '/bex-bridge') {
        const ip = server.requestIP(req)?.address
        const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
        if (!isLoopback) {
          return new Response(JSON.stringify({ error: 'loopback only' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } })
        }

        if (path === '/bex-bridge') {
          // BEX authenticates with its existing pairing key. Browser WebSocket
          // can't set an Authorization header, so the key arrives as ?token=.
          const token = url.searchParams.get('token') || auth.extractBearerToken(req)
          if (!token || !auth.validate(token)) {
            return new Response('Unauthorized', { status: 401 })
          }
          if (server.upgrade(req)) return undefined as any
          return new Response('WebSocket upgrade failed', { status: 400 })
        }

        // /mcp is BEARER-AUTHENTICATED with the same pairing API keys as the
        // rest of the REST API (see the auth.requireAuth below) AND excludes all
        // browser traffic. Both matter: a localhost-origin allowlist is not a
        // boundary because the vault serves browser content at its OWN origin
        // (the /wc dApp reverse-proxy below, the Swagger UI that loads remote JS
        // from unpkg) which runs as http://localhost:1646 — and such content may
        // even hold the user's bearer token. A browser attaches an `Origin`
        // header to every non-GET request (incl. same-origin POST) and
        // `Sec-Fetch-Site` to every request, and JS cannot strip either (both are
        // forbidden header names); a non-browser agent sends neither.
        if (req.headers.get('origin') !== null || req.headers.get('sec-fetch-site') !== null) {
          return new Response(JSON.stringify({ error: '/mcp is not reachable from a browser' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } })
        }
        if (method === 'OPTIONS') return new Response(null, { status: 204 }) // deliberately no CORS grant
        if (method === 'POST') {
          // Require a valid pairing bearer token. A 401 body names the reason
          // (revoked when/why, or not paired with this build).
          //
          // requireAuth signals failure by THROWING HttpError, and this whole
          // /mcp block runs before the try/catch further down that turns an
          // HttpError into its status — Bun.serve has no top-level `error`
          // handler either, so an uncaught throw escapes fetch() and the agent
          // gets a dropped socket ("fetch failed") instead of 401. Catch here.
          try {
            auth.requireAuth(req)
          } catch (err: any) {
            const status = typeof err?.status === 'number' ? err.status : 401
            // The 401 tells an MCP client where to sign in (RFC 9728); a static Bearer key works as before.
            // Sign-in is issued for localhost only: a client added as 127.0.0.1 or [::1] is told so.
            const hint = status === 401 && url.hostname !== 'localhost' ? ` (to sign in, add the server as ${mcpResource(server.port ?? port)})` : ''
            return new Response(JSON.stringify({ error: (err?.message || 'Unauthorized') + hint }),
              { status, headers: { 'Content-Type': 'application/json', ...(status === 401 ? { 'WWW-Authenticate': mcpWwwAuthenticate(server.port ?? port) } : {}) } })
          }
          return handleMcpRequest(req, {})
        }
        return new Response(JSON.stringify({ error: 'POST only' }),
          { status: 405, headers: { 'Content-Type': 'application/json' } })
      }

      // MCP OAuth sign-in and its discovery documents (oauth.ts). Reachable from a
      // browser for the sign-in page; never logged (bodies carry codes and tokens).
      if (path.startsWith('/oauth/') || path.startsWith('/.well-known/')) {
        const response = await oauth.handle(req, url, server.port ?? port)
        if (response) return response
      }

      // CORS preflight (all other paths — bearer-token-authed API)
      if (method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(req) })
      }

      // ═══════════════════════════════════════════════════════════════
      // WC DAPP REVERSE PROXY — serves external WC dapp as same-origin
      // Avoids WKWebView mixed-content block (https iframe → http://localhost).
      //
      // All intentional proxy access goes through /wc/*.
      // Next.js emits absolute paths (/_next/, /chain-logos/, /icons/) that
      // can't be prefixed — so we Referer-gate them: only proxy when the
      // request originates from the WC panel.
      // ═══════════════════════════════════════════════════════════════
      const WC_ORIGIN = 'https://wallet-connect-dapp-ochre.vercel.app'

      // Allowlist of upstream path prefixes the proxy may serve
      const WC_ALLOWED_PREFIXES = ['/_next/', '/chain-logos/', '/icons/', '/favicon.ico']

      const rewriteWcProxyBody = (body: string): string => body
        .replace(/keepkey:\/\/launch\/wc/g, 'keepkey-vault://launch/wc')
        .replace(/keepkey:\/\/wc/g, 'keepkey-vault://wc')
        .replace(/keepkey%3A%2F%2Flaunch%2Fwc/gi, 'keepkey-vault%3A%2F%2Flaunch%2Fwc')
        .replace(/keepkey%3A%2F%2Fwc/gi, 'keepkey-vault%3A%2F%2Fwc')

      // Primary: everything under /wc/ is always proxied
      const isWcPrimaryPath = path === '/wc' || path.startsWith('/wc/')

      // Secondary: absolute paths leaked by Next.js — only proxy when
      // the Referer proves the request came from the WC panel iframe
      const referer = req.headers.get('Referer') || ''
      const isWcRefererPath = referer.includes('/wc') &&
        WC_ALLOWED_PREFIXES.some(p => path.startsWith(p) || path === p)

      if (isWcPrimaryPath || isWcRefererPath) {
        // Only allow GET — the proxy serves static assets, not API calls
        if (method !== 'GET') {
          return new Response(JSON.stringify({ error: 'Method not allowed on proxy' }), {
            status: 405, headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
          })
        }

        // /wc/* → strip prefix; Referer-gated paths pass through as-is
        const upstreamPath = path.startsWith('/wc/')
          ? path.slice(3) // "/wc/foo" → "/foo"
          : path === '/wc' ? '/' : path

        // Denylist: never proxy paths that look like vault API routes
        if (upstreamPath.startsWith('/api/') || upstreamPath.startsWith('/auth/') || upstreamPath.startsWith('/system/')) {
          return json({ error: 'Not found', path }, 404)
        }

        const upstreamUrl = WC_ORIGIN + upstreamPath + url.search
        const proxyStart = Date.now()
        try {
          const upstream = await fetch(upstreamUrl, {
            method: 'GET',
            headers: { 'Accept': req.headers.get('Accept') || '*/*' },
            redirect: 'follow',
          })
          // Pass through content-type, cache-control, and status
          const respHeaders: Record<string, string> = { ...corsHeaders(req) }
          const ct = upstream.headers.get('Content-Type')
          if (ct) respHeaders['Content-Type'] = ct
          const cc = upstream.headers.get('Cache-Control')
          if (cc) respHeaders['Cache-Control'] = cc

          // Audit log proxy requests
          if (callbacks?.onApiLog) {
            callbacks.onApiLog({
              method, route: path, timestamp: proxyStart,
              durationMs: Date.now() - proxyStart,
              status: upstream.status, appName: 'wc-proxy',
            })
          }

          if (ct && /text\/html|javascript|application\/json|text\/plain/i.test(ct)) {
            const body = rewriteWcProxyBody(await upstream.text())
            return new Response(body, { status: upstream.status, headers: respHeaders })
          }

          return new Response(upstream.body, { status: upstream.status, headers: respHeaders })
        } catch {
          if (callbacks?.onApiLog) {
            callbacks.onApiLog({
              method, route: path, timestamp: proxyStart,
              durationMs: Date.now() - proxyStart,
              status: 502, appName: 'wc-proxy',
            })
          }
          return new Response(JSON.stringify({ error: 'WC proxy unavailable' }), {
            status: 502, headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
          })
        }
      }

      // Capture POST body for audit logging (Bun caches req.json(), so parseRequest still works)
      if (method === 'POST') {
        try { reqBody = await req.clone().json() } catch { /* not JSON or empty */ }
      }

      // Track active signing request so we can dismiss the overlay after the
      // actual handler completes (success or failure), not when the user clicks approve.
      let activeSigningId: string | undefined
      let activeSigningInfo: SigningRequestInfo | undefined
      let postingReview: Awaited<ReturnType<typeof import('./hive-posting-review').prepareHiveRevocation>> | undefined
      let preparedEvm: Awaited<ReturnType<typeof prepareRestEvmTransaction>> | undefined
      let activeAllowBlindSigning = false
      // Certified envelope found for this request's raw_tx before approval.
      let reviewedSolanaSigner: string | undefined
      let reviewedSolanaWallet: unknown
      let activeSolanaCertified: { rawTx: string; proof: CertifiedSolanaProof } | undefined
      // The prepared Monero send this request's approval card showed.
      let moneroSendReview: MoneroSendReview | undefined
      let solanaTransfer: ReturnType<SolanaTransferReviews['claim']> | undefined
      const solanaContext = () => {
        const client = auth.requireAuth(req)
        assertSession()
        const state = engine.getDeviceState()
        return {
          client, epoch: sessionEpoch, wallet: engine.wallet, connection: engine.wallet?.transport,
          deviceId: state.deviceId, transport: state.activeTransport,
          capabilities: state.capabilities, locked: engine.isLocked, ready: state.state === 'ready' && !engine.isLocked &&
            !engine.wipeInProgress && !engine.wipeOnReconnect && !!callbacks?.onSigningRequest,
          hidden: engine.isPassphraseWallet, seed: engine.currentSeedEthAddress,
          endpoint: getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT, emulator: engine.isEmulator,
        }
      }

      try {
        // ═══════════════════════════════════════════════════════════════
        // SPEC (public)
        // ═══════════════════════════════════════════════════════════════
        if (path === '/spec/swagger.json' && method === 'GET') {
          if (callbacks?.onApiLog) {
            callbacks.onApiLog({ method, route: path, timestamp: requestStart, durationMs: Date.now() - requestStart, status: 200, appName: 'public' })
          }
          return new Response(getSwagger(), {
            headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
          })
        }

        // ═══════════════════════════════════════════════════════════════
        // HEALTH (public — privacy-safe, no deviceId/label)
        // ═══════════════════════════════════════════════════════════════
        if ((path === '/api/health' || path === '/api/v1/health') && method === 'GET') {
          const ds = engine.getDeviceState()
          const diagnostics = callbacks?.getSyncDiagnostics?.() as {balanceSync?: {status?: string}} | undefined
          // CORS is open on this route, so any website can read it. The documented public fields stay public; the sync
          // diagnostics (which chains are syncing, timings, failures, connectivity probes) go only to a paired key
          // or to a local tool such as `curl` (audit v6 N5). A local tool is a loopback request that carries neither
          // Origin nor Sec-Fetch-Site (page scripts cannot remove them; modern browsers send one on every fetch, as
          // the password API relies on) and names a loopback Host, so a DNS-rebound site, whose Host is its own
          // name, never qualifies. A missing or bad key just omits them: reachability probes send no key.
          const token = auth.extractBearerToken(req)
          const ip = server.requestIP(req)?.address
          const localTool = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip || '') && LOOPBACK_HOST.test(req.headers.get('host') || '') &&
            !req.headers.has('origin') && !req.headers.has('sec-fetch-site')
          const paired = !!token && !!auth.validate(token)
          const response = json({
            ready: ds.state === 'ready',
            status: 'healthy',
            syncing: engine.isSyncing || diagnostics?.balanceSync?.status === 'running',
            apiVersion: 2,
            supportedChains: [...new Set(CHAINS.filter(c => isChainSupported(c, ds.firmwareVersion) && (c.id !== 'hive' || getSetting('hive_enabled') === '1') && c.chainFamily !== 'monero').map(c => c.networkId))],
            device_connected: engine.wallet !== null,
            device_locked: engine.isLocked,
            version: callbacks?.getVersion?.() || 'unknown',
            connected: engine.wallet !== null,
            uptime: Math.floor((Date.now() - startTime) / 1000),
            // Report at least 1 when wallet is connected — signals to SDK that
            // the batch endpoint is functional and will fetch on-demand from device.
            // SDK skips batch call entirely when cached_pubkeys === 0.
            cached_pubkeys: engine.wallet ? Math.max(pubkeyCache.size, 1) : 0,
            frontload_progress: { status: 'complete', can_operate_offline: false },
            ...(paired || localTool ? { sync_diagnostics: diagnostics } : {}),
          })
          // The body depends on who asks: never let a cache hand one caller's answer to another.
          response.headers.set('Cache-Control', 'no-store')
          response.headers.append('Vary', 'Authorization, Host, Origin, Sec-Fetch-Site')
          return response
        }

        if (path === '/api/v1/health/fast' && method === 'GET') {
          return json({ status: 'ok', uptime: Math.floor((Date.now() - startTime) / 1000) })
        }

        // ═══════════════════════════════════════════════════════════════
        // SDK DETECTION (public — used by keepkey-website-v7 + Pioneer)
        // ═══════════════════════════════════════════════════════════════
        if (path === '/info/ping' && method === 'GET') {
          return json({ message: 'pong' })
        }

        if (path === '/system/info/ping' && method === 'POST') {
          return json({ message: 'pong' })
        }

        if (path === '/admin/info' && method === 'GET') {
          auth.requireAuth(req)
          return json({
            version: callbacks?.getVersion?.() || 'unknown',
            connected: engine.wallet !== null,
            uptime: Math.floor((Date.now() - startTime) / 1000),
          })
        }

        if (path === '/admin/usb/devices' && method === 'GET') {
          auth.requireAuth(req)
          try {
            return json(listUsbDevicesForAdmin())
          } catch (err: any) {
            return json({ error: 'Failed to list USB devices', message: err?.message || String(err) }, 500)
          }
        }

        if (path === '/admin/usb/state' && method === 'GET') {
          auth.requireAuth(req)
          try {
            const devices = listUsbDevicesForAdmin()
            const keepKeyOnBus = devices.some(device => device.isKeepKey)
            const deviceState = engine.getDeviceState()
            return json({
              connected: engine.wallet !== null,
              state: deviceState.state,
              deviceId: deviceState.deviceId || null,
              label: deviceState.label || null,
              firmwareVersion: deviceState.firmwareVersion || null,
              activeTransport: deviceState.activeTransport || null,
              keepKeyOnBus,
              usbDeviceCount: devices.length,
            })
          } catch (err: any) {
            return json({ error: 'Failed to read USB state', message: err?.message || String(err) }, 500)
          }
        }

        // ═══════════════════════════════════════════════════════════════
        // SWAGGER UI (public — branded API docs)
        // ═══════════════════════════════════════════════════════════════
        if ((path === '/docs' || path === '/docs/') && method === 'GET') {
          if (callbacks?.onApiLog) {
            callbacks.onApiLog({ method, route: path, timestamp: requestStart, durationMs: Date.now() - requestStart, status: 200, appName: 'public' })
          }
          return new Response(getSwaggerUiHtml(), {
            headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders(req) },
          })
        }

        // ═══════════════════════════════════════════════════════════════
        // AUTH — pairing requires user approval via Electrobun UI
        // ═══════════════════════════════════════════════════════════════
        if (path === '/auth/pair') {
          if (method === 'GET') {
            // Graceful verify — SDK checks pairing status via GET /auth/pair.
            // Return { paired: false } instead of 403 so the SDK knows to re-pair.
            const token = auth.extractBearerToken(req)
            if (!token) return json({ paired: false, message: 'No bearer token provided' }, 401)
            const entry = auth.validate(token)
            if (!entry) return json({ paired: false, message: auth.rejectionReason(token) }, 401)
            return json({ paired: true, ...entry.info })
          }
          if (method === 'POST') {
            const body = await parseRequest(req, S.PairRequest)
            // oauth:<client_id> names an MCP OAuth sign-in (oauth.ts); nobody else may claim it.
            if (body.clientId?.startsWith(OAUTH_CLIENT_PREFIX)) return json({ error: `clientId must not start with "${OAUTH_CLIENT_PREFIX}"` }, 400)
            // The Origin header is what the browser says, not the body; a non-browser client can
            // forge it, but a web page cannot. '' = no Origin (a local app such as an SDK or CLI).
            const origin = req.headers.get('origin') || ''
            if (reqBody && typeof reqBody === 'object') reqBody = { ...reqBody, origin }
            const now = Date.now()
            const recent = (pairAttempts.get(origin) || []).filter(t => now - t < 60_000)
            if (recent.length >= 3) return json({ error: 'Too many pairing requests, try again in a minute' }, 429)
            pairAttempts.set(origin, [...recent, now])
            const info = { name: body.name, url: body.url || '', imageUrl: body.imageUrl || '', clientId: body.clientId, origin }
            // requestPair requires user approval via UI — NOT auto-granted.
            // Idempotent: an already-paired identity (same name AND origin) reuses its key
            // (reused:true) after the user re-approves, instead of minting a duplicate.
            // A client that closes its connection withdraws its prompt (req.signal).
            const pending = auth.requestPair(info, req.signal)
            // The user may take minutes: don't let the idle timeout close the socket.
            server.timeout(req, 0)
            // Notify UI about the incoming pair request
            // At the cap the prompt still shows (so the user sees who asked) but can't be approved.
            callbacks?.onPairRequest?.({ name: info.name, url: info.url, imageUrl: info.imageUrl, origin, requestId: auth.pendingRequestId()! })
            try {
              const { apiKey, reused } = await pending
              return json({ apiKey, reused })
            } finally {
              // Dismiss UI overlay + restore window level on approve, reject, timeout,
              // or the last waiting client going away — not while another still waits.
              if (!auth.getPendingPair()) callbacks?.onPairDismissed?.()
            }
          }
          if (method === 'DELETE') {
            // Revoke the caller's own key (clean reset / explicit unpair).
            const token = auth.extractBearerToken(req)
            if (!token) return json({ revoked: false, message: 'No bearer token provided' }, 401)
            const revoked = auth.revoke(token, 'the app unpaired itself')
            return json({ revoked })
          }
        }

        let validatedUtxoRequest: ReturnType<typeof S.UtxoSignTransactionRequest.parse> | undefined
        let validatedSwapPreview: import('../shared/types').ExecuteSwapParams | undefined
        const isSwapExecution = path === '/api/v2/swap/execute' || path === SOLANA_SWAP_TWO_STEP_ROUTE
        let checkSolanaSwapSession: (() => void) | undefined
        if (method === 'POST' && isSwapExecution) {
          auth.requireAuth(req)
          // Preserve the existing empty-probe response while moving quote
          // admission ahead of wallet acquisition, including headless setups.
          const requiredAny = requiredSigningFields(path)!
          if (!reqBody || typeof reqBody !== 'object') return json({ error: 'Empty or invalid signing payload' }, 400)
          if (!requiredAny.some(key => reqBody[key] !== undefined)) return json({ error: `Missing signing payload — expected one of: ${requiredAny.join(', ')}` }, 400)
          const swapBody = await parseRequest(req.clone(), S.SwapExecuteHeadlessRequest)
          if (!callbacks?.validateSwapExecutionHeadless) return json({ error: 'Swap quote validation unavailable' }, 503)
          try { validatedSwapPreview = callbacks.validateSwapExecutionHeadless(swapBody as any) }
          catch (error: any) { return json({ error: 'Swap quote rejected', details: error.message }, 409) }
          // A claimed quote supplies the canonical source chain. Block selling
          // ZEC before device acquisition or host approval; receiving ZEC stays
          // available. Nu7's validated transparent send flow is Desktop-only.
          if (validatedSwapPreview.fromChainId === 'zcash') {
            return json({ error: 'Zcash swap signing over REST is not supported. Use KeepKey Desktop with the reviewed 7.17 alpha emulator or supported physical alpha firmware.' }, 501)
          }
          if (!callbacks.onSigningRequest) return json({ error: 'Local swap review unavailable' }, 503)
          if (path === SOLANA_SWAP_TWO_STEP_ROUTE) {
            const initial = solanaContext()
            const { available, network } = solanaRestSupport(initial)
            if (![swapBody, validatedSwapPreview].every(p => p.fromChainId === 'solana' && p.fromCaip.startsWith(network + '/'))) {
              return json({ error: 'This route requires a Solana mainnet input asset' }, 400)
            }
            if (!callbacks.executeSolanaSwapHeadless) return json({ error: 'Solana swap review unavailable' }, 503)
            if (!available) return json({ error: 'Solana two-step signing requires a ready, supported physical KeepKey' }, 409)
            // Bind the original paired client, wallet and transport across the
            // wait for the device, user approval, signing and final submission.
            checkSolanaSwapSession = () => {
              const current = solanaContext()
              try { checkSolanaContext(initial, current) }
              catch { throw new HttpError(409, 'The KeepKey wallet or Solana connection changed. Review a new quote.') }
            }
          }
          if (!validatedSwapPreview.toCaip?.trim() || !validatedSwapPreview.toChainId?.trim() || !validatedSwapPreview.toAddressOverride?.trim()) {
            return json({ error: 'The quote is missing the payout asset, network, or recipient. Get a new quote.' }, 409)
          }
        }

        // Zcash over REST signs only a v6 transparent plan, through the same
        // validated signer Desktop's own send uses (it rechecks paths, scripts,
        // fees and wallet/firmware authorization itself; request flags confer no
        // trust). Legacy or malformed plans are refused before requireWallet can
        // acquire a lease, unlock, or open host approval.
        if (method === 'POST' && path === '/utxo/sign-transaction') {
          auth.requireAuth(req)
          if (typeof reqBody?.coin === 'string' && reqBody.coin.trim().toLowerCase() === 'zcash') {
            if (reqBody.coin !== 'Zcash' || reqBody.zcashTransparent !== true) {
              return json({ error: 'Zcash signing over REST needs a v6 transparent plan (coin "Zcash", zcashTransparent: true, version 6). Legacy Zcash transactions are refused.' }, 501)
            }
            try { validateZcashTransparentPlan(reqBody) }
            catch (error: any) { return json({ error: error?.message || 'Invalid Zcash v6 plan' }, 400) }
          }
        }

        if (method === 'POST' && (path === '/eth/sign-transaction' || path === '/utxo/sign-transaction') && !callbacks?.onSigningRequest) {
          auth.requireAuth(req)
          return json({ error: 'Local signing review unavailable' }, 503)
        }

        if (path === '/hive/posting-authority' || path === '/hive/account-authorities' || path === '/system/cipher-key-value') {
          auth.requireAuth(req)
          if (!HIVE_POSTING_AUTHORITY || getSetting('hive_enabled') !== '1') return json({ error: 'Hive posting access is disabled' }, 403)
          const fwBlock = requireChainSupport('hive')
          if (fwBlock) return fwBlock
          if (path === '/hive/posting-authority' && method === 'POST') {
            if (reqBody?.change === 'dedicate') {
              const { DEDICATE_UNSUPPORTED_MESSAGE } = await import('./hive-posting-authority')
              return json({ error: DEDICATE_UNSUPPORTED_MESSAGE, firmwareSupportsDedicate: false }, 501)
            }
            if (reqBody?.change !== 'revoke' || typeof reqBody.account !== 'string') return json({ error: 'Expected a Hive posting revocation' }, 400)
            if (!callbacks?.onSigningRequest) return json({ error: 'Posting access requires a local approval' }, 503)
          }
        }

        // Hive message and operation signing need firmware 7.17.0; older
        // firmware has only HiveSignTx. Refuse before the approval window.
        if (method === 'POST' && (path === '/hive/sign-message' || path === '/hive/sign-operations')) {
          auth.requireAuth(req)
          const fw = engine.getDeviceState().firmwareVersion
          if (!firmwareSupportsHiveOperations(fw)) {
            return json({ error: `Hive ${path === '/hive/sign-message' ? 'message' : 'operation'} signing requires firmware ≥ ${HIVE_OPERATIONS_MIN_FIRMWARE} (device has ${fw ?? 'unknown'})` }, 501)
          }
        }

        // Older firmware ignores two fields without an error: the memo of an XRP payment and the coin of a
        // THORChain transfer (it signs RUNE). Refuse before the approval window.
        if (method === 'POST' && path === '/xrp/sign-transaction') {
          auth.requireAuth(req)
          try { assertXrpMemoSupported(reqBody?.tx?.value?.memo, engine.getDeviceState().firmwareVersion) }
          catch (error: any) { return json({ error: error.message }, 501) }
        }
        if (method === 'POST' && path.startsWith('/thorchain/sign-amino-')) {
          auth.requireAuth(req)
          const fw = engine.getDeviceState().firmwareVersion
          const messages = [reqBody?.signDoc?.msgs || reqBody?.signDoc?.msg || []].flat()
          const coins = messages.flatMap((message: any) => message?.value?.amount ?? [])
          if (coins.some((coin: any) => coin?.denom && coin.denom !== 'rune') && versionCompare(fw ?? '0', THORCHAIN_BANK_TOKEN_MIN_FW) < 0) {
            return json({ error: `KeepKey firmware ${fw ?? 'unknown'} can only sign RUNE transfers on THORChain. Nothing was signed.` }, 501)
          }
        }

        // Discovery and preparation never acquire the device or grant approval.
        // The existing raw transaction endpoint always keeps exact-byte semantics.
        if (path === '/solana/two-step' && method === 'GET') {
          const resp = json(solanaRestSupport(solanaContext()))
          resp.headers.set('Cache-Control', 'no-store')
          return resp
        }
        if (path === '/solana/two-step/prepare' && method === 'POST') {
          auth.requireAuth(req)
          if (!solanaRestSupport(solanaContext()).available) return json({ error: 'Two-step SOL review unavailable' }, 409)
          try {
            return json(await solanaTransferReviews.prepare(reqBody, solanaContext))
          } catch (error) {
            if (error instanceof HttpError || error instanceof WalletSessionChangedError) throw error
            return json({ error: 'Could not verify the native SOL transfer, network and fee' }, 400)
          }
        }
        if (path === '/solana/sign-transfer-two-step' && method === 'POST') {
          auth.requireAuth(req)
          if (!callbacks?.onSigningRequest) return json({ error: 'Local signing review unavailable' }, 503)
        }

        // Reject malformed, expired or already signed orders before touching the device.
        if (method === 'POST' && path === '/solana/sign-transaction') {
          auth.requireAuth(req)
          if (!callbacks?.onSigningRequest) return json({ error: 'Local signing review unavailable' }, 503)
          const body = await parseRequest(req.clone(), S.SolanaSignRequest)
          const wire = Buffer.from(body.raw_tx, 'base64')
          order = readJupiterZOrder(Uint8Array.from(wire))
          requireLiveOrder(order)
          try {
            validateSolanaV1SigningRequest(wire, engine.getDeviceState().firmwareVersion, body)
            if (order) {
              if (body.schema || body.lutProof || body.certificate || body.x402) {
                throw new Error('JupiterZ orders require the original transaction without extra signing metadata')
              }
              checkJupiterZRequest(Uint8Array.from(wire), order, order.taker, pickAddressNList(body, DEFAULT_SOLANA_ADDRESS_N), false)
              timingId = crypto.randomUUID()
              markOrder('received')
              // Bound the device queue and cancel only this request's lease.
              const remaining = order.expiresAt - Date.now()
              if (remaining < 0x7fffffff) {
                orderSignal = AbortSignal.any([req.signal, AbortSignal.timeout(Math.max(1, remaining))])
                orderSignal.addEventListener('abort', cancelOwnedDevice, { once: true })
                req.signal.removeEventListener('abort', cancelOwnedDevice)
              }
            }
          } catch (error: any) {
            return json({ error: error.message }, 400)
          }
        }

        // A caller-supplied Hive header that can never be signed (partial, out
        // of range, expired, too far ahead) is refused before the approval
        // window opens, so the user is not asked to approve a doomed request.
        if (method === 'POST' && path === '/hive/sign-operations' && reqBody && typeof reqBody === 'object') {
          auth.requireAuth(req)
          const { exactHiveHeader } = await import('./txbuilder/hive-ops')
          try { exactHiveHeader(reqBody) }
          catch (error: any) { return json({ error: error?.message || 'Invalid Hive header' }, 400) }
        }

        // Monero: auth, then 501 while XMR is off, before the approval card,
        // the device lease or any wallet call.
        if (path.startsWith('/monero/')) {
          auth.requireAuth(req)
          moneroWallet()
        }

        // ═══════════════════════════════════════════════════════════════
        // SIGNING APPROVAL GATE — auth required, then user must approve
        // ═══════════════════════════════════════════════════════════════
        if (method === 'POST' && SIGNING_ROUTES.has(path) && callbacks?.onSigningRequest) {
          auth.requireAuth(req)

          // Pre-approval payload validation. Some clients (and our own
          // discovery code) POST `{}` to signing endpoints to probe which
          // methods the wallet supports. Without this short-circuit every
          // probe pops an approval dialog with nothing to sign, which spams
          // the user and hides the real request. Reject empties with 400
          // before the approval flow runs.
          //
          // We look for *any* payload field that indicates this is a real
          // signing attempt. The permissive "has any of these keys" check
          // is intentional — the per-chain handlers below will run the
          // full schema validation, we just need to avoid gating on empty.
          //
          // Keys are taken from schemas.ts so the check mirrors the actual
          // wire contract each handler parses. When a new sign route is
          // added to SIGNING_ROUTES, add its required-any list here (or
          // extend the prefix match for route families that share a schema).
          let probeCheckBody: any
          try {
            probeCheckBody = await req.clone().json()
          } catch {
            probeCheckBody = null
          }
          const requiredAny = requiredSigningFields(path)
          if (requiredAny && (!probeCheckBody || typeof probeCheckBody !== 'object')) {
            console.warn(`[REST] ${path} probe rejected: body is not an object`)
            return json({ error: 'Empty or invalid signing payload' }, 400)
          }
          if (requiredAny && !requiredAny.some((k) => probeCheckBody[k] !== undefined)) {
            console.warn(
              `[REST] ${path} probe rejected: missing all of`, requiredAny,
              'keys seen:', Object.keys(probeCheckBody || {}),
            )
            return json({ error: `Missing signing payload — expected one of: ${requiredAny.join(', ')}` }, 400)
          }

          // A UTXO request the handler would refuse (schema: paths, multisig
          // cosigner suffixes, shape) is refused here with the handler's own
          // 400, before the wallet is unlocked or the approval card opens, so
          // the user is never asked to approve a request that cannot be signed.
          // Runs after the probe check above, so an empty body keeps that
          // distinctive gate error (rest-sign-gating.test.ts relies on it).
          // Multisig while the feature is off keeps its 403 and its "enable it"
          // hint, ahead of the schema, as it had before this check existed.
          if (path === '/utxo/sign-transaction') {
            if (hasMultisigSigningData(probeCheckBody) && !btcMultisigEnabled(getSetting)) {
              // This gate runs before device access. Keep the policy refusal
              // in the audit log while preserving passphrase-wallet privacy.
              if (!engine.isPassphraseWallet) {
                const { deviceId, firmwareVersion } = engine.getDeviceState()
                const draft = observeSigningInfo({
                  id: crypto.randomUUID(), method: path, appName: resolveAppInfo().appName,
                  rawRequestBody: probeCheckBody, firmwareVersion,
                })
                if (draft) {
                  const observation = insertClearSignObservation(draft, { deviceId, source: 'rest-api' })
                  finalizeClearSignObservation(observation.id, 'policy-blocked', 'btc-multisig-disabled')
                }
              }
              throw new HttpError(403, BTC_MULTISIG_DISABLED)
            }
            const parsed = S.UtxoSignTransactionRequest.safeParse(probeCheckBody)
            if (!parsed.success) return json({ error: validationErrorMessage(parsed.error) }, 400)
            validatedUtxoRequest = parsed.data
          }

          // Zcash shielded sends: the feature flag, firmware and body checks the
          // handler would refuse with, run before the card opens.
          if (ZCASH_SEND_ROUTES.has(path)) {
            if (getSetting('zcash_privacy_enabled') !== '1') return json({ error: 'Zcash privacy feature is disabled' }, 403)
            const zcashDef = CHAINS.find(c => c.id === 'zcash-shielded')
            if (!zcashDef || !isChainSupported(zcashDef, engine.getDeviceState().firmwareVersion)) {
              return json({ error: `Zcash requires firmware >= ${zcashDef?.minFirmware ?? 'unknown'}` }, 503)
            }
            const invalid = zcashShieldedRequestError(path, probeCheckBody)
            if (invalid) return json({ error: invalid }, 400)
          }

          // A Monero send signs only a review prepared over this API; the card shows that review.
          if (path === MONERO_SEND_ROUTE) {
            if (typeof probeCheckBody.prepareId !== 'string' || probeCheckBody.prepareId !== moneroReview?.prepareId) {
              return json({ error: 'No Monero send is prepared under this prepareId (it expired or a newer one replaced it); call /monero/prepare-send again' }, 409)
            }
            moneroSendReview = moneroReview
          }

          if (path === '/solana/sign-transfer-two-step') {
            try {
              solanaTransfer = solanaTransferReviews.claim(probeCheckBody, solanaContext)
            } catch (error) {
              if (error instanceof HttpError || error instanceof WalletSessionChangedError) throw error
              return json({ error: 'Invalid or expired SOL transfer. Prepare a new review.' }, 409)
            }
          }
          const gateWallet = await requireWallet(engine)
          requireLiveOrder(order)
          markOrder('device ready')
          checkSolanaSwapSession?.()

          if (path === '/eth/sign-transaction') {
            const body = await parseRequest(req.clone(), S.EthSignTransactionRequest)
            preparedEvm = await prepareRestEvmTransaction(body, gateWallet, from => findEthAddressNList(gateWallet, auth, from))
          }

          // The signing key of a message or amino request must be this wallet's
          // (cached, or one of its first 5 accounts) before the card opens, not
          // found missing after the user approved.
          const aminoChain = path.match(/^\/(cosmos|osmosis|thorchain|mayachain)\/sign-amino/)?.[1] as CosmosAminoChain | undefined
          const signer = path === '/eth/sign' ? probeCheckBody.address : aminoChain ? probeCheckBody.signerAddress : undefined
          if (typeof signer === 'string' && signer) {
            if (aminoChain) await findCosmosAddressNList(gateWallet, auth, aminoChain, signer)
            else await findEthAddressNList(gateWallet, auth, signer)
          }

          const { appName, paired: appPaired, origin: appOrigin } = resolveAppInfo()
          const id = crypto.randomUUID()
          const signingInfo: SigningRequestInfo = { id, method: path, appName, appPaired, ...(appPaired ? { appOrigin } : {}) }
          if (path === '/hive/posting-authority') {
            const { prepareHiveRevocation } = await import('./hive-posting-review')
            const { PostingAuthorityError } = await import('./hive-posting-authority')
            try {
              postingReview = await prepareHiveRevocation(id, reqBody.account, gateWallet, () => {
                assertSession(gateWallet)
                if (getSetting('hive_enabled') !== '1') throw new PostingAuthorityError(403, 'Hive is disabled')
              })
            } catch (error) {
              if (error instanceof PostingAuthorityError) return json({ error: error.message }, error.status)
              throw error
            }
            signingInfo.hivePostingReview = postingReview.review
            signingInfo.chain = 'hive'
            signingInfo.from = '@' + postingReview.review.account
          }
          // Device state is already cached by the engine and does not initiate
          // USB traffic. Certified metadata must be resolved before approval,
          // so establish firmware capability before building the preview.
          signingInfo.firmwareVersion = engine.getDeviceState().firmwareVersion

          // Try to extract useful details from the body without consuming it
          // (we'll parse body again in the handler below — Bun caches it)
          try {
            const preview = solanaTransfer?.transfer ?? preparedEvm?.preview ?? validatedSwapPreview ?? validatedUtxoRequest ?? await req.clone().json() as any
            signingInfo.chain = path.split('/')[1] // e.g. "eth", "cosmos"
            signingInfo.rawRequestBody = preview    // full payload for UI transparency

            if (!solanaTransfer && path !== '/solana/sign-transaction') console.log(`[REST] Signing request ${path}:`, JSON.stringify(preview, null, 2))

            if (path === '/eth/sign-typed-data') {
              // EIP-712: address + typedData structure (no from/to/value/data)
              signingInfo.from = preview.address
              signingInfo.chainId = normalizeEvmChainId(preview.typedData?.domain?.chainId)
              if (preview.typedData) {
                signingInfo.typedDataDecoded = decodeEIP712(preview.typedData, preview.address)
                await addSeaportCreatorFee(signingInfo)
                await Promise.all([addSeaportItemContracts(signingInfo), addTokenDecimals(signingInfo)])
                signingInfo.recognizedSpender = recognizedTypedDataSpender(signingInfo.typedDataDecoded, signingInfo.chainId)
                // Same gate as WalletConnect eth_signTypedData_v4.
                applyTypedDataSigningGate(signingInfo, preview.typedData, engine.getDeviceState().firmwareVersion)
                // 7.17+: the ClearSign service's definition for this document,
                // fetched and checked now so the card and report describe it;
                // the sign handler sends exactly this one.
                const { firmwareVersion, capabilities } = engine.getDeviceState()
                await attachErc7730TypedDefinition(signingInfo, preview.typedData, firmwareVersion, capabilities, preview.address)
              }
            } else if (path === '/eth/sign') {
              // EIP-191 personal_sign: body is { address, addressNList, message }.
              signingInfo.from = preview.address
              signingInfo.ethMessageDecoded = ethMessagePreview(preview.address, preview.message)
            } else if (path === '/ton/sign-transaction') {
              // raw_tx is a hash the device signs blind. to_address/amount are
              // shown only when they, seqno and expire_at hash to it; fields
              // that hash to something else are refused before the card.
              const parsed = S.TonSignRequest.safeParse(preview)
              if (!parsed.success) throw new HttpError(400, validationErrorMessage(parsed.error))
              const check = checkTonTransfer(parsed.data)
              if (check.kind === 'mismatch') throw new HttpError(400, `TON transfer fields do not match raw_tx: ${check.reason}`)
              applyTonSigningPreview(signingInfo, check)
            } else if (path === '/tron/sign-transaction') {
              // Only raw_tx is signed. The optional to_address/amount side
              // channel is untrusted, even if it looks like a useful preview.
              applyTronSigningPreview(signingInfo, preview.raw_tx, signingInfo.firmwareVersion)
            } else if (path === '/solana/sign-message') {
              const raw = typeof preview.message === 'string' ? preview.message : ''
              const messageEncoding = /^[0-9a-fA-F]+$/.test(raw) ? 'hex' : 'base64'
              const addressNList = pickAddressNList(preview, DEFAULT_SOLANA_ADDRESS_N)
              const claimedSigner = typeof preview.pubkey === 'string'
                ? preview.pubkey
                : typeof preview.address === 'string'
                  ? preview.address
                  : undefined
              let actualSigner = formatAddressNPath(addressNList)
              try {
                const wallet = await requireWallet(engine)
                const derived = await wallet.solanaGetAddress({ addressNList, showDisplay: false })
                const derivedSigner = typeof derived === 'string' ? derived : derived?.address
                if (derivedSigner) actualSigner = derivedSigner
                const changed = solanaSignerChangedError(claimedSigner, derivedSigner)
                if (changed) throw new HttpError(409, changed)
              } catch (e: any) {
                if (e instanceof HttpError) throw e
                console.warn('[REST] Could not derive Solana signer for preview:', e?.message || e)
              }
              signingInfo.chain = 'solana'
              signingInfo.from = actualSigner
              signingInfo.data = raw
              signingInfo.solanaMessageDecoded = buildSolanaMessageDecodedInfo(raw, {
                // Match hdwallet's SolanaSignMessage string coercion exactly:
                // hex strings sign hex bytes, everything else signs base64 bytes.
                encoding: messageEncoding,
                signer: actualSigner,
              })
              // Plain text without the signer's key cannot be a transaction, and
              // firmware with solana_rawMessageIsPlainText signs it without
              // AdvancedMode. Older firmware refuses it with a clear policy error.
              const plainText = signingInfo.solanaMessageDecoded.plainText === true
              signingInfo.needsBlindSigning = !plainText
              signingInfo.requiresAdvancedMode = !plainText
            } else if (path === '/solana/sign-transfer-two-step' && solanaTransfer) {
              solanaTransfer.checkSession()
              const transfer = solanaTransfer.transfer
              const derived = await gateWallet.solanaGetAddress({ addressNList: [...transfer.address_n], showDisplay: false })
              if ((typeof derived === 'string' ? derived : derived?.address) !== transfer.owner) {
                throw new HttpError(409, 'The prepared transfer belongs to a different SOL account')
              }
              signingInfo.from = transfer.owner
              signingInfo.to = transfer.recipient
              signingInfo.value = transfer.lamports + ' lamports'
              signingInfo.solanaDecoded = await buildSolanaDecodedInfo(
                transfer.raw_tx, createRpcAltFetcher(solanaContext().endpoint), signingInfo.firmwareVersion,
              )
              applySolanaSigningGates(signingInfo, transfer.raw_tx, signingInfo.firmwareVersion)
              if (signingInfo.needsBlindSigning || signingInfo.requiresAdvancedMode || signingInfo.firmwareCannotSign ||
                signingInfo.requiresBlindSigningConsent || !signingInfo.solanaDecoded) {
                throw new HttpError(400, 'SOL transfer requires native device review')
              }
              signingInfo.clearSignReport = solanaTransfer.report
              solanaTransfer.checkSession()
            } else if (path === '/solana/sign-transaction') {
              const firmwareVersion = engine.getDeviceState().firmwareVersion
              // Solana clear-signing: parse the transaction message, resolve ALTs,
              // decode each instruction via the pioneer-discovery program
              // registry. Best-effort — a parse/ALT-RPC failure surfaces an
              // explicit warning in the UI rather than silently falling
              // back to an unflagged simple-transfer dialog.
              let solanaSimulation: Awaited<ReturnType<typeof simulateSolanaEffects>> | undefined
              if (typeof preview.raw_tx === 'string') {
                const endpoint = getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT
                try {
                  signingInfo.solanaDecoded = await buildSolanaDecodedInfo(
                    preview.raw_tx,
                    createRpcAltFetcher(endpoint),
                    firmwareVersion,
                  )
                } catch (e: any) {
                  const errName = e?.name || 'Error'
                  const errMsg = e?.message || String(e)
                  signingInfo.solanaDecodeError = `${errName}: ${errMsg}`
                  if (order) throw new HttpError(400, 'Could not decode the original JupiterZ order')
                }
                markOrder('decode')
                requireLiveOrder(order)
                const addressNList = pickAddressNList(preview, DEFAULT_SOLANA_ADDRESS_N)
                const wallet = gateWallet
                const derived = await wallet.solanaGetAddress({ addressNList, showDisplay: false })
                assertSession(wallet)
                const owner = typeof derived === 'string' ? derived : derived?.address
                if (!owner || !isSolanaWireSigner(preview.raw_tx, owner) || (order && order.taker !== owner)) {
                  throw new HttpError(400, order ? 'Selected account must be the JupiterZ order taker' : 'Selected account must be a unique required Solana signer')
                }
                signingInfo.from = reviewedSolanaSigner = owner
                reviewedSolanaWallet = wallet
                if (order) {
                  markOrder('signer')
                  signingInfo.jupiterZBuildMatched = jupiterZBuildMatched(engine.getCachedFeaturesSnapshot?.())
                  const simulation = await simulateOrder(preview.raw_tx, order, endpoint, getSetting('offline_mode') === '1', true)
                  markOrder('simulation ' + simulation.effects.status)
                  if (simulation.effects.status === 'revert') {
                    throw new HttpError(409, 'The original JupiterZ order failed simulation. Request a fresh quote.', { code: 'SOLANA_ORDER_REVERTED' })
                  }
                  solanaSimulation = simulation.effects
                  signingInfo.simulatedOutflow = simulation.holdings
                } else {
                  solanaSimulation = await simulateSolanaEffects(preview.raw_tx, owner, endpoint)
                }
                assertSession(wallet)
              } else {
                throw new HttpError(400, 'missing raw_tx payload')
              }
              // Dapps rarely send certified material. Before approval, ask the
              // ClearSign service to recognize the exact bytes; a complete
              // certified envelope is decoded and verified by the device, so it
              // needs neither one-shot consent nor AdvancedMode. No match or an
              // unavailable service keeps the opaque path unchanged: the device
              // refuses an opaque transaction unless the AdvancedMode policy is
              // on (fsm_msgSolanaSignTx, "Enable AdvancedMode to blind-sign").
              const capabilities = engine.getDeviceState().capabilities
              const certifiedProof = await applyRestSolanaSigningGates(
                signingInfo,
                preview,
                firmwareVersion,
                capabilities,
              )
              if (certifiedProof && typeof preview.raw_tx === 'string') {
                activeSolanaCertified = { rawTx: preview.raw_tx, proof: certifiedProof }
                // The device decodes this call from the certified schema. The
                // sign handler refuses if that material is gone at sign time.
                signingInfo.deviceClearSigns = true
                // What the delegate's signature actually covers — the program
                // id, the instruction name and the argument layout — read back
                // from the reviewed entry the envelope was checked against, so
                // the overlay shows the same values the device will.
                signingInfo.solanaCertified = describeCertifiedSolanaTransaction(preview.raw_tx, certifiedProof, {
                  firmwareVersion: signingInfo.firmwareVersion, signerAddress: signingInfo.from,
                  maxLutAccounts: certifiedSolanaLutMax(capabilities), allowGuardedSchema: supportsGuardedSolanaSchema(capabilities),
                })
              }
              // The report card takes its level from what the device will show,
              // so it is built once the gates and the certified lookup are in.
              if (solanaSimulation) {
                try {
                  const decodedFindings = solanaDecodedReportFindings(signingInfo.solanaDecoded)
                  signingInfo.clearSignReport = buildClearSignReport({
                    ...solanaSigningVerdict(signingInfo, solanaSimulation, Boolean(certifiedProof), {
                      source: preview.schema ? (preview.certificate ? 'certified' : 'runtime') : 'none',
                      authenticated: false,
                      format: preview.schema ? 'KKSOLSC1' : undefined,
                      ...(order ? { label: 'JupiterZ order', expiresAt: order.expiresAt } : {}),
                    }),
                    simulation: solanaSimulation,
                    hostFindings: decodedFindings.findings,
                    hostLimitations: decodedFindings.limitations,
                  })
                } catch (e: any) {
                  if (order) throw new HttpError(409, 'Cannot verify the original JupiterZ report')
                  console.warn('[REST] Solana effect report failed:', e?.message || e)
                }
              }
              // Every gate above is now decided. The simulation runs last, on
              // purpose: it is an estimate from an RPC this computer chose, so
              // it may add an answer ("you would be left holding X") but must
              // never relax needsBlindSigning, requiresAdvancedMode,
              // requiresBlindSigningConsent or deviceClearSigns.
              if (!order && typeof preview.raw_tx === 'string') {
                signingInfo.simulatedOutflow = await simulateSolanaHoldings(
                  preview.raw_tx,
                  signingInfo.solanaDecoded,
                  {
                    endpoint: getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT,
                    owner: signingInfo.from,
                    // The identities the certified description established —
                    // NOT certifiedProof.tokenInfo. Nothing on this computer
                    // verifies the delegate's attestation, so a ticker is only
                    // rendered where that attestation and the reviewed catalog
                    // entry's own pin agree, and the description above is where
                    // that comparison happens. Passing the attestation straight
                    // through put an unchecked symbol and an unchecked decimal
                    // point on the holdings line.
                    verifiedTokens: certifiedTokenIdentities(signingInfo.solanaCertified),
                    offline: getSetting('offline_mode') === '1',
                  },
                )
              }
            } else if (
              path === '/tron/sign-message'
              || path === '/ton/sign-message'
              || path === '/solana/sign-offchain-message'
            ) {
              // Message / off-chain signing. Decode the payload to text so the
              // overlay shows what's actually being signed (mirrors /eth/sign),
              // rendered via the generic message section. is_text defaults to
              // true (UTF-8); is_text=false carries raw hex which we try to
              // decode to text, falling back to the raw hex in the UI.
              const isText = preview.is_text !== false
              const raw = typeof preview.message === 'string' ? preview.message : ''
              let messageText: string | undefined
              let isUtf8Text = false
              if (isText) {
                messageText = raw
                isUtf8Text = true
              } else {
                // is_text=false carries raw hex. Only treat it as a readable
                // message when it decodes to UTF-8 that is *mostly printable* —
                // otherwise valid-but-blank/control byte sequences (e.g. "00",
                // whitespace) render as an empty/ambiguous message while the
                // device signs real bytes. When not readable, leave messageText
                // undefined so the overlay forces the raw-hex view + warning.
                const hexBody = raw.startsWith('0x') ? raw.slice(2) : raw
                if (/^[0-9a-fA-F]*$/.test(hexBody) && hexBody.length % 2 === 0) {
                  try {
                    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(hexBody, 'hex'))
                    if (isMostlyPrintable(text)) {
                      messageText = text
                      isUtf8Text = true
                    }
                  } catch { /* non-UTF-8 hex — UI shows the raw hex fallback */ }
                }
              }
              const defaultPath = path.startsWith('/tron')
                ? [0x8000002C, 0x800000C3, 0x80000000, 0, 0]
                : path.startsWith('/ton')
                  ? [0x8000002C, 0x8000025F, 0x80000000]
                  : DEFAULT_SOLANA_ADDRESS_N
              signingInfo.ethMessageDecoded = {
                address: formatAddressNPath(pickAddressNList(preview, defaultPath)),
                messageRaw: raw,
                messageText,
                isUtf8Text,
                standard: path.startsWith('/tron') ? 'TIP-191'
                  : path.startsWith('/ton') ? 'Ed25519'
                    : 'Solana off-chain',
              }
            } else if (path === '/tron/sign-typed-hash') {
              // TIP-712 hash mode: only the domain + message hashes reach the
              // device — there is no structured data to decode, so this is an
              // inherently blind signature. Surface the hashes and flag it so
              // the overlay shows the blind-signing warning.
              signingInfo.needsBlindSigning = true
              signingInfo.data =
                `TIP-712 hashes (blind)\n` +
                `domainSeparator: ${preview.domain_separator_hash || '(none)'}\n` +
                `message: ${preview.message_hash || '(EIP712Domain only)'}`
            } else if (isSwapExecution) {
              // Headless swap. The on-chain tx is a plain send to the swap
              // router/inbound vault with an opaque memo carrying the intent —
              // the device can only render "send X to <addr>". Surface the swap
              // terms (in/out asset, amount, expected output, router, memo) in
              // the approval overlay so the user consents to the actual swap,
              // not just an opaque transfer. Contract/memo routes retain their
              // conservative blind-sign prediction until the tx is built.
              signingInfo.chain = (preview.fromChainId || preview.fromCaip || '').toString().split('/')[0]
              signingInfo.from = preview.fromAddressOverride
              signingInfo.swapOutput = {
                asset: preview.toCaip,
                expectedOutput: preview.expectedOutput == null ? undefined : String(preview.expectedOutput),
                network: CHAINS.find(chain => chain.id === preview.toChainId)?.coin || preview.toChainId,
                recipient: preview.toAddressOverride,
              }
              signingInfo.to = preview.router || preview.inboundAddress
              signingInfo.value = `${preview.amount} (${preview.fromCaip})`
              const nativeEvmDeposit = /^eip155:\d+\/slip44:60$/.test(preview.fromCaip)
                && preview.relayTx?.isDepositChannel === true && preview.relayTx.data === '0x'
                && !preview.relayTx.serializedTx
              // An empty-data native deposit has no contract calldata to
              // blind-sign. Cross-chain intent remains explicit in this card;
              // actual signing still enforces transaction-specific policy.
              signingInfo.needsBlindSigning = nativeEvmDeposit ? undefined : true
              const swapper = preview.swapper || preview.integration || 'swap'
              signingInfo.data =
                `Swap via ${swapper}\n` +
                `send: ${preview.amount} ${preview.fromCaip}\n` +
                `to (router/inbound): ${preview.router || preview.inboundAddress}\n` +
                `expected out: ${preview.expectedOutput} ${preview.toCaip}\n` +
                `memo: ${preview.memo || '(none)'}`
            } else if (ZCASH_SEND_ROUTES.has(path)) {
              Object.assign(signingInfo, zcashSigningPreview(path, preview))
            } else if (path === MONERO_SEND_ROUTE) {
              Object.assign(signingInfo, moneroSigningPreview(moneroSendReview!))
            } else if (path === '/hive/sign-transfer') {
              // amount is integer milli-units (1.000 HIVE = 1000): shown the way
              // the device shows it ("Send 1.5 HIVE to @bob?").
              signingInfo.from = preview.from
              signingInfo.to = preview.to
              if (Number.isSafeInteger(preview.amount)) {
                signingInfo.value = `${bnFormat(BigInt(preview.amount), 3)} ${preview.asset_symbol === 'HBD' ? 'HBD' : 'HIVE'}`
              }
            } else {
              signingInfo.from = preview.from || preview.signerAddress
              // Only fields the signer reads: elsewhere a top-level to/value is
              // unsigned and an app could invent it.
              if (path === '/xrp/sign-transaction') {
                const drops = String(preview.payment?.amount ?? '')
                signingInfo.to = preview.payment?.destination
                signingInfo.value = /^\d+$/.test(drops) ? bnFormat(BigInt(drops), 6) : undefined
              } else if (path.startsWith('/eth/')) {
                signingInfo.to = preview.to
                signingInfo.value = preview.value
              }
              // Browser-extension callers send hex ("0x2105"); normalize EVM ids
              // once. Other routes keep their own id (e.g. "cosmoshub-4").
              const rawChainId = preview.chainId || preview.chain_id
              signingInfo.chainId = path.startsWith('/eth/') ? normalizeEvmChainId(rawChainId) : rawChainId
              signingInfo.data = preview.data   // full data — UI handles display

              // Clear-signing: decode calldata locally (vendored, no network) for
              // the UI, and gate blind-signing off what the FIRMWARE clear-signs
              // natively or a 7.16 KeepKey-certified schema covers. Shared with
              // POST /clearsign/report so both surfaces judge the same bytes alike.
              await prepareEvmTxSigningInfo(signingInfo, preview, engine.getDeviceState().firmwareVersion, engine.getDeviceState().capabilities)
              // REST EVM transactions have already verified the address on the device.
              // Other previews may only associate an account with a known path.
              const nList = preview.addressNList || preview.address_n_list
              let account: string | undefined = String(preview.from || '')
              if (!preparedEvm && nList) try { if (JSON.stringify(auth.getAccount(account).addressNList) !== JSON.stringify(nList)) account = undefined } catch { account = undefined }
              // The ERC-7730 description reads @.from and "(this wallet)" off the matched key only.
              if (signingInfo.erc7730Description && account !== signingInfo.from) {
                const described = describeErc7730Call(signingInfo.erc7730!.definitions[0].envelope, {
                  chainId: signingInfo.chainId as number, to: preview.to, data: preview.data, value: preview.value,
                  firmwareVersion: engine.getDeviceState().firmwareVersion,
                }, signingInfo.erc7730!.definitions)
                if (described) signingInfo.erc7730Description = described
                else delete signingInfo.erc7730Description
              }
              const contractFacts = addContractFacts(signingInfo, engine.isPassphraseWallet ? undefined : engine.getDeviceState().deviceId, account)
              if (preparedEvm) {
                const tx = preparedEvm.tx
                const chainIdNum = tx.chainId
                const simulation = await simulateEvmEffects({
                  chainId: tx.chainId, from: tx.from, to: tx.to, data: tx.data, value: tx.value,
                  gas: tx.gasLimit, gasPrice: tx.gasPrice, maxFeePerGas: tx.maxFeePerGas,
                  maxPriorityFeePerGas: tx.maxPriorityFeePerGas, nonce: tx.nonce,
                }, getEvmSimulationEndpoint(chainIdNum))
                const universalRouterFindings = await uniswapReportFindingsWithState(
                  preview.data, chainIdNum, preview.to, preview.from, getEvmSimulationEndpoint(chainIdNum),
                )
                // The overlay's verdict; the in-app swap card uses the same one.
                signingInfo.clearSignReport = buildClearSignReport({
                  ...evmSigningVerdict(signingInfo, preview, simulation, universalRouterFindings.complete),
                  simulation,
                  hostFindings: universalRouterFindings.findings,
                  hostLimitations: universalRouterFindings.limitations,
                  definitionReview: signingInfo.certifiedEvmSchema?.definitionReview,
                  // Separate from clearsign: a human rating of the contract, app-only.
                  rating: await findContractRating(chainIdNum, String(preview.to || ''), measureLiveDeployment),
                })
              }
              await contractFacts
            }
          } catch (e: any) {
            if (e instanceof HttpError || path === '/solana/sign-transaction' || solanaTransfer || preparedEvm || validatedUtxoRequest || validatedSwapPreview) throw e
            console.warn('[REST] Signing preview extraction failed:', e?.message || e)
          }

          // Check device AdvancedMode policy before presenting to user.
          // ONLY use cached features — never call getFeatures() here because
          // if the device is PIN-locked it triggers a PIN_REQUEST that races
          // with the signing approval overlay.
          try {
            const now = Date.now()
            if (featuresCache && (now - featuresCache.timestamp) < FEATURES_TTL_MS) {
              const features = featuresCache.data
              const policies: any[] = features?.policiesList || features?.policies || []
              const advPol = policies.find((p: any) => (p.policyName || p.policy_name) === 'AdvancedMode')
              signingInfo.advancedModeEnabled = advPol?.enabled ?? false
              // Pass firmware version so UI can gate blind-signing warnings (7.14.0+)
              if (features?.majorVersion) {
                signingInfo.firmwareVersion = `${features.majorVersion}.${features.minorVersion}.${features.patchVersion}`
                if (path === '/eth/sign-typed-data' && versionCompare(signingInfo.firmwareVersion, '7.15.0') >= 0) {
                  // 7.15+ uses the device-driven structured EIP-712 stream;
                  // these requests are not blind and do not require AdvancedMode.
                  signingInfo.needsBlindSigning = false
                  signingInfo.requiresAdvancedMode = false
                }
              }
            }
          } catch (e: any) {
            console.warn('[rest-api] Failed to read AdvancedMode policy:', e?.message || e)
          }
          // Firmware 7.15+ owns EIP-712 traversal and requests every struct and
          // leaf it hashes. This capability comes from cached engine state even
          // when the separate features/policy cache has not yet been populated.
          if (path === '/eth/sign-typed-data' && supportsCertifiedClearSign(signingInfo.firmwareVersion)) {
            signingInfo.needsBlindSigning = false
            signingInfo.requiresAdvancedMode = false
          }
          // Typed data gets a report level the way a transaction does.
          if (path === '/eth/sign-typed-data') signingInfo.clearSignReport = buildTypedDataReport(signingInfo)
          // Name the runtime provider the sign handler will ask, on the card,
          // before approval: its description is fetched only after approval,
          // and the handler attaches one only from the key named here.
          if (preparedEvm) {
            await nameProviderOnCard(signingInfo, preparedEvm.preview.txMetadata)
            assertSession(preparedEvm.wallet)
          }

          // Track before waiting so rejection, timeout, or a malformed approval
          // decision still dismisses the Vault overlay in the request finally.
          activeSigningId = id
          if (!engine.isPassphraseWallet && (path === '/eth/sign-transaction' || path === '/eth/sign-typed-data' || path === '/solana/sign-transaction' || solanaTransfer)) {
            const report = signingInfo.clearSignReport
            let draft = path === '/eth/sign-transaction'
              ? observeEvmCall({
                  chainId: Number(signingInfo.chainId || 1), to: signingInfo.to, data: signingInfo.data,
                  source: report?.descriptor.source,
                  hostDecoded: Boolean(signingInfo.calldataDecoded),
                  simulated: report?.simulation.status === 'success',
                  simulationStatus: report?.simulation.status,
                  exposureClass: classifyEffectExposure(report?.simulation),
                  definitionResolution: report?.descriptor.resolution,
                })
              : path === '/eth/sign-typed-data' && probeCheckBody?.typedData
                ? observeEvmTypedData({
                    typedData: probeCheckBody.typedData,
                    chainId: Number(signingInfo.chainId || 1),
                    hostDecoded: Boolean(signingInfo.typedDataDecoded),
                    ...(report?.descriptor.source === 'erc7730' ? { source: 'erc7730' as const } : {}),
                  })
              : solanaTransfer
                ? observeRestSolanaSigningPreview(solanaTransfer.transfer.raw_tx, signingInfo)
              : path === '/solana/sign-transaction' && typeof probeCheckBody?.raw_tx === 'string'
                ? observeRestSolanaSigningPreview(probeCheckBody.raw_tx, signingInfo)
                : undefined
            if (draft) {
              // An ERC-7730 definition reaches P4 only when the device accepts
              // it (authenticateClearSignObservation); until then the host level.
              if (!solanaTransfer && path !== '/solana/sign-transaction' && report && report.descriptor.source !== 'erc7730') {
                draft.protectionLevel = report.protectionLevel
              }
              activeClearSignObservationId = insertClearSignObservation(draft, {
                deviceId: engine.getDeviceState().deviceId,
                source: 'rest-api',
              }).id
              if (!order) void auditUnknownClearSignShape(draft, {
                evm: getEvmSimulationEndpoint(Number(draft.shape.chainId || 1)),
                solana: getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT,
              })
            }
          } else if (!engine.isPassphraseWallet && !isSwapExecution) {
            // Every other route: messages, and transactions that are not EVM or
            // Solana. A headless swap is recorded per signature (vault-swap).
            const draft = observeSigningInfo(signingInfo, probeCheckBody?.signDoc?.msgs)
            if (draft) activeClearSignObservationId = insertClearSignObservation(draft, {
              deviceId: engine.getDeviceState().deviceId,
              source: 'rest-api',
            }).id
          }
          if(path === '/utxo/sign-transaction' && hasMultisigSigningData(probeCheckBody) && !btcMultisigEnabled(getSetting)) {
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'policy-blocked', 'btc-multisig-disabled')
            throw new HttpError(403,BTC_MULTISIG_DISABLED)
          }
          checkSolanaSwapSession?.()
          if (reviewedSolanaWallet) assertSession(reviewedSolanaWallet)
          markOrder('approval')
          const approval = order
            ? await awaitSolanaApproval(order, req.signal, signal => callbacks.onSigningRequest(signingInfo, signal))
            : await callbacks.onSigningRequest(signingInfo, req.signal)
          if (!approval.approved) {
            if (activeClearSignObservationId) finalizeClearSignObservation(
              activeClearSignObservationId, approval.timedOut ? 'timed-out' : 'rejected',
            )
            if (approval.timedOut) return json({ error: 'Vault approval timed out', code: 'HOST_APPROVAL_TIMEOUT' }, 408)
            return json({ error: 'Signing rejected by user', ...(order ? { code: 'SOLANA_USER_REJECTED' } : {}) }, 403)
          }
          if (signingInfo.requiresBlindSigningConsent && !signingInfo.unverifiedOnDevice && !approval.allowBlindSigning) {
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'policy-blocked', 'blind-signing-consent')
            return json({ error: 'One-shot blind-signing consent required' }, 403)
          }
          markOrder('approved')
          // Approved — retain decoded info so handlers can pass metadata to device.
          activeSigningInfo = signingInfo
          deviceWorkStart = Date.now()
          activeAllowBlindSigning =
            signingInfo.requiresBlindSigningConsent === true
            && approval.allowBlindSigning === true
        }

        // ── List paired apps (public — shows connected dApps, keys stripped) ──
        if (path === '/auth/paired-apps' && method === 'GET') {
          auth.requireAuth(req)
          const apps = auth.listPairedApps().map(({ apiKey: _k, ...safe }) => safe)
          return json({ apps, total: apps.length })
        }

        // ═══════════════════════════════════════════════════════════════
        // All remaining endpoints require auth
        // ═══════════════════════════════════════════════════════════════

        // ── ADDRESSES (9 endpoints) ──────────────────────────────────
        if (path === '/addresses/utxo' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const sd = showDisplay(body.show_display)
          const cacheKey = scopedKey(engine, 'utxo', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A trusted-display request must always reach the device. Returning
          // a cached value would silently skip the confirmation it requested.
          if (cached && !sd) return json({ address: cached })
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.btcGetAddress({
            addressNList: body.address_n,
            coin: body.coin || 'Bitcoin',
            scriptType: body.script_type,
            showDisplay: sd,
          }), { operation: 'btcGetAddress', chain: 'Bitcoin' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/cosmos' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'cosmos', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.cosmosGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'cosmosGetAddress', chain: 'Cosmos' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/osmosis' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'osmo', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.osmosisGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'osmosisGetAddress', chain: 'Osmosis' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/eth' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'eth', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.ethGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'ethGetAddress', chain: 'Ethereum' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/tendermint' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'tendermint', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.cosmosGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'cosmosGetAddress', chain: 'Cosmos' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/thorchain' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'thor', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.thorchainGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'thorchainGetAddress', chain: 'THORChain' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/mayachain' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'maya', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.mayachainGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'mayachainGetAddress', chain: 'Maya' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/xrp' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'xrp', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.rippleGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'xrpGetAddress', chain: 'XRP' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/solana' && method === 'POST') {
          auth.requireAuth(req)
          const fwBlock = requireChainSupport('solana')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'sol', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.solanaGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'solanaGetAddress', chain: 'Solana' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/tron' && method === 'POST') {
          auth.requireAuth(req)
          const fwBlock = requireChainSupport('tron')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'trx', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.tronGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
          }), { operation: 'tronGetAddress', chain: 'Tron' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/ton' && method === 'POST') {
          auth.requireAuth(req)
          const fwBlock = requireChainSupport('ton')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'ton', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result = await emuWrap(() => wallet.tonGetAddress({
            addressNList: body.address_n,
            showDisplay: sd,
            bounceable: false, // UQ prefix — safe for uninitialized wallets
          }), { operation: 'tonGetAddress', chain: 'TON' }, sd)
          const address = deviceAddress(result)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        if (path === '/addresses/hive' && method === 'POST') {
          auth.requireAuth(req)
          // Gate behind the Hive feature flag (matches RPC handlers in index.ts)
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const fwBlock = requireChainSupport('hive')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.AddressRequest)
          const cacheKey = scopedKey(engine, 'hive', body, wallet)
          const cached = addressCache.get(cacheKey)
          // A request to show the address must reach the device, never the cache.
          if (cached && !body.show_display) return json({ address: cached })
          const sd = showDisplay(body.show_display)
          await requireWallet(engine)
          const result: { publicKey: string } | null = await emuWrap(() => wallet.hiveGetPublicKey({
            addressNList: body.address_n,
            showDisplay: sd,
            coin: 'Hive',
          }), { operation: 'hiveGetPublicKey', chain: 'HIVE' }, sd)
          const address = deviceAddress(result?.publicKey)
          addressCache.set(cacheKey, address)
          auth.saveAccount(String(address), body.address_n)
          return json({ address })
        }

        // ── Browser posting key (KeepKey Client) ─────────────────────────
        // Read-only authorities by name, for the client to validate an imported
        // posting key and to show the authority diff before a change.
        if (path === '/hive/account-authorities' && method === 'GET') {
          auth.requireAuth(req)
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const name = String(url.searchParams.get('name') || '').trim().toLowerCase()
          const { lookupHiveAccount } = await import('./hive-chain')
          try {
            const account = await lookupHiveAccount(name, 'https://api.keepkey.info')
            const { FIRMWARE_ACCOUNT_UPDATE_ACCEPTS_EXTERNAL_POSTING } = await import('./hive-posting-authority')
            // What this KeepKey can do with posting: give it back (revoke) always;
            // authorize an external browser key (dedicate) only on capable firmware.
            const capabilities = { dedicatePosting: FIRMWARE_ACCOUNT_UPDATE_ACCEPTS_EXTERNAL_POSTING, revokePosting: true }
            return json(account ? { found: true, account, capabilities } : { found: false, capabilities })
          } catch (e: any) {
            return json({ error: e?.message || 'Hive lookup failed' }, /Invalid Hive account name/.test(String(e?.message)) ? 400 : 502)
          }
        }

        // Restricted CipherKeyValue: only the client's posting-key wrapping key,
        // at a fixed path. Flags are fixed by the vault, never the caller:
        // encrypting reveals nothing (no button), decrypting always asks. The
        // device mixes both flags into the derivation, so they must be the same
        // pair in both directions — which fixing them here guarantees.
        if (path === '/system/cipher-key-value' && method === 'POST') {
          auth.requireAuth(req)
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const { parseClientCipherRequest, CLIENT_CIPHER_PATH, CLIENT_CIPHER_FLAGS, PostingAuthorityError } = await import('./hive-posting-authority')
          let cipher
          try { cipher = parseClientCipherRequest(await req.json().catch(() => null)) }
          catch (e: any) { return json({ error: e?.message || 'Invalid request' }, e instanceof PostingAuthorityError ? e.status : 400) }
          const wallet = await requireWallet(engine)
          if (typeof (wallet as any).cipherKeyValue !== 'function') return json({ error: 'This KeepKey cannot encrypt key-value data' }, 501)
          const result: any = await emuWrap(() => (wallet as any).cipherKeyValue({
            addressNList: CLIENT_CIPHER_PATH,
            key: cipher.key,
            value: cipher.value,
            iv: cipher.iv,
            encrypt: !cipher.decrypt,
            ...CLIENT_CIPHER_FLAGS,
          }), { operation: 'cipherKeyValue', opLabel: cipher.decrypt ? 'Unlock browser posting key' : 'Protect browser posting key', chain: 'Hive', memo: cipher.key })
          const out = typeof result === 'string' ? Buffer.from(result, 'base64') : Buffer.from(result as Uint8Array)
          return json({ value: out.toString('hex') })
        }

        if (path === '/hive/posting-authority' && method === 'POST') {
          if (!postingReview || !activeSigningInfo) return json({ error: 'Posting review required' }, 403)
          const { PostingAuthorityError } = await import('./hive-posting-authority')
          const { HiveSubmissionUnknown } = await import('./txbuilder/hive-broadcast')
          const review = postingReview
          try {
            const result = await review.execute(activeSigningInfo, fn => emuWrap(fn, {
              operation: 'hiveSignAccountUpdate', opLabel: 'Return posting to KeepKey',
              chain: 'Hive', to: '@' + review.review.account,
            }))
            return json(result)
          } catch (error) {
            if (error instanceof PostingAuthorityError) return json({ error: error.message }, error.status)
            if (error instanceof HiveSubmissionUnknown) return json({ error: error.message, txid: error.txid, confirmed: false }, 502)
            throw error
          }
        }

        if (path === '/hive/sign-message' && method === 'POST') {
          auth.requireAuth(req)
          // Feature flag + Hive chain gate; firmware ≥ 7.17.0 is checked before approval
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const fwBlock = requireChainSupport('hive')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.HiveSignMessageRequest)
          const messageBytes = body.is_text === false
            ? Buffer.from(body.message.replace(/^0x/, ''), 'hex')
            : Buffer.from(body.message, 'utf8')
          if (messageBytes.length === 0 || messageBytes.length > 1024) {
            throw new HttpError(400, 'Hive message must be 1–1024 bytes')
          }
          // Default to the posting role — Keychain signBuffer is overwhelmingly
          // dApp login, which verifies against the account's posting authority.
          const addressNList = body.addressNList || body.address_n || hiveRolePath('posting', 0)
          const { hiveMessagePreview } = await import('./emulator-confirm-details')
          const result: SignedMessage | null = await emuWrap(() => wallet.hiveSignMessage({
            addressNList,
            message: new Uint8Array(messageBytes),
          }), { operation: 'hiveSignMessage', opLabel: 'Sign Message', chain: 'Hive', memo: hiveMessagePreview(messageBytes) })
          if (!result?.signature) throw new HttpError(500, 'Hive sign-message: device returned no signature')
          const sigBytes = result.signature instanceof Uint8Array ? Buffer.from(result.signature) : Buffer.from(String(result.signature), 'hex')
          const pubBytes = result.publicKey instanceof Uint8Array ? Buffer.from(result.publicKey) : Buffer.from(String(result.publicKey), 'hex')
          // STM encoding: 'STM' + base58(pub33 || ripemd160(pub33)[0:4])
          let stm = ''
          if (pubBytes.length === 33) {
            const { ripemd160 } = await import('@noble/hashes/ripemd160')
            const bs58 = (await import('bs58')).default
            const checksum = Buffer.from(ripemd160(pubBytes)).subarray(0, 4)
            stm = 'STM' + bs58.encode(Buffer.concat([pubBytes, checksum]))
          }
          return json({
            signature: sigBytes.toString('hex'),
            public_key: stm,
          })
        }

        if (path === '/hive/sign-operations' && method === 'POST') {
          // Live-device signed on 7.15.0-rc15 (fw 23ef39c0, EmulatorZcash): the
          // phase-1/2/3 op table round-trips, including limit_order_create /
          // limit_order_cancel — see keepkey-sdk tests/hive/phase3-ops.js.
          //
          // Released firmware carries HiveSignOperations from 7.17.0; the
          // pre-approval gate above refuses older devices.
          auth.requireAuth(req)
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const fwBlock = requireChainSupport('hive')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.HiveSignOperationsRequest)
          const { serializeHiveOpsTx, exactHiveHeader, hiveRoleOf, hiveTimeIso } = await import('./txbuilder/hive-ops')

          // A caller-supplied header is signed exactly as sent. Checked again
          // here, after approval: the user may have taken long enough for it
          // to expire, and an expired header is refused, never refreshed.
          let header
          try { header = exactHiveHeader(body) }
          catch (e: any) { throw new HttpError(400, e?.message || 'Invalid Hive header') }
          const headerSource = header ? 'caller' : 'pioneer'
          if (!header) {
            // Header (TaPoS) from Pioneer — the exact values the device signs
            // are returned to the caller so broadcast reuses the same tx.
            const pioneerBase = (callbacks?.getPioneerApiBase?.() || 'https://api.keepkey.info').replace(/\/$/, '')
            const txParams = await fetch(`${pioneerBase}/api/v1/hive/tx-params`, {
              signal: AbortSignal.timeout(20_000),
            }).then(r => r.json()) as any
            if (!txParams?.success) throw new HttpError(502, `Hive tx-params failed: ${txParams?.error || 'unknown'}`)
            header = {
              refBlockNum: txParams.refBlockNum,
              refBlockPrefix: txParams.refBlockPrefix,
              expirationUnix: txParams.expirationUnix,
              chainId: txParams.chainId,
            }
          }

          let serialized
          try {
            serialized = serializeHiveOpsTx({
              refBlockNum: header.refBlockNum,
              refBlockPrefix: header.refBlockPrefix,
              expirationUnix: header.expirationUnix,
              operations: body.operations as any,
            })
          } catch (e: any) {
            throw new HttpError(400, e?.message || 'Hive ops serialization failed')
          }

          // Role from op tier unless the caller pinned a path
          const addressNList = body.addressNList || body.address_n || hiveRolePath(serialized.tier, 0)
          const { hiveConfirmDetails } = await import('./emulator-confirm-details')
          const result: any = await emuWrap(() => (wallet as any).hiveSignOperations({
            addressNList,
            chainId: header.chainId,
            serializedTx: new Uint8Array(serialized.serializedTx),
          }), hiveConfirmDetails('hiveSignOperations', body.operations))
          if (!result?.signature) throw new HttpError(500, 'Hive sign-operations: device returned no signature')
          const sigBytes = result.signature instanceof Uint8Array ? Buffer.from(result.signature) : Buffer.from(String(result.signature), 'hex')
          // Return the expiration derived from the SIGNED expirationUnix (the value
          // baked into the serialized header), NOT Pioneer's separate expirationIso —
          // if the two ever diverge, a caller broadcasting the ISO would reconstruct a
          // different transaction than the one the device signed (invalid signature).
          return json({
            signature: sigBytes.toString('hex'),
            ref_block_num: header.refBlockNum,
            ref_block_prefix: header.refBlockPrefix,
            expiration: hiveTimeIso(header.expirationUnix),
            operations: body.operations,
            // The exact bytes sent to the device (without the chain id it prefixes
            // for the digest): the caller byte-compares before broadcast.
            serialized_tx: serialized.serializedTx.toString('hex'),
            chain_id: header.chainId,
            header_source: headerSource,
            address_n: addressNList,
            role: hiveRoleOf(addressNList),
          })
        }

        if (path === '/hive/sign-transfer' && method === 'POST') {
          auth.requireAuth(req)
          // Same gates as /addresses/hive: feature flag + firmware ≥ 7.15.0
          if (getSetting('hive_enabled') !== '1') return json({ error: 'Hive is disabled' }, 403)
          const fwBlock = requireChainSupport('hive')
          if (fwBlock) return fwBlock
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.HiveSignTransferRequest)
          const addressNList = body.addressNList || body.address_n || hiveRolePath('active', 0)
          const result: { signature: SignatureBytes; serializedTx: SignatureBytes } | null = await emuWrap(() => wallet.hiveSignTx({
            addressNList,
            chainId: body.chain_id,
            refBlockNum: body.ref_block_num,
            refBlockPrefix: body.ref_block_prefix,
            expiration: body.expiration,
            from: body.from,
            to: body.to,
            amount: body.amount,
            decimals: 3, // HIVE and HBD are both 3-decimal; matches the RPC path (txbuilder/hive.ts)
            assetSymbol: body.asset_symbol || 'HIVE',
            memo: body.memo,
          }), { operation: 'hiveSignTx', chain: 'HIVE', to: body.to, value: String(body.amount) })
          if (!result?.signature) throw new HttpError(500, 'Hive sign: device returned no signature')
          const toHexStr = (v: any) => v instanceof Uint8Array ? Buffer.from(v).toString('hex') : String(v)
          return json({
            signature: toHexStr(result.signature),
            serialized_tx: toHexStr(result.serializedTx),
          })
        }

        // ── ETH SIGNING (4 endpoints) ────────────────────────────────
        if (path === '/clearsign/coverage' && method === 'GET') {
          auth.requireAuth(req)
          return json(getClearSignCoverageSummary())
        }

        if (path === '/clearsign/coverage/legacy-replay' && method === 'GET') {
          auth.requireAuth(req)
          const replayUrl = new URL(req.url)
          const from = Number(replayUrl.searchParams.get('from'))
          const to = Number(replayUrl.searchParams.get('to'))
          try { return json(replayLegacyClearSignRows(getLegacyClearSignRows(from, to))) }
          catch (error: any) { throw new HttpError(400, error?.message || 'Legacy replay rejected') }
        }

        if (path === '/clearsign/audit-jobs' && method === 'GET') {
          auth.requireAuth(req)
          return json(getClearSignAuditJobs())
        }

        if (path === '/clearsign/promotion/fixture-plan' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignFixturePlanRequest)
          try { return json(createClearSignFixturePlan(body)) }
          catch (error: any) { throw new HttpError(400, error?.message || 'Fixture plan rejected') }
        }

        if (path === '/clearsign/promotion/bundle' && method === 'POST') {
          auth.requireAuth(req)
          const bundle = await parseRequest(req, S.ClearSignPromotionBundleRequest)
          if (bundle.expiresAt - bundle.createdAt > 90 * 24 * 60 * 60 * 1000) throw new HttpError(400, 'Promotion bundle lifetime exceeds 90 days')
          const evidence = getClearSignAuditEvidence(bundle.shapeKey)
          if (!evidence) throw new HttpError(409, 'No completed audit evidence exists for this shape')
          if (clearSignIdentityHash(evidence) !== bundle.identityHash) throw new HttpError(409, 'Promotion bundle does not match current deployed-code identity')
          const candidateExists = evidence.candidates?.some(candidate =>
            candidate.source === bundle.candidate.source
            && candidate.address.toLowerCase() === bundle.candidate.address.toLowerCase()
            && candidate.selectorOrDiscriminator.toLowerCase() === bundle.candidate.selectorOrDiscriminator.toLowerCase()
            && candidate.name === bundle.candidate.name)
          if (!candidateExists) throw new HttpError(409, 'Candidate is not present in the current audit evidence')
          return json(saveClearSignPromotionBundle(bundle))
        }

        if (path === '/clearsign/promotion/review' && method === 'POST') {
          auth.requireAuth(req)
          const review = await parseRequest(req, S.ClearSignPromotionReviewRequest)
          try { return json(addClearSignPromotionReview(review)) }
          catch (error: any) { throw new HttpError(409, error?.message || 'Review rejected') }
        }

        if (path === '/clearsign/promotion/evaluate' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignPromotionEvaluateRequest)
          const record = getClearSignPromotion(body.bundleHash)
          if (!record) throw new HttpError(404, 'Promotion bundle not found')
          const evidence = getClearSignAuditEvidence(record.shapeKey)
          if (!evidence) throw new HttpError(409, 'Current audit evidence unavailable')
          return json(evaluateClearSignPromotion({
            bundle: record.bundle, reviews: record.reviews, currentEvidence: evidence,
            revokedBundleHashes: record.revokedAt ? [record.bundleHash] : [],
          }))
        }

        if (path === '/clearsign/promotion/compile' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignPromotionEvaluateRequest)
          const record = getClearSignPromotion(body.bundleHash)
          if (!record) throw new HttpError(404, 'Promotion bundle not found')
          const job = getClearSignAuditJob(record.shapeKey)
          if (!job?.evidence) throw new HttpError(409, 'Current audit evidence and observed shape are unavailable')
          try {
            return json(compilePromotedClearSignArtifact({
              bundle: record.bundle, reviews: record.reviews, currentEvidence: job.evidence,
              observedShape: job.shape, revoked: Boolean(record.revokedAt),
            }))
          } catch (error: any) { throw new HttpError(409, error?.message || 'Artifact compilation rejected') }
        }

        if (path === '/clearsign/promotion/revoke' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignPromotionRevokeRequest)
          try { return json(revokeClearSignPromotion(body.bundleHash, body.reason)) }
          catch (error: any) { throw new HttpError(404, error?.message || 'Promotion bundle not found') }
        }

        if (path === '/clearsign/artifacts/import' && method === 'POST') {
          auth.requireAuth(req)
          const ceremony = await parseRequest(req, S.ClearSignArtifactImportRequest)
          const record = getClearSignPromotion(ceremony.bundleHash)
          if (!record) throw new HttpError(404, 'Promotion bundle not found')
          const job = getClearSignAuditJob(record.shapeKey)
          if (!job?.evidence) throw new HttpError(409, 'Current audit evidence and observed shape are unavailable')
          try {
            const artifact = importPromotedClearSignArtifact({
              bundle: record.bundle, reviews: record.reviews, currentEvidence: job.evidence,
              observedShape: job.shape, ceremony, revoked: Boolean(record.revokedAt),
            })
            return json(saveVerifiedClearSignArtifact(artifact))
          } catch (error: any) { throw new HttpError(409, error?.message || 'Artifact import rejected') }
        }

        if (path === '/clearsign/artifacts' && method === 'GET') {
          auth.requireAuth(req)
          return json(getVerifiedClearSignArtifacts({ includeInactive: url.searchParams.get('includeInactive') === 'true' }))
        }

        if (path === '/clearsign/artifacts/revoke' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignArtifactRevokeRequest)
          try { revokeVerifiedClearSignArtifact(body.bundleHash, body.reason); return json({ ok: true }) }
          catch (error: any) { throw new HttpError(404, error?.message || 'Verified artifact not found') }
        }

        if (path === '/clearsign/report' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ClearSignReportRequest)
          if (body.chain === 'evm') {
            // The same preview the Desktop builds before its signing overlay,
            // against the connected device's firmware (none: the preview
            // degrades to the no-certification path and the report says so).
            const { report, simulation, artifactResolution } = await buildEvmReportForTx({
              tx: body, firmwareVersion: engine.getDeviceState().firmwareVersion,
              capabilities: engine.getDeviceState().capabilities,
              endpoint: getEvmSimulationEndpoint(body.chainId),
            })
            const promoted = artifactResolution.status === 'selected' ? artifactResolution.artifact : undefined
            if (!promoted) {
              const draft = observeEvmCall({
                chainId: body.chainId, to: body.to, data: body.data,
                source: report.descriptor.source === 'erc7730' ? 'erc7730' : 'none',
                simulated: simulation.status === 'success', simulationStatus: simulation.status,
                definitionResolution: artifactResolution.status,
                exposureClass: classifyEffectExposure(simulation),
              })
              draft.protectionLevel = report.protectionLevel
              enqueueClearSignAuditDemand(draft)
              void auditUnknownClearSignShape(draft, { evm: getEvmSimulationEndpoint(body.chainId) })
            }
            return json(validateResponse(report, S.ClearSignReportResponse, path))
          }
          const endpoint = getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT
          const previewOrder = readJupiterZOrder(Uint8Array.from(Buffer.from(body.raw_tx, 'base64')))
          if (previewOrder && (body.owner !== previewOrder.taker || body.hasCertifiedSchema)) {
            throw new HttpError(400, 'JupiterZ preview requires the original order and taker')
          }
          requireLiveOrder(previewOrder)
          const artifactResolution = previewOrder ? undefined : resolvePromotedSolanaArtifact(body.raw_tx, engine.getDeviceState().firmwareVersion)
          const promoted = artifactResolution?.status === 'selected' ? artifactResolution.artifact : undefined
          const simulation = previewOrder
            ? (await simulateOrder(body.raw_tx, previewOrder, endpoint, getSetting('offline_mode') === '1', false)).effects
            : await simulateSolanaEffects(body.raw_tx, body.owner, endpoint)
          let decodedFindings = { findings: [], limitations: [] } as ReturnType<typeof solanaDecodedReportFindings>
          try {
            decodedFindings = solanaDecodedReportFindings(await buildSolanaDecodedInfo(body.raw_tx, createRpcAltFetcher(endpoint)))
          } catch {
            decodedFindings.limitations.push({
              code: 'SOLANA_HOST_DECODE_UNAVAILABLE', message: 'The bounded Solana instruction decoder could not analyze this transaction.', severity: 'warning',
            })
          }
          const report = buildClearSignReport({
            requestedLevel: simulation.status === 'success' ? 'P3' : 'P1',
            descriptor: {
              source: promoted || body.hasCertifiedSchema ? 'certified' : 'none',
              authenticated: false,
              format: promoted || body.hasCertifiedSchema ? 'KKSOLSC1' : undefined,
              label: previewOrder ? 'JupiterZ order' : promoted?.label,
              artifactHash: promoted?.bundleHash,
              codeIdentityBound: Boolean(promoted),
              expiresAt: previewOrder?.expiresAt ?? promoted?.expiresAt,
              resolution: artifactResolution?.status,
            },
            simulation,
            hostFindings: decodedFindings.findings,
            hostLimitations: decodedFindings.limitations,
          })
          if (!previewOrder && !promoted && artifactResolution) {
            let draft
            try {
              draft = observeSolanaTransaction({
                rawTxBase64: body.raw_tx,
                source: body.hasCertifiedSchema ? 'certified' : 'none',
                simulated: simulation.status === 'success', simulationStatus: simulation.status,
                definitionResolution: artifactResolution.status,
                exposureClass: classifyEffectExposure(simulation),
              })
            } catch { draft = observeMalformedSolanaTransaction(body.raw_tx) }
            draft.protectionLevel = report.protectionLevel
            enqueueClearSignAuditDemand(draft)
            void auditUnknownClearSignShape(draft, { solana: endpoint })
          }
          return json(validateResponse(report, S.ClearSignReportResponse, path))
        }

        if (path === '/eth/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          if (!preparedEvm || !activeSigningInfo) throw new HttpError(503, 'Local signing review unavailable')
          const prepared = preparedEvm
          const wallet = await requireWallet(engine)
          if (prepared.wallet !== wallet) throw new WalletSessionChangedError()
          const { chainId } = prepared.tx
          const body = prepared.preview
          const msg: any = restEvmHardwareMessage(prepared.tx)

          // ── EVM Clear-Signing: attach signed metadata blob for device OLED ──
          // Priority: 1) caller provides txMetadata in request body (test fixtures)
          //           2) Pioneer signedInsightBlob from calldata decoder
          //           3) none — device falls back to raw hex
          let runtimeSigner: RuntimeEvmSigner | undefined
          if (body.txMetadata && body.txMetadata.signedPayload) {
            msg.txMetadata = {
              signedPayload: body.txMetadata.signedPayload,
              keyId: body.txMetadata.keyId ?? 0,
            }
            console.log(`[REST] EVM clear-sign: using caller-provided blob (${String(body.txMetadata.signedPayload).length} chars, keyId=${msg.txMetadata.keyId})`)
          } else {
            const firmwareVersion = activeSigningInfo?.firmwareVersion
            let certified: Awaited<ReturnType<typeof resolveEvmSchema>> = activeSigningInfo?.certifiedEvmSchema
            // The ERC-7730 definition the approval card was built on: sent as
            // approved, so the card and the device cannot drift.
            const erc7730 = activeSigningInfo?.erc7730
            if (!certified && !erc7730 && supportsCertifiedClearSign(firmwareVersion)) {
              try {
                certified = await resolveEvmSchema(msg.chainId, msg.to, msg.data, true, firmwareVersion, msg.value)
              } catch (error: any) {
                // A reviewed certified call must not lose authentication when
                // its service or artifact is unavailable.
                console.warn(`[REST] EVM certified schema lookup unavailable: ${error?.message || error}`)
                throw error
              }
            }
            const decoded = activeSigningInfo?.calldataDecoded
            if (certified) {
              msg.txMetadata = { signedPayload: certified.signedPayload, keyId: certified.keyId }
              console.log(`[REST] EVM clear-sign: certified schema ${certified.method} (source=${certified.source || 'service'})`)
            } else if (decoded?.signedInsightBlob) {
              // Pioneer emits the blob as base64, but hdwallet's ethSignTx
              // arrayify()s a STRING signedPayload as hex ("0x"+s) → a base64
              // string throws "invalid hexadecimal string" before the device
              // sees anything. Hand it the raw bytes (Uint8Array branch) so the
              // encoding is unambiguous.
              msg.txMetadata = {
                signedPayload: new Uint8Array(Buffer.from(decoded.signedInsightBlob, 'base64')),
                keyId: decoded.insightKeyId,
              }
              console.log(`[REST] EVM clear-sign: using Pioneer blob (keyId=${decoded.insightKeyId}, ${msg.txMetadata.signedPayload.length} bytes)`)
            } else if (erc7730) {
              // No kind-1 description: the one the card named.
              msg.erc7730 = erc7730
              console.log(`[REST] EVM clear-sign: ERC-7730 definition ${erc7730.primaryDefinitionId.slice(0, 18)}…`)
            } else {
              // Same provider step as the RPC, swap and WalletConnect routes:
              // the ClearSign provider the user added for this contract, asked
              // about this exact final transaction (AdvancedMode, 7.15+ only).
              // Runtime metadata only annotates: a decline, outage, other key
              // or a refused device trust screen means no description. Only
              // from the provider, key and slot the approval card named.
              const runtime = await resolveProviderTxMetadata(msg, {
                firmwareVersion: activeSigningInfo?.firmwareVersion,
                advancedMode: activeSigningInfo?.advancedModeEnabled === true,
              }, undefined, { named: activeSigningInfo?.runtimeProvider ?? null })
              if (runtime) {
                runtimeSigner = runtime.signer
                msg.txMetadata = runtime.txMetadata
                console.log(`[REST] EVM clear-sign: ClearSign provider ${runtime.provider.name} (${runtime.signer.deviceFingerprint}, keyId=${runtime.txMetadata.keyId})`)
              } else {
                console.log('[REST] EVM clear-sign: no metadata blob — device will show raw hex')
              }
            }
          }

          if (runtimeSigner) {
            if (typeof (wallet as any).loadClearsignSigner !== 'function') {
              throw new HttpError(501, 'Connected device does not support LoadClearsignSigner (requires firmware 7.15.0+)')
            }
            let signerSentToDevice = false
            let loadError: unknown
            const signer = runtimeSigner
            const trusted = await trustRuntimeSigner(signer, async () => {
              try {
                await emuWrap(
                  () => {
                    signerSentToDevice = true
                    return (wallet as any).loadClearsignSigner({
                      keyId: signer.keyId,
                      pubkey: Uint8Array.from(Buffer.from(signer.publicKeyHex, 'hex')),
                      alias: signer.alias,
                    })
                  },
                  { operation: 'loadClearsignSigner', opLabel: `Trust ${signer.alias} (${signer.deviceFingerprint})`, chain: 'Ethereum' },
                )
              } catch (err) {
                loadError = err
                throw err
              }
            }, '[REST]')
            recordRestClearSignEvent({
              kind: 'signer-load', outcome: trusted ? 'loaded' : 'blocked', source: 'rest-api', chain: 'Ethereum',
              label: signer.alias, publicKey: signer.publicKeyHex, fingerprint: signer.deviceFingerprint,
              keyId: signer.keyId, sentToDevice: signerSentToDevice,
              request: { automatic: true },
              ...(trusted ? {} : { error: (loadError as any)?.message || String(loadError) }),
            })
            if (!trusted) {
              // No description: never send metadata for a key the user did not trust.
              delete msg.txMetadata
              runtimeSigner = undefined
            }
          }

          console.log('[REST] ethSignTx hdwallet payload:', JSON.stringify(msg, null, 2))
          const clearSignPayload = msg.txMetadata?.signedPayload instanceof Uint8Array
            ? Buffer.from(msg.txMetadata.signedPayload).toString('hex')
            : msg.txMetadata?.signedPayload != null ? String(msg.txMetadata.signedPayload) : undefined
          const clearSignRequest = {
            keyId: msg.txMetadata?.keyId,
            chainId: msg.chainId,
            to: msg.to,
            dataSelector: typeof msg.data === 'string' ? msg.data.slice(0, 10) : undefined,
          }
          let clearSignSentToDevice = false
          const evmChainName = evmChainLabel(chainId)?.name ?? `EVM chain ${chainId}`
          // What the device actually signed: without the ERC-7730 definition
          // after a refusal of it.
          let signedMsg: any = msg
          try {
            // Honest confirm dialog: decode msg.data so token/contract calls
            // don't show the contract as recipient or 0x0/hex-wei as amount.
            const { evmConfirmDetails } = await import('./emulator-confirm-details')
            const result = await signWithErc7730Fallback(msg, (m: any) => {
              // The device refused the certified description and gets the same
              // tx once more without it: report, record and show that.
              if (msg.txMetadata && !m.txMetadata && activeSigningInfo) {
                activeSigningInfo = withoutCertifiedDescription(activeSigningInfo, engine.getDeviceState())
                if (activeClearSignObservationId) refuseClearSignObservationDefinition(activeClearSignObservationId, activeSigningInfo.clearSignReport?.protectionLevel)
                if (activeSigningId) callbacks?.onSigningUpdated?.({ ...activeSigningInfo, id: activeSigningId })
              }
              return emuWrap(() => {
                assertSession(prepared.wallet)
                clearSignSentToDevice = true
                signedMsg = m
                return wallet.ethSignTx(m)
              }, evmConfirmDetails('ethSignTx', evmChainName, m))
            }, async (_plain: any, reason: string) => {
              // The device refused the definition. The user approved a card
              // that said the device shows the call; it now signs blind. Report
              // and record the blind call it now is. Firmware with the NOT
              // VERIFIED review signs the same tx after its own warning, which
              // is the gate (as for a refused certified description): no second
              // card. Other firmware: ask again with the card for the blind
              // call, whatever AdvancedMode (the card offers to turn it on when
              // it is off or unknown).
              assertSession(prepared.wallet)
              const again = withoutErc7730Description(activeSigningInfo!, reason, engine.getDeviceState().capabilities)
              activeSigningInfo = again
              if (activeClearSignObservationId) refuseClearSignObservationDefinition(activeClearSignObservationId, again.clearSignReport?.protectionLevel)
              // The approved card stays on screen in its confirm phase, now
              // describing the bare call the device reviews (not the fields).
              if (again.unverifiedOnDevice) {
                if (activeSigningId) callbacks?.onSigningUpdated?.({ ...again, id: activeSigningId })
                return
              }
              if (activeSigningId) callbacks?.onSigningDismissed?.(activeSigningId)
              activeSigningId = again.id
              const decision = await callbacks!.onSigningRequest(again, req.signal)
              if (!decision.approved) {
                if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'rejected')
                throw new HttpError(403, 'Signing rejected by user')
              }
            }, '[REST]', undefined, engine.getDeviceState().capabilities)
            console.log('[REST] ethSignTx result:', JSON.stringify(result))
            // Keep what the card showed, by txid, for the history dialog.
            const reviewScope = engine.isPassphraseWallet ? null : getWalletDbScope()
            if (reviewScope && activeSigningInfo && (result as any)?.serialized) {
              recordSignedEvmTx(reviewScope, chainId, (result as any).serialized, activeSigningInfo, signedMsg)
            }
            // Not when the device refused the description and signed without it.
            if (clearSignPayload && signedMsg.txMetadata) recordRestClearSignEvent({
              kind: 'transaction', outcome: 'signed', source: 'rest-api', chain: evmChainName,
              format: 'EVM_TX_METADATA', label: 'EVM ClearSign transaction', payload: clearSignPayload,
              keyId: Number.isInteger(clearSignRequest.keyId) ? clearSignRequest.keyId : undefined,
              sentToDevice: clearSignSentToDevice, request: clearSignRequest,
            })
            if (activeClearSignObservationId && (signedMsg.erc7730 || signedMsg.txMetadata)) {
              authenticateClearSignObservation(
                activeClearSignObservationId,
                signedMsg.erc7730 ? 'erc7730' : signedMsg.txMetadata?.keyId === 0x80 ? 'certified' : 'runtime',
              )
            }
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'signed')
            // The report the approval window showed, built in the signing gate
            // from this request's own body. A caller compares its
            // transactionFingerprint with the report it displayed.
            const signedReport = activeSigningInfo?.clearSignReport
            return json(validateResponse(signedReport ? { ...(result as object), clearSignReport: signedReport } : result, S.EthSignTransactionResponse, path))
          } catch (err: any) {
            if (clearSignPayload) recordRestClearSignEvent({
              kind: 'transaction', outcome: 'blocked', source: 'rest-api', chain: evmChainName,
              format: 'EVM_TX_METADATA', label: 'Blocked EVM ClearSign transaction', payload: clearSignPayload,
              keyId: Number.isInteger(clearSignRequest.keyId) ? clearSignRequest.keyId : undefined,
              sentToDevice: clearSignSentToDevice, request: clearSignRequest,
              error: err?.message || String(err),
            })
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'failed', 'device-or-transport')
            // The user declined the card for the call without its definition.
            if (err instanceof HttpError) throw err
            // Distinguish user cancellation / device rejection from actual failures
            const errMsg = String(err?.message || err || '').toLowerCase()
            if (errMsg.includes('cancel') || errMsg.includes('rejected') || errMsg.includes('denied') || errMsg.includes('action cancelled')) {
              const refusal = takeDeviceRefusal(engine, deviceWorkStart)
              return json({ error: refusal ? `Device refused to sign: ${refusal}` : 'User cancelled signing on device' }, 403)
            }
            throw err
          }
        }

        if (path === '/eth/clearsign/load-signer' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.LoadClearsignSignerRequest)
          const pubkey = parseHex(body.pubkey, 'pubkey')
          if (pubkey.length !== 33) throw new HttpError(400, `pubkey must be 33 bytes, got ${pubkey.length}`)
          // Explicit firmware gate: the pinned hdwallet always has the method,
          // so the typeof check below never fires for KeepKey wallets and old
          // firmware would surface a raw 'Unknown message' device failure
          // instead of this intended 501.
          const fwv = engine.getDeviceState().firmwareVersion
          if (!fwv || versionCompare(fwv, '7.15.0') < 0) {
            throw new HttpError(501, `LoadClearsignSigner requires firmware 7.15.0+ (device has ${fwv || 'unknown'})`)
          }
          if (typeof (wallet as any).loadClearsignSigner !== 'function') {
            throw new HttpError(501, 'Connected device does not support LoadClearsignSigner (requires firmware 7.15.0+)')
          }
          const icon = body.icon ? parseHex(body.icon, 'icon') : undefined
          if (icon && icon.length > 384) throw new HttpError(400, `icon must be <= 384 bytes, got ${icon.length}`)
          console.log(`[REST] clearsign load-signer: slot=${body.keyId} alias="${body.alias}" pubkey=${body.pubkey}`
            + `${icon ? ` icon=${icon.length}B ${body.iconWidth}x${body.iconHeight}` : ''}`)
          let clearSignSentToDevice = false
          // As the device shows it on the trust screen (16 hex).
          const signerFingerprint = deviceFingerprint(Buffer.from(pubkey).toString('hex'))
          try {
            // Loading a signer raises a mandatory on-device "Trust signer" confirm.
            // On the emulator that button press must be armed via emuWrap (interactive
            // approve), exactly like the signing routes — otherwise the OLED shows the
            // trust screen but no green button ever appears and the call hangs.
            // emuWrap is a transparent no-op on real hardware.
            await emuWrap(
              () => {
                clearSignSentToDevice = true
                return (wallet as any).loadClearsignSigner({
                  keyId: body.keyId, pubkey, alias: body.alias,
                  icon, iconWidth: body.iconWidth, iconHeight: body.iconHeight,
                })
              },
              { operation: 'loadClearsignSigner', opLabel: `Trust ${body.alias} (${signerFingerprint})`, chain: 'Ethereum' },
            )
            recordRestClearSignEvent({
              kind: 'signer-load', outcome: 'loaded', source: 'rest-api', chain: 'Ethereum',
              label: body.alias, publicKey: Buffer.from(pubkey).toString('hex'), fingerprint: signerFingerprint,
              keyId: body.keyId, sentToDevice: clearSignSentToDevice,
              request: { iconBytes: icon?.length || 0 },
            })
            return json({ ok: true, keyId: body.keyId, alias: body.alias })
          } catch (err: any) {
            recordRestClearSignEvent({
              kind: 'signer-load', outcome: 'blocked', source: 'rest-api', chain: 'Ethereum',
              label: body.alias, publicKey: Buffer.from(pubkey).toString('hex'), fingerprint: signerFingerprint,
              keyId: body.keyId, sentToDevice: clearSignSentToDevice,
              request: { iconBytes: icon?.length || 0 },
              error: err?.message || String(err),
            })
            const errMsg = String(err?.message || err || '').toLowerCase()
            if (errMsg.includes('cancel') || errMsg.includes('rejected') || errMsg.includes('denied') || errMsg.includes('action cancelled')) {
              return json({ error: 'User rejected clear-sign signer on device' }, 403)
            }
            throw err
          }
        }

        if (path === '/eth/sign-typed-data' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.EthSignTypedDataRequest)

          // Address resolution: cache first, then scan accounts
          let addressNList: number[]
          try {
            addressNList = auth.getAccount(body.address).addressNList
          } catch {
            addressNList = await findEthAddressNList(wallet, auth, body.address)
          }

          try {
            const named = await withPermit2SpenderName({ addressNList, typedData: body.typedData }, engine.getDeviceState().firmwareVersion)
            // Exactly the definition the card was built on (the signing gate),
            // never one fetched after approval; never beside a Permit2 name.
            const erc7730 = named.txMetadata ? undefined : activeSigningInfo?.erc7730
            const params = erc7730 ? { ...named, erc7730 } : named
            const typedChainId = normalizeEvmChainId(body.typedData?.domain?.chainId)
            const chain = typedChainId ? evmChainLabel(typedChainId)?.name ?? `EVM chain ${typedChainId}` : 'Ethereum'
            let signedParams: any = params
            const result = await signWithErc7730Fallback(params, (p: any) => {
              assertSession()
              signedParams = p
              return emuWrap(() => signTypedDataWithFeatures(wallet, p), { operation: 'ethSignTypedData', chain })
            }, async () => {
              if (body.typedData.primaryType === 'SafeTx') {
                const again = withoutErc7730TypedDescription(activeSigningInfo!)
                if (activeSigningId) callbacks!.onSigningDismissed?.(activeSigningId)
                activeSigningId = again.id
                activeSigningInfo = again
                if (activeClearSignObservationId) refuseClearSignObservationDefinition(activeClearSignObservationId, again.clearSignReport?.protectionLevel)
                const decision = await callbacks!.onSigningRequest(again, req.signal)
                if (!decision.approved) {
                  if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'rejected', 'user-rejected')
                  throw new HttpError(403, 'User declined signing without the ClearSign description')
                }
              } else {
                if (activeSigningInfo) {
                  const { erc7730: _refused, erc7730Description: _shown, ...plain } = activeSigningInfo
                  activeSigningInfo = { ...plain, clearSignReport: buildTypedDataReport(plain) }
                }
                if (activeClearSignObservationId) refuseClearSignObservationDefinition(activeClearSignObservationId, activeSigningInfo?.clearSignReport?.protectionLevel)
              }
            }, '[REST] ethSignTypedData')
            if (activeClearSignObservationId && signedParams.erc7730) authenticateClearSignObservation(activeClearSignObservationId, 'erc7730')
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'signed')
            return json(result)
          } catch (err: any) {
            if (err instanceof HttpError) throw err
            // Distinguish user cancellation from actual failures
            const msg = String(err?.message || err || '').toLowerCase()
            if (msg.includes('cancel') || msg.includes('rejected') || msg.includes('denied') || msg.includes('action cancelled')) {
              const refusal = takeDeviceRefusal(engine, deviceWorkStart)
              if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, refusal ? 'failed' : 'rejected', refusal ? 'device-or-transport' : 'user-rejected')
              return json({ error: refusal ? `Device refused to sign: ${refusal}` : 'User cancelled signing on device' }, 403)
            }
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'failed', 'device-or-transport')
            throw err
          }
        }

        if (path === '/eth/sign' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.EthSignRequest)
          const addressNList = await findEthAddressNList(wallet, auth, body.address)
          // hdwallet expects message as a hex string (isHexString check), not Buffer
          const result = await emuWrap(() => wallet.ethSignMessage({ addressNList, message: body.message }), { operation: 'ethSignMessage', chain: 'Ethereum' })
          return json(result)
        }

        if (path === '/eth/verify' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.EthVerifyRequest)
          const msgBytes = Buffer.from(body.message.replace(/^0x/, ''), 'hex')
          const result = await wallet.ethVerifyMessage({
            address: body.address,
            message: msgBytes,
            signature: body.signature,
          })
          return json(result)
        }

        // ── EMULATOR (external test-driver support) ──────────────────
        // The RPC surface (emulatorCaptureFrame, emulatorSwitchWallet, etc.)
        // is only reachable from inside the app's own webview↔bun bridge —
        // an external script (e.g. the mainnet test suite) has no path to
        // it. Expose just the screen capture here since it's read-only and
        // safe; wallet-switching / tx-building stay RPC-only for now.
        if (path === '/emulator/capture' && method === 'POST') {
          auth.requireAuth(req)
          if (!engine.isEmulator) throw new HttpError(400, 'Screen capture is emulator-only')
          const { captureCurrentFrame } = await import('./emulator-window')
          const dataUrl = await captureCurrentFrame()
          return json({ dataUrl })
        }
        // Hands a test driver what the last requests showed (approval-card
        // risk, raw device frames) and sets whether recording continues. While
        // it records, each device confirmation is captured and then pressed.
        if (path === '/emulator/test-tape' && method === 'POST') {
          auth.requireAuth(req)
          if (process.env.KEEPKEY_TEST_EMULATOR_CONTROL !== '1') throw new HttpError(404, 'Not found')
          if (!engine.isEmulator) throw new HttpError(400, 'Emulator control is emulator-only')
          const body = await req.json() as any
          if (typeof body?.record !== 'boolean') throw new HttpError(400, 'record must be boolean')
          const { takeReviewTape } = await import('./test-review-tape')
          return json({ entries: takeReviewTape(body.record) })
        }
        if (path === '/emulator/test-decision' && method === 'POST') {
          auth.requireAuth(req)
          if (process.env.KEEPKEY_TEST_EMULATOR_CONTROL !== '1') throw new HttpError(404, 'Not found')
          if (!engine.isEmulator) throw new HttpError(400, 'Emulator control is emulator-only')
          const body = await req.json() as any
          if (typeof body?.approved !== 'boolean') throw new HttpError(400, 'approved must be boolean')
          const { decidePendingEmulatorConfirm } = await import('./emulator-window')
          if (!decidePendingEmulatorConfirm(body.approved)) throw new HttpError(409, 'No emulator confirmation is pending')
          return json({ ok: true })
        }

        // ── UTXO SIGNING (1 endpoint) ────────────────────────────────
        if (path === '/utxo/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          if (!validatedUtxoRequest || !activeSigningInfo) throw new HttpError(503, 'Local signing review unavailable')
          const body = validatedUtxoRequest
          const wallet = await requireWallet(engine)
          if(hasMultisigSigningData(body) && !btcMultisigEnabled(getSetting)) {
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'policy-blocked', 'btc-multisig-disabled')
            throw new HttpError(403,BTC_MULTISIG_DISABLED)
          }
          const { coin } = body

          // Segwit multisig (p2wsh, p2sh-p2wsh) reaches the device as p2wpkh /
          // p2sh-p2wpkh with its multisig object; the schema required one.
          const toDevice = (entry: any) => entry.scriptType === undefined ? entry : { ...entry, scriptType: deviceScriptType(entry.scriptType) }
          const result = await emuWrap(() => signUtxoTx(wallet, {
            coin,
            inputs: body.inputs.map(toDevice),
            outputs: body.outputs.map(toDevice),
            version: body.version ?? 1,
            locktime: body.locktime ?? 0,
            ...(body.expiry !== undefined ? { expiry: body.expiry } : {}),
            ...(body.versionGroupId !== undefined ? { versionGroupId: body.versionGroupId } : {}),
            ...(body.branchId !== undefined ? { branchId: body.branchId } : {}),
            ...(body.zcashTransparent ? { zcashTransparent: true } : {}),
          }, { firmwareVersion: engine.getDeviceState().firmwareVersion }), { operation: 'btcSignTx', chain: coin })
          // Explicit chain for UTXO — auto-detect defaults to BTC but could be LTC/DOGE/etc
          const coinSymbol = coin === 'Bitcoin' ? 'BTC' : coin === 'Litecoin' ? 'LTC' : coin === 'Dogecoin' ? 'DOGE' : coin === 'Dash' ? 'DASH' : coin === 'BitcoinCash' ? 'BCH' : coin
          return json(validateResponse(result, S.UtxoSignTransactionResponse, path), 200, { chain: coinSymbol, activityType: 'sign' })
        }

        // ── COSMOS SIGNING (6 endpoints) ──────────────────────────────
        if (path === '/cosmos/sign-amino' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/cosmos/sign-amino-delegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/cosmos/sign-amino-undelegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/cosmos/sign-amino-redelegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/cosmos/sign-amino-withdraw-delegator-rewards-all' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/cosmos/sign-amino-ibc-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'cosmosSignTx', 'uatom', '5000', '1000000', (fn) => emuWrap(fn, { operation: 'cosmosSignTx', chain: 'Cosmos' })), S.CosmosAminoSignResponse, path))
        }

        // ── OSMOSIS SIGNING (9 endpoints) ────────────────────────────
        if (path === '/osmosis/sign-amino' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-delegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-undelegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-redelegate' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-withdraw-delegator-rewards-all' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-ibc-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-lp-remove' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-lp-add' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/osmosis/sign-amino-swap' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'osmosisSignTx', 'uosmo', '800', '290000', (fn) => emuWrap(fn, { operation: 'osmosisSignTx', chain: 'Osmosis' })), S.CosmosAminoSignResponse, path))
        }

        // ── THORCHAIN SIGNING (2 endpoints) ──────────────────────────
        if (path === '/thorchain/sign-amino-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'thorchainSignTx', 'rune', '0', '500000000', (fn) => emuWrap(fn, { operation: 'thorchainSignTx', chain: 'THORChain' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/thorchain/sign-amino-deposit' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'thorchainSignTx', 'rune', '0', '500000000', (fn) => emuWrap(fn, { operation: 'thorchainSignTx', chain: 'THORChain' })), S.CosmosAminoSignResponse, path))
        }

        // ── MAYACHAIN SIGNING (2 endpoints) ──────────────────────────
        if (path === '/mayachain/sign-amino-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'mayachainSignTx', 'cacao', '0', '500000000', (fn) => emuWrap(fn, { operation: 'mayachainSignTx', chain: 'Maya' })), S.CosmosAminoSignResponse, path))
        }
        if (path === '/mayachain/sign-amino-deposit' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.CosmosAminoSignRequest)
          return json(validateResponse(await cosmosAminoSign(wallet, auth, body, 'mayachainSignTx', 'cacao', '0', '500000000', (fn) => emuWrap(fn, { operation: 'mayachainSignTx', chain: 'Maya' })), S.CosmosAminoSignResponse, path))
        }

        // ── XRP SIGNING (1 endpoint) ─────────────────────────────────
        if (path === '/xrp/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.XrpSignRequest)
          const result = await emuWrap(() => wallet.rippleSignTx(body), { operation: 'rippleSignTx', chain: 'XRP' })
          return json(result)
        }

        // ── SOLANA SIGNING (1 endpoint) ────────────────────────────────
        if (path === '/solana/sign-transfer-two-step' && method === 'POST') {
          auth.requireAuth(req)
          if (!solanaTransfer || !activeSigningInfo || activeSigningInfo.method !== path || activeAllowBlindSigning) {
            throw new HttpError(403, 'An approved two-step SOL transfer is required')
          }
          // The central gate holds the device lease across approval and both
          // phases. Derive again and recheck the original effects before Start.
          solanaTransfer.checkSession()
          const signed = await solanaTransfer.sign()
          return json(signed)
        }

        if (path === '/solana/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          assertSession(reviewedSolanaWallet)
          requireLiveOrder(order)
          const body = await parseRequest(req, S.SolanaSignRequest)
          const addressNList = pickAddressNList(body, DEFAULT_SOLANA_ADDRESS_N)

          // Validate the serialized wrapper here so malformed client input is a
          // 400 rather than a generic device/route failure.
          const fullTx = Buffer.from(body.raw_tx, 'base64')
          try {
            parseSolanaTx(fullTx)
          } catch (err) {
            if (err instanceof SolanaTxParseError) throw new HttpError(400, err.message)
            throw err
          }

          // All transaction versions use SolanaSignTx. The helper removes
          // the signature wrapper, forwards the transaction-bound KKSOLSW1
          // proof unchanged, or adds a one-shot opaque fallback only when
          // the Vault UI returned explicit consent, then splices
          // the returned signature back into the original wire transaction.
          // Caller material wins; the pre-approval lookup only ran without it.
          const signRequest = buildRestSolanaSignRequest(body, addressNList, {
            certified: activeSolanaCertified,
            routedCertified: activeSigningInfo?.deviceClearSigns === true,
            allowBlindSigning: activeAllowBlindSigning,
          })
          const rc15 = supportsSolanaV1(engine.getDeviceState().firmwareVersion)
          const schema = signRequest.schema
          const clearSignPayload = schema?.payload ? String(schema.payload) : undefined
          const clearSignRequest = schema ? {
            signerKeyId: schema.signerKeyId,
            txHash: createHash('sha256').update(fullTx).digest('hex'),
          } : undefined
          let clearSignSentToDevice = false
          let result: any
          try {
            result = await signSolanaWireTransaction(
              signRequest,
              (request) => {
                assertSession(reviewedSolanaWallet)
                requireLiveOrder(order)
                markOrder('device review')
                clearSignSentToDevice = true
                return emuWrap(
                  () => wallet.solanaSignTx(request),
                  { operation: 'solanaSignTx', chain: 'Solana' },
                )
              },
              async (signerPath) => {
                const derived = await wallet.solanaGetAddress({
                  addressNList: signerPath,
                  showDisplay: false,
                })
                const address = typeof derived === 'string' ? derived : derived?.address
                assertSession(reviewedSolanaWallet)
                if (!address || address !== reviewedSolanaSigner) {
                  throw new HttpError(409, 'The Solana signer changed after approval. Review again.', { code: 'SOLANA_SIGNER_CHANGED' })
                }
                return address
              },
              'rest:solanaSignTx',
              () => engine.getDeviceState().firmwareVersion,
              createRpcAltFetcher(getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT),
            )
            assertSession(reviewedSolanaWallet)
            requireLiveOrder(order)
            if (!result?.signature) throw new Error('Missing Solana signature')
            if (clearSignPayload) recordRestClearSignEvent({
              kind: 'transaction', outcome: 'signed', source: 'rest-api', chain: 'Solana',
              format: 'KKSOLSC1_BASE64', label: 'Solana ClearSign transaction', payload: clearSignPayload,
              keyId: Number.isInteger(schema?.signerKeyId) ? schema!.signerKeyId : undefined,
              sentToDevice: clearSignSentToDevice, request: clearSignRequest,
            })
            if (activeClearSignObservationId && (!rc15 || result?.signature) &&
              (schema || result.clearSignPromotionBundleHash)) {
              authenticateClearSignObservation(
                activeClearSignObservationId,
                signRequest.certificate || result.clearSignPromotionBundleHash ? 'certified' : 'runtime',
                1,
                Boolean(result.clearSignPromotionBundleHash),
                result.clearSignPromotionBundleHash,
              )
            }
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'signed')
          } catch (err: any) {
            if (clearSignPayload) recordRestClearSignEvent({
              kind: 'transaction', outcome: 'blocked', source: 'rest-api', chain: 'Solana',
              format: 'KKSOLSC1_BASE64', label: 'Blocked Solana ClearSign transaction', payload: clearSignPayload,
              keyId: Number.isInteger(schema?.signerKeyId) ? schema!.signerKeyId : undefined,
              sentToDevice: clearSignSentToDevice, request: clearSignRequest,
              error: err?.message || String(err),
            })
            requireLiveOrder(order)
            if (!err?.status && /reject|cancel|denied/i.test(deviceErrorMessage(err))) {
              throw new HttpError(403, 'Signing declined on KeepKey', { code: 'SOLANA_DEVICE_REJECTED' })
            }
            if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'failed', 'device-or-transport')
            if (!err?.status && /signature/i.test(deviceErrorMessage(err))) {
              throw new HttpError(502, 'KeepKey returned a missing or invalid Solana signature', { code: 'SOLANA_INVALID_SIGNATURE' })
            }
            throw err
          }
          requireLiveOrder(order)
          markOrder('verified')
          // Same report the approval window showed for this raw_tx (signing gate).
          const signedReport = activeSigningInfo?.clearSignReport
          return json({
            signature: Buffer.from(result.signature).toString('base64'),
            serializedTx: result.serializedTx,
            ...(signedReport ? { clearSignReport: signedReport } : {}),
          })
        }

        // ── SOLANA DECODE (no device, no signing) ──────────────────────
        // The same decoder the /solana/sign-transaction gate runs, exposed on
        // its own so a caller can show the user what a transaction DOES before
        // asking them to approve it. The browser extension asks for approval
        // first and signs second, so without this its approval card has nothing
        // to render and shows "N/A" over a real transfer.
        // Deliberately NOT a signing route: no wallet, no device, no overlay —
        // a pure function of the bytes plus one ALT read for v0 messages.
        if (path === '/solana/decode-transaction' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.SolanaDecodeRequest)
          const endpoint = getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT
          const firmwareVersion = engine.getDeviceState().firmwareVersion
          const rc15 = supportsSolanaV1(firmwareVersion)
          try {
            const solanaDecoded = await buildSolanaDecodedInfo(body.raw_tx, createRpcAltFetcher(endpoint), firmwareVersion)
            const firmwareCannotSignReason = (rc15 ? solanaFirmwareCannotSign(body.raw_tx, firmwareVersion)?.reason : undefined)
              ?? solanaDecoded.deviceMessageSizeError
            const firmwareCannotSign = firmwareCannotSignReason ? true : undefined
            const requiresBlindSigningConsent = !(rc15 && firmwareCannotSign) &&
              requiresSolanaBlindSigningConsent(solanaDecoded, false, firmwareVersion, body.raw_tx)
            // Decode-only has no authenticated wallet. Never guess from the fee payer.
            const simulatedOutflow = await simulateSolanaHoldings(body.raw_tx, solanaDecoded, {
              endpoint, offline: getSetting('offline_mode') === '1',
            })
            // The same sentences the vault's own approval overlay shows. Without
            // them a caller has to invent its own wording for the same bytes,
            // and two vocabularies for one transaction is how a user ends up
            // reading a softer warning than the one this vault decided on.
            // Note what is NOT here: deviceClearSigns. Whether the DEVICE can
            // clear-sign depends on the certified lookup in the signing gate
            // (a network round-trip, firmware-version-dependent), so a decode
            // must not promise it.
            // Whether the device shows these bytes natively depends on the
            // connected firmware. With no firmware version known, nothing is
            // claimed (requiresAdvancedMode stays unset, so never green).
            const requiresAdvancedMode = firmwareVersion
              ? solanaFirmwareRequiresAdvancedMode(body.raw_tx, firmwareVersion)
              : undefined
            const risk = assessSigningRisk({
              id: 'decode', method: 'solana_decodeTransaction', appName: 'decode', chain: 'solana',
              solanaDecoded, requiresBlindSigningConsent, requiresAdvancedMode, firmwareVersion,
              firmwareCannotSign, firmwareCannotSignReason, simulatedOutflow,
              ...(rc15
                ? { solanaFirmwareNative: !requiresBlindSigningConsent && !requiresAdvancedMode && !firmwareCannotSign }
                : {}),
            })
            return json({ solanaDecoded, requiresBlindSigningConsent, firmwareCannotSign, risk, simulatedOutflow })
          } catch (e: any) {
            // Mirrors the signing gate: an explicit error, never a partial
            // decode dressed up as a summary. The caller must render this as a
            // refusal to review, not as "nothing is being moved".
            const solanaDecodeError = `${e?.name || 'Error'}: ${e?.message || String(e)}`
            // A malformed wire also has no authenticated owner.
            const simulatedOutflow = await simulateSolanaHoldings(body.raw_tx, undefined, {
              endpoint, offline: getSetting('offline_mode') === '1',
            })
            const firmwareCannotSignReason = rc15 ? solanaFirmwareCannotSign(body.raw_tx, firmwareVersion)?.reason : undefined
            const firmwareCannotSign = firmwareCannotSignReason ? true : undefined
            const requiresBlindSigningConsent = !firmwareCannotSign
            const risk = assessSigningRisk({
              id: 'decode', method: 'solana_decodeTransaction', appName: 'decode', chain: 'solana',
              solanaDecodeError, requiresBlindSigningConsent, simulatedOutflow,
              firmwareVersion, firmwareCannotSign, firmwareCannotSignReason,
            })
            return json({ solanaDecodeError, requiresBlindSigningConsent, firmwareCannotSign, risk, simulatedOutflow })
          }
        }

        // ── SOLANA MESSAGE SIGNING (firmware type 754) ──────────────────
        if (path === '/solana/sign-message' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.SolanaSignMessageRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x800001F5, 0x80000000, 0x80000000]
          // A dapp left on the pre-switch account would get a signature from a
          // key it does not expect (pump.fun 401). Refuse before the device.
          const claimedSigner = body.pubkey ?? body.address
          if (claimedSigner) {
            const derived = await wallet.solanaGetAddress({ addressNList, showDisplay: false })
            const changed = solanaSignerChangedError(claimedSigner, typeof derived === 'string' ? derived : (derived as any)?.address)
            if (changed) throw new HttpError(409, changed)
          }
          const result: SignedMessage | null = await emuWrap(() => wallet.solanaSignMessage({
            addressNList,
            message: body.message,
            showDisplay: body.show_display !== false,
          }), { operation: 'solanaSignMessage', chain: 'Solana' })
          if (!result?.signature || !result.publicKey) throw new HttpError(500, 'solanaSignMessage returned no signed message')
          return json({
            signature: result.signature instanceof Uint8Array
              ? Buffer.from(result.signature).toString('base64')
              : result.signature,
            publicKey: result.publicKey instanceof Uint8Array
              ? Buffer.from(result.publicKey).toString('base64')
              : result.publicKey,
            // The signer's base58 address (= the ed25519 public key).
            address: result.publicKey instanceof Uint8Array ? bs58.encode(result.publicKey) : undefined,
          })
        }

        // ── TRON SIGNING (1 endpoint) ──────────────────────────────────
        if (path === '/tron/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TronSignRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x800000C3, 0x80000000, 0, 0]
          const result: { signature: SignatureBytes } | null = await emuWrap(() => wallet.tronSignTx({
            addressNList,
            rawTx: body.raw_tx,
            toAddress: body.to_address,
            amount: body.amount,
          }), { operation: 'tronSignTx', chain: 'Tron' })
          if (!result?.signature) throw new HttpError(500, 'tronSignTx returned no signature')
          return json({
            signature: result?.signature instanceof Uint8Array
              ? Buffer.from(result.signature).toString('hex')
              : result?.signature,
          })
        }

        // ── TON SIGNING (1 endpoint) ──────────────────────────────────
        if (path === '/ton/sign-transaction' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TonSignRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x8000025F, 0x80000000]
          // Transfer fields reach the device only once they hash to raw_tx
          // (firmware that checks them refuses a partial set).
          const check = checkTonTransfer(body)
          if (check.kind === 'mismatch') throw new HttpError(400, `TON transfer fields do not match raw_tx: ${check.reason}`)
          const t = check.kind === 'verified' ? check.transfer : undefined
          const result = await emuWrap(() => wallet.tonSignTx({
            addressNList,
            rawTx: tonRawTxBytes(body.raw_tx),
            ...(t ? {
              toAddress: t.toAddress, amount: t.amountNano, seqno: t.seqno, expireAt: t.expireAt,
              bounce: t.bounce, workchain: t.workchain, ...(t.memo ? { memo: t.memo } : {}),
            } : {}),
          }), { operation: 'tonSignTx', chain: 'TON' })
          if (!result) throw new HttpError(500, 'tonSignTx returned no result')
          return json(result)
        }

        // ── MESSAGE SIGNING (firmware 7.14.1+) ────────────────────────
        // TIP-191 personal_sign for TRON.
        // hash = keccak256("\x19TRON Signed Message:\n" + len + msg)
        if (path === '/tron/sign-message' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TronSignMessageRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x800000C3, 0x80000000, 0, 0]
          const message = decodeMessageBody(body.message, body.is_text, 'tronSignMessage')
          const result: SignedAddress | null = await emuWrap(() => wallet.tronSignMessage({
            addressNList,
            message,
            showDisplay: body.show_display,
          }), { operation: 'tronSignMessage', chain: 'Tron' })
          if (!result) throw new HttpError(500, 'tronSignMessage returned no result')
          return json({ address: result.address, signature: toHex(result.signature) })
        }

        // TIP-191 verify — recovers signer pubkey from sig + checks claimed address.
        if (path === '/tron/verify-message' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TronVerifyMessageRequest)
          // signature is regex-validated to 65 bytes hex by zod; parseHex is belt-and-braces.
          const sig = parseHex(body.signature, 'tronVerifyMessage.signature', 65)
          const message = decodeMessageBody(body.message, body.is_text, 'tronVerifyMessage')
          const ok = await emuWrap(() => wallet.tronVerifyMessage({
            address: body.address,
            signature: sig,
            message,
          }), { operation: 'tronVerifyMessage', chain: 'Tron' })
          return json({ verified: !!ok })
        }

        // TIP-712 typed-data signing (hash mode). Host pre-computes the
        // domainSeparator + message hashes per the TIP-712 spec; device
        // assembles keccak256("\x19\x01" || ds_hash || msg_hash) and signs.
        if (path === '/tron/sign-typed-hash' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TronSignTypedHashRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x800000C3, 0x80000000, 0, 0]
          // Both hashes are regex-validated to 32 bytes hex by zod; parseHex
          // re-checks length defensively in case the schema constraint loosens.
          const dsHash = parseHex(body.domain_separator_hash, 'tronSignTypedHash.domain_separator_hash', 32)
          const msgHash = body.message_hash
            ? parseHex(body.message_hash, 'tronSignTypedHash.message_hash', 32)
            : undefined
          const result: SignedAddress | null = await emuWrap(() => wallet.tronSignTypedHash({
            addressNList,
            domainSeparatorHash: dsHash,
            messageHash: msgHash,
          }), { operation: 'tronSignTypedHash', chain: 'Tron' })
          if (!result) throw new HttpError(500, 'tronSignTypedHash returned no result')
          return json({ address: result.address, signature: toHex(result.signature) })
        }

        // Bare Ed25519 SignMessage for TON. Firmware fences this behind
        // the AdvancedMode policy — without it, expect Failure.
        if (path === '/ton/sign-message' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.TonSignMessageRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x8000025F, 0x80000000]
          const message = decodeMessageBody(body.message, body.is_text, 'tonSignMessage')
          const result: SignedMessage | null = await emuWrap(() => wallet.tonSignMessage({
            addressNList,
            message,
            showDisplay: body.show_display,
          }), { operation: 'tonSignMessage', chain: 'TON' })
          if (!result) throw new HttpError(500, 'tonSignMessage returned no result')
          return json({ publicKey: toHex(result.publicKey), signature: toHex(result.signature) })
        }

        // Domain-separated Solana off-chain message. Firmware constructs
        //   "\xff" || "solana offchain" || version || format || length || msg
        // and Ed25519-signs the envelope.
        if (path === '/solana/sign-offchain-message' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.SolanaSignOffchainMessageRequest)
          const addressNList = body.addressNList || body.address_n || [0x8000002C, 0x800001F5, 0x80000000, 0x80000000]
          const message = decodeMessageBody(body.message, body.is_text, 'solanaSignOffchainMessage')
          // Off-chain spec: 1212-byte ceiling for formats 0/1. Firmware
          // rejects above this anyway; enforcing here surfaces the error
          // pre-USB-roundtrip with a clearer source.
          if (message.length > 1212) {
            throw new HttpError(400, `solanaSignOffchainMessage.message: exceeds 1212-byte off-chain spec ceiling (got ${message.length})`)
          }
          const result: SignedMessage | null = await emuWrap(() => wallet.solanaSignOffchainMessage({
            addressNList,
            version: body.version,
            messageFormat: body.message_format,
            message,
            showDisplay: body.show_display,
          }), { operation: 'solanaSignOffchainMessage', chain: 'Solana' })
          if (!result) throw new HttpError(500, 'solanaSignOffchainMessage returned no result')
          return json({ publicKey: toHex(result.publicKey), signature: toHex(result.signature) })
        }

        // ── TON BUILD + FINALIZE (2 endpoints) ────────────────────────
        // Exposes the local v4R2 BOC builder so thin clients (browser
        // extension, mobile) don't have to embed a TON lib + toncenter
        // plumbing just to construct a transfer. The existing desktop
        // flow in txbuilder/index.ts already uses the same helpers —
        // these endpoints are a thin REST shell around them.
        if (path === '/ton/build-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.TonBuildTransferRequest)

          // Memo cap. Plain-text TON memos are encoded into a single cell
          // alongside the 32-bit op code; ~120 bytes UTF-8 is a safe ceiling
          // (1023-bit cell budget minus framing). Longer memos technically
          // require a continuation cell ref, which buildInternalMessage
          // doesn't emit — without this guard the user gets a cryptic
          // BitWriter overflow deep in the assembler.
          if (body.memo && Buffer.byteLength(body.memo, 'utf8') > 120) {
            throw new HttpError(400, 'memo too large (max 120 bytes UTF-8)')
          }

          // Seqno + wallet-state fetch fails independently; run in parallel
          // so the caller eats one RTT rather than two, and surface both
          // errors via a single diagnostic when the network's down.
          let seqno: number
          let walletState: { initialized: boolean; balance: string }
          try {
            ;[seqno, walletState] = await Promise.all([
              getTonSeqno(body.fromAddress),
              getTonWalletState(body.fromAddress),
            ])
          } catch (e: any) {
            throw new HttpError(502, `TON network error — cannot determine wallet state: ${e.message}`)
          }

          const needsDeploy = !walletState.initialized
          if (needsDeploy && !body.publicKeyHex) {
            // Firmware needs the pubkey to derive the v4R2 contract data
            // cell for StateInit — without it, the first-ever tx from a
            // fresh address can't be constructed. Make the failure loud
            // rather than silently producing an un-broadcastable tx.
            throw new HttpError(400, 'TON wallet not initialized — publicKeyHex required for first-time deployment')
          }

          // 5-minute validity window. The hardware wallet confirmation UI
          // can take 30s+ for a careful user, and the v4R2 wallet
          // contract rejects messages past expireAt — anything tighter
          // than ~2 min risks a "expired" failure after the user already
          // confirmed on the device. If the device-side flow (PIN +
          // passphrase + multi-step confirm) takes longer than 5 min, the
          // caller must call /ton/build-transfer again to refresh expireAt
          // before signing — we have no way to extend it post-hoc without
          // changing the bodyHash the device just signed.
          const expireAt = Math.floor(Date.now() / 1000) + 300

          const build = buildTonTransfer({
            fromAddress: body.fromAddress,
            to: body.toAddress,
            amountNano: body.amountNano,
            memo: body.memo,
            seqno,
            expireAt,
            needsDeploy,
            publicKeyHex: body.publicKeyHex,
          })

          return json({
            build,
            // Convenience fields the client would otherwise have to pluck
            // off `build` — flatten the ones most callers need.
            bodyHash: build.bodyHash,
            rawTx: build.rawTx,
            seqno: build.seqno,
            expireAt: build.expireAt,
            needsDeploy: build.needsDeploy,
            // Approximate fees, so the send screen can show an estimate
            // before the user commits. Released firmware signs bodyHash
            // blind: nothing on the device confirms this figure.
            feeEstimate: needsDeploy ? '0.01' : '0.005',
          })
        }

        if (path === '/ton/finalize-transfer' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.TonFinalizeTransferRequest)

          // Signature is 64 bytes Ed25519. Hex validation in the schema
          // catches length mismatches before they bubble into the
          // assembler as a cryptic BitWriter error.
          const sigBuf = Buffer.from(body.signature, 'hex')
          if (sigBuf.length !== 64) {
            throw new HttpError(400, 'signature must decode to 64 bytes')
          }

          const buildResult = body.build as unknown as TonBuildResult
          if (!buildResult?._internal) {
            throw new HttpError(400, 'build._internal missing — pass the full object returned by /ton/build-transfer')
          }
          if (typeof buildResult.bodyHash !== 'string' || !/^[0-9a-fA-F]{64}$/.test(buildResult.bodyHash)) {
            throw new HttpError(400, 'build.bodyHash missing or not 32-byte hex')
          }

          // Detect a client that mutated _internal (amount, destination,
          // memo, seqno, expireAt) after the device already signed the
          // original bodyHash. Without this, broadcast=false would return
          // a structurally-valid BOC that carries a signature over different
          // bytes than what it now encodes — the caller can't tell the tx
          // is doomed until TonCenter rejects it (or worse, with a collision,
          // never).
          let recomputedHash: string
          try {
            recomputedHash = computeTonBodyHash(buildResult)
          } catch (e: any) {
            throw new HttpError(400, `build object malformed — cannot reconstruct unsigned body: ${e.message}`)
          }
          if (recomputedHash !== buildResult.bodyHash.toLowerCase()) {
            throw new HttpError(400, 'build tampered — _internal state does not match bodyHash')
          }

          const { boc, extMsgHash } = assembleTonSignedBoc(buildResult, sigBuf)

          // broadcast=false lets a caller handle the broadcast elsewhere
          // (offline signing, pre-flight BOC inspection, etc.). Default
          // true because the common path is build → sign → broadcast in
          // one user action.
          const broadcast = body.broadcast !== false
          if (!broadcast) {
            return json({ boc, txid: extMsgHash, broadcasted: false })
          }

          try {
            await broadcastTonBoc(boc)
          } catch (e: any) {
            // Surface the BOC and the txid even on broadcast failure so
            // the caller can retry broadcast without re-signing.
            throw new HttpError(
              502,
              `TON broadcast failed (boc preserved in error payload): ${e.message}`,
              { boc, txid: extMsgHash },
            )
          }

          return json({ boc, txid: extMsgHash, broadcasted: true })
        }

        // ── DEVICE INFO (2 endpoints — read-only) ────────────────────
        if (path === '/system/info/get-features' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const features = await getCachedFeatures(wallet, engine.getCachedFeaturesSnapshot())
          return json(validateResponse(formatFeatures(features), S.FeaturesResponse, path))
        }

        if (path === '/system/info/get-entropy' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.GetEntropyRequest)
          // Chunked collection: the device answers one GetEntropy message at a
          // time — 8192 bytes on firmware with the bulk-audit unlock (7.15+),
          // 1024 on everything older. A short FIRST reply reveals the cap and
          // we adapt instead of failing the whole request; a short reply
          // mid-stream is a real error.
          const ENTROPY_MAX_CHUNK = 8192
          const ENTROPY_MIN_CHUNK = 1024
          let chunkSize = ENTROPY_MAX_CHUNK
          const entropy = new Uint8Array(body.size)
          let collected = 0
          while (collected < body.size) {
            const want = Math.min(chunkSize, body.size - collected)
            const chunk = await emuWrap(
              () => (wallet as any).getEntropy(want),
              { operation: 'getEntropy', opLabel: 'Generate Entropy', chain: 'Device' },
            )
            if (!(chunk instanceof Uint8Array) || chunk.length === 0 || chunk.length > want) {
              throw new HttpError(500, `Device returned ${(chunk as any)?.length ?? 0} entropy bytes; expected ${want}`)
            }
            if (chunk.length < want) {
              if (collected === 0 && chunk.length >= ENTROPY_MIN_CHUNK) {
                chunkSize = chunk.length // older firmware cap discovered
              } else {
                throw new HttpError(500, `Device returned ${chunk.length} entropy bytes; expected ${want}`)
              }
            }
            entropy.set(chunk, collected)
            collected += chunk.length
          }
          return new Response(Buffer.from(entropy), {
            status: 200,
            headers: {
              ...corsHeaders(req),
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(entropy.length),
              'Cache-Control': 'no-store',
            },
          })
        }

        if (path === '/system/info/get-public-key' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.GetPublicKeyRequest)
          const cacheKey = scopedKey(engine, 'pubkey', body, wallet)
          const cached = pubkeyCache.get(cacheKey)
          // A request to show the key must reach the device, never the cache.
          if (cached && !body.show_display) return json(cached)
          await requireWallet(engine)
          const sd = showDisplay(body.show_display)
          const result = await emuWrap(() => wallet.getPublicKeys([{
            addressNList: body.address_n,
            curve: body.ecdsa_curve_name || 'secp256k1',
            showDisplay: sd,
            coin: body.coin_name || 'Bitcoin',
            // A multisig account's key is its standard xpub, as for p2sh (hdwallet
            // sends p2sh as p2pkh here too); the device has no p2wsh key format.
            scriptType: publicKeyScriptType(body.script_type),
          }]), { operation: 'getPublicKeys', chain: 'Bitcoin' }, sd)
          const xpub = result?.[0]?.xpub
          const out = { xpub }
          pubkeyCache.set(cacheKey, out)
          return json(validateResponse(out, S.GetPublicKeyResponse, path))
        }

        // ═══════════════════════════════════════════════════════════════
        // V2 DEVICE MANAGEMENT (5 endpoints — require auth, single-device mode)
        // ═══════════════════════════════════════════════════════════════
        if (path === '/api/v2/devices' && method === 'GET') {
          auth.requireAuth(req)
          const ds = engine.getDeviceState()
          const devices = ds.deviceId ? [{
            device_id: ds.deviceId,
            is_active: true,
            state: ds.state,
            name: ds.label || 'KeepKey',
          }] : []
          return json({ devices, total: devices.length })
        }

        if (path === '/api/v2/devices/active' && method === 'GET') {
          auth.requireAuth(req)
          const ds = engine.getDeviceState()
          if (!ds.deviceId) return json({ error: 'No active device' }, 404)
          return json({ device_id: ds.deviceId, state: ds.state })
        }

        if (path === '/api/v2/devices/paired' && method === 'GET') {
          auth.requireAuth(req)
          const ds = engine.getDeviceState()
          const devices = ds.deviceId ? [{
            device_id: ds.deviceId,
            is_connected: true,
            is_active: true,
            total_frontloads: 0,
            first_seen: new Date().toISOString(),
            last_seen: new Date().toISOString(),
          }] : []
          return json({
            total_paired: devices.length,
            total_connected: devices.length,
            devices,
          })
        }

        if (path === '/api/v2/devices/select' && method === 'POST') {
          auth.requireAuth(req)
          const ds = engine.getDeviceState()
          return json({
            success: true,
            device_id: ds.deviceId || null,
            message: 'Single-device mode — device selected',
          })
        }

        // /api/v2/devices/:id — must come AFTER specific paths above
        if (path.startsWith('/api/v2/devices/') && method === 'GET') {
          auth.requireAuth(req)
          const id = path.split('/').pop()
          const ds = engine.getDeviceState()
          if (!ds.deviceId || ds.deviceId !== id) {
            return json({ error: 'Device not found' }, 404)
          }
          return json({ device_id: ds.deviceId, is_active: true, state: ds.state })
        }

        // ═══════════════════════════════════════════════════════════════
        // SDK-CALLED ENDPOINTS (cache, portfolio, batch pubkeys)
        // ═══════════════════════════════════════════════════════════════
        if (path === '/api/cache/status' && method === 'GET') {
          auth.requireAuth(req)
          return json({
            available: true,
            cached_pubkeys: pubkeyCache.size,
            cached_addresses: addressCache.size,
          })
        }

        if (path === '/api/portfolio' && method === 'GET') {
          auth.requireAuth(req)
          const ds = engine.getDeviceState()
          if (!ds.deviceId) return json({ devices: [], total_value_usd: 0 })
          const cached = engine.isPassphraseWallet ? null : getCachedBalances(ds.deviceId)
          const balances = bitcoinOnlyBalanceList(cached?.balances || [], deviceIsBitcoinOnly())
          const totalUsd = balances.reduce((sum, b) => sum + b.balanceUsd, 0)
          return json({
            devices: [{ state: ds.state }],
            total_value_usd: totalUsd,
          })
        }

        if (path.startsWith('/api/portfolio/') && method === 'GET') {
          auth.requireAuth(req)
          const deviceId = path.split('/').pop()
          const ds = engine.getDeviceState()
          if (!ds.deviceId || ds.deviceId !== deviceId) {
            return json({ error: 'Device not found' }, 404)
          }
          const cached = engine.isPassphraseWallet ? null : getCachedBalances(ds.deviceId)
          const balances = bitcoinOnlyBalanceList(cached?.balances || [], deviceIsBitcoinOnly())
          const totalUsd = balances.reduce((sum, b) => sum + b.balanceUsd, 0)
          return json({
            device_id: ds.deviceId,
            state: ds.state,
            total_value_usd: totalUsd,
          })
        }

        // ── DEBUG PORTFOLIO ENDPOINTS ────────────────────────────────────
        // Verbose read-only views into cached balances, spam analysis, and
        // ── PIONEER URL MANAGEMENT ────────────────────────────────────
        if (path === '/api/pioneer/status' && method === 'GET') {
          const base = callbacks?.getPioneerApiBase?.() ?? 'unknown'
          return json({ url: base, is_default: base === DEFAULT_PIONEER_API_BASE })
        }

        if (path === '/api/pioneer/url' && method === 'POST') {
          auth.requireAuth(req)
          return json({ error: 'Change the Pioneer server in KeepKey Desktop Settings.' }, 403)
        }

        // token visibility overrides. Useful for diagnosing balance/spam issues
        // without needing to dig through the SQLite DB directly.

        if (path === '/api/debug/portfolio' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Unavailable for passphrase wallet sessions' }, 403)
          const ds = engine.getDeviceState()
          const deviceId = ds.deviceId
          if (!deviceId) return json({ error: 'No device connected' }, 503)
          const cached = getCachedBalances(deviceId)
          if (!cached) return json({ deviceId, cached: false, balances: [] })
          const visibilityMap = getAllTokenVisibility()
          const now = Date.now()
          const ageMs = now - cached.updatedAt

          let totalUsd = 0
          let totalTokens = 0
          let confirmedSpam = 0
          let possibleSpam = 0
          let hiddenByUser = 0
          const chains = cached.balances.map(b => {
            totalUsd += b.balanceUsd
            const tokenAnalysis = (b.tokens || []).map(t => {
              totalTokens++
              const override = visibilityMap.get((t.caip || '').toLowerCase()) ?? null
              const spam = detectSpamToken(t, override)
              if (spam.isSpam && spam.level === 'confirmed') confirmedSpam++
              if (spam.isSpam && spam.level === 'possible') possibleSpam++
              if (override === 'hidden') hiddenByUser++
              return { ...t, _spam: spam, _userOverride: override }
            })
            return {
              chainId: b.chainId,
              symbol: b.symbol,
              address: b.address,
              balance: b.balance,
              balanceUsd: b.balanceUsd,
              nativeBalanceUsd: b.nativeBalanceUsd,
              tokenCount: tokenAnalysis.length,
              tokens: tokenAnalysis,
            }
          })

          return json({
            deviceId,
            cached: true,
            updatedAt: cached.updatedAt,
            ageMs,
            ageSec: Math.round(ageMs / 1000),
            summary: { totalUsd, totalChains: chains.length, totalTokens, confirmedSpam, possibleSpam, hiddenByUser },
            chains,
          })
        }

        if (path === '/api/debug/portfolio/chains' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Unavailable for passphrase wallet sessions' }, 403)
          const ds = engine.getDeviceState()
          const deviceId = ds.deviceId
          if (!deviceId) return json({ error: 'No device connected' }, 503)
          const cached = getCachedBalances(deviceId)
          if (!cached) return json({ deviceId, cached: false, chains: [] })
          const now = Date.now()
          return json({
            deviceId,
            updatedAt: cached.updatedAt,
            ageMs: now - cached.updatedAt,
            chains: cached.balances.map(b => ({
              chainId: b.chainId,
              symbol: b.symbol,
              address: b.address,
              balance: b.balance,
              balanceUsd: b.balanceUsd,
              nativeBalanceUsd: b.nativeBalanceUsd ?? null,
              tokenCount: b.tokens?.length ?? 0,
            })),
          })
        }

        if (path === '/api/debug/portfolio/tokens' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Unavailable for passphrase wallet sessions' }, 403)
          const ds = engine.getDeviceState()
          const deviceId = ds.deviceId
          if (!deviceId) return json({ error: 'No device connected' }, 503)
          const cached = getCachedBalances(deviceId)
          if (!cached) return json({ deviceId, cached: false, tokens: [] })
          const visibilityMap = getAllTokenVisibility()
          const tokens: any[] = []
          for (const b of cached.balances) {
            for (const t of b.tokens || []) {
              const override = visibilityMap.get((t.caip || '').toLowerCase()) ?? null
              const spam = detectSpamToken(t, override)
              tokens.push({ chain: b.chainId, ...t, _spam: spam, _userOverride: override })
            }
          }
          tokens.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))
          return json({ deviceId, total: tokens.length, tokens })
        }

        if (path === '/api/debug/portfolio/spam' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Unavailable for passphrase wallet sessions' }, 403)
          const ds = engine.getDeviceState()
          const deviceId = ds.deviceId
          if (!deviceId) return json({ error: 'No device connected' }, 503)
          const cached = getCachedBalances(deviceId)
          if (!cached) return json({ deviceId, cached: false, spam: [] })
          const visibilityMap = getAllTokenVisibility()
          const showPossible = new URL(req.url).searchParams.get('level') !== 'confirmed'
          const spam: any[] = []
          for (const b of cached.balances) {
            for (const t of b.tokens || []) {
              const override = visibilityMap.get((t.caip || '').toLowerCase()) ?? null
              const result = detectSpamToken(t, override)
              if (!result.isSpam) continue
              if (!showPossible && result.level !== 'confirmed') continue
              spam.push({ chain: b.chainId, ...t, _spam: result, _userOverride: override })
            }
          }
          spam.sort((a, b) => {
            if (a._spam.level === b._spam.level) return (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0)
            return a._spam.level === 'confirmed' ? -1 : 1
          })
          return json({ deviceId, total: spam.length, spam })
        }

        // ── Pioneer diagnostic: drive a full chunked portfolio call and report results ──
        if (path === '/api/debug/pioneer-audit' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Unavailable for passphrase wallet sessions' }, 403)
          const ds = engine.getDeviceState()
          const deviceId = ds.deviceId
          if (!deviceId) return json({ error: 'No device connected' }, 503)

          // Build pubkey list from cached DB entries (avoids device round-trips)
          const cachedPks = getCachedPubkeys(deviceId)
          const pubkeys: Array<{ caip: string; pubkey: string; label: string }> = []

          // getCachedPubkeys() returns chainId but not caip — derive from the shared CHAINS registry
          // so new chains added to chains.ts are automatically covered.
          const chainIdToCaip = new Map(CHAINS.map(c => [c.id, c.caip]))

          // UTXO (xpubs) and non-EVM address-based entries
          for (const pk of cachedPks) {
            const caip = chainIdToCaip.get(pk.chainId) || ''
            if (pk.xpub) pubkeys.push({
              caip,
              pubkey: pk.chainId === 'bitcoin'
                ? utxoDiscoveryKey(pk.xpub, pk.scriptType || 'p2pkh')
                : pk.xpub,
              label: `${pk.chainId}:xpub`,
            })
            else if (pk.address) pubkeys.push({ caip, pubkey: pk.address, label: `${pk.chainId}:addr` })
          }

          // EVM chains — use ETH address from cache for each supported EVM chain
          const ethCachedPk = cachedPks.find(p => p.chainId === 'ethereum' && p.address)
          if (ethCachedPk?.address) {
            const evmCaips: Array<[string, string]> = [
              ['eip155:1/slip44:60', 'ethereum'],
              ['eip155:137/slip44:966', 'polygon'],
              ['eip155:42161/slip44:60', 'arbitrum'],
              ['eip155:10/slip44:60', 'optimism'],
              ['eip155:43114/slip44:60', 'avalanche'],
              ['eip155:56/slip44:60', 'bsc'],
              ['eip155:8453/slip44:60', 'base'],
              ['eip155:100/slip44:60', 'gnosis'],
            ]
            for (const [caip, label] of evmCaips) {
              if (!pubkeys.find(p => p.caip === caip)) {
                pubkeys.push({ caip, pubkey: ethCachedPk.address, label: `${label}:evm` })
              }
            }
          }

          // Cached non-EVM addresses (cosmos, xrp, etc.)
          const cachedBalances = getCachedBalances(deviceId)
          if (cachedBalances) {
            const cosmosChains: Record<string, string> = {
              cosmos: 'cosmos:cosmoshub-4/slip44:118',
              thorchain: 'cosmos:thorchain-mainnet-v1/slip44:931',
              mayachain: 'cosmos:mayachain-mainnet-v1/slip44:931',
              osmosis: 'cosmos:osmosis-1/slip44:118',
            }
            for (const b of cachedBalances.balances) {
              const caip = cosmosChains[b.chainId]
              if (caip && b.address && !b.address.startsWith('xpub') && !b.address.startsWith('zpub') && !b.address.startsWith('ypub')) {
                if (!pubkeys.find(p => p.caip === caip)) {
                  pubkeys.push({ caip, pubkey: b.address, label: `${b.chainId}:addr` })
                }
              }
              if (b.chainId === 'ripple' && b.address) {
                const xrpCaip = 'ripple:4109c6f2045fc7eff4cde8f9905d19c2/slip44:144'
                if (!pubkeys.find(p => p.caip === xrpCaip)) {
                  pubkeys.push({ caip: xrpCaip, pubkey: b.address, label: 'ripple:addr' })
                }
              }
            }
          }

          const CHUNK_SIZE = 8
          const chunks: typeof pubkeys[] = []
          for (let i = 0; i < pubkeys.length; i += CHUNK_SIZE) chunks.push(pubkeys.slice(i, i + CHUNK_SIZE))

          // Call Pioneer for each chunk
          let pioneer: any
          if (!callbacks?.getPioneer) throw new HttpError(503, 'Pioneer is unavailable')
          try { pioneer = await callbacks.getPioneer() } catch (e: any) {
            return json({ error: `Pioneer init failed: ${e.message}`, pubkeyCount: pubkeys.length })
          }

          const chunkResults: any[] = []
          for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i]
            const t0 = Date.now()
            try {
              const resp = await Promise.race([
                pioneer.GetPortfolioBalances({ pubkeys: chunk.map(p => ({ caip: p.caip, pubkey: p.pubkey })) }, { forceRefresh: true }),
                new Promise<never>((_, rej) => setTimeout(() => rej(new Error('60s timeout')), 60000)),
              ])
              const entries = Array.isArray(resp?.data) ? resp.data : (Array.isArray(resp?.data?.balances) ? resp.data.balances : (Array.isArray(resp) ? resp : []))
              chunkResults.push({
                chunk: i + 1,
                pubkeys: chunk.map(p => ({ caip: p.caip, label: p.label, pubkey: p.pubkey.substring(0, 20) + '...' })),
                ok: true,
                durationMs: Date.now() - t0,
                entryCount: entries.length,
                entries: entries.map((e: any) => ({
                  caip: e.caip, symbol: e.symbol, balance: e.balance, valueUsd: e.valueUsd,
                  dataSource: e.dataSource, isStale: e.isStale,
                })),
              })
            } catch (e: any) {
              chunkResults.push({
                chunk: i + 1,
                pubkeys: chunk.map(p => ({ caip: p.caip, label: p.label })),
                ok: false,
                durationMs: Date.now() - t0,
                error: e?.message || String(e),
              })
            }
          }

          const succeeded = chunkResults.filter(r => r.ok).length
          const failed = chunkResults.filter(r => !r.ok).length
          return json({
            deviceId,
            pubkeyCount: pubkeys.length,
            chunkCount: chunks.length,
            chunkSize: CHUNK_SIZE,
            succeeded,
            failed,
            pioneerUrl: callbacks?.getPioneerApiBase?.() || 'unknown',
            chunks: chunkResults,
          })
        }

        if (path === '/api/debug/token-visibility' && method === 'GET') {
          auth.requireAuth(req)
          const hidden = getTokensByVisibility('hidden')
          const visible = getTokensByVisibility('visible')
          return json({
            total: hidden.length + visible.length,
            hidden: hidden.map(r => ({ caip: r.caip, updatedAt: r.updatedAt })),
            visible: visible.map(r => ({ caip: r.caip, updatedAt: r.updatedAt })),
          })
        }

        if (path.startsWith('/api/debug/token-visibility/') && method === 'PUT') {
          auth.requireAuth(req)
          const caip = decodeURIComponent(path.slice('/api/debug/token-visibility/'.length))
          if (!caip) return json({ error: 'caip required in path' }, 400)
          const body = await req.json().catch(() => ({})) as any
          const status = body?.status
          if (status !== 'visible' && status !== 'hidden') {
            return json({ error: 'body.status must be "visible" or "hidden"' }, 400)
          }
          setTokenVisibility(caip, status)
          return json({ caip, status, updated: true })
        }

        if (path.startsWith('/api/debug/token-visibility/') && method === 'DELETE') {
          auth.requireAuth(req)
          const caip = decodeURIComponent(path.slice('/api/debug/token-visibility/'.length))
          if (!caip) return json({ error: 'caip required in path' }, 400)
          removeTokenVisibility(caip)
          return json({ caip, removed: true })
        }

        if (path === '/api/pubkeys/batch' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          // During setup the device runs the bootloader, factory firmware, no
          // wallet, or firmware so old that setup updates the bootloader first
          // (e.g. 5.2.4 on bootloader 1.0.2): it answers derivations with a
          // Failure ("Unknown message"). Do not ask it until setup is done. A
          // device whose user skipped a firmware update keeps working.
          const setupState = engine.getDeviceState()
          if (setupState.bootloaderMode || setupState.factoryFirmware || setupState.needsInit
            || (setupState.state === 'needs_firmware' && setupState.needsBootloaderUpdate)) {
            throw new HttpError(503, 'Device is being set up: no wallet to derive addresses from yet')
          }
          const body = await parseRequest(req, S.BatchPubkeysRequest)
          const batchSessionKey = scopedKey(engine, 'batch-request', null, wallet)
          const paths = body.paths || []
          const results: any[] = []

          for (const p of paths) {
            if (!p.address_n || !Array.isArray(p.address_n)) continue

            // ── Address-type paths (non-UTXO: XRP, ETH, Cosmos, etc.) ──
            // SDK sends type='address' for chains that need actual addresses, not xpubs.
            if (p.type === 'address') {
              // Bitcoin-only firmware can't derive any non-UTXO chain — this whole
              // branch. Skip quietly (the device would reject with "Unknown message").
              if (deviceIsBitcoinOnly()) continue
              const primaryNetwork = (p.networks || [])[0] || ''
              const addrCacheKey = scopedKey(engine, 'batch-addr', { n: p.address_n, net: primaryNetwork }, wallet)
              const cachedAddr = addressCache.get(addrCacheKey)
              if (cachedAddr) {
                results.push({
                  pubkey: cachedAddr,
                  address: cachedAddr,
                  path: addressNListToBIP32(p.address_n),
                  pathMaster: addressNListToBIP32(p.address_n.slice(0, 3)),
                  scriptType: p.script_type || 'p2pkh',
                  networks: p.networks || [],
                  type: 'address',
                  note: p.note,
                  addressNList: p.address_n,
                })
                continue
              }

              try {
                await requireWallet(engine)
                const coinType = p.address_n.length >= 2 ? (p.address_n[1] >= 0x80000000 ? p.address_n[1] - 0x80000000 : p.address_n[1]) : 0
                // Extend account-level path (3 elements) to full derivation path
                const addrNList = p.address_n.length <= 3 ? [...p.address_n, 0, 0] : p.address_n
                let address = ''

                if (coinType === 60) {
                  const r = await wallet.ethGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (coinType === 144) {
                  const r = await wallet.rippleGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (primaryNetwork.includes('thorchain')) {
                  const r = await wallet.thorchainGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (primaryNetwork.includes('maya')) {
                  const r = await wallet.mayachainGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (primaryNetwork.includes('osmosis')) {
                  const r = await wallet.osmosisGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (coinType === 118 || coinType === 931) {
                  const r = await wallet.cosmosGetAddress({ addressNList: addrNList, showDisplay: false })
                  address = typeof r === 'string' ? r : r?.address || ''
                } else if (coinType === 501) {
                  if (!requireChainSupport('solana')) {
                    const solNList = p.address_n
                    const r = await wallet.solanaGetAddress({ addressNList: solNList, showDisplay: false })
                    address = typeof r === 'string' ? r : (r as any)?.address || ''
                  }
                } else if (coinType === 195) {
                  if (!requireChainSupport('tron')) {
                    const r = await wallet.tronGetAddress({ addressNList: addrNList, showDisplay: false })
                    address = typeof r === 'string' ? r : (r as any)?.address || ''
                  }
                } else if (coinType === 607) {
                  if (!requireChainSupport('ton')) {
                    const tonNList = p.address_n
                    const r = await wallet.tonGetAddress({ addressNList: tonNList, showDisplay: false, bounceable: false })
                    address = typeof r === 'string' ? r : (r as any)?.address || ''
                  }
                }

                if (address) {
                  addressCache.set(addrCacheKey, address)
                  auth.saveAccount(address, addrNList)
                }

                results.push({
                  pubkey: address,
                  address,
                  path: addressNListToBIP32(p.address_n),
                  pathMaster: addressNListToBIP32(p.address_n.slice(0, 3)),
                  scriptType: p.script_type || 'p2pkh',
                  networks: p.networks || [],
                  type: 'address',
                  note: p.note,
                  addressNList: p.address_n,
                })
              } catch (err: any) {
                if (err instanceof HttpError) throw err // the device is locked or wiping: not a per-path miss
                console.warn(`[REST] batch address failed for path ${JSON.stringify(p.address_n)}:`, err?.message)
              }
              continue
            }

            // ── xpub/ypub/zpub-type paths (UTXO chains) ──
            const coinType = p.address_n.length >= 2 ? (p.address_n[1] >= 0x80000000 ? p.address_n[1] - 0x80000000 : p.address_n[1]) : 0
            const rawCoin = p.coin || SLIP44_TO_COIN[coinType] || 'Bitcoin'
            const coin = TICKER_TO_COIN[rawCoin] || rawCoin
            // Filter before the cache lookup. The same physical device id may
            // have cached altcoin xpubs before being flashed BTC-only.
            if (deviceIsBitcoinOnly() && !bitcoinOnlyPublicKeyPathAllowed({ ...p, coin })) continue

            const cacheKey = scopedKey(engine, 'batch-pubkey', { address_n: p.address_n, script_type: p.script_type }, wallet)
            const cached = pubkeyCache.get(cacheKey)
            if (cached) {
              results.push({
                pubkey: cached.xpub || '',
                address: '',
                path: addressNListToBIP32(p.address_n),
                pathMaster: addressNListToBIP32(p.address_n.slice(0, 3)),
                scriptType: p.script_type || 'p2pkh',
                networks: p.networks || [],
                type: p.type || 'xpub',
                note: p.note,
                addressNList: p.address_n,
              })
              continue
            }
            try {
              await requireWallet(engine)
              const result = await wallet.getPublicKeys([{
                addressNList: p.address_n,
                curve: 'secp256k1',
                showDisplay: false,
                coin,
                scriptType: publicKeyScriptType(p.script_type),
              }])
              const xpub = result?.[0]?.xpub || ''
              const out = { xpub }
              pubkeyCache.set(cacheKey, out)
              results.push({
                pubkey: xpub,
                address: '',
                path: addressNListToBIP32(p.address_n),
                pathMaster: addressNListToBIP32(p.address_n.slice(0, 3)),
                scriptType: p.script_type || 'p2pkh',
                networks: p.networks || [],
                type: p.type || 'xpub',
                note: p.note,
                addressNList: p.address_n,
              })
            } catch (err: any) {
              if (err instanceof HttpError) throw err // the device is locked or wiping: not a per-path miss
              console.warn(`[REST] batch pubkey failed for path ${JSON.stringify(p.address_n)} coin=${coin} scriptType=${p.script_type}:`, err?.message)
            }
          }

          // Reject a batch that spans two wallets, even if later items derive
          // successfully after the old cache was invalidated.
          walletCacheSession.assertCurrent(batchSessionKey)
          return json({ pubkeys: results, cached_count: results.length, total_requested: paths.length })
        }

        // ═══════════════════════════════════════════════════════════════
        // SIGNING HISTORY / AUDIT LOG (auth-required — exposes payloads)
        // PRIVACY: standard-wallet history is hidden during passphrase sessions,
        // matching the RPC `getApiLogs` / `getRecentActivity` behavior.
        // ═══════════════════════════════════════════════════════════════
        if (path === '/api/v1/activity/recent' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ entries: [], count: 0 })
          const scope = getWalletDbScope()
          if (!scope) return json({ entries: [], count: 0 })
          const url = new URL(req.url)
          const q = url.searchParams
          const limitRaw = q.get('limit')
          const limit = limitRaw === null ? 50 : Number(limitRaw)
          if (!Number.isFinite(limit)) {
            throw new HttpError(400, 'Invalid limit: must be a number')
          }
          const entries = bitcoinOnlyActivityList(getRecentActivityFromLog(
            Math.min(Math.max(limit, 1), 500),
            q.get('chainId') || q.get('chain') || undefined,
            scope.deviceId,
            scope.walletId,
          ), deviceIsBitcoinOnly())
          return json({ entries, count: entries.length })
        }

        if (path === '/api/v1/activity' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ entries: [], count: 0 })
          const scope = getWalletDbScope()
          if (!scope) return json({ entries: [], count: 0 })
          const url = new URL(req.url)
          const q = url.searchParams
          const parseNumParam = (name: string): number | undefined => {
            const raw = q.get(name)
            if (raw === null) return undefined
            const n = Number(raw)
            if (!Number.isFinite(n)) {
              throw new HttpError(400, `Invalid ${name}: must be a number`)
            }
            return n
          }
          const entries = bitcoinOnlyActivityList(findApiLogs({
            ...scope,
            route:        q.get('route')         || undefined,
            activityType: q.get('activityType')  || undefined,
            txid:         q.get('txid')          || undefined,
            chain:        q.get('chain')         || undefined,
            since:        parseNumParam('since'),
            until:        parseNumParam('until'),
            limit:        parseNumParam('limit'),
            offset:       parseNumParam('offset'),
          }), deviceIsBitcoinOnly())
          return json({ entries, count: entries.length })
        }

        if (path === '/api/v1/activity/rebuild' && method === 'POST') {
          auth.requireAuth(req)
          if (getSetting('offline_mode') === '1' && isOfflineNetworkRoute(path, method)) {
            throw new HttpError(503, 'OFFLINE: activity rebuild is disabled in offline mode')
          }
          if (engine.isPassphraseWallet) {
            return json({ error: 'Activity rebuild is not available for passphrase-protected wallets' }, 403)
          }
          const scope = getWalletDbScope()
          if (!scope) {
            return json({ error: 'Wallet scope is not ready. Unlock the device and wait for seed identity.' }, 409)
          }
          const wallet = await requireWallet(engine)
          reqBody = await req.json().catch(() => ({}))
          const body = (reqBody && typeof reqBody === 'object') ? reqBody as ActivityHistoryRebuildOptions : {}
          const chainIds = [
            ...(Array.isArray(body.chainIds) ? body.chainIds : []),
            ...(typeof body.chainId === 'string' ? [body.chainId] : []),
          ]
          if (deviceIsBitcoinOnly() && chainIds.some(id => id !== 'bitcoin' && id !== 'BTC')) {
            throw new HttpError(501, 'non-Bitcoin activity rebuild is not available on bitcoin-only firmware')
          }
          const unknown = chainIds.filter(id => !CHAINS.some(c => c.id === id || c.symbol === id))
          if (unknown.length > 0) {
            return json({ error: `Unknown chain id(s): ${unknown.join(', ')}` }, 400)
          }
          const isCurrent = () => sessionEpoch === callbacks?.getSessionEpoch?.() && wallet === engine.wallet
            && !engine.isPassphraseWallet && engine.getDeviceState().state === 'ready' && getWalletDbScope()?.walletId === scope.walletId
          const includesBitcoin = !chainIds.length || chainIds.includes('bitcoin') || chainIds.includes('BTC')
          const bitcoin = includesBitcoin ? await callbacks?.prepareBitcoinHistory?.(scope.walletId, isCurrent, !!body.dryRun) : undefined
          if (!isCurrent()) throw new WalletSessionChangedError()
          const result = await rebuildActivityHistory({
            wallet,
            scope,
            chains: bitcoinOnlyChainList(CHAINS, deviceIsBitcoinOnly()),
            firmwareVersion: engine.getDeviceState().firmwareVersion,
            options: { ...body, accountIndices: body.accountIndices ?? (body.accountIndex == null ? bitcoin?.accountIndices : undefined) },
            btcWalletXpubs: bitcoin?.btcWalletXpubs,
            btcContinue: bitcoin?.btcContinue,
            addedAccounts: chain => addedAccounts(chain, { seed: engine.currentSeedEthAddress, deviceId: scope.deviceId, hidden: false }),
            isCurrent,
          })
          callbacks?.onActivityChanged?.()
          return json(result)
        }

        if (path.startsWith('/api/v1/activity/') && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Not found' }, 404)
          const scope = getWalletDbScope()
          if (!scope) return json({ error: 'Not found' }, 404)
          const tail = path.split('/').pop() || ''
          const id = Number(tail)
          if (!Number.isFinite(id) || !Number.isInteger(id)) {
            return json({ error: 'Invalid id' }, 400)
          }
          const entry = getApiLogById(id, scope.deviceId, scope.walletId)
          const visible = entry
            ? bitcoinOnlyActivityList([entry], deviceIsBitcoinOnly())[0]
            : undefined
          if (!visible) return json({ error: 'Not found' }, 404)
          return json(visible)
        }

        // ═══════════════════════════════════════════════════════════════
        // SWAP HISTORY (auth-required — reports / external tooling)
        // PRIVACY: standard-wallet history is hidden during passphrase
        // sessions, matching the RPC `getSwapHistory` behavior.
        // Read-only — the table is owned by swap-tracker / executeSwap.
        // ═══════════════════════════════════════════════════════════════
        if (path === '/api/v1/swaps/stats' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) {
            return json({ totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 })
          }
          const scope = getWalletDbScope()
          if (!scope) return json({ totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 })
          return json(getSwapHistoryStats(scope.deviceId, scope.walletId))
        }

        // Dashboard: the grid shared by every wallet. Read-only for agents (edits are made in the app).
        // PRIVACY: a passphrase session never reads the standard wallet's cached totals.
        if (path === '/api/v1/dashboard' && method === 'GET') {
          auth.requireAuth(req)
          return json({ dashboards: dashboardsSnapshot(listDashboards(), listDashboardTiles(), deviceId => engine.isPassphraseWallet ? null : getCachedBalances(deviceId), tile => tile.config.kind === 'keepkey' && !engine.isPassphraseWallet ? savedDeviceLabel(tile.config.deviceId) : undefined) })
        }

        if (path === '/api/v1/swaps' && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ entries: [], count: 0 })
          const scope = getWalletDbScope()
          if (!scope) return json({ entries: [], count: 0 })
          const url = new URL(req.url)
          const q = url.searchParams
          const parseNumParam = (name: string): number | undefined => {
            const raw = q.get(name)
            if (raw === null) return undefined
            const n = Number(raw)
            if (!Number.isFinite(n)) throw new HttpError(400, `Invalid ${name}: must be a number`)
            return n
          }
          // Whitelist `status` so callers can't smuggle arbitrary text into the
          // query — invalid values get rejected loudly instead of silently
          // returning everything via a no-match LIKE.
          const VALID_STATUSES: ReadonlyArray<SwapTrackingStatus | 'all'> = [
            'all', 'pending', 'confirming', 'output_detected', 'output_confirming',
            'output_confirmed', 'completed', 'failed', 'refunded',
          ]
          const rawStatus = q.get('status')
          let status: SwapTrackingStatus | 'all' | undefined
          if (rawStatus !== null) {
            if (!VALID_STATUSES.includes(rawStatus as any)) {
              throw new HttpError(400, `Invalid status: ${rawStatus} (allowed: ${VALID_STATUSES.join(', ')})`)
            }
            status = rawStatus as SwapTrackingStatus | 'all'
          }
          const entries = getSwapHistory({
            ...scope,
            status,
            asset:    q.get('asset')   || undefined,
            fromDate: parseNumParam('fromDate'),
            toDate:   parseNumParam('toDate'),
            limit:    parseNumParam('limit'),
            offset:   parseNumParam('offset'),
          })
          return json({ entries, count: entries.length })
        }

        if (path.startsWith('/api/v1/swaps/') && method === 'GET') {
          auth.requireAuth(req)
          if (engine.isPassphraseWallet) return json({ error: 'Not found' }, 404)
          const scope = getWalletDbScope()
          if (!scope) return json({ error: 'Not found' }, 404)
          const tail = path.split('/').pop() || ''
          if (!tail) return json({ error: 'Invalid txid' }, 400)
          const record = getSwapHistoryByTxid(tail, scope.deviceId, scope.walletId)
          if (!record) return json({ error: 'Not found' }, 404)
          const query = new URL(req.url).searchParams
          if (query.get('refresh') === 'true') {
            if (!callbacks?.refreshSwapStatus) return json({ error: 'Live swap refresh is not available on this Desktop. Update KeepKey Desktop.' }, 503)
            const epoch = callbacks.getSessionEpoch?.()
            const key = JSON.stringify([scope.walletId, epoch, tail])
            let pending = swapStatusReads.get(key)
            if (!pending) {
              pending = callbacks.refreshSwapStatus(tail, scope, query.get('rescan') === 'true')
                .finally(() => { swapStatusReads.delete(key) })
              swapStatusReads.set(key, pending)
            }
            const live = await pending
            const current = getWalletDbScope()
            if (engine.isPassphraseWallet || current?.walletId !== scope.walletId || current?.deviceId !== scope.deviceId
              || callbacks.getSessionEpoch?.() !== epoch) return json({ error: 'Not found' }, 404)
            const updated = getSwapHistoryByTxid(tail, scope.deviceId, scope.walletId)
            if (!updated) return json({ error: 'Not found' }, 404)
            return json({ ...updated, statusCheck: live?.statusCheck ?? { checkedAt: Date.now(), error: 'unavailable' } })
          }
          return json(record)
        }

        // ═══════════════════════════════════════════════════════════════
        // SWAP AVAILABILITY (debug — picker classification visibility)
        // Returns the same data the AssetPickerDialog uses to decide
        // whether each row is selectable. Keyed by CAIP-19. Auth-gated.
        //   GET /api/v1/swap/availability/:caip          — single asset
        //   GET /api/v1/swap/discovery?q=&limit=&status= — search + filter
        // ═══════════════════════════════════════════════════════════════
        if (path.startsWith('/api/v1/swap/availability/') && method === 'GET') {
          auth.requireAuth(req)
          // Path is "/api/v1/swap/availability/<caip>" — caip itself contains
          // ':' and '/' so we can't naively split. Slice from the prefix.
          const caip = decodeURIComponent(path.slice('/api/v1/swap/availability/'.length))
          if (!caip) return json({ error: 'Missing caip' }, 400)
          const { assessWithFirmware, networkDisplayName, chainMetaForCaip2 } = await import('../shared/swap-discovery')
          const slash = caip.indexOf('/')
          const chainCaip2 = slash >= 0 ? caip.slice(0, slash) : caip
          // Mirror the picker: gate by the connected device's firmware so e.g.
          // ZEC reports `unsupported_firmware` below 7.17.0. Passing this
          // picker gate does not qualify the device for Nu7 signing.
          return json({
            caip,
            chainCaip2,
            chainDisplayName: networkDisplayName(chainCaip2),
            chainKnownToVault: !!chainMetaForCaip2(chainCaip2),
            assessment: assessWithFirmware(caip, engine.getDeviceState().firmwareVersion),
          })
        }

        if (path === '/api/v1/swap/discovery' && method === 'GET') {
          auth.requireAuth(req)
          const url = new URL(req.url)
          const q = url.searchParams.get('q') || ''
          const statusFilter = url.searchParams.get('status')
          const limitRaw = url.searchParams.get('limit')
          const limit = limitRaw ? Math.max(1, Math.min(500, Number(limitRaw))) : 50
          if (limitRaw && !Number.isFinite(Number(limitRaw))) {
            throw new HttpError(400, `Invalid limit: ${limitRaw}`)
          }

          const { buildAssetEntries, buildSearchIndex, searchEntries, bucketFor } = await import('../shared/swap-discovery')
          // Debug endpoint — uses the same swappable list as the picker but
          // intentionally drops balances. The classification (status, providers,
          // bucket) is what callers want to inspect; balances would skew rows
          // into bucket 0/1 and conflate UX-state with matrix correctness.
          const { getSwapAssets } = await import('./swap')
          const swappable = await getSwapAssets()
          // Mirror the picker, which firmware-gates rows — pass the device's
          // firmware so the classification matches what the UI actually shows.
          const entries = await buildAssetEntries({ swappable, balances: [], firmwareVersion: engine.getDeviceState().firmwareVersion })
          const idx = buildSearchIndex(entries)
          let results = searchEntries(idx, q)
          if (statusFilter) {
            const allowed = ['swappable', 'unknown', 'unsupported_chain', 'unsupported_token', 'unsupported_firmware']
            if (!allowed.includes(statusFilter)) {
              throw new HttpError(400, `Invalid status: ${statusFilter} (allowed: ${allowed.join(', ')})`)
            }
            results = results.filter(e => e.availability.status === statusFilter)
          }
          return json({
            query: q,
            statusFilter: statusFilter || null,
            totalUniverse: entries.length,
            matched: results.length,
            entries: results.slice(0, limit).map(e => ({
              caip: e.caip,
              chainId: e.chainId,
              symbol: e.symbol,
              name: e.name,
              isNative: e.isNative,
              hasBalance: !!e.balance,
              pioneerSwappable: !!e.swappable,
              bucket: bucketFor(e),
              availability: e.availability,
            })),
          })
        }

        // ═══════════════════════════════════════════════════════════════
        // SYSTEM MANAGEMENT (keepkey-desktop compatible — require auth)
        // ═══════════════════════════════════════════════════════════════
        if (path === '/system/info/list-coins' && method === 'POST') {
          auth.requireAuth(req)
          // Monero has no REST surface (its wallet is the local sidecar, behind the monero* RPCs).
          const visibleChains = (deviceIsBitcoinOnly() ? bitcoinOnlyCoinList(CHAINS) : CHAINS).filter(c => c.chainFamily !== 'monero')
          return json(visibleChains.map(c => ({
            coin_name: c.coin,
            coin_shortcut: c.symbol,
            chain: c.chain,
            chain_family: c.chainFamily,
            network_id: c.networkId,
            caip: c.caip,
            decimals: c.decimals,
          })))
        }

        if (path === '/system/apply-settings' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.ApplySettingsRequest)
          const settings: any = {}
          if (body.label !== undefined) settings.label = body.label
          if (body.use_passphrase !== undefined) settings.usePassphrase = body.use_passphrase
          if (body.autolock_delay_ms !== undefined) settings.autoLockDelayMs = body.autolock_delay_ms
          await wallet.applySettings(settings)
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/change-pin' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.ChangePinRequest).catch(() => ({} as any))
          if (engine.isEmulator) {
            // Share the UI's visible confirmation gate and PIN prompt state.
            if (body.remove) await engine.removePin()
            else await engine.changePin()
          } else if (body.remove) {
            await wallet.removePin()
          } else {
            await wallet.changePin()
          }
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/apply-policies' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.ApplyPoliciesRequest)
          // AdvancedMode off ends the Studio provider-key session, as the RPC path does.
          callbacks?.onPolicyApplied?.(body as { policyName?: unknown; enabled?: unknown })
          await wallet.applyPolicy(body)
          featuresCache = null
          try {
            await engine.refreshFeaturesSnapshot()
          } catch (e: any) {
            engine.invalidateFeaturesSnapshot()
            console.warn('[REST] Applied policy but failed to refresh features:', e?.message || e)
          }
          return json({ success: true })
        }

        if (path === '/system/wipe-device' && method === 'POST') {
          auth.requireAuth(req)
          await requireWallet(engine, { whileLocked: true })
          const outcome = await engine.wipeDevice()
          featuresCache = null
          if (outcome === 'deferred') return json({ error: WIPE_AFTER_REPLUG_MESSAGE }, 500)
          if (outcome !== 'wiped') return json({ error: 'The device did not confirm the wipe.' }, 500)
          return json({ success: true })
        }

        if (path === '/system/clear-session' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          await wallet.clearSession()
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/initialize/reset-device' && method === 'POST') {
          auth.requireAuth(req)
          // A fresh device has no wallet to unlock. Keep the normal lease/PIN
          // gate for initialized devices, including ones being reset again.
          const wallet = await requireWallet(engine, { whileLocked: engine.getDeviceState().state === 'needs_init' })
          const body = await parseRequest(req, S.ResetDeviceRequest)
          await wallet.reset({
            entropy: body.word_count ? ({ 12: 128, 18: 192, 24: 256 } as Record<number, 128 | 192 | 256>)[body.word_count] || 128 : 128,
            label: body.label || 'KeepKey',
            pin: body.pin_protection ?? true,
            passphrase: body.passphrase_protection ?? false,
            autoLockDelayMs: DEFAULT_AUTO_LOCK_MS,
          })
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/initialize/recover-device' && method === 'POST') {
          const client = auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: engine.getDeviceState().state === 'needs_init' })
          const body = await parseRequest(req, S.RecoverDeviceRequest)
          // beginRecovery sets setupInProgress so syncState()/getFeatures()
          // back off the transport — a concurrent GetFeatures corrupts the
          // CharacterAck exchange (engine syncState comment). It also binds
          // this recovery to the calling client so no other paired app can
          // drive the character input.
          engine.beginRecovery(client.apiKey)
          try {
            // Same as engine.recoverDevice: firmware 7.14.2 aborts a recovery
            // when the stored auto-lock runs out, so store a long one first.
            // Best effort; a refusal recovers as before. Wiped devices only:
            // a set-up wallet refuses RecoveryDevice and keeps its own lock.
            if (engine.getDeviceState().state === 'needs_init') {
              try {
                await wallet.applySettings({ autoLockDelayMs: RECOVERY_AUTO_LOCK_MS })
              } catch (err) {
                console.warn('[REST] Recovery auto-lock not applied, recovering anyway:', err instanceof Error ? err.message : String(err))
              }
            }
            await wallet.recover({
              entropy: body.word_count ? ({ 12: 128, 18: 192, 24: 256 } as Record<number, 128 | 192 | 256>)[body.word_count] || 128 : 128,
              label: body.label || 'KeepKey',
              pin: body.pin_protection ?? true,
              passphrase: body.passphrase_protection ?? false,
              autoLockDelayMs: DEFAULT_AUTO_LOCK_MS,
            })
          } finally {
            engine.endRecovery()
          }
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/initialize/load-device' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: engine.getDeviceState().state === 'needs_init' })
          const body = await parseRequest(req, S.LoadDeviceRequest)
          await wallet.loadDevice(body)
          featuresCache = null
          return json({ success: true })
        }

        if (path === '/system/recovery/pin' && method === 'POST') {
          const client = auth.requireAuth(req)
          const wallet = await requireWallet(engine, { whileLocked: true })
          const body = await parseRequest(req, S.SendPinRequest)
          // During an owned recovery, only the initiating client may send the
          // recovery PIN — otherwise a second paired client could inject PIN
          // acknowledgements into someone else's flow. (When no REST recovery
          // is active this is a no-op, so other PIN flows are unaffected.)
          if (!engine.canReadRecoveryState(client.apiKey)) {
            throw new HttpError(409, 'Cipher recovery is owned by a different client')
          }
          await wallet.sendPin(body.pin)
          return json({ success: true })
        }

        // Cipher-recovery character entry. The device shows a scrambled keyboard
        // on the OLED and the host relays the ciphered characters (CharacterAck).
        // Mirrors /system/recovery/pin. The recover-device call rejects with
        // "Word not found in BIP39 wordlist" when a finalized word is invalid.
        // Only the client that started recovery may drive it, and (when it
        // sends the seq it last read from /state) the send is pinned to that
        // exact CharacterRequest — a stale/reordered/foreign send is a 409, not
        // a silently corrupted word. Input goes through engine.sendCharacter*,
        // which additionally guards on setupInProgress.
        if (path === '/system/recovery/character' && method === 'POST') {
          const client = auth.requireAuth(req)
          const body = await parseRequest(req, S.SendCharacterRequest)
          // All three acks share ONE atomic, in-flight-guarded engine path, so
          // no two competing requests can race or double-send a CharacterAck.
          await engine.submitRecoveryAck(client.apiKey, 'character', { character: body.character, expectedSeq: body.seq })
          return json({ success: true })
        }

        if (path === '/system/recovery/character/delete' && method === 'POST') {
          const client = auth.requireAuth(req)
          // seq optional here (delete is corrective) — tolerate an empty body
          // rather than forcing JSON like parseRequest does.
          const body = (await req.json().catch(() => ({}))) as { seq?: unknown }
          const seq = typeof body.seq === 'number' ? body.seq : undefined
          await engine.submitRecoveryAck(client.apiKey, 'delete', { expectedSeq: seq })
          return json({ success: true })
        }

        if (path === '/system/recovery/character/done' && method === 'POST') {
          const client = auth.requireAuth(req)
          await engine.submitRecoveryAck(client.apiKey, 'done')
          return json({ success: true })
        }

        // Current cipher-recovery state. `seq` advances each time the device asks
        // for the next character, so a caller can sync sends with the device.
        // While a recovery is active, only its owning client may read live
        // positions — a second paired app must not observe the flow.
        if (path === '/system/recovery/state' && method === 'GET') {
          const client = auth.requireAuth(req)
          if (!engine.canReadRecoveryState(client.apiKey)) {
            throw new HttpError(409, 'Cipher recovery is owned by a different client')
          }
          return json(engine.getRecoveryState())
        }

        // ── Zcash Shielded (Orchard) ────────────────────────────────

        // Gate ALL zcash endpoints behind the feature flag (matches RPC handlers in index.ts)
        if (path.startsWith('/api/zcash/') && getSetting('zcash_privacy_enabled') !== '1') {
          return json({ error: 'Zcash privacy feature is disabled' }, 403)
        }

        // ── Monero (XMR): Desktop's own wallet. Each route was answered 501
        // above while XMR is off; moneroWallet() asks again in case that changed.
        if (path === '/monero/status' && method === 'GET') {
          auth.requireAuth(req)
          return json(await moneroCall(() => moneroWallet().getStatus()))
        }

        if (path === '/monero/address' && method === 'POST') {
          auth.requireAuth(req)
          const body = await req.json().catch(() => ({})) as { minor?: unknown; showDisplay?: unknown }
          const minor = body?.minor ?? 0, display = body?.showDisplay ?? false
          if (typeof minor !== 'number' || !Number.isSafeInteger(minor) || minor < 0) throw new HttpError(400, 'minor must be a non-negative integer')
          if (typeof display !== 'boolean') throw new HttpError(400, 'showDisplay must be a boolean')
          const monero = moneroWallet()
          await requireWallet(engine)
          const { address } = await moneroCall(() => monero.getAddress({ showDisplay: display, minor }))
          return json({ address, minor })
        }

        // Builds and reviews the send; nothing is signed.
        if (path === '/monero/prepare-send' && method === 'POST') {
          auth.requireAuth(req)
          const body = await req.json().catch(() => null) as { address?: unknown; amountAtomic?: unknown; max?: unknown } | null
          const max = body?.max === true
          if (typeof body?.address !== 'string' || (body.max !== undefined && typeof body.max !== 'boolean')
            || (max ? body.amountAtomic !== undefined : typeof body.amountAtomic !== 'string')) {
            throw new HttpError(400, 'address (string) and either amountAtomic (atomic units, decimal string) or max: true are required')
          }
          const monero = moneroWallet()
          server.timeout(req, 0) // the wallet may build several drafts to size the fee
          moneroReview = undefined
          const review = await moneroCall(() => monero.prepareSend(max
            ? { address: body.address as string, max: true }
            : { address: body.address as string, amountAtomic: body.amountAtomic as string }))
          moneroReview = review
          return json(review)
        }

        // Signs the prepared send after the approval card above, then broadcasts.
        if (path === MONERO_SEND_ROUTE && method === 'POST') {
          auth.requireAuth(req)
          const body = await req.json() as { prepareId?: unknown }
          if (activeSigningInfo?.method !== MONERO_SEND_ROUTE || !moneroSendReview || body?.prepareId !== moneroSendReview.prepareId) {
            throw new HttpError(403, 'A Monero send needs approval in KeepKey Desktop')
          }
          const monero = moneroWallet()
          await requireWallet(engine)
          if (moneroReview?.prepareId === moneroSendReview.prepareId) moneroReview = undefined
          const { txid } = await moneroCall(() => monero.send({ prepareId: moneroSendReview!.prepareId }))
          return json({ txid })
        }

        const zcashShieldedDef = CHAINS.find(c => c.id === 'zcash-shielded')
        const zcashFwSupported = zcashShieldedDef && isChainSupported(zcashShieldedDef, engine.getDeviceState().firmwareVersion)
        const zcashFwError = `Zcash requires firmware >= ${zcashShieldedDef?.minFirmware ?? 'unknown'}`

        if (path === '/api/zcash/shielded/status' && method === 'GET') {
          if (!zcashFwSupported) return json({ ready: false, error: zcashFwError })
          return json({ ready: isSidecarReady() })
        }

        // All mutating zcash endpoints require firmware support
        if (path.startsWith('/api/zcash/shielded/') && path !== '/api/zcash/shielded/status' && !zcashFwSupported) {
          return json({ error: zcashFwError }, 503)
        }

        if (path === '/api/zcash/shielded/init' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ZcashInitRequest)
          if (body.from_device) {
            const wallet = await requireWallet(engine)
            const result = await initializeOrchardFromDevice(wallet, body.account ?? 0)
            return json(result)
          }
          // seed_hex path is dev/test only — reject in production builds
          return json({ error: 'seed_hex init disabled — use from_device: true' }, 403)
        }

        if (path === '/api/zcash/shielded/display-address' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ZcashDisplayAddressRequest)
          const wallet = await requireWallet(engine)
          // Route through emuWrap for emulator parity (AUTH-2): on the emulator this
          // raises the interactive view-on-device confirm the user must approve; on
          // real hardware it is a pure passthrough. The RPC zcashDisplayAddress
          // already does this — the REST twin must too or the emulator hangs.
          const details: EmuSigningDetails = { operation: 'zcashDisplayAddress', chain: 'Zcash' }
          return json(await emuWrap(() => displayOrchardAddressOnDevice(wallet, body.account ?? 0), details))
        }

        if (path === '/api/zcash/shielded/scan' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ZcashScanRequest)
          const wallet = await requireWallet(engine)
          // REST callers haven't necessarily gone through the Privacy tab init,
          // so the sidecar may have no FVK yet — refresh from device first
          // rather than failing with "No FVK set".
          await ensureFvkLoaded(wallet, 0)
          // Scan returns balance, so prove the cached FVK belongs to the connected
          // device before scanning — otherwise a stale/other-wallet FVK leaks a
          // phantom balance through the scan endpoint (reviewer#2). Mirrors /balance.
          if (!callbacks?.zcashVerifyWallet) throw new HttpError(503, 'Zcash wallet verification unavailable')
          await callbacks.zcashVerifyWallet(0)
          const result = await scanOrchardNotes(body.start_height, body.full_rescan)
          return json(result)
        }

        if (path === '/api/zcash/shielded/balance' && method === 'GET') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          await ensureFvkLoaded(wallet, 0)
          if (!callbacks?.zcashVerifyWallet) throw new HttpError(503, 'Zcash wallet verification unavailable')
          await callbacks.zcashVerifyWallet(0)
          const result = await getShieldedBalance()
          return json(result)
        }

        // Headless shielded send: build → device sign → finalize → broadcast.
        // ALWAYS requires a paired bearer token AND on-device/UI confirmation —
        // there is no auth or approval bypass, emulator included. On the emulator
        // emuWrap routes through emuSigningOp, which raises the interactive confirm
        // prompt the user must approve; it does NOT auto-press.
        if (path === '/api/zcash/shielded/send' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await req.json() as { recipient: string; amount: number; memo?: string; account?: number }
          // amount is ZATOSHIS (integer) — it goes straight to the sidecar's
          // build_pczt, which parses u64. The Rust side rejects fractions, so
          // 0.01 would 400 and `1` would send 1 zatoshi, not 1 ZEC.
          const invalid = zcashShieldedRequestError(path, body)
          if (invalid) throw new HttpError(400, invalid)
          const account = body.account ?? 0
          await ensureFvkLoaded(wallet, account)
          // FAIL-CLOSED preflight (device-FVK match + fresh scan) before signing.
          if (!callbacks?.zcashPreSendGate) throw new HttpError(503, 'Zcash pre-send gate unavailable')
          await callbacks.zcashPreSendGate(account)
          const details: EmuSigningDetails = {
            operation: 'zcashShieldedSend', chain: 'Zcash',
            to: body.recipient, value: String(body.amount), memo: body.memo,
          }
          const result = await sendShielded(
            wallet,
            { recipient: body.recipient, amount: body.amount, memo: body.memo, account },
            { signWrap: <T,>(fn: () => Promise<T>) => emuWrap(fn, details) },
          )
          callbacks?.zcashSchedulePostTxRescans?.()
          // A partial send answers 200 with `unsentZat`: an error would invite retrying the full amount.
          return json(result, 200, zcashActivity('broadcast', result, body.amount - (result.unsentZat ?? 0), body.recipient))
        }

        // Headless DESHIELD (z→t): spend a shielded note to a transparent addr.
        // Always requires auth + interactive confirm (no emulator bypass).
        if (path === '/api/zcash/shielded/deshield' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await req.json() as { recipient: string; amount: number; account?: number }
          const invalid = zcashShieldedRequestError(path, body)
          if (invalid) throw new HttpError(400, invalid)
          const account = body.account ?? 0
          await ensureFvkLoaded(wallet, account)
          // FAIL-CLOSED preflight (device-FVK match + fresh scan) before signing.
          if (!callbacks?.zcashPreSendGate) throw new HttpError(503, 'Zcash pre-send gate unavailable')
          await callbacks.zcashPreSendGate(account)
          const details: EmuSigningDetails = {
            operation: 'zcashDeshieldZec', chain: 'Zcash', to: body.recipient, value: String(body.amount),
          }
          const { deshieldZec } = await import('./txbuilder/zcash-deshield')
          const result = await deshieldZec(wallet, { recipient: body.recipient, amount: body.amount, account },
            { signWrap: <T,>(fn: () => Promise<T>) => emuWrap(fn, details) })
          callbacks?.zcashSchedulePostTxRescans?.()
          return json(result, 200, zcashActivity('unshield', result, body.amount - (result.unsentZat ?? 0), body.recipient))
        }

        // Headless SHIELD (t→z): move transparent funds into a fresh shielded note.
        // Always requires auth + interactive confirm (no emulator bypass).
        if (path === '/api/zcash/shielded/shield' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await req.json() as { amount: number; account?: number }
          const invalid = zcashShieldedRequestError(path, body)
          if (invalid) throw new HttpError(400, invalid)
          if (!callbacks?.getPioneer) throw new HttpError(503, 'Pioneer client unavailable')
          const account = body.account ?? 0
          await ensureFvkLoaded(wallet, account)
          // FAIL-CLOSED preflight (device-FVK match + fresh scan) before signing.
          if (!callbacks?.zcashPreSendGate) throw new HttpError(503, 'Zcash pre-send gate unavailable')
          await callbacks.zcashPreSendGate(account)
          const details: EmuSigningDetails = {
            operation: 'zcashShieldZec', chain: 'Zcash', value: String(body.amount),
          }
          const pioneer = await callbacks.getPioneer()
          const { shieldZec } = await import('./txbuilder/zcash-shield')
          const result = await shieldZec(wallet, pioneer, { amount: body.amount, account },
            { signWrap: <T,>(fn: () => Promise<T>) => emuWrap(fn, details) })
          callbacks?.zcashSchedulePostTxRescans?.()
          return json(result, 200, zcashActivity('shield', result, body.amount))
        }

        // Read-only diagnostic: does the cached shielded balance belong to the
        // CONNECTED device? Derives the Orchard FVK fresh from the device and
        // compares ak to the cache. Does not mutate state.
        if (path === '/api/zcash/shielded/verify-device' && method === 'GET') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          if (typeof (wallet as any).zcashGetOrchardFVK !== 'function') {
            throw new HttpError(400, 'Device firmware does not support Orchard FVK export')
          }
          const cached = getCachedFvk()
          const deviceFvk = await exportOrchardFvk(wallet, 0)
          const deviceAk = Buffer.from(deviceFvk.ak).toString('hex')
          const cachedAk = cached?.fvk?.ak ?? null
          const match = !!cachedAk && cachedAk.toLowerCase() === deviceAk.toLowerCase()
          return json({
            match,
            deviceAk,
            cachedAk,
            cachedAddress: cached?.address ?? null,
            message: cachedAk === null
              ? 'No cached FVK — nothing to compare.'
              : match
                ? 'OK: cached shielded balance belongs to the connected device.'
                : 'MISMATCH: cached shielded balance is NOT from the connected device — stale/another wallet, not spendable here.',
          })
        }

        if (path === '/api/zcash/shielded/build' && method === 'POST') {
          auth.requireAuth(req)
          const wallet = await requireWallet(engine)
          const body = await parseRequest(req, S.ZcashBuildRequest)
          // FAIL-CLOSED preflight, mirroring /send (P2-C): prove the cached Orchard
          // FVK belongs to the connected device (purges stale state on mismatch) +
          // fresh scan BEFORE building a spend, so /build can't construct a PCZT from
          // a previous wallet's notes after a device swap. Every PCZT-building entry
          // point must prove device identity. (/finalize needs device signatures, so
          // the split path isn't remotely completable regardless — but the invariant
          // must hold uniformly.)
          const account = (body as any).account ?? 0
          if (account !== 0) throw new HttpError(400, 'Only account 0 is supported; multi-account shielded sends are not implemented')
          await ensureFvkLoaded(wallet, account)
          if (!callbacks?.zcashPreSendGate) throw new HttpError(503, 'Zcash pre-send gate unavailable')
          await callbacks.zcashPreSendGate(account)
          const result = await buildShieldedTx(body)
          // The split path signs one transaction. A payment that needs more notes
          // than one transaction can spend would come back paying only part of the
          // amount, so refuse it rather than let a caller think it paid in full.
          if (result.batch && result.batch.total_txs > 1) {
            throw new HttpError(400, `This payment needs ${result.batch.total_txs} transactions (the device signs at most 16 actions each); use /api/zcash/shielded/send`)
          }
          return json(result)
        }

        if (path === '/api/zcash/shielded/finalize' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ZcashFinalizeRequest)
          const result = await finalizeShieldedTx(body.signatures)
          lastShieldedFinalize = { rawTx: result.raw_tx, txid: result.txid, sessionEpoch }
          return json(result)
        }

        if (path === '/api/zcash/shielded/broadcast' && method === 'POST') {
          auth.requireAuth(req)
          const body = await parseRequest(req, S.ZcashBroadcastRequest)
          const result = await broadcastShieldedTx(body.raw_tx)
          // Broadcast marked the tx's input notes spent — schedule the same
          // reconciliation rescans the one-shot send paths get, or split-flow
          // callers see an understated balance until change notes are found.
          callbacks?.zcashSchedulePostTxRescans?.()
          // A raw_tx this vault never finalized — or finalized in an earlier wallet
          // session — gets no row rather than a guessed or misattributed txid.
          const finalized = lastShieldedFinalize?.rawTx === body.raw_tx && lastShieldedFinalize.sessionEpoch === sessionEpoch ? lastShieldedFinalize : undefined
          if (finalized) lastShieldedFinalize = undefined
          const { txidToDisplayOrder } = await import('./txbuilder/zcash-shield')
          return json(result, 200, finalized ? zcashActivity('broadcast', { txid: txidToDisplayOrder(finalized.txid) }) : undefined)
        }

        // ── Ledger / accounting auditor routes ──────────────────────
        if (path.startsWith('/api/v1/ledger')) {
          const resp = await handleLedgerRoute(path, method, req, engine, auth, json)
          if (resp) return resp
        }

        // ── REST v2 swap routes (UI control + parsed/raw quotes + history) ──
        // Must come before handleV2DataRoute so the new /swap/* paths match
        // the dedicated handler instead of falling through to the legacy
        // pioneer-passthrough quote endpoint.
        if (path.startsWith('/api/v2/swap')) {
          if (getSetting('offline_mode') === '1' && isOfflineNetworkRoute(path, method)) {
            throw new HttpError(503, 'OFFLINE: swap routes are disabled in offline mode')
          }
          if (path === '/api/v2/swap/quote' && method === 'POST') {
            auth.requireAuth(req)
            if (req.headers.get('X-KeepKey-Device-Access') === 'foreground') await requireWallet(engine)
            else requestContext.cachedOnly = true
          }
          const resp = await handleSwapRoute(path, method, req, auth, json, callbacks,
            activeSigningInfo?.method === SOLANA_SWAP_TWO_STEP_ROUTE && validatedSwapPreview ? checkSolanaSwapSession : undefined)
          if (resp) return resp
        }

        // ── Extension tx build: Desktop builds, servers only supply data ──
        // Answers with the body for an existing sign route; signing still goes
        // through that route's approval card and the device.
        if (path === '/api/v2/tx/build' && method === 'POST') {
          auth.requireAuth(req)
          if (getSetting('offline_mode') === '1') throw new HttpError(503, 'OFFLINE: transaction build is disabled in offline mode')
          // Deriving the sender reads the device (no button press), so only a deliberate send may.
          if (req.headers.get('X-KeepKey-Device-Access') !== 'foreground') requestContext.cachedOnly = true
          if (!callbacks?.buildTxHeadless) throw new HttpError(503, 'Transaction build is not wired')
          let body
          try { body = await parseRequest(req, S.TxBuildRequest) }
          catch (e: any) { throw new HttpError(400, e.message, { code: 'INVALID_REQUEST' }) }
          const { chain, request } = validateTxBuildRequest(body, CHAINS)
          await requireWallet(engine)
          let built
          try { built = await callbacks.buildTxHeadless(request) }
          catch (e: any) {
            if (e instanceof HttpError || e instanceof WalletSessionChangedError) throw e
            // Never pass e.status through: pioneer-client errors carry the upstream HTTP status.
            throw new HttpError(422, deviceErrorMessage(e), { code: 'BUILD_FAILED' })
          }
          const out = toTxBuildResponse(chain, built, request)
          // The amino sign routes resolve the signer's path from this registry.
          if (chain.chainFamily === 'cosmos') auth.saveAccount(built.unsignedTx.signerAddress, built.unsignedTx.addressNList)
          return json(out)
        }

        // ── REST v2 data routes (balances, market, UTXOs, etc.) ──
        if (path.startsWith('/api/v2/') && !path.startsWith('/api/v2/devices') && !path.startsWith('/api/v2/sweep/') && !path.startsWith('/api/v2/swap')) {
          if (getSetting('offline_mode') === '1' && isOfflineNetworkRoute(path, method)) {
            throw new HttpError(503, 'OFFLINE: network data routes are disabled in offline mode')
          }
          const resp = await handleV2DataRoute(path, method, req, auth, json, (serialized) => signedTxs.signedIn(serialized, sessionEpoch), callbacks?.resolveChain)
          if (resp) return resp
        }

        // ── BTC Sweep tool ──────────────────────────────────────────
        if (path.startsWith('/api/v2/sweep/')) {
          if (getSetting('offline_mode') === '1' && isOfflineNetworkRoute(path, method)) {
            throw new HttpError(503, 'OFFLINE: sweep routes are disabled in offline mode')
          }
          const resp = await handleSweepRoute(path, method, req, engine, auth, json, callbacks)
          if (resp) return resp
        }

        // ── Catch-all ────────────────────────────────────────────────
        // Sequential if/else routing is fine for ~60 localhost-only endpoints.
        // A Map-based router adds complexity with no measurable perf gain here.
        return json({ error: 'Not found', path }, 404)

      } catch (err: any) {
        if (order && Date.now() >= order.expiresAt) {
          if (activeClearSignObservationId) finalizeClearSignObservation(activeClearSignObservationId, 'timed-out')
          return json({ error: 'JupiterZ order expired. Request and review a new quote.', code: 'SOLANA_ORDER_EXPIRED' }, 409)
        }
        // A cancel on the device is the user's answer, not a failure. Explicit
        // outcomes recorded above win (conditional update).
        if (activeClearSignObservationId && err?.details?.code === 'SOLANA_ORDER_EXPIRED') {
          finalizeClearSignObservation(activeClearSignObservationId, 'timed-out')
        } else if (activeClearSignObservationId && /reject|declin|cancel|denied/i.test(deviceErrorMessage(err))) {
          finalizeClearSignObservation(activeClearSignObservationId, 'rejected', 'user-rejected')
        }
        // HttpError carries a typed status + optional `details` (e.g.
        // { boc, txid } on TON broadcast failure so a client can retry
        // broadcast without re-signing). Anything without a status falls
        // through to the firmware-failure extraction below as a 500.
        if (typeof err?.status === 'number') {
          const payload: Record<string, unknown> = { error: err.message }
          if (err.details && typeof err.details === 'object') payload.details = err.details
          if (typeof err.details?.code === 'string') payload.code = err.details.code
          return json(payload, err.status)
        }
        if (order) return json({ error: 'JupiterZ signing failed. Check the wallet connection and request a new quote.', code: 'SOLANA_SIGNING_FAILED' }, 500)
        // Extract firmware Failure message if present (hdwallet wraps them)
        const fwMsg = err?.message?.message || err?.message || 'Internal error'
        const fwCode = err?.message?.code ?? err?.code
        console.error(`[REST] Error on ${method} ${path}:`, typeof fwMsg === 'string' ? fwMsg : JSON.stringify(fwMsg),
          fwCode != null ? `(code ${fwCode})` : '')
        return json({ error: typeof fwMsg === 'string' ? fwMsg : 'Internal error', code: fwCode }, 500)
      } finally {
        try {
        if (activeClearSignObservationId) {
          // Conditional update: explicit outcomes above win; this closes only
          // unexpected exits so no observation remains pending forever.
          finalizeClearSignObservation(activeClearSignObservationId, 'failed', 'unfinalized-request')
        }
        // Dismiss signing overlay AFTER the handler completes (success, error, or cancellation)
        if (activeSigningId && callbacks?.onSigningDismissed) {
          callbacks.onSigningDismissed(activeSigningId)
        }
        activeSigningId = undefined
        activeSigningInfo = undefined
        activeAllowBlindSigning = false
        activeClearSignObservationId = undefined
        activeSolanaCertified = undefined
        } finally {
          orderSignal?.removeEventListener('abort', cancelOwnedDevice)
          try { releaseDevice?.() } finally { req.signal.removeEventListener('abort', cancelOwnedDevice) }
        }
      }
    }) },
    // WS endpoint for the BEX agent bridge (/bex-bridge upgrade above).
    websocket: {
      open(ws) { onBexOpen(ws) },
      message(ws, data) { onBexMessage(ws, data as string | Buffer) },
      close(ws) { onBexClose(ws) },
    },
  })

  const servers: ReturnType<typeof listen>[] = []
  for (const host of hostname ? [hostname] : restApiLoopbackHosts()) {
    try {
      // A port-0 first listener picks the port; the others share it.
      servers.push(listen(host, servers[0]?.port ?? port))
    } catch (err) {
      for (const s of servers) s.stop(true)
      throw new Error(`REST API port ${servers[0]?.port ?? port} on ${host} is already in use by another program`, { cause: err })
    }
  }
  const hostnames = servers.map(s => s.hostname ?? '')
  console.log(`[REST] API server listening on ${hostnames.join(', ')} port ${servers[0].port}`)
  return {
    port: servers[0].port ?? port,
    hostnames,
    stop: (closeActiveConnections?: boolean) => { for (const s of servers) s.stop(closeActiveConnections) },
  }
}
