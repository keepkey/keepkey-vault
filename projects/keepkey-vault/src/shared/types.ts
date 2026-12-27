// Sentinel error message thrown by executeSwap when a Solana source swap
// requires on-device blind signing (the AdvancedMode policy) that is currently
// disabled. Only the error *message* survives the RPC boundary, so the
// SwapDialog detects this exact token to show the enable-blind-signing page
// instead of a generic error.
export const SOLANA_BLIND_SIGNING_REQUIRED = 'SOLANA_BLIND_SIGNING_REQUIRED'

// Thrown by executeSwap BEFORE anything is signed when an opaque Solana swap
// could use the durable nonce but the wallet has no nonce account yet. The
// message carries JSON (address, rentLamports, feeLamports) after the token.
// The UI shows the one-time setup consent card; setup never runs silently.
export const SOLANA_NONCE_SETUP_REQUIRED = 'SOLANA_NONCE_SETUP_REQUIRED'

/** How the Solana swap tx was prepared: nonce active, or the provider tx with a plain reason. */
export interface SolanaNonceInfo {
  active: boolean
  /** Plain-language reason the provider's original tx was kept (inactive only). */
  reason?: string
  /** Inactive only because the one-time setup has not been done yet (the consent card follows). */
  setupRequired?: boolean
}

// EVM sibling of the above. The device will not blind-sign a contract call it
// cannot decode unless AdvancedMode is on, and relay/aggregator routes are not
// in its clear-sign allowlist.
//
// This one routes by CONTENT, not a token: SwapDialog tests /AdvancedMode/i on
// the raw message and opens the opt-in panel (whose Enable button calls
// applyPolicy) rather than showing a dead error. That deliberately also catches
// refusals worded by the firmware itself, so it works on versions we have not
// seen. The cost is that the routing depends on a phrase.
//
// MUST therefore contain the literal "AdvancedMode". Reword the rest freely;
// drop that word and the opt-in silently degrades back to a reject, which is
// the exact failure this replaced. Pinned by __tests__/advanced-mode-routing.test.ts.
export function evmAdvancedModeRequiredMessage(coin: string): string {
  return `This ${coin} swap has to be blind-signed \u2014 the device cannot decode this `
    + `contract call, and it will not blind-sign unless AdvancedMode is on. `
    + `Turn on AdvancedMode to continue. It switches back off when the device reboots.`
}

// Device state types
export type DeviceState = 'disconnected' | 'connected_unpaired' | 'error' | 'bootloader' | 'needs_firmware' | 'needs_init' | 'needs_pin' | 'needs_passphrase' | 'ready'
export type UpdatePhase = 'idle' | 'entering_bootloader' | 'flashing' | 'rebooting'
export type ActiveTransport = 'hid' | 'webusb' | 'tcp' | 'emulator' | null

// PIN request types — maps to KeepKey PinMatrixRequestType
export type PinRequestType = 'current' | 'new-first' | 'new-second'

export interface PinRequest {
  type: PinRequestType
}

export interface CharacterRequest {
  wordPos: number      // 0-indexed word position (0 = first word)
  characterPos: number // 0-indexed character position within current word
}

export interface DeviceStateInfo {
  state: DeviceState
  activeTransport: ActiveTransport
  updatePhase: UpdatePhase
  deviceId?: string
  label?: string
  firmwareVersion?: string
  bootloaderVersion?: string
  /** Latest firmware of the device's own lineage: a Bitcoin-only device gets
   *  the Bitcoin-only build (absent if there is none), never multi-chain. */
  latestFirmware?: string
  latestBootloader?: string
  /** Pinned payload sha256 for the latest firmware (from the manifest) — the
   *  hash Vault verifies the downloaded binary against before flashing. */
  latestFirmwareHash?: string
  /** Pinned payload sha256 for the Bitcoin-only firmware binary. Distinct from
   *  latestFirmwareHash (multi-coin) — the OOB "Bitcoin-only" choice installs a
   *  different binary and must verify against this hash. */
  latestFirmwareBitcoinOnlyHash?: string
  /** Version (no 'v') of the Bitcoin-only build this Desktop can install;
   *  absent when the manifest has none. */
  latestFirmwareBitcoinOnly?: string
  /** Installed firmware is Bitcoin-only (true), multi-chain (false) or unknown
   *  (undefined: bootloader mode, unrecognised hash, no snapshot). Works in
   *  bootloader mode, unlike firmwareVariant. */
  installedBitcoinOnly?: boolean
  /** Treat as a new KeepKey in the setup UI: factory firmware (4.0.0, no
   *  wallet), also across the bootloader-mode replugs of setup, or no firmware
   *  at all. UI only: a device with no firmware can still hold a wallet in
   *  storage, so installWipeReason still carries any wipe ('no-firmware'). */
  factoryFirmware?: boolean
  /** A wipe is waiting for the user to replug the device, or for confirmation on it: no PIN prompt. */
  wipePending?: 'replug' | 'confirm'
  /** The device is showing its PIN grid and waiting for the PIN; false while it counts down after wrong PINs. */
  pinPromptOpen?: boolean
  pinUnlockWaiting?: boolean
  lastPinRequestAt?: number
  lastFailure?: { code?: number; message?: string; at: number }
  desktopPinFailures?: number
  lastWrongPinAt?: number
  /** A retry of the current unlock after the device rejected the last PIN. */
  retryAfterWrongPin?: boolean
  erasedAfterPinFailure?: boolean
  unlockRequestedAt?: number
  unlockRequester?: 'desktop' | 'paired-app'
  /** A cancelled countdown whose existing request Unlock can resume. */
  pinUnlockPaused?: boolean
  /** Why installing each official build may wipe or lock this device's wallet
   *  (see flashWipeReason); undefined = it does not. The install must carry an
   *  explicit acknowledgement when set. */
  installWipeReason?: { multi?: import('./flash-wipe').WipeReason; bitcoinOnly?: import('./flash-wipe').WipeReason }
  /** Which manifest channel latestFirmware/latestFirmwareHash resolved from.
   *  'beta' builds are pre-release and not covered by the reproducible-build
   *  claim (no published git tag / release assets to verify against). */
  firmwareChannel?: 'latest' | 'beta'
  bootloaderMode: boolean
  needsBootloaderUpdate: boolean
  needsFirmwareUpdate: boolean
  needsInit: boolean
  initialized: boolean
  /** Device setting, independent of the currently unlocked wallet. */
  passphraseProtection?: boolean
  isOob: boolean
  /** Firmware variant from device Features. "KeepKeyBTC"/"EmulatorBTC" = bitcoin-only
   *  firmware; "bitcoin-only-locked" = multi-chain firmware refusing a btc-only seed.
   *  See isBitcoinOnlyVariant() in shared/flags. */
  firmwareVariant?: string
  /** Features.capabilities as the device reports them (7.15+); absent before. */
  capabilities?: number[]
  resolvedFwVersion?: string  // firmware version resolved from on-device hash (bootloader mode only)
  /** Version (no 'v') of the firmware installed on the device: in bootloader mode
   *  from the release table, else a firmware-mode snapshot with the same hash;
   *  undefined when unknown. Never the bootloader's version, which is what
   *  firmwareVersion holds in bootloader mode. */
  installedFirmwareVersion?: string
  firmwareHash?: string
  bootloaderHash?: string
  /** true = on-device hash matches an official release; false = hash not
   *  recognised; undefined = firmware reported no hash. Never treat undefined
   *  as verified. */
  firmwareVerified?: boolean
  /** Release tag the on-device hash resolves to, e.g. "v7.14.1". Suffixed tags
   *  (v7.14.0-zcash) are recognised in-house builds, not official releases. */
  firmwareRelease?: string
  bootloaderVerified?: boolean
  /** Release tag of a recognized bootloader, e.g. "v1.0.3". */
  bootloaderRelease?: string
  /** True when the device-reported firmware hash names a bundled release file
   *  whose KeepKey release signatures Desktop verified. Undefined: not checked. */
  firmwareSignaturesVerified?: boolean
  /** What setup/update would install, and whether that bundled file's KeepKey
   *  release signatures verified. Absent when the file is not bundled. */
  installFirmware?: { version: string; signed: boolean }
  installBootloader?: { version: string; signed: boolean }
  error?: string | null
  isEmulator: boolean
  /** True when using a hidden wallet (non-empty passphrase). Reports and chain
   *  history are unavailable; no data is persisted to disk for privacy. */
  isHiddenWallet: boolean
  /** Linux only — set when a KeepKey is enumerated on the USB bus but neither
   *  WebUSB nor HID could open it. Almost always means /etc/udev/rules.d
   *  is missing the 51-keepkey.rules entry. The UI surfaces an auto-fix flow
   *  (writes the rule via pkexec, reloads udev). */
  connectionRetries?: number
  /** The old WebUSB handle could not be closed. Only a fresh device can pair. */
  usbNeedsReplug?: boolean
  usbDeviceCount?: number
  lastFirmwareModeIdentity?: { label: string; disconnectedAt: number }
  linuxUdevPermissionDenied?: boolean
}

// ── ClearSign Studio ───────────────────────────────────────────────────

/** Argument types currently understood by the firmware KKSOLSC1 parser. */
export type ClearSignSolanaArgType = 'u64' | 'u8' | 'pubkey' | 'opaque32' | 'lamports'

export interface ClearSignSolanaSchemaDraft {
  programId: string
  discriminator: string
  programName: string
  instructionName: string
  args: Array<{ type: ClearSignSolanaArgType; label: string }>
  accounts: Array<{ index: number; label: string }>
}

/** Canonical bytes plus the normalized, human-reviewable interpretation. */
export interface ClearSignSolanaSchemaArtifact {
  format: 'KKSOLSC1'
  payload: string
  byteLength: number
  coverageBytes: number
  draft: ClearSignSolanaSchemaDraft
}

/** One 32-byte calldata word, as the firmware v0x02 parser formats it. */
export type ClearSignEvmArgFormat = 'address' | 'amount' | 'bytes' | 'token-amount'

/** A runtime-tier EVM v0x02 description of one (chainId, contract, selector). */
export interface ClearSignEvmSchemaDraft {
  chainId: number
  contract: string
  selector: string
  method: string
  args: Array<{ name: string; format: ClearSignEvmArgFormat; decimals?: number; symbol?: string }>
}

export interface ClearSignEvmSchemaArtifact {
  format: 'evm-v2'
  /** Unsigned body hex; its trailer names the signer slot `keyId`. */
  body: string
  byteLength: number
  /** The exact calldata length the device requires (4 + 32 per arg). */
  calldataLength: number
  keyId: number
  draft: ClearSignEvmSchemaDraft
}

/** A provider-signed description: body || r || s || recovery, as hex. */
export interface ClearSignEvmSignedEntry {
  keyId: number
  signedPayload: string
  draft: ClearSignEvmSchemaDraft
}

/** Public bundle file. Never carries private key material. */
export interface ClearSignProviderBundle {
  format: 'keepkey-clearsign-provider-bundle-v1'
  provider: { alias: string; publicKeyHex: string; fingerprint: string; keyId: number }
  entries: Array<{ chainId: number; contract: string; selector: string; method: string; signedPayload: string }>
  notice: string
}

export type ClearSignEventKind = 'schema-attestation' | 'signer-load' | 'transaction'
export type ClearSignEventOutcome = 'signed' | 'loaded' | 'blocked'
export type ClearSignEventSource = 'studio' | 'vault-rpc' | 'rest-api' | 'walletconnect' | 'vault-swap'

/**
 * Local-only evidence generated by ClearSign-capable device operations.
 * Payloads are deliberately retained verbatim so rejected descriptors can be
 * reproduced; private keys and seed material must never be placed here.
 */
export interface ClearSignEvent {
  id: string
  createdAt: number
  deviceId?: string
  firmwareVersion?: string
  kind: ClearSignEventKind
  outcome: ClearSignEventOutcome
  source: ClearSignEventSource
  chain?: string
  format?: string
  label?: string
  payload?: string
  signature?: string
  publicKey?: string
  fingerprint?: string
  keyId?: number
  sentToDevice: boolean
  request?: Record<string, unknown>
  error?: string
}

export type ClearSignProtectionLevel = 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5'
export type ClearSignDefinitionSource = 'none' | 'native' | 'runtime' | 'certified' | 'erc7730'
export type ClearSignObservationOutcome = 'pending' | 'signed' | 'rejected' | 'timed-out' | 'policy-blocked' | 'failed'
/** 'message' and 'transaction' are every other signing request (messages on any
 *  chain, non-EVM/Solana transactions): counted for coverage, never audited. */
export type ClearSignObservationKind = 'evm-call' | 'evm-typed-data' | 'solana-transaction' | 'message' | 'transaction'
export type ClearSignObservationChain = 'Ethereum' | 'Solana' | 'UTXO' | 'Zcash' | 'Cosmos' | 'Osmosis' | 'THORChain'
  | 'Mayachain' | 'XRP' | 'Tron' | 'TON' | 'Hive' | 'Monero'
export type ClearSignSimulationStatus = 'not-requested' | 'success' | 'revert' | 'incomplete' | 'unavailable'
export type ClearSignDefinitionResolution = 'not-checked' | 'selected' | 'invalid-request' | 'no-artifact' | 'shape-mismatch'
  | 'revoked' | 'expired' | 'identity-unavailable' | 'identity-stale' | 'identity-changed' | 'identity-mismatch' | 'unsupported-alt'
  | 'reviewed-decoder'
export type ClearSignExposureClass = 'not-evaluated' | 'none-observed' | 'bounded-outflow' | 'delegated-authority'
  | 'unlimited-authority' | 'unknown-effects'

/** Local, privacy-safe denominator for ClearSign coverage metrics. */
export interface ClearSignObservationDraft {
  chain: ClearSignObservationChain
  requestKind: ClearSignObservationKind
  shapeKey: string
  /** Public contract/program shape only. Never raw arguments or user accounts. */
  shape: Record<string, unknown>
  protectionLevel: ClearSignProtectionLevel
  definitionSource: ClearSignDefinitionSource
  /** Immutable simulation result; authentication may advance protectionLevel but never changes this evidence. */
  simulationStatus: ClearSignSimulationStatus
  /** Immutable host resolution result. `selected` is not device authentication; P4 records that separately. */
  definitionResolution: ClearSignDefinitionResolution
  /** Privacy-safe potential-loss class. Never stores an amount, balance, account, or asset id. */
  exposureClass: ClearSignExposureClass
}

export interface ClearSignObservation extends ClearSignObservationDraft {
  id: string
  createdAt: number
  finalizedAt?: number
  deviceId?: string
  source: ClearSignEventSource
  outcome: ClearSignObservationOutcome
  errorClass?: string
  /** Number of call/instruction components in the signed request. */
  componentCount?: number
  /** Components whose description was authenticated by the device. */
  authenticatedComponentCount?: number
}

export interface ClearSignCoverageSummary {
  totalRequests: number
  authenticatedRequests: number
  authenticatedPercent: number
  componentCoverage: {
    totalAppearances: number
    authenticatedAppearances: number
    authenticatedPercent: number
    fullyAuthenticatedRequests: number
    partiallyAuthenticatedRequests: number
    unauthenticatedRequests: number
  }
  byLevel: Record<ClearSignProtectionLevel, number>
  byOutcome: Record<ClearSignObservationOutcome, number>
  bySimulation: Record<ClearSignSimulationStatus, number>
  byDefinitionResolution: Record<ClearSignDefinitionResolution, number>
  byExposure: Record<ClearSignExposureClass, number>
  definitions: {
    checkedRequests: number
    selectedRequests: number
    refusedRequests: number
    noArtifactRequests: number
  }
  auditQueue: {
    pending: number
    auditing: number
    evidenceReady: number
    covered: number
    failed: number
    identityChanged: number
    historicalIdentityChanges: number
  }
  simulation: {
    attemptedRequests: number
    successfulRequests: number
    successPercent: number
  }
  byChain: Record<'Ethereum' | 'Solana', ClearSignCoverageSlice> & Partial<Record<ClearSignObservation['chain'], ClearSignCoverageSlice>>
  bySource: Record<ClearSignEventSource, ClearSignCoverageSlice>
  rolling: {
    last24Hours: ClearSignCoverageSlice
    last7Days: ClearSignCoverageSlice
  }
  topUnknown: Array<{
    shapeKey: string
    chain: ClearSignObservation['chain']
    count: number
    shape: Record<string, unknown>
    maxExposureClass: ClearSignExposureClass
  }>
  /** Instruction/call frequency across requests; coverage is not implied. */
  topComponents: Array<{
    componentKey: string
    chain: ClearSignObservation['chain']
    count: number
    component: Record<string, unknown>
    maxExposureClass: ClearSignExposureClass
    auditStatus?: 'pending' | 'auditing' | 'evidence-ready' | 'covered' | 'failed' | 'identity-changed'
  }>
}

export interface ClearSignCoverageSlice {
  totalRequests: number
  authenticatedRequests: number
  authenticatedPercent: number
}

export interface ClearSignAuditJob {
  shapeKey: string
  chain: ClearSignObservation['chain']
  shape: Record<string, unknown>
  firstSeenAt: number
  lastSeenAt: number
  requestCount: number
  status: 'pending' | 'auditing' | 'evidence-ready' | 'identity-changed' | 'covered' | 'failed'
  lastProtectionLevel: ClearSignProtectionLevel
  maxExposureClass: ClearSignExposureClass
  attempts: number
  auditStartedAt?: number
  auditCompletedAt?: number
  evidence?: ClearSignAuditEvidence
  errorClass?: string
}

export interface ClearSignCodeIdentityEvidence {
  address: string
  role: 'contract' | 'implementation' | 'beacon' | 'program' | 'program-data'
  codeHash?: string
  owner?: string
  executable?: boolean
  deployedSlot?: string
  upgradeAuthority?: string
}

/** Public-chain evidence collected for an unknown request shape. Not a trusted definition. */
export interface ClearSignAuditEvidence {
  version: 1
  auditedAt: number
  chain: ClearSignObservation['chain']
  endpoint: string
  stateReference?: string
  identities: ClearSignCodeIdentityEvidence[]
  candidates?: Array<{
    source: 'sourcify' | 'erc7730-registry' | 'anchor-idl' | 'program-registry'
    address: string
    selectorOrDiscriminator: string
    name: string
    signature?: string
    inputs: Array<{ name: string; type: string }>
    accounts?: Array<{ name: string; writable?: boolean; signer?: boolean }>
    erc7730Display?: {
      intent: string
      interpolatedIntent?: string
      hasIncludes: boolean
      requiredOrExcluded: boolean
      fieldsTruncated: boolean
      fields: Array<{
        path?: string
        label?: string
        format?: string
        hasParams: boolean
        visible?: string
        encrypted: boolean
      }>
    }
    matchQuality?: string
    verifiedAt?: string
    provenance: string
  }>
  limitations: string[]
}

export type ClearSignMutationKind = 'truncation' | 'selector-or-discriminator' | 'field-boundary' | 'account-privilege' | 'chain-or-contract'

/** Immutable review input. Raw transactions remain opt-in and external; hashes bind fixtures without retaining user data. */
export interface ClearSignPromotionBundle {
  version: 1
  shapeKey: string
  /** Only contract/program shapes are audited and promoted. */
  chain: 'Ethereum' | 'Solana'
  candidate: NonNullable<ClearSignAuditEvidence['candidates']>[number]
  identityHash: string
  createdAt: number
  expiresAt: number
  fixtures: Array<{
    transactionFingerprint: string
    payloadHash: string
    decodedFieldsHash: string
    effectsHash: string
    provenance: 'user-opt-in' | 'operator-reproduction' | 'public-chain'
  }>
  mutations: Array<{
    id: string
    kind: ClearSignMutationKind
    fixtureHash: string
    expected: 'reject' | 'different-display' | 'different-effect'
    observed: 'reject' | 'different-display' | 'different-effect' | 'unexpected-pass'
  }>
  deviceOracle: {
    firmwareVersion: string
    artifactHash: string
    transcriptHash: string
    passed: boolean
  }
}

export interface ClearSignPromotionReview {
  bundleHash: string
  reviewerPublicKey: string
  role: 'semantics-review' | 'security-review'
  decision: 'approve' | 'reject'
  reviewedAt: number
  /** 65-byte recoverable secp256k1 signature over the domain-separated full review statement. */
  signature: string
}

export interface ClearSignPromotionVerdict {
  bundleHash: string
  publishable: boolean
  failures: string[]
  reviewerFingerprints: string[]
}

export interface ClearSignCentralRequest {
  id: string
  network: string
  contract: string
  selector: string
  calldata_length: number
  reason: string
  status: 'pending' | 'auditing' | 'awaiting-approval' | 'approved' | 'published' | 'rejected' | 'revoked'
  first_seen_at: number
  last_seen_at: number
  sightings: number
  attempts: number
  last_error?: string | null
  current_audit_id?: string | null
}

export interface ClearSignCentralContractAudit {
  auditId: string
  requestId: string
  evidenceHash: string
  submittedAt: number
  status: string
  shape: { network: string; contract: string; selector: string; calldataLength: number }
  evidence: Record<string, unknown>
}

export interface ClearSignCentralContractReview {
  version: 1
  auditId: string
  evidenceHash: string
  reviewerPublicKey: string
  role: 'semantics-review' | 'security-review'
  decision: 'approve' | 'reject'
  reviewedAt: number
  signature: string
}

export interface ClearSignCentralAssetAudit {
  caip: string
  network: string
  standard: string
  identity: string
  symbol?: string | null
  decimals?: number | null
  coverage_status: 'eligible-on-demand' | 'needs-work' | 'denied'
  audit_status: 'pending' | 'auditing' | 'candidate' | 'covered' | 'rejected'
  approval_status: 'pending' | 'approved' | 'rejected'
  audit_attempts: number
  last_audit_error?: string | null
  audit_evidence_hash?: string | null
  current_asset_audit_id?: string | null
  audited_at?: number | null
  next_recheck_at?: number | null
  blockers: string[]
}

export interface ClearSignCentralAssetAuditHistory {
  auditId: string
  caip: string
  evidenceHash: string
  submittedAt: number
  evidence: Record<string, unknown>
}

export interface ClearSignCentralAssetReview {
  version: 1
  caip: string
  evidenceHash: string
  reviewerPublicKey: string
  role: 'semantics-review' | 'security-review'
  decision: 'approve' | 'reject'
  reviewedAt: number
  signature: string
}

export interface ClearSignCentralAssetReviewResult {
  reviewId: string
  caip: string
  auditStatus: string
  approvalStatus: string
  coverageStatus: string
}

export interface ClearSignCentralStatus {
  available: boolean
  sourceHash?: string
  totalAssets: number
  importedAssets: number
  complete: boolean
  byCoverage: Record<string, number>
  byAssetAudit: Record<string, number>
  byAssetApproval: Record<string, number>
  contractQueue: Record<string, number>
  certificateChainIds: number[]
  requests: ClearSignCentralRequest[]
  assetCandidates: ClearSignCentralAssetAudit[]
  reviewPolicy?: {
    version: 1
    ready: boolean
    requiredRoles: string[]
    distinctReviewersRequired: boolean
    reviewers: Array<{ publicKey: string; fingerprint: string; roles: string[] }>
  }
  sourceObservation?: { assetsHash: string; denylistHash: string; observedAt: number; observer: string }
  sourceDrift: boolean
}

export interface ClearSignPromotionRecord {
  bundleHash: string
  shapeKey: string
  bundle: ClearSignPromotionBundle
  reviews: ClearSignPromotionReview[]
  revokedAt?: number
  revocationReason?: string
}

export interface ClearSignProtectionCaseStudy {
  id: string
  chain: 'Ethereum' | 'Solana'
  title: string
  transactionId: string
  status: 'verified' | 'unavailable' | 'contradicted'
  stateReference?: string
  observedAt?: number
  protectionLevel: ClearSignProtectionLevel
  facts: string[]
  protections: string[]
  limits: string[]
  source: string
  checkedAt: number
}

export interface MoneroTransaction {
  txid: string
  amountAtomic: string
  confirmations: number
  locked: boolean
  height?: number
  type?: 'in' | 'pool'
}

export interface MoneroConnectionInfo {
  sessionId?: number
  preferredNode: string
  activeNode: string
  automaticFailover: boolean
  state: 'idle' | 'checking' | 'switching' | 'scanning' | 'connected' | 'failed' | 'waiting'
  retryAt?: string
  pausedForTransaction?: boolean
  attempts: Array<{ url: string; state: 'untested' | 'checking' | 'responding' | 'failed'; checkedAt?: string; lastResponseAt?: string; retryAt?: string; error?: string; height?: number; latencyMs?: number }>
}

/** Display-only prior observation. It never grants live sync, signing, or spendability. */
export interface MoneroCachedBalance {
  balanceAtomic: string
  unlockedBalanceAtomic: string
  walletHeight: number
  updatedAt: string
  spendStateKnown: boolean
}

export interface MoneroStatus {
  cachedBalance?: MoneroCachedBalance
  /** Full signer and verified tools are available; receive addresses require this. */
  signingReady?: boolean
  signingPhase?: 'review' | 'inputs' | 'outputs' | 'proving' | 'signing' | 'verifying'
  connection?: MoneroConnectionInfo
  available: boolean
  network: 'mainnet'
  address: string
  balanceAtomic: string
  unlockedBalanceAtomic: string
  walletHeight: number
  transactions: MoneroTransaction[]
  monitorReady: boolean
  /** What the balance means now: unknown (not connected), scanning, current, or the last update (node down). */
  syncState: 'not-connected' | 'scanning' | 'ready' | 'unreachable'
  connectionPhase?: 'device' | 'wallet'
  restoreHeight?: number
  daemonHeight?: number
  emulatorReady?: boolean
  updatedAt?: string
  error?: string
  canSend: boolean
  /** The first unmet send gate: signing emulator build, adapter, wallet sync, key images. */
  sendBlocked?: 'unrelayed' | 'emulator' | 'firmware' | 'adapter' | 'syncing' | 'key-images'
  /** Signed transaction whose broadcast outcome is unknown; only a retry of it is allowed. */
  unrelayedTxid?: string
  keyImagesSynced?: boolean
  /** Key images were synced, but outputs arrived since: sync again before sending. */
  keyImagesStale?: boolean
  /** The node's last answer about the pending tx: it does not have it; discardable only if its inputs are unspent. */
  unrelayedCheck?: { state: 'unknown'; discardable: boolean; checkedAt: string; relayNode?: string; checkedNode: string }
  /** The node has the pending tx (it was sent), but its payment proof could not be saved: new sends stay paused until it is. */
  unrelayedProofNotSaved?: boolean
  /** A discarded tx that another node could still mine: the next send must reuse one of its inputs. */
  discardedTxid?: string
  spendStateKnown: boolean
}

/** What the KeepKey will show for a prepared Monero send, in device order. */
export interface MoneroSendReview {
  prepareId: string
  /** Prepared with Max: the whole unlocked balance minus the fee and one atomic unit of change. */
  max?: boolean
  recipient: string
  amountAtomic: string
  feeAtomic: string
  changeAtomic: string
  totalAtomic: string
  inputCount: number
  outputs: Array<{ role: 'recipient' | 'change'; address: string; amountAtomic: string }>
}

export interface FirmwareProgress {
  stage?: import('./firmware-progress').FirmwareProgressStage
  percent: number
  message: string
  /** Present when the update failed. UI should show retry UX; the app itself stays alive. */
  error?: string
}

/** Emitted when the Bun side hits an uncaught error — the UI should show a recovery prompt
 *  rather than silently staring at a frozen screen. */
export interface FatalEvent {
  source: 'uncaught-exception' | 'unhandled-rejection'
  message: string
  stack?: string
}

// Remote firmware manifest (from GitHub)
/** A single downloadable firmware/bootloader binary: version + relative URL + hash. */
export interface FirmwareBinaryRef { version: string; url: string; hash: string }

export interface FirmwareManifest {
  latest: {
    firmware: FirmwareBinaryRef
    bootloader: FirmwareBinaryRef
    /** Bitcoin-only firmware variant — installed when the user picks Bitcoin-only
     *  during onboarding. Absent until a btc-only build is published. */
    firmwareBitcoinOnly?: FirmwareBinaryRef
  }
  beta?: {
    firmware: FirmwareBinaryRef
    bootloader: FirmwareBinaryRef
    firmwareBitcoinOnly?: FirmwareBinaryRef
  }
  hashes: {
    bootloader: Record<string, string>
    firmware: Record<string, string>
  }
}

// Custom firmware analysis (drag & drop flash)
export interface FirmwareAnalysis {
  isSigned: boolean
  hasKpkyHeader: boolean
  detectedVersion: string | null
  payloadHash: string
  fileSize: number
  isBootloaderMode: boolean
  currentFirmwareVersion: string | null  // null in bootloader mode (FW version unknown)
  deviceBootloaderVersion: string | null
  currentFirmwareVerified: boolean | undefined
  isDowngrade: boolean
  isSameVersion: boolean
  willWipeDevice: boolean  // wipeReason is set: wipes, locks a Bitcoin-only wallet, or can't be ruled out — needs the strong confirmation
  /** Why the flash erases the wallet, when willWipeDevice. */
  wipeReason?: import('./flash-wipe').WipeReason
  isBitcoinOnly: boolean   // btc-only firmware variant, detected from the embedded KeepKeyBTC/EmulatorBTC string
  /** Firmware 7.x on a bootloader older than 2.0: blocked until the bootloader is updated (shared/bootloader-compat). */
  bootloaderTooOld?: boolean
  /** firmware | bootloader-updater (rewrites the bootloader) | raw-bootloader / unknown (never flashable here) */
  imageKind: 'firmware' | 'bootloader-updater' | 'raw-bootloader' | 'unknown'
  /** The bootloader a bootloader-updater installs, or a raw bootloader image. */
  embeddedBootloader?: { hash: string; version: string | null; official: boolean }
}

// Pioneer integration types
export interface TokenBalance {
  symbol: string           // [DB] TEXT NOT NULL — token ticker (e.g. "USDT")
  name: string             // [DB] TEXT NOT NULL — display name (e.g. "Tether USD")
  balance: string          // [DB] TEXT NOT NULL DEFAULT '0' — human-readable balance
  balanceUsd: number       // [DB] REAL NOT NULL DEFAULT 0 — total USD value
  priceUsd: number         // [DB] REAL NOT NULL DEFAULT 0 — per-unit USD price
  caip: string             // [DB] TEXT NOT NULL — CAIP-19 identifier (e.g. "eip155:1/erc20:0x...")
  contractAddress?: string // [DB] TEXT — contract address (extracted from CAIP)
  networkId?: string       // [DB] TEXT — CAIP-2 network (e.g. "eip155:1")
  icon?: string            // [DB] TEXT — icon URL (keepkey.info or override)
  decimals?: number        // [DB] INTEGER — token decimals (e.g. 6 for USDT, 18 for most ERC-20)
  type?: string            // [DB] TEXT — "native" | "token" | "unknown"
  pendingBalance?: string  // shielded ZEC only: maturing or not yet scanned; in balanceUsd, not spendable
  dataSource?: string      // data origin: "zapper" | "blockbook" | "cache"
  /** Thin-market token: a pool's indicative price, shown with an illiquid mark, never in totals (balanceUsd stays 0). */
  illiquid?: boolean
  indicativePriceUsd?: number
  indicativeValueUsd?: number
  /** The symbol is the user's own name for this token (setTokenName), not the provider's. */
  customName?: boolean
  /** Provider identity before the user's local display override. */
  providerSymbol?: string
  /** A custom token the user added: its balance is kept locally and survives the gateway omitting it. */
  local?: boolean
  /** When the gateway last confirmed this local balance (unix ms). */
  localUpdatedAt?: number
  /** Gateway price state. Absent = legacy row (bucketed by balanceUsd as before). */
  priceState?: PriceState
  /** Gateway price source; 'pioneer-legacy' when the server sent no priceState. */
  priceSource?: string
  priceReason?: string
  liquidityUsd?: number
  /** Token-2022 display extensions: the on-chain integer amount and the UI multiplier. */
  rawAmount?: string
  scaledUiMultiplier?: number
}

/** Only 'priced' is counted in totals; 'failed' may carry a stale priced value. */
export type PriceState = 'priced' | 'indicative' | 'unpriced' | 'failed'

export interface ChainBalance {
  chainId: string
  symbol: string
  balance: string       // human-readable (e.g. "0.001")
  balanceUsd: number    // total USD (native + tokens)
  nativeBalanceUsd?: number  // native-only USD (excludes tokens)
  /** Own-node balances remain usable when the optional fiat quote fails. */
  fiatValueState?: 'stale' | 'unavailable'
  address: string
  tokens?: TokenBalance[]
  /**
   * DeFi protocol positions attributed to this chain, populated when the
   * server returns `defiPositions` (GetPortfolioBalances with includeDefi=true).
   * Additive: their USD is folded into the chain total and they render in a
   * dedicated panel. The vault does NOT suppress wallet `tokens` that share a
   * contract with a position — a position's tokens are protocol underlyings
   * (LP legs, the native-ETH zero address), not wallet-held duplicates, and the
   * server sends no type to tell an app-token apart from a contract/LP position.
   * Consequence: a wallet-held app-token (e.g. stETH) the position also reports
   * can double-count until the server provides a position type.
   */
  defiPositions?: DefiPosition[]
  updatedAt?: number    // unix ms of the last balance observation, including a confirmed zero; never cache receipt time
  /**
   * Confidence of the current refresh result. Degraded/stale rows are useful
   * for disclosure, but must not replace a last-known-good balance snapshot
   * during post-transaction reconciliation.
   */
  syncState?: 'confirmed' | 'stale' | 'degraded'
  /** Native balance succeeded, but token discovery was incomplete for this owner. */
  tokensIncomplete?: boolean
  /** Stale only because the read started before this chain's last tx could land (H3). */
  txPending?: boolean
  /** Assets verified directly against a chain RPC during this refresh. */
  confirmedAssetCaips?: string[]
  /** Per-xpub split of `balance` for multi-xpub UTXO chains (LTC/DOGE/…). Absent when not live-fetched.
   *  A coin with added accounts (chain-accounts.ts) has one row per account: `address` instead of `xpub`, with its tokens. */
  breakdown?: Array<{ xpub: string; path: string; scriptType: string; balance: string; balanceUsd: number; address?: string; tokens?: TokenBalance[] }>
}

// DeFi position. The server-side merged path (includeDefi=true) is the
// canonical source; the legacy fields below (isDefi, type, metaType, balance,
// symbol, name) are retained so prior shapes built by classifyDefiPosition
// continue to deserialize cleanly.
export interface DefiPosition {
  // === Server-side (canonical) ===
  protocol: string | null   // Zapper appId slug ("lido", "morpheus", "aave-v3") or null
  displayName?: string      // Pretty protocol name from the server ("Lido", "Morpheus")
  pubkey?: string           // Wallet that owns this position
  appTokenAddress?: string  // Protocol token contract, when supplied by the server
  network: string           // Zapper network display ("Ethereum") or legacy slug ("ethereum")
  networkId?: string        // CAIP-2 chain ("eip155:1") — used to attribute the position to a chain
  balanceUsd: number        // USD value Zapper attributes to the protocol for this pubkey
  icon?: string
  /**
   * The protocol's underlying ERC-20 legs (e.g. an LP's token pair). NOT
   * wallet-held duplicates — display/metadata only; not used for suppression.
   */
  tokens?: Array<{
    networkId: string
    address: string
    symbol?: string
    /** Human-readable underlying amount, when the server reports it. */
    balance?: string
    /** USD value of THIS underlying constituent, when the server reports it. */
    balanceUsd?: number
  }>

  // === Legacy (classifyDefiPosition / /zapper/portfolio path) ===
  isDefi?: boolean
  name?: string             // display label (e.g. "Supplied USDC", "ETH / USDC LP")
  symbol?: string           // underlying token ticker when known
  type?: string             // tokenType (e.g. "contract-position", "app-token")
  metaType?: string | null  // position meta (e.g. "supplied", "borrowed", "claimable", "staked")
  balance?: string          // human-readable underlying amount
  /** Holds a thin-market token the provider can't price: an indicative value shown with an
   *  "illiquid" mark, never counted (balanceUsd stays 0). */
  illiquid?: boolean
  indicativeValueUsd?: number
}

export interface BuildTxParams {
  chainId: string
  to: string
  amount: string
  memo?: string
  feeLevel?: number   // 1=slow, 5=avg, 10=fast
  isMax?: boolean
  isSwapDeposit?: boolean // THORChain/Maya: use MsgDeposit instead of MsgSend (for swaps/LP)
  caip?: string        // Token CAIP-19 — triggers token transfer mode when contains 'erc20'
  nativeBalance?: string // human-readable native balance (from frontend) — avoids re-fetch on max send
  tokenBalance?: string  // human-readable token balance (from frontend) — avoids re-fetch on max send
  tokenDecimals?: number // token decimals (from frontend) — avoids re-fetch
  xpubOverride?: string        // BTC multi-account: use this xpub instead of default
  scriptTypeOverride?: string  // BTC multi-account: use this scriptType instead of default
  accountPath?: number[]       // BTC multi-account: account-level path [purpose+H, coinType+H, account+H]
  evmAddressIndex?: number     // EVM multi-address: derivation index (default 0)
  fromPath?: number[]          // THORChain, XRP, Solana…: the account to send from (chain-accounts.ts); default the coin's own path
  // Custom (free-form) fee overrides — when present, replace the feeLevel preset.
  gasPriceGwei?: string        // EVM custom gas price in gwei (legacy gasPrice)
  gasLimit?: string            // EVM custom gas limit (gas units)
  satPerVByte?: number         // UTXO custom fee rate (sat/vByte)
}

// ── Staking / delegation types ───────────────────────────────────────────
export interface BuildStakingTxParams {
  fromPath?: number[]          // the account that signs (chain-accounts.ts); default the coin's own path
  chainId: string
  validatorAddress: string
  amount: string
  memo?: string
  isMax?: boolean
}

export interface StakingPosition {
  type: 'delegation' | 'reward' | 'unbonding'
  balance: string
  valueUsd?: number
  ticker?: string
  validator?: string
  validatorAddress?: string
  status?: string
}

// ── THORName / MAYAName registration types ──────────────────────────────
// THORName (THORChain) and MAYAName (Maya) registration is a MsgDeposit with a
// structured `~:` memo. Name lookup + live cost constants come from Pioneer.

/** Result of resolving a name. `found: false` ⇒ the name is available. */
export interface NameInfo {
  found: boolean
  name: string
  owner?: string                 // THOR/MAYA bech32 owner address
  expireBlockHeight?: number
  aliases?: { chain: string; address: string }[]
  preferredAsset?: string
}

/** Live registration constants for a chain (amounts in base units). */
export interface NameQuote {
  registerFeeBase: string        // one-time, non-refundable
  feePerBlockBase: string        // rent per block
  blocksPerYear: number          // 5256000
  currentBlockHeight: number
}

export interface BuildNameRegTxParams {
  fromPath?: number[]          // the account that signs (chain-accounts.ts); default the coin's own path
  chainId: string                // 'thorchain' | 'mayachain'
  name: string                   // ^[a-zA-Z0-9+_-]+$, <=30 chars
  years: number                  // years of rent to prepay
}

// ── Zcash shielded transaction history ──────────────────────────────────

/** Position of one transaction in an operation that takes several. */
export interface ZcashTxBatch {
  index: number
  total: number
  fee?: number
  /** TEX steps: "tex-fund" (to the one-time address), "tex-pay", "tex-return" */
  phase?: string
}

/** A ZIP-320 TEX payment; mirrors TexRecord in src/bun/txbuilder/zcash-tex.ts */
export interface ZcashTexPayment {
  index: number
  account: number
  tex: string
  amount: number
  status: 'reserved' | 'funded' | 'paid' | 'returned'
  funding: Array<{ txid: string; vout: number; value: number }>
  finalTxid?: string
  error?: string
  createdAt: number
}

export interface ZcashTransaction {
  id: number
  value: number            // zatoshis
  block_height: number
  tx_index: number
  is_spent: boolean
  memo: string | null      // decoded UTF-8 text, null if no memo or non-text
  nullifier: string        // hex
  txid: string | null      // hex (for block explorer link)
  action_index: number
}

// ── Bitcoin multi-account types ─────────────────────────────────────────
export type BtcScriptType = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr'
export interface SwapReceiveAccount {
  accountIndex: number
  scriptType: BtcScriptType
}

export interface BtcXpub {
  scriptType: BtcScriptType
  purpose: number              // 44, 49, 84, or 86
  path: number[]               // [purpose+H, 0+H, account+H]
  xpub: string                 // xpub/ypub/zpub string
  xpubPrefix: 'xpub' | 'ypub' | 'zpub'
  balance: string
  balanceUsd: number
}

export interface BtcAccount {
  accountIndex: number
  xpubs: BtcXpub[]             // 3 legacy types, plus P2TR when firmware advertises it
  totalBalanceUsd: number
}

export interface BtcAccountSet {
  /** At least one saved account could not be restored. Totals cover the loaded subset only. */
  restoreIncomplete?: boolean
  accounts: BtcAccount[]
  totalBalanceUsd: number
  totalBalance: string
  selectedXpub?: { accountIndex: number; scriptType: BtcScriptType }
}

// ── EVM multi-address types ─────────────────────────────────────────
export interface EvmAddressChainBalance {
  chainId: string
  symbol: string
  balance: string
  balanceUsd: number
  nativeBalanceUsd: number
  tokens?: TokenBalance[]
  defiPositions?: DefiPosition[]
  /** Confidence belongs to this owner and chain, never an aggregate portfolio. */
  syncState?: 'confirmed' | 'stale' | 'degraded'
  updatedAt?: number
  confirmedAssetCaips?: string[]
}

export interface EvmTrackedAddress {
  addressIndex: number     // derivation index (m/44'/60'/0'/0/{index})
  address: string          // 0x-prefixed checksummed address
  balanceUsd: number       // aggregate USD across all EVM chains
  chainBalances?: Record<string, EvmAddressChainBalance>
}

export interface EvmAddressSet {
  addresses: EvmTrackedAddress[]
  selectedIndex: number
  totalBalanceUsd: number
}

export interface BuildTxResult {
  /** Exact human-readable transfer quantity derived from built base units,
   * without display rounding. Fixed for the lifetime of a signed retry. */
  sentAmount?: string
  unsignedTx: any
  fee: string
}

export interface BroadcastResult {
  txid: string
  // Address Book: set when a manual send touches a recipient entry.
  // `recipientUnsaved` (true when the recipient is not yet a saved contact) drives
  // the post-broadcast "save this address?" dialog (R4 opt-in).
  addressBookEntryId?: string
  recipientUnsaved?: boolean
}

// ── Address Book (unified, top-level, across all wallets) ───────────────
export type AddressBookKind = 'own' | 'external'

export interface AddressBookEntry {
  /** A chain-bound registered vault, projected from its verified account/policy. */
  vault?: import('./vault-identity').VaultIdentity
  id: string
  walletId: string
  deviceId: string
  deviceLabel?: string       // resolved at read from device_snapshot — which device owns this (display only)
  kind: AddressBookKind
  networkId: string          // CAIP-2 identity, e.g. 'eip155:1'
  chainId: string            // internal chain id, e.g. 'ethereum'
  address: string            // recipient/own address (normalized); xpub for own UTXO rows
  label?: string
  /** Forward-resolved ENS name; address holds the pinned destination. */
  ensName?: string
  isEns?: boolean
  derivationPath?: string    // own rows — label binds to path, survives re-derive
  scriptType?: string        // own UTXO rows (p2pkh|p2sh-p2wpkh|p2wpkh|p2tr)
  addressIndex?: number      // own EVM index / BTC account index
  firstSeenTxid?: string     // external rows — txid that introduced the recipient
  note?: string
  savedAt?: number           // external rows — when the user explicitly saved it (R4); null = history-only
  cosigner?: boolean         // user marked it as a Safe co-owner candidate (a note, not a verification)
  lastUsedAt?: number        // latest send to this entry from the Send page (list reads only)
  createdAt: number
  updatedAt: number
}

export interface AddressBookCertificationPreview {
  contacts: { label: string; network: string; address: string }[]
  excluded: { label: string; network: string; address: string; reason: string }[]
}

export interface AddressBookTx {
  id: string
  entryId: string
  txid: string
  fromAddress?: string       // which of our addresses sent (R7)
  caip: string               // full CAIP-19 of the asset sent (token-aware)
  symbol?: string
  amount?: string
  broadcastAt: number
}

export interface AddressBookFilter {
  walletId?: string
  networkId?: string
  chainId?: string
  kind?: AddressBookKind
  search?: string            // LIKE over label + address
  savedOnly?: boolean        // external rows — exclude history-only (unsaved) recipients
  limit?: number
  offset?: number
}

// Custom token / chain types
export interface CustomToken {
  chainId: string         // parent chain id (e.g. 'polygon')
  contractAddress: string // 0x-prefixed checksummed
  symbol: string
  name: string
  decimals: number
  networkId: string       // CAIP-2 (e.g. 'eip155:137')
  iconUrl?: string        // resolved logo (TrustWallet/CoinGecko); undefined when neither matched
}

export interface CustomChain {
  chainId: number
  name: string
  symbol: string          // gas token symbol
  rpcUrl: string
  explorerUrl?: string
  explorerAddressLink?: string  // template with {{address}} placeholder
  explorerTxLink?: string       // template with {{txid}} placeholder
}

// Pioneer discovery catalog entry (from /api/v1/discovery/search)
export interface PioneerChainInfo {
  chainId: number
  name: string
  symbol: string
  icon: string
  explorer: string
  explorerAddressLink: string
  explorerTxLink: string
  color: string
  decimals: number
  rpcUrl?: string
  rpcUrls?: string[]
}

// Token visibility (spam filter user overrides)
export type TokenVisibilityStatus = 'visible' | 'hidden'

export interface TokenVisibilityEntry {
  caip: string
  status: TokenVisibilityStatus
  updatedAt: number
}

// ── REST API bridge types ─────────────────────────────────────────────
export interface PairingRequestInfo {
  name: string
  url: string
  imageUrl: string
  /** Request Origin seen by the server ('' = none sent, a local app). */
  origin: string
  /** An MCP OAuth sign-in from a local app (its browser opened /oauth/authorize). */
  oauth?: boolean
  /** Names this request; Connect/Decline send it back so they act only on what was shown. */
  requestId: string
}

export interface PairedAppInfo {
  apiKey: string
  name: string
  url: string
  imageUrl: string
  addedOn: number
  /** Stable per-install id sent by the client; preferred identity for dedup. */
  clientId?: string
  /** Last successful auth (display only; keys never expire). */
  lastUsedOn?: number
  /** Request Origin at pair time ('' = none, a local app); undefined = paired before origins were stored. */
  origin?: string
}

export interface EIP712DecodedField {
  label: string
  value: string
  format: 'address' | 'amount' | 'datetime' | 'raw' | 'hex'
  raw?: string
}

export interface EIP712DecodedInfo {
  operationName: string
  domain: { name?: string; version?: string; chainId?: number; verifyingContract?: string }
  primaryType: string
  fields: EIP712DecodedField[]
  isKnownType: boolean
  /** True only when the signed protocol contract identity is in the reviewed deployment registry. */
  protocolIdentityVerified?: boolean
  /** Full host-computed digests for comparison with legacy device screens. */
  hashes?: { domainHash: string; messageHash?: string }
  /** A Seaport 1.6 order shaped like a listing: only NFTs offered, every
   *  payment in one currency at a fixed price. Who each payment goes to.
   *  `decimals` is set only when this computer can name the currency; `nft`
   *  only when a single NFT is offered. 'creator-fee' is set after the
   *  collection's own ERC-2981 royaltyInfo named that payee and amount.
   *  `creatorFeeUnchecked`: royaltyInfo could not be asked at all. */
  seaportListing?: {
    offerer: string
    items: string[]
    total: string
    totalRaw: string
    decimals?: number
    nft?: { token: string; id: string }
    payments: Array<{ recipient: string; amount: string; raw: string; role: 'offerer' | 'opensea-fee' | 'creator-fee' | 'other' }>
    endTime: string
    creatorFeeUnchecked?: boolean
  }
  /** Every item of a decoded Seaport 1.6 order, offer then consideration, and
   *  what its token contract says it is, asked before approval
   *  (seaport-item-contracts.ts): ERC-165 supportsInterface for ERC-721 and
   *  ERC-1155, and ERC-20 decimals(). The facts are unset until asked;
   *  `unchecked` when the contract could not be asked. */
  seaportItems?: Array<{
    side: 'offer' | 'consideration'
    index: number
    itemType: number
    token: string
    erc721?: boolean
    erc1155?: boolean
    decimals?: number
    /** Only ERC-20 decimals() could be asked (Pioneer's GetTokenDecimals):
     *  erc721/erc1155 are unknown; `decimals` unset = no decimals() answer. */
    decimalsOnly?: boolean
    unchecked?: boolean
  }>
  /** The last screen a 7.17 KeepKey with capability 30 shows for this order
   *  when the KeepKey-certified Seaport definition is attached
   *  (seaport-settlement.ts, the firmware's rules): WARNING and its lines,
   *  or "Order summary" (warning false). Unset when not predicted. */
  seaportDeviceScreen?: { warning: boolean; lines: string[] }
}

/**
 * Decoded form of an EIP-191 `personal_sign` payload for the approval UI.
 *
 * The `/eth/sign` REST endpoint accepts `message` as a hex string per the
 * Ethereum JSON-RPC spec. In practice that hex almost always encodes UTF-8
 * text (SIWE auth, dApp login challenges, etc.) — the user needs to see
 * that text to know what they're signing. We surface both forms so the UI
 * can show the decoded string prominently while still giving access to the
 * raw bytes for hash comparison.
 */
export interface EthMessageDecodedInfo {
  /** Signer address (from the request body) — shown so the user confirms which account. */
  address: string
  /** Raw message exactly as received on the wire (typically `0x`-prefixed hex). */
  messageRaw: string
  /** Message interpreted as UTF-8 text. Undefined when the bytes are not valid UTF-8. */
  messageText?: string
  /** True when `messageRaw` looked like hex and successfully round-tripped to UTF-8. */
  isUtf8Text: boolean
  /** Signing-standard badge shown in the overlay (e.g. "EIP-191", "TIP-191",
   *  "Ed25519", "Solana off-chain"). Defaults to "EIP-191" when omitted. */
  standard?: string
}

export interface SolanaMessageDecodedInfo {
  /** Signer pubkey/address shown so the user confirms which account is signing. */
  signer?: string
  /** Raw message value exactly as supplied by the caller. */
  messageRaw: string
  /** Best-effort input encoding used to turn `messageRaw` into bytes for display checks. */
  encoding: 'base58' | 'base64' | 'hex' | 'utf8'
  /** Message interpreted as UTF-8 text. Undefined when the bytes are not valid UTF-8. */
  messageText?: string
  /** Raw bytes as hex for byte-for-byte inspection. */
  messageHex: string
  /** Number of message bytes being signed. */
  byteLength: number
  /** Best-effort sanity check: raw text, opaque bytes, or something shaped like a Solana tx. */
  classification: 'text-message' | 'binary-message' | 'solana-transaction' | 'solana-transaction-message'
  /** Diagnostic from the transaction/message shape check, shown only when useful. */
  sanityCheck?: string
  /** Mirrors firmware solana_rawMessageIsPlainText: every byte printable ASCII
   *  or '\n', and the signer's 32-byte key appears nowhere in it. Firmware with
   *  that rule signs these without AdvancedMode. False when the signer is unknown. */
  plainText?: boolean
}

// ── Calldata clear-signing types ─────────────────────────────────────────

/** A Safe multisig, as its contract reports it on-chain. */
export interface SafeInfo {
  chainId: number
  address: string
  owners: string[]
  threshold: number
  nonce: number
  version: string
  vetting: SafeVetting
}

export interface SafeVetting {
  /** Why the contract is not Safe's own code, or null when it is. Owners and threshold read from it cannot be trusted otherwise. */
  codeProblem: string | null
  /** Extensions the Safe has enabled (modules, a guard, a custom fallback handler). Normal for DAOs; described, never blocking. */
  extensions: string[]
}

/** A proposed, not-yet-executed Safe transaction, re-derived locally. */
export interface PendingSafeTx {
  to: string
  value: string
  data: string | null
  operation: number
  safeTxGas: string
  baseGas: string
  gasPrice: string
  gasToken: string
  refundReceiver: string
  nonce: string
  /** Hash computed here from the fields above, never taken from the service. */
  safeTxHash: string
  /** The service published the same hash for these fields. */
  hashMatches: boolean
  /** Owners whose signature recovers over safeTxHash. */
  confirmedBy: string[]
  /** Owners listed as approved whose approval cannot be checked offline. */
  unverifiedConfirmations: string[]
  delegateCall: boolean
  decoded: CalldataDecodedInfo | null
  submittedAt: string | null
}

export interface CalldataDecodedField {
  name: string
  type: string                    // Solidity type (address, uint256, bytes, etc.)
  value: string                   // Human-readable formatted value
  format: 'address' | 'amount' | 'hex' | 'raw'
}

export interface CalldataDecodedInfo {
  dappName: string                // "Aave", "Uniswap", "ERC-20", "Unknown"
  contractName: string            // "AaveV3Pool", "UniversalRouter", etc.
  method: string                  // "supply", "swap", "approve"
  selector: string                // "0x617ba037"
  functionType?: string           // "swap" | "deposit" | "withdraw" | etc.
  fields: CalldataDecodedField[]  // Decoded arguments
  source: 'pioneer' | 'local' | 'none'  // Where the descriptor came from
  /** Pre-signed insight blob (base64) from Pioneer — for firmware clear-signing */
  signedInsightBlob?: string
  /** Signing key slot used for the insight blob */
  insightKeyId?: number
  /** 'caller': the REST caller supplied the blob (txMetadata). Desktop never
   *  checked it, so it never makes the verdict "shown on your KeepKey". */
  insightSource?: 'caller'
  /** Pioneer's verdict on the blob: VERIFIED = curated descriptor + exact
   *  calldata round-trip; UNKNOWN = opaque. Blob is only attached when
   *  VERIFIED — rc3 fail-closes on opaque blobs, so on UNKNOWN the existing
   *  raw-hex/AdvancedMode path applies. */
  insightClassification?: 'VERIFIED' | 'UNKNOWN'
}

export interface SigningRequestInfo {
  id: string
  /** Computed from the gateway and the device before the local approval. */
  hivePostingReview?: {
    account: string
    droppedApps: string[]
    droppedKeys: string[]
    postingKey: string
    previousThreshold: number
  }
  /** Backend snapshot for pairing the current emulator's actual captured OLED.
   * Physical hardware has no screen-readback claim. */
  deviceReview?: { emulator: boolean; deviceId?: string }
  method: string
  appName: string
  /** True when the request came with a valid pairing token (REST). Unset when the source can't vouch for it. */
  appPaired?: boolean
  /** Origin stored when the app paired ('' = local app, undefined = unknown). appName is self-declared. */
  appOrigin?: string
  chain?: string
  from?: string
  to?: string
  value?: string
  data?: string
  chainId?: number
  /** Swap payout bound to the validated quote, separate from the inbound transaction. */
  swapOutput?: { asset: string; network: string; recipient: string; expectedOutput?: string }
  typedDataDecoded?: EIP712DecodedInfo
  calldataDecoded?: CalldataDecodedInfo   // Clear-signing: decoded contract calldata
  /** Clear-signing: decoded EIP-191 personal_sign message. Always set for /eth/sign requests. */
  ethMessageDecoded?: EthMessageDecodedInfo
  /** Clear-signing: decoded raw Solana message signing payload. */
  solanaMessageDecoded?: SolanaMessageDecodedInfo
  /** Clear-signing: decoded Solana tx — per-instruction rows + resolved ALT accounts */
  solanaDecoded?: SolanaTxDecodedInfo
  /** The connected firmware can verify the signed message with its own decoders. */
  solanaFirmwareNative?: boolean
  /** The certified ClearSign description the device will decode this Solana
   *  transaction from. Present only alongside deviceClearSigns. */
  solanaCertified?: SolanaCertifiedDescription
  /** Post-transaction holdings from a simulation on this computer. An
   *  estimate: it never relaxes a gate below and never sets deviceClearSigns. */
  simulatedOutflow?: SimulatedHoldings
  /** The connected Full firmware matches a tested JupiterZ build. Advisory only. */
  jupiterZBuildMatched?: boolean
  /** Parsed only from the exact TRON raw_data protobuf bytes being signed. */
  tronDecoded?: TronTxPreview
  /** A TRON call the firmware does not decode (TRC-20 approve, staking,
   *  votes, a SunSwap router call), read on this computer as advice only. */
  tronCall?: TronCallPreview
  /** The device shows tronCall from its own parse (7.17+: an approve of a
   *  table token, staking, votes), so no AdvancedMode. */
  tronCallShown?: boolean
  /** TON: the comment of a transfer this computer matched to raw_tx. */
  tonMemo?: string
  /**
   * Populated when a Solana transaction was received but clear-sign decoding
   * failed (malformed wire layout, unsupported message version, RPC outage,
   * etc.). The UI uses this to show an explicit "could not clear-sign"
   * warning instead of silently downgrading the approval dialog to the
   * generic simple-transfer view.
   */
  solanaDecodeError?: string
  /** true when tx has calldata that cannot be fully decoded — device will show blind-signing warning */
  needsBlindSigning?: boolean
  /** The runtime ClearSign provider the sign handler will ask for a
   *  description, as the approval card named it (fingerprint as the device
   *  shows it). The handler attaches a description only from this key. */
  runtimeProvider?: RuntimeProviderNamed
  /** Emulator test tape is recording: the approval card reports what it renders and answers itself. */
  testReview?: boolean
  /** The device can independently decode this call, either from its native
   *  allowlist or from authenticated, firmware-verified metadata. A
   *  caller-supplied blob never sets this by itself.
   *  REST Solana: Vault found a certified ClearSign schema for these exact
   *  bytes, which the device verifies and decodes (no opaque consent asked). */
  deviceClearSigns?: boolean
  /** Name of the spender when KeepKey has reviewed it (canonical Permit2 or a
   *  certified name record). Set by the backend; absent = not recognised. */
  recognizedSpender?: string
  /** The same, for the recipient of a plain ERC-20 transfer: a reviewed
   *  contract (such as a Universal Router) that does not credit a transfer. */
  recognizedRecipient?: string
  /** Approval card only, Safe requests: this wallet's own accounts and saved
   *  contacts on the request's chain, from this computer's address book. The
   *  risk bar names them and flags look-alikes; it is never a verification. */
  knownAddresses?: { address: string; name: string; own: boolean }[]
  /** Approval card only, Safe requests: this computer's preview of each call
   *  the SafeTx makes (safeTxCalls order), the same preview a call from an
   *  account gets. Advice: the KeepKey shows SafeTx.data as raw hex. */
  safeCalls?: SafeCallPreview[]
  /** Approval card only, a SafeMessage whose message is a 32-byte hash: the
   *  original from Safe's Transaction Service, kept only when it hashes to
   *  that value (bun/safe-message-preimage). Advice: the KeepKey shows the hash. */
  safeMessageOriginal?:
    | { status: 'text'; text: string }
    | { status: 'typed'; decoded: EIP712DecodedInfo; recognizedSpender?: string }
    | { status: 'not-found' | 'mismatch' | 'failed' }
  /** Approval card only, from this computer's own records: earlier
   *  transactions this account sent or signed to this contract on this
   *  chain (a lower bound; `since` in ms). */
  priorUse?: { count: number; since: number }
  /** Approval card only: the name and symbol the contract reports for
   *  itself. Any contract can claim any name, so it is never trust. */
  contractName?: { name: string; symbol: string }
  /** Approval card only: decimals() as each unreviewed token on the card
   *  reports it, by lowercase address. The exact signed number stays shown. */
  tokenDecimals?: Record<string, number>
  /** Approval card only: symbol() as each unreviewed token in a Safe batch
   *  reports it, by lowercase address. Never trust. */
  tokenSymbols?: Record<string, string>
  /** Approval card only: a THORChain/Maya router deposit's vault, checked on
   *  this computer against the network's active vaults (bun/thor-vaults.ts).
   *  The device can only label the vault UNVERIFIED. */
  thorVault?: ThorVaultCheck
  /** Approval card only: a THORChain/Maya swap memo pays out to one of this
   *  wallet's own addresses (true) or not (false). Absent = cannot tell. */
  memoDestinationOwn?: boolean
  /** Certified metadata resolved before user approval. The signing handler
   *  reuses this exact envelope so approval and device review cannot drift. */
  certifiedEvmSchema?: {
    method: string
    keyId: number
    signedPayload: string
    source?: 'local-test' | 'certified-service' | 'promoted-local'
    definitionReview?: import('./clearsign-report').ClearSignDefinitionReview
  }
  /** A KeepKey ClearSign service ERC-7730 definition for this exact call,
   *  fetched and checked before approval. The signing handler sends exactly
   *  this one, so approval and device review cannot drift. */
  erc7730?: Erc7730Catalog
  /** What that definition makes the KeepKey show, read here from its bytes. */
  erc7730Description?: Erc7730Description
  /** Approval card only: addresses this request treats as a Safe that are not,
   *  or could not be checked, as a standard Safe (bun/safe-proxy-check). */
  safeProxyWarnings?: string[]
  /** Approvals the attached definitions' embedded calls make (bun/erc7730-describe). */
  innerApprovals?: InnerApproval[]
  /** true when the UI must enable AdvancedMode before allowing approval */
  requiresAdvancedMode?: boolean
  /** true when the connected firmware refuses this request whether
   *  AdvancedMode is on or off. The card says so, never offers AdvancedMode
   *  and keeps Approve disabled. */
  firmwareCannotSign?: boolean
  /** Device refusal independent of the connected firmware version. */
  firmwareCannotSignReason?: string
  /** With firmwareCannotSign: true when the newest firmware Desktop mirrors
   *  clear-signs it, so the card may say a firmware update fixes it. */
  firmwareUpdateClearSigns?: boolean
  /** true when this request needs a separate, explicit one-shot opaque-signing
   * consent in the Vault UI. External callers cannot set the device flag. */
  requiresBlindSigningConsent?: boolean
  /** Capability-33 firmware signs this unrecognised transaction after its own
   *  "NOT VERIFIED" warning: no AdvancedMode, no one-shot consent. */
  unverifiedOnDevice?: boolean
  /** true when device AdvancedMode policy is currently enabled */
  advancedModeEnabled?: boolean
  /** Device firmware version string e.g. "7.14.0" — used to gate blind-signing UI */
  firmwareVersion?: string
  /** Full raw request body from the REST API caller — shown in UI for debugging/transparency */
  rawRequestBody?: Record<string, unknown>
  /** Vault-side prediction + authenticated-description boundary for this exact request. */
  clearSignReport?: import('./clearsign-report').ClearSignReport
}

/** current: every source lists this vault as an active Asgard vault that uses
 *  this router on the chain. retiring: every source lists it as a retiring
 *  vault for this router (it still accepts deposits during the migration).
 *  not-current: they agree it is neither. unchecked: a source did not answer,
 *  the sources disagree, or no vault list covers the chain. */
export interface ThorVaultCheck {
  status: 'current' | 'retiring' | 'not-current' | 'unchecked'
  protocol: 'THORChain' | 'Mayachain'
  /** The network's name for the chain (ETH, BASE, ARB, ...). */
  chain?: string
  /** The router the active vault uses, when the deposit calls another. */
  currentRouter?: string
  /** How many sources were asked. */
  sources: number
  reason?: string
}

/** What a TRON transaction the device shows as raw data does, read from the
 *  exact raw_data bytes it signs (bun/tron-preview.ts tronCallPreview). */
export type TronCallPreview =
  | { kind: 'TRC-20 approve'; owner: string; token: string; tokenSymbol?: string; spender: string; spenderName?: string; amount: string; unlimited: boolean; revoke: boolean }
  | { kind: 'Stake TRX'; owner: string; amount: string; resource: string }
  | { kind: 'Unstake TRX'; owner: string; amount: string; resource: string }
  | { kind: 'Withdraw unstaked TRX'; owner: string }
  | { kind: 'Claim voting rewards'; owner: string }
  | { kind: 'Vote'; owner: string; votes: { witness: string; count: string }[] }
  | { kind: 'Delegate resources'; owner: string; amount: string; resource: string; receiver: string; locked: boolean }
  | { kind: 'Reclaim delegated resources'; owner: string; amount: string; resource: string; receiver: string }
  | { kind: 'SunSwap swap'; owner: string; contract: string; contractName: string; amountIn: string; amountOutMin: string; noMinimum: boolean; to: string; callValue?: string }
  | { kind: 'Contract call'; owner: string; contract: string; contractName?: string; callValue?: string }

export interface TronTxPreview {
  kind: 'TRX transfer' | 'TRC-20 transfer'
  owner: string
  to: string
  amount: string
  tokenContract?: string
  feeLimit?: string
  memo?: string
  outputAsset?: string
  outputDestination?: string
  minimumOutput?: string
  affiliateFee?: string
  warning: string
}

/**
 * Clear-signing output for a Solana transaction. Produced by the
 * Vault-side decoder (src/bun/solana-instruction-decoder.ts) and surfaced
 * in SigningApproval so the user sees human-readable per-instruction rows
 * instead of opaque program ids and raw hex. Mirrors the structure used
 * by the future firmware Insight metadata path.
 */
export interface SolanaTxDecodedInstructionArg {
  name: string
  type: 'u8' | 'u16' | 'u32' | 'u64' | 'bool' | 'pubkey' | 'string' | 'bytes'
  value: string
}
export interface SolanaTxDecodedInstructionAccount {
  label?: string
  pubkey: string
}
export interface SolanaTxDecodedInstruction {
  status: 'known' | 'known-program-unknown-ix' | 'unknown-program'
  programId: string
  programName: string
  programCategory?: string
  instructionName?: string
  args: SolanaTxDecodedInstructionArg[]
  accounts: SolanaTxDecodedInstructionAccount[]
  note?: string
}
export interface SolanaV1Config<Fee extends bigint | string = string> {
  mask: number
  priorityFeeLamports: Fee
  computeUnitLimit: number
  loadedAccountsDataSizeLimit: number
  heapSize: number
  /** Unassigned mask bits and their corresponding words. */
  additionalValues: Record<number, number>
}

export interface SolanaTxDecodedInfo {
  version: 'legacy' | 'v0' | 'v1'
  /** Present when the serialized message exceeds the device limit. */
  deviceMessageSizeError?: string
  /** v1 configuration from the signed message. Lamports are decimal for JSON. */
  config?: SolanaV1Config
  /** Network fee payer. Can differ from the device account. */
  feePayer?: string
  /** Only when the complete two-signer layout matches the reviewed Fill. */
  jupiterZ?: import('./solana-jupiterz').JupiterZOrder
  /** Static accounts embedded in the message. */
  staticAccountCount: number
  instructions: SolanaTxDecodedInstruction[]
  /** base58 ALT pubkeys referenced by the tx. Empty for legacy and v1. */
  altPubkeys: string[]
  /** True when at least one ALT couldn't be resolved — UI should warn. */
  altResolutionIncomplete?: boolean
  /** True when at least one instruction is from an unknown program. */
  hasUnknownProgram?: boolean
  /** Names of programs present in the account list that can move native SOL
   *  or tokens (System, SPL Token, Token-2022). A CPI target must appear in
   *  the account list, so an unknown program can only move the signer's funds
   *  when one of these is here. Empty = provably cannot. */
  assetPrograms?: string[]
  /** Addresses this tx sends SOL to (known System transfer) whose 32-byte key
   *  also appears inside an unknown program's instruction data — the shape of
   *  "fund a session key and register it". */
  fundedKeysGivenToUnknownProgram?: string[]
  /** Most the network can charge for this transaction, in lamports (decimal
   *  string): the per-signature base fee plus the priority fee its own
   *  message requests. Read from the signed bytes. */
  maxNetworkFeeLamports?: string
  /** Token accounts this transaction names, by address: the mint they hold
   *  and the wallet that owns them. Read from an ATA create in the same
   *  transaction (the ATA program refuses a wrong address) or from the chain
   *  (token-program-owned accounts only). Advice: missing = not checked. */
  tokenAccounts?: Record<string, { mint: string; owner: string }>
}

// ── Certified Solana description ─────────────────────────────────────────

/**
 * One argument of the instruction a KeepKey-certified schema describes. The
 * label and the position/type this value was read at are what the ClearSign
 * delegate signed; the value itself comes from the transaction's own bytes.
 */
export interface SolanaCertifiedArg {
  /** The label in the signed schema, e.g. "Wager". Never invented here. */
  label: string
  kind: 'number' | 'sol' | 'token' | 'pubkey' | 'opaque' | 'duration'
  /** Decimal for numbers/amounts/seconds, base58 for a pubkey, hex for opaque. */
  raw: string
  /** token: the mint this amount is denominated in (base58). */
  mint?: string
  /** token: set ONLY when the delegate attested this mint's identity. Absent
   *  means the amount must be shown in raw base units with the full mint. */
  symbol?: string
  decimals?: number
  /** v3 role (1 spend-max, 2 receive-min, 3 spend-exact, 4 receive-exact,
   *  5 per-use cap): what the device's Limits screen says about it. */
  role?: number
}

/**
 * What a certified ClearSign envelope says about ONE instruction of a Solana
 * transaction.
 *
 * The delegate's signature covers exactly this much: the program id, the
 * program and instruction names, and the argument layout that fixes where each
 * value below was read. It is NOT a statement about what the program does with
 * those values, about the accounts the call names, or about the site that
 * asked for it — presenting it as any of those would be a false guarantee.
 */
export interface SolanaCertifiedDescription {
  programId: string
  /** Signed display name of the program, e.g. "SoltoshiDICE". */
  programName: string
  /** Signed display name of this instruction, e.g. "Cee-lo place bet". */
  instructionName: string
  args: SolanaCertifiedArg[]
  /** v3: the delegate's sentence filled with these values, as the device's
   *  first screen shows it (amounts in the units the host can confirm). */
  summary?: string
}

/**
 * What the signer's accounts hold after this transaction, obtained by
 * simulating it on this computer.
 *
 * An estimate from an RPC this computer chose, never a device guarantee and
 * never a reason to relax a signing gate. `unavailable` means there is no
 * answer at all — it must read as "could not check", never as "nothing moves".
 */
export interface SimulatedHoldings {
  /** Fixed provenance label. The UI must show this wording, or its own
   *  translation of it, next to every number below. */
  label: 'checked on this computer'
  /** Device-derived, uniquely matched signer. Absent for unbound previews. */
  owner?: string
  /** Lamports `owner` holds afterwards, decimal string. */
  solLamportsAfter?: string
  /** Token accounts of `owner` this transaction names, after it runs. */
  tokensAfter?: Array<{ mint: string; amountAfter: string; symbol?: string; decimals?: number }>
  /** Why there is no answer. Set ⇒ every balance field above is absent. */
  unavailable?: string
  /** An honest limit on what was watched, e.g. "tokens were not checked" or a
   *  watched token account whose post-state came back unreadable. Independent
   *  of `unavailable` — both can be set, and the copy must render both. */
  note?: string
}

export interface ApiLogEntry {
  id?: number            // SQLite rowid (set after DB insert)
  deviceId?: string      // active hardware device id at the time of the log
  walletId?: string      // device+seed scope at the time of the log
  method: string
  route: string
  timestamp: number
  durationMs: number     // response time in ms
  status: number
  appName: string
  imageUrl?: string
  requestBody?: any      // parsed JSON body (POST requests)
  responseBody?: any     // parsed JSON response
  // ── Activity tracking (populated for sign/broadcast operations) ──
  txid?: string          // blockchain txid (computed from signed tx or from broadcast response)
  chain?: string         // chain symbol (BTC, ETH, ATOM, etc.)
  activityType?: string  // sign | broadcast | swap | message
  sessionEpoch?: number  // wallet session the request began in (RAM only, never persisted)
}

// Supported fiat currencies
export type FiatCurrency = 'USD' | 'EUR' | 'GBP' | 'JPY' | 'CHF' | 'CAD' | 'AUD' | 'CNY' | 'KRW' | 'BRL' | 'RUB' | 'INR' | 'MXN' | 'SEK' | 'NOK' | 'DKK' | 'PLN' | 'CZK' | 'HUF' | 'TRY'

// Pioneer API server entry (persisted in SQLite)
export interface PioneerServer {
  url: string
  label: string
  isDefault: boolean
}

// A third-party ClearSign description provider the user added (persisted in
// SQLite). Its key is trusted by the device only per session, after the user
// approves "NOT verified by KeepKey"; nothing here is KeepKey-certified.
export interface ClearSignProviderContract {
  chainId: number
  address: string                // lowercase 0x-prefixed
}

export interface ClearSignProvider {
  id: string
  name: string                   // alias shown on the device trust screen
  url: string
  publicKeyHex: string           // 33-byte compressed secp256k1, lowercase hex
  fingerprint: string            // 16 uppercase hex, as the device shows it
  contracts: ClearSignProviderContract[] // empty = any contract
  createdAt: number
}

export interface ClearSignProviderInput {
  name: string
  url: string
  publicKeyHex: string
  contracts?: ClearSignProviderContract[]
}

// Application-level settings (persisted in SQLite)
export interface AppSettings {
  passwordManagerEnabled?: boolean // experimental password bank; runtime, default OFF
  passkeysEnabled?: boolean // Passkeys tab (status + reset of the device's FIDO2 authenticator); runtime, default OFF
  appLanguage?: string          // shared with native menus and dialogs
  restApiEnabled: boolean        // controls entire REST API server on/off
  pioneerApiBase: string         // current Pioneer API base URL
  pioneerServers: PioneerServer[] // all configured Pioneer servers
  activePioneerServer: string    // URL of the active server
  fiatCurrency: FiatCurrency     // display currency (default 'USD')
  numberLocale: string           // number formatting locale (default 'en-US')
  btcMultisigEnabled: boolean    // runtime feature flag: Bitcoin multisig co-signing (default OFF)
  walletConnectEnabled: boolean   // WalletConnect connection preference (default ON)
  moneroEnabled: boolean         // experimental XMR sidecar and wallet surface (default OFF)
  moneroDaemonUrl: string        // public HTTPS Monero daemon, or loopback local daemon
  moneroNodeMode?: 'local' | 'remote'
  moneroRestoreHeight: number    // earliest block to scan; zero (also unset/legacy) scans from genesis
  moneroPendingBroadcasts?: number  // signed XMR sends whose broadcast is unresolved (kept across off/wipe)
  zcashPrivacyEnabled: boolean   // read-only capability: auto-ON when firmware >= 7.17.0 and this build includes zcash-cli
  hiveEnabled: boolean           // read-only capability: Hive blockchain — auto-ON when firmware >= 7.15.0
  emulatorEnabled: boolean       // feature flag: macOS emulator surface (default OFF — dev-only)
  offlineMode: boolean           // airplane mode: zero outbound network; BTC data ops throw OFFLINE (default OFF)
  btcNodeEnabled: boolean        // self-host: route BTC data to the user's own node instead of Pioneer (default OFF)
  btcNodeType: 'blockbook' | 'core' // self-host node backend type (default blockbook — xpub-native, what Pioneer speaks)
  btcNodeUrl: string             // self-host node RPC URL (auth stored separately, never returned to the UI)
  btcOnboardingShown: boolean    // one-time btc-only data-source onboarding seen (default false)
  disabledNetworks: string[]     // chain ids the user turned off for a lighter dashboard (default none)
  networksChosen: boolean        // one-time multi-chain network picker answered (default false)
  preReleaseUpdates: boolean     // opt-in to pre-release auto-updates (default OFF)
  alphaFirmware: boolean         // opt-in to alpha firmware channel (manifest.beta) (default OFF)
  addressBookClearsignEnabled: boolean // experimental device-certified contact labels (default OFF)
  /** This device's current firmware image answered a certification the way a build without certified contacts does. */
  addressBookCertifyUnsupported?: boolean
  /** The stored certificate names no KeepKey (saved by 1.7.4), so it is not used: certify again. */
  addressBookCertificationStale?: boolean
  privateModeEnabled: boolean    // hide portfolio totals from the UI (default OFF)
  passphraseIntroShown: boolean  // one-time passphrase/hidden-wallet intro dialog seen (default false)
  /** Explicit user-configured JSON-RPC endpoints used for pre-sign EVM simulation, keyed by decimal chain id. */
  evmSimulationRpcUrls: Record<string, string>
}

// ── WalletConnect types ─────────────────────────────────────────────────
export interface WcSessionInfo {
  topic: string
  peerName: string
  peerUrl: string
  peerIcon: string
  chains: string[]
  expiry: number
}

// ── Emulator types (macOS only — encrypted flash with Keychain) ────────
export type EmulatorProcessState = 'stopped' | 'starting' | 'running' | 'error'

export interface EmulatorStatus {
  state: EmulatorProcessState
  bridgeReady: boolean            // true when emulator is loaded and responding
  host: string                    // transport description
  error?: string
  paired: boolean                 // true when Keychain key exists
  platform: string                // 'darwin' for macOS
  flashImages: string[]           // available encrypted flash images
  storagePath: string             // ~/.keepkey/emulator/
  /** While running: the saved wallet it loaded, and its device label when known. */
  wallet?: { name: string; label?: string }
  /** While running: the firmware build it loaded. */
  build?: EmulatorRunningBuild
}

/** An emulator firmware build. id null: the bundled (or user-installed) library. */
export interface EmulatorRunningBuild {
  id: string | null
  version?: string
  label?: string
  research?: boolean
}

/** An installed or bundled-research emulator build the start screen can pick. */
export interface EmulatorBuildInfo {
  id: string
  path: string
  selected: boolean
  version?: string
  label?: string
  research?: boolean
  monero?: boolean
  signingEnabled?: boolean
}

/** What the next emulator start loads, or why it can't (naming the build). */
export interface EmulatorNextBuild extends EmulatorRunningBuild {
  problem: string | null
}

/** Info about a single emulator wallet profile (flash image + optional seed). */
export interface EmulatorWalletInfo {
  name: string
  hasMnemonic: boolean
  isActive: boolean
  /** On-device label (Settings → Label). Populated after first connect. */
  label?: string
  /** Hardware-style deviceId returned by Features. Used to join cached balances. */
  deviceId?: string
  /** Sum of cached balance USD across chains for this wallet's deviceId. */
  totalUsd?: number
  /** Firmware version last reported by this wallet's Features (populated after connect). */
  firmwareVersion?: string
  /** Firmware release channel last reported for this wallet, if known. */
  channel?: string
  /** When this wallet last connected (ms). */
  lastUsed?: number
  /** First Ethereum account (m/44'/60'/0'/0/0), cached from the last connect. */
  ethAddress?: string
  /** The saved selection: the wallet the next start opens unless another is picked. */
  isSelected?: boolean
}

/** Persisted device snapshot — one per device_id, stored in SQLite. */
export interface RegisteredDevice {
  deviceId: string
  label: string
  firmwareVer: string
  updatedAt: number
  totalUsd: number | null // sum of cached balance_usd across all chains; null = never synced
  /** Watch-only import (no device); verified once a KeepKey returned the same account xpub */
  imported?: boolean
  verified?: boolean
  /** Display-only cosigner links, matched against cached public addresses/xpubs. */
  vaultIds?: string[]
}

// ── BIP-85 types ────────────────────────────────────────────────────────

export interface Bip85DeriveParams {
  wordCount: 12 | 18 | 24
  index: number
  label?: string
}

/** Firmware displays seed on device screen only — no mnemonic returned over USB */
export interface Bip85DisplayResult {
  displayed: boolean
  wordCount: 12 | 18 | 24
  index: number
  derivationPath: string
}

/** @deprecated Use Bip85DisplayResult — mnemonic is no longer sent over USB */
export interface Bip85DeriveResult {
  mnemonic: string
  wordCount: 12 | 18 | 24
  index: number
  derivationPath: string
}

export interface Bip85SeedMeta {
  walletFingerprint: string
  wordCount: 12 | 18 | 24
  index: number
  derivationPath: string
  label: string
  createdAt: number
}

// ── RPC param/response types for top-use endpoints ──────────────────────

export interface BtcGetAddressParams {
  addressNList: number[]
  coin?: string
  scriptType?: string
  showDisplay?: boolean
}

export interface EthGetAddressParams {
  addressNList: number[]
  showDisplay?: boolean
  coin?: string
}

export interface EthSignTxParams {
  addressNList: number[]
  to: string
  value: string
  data?: string
  nonce: string
  gasLimit: string
  chainId: number
  gasPrice?: string
  maxFeePerGas?: string
  maxPriorityFeePerGas?: string
}

export interface BtcSignTxParams {
  coin: string
  inputs: any[] // TODO: type BTCSignTxInput
  outputs: any[] // TODO: type BTCSignTxOutput
  version?: number
  locktime?: number
}

/** btcPsbtAnalyze result. Amounts are satoshis as decimal strings (bigint on the bun side). */
export type BtcPsbtReview =
  | {kind:'policy-required';message:string}
  | { kind: 'signed'; txid: string; txHex: string; /** null = inputs not hash-verified, unknown */ fee: string | null }
  | {
      kind: 'review'
      multisig?:{policyId:string;threshold:number;cosigners:number;fingerprint:string;signedCounts:number[]}
      id: string
      version: number
      locktime: number
      inputs: Array<{ txid: string; vout: number; sequence: number; amount: string; amountVerified: boolean; scriptType: string; path: string; address: string }>
      outputs: Array<{
        index: number
        amount: string
        address?: string
        opReturn?: { hex: string; text: string }
        kind: 'payment' | 'change' | 'own' | 'op-return'
        deviceWillShow: 'hidden-change' | 'address' | 'op-return'
        path?: string
      }>
      totalIn: string
      fee: string
      change: string
      sent: string
      deviceTotal: string
      estVsize: number
      satPerVbyte: number
      feePercent: number | null
      flags: { nonZeroLocktime: boolean; rbf: boolean; unusualVersion: boolean; noChange: boolean; multiAccount: boolean; unverifiedAmounts: boolean; ownOutputShown: boolean }
    }

export interface BtcWatchOnlyAccounts {
  fingerprintKnown: boolean
  /** Who answers chain data: 'pioneer', or the user's own node ('blockbook' / 'core') */
  backend: string
  accounts: Array<{ scriptType: BtcScriptType; accountIndex: number; path: string; balance?: string }>
}

/** btcWatchOnlyImport result (preview, or saved). fingerprint null = unknown (Electrum-style origins in PSBTs). */
export interface BtcWatchOnlyImport {
  id: string
  label: string
  source: 'electrum' | 'key' | 'desktop'
  scriptType: BtcScriptType
  key: string
  path: string
  /** Inferred from the key, not stated by the import: the user must confirm it */
  pathAssumed: boolean
  fingerprint: string | null
  saved: boolean
}

/** btcWatchOnlyReceive result. verified false = an imported key no KeepKey has confirmed yet. */
export interface BtcWatchOnlyReceive {
  address: string
  path: number[]
  scriptType: string
  xpub: string
  /** Set when the backend could not prove the index unused */
  warning?: string
  verified: boolean
}

/** btcWatchOnlyBuildPsbt result. Amounts are satoshis as decimal strings. */
export interface BtcWatchOnlyPsbt {
  filePath: string
  psbtBase64: string
  backend: string
  fingerprintKnown: boolean
  outputs: Array<{ address?: string; amount: string; change: boolean }>
  fee: string
  satPerVbyte: number
  estVsize: number
}

/** btcBroadcastSigned result. fee null = unknown (never estimated). feeSource: 'psbt' or the backend that supplied the previous txs.
 *  backend: the BTC backend kind that will broadcast ('device-only' = offline); a send is refused if it changed since the review. */
export interface BtcBroadcastReview {
  txid: string
  txHex: string
  outputs: Array<{ amount: string; address?: string; opReturnHex?: string; scriptHex: string }>
  fee: string | null
  feeSource: string | null
  backend: string
  backendId: string
  broadcast: boolean
}

export interface GetPublicKeysParams {
  paths: Array<{
    addressNList: number[]
    curve?: string
    showDisplay?: boolean
    coin?: string
    scriptType?: string
  }>
}

// ── App Update types ─────────────────────────────────────────────────
export interface UpdateInfo {
  version: string
  hash: string
  updateAvailable: boolean
  updateReady: boolean
  error?: string
  preRelease?: boolean
}

export interface UpdateStatus {
  status: string
  message: string
  timestamp: number
  progress?: number
  bytesDownloaded?: number
  totalBytes?: number
  errorMessage?: string
}

// ── Report types ────────────────────────────────────────────────────

export interface ReportMeta {
  id: string
  createdAt: number
  chain: string
  totalUsd: number
  status: 'generating' | 'complete' | 'error'
  error?: string
}

export interface ReportData {
  title: string
  subtitle: string
  generatedDate: string
  chain?: string
  sections: ReportSection[]
}

export type ReportSection =
  | { title: string; type: 'table'; data: { headers: string[]; rows: string[][]; widths?: string[] } }
  | { title: string; type: 'summary'; data: string[] }
  | { title: string; type: 'list'; data: string[] }
  | { title: string; type: 'text'; data: string }

// ── Balance Audit (multi-chain "where's my money" wizard) ───────────────
// Diagnose + recover funds a worried user expects but doesn't see: BTC on
// non-standard paths / un-added accounts, EVM funds on higher indices, and
// chains that silently failed to price/fetch. Reuses sweep-engine (BTC) and
// EvmAddressManager.autoDiscover (EVM); fixed-address chains can only be
// coverage-checked, never deep-discovered.

export type AuditMode = 'light' | 'deep'
export type AuditStatus = 'running' | 'complete' | 'aborted' | 'stale' | 'error'
export type AuditPhaseName = 'identity' | 'btc' | 'evm' | 'coverage' | 'done'

/** Per-chain verification state. The cardinal honesty rule: a chain whose
 *  re-check threw/degraded is `unverified` (NEVER folded into "$0/clean"); a
 *  single-address chain reached only at its one tracked address is
 *  `checked-shallow` (funds at another index are undiscoverable — say so). */
export type AuditCoverage = 'funded' | 'empty-confirmed' | 'unverified' | 'checked-shallow'

export interface AuditChainFinding {
  chainId: string
  symbol: string
  family: 'utxo' | 'evm' | 'fixed'
  coverage: AuditCoverage
  balanceUsd: number
  note?: string
}

/** A BTC discovery on a non-standard path or higher account (sweep-engine
 *  result, minus the raw utxos which stay backend-side). */
export interface AuditBtcFinding {
  path: string
  scriptType: string
  address: string
  category: 'account-key' | 'mismatch' | 'higher-account'
  accountIndex?: number
  balanceSats: number
  utxoCount: number
}

export interface AuditReport {
  auditId: string
  status: AuditStatus
  mode: AuditMode
  isHidden: boolean
  phase: AuditPhaseName
  progress: { current: number; total: number; label: string }
  startedAt: number
  completedAt?: number
  /** Device-derived seed identity (read-only — never triggers a purge). */
  seedIdentity: string | null
  /** True when the live device identity differs from what the managers track. */
  identityMismatch: boolean
  chains: AuditChainFinding[]
  /** Bitcoin path scan is LAZY — triggered when the user opens the Bitcoin page,
   *  not during auditStart. 'idle' until then. */
  btcScanState: 'idle' | 'scanning' | 'done' | 'error'
  btc: {
    findings: AuditBtcFinding[]
    totalFoundSats: number
    /** Highest account index with funds beyond the user's tracked accounts (0 = none). */
    higherAccountMax: number
    /** True when the scan aborted before covering the full matrix (device hung / changed). */
    partial: boolean
  }
  evm: {
    discoveredIndices: number[]
    /** False in a hidden session — indices are session-scoped, not persisted. */
    persisted: boolean
  }
  anyUnverified: boolean
  anyShallow: boolean
  error?: string
}

/** Current portfolio state passed from the Dashboard so the coverage phase
 *  classifies without re-querying an already-degraded Pioneer. Faults are keyed
 *  by chainId (NOT symbol — symbols collide across chains). */
export interface AuditPortfolioSnapshot {
  chains: Array<{ chainId: string; balanceUsd: number }>
  /** Chain IDs the latest fetch served degraded (fresh fetch failed). */
  degradedChainIds: string[]
  /** Chain IDs served from stale cache (>5min old). */
  staleChainIds: string[]
  /** Degraded/stale faults the backend couldn't resolve to a chainId — counted
   *  so an unmappable fault still forbids a false "all clear". */
  unresolvedFaultCount: number
}

/** An ERC-20 (or other) token found on a derived address during an EVM account
 *  scan. Native ETH and tokens share the same address, so tracking the account
 *  index covers both. */
export interface AuditToken {
  symbol: string
  name: string
  balance: string         // human-readable token balance
  balanceUsd: number
  caip: string            // CAIP-19 (identity + icon lookup)
}

/** One derived address checked during the per-chain walkthrough (a scanned
 *  account/index level, or a custom path). Native balance is human-readable. */
export interface AuditDerivedAddress {
  level?: number          // account/index level (omitted for custom paths)
  pathStr: string         // BIP32 path, e.g. m/44'/60'/0'/0/3
  address: string
  native: string          // human-readable native balance
  symbol: string
  hasBalance: boolean     // native > 0 OR any token has value (EVM)
  explorerUrl: string | null
  /** Tokens (ERC-20 etc.) found at this address — EVM level scans only. */
  tokens?: AuditToken[]
  /** A combined UTXO account has no single address. Each script carries
   * its own path and a subtotal only when the entire account is verified. */
  xpubs?: Array<{ scriptType: string; xpub: string; pathStr: string; balance?: string }>
  /** True when the balance lookup THREW — the address was derived but its balance
   *  is unknown. Must never be shown as a confident "0" (honesty rule). */
  balanceError?: boolean
  /** Exact derivation of `address` (UTXO address-level scans) — what the audit
   *  sweep (auditSweepPath) needs to spend from this exact find. */
  addressNList?: number[]
  scriptType?: string
  /** Set to false by the known-paths grid for standard-scheme rows so the
   *  walkthrough's find rows don't offer sweeping the standard receive branch
   *  (it's the sweep DESTINATION). Absent (custom finds) = sweepable. */
  sweepable?: boolean
}

/** Raw-path debug inspector result (auditInspectPath). Read-only device-derived
 *  values for a power user verifying what an address derives to. */
export interface AuditInspectResult {
  pathStr: string
  address: string
  symbol: string
  pubkey: string | null   // base64 raw public key (when the device returns one)
  xpub: string | null     // account xpub (when the path is account-level)
  native: string
  hasBalance: boolean
  balanceError?: boolean
  explorerUrl: string | null
}

// ── Swap types ─────────────────────────────────────────────────────────

/** An asset available for swapping (via THORChain, ChainFlip, Pioneer aggregation, etc.) */
export interface SwapAsset {
  asset: string            // THORChain asset name (e.g. "BTC.BTC", "ETH.USDT-0xDAC...")
  chainId: string          // our chain id (e.g. "bitcoin", "ethereum")
  symbol: string           // display symbol ("BTC", "USDT")
  name: string             // display name ("Bitcoin", "Tether USD")
  chainFamily: string      // chain family (utxo, evm, cosmos, xrp, solana, tron, ton, etc.)
  decimals: number
  caip?: string            // CAIP-19 if known
  icon?: string            // icon URL
  contractAddress?: string // for ERC-20 tokens
}

/** A Solana deposit step from Relay's /quote body, as Relay ships it. */
export interface RelaySolanaDeposit {
  instructions: Array<{ programId: string; keys: Array<{ pubkey: string; isSigner?: boolean; isWritable?: boolean }>; data: string }>
  addressLookupTableAddresses: string[]
}

/** Pre-built EVM transaction from relay/bridge integrations (no memo needed) */
export interface RelayTxParams {
  to: string
  data: string
  value: string              // wei as decimal string
  gasLimit?: string
  maxFeePerGas?: string
  maxPriorityFeePerGas?: string
  chainId: number
  /** True for deposit-channel protocols (Chainflip, NEAR Intents EVM side) where
   *  `data` is intentionally empty — the swap destination was registered off-chain
   *  when the quote/channel was created. Skips the empty-calldata cross-chain guard. */
  isDepositChannel?: boolean
  /** Base64-encoded Solana wire transaction (Relay SOL→EVM bridge).
   *  When present, swap.ts uses rawTx path instead of EVM calldata path. */
  serializedTx?: string
  /** Optional transaction-bound Solana ClearSign attestation supplied by the
   *  quote provider. The device verifies the signature and exact message hash
   *  before displaying cross-chain swap semantics. */
  solanaSwapMetadata?: {
    payload: string             // base64 canonical KKSOLSW1 descriptor
    signature: string           // base64 compact secp256k1 signature (64 bytes)
    signerKeyId: number         // trusted ClearSign key slot (0..3)
  }
  /** Reusable signed ERC-7730 v2 definitions supplied by the quote/catalog service. */
  erc7730?: Erc7730Catalog
}

/** What a KeepKey ClearSign ERC-7730 definition makes the KeepKey show for one
 *  call (bun/erc7730-describe). `protocol` is Desktop's own name for the
 *  contract, not part of the signed definition. */
/** An approve()/increaseAllowance() inside an embedded call, for the risk verdict. */
export interface InnerApproval {
  chainId: number
  token: string
  data: string
  value: string
  /** Whose allowance it is: the account making that call. */
  from: string
  /** 0: a call of the signed transaction or message itself; more: nested below one. */
  depth: number
  recognizedSpender?: string
  deviceClearSigns?: boolean
}

export interface Erc7730Description {
  /** The certificate alias: this computer checked the envelope's signature up
   *  to KeepKey's production root (no description otherwise). */
  signedBy: string
  intent: string
  /** The interpolated intent ("Stake 0.01 ETH"), when the definition has one. */
  summary?: string
  /** Values as the device shows them, one device line per "\n"; `note` is
   *  this computer's own reading of a token the device does not know.
   *  `depth`: 1 or 2 inside an embedded call (7.17), whose "Inner action"
   *  field gives its intent. */
  fields: Array<{ label: string; value: string; note?: string; depth?: number }>
  protocol?: { name: string; url: string; about?: string }
  explorerUrl?: string
}

/** One call a SafeTx makes, previewed the way a call from an account is
 *  (bun/evm-signing-preview attachSafeCallPreviews). Approval card only. */
export interface SafeCallPreview {
  calldataDecoded?: CalldataDecodedInfo
  recognizedSpender?: string
  recognizedRecipient?: string
  erc7730Description?: Erc7730Description
}

/** Signed ERC-7730 v2 definitions in the shape hdwallet's transport sends. */
export interface Erc7730Catalog {
  primaryDefinitionId: string
  definitions: Array<{
    definitionId: string
    envelope: string
    kind: 1 | 2 | 3 | 4
    chainId: number
    contractAddress?: string
    selectorOrTypeHash?: string
  }>
}

/** An individual quoted cost. Amounts are human-readable in this item's asset;
 * base units and decimals remain available for inspection. A rate-only item
 * has no amount rather than a fabricated zero or destination denomination. */
export interface SwapQuoteFeeItem {
  kind: 'affiliate' | 'network' | 'protocol' | 'provider'
  label?: string
  assetCaip?: string
  symbol?: string
  decimals?: number
  amount?: string
  amountBaseUnits?: string
  bps?: number
  recipient?: string
  estimated?: boolean
}

/** Quote response from Pioneer (aggregated across DEXes) */
export interface SwapQuote {
  oneClickReview?: import('./near-oneclick').OneClickReview
  nearOrderReview?: import('./near-swap-order').NearSwapOrderReview
  /** Plain transfers only. EVM deposits are identified from the built transaction. */
  nearDepositIdentity?: import('./near-deposit').NearDepositIdentity
  /** Vault-issued, single-execution identity; never a provider's quote ID. */
  quoteId?: string
  quoteCreatedAt?: number
  quoteExpiresAt?: number
  risk?: import('./swap-risk').SwapRisk
  expectedOutput: string     // human-readable amount out
  minimumOutput: string      // after slippage
  minimumOutputSource?: 'memo' | 'quote' | 'estimate'
  requestedSlippageBps?: number
  inboundAddress: string     // vault address to send to
  router?: string            // EVM router contract (for depositWithExpiry)
  memo: string               // THORChain routing memo (empty for memoless integrations)
  expiry?: number            // unix timestamp — deadline for depositWithExpiry
  fees: {
    affiliate: string        // affiliate fee (human-readable)
    outbound: string         // outbound gas fee
    totalBps: number         // total fee in basis points
    /** Only set when the provider actually reported a rate. */
    reportedTotalBps?: number
    /** Costs retain their own currency and units; never add unlike assets. */
    items?: SwapQuoteFeeItem[]
  }
  estimatedTime: number      // seconds
  warning?: string           // streaming swap note, dust threshold, etc.
  slippageBps: number        // warning value; falls back to user tolerance if unreported
  /** Provider-reported slippage only; absent when the provider did not supply it. */
  quotedSlippageBps?: number
  integration?: string       // DEX source: "thorchain", "shapeshift", "chainflip", "relay", etc.
  /** Underlying protocol when `integration` is an aggregator. ShapeShift's swapper
   *  routes through Relay / THORChain / 0x / Uniswap / Curve / etc.; this names
   *  which one will actually execute so the user sees it before signing.
   *  Undefined for non-aggregator integrations (use `integration` directly). */
  swapper?: string
  relayTx?: RelayTxParams    // pre-built tx for relay/bridge integrations (skips memo+router flow)
  /** Inferred from the source transaction, not a provider's review claim. */
  executionMode?: 'relay-solver-deposit'
  /** Relay routes: Relay's quote names this payout address for the order. */
  relayOrder?: {
    requestId?: string
    recipient?: string
    /** Relay's own source transaction. Its deposit id can differ from the
     * status API requestId; bind the complete transaction instead. */
    deposit?: Pick<RelayTxParams, 'to' | 'data' | 'value' | 'chainId'> | null
    /** Relay's own Solana deposit: the instructions the signed transaction
     * must compile, and the lookup tables it may load accounts from. */
    solanaDeposit?: RelaySolanaDeposit | null
  }
  /** Relay routes: the order's payout address, checked equal to the entered recipient. */
  relayOrderRecipient?: string
  minAmountIn?: string       // minimum sell amount for this route (human-readable, in sell asset units)
  /** Actual send amount after MAX fee/reserve deduction (UTXO or XRP).
   *  When set, the tracker must record this instead of the original params.amount. */
  netFromAmount?: string
  /** NEAR Intents 1Click deposit address — the address funds are actually sent to.
   *  Distinct from inboundAddress (which may be the token contract for ERC-20 routes).
   *  Used by the swap monitor to poll 1click.chaindefuser.com/v0/status. */
  nearIntentsDepositAddress?: string
  /** For NEAR Intents UTXO/Solana swaps: the refund address Pioneer registered with
   *  1Click (= the sender's source-chain address). Verified pre-sign by swap.ts to
   *  ensure a failed swap refunds to the user's own wallet. */
  nearIntentsRefundTo?: string
  /** 1Click asset identifiers and exact quote terms retained for settlement. */
  nearIntentsTracking?: NearIntentsTrackingData
  /** Optional aggregator quote identifier used by legacy tracking. */
  providerQuoteId?: string
}

/** Parameters for getSwapQuote RPC.
 *
 *  CAIP is the only identifier the swap stack accepts. Pioneer's Quote
 *  endpoint takes CAIP directly and dispatches to the right swapper
 *  (THORChain / Mayachain / ShapeShift / Relay / 0x). Symbols and
 *  THORChain-style asset names are display concerns — derived from CAIP
 *  by the tracker, not passed as parameters. */
export interface SwapQuoteParams {
  /** Local BTC/LTC receive selection. Omitted for custom addresses. */
  receiveAccount?: SwapReceiveAccount
  /** Explicitly request a signed 1Click order for the connected device. */
  preferNearOneClick?: boolean
  fromEvmAddressIndex?: number
  /** THORChain, XRP, Solana…: the account that pays (chain-accounts.ts); fromAddress is its address. */
  fromPath?: number[]
  fromCaip: string         // CAIP-19 of the sell asset
  toCaip: string           // CAIP-19 of the buy asset
  amount: string           // human-readable amount
  fromAddress: string      // sender address
  toAddress: string        // destination address
  slippageBps?: number     // slippage tolerance (default 300 = 3%)
  isMax?: boolean          // true when sending full balance (UTXO fee must be deducted before quoting)
  feeLevel?: number        // 1=slow, 3=avg, 5=fast — passed to UTXO fee estimator
}

/** Parameters for executeSwap RPC. CAIP-only identification — the tracker
 *  resolves symbol/name/asset-string for display from the CAIP via
 *  pioneer-discovery. Caller never specifies a token via symbol. */
export interface ExecuteSwapParams {
  /** Supplied by the quote lease when checking a plain 1Click deposit. */
  minimumOutput?: string
  /** Taken from the quote lease and checked on the connected wallet. */
  receiveAccount?: SwapReceiveAccount
  /** Set by the claimed quote in Bun. Ignore any caller-supplied value. */
  oneClickReview?: import('./near-oneclick').OneClickReview
  nearOrderReview?: import('./near-swap-order').NearSwapOrderReview
  quoteId?: string
  riskAcknowledged?: boolean
  /** Required when the effective slippage exceeds CONFIRM_SLIPPAGE_BPS. */
  slippageAcknowledged?: boolean
  fromChainId: string             // our chain id (resolves to ChainDef for signing)
  toChainId: string               // our chain id
  fromCaip: string                // CAIP-19 — primary identifier
  toCaip: string                  // CAIP-19 — primary identifier
  amount: string                  // human-readable amount
  memo: string                    // THORChain routing memo (empty for memoless integrations)
  inboundAddress: string          // vault address
  router?: string                 // EVM router (for token approvals)
  expiry?: number                 // unix timestamp for depositWithExpiry
  expectedOutput: string          // for display
  isMax?: boolean
  feeLevel?: number
  fromAddressOverride?: string    // pre-resolved sender address (skips defaultPath derivation)
  toAddressOverride?: string      // pre-resolved destination address (skips defaultPath derivation)
  fromEvmAddressIndex?: number    // EVM address derivation index (0 = default m/44'/60'/0'/0/0)
  fromPath?: number[]             // THORChain, XRP, Solana…: the account that pays (chain-accounts.ts); its address must be fromAddressOverride
  integration?: string            // DEX source (relay quotes skip memo+router flow)
  swapper?: string                // underlying protocol when integration is an aggregator
  relayTx?: RelayTxParams         // pre-built tx for relay/bridge integrations
  tokenDecimals?: number          // source-token decimals from the picker asset — needed for
                                  // token sources Pioneer's available-assets doesn't list (e.g.
                                  // SPL USDT); Pioneer's canonical value still wins when present
  /** Explicit consent for this one Solana transaction to use the opaque signing
   *  fallback. It does not change the device's AdvancedMode policy, which is
   *  session state on 7.15+ (disarmed on lock or unplug). */
  allowSolanaBlindSigning?: boolean
  /** Opaque Solana swaps use the wallet's durable nonce by default ('auto').
   *  'off' is the user's "use normal mode instead": the provider tx is kept. */
  solanaNonceMode?: 'auto' | 'off'
  /** The ClearSign provider the swap preview card named (null: it named
   *  none). A description is attached only from that provider, key and slot.
   *  Absent for callers with no card. */
  runtimeProvider?: RuntimeProviderNamed | null
}

/** A third-party ClearSign provider as an approval card named it. */
export interface RuntimeProviderNamed {
  alias: string
  /** 16-hex uppercase, as the device shows it. */
  fingerprint: string
  publicKeyHex: string
  keyId: number
}

export type SwapProviderStatus = 'ok' | 'degraded' | 'offline' | 'unknown' | 'gated' | 'disabled'

export interface SwapIntegrationHealth {
  key: string               // 'thorchain' | 'mayachain' | 'shapeshift' | 'relay' | 'chainflip'
  label: string
  status: SwapProviderStatus
  haltedPools?: string[]    // CAIP-19s of suspended/staged pools
  detail?: string           // one-line reason, e.g. "2 pools halted or suspended"
  /** Demand-tested route availability, rather than protocol-wide uptime. */
  checkScope?: 'quote'
  checkedAt?: number
}

export interface SwapHealth {
  fetchedAt: number
  integrations: SwapIntegrationHealth[]
  /** Status-feed failure does not establish an outage at every swap provider. */
  error?: string
}

/** Result of executeSwap RPC */
export interface SwapResult {
  txid: string
  fromCaip: string
  toCaip: string
  fromAmount: string
  expectedOutput: string
  approvalTxid?: string
  /** Sell amount as an integer base-units string (e.g. "61280000" for 61.28 USDC).
   *  Populated when the build step knows the token decimals (relay ERC-20 path). */
  fromAmountBaseUnits?: string
  fromAddress?: string
  toAddress?: string
  /** Solana swaps only: whether the durable nonce was used. */
  solanaNonce?: SolanaNonceInfo
}

/** Result of the one-time Solana durable-nonce account setup. */
export interface SolanaNonceSetupResult {
  address: string
  /** Absent when the account already existed and no transaction was needed. */
  txid?: string
  rentLamports?: string
}

/** Exact execution context retained for receipt matching and retry/resume. */
export interface SwapTrackingContext {
  fromAddress: string
  toAddress: string
  fromAmountBaseUnits?: string
  relaySolverDeposit?: boolean
  nearIntents?: NearIntentsTrackingData
}

export interface NearIntentsTrackingData {
  depositAddress?: string
  refundTo?: string
  recipient?: string
  originAsset?: string
  destinationAsset?: string
  sourceDecimals?: number
  destinationDecimals?: number
  minimumAmountOut?: string
}

// ── Swap tracking types ───────────────────────────────────────────────

export type SwapTrackingStatus = 'signing' | 'pending' | 'confirming' | 'output_detected' | 'output_confirming' | 'output_confirmed' | 'completed' | 'failed' | 'refunded'

export interface PendingSwap {
  trackingContext?: SwapTrackingContext
  providerQuoteId?: string
  deviceId?: string      // active hardware device id when the swap was submitted
  walletId?: string      // device+seed scope when the swap was submitted
  txid: string
  fromAsset: string       // THORChain asset id (e.g. "BASE.ETH")
  toAsset: string         // THORChain asset id (e.g. "ETH.ETH")
  fromSymbol: string
  toSymbol: string
  fromChainId: string     // our chain id
  toChainId: string
  fromCaip?: string       // CAIP-19 — preserved so the resumed dialog can render the asset logo
  toCaip?: string
  fromAmount: string      // human-readable
  expectedOutput: string  // quote-time estimate; never replace with received output
  minimumOutput?: string  // quote-time floor; a payout at or above it is the whole swap
  payouts?: Array<{ txid: string; amount: string; asset: string; address?: string }>
  receivedOutput?: string // actual received amount (filled by Pioneer poll once outbound confirms)
  memo: string
  inboundAddress: string
  router?: string
  integration: string     // "thorchain", "shapeshift", etc.
  swapper?: string        // underlying protocol when integration is an aggregator (e.g. "Relay", "Thorchain", "0x")
  status: SwapTrackingStatus
  confirmations: number
  outboundConfirmations?: number
  outboundRequiredConfirmations?: number
  outboundTxid?: string
  /** Provider returned a placeholder outbound id with terminal status. The UI
   *  keeps polling for a bounded window until the real hash/amount arrives. */
  trackingMetadataPending?: boolean
  createdAt: number       // unix ms
  updatedAt: number       // unix ms
  statusCheck?: { checkedAt: number; error?: 'unavailable' | 'not_found' }
  completedAt?: number    // unix ms — when terminal status reached
  estimatedTime: number   // seconds
  error?: string
  slippageBps?: number    // slippage tolerance used at quote time (preserved across resumes)
  /** Relay's bytes32 request id (lowercase, 0x-prefixed). Extracted from the
   *  inbound deposit calldata at trackSwap time, or backfilled lazily by
   *  refreshSwap via api.relay.link. Drives the "Relay Track" external link
   *  on relay/shapeshift integrations. */
  relayRequestId?: string
  /** Vault chain id of the actual outbound (refunds outbound on the source chain,
   *  not the destination). Populated by the Maya/Thor classifier — used to route
   *  the explorer link to the correct chain. Falls back to toChainId when absent. */
  outboundChainId?: string
  /** Reason text from a Maya/Thor refund, when status='refunded'. */
  refundReason?: string
  /** First NEAR transaction hash returned by 1Click /v0/status for NEAR Intents swaps.
   *  Drives the "View on NEAR" tracker button (nearblocks.io). */
  nearTxHash?: string
  /** NEAR Intents 1Click deposit address (from quote.meta.depositAddress).
   *  Used by registerWithPioneer as nearIntentsData.depositAddress. */
  nearIntentsDepositAddress?: string
  /** Sell amount as an integer base-units string. Populated for relay ERC-20 swaps. */
  fromAmountBaseUnits?: string
  /** Set true when classifySwapOutcome (Midgard) has populated this record.
   *  Once set, Pioneer's mapPioneerStatus is no longer authoritative — Pioneer
   *  cannot distinguish "swap completed" from "refund completed", and would
   *  otherwise ping-pong status with Midgard on every refresh. */
  midgardClassified?: boolean
  // ── Inbound (input tx) on-chain location + timing ──
  // Sourced from Pioneer's swap record `blockchainTxData` + `confirmedAt`.
  // All optional and best-effort: blockchainTxData is null on many swaps, and
  // even when present blockHash/effectiveGasPrice are often null (two server
  // writers $set the object — only the cache-worker monitor fills the hash).
  // Render conditionally; never block UI on any of these. See HANDOFF-VAULT-SWAP-INPUT-BLOCK.
  /** Block height / slot the INPUT tx was mined in. */
  inboundBlockNumber?: number
  /** Hash of that block (best-effort — frequently absent). */
  inboundBlockHash?: string
  /** EVM only — gas consumed by the input tx. NOT set for UTXO/Cosmos/Solana
   *  (Pioneer reports vbytes/size there, which is not gas). */
  inboundGasUsed?: string
  /** EVM only — effective gas price of the input tx (wei). */
  inboundEffectiveGasPrice?: string
  /** Unix ms — when the input tx confirmed on-chain (Pioneer `confirmedAt`).
   *  More reliable than inboundBlockNumber; present on all confirmed swaps. */
  inboundConfirmedAt?: number
  /** Structured recovery guidance from Pioneer `error.actionable` (failed swaps). */
  errorActionable?: string
  /** Minutes elapsed before a confirmation-timeout failure (Pioneer
   *  `error.context.elapsedMinutes`). */
  errorElapsedMinutes?: number
}

export interface SwapStatusUpdate {
  txid: string
  payouts?: PendingSwap['payouts']
  receivedOutput?: string
  status: SwapTrackingStatus
  confirmations?: number
  outboundConfirmations?: number
  outboundRequiredConfirmations?: number
  outboundTxid?: string
  error?: string
  /** Underlying protocol detected by the tracker (e.g. "thorchain", "mayachain",
   *  "Relay"). Pioneer surfaces this in `details.protocol.protocol` even when
   *  the original quote response didn't include it — most reliable post-broadcast. */
  swapper?: string
  /** Relay request id (bytes32 hex). Set when the lazy backfill in refreshSwap
   *  resolves it via api.relay.link, so the UI can render the tracker link
   *  without a full re-fetch. */
  relayRequestId?: string
  /** Vault chain id of the actual outbound. Refunds outbound on the source
   *  chain, completions on the destination chain — Midgard's action.out asset
   *  is the only authority. UI uses this to pick the explorer URL. */
  outboundChainId?: string
  /** Refund reason surfaced from the source chain (Midgard) when status='refunded'. */
  refundReason?: string
  /** First NEAR transaction hash returned by 1Click /v0/status polling for NEAR Intents swaps. */
  nearTxHash?: string
  // ── Inbound on-chain location + timing (see PendingSwap for semantics) ──
  inboundBlockNumber?: number
  inboundBlockHash?: string
  inboundGasUsed?: string
  inboundEffectiveGasPrice?: string
  inboundConfirmedAt?: number
  errorActionable?: string
  errorElapsedMinutes?: number
}

/** Persisted swap history record (SQLite) — tracks the full lifecycle */
export interface SwapHistoryRecord {
  trackingContext?: SwapTrackingContext
  providerQuoteId?: string
  id: string                     // unique row id (UUID)
  deviceId?: string              // active hardware device id when the swap was submitted
  walletId?: string              // device+seed scope when the swap was submitted
  txid: string                   // inbound transaction hash
  fromAsset: string              // THORChain asset id
  toAsset: string
  fromSymbol: string
  toSymbol: string
  fromChainId: string
  toChainId: string
  fromCaip?: string              // CAIP-19 (preserved for icon resolution on resume)
  toCaip?: string
  fromAmount: string             // human-readable amount sent
  quotedOutput: string           // expected output at quote time
  minimumOutput: string          // minimum after slippage at quote time
  receivedOutput?: string        // actual received (filled on completion)
  slippageBps: number            // slippage tolerance used
  feeBps: number                 // total fee in basis points
  feeOutbound: string            // outbound gas fee quoted
  integration: string            // "thorchain", "shapeshift", "chainflip"
  swapper?: string               // underlying protocol when integration is an aggregator
  memo: string
  inboundAddress: string         // vault address
  router?: string
  status: SwapTrackingStatus
  outboundTxid?: string
  error?: string
  createdAt: number              // unix ms — when swap was initiated
  updatedAt: number              // unix ms — last status update
  completedAt?: number           // unix ms — when terminal status reached
  estimatedTimeSeconds: number   // estimated time at quote time
  actualTimeSeconds?: number     // actual duration (completedAt - createdAt)
  approvalTxid?: string          // ERC-20 approval tx (if applicable)
  /** Relay request id (bytes32 hex, lowercase). Persisted so the resume path
   *  can render the "Relay Track" external link without re-querying. */
  relayRequestId?: string
  /** Chain id of the actual outbound. For refunds this is the source chain
   *  (Maya returns the inbound asset on the inbound chain), so the explorer
   *  link must use this — not toChainId. Populated by the Maya midgard
   *  classifier in swap-tracker; falls back to toChainId when absent. */
  outboundChainId?: string
  /** Refund reason from Midgard when status='refunded'. */
  refundReason?: string
  /** First NEAR transaction hash from 1Click /v0/status polling. */
  nearTxHash?: string
  // ── Inbound on-chain location + timing (see PendingSwap for semantics) ──
  inboundBlockNumber?: number
  inboundBlockHash?: string
  inboundGasUsed?: string
  inboundEffectiveGasPrice?: string
  inboundConfirmedAt?: number
  errorActionable?: string
  errorElapsedMinutes?: number
  /** THOR/Maya settlement legs; the proof a completed swap paid out. */
  payouts?: PendingSwap['payouts']
}

/** Filter params for getSwapHistory RPC */
export interface SwapHistoryFilter {
  deviceId?: string
  walletId?: string
  status?: SwapTrackingStatus | 'all'
  fromDate?: number       // unix ms
  toDate?: number         // unix ms
  asset?: string          // filter by fromAsset or toAsset containing this
  limit?: number
  offset?: number
}

/** Stats summary for swap history */
export interface SwapHistoryStats {
  totalSwaps: number
  completed: number
  failed: number
  refunded: number
  pending: number
}

// ── Swap UI mirror (REST → UI control) ────────────────────────────────

export type SwapUiPhase = 'closed' | 'input' | 'quoting' | 'review' | 'approving' | 'signing' | 'broadcasting' | 'submitted'

/** Snapshot of the SwapDialog visible state. Published by the WebView on every
 *  meaningful state change so REST clients (and Bun internals) can observe what
 *  the user sees without scraping the DOM. */
export interface SwapUiState {
  phase: SwapUiPhase
  fromAsset: string | null      // THORChain asset id (e.g. 'BTC.BTC')
  toAsset: string | null
  amount: string                // crypto-denominated user input
  fiatAmount: string
  inputMode: 'crypto' | 'fiat'
  isMax: boolean
  slippageBps: number
  fromAddress: string
  toAddress: string
  useCustomAddress: boolean
  customToAddress: string
  quote: SwapQuote | null
  /** Unsigned tx(s) built ahead of confirm — populated when phase==='review'.
   *  `allowance` describes the current ERC-20 allowance state vs required —
   *  populated for ERC-20 source swaps so the UI can show "approval needed"
   *  vs "✓ already approved" without ambiguity. */
  previewBuild: {
    resetApproveTx?: any
    approveTx?: any
    unsignedTx: any
    allowance?: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string }
    balance?: { current: string; required: string; sufficient: boolean; tokenContract?: string }
    clearSignReports?: {
      approval?: import('./clearsign-report').ClearSignReport
      transaction?: import('./clearsign-report').ClearSignReport
    }
  } | null
  error: string | null
  txid: string | null
  trackingStatus?: SwapTrackingStatus | null
  confirmations?: number
  outboundConfirmations?: number
  outboundRequiredConfirmations?: number
  outboundTxid?: string | null
  relayRequestId?: string | null
  refundReason?: string | null
}

/** REST clients may prepare the swap and open its local review. */
export type SwapUiCommand =
  | { kind: 'open'; fromAsset?: string; toAsset?: string; fromAssetDefinition?: SwapAsset; toAssetDefinition?: SwapAsset; amount?: string; slippageBps?: number; useCustomAddress?: boolean; customToAddress?: string }
  | { kind: 'set'; fromAsset?: string; toAsset?: string; fromAssetDefinition?: SwapAsset; toAssetDefinition?: SwapAsset; amount?: string; slippageBps?: number; inputMode?: 'crypto' | 'fiat'; isMax?: boolean; useCustomAddress?: boolean; customToAddress?: string }
  | { kind: 'requote' }
  | { kind: 'advance' }   // input → review (UI navigation only)
  | { kind: 'close' }

// ── Recent Activity types ──────────────────────────────────────────────

/** 'contract': an on-chain call that moved no native value (a contract call,
 *  a token-only interaction or a 0-value transfer), seen by the history scan. */
export type ActivityType = 'send' | 'receive' | 'swap' | 'sign' | 'message' | 'approve' | 'shield' | 'unshield' | 'contract'
export type ActivitySource = 'app' | 'api' | 'scan'

export interface RecentActivity {
  id: string
  deviceId?: string
  walletId?: string
  txid?: string              // blockchain txid (may be absent for sign-only before broadcast)
  chain: string              // chain symbol (BTC, ETH, ATOM, etc.)
  chainId?: string           // internal chain id (bitcoin, ethereum, etc.) — for explorer links
  type: ActivityType
  source: ActivitySource
  to?: string
  from?: string             // counterparty/sender (from Pioneer history; esp. for received txs)
  amount?: string
  asset?: string             // token symbol if different from chain native
  /** KEEPKEY-305: the asset a scanned row moved, when it is a token (CAIP-19); `amount` is then in `assetDecimals`. */
  assetCaip?: string
  assetDecimals?: number
  /** The provider's tx kind (e.g. "token_transfer"): a token row with no token info is never shown as the chain coin. */
  /** ERC-20 movements accompanying this transaction. Amounts are token base units. */
  tokenTransfers?: Array<{ amount: string; assetCaip: string; asset?: string; assetDecimals?: number; direction: 'send' | 'receive' }>
  txKind?: string
  appName?: string           // for API-originating activities
  /** not_sent: a signed tx Desktop never saw broadcast within a day (it can be discarded). */
  status: 'signed' | 'not_sent' | 'broadcast' | 'completed' | 'refunded' | 'failed'
  swapStatus?: SwapTrackingStatus  // detailed swap lifecycle status (only for type === 'swap')
  // ── Swap-only output side (only set when type === 'swap') ──
  outAmount?: string         // received_output if completed, else quoted_output
  outAsset?: string          // toSymbol
  outChainId?: string        // toChainId — for the output asset's chain badge / explorer
  fromCaip?: string          // CAIP-19 for input asset (icon resolution)
  toCaip?: string            // CAIP-19 for output asset (icon resolution)
  createdAt: number
  // ── On-chain confirmation data (populated by scan, updated on rescan) ──
  confirmations?: number     // current confirmation count (0 = unconfirmed/mempool)
  blockHeight?: number       // block the tx was mined in (0 = unconfirmed)
  fee?: string               // tx fee (human-readable)
  /** Fresh provider history explicitly identifies a plain native receipt. */
  nativeReceiveVerified?: boolean
}

// RPC types — derived from the single source of truth in rpc-schema.ts
// Import VaultRPCSchema from './rpc-schema' if you need the full Electrobun schema.
// These aliases are for convenience in frontend code that doesn't need Electrobun types.

// ── Windows USB diagnostic (troubleshooter) ──────────────────────────
// Read-only signals collected by src/bun/windows-usb-probe.ts to tell a user
// why a connected KeepKey isn't detected on Windows. Never includes wallet
// data, device serial, labels, xpubs, or addresses.
export type UsbDiagnosticCause = "A" | "B" | "C" | "detected" | "not-present" | "unknown" | "non-windows"

export type UsbDiscoveryResult = "unavailable" | "list-error" | "no-match" | "listed-only" | "access-denied" | "pair-failed" | "paired"

export interface UsbDiagnosticReport {
  timestamp: number
  appVersion: string
  platform: string
  osVersion: string
  /** Enumeration only. Null means the query failed. */
  libusbDetected: boolean | null
  windows?: {
    firstLibusbSample: boolean | null
    pnpPresent: boolean | null
    walletInterfaces: number | null
    legacyPresent: boolean | null
    usbProblemCount: number | null
    lastDiscovery: UsbDiscoveryResult
    status: string | null
    boundService: string | null
    osvc: string | null
    probeError: string | null
  }
  likelyCause: UsbDiagnosticCause
  headline: string
  guidance: string
  /** Copy-ready plain-text report for pasting into a support request. */
  text: string
}

/**
 * RNG health-test results. These are HEALTH tests, not an entropy measurement:
 * a strong PRNG seeded with a tiny hidden state passes all of them. See
 * src/bun/rng-audit.ts for what each check can and cannot prove.
 */
export interface RngAuditStats {
  bytes: number
  /** Shannon entropy of the byte distribution, bits/byte (8.0 is ideal). */
  shannonBitsPerByte: number
  /** Fraction of bits set; 0.5 is ideal. */
  onesFraction: number
  /** Chi-square over the 256 byte values (255 degrees of freedom). */
  chiSquare: number
  /** Longest run of identical bits seen. */
  longestBitRun: number
  /** Distinct byte values observed (256 for any healthy sample of size). */
  distinctBytes: number
  /** Repeated 8-byte blocks — any hit is a hard failure (stuck/replayed RNG). */
  repeatedBlocks8: number
  /** Observed vs expected 4-byte collisions: the positive control. */
  collisions4: number
  expectedCollisions4: number
  /** False when the sample is too small for the control to mean anything. */
  collisionControlUsable: boolean
}

/**
 * A check reports THREE states, never two. Several checks need a minimum
 * sample before they mean anything, and reporting a skipped check as a pass
 * is the single most misleading thing this feature could do -- it puts a
 * green tick on evidence that was never gathered.
 */
export type RngCheckStatus = 'pass' | 'fail' | 'not-run'

export interface RngCheck {
  id: string
  /** Short label for the ceremony list, e.g. "Repeated blocks". */
  label: string
  status: RngCheckStatus
  /** Human-readable outcome, or why it could not run. */
  detail: string
}

export interface RngAuditReport {
  stats: RngAuditStats
  /** Every check, in the order it is presented. */
  checks: RngCheck[]
  /** Every check that failed; empty when healthy. */
  failures: string[]
  /** SHA-256 of the collected sample, so a report can be tied to its bytes. */
  sampleSha256: string
  /** 'healthy' means nothing FAILED -- not that everything ran. */
  verdict: 'healthy' | 'failed'
  /** Bytes actually requested per device call, discovered at runtime. */
  chunkBytes?: number
}

/** Firmware FIDO2 authenticator, read over CTAPHID (see src/bun/passkeys.ts). */
export interface PasskeyStatus {
  available: true
  deviceVersion: string
  ctapVersions: string[]
  aaguid: string
  discoverable: boolean
  /** Firmware can list and delete individual passkeys (CTAP credential management). */
  credMgmt: boolean
  pinSet: boolean
  pinRetries?: number
}
export interface PasskeySlotView {
  rpHash: string; userName: string; credentialId: string
  /** Resolved by Desktop: the device keeps only the site name's hash. */
  label: string; labelSource: 'you' | 'known' | 'unknown'
}
export interface PasskeyInventoryView { used: number; remaining: number; slots: PasskeySlotView[] }
export interface PasskeyResetResult { reset: boolean; /** The KeepKey must be unplugged and replugged first (CTAP reset window). */ replug?: boolean }
