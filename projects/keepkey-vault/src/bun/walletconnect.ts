/**
 * WalletConnect v2 — native wallet-side integration.
 *
 * Runs Web3Wallet in the Bun backend. Session proposals are auto-approved
 * (user explicitly paired via URI). Signing requests route through the
 * existing SigningApproval dialog (same flow as REST API signing).
 */
import { Core } from '@walletconnect/core'
import { Web3Wallet, type Web3WalletTypes } from '@walletconnect/web3wallet'
import { buildApprovedNamespaces, getSdkError } from '@walletconnect/utils'
import { formatJsonRpcResult, formatJsonRpcError } from '@walletconnect/jsonrpc-utils'
import type { SessionTypes, SignClientTypes } from '@walletconnect/types'
import bs58 from 'bs58'
import type { ClearSignObservationDraft, ClearSignObservationOutcome, ClearSignProtectionLevel, Erc7730Catalog, SigningRequestInfo, WcSessionInfo } from '../shared/types'
import { evmAddressPath } from './evm-addresses'
import { verifyEvmSigner } from './evm-rpc'
import { assertEvmFeeCapCoversBaseFee } from '../shared/evmFeePreview'
import { applyEvmTxPreview, attachErc7730Definition, attachErc7730TypedDefinition, applyTypedDataSigningGate, evmPriorityFee, recognizedTypedDataSpender } from './evm-signing-preview'
import { signWithErc7730Fallback } from './erc7730-resolver'
import { buildTypedDataReport, evmSigningVerdict, withoutCertifiedDescription, withoutErc7730Description, withoutErc7730TypedDescription } from './evm-presign-report'
import { addSeaportCreatorFee } from './seaport-creator-fee'
import { addTokenDecimals } from './contract-facts'
import { addSeaportItemContracts } from './seaport-item-contracts'
import { buildSolanaMessageDecodedInfo } from './solana-message-preview'
import { ethMessagePreview } from './eth-message-preview'
import { validateSolanaV1SigningRequest } from './solana-signing'
import { buildSolanaDecodedInfo } from './solana-clearsign'
import { createRpcAltFetcher, DEFAULT_SOLANA_RPC_ENDPOINT } from './solana-alt'
import { applySolanaSigningGates, solanaSigningVerdict } from './solana-consent'
import { simulateEvmEffects } from './evm-effects'
import { simulateSolanaEffects } from './solana-effects'
import { buildClearSignReport, solanaDecodedReportFindings } from '../shared/clearsign-report'
import { uniswapReportFindingsWithState } from './uniswap-report'
import { classifyEffectExposure, observeEvmCall, observeEvmTypedData, observeMalformedSolanaTransaction, observeSigningInfo, observeSolanaTransaction } from './clearsign-observation'
import { measureLiveDeployment, resolveEvmSchema, type SignedEvmSchema } from './evm-schema-registry'
import { findContractRating } from './clearsign-review'
import { nameRuntimeProvider, resolveProviderTxMetadata } from './clearsign-providers'
import { trustRuntimeSigner, type RuntimeEvmSigner } from './evm-runtime-metadata'
import { supportsCertifiedClearSign } from './solana-certified-policy'
import { decodeEIP712 } from './eip712-decoder'
import { deviceErrorMessage } from '../shared/device-error'
import { DeviceOperationError, deviceOperationContext } from './device-operation'

function base64ToBase58(base64: string): string {
  return bs58.encode(Buffer.from(base64, 'base64'))
}

/** Throws if the dApp-supplied signer address doesn't match the account
 *  that the WC session was approved with. Without this, a malicious dApp
 *  could pair on account A and request a signature claiming account B —
 *  we'd display B in the approval but sign with A's key. */
function assertSignerMatches(requested: string | undefined, selected: string) {
  if (!requested) return // dApp omitted; trust the WC session account
  if (requested.toLowerCase() !== selected.toLowerCase()) {
    throw new Error(`Signer mismatch: dApp requested ${requested}, wallet account is ${selected}`)
  }
}

/** Throws if the tx's declared chainId doesn't match the WC session chain.
 *  Same risk: tx.chainId override would let a dApp paired on chain X push
 *  a sign request for chain Y, leaking the session's signing intent across
 *  chains. We accept either decimal or 0x-prefixed hex per EIP-1898. */
function assertChainIdMatches(txChainId: unknown, sessionChainId: number) {
  if (txChainId === undefined || txChainId === null || txChainId === '') return
  const raw = String(txChainId).trim()
  const parsed = raw.startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid tx.chainId: ${txChainId}`)
  }
  if (parsed !== sessionChainId) {
    throw new Error(`Chain mismatch: tx.chainId=${parsed} but WC session chain is ${sessionChainId}`)
  }
}

/** Attach the same clear-sign preview and signing gates used by the REST
 *  route. x402's v0 transaction has no lookup tables, so its full preview is
 *  available without an RPC read. Transactions that do use an ALT remain
 *  explicitly opaque in WalletConnect until the accounts can be independently
 *  resolved. */
async function attachSolanaTransactionPreview(
  signingInfo: SigningRequestInfo,
  transactionBase64: string,
  firmwareVersion: string | undefined,
  owner?: string,
  endpoint?: string,
): Promise<void> {
  try {
    // Same read-only account lookups as REST: lookup tables and token
    // accounts, so one transaction gets one verdict on both paths.
    signingInfo.solanaDecoded = await buildSolanaDecodedInfo(
      transactionBase64,
      createRpcAltFetcher(endpoint || DEFAULT_SOLANA_RPC_ENDPOINT),
      firmwareVersion,
    )
  } catch (e: any) {
    signingInfo.solanaDecodeError = `${e?.name || 'Error'}: ${e?.message || String(e)}`
  }

  applySolanaSigningGates(signingInfo, transactionBase64, firmwareVersion)
  if (owner && endpoint) {
    const simulation = await simulateSolanaEffects(transactionBase64, owner, endpoint)
    const decodedFindings = solanaDecodedReportFindings(signingInfo.solanaDecoded)
    signingInfo.clearSignReport = buildClearSignReport({
      ...solanaSigningVerdict(signingInfo, simulation, false, { source: 'none', authenticated: false }),
      simulation,
      hostFindings: decodedFindings.findings,
      hostLimitations: decodedFindings.limitations,
    })
  }
}

const WC_PROJECT_ID = process.env.WALLETCONNECT_PROJECT_ID || '14d36ca1bc76a70273d44d384e8475ae'
const WC_RELAY_URL = 'wss://relay.walletconnect.com'

// All EVM methods we can handle
const SUPPORTED_METHODS = [
  'eth_sendTransaction',
  'eth_signTransaction',
  'eth_sign',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
]

const SUPPORTED_EVENTS = ['chainChanged', 'accountsChanged']

// EVM chains we support — keyed by chainId for RPC lookup
const CHAIN_RPC: Record<number, string> = {
  1: 'https://eth.llamarpc.com',
  137: 'https://polygon-rpc.com',
  42161: 'https://arb1.arbitrum.io/rpc',
  10: 'https://mainnet.optimism.io',
  43114: 'https://api.avax.network/ext/bc/C/rpc',
  56: 'https://bsc-dataseed.binance.org',
  8453: 'https://mainnet.base.org',
  100: 'https://rpc.gnosischain.com',
}

const SUPPORTED_CHAIN_IDS = new Set(Object.keys(CHAIN_RPC).map(Number))
const SUPPORTED_EVM_CHAINS = Object.keys(CHAIN_RPC).map(id => `eip155:${id}`)

// Cosmos namespace: amino-format signing only for now. signDirect requires
// proto decoding (cosmjs/proto-signing) and is intentionally NOT advertised
// — advertising methods we can't fulfill produces sessions that fail at
// request time. Handler still throws defensively in case a dApp asks anyway.
const SUPPORTED_COSMOS_METHODS = ['cosmos_getAccounts', 'cosmos_signAmino']
const SUPPORTED_COSMOS_EVENTS: string[] = []
// Only cosmoshub-4 in v1 — Osmosis/THOR/Maya use cosmos namespace too but have
// different bech32 prefixes and (in THOR/Maya's case) different hdwallet
// signers, so they need per-chain wiring.
const SUPPORTED_COSMOS_CHAINS = ['cosmos:cosmoshub-4']

// Solana namespace. getAccounts/requestAccounts are common post-pair calls
// from dApps even though WC pairs already include the account list.
const SUPPORTED_SOLANA_METHODS = [
  'solana_getAccounts',
  'solana_requestAccounts',
  'solana_signMessage',
  'solana_signTransaction',
  'solana_signAndSendTransaction',
]
const SUPPORTED_SOLANA_EVENTS: string[] = []
// CAIP-2 mainnet genesis hash. Some dApps use other CAIPs; iterate as needed.
const SUPPORTED_SOLANA_CHAINS = ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']

/** Information shown to the user when a session pair is proposed. */
export interface WcPairApprovalInfo {
  id: string
  peerName: string
  peerUrl: string
  peerIcon: string
  chains: string[]
  methods: string[]
}

export interface WcWalletSession {
  wallet: unknown
  deviceId?: string
  seedAddress: string | null
  epoch: number
  hidden: boolean
}

export interface WcCallbacks {
  /** The live wallet behind a request/card. Null also retires disabled WC work. */
  getWalletSession?: () => WcWalletSession | null
  /** Serialize device calls after approval without queuing an invisible job. */
  runDeviceOperation?: <T>(action: () => Promise<T>) => Promise<T>
  /** Get the current EVM address (checksummed) and its derivation index. Null if not ready. */
  getEvmAddressInfo: () => { address: string; addressIndex: number } | null
  /** Lazy-derive the EVM address if not yet initialized. Called from the
   *  proposal handler only when the dApp actually wants eip155 — Solana- or
   *  Cosmos-only proposals never trigger EVM derivation. */
  ensureEvmAddressInfo: () => Promise<{ address: string; addressIndex: number } | null>
  /** Sign an EVM transaction via the KeepKey device. */
  ethSignTx: (params: any) => Promise<any>
  /** AdvancedMode policy on the connected device (gates ClearSign providers). */
  getAdvancedModeEnabled: () => boolean
  /** Ask the device to trust a ClearSign provider's key for this session. */
  loadClearsignSigner: (signer: RuntimeEvmSigner) => Promise<void>
  /** Sign a message via the KeepKey device. */
  ethSignMessage: (params: any) => Promise<any>
  /** Sign typed data (EIP-712) via the KeepKey device, with the ERC-7730
   *  definition the approval card was built on, if any. */
  ethSignTypedData: (params: any, erc7730?: Erc7730Catalog) => Promise<any>
  /** Get the cosmos account info for a given CAIP chain id. Null if not ready. */
  getCosmosAccountInfo: (caipChain: string) => Promise<{ address: string; pubkeyBase64: string; addressNList: number[] } | null>
  /** Sign an amino-format Cosmos StdSignDoc via the device. Returns base64 signature. */
  cosmosSignAmino: (params: { addressNList: number[]; signDoc: any }) => Promise<{ signatureBase64: string }>
  /** Get the solana account (bs58-encoded ed25519 pubkey = address) for a CAIP chain. Null if not ready. */
  getSolanaAccountInfo: (caipChain: string) => Promise<{ address: string; addressNList: number[] } | null>
  /** Sign a Solana message (raw bytes, base58 per WC spec). Returns 64-byte ed25519 signature. */
  solanaSignMessageRaw: (params: { addressNList: number[]; messageBase58: string }) => Promise<{ signatureBase64: string }>
  /** Connected device's firmware version, e.g. "7.15.0". Undefined if unknown. */
  getFirmwareVersion: () => string | undefined
  /** Connected device's Features.capabilities (7.15+). Undefined if unknown. */
  getDeviceCapabilities?: () => number[] | undefined
  /** Sign a Solana transaction (full base64 tx including empty sig slots). Returns assembled signed tx + signature. */
  solanaSignTransactionRaw: (params: { addressNList: number[]; signerAddress: string; transactionBase64: string }) => Promise<{ transactionBase64: string; signatureBase64: string; clearSignPromotionBundleHash?: string }>
  /** Broadcast a fully-signed serialized transaction via Pioneer. Returns the on-chain txid. */
  broadcastViaPioneer: (params: { networkId: string; serialized: string }) => Promise<string>
  /** Configured Solana endpoint used for pre-sign simulation. */
  getSolanaRpcEndpoint: () => string
  /** Explicit per-chain endpoint for EVM simulation; Pioneer fallback is returned when unset. */
  getEvmSimulationEndpoint: (chainId: number) => string
  /** Local privacy-safe ClearSign demand telemetry. Hidden wallets return undefined. */
  recordClearSignObservation: (draft: ClearSignObservationDraft) => string | undefined
  authenticateClearSignObservation: (id: string, source: 'runtime' | 'certified' | 'erc7730', authenticatedComponentCount?: number, codeIdentityBound?: boolean, promotionBundleHash?: string) => void
  finalizeClearSignObservation: (id: string, outcome: Exclude<ClearSignObservationOutcome, 'pending'>, errorClass?: string) => void
  /** The device refused the observation's description; the call signs without it, at the level given. */
  refuseClearSignObservationDefinition?: (id: string, protectionLevel?: ClearSignProtectionLevel) => void
  /** Keep what the card showed for this signed transaction (signed-tx-review). */
  recordSignedTx?: (chainId: number, serialized: string, shown: SigningRequestInfo, signedMsg: any) => void
  /** Add this computer's records of the called contract to the card (contract-facts). */
  addContractFacts?: (info: SigningRequestInfo) => Promise<void>
  /** Show signing approval to user — returns true if approved. */
  requestSigningApproval: (info: SigningRequestInfo) => Promise<boolean>
  /** Dismiss the signing overlay. */
  dismissSigning: (id: string) => void
  /** Replace the approved card on screen (same id) once the device signs
   *  something other than what it described: keeps the confirm-on-device phase. */
  updateSigning?: (info: SigningRequestInfo) => void
  /** Log to API audit log. */
  log: (msg: string) => void
  /** Notify frontend of session changes. */
  onSessionsChanged: (sessions: WcSessionInfo[]) => void
  /** Surface a pending pair proposal to the user. */
  onPairApprovalRequest: (info: WcPairApprovalInfo) => void
  /** Tell frontend the proposal is no longer pending (approved/rejected/timed out). */
  onPairApprovalDismiss: (id: string) => void
}

function sessionToInfo(session: SessionTypes.Struct): WcSessionInfo {
  return {
    topic: session.topic,
    peerName: session.peer.metadata.name,
    peerUrl: session.peer.metadata.url,
    peerIcon: session.peer.metadata.icons?.[0] ?? '',
    chains: Object.values(session.namespaces).flatMap(ns => ns.chains ?? []),
    expiry: session.expiry,
  }
}

// Web3Wallet 1.x and Core 2.x declare the same v2 interface through
// different versions of pino. Check the logger API at the package boundary.
type WalletConnectCore = InstanceType<typeof Core>
export function supportsWeb3Wallet(core: WalletConnectCore): core is WalletConnectCore & Web3WalletTypes.Options['core'] {
  const logger = core.logger
  return core.protocol === 'wc' && core.version === 2 && typeof core.start === 'function'
    && typeof logger?.child === 'function' && typeof logger.debug === 'function'
    && typeof logger.info === 'function' && typeof logger.warn === 'function'
    && typeof logger.error === 'function'
}

export class WalletConnectManager {
  private web3wallet: InstanceType<typeof Web3Wallet> | null = null
  private callbacks: WcCallbacks
  private initPromise: Promise<void> | null = null
  private pendingPairApprovals = new Map<string, { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>()
  private requestGeneration = 0
  private revokedTopics = new Set<string>()

  constructor(callbacks: WcCallbacks) {
    const deviceCall = <T extends (...args: any[]) => Promise<any>>(callback: T): T => ((...args: Parameters<T>) => {
      const request = deviceOperationContext.getStore()
      request?.assertCurrent()
      const run = () => {
        const operation = deviceOperationContext.getStore()
        const assertCurrent = () => { request?.assertCurrent(); operation?.assertCurrent() }
        assertCurrent()
        return deviceOperationContext.run({ assertCurrent }, async () => {
          const result = await callback(...args)
          assertCurrent()
          return result
        })
      }
      return callbacks.runDeviceOperation ? callbacks.runDeviceOperation(run) : run()
    }) as T
    this.callbacks = {
      ...callbacks,
      ensureEvmAddressInfo: deviceCall(callbacks.ensureEvmAddressInfo),
      getCosmosAccountInfo: deviceCall(callbacks.getCosmosAccountInfo),
      getSolanaAccountInfo: deviceCall(callbacks.getSolanaAccountInfo),
      loadClearsignSigner: deviceCall(callbacks.loadClearsignSigner),
      ethSignTx: deviceCall(callbacks.ethSignTx),
      ethSignMessage: deviceCall(callbacks.ethSignMessage),
      ethSignTypedData: deviceCall(callbacks.ethSignTypedData),
      cosmosSignAmino: deviceCall(callbacks.cosmosSignAmino),
      solanaSignMessageRaw: deviceCall(callbacks.solanaSignMessageRaw),
      solanaSignTransactionRaw: deviceCall(callbacks.solanaSignTransactionRaw),
    }
  }

  private async inWalletSession<T>(action: () => Promise<T>, assertSession?: () => void): Promise<T> {
    const generation = this.requestGeneration
    const session = this.callbacks.getWalletSession?.()
    const expected = session ? { ...session } : null
    if (this.callbacks.getWalletSession && !expected) {
      throw new DeviceOperationError(409, 'Connect and unlock KeepKey, wait for wallet verification, then retry WalletConnect.')
    }
    const parent = deviceOperationContext.getStore()
    const assertCurrent = () => {
      parent?.assertCurrent()
      assertSession?.()
      const current = this.callbacks.getWalletSession?.()
      if (generation !== this.requestGeneration || (this.callbacks.getWalletSession && (!expected || !current
        || expected.wallet !== current.wallet || expected.deviceId !== current.deviceId
        || expected.seedAddress !== current.seedAddress || expected.epoch !== current.epoch || expected.hidden !== current.hidden))) {
        throw new DeviceOperationError(409, 'The WalletConnect wallet session changed. Start the request again with the current wallet.')
      }
    }
    assertCurrent()
    return deviceOperationContext.run({ assertCurrent }, async () => {
      const result = await action()
      assertCurrent()
      return result
    })
  }

  private async requestSigningApproval(info: SigningRequestInfo): Promise<boolean> {
    const request = deviceOperationContext.getStore()
    request?.assertCurrent()
    const approved = await this.callbacks.requestSigningApproval(info)
    request?.assertCurrent()
    return approved
  }

  /** Wait for the user to approve/reject a pending pair proposal. */
  private requestPairApproval(info: WcPairApprovalInfo, timeoutMs = 120_000): Promise<boolean> {
    if (this.pendingPairApprovals.size >= 10) return Promise.resolve(false) // sanity cap
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPairApprovals.delete(info.id)
        this.callbacks.onPairApprovalDismiss(info.id)
        resolve(false)
      }, timeoutMs)
      this.pendingPairApprovals.set(info.id, { resolve, timer })
      this.callbacks.onPairApprovalRequest(info)
    })
  }

  /** Frontend → backend: user clicked Approve in the pair-approval modal. */
  approvePair(id: string): boolean {
    const entry = this.pendingPairApprovals.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.pendingPairApprovals.delete(id)
    this.callbacks.onPairApprovalDismiss(id)
    entry.resolve(true)
    return true
  }

  /** Frontend → backend: user clicked Reject in the pair-approval modal. */
  rejectPair(id: string): boolean {
    const entry = this.pendingPairApprovals.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.pendingPairApprovals.delete(id)
    this.callbacks.onPairApprovalDismiss(id)
    entry.resolve(false)
    return true
  }

  async init(): Promise<void> {
    if (this.web3wallet) return
    // Coalesce concurrent init calls — second caller awaits the same promise
    if (this.initPromise) return this.initPromise
    this.initPromise = this._doInit()
    try {
      await this.initPromise
    } finally {
      this.initPromise = null
    }
  }

  private async _doInit(): Promise<void> {
    const core = new Core({
      projectId: WC_PROJECT_ID,
      relayUrl: WC_RELAY_URL,
    })
    if (!supportsWeb3Wallet(core)) throw new Error('Incompatible WalletConnect Core or logger')
    this.web3wallet = await Web3Wallet.init({
      core,
      metadata: {
        name: 'KeepKey Vault',
        description: 'KeepKey hardware wallet',
        url: 'https://keepkey.com',
        icons: ['https://keepkey.com/favicon.ico'],
      },
    })
    this.setupListeners()
    this.callbacks.log('[WC] Initialized')
  }

  async pair(uri: string): Promise<void> {
    await this.init()
    this.callbacks.log(`[WC] Pairing with URI`)
    await this.web3wallet!.pair({ uri })
  }

  getSessions(): WcSessionInfo[] {
    if (!this.web3wallet) return []
    const sessions = this.web3wallet.getActiveSessions()
    return Object.values(sessions).map(sessionToInfo)
  }

  async disconnectSession(topic: string): Promise<void> {
    // Revoke local permission before the SDK waits on its relay/network work.
    // A disconnected crypto topic is never admitted again by this manager.
    this.revokedTopics.add(topic)
    if (!this.web3wallet) return
    await this.web3wallet.disconnectSession({
      topic,
      reason: getSdkError('USER_DISCONNECTED'),
    })
    this.callbacks.onSessionsChanged(this.getSessions())
  }

  async destroy(): Promise<void> {
    this.requestGeneration++
    // Drain pending pair approvals so acquireWindowFocus refcount is balanced.
    // If we skip this, disabling WC while a pair prompt is open leaks _alwaysOnTopRefs.
    for (const [id, entry] of this.pendingPairApprovals) {
      clearTimeout(entry.timer)
      this.callbacks.onPairApprovalDismiss(id)
      entry.resolve(false)
    }
    this.pendingPairApprovals.clear()

    if (!this.web3wallet) return
    const sessions = this.web3wallet.getActiveSessions()
    for (const session of Object.values(sessions)) {
      try {
        await this.web3wallet.disconnectSession({
          topic: session.topic,
          reason: getSdkError('USER_DISCONNECTED'),
        })
      } catch { /* best effort */ }
    }
    this.web3wallet = null
  }

  // ── Event listeners ─────────────────────────────────────────────

  private setupListeners() {
    const w = this.web3wallet!
    w.on('session_proposal', this.onSessionProposal)
    w.on('session_request', this.onSessionRequest)
    w.on('session_delete', ({ topic }) => {
      this.revokedTopics.add(topic)
      this.callbacks.onSessionsChanged(this.getSessions())
    })
  }

  /**
   * Auto-approve session proposals.
   * The user explicitly initiated pairing (entered URI or deep link),
   * so we approve with the vault's address on SUPPORTED chains only.
   * Advertises both eip155 (EVM) and cosmos namespaces.
   */
  private onSessionProposal = async (
    proposal: Web3WalletTypes.SessionProposal
  ) => {
    try { await this.inWalletSession(() => this.approveSessionProposal(proposal)) }
    catch (error: any) {
      this.callbacks.log(`[WC] Pairing wallet changed: ${error?.message || error}`)
      try { await this.web3wallet?.rejectSession({ id: proposal.id, reason: getSdkError('USER_REJECTED') }) } catch { /* best effort */ }
    }
  }

  private async approveSessionProposal(proposal: Web3WalletTypes.SessionProposal) {
    // Inspect the proposal up front so we only resolve accounts for the
    // namespaces the dApp actually asks for. A required namespace must
    // resolve; an optional namespace silently falls out if it doesn't.
    const required = proposal.params.requiredNamespaces ?? {}
    const optional = proposal.params.optionalNamespaces ?? {}
    const namespaceRequired = (ns: string) => ns in required
    const namespaceWanted = (ns: string) => ns in required || ns in optional

    let evmInfo: { address: string; addressIndex: number } | null = null
    if (namespaceWanted('eip155')) {
      // Lazy-derive on demand. Solana/Cosmos-only proposals never reach here.
      try {
        evmInfo = await this.callbacks.ensureEvmAddressInfo()
      } catch (e: any) {
        this.callbacks.log(`[WC] EVM address derivation failed: ${e.message}`)
      }
      if (!evmInfo && namespaceRequired('eip155')) {
        this.callbacks.log('[WC] Rejecting proposal — eip155 required but no EVM address ready')
        await this.web3wallet!.rejectSession({ id: proposal.id, reason: getSdkError('USER_REJECTED') })
        return
      }
    }

    const cosmosAccounts: string[] = []
    const cosmosChainsAdvertised: string[] = []
    if (namespaceWanted('cosmos')) {
      for (const chain of SUPPORTED_COSMOS_CHAINS) {
        try {
          const info = await this.callbacks.getCosmosAccountInfo(chain)
          if (info) {
            cosmosAccounts.push(`${chain}:${info.address}`)
            cosmosChainsAdvertised.push(chain)
          }
        } catch (e: any) {
          this.callbacks.log(`[WC] Cosmos account fetch failed for ${chain}: ${e.message}`)
        }
      }
      if (cosmosChainsAdvertised.length === 0 && namespaceRequired('cosmos')) {
        this.callbacks.log('[WC] Rejecting proposal — cosmos required but no cosmos account ready')
        await this.web3wallet!.rejectSession({ id: proposal.id, reason: getSdkError('USER_REJECTED') })
        return
      }
    }

    const solanaAccounts: string[] = []
    const solanaChainsAdvertised: string[] = []
    if (namespaceWanted('solana')) {
      for (const chain of SUPPORTED_SOLANA_CHAINS) {
        try {
          const info = await this.callbacks.getSolanaAccountInfo(chain)
          if (info) {
            solanaAccounts.push(`${chain}:${info.address}`)
            solanaChainsAdvertised.push(chain)
          }
        } catch (e: any) {
          this.callbacks.log(`[WC] Solana account fetch failed for ${chain}: ${e.message}`)
        }
      }
      if (solanaChainsAdvertised.length === 0 && namespaceRequired('solana')) {
        this.callbacks.log('[WC] Rejecting proposal — solana required but no solana account ready')
        await this.web3wallet!.rejectSession({ id: proposal.id, reason: getSdkError('USER_REJECTED') })
        return
      }
    }

    // Ask the user to approve the pair before establishing the session.
    deviceOperationContext.getStore()?.assertCurrent()
    const meta = proposal.params.proposer.metadata
    const proposedChains = Object.values(proposal.params.requiredNamespaces ?? {})
      .flatMap(ns => ns.chains ?? [])
      .concat(Object.values(proposal.params.optionalNamespaces ?? {}).flatMap(ns => ns.chains ?? []))
    const proposedMethods = Object.values(proposal.params.requiredNamespaces ?? {})
      .flatMap(ns => ns.methods ?? [])
    const approved = await this.requestPairApproval({
      id: String(proposal.id),
      peerName: meta.name ?? 'Unknown dApp',
      peerUrl: meta.url ?? '',
      peerIcon: meta.icons?.[0] ?? '',
      chains: Array.from(new Set(proposedChains)),
      methods: Array.from(new Set(proposedMethods)),
    })
    if (!approved) {
      this.callbacks.log(`[WC] User rejected pair: ${meta.name}`)
      try {
        await this.web3wallet!.rejectSession({
          id: proposal.id,
          reason: getSdkError('USER_REJECTED'),
        })
      } catch { /* best effort */ }
      return
    }

    deviceOperationContext.getStore()?.assertCurrent()
    try {
      const supportedNamespaces: Parameters<typeof buildApprovedNamespaces>[0]['supportedNamespaces'] = {}
      if (evmInfo) {
        const evmAccounts = SUPPORTED_EVM_CHAINS.map(c => `${c}:${evmInfo!.address}`)
        supportedNamespaces.eip155 = {
          chains: SUPPORTED_EVM_CHAINS,
          methods: SUPPORTED_METHODS,
          events: SUPPORTED_EVENTS,
          accounts: evmAccounts,
        }
      }
      if (cosmosChainsAdvertised.length > 0) {
        supportedNamespaces.cosmos = {
          chains: cosmosChainsAdvertised,
          methods: SUPPORTED_COSMOS_METHODS,
          events: SUPPORTED_COSMOS_EVENTS,
          accounts: cosmosAccounts,
        }
      }
      if (solanaChainsAdvertised.length > 0) {
        supportedNamespaces.solana = {
          chains: solanaChainsAdvertised,
          methods: SUPPORTED_SOLANA_METHODS,
          events: SUPPORTED_SOLANA_EVENTS,
          accounts: solanaAccounts,
        }
      }

      const namespaces = buildApprovedNamespaces({
        proposal: proposal.params,
        supportedNamespaces,
      })

      await this.web3wallet!.approveSession({
        id: proposal.id,
        namespaces,
      })

      this.callbacks.log(`[WC] Session approved: ${proposal.params.proposer.metadata.name}`)
      this.callbacks.onSessionsChanged(this.getSessions())
    } catch (e: any) {
      this.callbacks.log(`[WC] Failed to approve session: ${e.message}`)
      try {
        await this.web3wallet!.rejectSession({
          id: proposal.id,
          reason: getSdkError('USER_REJECTED'),
        })
      } catch { /* best effort */ }
    }
  }

  /**
   * Handle signing requests from connected dApps.
   * Routes through the same approval gate as REST API signing.
   */
  private onSessionRequest = async (
    event: SignClientTypes.EventArguments['session_request']
  ) => {
    const { topic, params, id } = event
    const { request, chainId } = params
    const { method } = request

    const client = this.web3wallet
    if (!client) return
    const sessions = client.getActiveSessions()
    const session = sessions[topic]
    const appName = session?.peer.metadata.name ?? 'Unknown dApp'

    this.callbacks.log(`[WC] Request: ${method} from ${appName}`)

    try {
      const result = await this.handleRequest(method, request.params, chainId, appName, topic)
      await client.respondSessionRequest({
        topic,
        response: formatJsonRpcResult(id, result),
      })
    } catch (e: any) {
      this.callbacks.log(`[WC] Request failed: ${e.message}`)
      const code = e.message?.includes('rejected') ? 4001 : 5000
      try {
        await client.respondSessionRequest({ topic, response: formatJsonRpcError(id, { code, message: e.message }) })
      } catch { /* A deleted/disconnected session may no longer accept a reply. */ }
    }
  }

  // ── Request routing ─────────────────────────────────────────────

  private async handleRequest(
    method: string,
    params: any,
    chainId: string,
    appName: string,
    topic?: string,
  ): Promise<any> {
    const assertSession = topic !== undefined ? () => {
      const session = this.web3wallet?.getActiveSessions()[topic]
      if (this.revokedTopics.has(topic) || !session || !Number.isFinite(session.expiry) || session.expiry <= Date.now() / 1000) {
        this.revokedTopics.add(topic)
        throw new DeviceOperationError(409, 'The WalletConnect session was disconnected or expired. Pair again before requesting a signature.')
      }
    } : undefined
    return this.inWalletSession(() => this.routeRequest(method, params, chainId, appName), assertSession)
  }

  private async routeRequest(method: string, params: any, chainId: string, appName: string): Promise<any> {
    // Cosmos namespace
    if (chainId.startsWith('cosmos:')) {
      return this.handleCosmosRequest(method, params, chainId, appName)
    }
    // Solana namespace
    if (chainId.startsWith('solana:')) {
      return this.handleSolanaRequest(method, params, chainId, appName)
    }

    // EVM namespace
    const info = this.callbacks.getEvmAddressInfo()
    if (!info) throw new Error('No device connected')

    const chainIdNum = parseInt(chainId.split(':')[1], 10)
    if (!SUPPORTED_CHAIN_IDS.has(chainIdNum)) {
      throw new Error(`Unsupported chain: ${chainId}`)
    }

    const addressNList = evmAddressPath(info.addressIndex)
    const evmParams = params as any[]

    switch (method) {
      case 'personal_sign':
      case 'eth_sign': {
        // personal_sign: [message, address], eth_sign: [address, message]
        const message = method === 'personal_sign' ? evmParams[0] : evmParams[1]
        const requestedAddress = method === 'personal_sign' ? evmParams[1] : evmParams[0]
        assertSignerMatches(requestedAddress, info.address)
        return this.signMessage(message, addressNList, appName, chainIdNum)
      }

      case 'eth_signTypedData':
      case 'eth_signTypedData_v3':
      case 'eth_signTypedData_v4': {
        // params: [address, typedDataJSON]
        assertSignerMatches(evmParams[0], info.address)
        const typedData = typeof evmParams[1] === 'string' ? JSON.parse(evmParams[1]) : evmParams[1]
        return this.signTypedData(typedData, addressNList, appName, chainIdNum)
      }

      case 'eth_sendTransaction':
      case 'eth_signTransaction': {
        const tx = evmParams[0]
        assertSignerMatches(tx?.from, info.address)
        assertChainIdMatches(tx?.chainId, chainIdNum)
        return this.signTransaction(tx, addressNList, appName, chainIdNum, method === 'eth_sendTransaction')
      }

      default:
        throw new Error(`Unsupported method: ${method}`)
    }
  }

  private async handleCosmosRequest(
    method: string,
    params: any,
    chainId: string,
    appName: string,
  ): Promise<any> {
    if (!SUPPORTED_COSMOS_CHAINS.includes(chainId)) {
      throw new Error(`Unsupported cosmos chain: ${chainId}`)
    }
    const account = await this.callbacks.getCosmosAccountInfo(chainId)
    if (!account) throw new Error('Cosmos account not available')

    switch (method) {
      case 'cosmos_getAccounts': {
        return [{
          address: account.address,
          algo: 'secp256k1',
          pubkey: account.pubkeyBase64,
        }]
      }

      case 'cosmos_signAmino': {
        // WC params: { signerAddress, signDoc }
        // signDoc is the legacy StdSignDoc: { chain_id, account_number, sequence, fee, msgs, memo }
        const { signerAddress, signDoc } = params as { signerAddress: string; signDoc: any }
        if (signerAddress && signerAddress.toLowerCase() !== account.address.toLowerCase()) {
          throw new Error(`Signer address mismatch: dApp asked ${signerAddress}, wallet is ${account.address}`)
        }
        const signingId = crypto.randomUUID()
        const signingInfo: SigningRequestInfo = {
          id: signingId,
          method: '/cosmos/sign-amino',
          appName,
          chain: 'cosmos',
          from: account.address,
          chainId: 0, // not an EVM numeric id
          data: JSON.stringify(signDoc),
          // Same shape as the REST body, so the card and the risk bar read it.
          rawRequestBody: { signerAddress: account.address, signDoc },
        }
        return this.observed(signingInfo, signDoc?.msgs, async () => {
          const { signatureBase64 } = await this.callbacks.cosmosSignAmino({
            addressNList: account.addressNList,
            signDoc,
          })
          return {
            signed: signDoc,
            signature: {
              pub_key: { type: 'tendermint/PubKeySecp256k1', value: account.pubkeyBase64 },
              signature: signatureBase64,
            },
          }
        })
      }

      case 'cosmos_signDirect': {
        // SignDoc is proto-encoded — would need cosmjs/proto-signing or a hand-rolled
        // protobuf decoder. Deferred. Most cosmos dApps fall back to amino if signDirect
        // is unavailable on the wallet side.
        throw new Error('cosmos_signDirect is not yet supported — please use cosmos_signAmino')
      }

      default:
        throw new Error(`Unsupported cosmos method: ${method}`)
    }
  }

  private async handleSolanaRequest(
    method: string,
    params: any,
    chainId: string,
    appName: string,
  ): Promise<any> {
    if (!SUPPORTED_SOLANA_CHAINS.includes(chainId)) {
      throw new Error(`Unsupported solana chain: ${chainId}`)
    }
    if (method === 'solana_signTransaction' || method === 'solana_signAndSendTransaction') {
      validateSolanaV1SigningRequest(Buffer.from(params.transaction, 'base64'))
    }
    const account = await this.callbacks.getSolanaAccountInfo(chainId)
    if (!account) throw new Error('Solana account not available')

    switch (method) {
      case 'solana_getAccounts':
      case 'solana_requestAccounts': {
        // Return the bs58-encoded pubkey. Some dApps prefer a list of accounts;
        // we have a single deterministic account per chain.
        return [{ pubkey: account.address }]
      }

      case 'solana_signMessage': {
        // WC params: { pubkey: bs58, message: bs58 } per CAIP-122 / WC Solana docs.
        const { pubkey, message } = params as { pubkey: string; message: string }
        if (pubkey && pubkey !== account.address) {
          throw new Error(`Pubkey mismatch: dApp asked ${pubkey}, wallet is ${account.address}`)
        }
        const signingId = crypto.randomUUID()
        const signingInfo: SigningRequestInfo = {
          id: signingId,
          method: '/solana/sign-message',
          appName,
          chain: 'solana',
          from: account.address,
          chainId: 0,
          data: message,
          needsBlindSigning: true,
          requiresAdvancedMode: true,
          solanaMessageDecoded: buildSolanaMessageDecodedInfo(message, {
            encoding: 'base58',
            signer: account.address,
          }),
        }
        return this.observed(signingInfo, undefined, async () => {
          const { signatureBase64 } = await this.callbacks.solanaSignMessageRaw({
            addressNList: account.addressNList,
            messageBase58: message,
          })
          // WC dApps expect the signature as bs58 (Solana standard).
          return { signature: base64ToBase58(signatureBase64) }
        })
      }

      case 'solana_signTransaction': {
        // WC params: { transaction: base64 }
        const { transaction } = params as { transaction: string }
        const signingId = crypto.randomUUID()
        const signingInfo: SigningRequestInfo = {
          id: signingId,
          method: '/solana/sign-transaction',
          appName,
          chain: 'solana',
          from: account.address,
          chainId: 0,
          data: transaction,
        }
        await attachSolanaTransactionPreview(signingInfo, transaction, this.callbacks.getFirmwareVersion(), account.address, this.callbacks.getSolanaRpcEndpoint())
        const observationId = this.recordSolanaObservation(signingInfo, transaction)
        const approvalStartedAt = Date.now()
        let approved: boolean
        try { approved = await this.requestSigningApproval(signingInfo) }
        catch (error) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'approval-ui')
          this.callbacks.dismissSigning(signingId)
          throw error
        }
        if (!approved) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, Date.now() - approvalStartedAt >= 119_000 ? 'timed-out' : 'rejected')
          this.callbacks.dismissSigning(signingId)
          throw new Error('User rejected signing')
        }
        try {
          const { transactionBase64, signatureBase64, clearSignPromotionBundleHash } = await this.callbacks.solanaSignTransactionRaw({
            addressNList: account.addressNList,
            signerAddress: account.address,
            transactionBase64: transaction,
          })
          const result = {
            signature: base64ToBase58(signatureBase64),
            transaction: transactionBase64,
          }
          if (observationId && clearSignPromotionBundleHash) this.callbacks.authenticateClearSignObservation(observationId, 'certified', 1, true, clearSignPromotionBundleHash)
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
          return result
        } catch (error) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'device-or-transport')
          throw error
        } finally {
          this.callbacks.dismissSigning(signingId)
        }
      }

      case 'solana_signAndSendTransaction': {
        // WC params: { transaction: base64 } — same as signTransaction, plus broadcast.
        const { transaction } = params as { transaction: string }
        const signingId = crypto.randomUUID()
        const signingInfo: SigningRequestInfo = {
          id: signingId,
          method: '/solana/sign-and-send',
          appName,
          chain: 'solana',
          from: account.address,
          chainId: 0,
          data: transaction,
        }
        await attachSolanaTransactionPreview(signingInfo, transaction, this.callbacks.getFirmwareVersion(), account.address, this.callbacks.getSolanaRpcEndpoint())
        const observationId = this.recordSolanaObservation(signingInfo, transaction)
        const approvalStartedAt = Date.now()
        let approved: boolean
        try { approved = await this.requestSigningApproval(signingInfo) }
        catch (error) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'approval-ui')
          this.callbacks.dismissSigning(signingId)
          throw error
        }
        if (!approved) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, Date.now() - approvalStartedAt >= 119_000 ? 'timed-out' : 'rejected')
          this.callbacks.dismissSigning(signingId)
          throw new Error('User rejected signing')
        }
        try {
          const { transactionBase64, clearSignPromotionBundleHash } = await this.callbacks.solanaSignTransactionRaw({
            addressNList: account.addressNList,
            signerAddress: account.address,
            transactionBase64: transaction,
          })
          // Pioneer broadcasts the assembled signed tx. networkId == the CAIP-2 chain.
          const txid = await this.callbacks.broadcastViaPioneer({
            networkId: chainId,
            serialized: transactionBase64,
          })
          if (observationId && clearSignPromotionBundleHash) this.callbacks.authenticateClearSignObservation(observationId, 'certified', 1, true, clearSignPromotionBundleHash)
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
          return { signature: txid }
        } catch (error) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'device-network-or-transport')
          throw error
        } finally {
          this.callbacks.dismissSigning(signingId)
        }
      }

      default:
        throw new Error(`Unsupported solana method: ${method}`)
    }
  }

  // ── JSON-RPC helper ─────────────────────────────────────────────

  /** Approval card, then the device, for a request with no observer of its
   *  own (messages, Cosmos amino): one coverage observation for it. */
  private async observed<T>(signingInfo: SigningRequestInfo, msgs: unknown, sign: () => Promise<T>): Promise<T> {
    const draft = observeSigningInfo(signingInfo, msgs)
    const observationId = draft ? this.callbacks.recordClearSignObservation(draft) : undefined
    const approvalStartedAt = Date.now()
    let approved: boolean
    try { approved = await this.requestSigningApproval(signingInfo) }
    catch (error) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'approval-ui')
      this.callbacks.dismissSigning(signingInfo.id)
      throw error
    }
    if (!approved) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, Date.now() - approvalStartedAt >= 119_000 ? 'timed-out' : 'rejected')
      this.callbacks.dismissSigning(signingInfo.id)
      throw new Error('User rejected signing')
    }
    try {
      const result = await sign()
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
      return result
    } catch (error) {
      if (observationId) {
        // A cancel on the device is the user's answer, as on the swap path.
        const rejected = /reject|cancel|denied/i.test(deviceErrorMessage(error))
        this.callbacks.finalizeClearSignObservation(observationId, rejected ? 'rejected' : 'failed', rejected ? 'user-rejected' : 'device-or-transport')
      }
      throw error
    } finally {
      this.callbacks.dismissSigning(signingInfo.id)
    }
  }

  private recordSolanaObservation(signingInfo: SigningRequestInfo, transaction: string): string | undefined {
    const report = signingInfo.clearSignReport
    let draft: ClearSignObservationDraft
    try {
      draft = observeSolanaTransaction({
        rawTxBase64: transaction,
        source: report?.descriptor.source,
        hostDecoded: Boolean(signingInfo.solanaDecoded),
        simulated: report?.simulation.status === 'success',
        simulationStatus: report?.simulation.status,
        exposureClass: classifyEffectExposure(report?.simulation),
        definitionResolution: report?.descriptor.resolution,
      })
    } catch {
      draft = observeMalformedSolanaTransaction(transaction)
    }
    if (report) draft.protectionLevel = report.protectionLevel
    return this.callbacks.recordClearSignObservation(draft)
  }

  private async rpcCall(chainId: number, method: string, params: any[]): Promise<any> {
    const rpcUrl = CHAIN_RPC[chainId]
    if (!rpcUrl) throw new Error(`No RPC for chain ${chainId}`)
    // A lost broadcast response may already represent an accepted transaction.
    const fallback = chainId === 1 && method !== 'eth_sendRawTransaction' ? 'https://ethereum-rpc.publicnode.com' : undefined
    const request = (url: string) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(20_000),
    })
    const endpoints = fallback ? [rpcUrl, fallback] : [rpcUrl]
    for (const endpoint of endpoints) {
      const canRetry = endpoint !== endpoints[endpoints.length - 1]
      let resp: Response
      try {
        resp = await request(endpoint)
      } catch (error) {
        if (canRetry) continue
        throw error
      }
      if (!resp.ok) {
        await resp.body?.cancel()
        if (canRetry && (resp.status === 429 || resp.status >= 500)) continue
        throw new Error(`RPC ${method} failed (HTTP ${resp.status})`)
      }
      let json: any
      try { json = await resp.json() }
      catch {
        if (canRetry) continue
        throw new Error(`RPC ${method} returned a non-JSON response (HTTP ${resp.status}). Try again later.`)
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(`RPC ${method} returned an invalid response`)
      if (json.error) throw new Error(json.error.message)
      if (!Object.prototype.hasOwnProperty.call(json, 'result')) throw new Error(`RPC ${method} returned no result`)
      return json.result
    }
    throw new Error(`No available RPC for chain ${chainId}`)
  }

  // ── Signing implementations ─────────────────────────────────────

  private async checkTransactionFee(chainId: number, msg: any): Promise<void> {
    if (msg.maxFeePerGas === undefined) return
    const block = await this.rpcCall(chainId, 'eth_getBlockByNumber', ['latest', false])
    // Canonical RLP represents a zero priority fee as the empty string.
    assertEvmFeeCapCoversBaseFee(msg.maxFeePerGas, msg.maxPriorityFeePerGas === '0x' ? '0x0' : msg.maxPriorityFeePerGas, block?.baseFeePerGas)
  }

  private async signMessage(
    message: string,
    addressNList: number[],
    appName: string,
    chainId: number,
  ): Promise<string> {
    const signingId = crypto.randomUUID()
    const from = this.callbacks.getEvmAddressInfo()?.address

    const signingInfo: SigningRequestInfo = {
      id: signingId,
      method: '/eth/sign',
      appName,
      chain: 'eth',
      from,
      data: message,
      chainId,
      // Same decode as REST /eth/sign, so a WalletConnect login gets the same verdict.
      ethMessageDecoded: ethMessagePreview(from ?? '', message),
    }

    return this.observed(signingInfo, undefined, async () => {
      // hdwallet expects message as a hex string — pass through as-is
      // (WC personal_sign already provides 0x-prefixed hex)
      const result = await this.callbacks.ethSignMessage({
        addressNList,
        message,
      })

      return result?.signature ?? result
    })
  }

  private async signTypedData(
    typedData: any,
    addressNList: number[],
    appName: string,
    chainId: number,
  ): Promise<string> {
    const signingId = crypto.randomUUID()

    const from = this.callbacks.getEvmAddressInfo()?.address
    const signingInfo: SigningRequestInfo = {
      id: signingId,
      method: '/eth/sign-typed-data',
      appName,
      chain: 'eth',
      from,
      chainId: typedData.domain?.chainId ? Number(typedData.domain.chainId) : chainId,
      typedDataDecoded: decodeEIP712(typedData, from),
    }
    signingInfo.recognizedSpender = recognizedTypedDataSpender(signingInfo.typedDataDecoded, signingInfo.chainId)
    // Same AdvancedMode gate as REST /eth/sign-typed-data.
    applyTypedDataSigningGate(signingInfo, typedData, this.callbacks.getFirmwareVersion())
    // What the order's contracts say they are, read before any report is built,
    // with a definition attached or not (same as REST).
    await addSeaportCreatorFee(signingInfo)
    await Promise.all([addSeaportItemContracts(signingInfo), addTokenDecimals(signingInfo)])
    // 7.17+: the ClearSign service's definition, checked before approval so
    // the card describes it; exactly this one is sent.
    if (await attachErc7730TypedDefinition(signingInfo, typedData, this.callbacks.getFirmwareVersion(),
      this.callbacks.getDeviceCapabilities?.(), from, '[WC]')) {
      signingInfo.clearSignReport = buildTypedDataReport(signingInfo)
    }

    const observationId = this.callbacks.recordClearSignObservation(observeEvmTypedData({
      typedData, chainId: signingInfo.chainId, hostDecoded: true,
      ...(signingInfo.erc7730 ? { source: 'erc7730' as const } : {}),
    }))
    const approvalStartedAt = Date.now()
    let approved: boolean
    try { approved = await this.requestSigningApproval(signingInfo) }
    catch (error) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'approval-ui')
      this.callbacks.dismissSigning(signingId)
      throw error
    }
    if (!approved) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, Date.now() - approvalStartedAt >= 119_000 ? 'timed-out' : 'rejected')
      this.callbacks.dismissSigning(signingId)
      throw new Error('User rejected signing')
    }

    let cardId: string = signingId
    let fallbackRejected = false
    try {
      let sentErc7730: Erc7730Catalog | undefined
      const result = await signWithErc7730Fallback(
        { addressNList, typedData, ...(signingInfo.erc7730 ? { erc7730: signingInfo.erc7730 } : {}) },
        ({ erc7730, ...params }: any) => { sentErc7730 = erc7730; return this.callbacks.ethSignTypedData(params, erc7730) },
        async () => {
          if (observationId) this.callbacks.refuseClearSignObservationDefinition?.(observationId)
          if (typedData.primaryType !== 'SafeTx') return
          const again = withoutErc7730TypedDescription(signingInfo)
          this.callbacks.dismissSigning(cardId)
          cardId = again.id
          if (!await this.requestSigningApproval(again)) {
            fallbackRejected = true
            throw new Error('User declined signing without the ClearSign description')
          }
        },
        '[WC]',
      )
      if (observationId && sentErc7730) this.callbacks.authenticateClearSignObservation(observationId, 'erc7730')
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
      return result?.signature ?? result
    } catch (error: any) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, fallbackRejected ? 'rejected' : 'failed', fallbackRejected ? 'user-rejected' : 'device-or-transport')
      throw error
    } finally {
      this.callbacks.dismissSigning(cardId)
    }
  }

  private async signTransaction(
    tx: any,
    addressNList: number[],
    appName: string,
    chainId: number,
    broadcast: boolean,
  ): Promise<string> {
    const signingId = crypto.randomUUID()
    // Parse chainId: handle both hex (0x1) and decimal ("1") strings, matching rest-api.ts
    let effectiveChainId: number
    if (tx.chainId) {
      const raw = String(tx.chainId)
      effectiveChainId = raw.startsWith('0x') ? parseInt(raw, 16) : parseInt(raw, 10)
    } else {
      effectiveChainId = chainId
    }
    if (!Number.isInteger(effectiveChainId) || effectiveChainId <= 0) {
      throw new Error(`Invalid chainId: ${tx.chainId}`)
    }

    const signingInfo: SigningRequestInfo = {
      id: signingId,
      method: '/eth/sign-transaction',
      appName,
      chain: 'eth',
      from: tx.from ?? this.callbacks.getEvmAddressInfo()?.address,
      to: tx.to,
      value: tx.value,
      data: tx.data,
      chainId: effectiveChainId,
    }
    // Same calldata decode + verdict as REST: native firmware decode, else a
    // 7.16 KeepKey-certified schema, else AdvancedMode (blind).
    await applyEvmTxPreview(signingInfo, tx.to, tx.data, effectiveChainId, this.callbacks.getFirmwareVersion(), undefined, '[WC]', this.callbacks.getDeviceCapabilities?.())

    const from = tx.from ?? this.callbacks.getEvmAddressInfo()?.address
    let clearSignSchema: SignedEvmSchema | undefined
    try {
      clearSignSchema = await resolveEvmSchema(
        effectiveChainId, tx.to, tx.data,
        supportsCertifiedClearSign(this.callbacks.getFirmwareVersion()), this.callbacks.getFirmwareVersion(), tx.value,
      )
    } catch (error: any) {
      this.callbacks.log(`[WC] ClearSign schema lookup unavailable: ${error?.message || error}`)
      throw error
    }
    // Nothing else describes the call: a ClearSign service ERC-7730 definition,
    // sent exactly as the card shows it (one description per transaction).
    if (!clearSignSchema) {
      await attachErc7730Definition(signingInfo, tx.to, tx.data, this.callbacks.getFirmwareVersion(),
        this.callbacks.getDeviceCapabilities?.(), '[WC]')
    }
    // After the ERC-7730 attach, so a call the KeepKey shows gets nothing added.
    const contractFacts = this.callbacks.addContractFacts?.(signingInfo)
    if (from) {
      const simulation = await simulateEvmEffects({
        chainId: effectiveChainId, from, to: tx.to, data: tx.data || '0x',
        value: tx.value || '0x0', gas: tx.gas || tx.gasLimit,
        gasPrice: tx.gasPrice, maxFeePerGas: tx.maxFeePerGas,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas, nonce: tx.nonce,
      }, this.callbacks.getEvmSimulationEndpoint(effectiveChainId))
      const universalRouterFindings = await uniswapReportFindingsWithState(
        tx.data, effectiveChainId, tx.to, from, this.callbacks.getEvmSimulationEndpoint(effectiveChainId),
      )
      signingInfo.clearSignReport = buildClearSignReport({
        // REST's verdict, so a call reads the same on both paths: P4 when the
        // device shows it natively, from the certified envelope the preview
        // attached, or from the ERC-7730 definition.
        ...evmSigningVerdict(signingInfo, {}, simulation, universalRouterFindings.complete),
        simulation,
        hostFindings: universalRouterFindings.findings,
        hostLimitations: universalRouterFindings.limitations,
        rating: await findContractRating(effectiveChainId, String(tx.to || ''), measureLiveDeployment),
      })
    }
    await contractFacts
    // Name on the card the provider the sign step will ask (its /signer
    // only). The sign step attaches a description only from that provider.
    if (!clearSignSchema && !signingInfo.calldataDecoded?.signedInsightBlob && !signingInfo.erc7730) {
      const named = await nameRuntimeProvider(
        { chainId: effectiveChainId, to: tx.to, data: tx.data, value: tx.value },
        { firmwareVersion: this.callbacks.getFirmwareVersion(), advancedMode: this.callbacks.getAdvancedModeEnabled() },
      )
      if (named) {
        signingInfo.runtimeProvider = named
        if (signingInfo.clearSignReport) signingInfo.clearSignReport.descriptor = {
          ...signingInfo.clearSignReport.descriptor,
          provider: { alias: named.alias, fingerprint: named.fingerprint, status: 'requested' },
        }
      }
    }
    const report = signingInfo.clearSignReport
    const observation = observeEvmCall({
      chainId: effectiveChainId, to: tx.to, data: tx.data,
      source: report?.descriptor.source,
      simulated: report?.simulation.status === 'success',
      simulationStatus: report?.simulation.status,
      exposureClass: classifyEffectExposure(report?.simulation),
      definitionResolution: report?.descriptor.resolution,
    })
    if (report) observation.protectionLevel = report.protectionLevel
    const observationId = this.callbacks.recordClearSignObservation(observation)
    const approvalStartedAt = Date.now()
    let approved: boolean
    try { approved = await this.requestSigningApproval(signingInfo) }
    catch (error) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'approval-ui')
      this.callbacks.dismissSigning(signingId)
      throw error
    }
    if (!approved) {
      if (observationId) this.callbacks.finalizeClearSignObservation(
        observationId, Date.now() - approvalStartedAt >= 119_000 ? 'timed-out' : 'rejected',
      )
      this.callbacks.dismissSigning(signingId)
      throw new Error('User rejected signing')
    }

    // The card on screen: a second one if the device refuses the definition.
    let cardId: string = signingId
    try {
      if (!from) throw new Error('Missing sender address')

      // Fetch nonce if not provided (most dApps omit it)
      const nonce = tx.nonce ?? await this.rpcCall(effectiveChainId, 'eth_getTransactionCount', [from, 'latest'])

      // Estimate gas if not provided and tx has data (contract interaction)
      let gasLimit = tx.gas ?? tx.gasLimit
      if (!gasLimit) {
        if (tx.data && tx.data !== '0x' && tx.data !== '') {
          gasLimit = await this.rpcCall(effectiveChainId, 'eth_estimateGas', [{
            from, to: tx.to, data: tx.data, value: tx.value ?? '0x0',
          }])
        } else {
          gasLimit = '0x5208' // 21000 for simple transfers
        }
      }

      // Build the ethSignTx message matching hdwallet format
      const msg: any = {
        addressNList,
        to: tx.to,
        value: tx.value ?? '0x0',
        data: tx.data ?? '0x',
        chainId: effectiveChainId,
        nonce,
        gasLimit,
      }
      if (clearSignSchema) msg.txMetadata = {
        signedPayload: clearSignSchema.signedPayload,
        keyId: clearSignSchema.keyId,
      }

      // EIP-1559 vs legacy gas — fetch from network if not provided
      if (tx.maxFeePerGas) {
        msg.maxFeePerGas = tx.maxFeePerGas
        // Fetch tip if omitted — 0x0 works but produces slow txs
        const suggested = tx.maxPriorityFeePerGas
          ?? await this.rpcCall(effectiveChainId, 'eth_maxPriorityFeePerGas', []).catch(() => '0x0')
        // A network suggestion must fit inside the dApp's approved cap. The
        // old fixed 1.5 gwei fallback exceeded typical Arbitrum fee caps.
        const prio = tx.maxPriorityFeePerGas == null && BigInt(suggested) > BigInt(tx.maxFeePerGas)
          ? tx.maxFeePerGas : suggested
        // Canonical RLP needs a zero priority fee as the EMPTY string, not a
        // 0x00 byte (same as REST /eth/sign-transaction) or the tx recovers to
        // the wrong signer.
        msg.maxPriorityFeePerGas = evmPriorityFee(prio)
      } else if (tx.gasPrice) {
        msg.gasPrice = tx.gasPrice
      } else {
        // Neither provided — fetch from network
        msg.gasPrice = await this.rpcCall(effectiveChainId, 'eth_gasPrice', [])
      }

      // Certified schema attached at preview time → hand the device its bytes.
      const decoded = signingInfo.calldataDecoded
      if (decoded?.signedInsightBlob) {
        msg.txMetadata = {
          signedPayload: new Uint8Array(Buffer.from(decoded.signedInsightBlob, 'base64')),
          keyId: decoded.insightKeyId,
        }
      }

      // The ERC-7730 definition the card was built on, when nothing above
      // attached kind-1 metadata (which wins).
      if (!msg.txMetadata && signingInfo.erc7730) msg.erc7730 = signingInfo.erc7730

      // Nothing described the call: ask the matching ClearSign provider the
      // user added, now that nonce, gas and fees are final.
      const runtime = await resolveProviderTxMetadata(msg, {
        firmwareVersion: this.callbacks.getFirmwareVersion(), advancedMode: this.callbacks.getAdvancedModeEnabled(),
      }, undefined, { named: signingInfo.runtimeProvider ?? null })
      // A refused device trust screen means no description, not a failed signature.
      if (runtime && await trustRuntimeSigner(runtime.signer, () => this.callbacks.loadClearsignSigner(runtime.signer), '[WC]')) {
        this.callbacks.log(`[WC] ClearSign provider ${runtime.provider.name} (${runtime.signer.deviceFingerprint}) described the call`)
        msg.txMetadata = runtime.txMetadata
      }

      let signedMsg: any = msg
      let shown = signingInfo
      const result = await signWithErc7730Fallback(msg, async (m: any) => {
        // The device refused the certified description and gets the same tx
        // once more without it: record and show that, not the description.
        if (msg.txMetadata && !m.txMetadata) {
          shown = withoutCertifiedDescription(signingInfo, { firmwareVersion: this.callbacks.getFirmwareVersion(), capabilities: this.callbacks.getDeviceCapabilities?.() })
          if (observationId) this.callbacks.refuseClearSignObservationDefinition?.(observationId, shown.clearSignReport?.protectionLevel)
          this.callbacks.updateSigning?.({ ...shown, id: cardId })
        }
        await this.checkTransactionFee(effectiveChainId, m)
        signedMsg = m
        return this.callbacks.ethSignTx(m)
      }, async (_plain: any, reason: string) => {
        // The device refused the definition. The user approved a card that
        // said the device shows the call; it now signs blind. Firmware with
        // the NOT VERIFIED review signs the same tx after its own warning,
        // which is the gate (as for a refused certified description): no
        // second card. Other firmware: ask again with the card for the blind
        // call it now is, whatever AdvancedMode (the card offers to turn it on
        // when it is off).
        const again = withoutErc7730Description(signingInfo, reason, this.callbacks.getDeviceCapabilities?.())
        shown = again
        if (observationId) this.callbacks.refuseClearSignObservationDefinition?.(observationId, again.clearSignReport?.protectionLevel)
        // The approved card stays on screen in its confirm phase, now
        // describing the bare call the device reviews (not the fields).
        if (again.unverifiedOnDevice) {
          this.callbacks.updateSigning?.({ ...again, id: cardId })
          return
        }
        this.callbacks.dismissSigning(cardId)
        cardId = again.id
        if (!await this.requestSigningApproval(again)) {
          if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'rejected')
          throw new Error('User rejected signing')
        }
      }, '[WC]', undefined, this.callbacks.getDeviceCapabilities?.())
      if (!result?.serialized) {
        throw new Error('Device did not return serialized transaction')
      }
      // Verify before the bytes leave the vault — whether we broadcast them or
      // hand them back to the dApp to broadcast itself. A signature over a
      // mangled pre-image is accepted by RPC nodes and then silently dropped
      // from the mempool; see verifyEvmSigner in evm-rpc.ts.
      await verifyEvmSigner(result.serialized, from)
      this.callbacks.recordSignedTx?.(effectiveChainId, result.serialized, shown, signedMsg)
      if (observationId && clearSignSchema && signedMsg.txMetadata) this.callbacks.authenticateClearSignObservation(
        observationId, clearSignSchema.keyId === 0x80 ? 'certified' : 'runtime', 1,
        clearSignSchema.source === 'promoted-local', clearSignSchema.bundleHash,
      )
      else if (observationId && signedMsg.erc7730) this.callbacks.authenticateClearSignObservation(observationId, 'erc7730')

      // On-device confirmation can take minutes. Check again before sending
      // these bytes to a node or dApp; a changed fee requires fresh approval.
      await this.checkTransactionFee(effectiveChainId, signedMsg)

      if (broadcast) {
        const txHash = await this.rpcCall(effectiveChainId, 'eth_sendRawTransaction', [result.serialized])
        if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
        return txHash
      }

      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'signed')
      return result.serialized
    } catch (error) {
      if (observationId) this.callbacks.finalizeClearSignObservation(observationId, 'failed', 'device-network-or-transport')
      throw error
    } finally {
      this.callbacks.dismissSigning(cardId)
    }
  }
}
