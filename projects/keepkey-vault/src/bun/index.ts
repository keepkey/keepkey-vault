import { dashboardsSnapshot, tokenHeld } from './dashboard-snapshot'
import { addressChains, buildAddressPortfolio, createAddressPortfolioReader, type AddressSnapshot } from './address-portfolio'
import { parseDashboardTile, parseDashboardName, parseDashboardImport, exportDashboard } from '../shared/dashboard-tiles'
import type { SyncProgress } from '../shared/sync-progress'
import { confirmsUnverifiedTx, markUnverifiedTx } from '../shared/unverified-tx'
import { linuxUpdaterManagesInstall, openUrlCommand } from './platform-policy'
import { probeNetworkReachability } from './network-probe'
import { prepareLogFile } from './log-path'
import { createSyncProgressTracker } from './sync-progress'
import {readEvmConfirmationRows} from './evm-confirmation-watch'
import { createWalletHistoryRefreshPolicy, paidProviderRefreshOptions, type ProviderRefreshReason } from '../shared/provider-refresh'
import { oldestBalanceUpdatedAt } from '../shared/balance-cache-policy'
import { portfolioObservedAt } from '../shared/balance-observation'
import { tokenPriceFields } from '../shared/price-state'
import { selectDesktopUpdateRelease } from '../shared/desktop-update-release'
// ── File logger ──────────────────────────────────────────────────────────
// NOTE: This logger captures runtime errors AFTER the module graph loads.
// It does NOT catch import-time crashes — static ESM imports (below) are
// resolved before module body execution. The real guard against missing
// modules is the build-time check in collect-externals.ts which fails hard
// if device-protocol/lib/messages_pb.js is absent. This logger is for
// diagnosing runtime issues (uncaught exceptions, startup hangs, etc.).
//
// CRITICAL: Writes are synchronous and fsync'd. The previous implementation
// used createWriteStream(...).write() which is buffered — when the process
// crashed in native code (libusb segfault, etc.) the last several log lines
// never reached disk, causing entire days of investigation to be misled by a
// log that "ended" several function calls before the actual death point.
// Synchronous appendFileSync + fsync makes the log a faithful record of
// what code executed, at the cost of a per-call sync. The throughput hit is
// negligible for our log volume (~10–100 lines/sec at peak boot).
import { withPermit2SpenderName } from './permit2-spender-name'
import { normalizeAssetCaip } from '../shared/balance-reconciliation'
import { requestedTokenOwner, ownerPortfolioConfidence, portfolioBalanceSyncState, portfolioFaultChainIds, quietTokenOnlyFailures, keepLastKnownTokens } from '../shared/balance-display-state'
import { cachedShieldedAmounts, reconcileShieldedBalance, sendZcashByRoute, zcashPrivateSendRoute, zcashShieldedAmounts, type ZcashBalanceMemory, type ZcashShieldedBalance } from '../shared/zcash-privacy'
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { createHash, randomUUID } from "crypto"
import { createSwapQuoteLeases, type NearZcashReviewPhase } from './swap-quote-lease'
import { assessSwapRisk } from '../shared/swap-risk'
import { isNearIntentsRoute } from '../shared/swap-deposit-routing'
import { validateContactOnNetwork } from '../shared/address-validation'
import { isEnsName } from '../shared/ens'
import { resolveEnsContact } from './addressbook-ens'
import { previewCertificationEntries, selectCertificationContacts } from './addressbook-clearsign'
import { singleFlight } from './single-flight'
import { createSolanaPendingStore } from './solana-pending-store'
import { solanaRpc as readSolanaSendRpc, withFreshBlockhash } from './solana-effects'
import { createSolanaSubmissions, solanaSendIdentity, readSolanaSignatureStatus, solanaTxSignature, SolanaSubmissionUnknownError } from './solana-submission'
import { retainHeldSplTokens } from '../shared/solana-retain'
import { DEFAULT_SOLANA_RPC_ENDPOINT } from './solana-alt'
import { PasswordBank } from './password-bank'
import { savePasswordBackup } from './password-backup'
import { secretClipboard } from './secret-clipboard'
import { withKeepKeyFido, readStatus, runReset, waitForReplug } from './passkeys'
import { setFidoPin, listPasskeys, deletePasskey } from './passkeys-manage'
import { resolveLabels, cleanLabel } from './passkey-labels'
import { passwordDeviceCipher, passwordWalletSelector, supportsDeviceCipher } from './password-device'
import { replaceEncryptedPasswordBank } from './password-bank-storage'

/**
 * hdwallet returns signature/pubkey fields as `Uint8Array | string`
 * depending on transport path. RPC clients want hex, so collapse the
 * union here. Used by the message-signing handlers; pre-existing
 * tx-signing handlers still inline the same pattern (left untouched).
 */
const bytesToHex = (v: Uint8Array | string): string =>
	v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v

function clearsignFingerprint(publicKey: Uint8Array): string {
	return createHash('sha256').update(Buffer.from(publicKey)).digest('hex').slice(0, 8)
}

function parseClearsignHex(value: string, field: string, expectedBytes?: number): Uint8Array {
	const normalized = String(value || '').trim().replace(/^0x/i, '').replace(/\s+/g, '')
	if (!normalized || normalized.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(normalized)) {
		throw new Error(`${field} must be even-length hexadecimal`)
	}
	const bytes = new Uint8Array(Buffer.from(normalized, 'hex'))
	if (expectedBytes !== undefined && bytes.length !== expectedBytes) {
		throw new Error(`${field} must be exactly ${expectedBytes} bytes`)
	}
	return bytes
}

import { createAlphaReviewController } from './alpha-review-controller'

function requireClearsignAdvancedMode(): void {
	if (getAdvancedModeEnabled() !== true) {
		throw new Error('ClearSign Studio requires AdvancedMode on the connected device')
	}
}

// Studio's third-party provider key: RAM-only, AdvancedMode-gated, zeroed on clear.
const providerKeySession = createProviderKeySession(requireClearsignAdvancedMode, undefined, () => engine.getDeviceState().deviceId)

function supportsAddressBookClearsignFirmware(): boolean {
	const version = engine.getDeviceState().firmwareVersion
	return Boolean(version && versionCompare(version, '7.16.0') >= 0)
}

function requireAddressBookClearsignFirmware(): void {
	if (!supportsAddressBookClearsignFirmware()) {
		throw new Error('Address Book ClearSign requires firmware 7.16.0 or newer')
	}
}

/**
 * Legacy 7.16 test builds with and without firmware #951 share a version.
 * Native certification separately requires capability 32. Offer EVM certification on
 * >= 7.16.0; the first attempt is the probe. If the device answers the way a
 * build without #951 does (isAddressBookCertifyUnsupported), remember it for
 * this device and this exact firmware image (its hash), so a reflash re-probes.
 */
function addressBookFirmwareKey(): string | undefined {
	const state = engine.getDeviceState()
	return state.deviceId && state.firmwareHash ? `${state.deviceId}:${state.firmwareHash}` : undefined
}

function addressBookCertifyUnsupported(): boolean {
	const key = addressBookFirmwareKey()
	return Boolean(key && getSetting('addressbook_clearsign_unsupported') === key)
}

const AUTHENTICATOR_SLOT_COUNT = 10
const broadcastOnce = singleFlight<{ txid: string; addressBookEntryId?: string; recipientUnsaved?: boolean }>()
const solanaRpcEndpoint = () => getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT
// KEEPKEY-279: a signed Solana transfer is checked on chain before (re)submission
// and before a new transfer is built while an earlier one may still land.
function solanaSendScope(from?: string) {
	if (!from) throw new Error('Cannot check pending transfers without a Solana sender')
	// The signing public key scopes the same wallet across reconnects and replacement devices.
	return { chainId: 'solana', from, private: engine.isPassphraseWallet }
}
const solanaSubmissions = createSolanaSubmissions({
	store: createSolanaPendingStore(getDb),
	readStatus: signature => readSolanaSignatureStatus(signature, solanaRpcEndpoint()),
	checkBlockhash: async (hash, validSlot) => {
		const config = validSlot === undefined ? { commitment: 'confirmed' } : { commitment: 'finalized', minContextSlot: validSlot }
		const result = await readSolanaSendRpc(solanaRpcEndpoint(), 'isBlockhashValid', [hash, config])
		if (!Number.isSafeInteger(result?.context?.slot) || typeof result.value !== 'boolean') throw new Error('Invalid blockhash response')
		return { slot: result.context.slot, valid: result.value }
	},
})

function normalizeAuthenticatorLabel(value: unknown, field: string): string {
	const normalized = String(value || '').trim()
	if (!normalized) throw new Error(`${field} is required`)
	if (/[:\x00-\x1f\x7f]/.test(normalized)) {
		throw new Error(`${field} cannot contain a colon or control character`)
	}
	if (Buffer.byteLength(normalized, 'utf8') > 11) {
		throw new Error(`${field} is limited to 11 characters by the current firmware`)
	}
	return normalized
}

function normalizeAuthenticatorSecret(value: unknown): string {
	const normalized = String(value || '').toUpperCase().replace(/[\s-]+/g, '')
	if (!normalized) throw new Error('Authenticator secret is required')
	if (!/^[A-Z2-7]+={0,6}$/.test(normalized)) {
		throw new Error('Authenticator secret must be RFC 4648 Base32')
	}
	const unpadded = normalized.replace(/=+$/, '')
	const decodedBytes = Math.floor(unpadded.length * 5 / 8)
	if (decodedBytes < 16) throw new Error('Authenticator secret must contain at least 128 bits')
	if (decodedBytes > 20) throw new Error('Authenticator secret exceeds the firmware\'s 20-byte limit')
	return unpadded
}

function authenticatorErrorMessage(cause: unknown): string {
	if (cause instanceof Error) return cause.message
	if (typeof cause === 'string') return cause
	if (cause && typeof cause === 'object') {
		const value = cause as Record<string, unknown>
		for (const key of ['message', 'msg', 'error', 'reason']) {
			if (typeof value[key] === 'string') return value[key]
		}
		// hdwallet rejects device failures as an Event whose `message` field is
		// the protobuf's plain object (for example, message.message contains the
		// firmware's "Account not found" text).
		if (value.message && typeof value.message === 'object') {
			const nested = value.message as Record<string, unknown>
			for (const key of ['message', 'msg', 'error', 'reason']) {
				if (typeof nested[key] === 'string') return nested[key]
			}
		}
	}
	return String(cause)
}

async function settleAuthenticatorTransport(wallet: any): Promise<void> {
	// Legacy Authenticator lookups report an empty slot as Failure_ActionCancelled.
	// hdwallet intentionally propagates that failure to the next queued call, so
	// consume it with a harmless ping before allowing a mutation to begin.
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			await wallet.ping({ msg: 'authenticator-ready', passphrase: false })
			return
		} catch (cause) {
			if (attempt === 0 && /Action cancelled|Account not found/i.test(authenticatorErrorMessage(cause))) continue
			throw cause
		}
	}
}

const _logSetup = prepareLogFile(process.platform, process.env, process.env.HOME || os.homedir())
const LOG_FILE = _logSetup.file

// Synchronous append-per-call. appendFileSync opens, writes, and closes the
// file on every call — slower than a held fd, but immune to fd-state weirdness
// in worker contexts and easier to reason about. Throughput is fine for our
// log volume (~10–100 lines/sec at peak boot).
//
// NOTE: an earlier attempt used fs.openSync + held fd + fs.writeSync, but the
// bundled context silently null'd the fd (still investigating root cause —
// possibly a Bun bundler interaction with the destructured fs namespace) and
// every log call became a no-op. appendFileSync is the boring reliable path.
function _writeLogSync(line: string): void {
  try {
    fs.appendFileSync(LOG_FILE, line)
  } catch {
    // If write fails (disk full, etc.), don't crash the app — drop the line.
  }
}

const _ts = () => new Date().toISOString()
const _fmt = (...args: any[]) => args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ')
const _origLog = console.log, _origInfo = console.info, _origWarn = console.warn, _origError = console.error
console.log = (...args: any[]) => { _writeLogSync(`[${_ts()}] ${_fmt(...args)}\n`); _origLog(...args) }
console.info = (...args: any[]) => { _writeLogSync(`[${_ts()}] INFO: ${_fmt(...args)}\n`); _origInfo(...args) }
console.warn = (...args: any[]) => { _writeLogSync(`[${_ts()}] WARN: ${_fmt(...args)}\n`); _origWarn(...args) }
console.error = (...args: any[]) => { _writeLogSync(`[${_ts()}] ERR: ${_fmt(...args)}\n`); _origError(...args) }
_writeLogSync(`\n=== New session: ${_ts()} ===\n`)
console.log(`[Boot] Log file: ${LOG_FILE}`)
for (const warning of _logSetup.warnings) console.warn(`[Boot] Log setup: ${warning}`)

// ── Boot environment dump ────────────────────────────────────────────────
// Capture the launch context so post-mortem analysis can distinguish between
// shell-launched (terminal, has TTY), Explorer-launched (no TTY, parent =
// explorer.exe), installer-launched (parent = setup .tmp), and dev launches
// (parent = bun/node). The "dies at Merged manifest only when launched from
// Explorer" class of bug is invisible without this.
try {
  const stdinTty = !!(process.stdin && (process.stdin as any).isTTY)
  const stdoutTty = !!(process.stdout && (process.stdout as any).isTTY)
  const stderrTty = !!(process.stderr && (process.stderr as any).isTTY)
  console.log(`[Boot] platform=${process.platform} arch=${process.arch} pid=${process.pid} ppid=${(process as any).ppid ?? 'unknown'}`)
  console.log(`[Boot] cwd=${process.cwd()}`)
  console.log(`[Boot] argv=${JSON.stringify(process.argv)}`)
  console.log(`[Boot] stdio: stdin.isTTY=${stdinTty} stdout.isTTY=${stdoutTty} stderr.isTTY=${stderrTty}`)
  console.log(`[Boot] env: PATH.length=${(process.env.PATH || '').length} LANG=${process.env.LANG || ''} LC_ALL=${process.env.LC_ALL || ''}`)
  if (process.platform === 'win32') {
    console.log(`[Boot] win: USERNAME=${process.env.USERNAME || ''} SESSIONNAME=${process.env.SESSIONNAME || ''} APPDATA=${process.env.APPDATA || ''} LOCALAPPDATA=${process.env.LOCALAPPDATA || ''}`)
  }
} catch (err: any) {
  console.warn(`[Boot] Failed to dump boot environment: ${err?.message || err}`)
}

import Electrobun, { BrowserView, BrowserWindow, Updater, Utils, ApplicationMenu, Screen } from "electrobun/main"
import { closeWindowMenuItem, focusMainWindow, quitMenuItem, wireAppQuit, wireMainWindowHide } from "./app-quit"
import { backendText } from './i18n'
import { supportedLanguage } from '../mainview/i18n/languages'
import { validNumberLocale } from '../shared/locale'
import pkg from "../../package.json"

// ── Global error handlers (MUST be first — prevents silent crashes) ──
// Register before any top-level-await-capable import can throw; early failures
// would otherwise die silently. The RPC forwarder is installed later (after
// defineRPC()) via sendFatal — until then, the UI only gets the console log.
type FatalSource = 'uncaught-exception' | 'unhandled-rejection'
let sendFatal: (source: FatalSource, err: unknown) => void = (source, err) => {
	const msg = (err as any)?.message ?? String(err)
	console.error(`[Vault] FATAL (${source}) [rpc not ready]: ${msg}`)
}
process.on('uncaughtException', (err) => {
	console.error('[Vault] UNCAUGHT EXCEPTION:', err)
	try { sendFatal('uncaught-exception', err) } catch {}
})
process.on('unhandledRejection', (reason) => {
	// Suppress noise from pioneer-client's internal 60s timer (customHttpClient) racing
	// against our withTimeout(45s). The promise is always handled — this is a Bun timing
	// artifact where the rejection registers before the .catch() propagates.
	const msg = (reason as any)?.message || String(reason)
	if (msg === 'Request timed out') return
	console.error('[Vault] UNHANDLED REJECTION:', reason)
	try { sendFatal('unhandled-rejection', reason) } catch {}
})

import { publicKeyScriptType } from './wallet-result'
import { EngineController, withTimeout } from "./engine-controller"
import { mergeUnconfirmedOwnerBalance } from '../shared/evm-owner-balance'
import { gateDeviceRpc } from "./device-rpc"
import { backgroundDeviceRead, deviceOperationContext } from './device-operation'
import { restRequest } from "./device-gate"
import { buildSupportReport, formatSupportReport, SupportUsbChecks } from './support-report'
import { supportReportSchema } from '../shared/support-report-schema'
import { runUsbDiagnostic as runUsbDiagnosticProbe } from "./windows-usb-probe"
import { startRestApi, clearFeaturesCache, setUiActive, uiHeartbeat, MONERO_NOT_IN_BUILD, type RestApiCallbacks } from "./rest-api"
import { supportsMoneroSigning } from "../shared/monero-capability"
import { desktopRestStartDeps, startRestApiOrReport } from "./rest-api-startup"
import { instanceSocketPath, startupInstanceGate } from "./single-instance"
import { signSolanaWireTransaction } from "./solana-signing"
import { NativeSolanaSends } from "./solana-native-send"
import { signSolanaTwoStep, solanaTwoStepAvailable, verifySolanaLifetime } from "./solana-two-step"
import { AuthStore, HttpError } from "./auth"
import { txBuildParams } from "./rest-tx-build"
import { cachedPioneerEvmReadSupport, ensurePioneerQueryKeyRegistered, getPioneer, getPioneerApiBase, resetPioneer, setPioneerOffline, DEFAULT_API_BASE, getQueryKey as getPioneerQueryKey } from "./pioneer"
import { setBtcBackendOffline, setBtcNodeConfig, setBtcNodeDeviceEligible, setBtcNodeWatchOnlyEligible, isBtcNodeActive, getBtcBackend, getWatchOnlyBtcBackend, getPsbtBroadcastRoute, broadcastBtcTx } from "./btc-backend"
import { MAGI_SWAPS, PASSWORD_BANK_ROTATION, FILE_VAULT, isBitcoinOnlyVariant } from "../shared/flags"
import { createFileVault } from './file-vault'
import { fitWindowFrame } from "../shared/window-frame"
import { bitcoinOnlyActivityList, bitcoinOnlyAddressBookHistoryList, bitcoinOnlyBalanceList, bitcoinOnlyChainList, bitcoinOnlyLedgerJournalList, bitcoinOnlyLedgerSummaryList, bitcoinOnlyPendingSigningRejection, bitcoinOnlyReportAllowed, bitcoinOnlyWatchOnlyScope, enforceBitcoinOnlyRpcBoundary } from "./bitcoin-only-boundary"
import { assertOnline } from "./offline-policy"
import { setPerfTelemetryOffline } from "./perf-telemetry"
import { createUiWatchdog } from "./ui-watchdog"
import { fetchDefiPositions } from "./zerion"
import { loadSupportedChains } from "../shared/swap-support-matrix"
import { PioneerSocket } from "./pioneer-socket"
import { lookupHiveAccount, hiveAccountCreationFee } from "./hive-chain"
import { HIVE_KEY_DISPLAY_FIRMWARE_ERROR } from "../shared/hive-onboarding"
import { createActiveWalletWatch, refreshWatchedChain, type OwnedWatch } from "./active-wallet-watch"
import { createDurableWalletMonitor, type DurableMonitorSession } from "./durable-wallet-monitor"
import { createWalletMonitorRegistry } from "./wallet-monitor-registry"
import { isActivePioneerServer, normalizePioneerServer } from "../shared/pioneer-server"
import { createPioneerServerSwitch } from "./pioneer-server-switch"
import { startEventStream, stopEventStream, type AddressEntry, type StreamEvent } from "./event-stream"
import { pioneerSupportsDurableWalletMonitoring } from "../shared/pioneer-event-capabilities"
import { rebuildActivityHistory, clearHistoryQueryCache, partialHistoryMessage, type BtcFlowContinuationJob } from "./activity-history"
import { btcFlowMissingSummary, continueBtcFlows, createBtcFlowContinuations, walletOwnershipXpubs } from "./btc-history-flow"
import { isHistoryScanChain } from "./history-scan-eligibility"
import { AUDIT_ADDRESS_LOOKUP_TIMEOUT_MS, assertAuditFind, auditAddressCovered, auditUtxoAccount, deriveUtxoKeys, refreshedAccount, trackUtxoKeys, verifiedBitcoinAddressBalance } from './audit-utxo'
import { assertPioneerSuccess } from './btc-backend/normalize'
import { watchOnlyPortfolioKeys, watchOnlyNativeBalances, watchOnlyNodeBalances, confirmedPortfolioNativeMatches, utxoNetworkFault, trackedUtxoScriptPaths } from './watch-only-portfolio'
import { cachedHistoryQueries, watchOnlyWalletScope, watchOnlyBitcoinScope } from './watch-only-history'
import { createTxWatch, MAX_WATCH_MS, UNSEEN_GIVE_UP_MS } from "./tx-watch"
import { pendingUtxos } from "./txbuilder/pending-utxos"
import { createTokenChangeRescan } from "./token-change-rescan"
import { activityBalanceTarget, createPostTxBalanceRefresh, sameBalanceRefreshScope, type BalanceRefreshScope } from "./post-tx-balance"
import { getRequiredConfs } from "../shared/confirmations"
import { addSessionActivity, getSessionActivity, clearSessionActivity } from "./session-activity"
import { buildTx, broadcastTx, canonicalizeTronTokenCaip, tronWalletFetch } from "./txbuilder"
import { readFailedAccountTxs } from "./txbuilder/confirm-account-tx"
import { createFailedTxNotifier } from "./failed-tx-notice"
import { signUtxoTx, configureZcashNu7WalletAuthorizer } from './txbuilder/zcash-transparent'
import { isQualifiedNu7AlphaEmulator } from './zcash-nu7-emulator'
import { isAdmittedNu7PhysicalAlpha } from './zcash-nu7-physical'
import { reviewedBundledEmulatorSourceSha256 } from './emulator-signed-provenance'
import { preflightNu7DeviceRpc, requiresNu7DeviceRpc, rejectUnsupportedZcashSweep } from './zcash-nu7-admission'
import { requireZcashNu7Builder } from './zcash-nu7-binary'
import { zcashNu7SupportError, ZCASH_NU7_MIN_FIRMWARE } from '../shared/zcash-nu7'
import { EmulatorTransportDelegate } from './emulator-transport'
import { buildCosmosStakingTx, buildCosmosNameRegTx } from "./txbuilder/cosmos"
import { readPioneerTokenBalance } from "./txbuilder/evm"
import { initializeOrchardFromDevice, exportOrchardFvk, scanOrchardNotes, getShieldedBalance, sendShielded, ensureFvkLoaded, displayOrchardAddressOnDevice, setFvkDiskAllowed, rememberedOrchardFvk } from "./txbuilder/zcash-shielded"
import { ownZcashUnifiedAddress } from "./zcash-own-address"
import { inFlightShielded } from "../shared/zcash-pending"
import { setMoneroEmulatorEnabled, listEmulatorBuilds } from "./emulator-library"
import { createMoneroVault, moneroDisabledStatus, moneroHiddenWalletStatus } from "./monero-vault"
import { createMoneroFailoverVault } from "./monero-remote-failover"
import { assertMoneroStandardWallet, moneroHiddenWallet } from "../shared/monero-wallet-policy"
import { createMoneroWatchStore } from "./monero-watch-store"
import { createMoneroCoreVerifier } from "./monero-device-signing"
import { REVIEWED_MONERO_SIGNING_SHA256 } from "./monero-emulator"
import { startMoneroSidecar, stopMoneroSidecar } from "./monero-sidecar"
import { MONERO_ERRORS } from "../shared/monero-errors"
import { createMoneroNodeManager } from './monero-node'
import { MONERO_LOCAL_URL, moneroNodeMode } from '../shared/monero-node'
import { checkMoneroNode, storedRestoreHeight, suggestRestoreHeight, validateMoneroNode } from "./monero-settings"
import { createFilePendingStore } from "./monero-pending"
import { findZcashCliBinary, isSidecarReady, startSidecar, stopSidecar, wipeSidecarWalletDb, hasFvkLoaded, getCachedFvk, onScanProgress, getScanState, beginZcashSend, endZcashSend, isZcashSendInFlight } from "./zcash-sidecar"
import { CHAINS, customChainToChainDef, isChainSupported, hiveRolePath, btcTaprootSupported, findChainByNetwork, isStaleHyperliquidMetadata, btcAccountPath, zcashTransparentReceivePath, ownUtxoLabel } from "../shared/chains"
import { firmwareShowsFullHiveKeys, versionCompare } from "../shared/firmware-versions"
import { supportsZcashPrivacyBuild } from "./zcash-capability"
import type { ChainDef } from "../shared/chains"
import { assertAccountIndex, isPathElement } from "../shared/bip32-account"
import { accountNumber, chainAtPath, hasPathAccounts, nextAccountPath, parseAccountPath, rowAt } from "../shared/chain-accounts"
import { addAccount, addedAccounts, chainAccounts, clearHiddenAccounts, removeAccount, sumAccounts, type AccountOwner } from "./chain-accounts"
import { BtcAccountManager, cachedBtcAccountSource, saveBtcAccountXpubs } from "./btc-accounts"
import { alreadySigned, analyze as analyzePsbt, deriveAddress as deriveBtcAddress, feeFromPrevTxs, finalizeSigned, parseForBroadcast, toSignTx, type BtcPsbtScriptType, type PsbtAnalysis } from "./btc-psbt/psbt"
import { accountPathFromXpub, formatPath, masterFingerprintFromDepth1Xpub, toSlip132, toStandardXpub, writeElectrumWallet } from "./btc-psbt/codec"
import {parseMultisigPolicy,deriveMultisig,type MultisigPolicy} from './btc-psbt/multisig-policy'
import {analyzeMultisig,matchesMultisigPolicy,isMultisigPsbt,multisigToSignTx,applyMultisigSignatures,type MultisigAnalysis} from './btc-psbt/multisig-cosign'
import {readMultisigCosigner,readMultisigFingerprint,matchMultisigDevice,verifyMultisigPolicy} from './btc-psbt/multisig-device'
import {MultisigFeature,hasMultisigSigningData,gateMultisigRpc} from './btc-psbt/multisig-feature'
import {MultisigRegistry,type SavedMultisigPolicy} from './btc-psbt/multisig-registry'
import type {MultisigPolicyPreview} from '../shared/multisig-policy'
import { writePublicWallet } from "./btc-psbt/public-wallet"
import { parseWatchOnlyImport } from "./btc-psbt/watch-only-import"
import { buildWatchOnlyPsbt } from "./btc-psbt/watch-only-build"
import { unwrapUtxoDiscoveryKey, utxoDiscoveryKey } from "./btc-backend/types"
import { marketPriceUsd } from "../shared/market-price"
import { EvmAddressManager, evmAddressPath } from "./evm-addresses"
import { shouldResetManagersOnReady, nextReadyDeviceId } from "../shared/device-switch"
import { isManagerSeedStale } from "../shared/seed-reconcile"
import { WalletConnectManager } from "./walletconnect"
import { auditUnknownClearSignShape, setClearSignAuditGate } from "./clearsign-live-auditor"
import { observeVaultRpcSignature, protectSwapSignature, recordVaultRpcEvmCall, recordVaultRpcSolanaTransaction, type VaultRpcObservationContext, type VaultRpcSigner } from "./clearsign-native"
import { summarizeClearSignObservations, classifyEffectExposure, observeEvmCall, observeEvmTypedData, observeMalformedSolanaTransaction, observeSolanaTransaction } from "./clearsign-observation"
import { getClearSignProtectionCaseStudies } from "./clearsign-case-studies"
import { getEvmSimulationEndpoint, getEvmSimulationRpcUrls } from "./evm-simulation-config"
import { addContractFacts } from "./contract-facts"
import { applyTypedDataSigningGate, attachSafeCallPreviews, normalizeEvmChainId } from "./evm-signing-preview"
import { decodeEIP712 } from "./eip712-decoder"
import { withoutErc7730TypedDescription } from "./evm-presign-report"
import { attachSafeMessagePreimage } from "./safe-message-preimage"
import { initNftTables, readNfts, saveScan, addManualNft, removeManualNft, readImage, saveImage, gatewayScan, gatewayImage, parseNftId, nftKey, type NftCard } from "./nfts"
import { NFT_ERRORS } from "../shared/nfts"
import { listDashboards, createDashboard, renameDashboard, deleteDashboard, savedDeviceLabel, listDashboardTiles, saveDashboardTile, deleteDashboardTile, reorderDashboardTiles, initDb, getDb, factoryResetDb, getCustomTokens, saveLocalTokenBalance, loadLocalTokenBalances, addCustomToken as dbAddCustomToken, removeCustomToken as dbRemoveCustomToken, setCustomTokenIcon as dbSetCustomTokenIcon, getCustomChains, addCustomChainDb, removeCustomChainDb, getSetting, setSetting, setTokenVisibility as dbSetTokenVisibility, setTokenName as dbSetTokenName, withTokenName, getAllTokenNames, removeTokenVisibility as dbRemoveTokenVisibility, getAllTokenVisibility, insertApiLog, getApiLogs, clearApiLogs, setCachedBalances, getCachedBalances, updateCachedBalance, markBalanceTx, clearBalances, deleteCachedChainBalance, saveCachedPubkey, getLatestDeviceSnapshot, getCachedPubkeys, saveReport, getReportsList, getReportById, deleteReport, reportExists, getSwapHistory, getSwapHistoryStats, getSwapHistoryByTxid, getBip85Seeds, saveBip85Seed, deleteBip85Seed, clearCachedPubkeys, getRecentActivityFromLog, dismissActivity, getPioneerServers, addPioneerServerDb, removePioneerServerDb, syncOwnAddressBook, recordOutbound, getAddressBookList, updateAddressBookEntry, deleteAddressBookEntry, getAddressBookHistory, getDeviceLabelMap, getBalancesForOwnSeed, addExternalEntry, matchAddressBook, insertClearSignEvent, getClearSignEvents, insertClearSignObservation, finalizeClearSignObservation, authenticateClearSignObservation, refuseClearSignObservationDefinition, getClearSignCoverageSummary, getClearSignAuditJobs, enqueueClearSignAuditDemand, getSignedTxReview, setDeviceMasterFingerprint, getDeviceSnapshotById, getAllDeviceSnapshots, saveImportedWatchOnlyWallet, setImportedWalletVerified, markApiLogTxFailed } from "./db"
import { lookupEvmTx, recordSignedEvmTx, txDetails, walletBook } from "./signed-tx-review"
import { getCentralAssetAuditHistory, getCentralClearSignStatus, getCentralContractAudit, submitCentralAssetReview, submitCentralContractReview } from './clearsign-central-client'
import { buildCentralAssetReview, buildCentralContractReview } from './clearsign-central-review'
import { getConfiguredReviewerIdentity, signCentralReview } from './clearsign-review-signer-client'
import type { OwnAddressSeed } from "./db"
import { rectifyWallet, getLedgerSummary, getLedgerJournals } from "./ledger"
import { generateReport, reportToPdfBuffer, reportToCsv } from "./reports"
import bs58 from "bs58"
import { startAudit, startBtcScan, getAudit, getAuditBtcRaw, getAuditEntry, dismissAudit, markAuditsStale, type AuditDeps } from "./audit-engine"
import { chainSupportsDeepScan, chainSupportsLevelScan, chainLevelPath, deriveAddressParams, extractAddress, parseNativeScanResult, parseEvmScanResult, supportsDgbTaproot, utxoAccountScriptPaths, explorerAddressUrl, pathToBip32, parseBip32Path } from "./chain-scan"
import { btcPairingEntries, utxoPairingEntries, evmPairingEntries, type UtxoXpub } from "./pairing-pubkeys"
import { extractTransactionsFromReport, toCoinTrackerCsv, toZenLedgerCsv } from "./tax-export"
import { assetData as discoveryAssetData } from "@pioneer-platform/pioneer-discovery"
import { prioritizeExtraContracts, type PortfolioExtraContract } from "./portfolio-extra-contracts"
import { buildSolanaSchema, inspectSolanaSchema } from "./clearsign-studio"
import { resolvePromotedEvmArtifact, resolvePromotedSolanaArtifact } from "./clearsign-artifact-resolver"
import { resolveEvmSchema } from "./evm-schema-registry"
import { resolveErc7730ForCall, SAFE_REFUSED_MESSAGE, safeRefusalStops, signWithErc7730Fallback, withErc7730TypedData } from "./erc7730-resolver"
import { attachSafeProxyWarnings } from "./safe-proxy-check"
import { signTypedDataWithFeatures } from "./typed-data-sign"
import { requestClearSignReview } from "./clearsign-review"
import { trustRuntimeSigner, type RuntimeEvmSigner } from "./evm-runtime-metadata"
import { addClearSignProvider, listClearSignProviders, removeClearSignProvider, resolveProviderTxMetadata, seedClearSignProviderFromEnv } from "./clearsign-providers"
import { supportsCertifiedClearSign } from "./solana-certified-policy"
import { configureProductionRootTrust } from "../shared/certified-evm-envelope"
import { emulatorClearSignTestRoot } from "./emulator-library"
import { emulatorDeclaredClearSignRoot, emulatorReadsClearSignTestRoot, getLoadedEmulatorLibPath, getLoadedEmulatorLibrarySha256, getEmulatorInstance } from "./emulator"
import { DEFAULT_CLEARSIGN_SERVICE_URL } from "./solana-certified-registry"
import { createRpcAltFetcher } from "./solana-alt"
import { createProviderKeySession } from "./clearsign-provider-session"
import { buildProviderBundle, buildStudioEvmSchema, parseProviderBundle, providerBundleFileName, uniqueFilePath } from "./clearsign-studio-evm"
import { ethRpc, getTokenMetadata, broadcastEvmTx, verifyEvmSigner, ethCall, ethGetCode, hasContractCode, getEvmGasPrice, getEvmNonce, getEvmBalance, waitForTxReceipt } from "./evm-rpc"
import { evmSourceForChain, pioneerEvmRpc } from "./pioneer-evm"
import { SafeMultisigService, inspectBaseSafe } from './safe-multisig'
import { safeTransactionService } from './safe-transaction-service'
import { VaultImportService } from './vault-import'
import { VaultPortfolioService } from './vault-portfolio'
import { requireVaultAsset, assertVaultControlSnapshot, type VaultAssetRequest, type VaultAssetAccount } from '../shared/vault-asset-account'
import { linkedVaultIds, vaultsForWallet, type VaultWalletKey } from '../shared/vault-wallet-links'
import { utils as evmUtils } from 'ethers'
import { VaultAddressBook, certifiableAddressBookEntries } from './vault-addressbook'
import { assertVaultDestination, safeVaultIdentity, safeAccountFromVault, bitcoinVaultIdentity, type VaultIdentity } from '../shared/vault-identity'
import { deviceErrorMessage } from "../shared/device-error"
import type { BtcBroadcastReview, BtcPsbtReview, BtcWatchOnlyAccounts, BtcWatchOnlyImport, BtcWatchOnlyPsbt, BtcWatchOnlyReceive, ChainBalance, TokenBalance, CustomToken, SigningRequestInfo, ApiLogEntry, PioneerChainInfo, EvmAddressSet, EvmAddressChainBalance, Bip85SeedMeta, StakingPosition, SwapAsset, AuditToken, DefiPosition, RecentActivity, ClearSignEvent, ClearSignSolanaSchemaArtifact } from "../shared/types"
import type { VaultRPCSchema } from "../shared/rpc-schema"
import type { WipeReason } from "../shared/flash-wipe"
import { collectAndAnalyzeWithGate, MAX_CHUNK_BYTES } from "./rng-audit"
import { withoutCallerErc7730 } from '../shared/erc7730-support'
import { recordReviewCard, recordReviewCardText, reviewTapeRecording } from './test-review-tape'
import { SigningReviewSessions } from "./signing-review-session"
import { ADDRESS_BOOK_CERTIFY_UNSUPPORTED, ALL_CHAIN_CONTACT_CAPABILITY, buildCertificationRequest, certificateForDevice, certificateNeedsRecertify, contactProofAllowed, buildContactProof, CONTACT_DESTINATION, evmRecipient, isAddressBookCertifyUnsupported, signWithContactProofAck, type AddressBookCertification } from "./addressbook-clearsign"

// L3 fix: withTimeout imported from engine-controller (was duplicated here)
const PIONEER_TIMEOUT_MS = 60_000
const PIONEER_PORTFOLIO_CHUNK_SIZE = 8
const PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS = 45_000
const PIONEER_PORTFOLIO_MAX_CONCURRENCY = 4
const PIONEER_PORTFOLIO_TOTAL_TIMEOUT_MS = 120_000

function getPioneerPortfolioErrorMessage(err: any): string {
	const fields = err?.response?.body?.fields || err?.responseError?.fields
	const extraContractsMessage = fields?.['body.extraContracts']?.message
	const responseMessage = err?.response?.body?.message || err?.responseError?.message
	const responseText = typeof err?.response?.text === 'string'
		? err.response.text
		: typeof err?.response?.data === 'string'
			? err.response.data
			: ''
	return extraContractsMessage || responseMessage || responseText || err?.message || String(err)
}

function isExtraContractsSchemaError(err: any): boolean {
	const msg = getPioneerPortfolioErrorMessage(err)
	const responseText = typeof err?.response?.text === 'string' ? err.response.text : ''
	const haystack = `${msg} ${responseText}`.toLowerCase()
	return haystack.includes('extracontracts') && (haystack.includes('excess property') || haystack.includes('not allowed'))
}

function chunkArray<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = []
	for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
	return chunks
}

async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length)
	let nextIndex = 0
	const workerCount = Math.min(Math.max(1, concurrency), items.length)
	const workers = Array.from({ length: workerCount }, async () => {
		while (true) {
			const index = nextIndex++
			if (index >= items.length) return
			results[index] = await fn(items[index], index)
		}
	})
	await Promise.all(workers)
	return results
}

interface PortfolioMeta {
	degraded: boolean
	degradedCount: number
	failures: Array<{ caip: string; reason: string; scope?: string }>
	staleChains: Array<{ caip: string; pubkey: string; ageMs: number; fetchedAtISO: string }>
	/** Token-only failures off ETH/Base: not a fault; the chain keeps its last known tokens. */
	quietTokenFailures?: Array<{ caip: string; reason: string; scope?: string }>
}

// Server-side DeFi position shape from GetPortfolioBalances (includeDefi=true).
// Shape mirrors DefiPositionEntry in pioneer-server's balance.controller.ts.
interface ServerDefiPosition {
	/** One position of several in the same protocol (e.g. each Meteora position NFT). */
	groupId?: string
	illiquid?: boolean
	indicativeValueUsd?: number
	pubkey: string
	protocol: string
	displayName: string
	label?: string
	type?: string
	metaType?: string | null
	appTokenAddress?: string
	balance?: string | number
	symbol?: string
	network: string
	networkId: string
	balanceUsd: number
	icon?: string
	// Per-token amount/symbol/USD when the server reports it. Older servers may
	// only include {networkId, address, symbol}; balance/balanceUsd stay
	// undefined and the UI degrades to USD-only.
	tokens?: Array<{ networkId: string; address: string; symbol?: string; balance?: string | number; balanceUsd?: number }>
}

// defiPerPosition: one entry per position (e.g. each Meteora position NFT)
// instead of one total per protocol; servers that don't know it ignore it.
const DEFI_REQUEST = { includeDefi: true, defiPerPosition: true } as const

// Pioneer v1.3.115+ returns { balances, meta } where meta reports which chains
// served degraded (fresh fetch failed) or stale (>5min old cache) data. The old
// unwrap discarded meta entirely, so the vault could never explain a $0/stale row.
//
// v1.4+ also surfaces { defiPositions } when the request set includeDefi=true.
// We return null (not []) when the field is absent so callers can distinguish
// "DeFi wasn't requested" (and thus skip the merge step) from "no positions."
function unwrapPortfolioResponse(resp: any): {
	entries: any[];
	meta: PortfolioMeta | null;
	defiPositions: ServerDefiPosition[] | null;
} {
	const rawData = resp?.data?.data || resp?.data || {}
	const entries = rawData.balances || (Array.isArray(rawData) ? rawData : [])
	const meta: PortfolioMeta | null = rawData.meta ? quietTokenOnlyFailures(rawData.meta) : null
	const defiPositions: ServerDefiPosition[] | null = Array.isArray(rawData.defiPositions) ? rawData.defiPositions : null
	return { entries, meta, defiPositions }
}

// Native balance for a single derived address on ANY family, via the
// cross-family GetPortfolioBalances path (what the dashboard uses for every
// chain). Replaces the audit's former GetBalanceAddressByNetwork calls, which
// were EVM-only (route /evm/balance → ETH JSON-RPC) and 500'd for any non-EVM
// networkId (bip122/cosmos/ripple), so BTC/DOGE/XRP/Cosmos balances read 0.
// Patient retry for audit balance lookups: a transient Pioneer blip must not
// surface as "couldn't verify" — only claim the API is down after it failed
// repeatedly over a real window. 5 attempts, 30s between failures.
const AUDIT_BALANCE_ATTEMPTS = 5
const AUDIT_BALANCE_RETRY_MS = 30_000
async function auditPatientFetch<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastErr: any
  for (let attempt = 1; attempt <= AUDIT_BALANCE_ATTEMPTS; attempt++) {
    try {
      return await withTimeout(fn(), PIONEER_TIMEOUT_MS, label)
    } catch (e: any) {
      lastErr = e
      if (attempt < AUDIT_BALANCE_ATTEMPTS) {
        console.warn(`[audit] ${label} attempt ${attempt}/${AUDIT_BALANCE_ATTEMPTS} failed (${e?.message}) — retrying in ${AUDIT_BALANCE_RETRY_MS / 1000}s`)
        await new Promise(r => setTimeout(r, AUDIT_BALANCE_RETRY_MS))
      }
    }
  }
  throw lastErr
}

async function auditNativeBalance(
  chain: ChainDef,
  address: string,
): Promise<{ native: string; hasBalance: boolean; balanceError: boolean }> {
  try {
    const pioneer = await getPioneer()
    // degraded + nothing found = unverified, not a confident zero (honesty
    // rule) — treated as retryable so a transient upstream blip gets the same
    // patience as a thrown request.
    const { native, hasBalance } = await auditPatientFetch(`audit balance ${chain.id}`, async () => {
      const resp = await pioneer.GetPortfolioBalances({ pubkeys: [{ caip: chain.caip, pubkey: address }] }, { forceRefresh: true })
      const { entries, meta } = unwrapPortfolioResponse(resp)
      if (chain.id === 'bitcoin') {
        const verified = verifiedBitcoinAddressBalance(chain, address, { entries, meta })
        if (!verified) throw new Error('Bitcoin address balance unverified')
        return verified
      }
      const parsed = parseNativeScanResult(entries, chain.caip)
      if (!parsed.hasBalance && meta?.degraded) throw new Error('balance API degraded')
      return parsed
    })
    return { native, hasBalance, balanceError: false }
  } catch (e: any) {
    console.warn(`[audit] balance ${chain.id} failed: ${e?.message}`)
    return { native: chain.id === 'bitcoin' ? '' : '0', hasBalance: false, balanceError: true }
  }
}

// Balance for one derived address, EVM-token-aware. EVM addresses are read via
// GetPortfolioBalances + parseEvmScanResult so a token-only account ($0 native
// but e.g. $500 USDC) is surfaced as FUNDED — not a false "empty". Non-EVM falls
// back to the native-only path. The single shared entry point for every audit
// address scan (levels, known-paths grid, custom-path search) so they can't
// disagree the way the native-only path silently dropped token-only EVM funds.
async function auditBalanceForAddress(
  chain: ChainDef,
  address: string,
): Promise<{ native: string; hasBalance: boolean; balanceError: boolean; tokens?: AuditToken[] }> {
  if (chain.chainFamily !== 'evm') return await auditNativeBalance(chain, address)
  try {
    const pioneer = await getPioneer()
    // GetPortfolioBalances can return 200 with DEGRADED data — for a single-caip
    // query meta.degraded means THIS chain's fresh fetch failed, so an empty
    // result is "couldn't verify", NOT a clean $0 (honesty rule). Degraded-empty
    // is retryable — same patience as a thrown request.
    const parsed = await auditPatientFetch(`audit EVM balance ${chain.id}`, async () => {
      const resp = await pioneer.GetPortfolioBalances({ pubkeys: [{ caip: chain.caip, pubkey: address }] }, { forceRefresh: true })
      const { entries, meta } = unwrapPortfolioResponse(resp)
      const p = parseEvmScanResult(entries)
      if (!p.hasBalance && meta?.degraded) throw new Error('balance API degraded')
      return p
    })
    return { native: parsed.native, hasBalance: parsed.hasBalance, balanceError: false, tokens: parsed.tokens.length ? parsed.tokens : undefined }
  } catch (e: any) {
    console.warn(`[audit] EVM balance ${chain.id} failed: ${e?.message}`)
    return { native: '0', hasBalance: false, balanceError: true }
  }
}

/** A watched address on the dashboard: any address, no device. Same request and spam rules as the wallet's own balances. */
const readAddressPortfolio = createAddressPortfolioReader(async (networkId, address) => {
	const chains = addressChains(networkId, getAllChains())
	if (!chains.length) throw new Error('This network is not supported')
	const pioneer = await getPioneer()
	const snapshots = await mapWithConcurrency(chunkArray(chains, PIONEER_PORTFOLIO_CHUNK_SIZE), PIONEER_PORTFOLIO_MAX_CONCURRENCY, async (chunk): Promise<AddressSnapshot> => {
		try {
			const resp = await withTimeout(pioneer.GetPortfolioBalances({ pubkeys: chunk.map(c => ({ caip: c.caip, pubkey: address })), ...DEFI_REQUEST, ...paidProviderRefreshOptions('manual') }), PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS, 'address portfolio')
			const { entries, meta, defiPositions } = unwrapPortfolioResponse(resp)
			return { entries, defi: defiPositions ?? [], failed: !!(meta?.degraded || meta?.failures?.length) }
		} catch (err: any) {
			console.warn('[addressPortfolio] read failed:', err?.message || err)
			return { entries: [], defi: [], failed: true }
		}
	})
	if (snapshots.every(s => s.failed && !s.entries.length)) throw new Error('Could not read this address')
	return buildAddressPortfolio(chains, snapshots, parseTokenEntry, isTokenEntry, getAllTokenVisibility(), Date.now())
})

function mergeMetas(metas: PortfolioMeta[]): PortfolioMeta {
	return {
		degraded: metas.some(m => m.degraded),
		degradedCount: metas.reduce((n, m) => n + (m.degradedCount || 0), 0),
		failures: metas.flatMap(m => m.failures || []),
		staleChains: metas.flatMap(m => m.staleChains || []),
		quietTokenFailures: metas.flatMap(m => m.quietTokenFailures || []),
	}
}

// ── Shared portfolio-entry parsing ──────────────────────────────────────────
// Single source of truth for the leaf logic that getBalances (bulk/dashboard),
// getBalance (single-chain/asset page) and refreshWatchOnlyBalances all need.
// These used to be hand-mirrored copies that drifted — the missing publicKey
// derive fallback broke every single-chain Hive refresh, the token regex lost
// denom|bank (TCY/RUJI), and getBalance dropped response meta entirely. Keep
// the leaves here so the paths cannot diverge again.

// Contract id from a CAIP-19 asset path:
//   ERC-20: "eip155:1/erc20:0xdac17..." → "0xdac17..."
//   SPL:    "solana:5eykt4.../spl:TokenMint..." → "TokenMint..."
//   TRC-20: "tron:27Lqcw/trc20:T..." → "T..."
//   denom:  "cosmos:thorchain-mainnet-v1/denom:tcy" → "tcy" (cosmos bank denom)
const CONTRACT_CAIP_RE = /\/(erc20|spl|trc20|token|denom|bank):([^\s]+)/

// A Pioneer portfolio entry is a token when its CAIP asset path isn't a native
// slip44/native id, or when the server explicitly types it as one.
function isTokenEntry(entry: any): boolean {
	const caipPath = ((entry.caip || '').split('/')[1]) || ''
	const isTokenByCaip = !!caipPath && !caipPath.startsWith('slip44:') && !caipPath.startsWith('native:')
	const isTokenByType = entry.type === 'token' || (entry.isNative === false && !!entry.contract)
	return isTokenByCaip || isTokenByType
}

/* Restore the canonical casing of a CAIP's network part.
 *
 * Pioneer lowercases the network id on token CAIPs, but Solana and Tron
 * network ids are base58 and case-SENSITIVE. The damaged CAIP then flows
 * everywhere it is used as a key — most visibly the icon URL, which is
 * base64(caip), so USDT-on-Solana 403s on the CDN while the correctly-cased
 * key serves fine. Map any case-insensitive match back onto the chain's own
 * spelling; leave anything unrecognised untouched. EVM ids are digits, so
 * this is a no-op for them. */
let canonicalNetworkIds: Map<string, string> | null = null
function canonicalizeCaipNetwork(caip: string): string {
	if (!caip) return caip
	const slash = caip.indexOf('/')
	if (slash < 0) return caip
	const prefix = caip.slice(0, slash)
	if (!canonicalNetworkIds) {
		canonicalNetworkIds = new Map(
			getAllChains().map(c => [c.networkId.toLowerCase(), c.networkId]),
		)
	}
	const canonical = canonicalNetworkIds.get(prefix.toLowerCase())
	return canonical && canonical !== prefix ? canonical + caip.slice(slash) : caip
}

function parseTokenEntry(tok: any): TokenBalance {
	const tokNetworkId = (tok.networkId || '').toLowerCase()
	const caip = canonicalizeTronTokenCaip(canonicalizeCaipNetwork(tok.caip || ''), tok.contract)
	const caipPrefix = ((tok.caip || '').split('/')[0]).toLowerCase()
	const contractMatch = caip.match(CONTRACT_CAIP_RE)
	return withTokenName({
		symbol: tok.symbol || '???',
		name: tok.name || tok.symbol || 'Unknown Token',
		balance: String(tok.balance ?? '0'),
		caip,
		contractAddress: contractMatch?.[2] || tok.contract || undefined,
		networkId: tokNetworkId || caipPrefix,
		icon: tok.icon || undefined,
		decimals: tok.decimals ?? tok.precision,
		type: tok.type || 'token',
		dataSource: tok.dataSource,
		...tokenPriceFields(tok),
	})
}

// Sum duplicates by normalized CAIP. EVM hex is case-insensitive (lowercase for
// the dedup key only — canonical caip on the object stays intact); Solana/Tron
// identifiers are case-sensitive, keep them exact. Pioneer can return the same
// token for multiple address indices — sum so value isn't underreported.
function dedupeTokensByCaip(tokens: TokenBalance[]): TokenBalance[] {
	const seen = new Map<string, TokenBalance>()
	for (const tok of tokens) {
		const key = normalizeAssetCaip(tok.caip)
		const existing = seen.get(key)
		if (!existing) {
			seen.set(key, { ...tok })
		} else {
			existing.balance = String(parseFloat(existing.balance) + parseFloat(tok.balance || '0'))
			existing.balanceUsd += tok.balanceUsd
		}
	}
	return [...seen.values()]
}

function mapServerDefiPosition(sp: ServerDefiPosition): DefiPosition {
	return {
		protocol: sp.protocol || null,
		displayName: sp.displayName,
		name: sp.label || sp.displayName || sp.protocol || 'DeFi Position',
		pubkey: sp.pubkey,
		type: sp.type,
		metaType: sp.metaType,
		appTokenAddress: sp.appTokenAddress,
		balance: sp.balance != null ? String(sp.balance) : undefined,
		symbol: sp.symbol,
		network: sp.network,
		networkId: sp.networkId,
		balanceUsd: Number(sp.balanceUsd) || 0,
		...(sp.illiquid === true && Number(sp.indicativeValueUsd) > 0 ? { illiquid: true, indicativeValueUsd: Number(sp.indicativeValueUsd) } : {}),
		icon: sp.icon,
		tokens: Array.isArray(sp.tokens) ? sp.tokens.map(t => ({
			networkId: t.networkId,
			address: String(t.address || '').toLowerCase(),
			symbol: t.symbol,
			balance: t.balance != null ? String(t.balance) : undefined,
			balanceUsd: typeof t.balanceUsd === 'number' ? t.balanceUsd : undefined,
		})).filter(t => !!t.address) : [],
	}
}

/** What this wallet last knew about its shielded ZEC, so a refresh that
 *  cannot read the sidecar (not verified yet, not started, offline, slow)
 *  shows the last balance instead of none. Keyed by device + seed, so it
 *  never shows on another wallet. `expected`: see ExpectedShielded. */
let hiddenZcashMemory: { key: string; value: ZcashBalanceMemory } | null = null
function zcashMemoryKey(): string | null {
	const scope = getWalletDbScope()
	return scope ? `zcash_balance_memory:${scope.walletId}` : null
}
function savedZcashMemory(): ZcashBalanceMemory | null {
	const key = zcashMemoryKey()
	if (!key) return null
	if (engine.isPassphraseWallet) return hiddenZcashMemory?.key === key ? { ...hiddenZcashMemory.value } : null
	try {
		const m = JSON.parse(getSetting(key) || 'null')
		if (m && typeof m.confirmed === 'number') {
			const memory = { pending: 0, expected: null, ...m }
			if (cachedShieldedAmounts(memory, Date.now())) return memory
		}
	} catch { /* unreadable: start over */ }
	return null
}
function readZcashMemory(): ZcashBalanceMemory {
	return savedZcashMemory() ?? { confirmed: 0, pending: 0, expected: null }
}
function writeZcashMemory(m: ZcashBalanceMemory): void {
	const key = zcashMemoryKey()
	if (!key) return
	if (engine.isPassphraseWallet) hiddenZcashMemory = { key, value: { ...m } }
	else setSetting(key, JSON.stringify(m))
}

// The receive header, privacy page and portfolio often refresh together.
// Share one verified read and never queue it behind a long native scan.
let shieldedRead: { epoch: number; key: string | null; result: Promise<ZcashShieldedBalance> } | null = null
async function refreshShieldedBalance(): Promise<ZcashShieldedBalance> {
	if (!hasFvkLoaded() || !zcashDeviceVerified) throw new Error('Zcash wallet verification is pending')
	const scan = getScanState()
	if (scan.scanning) throw new Error('Zcash scan in progress')
	if (scan.scanFailed) throw new Error('Zcash scan failed. Scan again to refresh the balance.')
	const epoch = activitySessionEpoch
	const key = zcashMemoryKey()
	if (shieldedRead?.epoch === epoch && shieldedRead.key === key) return shieldedRead.result
	// This is a local DB read. Retire a stalled read with the UI request
	// so the next refresh can try again without waiting for a scan timeout.
	const result = getShieldedBalance(10_000).then(live => {
		if (epoch !== activitySessionEpoch || key !== zcashMemoryKey() || !zcashDeviceVerified || !hasFvkLoaded()) {
			throw new Error('Zcash wallet changed during balance refresh')
		}
		const snapshot = reconcileShieldedBalance(live, savedZcashMemory(), Date.now())
		if (!snapshot) throw new Error('Shielded balance needs a completed scan')
		writeZcashMemory(snapshot.memory)
		return snapshot.balance
	})
	shieldedRead = { epoch, key, result }
	try { return await result } finally {
		if (shieldedRead?.result === result) shieldedRead = null
	}
}
/** Before a shield, send or unshield: anchor the expected total on what the
 *  wallet holds now (or already expects), before any note is marked spent. */
async function anchorExpectedShielded(): Promise<void> {
	const m = readZcashMemory()
	const scanned = await getShieldedBalance().then(b => b.confirmed).catch(() => m.confirmed + m.pending)
	m.expected = { total: inFlightShielded(m.expected, scanned, Date.now()).expected?.total ?? scanned, at: Date.now() }
	writeZcashMemory(m)
}
/** A broadcast moves the shielded total by deltaZat once it lands. */
function expectShieldedDelta(deltaZat: number): void {
	const m = readZcashMemory()
	if (!m.expected) return
	m.expected = { total: Math.max(0, m.expected.total + deltaZat), at: Date.now() }
	writeZcashMemory(m)
}

// An unshield pays our own transparent address, but the indexer lists UTXOs only once mined.
// Remember the broadcast so the public balance shows it as pending, not as 0, until it appears.
type PendingTransparent = { txid: string; to: string; value: number; at: number }
const PENDING_TRANSPARENT_TTL_MS = 3 * 60 * 60 * 1000 // ponytail: drop after 3h if the indexer never lists it
function pendingTransparentKey(): string | null {
	const scope = getWalletDbScope()
	return scope ? `zcash_pending_transparent:${scope.walletId}` : null
}
function readPendingTransparent(): PendingTransparent[] {
	const key = pendingTransparentKey()
	try { const v = key ? JSON.parse(getSetting(key) || '[]') : []; return Array.isArray(v) ? v : [] } catch { return [] }
}
function writePendingTransparent(list: PendingTransparent[]): void {
	const key = pendingTransparentKey()
	if (key) setSetting(key, JSON.stringify(list))
}
function rememberPendingTransparent(txid: string, to: string, value: number): void {
	writePendingTransparent([...readPendingTransparent(), { txid, to, value, at: Date.now() }])
}

/**
 * Shielded ZEC as a synthetic token to attach under native Zcash — the
 * dashboard renders it like an ERC20 sub-row. `balance` is the spendable
 * (confirmed) amount; `pendingBalance` is maturing notes plus value still in
 * flight (unscanned shields, unmined change), counted in balanceUsd so the
 * total never drops to zero mid-transaction.
 * Live values need the cached FVK PROVEN to belong to the connected device;
 * until then (or when the sidecar cannot answer) the wallet's last known
 * values are shown. Shared by getBalances and getBalance so a single-chain
 * zcash refresh can't wipe the shielded sub-row.
 */
async function fetchShieldedZecToken(zecPriceUsd: number): Promise<TokenBalance | null> {
	const epoch = activitySessionEpoch
	const key = zcashMemoryKey()
	let live: ZcashShieldedBalance | null = null
	const scan = getScanState()
	if (zcashPrivacyEnabled && hasFvkLoaded() && zcashDeviceVerified && !scan.scanning && !scan.scanFailed) {
		try {
			live = await Promise.race([
				refreshShieldedBalance(),
				new Promise<null>(r => setTimeout(() => r(null), 5000)),
			])
		} catch (e: any) {
			console.warn('[balances] Shielded balance fetch failed, showing last known:', e?.message || e)
		}
	} else if (zcashPrivacyEnabled && hasFvkLoaded()) {
		maybeStartBackgroundWalletVerification()
	}
	if (epoch !== activitySessionEpoch || key !== zcashMemoryKey()) return null
	const memory = savedZcashMemory()
	const amounts = live ? zcashShieldedAmounts(live) : cachedShieldedAmounts(memory, Date.now())
	if (!amounts || (!amounts.available && !amounts.pending)) return null
	if (zcashPrivacyEnabled && memory?.expected) schedulePostZcashTxRescans()
	const zecAmount = amounts.available / 1e8
	const pendingZec = amounts.pending / 1e8
	return {
		symbol: 'zZEC',
		name: 'Shielded ZEC',
		balance: zecAmount.toFixed(8),
		...(amounts.pending > 0 ? { pendingBalance: pendingZec.toFixed(8) } : {}),
		balanceUsd: (zecAmount + pendingZec) * zecPriceUsd,
		priceUsd: zecPriceUsd,
		caip: 'bip122:00040fe8ec8471911baa1db1266ea15d/orchard:shielded',
		contractAddress: 'orchard',
		networkId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
		decimals: 8,
		type: 'shielded',
	}
}


/**
 * Relabel Zcash pool-crossing txs in activity rows at read time. Blockbook
 * can't see shielded value, so for a shield tx it reports fee = inputs −
 * transparent outputs (inflated by the whole shielded amount) and often the
 * wrong direction. The sidecar knows which txids created Orchard notes for
 * us: a t-history row whose txid also created notes is a shield (has our
 * t-inputs, `from` set) or an unshield (no t-inputs, the note is change).
 * Never persisted — the DB keeps blockbook's raw view.
 */
async function relabelZcashShieldedRows(rows: RecentActivity[]): Promise<RecentActivity[]> {
	// Activity polls frequently. The serial sidecar cannot answer any of these
	// reads until the scan returns, by which time the callers have timed out.
	if (!zcashPrivacyEnabled || !hasFvkLoaded() || getScanState().scanning) return rows
	if (!rows.some(r => r.chainId === 'zcash' || r.chain === 'ZEC')) return rows
	let notes: Array<{ txid: string | null; value: number }>
	try {
		const { getZcashTransactions } = await import('./zcash-sidecar')
		notes = (await getZcashTransactions())?.transactions || []
	} catch { return rows } // sidecar not running — show blockbook's view unmodified
	// Index note values under both hex byte orders: the sidecar emits
	// lightwalletd's internal order while blockbook uses display order, and an
	// upstream keepkey-zcash fix may flip the sidecar to display order.
	const reverseHex = (h: string) => h.match(/../g)?.reverse().join('') ?? h
	const noteSumByTxid = new Map<string, number>()
	for (const n of notes) {
		if (!n.txid || n.txid.length !== 64) continue
		const t = n.txid.toLowerCase()
		noteSumByTxid.set(t, (noteSumByTxid.get(t) || 0) + n.value)
		const r = reverseHex(t)
		noteSumByTxid.set(r, (noteSumByTxid.get(r) || 0) + n.value)
	}
	if (noteSumByTxid.size === 0) return rows
	return rows.map(row => {
		if (row.chainId !== 'zcash' && row.chain !== 'ZEC') return row
		// Only fix blockbook-derived rows. Vault-recorded rows (source app/api,
		// incl. z→z sends whose change note would otherwise read as an unshield)
		// are already truthful — logZcashShieldedActivity wrote them.
		if (row.source !== 'scan') return row
		const noteSum = row.txid ? noteSumByTxid.get(row.txid.toLowerCase()) : undefined
		if (noteSum != null) {
			if (row.from) {
				// Shield: what entered the pool is the sum of notes we received;
				// scan-row amounts are base units (zatoshis).
				return { ...row, type: 'shield' as const, amount: String(noteSum), fee: undefined }
			}
			// Unshield with change: transparent amount is right; the scan fee is
			// garbage (blockbook can't see the shielded inputs).
			return { ...row, type: 'unshield' as const, fee: undefined }
		}
		// No note of ours in this tx, but a transparent receive with NO visible
		// sender can only come out of the shielded pool (every t→t tx has
		// inputs blockbook would report as `from`) — an unshield that left no
		// change note, e.g. a max-amount send to our own t-addr.
		if (row.type === 'receive' && !row.from) return { ...row, type: 'unshield' as const, fee: undefined }
		return row
	})
}

// ── Desktop update — open keepkey.com "update your app" page ──
// In-app auto-update is unreliable on both platforms:
// - macOS: zig-zstd has different CLI flags than zstd, stock macOS has no zstd
// - Windows: in-app exe download + spawn had process lock issues
// Both platforms now open the keepkey.com update page, which serves the correct
// download for the user's OS/arch and explains how to update.
const GITHUB_REPO = 'keepkey/keepkey-vault'
const UPDATE_PAGE = 'https://keepkey.com/update'
// Cached version from pre-release GitHub check (Updater.updateInfo() doesn't have it)
let pendingUpdateVersion: string | null = null
let pioneerSocket: PioneerSocket | null = null
let pioneerServerSwitching = false
// Debounce Pioneer push events per CAIP-2 network — rapid-fire tx events /
// per-confirmation re-fires coalesce into one refresh. Pending payload is kept
// so a replacement can merge (an 'incoming' must survive a confirmation update
// landing in its window). Module scope so the disconnect path can clear pending
// timers (a timer firing after unplug would trigger a getBalance that throws
// 'No device connected').
type PendingPush = { payload: { chain?: string; networkId?: string; address?: string; txid?: string; type?: 'incoming' | 'outgoing' | 'confirmed' }; timer: ReturnType<typeof setTimeout> }
const pioneerEventDebounce = new Map<string, PendingPush>()
function clearPioneerEventDebounce(): void {
	for (const p of pioneerEventDebounce.values()) clearTimeout(p.timer)
	pioneerEventDebounce.clear()
}
// The same tx reaches the vault on BOTH push legs (SSE watch-list + Pioneer
// socket). Dedup by txid so one deposit doesn't toast twice and trigger two
// forced device+Pioneer refetches. Checking marks: first caller wins.
const recentPushTxids = new Map<string, number>()
function txidRecentlyPushed(txid: string | undefined): boolean {
	if (!txid) return false
	const now = Date.now()
	for (const [k, exp] of recentPushTxids) { if (exp < now) recentPushTxids.delete(k) }
	if (recentPushTxids.has(txid)) return true
	recentPushTxids.set(txid, now + 15_000)
	return false
}
// True from the moment a device becomes ready until the background bulk history
// scan finishes. Exposed via getActivityScanState so the activity UI can show
// "Syncing…" when it mounts mid-scan instead of a false "no activity".
let activityScanRunning = false

// Only a Linux install the Electrobun updater laid out can update itself; AppImage and
// .deb installs (and macOS/Windows) get the download page.
const selfUpdates = () => process.platform === 'linux' && linuxUpdaterManagesInstall(process.execPath, process.env, os.homedir())

function openUpdatePage() {
	// Target version the user should upgrade to (latest available).
	const target = pendingUpdateVersion || Updater.updateInfo()?.version
	// os: mac | windows | linux ; arch: arm64 | x64 — keepkey.com serves the right build.
	const os = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux'
	const params = new URLSearchParams({ os, arch: process.arch })
	if (target) params.set('version', target)
	if (appVersionCache) params.set('current', appVersionCache)
	const url = `${UPDATE_PAGE}?${params.toString()}`
	console.log(`[Update] Opening update page: ${url}`)
	Bun.spawn(openUrlCommand(process.platform, url), { stdio: ['ignore', 'ignore', 'ignore'] })
}

// ── Pioneer chain discovery catalog (lazy-loaded, 30-min cache) ──────
const CATALOG_TTL = 30 * 60 * 1000 // 30 minutes
let chainCatalog: PioneerChainInfo[] = []
let catalogLoadedAt = 0
let catalogLoading: Promise<void> | null = null

/** Built-in EVM chainIds that should be excluded from discovery results */
const BUILTIN_EVM_CHAIN_IDS = new Set(
	CHAINS.filter(c => c.chainFamily === 'evm' && c.chainId).map(c => Number(c.chainId))
)

function parseRawEntry(entry: any): PioneerChainInfo | null {
	if (!entry.chainId?.startsWith('eip155:')) return null
	if (!entry.assetId?.endsWith('/slip44:60')) return null
	if (entry.assetId.split('/')[0] !== entry.chainId) return null
	if (isStaleHyperliquidMetadata(entry.assetId, entry.symbol, entry.name)) return null
	const numericId = parseInt(entry.chainId.replace('eip155:', ''), 10)
	if (isNaN(numericId) || numericId < 1) return null
	if (BUILTIN_EVM_CHAIN_IDS.has(numericId)) return null
	return {
		chainId: numericId,
		name: entry.name || `Chain ${numericId}`,
		symbol: entry.symbol || 'ETH',
		icon: entry.icon || '',
		explorer: entry.explorer || '',
		explorerAddressLink: entry.explorerAddressLink || '',
		explorerTxLink: entry.explorerTxLink || '',
		color: entry.color || '#627EEA',
		decimals: entry.decimals ?? 18,
		rpcUrl: entry.rpcUrl || '',
		rpcUrls: Array.isArray(entry.rpcUrls) ? entry.rpcUrls : [],
	}
}

// Queries to build a comprehensive EVM chain catalog.
// 'mainnet' catches most chains; the others fill in major chains whose names don't contain 'mainnet'.
const CATALOG_QUERIES = ['mainnet', 'ethereum', 'polygon', 'avalanche', 'arbitrum', 'optimism', 'base', 'fantom', 'gnosis', 'celo', 'cronos', 'bsc', 'linea', 'zksync', 'scroll', 'mantle', 'blast']

async function loadChainCatalog(): Promise<void> {
	if (chainCatalog.length > 0 && Date.now() - catalogLoadedAt < CATALOG_TTL) return
	if (catalogLoading) return catalogLoading
	catalogLoading = (async () => {
		try {
			const pioneer = await getPioneer()
			const results: PioneerChainInfo[] = []

			// Fetch all queries in parallel via Pioneer client
			const fetches = CATALOG_QUERIES.map(async (q) => {
				try {
					const resp = await pioneer.SearchAssets({ q, limit: 2000 })
					return resp?.data || resp || []
				} catch { return [] }
			})
			const batches = await Promise.all(fetches)

			const byChainId = new Map<number, PioneerChainInfo>()
			for (const raw of batches) {
				const entries = Array.isArray(raw) ? raw : []
				for (const entry of entries) {
					const parsed = parseRawEntry(entry)
					if (!parsed) continue
					const existing = byChainId.get(parsed.chainId)
					// Prefer entries that have richer metadata (explorer, rpcUrls)
					if (!existing || (!existing.explorer && parsed.explorer) || (!existing.rpcUrls?.length && parsed.rpcUrls?.length)) {
						byChainId.set(parsed.chainId, parsed)
					}
				}
			}
			results.push(...byChainId.values())

			results.sort((a, b) => a.chainId - b.chainId)
			chainCatalog = results
			catalogLoadedAt = Date.now()
			console.log(`[discovery] Loaded ${results.length} EVM chains into catalog (from ${CATALOG_QUERIES.length} queries)`)
		} catch (e: any) {
			console.warn('[discovery] Failed to load chain catalog:', e.message)
			// Keep stale data if we have it
		}
	})()
	try { await catalogLoading } finally { catalogLoading = null }
}

/** Browse chains: paginated, optionally filtered by query */
function browseChains(query: string, page: number, pageSize: number): { chains: PioneerChainInfo[]; total: number; page: number; pageSize: number } {
	let list = chainCatalog
	if (query.length >= 2) {
		const q = query.toLowerCase()
		list = chainCatalog.filter(c =>
			c.name.toLowerCase().includes(q) ||
			c.symbol.toLowerCase().includes(q) ||
			String(c.chainId).includes(q)
		)
	}
	const start = page * pageSize
	return {
		chains: list.slice(start, start + pageSize),
		total: list.length,
		page,
		pageSize,
	}
}

/** Fire-and-forget: cache a derived address for watch-only mode.
 *  PRIVACY: Never persist addresses from a passphrase wallet — doing so
 *  leaks the existence and contents of the hidden wallet to disk. */
function cacheAddress(chainId: string, path: string, address: string, scope = currentBalanceRefreshScope()) {
	if (!scope || !sameBalanceRefreshScope(scope, currentBalanceRefreshScope())) return
	const chain = getAllChains().find(c => c.id === chainId)
	if (chain) activeWalletWatches.add([{ chainId, caip: chain.caip, networkId: chain.networkId, address, path }], scope)
	if (engine.isPassphraseWallet) return
	try {
		const deviceId = engine.getDeviceState().deviceId || 'unknown'
		saveCachedPubkey(deviceId, chainId, path, '', address, '')
	} catch { /* never block on cache failure */ }
}

const DEV_SERVER_PORT = 5177
const DEV_SERVER_URL = `http://localhost:${DEV_SERVER_PORT}`
const REST_API_PORT = 1646

// ── Startup performance tracking ─────────────────────────────────────
const BOOT_START = Date.now()
const perf = (label: string) => console.log(`[PERF] +${Date.now() - BOOT_START}ms: ${label}`)

// ── Engine Controller (constructors are lightweight — no I/O) ────────
const engine = new EngineController()
const alphaReview = createAlphaReviewController(import.meta.dir)
const supportUsbChecks = new SupportUsbChecks()
setClearSignAuditGate(() => engine.isEmulator && !offlineMode && !engine.isPassphraseWallet)
// An emulator trusts the root its library declares. The bundled certified
// library's manifest names the root its receipt qualified (production since
// 7.16); a library started with a ClearSign TEST root it reads (QA against the
// stock 7.16 emulator, with CLEARSIGN_SERVICE_URL serving test-root
// definitions) trusts that root instead. Any other library (a development or
// imported build, or one declaring the alpha/test root) gets no certified
// descriptions. A real device always trusts the production root.
const emulatorTestRoot = emulatorClearSignTestRoot(process.env, DEFAULT_CLEARSIGN_SERVICE_URL)
if (emulatorTestRoot) console.warn(`[clearsign] KK_CLEARSIGN_TEST_ROOT=${emulatorTestRoot}: an emulator library that reads it gets certified descriptions (TEST root)`)
const emulatorOnTestRoot = () => !!emulatorTestRoot && emulatorReadsClearSignTestRoot()
configureProductionRootTrust(
	() => !engine.isEmulator || emulatorOnTestRoot() || emulatorDeclaredClearSignRoot() === 'production',
	() => engine.isEmulator && emulatorOnTestRoot() ? emulatorTestRoot : undefined,
)
// A hidden wallet's Zcash view key is never written to disk.
setFvkDiskAllowed(() => !engine.isPassphraseWallet)

/**
 * ClearSign evidence is device-scoped and local-only. Hidden/passphrase
 * wallets retain the existing no-disk-persistence privacy guarantee; callers
 * still receive an ephemeral event id so their device operation is unchanged.
 */
function recordClearSignEvent(
	event: Omit<ClearSignEvent, 'id' | 'createdAt' | 'deviceId' | 'firmwareVersion'>,
): ClearSignEvent {
	const device = engine.getDeviceState()
	const complete: ClearSignEvent = {
		...event,
		id: randomUUID(),
		createdAt: Date.now(),
		deviceId: device.deviceId,
		firmwareVersion: device.firmwareVersion,
	}
	if (engine.isPassphraseWallet) return complete
	return insertClearSignEvent(complete)
}
const btcAccounts = new BtcAccountManager()
/** Bitcoin accounts loaded for balances and Send; History scans the same ones. */
const btcAccountIndices = () => btcAccounts.isInitialized ? btcAccounts.toAccountSet().accounts.map(account => account.accountIndex) : undefined
/** The ownership proof for History amounts: the balance's own keys and completeness (walletOwnershipXpubs). */
const btcWalletXpubs = () => {
	const btcChain = getAllChains().find(chain => chain.id === 'bitcoin')
	if (!btcChain) return null
	const paths = new Map(btcAccounts.getAllXpubMeta().map(x => [x.xpub, pathToBip32(x.path)]))
	return walletOwnershipXpubs(btcAccounts.balanceInventory(btcChain.caip), xpub => paths.get(xpub))
}
// Accounts added in an earlier session come back on initialize, but only after the
// device derives the same xpubs (proof of this seed). A hidden wallet reads nothing.
btcAccounts.setSavedAccountSource(cachedBtcAccountSource({
	deviceId: () => engine.getDeviceState().deviceId,
	isPassphraseWallet: () => engine.isPassphraseWallet,
	session: () => [engine.wallet, activitySessionEpoch],
	readCache: getCachedPubkeys,
}))
/** A Bitcoin-only saved wallet is on screen in watch-only (watchOnlySetView): the Bitcoin-only RPC boundary applies. */
let watchOnlyViewBtcOnly = false
let watchOnlyViewDeviceId: string | null = null
let watchOnlyViewRevision = 0
/** The one PSBT under review. btcPsbtSign signs only this, by id, in the wallet session it was checked in. */
let pendingPsbt: { id: string; stem: string; analysis: PsbtAnalysis | MultisigAnalysis; deviceId: string; hidden: boolean; epoch: number; wallet: unknown; signing: boolean } | null = null
let lastSignedPsbtPath: string | null = null
const multisigFeature = new MultisigFeature(getSetting,setSetting)
const fileVault = createFileVault({
	enabled: () => FILE_VAULT,
	session() {
		const wallet = engine.wallet
		const state = engine.getDeviceState()
		if (!supportsDeviceCipher(wallet) || engine.isEmulator || state.state !== 'ready' || isBitcoinOnlyVariant(state.firmwareVariant)) return null
		const epoch = activitySessionEpoch
		const hidden = engine.isPassphraseWallet
		const current = () => wallet === engine.wallet && activitySessionEpoch === epoch && hidden === engine.isPassphraseWallet &&
			!engine.isEmulator && state.deviceId === engine.getDeviceState().deviceId && engine.getDeviceState().state === 'ready'
		return {
			current,
			wallet: { cipherKeyValue: params => engine.withDeviceOperation(async () => {
				if (!current()) throw new Error('KeepKey changed')
				return wallet.cipherKeyValue(params)
			}, { rejectIfBusy: true, origin: 'desktop' }) },
		}
	},
	pick: (directory, action) => Utils.openFileDialog({
		startingFolder: os.homedir(), canChooseDirectory: directory, canChooseFiles: !directory,
		allowsMultipleSelection: false, allowedFileTypes: !directory && action === 'decrypt' ? 'kkvault' : '*',
	}),
	confirm: async (action, input, output) => {
		const plain = action === 'decrypt'
		const { response } = await Utils.showMessageBox({
			type: plain ? 'warning' : 'question', title: 'KeepKey Desktop',
			message: plain ? 'Save a readable copy of this file?' : 'Save the encrypted file?',
			detail: [input, '→', output].join('\n'), buttons: ['Cancel', plain ? 'Save readable copy' : 'Save encrypted copy'],
			defaultId: 0, cancelId: 0,
		})
		return response === 1
	},
})

function passwordBankDeviceSession(state: ReturnType<EngineController['getDeviceState']>) {
	return `${activitySessionEpoch}:${state.deviceId}:${state.activeTransport}`
}

function getPasswordBankDevice() {
	const wallet = engine.wallet
	const state = engine.getDeviceState()
	if (state.state !== 'ready' || !supportsDeviceCipher(wallet)) throw new Error('Connect and unlock a KeepKey to use the password bank')
	if (isBitcoinOnlyVariant(state.firmwareVariant)) throw new Error('Password-bank derivation requires multi-chain firmware')
	const isEmulator = engine.isEmulator
	const session = passwordBankDeviceSession(state)
	return {
		session,
		async cipher(addressNList: number[], key: string) {
			const bytes = await passwordDeviceCipher(wallet, addressNList, key, isEmulator, emuSigningOp)
			try {
				deviceOperationContext.getStore()?.assertCurrent()
				const current = engine.getDeviceState()
				if (wallet !== engine.wallet || current.state !== 'ready' || session !== passwordBankDeviceSession(current)) {
					throw new Error('The KeepKey wallet changed. Start the request again with the current wallet.')
				}
				return bytes
			} catch (error) {
				bytes.fill(0)
				throw error
			}
		},
	}
}

let passwordScope: { wallet: typeof engine.wallet; session: string; value: string } | undefined
function getPasswordBankScope() {
	const scope = passwordScope
	if (!scope || scope.wallet !== engine.wallet) return null
	const state = engine.getDeviceState()
	return state.state === 'ready' && scope.session === passwordBankDeviceSession(state) ? scope.value : null
}

async function getLegacyPasswordBankScope() {
	const cachedScope = getWalletDbScope()?.walletId
	if (cachedScope) return cachedScope
	const wallet = engine.wallet
	const { deviceId } = engine.getDeviceState()
	if (!deviceId || typeof wallet?.ethGetAddress !== 'function') return null
	// The earlier preview keyed its bank by the primary ETH address. Read it
	// only during explicit recovery and leave the app's wallet identity alone.
	const result = await wallet.ethGetAddress({
		addressNList: [0x8000002c, 0x8000003c, 0x80000000, 0, 0],
		showDisplay: false,
	}).catch(() => null)
	deviceOperationContext.getStore()?.assertCurrent()
	const address = typeof result === 'string' ? result : result?.address
	return typeof address === 'string' && address ? `${deviceId}:${address.toLowerCase()}` : null
}

const passwordBank = new PasswordBank({
	rotationEnabled: PASSWORD_BANK_ROTATION,
	read: getSetting,
	write: setSetting,
	walletScope: getPasswordBankScope,
	legacyWalletScope: getLegacyPasswordBankScope,
	withDeviceUnlock: action => engine.withDeviceOperation(async () => {
		if (!getPasswordBankScope()) {
			const wallet = engine.wallet
			const { deviceId } = engine.getDeviceState()
			const { session, cipher } = getPasswordBankDevice()
			if (!deviceId) throw new Error('Wait for KeepKey Desktop to verify the connected KeepKey wallet, then try again.')
			const selector = await passwordWalletSelector(cipher)
			passwordScope = { wallet, session, value: `${deviceId}:${selector}` }
		}
		return action()
	}, { unlock: true, rejectIfBusy: true, origin: 'desktop' }),
	replace: (key, value, expected) => {
		const db = getDb()
		if (!db) throw new Error('Password-bank storage is unavailable')
		return replaceEncryptedPasswordBank(db, key, value, expected)
	},
	device: getPasswordBankDevice,
})
// Clean expired session secrets even when the password tab is not visible.
setInterval(() => { passwordBank.view() }, 1000).unref()
const passwordClipboard = secretClipboard({
	write: text => Utils.clipboardWriteText(text),
	read: () => Utils.clipboardReadText() ?? '',
	clear: () => Utils.clipboardClear(),
})
const multisigRegistry = new MultisigRegistry(getSetting, setSetting, () => ({
	hidden: engine.isPassphraseWallet,
	epoch: activitySessionEpoch,
}))
const savedMultisigPolicies = () => multisigRegistry.read()
const saveMultisigPolicies = (records: SavedMultisigPolicy[]) => {
	multisigRegistry.write(records)
	if (!engine.isPassphraseWallet) syncBitcoinVaultBook()
	notifyVaultsChanged()
}
function multisigPreview(policy: MultisigPolicy, record: SavedMultisigPolicy): MultisigPolicyPreview {
	return {
		id: policy.id,
		name: record.name,
		descriptor: policy.descriptor,
		scriptType: policy.scriptType,
		threshold: policy.threshold,
		cosigners: policy.cosigners.map((c) => ({
			fingerprint: c.fingerprint,
			path: formatPath(c.path),
			xpub: c.xpub,
			ours: c.xpub === record.xpub,
		})),
		address: deriveMultisig(policy, 0, 0).address,
		saved: record.verifiedAt > 0,
		sessionOnly: engine.isPassphraseWallet,
	}
}
function multisigSession() {
	const assertFeature=multisigFeature.capture()
	const wallet = engine.wallet,
		hidden = engine.isPassphraseWallet,
		epoch = activitySessionEpoch,
		deviceId = engine.getDeviceState().deviceId
	if (!wallet || engine.getDeviceState().state !== "ready")
		throw new Error("Connect and unlock KeepKey for multisig co-signing")
	if (pendingPsbt?.signing) throw new Error("Finish the current PSBT signing request first")
	const assertCurrent = () => {
		assertFeature()
		if (
			engine.wallet !== wallet ||
			engine.isPassphraseWallet !== hidden ||
			activitySessionEpoch !== epoch ||
			engine.getDeviceState().deviceId !== deviceId ||
			engine.getDeviceState().state !== "ready"
		)
			throw new Error("The KeepKey wallet or passphrase changed. Start again.")
	}
	return { wallet, assertCurrent }
}

const evmAddresses = new EvmAddressManager()
// Last deviceId we saw reach 'ready'. The managers above are kept across
// disconnect for the watch-only UI, so a device-to-device swap (deviceId
// changes, but `seed-changed` can't fire — it keys on the per-device
// seed_eth_${id}) would otherwise reuse the previous device's xpubs/addresses.
// We reset on the edge where a *different* deviceId reaches 'ready'. Declared
// once here, at process-lifetime scope alongside the singletons it guards, and
// — unlike rest-api.ts:lastDeviceId — NEVER nulled on disconnect (a swap always
// passes through 'disconnected', so nulling there would skip the reset). See
// src/shared/device-switch.ts for the pure decision + invariants.
let lastReadyDeviceId: string | null = null
let lastReadyFirmwareVariant: string | null = null

/** Safe requests: this wallet's accounts and saved contacts on the request's
 *  chain, so the risk bar can name a recipient or new owner and flag a
 *  look-alike. Read from this computer's address book; never a verification. */
function attachSafeKnownAddresses(info: SigningRequestInfo): void {
	if ((info.typedDataDecoded?.primaryType !== 'SafeTx' && !String(info.data ?? '').toLowerCase().startsWith('0x6a761202')) || !info.chainId) return
	const networkId = `eip155:${info.chainId}`
	info.knownAddresses = [
		...getAddressBookList({ kind: 'own', networkId }).map(e => ({ address: e.address, name: 'your KeepKey account', own: true })),
		...getAddressBookList({ kind: 'external', networkId, savedOnly: true }).map(e => ({ address: e.address, name: e.label || '', own: false })),
	]
}

function attachSigningPolicySnapshot(info: SigningRequestInfo): SigningRequestInfo {
	info.deviceReview = { emulator: engine.isEmulator, deviceId: engine.getDeviceState().deviceId }
	const features = engine.getCachedFeaturesSnapshot()
	if (features) {
		const policies: any[] = features.policiesList || features.policies || []
		const advPol = policies.find((p: any) => (p.policyName || p.policy_name) === 'AdvancedMode')
		if (advPol) info.advancedModeEnabled = !!advPol.enabled
		if (!info.firmwareVersion && features.majorVersion) {
			info.firmwareVersion = `${features.majorVersion}.${features.minorVersion}.${features.patchVersion}`
		}
	}
	if (!info.firmwareVersion) {
		info.firmwareVersion = engine.getDeviceState().firmwareVersion
	}
	markUnverifiedTx(info, engine.getDeviceState().capabilities)
	return info
}

// Whether the device's AdvancedMode (blind-signing) policy is enabled, read
// from cached features. Returns undefined when unknown (no cached features /
// policy not reported) so callers can distinguish "off" from "can't tell".
/** Safes created in Desktop, shown before Safe's service has indexed them. Never kept for passphrase wallets. */
function createdSafes(chainId: number): { address: string; owners: string[] }[] {
	try { return (JSON.parse(getSetting('safe_created') || '[]') as { chainId: number; address: string; owners: string[] }[]).filter(s => s.chainId === chainId) } catch { return [] }
}
const ownsCreatedSafe = (chainId: number, account: string) => createdSafes(chainId).some(s => s.owners.some(o => o.toLowerCase() === account.toLowerCase()))

function safeReader(chainId: number) {
	const source = `eip155:${chainId}`
	return { getCode: (a: string) => ethGetCode(source, a), call: (to: string, data: string) => ethCall(source, to, data) }
}

// ponytail: fixed limit (a 2-owner create used 282,719 gas); Pioneer has no eth_estimateGas yet. Only gas used is charged.
const safeCreateGasLimit = (owners: number) => 270_000n + 30_000n * BigInt(owners)

function getAdvancedModeEnabled(): boolean | undefined {
	const features = engine.getCachedFeaturesSnapshot()
	if (!features) return undefined
	const policies: any[] = features.policiesList || features.policies || []
	const p = policies.find((x: any) => (x.policyName || x.policy_name) === 'AdvancedMode')
	return p ? !!p.enabled : undefined
}

// PRIVACY: Wire persistence gate — prevents hidden-wallet EVM indices
// from being read/written to disk during passphrase sessions.
evmAddresses.canPersist = () => !engine.isPassphraseWallet

// ── Deferred: DB + chains loaded AFTER window is created ─────────────
let customChainDefs: ChainDef[] = []

async function initSwapTrackerIfAllowed(): Promise<void> {
	if (offlineMode) return
	const { initSwapTracker } = await import('./swap-tracker')
	await initSwapTracker((msg: string, data: any) => {
		try {
			if (msg === 'swap-update') rpc.send['swap-update'](data)
			else if (msg === 'swap-complete') rpc.send['swap-complete'](data)
			else console.error(`[swap-tracker] Unknown message: ${msg}`)
			if (msg === 'swap-update' || msg === 'swap-complete') notifyActivityChanged()
			if (msg === 'swap-complete') refreshSwapSettlementBalance(data)
		} catch (e: any) {
			console.warn(`[swap-tracker] Failed to send '${msg}':`, e.message)
		}
	}, { getDeviceId: () => getWalletDbScope()?.deviceId, getWalletId: () => getWalletDbScope()?.walletId })
}

function deferredInit() {
	perf('deferredInit start')
	initDb()
	{
		const db = getDb()
		if (db) seedClearSignProviderFromEnv(db).catch((e: any) => console.warn(`[clearsign] CLEARSIGN_RUNTIME_URL seed skipped: ${e?.message || e}`))
	}
	try {
		const stored = getCustomChains()
		customChainDefs = stored.map(customChainToChainDef)
		if (stored.length) console.log(`[Vault] Loaded ${stored.length} custom chains from DB`)
	} catch {}
	perf('db + chains loaded')

	// Settings + tracker init MUST run after initDb. Without this, tracker won't
	// rehydrate pending swaps from history on cold boot — they'd stall until
	// executeSwap lazy-init kicks in.
	loadSettings()
	if (!offlineMode) loadSupportedChains(getPioneerApiBase()).catch(() => { /* static fallback handles it */ })
	initSwapTrackerIfAllowed().catch((e) => {
		console.error('[swap-tracker] Failed to initialize swap tracker (swaps will be unavailable):', e.message || e)
	})
}

/** All chains: built-in + user-added custom chains */
const walletHistoryRefreshReason=createWalletHistoryRefreshPolicy()
const balanceSync = createSyncProgressTracker(value => {
    try { (rpc.send['balance-sync-progress'] as unknown as (progress: SyncProgress) => void)(value) } catch { /* renderer not ready */ }
    if (value.status !== 'running') console.log('[balance-sync]', JSON.stringify(value))
})
const networkProbes: Array<{online:boolean;durationMs:number;checkedAt:number;status?:number;reason?:string}> = []


function getAllChains(): ChainDef[] {
	return [...CHAINS, ...customChainDefs]
}

/** Built-in EVM chains use Pioneer by network ID. Custom chains use only the
 * RPC URL the user explicitly configured. Never embed public node URLs here. */
function getEvmRpcSource(chain: ChainDef): string | undefined {
	// Custom chains: query DB only for custom chain IDs (avoids per-call overhead for built-in chains)
	if (chain.id.startsWith('evm-custom-')) {
		const stored = getCustomChains().find(c => `evm-custom-${c.chainId}` === chain.id)
		return evmSourceForChain(chain, stored?.rpcUrl)
	}
	return evmSourceForChain(chain)
}

// ── REST API Server (on by default, can be disabled in Settings) ───────
const auth = new AuthStore()
// The REST caller cannot assert opaque-signing permission. The internal UI
// approval RPC records the one request for which the user clicked "Allow once";
// the awaiting REST callback consumes and deletes it immediately.
const blindSigningApprovalIds = new Set<string>()
const pendingSigningApprovalInfo = new Map<string, SigningRequestInfo>()
const signingReviewSessions = new SigningReviewSessions()
async function requestSigningApprovalDecision(id: string, signal?: AbortSignal) {
	let timedOut = false
	const pending = auth.requestSigningApproval(id, undefined, () => { timedOut = true })
	const cancel = () => auth.rejectSigningRequest(id)
	signal?.addEventListener('abort', cancel, { once: true })
	if (signal?.aborted) cancel()
	let approved: boolean
	try { approved = await pending } finally { signal?.removeEventListener('abort', cancel) }
	const allowBlindSigning = approved && blindSigningApprovalIds.has(id)
	blindSigningApprovalIds.delete(id)
	return { approved, timedOut, allowBlindSigning: allowBlindSigning || undefined }
}
// Settings loaded lazily after DB init — defaults used until then
let restApiEnabled = false
// WalletConnect is always on (old DBs may still hold walletconnect_enabled='0'; ignored)
const walletConnectEnabled = true
// Earlier previews used monero_enabled. Never resume a scanner or node from
// that dormant preference on upgrade. Retain wallet data and node settings.
const MONERO_OPT_IN_SETTING = 'monero_opt_in'
let moneroEnabled = false
/** Own node is preferred. Existing explicit remote URLs are preserved. */
const MONERO_DEFAULT_NODE = MONERO_LOCAL_URL
let moneroWallet: ReturnType<typeof createMoneroVault> | null = null
let moneroSession: unknown = null
let zcashPrivacyEnabled = false
let hiveEnabled = false
// Networks the user turned off (network picker). Off = not derived, not
// fetched, not scanned, not watched. zcash-shielded follows zcash. Bitcoin
// can't be turned off: getBalances always reads its accounts.
let disabledNetworks = new Set<string>()
const networkOn = (chainId: string) => !disabledNetworks.has(chainId === 'zcash-shielded' ? 'zcash' : chainId)
let offlineMode = false
const minedEvmTxCache = new Map<string, NonNullable<Awaited<ReturnType<typeof lookupEvmTx>>>>()
// Hive sponsor ETH anti-drain gate. ON for release — the vault signs the EIP-191
// gate and sends ethAddress/ethSignature. HARD DEPENDENCY: Pioneer must have the
// server-side gate deployed (accept + verify the fields) or /hive/create-account
// 400s on the excess fields. See docs/handoff-pioneer-hive-eth-gate.md.
// ponytail: in-code flag, flip + rebuild.
const HIVE_ETH_GATE = true
// True after the per-session incremental scan has caught the wallet up to
// chain tip. The `verified` field on `zcashShieldedStatus` reports this so
// API clients (and any future UI gating) get an honest answer about whether
// validation has actually completed.
let zcashVerifiedThisSession = false
// True while the background scan is in flight. Separate flag so concurrent
// status polls don't each kick their own scan, but the public `verified`
// field above doesn't lie about completion. Cleared after the scan resolves
// (whether successfully or not).
let zcashBackgroundVerifyInFlight = false
// True once the cached Orchard FVK has been PROVEN to belong to the connected
// device this session (its `ak` matches a fresh device derivation). The FVK
// store (~/.keepkey/zcash_wallet.db) carries no device identity, so without
// this a stale FVK from a previous device/seed/passphrase would show a phantom
// balance and produce an unspendable (wrong-signer) transaction. This is the
// hard gate for showing the shielded balance and for sending. Reset whenever
// the wallet identity could have changed (seed/device switch, FVK re-derive).
let zcashDeviceVerified = false
// Coalesces the sidecar purge (stop→wipe→start→init) so a forced spend-path
// re-derive and a background verify can't run two overlapping cycles (FIXB-02).
let zcashPurgeInFlight: Promise<void> | null = null
let emulatorEnabled = false
let preReleaseUpdates = false
let alphaFirmware = false
function nu7WalletSignerKind(wallet: unknown): 'alpha-emulator' | 'physical-alpha' | null {
	const device = engine.getDeviceState()
	if (isAdmittedNu7PhysicalAlpha(wallet, {
		...device, wallet: engine.wallet, isEmulator: engine.isEmulator || device.isEmulator,
	})) return 'physical-alpha'
	return isQualifiedNu7AlphaEmulator(wallet, {
		wallet: engine.wallet,
		isEmulator: engine.isEmulator && engine.emuDelegate instanceof EmulatorTransportDelegate,
		running: getEmulatorInstance() > 0,
		alphaFirmware,
		firmwareVersion: device.firmwareVersion,
		librarySha256: getLoadedEmulatorLibrarySha256(),
		reviewedSourceSha256: reviewedBundledEmulatorSourceSha256(getLoadedEmulatorLibPath(), getLoadedEmulatorLibrarySha256()),
	}) ? 'alpha-emulator' : null
}
function qualifiedNu7Wallet(wallet: unknown): boolean { return nu7WalletSignerKind(wallet) !== null }
configureZcashNu7WalletAuthorizer(qualifiedNu7Wallet, nu7WalletSessionId)
const nu7WalletSessionIds = new WeakMap<object, number>()
let nu7WalletSessionCounter = 0
function nu7WalletSessionId(): string {
	const wallet = engine.wallet
	let owner = wallet ? nu7WalletSessionIds.get(wallet) : 0
	if (wallet && !owner) { owner = ++nu7WalletSessionCounter; nu7WalletSessionIds.set(wallet, owner) }
	const device = engine.getDeviceState()
	return createHash('sha256').update(JSON.stringify([
		owner || 0, activitySessionEpoch, device.deviceId, device.activeTransport,
		device.firmwareVersion, device.firmwareHash, engine.isEmulator ? getEmulatorInstance() : 0,
	])).digest('hex')
}

function getZcashNu7Support() {
	const firmwareVersion = engine.getDeviceState().firmwareVersion
	const signerKind = nu7WalletSignerKind(engine.wallet)
	let reason = zcashNu7SupportError(firmwareVersion, true, signerKind !== null)
	if (!reason) {
		const binary = findZcashCliBinary()
		if (!binary) reason = zcashNu7SupportError(firmwareVersion, false, true)
		else {
			try { requireZcashNu7Builder(binary) }
			catch (error) { reason = error instanceof Error ? error.message : 'The Zcash Nu7 transaction builder is unavailable.' }
		}
	}
	return { available: !reason, requiredFirmware: '7.17.0' as const, emulatorOnly: false, alphaOnly: true as const, signerKind, sessionId: nu7WalletSessionId(), ...(reason ? { reason } : {}) }
}
let addressBookClearsignEnabled = false
let privateModeEnabled = false

function storedAddressBookCertification(): AddressBookCertification | undefined {
	const raw = getSetting('addressbook_clearsign_certification')
	if (!raw) return undefined
	try { return certificateForDevice(JSON.parse(raw) as AddressBookCertification, engine.getDeviceState().deviceId) } catch { return undefined }
}

function addressBookCertificationStale(): boolean {
	const raw = getSetting('addressbook_clearsign_certification')
	try { return !!raw && certificateNeedsRecertify(JSON.parse(raw) as AddressBookCertification) } catch { return false }
}

engine.contactProofState = () => ({ enabled: addressBookClearsignEnabled, certificate: storedAddressBookCertification() })

function allChainContactsSupported(): boolean {
	return engine.getDeviceState().capabilities?.includes(ALL_CHAIN_CONTACT_CAPABILITY) === true
}

function invalidateAddressBookCertification(): void {
	setSetting('addressbook_clearsign_certification', '')
}

function requireOnline(operation: string): void {
	assertOnline(offlineMode, operation)
}

function loadMoneroSettings() {
	moneroEnabled = MONERO_FEATURE && getSetting(MONERO_OPT_IN_SETTING) === '1'
	setMoneroEmulatorEnabled(moneroEnabled)
}

function loadSettings() {
	loadMoneroSettings()
	restApiEnabled = getSetting('rest_api_enabled') === '1'
	const storedZcashPrivacyEnabled = getSetting('zcash_privacy_enabled') === '1'
	const zcashSidecarAvailable = !!findZcashCliBinary()
	zcashPrivacyEnabled = storedZcashPrivacyEnabled && zcashSidecarAvailable
	if (storedZcashPrivacyEnabled && !zcashSidecarAvailable) {
		console.warn('[settings] Zcash privacy disabled — this build does not include a compatible zcash-cli sidecar')
		setSetting('zcash_privacy_enabled', '0')
	}
	hiveEnabled = getSetting('hive_enabled') === '1'
	try { disabledNetworks = new Set((JSON.parse(getSetting('disabled_networks') || '[]') as string[]).filter(id => id !== 'bitcoin')) } catch { disabledNetworks = new Set() }
	emulatorEnabled = getSetting('emulator_enabled') === '1'
	preReleaseUpdates = getSetting('pre_release_updates') === '1'
	alphaFirmware = getSetting('alpha_firmware') === '1'
	addressBookClearsignEnabled = getSetting('addressbook_clearsign_enabled') === '1'
	privateModeEnabled = getSetting('private_mode_enabled') === '1'
	offlineMode = getSetting('offline_mode') === '1'
	setBtcBackendOffline(offlineMode)
	setPioneerOffline(offlineMode)
	setPerfTelemetryOffline(offlineMode)
	engine.setOfflineMode(offlineMode)
	loadBtcNodeConfig()

	// Normalize emulator flag on platforms with no emulator support. The
	// emulator runs on macOS (Keychain + libkkemu.dylib) and Windows (DPAPI +
	// libkkemu.dll); Linux has no key store wired up. A copied or migrated DB
	// carrying emulator_enabled=1 would otherwise re-expose a broken surface on
	// Linux with no in-app way to turn it back off. Do NOT reset on Windows —
	// that would wipe the flag set by a dropped .dll on every relaunch.
	if (emulatorEnabled && process.platform !== 'darwin' && process.platform !== 'win32') {
		console.warn(`[settings] Forcing emulator_enabled=0 on unsupported platform (${process.platform})`)
		emulatorEnabled = false
		setSetting('emulator_enabled', '0')
	}
}

/** Push the persisted self-host node config into the BtcBackend selector. Called
 *  on startup and after setBtcNode. Auth lives in its own setting, never returned
 *  to the UI. Disabled or URL-less → null → getBtcBackend() falls back to Pioneer. */
/** Basic-auth string from the separately-stored user + pass. Kept apart so a
 *  44-char special-char rpcpassword can't be mangled by hand-joining with a colon. */
function btcNodeAuth(): string | undefined {
	const user = getSetting('btc_node_rpc_user') || ''
	const pass = getSetting('btc_node_rpc_pass') || ''
	return user || pass ? `${user}:${pass}` : undefined
}

function loadBtcNodeConfig() {
	const enabled = getSetting('btc_node_enabled') === '1'
	const url = getSetting('btc_node_url') || ''
	if (!enabled || !url) { setBtcNodeConfig(null); return }
	const type = getSetting('btc_node_type') === 'core' ? 'core' : 'blockbook'
	setBtcNodeConfig(type === 'core' ? { type: 'core', url, auth: btcNodeAuth() } : { type: 'blockbook', url })
}

/** Probe a URL as the preferred type; if that fails, try the other type. The
 *  #1 user mistake is a type/port mismatch (Blockbook selected on the Core :8332
 *  port, or vice versa) — this self-corrects it so a wrong pick can't get saved. */
async function detectBtcNode(url: string, auth: string | undefined, preferred: 'blockbook' | 'core') {
	const { testCoreNode } = await import('./btc-backend/core')
	const { testBlockbookNode } = await import('./btc-backend/blockbook')
	const probe = async (t: 'blockbook' | 'core') => {
		const r = t === 'core' ? await testCoreNode({ url, auth }) : await testBlockbookNode({ url })
		// Reject a node on the wrong network — a testnet/regtest node would report
		// bogus balances for a mainnet wallet. Bitcoin Core reports mainnet as 'main'.
		// Undefined chain (older node that doesn't report it) is allowed through
		// rather than blocking a valid node.
		if (r.ok && r.chain && r.chain !== 'main') {
			return { ...r, ok: false, error: `Node is on '${r.chain}', not Bitcoin mainnet` }
		}
		return r
	}
	const first = await probe(preferred)
	if (first.ok) return { type: preferred, result: first }
	const other: 'blockbook' | 'core' = preferred === 'core' ? 'blockbook' : 'core'
	const second = await probe(other)
	if (second.ok) return { type: other, result: second }
	return { type: preferred, result: first } // both failed — surface the preferred type's error
}
let appVersionCache = ''
let restServer: ReturnType<typeof startRestApi> | null = null
// WalletConnect manager — lazily initialized when user pairs
let wcManager: WalletConnectManager | null = null

// SwapDialog UI state mirror — published fire-and-forget by the WebView on
// each meaningful state change so REST callers (and other Bun internals) can
// observe what the user sees. Cleared when the dialog closes.
let swapUiState: import('../shared/types').SwapUiState = {
	phase: 'closed',
	fromAsset: null,
	toAsset: null,
	amount: '',
	fiatAmount: '',
	inputMode: 'crypto',
	isMax: false,
	slippageBps: 100,
	fromAddress: '',
	toAddress: '',
	useCustomAddress: false,
	customToAddress: '',
	quote: null,
	previewBuild: null,
	error: null,
	txid: null,
	trackingStatus: null,
	confirmations: 0,
	outboundConfirmations: undefined,
	outboundRequiredConfirmations: undefined,
	outboundTxid: null,
	relayRequestId: null,
	refundReason: null,
}
let swapUiUpdatedAt = 0
export function getSwapUiState(): { state: import('../shared/types').SwapUiState; updatedAt: number } {
	return { state: swapUiState, updatedAt: swapUiUpdatedAt }
}
// Force the cached snapshot back to a clean 'closed' state. Called by REST
// `/api/v2/swap/close` so a stale 'submitted' snapshot from a prior failed
// swap doesn't survive into the next REST-driven session if no SwapDialog
// instance happens to be mounted (and therefore no unmount publishes 'closed').
export function resetSwapUiState(): void {
	swapUiState = {
		phase: 'closed',
		fromAsset: null, toAsset: null,
		amount: '', fiatAmount: '',
		inputMode: 'crypto', isMax: false, slippageBps: 100,
		fromAddress: '', toAddress: '',
		useCustomAddress: false, customToAddress: '',
		quote: null, previewBuild: null, error: null, txid: null,
		trackingStatus: null, confirmations: 0,
		outboundConfirmations: undefined, outboundRequiredConfirmations: undefined,
		outboundTxid: null, relayRequestId: null, refundReason: null,
	}
	swapUiUpdatedAt = Date.now()
}

// Approval-only setAlwaysOnTop. Multiple sources (WC pair approval, signing
// approval, device pairing approval) can independently want the window
// elevated; using the raw API per-event drops the window prematurely when
// any one source dismisses while another is still pending.
let _alwaysOnTopRefs = 0
function _emitWindowFocusChanged() {
	try { rpc.send['window-focus-changed']({ refs: _alwaysOnTopRefs, alwaysOnTop: _alwaysOnTopRefs > 0 }) } catch { /* webview not ready */ }
}
function acquireWindowFocus() {
	_alwaysOnTopRefs++
	if (_alwaysOnTopRefs === 1) {
		try { mainWindow.setAlwaysOnTop(true) } catch { /* window not ready */ }
	}
	try { focusMainWindow(mainWindow) } catch { /* window not ready */ }
	_emitWindowFocusChanged()
}
function releaseWindowFocus() {
	if (_alwaysOnTopRefs === 0) return // defensive: never go negative
	_alwaysOnTopRefs--
	if (_alwaysOnTopRefs === 0) {
		try { mainWindow.setAlwaysOnTop(false) } catch { /* ignore */ }
	}
	_emitWindowFocusChanged()
}
function getOrCreateWcManager(): WalletConnectManager {
	if (wcManager) return wcManager
	wcManager = new WalletConnectManager({
		getWalletSession: () => {
			const state = engine.getDeviceState()
			const seedAddress = engine.currentSeedEthAddress
			return walletConnectEnabled && engine.wallet && state.state === 'ready' && state.deviceId && seedAddress ? {
				wallet: engine.wallet, deviceId: state.deviceId,
				seedAddress, epoch: activitySessionEpoch, hidden: engine.isPassphraseWallet,
			} : null
		},
		runDeviceOperation: action => deviceOperationContext.exit(() => engine.withDeviceOperation(action, { unlock: true, rejectIfBusy: true, origin: 'desktop' })),
		getEvmAddressInfo: () => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) return null
			const sel = evmAddresses.getSelectedAddress()
			return sel ? { address: sel.address, addressIndex: sel.addressIndex } : null
		},
		ensureEvmAddressInfo: async () => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) return null
			if (!engine.wallet) return null
			if (!evmAddresses.isInitialized) {
				try { await evmAddresses.initialize(engine.wallet) }
				catch (e: any) { console.warn('[WC] EVM init failed:', e.message); return null }
			}
			const sel = evmAddresses.getSelectedAddress()
			return sel ? { address: sel.address, addressIndex: sel.addressIndex } : null
		},
		ethSignTx: (params) => { if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware'); if (!engine.wallet) throw new Error('Device disconnected'); return engine.wallet.ethSignTx(params) },
		getAdvancedModeEnabled: () => getAdvancedModeEnabled() === true,
		loadClearsignSigner: async (signer) => { if (!engine.wallet) throw new Error('Device disconnected'); await loadProviderSigner(signer) },
		ethSignMessage: (params) => { if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware'); if (!engine.wallet) throw new Error('Device disconnected'); return engine.wallet.ethSignMessage(params) },
		ethSignTypedData: async (params, erc7730) => { if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware'); if (!engine.wallet) throw new Error('Device disconnected'); const named = await withPermit2SpenderName(withoutCallerErc7730(params, '[WC] ethSignTypedData'), engine.getDeviceState().firmwareVersion); return signTypedDataWithFeatures(engine.wallet, erc7730 && !named.txMetadata ? { ...named, erc7730 } : named) },
		getCosmosAccountInfo: async (caipChain) => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) return null
			if (!engine.wallet) return null
			// Only cosmoshub-4 supported in v1; THOR/Maya/Osmosis use the cosmos
			// namespace too but need different signers and bech32 prefixes — follow-up.
			if (caipChain !== 'cosmos:cosmoshub-4') return null
			const addressNList = [0x8000002C, 0x80000076, 0x80000000, 0, 0] // m/44'/118'/0'/0/0
			try {
				const addrResult = await engine.wallet.cosmosGetAddress({ addressNList, showDisplay: false })
				const address = typeof addrResult === 'string' ? addrResult : addrResult?.address
				if (!address) return null
				// Derive raw 33-byte compressed pubkey from BIP32 xpub via ethers HDNode.
				const pubkeys = await engine.wallet.getPublicKeys([{ addressNList, curve: 'secp256k1', coin: 'Atom' }])
				const xpub = pubkeys?.[0]?.xpub
				if (!xpub) return null
				const { ethers } = await import('ethers')
				const node = ethers.utils.HDNode.fromExtendedKey(xpub)
				const pubkeyHex = node.publicKey.replace(/^0x/, '')
				const pubkeyBase64 = Buffer.from(pubkeyHex, 'hex').toString('base64')
				return { address, pubkeyBase64, addressNList }
			} catch (e: any) {
				console.warn('[WC] getCosmosAccountInfo failed:', e.message)
				return null
			}
		},
		cosmosSignAmino: async ({ addressNList, signDoc }) => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware')
			if (!engine.wallet) throw new Error('Device disconnected')
			// Translate WC StdSignDoc → hdwallet CosmosSignTx.
			// StdSignDoc: { chain_id, account_number, sequence, fee, msgs, memo }
			// hdwallet:   { addressNList, tx: { msg, fee, signatures, memo }, chain_id, account_number, sequence }
			const result = await engine.wallet.cosmosSignTx({
				addressNList,
				tx: {
					msg: signDoc.msgs ?? [],
					fee: signDoc.fee,
					signatures: [],
					memo: signDoc.memo ?? '',
				},
				chain_id: signDoc.chain_id,
				account_number: String(signDoc.account_number ?? '0'),
				sequence: String(signDoc.sequence ?? '0'),
			})
			const sig = result?.signatures?.[0]
			if (!sig) throw new Error('Device returned no signature')
			// hdwallet may return hex; WC requires base64.
			const sigStripped = sig.startsWith('0x') ? sig.slice(2) : sig
			const signatureBase64 = /^[0-9a-f]+$/i.test(sigStripped)
				? Buffer.from(sigStripped, 'hex').toString('base64')
				: sigStripped
			return { signatureBase64 }
		},
		getSolanaAccountInfo: async (caipChain) => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) return null
			if (!engine.wallet) return null
			if (caipChain !== 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp') return null
			// Solana uses ed25519 with a 4-element fully hardened path m/44'/501'/0'/0'
			// (NOT extended to a 5th index — see rest-api.ts:2441).
			const addressNList = [0x8000002C, 0x800001F5, 0x80000000, 0x80000000]
			try {
				const r = await engine.wallet.solanaGetAddress({ addressNList, showDisplay: false })
				const address = typeof r === 'string' ? r : (r as any)?.address
				if (!address) return null
				return { address, addressNList }
			} catch (e: any) {
				console.warn('[WC] getSolanaAccountInfo failed:', e.message)
				return null
			}
		},
		solanaSignMessageRaw: async ({ addressNList, messageBase58 }) => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware')
			if (!engine.wallet) throw new Error('Device disconnected')
			const bs58 = (await import('bs58')).default
			const messageBytes = Buffer.from(bs58.decode(messageBase58))
			const result = await engine.wallet.solanaSignMessage({
				addressNList,
				message: messageBytes,
				showDisplay: true,
			})
			const sig = result?.signature
			if (!sig) throw new Error('Device returned no signature')
			const sigBytes = sig instanceof Uint8Array ? sig : Buffer.from(sig, 'base64')
			return { signatureBase64: Buffer.from(sigBytes).toString('base64') }
		},
		broadcastViaPioneer: async ({ networkId, serialized }) => {
			const pioneer = await getPioneer()
			return await broadcastBtcTx(pioneer, networkId, serialized)
		},
		getSolanaRpcEndpoint: () => getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com',
		getEvmSimulationEndpoint,
		getFirmwareVersion: () => engine.getDeviceState().firmwareVersion,
		getDeviceCapabilities: () => engine.getDeviceState().capabilities,
		recordSignedTx: (chainId, serialized, shown, signedMsg) => {
			const scope = engine.isPassphraseWallet ? null : getWalletDbScope()
			if (scope) recordSignedEvmTx(scope, chainId, serialized, shown, signedMsg)
		},
		recordClearSignObservation: (draft) => {
			if (engine.isPassphraseWallet) return undefined
			const observation = insertClearSignObservation(draft, {
				deviceId: engine.getDeviceState().deviceId,
				source: 'walletconnect',
			})
			void auditUnknownClearSignShape(draft, {
				evm: getEvmSimulationEndpoint(Number(draft.shape.chainId || 1)),
				solana: getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com',
			})
			return observation.id
		},
		finalizeClearSignObservation: (id, outcome, errorClass) => {
			finalizeClearSignObservation(id, outcome, errorClass)
		},
		authenticateClearSignObservation: (id, source, authenticatedComponentCount, codeIdentityBound, promotionBundleHash) => {
			authenticateClearSignObservation(id, source, authenticatedComponentCount, codeIdentityBound, promotionBundleHash)
		},
		refuseClearSignObservationDefinition: (id, protectionLevel) => refuseClearSignObservationDefinition(id, protectionLevel),
		solanaSignTransactionRaw: async ({ addressNList, signerAddress, transactionBase64 }) => {
			if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) throw new Error('WalletConnect is not available on bitcoin-only firmware')
			if (!engine.wallet) throw new Error('Device disconnected')
			const result = await signSolanaWireTransaction(
				{ addressNList, rawTx: transactionBase64 },
				(deviceParams) => engine.wallet!.solanaSignTx(deviceParams),
				async (signerPath) => {
					const derived = await engine.wallet!.solanaGetAddress({
						addressNList: signerPath,
						showDisplay: false,
					})
					const address = typeof derived === 'string' ? derived : derived?.address
					if (!address) throw new Error('Device returned no Solana signer address')
					if (address !== signerAddress) {
						throw new Error(`Derived Solana signer ${address} does not match wallet account ${signerAddress}`)
					}
					return address
				},
				'walletconnect:solanaSignTransaction',
				() => engine.getDeviceState().firmwareVersion,
				createRpcAltFetcher(getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com'),
			)
			if (!result?.signature || !result.serializedTx) {
				throw new Error('Device returned no Solana transaction signature')
			}
			return {
				transactionBase64: result.serializedTx,
				signatureBase64: Buffer.from(result.signature).toString('base64'),
				clearSignPromotionBundleHash: result.clearSignPromotionBundleHash,
			}
		},
		// WalletConnect has already matched tx.from to the signing account.
		addContractFacts: (info) => addContractFacts(info, engine.isPassphraseWallet ? undefined : engine.getDeviceState().deviceId, info.from),
		requestSigningApproval: async (info) => {
			const request = deviceOperationContext.getStore()
			request?.assertCurrent()
			attachSigningPolicySnapshot(info)
			attachSafeKnownAddresses(info)
			await attachSafeCallPreviews(info)
			await attachSafeProxyWarnings(info)
			await attachSafeMessagePreimage(info)
			// Typed data gets a report level once the firmware version is known.
			// The order's contract facts were read in walletconnect.ts signTypedData.
			if (info.method === '/eth/sign-typed-data' && !info.clearSignReport) {
				info.clearSignReport = (await import('./evm-presign-report')).buildTypedDataReport(info)
			}
			request?.assertCurrent()
			try { rpc.send['signing-request'](info) } catch { /* webview not ready */ }
			acquireWindowFocus()
			try {
				const decision = await requestSigningApprovalDecision(info.id)
				return decision.approved && (!info.requiresBlindSigningConsent || !!info.unverifiedOnDevice || decision.allowBlindSigning === true)
			} finally {
				releaseWindowFocus()
			}
		},
		dismissSigning: (id) => {
			try { rpc.send['signing-dismissed']({ id }) } catch {}
		},
		updateSigning: (info) => {
			try { rpc.send['signing-updated'](info) } catch {}
		},
		log: (msg) => console.log(msg),
		onSessionsChanged: (sessions) => {
			try { rpc.send['wc-sessions'](sessions) } catch {}
		},
		onPairApprovalRequest: (info) => {
			try { rpc.send['wc-pair-request'](info) } catch {}
			acquireWindowFocus()
		},
		onPairApprovalDismiss: (id) => {
			try { rpc.send['wc-pair-dismiss']({ id }) } catch {}
			releaseWindowFocus()
		},
	})
	return wcManager
}

/** Names the user gave passkey sites, keyed by SHA-256(rpId) (the KeepKey stores only the hash). */
function passkeyUserLabels(): Record<string, string> {
	try { const v = JSON.parse(getSetting('passkey_labels') || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}

/** Tell the UI about a setting the backend changed on its own, so a view that read its settings earlier (or whose read
 *  failed) does not keep showing the old flags (audit v6 H10). */
function notifySettingsChanged() {
	try { rpc.send['settings-changed'](getAppSettings()) } catch { /* webview not ready: it reads settings when it mounts */ }
}

function getAppSettings(): import('../shared/types').AppSettings {
	const servers = getPioneerServers()
	const activeBase = getPioneerApiBase()
	const activePioneerServer = activeBase
	return {
		restApiEnabled,
		pioneerApiBase: activeBase,
		pioneerServers: servers,
		activePioneerServer,
		appLanguage: supportedLanguage(getSetting('app_language')) || 'en',
		fiatCurrency: 'USD',
		numberLocale: validNumberLocale(getSetting('number_locale')),
		walletConnectEnabled,
		btcMultisigEnabled:multisigFeature.enabled,
		moneroEnabled,
		moneroDaemonUrl: getSetting('monero_daemon_url') || MONERO_DEFAULT_NODE,
		moneroNodeMode: moneroNodeMode(getSetting('monero_node_mode'), getSetting('monero_daemon_url')),
		moneroRestoreHeight: storedRestoreHeight(getSetting('monero_restore_height')),
		// Pending signed bytes remain on disk across disable/wipe, but a hidden
		// or disabled view must not hydrate or disclose wallet monitoring records.
		moneroPendingBroadcasts: moneroEnabled && !moneroHiddenWallet(engine) ? getMoneroWallet().pendingCount() : 0,
		passwordManagerEnabled: passwordBank.enabled,
		// Windows hides FIDO HID devices from apps, so the tab could never find the KeepKey
		passkeysEnabled: process.platform !== 'win32' && getSetting('passkeys_enabled') === '1',
		zcashPrivacyEnabled,
		hiveEnabled,
		emulatorEnabled,
		offlineMode,
		btcNodeEnabled: getSetting('btc_node_enabled') === '1',
		btcNodeType: getSetting('btc_node_type') === 'core' ? 'core' : 'blockbook',
		btcNodeUrl: getSetting('btc_node_url') || '',
		btcOnboardingShown: getSetting('btc_onboarding_shown') === '1',
		disabledNetworks: [...disabledNetworks],
		networksChosen: getSetting('networks_chosen') === '1',
		preReleaseUpdates,
		alphaFirmware,
		addressBookClearsignEnabled,
		addressBookCertifyUnsupported: addressBookCertifyUnsupported(),
		addressBookCertificationStale: addressBookCertificationStale(),
		privateModeEnabled,
		passphraseIntroShown: getSetting('passphrase_intro_shown') === '1',
		evmSimulationRpcUrls: getEvmSimulationRpcUrls(),
	}
}

/** Scope for wallet-scoped DB rows.
 *  INVARIANT: a non-null scope does NOT imply persistence is allowed. Hidden
 *  (passphrase) sessions also get an in-memory scope (sendPassphrase derives
 *  seedEthAddress RAM-only), so every consumer that WRITES to disk must ALSO
 *  gate on !engine.isPassphraseWallet. Scoped READS are safe as-is: a hidden
 *  walletId never has persisted rows (the write gates guarantee it), so
 *  wallet-scoped queries return empty rather than leaking standard-wallet data. */
function getWalletDbScope(): { deviceId: string; walletId: string } | null {
	const deviceId = engine.getDeviceState().deviceId
	if (!deviceId) return null
	const seedId = engine.currentSeedEthAddress?.toLowerCase()
	if (!seedId) return null
	return { deviceId, walletId: `${deviceId}:${seedId}` }
}

/** A saved wallet's single-signature Bitcoin accounts, from the watch-only cache only. */
function getWatchOnlyBtcAccounts(deviceId?: string) {
	const snapshot = getDeviceSnapshotById(deviceId || getLatestDeviceSnapshot()?.deviceId || '')
	if (!snapshot) throw new Error('No saved wallet to build a PSBT for')
	const masterFingerprint = snapshot.masterFp ? new Uint8Array(Buffer.from(snapshot.masterFp, 'hex')) : undefined
	const seen = new Set<string>()
	const accounts = getCachedPubkeys(snapshot.deviceId).flatMap(row => {
		if (row.chainId !== 'bitcoin' || !row.xpub || seen.has(row.xpub)) return []
		if (row.scriptType !== 'p2wpkh' && row.scriptType !== 'p2sh-p2wpkh' && row.scriptType !== 'p2pkh' && row.scriptType !== 'p2tr') return []
		seen.add(row.xpub)
		const scriptType = row.scriptType as BtcPsbtScriptType
		try {
			return [{ scriptType, path: accountPathFromXpub(row.xpub, scriptType), xpub: toStandardXpub(row.xpub).xpub, masterFingerprint, balance: row.balance }]
		} catch (e: any) {
			console.warn(`[watch-only] skipping an unreadable Bitcoin key: ${e?.message || e}`)
			return []
		}
	})
	return { snapshot, accounts }
}

/** Imported watch-only wallets (btcWatchOnlyImport) carry these flags in their synthetic snapshot. */
function watchOnlyImportFlags(featuresJson: string): { imported: boolean; verified: boolean } {
	try {
		const f = JSON.parse(featuresJson)
		return { imported: f?.watchOnlyImport === true, verified: f?.deviceVerified === true }
	} catch { return { imported: false, verified: false } }
}

/** The account watch-only receive uses: native segwit account 0 when saved, else the only one. */
function watchOnlyReceiveAccount(deviceId?: string) {
	const { snapshot, accounts } = getWatchOnlyBtcAccounts(deviceId)
	const account = accounts.find(a => a.scriptType === 'p2wpkh' && a.path[2] === 0x80000000) || accounts[0]
	if (!account) throw new Error('No Bitcoin account is saved for this wallet')
	return { snapshot, account }
}

/** Wallets whose KeepKey showed a different receive address this session: their host-derived addresses stay hidden. */
const watchOnlyAddressMismatch = new Set<string>()

/** Does the connected, unlocked KeepKey hold this saved wallet? A device's own snapshot matches by
 *  device id. An imported key matches only if the device returns the same account xpub at its path,
 *  which also marks the import verified (and stores the real master fingerprint, standard wallets only). */
async function watchOnlyDeviceMatch(deviceId: string): Promise<boolean> {
	const snapshot = getDeviceSnapshotById(deviceId)
	const state = engine.getDeviceState()
	if (!snapshot) return false
	// Not "a different KeepKey": Desktop could not ask it.
	if (!engine.wallet || state.state !== 'ready') throw new Error('The connected KeepKey is not ready')
	if (!watchOnlyImportFlags(snapshot.featuresJson).imported) return state.deviceId === deviceId
	const { account } = watchOnlyReceiveAccount(deviceId)
	const res = await engine.wallet.getPublicKeys([
		{ addressNList: account.path, coin: 'Bitcoin', scriptType: account.scriptType, curve: 'secp256k1', showDisplay: false },
		{ addressNList: [84 + 0x80000000], coin: 'Bitcoin', scriptType: 'p2wpkh', curve: 'secp256k1', showDisplay: false },
	] as any)
	const got = res?.[0]?.xpub
	if (!got || toStandardXpub(got).xpub !== account.xpub) return false
	let masterFp: string | null = null
	try {
		if (!engine.isPassphraseWallet && res?.[1]?.xpub) masterFp = Buffer.from(masterFingerprintFromDepth1Xpub(res[1].xpub)).toString('hex')
	} catch { /* fingerprint stays as imported */ }
	// The emulator is not a KeepKey: it never marks an import verified or supplies its fingerprint.
	if (!engine.isEmulator) setImportedWalletVerified(deviceId, masterFp)
	return true
}

/** Next unused receive/change index from the active BTC backend; unavailable says so, never a silent guess. */
async function btcAddressIndicesFor(xpub: string, scriptType?: string, backend = getBtcBackend()) {
	if (!backend.addressIndices) {
		const mode = backend.kind === 'core' ? 'Bitcoin Core scantxoutset' : 'offline mode'
		return {
			receiveIndex: 0,
			changeIndex: 0,
			discoveryAvailable: false,
			source: backend.kind,
			warning: `${mode} cannot prove which addresses were previously used. Index 0 is shown as a manual starting point; verify or select the intended index before receiving.`,
		}
	}
	try {
		const btcNetworkId = CHAINS.find(c => c.id === 'bitcoin')!.networkId
		return await withTimeout(
			backend.addressIndices({ network: btcNetworkId, xpub, scriptType }),
			PIONEER_TIMEOUT_MS,
			`${backend.kind} address discovery`,
		)
	} catch (e: any) {
		console.warn(`[getBtcAddressIndices] ${backend.kind} discovery failed:`, e.message)
		return {
			receiveIndex: 0,
			changeIndex: 0,
			discoveryAvailable: false,
			source: backend.kind,
			warning: `Address history lookup failed. Index 0 is not proven unused; verify or select the intended index before receiving.`,
		}
	}
}

async function getWatchOnlyHistoryContext(deviceId?: string) {
	if (engine.isPassphraseWallet) throw new Error('Watch-only history is unavailable during a hidden wallet session')
	const { getDeviceSnapshotById } = await import('./db')
	const snapshot = deviceId ? getDeviceSnapshotById(deviceId) : getLatestDeviceSnapshot()
	if (!snapshot) throw new Error('No saved wallet available for history')
	const bitcoinOnly = bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson)
	const scope = bitcoinOnly
		? watchOnlyBitcoinScope(snapshot.deviceId, getCachedPubkeys(snapshot.deviceId))
		: watchOnlyWalletScope(snapshot.deviceId, getSetting(`seed_eth_${snapshot.deviceId}`))
	if (!scope) throw new Error('Connect this wallet once to identify its saved transaction history')
	return { snapshot, scope }
}

/** The seed identity (lowercased ETH idx0) under which the in-memory account
 *  managers' CURRENT data was derived. This is the staleness anchor that works
 *  even when only the BTC manager is initialized — BTC xpubs have no cheap
 *  identity to compare to the device, but the stamp records which seed they
 *  belong to, so a later consumer can detect a change. null = unknown (cold,
 *  or just reset); the next fresh init re-stamps it. */
let managersSeedOwner: string | null = null

/** Reset BOTH in-memory account managers and drop the seed stamp. Single choke
 *  point so every reset path (device swap, needs_passphrase, seed-changed, the
 *  staleness purge) keeps managersSeedOwner in lock-step with the managers. */
function resetSeedManagers(): void {
	hiddenZcashMemory = null
	shieldedRead = null
	btcAccounts.reset()
	evmAddresses.reset()
	managersSeedOwner = null
	// The Zcash sidecar's device-verified flag is per-wallet. A same-handle
	// passphrase / hidden-wallet toggle changes the active wallet WITHOUT firing
	// seed-changed, but DOES route through a resetSeedManagers() path (the
	// needs_passphrase handler and the result-based reconcile). Drop the sticky
	// flag here so the next balance / scan / send re-derives the device FVK and
	// fail-closes instead of bleeding the previous wallet's shielded balance
	// (FS-1). The lazy purge in ensureZcashDeviceMatch then rebuilds the sidecar
	// for the active wallet on first access.
	zcashDeviceVerified = false
	zcashVerifiedThisSession = false
}

/** Seed-staleness guard — the single authority for "do the in-memory account
 *  managers belong to the seed currently on the device?".
 *
 *  Staleness is detected two ways (either triggers a purge):
 *   1. STAMP: the seed the managers were derived under (managersSeedOwner)
 *      differs from `truth`. Works for ANY initialized manager — critically the
 *      BTC-only case, where getBtcAccounts can initialize BTC independently and
 *      there is no EVM index-0 to compare.
 *   2. EVM index-0 proof: evmAddressPath(0) IS the seed-identity path, so the
 *      EVM manager's index-0 address MUST equal `truth`. Direct, stamp-free
 *      proof (defense-in-depth; pinned by __tests__/seed-reconcile.test.ts).
 *
 *  A mismatch means the managers (and everything derived from them: displayed
 *  addresses, BTC xpubs, balances, and tx-build inputs) belong to a previous
 *  wallet — passphrase toggled, hidden→standard transition, reconnect with a
 *  cached passphrase — none of which reliably fire the event-based resets (see
 *  src/shared/seed-reconcile.ts for the full blind-spot inventory).
 *
 *  On purge: reset both managers (the next init re-derives from the device),
 *  push empty sets so the UI drops stale addresses immediately, wipe the
 *  deviceId-scoped DB cache, and tell the frontend to clear + force-refresh.
 *
 *  Never purges on uncertainty: truth==null or no initialized manager no-op. */
function reconcileSeedManagers(truth: string | null | undefined, source: string): boolean {
	if (!truth) return false
	const t = truth.toLowerCase()
	if (!evmAddresses.isInitialized && !btcAccounts.isInitialized) {
		// Nothing populated yet — the next init stamps. Drop any orphan stamp.
		managersSeedOwner = null
		return false
	}
	const evmIdx0 = evmAddresses.isInitialized ? (evmAddresses.getAddressByIndex(0)?.address ?? null) : null
	const stampStale = isManagerSeedStale(t, managersSeedOwner)
	const evmStale = isManagerSeedStale(t, evmIdx0)
	if (!stampStale && !evmStale) {
		// Fresh. Adopt the stamp if managers were initialized via a path that
		// didn't set one (keeps the BTC-only anchor populated).
		if (managersSeedOwner == null) managersSeedOwner = t
		return false
	}
	console.warn(`[Vault] STALE WALLET PURGE (${source}): owner=${managersSeedOwner} evmIdx0=${evmIdx0} device=${t} — resetting account managers`)
	resetSeedManagers()
	try { rpc.send['btc-accounts-update'](btcAccounts.toAccountSet()) } catch { /* webview not ready */ }
	try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch { /* webview not ready */ }
	// A fetch that ran with the stale managers may have persisted the WRONG
	// wallet's pubkeys/balances under this deviceId — wipe so the next fetch
	// rebuilds. Run this UNCONDITIONALLY (not gated on !isPassphraseWallet):
	// clearing only REMOVES rows — it never writes hidden-wallet data to disk —
	// so it's privacy-safe even mid-passphrase-probe. The old gate let stale
	// rows survive the conservative cached-passphrase reconnect window (skipped
	// on the hidden leg, then matched on the standard re-emit so no second purge
	// ever cleared them).
	const devId = engine.getDeviceState().deviceId
	if (devId) {
		try {
			clearCachedPubkeys(devId)
			clearBalances(devId)
			console.warn(`[Vault] STALE WALLET PURGE (${source}): cleared cached pubkeys + balances for ${devId}`)
		} catch { /* non-fatal */ }
	}
	alphaReview.clear()
	try { rpc.send['wallet-data-purged']({ reason: source }) } catch { /* webview not ready */ }
	// An open Audit wizard's findings are no longer authoritative once the seed
	// changed underneath it — mark its run stale so the UI prompts a re-run.
	markAuditsStale(source)
	return true
}

/** Shared seed-freshness boundary for ALL manager consumers (balances, signing,
 *  account views). Derives the seed identity FRESH from the device and purges
 *  the managers if they belong to a different seed, BEFORE the caller reads or
 *  initializes them. Returns the live identity (null if underivable) and whether
 *  a purge happened. Callers that (re)POPULATE the managers must stampManagers()
 *  with the returned truth afterward so a later consumer can detect the next
 *  seed change — especially on the BTC-only path. */
async function ensureManagersForSeed(source: string): Promise<{ truth: string | null; purged: boolean }> {
	const truth = await engine.deriveSeedIdentity()
	const purged = reconcileSeedManagers(truth, source)
	return { truth, purged }
}

/** Record the seed identity the managers' data now belongs to. Call AFTER a
 *  successful (re)initialize so reconcileSeedManagers' stamp check is armed. */
function stampManagers(truth: string | null | undefined): void {
	if (truth) managersSeedOwner = truth.toLowerCase()
	notifyVaultWalletMembership()
}

/** Seed own-wallet Address Book entries for EVERY known device from the persisted
 *  watch-only balance cache — so the book shows all the user's wallets (not just
 *  the connected one), each attributable to its device. Cheap, idempotent (INSERT
 *  OR IGNORE), no device calls. Caller must gate on !engine.isPassphraseWallet.
 *  walletId is reconstructed as `${deviceId}:${ethAddr}` (matching getWalletDbScope)
 *  so the connected device's cache-seed dedupes against its live getBalances seed. */
function seedOwnFromCache(): void {
	try {
		const rows = getBalancesForOwnSeed()
		if (rows.length === 0) return
		const labels = getDeviceLabelMap()
		const chainById = new Map(getAllChains().map(c => [c.id, c]))
		const byDevice = new Map<string, Array<{ chainId: string; address: string }>>()
		for (const r of rows) {
			if (!labels[r.deviceId]) continue // only registered devices (skip 'unknown'/unlabeled)
			const list = byDevice.get(r.deviceId) || []
			list.push({ chainId: r.chainId, address: r.address })
			byDevice.set(r.deviceId, list)
		}
		for (const [deviceId, drows] of byDevice) {
			const ethAddr = drows.find(r => r.chainId === 'ethereum')?.address
			const walletId = ethAddr ? `${deviceId}:${ethAddr.toLowerCase()}` : deviceId
			const seeds: OwnAddressSeed[] = []
			for (const r of drows) {
				const ch = chainById.get(r.chainId)
				if (!ch) continue
				seeds.push({ address: r.address, networkId: ch.networkId, chainId: ch.id, chainFamily: ch.chainFamily, symbol: ch.symbol, label: ch.symbol })
			}
			if (seeds.length) syncOwnAddressBook({ deviceId, walletId }, seeds)
		}
	} catch (e: any) {
		console.warn('[seedOwnFromCache] failed:', e?.message)
	}
}

const pendingScopedApiLogs: ApiLogEntry[] = []

function flushPendingScopedApiLogs() {
	const scope = getWalletDbScope()
	if (!scope || engine.isPassphraseWallet || pendingScopedApiLogs.length === 0) return
	const pending = pendingScopedApiLogs.splice(0)
	for (const entry of pending) {
		if (entryIsStale(entry)) continue // queued before a seed change
		const scopedEntry = { ...entry, ...scope }
		try { insertApiLog(scopedEntry) } catch { /* db not ready */ }
		try { rpc.send['api-log'](scopedEntry) } catch { /* webview not ready */ }
		if (scopedEntry.activityType) onActivityLogged(scopedEntry)
	}
}

// Swap assets meeting the device's minimum firmware — Pioneer's swappable
// list minus any chain whose minFirmware the device doesn't meet (e.g. ZEC on
// firmware < 7.17.0). Nu7 signing qualification is checked separately. Single source shared by the RPC handler and the REST
// callback so both surfaces gate identically.
async function deviceSwapAssets(retry = false) {
	const { getSwapAssets } = await import('./swap')
	const assets = await getSwapAssets(retry)
	const fw = engine.getDeviceState().firmwareVersion
	const chainMap = new Map(getAllChains().map(c => [c.id, c]))
	return assets.filter(a => {
		const chain = chainMap.get(a.chainId)
		return chain ? isChainSupported(chain, fw) : false
	})
}

async function resolveDeviceSwapAsset(key: string) {
	const { resolveSwapAsset } = await import('./swap-asset-resolver')
	return resolveSwapAsset(key, { assets: await deviceSwapAssets(), chains: getAllChains(),
		firmwareVersion: engine.getDeviceState().firmwareVersion,
		tokenDecimals: async (networkId, contractAddress) => {
			if (networkId.startsWith('solana:')) return (await (await import('./solana-token')).resolveSolanaMint(contractAddress, getSetting('solana_rpc_endpoint') || undefined))?.decimals
			const pioneer = await getPioneer()
			const response = await pioneer.GetTokenDecimals({ networkId, contractAddress })
			const raw = response?.data?.decimals ?? response?.data
			return typeof raw === 'number' ? raw : undefined
		},
	})
}

// Callbacks bridge REST → RPC UI
const restCallbacks: RestApiCallbacks = {
	onApiLog: (entry: ApiLogEntry) => {
		if (entryIsStale(entry)) {
			console.warn(`[api-log] dropped ${entry.method} ${entry.route}: wallet session changed mid-request`)
			return
		}
		const scope = getWalletDbScope()
		const scopedEntry = scope ? { ...entry, ...scope } : entry
		try { rpc.send['api-log'](scopedEntry) } catch { /* webview not ready */ }
		// PRIVACY: Don't persist API activity from passphrase wallets to disk.
		if (!engine.isPassphraseWallet && scope) {
			try { insertApiLog(scopedEntry) } catch { /* db not ready */ }
		} else if (!engine.isPassphraseWallet && !scope) {
			pendingScopedApiLogs.push(entry)
			if (pendingScopedApiLogs.length > 100) pendingScopedApiLogs.shift()
		}
		// REST broadcasts/signs (kkclient etc.) reach the activity list, balances and
		// confirmation tracking here. Queued (pre-scope) rows are announced on flush.
		if (entry.activityType && (scope || engine.isPassphraseWallet)) onActivityLogged(scopedEntry)
		},
		onActivityChanged: () => notifyActivityChanged(),
		prepareBitcoinHistory: async (walletId, isCurrent, dryRun) => {
			const wallet = engine.wallet
			if (!wallet || !isCurrent()) throw new Error('Wallet changed before Bitcoin history scan')
			const { truth } = await ensureManagersForSeed('REST activity rebuild')
			if (!isCurrent()) throw new Error('Wallet changed before Bitcoin history scan')
			await btcAccounts.refreshForBalance(wallet)
			if (!isCurrent()) throw new Error('Wallet changed while loading Bitcoin accounts')
			stampManagers(truth)
			if (!dryRun) btcFlowContinuations.cancel(walletId)
			return {
				accountIndices: btcAccountIndices(), btcWalletXpubs,
				btcContinue: dryRun ? undefined : btcAmountContinuation(walletId, isCurrent, false),
			}
		},
		getSessionEpoch: () => activitySessionEpoch,
		resolveChain: (networkId: string) => findChainByNetwork(networkId, undefined, getAllChains()),
	onSigningRequest: async (info: SigningRequestInfo, signal?: AbortSignal) => {
		attachSigningPolicySnapshot(info)
		attachSafeKnownAddresses(info)
		await attachSafeCallPreviews(info)
		await attachSafeProxyWarnings(info)
		await attachSafeMessagePreimage(info)
		// Emulator test tape only; a real device is never recorded or marked.
		const taping = engine.isEmulator && process.env.KEEPKEY_TEST_EMULATOR_CONTROL === '1' && reviewTapeRecording()
		if (taping) recordReviewCard(info)
		// Local integration runs may bypass only the host preview gate so a test
		// driver can inspect the real firmware screens one at a time. The device
		// confirmation path remains interactive and unchanged.
		// Emulator only: never skips the approval screen for a real device.
		// A recording tape shows the real card instead: it reports what it
		// renders and then answers itself the way its buttons allow.
		if (taping) info.testReview = true
		else if (process.env.KEEPKEY_TEST_APPROVE_HOST_SIGNING === '1' && engine.isEmulator) {
			console.log(`[REST] Explicit test environment approved host signing gate for ${info.method}`)
			return { approved: true }
		}
		signingReviewSessions.begin(info.id, info.deviceReview?.deviceId, activitySessionEpoch, engine.isEmulator)
		pendingSigningApprovalInfo.set(info.id, info)
		try { rpc.send['signing-request'](info) } catch { /* webview not ready */ }
		acquireWindowFocus()
		try {
			const decision = await requestSigningApprovalDecision(info.id, signal)
			if (!decision.approved) signingReviewSessions.end(info.id)
			return decision
		} catch (error) {
			signingReviewSessions.end(info.id)
			throw error
		} finally {
			pendingSigningApprovalInfo.delete(info.id)
			releaseWindowFocus()
		}
	},
	onSigningDismissed: (id: string) => {
		signingReviewSessions.end(id)
		try { rpc.send['signing-dismissed']({ id }) } catch { /* webview not ready */ }
	},
	onSigningUpdated: (info: SigningRequestInfo) => {
		try { rpc.send['signing-updated'](info) } catch { /* webview not ready */ }
	},
	// AdvancedMode off over REST ends the Studio provider-key session too.
	onPolicyApplied: (policy) => { providerKeySession.onPolicy(policy) },
	// The window comes to the front so a pairing prompt is never missed (owner
	// 12-06). That is safe because the prompt focuses nothing and Enter does not
	// connect (H12): only a press on Connect does.
	onPairRequest: (info) => {
		try { rpc.send['pair-request'](info) } catch { /* webview not ready */ }
		acquireWindowFocus()
	},
	onPairDismissed: () => {
		releaseWindowFocus()
		try { rpc.send['pair-dismissed']({}) } catch { /* webview not ready */ }
	},
	getVersion: () => appVersionCache,
    getSyncDiagnostics: () => ({ balanceSync: balanceSync.snapshot(), recentSyncs: balanceSync.recent(), connectivity: networkProbes.slice(-20) }),
	emuSigningOp: (fn, details) => emuSigningOp(fn, details),
	getSwapUiState: () => getSwapUiState(),
	getDeviceSwapAssets: () => deviceSwapAssets(),
	resolveSwapAsset: resolveDeviceSwapAsset,
	validateSwapExecutionHeadless: (params) => {
		requireOnline('swap execution')
		if (!engine.wallet) throw new Error('No device connected')
		const lease = swapQuoteLeases.claim(params, activitySessionEpoch)
		lease.finish(false)
		return lease.params
	},
	sendSwapCmd: (cmd) => {
		try { rpc.send['swap-cmd'](cmd) } catch { /* webview not ready */ }
	},
	// Headless clients supply their own quote UI. REST requires local payout
	// review before execution, and the device approves each signature.
	getSwapQuoteHeadless: (params) => headlessSwapQuote(params),
	executeSwapHeadless: (params) => headlessExecuteSwap(params, () => { /* headless: no WebView substage */ }),
	executeSolanaSwapHeadless: (params, checkSession) => headlessExecuteSwap(params, () => {}, true, checkSession),
	refreshSwapStatus: async (txid, scope, rescan) => {
		requireOnline('swap refresh')
		const { refreshSwap } = await import('./swap-tracker')
		return refreshSwap(txid, scope.deviceId, scope.walletId, rescan)
	},
	// Extension sends (POST /api/v2/tx/build): the in-app send's own build. The
	// sender is always Desktop's: the client only names (accountIndex, scriptType)
	// of the user's own accounts. A named UTXO account (BTC included) is derived
	// on the device by buildTxForCurrentWallet from its account path; BTC without
	// a script type resolves to an xpub Desktop already owns. Never a client key.
	buildTxHeadless: async (r) => {
		const chain = getAllChains().find(c => c.id === r.chainId)
		if (!chain) throw new HttpError(400, `Unknown chain: ${r.chainId}`, { code: 'UNSUPPORTED_ASSET' })
		const params = txBuildParams(r, chain, btcAccounts.toAccountSet())
		if (!r.tokenCaip) return buildTxForCurrentWallet(params)
		if (chain.chainFamily === 'cosmos') return buildTxForCurrentWallet({ ...params, tokenDecimals: chain.decimals })
		// Decimals come from the mint on chain, never from the client.
		const { resolveSolanaMint } = await import('./solana-token')
		const meta = await resolveSolanaMint(r.tokenCaip.split('/token:')[1], getSetting('solana_rpc_endpoint') || undefined)
		if (!meta) throw new HttpError(422, 'Could not read this token mint from Solana', { code: 'BUILD_FAILED' })
		const built = await buildTxForCurrentWallet({ ...params, tokenDecimals: meta.decimals })
		return { ...built, token: { to: r.to, amount: r.amount!, symbol: meta.symbol } }
	},
	zcashSchedulePostTxRescans: () => schedulePostZcashTxRescans(),
	zcashPreSendGate: async (account: number) => {
		// Same fail-closed preflight the RPC send path runs: prove the FVK belongs
		// to the connected device (purges stale state on mismatch) THEN catch the
		// note set up to tip. A device-comms failure throws and aborts the send.
		// `force` re-derives every send so a same-handle passphrase/hidden-wallet
		// toggle can't slip through the session-sticky verified flag (P2-E).
		await ensureZcashDeviceMatch(account, true)
		await ensureZcashScanFresh()
	},
	zcashVerifyWallet: async (account: number) => {
		// Read-only REST balance still exposes local shielded state, so prove the
		// sidecar DB belongs to the connected device before returning it.
		await ensureZcashDeviceMatch(account)
	},
	// XMR over REST is sign or nothing: only while Monero is on and the connected
	// firmware (or a reviewed signing emulator build) can sign it.
	monero: {
		unavailable: () => !MONERO_FEATURE ? MONERO_NOT_IN_BUILD
			: !moneroEnabled ? 'Monero is turned off in KeepKey Desktop Settings'
			: offlineMode ? 'Monero is unavailable in offline mode'
			: !(supportsMoneroSigning(engine.getDeviceState().capabilities) || moneroSigningEmulatorActive())
				? 'Monero needs a connected KeepKey whose firmware can sign Monero'
			: undefined,
		getStatus: async () => {
			if (moneroHiddenWallet(engine)) { invalidateMoneroWallet(); return moneroHiddenWalletStatus(moneroEnabled) }
			return getMoneroWallet().getStatus()
		},
		getAddress: (params) => getMoneroWallet().getAddress(params),
		prepareSend: (params) => getMoneroWallet().prepareSend(params),
		send: (params) => getMoneroWallet().send(params),
	},
	getPioneer: () => getPioneer(),
	getPioneerApiBase: () => getPioneerApiBase(),
}

/** Start or stop the REST API server based on the persisted setting */
async function applyRestApiState(when: 'startup' | 'settings') {
	if (restApiEnabled && !restServer) {
		restServer = await startRestApiOrReport(REST_API_PORT, when, desktopRestStartDeps({
			start: () => startRestApi(engine, auth, REST_API_PORT, restCallbacks),
			port: REST_API_PORT,
			mainWindow: () => _mainWindow,
			showMessageBox: (dialog) => Utils.showMessageBox(dialog),
			exit: (code) => process.exit(code),
		}))
		if (restServer) {
			console.log(`[Vault] REST API started on port ${REST_API_PORT}`)
		} else {
			// Settings only (startup has quit): the port is taken, so the REST API stays off.
			restApiEnabled = false
			setSetting('rest_api_enabled', '0')
		}
	} else if (!restApiEnabled && restServer) {
		restServer.stop()
		restServer = null
		console.log('[Vault] REST API stopped')
	}
}

// REST API started in deferredInit() after DB is ready

// ── Wallet-session quote authorization and tracker data ──────────────
import type { SwapQuote, SwapQuoteParams, ExecuteSwapParams, SwapResult, BuildTxParams, BuildTxResult } from '../shared/types'
import type { SwapSigningTx, SwapSubStage } from './swap'
import { isThorchainBankToken, thorchainBankTokenFirmwareOK, THORCHAIN_BANK_TOKEN_MIN_FW } from '../shared/swap-support-matrix'
import { watchOnlyAddressMismatchMessage } from '../shared/watch-only-verify'
import { MONERO_FEATURE } from '../shared/flags'
const swapQuoteLeases = createSwapQuoteLeases()

// ── Emulator session (start, switch, build change) ───────────────────
async function emulatorSessionDeps(): Promise<import('./emulator-session').EmulatorSessionDeps> {
	const emu = await import('./emulator')
	const { listFlashImages } = await import('./emulator-keychain')
	const { listEmulatorBuilds } = await import('./emulator-library')
	const { openEmulatorWindow, closeEmulatorWindow } = await import('./emulator-window')
	return {
		getEmulatorStatus: emu.getEmulatorStatus, getActiveFlashName: emu.getActiveFlashName,
		stopEmulator: emu.stopEmulator, initEmulator: emu.initEmulator,
		openWindow: openEmulatorWindow, closeWindow: closeEmulatorWindow,
		connectEmulator: () => engine.connectEmulator(), disconnectEmulator: () => engine.disconnectEmulator(),
		firmwareVersion: () => engine.getDeviceState().firmwareVersion || undefined,
		listFlashImages, library: emu.getRuntimeLibrary, builds: () => listEmulatorBuilds(),
	}
}

// ── Emulator confirm helper ──────────────────────────────────────────
// Setup-op confirm (wipe / loadDevice / applySettings): the firmware shows
// confirmation screens; on the emulator we auto-press through them via the same
// reactive gate as signing (emuGatedConfirm), but in AUTO mode — each firmware
// ButtonRequest gets an immediate approve, no user click. The confirmCount
// argument is now legacy/ignored (the gate reacts per ButtonRequest instead of
// pre-writing a fixed count).
async function emuConfirmOp(fn: () => Promise<any>, _confirmCount = 2): Promise<any> {
	const { emuGatedConfirm } = await import('./emulator-window')
	return emuGatedConfirm(fn, engine.emuDelegate, { interactive: false })
}

// Research signing only runs on a verified signing-enabled emulator build (never in signed releases).
let moneroSigningBuild: { key: string; signing: boolean } | null = null
function moneroSigningEmulatorActive(): boolean {
    const path = engine.isEmulator && moneroEnabled ? getLoadedEmulatorLibPath() : null
    if (!path) return false
    if (moneroSigningBuild?.key !== path) moneroSigningBuild = { key: path, signing: listEmulatorBuilds().some(build => build.signingEnabled && build.path === path && REVIEWED_MONERO_SIGNING_SHA256.has(build.id)) }
    return moneroSigningBuild.signing
}
function requireMoneroEnabled() {
    if (!moneroEnabled) throw new Error('Monero is turned off in KeepKey Desktop Settings')
}
function getMoneroWallet() {
    if (moneroHiddenWallet(engine)) invalidateMoneroWallet()
    assertMoneroStandardWallet(engine)
    requireMoneroEnabled()
    if (!moneroWallet) moneroWallet = createMoneroFailoverVault({
      assertAllowed: () => assertMoneroStandardWallet(engine),
      create: getConfig => createMoneroVault({
        engine, confirm: emuSigningOp, signingEmulator: moneroSigningEmulatorActive,
        watchStore: createMoneroWatchStore({ database: getDb, profile: Utils.paths.userData }),
        coreVerifier: createMoneroCoreVerifier({ text: source => backendText(getSetting('app_language'), source) }),
        text: source => backendText(getSetting('app_language'), source),
        onTransportFailure: transport => {
            if (engine.wallet?.transport === transport) return engine.retryConnect()
        },
        // Unknown-outcome broadcasts survive a restart (owner-only file beside the app database).
        pendingStore: createFilePendingStore(path.join(Utils.paths.userData, 'monero')),
        getConfig,
      }),
        getConfig: () => ({ enabled: moneroEnabled, offline: offlineMode,
            daemonUrl: getSetting('monero_daemon_url') || MONERO_DEFAULT_NODE,
            restoreHeight: storedRestoreHeight(getSetting('monero_restore_height')) }),
    })
    return moneroWallet
}
function invalidateMoneroWallet() {
    moneroWallet?.invalidate()
    moneroSession = null
}

const localMoneroNode = createMoneroNodeManager({ stateFile: path.join(Utils.paths.userData, 'monero-node.json') })
// Adopt only a daemon matching our saved binary/config/directory. Resume a sync
// on launch only after the user has explicitly pressed Start in Vault.
async function resumeLocalMoneroNode() {
    if (!moneroEnabled) return
    if (offlineMode) { await localMoneroNode.stop(); return }
    await localMoneroNode.status()
    if (moneroEnabled && getSetting('monero_node_autostart') === '1'
        && moneroNodeMode(getSetting('monero_node_mode'), getSetting('monero_daemon_url')) === 'local') await localMoneroNode.start()
}

// ── Emulator interactive signing helper ─────────────────────────────
// Wraps signing/address-display operations that need user confirmation
// on the emulator window. Setup ops (loadDevice, wipe) keep using
// emuConfirmOp for auto-confirm.
/** Device prompts and pending quotes belong to one unlocked wallet session. */
function magiContext(): import('./swap/magi-runtime').MagiRuntimeContext {
	if (!MAGI_SWAPS || getSetting('hive_enabled') !== '1') throw new Error('Magi swaps are disabled')
	const wallet = engine.wallet
	const deviceState = engine.getDeviceState()
	const scope = getWalletDbScope()
	if (!wallet || deviceState.state !== 'ready' || !scope || isBitcoinOnlyVariant(deviceState.firmwareVariant)) {
		throw new Error('Unlock a compatible KeepKey first')
	}
	const epoch = activitySessionEpoch
	const hidden = engine.isPassphraseWallet
	const assertCurrent = () => {
		if (getSetting('hive_enabled') !== '1' || epoch !== activitySessionEpoch || wallet !== engine.wallet ||
			hidden !== engine.isPassphraseWallet || getWalletDbScope()?.walletId !== scope.walletId ||
			engine.getDeviceState().state !== 'ready') throw new Error('The Hive wallet session changed')
	}
	return {
		wallet, deviceState, assertCurrent, walletScope: scope.walletId,
		session: `${epoch}:${hidden}:${scope.walletId}`,
		signOp: (fn, details) => engine.withDeviceOperation(async () => {
			assertCurrent()
			const sign = () => { assertCurrent(); return fn() }
			const result = engine.isEmulator ? await emuSigningOp(sign, details) : await sign()
			assertCurrent()
			return result
		}, { rejectIfBusy: true, origin: 'desktop' }),
		store: hidden ? null : { get: getSetting, set: setSetting },
	}
}

async function emuSigningOp(
	fn: () => Promise<any>,
	details: { operation: string; opLabel?: string; chain?: string; to?: string; toLabel?: string; value?: string; fee?: string; memo?: string },
): Promise<any> {
	const { emuInteractiveConfirm } = await import('./emulator-window')
	return emuInteractiveConfirm(fn, details, engine.emuDelegate)
}

/** Ask the device to trust a provider's key for this session. The device
 * shows its name, fingerprint and "NOT verified by KeepKey". */
async function loadProviderSigner(signer: RuntimeEvmSigner): Promise<void> {
	const load = () => (engine.wallet as any).loadClearsignSigner({
		keyId: signer.keyId,
		pubkey: Uint8Array.from(Buffer.from(signer.publicKeyHex, 'hex')),
		alias: signer.alias,
	})
	if (engine.isEmulator) await emuSigningOp(load, {
		operation: 'loadClearsignSigner', opLabel: `Trust ${signer.alias} (${signer.deviceFingerprint})`, chain: 'Ethereum',
	})
	else await load()
}

// F5: best-effort confirm fields for the Cosmos-family tx shape (Cosmos/THOR/
// Maya/Osmosis). All accesses are guarded — a missing/odd field just omits that
// row; it never throws or changes signing. Amounts are shown in raw base units
// (no fake decimal conversion — the device shows what it shows).
function cosmosConfirmDetails(operation: string, chain: string, params: any) {
	const tx = params?.tx ?? params
	const msg = tx?.msg?.[0]?.value ?? tx?.msg?.[0]
	const feeAmt = tx?.fee?.amount?.[0]?.amount
	const memo = tx?.memo || undefined

	// Recipient: a real payee (MsgSend) vs a validator (MsgDelegate/Undelegate).
	// NEVER fall back to delegator_address — that is the user's OWN address and
	// would read as a self-transfer while the funds actually bond to a validator.
	const payee = msg?.to_address ?? msg?.recipient ?? msg?.receiver
	const validator = msg?.validator_address
	let to: string | undefined
	let toLabel: string | undefined
	if (typeof payee === 'string') to = payee
	else if (typeof validator === 'string') { to = validator; toLabel = 'Validator' }

	// Amount + denom across the message shapes:
	//   MsgSend            → amount[]  (array of {denom, amount})
	//   MsgDelegate/Undel. → amount    (single {denom, amount} object)
	//   MsgDeposit (THOR/  → coins[]   ({asset, amount}, no `amount` field)
	//     Maya swaps + name registration)
	// Pick the right object so neither the amount nor the denom is dropped.
	const amtAny = msg?.amount
	const amtObj = (Array.isArray(amtAny) ? amtAny[0]
		: (amtAny && typeof amtAny === 'object' ? amtAny : undefined))
		?? msg?.coins?.[0]
	const amtRaw = amtObj?.amount ?? (typeof amtAny !== 'object' ? amtAny : undefined)
	const denom = amtObj?.denom ?? amtObj?.asset
	const value = amtRaw != null && typeof amtRaw !== 'object'
		? String(amtRaw) + (denom ? ' ' + denom : '')
		: undefined

	return {
		operation, chain, to, toLabel, value,
		fee: feeAmt != null ? String(feeAmt) : undefined,
		memo,
	}
}

// Zcash amounts are zatoshi (1 ZEC = 1e8 zatoshi). Show a unit-labeled value so
// "50000000" doesn't read as a huge ZEC magnitude. Display-only; the device
// renders its own base-unit view. Zatoshi stays well within Number's safe range
// (max supply 21M ZEC * 1e8 ≈ 2.1e15 < 9e15).
function zecAmount(zatoshi: any): string | undefined {
	const n = Number(zatoshi)
	if (!Number.isFinite(n)) return undefined
	return (n / 1e8).toFixed(8).replace(/\.?0+$/, '') + ' ZEC'
}

// Zcash own-wallet address-book rows store the account XPUB (not a send
// target), so the picker used to hide every own-device ZEC wallet. Derive the
// index-0 transparent address (m/.../0/0 — the same one the receive page
// shows) so other devices' ZEC wallets are pickable. Pure derivation, cached
// per xpub since the book reloads on every picker open.
const zcashTAddrFromXpub = (() => {
	const cache = new Map<string, string | null>()
	return async (xpub: string): Promise<string | null> => {
		if (cache.has(xpub)) return cache.get(xpub)!
		let addr: string | null = null
		try {
			const { HDKey } = await import('@scure/bip32')
			const { sha256 } = await import('@noble/hashes/sha256')
			const { ripemd160 } = await import('@noble/hashes/ripemd160')
			const bs58 = (await import('bs58')).default
			const pub = HDKey.fromExtendedKey(xpub).derive('m/0/0').publicKey
			if (pub) {
				const h160 = ripemd160(sha256(pub))
				const payload = new Uint8Array(2 + h160.length)
				payload.set([0x1c, 0xb8]) // ZEC transparent P2PKH version → "t1…"
				payload.set(h160, 2)
				const checksum = sha256(sha256(payload)).slice(0, 4)
				const full = new Uint8Array(payload.length + 4)
				full.set(payload)
				full.set(checksum, payload.length)
				addr = bs58.encode(full)
			}
		} catch (e: any) {
			console.warn('[addressbook] zcash t-addr derivation failed:', e?.message)
		}
		cache.set(xpub, addr)
		return addr
	}
})()

// Record a shielded-flow broadcast in the activity feed. Blockbook can NEVER
// see a z→z send (no transparent addresses touched) and misreads shield/
// unshield value flows, so the vault is the only source of truth for these —
// without this record a private send is invisible in history forever.
// Same privacy rule as broadcastTx: DB write is standard-wallet only
// (api_log is part of hidden-wallet deniability), UI push always.
function logZcashShieldedActivity(activityType: 'broadcast' | 'shield' | 'unshield', txid: string, amountZat: number, to?: string, sessionEpoch?: number) {
	if (!txid) return
	const scope = getWalletDbScope()
	const n = Number(amountZat)
	const meta = {
		// Human units, no suffix — app-source rows render amount verbatim + symbol.
		value: Number.isFinite(n) ? (n / 1e8).toFixed(8).replace(/\.?0+$/, '') : undefined,
		to,
		chainId: 'zcash',
		chainSymbol: 'ZEC',
		shielded: true,
		}
		const logEntry: ApiLogEntry = { ...(scope || {}), method: 'RPC', route: `zcashShielded/${activityType}`, timestamp: Date.now(), durationMs: 0, status: 200, appName: 'vault', txid, chain: 'ZEC', activityType, responseBody: meta, sessionEpoch }
	if (entryIsStale(logEntry)) return // session ended mid-send: never attribute it to the next wallet
	if (scope && !engine.isPassphraseWallet) insertApiLog(logEntry)
	try { rpc.send['api-log'](logEntry) } catch { /* webview not ready */ }
	onActivityLogged(logEntry)
}

// ── Live activity ────────────────────────────────────────────────────────
// Every activity write ends in notifyActivityChanged(); the activity views
// refetch on 'activity-changed'. Coalesced so a burst (a scan upserting 40
// rows, swap-status polling) costs the UI one refetch.
let activityChangedTimer: ReturnType<typeof setTimeout> | undefined
function notifyActivityChanged(): void {
	if (activityChangedTimer) return
	activityChangedTimer = setTimeout(() => {
		activityChangedTimer = undefined
		try { rpc.send['activity-changed']({}) } catch { /* webview not ready */ }
	}, 250)
}

const chainBalanceReadGenerations = new Map<string, number>()

function sendPortfolioFault(payload: VaultRPCSchema['webview']['messages']['pioneer-error']): void {
	const send = rpc.send['pioneer-error'] as (value: VaultRPCSchema['webview']['messages']['pioneer-error']) => void
	send(payload)
}

/** An 18-decimal native amount in wei as a plain decimal string. */
function formatWei18(wei: bigint): string {
	const whole = (wei / 10n ** 18n).toString()
	const frac = (wei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '')
	return frac ? `${whole}.${frac}` : whole
}

/** Fetch one chain for manual refreshes and backend transaction updates. */
async function getChainBalance(params: { chainId: string; forceRefresh?: boolean; refreshReason?: ProviderRefreshReason }, isCurrent: () => boolean = () => true): Promise<ChainBalance> {
	const balanceReadStartedAt = Date.now()
	const ownerIsCurrent = isCurrent
	const requestEpoch = activitySessionEpoch
	const requestWallet = engine.wallet
	const requestDevice = engine.getDeviceState().deviceId
	const generation = (chainBalanceReadGenerations.get(params.chainId) || 0) + 1
	chainBalanceReadGenerations.set(params.chainId, generation)
	isCurrent = () => ownerIsCurrent() && requestEpoch === activitySessionEpoch
		&& !pioneerServerSwitching
		&& requestWallet === engine.wallet && requestDevice === engine.getDeviceState().deviceId
		&& chainBalanceReadGenerations.get(params.chainId) === generation
	const assertCurrent = () => { if (!isCurrent()) throw new Error('Balance refresh cancelled: wallet changed or a newer refresh started') }
	assertCurrent()
	if (!engine.wallet) throw new Error('No device connected')
	const chain = getAllChains().find(c => c.id === params.chainId)
	if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
	if (offlineMode) {
		const deviceId = engine.getDeviceState().deviceId
		const cached = !engine.isPassphraseWallet && deviceId ? getCachedBalances(deviceId) : null
		const balance = cached?.balances.find(balance => balance.chainId === chain.id)
		return balance ? { ...balance, syncState: balance.syncState === 'degraded' ? 'degraded' as const : 'stale' as const }
			: { chainId: chain.id, symbol: chain.symbol, balance: '0', balanceUsd: 0, address: '', syncState: 'degraded' as const }
	}
	// forceRefresh defaults TRUE: single-chain fetches are user-clicked
	// refreshes, post-send resyncs, or tx pushes — chain state changed, so
	// Pioneer's cache must be bypassed. Callers pass false only when the
	// cache is known-fresh.
	const forceRefresh = params.forceRefresh !== false
    const providerRefresh=paidProviderRefreshOptions(params.refreshReason ?? 'manual')
	// Chain gating (mirrors getBalances): firmware minimum + feature flags.
	// Returns the same empty-balance shape as the capability gate below —
	// throwing here would bounce flows that merely render the page (#310).
	const fwVersion = engine.getDeviceState().firmwareVersion
	if (!isChainSupported(chain, fwVersion)
		|| (chain.id === 'zcash-shielded' && !zcashPrivacyEnabled)
		|| (chain.id === 'hive' && !hiveEnabled)
		|| !networkOn(chain.id)) {
		console.warn(`[getBalance] ${chain.id}: unsupported on firmware ${fwVersion || '?'}, feature-flagged off or turned off — returning empty balance`)
		return { chainId: chain.id, symbol: chain.symbol, balance: '0', balanceUsd: 0, address: '', syncState: 'degraded' as const }
	}
	// Firmware-capability gate (mirrors getBalances): if this chain's address
	// message was already rejected as unknown, return an empty balance instead
	// of re-sending it — the failed round-trip can drop the device off USB and
	// bounce the user to the wallet picker (e.g. drilling into Hive to Receive).
	if (unsupportedDeviceMessages.has(capabilityKey(chain.id))) {
		console.warn(`[getBalance] ${chain.id}: firmware does not implement ${chain.rpcMethod} — returning empty balance`)
		return { chainId: chain.id, symbol: chain.symbol, balance: '0', balanceUsd: 0, address: '', syncState: 'degraded' as const }
	}
	const bitcoinSelfHost = chain.id === 'bitcoin' && getBtcBackend().kind !== 'pioneer'
	const pioneer = bitcoinSelfHost ? {} : await getPioneer()
	assertCurrent()
	const wallet = engine.wallet as any

	// Shared seed-staleness boundary — a single-chain refresh (AssetPage,
	// tx-push, post-send) can run before a full getBalances, so it must
	// also verify the managers against the device and purge if stale.
	const inventoryEpoch = activitySessionEpoch
	const inventoryWallet = engine.wallet
	const { truth: liveSeedIdentity } = await ensureManagersForSeed('getBalance')
	assertCurrent()

	// Build pubkey list — EVM chains send ALL multi-address entries, others send one
	const pubkeys: Array<{ caip: string; pubkey: string; sourcePubkey?: string; scriptType?: string; path?: string }> = []
	let displayAddress = '' // address shown in UI / used for swaps

	let inventoryComplete = true
	if (chain.id === 'bitcoin') {
		try { await btcAccounts.refreshForBalance(wallet) } catch (e: any) {
			console.warn('[getBalance] BTC accounts refresh failed:', e.message)
		}
		assertCurrent()
		const inventory = btcAccounts.balanceInventory(chain.caip)
		inventoryComplete = inventory.complete
		let btcPubkeyEntries = inventory.entries
		// Fallback: if btcAccounts empty, try cached pubkeys from DB (mirrors getBalances line 1069-1080)
		if (btcPubkeyEntries.length === 0) {
			const devId = engine.getDeviceState().deviceId
			if (devId && !engine.isPassphraseWallet && liveSeedIdentity) {
				const cachedPks = getCachedPubkeys(devId)
				const btcPks = cachedPks.filter(p => p.chainId === 'bitcoin' && p.xpub)
				if (btcPks.length > 0) {
					btcPubkeyEntries = btcPks.map(p => ({ caip: chain.caip, pubkey: p.xpub, scriptType: (p.scriptType || 'p2pkh') as any }))
					console.log(`[getBalance] BTC xpubs from cached_pubkeys DB fallback: ${btcPubkeyEntries.length}`)
				}
			}
		}
		// Last resort: derive single default xpub from device
		if (btcPubkeyEntries.length === 0) {
			const result = await wallet.getPublicKeys([{
				addressNList: chain.defaultPath.slice(0, 3),
				coin: chain.coin, scriptType: chain.scriptType, curve: 'secp256k1',
			}])
			assertCurrent()
			const xpub = result?.[0]?.xpub || ''
			if (!xpub) throw new Error(`Could not derive xpub for ${chain.coin}`)
			btcPubkeyEntries = [{ caip: chain.caip, pubkey: xpub, scriptType: (chain.scriptType || 'p2wpkh') as any }]
		}
		for (const entry of btcPubkeyEntries) pubkeys.push({
			caip: entry.caip,
			pubkey: utxoDiscoveryKey(entry.pubkey, entry.scriptType),
			sourcePubkey: entry.pubkey,
			scriptType: entry.scriptType,
		})
		// displayAddress left empty — UTXO: frontend auto-derives from device
	} else if (chain.chainFamily === 'utxo') {
		// Non-BTC UTXO: derive account-0 xpubs via the shared helper (standard
		// script-type set + the chain's own receive convention — see
		// utxoAccountScriptPaths for why the latter is load-bearing on LTC).
		const includeDgbTaproot = chain.id === 'digibyte'
			&& supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', fwVersion)
		const sps = trackedUtxoScriptPaths(chain, !engine.isPassphraseWallet && liveSeedIdentity ? getCachedPubkeys(engine.getDeviceState().deviceId || '') : [], includeDgbTaproot)
		const keys = await deriveUtxoKeys(chain, sps, requests => wallet.getPublicKeys(requests))
		assertCurrent()
		pubkeys.push(...keys)
		// Merge device-cached account-1+ xpubs (audit "track") so funds beyond
		// account 0 are spendable. Device-scoped, never written for passphrase
		// wallets. Mirrors the portfolio merge in getBalances.
		const utxoDevId = engine.getDeviceState().deviceId
		if (utxoDevId && liveSeedIdentity && !engine.isPassphraseWallet) {
			const seen = new Set(pubkeys.map(p => `${p.caip}:${p.pubkey}`))
			for (const pk of getCachedPubkeys(utxoDevId)) {
				if (pk.chainId !== chain.id || !pk.xpub || keys.some(key => key.path === pk.path && key.scriptType === pk.scriptType) || seen.has(`${chain.caip}:${utxoDiscoveryKey(pk.xpub, pk.scriptType)}`)) continue
				pubkeys.push({ caip: chain.caip, pubkey: utxoDiscoveryKey(pk.xpub, pk.scriptType), sourcePubkey: pk.xpub, path: pk.path, scriptType: pk.scriptType }); seen.add(`${chain.caip}:${utxoDiscoveryKey(pk.xpub, pk.scriptType)}`)
			}
		}
	} else if (chain.chainFamily === 'evm') {
		// EVM multi-address: send all tracked addresses (matches getBalances behavior)
		if (!evmAddresses.isInitialized) {
			try { await evmAddresses.initialize(wallet) } catch (e: any) {
				console.warn(`[getBalance] EVM addresses init failed:`, e.message)
			}
		}
		assertCurrent()
		const evmEntries = evmAddresses.getAllPubkeyEntries([chain])
		if (evmEntries.length > 0) {
			for (const entry of evmEntries) pubkeys.push({ caip: entry.caip, pubkey: entry.pubkey, path: pathToBip32(evmAddressPath(entry.addressIndex)) })
			const selectedAddr = evmAddresses.getSelectedAddress()
			displayAddress = selectedAddr?.address || evmEntries[0].pubkey
		} else {
			// Fallback: derive single address if multi-address manager not ready
			const result = await wallet.ethGetAddress({ addressNList: chain.defaultPath, showDisplay: false, coin: 'Ethereum' })
			const addr = typeof result === 'string' ? result : result?.address || ''
			if (!addr) throw new Error(`Could not derive address for ${chain.coin}`)
			pubkeys.push({ caip: chain.caip, pubkey: addr })
			displayAddress = addr
		}
	} else {
		// Shared derive — unknown-message capability recording and the
		// { publicKey } result fallback (hive) live inside deriveChainAddress.
		const accounts = await deriveChainAccounts(wallet, chain, accountOwner(liveSeedIdentity))
		if (!accounts.length) throw new Error(`Could not derive address for ${chain.coin}`)
		for (const { address, path } of accounts) pubkeys.push({ caip: chain.caip, pubkey: address, path })
		displayAddress = accounts[0].address
	}

	// Stamp the seed the (possibly just-initialized) managers belong to.
	// Safe even for non-BTC/EVM chains: reconcileSeedManagers nulls an
	// orphan stamp when no manager is initialized.
	assertCurrent()
	stampManagers(liveSeedIdentity)

	// Persist the derived inventory even when Pioneer is unavailable.
	const inventoryDeviceId = engine.getDeviceState().deviceId
	if (inventoryDeviceId && liveSeedIdentity && inventoryEpoch === activitySessionEpoch && inventoryWallet === engine.wallet && !engine.isPassphraseWallet) {
		for (const p of pubkeys) {
			const xpub = p.sourcePubkey || ''
			saveCachedPubkey(inventoryDeviceId, chain.id, chain.id === 'bitcoin' ? xpub : p.path || p.pubkey, xpub, xpub ? '' : p.pubkey, p.scriptType || '')
		}
	}

	publishWalletWatchPubkeys(pubkeys, currentBalanceRefreshScope())

	// Single portfolio call with all pubkeys for this chain
	const isBtc = chain.id === 'bitcoin'
	const isEvm = chain.chainFamily === 'evm'
	const isUtxo = chain.chainFamily === 'utxo'
	const severalAccounts = hasPathAccounts(chain) && pubkeys.length > 1
	// Always written for these coins, so the split of an account that was removed does not stay in the saved row.
	let accountBreakdown: ChainBalance['breakdown'] = hasPathAccounts(chain) ? [] : undefined
	let balance = '0', balanceUsd = 0, address = displayAddress
	let tokens: TokenBalance[] | undefined
	let tokensIncomplete = false
	let chainDefiPositions: DefiPosition[] | undefined
	const utxoBreakdown: NonNullable<ChainBalance['breakdown']> = []
	// True once Pioneer answered with NON-degraded data — gates the force
	// cache overwrite below (degraded responses must not clobber the cache).
	let pioneerConfirmed = false
	let syncState: ChainBalance['syncState'] = 'degraded'
	let responseMeta: PortfolioMeta | undefined
	let sourceObservedAt: number | undefined
	// Snapshot pre-refresh address from cache so we can preserve it on Pioneer failure (Finding 3)
	let cachedAddress = ''
	let cachedBalance: ChainBalance | undefined
	try {
		const devId = engine.getDeviceState().deviceId
		if (devId && !engine.isPassphraseWallet) {
			const cached = getCachedBalances(devId)
			cachedBalance = cached?.balances.find(b => b.chainId === chain.id)
			cachedAddress = cachedBalance?.address || ''
		}
	} catch { /* cache lookup failed, non-fatal */ }

	// What each owner row knew before this read: an unconfirmed answer is merged
	// into it instead of replacing it (KEEPKEY-278). The in-memory row wins; the
	// stored figure the reset falls back to covers a fresh session.
	const previousOwnerRows = new Map<string, EvmAddressChainBalance | undefined>()
	if (isEvm) for (const pk of pubkeys) previousOwnerRows.set(pk.pubkey.toLowerCase(), evmAddresses.getAddressChainBalance(pk.pubkey, chain.id))

	// Reset this chain's per-address balances before single-chain refresh.
	if (isEvm) evmAddresses.resetBalances(chain.id, balanceReadStartedAt)
	if (isEvm) for (const pk of pubkeys) {
		const key = pk.pubkey.toLowerCase()
		if (!previousOwnerRows.get(key)) previousOwnerRows.set(key, evmAddresses.getAddressChainBalance(pk.pubkey, chain.id))
	}

	try {
		const extraContracts = getCustomTokens()
			.filter(ct => ct.chainId === chain.id)
			.map(ct => ({
				networkId: ct.networkId,
				contractAddress: ct.contractAddress,
				decimals: ct.decimals,
				symbol: ct.symbol,
				name: ct.name,
				icon: ct.iconUrl,
			}))
		const portfolioBody: any = { pubkeys: pubkeys.map(p => ({ caip: p.caip, pubkey: p.pubkey })) }
		if (extraContracts.length > 0) portfolioBody.extraContracts = extraContracts
		// Single-chain refresh: DeFi exists for EVM chains (Zerion) and Solana
		// (Meteora positions, read by the gateway); skip the round-trip elsewhere.
		const wantsDefi = isEvm || chain.id === 'solana'
		if (wantsDefi) Object.assign(portfolioBody, DEFI_REQUEST)
		let resp: any
		if (bitcoinSelfHost) {
			const backend = getBtcBackend()
			let priceUsd = 0
			try {
				const marketPioneer = await getPioneer()
				const market: any = await withTimeout(marketPioneer.GetMarketInfo([chain.caip]), PIONEER_TIMEOUT_MS, 'GetMarketInfo(BTC)')
				priceUsd = marketPriceUsd(market)
			} catch (error: any) {
				console.warn('[getBalance] BTC price fetch failed (USD may show 0):', error?.message)
			}
			const nodeEntries = await Promise.all(pubkeys.map(async (entry) => {
				const sourceXpub = entry.sourcePubkey || unwrapUtxoDiscoveryKey(entry.pubkey)
				const utxos = await backend.listUnspent({
					network: chain.networkId,
					xpub: sourceXpub,
					scriptType: entry.scriptType,
				})
				const btc = utxos.reduce((sum, utxo) => sum + utxo.value, 0) / 1e8
				return {
					caip: chain.caip,
					pubkey: entry.pubkey,
					chainId: 'bitcoin',
					networkId: chain.networkId,
					symbol: 'BTC',
					type: 'native',
					balance: btc.toFixed(8),
					valueUsd: btc * priceUsd,
				}
			}))
			resp = { data: { balances: nodeEntries } }
		} else {
			try {
				resp = await withTimeout(
					pioneer.GetPortfolioBalances({ ...portfolioBody, ...providerRefresh }, { forceRefresh }),
					PIONEER_TIMEOUT_MS,
					'GetPortfolioBalances'
				)
			} catch (err: any) {
				if (!extraContracts.length || !isExtraContractsSchemaError(err)) throw err
				console.warn(`[getBalance] ${chain.coin}: Pioneer rejected extraContracts; retrying without custom tokens`)
				resp = await withTimeout(
					pioneer.GetPortfolioBalances(
						{ pubkeys: portfolioBody.pubkeys, ...(wantsDefi ? DEFI_REQUEST : {}), ...providerRefresh },
						{ forceRefresh }
					),
					PIONEER_TIMEOUT_MS,
					'GetPortfolioBalances'
				)
			}
		}
		assertCurrent()
		const { entries: allEntries, meta: portfolioMeta, defiPositions: respDefiPositions } = unwrapPortfolioResponse(resp)
		responseMeta = portfolioMeta ?? undefined
		const rawDefiPositions: ServerDefiPosition[] = respDefiPositions || []
		// Degraded = Pioneer's fresh fetch failed and it served last-known
		// cache. Surface it (same banner channel as getBalances) and treat
		// the response as UNCONFIRMED — its values must not force-overwrite
		// our cache (a degraded zero would clobber a good cached balance).
		syncState = portfolioBalanceSyncState(portfolioMeta)
		pioneerConfirmed = syncState === 'confirmed'
		if (!pioneerConfirmed) {
			console.warn(`[getBalance] ${chain.coin}: Pioneer served ${syncState} data`)
		}

		console.log(`[getBalance] ${chain.coin}: ${allEntries.length} entries from ${bitcoinSelfHost ? getBtcBackend().kind : 'Pioneer'} (${pubkeys.length} pubkeys)`)

		// Pioneer may return cross-chain data with forceRefresh — filter to THIS chain
		// AND to the pubkeys we actually requested (prevents same-network contamination).
		const chainNetworkId = (chain.networkId || '').toLowerCase()
		const chainCaipPrefix = (chain.caip || '').split('/')[0].toLowerCase() // e.g. "eip155:1"
		const requestedOwners = pubkeys.map(p => p.pubkey)
		tokensIncomplete = !!responseMeta?.quietTokenFailures?.some(f => f.caip.split('/')[0].toLowerCase() === chainCaipPrefix)

		// Classify entries: filter by chain, separate natives vs tokens
		const pureNatives: any[] = []
		const tokenEntries: any[] = []
		let skippedCrossChain = 0

		for (const entry of allEntries) {
			// Gate 1: entry must belong to THIS chain (networkId or CAIP prefix)
			const entryNetworkId = (entry.networkId || '').toLowerCase()
			const entryCaipPrefix = ((entry.caip || '').split('/')[0]).toLowerCase()
			const belongsToChain = entryNetworkId === chainNetworkId
				|| entryCaipPrefix === chainCaipPrefix
			if (!belongsToChain) { skippedCrossChain++; continue }

			if (isTokenEntry(entry)) {
				// Gate 2 (tokens): owner address must be one we requested
				const owner = requestedTokenOwner(entry, requestedOwners)
				if (!owner || !entryCaipPrefix || entryCaipPrefix !== chainCaipPrefix ||
					(entryNetworkId && entryNetworkId !== chainNetworkId && entryNetworkId !== chainCaipPrefix) ||
					entry.balance == null || !String(entry.balance).trim() || !Number.isFinite(Number(entry.balance)) || Number(entry.balance) < 0) {
					tokensIncomplete = true
					continue
				}
				tokenEntries.push({ ...entry, address: owner })
			} else {
				pureNatives.push(entry)
			}
		}

		if (skippedCrossChain > 0) {
			console.log(`[getBalance] ${chain.coin}: filtered ${skippedCrossChain} cross-chain entries`)
		}
		sourceObservedAt = portfolioObservedAt([...pureNatives, ...tokenEntries], balanceReadStartedAt,
			bitcoinSelfHost || providerRefresh.providerRefreshPolicy === 'on-demand' ? balanceReadStartedAt : cachedBalance?.updatedAt)
		if (pioneerConfirmed && !bitcoinSelfHost && providerRefresh.providerRefreshPolicy === 'cache-only'
			&& portfolioObservedAt([...pureNatives, ...tokenEntries], balanceReadStartedAt) === undefined) {
			pioneerConfirmed = false
			syncState = 'stale'
		}

		// Aggregate natives: iterate REQUESTED pubkeys, match at most one response per
		// pubkey, reject incomplete UTXO sets. Mirrors getBalances BTC/EVM aggregation.
		let nativeTotalBalance = 0
		let nativeTotalUsd = 0
		// Address tracking for UTXO chains (BTC + LTC/DOGE/etc.)
		const selectedXpubStr = isBtc ? btcAccounts.getSelectedXpub()?.xpub : undefined
		let selectedPkAddress = ''  // address from selected xpub (BTC) or sole xpub (other UTXO)
		let fallbackPkAddress = ''  // first Pioneer-returned address from any xpub
		const evmNativeByPubkey = new Map<string, { balance: number; usd: number }>()
		const utxoResponses = isUtxo ? confirmedPortfolioNativeMatches(
			pubkeys.map(p => ({ ...p, chainId: chain.id, symbol: chain.symbol, networkId: chain.networkId, path: p.path || '', scriptType: p.scriptType || '' })),
			pureNatives,
			new Set(),
			inventoryComplete,
		) : null
		if (utxoResponses && !utxoResponses.confirmed) {
			pioneerConfirmed = false
			syncState = 'degraded'
		}

		for (const pk of pubkeys) {
			if (utxoResponses && !utxoResponses.confirmed) break
			const sourcePubkey = pk.sourcePubkey || unwrapUtxoDiscoveryKey(pk.pubkey)
			// Find ONE matching native entry for this requested pubkey (no double-counting)
			const match = utxoResponses ? utxoResponses.matches.get(pk.pubkey) : pureNatives.find((d: any) => d.pubkey === pk.pubkey)
				|| pureNatives.find((d: any) => d.pubkey === sourcePubkey)
				|| pureNatives.find((d: any) => d.caip === pk.caip && d.address === pk.pubkey)
				|| pureNatives.find((d: any) => d.address?.toLowerCase() === pk.pubkey.toLowerCase())
			const usd = Number(match?.valueUsd ?? 0)
			if (!isUtxo) {
				const bal = parseFloat(String(match?.balance ?? '0'))
				nativeTotalBalance += bal
				nativeTotalUsd += usd
				if (isEvm) evmNativeByPubkey.set(pk.pubkey.toLowerCase(), { balance: bal, usd })
			}

			// Capture Pioneer-returned address for this pubkey
			if (match?.address) {
				if (!fallbackPkAddress) fallbackPkAddress = match.address
				// BTC: prefer selected xpub's address; non-BTC UTXO: first (only) xpub
				if (isBtc && selectedXpubStr && sourcePubkey === selectedXpubStr) selectedPkAddress = match.address
				if (!isBtc && isUtxo) selectedPkAddress = match.address
			}

			if (isBtc && pioneerConfirmed && match) {
				const xpubBal = String(match?.balance ?? '0')
				btcAccounts.updateXpubBalance(sourcePubkey, xpubBal, usd)
				// PRIVACY: Skip DB write for hidden passphrase wallets.
				try {
					const devId = engine.getDeviceState().deviceId
					if (devId && !engine.isPassphraseWallet) saveCachedPubkey(devId, 'bitcoin', sourcePubkey, sourcePubkey, match?.address || '', pk.scriptType || '', xpubBal, usd, pioneerConfirmed)
				} catch { /* non-fatal */ }
			}
		}

		if (utxoResponses?.aggregate) {
			balance = utxoResponses.aggregate.balance
			balanceUsd = utxoResponses.aggregate.usd
			if (!isBtc) utxoBreakdown.push(...utxoResponses.aggregate.breakdown)
		} else if (nativeTotalBalance > 0 || nativeTotalUsd > 0) {
			balance = nativeTotalBalance > 0 ? nativeTotalBalance.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : '0'
			balanceUsd = nativeTotalUsd
		}
		// UTXO chains: set address from Pioneer response (selected xpub preferred)
		if (isBtc || isUtxo) {
			const pioneerAddr = selectedPkAddress || fallbackPkAddress
			if (pioneerAddr) address = pioneerAddr
		}

		// Process tokens — already filtered to this chain + our pubkeys
		const evmTokensByOwner = new Map<string, TokenBalance[]>()
		if (tokenEntries.length > 0) {
			const parsedTokens: TokenBalance[] = []
			// Dedup by (caip, ownerAddress) — same fix as getBalances path
			const seenByOwnerCaip = new Set<string>()
			for (const tok of tokenEntries) {
				const bal = parseFloat(String(tok.balance ?? '0'))
				if (bal <= 0) continue
				const ownerAddr = tok.address
				const caipNorm = normalizeAssetCaip(canonicalizeCaipNetwork(tok.caip))
				if (seenByOwnerCaip.has(`${caipNorm}|${ownerAddr}`)) continue
				seenByOwnerCaip.add(`${caipNorm}|${ownerAddr}`)
				const token = parseTokenEntry(tok)
				parsedTokens.push(token)
				if (isEvm || severalAccounts) {
					const ownerAddress = ownerAddr
					if (ownerAddress) {
						const ownerTokens = evmTokensByOwner.get(ownerAddress) || []
						ownerTokens.push(token)
						evmTokensByOwner.set(ownerAddress, ownerTokens)
					}
				}
			}

			if (parsedTokens.length > 0) {
				tokens = dedupeTokensByCaip(parsedTokens)
				const tokenUsdTotal = tokens.reduce((sum, t) => sum + t.balanceUsd, 0)
				balanceUsd += tokenUsdTotal
			}
			console.log(`[getBalance] ${chain.coin}: ${tokens?.length ?? 0} tokens, ${balanceUsd.toFixed(2)} total`)
		}

		// Dedup per-address EVM token lists before writing to evmAddresses
		// (evmTokensByOwner feeds AssetPage directly).
		if (isEvm) {
			for (const [addr, addrTokens] of evmTokensByOwner) {
				const deduped = dedupeTokensByCaip(addrTokens)
				if (deduped.length < addrTokens.length) evmTokensByOwner.set(addr, deduped)
			}
		}

		// Group server-merged DeFi by owner address for per-account attribution.
		// Single-chain refresh: keep ONLY positions on this chain — the server
		// may return multi-network DeFi for the same EVM address, so without
		// this filter a Base/Arbitrum position would leak into an Ethereum
		// refresh. (No token suppression: a position's `tokens[]` are the
		// protocol's underlyings, not wallet-held duplicates, and the server
		// sends no type to tell them apart — see the dashboard-path note.)
		const ownerDefiPositions = new Map<string, DefiPosition[]>()
		const allChainDefi: DefiPosition[] = []
		for (const sp of rawDefiPositions) {
			// Single-chain context: keep only positions on THIS chain's network.
			const spNetworkId = (sp.networkId || '').toLowerCase()
			if (!spNetworkId || spNetworkId !== chainNetworkId) continue
			const dp = mapServerDefiPosition(sp)
			allChainDefi.push(dp)
			const ownerLower = String(sp.pubkey || '').toLowerCase()
			if (ownerLower) {
				const list = ownerDefiPositions.get(ownerLower) || []
				list.push(dp)
				ownerDefiPositions.set(ownerLower, list)
			}
		}
		if (allChainDefi.length > 0) {
			console.log(`[getBalance] ${chain.coin}: ${allChainDefi.length} DeFi positions across ${ownerDefiPositions.size} owner(s)`)
		}

		if (isEvm) {
			const ownerRows: Array<{ pubkey: string; row: EvmAddressChainBalance }> = []
			for (const pk of pubkeys) {
				const ownerAddress = pk.pubkey.toLowerCase()
				const native = evmNativeByPubkey.get(ownerAddress) || { balance: 0, usd: 0 }
				const ownerTokens = evmTokensByOwner.get(ownerAddress) || []
				const tokenUsdTotal = ownerTokens.reduce((sum, t) => sum + t.balanceUsd, 0)
				const ownerDefi = ownerDefiPositions.get(ownerAddress)
				const ownerDefiUsd = ownerDefi?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0
				ownerRows.push({ pubkey: pk.pubkey, row: {
					...ownerPortfolioConfidence(allEntries, pk.pubkey, chain.caip,
						syncState === 'stale' ? { ...portfolioMeta, staleChains: [{ caip: chain.caip }] } : portfolioMeta, balanceReadStartedAt),
					chainId: chain.id,
					symbol: chain.symbol,
					balance: native.balance > 0 ? native.balance.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : '0',
					balanceUsd: native.usd + tokenUsdTotal + ownerDefiUsd,
					nativeBalanceUsd: native.usd,
					tokens: ownerTokens.length > 0 ? ownerTokens : undefined,
					defiPositions: ownerDefi && ownerDefi.length > 0 ? ownerDefi : undefined,
				} })
			}
			// Unconfirmed owner rows: read the native on chain (our nodes, as the asset
			// page's proof does) and keep what the previous row knew (KEEPKEY-278).
			const onChainNatives = await Promise.all(ownerRows.map(({ pubkey, row }) => row.syncState === 'confirmed' || !chain.networkId
				? Promise.resolve(undefined)
				: withTimeout(getEvmBalance(chain.networkId, pubkey), 8000, `eth_getBalance(${chain.symbol})`)
					.then(formatWei18)
					.catch((e: any) => { console.warn(`[getBalance] ${chain.coin}: on-chain native check failed:`, e?.message || e); return undefined })))
			assertCurrent()
			ownerRows.forEach(({ pubkey, row }, i) => {
				evmAddresses.setAddressChainBalance(pubkey, chain.id,
					mergeUnconfirmedOwnerBalance(previousOwnerRows.get(pubkey.toLowerCase()), row, onChainNatives[i]))
			})
		}

		if (wantsDefi && allChainDefi.length > 0) {
			balanceUsd += allChainDefi.reduce((s, p) => s + (p.balanceUsd || 0), 0)
			chainDefiPositions = allChainDefi
		}

		// Zcash: attach the shielded zZEC synthetic token, same as the bulk
		// path — without this a single-chain zcash refresh wiped the cached
		// shielded sub-row (its cache write replaces tokens_json wholesale).
		if (chain.id === 'zcash') {
			const zcashNative = pureNatives.find((d: any) => d.caip === chain.caip)
			const shieldedTok = await fetchShieldedZecToken(parseFloat(zcashNative?.priceUsd ?? '0'))
			assertCurrent()
			if (shieldedTok) {
				tokens = [...(tokens || []), shieldedTok]
				balanceUsd += shieldedTok.balanceUsd
			}
		}
		// Token discovery failed quietly (not ETH/Base): the native read is verified, the tokens are last known.
		if (tokensIncomplete && !severalAccounts) ({ tokens, balanceUsd } = keepLastKnownTokens({ chainId: chain.id, address, tokens, balanceUsd }, cachedBalance))
		// Several accounts: each keeps its own amount and tokens, the coin shows their sum.
		if (severalAccounts) {
			const sum = await sumAccounts({ ...accountReads(chain, pubkeys, pioneerConfirmed), natives: pureNatives,
				tokensOf: owner => evmTokensByOwner.get(owner), previous: cachedBalance, tokensIncomplete })
			assertCurrent()
			if (!sum) throw new Error(`The answer left out a ${chain.coin} account`)
			const { nativeBalanceUsd: _native, ...row } = sum.row
			;({ address, balance, balanceUsd, tokens, breakdown: accountBreakdown } = row)
			balanceUsd += chainDefiPositions?.reduce((total, p) => total + (p.balanceUsd || 0), 0) || 0
			if (!sum.verified) { pioneerConfirmed = false; syncState = 'stale' }
		}
		// A held SPL token the read left out is checked on chain before it is dropped (KEEPKEY-279).
		const solanaOwner = chain.id === 'solana' && !severalAccounts ? pubkeys[0]?.pubkey : undefined
		const solanaHeld = rowAt(chain, cachedBalance)?.tokens
		if (solanaOwner && pioneerConfirmed && solanaHeld?.length) {
			const { getSolanaTokenBalance } = await import('./solana-token')
			const retained = await retainHeldSplTokens(solanaHeld, tokens, mint => getSolanaTokenBalance(solanaOwner, mint, solanaRpcEndpoint()))
			assertCurrent()
			tokens = retained.tokens
			balanceUsd += retained.keptUsd
			if (retained.unverified.length) { pioneerConfirmed = false; syncState = 'stale' }
		}
	} catch (e: any) {
		assertCurrent()
		if (bitcoinSelfHost) {
			throw new Error(`Self-host node balance error: ${e?.message || e}`)
		}
		const message = getPioneerPortfolioErrorMessage(e)
		console.warn(`[getBalance] ${chain.coin} portfolio failed:`, message)
		// One chain missing a read is that chain not refreshed yet, never "server
		// unavailable": only the full portfolio read may report an outage.
		try {
			sendPortfolioFault({
				message: '', url: getPioneerApiBase(), severity: 'warning', checkedChainIds: [chain.id],
				degradedChains: [chain.symbol], staleChains: [], degradedChainIds: [chain.id], staleChainIds: [],
				unresolvedFaultCount: 0, unresolvedErrorCount: 0,
			})
		} catch { /* webview not ready */ }
		throw new Error(`Balance server error: ${message}`)
	}
	// If Pioneer failed or returned no address, preserve the cached address
	// so we don't wipe a previously good address from the shared cache (Finding 3)
	if (!address && cachedAddress) address = cachedAddress
	const tokensUsd = tokens?.reduce((s, t) => s + (t.balanceUsd || 0), 0) || 0
	const defiUsd = chainDefiPositions?.reduce((s, p) => s + (p.balanceUsd || 0), 0) || 0
	const nativeBalanceUsd = Number(balanceUsd) - tokensUsd - defiUsd
	const latestDevice = engine.getDeviceState().deviceId
	const latestSnapshot = !engine.isPassphraseWallet && latestDevice ? getCachedBalances(latestDevice)?.balances.find(row => row.chainId === chain.id) : undefined
	if (pioneerConfirmed && latestSnapshot?.updatedAt && (sourceObservedAt ?? 0) < latestSnapshot.updatedAt) {
		pioneerConfirmed = false
		syncState = 'stale'
		cachedBalance = latestSnapshot
	}
	if (!inventoryComplete && latestSnapshot) cachedBalance = latestSnapshot
	const result: ChainBalance = isUtxo && !pioneerConfirmed && cachedBalance ? { ...cachedBalance, syncState } : {
		chainId: chain.id,
		symbol: chain.symbol,
		balance,
		balanceUsd,
		nativeBalanceUsd,
		address,
		tokens,
		defiPositions: chainDefiPositions,
		breakdown: utxoBreakdown.length ? utxoBreakdown : accountBreakdown,
		...(tokensIncomplete ? { tokensIncomplete: true } : {}),
		syncState,
		updatedAt: (pioneerConfirmed ? sourceObservedAt : cachedBalance?.updatedAt) ?? 0,
	}

	assertCurrent()
	// Update single-chain cache + push to frontend so Dashboard stays in sync.
	// PRIVACY: Skip DB write for passphrase wallets.
	try {
		const deviceId = engine.getDeviceState().deviceId || 'unknown'
		if (!engine.isPassphraseWallet && pioneerConfirmed) {
			// force only when Pioneer confirmed (non-degraded) the value — then a
			// genuine zero / unpriced balance must overwrite the stale cache row
			// (same rule as getBalances' confirmedChainIds).
			// Still older than this chain's last tx (read started too soon after
			// it): say so instead of "confirmed" (H3).
			if (updateCachedBalance(deviceId, result, pioneerConfirmed, balanceReadStartedAt) && result.syncState === 'confirmed') {
				result.syncState = 'stale'
				result.txPending = true
			}
			rectifyWallet(deviceId, [result])
			if (result.syncState === 'confirmed') tokenChangeRescan.observe([{ previous: latestSnapshot, next: result }])
		}
	} catch { /* never block on cache failure */ }
	// Report the final chain result, including missing native/xpub rows detected
	// after the provider response. A clean single-chain read clears only its own
	// previous fault, and ordinary stale cache remains available to the Audit.
	try {
		const degraded = result.syncState === 'degraded'
		const stale = result.syncState === 'stale'
		const ages = (responseMeta?.staleChains || []).map(row => row.ageMs).filter((age): age is number => Number.isFinite(age) && age >= 0)
		sendPortfolioFault({
			message: '', url: getPioneerApiBase(), severity: degraded || stale ? 'warning' : 'none',
			checkedChainIds: [chain.id], degradedChains: degraded ? [chain.symbol] : [], staleChains: stale ? [chain.symbol] : [],
			degradedChainIds: degraded ? [chain.id] : [], staleChainIds: stale ? [chain.id] : [],
			unresolvedFaultCount: 0, unresolvedErrorCount: 0,
			staleMinutes: ages.length ? Math.floor(Math.max(...ages) / 60000) : undefined,
		})
	} catch { /* webview not ready */ }
	try { rpc.send['balance-updated'](result) } catch { /* webview not ready */ }
	// Push updated EVM per-address balances so address selector stays current
	if (isEvm) {
		try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch { /* webview not ready */ }
	}
	// Push updated BTC per-xpub balances — only if manager is hydrated (Finding 2)
	if (isBtc && btcAccounts.isInitialized && btcAccounts.getAllPubkeyEntries(chain.caip).length > 0) {
		const btcSet = btcAccounts.toAccountSet()
		try { rpc.send['btc-accounts-update'](btcSet) } catch { /* webview not ready */ }
		// The validated aggregate was persisted above with its original age.
	}

	return result
}

// Bumped wherever the hidden-session RAM store is cleared, so a scan or request
// that started in one wallet session can never write into the next one.
let activitySessionEpoch = 0

function currentBalanceRefreshScope(): BalanceRefreshScope | null {
	const scope = getWalletDbScope()
	return engine.wallet && scope ? { ...scope, epoch: activitySessionEpoch, wallet: engine.wallet } : null
}

/** The chain's figure predates a transfer that may still land: shown, as pending (KEEPKEY-279). */
function announceBalanceStale(chainId: string): void {
	try { rpc.send['balance-stale']({ chainId }) } catch { /* webview not ready */ }
}

// Local broadcasts refresh directly in Bun. The renderer receives only the
// resulting balance-updated event; no delivery-dependent RPC round trip.
const postTxBalances = createPostTxBalanceRefresh({
	getScope: currentBalanceRefreshScope,
	canRefresh: () => !offlineMode && engine.getDeviceState().state === 'ready',
	refresh: async (params, isCurrent) => {
		console.log(`[post-tx-balance] Forced refresh: ${params.chainId}`)
		// Background: a device that auto-locked stays quiet (no lock screen).
		return backgroundDeviceRead.run(true, () => getChainBalance({...params,refreshReason:'automatic'}, isCurrent))
	},
	onError: (chainId, error) => console.warn(`[post-tx-balance] ${chainId}:`, error instanceof Error ? error.message : error),
	onTx: (scope, chainId) => {
		// The cached figure predates this tx until a confirmed read replaces it,
		// in this session and after a relaunch (audit v4 H3).
		if (!engine.isPassphraseWallet) markBalanceTx(scope.deviceId, chainId)
		if (getAllChains().find(c => c.id === chainId)?.chainFamily === 'evm') {
			evmAddresses.markChainStale(chainId)
			try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch { /* webview not ready */ }
		}
		announceBalanceStale(chainId)
	},
})

// Audit v4 H2: the broadcast refresh covers only the source chain. A settled
// swap pays out on another chain (or refunds to the source) — refresh that too.
// A swap that settles before the wallet is ready (tracker resumed at launch)
// waits here for its wallet instead of being dropped (audit v4 H3).
const pendingSettlementRefreshes: any[] = []
function refreshSwapSettlementBalance(swap: any): void {
	const scope = currentBalanceRefreshScope()
	if (!scope) { if (swap?.walletId && pendingSettlementRefreshes.length < 50) pendingSettlementRefreshes.push(swap); return }
	if (swap?.walletId && swap.walletId !== scope.walletId) return
	const chainId = swap?.status === 'refunded' ? swap.fromChainId : swap?.status === 'completed' ? swap.toChainId : undefined
	if (chainId) postTxBalances.request(chainId, swap.outboundTxid)
}
function flushPendingSettlementRefreshes(): void {
	if (!currentBalanceRefreshScope()) return
	for (const swap of pendingSettlementRefreshes.splice(0)) refreshSwapSettlementBalance(swap)
}

function isWalletWatchChainEnabled(chainId: string): boolean {
	const chain = getAllChains().find(c => c.id === chainId)
	const state = engine.getDeviceState()
	return !!chain && !chain.hidden && chain.chainFamily !== 'zcash-shielded'
		&& networkOn(chainId) && isChainSupported(chain, state.firmwareVersion)
		&& (!isBitcoinOnlyVariant(state.firmwareVariant) || chainId === 'bitcoin')
		&& (chainId !== 'hive' || hiveEnabled)
		&& !(chainId === 'bitcoin' && getBtcBackend().kind !== 'pioneer')
}

function durableMonitorSession(scope = currentBalanceRefreshScope()): DurableMonitorSession | undefined {
	if (!scope || engine.isPassphraseWallet) return undefined
	return { scope, walletScope: `vault:${createHash('sha256').update(scope.walletId).digest('hex')}`,
		base: getPioneerApiBase(), queryKey: getPioneerQueryKey() }
}
let walletMonitorRevoking = false
const forgottenMonitorEpochs = new Map<string, number>()
const walletMonitorRegistry = createWalletMonitorRegistry({
	read: () => getSetting('wallet_monitor_owners') || undefined,
	write: json => { setSetting('wallet_monitor_owners', json) },
})
function walletMonitoringAllowed(): boolean {
	const deviceId = engine.getDeviceState().deviceId
	return !pioneerServerSwitching && !walletMonitorRevoking && (!deviceId || forgottenMonitorEpochs.get(deviceId) !== activitySessionEpoch)
}
const durableWalletMonitor = createDurableWalletMonitor({
	isCurrent: session => walletMonitoringAllowed() && !engine.isPassphraseWallet && !offlineMode && sameBalanceRefreshScope(session.scope, currentBalanceRefreshScope())
		&& session.base === getPioneerApiBase() && session.queryKey === getPioneerQueryKey(),
	readCursor: context => getSetting(`wallet_watch_replay_${createHash('sha256').update(context).digest('hex')}`) || undefined,
	writeCursor: (context, cursor) => { setSetting(`wallet_watch_replay_${createHash('sha256').update(context).digest('hex')}`, cursor) },
	deliver: event => activeWalletWatches.event(event as any),
	flush: () => activeWalletWatches.flush(),
	onRegistered: count => console.log(`[wallet-monitor] Background monitoring ${count ? 'registered' : 'disabled'} (${count} watches)`),
	onError: error => console.warn('[wallet-monitor] Monitoring request failed:', error instanceof Error ? error.message : error),
})

let resolvingWatchLease: { controller: AbortController; addresses: AddressEntry[]; scope: BalanceRefreshScope;
	onEvent?: (event: StreamEvent) => void; onStatus?: (status: any) => void } | undefined
function stopOwnedWalletStream(): void {
	resolvingWatchLease?.controller.abort()
	resolvingWatchLease = undefined
	stopEventStream()
}
function resolveOwnedWalletLease(addresses: AddressEntry[], scope: BalanceRefreshScope): void {
	stopOwnedWalletStream()
	const lease = { controller: new AbortController(), addresses, scope } as NonNullable<typeof resolvingWatchLease>
	resolvingWatchLease = lease
	const session = durableMonitorSession(scope)
	const current = () => resolvingWatchLease === lease && !lease.controller.signal.aborted && walletMonitoringAllowed() && !offlineMode
		&& sameBalanceRefreshScope(scope, currentBalanceRefreshScope()) && (!session || (session.base === getPioneerApiBase() && session.queryKey === getPioneerQueryKey()))
	void (async () => {
		for (let attempt = 0; current(); attempt++) {
			try {
				const pioneer = await getPioneer()
				if (!current()) return
				let durableAuthorized = false, retry = false
				if (session && pioneerSupportsDurableWalletMonitoring(pioneer)) {
					try {
						walletMonitorRegistry.remember({ deviceId: scope.deviceId, walletScope: session.walletScope, base: session.base, queryKey: session.queryKey })
						durableWalletMonitor.replace(session, addresses)
						durableAuthorized = true
					} catch (error) { retry = true; console.warn('[wallet-monitor] Ownership could not be saved:', error instanceof Error ? error.message : error) }
				} else durableWalletMonitor.stop()
				if (lease.onEvent) startEventStream(addresses, lease.onEvent, lease.onStatus, { walletScope: durableAuthorized ? session?.walletScope : undefined })
				if (!retry) return
			} catch (error) { if (current()) console.warn('[wallet-watch] Waiting for server capabilities:', error instanceof Error ? error.message : error) }
			if (!current()) return
			await new Promise<void>(resolve => {
				const done = () => { clearTimeout(timer); lease.controller.signal.removeEventListener('abort', done); resolve() }
				const timer = setTimeout(done, [2_000, 10_000, 30_000, 60_000][Math.min(attempt, 3)])
				lease.controller.signal.addEventListener('abort', done, { once: true })
			})
		}
	})()
}

const activeWalletWatches = createActiveWalletWatch({
	getScope: currentBalanceRefreshScope,
	canWatch: () => walletMonitoringAllowed() && !offlineMode && engine.getDeviceState().state === 'ready',
	isChainEnabled: isWalletWatchChainEnabled,
	start: (_addresses, onEvent, onStatus) => {
		if (resolvingWatchLease) { resolvingWatchLease.onEvent = onEvent; resolvingWatchLease.onStatus = onStatus }
	},
	onLease: resolveOwnedWalletLease,
	onConnected: () => { void durableWalletMonitor.replay() },
	onProcessed: async (eventIds, scope) => {
		if (sameBalanceRefreshScope(scope, currentBalanceRefreshScope())) await durableWalletMonitor.acknowledge(eventIds)
	},
	stop: stopOwnedWalletStream,
	// Background: a device that auto-locked stays quiet (no lock screen).
	refresh: (hint, isCurrent) => backgroundDeviceRead.run(true, () => refreshWatchedChain(hint, {
		readBalance: (params,current) => getChainBalance({...params,refreshReason:'automatic'},current),
		readCachedBalance: chainId => {
			const scope = getWalletDbScope()
			return !engine.isPassphraseWallet && scope ? getCachedBalances(scope.deviceId)?.balances.find(row => row.chainId === chainId) : undefined
		},
		scanHistory: (chainId, current) => {
			const scope = getWalletDbScope()
			const cached = !engine.isPassphraseWallet && scope ? getCachedBalances(scope.deviceId)?.balances.find(row => row.chainId === chainId) : undefined
			const reason = cached ? 'automatic' : walletHistoryRefreshReason(`${activitySessionEpoch}:${scope?.walletId || ''}`, getAllChains().find(row => row.id === chainId)?.networkId || '')
			return scanOneChain(chainId, true, current, reason)
		},
		follow: (chainId, txid) => txWatch.watch(chainId, txid),
		retry: (chainId, txid) => postTxBalances.retry(chainId, txid),
		onReceive: (chainId, txid) => {
			if (txidRecentlyPushed(txid)) return
			const chain = getAllChains().find(chain => chain.id === chainId)
			if (chain) try { rpc.send['tx-push-received']({ chain: chain.caip, networkId: chain.networkId, txid, type: 'incoming', balanceRefreshHandled: true }) } catch { /* renderer optional */ }
		},
		onActivity: (chainId, txid) => {
			if (txidRecentlyPushed(txid)) return
			const chain = getAllChains().find(chain => chain.id === chainId)
			if (chain) try { rpc.send['tx-push-received']({ chain: chain.caip, networkId: chain.networkId, txid, type: 'activity', balanceRefreshHandled: true }) } catch { /* renderer optional */ }
		},
	}, isCurrent)),
	onStatus: status => { try { rpc.send['stream-status'](status) } catch { /* renderer optional */ } },
	onError: error => console.warn('[wallet-watch] Refresh failed:', error instanceof Error ? error.message : error),
	onRetryScheduled: (chainId, delayMs, failures, cause) => console.warn(`[wallet-watch] ${chainId} will retry alone in ${Math.round(delayMs / 1000)}s (${cause === 'activity' ? 'new activity after a pause' : `consecutive failure ${failures}`}); other chains continue`),
	onRetryPaused: (chainId, failures) => console.warn(`[wallet-watch] ${chainId} failed ${failures} times in a row; it now retries only on new activity, other chains continue`),
	onOverflow: omitted => console.warn(`[wallet-watch] ${omitted} entries exceed the active lease limit`),
})

function publishWalletWatchPubkeys(pubkeys: Array<{ caip: string; pubkey: string; chainId?: string; networkId?: string; path?: string; scriptType?: string }>, scope = currentBalanceRefreshScope()) {
	if (!walletMonitoringAllowed() || !scope || !sameBalanceRefreshScope(scope, currentBalanceRefreshScope())) return
	const entries: OwnedWatch[] = []
	for (const pubkey of pubkeys) {
		const chain = pubkey.chainId ? getAllChains().find(c => c.id === pubkey.chainId) : findChainByNetwork(pubkey.networkId, pubkey.caip, getAllChains())
		if (!chain) continue
		entries.push({ chainId: chain.id, networkId: chain.networkId, caip: chain.caip, address: pubkey.pubkey,
			account: /^(?:tr\(|xpub|ypub|zpub|tpub|upub|vpub|Ltub|Mtub|dgub|drkp)/.test(pubkey.pubkey), path: pubkey.path, scriptType: pubkey.scriptType })
	}
	activeWalletWatches.add(entries, scope)
}

let watchBootstrapScope: BalanceRefreshScope | null = null
let watchBootstrapGeneration = 0
function stopActiveWalletWatches() {
	watchBootstrapGeneration++
	watchBootstrapScope = null
	activeWalletWatches.stop()
	durableWalletMonitor.stop()
}

/** Explicit privacy actions revoke durable ownership before deleting local
 * metadata. Normal close/disconnect never calls this function. */
async function revokeKnownWalletMonitoring(deviceId?: string): Promise<void> {
	if (walletMonitorRevoking) throw new Error('Wallet monitoring is already being disabled. Try again shortly.')
	const owners = walletMonitorRegistry.list(deviceId)
	walletMonitorRevoking = true
	stopActiveWalletWatches()
	try {
		for (const owner of owners) {
			await durableWalletMonitor.revoke(owner)
			walletMonitorRegistry.remove(owner)
		}
	} catch {
		walletMonitorRevoking = false
		bootstrapActiveWalletWatches()
		throw new Error('Could not disable background wallet monitoring. Your wallet was not forgotten and offline mode was not enabled. Check your connection and try again.')
	}
	walletMonitorRevoking = false
}

const changePioneerServer = createPioneerServerSwitch({
	defaultBase: DEFAULT_API_BASE,
	getBase: getPioneerApiBase,
	save: url => {
		setSetting('pioneer_api_base', url)
		if (url && !getPioneerServers().some(server => server.url === url)) addPioneerServerDb(url, new URL(url).host)
	},
	begin: () => {
		pioneerServerSwitching = true
		const previousEpoch = activitySessionEpoch
		alphaReview.clear()
		activitySessionEpoch++
		for (const [deviceId, epoch] of forgottenMonitorEpochs) if (epoch === previousEpoch) forgottenMonitorEpochs.set(deviceId, activitySessionEpoch)
		postTxBalances.clear()
		txWatch.clear()
		pioneerSocket?.stop()
		pioneerSocket = null
		clearPioneerEventDebounce()
		stopActiveWalletWatches()
	},
	retire: async () => {
		try { await revokeKnownWalletMonitoring() }
		catch { throw new Error('Could not stop monitoring on the previous server. The active server has not changed. Try again.') }
	},
	reset: async () => {
		resetPioneer()
		clearHistoryQueryCache()
		chainCatalog = []
		catalogLoadedAt = 0
		const { clearSwapCache } = await import('./swap')
		clearSwapCache()
	},
	end: () => {
		pioneerServerSwitching = false
		startPioneerSocketIfAllowed()
		bootstrapActiveWalletWatches()
		const scope = getWalletDbScope()
		if (scope) rearmPendingWatches(scope.walletId)
		if (!offlineMode) loadSupportedChains(getPioneerApiBase()).catch(() => {})
	},
})
async function setConfiguredPioneerServer(url: string): Promise<void> {
	requireOnline('Pioneer server configuration')
	await changePioneerServer(url)
	try { rpc.send['pioneer-server-changed'](getAppSettings()) } catch { /* renderer optional */ }
	console.log('[settings] Active Pioneer server:', getPioneerApiBase())
}

/** Rebuild active subscriptions after unlock/reconnect without depending on
 * the dashboard requesting a portfolio. Hidden inventories stay in RAM. */
function bootstrapActiveWalletWatches(): void {
	const scope = currentBalanceRefreshScope()
	if (!walletMonitoringAllowed() || !scope || offlineMode || engine.getDeviceState().state !== 'ready') return
	if (sameBalanceRefreshScope(scope, watchBootstrapScope)) { activeWalletWatches.resume(); return }
	watchBootstrapScope = scope
	const gen = ++watchBootstrapGeneration
	const isCurrent = () => gen === watchBootstrapGeneration && !offlineMode && engine.getDeviceState().state === 'ready' && sameBalanceRefreshScope(scope, currentBalanceRefreshScope())
	activeWalletWatches.add([], scope)
	const finishInventory = activeWalletWatches.beginBatch()
	void (async () => {
		const wallet = scope.wallet as any
		const chains = getAllChains().filter(chain => isWalletWatchChainEnabled(chain.id))
		const saved = !engine.isPassphraseWallet && getSetting(`seed_eth_${scope.deviceId}`)?.toLowerCase() === engine.currentSeedEthAddress?.toLowerCase()
			? getCachedPubkeys(scope.deviceId) : []
		publishWalletWatchPubkeys(saved.map(row => ({ caip: chains.find(c => c.id === row.chainId)?.caip || '', chainId: row.chainId, pubkey: row.xpub || row.address, path: row.path, scriptType: row.scriptType })).filter(row => row.pubkey), scope)
		const paths = chains.filter(chain => chain.chainFamily === 'utxo' && chain.id !== 'bitcoin').flatMap(chain =>
			trackedUtxoScriptPaths(chain, saved, chain.id === 'digibyte' && supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', engine.getDeviceState().firmwareVersion)).map(path => ({ chain, ...path })))
		if (paths.length && isCurrent()) {
			const keys = await wallet.getPublicKeys(paths.map(path => ({ addressNList: path.path, coin: path.chain.coin, scriptType: path.scriptType, curve: 'secp256k1' })))
			if (!isCurrent()) return
			publishWalletWatchPubkeys(paths.flatMap((path, index) => keys?.[index]?.xpub ? [{ caip: path.chain.caip, chainId: path.chain.id, pubkey: keys[index].xpub, path: pathToBip32(path.path), scriptType: path.scriptType }] : []), scope)
		}
		const btc = chains.find(chain => chain.id === 'bitcoin')
		if (btc && isCurrent()) {
			await btcAccounts.initialize(wallet)
			if (!isCurrent()) return
			publishWalletWatchPubkeys(btcAccounts.getAllPubkeyEntries(btc.caip).map(entry => ({ ...entry, chainId: 'bitcoin' })), scope)
		}
		const evm = chains.filter(chain => chain.chainFamily === 'evm')
		if (evm.length && isCurrent()) {
			await evmAddresses.initialize(wallet)
			if (!isCurrent()) return
			publishWalletWatchPubkeys(evmAddresses.getAllPubkeyEntries(evm), scope)
		}
		for (const chain of chains.filter(chain => chain.chainFamily !== 'utxo' && chain.chainFamily !== 'evm')) {
			if (!isCurrent()) return
			if (activeWalletWatches.entries(chain.id).length) continue
			try {
				const accounts = await deriveChainAccounts(wallet, chain)
				if (!isCurrent()) return
				publishWalletWatchPubkeys(accounts.map(({ address, path }) => ({ caip: chain.caip, chainId: chain.id, pubkey: address, path })), scope)
			} catch (error) { if (isCurrent()) console.warn(`[wallet-watch] ${chain.id} derivation failed:`, error instanceof Error ? error.message : error) }
		}
	})().catch(error => { if (isCurrent()) console.warn('[wallet-watch] Subscription inventory failed:', error instanceof Error ? error.message : error) }).finally(finishInventory)
}

// KEEPKEY-276: Bitcoin amounts a scan left over its lookup cap continue in the background,
// one continuation per wallet. A new scan of that wallet retires it (its own cap covers the
// newest rows and stored proofs are reused), so a manual rescan neither waits nor repeats work.
const btcFlowContinuations = createBtcFlowContinuations()
function btcAmountContinuation(walletKey: string, isCurrent: () => boolean, hidden: boolean) {
	return (job: BtcFlowContinuationJob) => btcFlowContinuations.start(walletKey, live => continueBtcFlows({
		...job,
		isCurrent: () => live() && isCurrent() && !offlineMode && networkOn('bitcoin'),
		// A hidden wallet's rows stay in RAM.
		onBatch: rows => { if (hidden) addSessionActivity(rows); notifyActivityChanged() },
	}).then(result => {
		if (result.stopped) console.log(`[history] bitcoin: background amount lookups stopped (${result.stopped}) after ${result.resolved}`)
		const missingLine = btcFlowMissingSummary(result.missing)
		if (missingLine) console.warn(`[history] bitcoin (background): ${missingLine}`)
	}))
}

/** Stamped in a wallet session that has since ended (unplug, passphrase switch,
*  seed change): attributing it to the current scope would put one wallet's tx
*  in another's history — on disk or in the hidden RAM store. */
function entryIsStale(entry: ApiLogEntry): boolean {
	return entry.sessionEpoch !== undefined && entry.sessionEpoch !== activitySessionEpoch
}

/** Rescan ONE chain's history. Standard wallets upsert api_log; hidden sessions
*  fetch live and keep rows in RAM only (zero disk trace). */
async function scanOneChain(chainId: string, forceRefresh = false, ownerIsCurrent: () => boolean = () => true, refreshReason:ProviderRefreshReason='manual') {
	if (!engine.wallet) throw new Error('No device connected')
	// Only a settled session scans: while a PIN/passphrase prompt is up, a derive
	// queues behind it and can come back from a DIFFERENT (hidden) wallet.
	if (engine.getDeviceState().state !== 'ready') throw new Error('Device is not ready')
	const hidden = engine.isPassphraseWallet
	const epoch = activitySessionEpoch
	const deviceId = engine.getDeviceState().deviceId || 'unknown'
	// Hidden scope is normally set in-memory by sendPassphrase; the fallback covers
	// reconnect-with-cached-passphrase where no identity probe ran. Nothing is written.
	const dbScope = getWalletDbScope()
	const scope = dbScope || (hidden ? { deviceId, walletId: `${deviceId}:hidden-session` } : null)
	if (!scope) throw new Error('Wallet scope is not ready. Unlock the device and wait for seed identity.')
	// Re-checked after the device derive and before every cache set / DB write.
	const isCurrent = () => ownerIsCurrent() && epoch === activitySessionEpoch
		&& engine.getDeviceState().state === 'ready'
		&& engine.isPassphraseWallet === hidden
		&& getWalletDbScope()?.walletId === dbScope?.walletId
	const watches = activeWalletWatches.entries(chainId)
	if (chainId === 'bitcoin') btcFlowContinuations.cancel(scope.walletId)
	const result = await rebuildActivityHistory({
		cachedQueries: watches.length ? { [chainId]: watches.map(watch => ({ caip: watch.caip, pubkey: watch.address, label: watch.path || 'active-wallet', path: watch.path, scriptType: watch.scriptType })) } : undefined,
		wallet: engine.wallet,
		scope,
		chains: getAllChains().filter(c => (c.id !== 'hive' || hiveEnabled) && networkOn(c.id)),
		firmwareVersion: engine.getDeviceState().firmwareVersion,
		options: { chainId, dryRun: hidden, collectRows: true, forceRefresh, refreshReason, accountIndices: btcAccountIndices() },
		addedAccounts: chain => addedAccounts(chain, accountOwner()),
		isCurrent,
		btcWalletXpubs,
		btcContinue: btcAmountContinuation(scope.walletId, isCurrent, hidden),
	})
	if (!isCurrent()) return { rows: [], added: 0, txs: 0, updated: 0 }
	const chainResult = result.chains.find(c => c.chainId === chainId)
	if (!chainResult) throw new Error('Wallet history scan did not include the requested chain')
	if (chainResult?.error) throw new Error(chainResult.error)
	const rows = result.rows || []
	if (chainResult.partial) {
		// KEEPKEY-207: partial history was kept (stored rows never regress; a hidden session only gains rows it
		// lacks, in RAM), but it is not a fresh scan. Callers that confirm, settle or notify (tx-watch, the wallet
		// watch, onReceive) get an error, so they retry with their per-chain backoff instead of trusting it, and the
		// wallet watch keeps the event unprocessed for replay.
		if (hidden) {
			const known = new Set(getSessionActivity().map(item => `${item.chainId || item.chain}:${item.txid || item.id}`))
			addSessionActivity(rows.filter(row => !known.has(`${row.chainId || row.chain}:${row.txid || row.id}`)))
		}
		notifyActivityChanged()
		throw new Error(partialHistoryMessage(chainId))
	}
	const scanned = getAllChains().find(chain => chain.id === chainId)
	if (scanned?.chainFamily === 'utxo') pendingUtxos.observe(scanned.networkId, rows)
	const added = hidden ? addSessionActivity(rows) : (chainResult?.inserted || 0)
	notifyActivityChanged()
	return { rows, added, txs: chainResult?.txs || 0, updated: chainResult?.updated || 0 }
}

// Follows each broadcast / pushed tx until it confirms: rescans its chain past
// Pioneer's history cache (upserting the activity rows) and resyncs the balance
// when the tx lands in a block.
// KEEPKEY-233: a tx the chain rejected shows a notice right away, not only in Activity.
const failedTxNotices = createFailedTxNotifier(notice => rpc.send['tx-failed'](notice))
// KEEPKEY-305: a token balance that moved with no Activity row gets one manual (on-demand) history scan.
// Hidden wallets never reach it: their balances are not cached, so there is no previous snapshot.
const tokenChangeRescan = createTokenChangeRescan({
	evmChainSymbol: chainId => { const chain = getAllChains().find(row => row.id === chainId); return chain?.chainFamily === 'evm' ? chain.symbol : undefined },
	scopeKey: () => {
		const scope = getWalletDbScope()
		return scope && !engine.isPassphraseWallet && !offlineMode && walletMonitoringAllowed() ? `${activitySessionEpoch}:${scope.walletId}` : null
	},
	recentActivity: chainId => {
		const scope = getWalletDbScope()
		return scope ? getRecentActivityFromLog(50, chainId, scope.deviceId, scope.walletId) : []
	},
	scan: chainId => scanOneChain(chainId, true, () => true, 'manual'),
	log: message => console.log(message),
})

const txWatch = createTxWatch({
	// forceRefresh is false while the chain backs off after a failure (KEEPKEY-207).
	scanChain: async (chainId,txids=[],{forceRefresh=true,senders}={}) => {
        const chain=getAllChains().find(row=>row.id===chainId)
        if(chain?.chainFamily!=='evm'){
            const epoch=activitySessionEpoch,scope=getWalletDbScope()
            const rows=(await scanOneChain(chainId,forceRefresh,()=>true,'automatic')).rows
            if(!chain||!['cosmos','xrp','tron','solana'].includes(chain.chainFamily))return rows
            // Accepted is not executed: read each watched tx's included result so a
            // revert (Tron out of energy, Cosmos code != 0, XRP tec*, Solana err) reads Failed.
            const failed=await readFailedAccountTxs(chain,txids,{tronWallet:tronWalletFetch,solanaEndpoint:getSetting('solana_rpc_endpoint')||'https://api.mainnet-beta.solana.com'})
            if(!failed.size||epoch!==activitySessionEpoch||scope?.walletId!==getWalletDbScope()?.walletId||engine.getDeviceState().state!=='ready')return rows
            for(const [txid,message] of failed){
                console.warn(`[tx-watch] ${message}`)
                if(engine.isPassphraseWallet){
                    const prior=getSessionActivity().find(item=>item.txid===txid&&item.chainId===chainId)
                    if(prior)addSessionActivity([{...prior,status:'failed'}])
                }else if(scope)markApiLogTxFailed(txid,chain.symbol,scope.deviceId,scope.walletId)
            }
            notifyActivityChanged()
            failedTxNotices.report(chainId,failed.keys())
            return rows.map(row=>row.txid&&failed.has(row.txid)?{...row,status:'failed' as const}:row)
        }
        const source=getEvmRpcSource(chain)
        if(!source)throw Error('EVM confirmation RPC is not configured')
        const epoch=activitySessionEpoch,scope=getWalletDbScope()
        const rows=await readEvmConfirmationRows(chain,txids,(method,params)=>ethRpc(source,method,params),senders)
        if(epoch!==activitySessionEpoch||scope?.walletId!==getWalletDbScope()?.walletId||engine.getDeviceState().state!=='ready')return []
        if(engine.isPassphraseWallet){
            const existing=getSessionActivity()
            for(const row of rows){const prior=existing.find(item=>item.txid===row.txid&&item.chainId===chainId);if(prior)addSessionActivity([{...prior,status:row.status,confirmations:row.confirmations,blockHeight:row.blockHeight}])}
        }else if(scope){
            const db = getDb()
            if (db) for(const row of rows)db.run(`UPDATE api_log SET response_body=json_set(CASE WHEN json_valid(response_body) THEN response_body ELSE '{}' END,'$.status',?,'$.confirmations',?,'$.blockHeight',?) WHERE txid=? AND device_id=? AND wallet_id=? AND chain=?`,[row.status,row.confirmations??0,row.blockHeight??0,row.txid!,scope.deviceId,scope.walletId,chain.symbol])
        }
        if(rows.length)notifyActivityChanged()
        failedTxNotices.report(chainId,rows.filter(row=>row.status==='failed'&&row.txid).map(row=>row.txid!))
        return rows
    },
	onConfirmed: (chainId, txid) => postTxBalances.request(chainId, txid),
	requiredConfs: (row) => getRequiredConfs(row.chain),
})

/** Every new activity row (in-app send, REST broadcast/sign, swap, shielded
*  flow) funnels through here: the activity views refetch, and a broadcast is
*  followed on-chain — balance resync now, confirmations as they land. */
function onActivityLogged(entry: ApiLogEntry): void {
	if (entryIsStale(entry)) return
	const meta = entry.responseBody && typeof entry.responseBody === 'object' ? entry.responseBody : {}
	const chainId: string | undefined = typeof meta.chainId === 'string' ? meta.chainId : undefined
	// Hidden sessions never persist api_log: mirror the row into the RAM store so
	// it shows now (the chain's next rescan replaces it with the indexed row). Only
	// in a settled session — during a passphrase prompt the hidden flag still
	// describes the wallet being left, not the one about to open.
	if (engine.isPassphraseWallet && engine.getDeviceState().state === 'ready' && entry.txid && chainId && entry.activityType !== 'swap') {
		addSessionActivity([{
			id: `live-${chainId}-${entry.txid}`,
			txid: entry.txid,
			chain: meta.chainSymbol || entry.chain || '?',
			chainId,
			type: (entry.activityType === 'broadcast' ? 'send' : entry.activityType) as RecentActivity['type'],
			source: entry.method === 'RPC' ? 'app' : 'api',
			appName: entry.method === 'RPC' ? undefined : entry.appName,
			status: 'broadcast',
			createdAt: entry.timestamp,
			amount: meta.value,
			fee: meta.fee,
			to: meta.to,
			from: meta.from,
			asset: meta.asset,
			assetCaip: meta.assetCaip,
		}])
	}
	notifyActivityChanged()
	// Shielded txs never appear in transparent history; the zcash sidecar's own
	// post-tx rescans own that balance.
	const target = activityBalanceTarget(entry, getAllChains())
	if (target) {
		txidRecentlyPushed(target.txid) // our own tx: the SSE/socket echo must not refetch it again
		postTxBalances.activity(entry, getAllChains())
		txWatch.watch(target.chainId, target.txid, meta.from)
	}
}

/** Watches live in RAM: after an unplug or restart, pick still-pending rows back
*  up from api_log so their confirmations keep ticking. Standard wallets only —
*  hidden-session rows never survive a disconnect. */
function rearmPendingWatches(scannedWalletId: string): void {
	const scope = getWalletDbScope()
	if (!scope || !engine.wallet || engine.isPassphraseWallet) return
	// A passphrase prompt may have opened mid-scan: arm nothing for a wallet
	// that is no longer the settled, scanned one.
	if (engine.getDeviceState().state !== 'ready' || scope.walletId !== scannedWalletId) return
	const now = Date.now()
	const cutoff = now - MAX_WATCH_MS
	for (const r of getRecentActivityFromLog(undefined, undefined, scope.deviceId, scope.walletId)) {
		if (!r.txid || !r.chainId || r.createdAt < cutoff) continue
		const pending = typeof r.confirmations === 'number'
			? r.confirmations < getRequiredConfs(r.chain)
			// Not indexed yet: our own broadcast, or a swap deposit still in flight.
			// (Unannotated chains settle on their first scan. Zcash rows may be
			// shielded — never in transparent history — so those are left out.)
			// Its live watch already spent the unseen window at broadcast, so only a
			// row still inside that window is re-armed — no fresh 15 min of forced
			// rescans per reconnect for a tx the indexer never shows (TON msg hash,
			// custom EVM, dropped).
			: r.createdAt >= now - UNSEEN_GIVE_UP_MS && r.source !== 'scan' && r.chainId !== 'zcash' && (r.type === 'send' || (r.type === 'swap' && r.status === 'broadcast'))
		if (pending) txWatch.watch(r.chainId, r.txid, r.type === 'send' ? r.from : undefined)
	}
}


// Race engine.getEmulatorMnemonic() against a 3s deadline. The DebugLink
// read can hang on the dylib path (documented in emu-7.15-debugging.md),
// and a hung verify must NOT block create/import/loadDevice forever — but
// a timeout is a verification failure, not silently OK, since shipping a
// wallet without confirming the firmware really holds the seed leads to
// users backing up unrecoverable phrases.
async function raceVerifyMnemonic(expected: string): Promise<{ ok: true } | { ok: false; reason: string }> {
	return Promise.race<{ ok: true } | { ok: false; reason: string }>([
		engine.getEmulatorMnemonic()
			.then((actual): { ok: true } | { ok: false; reason: string } => {
				if (!actual) return { ok: false, reason: 'firmware returned no mnemonic via DebugLink' }
				if (actual.trim() !== expected.trim()) {
					return { ok: false, reason: 'firmware mnemonic does not match expected seed' }
				}
				return { ok: true }
			})
			.catch(err => ({ ok: false as const, reason: `verify error: ${err?.message || err}` })),
		new Promise<{ ok: false; reason: string }>(resolve =>
			setTimeout(() => resolve({ ok: false, reason: 'verify timed out after 3s' }), 3000)
		),
	])
}

/**
 * Run a fresh Orchard scan before any Zcash send/shield/deshield. The sidecar's
 * note set is whatever was true at `synced_to`; if that's behind the chain tip,
 * an "unspent" note may already be nullified on-chain and the broadcast will
 * be rejected with `orchard double-spend: duplicate nullifier` after the user
 * has already approved on the device. Calling scan first costs ~tens of ms
 * when at tip and a few seconds when behind — strictly better than burning a
 * device confirm + Halo2 proof on a doomed tx.
 *
 * Failure here is fatal — we'd rather surface "scan failed" than silently
 * proceed with stale data.
 */
async function ensureZcashScanFresh(): Promise<void> {
	try {
		// Always incremental — picks up blocks since synced_to. Cheap (<1s when
		// at tip, a few seconds when behind). NEVER trigger full rescan from
		// here: a fresh wallet's first scan from release block is one thing,
		// but a months-old wallet would take hours and lock the user out of
		// every send. Full rescan must be a deliberate user action.
		const result = await scanOrchardNotes()
		zcashVerifiedThisSession = true
		console.log(
			`[zcash-presend] Incremental scan complete: synced_to=${result?.synced_to ?? '?'}, ` +
			`new_notes=${result?.notes_found ?? 0}`,
		)
	} catch (e: any) {
		throw new Error(`Pre-send chain scan failed: ${e?.message || e}. Retry after the network is reachable.`)
	}
}

/**
 * Background incremental scan kicked off once per session on first Privacy tab
 * access. Catches the wallet up to chain tip from `synced_to` — typically a
 * few seconds even on long-running wallets. Frontend gets `scan-progress`
 * events. Failure is silently logged; the next send-time scan will retry.
 *
 * Does NOT do a full rescan. Full rescans take hours on real wallets and
 * must be a deliberate user action (the manual "Repair wallet" / "Full scan"
 * controls in the UI).
 */
/**
 * Prove the cached Orchard FVK actually belongs to the CONNECTED device before
 * we trust its balance or let it spend. The on-disk FVK store has no device
 * identity, and the only existing invalidation — the `seed-changed` event —
 * does not fire reliably on device-to-device swaps. So take the connected
 * wallet's FVK (exportOrchardFvk: the device asks once per wallet, then it is
 * remembered under the wallet's silent identity) and compare `ak`.
 *
 *  - match            → mark verified, keep the cache + scanned notes.
 *  - no cache / mismatch → the cache belongs to a DIFFERENT wallet (bleed):
 *    purge the stale FVK + scanned notes and re-init from the connected device.
 *
 * Returns true when the cache is device-verified (matched or freshly re-derived
 * to the connected device). Throws if the device can't be reached — callers on
 * the send path MUST treat a throw as fail-closed.
 */
async function ensureZcashDeviceMatch(account: number = 0, force: boolean = false): Promise<boolean> {
	if (!zcashPrivacyEnabled || !engine.wallet) return false
	if (typeof (engine.wallet as any).zcashGetOrchardFVK !== 'function') return false
	// `force` bypasses the session-sticky verified flag on the SPEND path: a
	// same-handle passphrase / hidden-wallet toggle never fires `seed-changed`,
	// so a sticky `true` would let a send build against the PREVIOUS wallet's
	// cached FVK/notes. Re-derive + compare the device ak every send (cheap,
	// silent — no button press). The display path keeps the sticky short-circuit.
	if (zcashDeviceVerified && !force) return true

	const epoch = activitySessionEpoch
	const wallet = engine.wallet
	const deviceFvk = await exportOrchardFvk(wallet, account)
	if (epoch !== activitySessionEpoch || wallet !== engine.wallet) throw new Error('Zcash wallet changed during verification')
	if (!deviceFvk?.ak) throw new Error('Device returned no Orchard ak — cannot verify wallet identity')
	const deviceAk = Buffer.from(deviceFvk.ak).toString('hex').toLowerCase()

	const cached = getCachedFvk()
	if (cached && cached.fvk.ak.toLowerCase() === deviceAk) {
		if (!zcashDeviceVerified) sendWalletEvent('zcash-wallet-verified', { address: cached.address })
		zcashDeviceVerified = true
		return true
	}

	// No cache, or the cache belongs to a DIFFERENT wallet (device-bleed).
	console.warn(
		`[zcash] Cached FVK does not match connected device ` +
		`(cached ak=${cached?.fvk.ak.slice(0, 12) ?? 'none'}…, device ak=${deviceAk.slice(0, 12)}…) — ` +
		`purging stale wallet state and re-deriving from the device`,
	)
	// Coalesce concurrent purges (FIXB-02): a forced spend-path re-derive and a
	// fire-and-forget background verify can both reach here; running two
	// stop/wipe/start/init cycles concurrently corrupts the sidecar. Share one
	// in-flight purge — a second caller awaits it instead of starting its own.
	if (zcashPurgeInFlight) {
		await zcashPurgeInFlight
	} else {
		const purge = (async () => {
			// Mark the sidecar busy so a background verify can't START another purge
			// concurrently while this one runs (P2-B).
			beginZcashSend()
			try {
				stopSidecar()
				wipeSidecarWalletDb()
				await startSidecar()
				await initializeOrchardFromDevice(engine.wallet as any, account)
			} finally {
				endZcashSend()
			}
		})()
		zcashPurgeInFlight = purge
		try {
			await purge
		} finally {
			zcashPurgeInFlight = null
		}
	}
	// Notes from the previous wallet are gone; the next scan rebuilds the
	// unspent set for the real device. Caller is responsible for scanning.
	const current = getCachedFvk()
	if (epoch !== activitySessionEpoch || wallet !== engine.wallet || current?.fvk.ak.toLowerCase() !== deviceAk) {
		throw new Error('Zcash wallet changed during verification')
	}
	zcashVerifiedThisSession = false
	zcashDeviceVerified = true
	sendWalletEvent('zcash-wallet-verified', { address: current.address })
	return true
}

function maybeStartBackgroundWalletVerification(): void {
	// `isZcashSendInFlight()` (P2-B): never kick off a background device-verify —
	// which stop/wipe/restart-s the sidecar on FVK mismatch — while a send is
	// mid build→sign→broadcast; it would delete the sidecar's in-memory PCZT
	// state underneath the build. The next Privacy-tab refresh re-fires it.
	if (zcashDeviceVerified || zcashBackgroundVerifyInFlight || !hasFvkLoaded() || isZcashSendInFlight()) return
	const epoch = activitySessionEpoch
	zcashBackgroundVerifyInFlight = true
	;(async () => {
		try {
			// Prove the cached FVK belongs to the connected device FIRST (purges
			// stale state on mismatch), THEN catch the unspent set up to tip.
			if (!await ensureZcashDeviceMatch(0)) throw new Error('Connect this wallet to verify shielded ZEC')
			if (epoch !== activitySessionEpoch || getScanState().scanning) return
			const result = await scanOrchardNotes()
			if (epoch !== activitySessionEpoch) return
			zcashVerifiedThisSession = true
			console.log(`[zcash] Device-verified + scan caught up: synced_to=${result?.synced_to ?? '?'}`)
		} catch (e: any) {
			if (!zcashDeviceVerified && epoch === activitySessionEpoch) {
				sendWalletEvent('zcash-scan-failed', { error: e?.message || 'Unable to verify this Zcash wallet' })
			}
			console.warn('[zcash] Background device verification or scan failed')
		} finally {
			zcashBackgroundVerifyInFlight = false
		}
	})()
}

/** Finish (pay the TEX address) or undo (shield back) a TEX payment
 *  whose funds sit at a one-time address after a failed step 2. */
async function texRecovery(action: 'complete' | 'shieldBack', index: number): Promise<{ txid: string }> {
	if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
	if (!engine.wallet) throw new Error('No device connected')
	if (isZcashSendInFlight()) throw new Error('A Zcash payment is already in progress. Wait for it to finish before recovering a TEX payment.')
	// Reserve before the first await. Nested TEX stages keep their existing
	// counters, while a native send cannot replace this operation's PCZT state.
	beginZcashSend()
	try {
		await ensureFvkLoaded(engine.wallet, 0)
		await ensureZcashDeviceMatch(0, true)
		const signWrap = engine.isEmulator
			? <T,>(fn: () => Promise<T>) => emuSigningOp(fn, { operation: 'zcashShieldedSend', chain: 'Zcash' }) as Promise<T>
			: undefined
		const onProgress = (step: string, batch?: { index: number; total: number; fee?: number; phase?: string }) => {
			try { rpc.send['send-progress']({ step, batch }) } catch { /* webview not ready */ }
		}
		const { payTex, shieldBackTex } = await import("./txbuilder/zcash-tex-send")
		const result = action === 'complete'
			? await payTex(engine.wallet as any, index, { signWrap, onProgress })
			: await shieldBackTex(engine.wallet as any, index, { signWrap, onProgress })
		try { rpc.send['send-progress']({ step: 'complete', detail: result.txid }) } catch { /* webview not ready */ }
		schedulePostZcashTxRescans()
		return { txid: result.txid }
	} finally {
		endZcashSend()
	}
}

/** After a private tx broadcasts (shield/deshield/z2z), the wallet DB only
 * learns the on-chain truth from scanning the mined block (~75s block time
 * plus propagation). The broadcast already marked spent notes optimistically;
 * these delayed incremental scans pick up NEW notes (change, shield outputs)
 * and reconcile anything the optimistic pass missed. Scans go straight to the
 * sidecar — no device round-trip; the wallet was verified by the tx that just
 * completed — and each one nudges the frontend to re-pull the zcash row.
 * Then every 90 s while value is in flight (a block can take minutes).
 * ponytail: timer schedule; switch to block-header push if it proves too coarse. */
async function rescanZcashAndNotify(): Promise<void> {
	try {
		if (!zcashPrivacyEnabled || !hasFvkLoaded() || isZcashSendInFlight() || getScanState().scanning) return
		await scanOrchardNotes()
	} catch (e: any) {
		console.warn('[zcash] post-tx rescan failed (non-fatal):', e?.message || e)
	}
}

let zcashRescanLoopActive = false
function schedulePostZcashTxRescans(): void {
	for (const delayMs of [20_000, 95_000, 200_000]) setTimeout(rescanZcashAndNotify, delayMs)
	// After the fixed passes, keep scanning while value is in flight: a block
	// can take several minutes, and the last fixed pass ran before it mined.
	if (zcashRescanLoopActive) return
	zcashRescanLoopActive = true
	setTimeout(function loop() {
		if (!zcashPrivacyEnabled || !readZcashMemory().expected) { zcashRescanLoopActive = false; return }
		setTimeout(loop, 90_000)
		void rescanZcashAndNotify()
	}, 290_000)
}

// Cached rows only nominate tracked account numbers. Derive all scripts
// again on the current wallet, even when an older cache lost a 44' row.
function getTrackedUtxoPaths(chain: ChainDef) {
	const deviceId = engine.getDeviceState().deviceId
	const saved = deviceId && !engine.isPassphraseWallet ? getCachedPubkeys(deviceId) : []
	return trackedUtxoScriptPaths(chain, saved)
}

// ── Shared swap engine entrypoints ───────────────────────────────────
// Lifted out of the RPC handlers so the headless REST routes (BEX swap epic)
// call the exact same logic — getSwapQuote + reserve/net-amount re-quote, and
// executeSwap + device signing + trackSwap. `pushSubStage` is parametrized:
// the in-app RPC path pushes to the WebView; the REST path passes NOOP.
// The device still gates every signature in both paths.
async function headlessSwapQuote(params: SwapQuoteParams): Promise<SwapQuote> {
	requireOnline('swap quote')
	const sessionEpoch = activitySessionEpoch
	const wallet = engine.wallet
	if (!wallet) throw new Error('No device connected')
	params = { ...params, feeLevel: params.feeLevel ?? 5 }
	const [fromAsset, toAsset] = await Promise.all([resolveDeviceSwapAsset(params.fromCaip), resolveDeviceSwapAsset(params.toCaip)])
	if (!fromAsset?.caip || !toAsset?.caip) throw new Error('Unknown or unsupported swap asset')
	if (params.amount.length > 200 || !/^\d+(?:\.\d+)?$/.test(params.amount) || !Number.isFinite(Number(params.amount)) || Number(params.amount) <= 0
		|| (!params.isMax && (params.amount.split('.')[1] || '').replace(/0+$/, '').length > fromAsset.decimals)) throw new Error('Invalid source amount or token precision')
	params = { ...params, fromCaip: fromAsset.caip, toCaip: toAsset.caip }
	if (params.isMax && fromAsset.chainId === 'bitcoin') {
		// A swap can be opened before the first portfolio refresh. Join any
		// in-flight restore instead of falling back to account 0 for MAX.
		if (!btcAccounts.isInitialized) {
			const { truth } = await ensureManagersForSeed('Bitcoin MAX')
			if (sessionEpoch !== activitySessionEpoch || wallet !== engine.wallet) throw new Error('Wallet changed. Get a new quote.')
			await btcAccounts.initialize(wallet)
			if (sessionEpoch !== activitySessionEpoch || wallet !== engine.wallet) throw new Error('Wallet changed. Get a new quote.')
			stampManagers(truth)
		}
		btcAccounts.assertReadyForMax()
	}
	const { getSwapQuote, litecoinSwapFunding } = await import('./swap')

	// Firmware gate (see buildTx): selling a THORChain/Maya bank token (TCY,
	// RUJI) requires firmware 7.15+. Refuse the quote on older firmware — the
	// single chokepoint for both in-app and REST swaps — so the flow can't
	// reach signing. Buying these (toCaip) is fine: the user only receives.
	if (params.fromCaip && isThorchainBankToken(params.fromCaip)) {
		const fw = engine.getDeviceState().firmwareVersion
		if (!thorchainBankTokenFirmwareOK(params.fromCaip, fw)) {
			throw new Error(`TCY / RUJI swaps require KeepKey firmware ${THORCHAIN_BANK_TOKEN_MIN_FW}+ (device has ${fw || 'unknown'}). Update your firmware.`)
		}
	}

	// Resolve xpub addresses to real receive addresses for UTXO chains.
	// ChainBalance.address can be an xpub when Pioneer doesn't return
	// an address field — THORChain rejects xpubs as destination addresses.
	// Detect extended pubkeys: xpub/ypub/zpub (BTC), dgub (DOGE), Ltub/Mtub (LTC), drkp (DASH), tpub (testnet)
	const isXpub = (addr: string) => /^(xpub|ypub|zpub|dgub|Ltub|Mtub|drkp|drks|tpub|upub|vpub)/.test(addr)

	const quoteWallet = engine.wallet
	if (quoteWallet) {
		// CAIP-driven: find vault chain by matching CAIP-19 directly.
		const resolveAddr = async (caip: string, addr: string): Promise<string> => {
			if (!isXpub(addr)) return addr
			const chainDef = getAllChains().find(c => c.caip === caip)
			if (!chainDef || chainDef.chainFamily !== 'utxo') return addr
			try {
				const selected = chainDef.id === 'bitcoin' && btcAccounts.isInitialized
					? btcAccounts.getSelectedXpub() : undefined
				// selected.path is account-level (3 elements: m/purpose'/0'/account')
				// btcGetAddress needs full 5-element path — append /0/0 (first receive address)
				const acctPath = selected?.path || chainDef.defaultPath
				const addressNList = acctPath.length === 3 ? [...acctPath, 0, 0] : acctPath
				const scriptType = selected?.scriptType || chainDef.scriptType
				if (engine.wallet !== quoteWallet) throw new Error('Wallet changed while resolving the swap address')
				const result = await quoteWallet.btcGetAddress({
					addressNList,
					coin: chainDef.coin,
					scriptType,
					showDisplay: false,
				})
				const resolved = typeof result === 'string' ? result : result?.address
				if (resolved) {
					console.log(`[swap] Resolved xpub → ${resolved} for ${caip}`)
					return resolved
				}
			} catch (e: any) {
				console.warn(`[swap] Failed to resolve xpub for ${caip}: ${e.message}`)
			}
			return addr
		}
		params = {
			...params,
			fromAddress: await resolveAddr(params.fromCaip, params.fromAddress),
			toAddress: await resolveAddr(params.toCaip, params.toAddress),
		}
		if (engine.wallet !== quoteWallet) throw new Error('Wallet changed while resolving the swap address')
	}

	// Fail fast if addresses are still xpubs after resolution attempt
	if (isXpub(params.fromAddress)) {
		throw new Error(`Could not resolve source address for ${params.fromCaip} — device may be locked or disconnected`)
	}
	if (isXpub(params.toAddress)) {
		throw new Error(`Could not resolve destination address for ${params.toCaip} — device may be locked or disconnected`)
	}

	// Device context comes from the engine, never from GUI/REST caller claims.
	const quoteDevice = { ...engine.getDeviceState(), getTrackedUtxoPaths }
	let quoteParams = params
	if (params.isMax && fromAsset.chainId === 'ripple' && !fromAsset.contractAddress) {
		const { getXrpMaxAmount } = await import('./txbuilder/xrp')
		const amount = await getXrpMaxAmount(await getPioneer(), params.fromAddress)
		quoteParams = { ...params, amount, isMax: false }
	}
	let quote = await getSwapQuote(quoteParams, quoteDevice)
	if (quoteParams !== params) quote = { ...quote, netFromAmount: quoteParams.amount }

	// NEAR Intents sendMax fix for all bip122 chains: the first quote commits
	// NEAR Intents to receiving `params.amount` (full balance), but the UTXO tx
	// only delivers `balance - miner_fee`. NEAR Intents hard-fails on any
	// shortfall. Fix: re-quote with the actual net delivery amount.
	if (
		isNearIntentsRoute(quote)
		&& params.isMax
		&& params.fromCaip.startsWith('bip122:')
		&& engine.wallet
	) {
		try {
			const { estimateUtxoFee } = await import('./txbuilder/utxo')
			const { getPioneer: getPio } = await import('./pioneer')
			const pio = await getPio()
			const fromChain = getAllChains().find(c => c.caip === params.fromCaip)
			let estXpubs: Array<{ xpub: string; scriptType: string; accountPath: number[] }> | undefined
			let estXpub: string | undefined
			let estAccountPath: number[] | undefined
			if (fromChain?.id === 'bitcoin') {
				estXpubs = btcAccounts.isInitialized ? btcAccounts.getSpendableXpubs() : []
			} else if (fromChain?.id === 'litecoin') {
				const funding = await litecoinSwapFunding(fromChain, wallet, getTrackedUtxoPaths(fromChain))
				estXpubs = funding.allXpubs
				estXpub = funding.xpub
				estAccountPath = funding.accountPath
			} else if (fromChain) {
				const results = await (engine.wallet as any).getPublicKeys([{
					addressNList: fromChain.defaultPath.slice(0, 3),
					coin: fromChain.coin,
					scriptType: fromChain.scriptType || 'p2pkh',
					curve: 'secp256k1',
				}])
				estXpub = results?.[0]?.xpub
				estAccountPath = fromChain.defaultPath.slice(0, 3)
				// Merge device-cached account-1+ xpubs (audit "track") so the sendMax
				// fee estimator aggregates the SAME funds getBalances/buildTx do. Without
				// this, a funded account 1 with an empty account 0 yields no UTXOs here →
				// estimateUtxoFee returns null → the net re-quote below is skipped → the
				// NEAR Intents sendMax deposit under-delivers. Mirrors the buildTx merge.
				const utxoDevId = engine.getDeviceState().deviceId
				if (estXpub && utxoDevId && !engine.isPassphraseWallet) {
					const merged: Array<{ xpub: string; scriptType: string; accountPath: number[] }> = [
						{ xpub: estXpub, scriptType: fromChain.scriptType || 'p2pkh', accountPath: estAccountPath },
					]
					const seen = new Set(merged.map(x => x.xpub))
					for (const pk of getCachedPubkeys(utxoDevId)) {
						if (pk.chainId !== fromChain.id || !pk.xpub || seen.has(pk.xpub)) continue
						const acctPath = parseBip32Path(pk.path)
						if (!acctPath || acctPath.length !== 3) continue
						merged.push({ xpub: pk.xpub, scriptType: pk.scriptType || fromChain.scriptType || 'p2pkh', accountPath: acctPath })
						seen.add(pk.xpub)
					}
					if (merged.length > 1) estXpubs = merged
				}
			}
			const hasXpub = (estXpubs && estXpubs.length > 0) || estXpub
			if (fromChain && hasXpub) {
				const est = await estimateUtxoFee(pio, fromChain, {
					to: quote.inboundAddress || params.fromAddress,
					amount: params.amount,
					isMax: true,
					feeLevel: params.feeLevel,
					xpub: estXpub, accountPath: estAccountPath, allXpubs: estXpubs,
				})
				if (!est || est.feeSat <= 0 || est.netSat <= 0) throw new Error('Cannot verify the MAX deposit amount')
				if ((est.netSat / 10 ** fromChain.decimals) < Number(params.amount)) {
					const netAmount = (est.netSat / 1e8).toFixed(8)
					console.log(`[swap] NEAR Intents sendMax: re-quoting ${fromChain.symbol} with net ${netAmount} (fee=${est.feeSat} sat)`)
					quote = { ...await getSwapQuote({ ...params, amount: netAmount, isMax: false }, quoteDevice), netFromAmount: netAmount }
				}
			} else throw new Error('Cannot estimate MAX without source account public keys')
		} catch (e: any) {
			// Still-confirming ZEC is not a quoting fault: say what to do.
			if (e instanceof (await import('./txbuilder/utxo')).ZcashFundsLockedError) throw e
			throw new Error(`Cannot safely quote NEAR Intents MAX: ${e.message}`)
		}
	}

	const { marketPriceUsd } = await import('../shared/market-price')
	const pioneer = await getPioneer()
	const prices = await Promise.allSettled([params.fromCaip, params.toCaip].map(caip =>
		withTimeout(pioneer.GetMarketInfo([caip]), PIONEER_TIMEOUT_MS, 'GetMarketInfo(swap risk)')))
	const price = (index: number) => prices[index].status === 'fulfilled' ? marketPriceUsd((prices[index] as PromiseFulfilledResult<any>).value) : 0
	const risk = assessSwapRisk({ inputAmount: Number(quote.netFromAmount ?? params.amount), expectedAmount: Number(quote.expectedOutput),
		minimumAmount: Number(quote.minimumOutput), fromPriceUsd: price(0), toPriceUsd: price(1),
		sameAssetUnits: fromAsset.chainFamily === 'evm' && toAsset.chainFamily === 'evm'
			&& params.fromCaip.endsWith('/slip44:60') && params.toCaip.endsWith('/slip44:60') })
	if (sessionEpoch !== activitySessionEpoch || engine.wallet !== wallet) throw new Error('Wallet or API session changed during quote. Try again.')
	return swapQuoteLeases.issue(params, quote, fromAsset, toAsset, sessionEpoch, risk)
}

async function headlessExecuteSwap(params: ExecuteSwapParams, pushSubStage: (stage: SwapSubStage, tx?: SwapSigningTx) => void, allowSolanaTwoStep = false, checkRestSession?: () => void): Promise<SwapResult> {
	const sessionEpoch = activitySessionEpoch // the wallet session this swap belongs to
	requireOnline('swap execution')
	if (!engine.wallet) throw new Error('No device connected')
	const wallet = engine.wallet

	// Firmware gate ENFORCED at execute time, not just quote time: /api/v2/swap/
	// execute (rest-swap.ts) calls this directly, so a stale or crafted execute
	// payload must not bypass the quote-time check and reach signing on firmware
	// that would sign the wrong asset. Mirrors headlessSwapQuote + buildTx.
	if (params.fromCaip && isThorchainBankToken(params.fromCaip)) {
		const fw = engine.getDeviceState().firmwareVersion
		if (!thorchainBankTokenFirmwareOK(params.fromCaip, fw)) {
			throw new Error(`TCY / RUJI swaps require KeepKey firmware ${THORCHAIN_BANK_TOKEN_MIN_FW}+ (device has ${fw || 'unknown'}). Update your firmware.`)
		}
	}
	// NOTE: there is deliberately NO firmware version gate for versioned Solana
	// swaps. Firmware 7.14.x already parses v0 messages (solana.c inspectTx
	// accepts version 0 and only returns OPAQUE for versions it doesn't know),
	// and anything it can't verify falls through to the AdvancedMode blind-sign
	// path — which is exactly what the needsOpaqueSolanaFallback consent flow in
	// swap.ts drives, independent of firmware version. A hard version check here
	// told 7.14.1 users to update for a capability they already had.

	const { executeSwap } = await import('./swap')
	const { trackSwap, isTrackerInitialized, initSwapTracker } = await import('./swap-tracker')
	// Ensure tracker is initialized before tracking (guards against race/init failure)
	if (!isTrackerInitialized()) {
		await initSwapTracker((msg: string, data: any) => {
			try {
				if (msg === 'swap-update') rpc.send['swap-update'](data)
				else if (msg === 'swap-complete') rpc.send['swap-complete'](data)
				else console.error(`[swap-tracker] Unknown message: ${msg}`)
				// swap_history status/output moved — activity rows show it
				if (msg === 'swap-update' || msg === 'swap-complete') notifyActivityChanged()
				if (msg === 'swap-complete') refreshSwapSettlementBalance(data)
			} catch (e: any) {
				console.warn(`[swap-tracker] Failed to send '${msg}':`, e.message)
			}
		}, { getDeviceId: () => getWalletDbScope()?.deviceId, getWalletId: () => getWalletDbScope()?.walletId })
	}
	if (sessionEpoch !== activitySessionEpoch || engine.wallet !== wallet) throw new Error('Wallet or API session changed. Get a new quote.')
	checkRestSession?.()
	if (params.isMax && params.fromChainId === 'bitcoin') btcAccounts.assertReadyForMax()
	// An exact local match is only a hint for the 1714 payout path. Firmware
	// derives it again. Never claim an external or unified address as account 0.
	let nearPayoutZecAccount: string | null = null
	if (params.fromChainId === 'ethereum' && params.toChainId === 'zcash' &&
		isNearIntentsRoute(params) && !engine.isPassphraseWallet) {
		const deviceId = engine.getDeviceState().deviceId
		const path = zcashTransparentReceivePath(0).slice(0, 3)
		const pub = deviceId && getCachedPubkeys(deviceId).find(pk => {
			if (pk.chainId !== 'zcash' || !pk.xpub) return false
			const parts = parseBip32Path(pk.path)
			return parts?.length === 3 && parts.every((n, i) => n === path[i])
		})
		if (pub) nearPayoutZecAccount = await zcashTAddrFromXpub(pub.xpub)
		if (sessionEpoch !== activitySessionEpoch || engine.wallet !== wallet) throw new Error('Wallet changed. Review a new quote.')
	}
	const lease = swapQuoteLeases.claim(params, sessionEpoch)
	const cachedQuote = lease.quote
	const execParams = lease.params
	// The step names the prompt: an approval carries no rate, the swap needs a fresh quote.
	const beforeSign = (step: string, phase?: NearZcashReviewPhase) => {
		deviceOperationContext.getStore()?.assertCurrent()
		checkRestSession?.()
		lease.beforeSign(engine.wallet === wallet ? activitySessionEpoch : -1, step, phase)
	}
	const device = engine.getDeviceState()
	const endpoint = nativeSolanaEndpoint()
	const seed = engine.currentSeedEthAddress
	const hidden = engine.isPassphraseWallet
	const solanaSwapReview = allowSolanaTwoStep && execParams.fromChainId === 'solana' && device.deviceId &&
		solanaTwoStepAvailable(wallet, device.capabilities, engine.isEmulator) ? {
			endpoint,
			checkRestSession,
			relayDeposit: cachedQuote.relayOrderRecipient ? cachedQuote.relayOrder?.solanaDeposit ?? undefined : undefined,
			checkSession: () => {
				beforeSign('swap')
				deviceOperationContext.getStore()?.assertCurrent()
				requireOnline('sign Solana swap')
				const current = engine.getDeviceState()
				if (current.state !== 'ready' || current.deviceId !== device.deviceId || current.activeTransport !== device.activeTransport ||
					seed !== engine.currentSeedEthAddress || hidden !== engine.isPassphraseWallet || endpoint !== nativeSolanaEndpoint() ||
					!solanaTwoStepAvailable(wallet, current.capabilities, engine.isEmulator)) {
					throw new Error('The KeepKey wallet or Solana connection changed. Review a new quote.')
				}
			},
		} : undefined
	if (checkRestSession && !solanaSwapReview) {
		lease.finish(false)
		throw new Error('Solana swap review unavailable. Review a new quote.')
	}
	const oneClickDevice = execParams.oneClickReview || execParams.nearOrderReview ? engine.getDeviceState() : undefined
	const oneClickSeed = engine.currentSeedEthAddress
	const oneClickHidden = engine.isPassphraseWallet
	let executionSucceeded = false

	const result = await executeSwap(execParams, {
		checkOneClickSession: phase => {
			beforeSign('swap', phase)
			deviceOperationContext.getStore()?.assertCurrent()
			requireOnline('sign 1Click swap')
			const state = engine.getDeviceState()
			if (!oneClickDevice || state.state !== 'ready' || state.deviceId !== oneClickDevice.deviceId ||
				state.activeTransport !== oneClickDevice.activeTransport || oneClickSeed !== engine.currentSeedEthAddress ||
				oneClickHidden !== engine.isPassphraseWallet ||
				(execParams.oneClickReview && oneClickSeed && oneClickSeed.toLowerCase() !== execParams.fromAddressOverride?.toLowerCase())) {
				throw new Error('The KeepKey or signing account changed. Review a new 1Click quote.')
			}
		},
		nearPayoutEthAccount: oneClickSeed,
		nearPayoutZecAccount,
		solanaSwapReview,
		wallet,
		getAllChains,
		getEvmRpcSource,
		getTrackedUtxoPaths,
		getBtcXpub: () => {
			if (btcAccounts.isInitialized) {
				const selected = btcAccounts.getSelectedXpub()
				if (selected) return { xpub: selected.xpub, scriptType: selected.scriptType, accountPath: selected.path }
			}
			return undefined
		},
		getAllBtcXpubs: () => {
			if (btcAccounts.isInitialized) return btcAccounts.getSpendableXpubs()
			return []
		},
		wrapSign: (fn, details) => {
			beforeSign(details.operation)
			return engine.isEmulator ? emuSigningOp(fn, details) : fn()
		},
		pushSubStage,
		isAdvancedModeEnabled: getAdvancedModeEnabled,
		getFirmwareVersion: () => engine.getDeviceState().firmwareVersion,
		getDeviceCapabilities: () => engine.getDeviceState().capabilities,
		getSolanaRpcEndpoint: () => getSetting('solana_rpc_endpoint') || undefined,
		protectSign: (input, sign) => protectSwapSignature({
			isPassphraseWallet: () => engine.isPassphraseWallet,
			firmwareVersion: () => engine.getDeviceState().firmwareVersion,
			deviceId: () => engine.getDeviceState().deviceId,
			evmEndpoint: getEvmSimulationEndpoint,
			solanaEndpoint: () => getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com',
		}, input, () => { beforeSign(input.kind); return sign() }),
		onClearSignEvent: (event) => recordClearSignEvent({
			kind: 'transaction',
			source: 'vault-rpc',
			...event,
		}),
	}).then(result => { executionSucceeded = true; return result }).catch((error: any) => {
		console.error(`[swap] execute failed (${params.fromChainId}): ${deviceErrorMessage(error)}`)
		throw error
	}).finally(() => lease.finish(executionSucceeded))
	const scope = getWalletDbScope()
	// Session ended while signing/broadcasting (unplug, passphrase switch): the
	// swap belongs to the wallet that was open — never track it under this one.
	const staleSession = sessionEpoch !== activitySessionEpoch
	// Register swap for tracking (non-blocking)
	if (!staleSession) try {
		const trackParams = cachedQuote?.netFromAmount
			? { ...execParams, amount: cachedQuote.netFromAmount }
			: execParams
		trackSwap(result, trackParams, {
			expectedOutput: cachedQuote?.expectedOutput || params.expectedOutput,
			minimumOutput: cachedQuote?.minimumOutput || '0',
			inboundAddress: cachedQuote?.inboundAddress || params.inboundAddress,
			router: cachedQuote?.router || params.router,
			memo: cachedQuote?.memo || params.memo,
			expiry: cachedQuote?.expiry || params.expiry,
			fees: cachedQuote?.fees || { affiliate: '0', outbound: '0', totalBps: 0 },
			estimatedTime: cachedQuote?.estimatedTime || 600,
			slippageBps: cachedQuote?.requestedSlippageBps ?? 100,
			integration: cachedQuote?.integration || 'thorchain',
			swapper: cachedQuote?.swapper,
			relayOrder: cachedQuote?.relayOrder,
			nearIntentsDepositAddress: cachedQuote?.nearIntentsDepositAddress,
			nearIntentsTracking: cachedQuote?.nearIntentsTracking,
		}, { skipPersist: engine.isPassphraseWallet || !scope, deviceId: scope?.deviceId, walletId: scope?.walletId })
	} catch (e: any) {
		console.warn('[index] Failed to register swap for tracking:', e.message)
	}
	// Track swap in api_log. PRIVACY: Skip DB write for passphrase wallets.
	const fromChain = getAllChains().find(c => c.id === params.fromChainId)
	const swapEntry: ApiLogEntry = { ...(scope || {}), method: 'RPC', route: 'executeSwap', timestamp: Date.now(), durationMs: 0, status: 200, appName: 'vault', txid: result.txid, chain: fromChain?.symbol || params.fromChainId, activityType: 'swap', responseBody: { chainId: params.fromChainId, chainSymbol: fromChain?.symbol }, sessionEpoch }
	if (!engine.isPassphraseWallet && scope && !entryIsStale(swapEntry)) insertApiLog(swapEntry)
	// Source-chain balance + deposit confirmations follow the tx; swap status
	// itself arrives through the swap tracker.
	onActivityLogged(swapEntry)
	return result
}

// ── Firmware-capability cache for device address derivation ──────────
// A chain can be added to the vault ahead of the firmware that implements its
// address message (Hive is the current case). Deriving it then sends a message
// the device doesn't recognize; the firmware replies FAILURE "Unknown message",
// and on some builds that unrecognized round-trip knocks the device off the USB
// bus — bouncing the user from the dashboard back to the wallet picker on every
// balance refresh. Probe once per device+firmware, remember the miss, and skip
// that chain until the firmware version changes.
const unsupportedDeviceMessages = new Set<string>()
const capabilityKey = (chainId: string) => {
	const s = engine.getDeviceState()
	return `${s.deviceId || 'unknown'}:${s.firmwareVersion || '?'}:${chainId}`
}
/** True when an address-derivation error is the firmware rejecting an
 *  unrecognized message type (vs. a transient/device-busy failure we should
 *  retry). readResponse turns the device Failure into `{ code, message }` via
 *  toObject(); match the firmware's exact FAILURE_UnexpectedMessage text. */
const isUnsupportedMessageError = (e: any): boolean => {
	const failure = e?.message
	const text = typeof failure === 'string' ? failure : (failure?.message ?? '')
	return /unknown message/i.test(String(text))
}

/**
 * Derive the display/native address for a non-EVM, non-UTXO chain — the ONE
 * place that owns the address-message contract: param shape (scriptType, TON
 * bounceable), the ripple method quirk, the `{ address }` vs `{ publicKey }`
 * result shapes (hive is pubkey-identified), and unknown-message capability
 * recording (re-sending a rejected message can knock the device off USB).
 * Shared by getBalances and getBalance so the derive paths cannot drift —
 * that drift is exactly what broke every single-chain hive refresh.
 *
 * Returns null when this firmware doesn't implement the chain's message (the
 * miss is recorded + the stale cache row dropped). Throws on other failures.
 */
async function deriveChainAddress(wallet: any, chain: ChainDef): Promise<string | null> {
	const capDevId = engine.getDeviceState().deviceId || 'unknown'
	const capKey = capabilityKey(chain.id)
	if (unsupportedDeviceMessages.has(capKey)) return null
	const addrParams: any = { addressNList: chain.defaultPath, showDisplay: false, coin: chain.coin }
	if (chain.scriptType) addrParams.scriptType = chain.scriptType
	// TON: always non-bounceable (UQ) — bounceable (EQ) bounces if wallet uninitialized
	if (chain.chainFamily === 'ton') addrParams.bounceable = false
	const method = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
	try {
		const result = await (wallet as any)[method](addrParams)
		return typeof result === 'string' ? result : result?.address || result?.publicKey || null
	} catch (e: any) {
		if (isUnsupportedMessageError(e)) {
			unsupportedDeviceMessages.add(capKey)
			// Drop any stale cached balance for this chain (e.g. cached on a prior
			// firmware that did implement it) so a now-underivable chain can't
			// linger in the dashboard.
			if (capDevId !== 'unknown') deleteCachedChainBalance(capDevId, chain.id)
			console.warn(`[derive] ${chain.id}: firmware does not implement ${chain.rpcMethod} ("Unknown message") — skipping until firmware updates`)
			return null
		}
		throw e
	}
}

function accountOwner(seed = engine.currentSeedEthAddress): AccountOwner {
	return { seed: seed?.toLowerCase() || null, deviceId: engine.getDeviceState().deviceId || '', hidden: engine.isPassphraseWallet }
}

/** A coin's own address, then those of the accounts added to it (with their path). */
async function deriveChainAccounts(wallet: any, chain: ChainDef, owner = accountOwner()): Promise<Array<{ address: string; path?: string }>> {
	const address = await deriveChainAddress(wallet, chain)
	return address ? [{ address }, ...addedAccounts(chain, owner)] : []
}

/** The parts of a balance answer sumAccounts needs that are the same for one coin and for all coins. */
const accountReads = (chain: ChainDef, keys: ReadonlyArray<{ pubkey: string; path?: string }>, solanaTokens: boolean) => ({
	chain,
	accounts: keys.map(key => ({ path: key.path || pathToBip32(chain.defaultPath), address: key.pubkey })),
	mergeTokens: dedupeTokensByCaip,
	readHeldToken: solanaTokens && chain.id === 'solana'
		? async (address: string, mint: string) => (await import('./solana-token')).getSolanaTokenBalance(address, mint, solanaRpcEndpoint())
		: undefined,
})

// ── RPC Bridge (Electrobun UI ↔ Bun) ─────────────────────────────────

const uiWatchdog = createUiWatchdog({ timeoutMs: 30_000, log: console.log, error: console.error })

// Coverage observations for Desktop's own signers (clearsign-native.ts).
const vaultRpcObservation: VaultRpcObservationContext = {
	isPassphraseWallet: () => engine.isPassphraseWallet,
	firmwareVersion: () => engine.getDeviceState().firmwareVersion,
	deviceId: () => engine.getDeviceState().deviceId,
}
const observedRpcSign = (method: VaultRpcSigner, params: unknown, sign: () => Promise<any>): Promise<any> =>
	observeVaultRpcSignature(vaultRpcObservation, method, params, sign)

function safeSessionKey() {
	return `${activitySessionEpoch}:${engine.getDeviceState().deviceId || ''}:${engine.currentSeedEthAddress?.toLowerCase() || ''}:${engine.isPassphraseWallet}`
}
let vaultBookStore: VaultAddressBook | undefined
let vaultBookDatabase: ReturnType<typeof getDb>
let sessionVaults: { key: string; vaults: VaultIdentity[] } | undefined
function vaultBook() {
	const database = getDb()
	if (!database) throw new Error('Address book database is unavailable')
	if (vaultBookDatabase !== database) { vaultBookStore = undefined; vaultBookDatabase = database }
	return vaultBookStore ||= new VaultAddressBook(database)
}
function notifyVaultsChanged() {
	try { (rpc.send as any)['vaults-changed']({}) } catch { /* webview not ready */ }
	try { (rpc.send as any)['addressbook-changed']({}) } catch { /* webview not ready */ }
}
function syncBitcoinVaultBook() {
	const vaults = savedMultisigPolicies().map(r => bitcoinVaultIdentity(multisigPreview(parseMultisigPolicy(r.descriptor), r)))
	if (!engine.isPassphraseWallet && vaultBook().sync({ walletId: 'btc-multisig-policies', deviceId: '' }, 'bitcoin-multisig', vaults)) invalidateAddressBookCertification()
	return vaults
}
function registeredVaults() {
	// No database: no saved vaults to protect, so ordinary sends must still work.
	const all = [...(engine.isPassphraseWallet && sessionVaults?.key === safeSessionKey() ? sessionVaults.vaults : []), ...(getDb() ? vaultBook().list().map(e => e.vault!) : [])]
	return all.filter((v, i) => all.findIndex(other => other.id === v.id) === i)
}
function activeVaultWalletKeys(): VaultWalletKey[] {
	const seed = engine.sessionSeedForDisplay?.toLowerCase()
	if (!engine.wallet || engine.getDeviceState().state !== 'ready' || !seed) return []
	const keys: VaultWalletKey[] = /^0x[0-9a-f]{40}$/.test(seed) ? [{ family: 'evm', address: seed, xpub: '' }] : []
	// Account managers can survive an asynchronous wallet transition. Only use
	// their keys when their derivation stamp belongs to this verified live seed.
	if (managersSeedOwner === seed) {
		keys.push(...evmAddresses.toAddressSet().addresses.map(a => ({ family: 'evm' as const, address: a.address, xpub: '' })))
		keys.push(...btcAccounts.toAccountSet().accounts.flatMap(a => a.xpubs.map(x => ({ family: 'bitcoin' as const, address: '', xpub: x.xpub }))))
	}
	return keys
}
function walletRegisteredVaults() {
	return vaultsForWallet(registeredVaults(), activeVaultWalletKeys())
}
let publishedVaultWalletKeys = ''
function notifyVaultWalletMembership() {
	const key = `${safeSessionKey()}:${JSON.stringify(activeVaultWalletKeys())}`
	if (key === publishedVaultWalletKeys) return
	publishedVaultWalletKeys = key
	notifyVaultsChanged()
}
/** `everyWallet`: the Address Book lists every saved vault, so a KeepKey that is not one of its signers can still send in. */
function vaultAddressEntries(networkId?: string, everyWallet = false) {
	const keys = activeVaultWalletKeys()
	const rows = everyWallet ? vaultBook().list(networkId) : vaultBook().listForWallet(keys, networkId)
	if (engine.isPassphraseWallet && sessionVaults?.key === safeSessionKey()) {
		for (const v of vaultsForWallet(sessionVaults.vaults, keys)) if (!networkId || v.networkId === networkId) {
			rows.unshift({ id: `session-vault:${v.id}`, walletId: 'session', deviceId: engine.getDeviceState().deviceId || '', kind: 'external',
				networkId: v.networkId, chainId: v.chainId, address: v.address, label: v.name, vault: v, savedAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now() })
		}
	}
	return rows.filter((e, i) => rows.findIndex(other => other.vault?.id === e.vault?.id) === i)
}
function assertKnownVaultDestination(network: string, address: string, caip: string) {
	assertVaultDestination(registeredVaults(), network, address, caip)
}
async function verifyKnownVaultDestination(network: string, address: string, caip: string) {
	const epoch = activitySessionEpoch
	assertKnownVaultDestination(network, address, caip)
	const safes = registeredVaults().filter(v => v.type === 'safe' && v.networkId === network && v.address.toLowerCase() === address.trim().toLowerCase())
	// Funding a public Safe does not require an owner session or USB calls.
	// Keep the same pinned-code and fixed-block control checks as vault import.
	for (const safe of safes) {
		const account = await inspectBaseSafe(readConfiguredSafeRpc, safe.address, safe.name)
		if (epoch !== activitySessionEpoch) throw new Error('Wallet changed while checking the vault destination. Retry verification.')
		assertVaultControlSnapshot(safe, account)
	}
	assertKnownVaultDestination(network, address, caip)
}
async function verifyKnownEvmVaultTransfer(params: any) {
	const destination = evmRecipient(params)
	const data = String(params?.data || '0x')
	if (destination && (/^(0x)?$/.test(data) || /^0xa9059cbb[0-9a-f]{128}$/i.test(data))) {
		const network = `eip155:${destination.chainId}`
		const caip = /^(0x)?$/.test(data) ? `${network}/slip44:60` : `${network}/erc20:${String(params.to).toLowerCase()}`
		await verifyKnownVaultDestination(network, destination.address, caip)
	}
}
function vaultCertificationEntries() {
	return certifiableAddressBookEntries(vaultAddressEntries(), getAddressBookList({ kind: 'external', savedOnly: true }), allChainContactsSupported())
}
async function listRegisteredVaults() {
	const epoch = activitySessionEpoch
	const bitcoin = syncBitcoinVaultBook()
	let safes: VaultIdentity[] = []
	if (!isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) && !watchOnlyViewBtcOnly && engine.wallet && engine.getDeviceState().state === 'ready') {
		const owner = localSafeSession()
		const context = owner ? safeMultisig.listSaved(owner) : await safeMultisig.list()
		safes = context.accounts.map(a => safeVaultIdentity(a, context.sessionOnly))
		const scope = getWalletDbScope()
		if (!context.sessionOnly && scope && vaultBook().sync(scope, 'safe', safes)) invalidateAddressBookCertification()
	}
	if (epoch !== activitySessionEpoch) throw new Error('Wallet changed while loading vaults')
	const saved = engine.isPassphraseWallet && sessionVaults?.key === safeSessionKey() ? sessionVaults.vaults : vaultBook().list().map(e => e.vault!)
	// The book has already resolved cross-wallet copies by their latest review.
	// A session's older Safe store must not restore a removed signer.
	const all = [...saved, ...safes, ...bitcoin].filter(v => !isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) && !watchOnlyViewBtcOnly || v.type === 'bitcoin-multisig')
	const vaults = vaultsForWallet(all.filter((v, i) => all.findIndex(other => other.id === v.id) === i), activeVaultWalletKeys())
	sessionVaults = { key: safeSessionKey(), vaults }
	return vaults
}
async function readConfiguredSafeRpc(method: string, params: any[]) {
	requireOnline('Safe multisig')
	const endpoint = getEvmSimulationEndpoint(8453)
	if (endpoint.startsWith('eip155:')) return pioneerEvmRpc(await getPioneer(), endpoint, method, params)
	const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) })
	if (!response.ok) throw new Error(`Base RPC returned HTTP ${response.status}`)
	const body: any = await response.json()
	if (body.error || !Object.prototype.hasOwnProperty.call(body, 'result')) throw new Error(body.error?.message || 'Invalid Base RPC response')
	return body.result
}
async function readVaultAssetAccount(request: VaultAssetRequest): Promise<VaultAssetAccount> {
	const epoch = activitySessionEpoch
	if ((isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) || watchOnlyViewBtcOnly) && request.networkId !== 'bip122:000000000019d6689c085ae165831e93') throw new Error('This vault network is unavailable on Bitcoin-only firmware')
	const identity = requireVaultAsset(walletRegisteredVaults(), request)
	if (identity.type === 'bitcoin-multisig') {
		const record = savedMultisigPolicies().find(r => parseMultisigPolicy(r.descriptor).id === identity.policyId)
		if (!record) throw new Error('Re-import and verify this Bitcoin vault policy first')
		const verified = bitcoinVaultIdentity(multisigPreview(parseMultisigPolicy(record.descriptor), record))
		if (verified.address !== identity.address || verified.threshold !== identity.threshold) throw new Error('Bitcoin vault policy differs from the selected account')
		requireVaultAsset([verified], request)
		return { identity: verified, assetCaip: request.assetCaip }
	}
	const account = await inspectBaseSafe(readConfiguredSafeRpc, identity.address, identity.name)
	if (epoch !== activitySessionEpoch) throw new Error('Wallet changed. Select the vault account again.')
	requireVaultAsset(walletRegisteredVaults(), request)
	assertVaultControlSnapshot(identity, account)
	account.reviewedAt = identity.reviewedAt
	const verified = requireVaultAsset([safeVaultIdentity(account, identity.sessionOnly)], request)
	return { identity: verified, assetCaip: request.assetCaip, safe: account }
}
const vaultPortfolios = new VaultPortfolioService({
	scope: () => ({ key: `${safeSessionKey()}:${JSON.stringify(activeVaultWalletKeys())}`, hidden: engine.isPassphraseWallet }),
	list: () => {
		if (!engine.isPassphraseWallet) syncBitcoinVaultBook()
		const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) || watchOnlyViewBtcOnly
		return vaultAddressEntries().map(e => e.vault!).filter(v => !bitcoinOnly || v.type === 'bitcoin-multisig')
	},
	readSafe: vault => inspectBaseSafe(readConfiguredSafeRpc, vault.address, vault.name),
	price: async caip => {
		requireOnline('vault asset prices')
		const pioneer = await getPioneer()
		return marketPriceUsd(await withTimeout(pioneer.GetMarketInfo([caip]), 10_000, 'GetMarketInfo(vault)'))
	},
	readExcluded: () => getSetting('vault_totals_excluded'),
	writeExcluded: ids => setSetting('vault_totals_excluded', JSON.stringify(ids)),
})
function safeDevice() {
	const device = engine.getDeviceState()
	if (!engine.wallet || device.state !== 'ready') throw new Error('Connect and unlock your KeepKey first')
	if (isBitcoinOnlyVariant(device.firmwareVariant) || watchOnlyViewBtcOnly) throw new Error('Safe requires multi-chain firmware')
	return device
}

function localSafeSession() {
	const device = safeDevice()
	const owner = engine.sessionSeedForDisplay
	const scope = getWalletDbScope()
	if (!scope || !owner || !/^0x[0-9a-f]{40}$/i.test(owner)) return null
	return { key: safeSessionKey(), scope: `safe_multisig_v1:${scope.walletId}`, owner,
		sessionOnly: engine.isPassphraseWallet, nestedClearSign: !!device.capabilities?.includes(28) }
}

const safeMultisig = new SafeMultisigService({
	registeredAccounts: () => registeredVaults().filter(v => v.type === 'safe').map(safeAccountFromVault),
	discover: owner => { requireOnline('Discover Base Safes'); return safeTransactionService.ownedSafes(8453, owner) },
	queue: safeTransactionService,
	currentKey: safeSessionKey,
	session: async () => {
		const device = safeDevice()
		if (engine.deviceOperationBusy || (engine.wallet as any)?.transport?.userActionRequired) {
			throw new Error('Finish the request on your KeepKey or emulator, then retry Safe verification.')
		}
		const epoch = activitySessionEpoch
		const wallet = engine.wallet
		const hidden = engine.isPassphraseWallet
		const { truth } = await ensureManagersForSeed('safeMultisig')
		if (epoch !== activitySessionEpoch || wallet !== engine.wallet || device.deviceId !== engine.getDeviceState().deviceId || hidden !== engine.isPassphraseWallet) throw new Error('Wallet changed. Reopen Multisig.')
		const session = localSafeSession()
		if (!truth || !session || truth.toLowerCase() !== session.owner.toLowerCase()) throw new Error('Wallet identity is unavailable. Reconnect and retry.')
		return session
	},
	read: getSetting,
	write: setSetting,
	assertDestination: verifyKnownVaultDestination,
	changed: (session, accounts) => {
		const vaults = accounts.map(a => safeVaultIdentity(a, session.sessionOnly))
		if (session.sessionOnly) sessionVaults = { key: session.key, vaults: [...(sessionVaults?.key === session.key ? sessionVaults.vaults.filter(v => v.type !== 'safe') : []), ...vaults] }
		else {
			const scope = getWalletDbScope()
			if (scope && vaultBook().sync(scope, 'safe', vaults)) invalidateAddressBookCertification()
		}
		notifyVaultsChanged()
	},
	rpc: readConfiguredSafeRpc,
})

const vaultImporter = new VaultImportService({
	context: () => ({ key: safeSessionKey(), hidden: engine.isPassphraseWallet }),
	inspect: async params => {
		const rpcRead = async (method: string, values: any[]) => {
			requireOnline('Verify vault')
			if (!['eth_chainId', 'eth_blockNumber', 'eth_getCode', 'eth_call', 'eth_getBalance'].includes(method)) throw new Error('Vault verification only permits read-only RPC methods')
			const response = await fetch(params.rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: values }), signal: AbortSignal.timeout(20_000) })
			if (!response.ok) throw new Error(`Verification RPC returned HTTP ${response.status}`)
			const body: any = await response.json()
			if (body.error || !Object.prototype.hasOwnProperty.call(body, 'result')) throw new Error(body.error?.message || 'Invalid verification RPC response')
			return body.result
		}
		return inspectBaseSafe(rpcRead, params.address, params.name)
	},
	save: (vault, context) => {
		if (context.hidden) sessionVaults = { key: context.key, vaults: [...(sessionVaults?.key === context.key ? sessionVaults.vaults.filter(v => v.id !== vault.id) : []), vault] }
		else if (vaultBook().sync({ walletId: `vault-directory:${vault.id}`, deviceId: '' }, 'safe', [vault])) invalidateAddressBookCertification()
		notifyVaultsChanged()
	},
})

const nativeSolanaSends = new NativeSolanaSends()
const nativeSolanaEndpoint = () => getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com'

/** The RPC buildTx body, shared with REST POST /api/v2/tx/build so the two
 *  can never drift: every pre-build check (online, known-vault destination,
 *  THOR bank-token firmware gate, seed staleness) and the sender derivation. */
async function buildTxForCurrentWallet(params: BuildTxParams, nativeSend?: (owner: string, tx: any, sentAmount?: string) => any): Promise<BuildTxResult> {
	console.debug(`[buildTx] isMax=${params.isMax} chainId=${params.chainId}`)
	if (!engine.wallet) throw new Error('No device connected')
	requireOnline('build transaction')
	const coin = getAllChains().find(c => c.id === params.chainId)
	if (!coin) throw new Error(`Unknown chain: ${params.chainId}`)
	const chain = chainAtPath(coin, params.fromPath)
	await verifyKnownVaultDestination(chain.networkId, params.to, params.caip || chain.caip)

	// Firmware gate (fund safety): a THORChain/Maya bank-token send is a
	// MsgSend whose `denom` field is only honored from 7.15.0. On older
	// firmware the field is ignored and the tx signs as RUNE — refuse to
	// build it rather than sign the wrong asset. Covers TCY/RUJI sends and
	// swaps (both pass the bank-token caip). Native RUNE/ATOM are unaffected.
	if (params.caip && isThorchainBankToken(params.caip)) {
		const fw = engine.getDeviceState().firmwareVersion
		if (!thorchainBankTokenFirmwareOK(params.caip, fw)) {
			throw new Error(`This asset requires KeepKey firmware ${THORCHAIN_BANK_TOKEN_MIN_FW}+ (device has ${fw || 'unknown'}). Update your firmware to send or swap TCY / RUJI.`)
		}
	}

	const bitcoinSelfHost = chain.id === 'bitcoin' && getBtcBackend().kind !== 'pioneer'
	const pioneer = bitcoinSelfHost ? {} : await getPioneer()

	// Seed-staleness boundary on the SIGNING path. params (xpubOverride,
	// evmAddressIndex, amount, recipient) were prepared against the UI's
	// wallet view; if the device seed has since changed, those inputs
	// belong to a different wallet. Abort rather than build a tx from
	// stale context — the purge clears the managers + notifies the
	// frontend, which refreshes so the user can re-initiate cleanly.
	if ((await ensureManagersForSeed('buildTx')).purged) {
		throw new Error('Wallet changed since this transaction was prepared. Balances were refreshed — please review and try again.')
	}

	// For chains that need fromAddress or xpub, derive them
	const wallet = engine.wallet as any
	let fromAddress: string | undefined
	let xpub: string | undefined
	let allXpubs: Array<{ xpub: string; scriptType: string; accountPath: number[] }> | undefined

	if (chain.chainFamily === 'evm') {
		// EVM multi-address: use evmAddressIndex or selected index
		const idx = params.evmAddressIndex ?? evmAddresses.getSelectedAddress()?.addressIndex ?? 0
		const addrPath = evmAddressPath(idx)
		// Try cached address first (avoids device call)
		const cached = evmAddresses.toAddressSet().addresses.find(a => a.addressIndex === idx)
		if (cached) {
			fromAddress = cached.address
		} else {
			const addrResult = await wallet.ethGetAddress({ addressNList: addrPath, showDisplay: false, coin: 'Ethereum' })
			fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
		}
	} else if (chain.chainFamily !== 'utxo') {
		const addrParams: any = {
			addressNList: chain.defaultPath,
			showDisplay: false,
			coin: chain.coin,
		}
		if (chain.scriptType) addrParams.scriptType = chain.scriptType
		if (chain.chainFamily === 'ton') addrParams.bounceable = false
		const walletMethod = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
		console.debug(`[buildTx] Deriving ${chain.coin} address`)
		const addrResult = await wallet[walletMethod](addrParams)
		fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address || addrResult?.publicKey
		console.debug(`[buildTx] Derived ${chain.coin} address OK`)
	} else if (chain.id === 'bitcoin' && !params.accountPath) {
		// BTC multi-account: resolve xpub, scriptType, and accountPath from the
		// override string itself (not from getSelectedXpub(), which can drift
		// between render and RPC handling). Finding 5 fix.
		const resolvedXpub = params.xpubOverride || btcAccounts.getSelectedXpub()?.xpub
		console.log(`[buildTx] BTC xpub: override=${params.xpubOverride?.slice(0,12)} selected=${btcAccounts.getSelectedXpub()?.xpub?.slice(0,12)} resolved=${resolvedXpub?.slice(0,12)} scriptType=${btcAccounts.getSelectedXpub()?.scriptType}`)
		xpub = resolvedXpub
		// Look up the BtcXpub entry that owns this xpub string for scriptType + path
		let matchedXpubEntry: { scriptType: string; path: number[] } | undefined
		if (resolvedXpub) {
			for (const account of btcAccounts.toAccountSet().accounts) {
				for (const xp of account.xpubs) {
					if (xp.xpub === resolvedXpub) {
						matchedXpubEntry = { scriptType: xp.scriptType, path: xp.path }
						break
					}
				}
				if (matchedXpubEntry) break
			}
		}
		if (matchedXpubEntry) {
			if (!params.scriptTypeOverride) params = { ...params, scriptTypeOverride: matchedXpubEntry.scriptType }
			params = { ...params, accountPath: matchedXpubEntry.path }
		}
		if (!xpub) {
			// Fallback: derive from default path
			const xpubResult = await wallet.getPublicKeys([{
				addressNList: chain.defaultPath.slice(0, 3),
				coin: chain.coin, scriptType: chain.scriptType, curve: 'secp256k1',
			}])
			xpub = xpubResult?.[0]?.xpub
		}
	} else if (params.accountPath) {
		// One named UTXO account (extension tx/build): derive exactly that
		// xpub on the device and spend only it. Inputs and change stay on
		// accountPath + scriptTypeOverride; no aggregation across accounts.
		const xpubResult = await wallet.getPublicKeys([{
			addressNList: params.accountPath, coin: chain.coin,
			scriptType: params.scriptTypeOverride || chain.scriptType || 'p2pkh', curve: 'secp256k1',
		}])
		xpub = xpubResult?.[0]?.xpub
		if (!xpub) throw new Error(`Could not read the ${chain.symbol} account from the device`)
	} else {
		// Non-BTC UTXO: derive all applicable script-type xpubs so buildUtxoTx
		// can aggregate UTXOs from any address type (mirrors BTC multi-xpub logic).
		// Shared helper — includes the chain's own receive convention (LTC hands
		// out p2wpkh on the 44' branch), which the standard trio misses.
		const scriptTypes = utxoAccountScriptPaths(chain, 0)

		const pubKeyPaths = scriptTypes.map(st => ({
			addressNList: st.path,
			coin: chain.coin,
			scriptType: st.scriptType,
			curve: 'secp256k1',
		}))
		const pubKeyResults = await wallet.getPublicKeys(pubKeyPaths)

		const derivedXpubs: Array<{ xpub: string; scriptType: string; accountPath: number[] }> = []
		for (let i = 0; i < scriptTypes.length; i++) {
			const xp = pubKeyResults?.[i]?.xpub
			if (xp) {
				derivedXpubs.push({
					xpub: xp,
					scriptType: scriptTypes[i].scriptType,
					accountPath: pubKeyPaths[i].addressNList,
				})
			}
		}
		// Aggregate device-cached account-1+ xpubs (persisted by the audit
		// "track" action, addUtxoAccount) so those tracked funds are actually
		// SPENDABLE, not just displayed. Each row carries its own account-level
		// path (parsed from the path column) so per-input signing derives the
		// correct key for account > 0. Device-scoped, never written for
		// passphrase wallets; dedup by xpub against the account-0 set above.
		const utxoDevId = engine.getDeviceState().deviceId
		if (utxoDevId && !engine.isPassphraseWallet) {
			const seen = new Set(derivedXpubs.map(x => x.xpub))
			for (const pk of getCachedPubkeys(utxoDevId)) {
				if (pk.chainId !== chain.id || !pk.xpub || seen.has(pk.xpub)) continue
				const acctPath = parseBip32Path(pk.path)
				if (!acctPath || acctPath.length !== 3) continue
				derivedXpubs.push({ xpub: pk.xpub, scriptType: pk.scriptType || chain.scriptType || 'p2pkh', accountPath: acctPath })
				seen.add(pk.xpub)
			}
		}
		if (derivedXpubs.length > 0) {
			xpub = derivedXpubs[0].xpub
			// Use multi-xpub aggregation for 2+ xpubs OR whenever any xpub is
			// account > 0. The single-xpub path ignores per-xpub accountPath, so a
			// lone account-N xpub (e.g. account-0 derivation returned nothing but a
			// tracked account-1 row exists) would otherwise sign with blockbook's
			// account-0 path — a wrong key. Aggregation tags each input with its
			// source account path, so account-N always signs with the account-N key.
			if (derivedXpubs.length > 1 || derivedXpubs.some(x => x.accountPath[2] !== 0x80000000)) {
				allXpubs = derivedXpubs
			}
		}
	}

	if (chain.chainFamily === 'solana') await solanaSubmissions.beforeBuild(solanaSendScope(fromAddress))
	const rpcUrl = chain.id.startsWith('evm-custom-') ? getEvmRpcSource(chain) : undefined
	const evmIdx = chain.chainFamily === 'evm' ? (params.evmAddressIndex ?? evmAddresses.getSelectedAddress()?.addressIndex ?? 0) : undefined

	// TON: derive Ed25519 public key for wallet deployment (StateInit)
	let publicKeyHex: string | undefined
	if (chain.chainFamily === 'ton') {
		try {
			// Bypass hdwallet's getPublicKeys() — it forces a BTC scriptType which
			// firmware rejects for ed25519. Call transport.call() directly instead.
			const Messages = await import('@keepkey/device-protocol/lib/messages_pb')
			const gpk = new Messages.GetPublicKey()
			gpk.setAddressNList(chain.defaultPath)
			gpk.setEcdsaCurveName('ed25519')
			gpk.setShowDisplay(false)
			const resp = await wallet.transport.call(
				Messages.MessageType.MESSAGETYPE_GETPUBLICKEY,
				gpk,
				{ msgTimeout: 10000 }
			)
			const pubKeyProto = resp.proto as any
			// Try node.publicKey first (raw bytes), fall back to xpub decode
			const node = pubKeyProto.getNode?.()
			const rawKey = node?.getPublicKey_asU8?.()
			if (rawKey && (rawKey.length === 32 || rawKey.length === 33)) {
				// ed25519 node key is 33 bytes: 0x00 prefix + 32-byte key
				const keyBytes = rawKey.length === 33 && rawKey[0] === 0x00 ? rawKey.subarray(1) : rawKey.length === 32 ? rawKey : null
				if (!keyBytes || keyBytes.length !== 32) throw new Error(`Unexpected ed25519 key length: ${rawKey.length}`)
				publicKeyHex = Buffer.from(keyBytes).toString('hex')
			} else {
				// Fallback: decode xpub to extract raw key
				const xpubStr = pubKeyProto.getXpub?.()
				if (xpubStr) {
					const bs58check = require('bs58check')
					const decoded: Buffer = bs58check.decode(xpubStr)
					if (decoded.length >= 78 && decoded[45] === 0x00) {
						publicKeyHex = Buffer.from(decoded.subarray(46, 78)).toString('hex')
					}
				}
			}
			if (publicKeyHex) {
				console.debug(`[buildTx] TON ed25519 pubkey derived`)
				// Compute the correct v4r2 wallet address from the public key.
				// The firmware may derive a wrong address (sha256(pubkey) instead of
				// sha256(stateInit)), so always use our vault-computed address.
				const { tonV4R2Address } = await import('./txbuilder/ton')
				fromAddress = tonV4R2Address(publicKeyHex)
				console.debug(`[buildTx] TON v4r2 address derived`)
			} else {
				console.warn(`[buildTx] TON: GetPublicKey returned no usable key`)
			}
		} catch (e: any) {
			console.warn(`[buildTx] TON public key derivation failed:`, e.message)
		}
	}

	const result = await buildTx(pioneer, chain, {
		...params,
		fromAddress,
		xpub,
		allXpubs: allXpubs?.length ? allXpubs : undefined,
		rpcUrl,
		evmAddressIndex: evmIdx,
		publicKeyHex,
		pioneerBaseUrl: getPioneerApiBase(),
	})

	const unsignedTx = nativeSend && chain.id === 'solana' && fromAddress
		? nativeSend(fromAddress, result.unsignedTx, result.sentAmount) : result.unsignedTx
	return { unsignedTx, fee: result.fee, ...(result.sentAmount !== undefined ? { sentAmount: result.sentAmount } : {}) }
}

// ── NFTs (KEEPKEY-215) ──────────────────────────────────────────────────
// PRIVACY: NFTs are kept in the DB, so a passphrase (hidden) wallet gets none: like the balance cache.
let nftTablesReady = false
function nftDb() {
	const db = getDb()
	if (db && !nftTablesReady) { initNftTables(db); nftTablesReady = true }
	return db
}
/** The chain's network and the address its balance was read for (the NFT owner). */
function nftContext(chainId?: string) {
	const chain = chainId ? getAllChains().find(c => c.id === chainId) : undefined
	const deviceId = engine.getDeviceState().deviceId
	const db = nftDb()
	if (!chain?.networkId || !deviceId || !db) return null
	if (!(chain.chainFamily === 'evm' || chain.id === 'solana') || engine.isPassphraseWallet) return null
	const owner = getCachedBalances(deviceId)?.balances.find(b => b.chainId === chain.id)?.address
	if (!owner) return null
	return { db, deviceId, networkId: chain.networkId, owner }
}
function nftView(chainId?: string): { items: NftCard[]; scannedAt: number | null; owner: string | null } {
	const ctx = nftContext(chainId)
	if (!ctx) return { items: [], scannedAt: null, owner: null }
	const stored = readNfts(ctx.db, ctx.deviceId, ctx.networkId, ctx.owner)
	const names = getAllTokenNames()
	return { items: stored.items.map(card => ({ ...card, name: names.get(nftKey(card.networkId, card.id)) ?? card.name })), scannedAt: stored.scannedAt, owner: ctx.owner }
}

/** A KeepKey or vault tile is named after the saved device label or vault name. */
function dashboardNameOf(tile: { config: { kind: string; deviceId?: string; vaultId?: string } }): string | undefined {
	if (tile.config.kind === 'keepkey' && !engine.isPassphraseWallet) return savedDeviceLabel(tile.config.deviceId!)
	if (tile.config.kind === 'vault') return vaultAddressEntries().find(e => e.vault?.id === tile.config.vaultId)?.vault?.name
	return undefined
}

/** refreshWatchOnlyBalances, kept so a refresh pressed on a locked KeepKey can run from the saved inventory. */
let savedBalanceRefresh: ((params?: { deviceId?: string; refreshReason?: ProviderRefreshReason } | void) => Promise<ChainBalance[] | null>) | undefined

/** A pressed refresh on a locked KeepKey: the saved accounts (cached_pubkeys, balances) go to the gateway, no device, no PIN.
 *  null (-> the PIN dialog as before) for passphrase/hidden wallets (nothing is saved on purpose), a seed never verified on this
 *  device, or no saved accounts. The read is stamped by the next unlock, which re-verifies the seed and finds new accounts. */
async function lockedSavedRefresh(method: string, params: any): Promise<ChainBalance[] | ChainBalance | null> {
	const deviceId = engine.getDeviceState().deviceId
	if (!deviceId || engine.isPassphraseWallet || !getSetting(`seed_eth_${deviceId}`) || !savedBalanceRefresh) return null
	if (getCachedPubkeys(deviceId).length === 0 && !getCachedBalances(deviceId)?.balances.length) return null
	// ponytail: a single-chain press refreshes every saved chain and returns that row; per-chain filter if it proves slow.
	const rows = offlineMode
		? (getCachedBalances(deviceId)?.balances ?? []).map(b => ({ ...b, syncState: 'stale' as const }))
		: await savedBalanceRefresh({ deviceId, refreshReason: 'manual' })
	if (!rows?.length) return null
	if (method === 'getBalance') return rows.find(r => r.chainId === params?.chainId) ?? null
	return rows
}

const rpc = BrowserView.defineRPC<VaultRPCSchema>({
	maxRequestTime: 1_800_000, // 30 minutes — generous for device-interactive ops, but not infinite
	handlers: {
		// NOTE: device Failures are plain objects, not Errors. Our Electrobun fork
		// answers non-Error throws with their text (keepkey/electrobun 9d2751eb),
		// so handlers here may throw device failures without hanging the renderer.
		requests: gateMultisigRpc(() => multisigFeature.enabled, enforceBitcoinOnlyRpcBoundary(
			// Runs ahead of every UI request, so it is also where the UI's first
			// contact is recorded (see ui-watchdog.ts).
			// A Bitcoin-only watch-only wallet on screen is held to the same boundary as a Bitcoin-only device.
			() => { uiWatchdog.seen(); return isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) || watchOnlyViewBtcOnly },
			gateDeviceRpc({
			// ── Device lifecycle ──────────────────────────────────────
			getDeviceState: async () => engine.getDeviceState(),
			getZcashNu7Support: async () => getZcashNu7Support(),
			retryConnect: async () => { await engine.retryConnect() },
			requestDeviceUnlock: async () => { await engine.requestDeviceUnlock() },
			startBootloaderUpdate: async () => { requireOnline('bootloader update'); await engine.startBootloaderUpdate() },
			startFirmwareUpdate: async (params: { variant?: 'multi' | 'bitcoin-only'; acknowledgeWipe?: WipeReason; requireOfficialSignatures?: boolean }) => { requireOnline('firmware update'); await engine.startFirmwareUpdate({ variant: params?.variant, acknowledgeWipe: params?.acknowledgeWipe, requireOfficialSignatures: params?.requireOfficialSignatures }) },
			flashFirmware: async () => { await engine.flashFirmware() },
			analyzeFirmware: async (params) => {
				if (params.data.length > 10_000_000) throw new Error('Firmware data too large (max ~7.5MB)')
				const buf = Buffer.from(params.data, 'base64')
				if (buf.length > 7_500_000) throw new Error('Decoded firmware exceeds 7.5MB limit')
				return engine.analyzeFirmware(buf)
			},
			flashCustomFirmware: async (params) => {
				if (params.data.length > 10_000_000) throw new Error('Firmware data too large (max ~7.5MB)')
				const buf = Buffer.from(params.data, 'base64')
				if (buf.length > 7_500_000) throw new Error('Decoded firmware exceeds 7.5MB limit')
				await engine.flashCustomFirmware(buf)
			},
			resetDevice: async (params) => { await engine.resetDevice(params) },
			recoverDevice: async (params) => { await engine.recoverDevice(params) },
			loadDevice: async (params) => {
				if (engine.isEmulator) {
					const { saveMnemonic, deleteMnemonic } = await import('./emulator-keychain')
					const { getActiveFlashName, deleteFlash, stopEmulator } = await import('./emulator')
					const { deleteEmulatorWalletMeta, deleteDeviceSnapshot } = await import('./db')
					const flashName = getActiveFlashName()

					// Save mnemonic FIRST — connectEmulator's auto-reload (stale
					// storage key recovery) will pick up the NEW seed instead of
					// the previously saved one.
					if (params.mnemonic) {
						console.log('[Vault] Saving new mnemonic before load (flash=%s)', flashName)
						saveMnemonic(flashName, params.mnemonic)
					}

					try {
						// Firmware rejects loadDevice on an already-initialized device.
						// Wipe first so the new mnemonic actually takes effect.
						if (engine.getCachedFeaturesSnapshot()?.initialized) {
							console.log('[Vault] Emulator already initialized — wiping before loadDevice')
							await emuConfirmOp(() => engine.wallet!.wipe())
							const { flushRingBuffers } = await import('./emulator')
							flushRingBuffers()
							// connectEmulator may auto-reload our just-saved mnemonic
							// via the stale-storage-key recovery path.
							await engine.connectEmulator()
						}

						// If auto-reload already initialized the device with the new
						// seed, skip the manual loadDevice — firmware would reject it.
						if (!engine.getCachedFeaturesSnapshot()?.initialized) {
							await emuConfirmOp(() => engine.loadDevice({ ...params, skipRefresh: true }))
						} else {
							console.log('[Vault] Device already initialized after reconnect — skipping manual loadDevice')
						}

						// Drain stale ButtonAck + reconnect for clean transport
						const { flushRingBuffers: flush } = await import('./emulator')
						flush()
						await engine.connectEmulator()

						// Verify the firmware actually holds the mnemonic we loaded.
						// MUST be fatal — same contract as create/import. Wrap in a
						// 3s race so a stuck DebugLink doesn't block the RPC, but
						// treat the timeout as a verification failure so the wizard
						// doesn't silently advance with an unverified wallet.
						if (params.mnemonic) {
							const expected = params.mnemonic
							const verifyResult = await raceVerifyMnemonic(expected)
							if (!verifyResult.ok) {
								throw new Error(`Seed verification failed — ${verifyResult.reason}`)
							}
							console.log('[Vault] SEED VERIFY OK — firmware mnemonic matches loaded seed')
						}
						return
					} catch (err) {
						// Rollback the saved mnemonic + persisted metadata so
						// connectEmulator's auto-reload can't silently resurrect a
						// wallet the wizard reported as failed.
						console.error('[Vault] loadDevice failed, rolling back:', (err as Error).message)
						const deviceId = engine.getCachedFeaturesSnapshot()?.deviceId
						try {
							const { closeEmulatorWindow } = await import('./emulator-window')
							closeEmulatorWindow()
						} catch {}
						try { engine.disconnectEmulator() } catch {}
						try { stopEmulator() } catch {}
						try { deleteMnemonic(flashName) } catch {}
						try { deleteFlash(flashName) } catch {}
						try { deleteEmulatorWalletMeta(flashName) } catch {}
						if (deviceId) { try { deleteDeviceSnapshot(deviceId) } catch {} }
						throw err
					}
				}
				await engine.loadDevice(params)
			},
			verifySeed: async (params) => { return await engine.verifySeed(params) },
			verifySeedChallenge: async () => {
				if (!engine.isEmulator) throw new Error('Challenge-based verify is emulator-only')
				const { loadMnemonic } = await import('./emulator-keychain')
				const { getActiveFlashName } = await import('./emulator')
				const mnemonic = loadMnemonic(getActiveFlashName())
				if (!mnemonic) throw new Error('No saved mnemonic found for this emulator')
				const words = mnemonic.trim().split(/\s+/)
				const wordCount = words.length
				// Pick 3 random unique positions (1-indexed)
				const all = Array.from({ length: wordCount }, (_, i) => i + 1)
				for (let i = all.length - 1; i > 0; i--) {
					const j = Math.floor(Math.random() * (i + 1));
					[all[i], all[j]] = [all[j], all[i]]
				}
				const positions = all.slice(0, 3).sort((a, b) => a - b)
				return { positions, wordCount }
			},
			verifySeedSubmit: async (params) => {
				if (!engine.isEmulator) throw new Error('Challenge-based verify is emulator-only')
				const { loadMnemonic } = await import('./emulator-keychain')
				const { getActiveFlashName } = await import('./emulator')
				const mnemonic = loadMnemonic(getActiveFlashName())
				if (!mnemonic) return { success: false, message: 'No saved mnemonic — cannot verify' }
				const words = mnemonic.trim().split(/\s+/)
				for (const { position, word } of params.answers) {
					if (position < 1 || position > words.length) {
						return { success: false, message: `Invalid word position: ${position}` }
					}
					if (word.trim().toLowerCase() !== words[position - 1].toLowerCase()) {
						return { success: false, message: `Word #${position} is incorrect` }
					}
				}
				return { success: true, message: 'Seed verified successfully' }
			},
			applySettings: async (params) => {
				if (engine.isEmulator) {
					await emuConfirmOp(() => engine.applySettings({ ...params, skipRefresh: true }))
					const { flushRingBuffers } = await import('./emulator')
					flushRingBuffers()
					await engine.connectEmulator()
					return
				}
				await engine.applySettings(params)
			},
			logOnboarding: async (params) => { console.log(`[Onboarding] ${String(params.event).slice(0, 200)}`) },
			changePin: async () => { await engine.changePin() },
			removePin: async () => { await engine.removePin() },
			sendPin: async (params) => { await engine.sendPin(params.pin) },
			sendPassphrase: async (params) => { await engine.sendPassphrase(params.passphrase) },
			sendCharacter: async (params) => { await engine.sendCharacter(params.character) },
			sendCharacterDelete: async () => { await engine.sendCharacterDelete() },
			sendCharacterDone: async () => { await engine.sendCharacterDone() },

			// ── BIP-85 Derived Seeds ──────────────────────────────────
			// Seed is displayed on device screen only — never sent over USB.
			getBip85Mnemonic: async (params) => {
				const epoch = activitySessionEpoch
				const wallet = engine.wallet
				const hidden = engine.isPassphraseWallet
				const current = () => epoch === activitySessionEpoch && wallet === engine.wallet && hidden === engine.isPassphraseWallet
				const result = await engine.getBip85Mnemonic(params)
				if (!current()) throw new Error('Wallet changed during BIP-85 display')

				// Save metadata when label is provided.
				// PRIVACY: Don't persist BIP-85 derivation metadata for passphrase wallets —
				// it links the device fingerprint to derivation operations under the hidden wallet.
				if (params.label !== undefined && !engine.isPassphraseWallet) {
					try {
						const fp = await engine.getWalletFingerprint()
						if (!current()) return { ...result, saved: false }
						const meta: Bip85SeedMeta = {
							walletFingerprint: fp,
							wordCount: params.wordCount as 12 | 18 | 24,
							index: params.index,
							derivationPath: result.derivationPath,
							label: params.label || '',
							createdAt: Date.now(),
						}
						const saved = saveBip85Seed(meta)
						return { ...result, saved }
					} catch (e: any) {
						console.warn('[bip85] metadata save failed:', e?.message)
						return { ...result, saved: false }
					}
				}
				return result
			},
			getWalletFingerprint: async () => {
				const fingerprint = await engine.getWalletFingerprint()
				return { fingerprint }
			},
			// DB read — uses fingerprint to isolate per-wallet when device is available
			listBip85Seeds: async () => {
				// PRIVACY: Don't expose standard-wallet BIP-85 metadata during hidden sessions.
				if (engine.isPassphraseWallet) return []
				const epoch = activitySessionEpoch
				const wallet = engine.wallet
				const fp = await engine.getWalletFingerprint()
				if (epoch !== activitySessionEpoch || wallet !== engine.wallet || engine.isPassphraseWallet) return []
				return getBip85Seeds(fp)
			},
			// DB write — requires device for fingerprint (cannot save without wallet identity)
			saveBip85SeedMeta: async (params) => {
				// PRIVACY: Don't persist BIP-85 metadata for passphrase wallets.
				if (engine.isPassphraseWallet) {
					throw new Error('BIP-85 seed metadata cannot be saved for passphrase-protected wallets (privacy).')
				}
				const epoch = activitySessionEpoch
				const fp = await engine.getWalletFingerprint()
				if (epoch !== activitySessionEpoch || engine.isPassphraseWallet) throw new Error('Wallet changed. Reopen the seed vault.')
				const meta: Bip85SeedMeta = {
					walletFingerprint: fp,
					wordCount: params.wordCount as 12 | 18 | 24,
					index: params.index,
					derivationPath: `m/83696968'/39'/0'/${params.wordCount}'/${params.index}'`,
					label: params.label || '',
					createdAt: Date.now(),
				}
				const saved = saveBip85Seed(meta)
				if (!saved) throw new Error('Failed to persist seed metadata to database')
				return meta
			},
			// DB delete — requires device fingerprint to prevent cross-wallet deletion
			deleteBip85SeedMeta: async (params) => {
				const epoch = activitySessionEpoch
				if (engine.isPassphraseWallet) return
				const fp = await engine.getWalletFingerprint()
				if (epoch !== activitySessionEpoch || engine.isPassphraseWallet) throw new Error('Wallet changed. Reopen the seed vault.')
				deleteBip85Seed(params.wordCount, params.index, fp)
			},

			// ── Wallet operations (hdwallet pass-through) ─────────────
			getFeatures: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				return await engine.refreshFeaturesSnapshot()
			},
			rngAuditRun: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const bytes = Number(params?.bytes)
				if (!Number.isInteger(bytes) || bytes < MAX_CHUNK_BYTES || bytes > 8 * 1024 * 1024) {
					throw new Error(`rngAuditRun: bytes must be an integer in [${MAX_CHUNK_BYTES}, 8388608]`)
				}
				const wallet = engine.wallet as any
				return await collectAndAnalyzeWithGate(
					(size) => wallet.getEntropy(size),
					bytes,
					(collected, total) => {
						try { rpc.send['rng-audit-progress']({ collected, total }) } catch {}
					},
					engine.isEmulator ? (run) => emuConfirmOp(run) : undefined,
				)
			},
			clearsignGetStudioStatus: async () => ({
				advancedMode: getAdvancedModeEnabled() === true,
				firmwareVersion: engine.getDeviceState().firmwareVersion,
			}),
			clearsignAttestorGetPublicKey: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				requireClearsignAdvancedMode()
				const publicKey = await (engine.wallet as any).clearsignAttestorGetPublicKey() as Uint8Array
				return { publicKey: Buffer.from(publicKey).toString('hex'), fingerprint: clearsignFingerprint(publicKey) }
			},
			clearsignBuildSolanaSchema: async (params) => buildSolanaSchema(params),
			clearsignInspectSolanaSchema: async (params) => inspectSolanaSchema(params.payload),
			clearsignAttestorSign: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				requireClearsignAdvancedMode()
				let artifact: ClearSignSolanaSchemaArtifact | undefined
				let sentToDevice = false
				try {
					artifact = inspectSolanaSchema(params.payload)
					const payload = new Uint8Array(Buffer.from(artifact.payload, 'hex'))
					const attest = () => (engine.wallet as any).clearsignAttestorSign(payload)
					sentToDevice = true
					const result = engine.isEmulator
						? await emuSigningOp(attest, { operation: 'clearsignAttestorSign', opLabel: 'Attest ClearSign schema', chain: 'Solana' })
						: await attest()
					const publicKey = result.publicKey as Uint8Array
					const signature = Buffer.from(result.signature as Uint8Array).toString('hex')
					const publicKeyHex = Buffer.from(publicKey).toString('hex')
					const fingerprint = clearsignFingerprint(publicKey)
					const event = recordClearSignEvent({
						kind: 'schema-attestation',
						outcome: 'signed',
						source: 'studio',
						chain: 'Solana',
						format: artifact.format,
						label: `${artifact.draft.programName} · ${artifact.draft.instructionName}`,
						payload: artifact.payload,
						signature,
						publicKey: publicKeyHex,
						fingerprint,
						sentToDevice: true,
						request: { schema: artifact.draft, byteLength: artifact.byteLength, coverageBytes: artifact.coverageBytes },
					})
					return { payload: artifact.payload, signature, publicKey: publicKeyHex, fingerprint, eventId: event.id }
				} catch (cause: any) {
					const error = cause?.message || String(cause)
					const raw = String(params.payload || '').trim().replace(/^0x/i, '').replace(/\s+/g, '')
					recordClearSignEvent({
						kind: 'schema-attestation',
						outcome: 'blocked',
						source: 'studio',
						chain: 'Solana',
						format: artifact?.format || 'KKSOLSC1',
						label: artifact ? `${artifact.draft.programName} · ${artifact.draft.instructionName}` : 'Rejected schema payload',
						payload: artifact?.payload || raw.slice(0, 2048),
						sentToDevice,
						request: artifact ? { schema: artifact.draft, byteLength: artifact.byteLength, coverageBytes: artifact.coverageBytes } : undefined,
						error,
					})
					throw cause
				}
			},
			clearsignLoadSessionSigner: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				requireClearsignAdvancedMode()
				let alias = String(params.alias || '').trim()
				let publicKey: Uint8Array | undefined
				let sentToDevice = false
				try {
					if (!Number.isInteger(params.keyId) || params.keyId < 0 || params.keyId > 3) {
						throw new Error('Signer slot must be an integer from 0 to 3')
					}
					if (!alias || alias.length > 31 || !/^[A-Za-z0-9 _-]+$/.test(alias)) {
						throw new Error('Alias must be 1-31 letters, digits, spaces, hyphens, or underscores')
					}
					publicKey = parseClearsignHex(params.publicKey, 'Public key', 33)
					const load = () => (engine.wallet as any).loadClearsignSigner({
						keyId: params.keyId,
						pubkey: publicKey,
						alias,
					})
					sentToDevice = true
					if (engine.isEmulator) {
						await emuSigningOp(load, { operation: 'clearsignLoadSessionSigner', opLabel: `Trust ${alias} for this session` })
					} else {
						await load()
					}
					const fingerprint = clearsignFingerprint(publicKey)
					const event = recordClearSignEvent({
						kind: 'signer-load',
						outcome: 'loaded',
						source: 'studio',
						label: alias,
						publicKey: Buffer.from(publicKey).toString('hex'),
						fingerprint,
						keyId: params.keyId,
						sentToDevice: true,
					})
					return { ok: true as const, keyId: params.keyId, alias, fingerprint, eventId: event.id }
				} catch (cause: any) {
					const error = cause?.message || String(cause)
					recordClearSignEvent({
						kind: 'signer-load',
						outcome: 'blocked',
						source: 'studio',
						label: alias || 'Rejected signer',
						publicKey: publicKey ? Buffer.from(publicKey).toString('hex') : String(params.publicKey || '').slice(0, 256),
						fingerprint: publicKey ? clearsignFingerprint(publicKey) : undefined,
						keyId: Number.isInteger(params.keyId) ? params.keyId : undefined,
						sentToDevice,
						error,
					})
					throw cause
				}
			},
			clearsignListProviders: async () => {
				const db = getDb()
				return db ? listClearSignProviders(db) : []
			},
			clearsignAddProvider: async (params) => {
				if (getAdvancedModeEnabled() !== true) throw new Error('ClearSign providers need AdvancedMode on the connected device')
				const db = getDb()
				if (!db) throw new Error('KeepKey Desktop database is unavailable')
				addClearSignProvider(db, params)
				return listClearSignProviders(db)
			},
			clearsignRemoveProvider: async (params) => {
				const db = getDb()
				if (!db) throw new Error('KeepKey Desktop database is unavailable')
				removeClearSignProvider(db, params.id)
				return listClearSignProviders(db)
			},
			// The provider private key never touches disk: memory only, this Studio session.
			clearsignDeriveProviderKey: async (params) => providerKeySession.derive(params),
			clearsignClearProviderKey: async () => ({ cleared: providerKeySession.clear() }),
			clearsignBuildEvmSchema: async (params) => {
				providerKeySession.requireAdvancedMode()
				return buildStudioEvmSchema(params.draft, params.keyId)
			},
			clearsignSignEvmSchema: async (params) => {
				let label = 'Rejected EVM description'
				try {
					const signed = providerKeySession.signEvmSchema(params.draft, params.keyId)
					label = `${signed.draft.method} · chain ${signed.draft.chainId}`
					recordClearSignEvent({
						kind: 'schema-attestation', outcome: 'signed', source: 'studio', chain: 'Ethereum', format: 'evm-v2',
						label, payload: signed.signedPayload, publicKey: signed.publicKeyHex, fingerprint: signed.fingerprint,
						keyId: signed.keyId, sentToDevice: false, request: { schema: signed.draft, provider: signed.alias },
					})
					return signed
				} catch (cause: any) {
					recordClearSignEvent({
						kind: 'schema-attestation', outcome: 'blocked', source: 'studio', chain: 'Ethereum', format: 'evm-v2',
						label, sentToDevice: false, request: { schema: params.draft }, error: cause?.message || String(cause),
					})
					throw cause
				}
			},
			clearsignExportProviderBundle: async (params) => {
				providerKeySession.requireAdvancedMode()
				const bundle = buildProviderBundle(params)
				// Never overwrite an earlier export (another slot, or the same one twice).
				const filePath = uniqueFilePath(path.join(os.homedir(), 'Downloads', providerBundleFileName(bundle)), fs.existsSync)
				await Bun.write(filePath, JSON.stringify(bundle, null, 2))
				return { filePath, bundle }
			},
			clearsignImportProviderBundle: async (params) => {
				providerKeySession.requireAdvancedMode()
				return parseProviderBundle(params.json)
			},
			clearsignListEvents: async (params) => {
				requireClearsignAdvancedMode()
				if (engine.isPassphraseWallet) return []
				const currentDeviceId = params?.scope === 'all' ? undefined : engine.getDeviceState().deviceId
				return getClearSignEvents({
					limit: params?.limit,
					outcome: params?.outcome,
					deviceId: currentDeviceId,
				})
			},
			clearsignAlphaReview: async (params) => alphaReview(params, {
				profile: Utils.paths.userData, epoch: activitySessionEpoch, hidden: engine.isPassphraseWallet,
				historyAllowed: getAdvancedModeEnabled() === true && engine.getDeviceState().state === 'ready',
			}),
			clearsignGetCoverage: async () => {
				requireClearsignAdvancedMode()
				if (engine.isPassphraseWallet) return summarizeClearSignObservations([])
				return getClearSignCoverageSummary()
			},
			clearsignListAuditJobs: async (params) => {
				requireClearsignAdvancedMode()
				if (engine.isPassphraseWallet) return []
				return getClearSignAuditJobs(params?.limit)
			},
			clearsignGetCentralStatus: async () => {
				requireClearsignAdvancedMode()
				return getCentralClearSignStatus()
			},
			clearsignGetCentralAssetHistory: async (params) => {
				requireClearsignAdvancedMode()
				return getCentralAssetAuditHistory(params.caip)
			},
			clearsignBuildCentralAssetReview: async (params) => {
				requireClearsignAdvancedMode()
				return buildCentralAssetReview(params)
			},
			clearsignSignCentralReview: async (params) => {
				requireClearsignAdvancedMode()
				return signCentralReview(params)
			},
			clearsignGetConfiguredReviewerIdentity: async (params) => {
				requireClearsignAdvancedMode()
				return getConfiguredReviewerIdentity(params.role)
			},
			clearsignSubmitCentralAssetReview: async (params) => {
				requireClearsignAdvancedMode()
				return submitCentralAssetReview(params)
			},
			clearsignGetCentralContractAudit: async (params) => {
				requireClearsignAdvancedMode()
				return getCentralContractAudit(params.auditId)
			},
			clearsignBuildCentralContractReview: async (params) => {
				requireClearsignAdvancedMode()
				return buildCentralContractReview(params)
			},
			clearsignSubmitCentralContractReview: async (params) => {
				requireClearsignAdvancedMode()
				return submitCentralContractReview(params)
			},
			clearsignGetProtectionCaseStudies: async () => {
				requireClearsignAdvancedMode()
				return getClearSignProtectionCaseStudies({
					solanaEndpoint: getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com',
				})
			},
			requestClearSignReview: async (params) => requestClearSignReview(Number(params.chainId), params.to, params.data),
			applyPolicy: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				// applyPolicy raises an "ENABLE/DISABLE POLICY" confirm on the device
				// and blocks on a button press. On the emulator that needs the
				// interactive Accept/Reject affordance or it hangs until timeout.
				const apply = () => engine.wallet!.applyPolicy({ policyName: params.policyName, enabled: params.enabled })
				// The device drops session signers when AdvancedMode goes off; drop the Studio key with them.
				providerKeySession.onPolicy(params)
				const what = `${params.policyName} ${params.enabled ? 'on' : 'off'}`
				console.log(`[policy] ${what}: waiting for the device`)
				try {
					if (engine.isEmulator) {
						await emuSigningOp(apply, {
							operation: 'applyPolicy',
							opLabel: `${params.enabled ? 'Enable' : 'Disable'} ${params.policyName} policy`,
						})
					} else {
						await apply()
					}
				} catch (e: any) {
					console.warn(`[policy] ${what} failed:`, e?.message || e)
					throw e
				}
				console.log(`[policy] ${what}: done`)
				clearFeaturesCache()
				try {
					await engine.refreshFeaturesSnapshot()
				} catch (e: any) {
					engine.invalidateFeaturesSnapshot()
					console.warn('[policy] Applied policy but failed to refresh features:', e?.message || e)
				}
			},
			ping: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				return await engine.wallet.ping({ msg: params.msg || 'pong', passphrase: false })
			},
			authenticatorListAccounts: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				const list = async () => {
					const accounts: Array<{ slot: number; issuer: string; account: string }> = []
					for (let slot = 0; slot < AUTHENTICATOR_SLOT_COUNT; slot++) {
						try {
							// passphrase=true selects hdwallet's long interactive timeout. The
							// firmware authenticator handler performs its own PIN/passphrase gate.
							const result = await engine.wallet!.ping({
								msg: `\x17getAccount:${slot}`,
								passphrase: true,
							})
							const separator = result.msg.indexOf(':')
							if (separator <= 0) {
								console.warn(`[authenticator] slot ${slot} returned an unparseable account label`)
								continue
							}
							accounts.push({
								slot,
								issuer: result.msg.slice(0, separator),
								account: result.msg.slice(separator + 1),
							})
						} catch (cause) {
							const message = authenticatorErrorMessage(cause)
							if (/Account not found|Slot request out of range/i.test(message)) continue
							throw cause
						}
					}
					return accounts
				}
				return engine.isEmulator
					? await emuSigningOp(list, { operation: 'authenticatorListAccounts', opLabel: 'Unlock authenticator accounts' })
					: await list()
			},
			authenticatorAddAccount: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const issuer = normalizeAuthenticatorLabel(params.issuer, 'Issuer')
				const account = normalizeAuthenticatorLabel(params.account, 'Account')
				const secret = normalizeAuthenticatorSecret(params.secret)
				await settleAuthenticatorTransport(engine.wallet)
				const add = () => engine.wallet!.ping({
					msg: `\x15initializeAuth:${issuer}:${account}:${secret}`,
					passphrase: true,
				})
				if (engine.isEmulator) {
					await emuSigningOp(add, { operation: 'authenticatorAddAccount', opLabel: `Add ${issuer} authenticator account` })
				} else {
					await add()
				}
			},
			authenticatorGenerateOtp: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const issuer = normalizeAuthenticatorLabel(params.issuer, 'Issuer')
				const account = normalizeAuthenticatorLabel(params.account, 'Account')
				const interval = 30
				const seconds = Math.floor(Date.now() / 1000)
				const timeSlice = Math.floor(seconds / interval)
				const timeRemaining = interval - (seconds % interval)
				await settleAuthenticatorTransport(engine.wallet)
				const generate = () => engine.wallet!.ping({
					msg: `\x16generateOTPFrom:${issuer}:${account}:${timeSlice}:${timeRemaining}`,
					passphrase: true,
				})
				if (engine.isEmulator) {
					await emuSigningOp(generate, { operation: 'authenticatorGenerateOtp', opLabel: `Show ${issuer} verification code` })
				} else {
					await generate()
				}
			},
			authenticatorRemoveAccount: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const issuer = normalizeAuthenticatorLabel(params.issuer, 'Issuer')
				const account = normalizeAuthenticatorLabel(params.account, 'Account')
				await settleAuthenticatorTransport(engine.wallet)
				const remove = () => engine.wallet!.ping({
					msg: `\x18removeAccount:${issuer}:${account}`,
					passphrase: true,
				})
				if (engine.isEmulator) {
					await emuSigningOp(remove, { operation: 'authenticatorRemoveAccount', opLabel: `Remove ${issuer} authenticator account` })
				} else {
					await remove()
				}
			},
			authenticatorWipe: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				await settleAuthenticatorTransport(engine.wallet)
				const wipe = () => engine.wallet!.ping({ msg: '\x19wipeAuthdata:', passphrase: true })
				if (engine.isEmulator) {
					await emuSigningOp(wipe, { operation: 'authenticatorWipe', opLabel: 'Delete every device-resident authenticator account' })
				} else {
					await wipe()
				}
			},
			openExternal: async (params) => {
				// Validate up front — only open http(s) URLs, never local file://
				// or javascript: schemes. The WebView passes user-visible URLs
				// (explorer / docs links) so this is more defense-in-depth than
				// hardening against the user.
				const url = String(params?.url || "")
				if (!/^https?:\/\//i.test(url)) {
					throw new Error("openExternal: only http(s) URLs are allowed")
				}
				// `cmd /c start` re-parses its command line with cmd.exe's own quoting rules
				// (not Bun.spawn's Win32 argv-escaping), so URLs with `&` get split into
				// separate commands. rundll32 takes the URL as a normal argv element instead.
				const cmd = process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url]
					: process.platform === "darwin" ? ["open", url]
					: ["xdg-open", url]
				try {
					Bun.spawn(cmd, { stdio: ["ignore", "ignore", "ignore"] })
				} catch (e: any) {
					throw new Error(`Failed to open URL: ${e?.message || e}`)
				}
				return { ok: true as const }
			},
			cancelForegroundDeviceOperation: async (params) => ({ ok: engine.cancelDesktopDeviceOperation(params?.swapQuoteId) }),
			cancelDeviceSigning: async () => {
				// User backed out of an in-flight confirm/PIN/passphrase prompt.
				// Sends a Cancel message to the device, which dismisses the on-
				// screen prompt and releases the transport lock. The pending
				// signing promise inside hdwallet rejects with a "Cancelled"
				// error — the swap dialog catches it and resets to 'review'.
				if (!engine.wallet) return { ok: false }
				await engine.cancelDevicePrompt().catch(() => {})
				return { ok: true }
			},
			wipeDevice: async () => {
				const outcome = await engine.wipeDevice(engine.isEmulator ? emuConfirmOp : undefined)
				return outcome === 'deferred' ? { success: false, deferred: true } : { success: true }
			},
			cancelDeferredWipe: async () => { engine.cancelDeferredWipe() },
			getPublicKeys: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const scope = currentBalanceRefreshScope()
				const result = await engine.wallet.getPublicKeys(params.paths)
				if (scope && sameBalanceRefreshScope(scope, currentBalanceRefreshScope())) {
					publishWalletWatchPubkeys(params.paths.flatMap((path: any, index: number) => {
						if (path.addressNList?.length !== 3) return []
						const chain = getAllChains().find(chain => chain.coin === path.coin && chain.chainFamily === 'utxo')
						const xpub = result?.[index]?.xpub
						return chain && xpub ? [{ caip: chain.caip, chainId: chain.id, pubkey: xpub, path: pathToBip32(path.addressNList), scriptType: path.scriptType }] : []
					}), scope)
				}
				return result
			},

			// ── Address derivation ────────────────────────────────────
			btcGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				// btcGetAddress is shared by every UTXO chain (Litecoin, Dash, Dogecoin, …),
				// so resolve the cache key from params.coin instead of hardcoding bitcoin —
				// otherwise an altcoin address overwrites bitcoin's cache and never persists
				// under its own chain.
				const chainId = CHAINS.find(c => c.coin === params.coin)?.id || 'bitcoin'
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.btcGetAddress(params), { operation: 'btcGetAddress', chain: params.coin || 'Bitcoin' })
					: await engine.wallet.btcGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress(chainId, JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			ethGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.ethGetAddress(params), { operation: 'ethGetAddress', chain: 'Ethereum' })
					: await engine.wallet.ethGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('ethereum', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			cosmosGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.cosmosGetAddress(params), { operation: 'cosmosGetAddress', chain: 'Cosmos' })
					: await engine.wallet.cosmosGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('cosmos', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			thorchainGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.thorchainGetAddress(params), { operation: 'thorchainGetAddress', chain: 'THORChain' })
					: await engine.wallet.thorchainGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('thorchain', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			mayachainGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.mayachainGetAddress(params), { operation: 'mayachainGetAddress', chain: 'Maya' })
					: await engine.wallet.mayachainGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('mayachain', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			osmosisGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.osmosisGetAddress(params), { operation: 'osmosisGetAddress', chain: 'Osmosis' })
					: await engine.wallet.osmosisGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('osmosis', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			xrpGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.rippleGetAddress(params), { operation: 'xrpGetAddress', chain: 'XRP' })
					: await engine.wallet.rippleGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('ripple', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			solanaGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.solanaGetAddress(params), { operation: 'solanaGetAddress', chain: 'Solana' })
					: await engine.wallet.solanaGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('solana', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			tronGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.tronGetAddress(params), { operation: 'tronGetAddress', chain: 'Tron' })
					: await engine.wallet.tronGetAddress(params)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('tron', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},
			tonGetAddress: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				// Default to non-bounceable (UQ) — bounceable (EQ) bounces funds if wallet is uninitialized
				const bounceable = params.bounceable ?? false
				const addrParams = { ...params, bounceable }
				const result = (engine.isEmulator && params.showDisplay)
					? await emuSigningOp(() => engine.wallet!.tonGetAddress(addrParams), { operation: 'tonGetAddress', chain: 'TON' })
					: await engine.wallet.tonGetAddress(addrParams)
				const addr = typeof result === 'string' ? result : result?.address
				if (addr) cacheAddress('ton', JSON.stringify(params.addressNList || []), addr, watchScope)
				return result
			},

			// ── Transaction signing ───────────────────────────────────
			btcSignTx: async (params) => {
				if(hasMultisigSigningData(params))multisigFeature.assertEnabled()
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.isEmulator) {
					// The single UTXO handler serves BTC/LTC/DOGE/DASH/BCH/ZEC/DGB — use the
					// real coin (params.coin) for the chain + base-unit label, not hardcoded
					// Bitcoin/sats (which falsely asserts the wrong network/denomination).
					const coin = (params as any).coin || 'Bitcoin'
					const unit = coin === 'Bitcoin' ? ' sats' : '' // only BTC's base unit is "sats"
					// fee = sum(inputs) - sum(outputs), only if inputs carry their value
					// (they often don't in params — omit rather than show a wrong number).
					const outs: any[] = (params as any).outputs || []
					const ins: any[] = (params as any).inputs || []
					const sumOut = outs.reduce((s, o) => s + Number(o?.amount || 0), 0)
					const sumIn = ins.reduce((s, i) => s + Number(i?.amount ?? i?.value ?? 0), 0)
					const fee = sumIn > sumOut ? String(sumIn - sumOut) + unit : undefined
					const amt = outs[0]?.amount
					return observedRpcSign('btcSignTx', params, () => emuSigningOp(
						() => signUtxoTx(engine.wallet!, params, { firmwareVersion: engine.getDeviceState().firmwareVersion }),
						{ operation: 'btcSignTx', chain: coin, to: outs[0]?.address, value: amt != null ? String(amt) + unit : undefined, fee },
					))
				}
				return await observedRpcSign('btcSignTx', params, () => signUtxoTx(engine.wallet!, params, { firmwareVersion: engine.getDeviceState().firmwareVersion }))
			},
			btcMultisigCosigner: async (params) => {
				const { wallet, assertCurrent } = multisigSession()
				if (!["p2wsh", "p2sh-p2wsh", "p2sh"].includes(params?.scriptType))
					throw new Error("Choose a supported multisig script type")
				const key = await readMultisigCosigner(wallet as any, params.scriptType, params.accountIndex)
				assertCurrent()
				return key
			},
			btcMultisigPolicy: async (params) => {
				const { wallet, assertCurrent } = multisigSession(),
					policy = parseMultisigPolicy(params?.data)
				const signerIndex = await matchMultisigDevice(wallet as any, policy)
				assertCurrent()
				const own = policy.cosigners[signerIndex]
				const record: SavedMultisigPolicy = {
					name:
						String(params.name ?? "Multisig")
							.replace(/[\u0000-\u001f\u007f]/g, "")
							.trim()
							.slice(0, 40) || "Multisig",
					descriptor: policy.descriptor,
					fingerprint: own.fingerprint,
					xpub: own.xpub,
					verifiedAt: 0,
				}
				if (params.save) {
					await verifyMultisigPolicy(wallet as any, policy, signerIndex)
					assertCurrent()
					record.verifiedAt = Date.now()
					saveMultisigPolicies([
						...savedMultisigPolicies().filter((r) => parseMultisigPolicy(r.descriptor).id !== policy.id),
						record,
					])
					pendingPsbt = null
				}
				return multisigPreview(policy, record)
			},
			btcMultisigPolicies: async () => {
                multisigFeature.assertEnabled()
                return savedMultisigPolicies().map((r) => multisigPreview(parseMultisigPolicy(r.descriptor), r))
            },
			btcMultisigPolicyDelete: async ({ id }) => {
				multisigFeature.assertEnabled()
				if (pendingPsbt?.signing) throw new Error("Finish signing before removing a multisig policy")
				saveMultisigPolicies(savedMultisigPolicies().filter((r) => parseMultisigPolicy(r.descriptor).id !== id))
				pendingPsbt = null
			},
			btcPsbtAnalyze: async (params): Promise<BtcPsbtReview> => {
				if(pendingPsbt?.signing)throw new Error('Finish the current PSBT signing request first')
				pendingPsbt = null
				// base64 of at most 1 MB, checked before decoding (decode() re-checks the bytes).
				if (typeof params?.data !== 'string' || params.data.length > 1_398_104) throw new Error('PSBT is larger than 1 MB, refusing')
				const bytes = new Uint8Array(Buffer.from(params.data, 'base64'))
				const signed = alreadySigned(bytes)
				if (params.expectedVaultPolicyId && signed) throw new Error('Use an unsigned or co-signable PSBT for the selected vault policy')
				if (signed) return { kind: 'signed', txid: signed.txid, txHex: signed.txHex, fee: signed.fee === null ? null : signed.fee.toString() }
				const multisig=isMultisigPsbt(bytes)
				if (params.expectedVaultPolicyId && !multisig) throw new Error('This PSBT does not spend from the selected multisig vault')
				const assertFeature=multisig?multisigFeature.capture():()=>{}
				if (!engine.wallet || engine.getDeviceState().state !== 'ready') {
					throw new Error('This PSBT is not signed yet, and only a KeepKey can sign it. Connect and unlock your KeepKey and drop it again (offline mode works too), or sign it in Electrum with your KeepKey.')
				}
				const wallet = engine.wallet
				const deviceId = engine.getDeviceState().deviceId || ''
				const hidden = engine.isPassphraseWallet
				const epoch = activitySessionEpoch
				let analysis:PsbtAnalysis|MultisigAnalysis
				if(multisig){
					const candidates=savedMultisigPolicies().map(record=>({record,policy:parseMultisigPolicy(record.descriptor)})).filter(({policy})=>matchesMultisigPolicy(bytes,policy) && (!params.expectedVaultPolicyId || policy.id===params.expectedVaultPolicyId))
					if(params.expectedVaultPolicyId && !candidates.length)throw new Error('This PSBT does not match the selected vault policy')
					if(!candidates.length)return {kind:'policy-required',message:'Import and verify this multisig wallet policy on KeepKey before co-signing. Use the coordinator’s descriptor or public Electrum multisig wallet file.'}
					const fingerprint=await readMultisigFingerprint(wallet as any)
					const found=candidates.find(({record})=>record.fingerprint===fingerprint)
					if(!found)throw new Error('This KeepKey is not an enrolled cosigner. Check the device and passphrase.')
					const signerIndex=await matchMultisigDevice(wallet as any,found.policy,fingerprint)
					if(found.record.xpub!==found.policy.cosigners[signerIndex].xpub||!found.record.verifiedAt)throw new Error('Re-verify this multisig policy on KeepKey')
					analysis=analyzeMultisig(bytes,found.policy,signerIndex)
				}else{
					const {truth}=await ensureManagersForSeed('btcPsbtAnalyze')
					if(!btcAccounts.isInitialized)await btcAccounts.initialize(wallet as any)
					stampManagers(truth)
					const masterFingerprint=btcAccounts.masterFingerprint?new Uint8Array(Buffer.from(btcAccounts.masterFingerprint,'hex')):undefined
					const accounts=btcAccounts.getAllXpubMeta().map(x=>({scriptType:x.scriptType as BtcPsbtScriptType,path:x.path,xpub:toStandardXpub(x.xpub).xpub,masterFingerprint}))
					analysis=analyzePsbt(bytes,accounts)
				}
				assertFeature()
				if (engine.wallet !== wallet || engine.isPassphraseWallet !== hidden || activitySessionEpoch !== epoch) {
					throw new Error('The wallet changed while checking this PSBT. Drop it again.')
				}
				const stem = String(params.name || '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64) || 'transaction'
				const id = randomUUID()
				pendingPsbt = { id, stem, analysis, deviceId, hidden, epoch, wallet, signing: false }
				const a = analysis
				return {
					kind: 'review', id, version: a.version, locktime: a.locktime,
					...('multisig' in a?{multisig:{policyId:a.multisig.policy.id,threshold:a.multisig.policy.threshold,cosigners:a.multisig.policy.cosigners.length,fingerprint:a.multisig.fingerprint,signedCounts:a.inputs.map(x=>x.signatures)}}:{}),
					inputs: a.inputs.map(x => ({
						txid: x.txid, vout: x.vout, sequence: x.sequence, amount: x.amount.toString(), amountVerified: x.amountVerified,
						scriptType: x.scriptType, path: formatPath(x.addressNList), address: x.address,
					})),
					outputs: a.outputs.map(o => ({
						index: o.index, amount: o.amount.toString(), address: o.address, opReturn: o.opReturn,
						kind: o.kind, deviceWillShow: o.deviceWillShow, path: o.owner ? formatPath(o.owner.addressNList) : undefined,
					})),
					totalIn: a.totalIn.toString(), fee: a.fee.toString(), change: a.change.toString(), sent: a.sent.toString(),
					deviceTotal: a.deviceTotal.toString(), estVsize: a.estVsize, satPerVbyte: a.satPerVbyte, feePercent: a.feePercent,
					flags: a.flags,
				}
			},
			btcPsbtSign: async (params) => {
				const p = pendingPsbt
				if (!p || p.id !== params?.id) throw new Error('This PSBT review has expired. Drop the file again.')
				if (p.signing) throw new Error('Already signing this PSBT')
				if (!engine.wallet || engine.wallet !== p.wallet || engine.getDeviceState().state !== 'ready'
					|| (engine.getDeviceState().deviceId || '') !== p.deviceId || engine.isPassphraseWallet !== p.hidden || activitySessionEpoch !== p.epoch) {
					pendingPsbt = null
					throw new Error('The wallet changed since this PSBT was checked (device, passphrase or session). Drop the file again.')
				}
				const assertFeature='multisig' in p.analysis?multisigFeature.capture():()=>{}
				p.signing = true
				try {
					const req = 'multisig' in p.analysis ? multisigToSignTx(p.analysis) : toSignTx(p.analysis)
					const sign = () => observedRpcSign('btcPsbtSign', req, () => engine.wallet!.btcSignTx(req as any))
					let res: any
					try {
						res = engine.isEmulator
							? await emuSigningOp(sign, {
								operation: 'btcSignTx', chain: 'Bitcoin',
								to: p.analysis.outputs.find(o => o.deviceWillShow === 'address')?.address,
								value: `${p.analysis.sent} sats`, fee: `${p.analysis.fee} sats`,
							})
							: await sign()
					} catch (e) {
						const m = deviceErrorMessage(e)
						// hdwallet replaces every device Failure (cancel included) with this one string.
						throw new Error(m === 'Failed to sign BTC transaction' ? 'The KeepKey did not sign: cancelled on the device or rejected by the firmware.' : m)
					}
					// Field-by-field check against the PSBT plus signature verification, then BIP174 finalize.
					if(engine.wallet!==p.wallet||engine.isPassphraseWallet!==p.hidden||activitySessionEpoch!==p.epoch||engine.getDeviceState().state!=='ready')throw new Error('The wallet changed during signing. No PSBT was exported.')
					assertFeature()
					const fin = 'multisig' in p.analysis ? applyMultisigSignatures(p.analysis,res?.signatures??[]) : {...finalizeSigned(p.analysis,res?.serializedTx??''),complete:true}
					const filePath = uniqueFilePath(path.join(os.homedir(), 'Downloads', `${p.stem}-${'multisig' in p.analysis?'cosigned':'signed'}.psbt`), fs.existsSync)
					await Bun.write(filePath, fin.psbtBytes)
					if (pendingPsbt === p) pendingPsbt = null
					lastSignedPsbtPath = filePath
					return {filePath,txHex:fin.txHex,txid:fin.txid,psbtBase64:Buffer.from(fin.psbtBytes).toString('base64'),complete:fin.complete,...('signaturesAdded' in fin?{signaturesAdded:fin.signaturesAdded,threshold:fin.threshold,cosigners:fin.cosigners,signedCounts:fin.signedCounts}:{})}
				} finally {
					p.signing = false
				}
			},
			btcWatchOnlyExport: async (params) => {
				if (!engine.wallet || engine.getDeviceState().state !== 'ready') throw new Error('Connect and unlock your KeepKey to export')
				const scriptType = params?.scriptType
				if (scriptType !== 'p2wpkh' && scriptType !== 'p2sh-p2wpkh' && scriptType !== 'p2pkh' && scriptType !== 'p2tr') {
					throw new Error('Choose a supported Bitcoin account type')
				}
				const { truth } = await ensureManagersForSeed('btcWatchOnlyExport')
				if (!btcAccounts.isInitialized) await btcAccounts.initialize(engine.wallet as any)
				stampManagers(truth)
				const meta = btcAccounts.getAllXpubMeta().find(x => x.accountIndex === params.accountIndex && x.scriptType === scriptType)
				if (!meta) throw new Error(`Bitcoin account ${params.accountIndex} is not loaded`)
				const std = toStandardXpub(meta.xpub)
				if (std.scriptType !== (scriptType === 'p2tr' ? 'p2pkh' : scriptType)) throw new Error(`The ${scriptType} key has the wrong prefix`)
				const fingerprint = btcAccounts.masterFingerprint
				const account = fingerprint ? { scriptType, path: meta.path, xpub: std.xpub, masterFingerprint: new Uint8Array(Buffer.from(fingerprint, 'hex')) } : null
				const result = { key: toSlip132(std.xpub, scriptType), fingerprint, derivation: formatPath(meta.path), publicWallet: account ? writePublicWallet(account) : null }
				if (!params.save) return result
				if (!fingerprint) throw new Error('Master fingerprint unknown. Reconnect the KeepKey and try again.')
				if (params.format && params.format !== 'desktop' && params.format !== 'electrum') throw new Error('Unknown public wallet export format')
				const json = params.format === 'desktop' ? result.publicWallet! : writeElectrumWallet(account!, 'KeepKey')
				const filePath = uniqueFilePath(path.join(os.homedir(), 'Downloads', `keepkey-btc-${scriptType}-account${meta.accountIndex}${params.format === 'desktop' ? '-public' : ''}.json`), fs.existsSync)
				await Bun.write(filePath, json)
				return { ...result, filePath }
			},
			/** Watch-only "Create PSBT": no device; chain data through getBtcBackend() (the user's own node when active). */
			btcWatchOnlyAccounts: async (params): Promise<BtcWatchOnlyAccounts> => {
				const { snapshot, accounts } = getWatchOnlyBtcAccounts(params?.deviceId)
				return {
					fingerprintKnown: !!snapshot.masterFp,
					backend: getWatchOnlyBtcBackend(bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson)).kind,
					accounts: accounts.map(a => ({ scriptType: a.scriptType, accountIndex: a.path[2] - 0x80000000, path: formatPath(a.path), balance: a.balance })),
				}
			},
			/** Import an Electrum wallet file or a bare x/y/zpub as a Bitcoin-only watch-only wallet (no device).
			 *  Without save: a preview. save: requires the path confirmed when the import doesn't state it. */
			btcWatchOnlyImport: async (params): Promise<BtcWatchOnlyImport> => {
				// 10 MB: Electrum files carry address history. Base64 length checked before decoding.
				if ((params?.data?.length ?? 0) > 10_485_760 || (params?.fileBytes?.length ?? 0) > 13_981_016) throw new Error('File is larger than 10 MB, refusing')
				const text = typeof params?.data === 'string' ? params.data
					: typeof params?.fileBytes === 'string' ? Buffer.from(params.fileBytes, 'base64').toString('utf8') : ''
				const w = parseWatchOnlyImport(text, { fingerprint: params?.fingerprint, path: params?.path })
				// Never a device's name: an Electrum file's own label (often "KeepKey") is ignored.
				const name = String(params?.label ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40)
				const label = `Imported · ${name || `Bitcoin ${formatPath(w.path)}`}`
				const preview: BtcWatchOnlyImport = {
					id: w.id, label, source: w.source, scriptType: w.scriptType, key: w.key, path: formatPath(w.path),
					pathAssumed: w.pathAssumed, fingerprint: w.fingerprint, saved: false,
				}
				if (!params?.save) return preview
				if (w.pathAssumed && !params.path) throw new Error('Confirm the derivation path first')
				saveImportedWatchOnlyWallet({
					id: w.id, label, masterFp: w.fingerprint, path: formatPath(w.path), key: w.key, scriptType: w.scriptType,
					// KeepKeyBTC: the Bitcoin-only filter, node routing and RPC boundary apply as for a Bitcoin-only device.
					featuresJson: JSON.stringify({ firmwareVariant: 'KeepKeyBTC', watchOnlyImport: true, deviceVerified: false, source: w.source }),
				})
				return { ...preview, saved: true }
			},
			/** Does the connected KeepKey hold this saved wallet? (Imported keys: asks the device, marks verified.) */
			btcWatchOnlyDeviceMatch: async (params) => {
				if (!params?.deviceId) return { match: false }
				return { match: await watchOnlyDeviceMatch(params.deviceId) }
			},
			/** Next unused receive address, derived on the host from the saved xpub (index from getBtcBackend()). */
			btcWatchOnlyReceive: async (params): Promise<BtcWatchOnlyReceive> => {
				const { snapshot, account } = watchOnlyReceiveAccount(params?.deviceId)
				if (watchOnlyAddressMismatch.has(snapshot.deviceId)) throw new Error('The KeepKey showed a different address for this wallet. Do not use addresses Desktop derived for it.')
				const key = toSlip132(account.xpub, account.scriptType)
				const indices = await btcAddressIndicesFor(key, account.scriptType, getWatchOnlyBtcBackend(bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson)))
				const flags = watchOnlyImportFlags(snapshot.featuresJson)
				return {
					address: deriveBtcAddress(account, 0, indices.receiveIndex),
					path: [...account.path, 0, indices.receiveIndex],
					scriptType: account.scriptType,
					xpub: key,
					warning: indices.discoveryAvailable ? undefined : indices.warning,
					verified: !flags.imported || flags.verified,
				}
			},
			/** Show a watch-only receive address on the KeepKey, only if the connected device holds this wallet. */
			btcWatchOnlyShowAddress: async (params) => {
				const deviceId = String(params?.deviceId || '')
				const index = Number(params?.index)
				// deriveBtcAddress below already refuses this; checking first gives a clear error before the device is asked anything.
				assertAccountIndex(index, 'Address index')
				if (!(await watchOnlyDeviceMatch(deviceId))) throw new Error('The connected KeepKey does not hold this wallet')
				const { account } = watchOnlyReceiveAccount(deviceId)
				const address = deriveBtcAddress(account, 0, index)
				const res = await engine.wallet!.btcGetAddress({ addressNList: [...account.path, 0, index], coin: 'Bitcoin', scriptType: account.scriptType, showDisplay: true } as any)
				const shown = typeof res === 'string' ? res : (res as any)?.address
				if (shown !== address) {
					watchOnlyAddressMismatch.add(deviceId)
					throw new Error(watchOnlyAddressMismatchMessage(String(shown), address))
				}
				return { address }
			},
			btcWatchOnlyBuildPsbt: async (params): Promise<BtcWatchOnlyPsbt> => {
				requireOnline('Create PSBT')
				const feeLevel = Number(params?.feeLevel)
				if (![1, 3, 5].includes(feeLevel)) throw new Error('Choose a fee level')
				const { snapshot, accounts } = getWatchOnlyBtcAccounts(params?.deviceId)
				const account = accounts.find(a => a.scriptType === params?.scriptType && a.path[2] === 0x80000000 + Number(params?.accountIndex))
				if (!account) throw new Error('That Bitcoin account is not saved for this wallet')
				const backend = getWatchOnlyBtcBackend(bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson))
				const { psbtBytes, psbtBase64, analysis } = await buildWatchOnlyPsbt(backend, CHAINS.find(c => c.id === 'bitcoin')!, account, {
					to: String(params.to ?? ''), amount: String(params.amount ?? ''), isMax: !!params.isMax, feeLevel,
				})
				const filePath = uniqueFilePath(path.join(os.homedir(), 'Downloads', `keepkey-btc-${account.scriptType}-account${account.path[2] - 0x80000000}-unsigned.psbt`), fs.existsSync)
				await Bun.write(filePath, psbtBytes)
				return {
					filePath, psbtBase64, backend: backend.kind, fingerprintKnown: !!account.masterFingerprint,
					outputs: analysis.outputs.map(o => ({ address: o.address, amount: o.amount.toString(), change: o.kind === 'change' })),
					fee: analysis.fee.toString(), satPerVbyte: analysis.satPerVbyte, estVsize: analysis.estVsize,
				}
			},
			/** Signed PSBT or raw tx hex (base64 of the dropped bytes). Without send: review only (no network
			 *  when the PSBT proves its amounts). send: broadcast through the backend, then check the txid. */
			btcBroadcastSigned: async (params): Promise<BtcBroadcastReview> => {
				if (typeof params?.data !== 'string' || params.data.length > 1_398_104) throw new Error('Transaction is larger than 1 MB, refusing')
				const parsed = parseForBroadcast(new Uint8Array(Buffer.from(params.data, 'base64')))
				const network = 'bip122:000000000019d6689c085ae165831e93'
				const outputs = parsed.outputs.map(o => ({ amount: o.amount.toString(), address: o.address, opReturnHex: o.opReturnHex, scriptHex: o.scriptHex }))
				const { backend, id: routeId } = getPsbtBroadcastRoute()
				const backendKind = backend.kind
				const backendId = backendKind === 'pioneer' ? `${routeId}:${getPioneerApiBase()}` : routeId
				if (params.send) {
					requireOnline('Bitcoin broadcast')
					if (params.backend !== backendKind || params.backendId !== backendId) {
						throw new Error('The broadcast backend or its settings changed since the review. Drop the transaction again to review it.')
					}
					const { txid } = await pendingUtxos.submit(network, parsed.txHex,
						() => backend.broadcast({ network, rawTxHex: parsed.txHex }), { allowReplacement: true })
					if (txid !== parsed.txid) {
						throw new Error(`The broadcast returned txid ${txid}, not ${parsed.txid}. Check both on a block explorer before doing anything else.`)
					}
					return { txid, txHex: parsed.txHex, outputs, fee: parsed.fee?.toString() ?? null, feeSource: null, backend: backendKind, backendId, broadcast: true }
				}
				// Fee: proven by the PSBT's previous txs, else fetched and hash-checked through the backend, else unknown.
				let fee = parsed.fee
				let feeSource: string | null = fee === null ? null : 'psbt'
				if (fee === null && !offlineMode) {
					fee = await feeFromPrevTxs(parsed.txHex, txid => backend.rawTxHex({ network, txid }))
					if (fee !== null) feeSource = backend.kind
				}
				return { txid: parsed.txid, txHex: parsed.txHex, outputs, fee: fee?.toString() ?? null, feeSource, backend: backendKind, backendId, broadcast: false }
			},
			btcPsbtShowFile: async () => {
				if (!lastSignedPsbtPath) return
				const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'linux' ? 'xdg-open' : 'open'
				const args = process.platform === 'darwin' ? ['-R', lastSignedPsbtPath] : process.platform === 'linux' ? [path.dirname(lastSignedPsbtPath)] : [`/select,${lastSignedPsbtPath}`]
				Bun.spawn([cmd, ...args])
			},
			ethSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				await verifyKnownEvmVaultTransfer(params)
				params = withoutCallerErc7730(params, 'ethSignTx')
				const promotedResolution = resolvePromotedEvmArtifact(
					Number((params as any)?.chainId), (params as any)?.to, (params as any)?.data,
				)
				let resolvedSchema: Awaited<ReturnType<typeof resolveEvmSchema>>
				if (!(params as any)?.txMetadata && !(params as any)?.erc7730) {
					try {
						resolvedSchema = await resolveEvmSchema(
							Number((params as any)?.chainId), (params as any)?.to, (params as any)?.data,
							supportsCertifiedClearSign(engine.getDeviceState().firmwareVersion), engine.getDeviceState().firmwareVersion,
							(params as any)?.value,
						)
					} catch (error: any) {
						console.warn(`[ethSignTx] ClearSign schema lookup unavailable: ${error?.message || error}`)
						throw error
					}
				}
				let runtimeSigner: RuntimeEvmSigner | undefined
				let effectiveParams: any = resolvedSchema ? {
					...(params as any),
					txMetadata: { signedPayload: resolvedSchema.signedPayload, keyId: resolvedSchema.keyId },
				} : params
				// Develop's address-book ClearSign: a device-certified contact label
				// for a plain recipient. Only when no contract definition resolved, or
				// when the device shows the send natively (native coin, or a token in
				// its own table): there the certified token description adds nothing
				// and would push the contact name off the screen (one metadata per tx).
				let contactProofAttached = false
				if (addressBookClearsignEnabled && supportsAddressBookClearsignFirmware() && !engine.isPassphraseWallet
					&& contactProofAllowed({
						to: effectiveParams?.to, data: effectiveParams?.data, chainId: Number(effectiveParams?.chainId), value: effectiveParams?.value,
						firmwareVersion: engine.getDeviceState().firmwareVersion,
						callerMetadata: !!(params as any)?.txMetadata, schemaAttached: !!resolvedSchema, erc7730: !!effectiveParams?.erc7730,
					})) {
					const certification = storedAddressBookCertification()
					const recipient = evmRecipient(effectiveParams)
					if (certification && recipient) {
						const proof = buildContactProof(certification, `eip155:${recipient.chainId}`, CONTACT_DESTINATION.EVM_ADDRESS, recipient.address)
						if (proof) {
							effectiveParams = { ...effectiveParams, txMetadata: { signedPayload: proof } }
							resolvedSchema = undefined
							contactProofAttached = true
							console.log(`[addressbook-clearsign] attached revision ${certification.revision} proof for ${recipient.address}`)
						}
					}
				}
				// Nothing above described the call: a ClearSign service ERC-7730
				// definition, when this device takes one. One description per
				// transaction, so the provider step below yields to it.
				if (!resolvedSchema && !effectiveParams?.txMetadata) {
					const erc7730 = await resolveErc7730ForCall({
						chainId: Number(effectiveParams?.chainId), to: effectiveParams?.to, data: effectiveParams?.data,
						value: effectiveParams?.value, firmwareVersion: engine.getDeviceState().firmwareVersion,
						capabilities: engine.getDeviceState().capabilities,
					})
					if (erc7730) effectiveParams = { ...effectiveParams, erc7730 }
				}
				// Browser-extension path. WalletConnect signs through its own
				// callback (getOrCreateWcManager) and REST through rest-api.ts; all
				// of them call the same provider step, resolveProviderTxMetadata.
				// Loading the provider's RAM signer is always a separate device
				// trust screen; its description never becomes KeepKey-certified.
				// A decline, outage or refused trust screen means no description.
				// No `named` pin here: this path has no Desktop approval card. The
				// caller's own card names the provider, and the device's trust
				// screen names it again before it is used.
				if (!resolvedSchema && !contactProofAttached) {
					const runtime = await resolveProviderTxMetadata(effectiveParams, {
						firmwareVersion: engine.getDeviceState().firmwareVersion, advancedMode: getAdvancedModeEnabled() === true,
					})
					if (runtime && await trustRuntimeSigner(runtime.signer, () => loadProviderSigner(runtime.signer), '[ethSignTx]')) {
						runtimeSigner = runtime.signer
						effectiveParams = { ...effectiveParams, txMetadata: runtime.txMetadata }
					}
				}
				const signedPayload = effectiveParams?.txMetadata?.signedPayload
				const payload = signedPayload instanceof Uint8Array
					? Buffer.from(signedPayload).toString('hex')
					: signedPayload != null ? String(signedPayload) : undefined
				const request = {
					keyId: effectiveParams?.txMetadata?.keyId,
					chainId: effectiveParams?.chainId,
					to: effectiveParams?.to,
					dataSelector: typeof effectiveParams?.data === 'string' ? effectiveParams.data.slice(0, 10) : undefined,
				}
				let sentToDevice = false
				const observationId = recordVaultRpcEvmCall(vaultRpcObservation, {
					params: effectiveParams,
					source: effectiveParams?.erc7730 ? 'erc7730'
						: contactProofAttached ? 'none'
							: effectiveParams?.txMetadata?.keyId === 0x80 ? 'certified'
								: effectiveParams?.txMetadata ? 'runtime' : 'none',
					definitionResolution: effectiveParams?.erc7730 || (effectiveParams?.txMetadata && !contactProofAttached)
						? 'selected' : promotedResolution.status,
					evmEndpoint: getEvmSimulationEndpoint,
				})
				// What the device signed: without the ERC-7730 definition if it refused it.
				let signedParams: any = effectiveParams
				try {
					let contactVerified = false
					const sign = async () => {
						sentToDevice = true
						// No Desktop card on this path: a refused definition is signed
						// without it, and the device applies its own gate (its NOT VERIFIED
						// review, or AdvancedMode on older firmware). There a refused Safe
						// transaction stops instead of asking for that mode.
						if (!contactProofAttached) return signWithErc7730Fallback(effectiveParams, (p: any) => {
							signedParams = p
							return engine.wallet!.ethSignTx(p)
						}, (_plain: any, reason: string) => {
							if (observationId) refuseClearSignObservationDefinition(observationId)
							if (safeRefusalStops(reason, getAdvancedModeEnabled(), engine.getDeviceState().capabilities)) throw new Error(SAFE_REFUSED_MESSAGE)
						}, '[ethSignTx]', undefined, engine.getDeviceState().capabilities)
						// Only the device's "Contact verified" ack means it showed the label.
						const signed = await signWithContactProofAck((engine.wallet as any)?.transport, () => engine.wallet!.ethSignTx(effectiveParams))
						contactVerified = signed.contactVerified
						console.log(`[addressbook-clearsign] device ${contactVerified ? 'verified the contact' : 'did not verify the contact proof; no certified label was shown'}`)
						return signed.result
					}
					let result: any
					if (engine.isEmulator) {
						// Honest dialog: decode params.data so a token transfer shows the real
						// recipient+amount (not the contract + 0x0), an approval is labeled, and
						// a contract call isn't forged as a "To:" recipient. Display-only.
						const { evmConfirmDetails } = await import('./emulator-confirm-details')
						result = await emuSigningOp(sign, evmConfirmDetails('ethSignTx', 'Ethereum', effectiveParams))
					} else {
						result = await sign()
					}
					// Not when the device refused the description and signed without it.
					if (payload && signedParams?.txMetadata) recordClearSignEvent({
						kind: 'transaction', outcome: 'signed', source: 'vault-rpc', chain: 'Ethereum',
						format: contactProofAttached ? 'ADDRESS_BOOK_PROOF' : 'EVM_TX_METADATA',
						label: !contactProofAttached ? 'EVM ClearSign transaction'
							: contactVerified ? 'Certified contact (device: Contact verified)' : 'Contact proof not verified by device',
						payload,
						keyId: Number.isInteger(request.keyId) ? request.keyId : undefined,
						sentToDevice, request,
					})
					if (observationId && (signedParams?.erc7730 || (signedParams?.txMetadata && !contactProofAttached))) authenticateClearSignObservation(
						observationId, signedParams.erc7730 ? 'erc7730' : signedParams.txMetadata?.keyId === 0x80 ? 'certified' : 'runtime',
						1, resolvedSchema?.source === 'promoted-local', resolvedSchema?.bundleHash,
					)
					if (observationId) finalizeClearSignObservation(observationId, 'signed')
					return resolvedSchema
						? { ...result, clearSignPromotionBundleHash: (resolvedSchema as any).bundleHash }
						: runtimeSigner ? { ...result, clearSignRuntimeSignerFingerprint: runtimeSigner.deviceFingerprint }
							: contactVerified ? { ...result, addressBookContactVerified: true } : result
				} catch (cause: any) {
					if (observationId) {
						const rejected = /reject|cancel|denied/i.test(deviceErrorMessage(cause))
						finalizeClearSignObservation(observationId, rejected ? 'rejected' : 'failed', rejected ? 'user-rejected' : 'device-or-transport')
					}
					if (payload) recordClearSignEvent({
						kind: 'transaction', outcome: 'blocked', source: 'vault-rpc', chain: 'Ethereum',
						format: contactProofAttached ? 'ADDRESS_BOOK_PROOF' : 'EVM_TX_METADATA',
						label: contactProofAttached ? 'Blocked send with contact proof' : 'Blocked EVM ClearSign transaction', payload,
						keyId: Number.isInteger(request.keyId) ? request.keyId : undefined,
						sentToDevice, request, error: cause?.message || String(cause),
					})
					throw cause
				}
			},
			ethSignMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.isEmulator) {
					// hdwallet requires the message as a hex string; the device OLED renders
					// the decoded text, so decode hex→UTF-8 for the memo (fall back to raw if
					// it isn't printable text). Display-only.
					const raw = params.message?.toString() ?? ''
					let memo = raw.slice(0, 64)
					if (/^0x[0-9a-fA-F]*$/.test(raw)) {
						try {
							const txt = Buffer.from(raw.slice(2), 'hex').toString('utf8')
							if (txt && /^[\t\n\r\x20-\x7e]*$/.test(txt)) memo = txt.slice(0, 64)
						} catch { /* not valid UTF-8 — keep raw hex */ }
					}
					return observedRpcSign('ethSignMessage', params, () => emuSigningOp(
						() => engine.wallet!.ethSignMessage(params),
						{ operation: 'ethSignMessage', chain: 'Ethereum', memo },
					))
				}
				return await observedRpcSign('ethSignMessage', params, () => engine.wallet!.ethSignMessage(params))
			},
			ethSignTypedData: async (rawParams) => {
				const wallet = engine.wallet
				if (!wallet) throw new Error('No device connected')
				const sessionEpoch = activitySessionEpoch
				// A caller's catalog is always dropped. Desktop attaches its own
				// typed-data definition only on 7.17+ (supportsErc7730TypedData).
				const { firmwareVersion, capabilities } = engine.getDeviceState()
				const params = await withErc7730TypedData(
					await withPermit2SpenderName(withoutCallerErc7730(rawParams, 'ethSignTypedData'), firmwareVersion),
					{ firmwareVersion, capabilities },
				)
				let observationId: string | undefined
				let fallbackCardId: string | undefined
				let signedParams: any = params
				const signTyped = () => signWithErc7730Fallback(params, (p: any) => {
					if (engine.wallet !== wallet || activitySessionEpoch !== sessionEpoch) throw new Error('The KeepKey wallet changed. Start again.')
					signedParams = p
					const sign = () => signTypedDataWithFeatures(wallet, p)
					return engine.isEmulator
						? emuSigningOp(sign, { operation: 'ethSignTypedData', chain: 'Ethereum' })
						: sign()
				}, async () => {
					if (observationId) refuseClearSignObservationDefinition(observationId)
					if (params.typedData?.primaryType !== 'SafeTx') return
					const info: SigningRequestInfo = {
						id: crypto.randomUUID(),
						method: '/eth/sign-typed-data',
						appName: 'KeepKey Desktop',
						chain: 'eth',
						chainId: normalizeEvmChainId(params.typedData.domain?.chainId),
						typedDataDecoded: decodeEIP712(params.typedData),
						firmwareVersion,
					}
					applyTypedDataSigningGate(info, params.typedData, firmwareVersion)
					const again = withoutErc7730TypedDescription(info)
					fallbackCardId = again.id
					if (!(await restCallbacks.onSigningRequest(again)).approved) {
						throw new Error('User rejected signing without the ClearSign description')
					}
				}, '[ethSignTypedData]')
				if (!engine.isPassphraseWallet) {
					const draft = observeEvmTypedData({ typedData: (params as any)?.typedData, hostDecoded: true, ...(params.erc7730 ? { source: 'erc7730' as const } : {}) })
					observationId = insertClearSignObservation(draft, { deviceId: engine.getDeviceState().deviceId, source: 'vault-rpc' }).id
					void auditUnknownClearSignShape(draft, { evm: getEvmSimulationEndpoint(Number(draft.shape.chainId || 1)) })
				}
				try {
					const result = await signTyped()
					if (observationId && signedParams.erc7730) authenticateClearSignObservation(observationId, 'erc7730')
					if (observationId) finalizeClearSignObservation(observationId, 'signed')
					return result
				} catch (cause: any) {
					if (observationId) {
						const rejected = /reject|cancel|denied/i.test(deviceErrorMessage(cause))
						finalizeClearSignObservation(observationId, rejected ? 'rejected' : 'failed', rejected ? 'user-rejected' : 'device-or-transport')
					}
					throw cause
				} finally {
					if (fallbackCardId) restCallbacks.onSigningDismissed?.(fallbackCardId)
				}
			},
			ethVerifyMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				// Verify shows the message + address on device and waits for a button
				// press — on the emulator that needs the Confirm/Reject affordance, same
				// as tronVerifyMessage. Without the gate it hangs until the 120s timeout.
				return engine.isEmulator
					? await emuSigningOp(() => engine.wallet!.ethVerifyMessage(params), { operation: 'ethVerifyMessage', chain: 'Ethereum' })
					: await engine.wallet.ethVerifyMessage(params)
			},
			cosmosSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				return await observedRpcSign('cosmosSignTx', params, () => engine.isEmulator
					? emuSigningOp(
						() => engine.wallet!.cosmosSignTx(params),
						cosmosConfirmDetails('cosmosSignTx', 'Cosmos', params),
					)
					: engine.wallet!.cosmosSignTx(params))
			},
			thorchainSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				return await observedRpcSign('thorchainSignTx', params, () => engine.isEmulator
					? emuSigningOp(
						() => engine.wallet!.thorchainSignTx(params),
						cosmosConfirmDetails('thorchainSignTx', 'THORChain', params),
					)
					: engine.wallet!.thorchainSignTx(params))
			},
			mayachainSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				return await observedRpcSign('mayachainSignTx', params, () => engine.isEmulator
					? emuSigningOp(
						() => engine.wallet!.mayachainSignTx(params),
						cosmosConfirmDetails('mayachainSignTx', 'Maya', params),
					)
					: engine.wallet!.mayachainSignTx(params))
			},
			osmosisSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				return await observedRpcSign('osmosisSignTx', params, () => engine.isEmulator
					? emuSigningOp(
						() => engine.wallet!.osmosisSignTx(params),
						cosmosConfirmDetails('osmosisSignTx', 'Osmosis', params),
					)
					: engine.wallet!.osmosisSignTx(params))
			},
			xrpSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.isEmulator) {
					const tx: any = (params as any).tx ?? params
					return observedRpcSign('xrpSignTx', params, () => emuSigningOp(
						() => engine.wallet!.rippleSignTx(params),
						{
							operation: 'xrpSignTx', chain: 'XRP',
							to: typeof tx?.destination === 'string' ? tx.destination : undefined,
							value: tx?.amount != null ? String(tx.amount) + ' drops' : undefined,
							fee: tx?.fee != null ? String(tx.fee) + ' drops' : undefined,
						},
					))
				}
				return await observedRpcSign('xrpSignTx', params, () => engine.wallet!.rippleSignTx(params))
			},
			solanaSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')

				console.debug(`[solanaSignTx] RPC call received`)

				if (!params.rawTx) {
					throw new Error('[solanaSignTx] rawTx is required')
				}
				const review = nativeSolanaSends.claim(params)
				if (review) {
					let observationId: string | undefined
					try {
						const result = await signSolanaTwoStep({
							wallet: engine.wallet, unsignedTx: review.unsignedTx, owner: review.owner,
							endpoint: review.endpoint, checkSession: review.checkSession,
							reviewFinal: async tx => {
								review.checkSession()
								observationId = await recordVaultRpcSolanaTransaction(vaultRpcObservation, {
									rawTx: tx.rawTx, source: 'none', definitionResolution: 'not-checked',
									solanaEndpoint: review.endpoint,
								})
							},
						})
						const signed = nativeSolanaSends.complete(review, result)
						if (observationId) finalizeClearSignObservation(observationId, 'signed')
						return signed
					} catch (cause) {
						if (observationId) {
							const rejected = /reject|cancel|denied/i.test(deviceErrorMessage(cause))
							finalizeClearSignObservation(observationId, rejected ? 'rejected' : 'failed', rejected ? 'user-rejected' : 'device-or-transport')
						}
						throw cause
					}
				}
				// Solana accepts a transfer for about 33 s, and it was built at Review: reading it there and on the KeepKey
				// takes longer. The time starts now instead. A certificate covers the exact bytes, so those stay.
				if (!params.schema && !params.certificate && !params.lutProof) {
					params = { ...params, rawTx: await withFreshBlockhash(String(params.rawTx), solanaRpcEndpoint()) }
				}
				const promotedResolution = (params as any)?.schema
					? undefined : resolvePromotedSolanaArtifact(String((params as any).rawTx), engine.getDeviceState().firmwareVersion)
				const promoted = promotedResolution?.status === 'selected' ? promotedResolution.artifact : undefined
				const schema = (params as any)?.schema || promoted?.schema
				let artifact: ClearSignSolanaSchemaArtifact | undefined
				if (schema?.payload) {
					try { artifact = inspectSolanaSchema(Buffer.from(String(schema.payload), 'base64').toString('hex')) } catch { /* device will enforce it */ }
				}
				const payload = artifact?.payload || (schema?.payload ? String(schema.payload) : undefined)
				const request = schema ? {
					signerKeyId: schema.signerKeyId,
					txHash: createHash('sha256').update(Buffer.from(String((params as any).rawTx || ''), 'base64')).digest('hex'),
				} : undefined
				let sentToDevice = false
				const observationId = await recordVaultRpcSolanaTransaction(vaultRpcObservation, {
					rawTx: String((params as any).rawTx), schema,
					source: schema ? (promoted || (params as any)?.certificate ? 'certified' : 'runtime') : 'none',
					definitionResolution: schema ? 'selected' : promotedResolution?.status || 'not-checked',
					solanaEndpoint: getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com',
				})
				try {
					const result = await signSolanaWireTransaction(
						params,
						(deviceParams) => {
							sentToDevice = true
							return engine.isEmulator
								? emuSigningOp(
									() => engine.wallet!.solanaSignTx(deviceParams),
									{ operation: 'solanaSignTx', chain: 'Solana' },
								)
								: engine.wallet!.solanaSignTx(deviceParams)
						},
						async (addressNList) => {
							const derived = await engine.wallet!.solanaGetAddress({
								addressNList,
								showDisplay: false,
							})
							const address = typeof derived === 'string' ? derived : derived?.address
							if (!address) throw new Error('Device returned no Solana signer address')
							return address
						},
						'solanaSignTx',
						() => engine.getDeviceState().firmwareVersion,
						createRpcAltFetcher(getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com'),
					)
					if (observationId && (schema || result?.clearSignPromotionBundleHash)) authenticateClearSignObservation(
						observationId, promoted || result?.clearSignPromotionBundleHash || (params as any)?.certificate ? 'certified' : 'runtime',
						1, Boolean(promoted || result?.clearSignPromotionBundleHash),
						promoted?.bundleHash || result?.clearSignPromotionBundleHash,
					)
					if (observationId) finalizeClearSignObservation(observationId, 'signed')
					if (payload) recordClearSignEvent({
						kind: 'transaction', outcome: 'signed', source: 'vault-rpc', chain: 'Solana',
						format: artifact?.format || 'KKSOLSC1',
						label: artifact ? `${artifact.draft.programName} · ${artifact.draft.instructionName}` : 'Solana ClearSign transaction',
						payload, keyId: Number.isInteger(schema?.signerKeyId) ? schema.signerKeyId : undefined,
						sentToDevice, request,
					})
					return result
				} catch (cause: any) {
					if (observationId) {
						const rejected = /reject|cancel|denied/i.test(deviceErrorMessage(cause))
						finalizeClearSignObservation(observationId, rejected ? 'rejected' : 'failed', rejected ? 'user-rejected' : 'device-or-transport')
					}
					if (payload) recordClearSignEvent({
						kind: 'transaction', outcome: 'blocked', source: 'vault-rpc', chain: 'Solana',
						format: artifact?.format || 'KKSOLSC1',
						label: artifact ? `${artifact.draft.programName} · ${artifact.draft.instructionName}` : 'Blocked Solana ClearSign transaction',
						payload, keyId: Number.isInteger(schema?.signerKeyId) ? schema.signerKeyId : undefined,
						sentToDevice, request, error: cause?.message || String(cause),
					})
					throw cause
				}
			},
			solanaSignMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('solanaSignMessage', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.solanaSignMessage(params), { operation: 'solanaSignMessage', chain: 'Solana' })
					: engine.wallet!.solanaSignMessage(params))
				if (!result) throw new Error('solanaSignMessage returned no result')
				return {
					signature: result.signature instanceof Uint8Array
						? Buffer.from(result.signature).toString('base64')
						: result.signature,
					publicKey: result.publicKey instanceof Uint8Array
						? Buffer.from(result.publicKey).toString('base64')
						: result.publicKey,
				}
			},
			tronSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('tronSignTx', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.tronSignTx(params), { operation: 'tronSignTx', chain: 'Tron' })
					: engine.wallet!.tronSignTx(params))
				if (!result) throw new Error('tronSignTx returned no result')
				return {
					signature: result.signature instanceof Uint8Array
						? Buffer.from(result.signature).toString('hex')
						: result.signature,
					// Pass rawTx + tronGridTx through for broadcast
					rawTx: typeof params.rawTx === 'string' ? params.rawTx
						: params.rawTx instanceof Uint8Array ? Buffer.from(params.rawTx).toString('hex')
						: undefined,
					tronGridTx: (params as any).tronGridTx,
				}
			},
			tonSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('tonSignTx', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.tonSignTx(params), { operation: 'tonSignTx', chain: 'TON' })
					: engine.wallet!.tonSignTx(params))
				if (!result) throw new Error('tonSignTx returned no result')
				return {
					signature: result.signature instanceof Uint8Array
						? Buffer.from(result.signature).toString('hex')
						: result.signature,
					// Pass tonBuildResult through for BOC assembly in broadcastTx
					tonBuildResult: (params as any).tonBuildResult,
				}
			},

			// ── TRON TIP-191 personal_sign ────────────────────────────────
			tronSignMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('tronSignMessage', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.tronSignMessage(params), { operation: 'tronSignMessage', chain: 'Tron' })
					: engine.wallet!.tronSignMessage(params))
				if (!result) throw new Error('tronSignMessage returned no result')
				return { address: result.address, signature: bytesToHex(result.signature) }
			},
			tronVerifyMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const ok = engine.isEmulator
					? await emuSigningOp(() => engine.wallet!.tronVerifyMessage(params), { operation: 'tronVerifyMessage', chain: 'Tron' })
					: await engine.wallet.tronVerifyMessage(params)
				return { verified: !!ok }
			},

			// ── TRON TIP-712 typed-data hash mode ─────────────────────────
			tronSignTypedHash: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('tronSignTypedHash', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.tronSignTypedHash(params), { operation: 'tronSignTypedHash', chain: 'Tron' })
					: engine.wallet!.tronSignTypedHash(params))
				if (!result) throw new Error('tronSignTypedHash returned no result')
				return { address: result.address, signature: bytesToHex(result.signature) }
			},

			// ── TON Ed25519 SignMessage (AdvancedMode-gated firmware-side) ─
			tonSignMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('tonSignMessage', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.tonSignMessage(params), { operation: 'tonSignMessage', chain: 'TON' })
					: engine.wallet!.tonSignMessage(params))
				if (!result) throw new Error('tonSignMessage returned no result')
				return { publicKey: bytesToHex(result.publicKey), signature: bytesToHex(result.signature) }
			},

			// ── Solana off-chain message (domain-separated envelope) ─────
			solanaSignOffchainMessage: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await observedRpcSign('solanaSignOffchainMessage', params, () => engine.isEmulator
					? emuSigningOp(() => engine.wallet!.solanaSignOffchainMessage(params), { operation: 'solanaSignOffchainMessage', chain: 'Solana' })
					: engine.wallet!.solanaSignOffchainMessage(params))
				if (!result) throw new Error('solanaSignOffchainMessage returned no result')
				return { publicKey: bytesToHex(result.publicKey), signature: bytesToHex(result.signature) }
			},

			// ── Hive (Graphene) ───────────────────────────────────────────
			hiveGetPublicKey: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const result = await (engine.wallet as any).hiveGetPublicKey(params)
				if (!result) throw new Error('hiveGetPublicKey returned no result')
				return result
			},
			// Derive all four SLIP-0048 role keys (owner/active/posting/memo) for an
			// account index, for the Hive onboarding panel (account creation needs all 4).
			hiveGetRoleKeys: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const accountIndex = params?.accountIndex ?? 0
				const roles = ['owner', 'active', 'posting', 'memo'] as const
				const out: Record<string, string> = {}
				for (const role of roles) {
					const r = await (engine.wallet as any).hiveGetPublicKey({
						addressNList: hiveRolePath(role, accountIndex),
						showDisplay: false,
					})
					if (!r?.publicKey) throw new Error(`hiveGetPublicKey(${role}) returned no key`)
					out[role] = r.publicKey
				}
				return out as { owner: string; active: string; posting: string; memo: string }
			},
			// Resolve a Hive account from a device public key via Pioneer. Returns
			// { noAccount: true } when the key controls no account yet (onboarding
			// case), or { account: {...} } with balances/RC when it does.
			hiveGetAccount: async (params) => {
				const pubkey = params?.pubkey
				if (!pubkey) throw new Error('hiveGetAccount requires a pubkey')
				const base = getPioneerApiBase()
				const resp = await fetch(`${base}/api/v1/hive/account/${encodeURIComponent(pubkey)}`)
				if (!resp.ok) throw new Error(`Pioneer hive/account ${resp.status}`)
				return await resp.json()
			},
			// Self-serve onboarding when the sponsor refuses (KEEPKEY-187/188):
			// an account's authorities / ACT count and the live creation fee, from
			// api.keepkey.info. Read-only; nothing is signed here.
			hiveLookupAccount: async (params) => {
				requireOnline('Hive account lookup')
				const name = String(params?.name ?? '').trim().replace(/^@/, '').toLowerCase()
				const account = await lookupHiveAccount(name, getPioneerApiBase())
				return account ? { found: true, account } : { found: false }
			},
			hiveAccountCreationFee: async () => {
				requireOnline('Hive account creation fee')
				return { fee: await hiveAccountCreationFee(getPioneerApiBase()) }
			},
			// Shows one role key on the KeepKey (full key, paged, then QR) and
			// returns what the device derived, so the self-serve operation can only
			// carry keys the user has seen on the device.
			hiveShowRoleKey: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const role = params?.role
				if (!['owner', 'active', 'posting', 'memo'].includes(role)) throw new Error('Unknown Hive key role')
				// Never shorten a key on the device: below 7.16 it would be, so nothing is shown.
				if (!firmwareShowsFullHiveKeys(engine.getDeviceState().firmwareVersion)) throw new Error(HIVE_KEY_DISPLAY_FIRMWARE_ERROR)
				const r = await (engine.wallet as any).hiveGetPublicKey({ addressNList: hiveRolePath(role, params?.accountIndex ?? 0), showDisplay: true })
				if (!r?.publicKey) throw new Error(`hiveGetPublicKey(${role}) returned no key`)
				return { publicKey: r.publicKey as string }
			},
			// Live username availability (format + on-chain), for the onboarding wizard.
			hiveUsernameAvailable: async (params) => {
				const name = params?.name
				if (!name) return { success: false, available: false, reason: 'empty' }
				const base = getPioneerApiBase()
				const resp = await fetch(`${base}/api/v1/hive/username-available/${encodeURIComponent(name)}`)
				return await resp.json()
			},
			// Full sponsor-backed account creation: derive the 4 device keys, get a
			// device attestation (owner-signed account_create, op 9), POST to Pioneer's
			// sponsor endpoint. The sponsor (@keepkey) pays; no user key leaves the device.
			hiveCreateAccount: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const username = params?.username
				if (!username) throw new Error('hiveCreateAccount requires a username')
				if (!await ensurePioneerQueryKeyRegistered()) throw new Error('Pioneer query-key registration failed')
				const wallet = engine.wallet as any
				const accountIndex = params?.accountIndex ?? 0

				// 1. Derive the four SLIP-0048 role keys.
				const roles = ['owner', 'active', 'posting', 'memo'] as const
				const keys: Record<string, string> = {}
				for (const role of roles) {
					const r = await wallet.hiveGetPublicKey({ addressNList: hiveRolePath(role, accountIndex), showDisplay: false })
					if (!r?.publicKey) throw new Error(`hiveGetPublicKey(${role}) returned no key`)
					keys[role] = r.publicKey
				}

				// 2. Device attestation — owner-signed account_create (op 9). The device
				//    re-derives the keys itself; ref_block/expiration are unchecked by the
				//    server (attestation only, not broadcast). On the emulator, route
				//    through emuSigningOp so the interactive Confirm/Reject gate appears;
				//    a real device uses its physical button (calling emuSigningOp there
				//    would pop the emulator window).
				const signAccountCreate = () => wallet.hiveSignAccountCreate({
					addressNList: hiveRolePath('owner', accountIndex),
					refBlockNum: 0, refBlockPrefix: 0, expiration: 0,
					creator: 'keepkey',
					newAccountName: username,
					ownerKey: keys.owner, activeKey: keys.active,
					postingKey: keys.posting, memoKey: keys.memo,
					feeAmount: 3000,
				})
				const signed = engine.isEmulator
					? await emuSigningOp(signAccountCreate, { operation: 'hiveSignAccountCreate', chain: 'Hive' })
					: await signAccountCreate()
				if (!signed?.signature || !signed?.serializedTx) {
					throw new Error('Device did not return an attestation')
				}
				const toHex = (v: any) => v instanceof Uint8Array ? Buffer.from(v).toString('hex') : String(v)

				// 3. ETH gate (anti-sponsor-drain). Sign a fixed EIP-191 message bound to
				//    username+ownerKey with the device ETH key (m/44'/60'/0'/0/0). The
				//    server recovers the address, requires it to hold mainnet ETH, and
				//    allows one sponsored account per address. Message bytes are pinned by
				//    a server unit test — do NOT reformat (no trailing newline).
				//    GATED: deployed Pioneer has no server side yet (rejects these fields),
				//    so skip the signing entirely (avoids a pointless device confirm).
				let ethSigned: { address: string; signature: string } | null = null
				if (HIVE_ETH_GATE) {
					const gateMessage = `KeepKey Hive onboarding\nusername:${username}\nowner:${keys.owner}`
					const gateMessageHex = '0x' + Buffer.from(gateMessage, 'utf8').toString('hex')
					const signEthGate = () => wallet.ethSignMessage({ addressNList: evmAddressPath(0), message: gateMessageHex })
					// hdwallet returns { address: eip55 0x…, signature: 0x…+65-byte r||s||v } —
					// exactly the form ethers.verifyMessage expects.
					ethSigned = engine.isEmulator
						? await emuSigningOp(signEthGate, { operation: 'ethSignMessage', chain: 'Ethereum', memo: gateMessage.slice(0, 64) })
						: await signEthGate()
					if (!ethSigned?.address || !ethSigned?.signature) {
						throw new Error('Device did not return an ETH gate signature')
					}
				}

				// 4. POST to the sponsor endpoint.
				const base = getPioneerApiBase()
				const resp = await fetch(`${base}/api/v1/hive/create-account`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', Authorization: getPioneerQueryKey() },
					body: JSON.stringify({
						username,
						ownerKey: keys.owner, activeKey: keys.active,
						postingKey: keys.posting, memoKey: keys.memo,
						attestation: { serializedTx: toHex(signed.serializedTx), signature: toHex(signed.signature) },
						...(ethSigned ? { ethAddress: ethSigned.address, ethSignature: ethSigned.signature } : {}),
					}),
				})
				const body = await resp.json().catch(() => ({}))
				if (resp.status !== 200) {
					// Surface WHY Pioneer rejected — the 400 body carries field-level
					// validation detail the frontend otherwise throws away.
					console.error('[hiveCreateAccount] Pioneer', resp.status, 'rejected:', JSON.stringify(body))
					console.error('[hiveCreateAccount] sent:', JSON.stringify({
						username,
						ownerKey: keys.owner, activeKey: keys.active, postingKey: keys.posting, memoKey: keys.memo,
						attestation: { serializedTx: toHex(signed.serializedTx), signature: toHex(signed.signature) },
						...(ethSigned ? { ethAddress: ethSigned.address, ethSignature: ethSigned.signature } : {}),
					}))
				}
				return { status: resp.status, ...body }
			},
			// ── Magi (VSC) swaps ───────────────────────────────────────────
			magiCapability: async () => {
				const { magiCapability } = await import('./swap/magi-runtime')
				return { capability: await magiCapability(magiContext()) }
			},
			magiQuote: async (params) => {
				const { getMagiQuote } = await import('./swap/magi-runtime')
				return getMagiQuote(magiContext(), params)
			},
			magiExecute: async (params) => {
				const { executeMagiQuote } = await import('./swap/magi-runtime')
				return executeMagiQuote(magiContext(), params.quoteId)
			},
			magiRecords: async () => {
				const { listMagiRecords } = await import('./swap/magi-runtime')
				return listMagiRecords(magiContext())
			},
			magiReviewRetry: async (params) => {
				const { reviewMagiRetry } = await import('./swap/magi-runtime')
				return reviewMagiRetry(magiContext(), params.id)
			},
			magiRetry: async (params) => {
				const { retryMagiRecord } = await import('./swap/magi-runtime')
				return retryMagiRecord(magiContext(), params.reviewId)
			},
			magiBalance: async () => {
				const { getMagiBalance } = await import('./swap/magi-runtime')
				return getMagiBalance(magiContext())
			},
			magiWithdraw: async (params) => {
				const { withdrawMagi } = await import('./swap/magi-runtime')
				return withdrawMagi(magiContext(), params)
			},
			magiBtcDepositAddress: async (params) => {
				const { getMagiBtcDepositAddress } = await import('./swap/magi-runtime')
				return getMagiBtcDepositAddress(magiContext(), params.assetOut)
			},
			hiveSignTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				// Route through emuSigningOp on the emulator so the interactive
				// Confirm/Reject gate appears (a real device uses its button).
				const signTx = () => observedRpcSign('hiveSignTx', params, () => (engine.wallet as any).hiveSignTx(params))
				const result = engine.isEmulator
					? await emuSigningOp(signTx, { operation: 'hiveSignTx', chain: 'Hive', to: params?.to, value: params?.amount != null ? String(params.amount) : undefined })
					: await signTx()
				if (!result) throw new Error('hiveSignTx returned no result')
				return {
					signature: result.signature instanceof Uint8Array
						? Buffer.from(result.signature).toString('hex')
						: result.signature,
					serializedTx: result.serializedTx instanceof Uint8Array
						? Buffer.from(result.serializedTx).toString('hex')
						: result.serializedTx,
					// Pass hiveBuildResult through for broadcastHiveTx
					hiveBuildResult: (params as any).hiveBuildResult,
				}
			},

			// ── Pioneer integration (batch portfolio API) ────────────────
            getSyncDiagnostics: async () => ({ balanceSync: balanceSync.snapshot(), recentSyncs: balanceSync.recent(), connectivity: networkProbes.slice(-20) }),
			getBalances: async ({ forceRefresh = false, swapDestCaips = [], refreshReason }: { forceRefresh?: boolean; swapDestCaips?: string[]; refreshReason?: ProviderRefreshReason } = {}) => {
                return balanceSync.run(async progress => {
                const providerRefresh = paidProviderRefreshOptions(refreshReason ?? (forceRefresh ? 'manual' : 'wallet-open'))
				if (!engine.wallet) throw new Error('No device connected')
				const readStartedAt = Date.now()
				const requestServer = getPioneerApiBase()
				const requestEpoch = activitySessionEpoch
				const assertServerCurrent = () => {
					if (pioneerServerSwitching || requestServer !== getPioneerApiBase() || requestEpoch !== activitySessionEpoch) throw new Error('API server changed during balance refresh')
				}
				assertServerCurrent()
				if (offlineMode) {
                    progress.pause()
					if (engine.isPassphraseWallet) return []
					const deviceId = engine.getDeviceState().deviceId
					if (!deviceId) return []
					const cached = getCachedBalances(deviceId)
					return bitcoinOnlyBalanceList(
						cached?.balances || [],
						isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
					)
				}

				// Initialize Pioneer client — isolate failure so device derivation still works
				let pioneer: any = null
				let pioneerInitError: Error | null = null
				try {
					pioneer = await progress.task('api-initialization', () => getPioneer())
				} catch (e: any) {
					// e.message is not always a string: upstream JSON-RPC/hdwallet failures
					// carry {code, message} objects, which crash React if rendered raw.
					const pioneerMsg = typeof e?.message === 'string' ? e.message
						: typeof e?.message?.message === 'string' ? e.message.message
						: String(e)
					pioneerInitError = e instanceof Error ? e : new Error(pioneerMsg)
					console.warn('[getBalances] Pioneer init failed (will return zero balances):', pioneerMsg)
					// Notify UI so user can change server or get support
					try { rpc.send['pioneer-error']({ message: pioneerMsg, url: getPioneerApiBase() }) } catch { /* webview not ready */ }
				}

				assertServerCurrent()
				const wallet = engine.wallet as any

				// Seed-staleness boundary (shared by all manager consumers): verify
				// the in-memory managers against the DEVICE — not cached session
				// state — and purge them if they belong to a previous wallet
				// (passphrase toggled, hidden↔standard transition, cached-passphrase
				// reconnect) so the init guards below re-derive from the current
				// seed. Result-based on purpose: the event-based resets each have
				// blind spots (see src/shared/seed-reconcile.ts) and customers kept
				// seeing the previous wallet's addresses/balances. `truth` is stamped
				// onto the managers after init so the BTC-only path stays detectable.
				const inventoryEpoch = activitySessionEpoch
				const inventoryWallet = engine.wallet
				// Per-step timings feed the network picker's load estimate (shared/network-load.ts).
				const loadT0 = Date.now()
				const { truth: liveSeedIdentity } = await progress.task('wallet-identity', () => ensureManagersForSeed('getBalances'))

				// Revisit a partial restore even when account 0 is already initialized.
				if (!btcAccounts.isInitialized || btcAccounts.restoreIncomplete) {
					const btcT0 = Date.now()
					try { await progress.task('bitcoin-accounts', () => btcAccounts.refreshForBalance(wallet)); console.log(`[getBalances] timing btc-accounts: ${Date.now() - btcT0}ms`) } catch (e: any) {
						console.warn('[getBalances] BTC accounts init failed:', e.message)
					}
				}

				// Filter chains by firmware version — don't derive addresses for unsupported chains
				// Zcash shielded gated behind the privacy capability; transparent on any firmware
				const fwVersion = engine.getDeviceState().firmwareVersion
				const dgbTaprootEnabled = supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', fwVersion)
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				if (bitcoinOnly) swapDestCaips = []
				const allChains = bitcoinOnlyChainList(getAllChains(), bitcoinOnly).filter(c => {
					if (!isChainSupported(c, fwVersion)) return false
					if (c.id === 'zcash-shielded' && !zcashPrivacyEnabled) return false
					if (c.id === 'hive' && !hiveEnabled) return false
					if (!networkOn(c.id)) return false
					return true
				})
				const utxoChains = allChains.filter(c => c.chainFamily === 'utxo' && c.id !== 'bitcoin')
				const nonUtxoChains = allChains.filter(c => c.chainFamily !== 'utxo')

				// 1. Re-derive account 0 and every tracked non-BTC UTXO account.
				// LTC supports multiple script types (p2pkh, p2sh-p2wpkh, p2wpkh) — derive
				// all so Pioneer reports balances from every address type.
				const utxoPubKeyPaths: Array<{ chain: typeof utxoChains[0]; scriptType: string; path: number[] }> = []
				for (const c of utxoChains) {
					for (const sp of trackedUtxoScriptPaths(c, !engine.isPassphraseWallet && liveSeedIdentity ? getCachedPubkeys(engine.getDeviceState().deviceId || '') : [], dgbTaprootEnabled)) {
						utxoPubKeyPaths.push({ chain: c, scriptType: sp.scriptType, path: sp.path })
					}
				}
                progress.phase('addresses', utxoPubKeyPaths.length + nonUtxoChains.filter(c => c.chainFamily !== 'evm' && !c.hidden).length + (nonUtxoChains.some(c => c.chainFamily === 'evm') && !evmAddresses.isInitialized ? 1 : 0))
				let xpubResults: any[] = []
				try {
					if (utxoPubKeyPaths.length > 0) {
						const utxoT0 = Date.now()
						xpubResults = await progress.task('utxo-addresses', () => wallet.getPublicKeys(utxoPubKeyPaths.map(p => ({
							addressNList: p.path,
							coin: p.chain.coin,
							scriptType: p.scriptType,
							curve: 'secp256k1',
						}))), utxoPubKeyPaths.length) || []
						const perChain = new Map<string, number>()
						for (const p of utxoPubKeyPaths) perChain.set(p.chain.id, (perChain.get(p.chain.id) || 0) + 1)
						console.log(`[getBalances] timing utxo: ${utxoPubKeyPaths.length} paths in ${Date.now() - utxoT0}ms (${[...perChain].map(([id, n]) => `${id}:${n}`).join(' ')})`)
					}
				} catch (e: any) {
					console.warn('[getBalances] UTXO xpub batch failed:', e.message)
				}

				// A short positional batch may shift every later key onto the wrong path.
				const incompleteUtxoDerivation = new Set(utxoPubKeyPaths.filter((_, i) =>
					xpubResults.length !== utxoPubKeyPaths.length || typeof xpubResults[i]?.xpub !== 'string' || !xpubResults[i].xpub.trim()).map(p => p.chain.id))

				// 2. Derive non-UTXO addresses (one device call per chain — unavoidable)
				const pubkeys: Array<{ caip: string; pubkey: string; chainId: string; symbol: string; networkId: string; sourcePubkey?: string; scriptType?: string; path?: string }> = []

				for (let i = 0; i < utxoPubKeyPaths.length; i++) {
					const xpub = xpubResults?.[i]?.xpub
					const c = utxoPubKeyPaths[i].chain
					if (xpub && !incompleteUtxoDerivation.has(c.id)) pubkeys.push({
						caip: c.caip,
						pubkey: utxoDiscoveryKey(xpub, utxoPubKeyPaths[i].scriptType),
						sourcePubkey: xpub,
						scriptType: utxoPubKeyPaths[i].scriptType,
						path: pathToBip32(utxoPubKeyPaths[i].path),
						chainId: c.id,
						symbol: c.symbol,
						networkId: c.networkId,
					})
				}

				// Merge cached UTXO keys, preserving nonstandard tracked paths — persisted
				// by the audit "track" action (addUtxoAccount). Device-scoped and never
				// written for passphrase wallets, so reading them here is hidden-safe.
				// Dedup by network and discovery key against freshly derived entries.
				{
					const utxoDevId = engine.getDeviceState().deviceId
					if (utxoDevId && liveSeedIdentity && !engine.isPassphraseWallet) {
						const utxoById = new Map(utxoChains.map(c => [c.id, c]))
						const seen = new Set(pubkeys.map(p => `${p.caip}:${p.pubkey}`))
						const derived = new Set(pubkeys.map(p => `${p.chainId}:${p.path}:${p.scriptType}`))
						for (const pk of getCachedPubkeys(utxoDevId)) {
							if (derived.has(`${pk.chainId}:${pk.path}:${pk.scriptType}`)) continue
							const c = utxoById.get(pk.chainId)
							if (!c || incompleteUtxoDerivation.has(c.id) || !pk.xpub || seen.has(`${c.caip}:${utxoDiscoveryKey(pk.xpub, pk.scriptType)}`)) continue
							pubkeys.push({ caip: c.caip, pubkey: utxoDiscoveryKey(pk.xpub, pk.scriptType), sourcePubkey: pk.xpub, chainId: c.id, symbol: c.symbol, networkId: c.networkId, path: pk.path, scriptType: pk.scriptType })
							seen.add(`${c.caip}:${utxoDiscoveryKey(pk.xpub, pk.scriptType)}`)
						}
					}
				}

				// Initialize EVM multi-address manager
				const evmChains = nonUtxoChains.filter(c => c.chainFamily === 'evm')
				const nonEvmChains = nonUtxoChains.filter(c => c.chainFamily !== 'evm')

				if (evmChains.length > 0 && !evmAddresses.isInitialized) {
					const evmT0 = Date.now()
					try { await progress.task('evm-addresses', () => evmAddresses.initialize(wallet)); console.log(`[getBalances] timing evm: ${Date.now() - evmT0}ms`) } catch (e: any) {
						console.warn('[getBalances] EVM addresses init failed:', e.message)
					}
				}

				// Managers now reflect the current seed — stamp it so the next
				// consumer (getBalance / buildTx / getBtcAccounts) can detect a
				// subsequent change even before another full getBalances runs.
				stampManagers(liveSeedIdentity)

				// Reset EVM balances before aggregation
				evmAddresses.resetBalances(undefined, loadT0)

				// Add N addresses × M EVM chains to pubkeys
				const evmPubkeyEntries = evmAddresses.getAllPubkeyEntries(evmChains)
				const evmAddressSet = new Set(evmAddresses.toAddressSet().addresses.map(a => a.address.toLowerCase()))
				for (const entry of evmPubkeyEntries) {
					pubkeys.push({ caip: entry.caip, pubkey: entry.pubkey, chainId: entry.chainId, symbol: entry.symbol, networkId: entry.networkId, path: pathToBip32(evmAddressPath(entry.addressIndex)) })
				}

				// Non-EVM, non-UTXO chains (cosmos, xrp, etc.) — skip hidden chains (e.g. zcash-shielded has dedicated RPC)
				const severalAccounts = new Set<string>() // coins with added accounts (chain-accounts.ts)
				console.log(`[getBalances] nonEvmChains to derive: ${nonEvmChains.filter(c => !c.hidden).map(c => c.id).join(', ')}`)
				for (const chain of nonEvmChains) {
					if (chain.hidden) continue
					const t0 = Date.now()
					try {
						// Shared derive (capability recording + { publicKey } fallback live
						// inside deriveChainAddress). null = firmware miss or empty result.
						const accounts = await progress.task(chain.id, () => deriveChainAccounts(wallet, chain, accountOwner(liveSeedIdentity)))
						const ms = Date.now() - t0
						for (const { address, path } of accounts) {
							console.log(`[getBalances] ${chain.id} address derived in ${ms}ms caip=${chain.caip}`)
							pubkeys.push({ caip: chain.caip, pubkey: address, chainId: chain.id, symbol: chain.symbol, networkId: chain.networkId, path })
						}
						if (accounts.length > 1) severalAccounts.add(chain.id)
					} catch (e: any) {
						console.warn(`[getBalances] ${chain.id} address THREW (${Date.now() - t0}ms): ${e.message}`)
					}
				}
				console.log(`[getBalances] pubkeys after nonEVM derivation: ${pubkeys.length} total (nonEVM added: ${pubkeys.filter(p => !['bitcoin','litecoin','dogecoin','bitcoincash','dash','digibyte','zcash'].includes(p.chainId) && !p.chainId.startsWith('evm')).length})`)

				// 3. Add ALL BTC xpubs from multi-account manager
				const btcChain = allChains.find(c => c.id === 'bitcoin')!
				const btcInventory = btcAccounts.balanceInventory(btcChain.caip)
				if (!btcInventory.complete) incompleteUtxoDerivation.add('bitcoin')
				let btcPubkeyEntries = btcInventory.entries

				// Fallback: if btcAccounts didn't initialize, try cached pubkeys from DB
				if (btcPubkeyEntries.length === 0) {
					const devId = engine.getDeviceState().deviceId
					if (devId && liveSeedIdentity && !engine.isPassphraseWallet) {
						const cachedPks = getCachedPubkeys(devId)
						const btcPks = cachedPks.filter(p => p.chainId === 'bitcoin' && p.xpub)
						if (btcPks.length > 0) {
							btcPubkeyEntries = btcPks.map(p => ({ caip: btcChain.caip, pubkey: p.xpub, scriptType: (p.scriptType || 'p2pkh') as any }))
							console.log(`[getBalances] BTC xpubs from cached_pubkeys DB fallback: ${btcPubkeyEntries.length}`)
						}
					}
				}

				// Track BTC entries separately for per-xpub balance update
				for (const entry of btcPubkeyEntries) {
					pubkeys.push({
						caip: entry.caip,
						pubkey: utxoDiscoveryKey(entry.pubkey, entry.scriptType),
						sourcePubkey: entry.pubkey,
						scriptType: entry.scriptType,
						chainId: 'bitcoin', symbol: 'BTC', networkId: btcChain.networkId,
					})
				}

				// Persist the derived inventory even when Pioneer is unavailable.
				const inventoryDeviceId = engine.getDeviceState().deviceId
				if (inventoryDeviceId && liveSeedIdentity && inventoryEpoch === activitySessionEpoch && inventoryWallet === engine.wallet && !engine.isPassphraseWallet) {
					for (const p of pubkeys) {
						const xpub = p.sourcePubkey || ''
						saveCachedPubkey(inventoryDeviceId, p.chainId, p.chainId === 'bitcoin' ? xpub : p.path || p.pubkey, xpub, xpub ? '' : p.pubkey, p.scriptType || '')
					}
				}

				// ── Address Book: mirror own-wallet addresses (R2) ──────────────
				// Fire-and-forget, fully guarded — must never break the balance path.
				// Runs here (not on 'ready') because addresses only exist once the
				// managers have derived them above. evmPubkeyEntries is the N×M
				// cartesian, so own EVM rows are stored one-per-network for the
				// exact-networkId Send picker (decision: own addresses are pickable).
				try {
					const abScope = getWalletDbScope()
					if (abScope && !engine.isPassphraseWallet) {
						const chainById = new Map(allChains.map(c => [c.id, c]))
						const own: OwnAddressSeed[] = []
						for (const e of evmPubkeyEntries) {
							own.push({
								address: e.pubkey, networkId: e.networkId, chainId: e.chainId, chainFamily: 'evm',
								symbol: e.symbol, addressIndex: e.addressIndex,
								derivationPath: `m/44'/60'/${e.addressIndex}'/0/0`,
								label: `${e.symbol} #${e.addressIndex}`,
							})
						}
						for (const m of btcAccounts.getAllXpubMeta()) {
							own.push({
								address: m.xpub, networkId: btcChain.networkId, chainId: 'bitcoin', chainFamily: 'utxo',
								symbol: 'BTC', scriptType: m.scriptType, addressIndex: m.accountIndex,
								derivationPath: 'm/' + m.path.map(n => n >= 0x80000000 ? `${n - 0x80000000}'` : `${n}`).join('/'),
								label: `BTC ${m.scriptType} #${m.accountIndex}`,
							})
						}
						for (const p of pubkeys) {
							const ch = chainById.get(p.chainId)
							if (!ch || ch.chainFamily === 'evm' || p.chainId === 'bitcoin') continue
							const isXpub = ch.chainFamily === 'utxo'
							const added = !isXpub && p.path ? ` #${accountNumber(ch, parseAccountPath(p.path)) ?? p.path}` : ''
							own.push({
								address: p.pubkey, networkId: p.networkId, chainId: p.chainId, chainFamily: ch.chainFamily,
								symbol: p.symbol, label: isXpub ? ownUtxoLabel(p.symbol, p.chainId, p.scriptType) : `My ${p.symbol}${added}`,
								...(added ? { derivationPath: p.path } : {}),
								...(isXpub ? { scriptType: p.scriptType, replacesLabel: `${p.symbol} (xpub)` } : {}),
							})
						}
						// The Zcash unified address the device already gave the sidecar, only when its viewing key is
						// this wallet's (the sidecar keeps the last loaded key, which may be another wallet's).
						const unified = ownZcashUnifiedAddress({
							cached: getCachedFvk(),
							remembered: engine.currentSeedEthAddress ? rememberedOrchardFvk(engine.currentSeedEthAddress) : null,
							networkId: chainById.get('zcash-shielded')?.networkId,
						})
						if (unified) own.push(unified)
						const insertedOwn = syncOwnAddressBook(abScope, own)
						if (insertedOwn > 0) { try { rpc.send['addressbook-changed']({}) } catch { /* webview not ready */ } }
					}
				} catch (e: any) {
					console.warn('[getBalances] addressbook own-sync failed:', e?.message)
				}

				console.log(`[getBalances] ${pubkeys.length} pubkeys (${btcPubkeyEntries.length} BTC xpubs) → chunked GetPortfolioBalances calls`)

				// Build networkId → chainId lookup for token grouping (lowercase keys — Pioneer may return different casing)
				const networkToChain = new Map<string, string>()
				for (const chain of allChains) {
					if (!chain.networkId) continue
					// Non-hidden chains take priority (zcash vs zcash-shielded share the same networkId)
					if (chain.hidden && networkToChain.has(chain.networkId.toLowerCase())) continue
					networkToChain.set(chain.networkId.toLowerCase(), chain.id)
				}

				// 3. Chunked API calls — GetPortfolioBalances returns natives + tokens in one flat array
				const results: ChainBalance[] = []
				try {
					if (!pioneer) throw (pioneerInitError || new Error('Pioneer client not available'))
					const customContracts: PortfolioExtraContract[] = (bitcoinOnly ? [] : getCustomTokens()).map(ct => ({
						networkId: ct.networkId,
						contractAddress: ct.contractAddress,
						decimals: ct.decimals,
						symbol: ct.symbol,
						name: ct.name,
						icon: ct.iconUrl,
					}))
					const swapDestinationContracts: PortfolioExtraContract[] = []
					// Post-swap reconcile: for a just-received EVM token (swap output),
					// force Pioneer to do a direct on-chain balanceOf via extraContracts —
					// the indexed (Zerion) source lags a few blocks after a swap and can
					// return a stale pre-swap balance marked fresh, which would persist.
					const discoveryLookup = discoveryAssetData as unknown as Record<string, { symbol?: string; name?: string; icon?: string; decimals?: number }>
					for (const destCaip of swapDestCaips) {
						const m = /^(eip155:\d+)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(destCaip)
						if (!m) continue
						const [, destNetworkId, destContract] = m
						const matchingCustom = customContracts.find(c =>
							c.networkId.toLowerCase() === destNetworkId.toLowerCase() &&
							c.contractAddress.toLowerCase() === destContract.toLowerCase()
						)
						const entry = discoveryLookup[destCaip] || discoveryLookup[destCaip.toLowerCase()]
						let decimals: number | undefined = typeof entry?.decimals === 'number' ? entry.decimals : matchingCustom?.decimals
						let symbol = entry?.symbol || matchingCustom?.symbol
						let name = entry?.name || matchingCustom?.name
						if (decimals === undefined) {
							// Discovery gap — fall back to a previously cached row for this token
							// (even a stale balance carries the correct on-chain decimals).
							try {
								const cachedForDecimals = getCachedBalances(engine.getDeviceState().deviceId || 'unknown')
								for (const cb of cachedForDecimals?.balances || []) {
									const tok = cb.tokens?.find(t => t.caip?.toLowerCase() === destCaip.toLowerCase())
									if (typeof tok?.decimals === 'number') {
										decimals = tok.decimals
										symbol = symbol || tok.symbol
										name = name || tok.name
										break
									}
								}
							} catch { /* fall through */ }
						}
						if (decimals === undefined) {
							console.warn(`[getBalances] Post-swap reconcile: unknown decimals for ${destCaip} — skipping extraContracts entry`)
							continue
						}
						console.log(`[getBalances] Post-swap reconcile: forcing on-chain balanceOf for ${symbol || destContract} (${destCaip})`)
						swapDestinationContracts.push({
							networkId: destNetworkId,
							contractAddress: destContract,
							decimals,
							symbol,
							name,
							icon: entry?.icon || matchingCustom?.icon,
						})
					}
					// Pioneer processes at most 20 extra contracts. Swap outputs must
					// stay ahead of the user's custom-token list or the reconciliation
					// request can be silently truncated.
					const extraContracts = prioritizeExtraContracts(swapDestinationContracts, customContracts)
					// Self-host: when a BTC node is active, BTC balances come from the
					// node (below), NOT Pioneer — so exclude BTC xpubs from the Pioneer
					// chunk. Non-BTC chains + price still use Pioneer. kind==='pioneer'
					// (the default) leaves this byte-identical.
					const btcBackend = getBtcBackend()
					const useNodeForBtc = btcBackend.kind !== 'pioneer' && btcPubkeyEntries.length > 0
					const pubkeysForPioneer = useNodeForBtc ? pubkeys.filter(p => p.chainId !== 'bitcoin') : pubkeys
					const pubkeyChunks = chunkArray(pubkeysForPioneer, PIONEER_PORTFOLIO_CHUNK_SIZE)
					progress.phase('balances', pubkeysForPioneer.length)
                    const chunkResults = pubkeyChunks.length === 0 ? [] : await withTimeout(
						mapWithConcurrency(pubkeyChunks, PIONEER_PORTFOLIO_MAX_CONCURRENCY, async (chunk, i) => progress.task(`batch-${i+1}`, async () => {
							assertServerCurrent()
							// Opt the dashboard refresh into the server's Zerion DeFi merge. The
							// gateway serves its PostgreSQL-backed demand cache; misses degrade to
							// [] without blocking balances. Pre-v1.4
							// servers ignore the field and return the legacy shape unchanged.
							const chunkBody: any = { pubkeys: chunk.map(p => ({ caip: p.caip, pubkey: p.pubkey })), ...DEFI_REQUEST, ...providerRefresh }
							if (extraContracts.length > 0) chunkBody.extraContracts = extraContracts
							try {
								let resp: any
								try {
									resp = await withTimeout(
										pioneer.GetPortfolioBalances(chunkBody, { forceRefresh }),
										PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS,
										`GetPortfolioBalances chunk ${i + 1}/${pubkeyChunks.length}`
									)
								} catch (err: any) {
									assertServerCurrent()
									if (!extraContracts.length || !isExtraContractsSchemaError(err)) throw err
									console.warn('[getBalances] Pioneer rejected extraContracts; retrying portfolio chunk without custom tokens')
									resp = await withTimeout(
										pioneer.GetPortfolioBalances(
											{ pubkeys: chunkBody.pubkeys, ...DEFI_REQUEST, ...providerRefresh },
											{ forceRefresh }
										),
										PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS,
										`GetPortfolioBalances chunk ${i + 1}/${pubkeyChunks.length}`
									)
								}
								const { entries, meta, defiPositions } = unwrapPortfolioResponse(resp)
								return { entries, meta, defiPositions, error: null as string | null, failed: null as typeof chunk | null }
							} catch (err: any) {
								const sampleChains = chunk.map((p: any) => String(p.caip || '').split('/')[0]).join(', ')
								const error = getPioneerPortfolioErrorMessage(err)
								console.warn(`[getBalances] Portfolio chunk ${i + 1}/${pubkeyChunks.length} failed (${sampleChains}):`, error)
								if (chunk.length === 1) {
									return { entries: [] as any[], meta: null as PortfolioMeta | null, defiPositions: null as ServerDefiPosition[] | null, error, failed: chunk }
								}
								// One sick chain (or a 503 on the whole request) must not brand all 8
								// chains in the chunk degraded — that's what made the banner list 14
								// chains for ~3 real faults. Re-ask per pubkey so the blame lands on
								// the chains that actually failed. One extra round, only on failure.
								// ponytail: retried without extraContracts — the retry exists to
								// attribute the failure and salvage native balances, not custom tokens.
								const singles = await Promise.all(chunk.map(async (p: any) => {
									try {
										assertServerCurrent()
										const resp = await withTimeout(
											pioneer.GetPortfolioBalances({ pubkeys: [{ caip: p.caip, pubkey: p.pubkey }], ...DEFI_REQUEST, ...providerRefresh }, { forceRefresh }),
											PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS,
											`GetPortfolioBalances retry ${p.caip}`
										)
										return { p, ...unwrapPortfolioResponse(resp), bad: false }
									} catch (e: any) {
										console.warn(`[getBalances] Per-chain retry failed for ${p.caip}:`, getPioneerPortfolioErrorMessage(e))
										return { p, entries: [] as any[], meta: null as PortfolioMeta | null, defiPositions: null as ServerDefiPosition[] | null, bad: true }
									}
								}))
								const failed = singles.filter(s => s.bad).map(s => s.p)
								console.warn(`[getBalances] Chunk ${i + 1} split-retry: ${chunk.length - failed.length}/${chunk.length} recovered`)
								return {
									entries: singles.flatMap(s => s.entries),
									meta: mergeMetas(singles.map(s => s.meta).filter(Boolean) as PortfolioMeta[]),
									defiPositions: singles.flatMap(s => s.defiPositions || []),
									error: failed.length > 0 ? error : null,
									failed,
								}
							}
						}, chunk.length, result => result.failed?.length ?? 0)),
						PIONEER_PORTFOLIO_TOTAL_TIMEOUT_MS,
						'GetPortfolioBalances chunks'
					)
					assertServerCurrent()
					progress.phase('finalizing')
					const failedChunkCount = chunkResults.filter(r => r.error).length
					// effectivePubkeys: pubkeys whose chunk succeeded — exclude failed chunks from verified updates
					let effectivePubkeys = pubkeys
					if (failedChunkCount > 0) {
						const succeeded = pubkeyChunks.length - failedChunkCount
						console.warn(`[getBalances] Partial portfolio response: ${succeeded}/${pubkeyChunks.length} chunks succeeded — failed balances remain unverified`)
						for (let i = 0; i < chunkResults.length; i++) {
							if (chunkResults[i].error) {
								const chains = (chunkResults[i].failed ?? pubkeyChunks[i]).map((p: any) => p.chainId || String(p.caip).split(':')[0]).join(', ')
								console.warn(`[getBalances] Chunk ${i + 1} failed — excluded chains: ${chains}`)
							}
						}
						if (pubkeyChunks.length > 0 && failedChunkCount === pubkeyChunks.length) {
							throw new Error(`All ${pubkeyChunks.length} portfolio chunks failed`)
						}
						// Key by caip:pubkey so a failed Hyperliquid entry (which shares the
						// ETH address as pubkey) doesn't exclude all other EVM chains.
						const failedPubkeySet = new Set<string>()
						for (let i = 0; i < chunkResults.length; i++) {
							if (chunkResults[i].error) {
								// `failed` is the per-chain retry's verdict — only the pubkeys that
								// failed twice. Absent (single-pubkey chunk / older path) → whole chunk.
								for (const p of (chunkResults[i].failed ?? pubkeyChunks[i])) failedPubkeySet.add(`${p.caip}:${p.pubkey}`)
							}
						}
						effectivePubkeys = pubkeys.filter(p => !failedPubkeySet.has(`${p.caip}:${p.pubkey}`))
					}
					// failedPubkeySet used below to gate DB writes — results always use all pubkeys
					// so chains from failed chunks still appear (with 0) rather than vanishing entirely.
					const failedPubkeySetForDb = new Set(
						effectivePubkeys.length < pubkeys.length
							? pubkeys.filter(p => !effectivePubkeys.includes(p)).map(p => `${p.caip}:${p.pubkey}`)
							: []
					)
					for (let i = 0; i < chunkResults.length; i++) {
						const meta = chunkResults[i].meta
						if (meta?.degraded || meta?.failures?.length || meta?.staleChains?.length) {
							for (const p of pubkeyChunks[i]) {
								if ((p.chainId === 'bitcoin' || utxoChains.some(c => c.id === p.chainId)) && utxoNetworkFault(p.caip, meta)) {
									failedPubkeySetForDb.add(`${p.caip}:${p.pubkey}`)
								}
							}
						}
					}
					console.log(`[getBalances] effectivePubkeys: ${effectivePubkeys.length}/${pubkeys.length} — chains: ${[...new Set(effectivePubkeys.map(p => p.chainId))].join(', ')}`)
					const allEntries = chunkResults.flatMap(r => r.entries)
					// A completed SPL swap can beat Pioneer's portfolio indexer by
					// several seconds. Query the mint directly on Solana so the first
					// post-swap refresh can prove the output exists instead of briefly
					// presenting "source gone, destination missing".
					const directlyConfirmedAssetsByChain = new Map<string, Set<string>>()
					// A swap pays out to the coin's own address: with several accounts, only that account's entry is replaced.
					const ofAccount = (entry: any, owner: string) => !severalAccounts.has('solana') || entry?.pubkey === owner || entry?.address === owner
					for (const destCaip of swapDestCaips) {
						// Native SOL has no mint, so the SPL branch below skipped it entirely and a
						// swap INTO SOL got no direct confirmation at all — it waited on Pioneer's
						// indexer and kept showing the pre-swap balance across refreshes.
						const nativeMatch = /^(solana:[^/]+)\/slip44:501$/i.exec(destCaip)
						if (nativeMatch) {
							const [, nativeNetworkId] = nativeMatch
							const nativeOwner = pubkeys.find(p => p.chainId === 'solana')?.pubkey
							if (!nativeOwner) continue
							try {
								const { getSolanaNativeBalance } = await import('./solana-token')
								const direct = await getSolanaNativeBalance(nativeOwner, getSetting('solana_rpc_endpoint') || undefined)
								// Pioneer lowercases Solana network ids in its responses while the vault
								// derives them mixed-case, so this comparison MUST fold case or the entry
								// never matches and the freshly-read balance is silently dropped.
								const existing = allEntries.find((entry: any) => {
									const entryCaip = String(entry?.caip || '')
									if (!/\/slip44:501$/i.test(entryCaip)) return false
									const entryNet = String(entry?.networkId || entryCaip.split('/')[0])
									return entryNet.toLowerCase() === nativeNetworkId.toLowerCase() && ofAccount(entry, nativeOwner)
								})
								const directAmount = Number.parseFloat(direct.amount)
								const priceUsd = Number(existing?.priceUsd ?? 0) || 0
								if (existing) Object.assign(existing, { balance: direct.amount, decimals: direct.decimals, valueUsd: directAmount * priceUsd })
								const confirmedNative = directlyConfirmedAssetsByChain.get('solana') || new Set<string>()
								confirmedNative.add(destCaip)
								directlyConfirmedAssetsByChain.set('solana', confirmedNative)
								console.log(`[getBalances] Post-swap reconcile: direct SOL balance ${direct.amount}`)
							} catch (e: any) {
								console.warn(`[getBalances] Direct SOL balance lookup failed: ${e?.message || e}`)
							}
							continue
						}
						const match = /^(solana:[^/]+)\/(?:token|spl):([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(destCaip)
						if (!match) continue
						const [, networkId, mint] = match
						const owner = pubkeys.find(p => p.chainId === 'solana')?.pubkey
						if (!owner) continue
						try {
							const { getSolanaTokenBalance } = await import('./solana-token')
							const direct = await getSolanaTokenBalance(
								owner,
								mint,
								getSetting('solana_rpc_endpoint') || undefined,
							)
							const directAmount = Number.parseFloat(direct.amount)
							const existing = allEntries.find((entry: any) => {
								const entryCaip = String(entry?.caip || '')
								const entryMint = /\/(?:token|spl):([^/]+)$/.exec(entryCaip)?.[1]
									|| String(entry?.contract || entry?.contractAddress || '')
								return entryMint === mint
									&& String(entry?.networkId || entryCaip.split('/')[0]).toLowerCase() === networkId.toLowerCase() && ofAccount(entry, owner)
							})
							const catalogEntry = discoveryLookup[destCaip]
								|| discoveryLookup[destCaip.replace('/spl:', '/token:')]
							const existingAmount = Number.parseFloat(String(existing?.balance ?? '0')) || 0
							const priceUsd = Number(existing?.priceUsd ?? 0) || 0
							const directEntry = {
								...(existing || {}),
								caip: destCaip,
								networkId,
								pubkey: owner,
								address: owner,
								contract: mint,
								type: 'token',
								symbol: existing?.symbol || catalogEntry?.symbol || `${mint.slice(0, 4)}…${mint.slice(-4)}`,
								name: existing?.name || catalogEntry?.name || 'SPL Token',
								icon: existing?.icon || catalogEntry?.icon,
								decimals: direct.decimals,
								balance: direct.amount,
								priceUsd,
								valueUsd: directAmount * priceUsd,
							}
							if (existing) Object.assign(existing, directEntry)
							else allEntries.push(directEntry)
							const confirmed = directlyConfirmedAssetsByChain.get('solana') || new Set<string>()
							confirmed.add(destCaip)
							directlyConfirmedAssetsByChain.set('solana', confirmed)
							console.log(`[getBalances] Post-swap reconcile: direct SPL ${directEntry.symbol} balance=${direct.amount}`)
							if (existingAmount > directAmount) {
								console.warn(`[getBalances] Direct SPL balance is below indexed balance (${directAmount} < ${existingAmount}); direct chain value wins`)
							}
						} catch (e: any) {
							console.warn(`[getBalances] Post-swap SPL reconcile failed for ${destCaip}:`, e?.message)
						}
					}
					// Self-host: BTC balances from the node, produced in Pioneer's entry shape
					// so the BTC loop below processes them identically. Price still via Pioneer
					// (GetMarketInfo — price isn't node data). A node failure for an xpub is
					// marked failed so its stale cached balance isn't overwritten with 0.
					if (useNodeForBtc) {
						let btcPriceUsd = 0
						try {
							const mi: any = await withTimeout(pioneer.GetMarketInfo([btcChain.caip]), PIONEER_TIMEOUT_MS, 'GetMarketInfo(BTC)')
							btcPriceUsd = marketPriceUsd(mi)
						} catch (e: any) { console.warn('[getBalances] BTC price fetch failed (USD may show 0):', e?.message) }
						for (const e of btcPubkeyEntries) {
							const queryPubkey = utxoDiscoveryKey(e.pubkey, e.scriptType)
							try {
								const utxos = await btcBackend.listUnspent({ network: btcChain.networkId, xpub: e.pubkey, scriptType: e.scriptType })
								const sats = utxos.reduce((sum, u) => sum + u.value, 0)
								const btc = sats / 1e8
								allEntries.push({ caip: btcChain.caip, pubkey: queryPubkey, chainId: 'bitcoin', networkId: btcChain.networkId, symbol: 'BTC', type: 'native', balance: btc.toFixed(8), valueUsd: btc * btcPriceUsd, address: undefined })
							} catch (err: any) {
								failedPubkeySetForDb.add(`${btcChain.caip}:${queryPubkey}`)
								console.warn(`[getBalances] self-host node BTC balance failed for ${e.pubkey.slice(0, 16)}…: ${err?.message}`)
							}
						}
						console.log(`[getBalances] BTC via self-host node (${btcBackend.kind}): ${btcPubkeyEntries.length} xpub(s), price $${btcPriceUsd}`)
					}
					const portfolioMeta = mergeMetas(chunkResults.map(r => r.meta).filter(Boolean) as PortfolioMeta[])
					// A degraded chunk without mapped failures still represents an error
					// for its requested chains. It must not become an "all clear".
					const providerDegradedChainIds = new Set<string>()
					for (let i = 0; i < chunkResults.length; i++) {
						const meta = chunkResults[i].meta
						if (meta?.degraded && !meta.failures?.length && !meta.staleChains?.length) {
							for (const pubkey of pubkeyChunks[i]) providerDegradedChainIds.add(pubkey.chainId)
						}
					}

					// Aggregate server-merged DeFi positions across chunks and group by
					// chainId. The networkId on each position (eip155:N) maps cleanly
					// into the existing networkToChain table; positions on networks the
					// vault doesn't know about are dropped on the floor with a log.
					// NOTE: we deliberately do NOT suppress wallet tokens that share a
					// contract with a position's `tokens[]`. Those are the protocol's
					// *underlyings* (e.g. an LP's WETH, or the native-ETH zero address),
					// not wallet-held duplicates, and the server sends no position type
					// to tell an app-token (stETH = the position) from a contract/LP
					// position. Address-only suppression hid real, sendable balances, so
					// DeFi is purely additive: own panel + folded USD.
					// Pioneer chunks pubkeys, and one EVM address is reused across every
					// EVM chain (Account #0 on Ethereum, Optimism, Base, Arbitrum, …), so
					// it lands in multiple chunks. Each chunk response carries the FULL
					// DeFi list for that address, so flat-merging would add every position
					// once per chunk that contained the pubkey. Dedupe by
					// (pubkey, protocol, networkId) — first occurrence wins — before grouping.
					const rawDefiPositions: ServerDefiPosition[] = chunkResults.flatMap(r => r.defiPositions || [])
					const allDefiPositions: ServerDefiPosition[] = []
					const seenDefiKey = new Set<string>()
					for (const sp of rawDefiPositions) {
						const key = `${String(sp.pubkey || '').toLowerCase()}|${sp.protocol || ''}|${(sp.networkId || '').toLowerCase()}|${sp.groupId || ''}`
						if (seenDefiKey.has(key)) continue
						seenDefiKey.add(key)
						allDefiPositions.push(sp)
					}
					if (rawDefiPositions.length !== allDefiPositions.length) {
						console.log(`[getBalances] DeFi dedup: ${rawDefiPositions.length} raw → ${allDefiPositions.length} unique (chunked duplicates collapsed)`)
					}
					const defiByChain = new Map<string, DefiPosition[]>()
					const defiByChainAndOwner = new Map<string, Map<string, DefiPosition[]>>()
					let droppedDefi = 0
					for (const sp of allDefiPositions) {
						const networkId = (sp.networkId || '').toLowerCase()
						const chainId = networkId ? (networkToChain.get(networkId) || null) : null
						if (!chainId) { droppedDefi++; continue }
						const ownerAddr = String(sp.pubkey || '').toLowerCase()
						const dp = mapServerDefiPosition(sp)
						// Chain-level (dashboard chain row)
						const chainList = defiByChain.get(chainId) || []
						chainList.push(dp)
						defiByChain.set(chainId, chainList)
						// Owner-level (per-account drilldown)
						if (ownerAddr) {
							let perOwner = defiByChainAndOwner.get(chainId)
							if (!perOwner) { perOwner = new Map(); defiByChainAndOwner.set(chainId, perOwner) }
							const list = perOwner.get(ownerAddr) || []
							list.push(dp)
							perOwner.set(ownerAddr, list)
						}
					}
					if (allDefiPositions.length > 0) {
						console.log(`[getBalances] DeFi: ${allDefiPositions.length} positions across ${defiByChain.size} chain(s)${droppedDefi ? ` (${droppedDefi} dropped: unknown networkId)` : ''}`)
					}

					assertServerCurrent()
					console.log(`[getBalances] GetPortfolioBalances response: ${allEntries.length} entries`)
					// Classify entries into natives vs tokens (shared isTokenEntry)
					const pureNatives: any[] = []
					const tokenEntries: any[] = []
					for (const entry of allEntries) {
						if (isTokenEntry(entry)) tokenEntries.push(entry)
						else pureNatives.push(entry)
					}

					console.log(`[getBalances] After classification: ${pureNatives.length} natives, ${tokenEntries.length} tokens`)

					// Log Solana-specific entries for debugging
					const solanaEntries = allEntries.filter((d: any) => d.caip?.includes('solana') || d.networkId?.includes('solana'))
					console.log(`[getBalances] Solana entries from Pioneer: ${solanaEntries.length}`)
					for (const s of solanaEntries) console.log(`  SOL: caip=${s.caip}, type=${s.type}, symbol=${s.symbol}, balance=${s.balance}, usd=${s.valueUsd}, networkId=${s.networkId}, contract=${s.contract}`)

					// Group tokens by their parent chain (via networkId or CAIP prefix)
					// Also log the networkToChain map so we can audit matching
					console.log(`[getBalances] networkToChain map (${networkToChain.size} entries): ${JSON.stringify(Object.fromEntries(networkToChain))}`)

					const tokensByChainId = new Map<string, TokenBalance[]>()
					const evmTokensByOwner = new Map<string, TokenBalance[]>()
					let tokensSkippedZero = 0, tokensSkippedNoChain = 0, tokensGrouped = 0
					// Dedup by (caip, ownerAddress) before accumulation so Pioneer returning the same
					// token multiple times for the same address doesn't inflate the balance.
					const incompleteTokenChains = new Set<string>()
					for (const f of portfolioMeta.quietTokenFailures ?? []) {
						const parent = networkToChain.get(f.caip.split('/')[0].toLowerCase())
						if (parent) incompleteTokenChains.add(parent)
					}
					// A failed chunk must not turn a multi-owner request into an apparent single-owner request.
					const ownersByChain = new Map<string, string[]>()
					for (const pk of pubkeys) {
						const owners = ownersByChain.get(pk.chainId) ?? []
						owners.push(pk.pubkey)
						ownersByChain.set(pk.chainId, owners)
					}
					const seenByOwnerCaip = new Set<string>()
					for (const tok of tokenEntries) {
						const tokNetworkId = String(tok.networkId || '').toLowerCase()
						const caipPrefix = String(tok.caip || '').split('/')[0].toLowerCase()
						const parentChainId = networkToChain.get(caipPrefix) || networkToChain.get(tokNetworkId)
						if (!parentChainId) { tokensSkippedNoChain++; continue }
						const ownerAddr = requestedTokenOwner(tok, ownersByChain.get(parentChainId) ?? [])
						const bal = Number(tok.balance)
						if (!ownerAddr || networkToChain.get(caipPrefix) !== parentChainId || (tokNetworkId && tokNetworkId !== caipPrefix && networkToChain.get(tokNetworkId) !== parentChainId)
							|| tok.balance == null || !String(tok.balance).trim() || !Number.isFinite(bal) || bal < 0) {
							incompleteTokenChains.add(parentChainId)
							continue
						}
						const token = parseTokenEntry(tok)
						const caipNorm = normalizeAssetCaip(token.caip)
						const ownerCaipKey = caipNorm + '|' + ownerAddr
						if (bal === 0 || seenByOwnerCaip.has(ownerCaipKey)) { tokensSkippedZero++; continue }
						seenByOwnerCaip.add(ownerCaipKey)
						const existing = tokensByChainId.get(parentChainId) || []
						existing.push(token)
						tokensByChainId.set(parentChainId, existing)

						const ownerAddress = ownerAddr
						if (ownerAddress && (evmAddressSet.has(ownerAddress) || severalAccounts.has(parentChainId))) {
							const ownerKey = `${parentChainId}:${ownerAddress}`
							const ownerTokens = evmTokensByOwner.get(ownerKey) || []
							ownerTokens.push(token)
							evmTokensByOwner.set(ownerKey, ownerTokens)
						}
						tokensGrouped++
					}

					console.debug(`[getBalances] Token grouping: ${tokensGrouped} grouped, ${tokensSkippedZero} skipped (zero bal), ${tokensSkippedNoChain} DROPPED (no parent chain)`)

					// Deduplicate tokens within each chain (shared dedupeTokensByCaip).
					for (const [chainId, chainTokens] of tokensByChainId) {
						const deduped = dedupeTokensByCaip(chainTokens)
						if (deduped.length < chainTokens.length) {
							console.debug(`[getBalances] Deduped ${chainId}: ${chainTokens.length} → ${deduped.length} tokens`)
							tokensByChainId.set(chainId, deduped)
						}
					}

					// EVM AssetPage shows per-address tokens from evmTokensByOwner, not tokensByChainId.
					// Pioneer returns the same token multiple times per address — dedup that map too.
					for (const [ownerKey, ownerTokens] of evmTokensByOwner) {
						const deduped = dedupeTokensByCaip(ownerTokens)
						if (deduped.length < ownerTokens.length) {
							console.debug(`[getBalances] Deduped owner ${ownerKey}: ${ownerTokens.length} → ${deduped.length} tokens`)
							evmTokensByOwner.set(ownerKey, deduped)
						}
					}

					// Aggregate BTC entries into one ChainBalance + update per-xpub balances
					let btcSelectedAddress = '' // address from the user's selected script type
					let btcFallbackAddress = '' // first address from any xpub (fallback)
					const btcResponses = confirmedPortfolioNativeMatches(
						pubkeys.filter(p => p.chainId === 'bitcoin').map(p => ({ ...p, path: p.path || '', scriptType: p.scriptType || '' })),
						pureNatives,
						failedPubkeySetForDb,
						btcInventory.complete,
					)

					// Aggregate EVM entries per-chain (sum across address indices)
					const evmChainAgg = new Map<string, { balance: number; usd: number; address: string; symbol: string }>()

					const selectedXpubStr = btcAccounts.getSelectedXpub()?.xpub
					for (const entry of pubkeys) {
						const isFailedEntry = failedPubkeySetForDb.has(`${entry.caip}:${entry.pubkey}`)
						if (entry.chainId === 'bitcoin') {
							const sourceXpub = entry.sourcePubkey || unwrapUtxoDiscoveryKey(entry.pubkey)
							// Find the Pioneer response for this xpub
							if (!btcResponses.confirmed) continue
							const match = btcResponses.matches.get(entry.pubkey)
							const usd = Number(match?.valueUsd ?? 0)
							// Prefer address from user's selected xpub type for display + swaps
							if (match?.address) {
								if (!btcFallbackAddress) btcFallbackAddress = match.address
								if (selectedXpubStr && sourceXpub === selectedXpubStr) btcSelectedAddress = match.address
							}
							// Update per-xpub balance in BtcAccountManager + persist to cache.
							// PRIVACY: Skip DB write for hidden passphrase wallets.
							// Skip if this entry came from a failed chunk (don't persist zeros).
							const xpubBal = String(match?.balance ?? '0')
							if (match && !isFailedEntry) {
								btcAccounts.updateXpubBalance(sourceXpub, xpubBal, usd)
								try {
									const devId = engine.getDeviceState().deviceId
									// force=true: Pioneer responded for this xpub — write even if balance is 0 to clear stale cache
									if (devId && !engine.isPassphraseWallet) saveCachedPubkey(devId, 'bitcoin', sourceXpub, sourceXpub, match?.address || '', entry.scriptType || '', xpubBal, usd, true)
								} catch { /* non-fatal */ }
							}
							continue
						}

						// EVM multi-address: aggregate per-chain and keep per-address chain balances
						if (evmAddressSet.has(entry.pubkey.toLowerCase())) {
							const match = pureNatives.find((d: any) => d.caip === entry.caip && d.pubkey === entry.pubkey)
								|| pureNatives.find((d: any) => d.caip === entry.caip && d.address?.toLowerCase() === entry.pubkey.toLowerCase())
							const bal = parseFloat(String(match?.balance ?? '0'))
							const usd = Number(match?.valueUsd ?? 0)
							const ownerLower = entry.pubkey.toLowerCase()
							const ownerDefiPositions = defiByChainAndOwner.get(entry.chainId)?.get(ownerLower)
							const entryTokens = evmTokensByOwner.get(`${entry.chainId}:${ownerLower}`) || []
							const entryTokenUsd = entryTokens.reduce((sum, t) => sum + t.balanceUsd, 0)
							const ownerDefiUsd = ownerDefiPositions?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0
							const ownerChunkIndex = pubkeyChunks.findIndex(chunk => chunk.some(p => p.caip === entry.caip && p.pubkey.toLowerCase() === ownerLower))
							const ownerChunk = chunkResults[ownerChunkIndex]
							const ownerRows = (ownerChunk?.entries || []).filter((row: any) => String(row.caip || '').split('/')[0].toLowerCase() === entry.caip.split('/')[0].toLowerCase()
								&& String(row.pubkey || row.address || '').toLowerCase() === ownerLower)
							const ownerMeta = providerRefresh.providerRefreshPolicy === 'cache-only' && portfolioObservedAt(ownerRows, readStartedAt) === undefined
								? { ...ownerChunk?.meta, staleChains: [...(ownerChunk?.meta?.staleChains || []), { caip: entry.caip }] }
								: ownerChunk?.meta
							evmAddresses.setAddressChainBalance(entry.pubkey, entry.chainId, {
								...ownerPortfolioConfidence(ownerChunk?.entries || [], entry.pubkey, entry.caip, ownerMeta, loadT0),
								chainId: entry.chainId,
								symbol: entry.symbol,
								balance: bal > 0 ? bal.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : '0',
								balanceUsd: usd + entryTokenUsd + ownerDefiUsd,
								nativeBalanceUsd: usd,
								tokens: entryTokens.length > 0 ? entryTokens : undefined,
								defiPositions: ownerDefiPositions && ownerDefiPositions.length > 0 ? ownerDefiPositions : undefined,
							})
							// Accumulate per-chain totals
							const existing = evmChainAgg.get(entry.chainId)
							if (existing) {
								existing.balance += bal
								existing.usd += usd
								// Keep the selected index address as display address
								const selectedAddr = evmAddresses.getSelectedAddress()
								if (selectedAddr && entry.pubkey.toLowerCase() === selectedAddr.address.toLowerCase()) {
									existing.address = entry.pubkey
								}
							} else {
								evmChainAgg.set(entry.chainId, { balance: bal, usd, address: entry.pubkey, symbol: entry.symbol })
							}
							continue
						}

						if (utxoChains.some(c => c.id === entry.chainId) || severalAccounts.has(entry.chainId)) continue

						// Match by CAIP, then by networkId prefix (handles slip44 vs native CAIP variants),
						// then pubkey, then address field (Pioneer may use either)
						const entryNetwork = entry.caip.split('/')[0] // e.g. "tron:0x2b6653dc"
						const match = pureNatives.find((d: any) => d.caip === entry.caip)
							|| pureNatives.find((d: any) => d.caip && d.caip.split('/')[0] === entryNetwork)
							|| pureNatives.find((d: any) => d.pubkey === entry.pubkey)
							|| pureNatives.find((d: any) => d.address === entry.pubkey)
						const chainTokens = tokensByChainId.get(entry.chainId)
						// Sum token USD values into the chain total
						const tokenUsdTotal = chainTokens?.reduce((sum, t) => sum + t.balanceUsd, 0) || 0
						const nativeUsd = Number(match?.valueUsd ?? 0)
						// Non-EVM DeFi (e.g. Solana Meteora positions) folds in like EVM's.
						const chainDefi = defiByChain.get(entry.chainId)
						const defiUsdTotal = chainDefi?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0
						results.push({
							chainId: entry.chainId, symbol: entry.symbol,
							balance: String(match?.balance ?? '0'),
							balanceUsd: nativeUsd + tokenUsdTotal + defiUsdTotal,
							nativeBalanceUsd: nativeUsd,
							address: match?.address || entry.pubkey,
							tokens: chainTokens && chainTokens.length > 0 ? chainTokens : undefined,
							defiPositions: chainDefi && chainDefi.length > 0 ? chainDefi : undefined,
							...(nonEvmChains.some(c => c.id === entry.chainId && hasPathAccounts(c)) ? { breakdown: [] } : {}),
						})
					}

					// Use the exact same owner set validation and integer totals as Audit.
					const incompleteUtxo = new Set(incompleteUtxoDerivation)
					for (const { id: chainId, symbol } of utxoChains) {
						const keys = pubkeys.filter(p => p.chainId === chainId).map(p => ({ ...p, path: p.path || '', scriptType: p.scriptType || '' }))
						const { aggregate } = confirmedPortfolioNativeMatches(keys, pureNatives, failedPubkeySetForDb)
						if (!aggregate || incompleteUtxo.has(chainId)) {
							incompleteUtxo.add(chainId)
							continue
						}
						const chainTokens = tokensByChainId.get(chainId)
						const tokenUsdTotal = chainTokens?.reduce((sum, t) => sum + t.balanceUsd, 0) || 0
						results.push({
							chainId, symbol, balance: aggregate.balance,
							balanceUsd: aggregate.usd + tokenUsdTotal, nativeBalanceUsd: aggregate.usd,
							address: aggregate.address || keys[0].pubkey, breakdown: aggregate.breakdown,
							tokens: chainTokens && chainTokens.length > 0 ? chainTokens : undefined,
						})
					}

					// Push aggregated EVM chain entries
					for (const [chainId, agg] of evmChainAgg) {
						const chainTokens = tokensByChainId.get(chainId)
						const tokenUsdTotal = chainTokens?.reduce((sum, t) => sum + t.balanceUsd, 0) || 0
						const chainDefi = defiByChain.get(chainId)
						const defiUsdTotal = chainDefi?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0
						results.push({
							chainId,
							symbol: agg.symbol,
							balance: agg.balance > 0 ? agg.balance.toFixed(18).replace(/0+$/, '').replace(/\.$/, '') : '0',
							// Chain total folds DeFi in so the dashboard $ keeps parity
							// with the indexed Zerion position total. Wallet tokens are no longer
							// suppressed, so a wallet-held app-token (e.g. stETH) that the
							// position also reports can double-count — accepted as the
							// lesser evil vs hiding sendable balances (see note above).
							balanceUsd: agg.usd + tokenUsdTotal + defiUsdTotal,
							nativeBalanceUsd: agg.usd,
							address: agg.address,
							tokens: chainTokens && chainTokens.length > 0 ? chainTokens : undefined,
							defiPositions: chainDefi && chainDefi.length > 0 ? chainDefi : undefined,
						})
					}

					// Push one aggregated BTC entry — use selected xpub's address so swaps/display match user's chosen script type
					if (btcResponses.aggregate) {
						const btcAddress = btcSelectedAddress || btcFallbackAddress
						results.push({
							chainId: 'bitcoin', symbol: 'BTC',
							balance: btcResponses.aggregate.balance,
							balanceUsd: btcResponses.aggregate.usd,
							nativeBalanceUsd: btcResponses.aggregate.usd,
							address: btcAddress || btcAccounts.getSelectedXpub()?.xpub || btcPubkeyEntries[0]?.pubkey || '',
						})
					}

					// Attach shielded ZEC as a synthetic token under native Zcash
					// (verification + FVK rules live in fetchShieldedZecToken).
					{
						const zcashEntry = results.find(r => r.chainId === 'zcash')
						if (zcashEntry) {
							const zcashCaip = 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
							const zcashNative = pureNatives.find((d: any) => d.caip === zcashCaip)
							const shieldedTok = await fetchShieldedZecToken(parseFloat(zcashNative?.priceUsd ?? '0'))
							assertServerCurrent()
							if (shieldedTok) {
								zcashEntry.tokens = [...(zcashEntry.tokens || []), shieldedTok]
								zcashEntry.balanceUsd = (zcashEntry.balanceUsd || 0) + shieldedTok.balanceUsd
							}
						}
					}

					// Push updated BTC accounts. Persist the validated aggregate only once,
					// below, after applying the provider faults and original snapshot age.
					// confirmedChainIds: chains where Pioneer returned a real response (not a failed chunk).
					// These are allowed to write 0 to the cache — genuine empty balance, not a transient failure.
					const confirmedChainIds = new Set(
						[...new Set(pubkeys.map(p => p.chainId))].filter(chainId =>
							pubkeys
								.filter(p => p.chainId === chainId)
								.every(p => !failedPubkeySetForDb.has(`${p.caip}:${p.pubkey}`))
						)
					)
					// BTC is aggregated from multiple pubkeys — it's confirmed only if ALL its pubkeys succeeded.
					const btcConfirmed = btcResponses.confirmed
					if (btcConfirmed) confirmedChainIds.add('bitcoin')
					else confirmedChainIds.delete('bitcoin')
					// Never persist an aggregate we didn't fully validate: like BTC above, a
					// multi-xpub chain is confirmed only if EVERY pubkey's chunk succeeded AND
					// every row came back. Skip unconfirmed UTXO writes altogether: the
					// legacy guarded upsert accepts partial positive amounts.
					if (!btcConfirmed && btcPubkeyEntries.length) incompleteUtxo.add('bitcoin')
					for (const chainId of incompleteUtxo) confirmedChainIds.delete(chainId)
					for (const chainId of providerDegradedChainIds) confirmedChainIds.delete(chainId)

					// Mark that Pioneer has responded — prevents getBtcAccounts from re-loading stale DB rows
					if (btcConfirmed) btcAccounts.markPioneerFetched()

					{
						const btcSet = btcAccounts.toAccountSet()
						try { rpc.send['btc-accounts-update'](btcSet) } catch { /* webview not ready */ }
					}
					// Push updated EVM addresses to frontend
					try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch { /* webview not ready */ }

					// Auto-discover EVM addresses with funds (background, non-blocking)
					if (evmChains.length > 0 && wallet) {
						evmAddresses.autoDiscover(wallet, pioneer, evmChains, 9, refreshReason ?? (forceRefresh ? 'manual' : 'wallet-open')).then(({ discovered }) => {
							if (inventoryEpoch !== activitySessionEpoch || inventoryWallet !== engine.wallet) return
							if (discovered.length) publishWalletWatchPubkeys(evmAddresses.getAllPubkeyEntries(evmChains), currentBalanceRefreshScope())
							if (discovered.length > 0) {
								console.log(`[getBalances] Auto-discovered EVM addresses at indices: ${discovered.join(', ')}`)
								try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch {}
							}
						}).catch(() => {})
					}

					// A snapshot keeps the age of its last successful observation. A
					// failed or cached response must not reset it to the receipt time.
					const faulted = portfolioFaultChainIds(portfolioMeta, caip => {
						const prefix = (caip.split('/')[0] || '').toLowerCase()
						return networkToChain.get(prefix) ?? allChains.find(c => c.networkId?.toLowerCase() === prefix)?.id
					})
					const cacheConfirmed = new Set([...confirmedChainIds].filter(id => !faulted.has(id)))
					const unconfirmedObservationChainIds = new Set<string>()
					const snapshotDevice = engine.getDeviceState().deviceId
					const previousSnapshots = !engine.isPassphraseWallet && snapshotDevice ? getCachedBalances(snapshotDevice)?.balances : undefined
					// Coins with several accounts: each keeps its own amount and tokens, the row is their sum.
					for (const chainId of severalAccounts) {
						const chain = allChains.find(c => c.id === chainId)!
						const sum = await sumAccounts({ ...accountReads(chain, pubkeys.filter(p => p.chainId === chainId), cacheConfirmed.has(chainId)),
							natives: pureNatives, tokensOf: owner => evmTokensByOwner.get(`${chainId}:${owner}`),
							previous: previousSnapshots?.find(row => row.chainId === chainId), tokensIncomplete: incompleteTokenChains.has(chainId) })
						assertServerCurrent()
						if (!sum?.verified) cacheConfirmed.delete(chainId)
						if (!sum) { incompleteUtxo.add(chainId); confirmedChainIds.delete(chainId); continue }
						if (!sum.verified) unconfirmedObservationChainIds.add(chainId)
						const defiPositions = defiByChain.get(chainId)
						results.push({ chainId, symbol: chain.symbol, ...sum.row, defiPositions,
							balanceUsd: sum.row.balanceUsd + (defiPositions?.reduce((total, p) => total + (p.balanceUsd || 0), 0) || 0),
							...(incompleteTokenChains.has(chainId) ? { tokensIncomplete: true } : {}) })
					}
					// A partial UTXO response must never replace a known total, even in memory.
					for (const chainId of incompleteUtxo) {
						const previous = previousSnapshots?.find(row => row.chainId === chainId)
						if (previous) results.push({ ...previous, syncState: 'degraded' })
					}
					// Token discovery failed quietly (not ETH/Base): keep each chain's last known tokens.
					for (const chainId of incompleteTokenChains) {
						if (severalAccounts.has(chainId)) continue
						const result = results.find(row => row.chainId === chainId)
						if (result) Object.assign(result, keepLastKnownTokens(result, previousSnapshots?.find(row => row.chainId === chainId)))
					}
					// A held SPL token the read left out is checked on chain before it is dropped (KEEPKEY-279).
					{
						const solanaResult = results.find(row => row.chainId === 'solana')
						const solanaOwner = pubkeys.find(p => p.chainId === 'solana')?.pubkey
						const previousSolana = rowAt(CHAINS.find(c => c.id === 'solana')!, previousSnapshots?.find(row => row.chainId === 'solana'))
						if (solanaResult && solanaOwner && !severalAccounts.has('solana') && cacheConfirmed.has('solana') && previousSolana?.tokens?.length) {
							const { getSolanaTokenBalance } = await import('./solana-token')
							const retained = await retainHeldSplTokens(previousSolana.tokens, solanaResult.tokens, mint => getSolanaTokenBalance(solanaOwner, mint, solanaRpcEndpoint()))
							assertServerCurrent()
							solanaResult.tokens = retained.tokens
							solanaResult.balanceUsd = (solanaResult.balanceUsd || 0) + retained.keptUsd
							if (retained.unverified.length) { cacheConfirmed.delete('solana'); unconfirmedObservationChainIds.add('solana') }
						}
					}
					for (const result of results) {
						const previousAt = previousSnapshots?.find(row => row.chainId === result.chainId)?.updatedAt
						const chain = allChains.find(chain => chain.id === result.chainId)
						const rows = allEntries.filter((entry: any) => String(entry.caip || '').split('/')[0].toLowerCase() === chain?.networkId?.toLowerCase()
							|| (entry.networkId && String(entry.networkId).toLowerCase() === chain?.networkId?.toLowerCase()))
						const fallback = (useNodeForBtc && result.chainId === 'bitcoin') || providerRefresh.providerRefreshPolicy === 'on-demand' ? readStartedAt : previousAt
						result.updatedAt = (cacheConfirmed.has(result.chainId) ? portfolioObservedAt(rows, readStartedAt, fallback) : previousAt) ?? 0
						if (cacheConfirmed.has(result.chainId) && ((previousAt && result.updatedAt < previousAt)
							|| (!(useNodeForBtc && result.chainId === 'bitcoin') && providerRefresh.providerRefreshPolicy === 'cache-only' && portfolioObservedAt(rows, readStartedAt) === undefined))) {
							unconfirmedObservationChainIds.add(result.chainId)
							cacheConfirmed.delete(result.chainId)
						}
					}

					// Cache balances (fire-and-forget).
					// Write partial results even on chunk failures — chains from failed chunks simply
					// won't be in results, so the next getCachedBalances staleness check will flag
					// them as missing and trigger another refresh. Partial is always better than nothing.
					// PRIVACY: Skip for passphrase wallets (hidden wallet data must not hit disk).
					try {
						const deviceId = engine.getDeviceState().deviceId || 'unknown'
						if (results.length > 0 && !engine.isPassphraseWallet) {
							// A chain Pioneer itself reports failed or stale is not confirmed for
							// the cache: a forced write would clear its pending tx mark (H3).
							setCachedBalances(deviceId, results.filter(r => (r.chainId !== 'bitcoin' && !severalAccounts.has(r.chainId) && !utxoChains.some(c => c.id === r.chainId)) || cacheConfirmed.has(r.chainId)), cacheConfirmed, readStartedAt)
							tokenChangeRescan.observe(results.filter(r => cacheConfirmed.has(r.chainId)).map(next => ({ previous: previousSnapshots?.find(row => row.chainId === next.chainId), next })))
							rectifyWallet(deviceId, results.filter(r => !incompleteUtxo.has(r.chainId)))
						}
					} catch { /* never block on cache failure */ }

					// ── Fault disclosure ──
					// Keep complete trust metadata for Audit. The renderer reserves the
					// banner for actual failures; ordinary cached/stale data stays quiet.
					try {
						const caipToChain = (caip: string) => {
							const prefix = (caip.split('/')[0] || '').toLowerCase()
							const chainId = networkToChain.get(prefix)
							return chainId ? allChains.find(c => c.id === chainId) : allChains.find(c => c.networkId?.toLowerCase() === prefix)
						}
						const chainSymbol = (id: string) => allChains.find(c => c.id === id)?.symbol || id
						const caipToName = (caip: string) => {
							const ch = caipToChain(caip)
							return ch?.symbol || ch?.coin || (caip.split(':')[0] || caip)
						}
						// Chains whose every pubkey landed in a failed chunk (timeout/error) are
						// degraded from the vault's view even when the server meta is clean.
						const chunkDegradedIds = [...new Set([...pubkeys.map(p => p.chainId), ...incompleteUtxo, ...providerDegradedChainIds])].filter(id => !confirmedChainIds.has(id))
						const degradedChains = [...new Set([...chunkDegradedIds.map(chainSymbol), ...portfolioMeta.failures.map(f => caipToName(f.caip))])].filter(Boolean)
						const staleChains = [...new Set(portfolioMeta.staleChains.map(s => caipToName(s.caip)))].filter(Boolean)
						// chainId-granular fault sets for the Audit wizard (symbol arrays above
						// drive the banner; symbols collide across chains so the audit needs ids).
						// unresolvedFaultCount = faults that couldn't be mapped to a known chain,
						// so an unmappable fault still forbids a false "all clear".
						const degradedChainIds = new Set<string>(chunkDegradedIds)
						const staleChainIds = new Set<string>(unconfirmedObservationChainIds)
						const pendingTx = !engine.isPassphraseWallet && snapshotDevice ? getCachedBalances(snapshotDevice)?.balances.filter(row => row.txPending) || [] : []
						for (const row of pendingTx) staleChainIds.add(row.chainId)
						let unresolvedFaultCount = 0
						let unresolvedErrorCount = 0
						for (const f of portfolioMeta.failures) { const ch = caipToChain(f.caip); if (ch) degradedChainIds.add(ch.id); else { unresolvedFaultCount++; unresolvedErrorCount++ } }
						for (const s of portfolioMeta.staleChains) { const ch = caipToChain(s.caip); if (ch) staleChainIds.add(ch.id); else unresolvedFaultCount++ }
						for (const result of results) {
							result.syncState = degradedChainIds.has(result.chainId)
								? 'degraded'
								: staleChainIds.has(result.chainId)
									? 'stale'
									: 'confirmed'
							if (pendingTx.some(row => row.chainId === result.chainId)) result.txPending = true
							const directAssets = directlyConfirmedAssetsByChain.get(result.chainId)
							if (directAssets?.size) result.confirmedAssetCaips = [...directAssets]
						}
						const staleAges = portfolioMeta.staleChains.map(s => s.ageMs).filter(age => Number.isFinite(age) && age >= 0)
						const staleMinutes = staleAges.length ? Math.floor(Math.max(...staleAges) / 60000) : undefined
						const checkedChainIds = [...new Set([...pubkeys.map(p => p.chainId), ...incompleteUtxo, ...results.map(result => result.chainId)])]
						if (degradedChains.length > 0 || staleChainIds.size > 0 || unresolvedFaultCount > 0) {
							console.warn(`[getBalances] Fault: degraded=[${degradedChains.join(', ')}] stale=[${staleChains.join(', ')}] (${staleMinutes}m)`)
							sendPortfolioFault({ message: '', url: getPioneerApiBase(), severity: 'warning', degradedChains, staleChains, staleMinutes, degradedChainIds: [...degradedChainIds], staleChainIds: [...staleChainIds], unresolvedFaultCount, unresolvedErrorCount, checkedChainIds, fullSnapshot: true })
						} else {
							sendPortfolioFault({ message: '', url: getPioneerApiBase(), severity: 'none', checkedChainIds, fullSnapshot: true })
						}
					} catch { /* webview not ready */ }
				} catch (e: any) {
					assertServerCurrent()
					const message = getPioneerPortfolioErrorMessage(e)
					console.warn('[getBalances] Portfolio API failed:', message)
					try { rpc.send['pioneer-error']({ message, url: getPioneerApiBase() }) } catch { /* webview not ready */ }
					throw new Error(`Balance server error: ${message}`)
				}

				// ── Final audit log ──
				const totalTokens = results.reduce((n, r) => n + (r.tokens?.length || 0), 0)
				const totalUsd = results.reduce((n, r) => n + (r.balanceUsd || 0), 0)
				console.log(`[getBalances] FINAL: ${results.length} chains, ${totalTokens} tokens, $${totalUsd.toFixed(2)} (timing total: ${Date.now() - loadT0}ms)`)
				for (const r of results) {
					if (r.tokens && r.tokens.length > 0) {
						console.log(`[getBalances]   ${r.chainId}: ${r.tokens.length} tokens attached`)
					}
				}

				assertServerCurrent()
				if (inventoryEpoch === activitySessionEpoch && inventoryWallet === engine.wallet) publishWalletWatchPubkeys(pubkeys, currentBalanceRefreshScope())

				return results
                })
			},

			getBalance: getChainBalance,

			// One token's balanceOf for one owner, read on chain through Pioneer's
			// node-backed GetTokenBalance. The asset page uses it while the chain's
			// portfolio is degraded (e.g. token discovery down).
			verifyTokenBalance: async ({ chainId, owner, caip }) => {
				requireOnline('check token balance')
				const chain = getAllChains().find(c => c.id === chainId)
				if (!chain || chain.chainFamily !== 'evm' || !chain.networkId) throw new Error('On-chain token balance checks are only available for EVM chains')
				if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error('Invalid owner address')
				// The chain's native coin (audit v4 H4): eth_getBalance through our own nodes.
				if (caip.toLowerCase() === chain.caip.toLowerCase()) {
					const wei = await getEvmBalance(chain.networkId, owner)
					const whole = (wei / 10n ** 18n).toString()
					const frac = (wei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '')
					return { balance: frac ? `${whole}.${frac}` : whole }
				}
				const match = /^(eip155:\d+)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(caip)
				if (!match || match[1].toLowerCase() !== chain.networkId.toLowerCase()) throw new Error('This token does not belong to this chain')
				const pioneer = await getPioneer()
				const resp = await pioneer.GetTokenBalance({ networkId: chain.networkId, address: owner, contractAddress: match[2] })
				return { balance: readPioneerTokenBalance(resp, `${caip} balance`) }
			},

			buildTx: (params) => {
				if (params.chainId !== 'solana' || params.caip || params.isSwapDeposit) return buildTxForCurrentWallet(params)
				const wallet = engine.wallet
				const device = engine.getDeviceState()
				if (!wallet || !device.deviceId || !solanaTwoStepAvailable(wallet, device.capabilities, engine.isEmulator)) {
					return buildTxForCurrentWallet(params)
				}
				const epoch = activitySessionEpoch
				const hidden = engine.isPassphraseWallet
				const seed = engine.currentSeedEthAddress
				const endpoint = nativeSolanaEndpoint()
				const checkSession = () => {
					deviceOperationContext.getStore()?.assertCurrent()
					requireOnline('send Solana transaction')
					const current = engine.getDeviceState()
					if (engine.wallet !== wallet || epoch !== activitySessionEpoch || hidden !== engine.isPassphraseWallet || seed !== engine.currentSeedEthAddress ||
						current.state !== 'ready' || device.deviceId !== current.deviceId || device.activeTransport !== current.activeTransport ||
						endpoint !== nativeSolanaEndpoint() || !solanaTwoStepAvailable(wallet, current.capabilities, engine.isEmulator)) {
						throw new Error('The KeepKey wallet or Solana connection changed. Rebuild and review the transfer again.')
					}
				}
				return buildTxForCurrentWallet(params, (owner, tx, sentAmount) =>
					nativeSolanaSends.issue(params.isMax && sentAmount ? { ...params, isMax: false, amount: sentAmount } : params, tx, { owner, endpoint, checkSession }))
			},

			// The same signed tx sent again while its broadcast is in flight joins it:
			// one broadcast, one activity row, one address-book entry (V12).
			broadcastTx: (params) => broadcastOnce(JSON.stringify(params.signedTx ?? null), async () => {
				const sessionEpoch = activitySessionEpoch // the wallet session this send belongs to
				requireOnline('broadcast transaction')
				if (!params.signedTx) throw new Error('Missing signedTx payload')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				let signedEvmHash: string | undefined
				if (params.signedTx.solanaSendId !== undefined && chain.id !== 'solana') throw new Error('Wrong network for a signed Solana send')
				if (chain.chainFamily === 'evm') {
					const serialized = params.signedTx?.serializedTx || params.signedTx?.serialized || (typeof params.signedTx === 'string' ? params.signedTx : undefined)
					if (!serialized || typeof serialized !== 'string') throw new Error('Missing serialized EVM transaction')
					const parsed = evmUtils.parseTransaction(serialized.startsWith('0x') ? serialized : `0x${serialized}`)
					if (parsed.chainId !== Number(chain.chainId)) throw new Error('Signed transaction chain does not match the selected network')
					if (!parsed.hash) throw new Error('Signed EVM transaction has no hash')
					signedEvmHash = parsed.hash
					await verifyKnownEvmVaultTransfer(parsed)
					if (sessionEpoch !== activitySessionEpoch) throw new Error('Wallet changed before broadcast. Review the transfer again.')
				}

				let result: { txid: string }

				// Custom chains: broadcast via direct RPC
				const rpcUrl = chain.id.startsWith('evm-custom-') ? getEvmRpcSource(chain) : undefined
				if (rpcUrl) {
					const serialized = params.signedTx?.serializedTx || params.signedTx?.serialized || (typeof params.signedTx === 'string' ? params.signedTx : undefined)
					if (!serialized || typeof serialized !== 'string') throw new Error(`Cannot extract serialized tx from: ${JSON.stringify(params.signedTx).slice(0, 200)}`)
					// Build/sign/broadcast are separate RPC calls. The selected account
					// can change between them, so verification must use the address that
					// was attached to this signed request.
					const expectedFrom = params.fromAddress
					if (!expectedFrom) throw new Error('Cannot verify signer: signed EVM request has no fromAddress')
					const txid = await broadcastEvmTx(rpcUrl, serialized, expectedFrom)
					result = { txid }
				} else {
					// Same fail-closed signer check the custom-chain branch gets from
					// broadcastEvmTx: a signing-path/from-address mismatch must be caught
					// BEFORE the tx leaves, not discovered as a send that never lands.
					if (chain.chainFamily === 'evm') {
						const serialized = params.signedTx?.serializedTx || params.signedTx?.serialized || (typeof params.signedTx === 'string' ? params.signedTx : undefined)
						if (!serialized || typeof serialized !== 'string') throw new Error(`Cannot extract serialized tx from: ${JSON.stringify(params.signedTx).slice(0, 200)}`)
						const expectedFrom = params.fromAddress
						if (!expectedFrom) throw new Error('Cannot verify signer: signed EVM request has no fromAddress')
						await verifyEvmSigner(serialized, expectedFrom)
					}
					const pioneer = await getPioneer()
					if (chain.chainFamily === 'solana') {
						const serialized = params.signedTx?.serializedTx
						const solanaSignature = typeof serialized === 'string' ? solanaTxSignature(serialized) : null
						if (!solanaSignature) throw new Error('Missing signed Solana wire transaction')
						const { owner, blockhash } = solanaSendIdentity(serialized, params.fromAddress)
						const scope = solanaSendScope(owner)
						try {
							result = await solanaSubmissions.submit(solanaSignature, { ...scope, blockhash },
								() => broadcastTx(pioneer, chain, params.signedTx), async () => {
									if (sessionEpoch !== activitySessionEpoch) throw new Error('Wallet changed before broadcast')
									await nativeSolanaSends.beforeBroadcast(params, verifySolanaLifetime)
									if (sessionEpoch !== activitySessionEpoch) throw new Error('Wallet changed before broadcast')
								})
						} catch (error) {
							if (error instanceof SolanaSubmissionUnknownError && sessionEpoch === activitySessionEpoch) announceBalanceStale(chain.id)
							throw error
						}
					} else {
						result = await broadcastTx(pioneer, chain, params.signedTx)
					}
				}

				if (signedEvmHash && signedEvmHash.toLowerCase() !== result.txid?.toLowerCase()) {
					throw new Error(`Broadcast unverified. Check transaction ${signedEvmHash} before resending. The provider returned a different hash.`)
				}

				// Track broadcast in api_log + notify frontend.
				// PRIVACY: Skip DB write for passphrase wallets (still push to UI).
				const scope = getWalletDbScope()
				// Persist the send intent (recipient/amount/fee/asset) in response_body so
				// the activity detail panel can show the full record. Without this an in-app
				// send logs only its txid — getRecentActivityFromLog reads these back as meta.
				const txMeta = {
					...(signedEvmHash ? { from: params.fromAddress } : {}),
					value: params.amount,
					fee: params.fee,
					to: params.to,
					asset: params.symbol,
					assetCaip: params.caip,
					caip: params.caip,
					chainId: chain.id,
					chainSymbol: chain.symbol,
				}
				const logEntry: ApiLogEntry = { ...(scope || {}), method: 'RPC', route: 'broadcastTx', timestamp: Date.now(), durationMs: 0, status: 200, appName: 'vault', txid: result.txid, chain: chain.symbol, activityType: 'broadcast', responseBody: txMeta, sessionEpoch }
				let abEntry: { entryId: string; isNew: boolean; unsaved: boolean } | null = null
				if (scope) {
					// api_log is part of hidden-wallet deniability — keep it standard-only.
					if (!engine.isPassphraseWallet && !entryIsStale(logEntry)) insertApiLog(logEntry)
					// Address Book (R3/R4/R7) is wallet-agnostic: capture the recipient +
					// outbound-history row in any session (incl. hidden). Best-effort.
					if (params.to) {
						try {
							abEntry = recordOutbound({
								walletId: scope.walletId, deviceId: scope.deviceId,
								toAddress: params.to, networkId: chain.networkId, chainId: chain.id, chainFamily: chain.chainFamily,
								fromAddress: params.fromAddress ?? null,
								caip: params.caip || chain.caip, symbol: params.symbol || chain.symbol,
								amount: params.amount ?? null, txid: result.txid,
							})
							if (abEntry) { try { rpc.send['addressbook-changed']({}) } catch { /* webview not ready */ } }
						} catch (e: any) { console.warn('[broadcastTx] addressbook recordOutbound failed:', e?.message) }
					}
				}
				if (!entryIsStale(logEntry)) {
					try { rpc.send['api-log'](logEntry) } catch { /* webview not ready */ }
					onActivityLogged(logEntry)
				}

				return { ...result, addressBookEntryId: abEntry?.entryId, recipientUnsaved: abEntry?.unsaved }
			}),

			getMarketData: async (params) => {
				requireOnline('market data')
				const pioneer = await getPioneer()
				const resp = await withTimeout<{ data?: unknown[] }>(pioneer.GetMarketInfo(params.caips), PIONEER_TIMEOUT_MS, 'GetMarketInfo')
				return resp?.data || []
			},

			getFees: async (params) => {
				requireOnline('fee data')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)

				if (chain.chainFamily === 'utxo') {
					// BTC self-host: fees from the node, not Pioneer.
					if (chain.networkId === 'bip122:000000000019d6689c085ae165831e93' && getBtcBackend().kind !== 'pioneer') {
						return { feeRate: await getBtcBackend().feeRate(chain.networkId), unit: 'sat/byte' }
					}
					const pioneer = await getPioneer()
					// Same client-version fallback as btc-backend/pioneer.ts.
					const resp: any = await withTimeout(
						typeof pioneer.GetFeeRateByNetwork === 'function'
							? pioneer.GetFeeRateByNetwork({ networkId: chain.networkId })
							: pioneer.GetFeeRate({ networkId: chain.networkId }),
						PIONEER_TIMEOUT_MS, 'GetFeeRateByNetwork')
					return { feeRate: resp?.data, unit: 'sat/byte' }
				} else if (chain.chainFamily === 'evm') {
					// Same quote source buildEvmTx uses: custom chains ask their own RPC.
					const rpcUrl = chain.id.startsWith('evm-custom-') ? getEvmRpcSource(chain) : undefined
					if (rpcUrl) return { gasPrice: String(Number(await getEvmGasPrice(rpcUrl)) / 1e9), unit: 'gwei' }
					const pioneer = await getPioneer()
					const resp = await withTimeout<{ data?: string | number }>(pioneer.GetGasPriceByNetwork({ networkId: chain.networkId }), PIONEER_TIMEOUT_MS, 'GetGasPriceByNetwork')
					return { gasPrice: resp?.data, unit: 'gwei' }
				} else {
					return { fee: 'fixed', note: 'Cosmos/XRP chains use fixed fees' }
				}
			},

			// Send form: is this recipient a contract (not a plain wallet)?
			isEvmContract: async (params) => {
				requireOnline('contract check')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain || chain.chainFamily !== 'evm') throw new Error(`Not an EVM chain: ${params.chainId}`)
				const source = getEvmRpcSource(chain)
				if (!source) throw new Error(`No RPC configured for ${chain.coin}`)
				return hasContractCode(await ethGetCode(source, params.address))
			},

			// ── DeFi positions (Zerion) ───────────────────────────────
			// Live-fetched per EVM address from the authenticated Zerion gateway.
			// Display-only and not persisted — supplementary to the Pioneer
			// token list, so failures degrade to an empty section.
			getDefiPositions: async (params) => {
				if (!params?.address) return []
				return fetchDefiPositions(params.address)
			},

			// ── Staking / delegation ──────────────────────────────────
			getStakingPositions: async (params) => {
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.chainFamily !== 'cosmos') throw new Error(`Staking not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				type StakingData = unknown[] | { balances?: unknown[] }
				const resp = await withTimeout<{ data?: StakingData | { data?: StakingData } }>(
					pioneer.GetStakingPositions({ network: chain.id, address: params.address }),
					PIONEER_TIMEOUT_MS,
					'GetStakingPositions'
				)

				const payload = resp?.data
				const raw = payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload
				const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && 'balances' in raw && Array.isArray(raw.balances) ? raw.balances : [])
				const symbol = chain.symbol

				const positions: StakingPosition[] = list.map((pos: any) => ({
					type: pos.type || 'delegation',
					balance: String(pos.balance ?? '0'),
					valueUsd: Number(pos.valueUsd ?? pos.value ?? 0),
					ticker: pos.ticker || pos.symbol || symbol,
					validator: pos.validator || pos.validatorName || 'Unknown Validator',
					validatorAddress: pos.validatorAddress || pos.validator || '',
					status: pos.status || 'active',
				}))

				return positions
			},

			buildDelegateTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const coin = getAllChains().find(c => c.id === params.chainId)
				if (!coin) throw new Error(`Unknown chain: ${params.chainId}`)
				const chain = chainAtPath(coin, params.fromPath)
				if (chain.chainFamily !== 'cosmos') throw new Error(`Delegation not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				const wallet = engine.wallet as any
				const addrParams: any = {
					addressNList: chain.defaultPath,
					showDisplay: false,
					coin: chain.coin,
				}
				if (chain.scriptType) addrParams.scriptType = chain.scriptType
				const walletMethod = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
				const addrResult = await wallet[walletMethod](addrParams)
				const fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
				if (!fromAddress) throw new Error(`Could not derive address for ${chain.coin}`)

				const result = await buildCosmosStakingTx(pioneer, chain, {
					validatorAddress: params.validatorAddress,
					amount: params.amount,
					memo: params.memo,
					fromAddress,
					type: 'delegate',
					isMax: params.isMax,
				})

				const { fee, ...unsignedTx } = result
				return { unsignedTx, fee }
			},

			buildUndelegateTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const coin = getAllChains().find(c => c.id === params.chainId)
				if (!coin) throw new Error(`Unknown chain: ${params.chainId}`)
				const chain = chainAtPath(coin, params.fromPath)
				if (chain.chainFamily !== 'cosmos') throw new Error(`Undelegation not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				const wallet = engine.wallet as any
				const addrParams: any = {
					addressNList: chain.defaultPath,
					showDisplay: false,
					coin: chain.coin,
				}
				if (chain.scriptType) addrParams.scriptType = chain.scriptType
				const walletMethod = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
				const addrResult = await wallet[walletMethod](addrParams)
				const fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
				if (!fromAddress) throw new Error(`Could not derive address for ${chain.coin}`)

				const result = await buildCosmosStakingTx(pioneer, chain, {
					validatorAddress: params.validatorAddress,
					amount: params.amount,
					memo: params.memo,
					fromAddress,
					type: 'undelegate',
				})

				const { fee, ...unsignedTx } = result
				return { unsignedTx, fee }
			},

			// ── THORName / MAYAName registration ──────────────────────
			lookupName: async (params) => {
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.id !== 'thorchain' && chain.id !== 'mayachain') throw new Error(`Name service not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				type NameData = Partial<import('../shared/types').NameInfo>
				const resp = await withTimeout<{ data?: NameData & { data?: NameData } }>(
					pioneer.GetName({ network: chain.id, name: params.name }),
					PIONEER_TIMEOUT_MS,
					'GetName'
				)
				// Pioneer wraps the payload in a `data` envelope (like GetStakingPositions).
				const data = resp?.data?.data ?? resp?.data ?? {}
				return {
					found: !!data.found,
					name: params.name,
					owner: data.owner,
					expireBlockHeight: data.expireBlockHeight != null ? Number(data.expireBlockHeight) : undefined,
					aliases: Array.isArray(data.aliases) ? data.aliases : undefined,
					preferredAsset: data.preferredAsset || undefined,
				}
			},

			getNameQuote: async (params) => {
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.id !== 'thorchain' && chain.id !== 'mayachain') throw new Error(`Name service not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				type QuoteData = Partial<import('../shared/types').NameQuote>
				const resp = await withTimeout<{ data?: QuoteData & { data?: QuoteData } }>(
					pioneer.GetNameRegistrationQuote({ network: chain.id }),
					PIONEER_TIMEOUT_MS,
					'GetNameRegistrationQuote'
				)
				const data = resp?.data?.data ?? resp?.data
				if (!data?.registerFeeBase || !data?.feePerBlockBase || !data?.blocksPerYear) {
					throw new Error(`Unexpected name quote format for ${chain.id}: ${JSON.stringify(data)}`)
				}
				return {
					registerFeeBase: String(data.registerFeeBase),
					feePerBlockBase: String(data.feePerBlockBase),
					blocksPerYear: Number(data.blocksPerYear),
					currentBlockHeight: Number(data.currentBlockHeight ?? 0),
				}
			},

			buildNameRegistrationTx: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const coin = getAllChains().find(c => c.id === params.chainId)
				if (!coin) throw new Error(`Unknown chain: ${params.chainId}`)
				const chain = chainAtPath(coin, params.fromPath)
				if (chain.id !== 'thorchain' && chain.id !== 'mayachain') throw new Error(`Name registration not supported for chain: ${params.chainId}`)
				const pioneer = await getPioneer()

				const wallet = engine.wallet as any
				const addrParams: any = {
					addressNList: chain.defaultPath,
					showDisplay: false,
					coin: chain.coin,
				}
				const addrResult = await wallet[chain.rpcMethod](addrParams)
				const fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
				if (!fromAddress) throw new Error(`Could not derive address for ${chain.coin}`)

				const result = await buildCosmosNameRegTx(pioneer, chain, {
					name: params.name,
					years: params.years,
					fromAddress,
				})

				const { fee, ...unsignedTx } = result
				return { unsignedTx, fee }
			},

			// ── Bitcoin multi-account ─────────────────────────────────
			getBtcAccounts: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				// Boundary: BTC can initialize here independently of EVM, so this is
				// the one init site where a stale BTC-only manager could otherwise
				// survive (no EVM index-0 to compare). Reconcile + stamp the seed.
				const { truth } = await ensureManagersForSeed('getBtcAccounts')
				if (!btcAccounts.isInitialized) {
					await btcAccounts.initialize(engine.wallet as any)
				} else {
					await btcAccounts.retrySavedAccounts(engine.wallet as any).catch((e: any) => console.warn('[getBtcAccounts] saved accounts retry failed:', e?.message || e))
				}
				stampManagers(truth)
				// Hydrate per-xpub balances from DB cache only on first load (before Pioneer has responded).
				// Once pioneerFetched=true, the in-memory values are authoritative — don't overwrite with stale DB rows.
				const devId = engine.getDeviceState().deviceId
				if (devId && !engine.isPassphraseWallet && !btcAccounts.pioneerFetched) {
					const cachedPks = getCachedPubkeys(devId).filter(p => p.chainId === 'bitcoin' && p.xpub)
					for (const pk of cachedPks) {
						if (pk.balance !== '0' || pk.balanceUsd > 0) {
							btcAccounts.updateXpubBalance(pk.xpub, pk.balance, pk.balanceUsd)
						}
					}
				}
				return btcAccounts.toAccountSet()
			},
			addBtcAccount: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				const scope = currentBalanceRefreshScope()
				const result = await btcAccounts.addAccount(engine.wallet as any)
				// Proofs made without the new account are stale: the next scan recomputes them.
				if (scope) btcFlowContinuations.cancel(scope.walletId)
				// Saved now, not only after a confirmed balance refresh: restore after a restart needs it.
				const devId = engine.getDeviceState().deviceId
				if (devId && !engine.isPassphraseWallet && sameBalanceRefreshScope(scope, currentBalanceRefreshScope())) {
					saveBtcAccountXpubs(btcAccounts, (xpub, scriptType) => saveCachedPubkey(devId, 'bitcoin', xpub, xpub, '', scriptType))
				}
				const btc = getAllChains().find(chain => chain.id === 'bitcoin')
				if (btc && scope) publishWalletWatchPubkeys(btcAccounts.getAllPubkeyEntries(btc.caip).map(entry => ({ ...entry, chainId: 'bitcoin' })), scope)
				return result
			},
			// Persist a non-BTC UTXO account's xpubs to the device-scoped pubkey
			// cache so the audit "track" action makes those funds show + spend from
			// now on. Mirrors the BTC xpub-cache pattern (saveCachedPubkey gated on
			// !isPassphraseWallet) — Bitcoin itself stays on the in-memory manager.
			addUtxoAccount: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const watchScope = currentBalanceRefreshScope()
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.chainFamily !== 'utxo' || chain.id === 'bitcoin') throw new Error(`${params.chainId} is not a non-BTC UTXO chain`)
				// The webview's find is checked before anything uses it (KEEPKEY-277).
				const find = params.find === undefined ? undefined : assertAuditFind(params.find)
				const devId = engine.getDeviceState().deviceId
				if (!devId) throw new Error('No device id')
				// PRIVACY: the device-scoped cache must never hold hidden-wallet xpubs.
				if (engine.isPassphraseWallet) throw new Error('Cannot persist accounts for a passphrase wallet')
				const account = params.level
				const audit = params.auditId !== undefined ? getAuditEntry(params.auditId) : undefined
				if (params.auditId !== undefined && (!audit || audit.capturedWallet !== engine.wallet || audit.report.status !== 'complete'
					|| audit.report.isHidden || !audit.report.seedIdentity || audit.report.seedIdentity.toLowerCase() !== engine.currentSeedEthAddress?.toLowerCase())) {
					throw new Error('Wallet changed. Run the audit again.')
				}
				const isCurrent = () => !engine.isPassphraseWallet && sameBalanceRefreshScope(watchScope, currentBalanceRefreshScope())
				const paths = utxoAccountScriptPaths(chain, account, false, chain.id === 'digibyte'
					&& supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', engine.getDeviceState().firmwareVersion))
				if (audit && (await engine.deriveSeedIdentity())?.toLowerCase() !== audit.report.seedIdentity?.toLowerCase()) {
					throw new Error('Wallet changed. Run the audit again.')
				}
				const keys = await trackUtxoKeys(chain, paths, {
					derive: requests => (engine.wallet as any).getPublicKeys(requests),
					isCurrentStandardWallet: isCurrent,
					save: key => saveCachedPubkey(devId, chain.id, key.path, key.sourcePubkey, '', key.scriptType),
				})
				publishWalletWatchPubkeys(keys, watchScope)
				if (!audit) return { saved: keys.length, account }
				const row = await getChainBalance({ chainId: chain.id, forceRefresh: true }, isCurrent)
				if (!isCurrent()) throw new Error('Wallet changed while refreshing account')
				const refreshed = refreshedAccount(keys, row)
				if (!find) return { saved: keys.length, account, refreshed }
				// A single found address: ask the provider whether this account key's
				// own address list includes it. A branch total can't prove it (KEEPKEY-277).
				const covered = await auditAddressCovered(keys, find, async discoveryKey => {
					const pioneer = await getPioneer()
					// Own, shorter deadline: inside the UI's 150 s, after the refresh above (KEEPKEY-277).
					const resp: any = await withTimeout(pioneer.GetPubkeyInfo({ network: chain.networkId, xpub: discoveryKey }),
						AUDIT_ADDRESS_LOOKUP_TIMEOUT_MS, `${chain.id} address discovery`)
					assertPioneerSuccess(resp, 'GetPubkeyInfo')
					const outer = resp?.data ?? resp
					return outer?.data ?? outer
				})
				if (!isCurrent()) throw new Error('Wallet changed while refreshing account')
				return { saved: keys.length, account, refreshed, covered }
			},
			// Tracked account indices for a non-BTC UTXO chain: account 0 always,
			// plus any accounts persisted by addUtxoAccount. Hidden wallets never
			// have cached rows (and must not read the standard wallet's), so they
			// only ever see account 0.
			getUtxoAccounts: async (params) => {
				const devId = engine.getDeviceState().deviceId
				const accounts = new Set<number>([0])
				if (devId && !engine.isPassphraseWallet) {
					for (const pk of getCachedPubkeys(devId)) {
						if (pk.chainId !== params.chainId) continue
						const path = parseBip32Path(pk.path)
						if (path && path.length >= 3) accounts.add(path[2] & 0x7fffffff)
					}
				}
				return { accounts: [...accounts].sort((a, b) => a - b) }
			},
			// ── Accounts of THORChain, XRP, Solana… (shared/chain-accounts.ts) ──
			getChainAccounts: async ({ chainId }) => {
				const chain = getAllChains().find(c => c.id === chainId)
				if (!chain) throw new Error(`Unknown chain: ${chainId}`)
				return { accounts: chainAccounts(chain, accountOwner()) }
			},
			addChainAccount: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!hasPathAccounts(chain)) throw new Error(`${chain.coin} accounts are not added by path`)
				const epoch = activitySessionEpoch
				const { truth } = await ensureManagersForSeed('addChainAccount')
				const owner = accountOwner(truth)
				const path = params.path ? pathToBip32(parseAccountPath(params.path)) : nextAccountPath(chain, chainAccounts(chain, owner).map(account => account.path))
				// The KeepKey first: a path it refuses must not be saved.
				const address = await deriveChainAddress(engine.wallet, chainAtPath(chain, parseAccountPath(path)))
				if (!address) throw new Error(`The KeepKey gave no address for ${path}`)
				if (epoch !== activitySessionEpoch || owner.hidden !== engine.isPassphraseWallet) throw new Error('The wallet changed. Add the account again.')
				addAccount(chain, owner, { path, address })
				if (!owner.hidden) saveCachedPubkey(owner.deviceId, chain.id, path, '', address, '')
				publishWalletWatchPubkeys([{ caip: chain.caip, chainId: chain.id, pubkey: address, path }], currentBalanceRefreshScope())
				return { accounts: chainAccounts(chain, owner), path }
			},
			removeChainAccount: async ({ chainId, path }) => {
				const chain = getAllChains().find(c => c.id === chainId)
				if (!chain) throw new Error(`Unknown chain: ${chainId}`)
				const owner = accountOwner(engine.currentSeedEthAddress ?? (await ensureManagersForSeed('removeChainAccount')).truth)
				removeAccount(chain, owner, path)
				return { accounts: chainAccounts(chain, owner) }
			},
			setBtcSelectedXpub: async (params) => {
				btcAccounts.setSelectedXpub(params.accountIndex, params.scriptType)
			},
			getBtcAddressIndices: async (params) => {
				const { xpub, scriptType } = params
				if (!xpub) throw new Error('xpub required')
				return await btcAddressIndicesFor(xpub, scriptType)
			},

			// ── EVM multi-address ────────────────────────────────────
			listVaults: () => listRegisteredVaults(),
			getVaultPortfolios: params => vaultPortfolios.get(!!params?.refresh),
			setVaultTotalInclusion: params => {
				vaultPortfolios.setInclusion(params.vaultId, params.include)
				notifyVaultsChanged()
				return { success: true as const }
			},
			vaultAccountGet: params => readVaultAssetAccount(params),
			safeOpenVaultAccount: async params => {
				const epoch = activitySessionEpoch
				const verified = await readVaultAssetAccount(params)
				if (!verified.safe || epoch !== activitySessionEpoch) throw new Error('Select a verified Safe account for this wallet session')
				await safeMultisig.importAccount({ address: verified.safe.address, name: verified.safe.name, expectedOwners: verified.safe.owners, expectedThreshold: verified.safe.threshold })
				if (epoch !== activitySessionEpoch) throw new Error('Wallet changed. Select and verify the vault account again.')
				return verified
			},
			vaultAddPreview: params => vaultImporter.preview(params),
			vaultAddConfirm: params => vaultImporter.confirm(params),
			listSavedVaults: async () => {
				if (!engine.isPassphraseWallet) syncBitcoinVaultBook()
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) || watchOnlyViewBtcOnly
				return vaultAddressEntries().map(e => e.vault!).filter(v => !bitcoinOnly || v.type === 'bitcoin-multisig')
			},
			recheckNearSwapDeposit: async ({ quoteId }) => {
				requireOnline('NEAR Intents deposit review')
				const { assertNearIntentsPlainDeposit } = await import('./near-intents-deposit')
				const expected = swapQuoteLeases.nearDepositForRecheck(quoteId, activitySessionEpoch)
				const identity = await assertNearIntentsPlainDeposit(expected)
				// A wallet change or expiry while fetching invalidates this reply.
				swapQuoteLeases.nearDepositForRecheck(quoteId, activitySessionEpoch)
				return identity
			},
			checkNearDepositAddress: async ({ chainId, address }) => {
				requireOnline('NEAR Intents address check')
				const { checkNearDepositAddress } = await import('./near-deposit-identity')
				return checkNearDepositAddress(getAllChains().find(chain => chain.id === chainId), address)
			},
			checkVaultDestination: async (params) => { await verifyKnownVaultDestination(params.networkId, params.address, params.assetCaip); return { allowed: true } },
			safeList: async (params?: { saved?: boolean } | void) => {
				// Only browsing opts in. Signing, import and transaction checks
				// always rederive the live owner through safeMultisig.list().
				const saved = params?.saved ? localSafeSession() : null
				const context = saved ? safeMultisig.listSaved(saved) : await safeMultisig.list()
				if (context.session !== safeSessionKey()) throw new Error('Wallet changed. Reopen Multisig.')
				const endpoint = getEvmSimulationEndpoint(8453)
				const pioneerSource = endpoint.startsWith('eip155:')
				const ready = pioneerSource ? cachedPioneerEvmReadSupport() : true
				return { ...context, rpcReady: ready, rpcSource: pioneerSource ? 'Pioneer' : new URL(endpoint).host }
			},
			safeDiscover: (params) => safeMultisig.discover(params),
			safePrepareCreate: (params) => safeMultisig.prepareCreate(params),
			safeSaveSetup: (params) => safeMultisig.saveSetup(params),
			safeImport: (params) => safeMultisig.importAccount(params),
			safeInspect: (params) => safeMultisig.inspectAccount(params),
			safeSync: (params) => safeMultisig.sync(params),
			safePublish: (params) => safeMultisig.publish(params),
			safeRefresh: (params) => safeMultisig.refresh(params),
			safePropose: (params) => safeMultisig.propose(params),
			safeImportProposal: (params) => safeMultisig.importProposal(params),
			safeSigningData: (params) => safeMultisig.signingData(params),
			safeAddSignature: (params) => safeMultisig.addSignature(params),
			safePrepareExecute: (params) => safeMultisig.prepareExecute(params),
			safeBroadcast: (params) => safeMultisig.broadcast(params),
			getEvmAddresses: async () => {
				if (!engine.wallet) throw new Error('No device connected')
				const { truth } = await ensureManagersForSeed('getEvmAddresses')
				if (!evmAddresses.isInitialized) {
					await evmAddresses.initialize(engine.wallet as any)
				}
				stampManagers(truth)
				return evmAddresses.toAddressSet()
			},
			addEvmAddressIndex: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const scope = currentBalanceRefreshScope()
				const result = await evmAddresses.addIndex(engine.wallet as any, params.index)
				if (scope) publishWalletWatchPubkeys(evmAddresses.getAllPubkeyEntries(getAllChains().filter(chain => chain.chainFamily === 'evm')), scope)
				return result
			},
			removeEvmAddressIndex: async (params) => {
				return evmAddresses.removeIndex(params.index)
			},
			setEvmSelectedIndex: async (params) => {
				evmAddresses.setSelectedIndex(params.index)
			},

			// ── Custom tokens ────────────────────────────────────────
			addCustomToken: async (params) => {
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)

				// ── Solana SPL token ──────────────────────────────────────────
				// No EVM chainId / eth_call path — resolve via the Solana RPC +
				// Jupiter and persist with the /token: namespace. Mint case is
				// preserved (base58 is case-sensitive).
				if (chain.chainFamily === 'solana') {
					const mint = params.contractAddress.trim()
					const { SOLANA_MINT_RE, resolveSolanaMint } = await import('./solana-token')
					if (!SOLANA_MINT_RE.test(mint)) throw new Error('Invalid Solana mint address')
					const endpoint = getSetting('solana_rpc_endpoint') || undefined
					const meta = await resolveSolanaMint(mint, endpoint)
					if (!meta) throw new Error('Not a valid SPL token mint')
					const token: CustomToken = {
						chainId: chain.id,
						contractAddress: mint,
						symbol: meta.symbol,
						name: meta.name,
						decimals: meta.decimals,
						networkId: chain.networkId,
						iconUrl: meta.iconUrl,
					}
					dbAddCustomToken(token)
					return token
				}

				if (!chain.chainId) throw new Error('Chain has no EVM chainId')
				const rpcUrl = getEvmRpcSource(chain)
				if (!rpcUrl) throw new Error(`No RPC URL for chain ${chain.coin}`)
				const addr = params.contractAddress.trim()
				if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) throw new Error('Invalid contract address')
				const meta = await getTokenMetadata(rpcUrl, addr)
				// Best-effort logo resolve. Don't block persistence on a slow CDN
				// or rate-limited CoinGecko response — fail open to no icon.
				const { resolveTokenIcon } = await import('./evm-token-icons')
				let iconUrl: string | undefined
				try {
					iconUrl = (await resolveTokenIcon(params.chainId, addr)) || undefined
				} catch (e: any) {
					console.warn(`[addCustomToken] icon resolve threw, persisting without:`, e?.message || e)
				}
				const token: CustomToken = {
					chainId: params.chainId,
					contractAddress: addr,
					symbol: meta.symbol,
					name: meta.name,
					decimals: meta.decimals,
					networkId: chain.networkId,
					iconUrl,
				}
				dbAddCustomToken(token)
				// Check every tracked address of this wallet for the new token, through the gateway (one cheap
				// token-balance read each, no portfolio refresh), so the dialog can say where it is held.
				const holdings: Array<{ address: string; balance: string }> = []
				if (evmAddresses.isInitialized && chain.networkId) {
					const pioneer = await getPioneer()
					await Promise.all(evmAddresses.toAddressSet().addresses.map(async ({ address }) => {
						try {
							const balance = readPioneerTokenBalance(await pioneer.GetTokenBalance({ networkId: chain.networkId, address, contractAddress: addr }), `${token.symbol} balance`)
							if (parseFloat(balance) > 0) holdings.push({ address, balance })
							// The gateway just confirmed this balance, zero included: keep it locally, whatever it says later.
							if (!engine.isPassphraseWallet) saveLocalTokenBalance(address, chain.id, { caip: `${chain.networkId}/erc20:${addr.toLowerCase()}`, symbol: token.symbol, name: token.name, balance, balanceUsd: 0, priceUsd: 0, contractAddress: addr, networkId: chain.networkId, icon: token.iconUrl, decimals: token.decimals, type: 'token' }, Date.now())
						} catch (e: any) { console.warn(`[addCustomToken] holdings read failed for ${address.slice(0, 8)}:`, e?.message || e) }
					}))
				}
				return { ...token, holdings }
			},
			getLocalTokens: async ({ chainId, owner }) => engine.isPassphraseWallet ? [] : loadLocalTokenBalances(owner, chainId),
			removeCustomToken: async (params) => {
				dbRemoveCustomToken(params.chainId, params.contractAddress)
			},
			getCustomTokens: async () => {
				return getCustomTokens()
			},
			setCustomTokenIcon: async (params) => {
				// User-supplied icon (data URL or http(s) URL). Cap at ~256KB raw bytes
				// so a long-tail upload doesn't bloat sqlite or the in-memory token list.
				// 256KB ≈ 350K base64 chars. Reject schemes other than data: / http(s):
				// to keep the value renderable from the WebView and to avoid storing
				// random arbitrary protocols.
				const u = (params.iconUrl || '').trim()
				if (!u) throw new Error('iconUrl required')
				if (!/^(data:image\/(png|jpe?g|webp|svg\+xml|gif);base64,|https?:\/\/)/i.test(u)) {
					throw new Error('iconUrl must be a data:image/* (base64) or http(s) URL')
				}
				if (u.length > 350_000) throw new Error('Icon too large (max ~256KB)')
				const ok = dbSetCustomTokenIcon(params.chainId, params.contractAddress, u)
				if (!ok) throw new Error('Token row not found — Add it first')
				const found = getCustomTokens().find(t => t.chainId === params.chainId && t.contractAddress.toLowerCase() === params.contractAddress.toLowerCase())
				if (!found) throw new Error('Token row not found after update')
				return found
			},

			// ── Chain discovery (Pioneer catalog) ────────────────────
			browseChains: async (params) => {
				await loadChainCatalog()
				const q = (params.query || '').trim()
				const page = Math.max(params.page || 0, 0)
				const pageSize = Math.min(Math.max(params.pageSize || 20, 5), 50)
				return browseChains(q, page, pageSize)
			},

			// ── Custom chains ────────────────────────────────────────
			addCustomChain: async (params) => {
				if (!params.chainId || params.chainId < 1) throw new Error('Invalid chainId')
				if (!params.name?.trim()) throw new Error('Chain name required')
				if (!params.symbol?.trim()) throw new Error('Gas token symbol required')
				try {
				const rpcParsed = new URL(params.rpcUrl?.trim() || '')
				if (rpcParsed.protocol !== 'http:' && rpcParsed.protocol !== 'https:') throw new Error()
				// SSRF protection: block private/internal hostnames
				const host = rpcParsed.hostname.toLowerCase()
				const BLOCKED_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\])$/
				const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost']
				if (BLOCKED_HOSTS.test(host) || BLOCKED_SUFFIXES.some(s => host.endsWith(s))) {
					throw new Error('RPC URL must not point to private/internal networks')
				}
				// DNS rebinding protection: resolve hostname and reject if it points to a private IP.
				// Check both IPv4 and IPv6; reject on DNS failure (fail-closed).
				const isPrivateIP = (ip: string) =>
					/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|0\.0\.0\.0)/.test(ip) ||
					/^(::1|fe80:|fc00:|fd00:|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.))/.test(ip) ||
					ip === '::' || ip === '0:0:0:0:0:0:0:1'
				for (const family of [4, 6] as const) {
					try {
						const resolved = await Bun.dns.lookup(host, { family: family === 4 ? 'IPv4' : 'IPv6' } as any)
						if (resolved && resolved.length > 0) {
							for (const entry of resolved) {
								const ip = typeof entry === 'string' ? entry : entry.address
								if (ip && isPrivateIP(ip)) {
									throw new Error('RPC URL must not point to private/internal networks (DNS resolved to private IP)')
								}
							}
						}
					} catch (dnsErr: any) {
						if (dnsErr.message?.includes('private/internal')) throw dnsErr
						// IPv6 lookup may legitimately fail if no AAAA record; only block if IPv4 also fails
						if (family === 4) {
							throw new Error('RPC URL hostname could not be resolved — cannot verify it is not a private address')
						}
					}
				}
			} catch (e: any) {
				if (e.message?.includes('private/internal')) throw e
				throw new Error('Valid http/https RPC URL required')
			}
				// Prevent duplicate built-in chains
				const existing = getAllChains().find(c => c.chainId === String(params.chainId))
				if (existing) throw new Error(`Chain ${params.chainId} already exists as ${existing.coin}`)
				addCustomChainDb(params)
				customChainDefs = customChainDefs.filter(c => c.id !== `evm-custom-${params.chainId}`)
				customChainDefs.push(customChainToChainDef(params))
			},
			removeCustomChain: async (params) => {
				removeCustomChainDb(params.chainId)
				customChainDefs = customChainDefs.filter(c => c.id !== `evm-custom-${params.chainId}`)
			},
			getCustomChains: async () => {
				return getCustomChains()
			},

			// ── Token visibility (spam filter) ───────────────────────
			setTokenVisibility: async (params) => {
				const caip = params.caip?.trim()
				if (!caip) throw new Error('caip required')
				if (params.status !== 'visible' && params.status !== 'hidden') throw new Error('status must be visible or hidden')
				dbSetTokenVisibility(caip, params.status)
				// Notify any other view (Dashboard, etc.) that visibility changed
				// so it can refetch instead of holding the stale on-mount snapshot.
				try { rpc.send['token-visibility-changed']({ caip, status: params.status }) } catch { /* webview not ready */ }
			},
			removeTokenVisibility: async (params) => {
				const caip = params.caip?.trim()
				if (!caip) throw new Error('caip required')
				dbRemoveTokenVisibility(caip)
				try { rpc.send['token-visibility-changed']({ caip, status: null }) } catch { /* webview not ready */ }
			},
			getDashboard: async () => {
				const groups = dashboardsSnapshot(listDashboards(), listDashboardTiles(), deviceId => engine.isPassphraseWallet ? null : getCachedBalances(deviceId), dashboardNameOf)
				if (engine.isPassphraseWallet || !groups.some(g => g.tiles.some(t => t.config.kind === 'token'))) return groups
				const wallets = getAllDeviceSnapshots().map(d => getCachedBalances(d.deviceId)?.balances ?? [])
				const caips = new Map(getAllChains().map(c => [c.id, c.caip]))
				return groups.map(g => ({ ...g, tiles: g.tiles.map(t => t.config.kind === 'token' ? { ...t, held: tokenHeld(t.config.caip, wallets, id => caips.get(id)) } : t) }))
			},
			getAddressPortfolio: async (params) => {
				const { networkId, address } = params ?? {}
				if (typeof networkId !== 'string' || typeof address !== 'string' || !address || address.length > 200) throw new Error('networkId and address required')
				requireOnline('address balance')
				return readAddressPortfolio(networkId, address, params.force === true)
			},
			getDashboardSources: async () => {
				if (!engine.isPassphraseWallet) syncBitcoinVaultBook()
				return {
					devices: engine.isPassphraseWallet ? [] : getAllDeviceSnapshots().map(d => ({ deviceId: d.deviceId, label: d.label, totalUsd: d.totalUsd, updatedAt: d.updatedAt })),
					vaults: vaultAddressEntries().map(e => e.vault).filter((v): v is NonNullable<typeof v> => !!v).map(v => ({ id: v.id, name: v.name, address: v.address, chainId: v.chainId })),
				}
			},
			saveDashboardTile: async (params) => {
				const parsed = parseDashboardTile(params)
				if (!parsed.ok) throw new Error(parsed.error)
				saveDashboardTile(parsed.tile)
			},
			createDashboard: async (params) => {
				const name = parseDashboardName(params?.name)
				if (!name) throw new Error('Give the dashboard a name (up to 40 characters)')
				const id = crypto.randomUUID().slice(0, 8)
				createDashboard(id, name)
				return { id }
			},
			renameDashboard: async (params) => {
				const name = parseDashboardName(params?.name)
				if (!name || typeof params?.id !== 'string') throw new Error('Give the dashboard a name (up to 40 characters)')
				renameDashboard(params.id, name)
			},
			deleteDashboard: async (params) => { if (typeof params?.id !== 'string') throw new Error('id required'); deleteDashboard(params.id) },
			exportDashboard: async (params) => {
				const dashboard = listDashboards().find(d => d.id === params?.dashboardId)
				if (!dashboard) throw new Error('That dashboard no longer exists')
				return exportDashboard(listDashboardTiles().filter(t => t.dashboardId === dashboard.id), params?.includePrivate === true, dashboard.name)
			},
			exportDashboardTile: async (params) => {
				const tile = listDashboardTiles().find(t => t.id === params?.id)
				if (!tile) throw new Error('That tile no longer exists')
				return exportDashboard([tile], true)
			},
			importDashboard: async (params) => {
				if (typeof params?.json !== 'string' || params.json.length > 1_000_000) throw new Error('Paste a dashboard file')
				const { name, tiles, skipped } = parseDashboardImport(params.json, () => crypto.randomUUID().slice(0, 8))
				if (!tiles.length && !name) return { added: 0, skipped, dashboardId: params.dashboardId }
				let dashboardId = params.dashboardId
				if (name) { dashboardId = crypto.randomUUID().slice(0, 8); createDashboard(dashboardId, name) }
				else if (!listDashboards().some(d => d.id === dashboardId)) throw new Error('That dashboard no longer exists')
				const devices = new Set(getAllDeviceSnapshots().map(d => d.deviceId))
				const vaults = new Set(vaultAddressEntries().map(e => e.vault?.id))
				let added = 0
				for (const tile of tiles) {
					// A friend's KeepKey or vault does not exist here: say so instead of adding an empty tile.
					if (tile.config.kind === 'keepkey' && !devices.has(tile.config.deviceId)) { skipped.push('A KeepKey tile was left out: that KeepKey is not saved on this computer'); continue }
					if (tile.config.kind === 'vault' && !vaults.has(tile.config.vaultId)) { skipped.push('A vault tile was left out: that vault is not saved on this computer'); continue }
					try { saveDashboardTile({ ...tile, dashboardId, position: added }); added++ } catch (e: any) { skipped.push(e?.message || 'A tile could not be saved') }
				}
				return { added, skipped, dashboardId }
			},
			deleteDashboardTile: async (params) => {
				if (typeof params?.id !== 'string' || !params.id) throw new Error('id required')
				deleteDashboardTile(params.id)
			},
			reorderDashboardTiles: async (params) => {
				if (typeof params?.dashboardId !== 'string' || !Array.isArray(params.ids) || !params.ids.every((id: unknown) => typeof id === 'string')) throw new Error('dashboardId and ids required')
				reorderDashboardTiles(params.dashboardId, params.ids)
			},
			setTokenName: async (params) => {
				const caip = params.caip?.trim()
				if (!caip) throw new Error('caip required')
				const symbol = String(params.symbol ?? '').trim()
				if (symbol.length > 16) throw new Error('Token name must be at most 16 characters')
				dbSetTokenName(caip, symbol)
			},
			getTokenVisibilityMap: async () => {
				const map = getAllTokenVisibility()
				return Object.fromEntries(map)
			},

			// ── Zcash Shielded (Orchard) ────────────────────────────
			zcashCachedBalance: async () => {
				// Display only. The device + seed scope is available independently
				// of sidecar startup, verification, or a running native scan.
				if (engine.getDeviceState().state !== 'ready' || watchOnlyViewDeviceId) return null
				return cachedShieldedAmounts(savedZcashMemory(), Date.now())
			},
			zcashShieldedStatus: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				const peek = params?.mode === 'peek'
				if (!peek && !isSidecarReady()) await startSidecar()
				// Sidecar readiness doesn't depend on firmware — it runs independently.
				// Firmware check only matters for device operations (FVK export, signing).
				const sidecarReady = isSidecarReady()
				const fvkLoaded = hasFvkLoaded()
				const cached = params?.mode ? null : getCachedFvk()
				const scanState = getScanState()
				// Privacy tab opening is the natural trigger for "validate the local
				// wallet against the chain". Fires once per session, in the background;
				// status response stays fast, scan-progress events drive any UI.
				if (!peek) maybeStartBackgroundWalletVerification()
				const result = {
					ready: sidecarReady,
					fvk_loaded: fvkLoaded,
					address: zcashDeviceVerified ? cached?.address ?? null : null,
					fvk: zcashDeviceVerified ? cached?.fvk ?? null : null,
					synced_to: scanState.syncedTo,
					scanning: scanState.scanning,
					scanProgress: scanState.scanProgress,
					scanFailed: scanState.scanFailed,
					keepkey_release_block: scanState.releaseBlock,
					// `verified` now means the cached FVK was PROVEN to match the
					// connected device — not merely "scanned to tip". `synced` keeps
					// the old scan-freshness signal for clients that want both.
					verified: zcashDeviceVerified,
					synced: zcashVerifiedThisSession,
					verifying: zcashBackgroundVerifyInFlight,
				}
				if (!peek) console.log(`[zcash] zcashShieldedStatus → ready=${result.ready} fvk=${fvkLoaded} verified=${result.verified} synced=${result.synced} verifying=${result.verifying} synced_to=${scanState.syncedTo}`)
				return result
			},
			// Read-only diagnostic: does the cached shielded balance actually belong
			// to the CONNECTED device? Derives the Orchard FVK fresh from the device
			// (silent, no button) and compares its `ak` to the cached one. Does NOT
			// mutate the sidecar/db. `match: false` means the shown balance is from a
			// different/stale wallet and is not spendable here.
			zcashVerifyDevice: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				if (typeof (engine.wallet as any).zcashGetOrchardFVK !== 'function') {
					throw new Error('Device firmware does not support Orchard FVK export')
				}
				const cached = getCachedFvk()
				const deviceFvk = await exportOrchardFvk(engine.wallet, params?.account ?? 0)
				const deviceAk = Buffer.from(deviceFvk.ak).toString('hex')
				const cachedAk = cached?.fvk?.ak ?? null
				const match = !!cachedAk && cachedAk.toLowerCase() === deviceAk.toLowerCase()
				const result = {
					match,
					deviceAk,
					cachedAk,
					cachedAddress: cached?.address ?? null,
					message: cachedAk === null
						? 'No cached FVK — nothing to compare (wallet not initialized).'
						: match
							? 'OK: the cached shielded balance belongs to the connected device.'
							: 'MISMATCH: cached shielded balance is NOT from the connected device — stale/another wallet, not spendable here.',
				}
				console.log(`[zcash] zcashVerifyDevice → match=${match}`)
				return result
			},
			zcashShieldedInit: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!isSidecarReady()) await startSidecar()
				if (hasFvkLoaded()) {
					if (!await ensureZcashDeviceMatch(0)) throw new Error('Connect this wallet to verify shielded ZEC')
					const cached = getCachedFvk()
					if (cached) return cached
				}
				// Otherwise get from device — newly-loaded FVK invalidates any prior
				// wallet validation, since notes for a different ak shouldn't carry over.
				if (!engine.wallet) throw new Error('No device connected')
				// initializeOrchardFromDevice updates the in-process FVK cache itself.
				const result = await initializeOrchardFromDevice(engine.wallet as any, params?.account ?? 0)
				// FVK came straight from the connected device → it is device-verified
				// by construction, but the unspent set still needs a fresh scan.
				zcashVerifiedThisSession = false
				zcashDeviceVerified = true
				return result
			},
			zcashShieldedScan: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				// Direct RPC callers (and the REST handler that mirrors this) may not
				// have gone through the Privacy tab's auto-init path, so the sidecar
				// could have no FVK loaded — `scanOrchardNotes` would then fail with
				// "No FVK set". Refresh from device first if needed.
				await ensureFvkLoaded(engine.wallet, 0)
				// Scan returns { balance, notes_found, ... }, so it is a balance-exposing
				// path — prove the cached FVK belongs to the connected device first, or a
				// stale/other-wallet FVK would surface a phantom balance via a scan request
				// (reviewer#2). ensureFvkLoaded only loads-if-absent; it does NOT verify.
				// force=true: the user pressing "Sync" expects a real device round-trip
				// every time, ignoring the sticky session flag — on mismatch this purges
				// the stale FVK + notes and re-derives, repairing a stale wallet from the
				// UI without a manual DB wipe. Reuses the coalesced-purge path instead of
				// mutating the module-global zcashDeviceVerified (which would open a
				// transient window where a concurrent balance read throws "not verified").
				// quick (the header refresh): an incremental scan that trusts this
				// session's verification instead of a device prompt on every click.
				if (!await ensureZcashDeviceMatch(0, !(params?.quick && params.startHeight == null && !params.fullRescan))) {
					throw new Error('Connect this wallet to verify shielded ZEC')
				}
				const result = await scanOrchardNotes(params?.startHeight, params?.fullRescan)
				// A successful scan validates the wallet against the chain — even an
				// incremental one from synced_to brings the unspent set up to truth.
				zcashVerifiedThisSession = true
				return result
			},
			// ── Safe multisig (read side) ─────────────────────────────
			safeChains: async () => {
				const { safeTxServices } = await import('./safe')
				return [...(await safeTxServices()).keys()]
			},
			safeMine: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (!evmAddresses.isInitialized) await evmAddresses.initialize(engine.wallet)
				const owner = evmAddresses.getSelectedAddress()?.address
				if (!owner) throw new Error('No EVM address')
				const { listOwnedSafes, readSafe } = await import('./safe')
				const found = [...new Set([...await listOwnedSafes(params.chainId, owner), ...createdSafes(params.chainId).map(s => s.address)])]
				// The service only suggests Safes; keep those whose contract lists us as an owner.
				// A failed read is reported, never dropped: an empty list must mean "none", not "could not check".
				const reads = await Promise.all(found.map(address => readSafe(params.chainId, address)
					.then(info => ({ address, info, error: null }), (e: any) => ({ address, info: null, error: String(e?.message || e) }))))
				const safes = reads.flatMap(r => r.info && r.info.owners.some(o => o.toLowerCase() === owner.toLowerCase()) ? [r.info] : [])
				const errors = reads.flatMap(r => r.error ? [{ address: r.address, error: r.error }] : [])
				return { owner, safes, errors }
			},
			safePending: async (params) => {
				const { readSafe, pendingSafeTxs } = await import('./safe')
				const info = await readSafe(params.chainId, params.address)
				return { info, pending: await pendingSafeTxs(info) }
			},
			safeCreatePlan: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (!evmAddresses.isInitialized) await evmAddresses.initialize(engine.wallet)
				const payer = evmAddresses.getSelectedAddress()
				if (!payer) throw new Error('No EVM address')
				const { planSafeCreate, checkBeforeCreate } = await import('./safe-create')
				const { listOwnedSafes } = await import('./safe')
				const plan = planSafeCreate(params.chainId, params.owners, params.threshold, String(Date.now()))
				await checkBeforeCreate(plan, safeReader(params.chainId))
				const source = `eip155:${params.chainId}`
				const [gasPrice, balance, payerSafes] = await Promise.all([getEvmGasPrice(source), getEvmBalance(source, payer.address), listOwnedSafes(params.chainId, payer.address)])
				const fee = gasPrice * safeCreateGasLimit(plan.owners.length)
				// A contract owner (or an address with code on another chain only) needs a closer look.
				const read = safeReader(params.chainId)
				// EIP-7702 delegated wallets (0xef0100 + 20 bytes) still sign with their own key, like any wallet.
				const isKey = (code: string) => code === '0x' || /^0xef0100[0-9a-f]{40}$/i.test(code)
				const ownerCode = Object.fromEntries(await Promise.all(plan.owners.map(async o => [o, isKey(await read.getCode(o)) ? 'none' : 'contract'] as const)))
				return {
					ownerCode,
					plan, payer: payer.address, fee: fee.toString(), balance: balance.toString(),
					payerOwnsSafe: payerSafes.length > 0 || ownsCreatedSafe(params.chainId, payer.address),
					advancedMode: getAdvancedModeEnabled() ?? null,
					unverifiedConfirm: confirmsUnverifiedTx(engine.getDeviceState().capabilities),
					calldataHash: (await import('ethers')).ethers.utils.keccak256(plan.data),
				}
			},
			safeCreate: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (!evmAddresses.isInitialized) await evmAddresses.initialize(engine.wallet)
				const payer = evmAddresses.getSelectedAddress()
				if (!payer) throw new Error('No EVM address')
				const { planSafeCreate, checkBeforeCreate, checkCreatedSafe } = await import('./safe-create')
				const { listOwnedSafes } = await import('./safe')
				// Recomputed, never taken from the screen; it must land where the user was shown.
				const plan = planSafeCreate(params.chainId, params.owners, params.threshold, params.saltNonce)
				if (plan.predicted !== params.predicted) throw new Error('The Safe would not land at the address you reviewed')
				// Under AdvancedMode a swapped blind call could approve a transaction for a Safe the payer
				// already owns, permanently. A payer that owns no Safe here has nothing to approve.
				if ((await listOwnedSafes(params.chainId, payer.address)).length > 0 || ownsCreatedSafe(params.chainId, payer.address)) {
					throw new Error(`Pay from an account that owns no Safe on this chain; ${payer.address} already owns one`)
				}
				const read = safeReader(params.chainId)
				await checkBeforeCreate(plan, read)
				const source = `eip155:${params.chainId}`
				const gasLimit = safeCreateGasLimit(plan.owners.length)
				const [gasPrice, nonce, balance] = await Promise.all([getEvmGasPrice(source), getEvmNonce(source, payer.address), getEvmBalance(source, payer.address)])
				// ponytail: no OP Stack L1 data fee in this check (Base/Optimism); it is a fraction of a cent here.
				if (balance < gasPrice * gasLimit) throw new Error(`${payer.address} needs at least ${Number(gasPrice * gasLimit) / 1e18} for the network fee`)

				const setAdvancedMode = async (enabled: boolean) => {
					providerKeySession.onPolicy({ policyName: 'AdvancedMode', enabled })
					const apply = () => engine.wallet!.applyPolicy({ policyName: 'AdvancedMode', enabled })
					if (engine.isEmulator) await emuSigningOp(apply, { operation: 'applyPolicy', opLabel: `${enabled ? 'Enable' : 'Disable'} AdvancedMode policy` })
					else await apply()
					clearFeaturesCache()
					await engine.refreshFeaturesSnapshot()
					if (getAdvancedModeEnabled() !== enabled) throw new Error(`AdvancedMode did not turn ${enabled ? 'on' : 'off'}`)
				}
				// Capability firmware signs it after its own NOT VERIFIED warning.
				// Firmware 7.16 has no decoder for the factory call, so it signs only under AdvancedMode.
				// Desktop holds the device for that window and turns AdvancedMode off right after.
				const wasOn = getAdvancedModeEnabled() === true || confirmsUnverifiedTx(engine.getDeviceState().capabilities)
				let signed: any
				engine.exclusiveHolder = 'creating a Safe'
				try {
					if (!wasOn) await setAdvancedMode(true)
					try {
						signed = await engine.wallet.ethSignTx({
							addressNList: evmAddressPath(payer.addressIndex), chainId: params.chainId,
							nonce: `0x${nonce.toString(16)}`, gasLimit: `0x${gasLimit.toString(16)}`, gasPrice: `0x${gasPrice.toString(16)}`,
							to: plan.factory, value: '0x0', data: plan.data,
						} as any)
					} finally {
						if (!wasOn) await setAdvancedMode(false)
					}
				} finally {
					engine.exclusiveHolder = null
				}
				const txHash = await broadcastEvmTx(source, signed?.serialized || signed?.serializedTx, payer.address)
				const receipt = await waitForTxReceipt(source, txHash, 180_000, 3_000, payer.address)
				if (!receipt) throw new Error(`Sent ${txHash}, but it was not mined within 3 minutes. Check it in a block explorer before trying again.`)
				if (!receipt.status) throw new Error(`The create transaction ${txHash} failed on chain`)
				await checkCreatedSafe(plan, read)
				if (!engine.isPassphraseWallet) {
					const list = JSON.parse(getSetting('safe_created') || '[]')
					setSetting('safe_created', JSON.stringify([...list, { chainId: params.chainId, address: plan.predicted, owners: plan.owners }]))
				}
				return { address: plan.predicted, txHash }
			},
			safeConfirm: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const firmware = engine.getDeviceState().firmwareVersion
				// 7.16 shows every SafeTx field on the device; older firmware only shows hashes.
				if (!firmware || versionCompare(firmware, '7.16.0') < 0) throw new Error('Signing Safe transactions needs KeepKey firmware 7.16 or newer. Update it from Settings (opt in to new firmware).')
				if (!evmAddresses.isInitialized) await evmAddresses.initialize(engine.wallet)
				const me = evmAddresses.getSelectedAddress()
				if (!me) throw new Error('No EVM address')
				const { readSafe, pendingSafeTxs, postConfirmation } = await import('./safe')
				const { safeTypedData, safeSignature, checkConfirmation } = await import('./safe-core')
				// Everything is re-read here; nothing the screen sent is trusted except which proposal.
				const info = await readSafe(params.chainId, params.address)
				if (!info.owners.some(o => o.toLowerCase() === me.address.toLowerCase())) throw new Error(`${me.address} is not an owner of this Safe`)
				const tx = (await pendingSafeTxs(info)).find(t => t.safeTxHash.toLowerCase() === params.safeTxHash.toLowerCase())
				if (!tx) throw new Error('This proposal is no longer pending, or its fields do not produce that hash')
				if (!tx.hashMatches) throw new Error("Safe's service published a different hash for this proposal. Do not sign it.")
				const signOp = () => signTypedDataWithFeatures(engine.wallet!, { addressNList: evmAddressPath(me.addressIndex), typedData: safeTypedData(info.chainId, info.address, info.version, tx) } as any)
				const result: any = engine.isEmulator ? await emuSigningOp(signOp, { operation: 'ethSignTypedData', chain: 'Ethereum' }) : await signOp()
				const signature = safeSignature(typeof result === 'string' ? result : result?.signature)
				if (checkConfirmation(tx.safeTxHash, info.owners, { owner: me.address, signature }) !== 'verified') {
					throw new Error('The KeepKey signature does not recover to your owner address for this hash; it was not sent')
				}
				await postConfirmation(info.chainId, tx.safeTxHash, signature)
				return { signature }
			},
			zcashShieldedBalance: async () => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (hasFvkLoaded() && !zcashDeviceVerified) {
					maybeStartBackgroundWalletVerification()
					throw new Error('Zcash wallet is not verified against the connected device yet')
				}
				return refreshShieldedBalance()
			},
			zcashShieldedSend: async (params) => {
				const sessionEpoch = activitySessionEpoch // the wallet session this send belongs to
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				const account = (params as any)?.account ?? 0
				if (account !== 0) throw new Error('Only account 0 is supported; multi-account shielded sends are not implemented')
				const sendRoute = zcashPrivateSendRoute(params.recipient, params.memo)
				await ensureFvkLoaded(engine.wallet, 0)
				// FAIL-CLOSED: prove the FVK we're about to spend from belongs to the
				// CONNECTED device before building anything. On mismatch this purges
				// the stale wallet and re-derives from the device — so a wrong-signer
				// spend (which consensus rejects with "could not validate orchard
				// proof") can never be built. A device-comms failure throws and
				// aborts the send rather than proceeding on unverified state.
				await ensureZcashDeviceMatch(account, true)
				await ensureZcashScanFresh()
				// FVK already loaded means device supports Orchard — skip version check
				// (version string may not be populated yet at call time)
				// On the emulator, route the device-signing call through emuSigningOp so the
				// confirm UI pops + ButtonAck/DLD get pre-written. Without this the firmware
				// busy-loops in confirm_helper() and the watchdog SIGKILLs the bun process.
				const signWrap = engine.isEmulator
					? <T,>(fn: () => Promise<T>) => emuSigningOp(fn, {
						operation: 'zcashShieldedSend', chain: 'Zcash',
						to: params.recipient, value: zecAmount(params.amount), memo: params.memo,
					}) as Promise<T>
					: undefined
				try { rpc.send['send-progress']({ step: 'building' }) } catch { /* webview not ready */ }
				const onProgress = (step: string, batch?: { index: number; total: number; fee?: number; phase?: string }) => {
					try { rpc.send['send-progress']({ step, batch }) } catch { /* webview not ready */ }
				}
				// ZIP-320: a tex1 recipient only accepts transparent funds, so it is
				// paid in two transactions via a one-time transparent address.
				if (sendRoute !== 'tex') await anchorExpectedShielded()
				const result = await sendZcashByRoute<{ txid: string; txids?: string[]; unsentZat?: number; unsentReason?: string }>(params.recipient, params.memo, {
					tex: async () => (await import("./txbuilder/zcash-tex-send")).sendTex(engine.wallet as any, {
						recipient: params.recipient,
						amount: params.amount,
						account,
					}, { signWrap, onProgress }),
					unshield: async () => (await import("./txbuilder/zcash-deshield")).deshieldZec(engine.wallet as any, {
						recipient: params.recipient.trim(), amount: params.amount, account,
					}, { signWrap, onProgress, onBroadcast: tx => { expectShieldedDelta(-(tx.value + (tx.fee ?? 0))); rememberPendingTransparent(tx.txid, params.recipient, tx.value) } }),
					shielded: () => sendShielded(engine.wallet as any, {
						recipient: params.recipient,
						amount: params.amount,
						memo: params.memo,
					}, { signWrap, onProgress, onBroadcast: tx => expectShieldedDelta(-(tx.pay + tx.fee)) }),
				})
				try { rpc.send['send-progress']({ step: 'complete', detail: result.txid }) } catch { /* webview not ready */ }
				// A split send that stopped part-way still moved money: record what was sent.
				const unsentZat = (result as { unsentZat?: number }).unsentZat ?? 0
				logZcashShieldedActivity(sendRoute === 'unshield' ? 'unshield' : 'broadcast', result.txid, params.amount - unsentZat, params.recipient, sessionEpoch)
				schedulePostZcashTxRescans()
				return result
			},
			zcashTransparentBalance: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				const account = params?.account ?? 0
				const wallet = engine.wallet
				const path = zcashTransparentReceivePath(account)
				const addressResult = await wallet.btcGetAddress({
					addressNList: path, coin: "Zcash", scriptType: "p2pkh", showDisplay: false,
				})
				const address = typeof addressResult === 'string' ? addressResult : addressResult?.address
				if (!address) throw new Error("Failed to derive transparent ZEC address from device")
				const { getShieldableTransparentBalance } = await import("./txbuilder/zcash-shield")
				const pioneer = await getPioneer()
				const tipHeight = getScanState().syncedTo
				const totals = await getShieldableTransparentBalance(pioneer, address, tipHeight)
				const unlisted = readPendingTransparent().filter(e => Date.now() - e.at < PENDING_TRANSPARENT_TTL_MS && !totals.txids.includes(e.txid))
				writePendingTransparent(unlisted)
				const mine = unlisted.filter(e => e.to === address)
				return {
					address,
					balanceZat: totals.matureZat,
					pendingZat: totals.pendingZat + mine.reduce((n, e) => n + e.value, 0),
					matureCount: totals.matureCount,
					pendingCount: totals.pendingCount + mine.length,
					maxShieldZat: totals.maxShieldZat,
				}
			},
			zcashShieldZec: async (params) => {
				const sessionEpoch = activitySessionEpoch // the wallet session this send belongs to
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				const account = params.account ?? 0
				if (account !== 0) throw new Error('Only account 0 is supported; multi-account shielded sends are not implemented')
				await ensureFvkLoaded(engine.wallet, account)
				await ensureZcashDeviceMatch(account, true)
				await ensureZcashScanFresh()
				// Transparent shielding uses standard ECDSA (secp256k1) for transparent inputs
				// + Orchard RedPallas for the shielded output. Zcash capability requires
				// firmware >= 7.17.0 and the sidecar; private-pool Nu7 sends retain
				// separate consensus-branch qualification guards.
				const zcashDef = CHAINS.find(c => c.id === 'zcash-shielded')
				if (!zcashDef) {
					throw new Error('Zcash shielded chain definition not found')
				}
				const { shieldZec } = await import("./txbuilder/zcash-shield")
				const pioneer = await getPioneer()
				try { rpc.send['shield-progress']({ step: 'building' }) } catch { /* webview not ready */ }
				const signWrap = engine.isEmulator
					? <T,>(fn: () => Promise<T>) => emuSigningOp(fn, {
						operation: 'zcashShieldZec', chain: 'Zcash', value: zecAmount(params.amount),
					}) as Promise<T>
					: undefined
				const onProgress = (step: string, batch?: { index: number; total: number; fee?: number; phase?: string }) => {
					try { rpc.send['shield-progress']({ step, batch }) } catch { /* webview not ready */ }
				}
				await anchorExpectedShielded()
				const result = await shieldZec(engine.wallet as any, pioneer, {
					amount: params.amount,
					account,
				}, { signWrap, onProgress, onBroadcast: (_txid, amountZat) => expectShieldedDelta(amountZat) })
				try { rpc.send['shield-progress']({ step: 'complete', detail: result.txid }) } catch { /* webview not ready */ }
				logZcashShieldedActivity('shield', result.txid, params.amount, undefined, sessionEpoch)
				schedulePostZcashTxRescans()
				return result
			},

			zcashDeshieldZec: async (params) => {
				const sessionEpoch = activitySessionEpoch // the wallet session this send belongs to
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				const account = params.account ?? 0
				if (account !== 0) throw new Error('Only account 0 is supported; multi-account shielded sends are not implemented')
				await ensureFvkLoaded(engine.wallet, account)
				await ensureZcashDeviceMatch(account, true)
				await ensureZcashScanFresh()
				const { deshieldZec } = await import("./txbuilder/zcash-deshield")
				try { rpc.send['deshield-progress']({ step: 'building' }) } catch { /* webview not ready */ }
				const signWrap = engine.isEmulator
					? <T,>(fn: () => Promise<T>) => emuSigningOp(fn, {
						operation: 'zcashDeshieldZec', chain: 'Zcash',
						to: params.recipient, value: zecAmount(params.amount),
					}) as Promise<T>
					: undefined
				const onProgress = (step: string, batch?: { index: number; total: number; fee?: number; phase?: string }) => {
					try { rpc.send['deshield-progress']({ step, batch }) } catch { /* webview not ready */ }
				}
				await anchorExpectedShielded()
				const result = await deshieldZec(engine.wallet as any, {
					recipient: params.recipient,
					amount: params.amount,
					account,
				}, { signWrap, onProgress, onBroadcast: tx => expectShieldedDelta(-(tx.value + (tx.fee ?? 0))) })
				try { rpc.send['deshield-progress']({ step: 'complete', detail: result.txid }) } catch { /* webview not ready */ }
				logZcashShieldedActivity('unshield', result.txid, params.amount - (result.unsentZat ?? 0), params.recipient, sessionEpoch)
				schedulePostZcashTxRescans()
				return result
			},

			// ZIP-320 TEX payments whose funds may sit at a one-time address.
			zcashTexPayments: async () => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				const { listTexPayments } = await import("./txbuilder/zcash-tex-send")
				return { payments: listTexPayments() }
			},
			zcashTexComplete: async (params) => texRecovery('complete', params.index),
			zcashTexShieldBack: async (params) => texRecovery('shieldBack', params.index),

			zcashGetTransactions: async () => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				const { getZcashTransactions } = await import("./zcash-sidecar")
				return await getZcashTransactions()
			},
			zcashBackfillMemos: async () => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				const { backfillMemos } = await import("./zcash-sidecar")
				return await backfillMemos()
			},

			zcashDisplayAddress: async (params) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				// On the emulator there is no physical button, so wrap the on-device
				// display in emuSigningOp — that installs the ButtonRequest handler that
				// surfaces the Confirm/Reject affordance in the emulator window (same as
				// the other getAddress display flows). Without it the address-verify
				// screen hangs with no button until the 120s confirm timeout.
				return engine.isEmulator
					? await emuSigningOp(
						() => displayOrchardAddressOnDevice(engine.wallet as any, params?.account ?? 0),
						{ operation: 'zcashDisplayAddress', chain: 'Zcash' },
					)
					: await displayOrchardAddressOnDevice(engine.wallet as any, params?.account ?? 0)
			},

			zcashDiagnoseAnchor: async (params: any) => {
				if (!zcashPrivacyEnabled) throw new Error('Zcash privacy feature is disabled')
				const { diagnoseAnchor } = await import("./zcash-sidecar")
				return await diagnoseAnchor(params?.shardIndex)
			},

			// ── Pairing & Signing approval ───────────────────────────
			// Window-level release is handled by onPairDismissed (fires from the
			// try/finally on auth.requestPair) — don't double-release here.
			// Bound to the request the prompt showed: one withdrawn and replaced meanwhile is never approved.
			approvePairing: async (params) => {
				if (!params?.requestId) throw new Error('requestId required')
				const apiKey = auth.approvePairing(params.requestId)
				if (!apiKey) throw new Error('No pending pairing request')
				return { apiKey }
			},
			rejectPairing: async (params) => {
				if (!params?.requestId) throw new Error('requestId required')
				auth.rejectPairing(params.requestId)
			},
			approveSigningRequest: async (params) => {
				if (isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)) {
					const rejection = bitcoinOnlyPendingSigningRejection(pendingSigningApprovalInfo.get(params.id))
					if (rejection) {
						blindSigningApprovalIds.delete(params.id)
						auth.rejectSigningRequest(params.id)
						throw new Error(rejection)
					}
				}
				// A card that answers itself for the test tape must still be on the emulator.
				if (pendingSigningApprovalInfo.get(params.id)?.testReview && !engine.isEmulator) {
					auth.rejectSigningRequest(params.id)
					throw new Error('Test review approval is emulator-only')
				}
				if (params.allowBlindSigning === true) blindSigningApprovalIds.add(params.id)
				if (!auth.approveSigningRequest(params.id)) {
					blindSigningApprovalIds.delete(params.id)
					throw new Error('No pending signing request with that id')
				}
			},
			reportSigningCard: async (params) => {
				recordReviewCardText(params.id, String(params.text || ''))
			},
			rejectSigningRequest: async (params) => {
				blindSigningApprovalIds.delete(params.id)
				if (!auth.rejectSigningRequest(params.id)) throw new Error('No pending signing request with that id')
			},
			listPairedApps: async () => {
				return auth.listPairedApps()
			},
			revokePairing: async (params) => {
				if (!params.apiKey) throw new Error('apiKey required')
				auth.revoke(params.apiKey, 'removed in KeepKey Desktop')
			},

			// ── Mobile pairing (relay via vault.keepkey.com) ─────────
			generateMobilePairing: async () => {
				requireOnline('mobile pairing')
				if (!engine.wallet) throw new Error('No device connected')
				const wallet = engine.wallet as any

				// Get device info
				const features = await wallet.getFeatures()
				const deviceId = features?.deviceId || features?.device_id || engine.getDeviceState().deviceId || 'keepkey-device'
				const deviceLabel = features?.label || engine.getDeviceState().label || 'My KeepKey'
				const context = `keepkey:${deviceLabel}.json`

				// Helper: convert hardened BIP44 path array to string
				const pathToString = (p: number[]) => 'm/' + p.map((n: number) => n >= 0x80000000 ? `${n - 0x80000000}'` : String(n)).join('/')

				// Only use built-in CHAINS (not custom chains — those may lack rpc methods)
				const fwVersion = engine.getDeviceState().firmwareVersion
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				const builtinChains = bitcoinOnlyChainList(CHAINS, bitcoinOnly).filter(c => {
					if (!isChainSupported(c, fwVersion)) return false
					if (c.id === 'zcash-shielded') return zcashPrivacyEnabled
					if (c.id === 'hive') return hiveEnabled
					if (c.hidden) return false
					return true
				})

				const pubkeys: any[] = []

				// The managers below hold the wallet's KNOWN accounts (not just account
				// 0), so the paired phone sees the same portfolio the desktop does
				// (#406). Reconcile against the live seed first — a manager left over
				// from another passphrase session must never be exported to the relay.
				const { truth: pairingSeed } = await ensureManagersForSeed('generateMobilePairing')

				// FAIL CLOSED. reconcileSeedManagers() is a no-op on a null identity
				// (`if (!truth) return false`) — it cannot tell a stale manager from a
				// fresh one without something to compare against. Every other caller
				// only reads balances with that ambiguity; this one UPLOADS to the
				// relay, so an inconclusive check here would publish the previous
				// wallet's xpubs and addresses after a passphrase or seed change that
				// happened to coincide with a USB hiccup. Unverifiable seed → no
				// export. The user replugs and pairs again.
				if (!pairingSeed) {
					throw new Error('Could not verify which wallet is connected — refusing to build a pairing payload. Reconnect your KeepKey and try again.')
				}

				// ── BTC: every known account × device-supported script type ──
				const btcChain = builtinChains.find(c => c.id === 'bitcoin')
				const btcNetwork = btcChain?.networkId || 'bip122:000000000019d6689c085ae165831e93'
				try {
					if (!btcAccounts.isInitialized) await btcAccounts.initialize(wallet)
					const btcMeta = btcAccounts.getAllXpubMeta()
					if (btcMeta.length === 0) console.warn('[mobilePairing] BTC: no xpubs from account manager')
					pubkeys.push(...btcPairingEntries(btcMeta, btcNetwork, context))
				} catch (e: any) { console.warn('[mobilePairing] BTC xpubs failed:', e.message) }

				// ── Non-BTC UTXO chains: account 0 (batch) + tracked accounts > 0 ──
				const utxoChains = builtinChains.filter(c => c.chainFamily === 'utxo' && c.id !== 'bitcoin')
				if (utxoChains.length > 0) {
					const utxoXpubs: UtxoXpub[] = []
					const paths = utxoChains.flatMap(chain => trackedUtxoScriptPaths(chain, !engine.isPassphraseWallet ? getCachedPubkeys(engine.getDeviceState().deviceId || '') : [],
						supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', fwVersion)).map(sp => ({ chain, ...sp })))
					try {
						const xpubResults = await wallet.getPublicKeys(paths.map(p => ({
							addressNList: p.path, coin: p.chain.coin, scriptType: p.scriptType, curve: 'secp256k1',
						}))) || []
						for (let i = 0; i < paths.length; i++) {
							const xpub = xpubResults?.[i]?.xpub
							if (xpub && typeof xpub === 'string') {
								const p = paths[i]
								utxoXpubs.push({ chainId: p.chain.id, xpub, scriptType: p.scriptType, path: p.path })
							}
						}
					} catch (e: any) { console.warn('[mobilePairing] UTXO xpub batch failed:', e.message) }

					// Accounts beyond 0 persisted by the audit "track" action
					// (addUtxoAccount). Device-scoped and never written for passphrase
					// wallets, so reading them here is hidden-safe — mirrors getBalances.
					const utxoDevId = engine.getDeviceState().deviceId
					if (utxoDevId && !engine.isPassphraseWallet) {
						const utxoIds = new Set(utxoChains.map(c => c.id))
						for (const pk of getCachedPubkeys(utxoDevId)) {
							if (!utxoIds.has(pk.chainId) || !pk.xpub) continue
							const path = parseBip32Path(pk.path)
							if (!path || path.length < 3) continue // bitcoin rows key the xpub in `path`
							utxoXpubs.push({ chainId: pk.chainId, xpub: pk.xpub, scriptType: pk.scriptType, path })
						}
					}
					if (paths.some(p => !utxoXpubs.some(x => x.chainId === p.chain.id && x.scriptType === p.scriptType && pathToBip32(x.path) === pathToBip32(p.path)))) {
						throw new Error('Could not collect every UTXO account for pairing. Reconnect your KeepKey and try again.')
					}
					pubkeys.push(...utxoPairingEntries(utxoXpubs, utxoChains, context))
				}

				// ── EVM chains: every tracked address index, all EVM networkIds + wildcard ──
				const evmChains = builtinChains.filter(c => c.chainFamily === 'evm')
				if (evmChains.length > 0) {
					try {
						if (!evmAddresses.isInitialized) await evmAddresses.initialize(wallet)
						const tracked = evmAddresses.toAddressSet().addresses
						if (tracked.length === 0) console.warn('[mobilePairing] EVM: no addresses from index manager')
						const evmNetworks = [...evmChains.map(c => c.networkId), 'eip155:*']
						pubkeys.push(...evmPairingEntries(tracked, evmNetworks, context))
					} catch (e: any) { console.warn('[mobilePairing] EVM address failed:', e.message) }
				}

				// Managers now reflect the connected seed — arm the staleness stamp.
				stampManagers(pairingSeed)

				// ── Non-EVM, non-UTXO chains: individual address derivation ──
				const otherChains = builtinChains.filter(c =>
					c.chainFamily !== 'utxo' && c.chainFamily !== 'evm' && c.chainFamily !== 'zcash-shielded'
				)
				for (const chain of otherChains) {
					try {
						const addrParams: any = { addressNList: chain.defaultPath, showDisplay: false, coin: chain.coin }
						if (chain.scriptType) addrParams.scriptType = chain.scriptType
						if (chain.chainFamily === 'ton') addrParams.bounceable = false
						const method = chain.id === 'ripple' ? 'rippleGetAddress' : chain.rpcMethod
						if (typeof wallet[method] !== 'function') {
							console.warn(`[mobilePairing] ${chain.coin}: wallet.${method} not found, skipping`)
							continue
						}
						const result = await wallet[method](addrParams)
						const address = typeof result === 'string' ? result : result?.address
						if (address && typeof address === 'string') {
							pubkeys.push({
								type: 'address', pubkey: address, master: address, address,
								path: pathToString(chain.defaultPath),
								pathMaster: pathToString(chain.defaultPath),
								scriptType: chain.scriptType || chain.chainFamily,
								note: `Default ${chain.symbol} path`, context,
								networks: [chain.networkId],
								addressNList: chain.defaultPath,
								addressNListMaster: chain.defaultPath,
							})
						}
					} catch (e: any) { console.warn(`[mobilePairing] ${chain.coin} address failed:`, e.message) }
				}

				// Final safety: strip any entry with missing required fields
				const validPubkeys = pubkeys.filter(p =>
					p.pubkey && typeof p.pubkey === 'string' &&
					p.pathMaster && typeof p.pathMaster === 'string' &&
					Array.isArray(p.networks) && p.networks.length > 0
				)

				if (validPubkeys.length === 0) throw new Error('No pubkeys could be derived from device')
				console.log(`[mobilePairing] ${validPubkeys.length} valid pubkeys (${pubkeys.length - validPubkeys.length} dropped)`)

				// POST to vault.keepkey.com relay
				const RELAY_URL = 'https://vault.keepkey.com/api/pairing'
				const resp = await fetch(RELAY_URL, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ deviceId, label: deviceLabel, pubkeys: validPubkeys }),
				})
				if (!resp.ok) {
					const body = await resp.text().catch(() => '')
					throw new Error(`Pairing relay returned ${resp.status}: ${body}`)
				}
				const data = await resp.json() as { success: boolean; code: string; expiresAt: number; expiresIn: number }
				if (!data.success || !data.code) throw new Error('Invalid response from pairing relay')

				const qrPayload = JSON.stringify({ code: data.code, url: 'https://vault.keepkey.com' })
				console.log(`[mobilePairing] Code ${data.code} — ${validPubkeys.length} pubkeys sent to relay`)

				return { code: data.code, expiresAt: data.expiresAt, expiresIn: data.expiresIn, qrPayload }
			},

			// ── Window Focus ─────────────────────────────────────────
			getWindowFocusState: async () => {
				return { refs: _alwaysOnTopRefs, alwaysOnTop: _alwaysOnTopRefs > 0 }
			},
			forceReleaseWindowFocus: async () => {
				if (_alwaysOnTopRefs > 0) {
					console.warn(`[window-focus] Force-releasing stuck always-on-top (refs was ${_alwaysOnTopRefs})`)
					_alwaysOnTopRefs = 0
					try { mainWindow.setAlwaysOnTop(false) } catch { /* ignore */ }
					_emitWindowFocusChanged()
				}
			},
			// ── App Settings ─────────────────────────────────────────
			getAppSettings: async () => {
				return getAppSettings()
			},
			setPasswordManagerEnabled: async (params) => {
				passwordBank.setEnabled(params?.enabled)
				return getAppSettings()
			},
			setPasskeysEnabled: async (params) => {
				if (typeof params?.enabled !== 'boolean') throw new Error('enabled must be a boolean')
				if (params.enabled && process.platform === 'win32') throw new Error('Passkeys are not available on Windows')
				setSetting('passkeys_enabled', params.enabled ? '1' : '0')
				return getAppSettings()
			},
			passkeysStatus: async () => withKeepKeyFido(readStatus),
			passkeysReset: async (params) => {
				// CTAP allows reset only within 10 s of power-up. Try now; if refused, the UI asks for a replug
				// and calls again with waitForReplug, which sends the reset the moment the device is back.
				// The first attempt holds Desktop's device traffic off (a wallet request mid-prompt would cancel
				// the confirmation); the replug path cannot: the device is re-enumerating.
				if (params?.waitForReplug) {
					await waitForReplug()
					for (let attempt = 0; ; attempt++) {
						try { return await withKeepKeyFido(hid => runReset(hid)) }
						catch (e: any) { if (attempt >= 8 || e?.code === 'denied' || e?.code === 'replug') throw e; await new Promise(r => setTimeout(r, 400)) }
					}
				}
				try { return await engine.withDeviceOperation(() => withKeepKeyFido(hid => runReset(hid)), { rejectIfBusy: true, origin: 'desktop' }) }
				catch (e: any) { if (e?.code === 'replug') return { reset: false, replug: true }; throw e }
			},
			// The security-key PIN travels only in these calls, is used once and is never stored or logged.
			passkeysSetPin: async (params) => { await withKeepKeyFido(hid => setFidoPin(hid, String(params?.pin ?? ''))); return { ok: true as const } },
			passkeysList: async (params) => {
				const inv = await withKeepKeyFido(hid => listPasskeys(hid, String(params?.pin ?? '')))
				const labels = resolveLabels(inv.slots.map(x => x.rpHash), passkeyUserLabels())
				return { used: inv.used, remaining: inv.remaining, slots: inv.slots.map(x => ({ rpHash: x.rpHash, userName: x.userName, credentialId: x.credentialId, label: labels[x.rpHash].label, labelSource: labels[x.rpHash].source })) }
			},
			passkeysDelete: async (params) => {
				await engine.withDeviceOperation(() => withKeepKeyFido(hid => deletePasskey(hid, String(params?.pin ?? ''), String(params?.credentialId ?? ''))), { rejectIfBusy: true, origin: 'desktop' })
				return { ok: true as const }
			},
			passkeysSetLabel: async (params) => {
				if (!/^[0-9a-f]{64}$/.test(String(params?.rpHash))) throw new Error('invalid site hash')
				const labels = passkeyUserLabels(); const label = cleanLabel(params.label)
				if (label) labels[params.rpHash] = label; else delete labels[params.rpHash]
				setSetting('passkey_labels', JSON.stringify(labels))
				return { ok: true as const }
			},
			passwordBankStatus: async () => passwordBank.view(),
			fileVault: params => fileVault(params?.action),
			passwordBankUnlock: async (params) => passwordBank.unlock(params?.create === true, undefined, params?.recoverLegacy === true),
			passwordBankLock: async () => { passwordBank.lock(); passwordClipboard.clear(); return passwordBank.view() },
			passwordBankGenerate: async (params) => passwordBank.generate(params.count, params.ttlMinutes),
			passwordBankAssign: async (params) => passwordBank.assign(params.origin, params.account, params.reviewDays),
			passwordBankRehydrate: async (params) => passwordBank.rehydrate(params.id, params.ttlMinutes, params.pending === true),
			passwordBankReveal: async (params) => passwordBank.reveal(params.id, params.pending === true),
			passwordBankCopy: async (params) => {
				passwordClipboard.copy(passwordBank.reveal(params.id, params.pending === true).password)
			},
			passwordBankChange: async (params) => passwordBank.change(params.id),
			passwordBankRotate: async (params) => passwordBank.rotate(params.id, params.action, params.confirmed === true),
			passwordBankReportRisk: async (params) => passwordBank.reportRisk(params.id, params.kind, params.source),
			passwordBankImport: async (params) => passwordBank.unlock(false, params.json),
			passwordBankSaveBackup: async () => {
				if (PASSWORD_BANK_ROTATION) return savePasswordBackup(passwordBank, path.join(os.homedir(), 'Documents', 'KeepKey Password Backups'))
				const json = passwordBank.backup()
				const stamp = new Date().toISOString().replace(/[:.]/g, '-')
				const filePath = path.join(os.homedir(), 'Downloads', `keepkey-password-bank-${stamp}.json`)
				fs.writeFileSync(filePath, json, { mode: 0o600, flag: 'wx' })
				return { filePath }
			},
			// One-time: mark the passphrase/hidden-wallet intro dialog as seen so it
			// never shows again (also set when the OOB passphrase card is completed).
			markPassphraseIntroShown: async () => {
				setSetting('passphrase_intro_shown', '1')
				return getAppSettings()
			},
			markBtcOnboardingShown: async () => {
				setSetting('btc_onboarding_shown', '1')
				return getAppSettings()
			},
			setDisabledNetworks: async (params) => {
				disabledNetworks = new Set(params.chainIds.filter((id: string) => id !== 'bitcoin'))
				setSetting('disabled_networks', JSON.stringify([...disabledNetworks]))
				setSetting('networks_chosen', '1')
				console.log(`[settings] Networks off: ${[...disabledNetworks].join(', ') || 'none'}`)
				return getAppSettings()
			},
			setRestApiEnabled: async (params) => {
				restApiEnabled = params.enabled
				setSetting('rest_api_enabled', params.enabled ? '1' : '0')
				await applyRestApiState('settings')
				return getAppSettings()
			},
			setPioneerApiBase: async (params) => {
				await setConfiguredPioneerServer(params.url || '')
				return getAppSettings()
			},
			setFiatCurrency: async (params) => {
				setSetting('fiat_currency', 'USD')
				console.log('[settings] Fiat currency set to:', params.currency)
				return getAppSettings()
			},
			setNumberLocale: async (params) => {
				setSetting('number_locale', validNumberLocale(params.locale))
				console.log('[settings] Number locale set to:', params.locale)
				return getAppSettings()
			},
			setAppLanguage: async (params) => {
				const language = supportedLanguage(params.language)
				if (!language) throw new Error('Unsupported application language')
				setSetting('app_language', language)
				updateApplicationMenu()
				return getAppSettings()
			},
			setOfflineMode: async (params) => {
				if (typeof params.enabled !== 'boolean') throw new Error('Offline mode requires an enabled boolean')
				if (params.enabled && (await localMoneroNode.stop()).state === 'stopping') throw new Error('The Monero node is flushing its database. Wait for it to stop before enabling offline mode.')
				if (params.enabled) await revokeKnownWalletMonitoring()
				setSetting('offline_mode', params.enabled ? '1' : '0')
				if (getSetting('offline_mode') !== (params.enabled ? '1' : '0')) throw new Error('Could not save offline mode. Try again.')
				offlineMode = params.enabled
				if (offlineMode) { invalidateMoneroWallet(); stopMoneroSidecar() }
				setBtcBackendOffline(offlineMode)
				setPioneerOffline(offlineMode)
				setPerfTelemetryOffline(offlineMode)
				engine.setOfflineMode(offlineMode)
				if (offlineMode) {
					pioneerSocket?.stop()
					pioneerSocket = null
					clearPioneerEventDebounce()
					stopActiveWalletWatches()
				} else {
					startPioneerSocketIfAllowed()
					bootstrapActiveWalletWatches()
					loadSupportedChains(getPioneerApiBase()).catch(() => { /* static fallback handles it */ })
					initSwapTrackerIfAllowed().catch((e) => console.warn('[swap-tracker] Reconnect init failed:', e.message || e))
				}
                if (!offlineMode && moneroEnabled && !moneroHiddenWallet(engine)) startMoneroSidecar().catch(() => console.warn('[monero] Sidecar could not resume monitoring'))
				console.log('[settings] Offline (airplane) mode:', params.enabled)
				return getAppSettings()
			},
			// Self-host Bitcoin node. Persist url/auth/enabled and re-point the
			// BtcBackend. Empty url with enabled=false clears it → back to Pioneer.
			setBtcNode: async (params) => {
				if (params.enabled) requireOnline('Bitcoin node configuration')
				// Only overwrite each credential when provided — lets the user toggle
				// enable without re-typing (undefined = keep existing).
				if (params.enabled && params.url) {
					// Validate BEFORE persisting anything so a wrong-network/unreachable
					// node can never get saved (a failed pre-test, race, or direct RPC
					// call would otherwise stick). detectBtcNode also self-corrects the
					// type (Blockbook on the :8332 Core port, or vice versa).
					const user = params.rpcUser !== undefined ? params.rpcUser : (getSetting('btc_node_rpc_user') || '')
					const pass = params.rpcPass !== undefined ? params.rpcPass : (getSetting('btc_node_rpc_pass') || '')
					const auth = user || pass ? `${user}:${pass}` : undefined
					const { type, result } = await detectBtcNode(params.url, auth, params.type === 'core' ? 'core' : 'blockbook')
					if (!result.ok) throw new Error(result.error || 'Bitcoin node validation failed')
					// Persist atomically only after a good probe.
					setSetting('btc_node_enabled', '1')
					setSetting('btc_node_url', params.url)
					if (params.rpcUser !== undefined) setSetting('btc_node_rpc_user', params.rpcUser)
					if (params.rpcPass !== undefined) setSetting('btc_node_rpc_pass', params.rpcPass)
					setSetting('btc_node_type', type)
					console.log(`[settings] Self-host node: enabled → ${type} ${params.url}`)
				} else {
					// Disabling: no validation. Keep url/creds so re-enable doesn't retype.
					setSetting('btc_node_enabled', '0')
					setSetting('btc_node_url', params.url || '')
					if (params.rpcUser !== undefined) setSetting('btc_node_rpc_user', params.rpcUser)
					if (params.rpcPass !== undefined) setSetting('btc_node_rpc_pass', params.rpcPass)
					console.log('[settings] Self-host node: disabled')
				}
				loadBtcNodeConfig()
				return getAppSettings()
			},
			// Verbose reachability + capability probe for the config panel. Auto-detects
			// the type (Blockbook vs Core) so the user doesn't have to get the port right;
			// detectedType tells the UI which one actually answered.
			testBtcNode: async (params) => {
				requireOnline('Bitcoin node test')
				const user = params.rpcUser !== undefined ? params.rpcUser : (getSetting('btc_node_rpc_user') || '')
				const pass = params.rpcPass !== undefined ? params.rpcPass : (getSetting('btc_node_rpc_pass') || '')
				const auth = user || pass ? `${user}:${pass}` : undefined
				const { type, result } = await detectBtcNode(params.url, auth, params.type === 'core' ? 'core' : 'blockbook')
				return { ...result, detectedType: type }
			},
			// Live status of the ACTIVE self-host node (for the bottom status bar).
			// active:false when no node is enabled → the bar hides.
			getBtcNodeStatus: async () => {
				requireOnline('Bitcoin node status')
				// Actual eligibility, not the raw persisted setting: a saved node is
				// suppressed on a multichain device (nodeActive gate), so the status bar
				// must show inactive there rather than probing + claiming "self-host active".
				if (!isBtcNodeActive()) return { active: false as const }
				const url = getSetting('btc_node_url') || ''
				const type = getSetting('btc_node_type') === 'core' ? 'core' : 'blockbook'
				if (type === 'core') {
					const { testCoreNode } = await import('./btc-backend/core')
					const r = await testCoreNode({ url, auth: btcNodeAuth() })
					const { getCoreScanState } = await import('./btc-backend/core')
					const scan = getCoreScanState()
					return { active: true as const, kind: 'core' as const, ok: r.ok, error: r.error, height: r.blocks, headers: r.headers, syncing: r.syncing, progress: r.progress, scanning: scan.scanning, scanProgress: scan.progress }
				}
				const { testBlockbookNode } = await import('./btc-backend/blockbook')
				const r = await testBlockbookNode({ url })
				return { active: true as const, kind: 'blockbook' as const, ok: r.ok, error: r.error, height: r.blocks, syncing: r.ok ? r.inSync === false : undefined }
			},
			setEvmSimulationRpc: async (params) => {
				const chainId = Number(params.chainId)
				if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('Chain ID must be a positive integer')
				const url = String(params.url || '').trim()
				const urls = getEvmSimulationRpcUrls()
				if (!url) {
					delete urls[String(chainId)]
					setSetting('evm_simulation_rpc_urls', JSON.stringify(urls))
					return getAppSettings()
				}
				requireOnline('EVM simulation RPC configuration')
				let parsed: URL
				try { parsed = new URL(url) } catch { throw new Error('Simulation RPC must be a valid URL') }
				if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Simulation RPC must use http:// or https://')
				const response = await fetch(url, {
					method: 'POST', headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
					signal: AbortSignal.timeout(5_000),
				})
				if (!response.ok) throw new Error(`Simulation RPC returned HTTP ${response.status}`)
				const payload: any = await response.json()
				if (payload.error || !payload.result) throw new Error(payload.error?.message || 'Simulation RPC did not return eth_chainId')
				const actualChainId = Number(BigInt(payload.result))
				if (actualChainId !== chainId) throw new Error(`RPC is chain ${actualChainId}, expected ${chainId}`)
				urls[String(chainId)] = url
				setSetting('evm_simulation_rpc_urls', JSON.stringify(urls))
				return getAppSettings()
			},
			setBtcMultisigEnabled: async (params) => {
                multisigFeature.update(params?.enabled,!!pendingPsbt?.signing && 'multisig' in pendingPsbt.analysis)
                if(pendingPsbt && 'multisig' in pendingPsbt.analysis)pendingPsbt=null
                notifyVaultsChanged() // Safe/Vault lists show or hide with the toggle
                return getAppSettings()
            },
			setEmulatorEnabled: async (params) => {
				// Refuse to enable on platforms with no emulator support. The
				// emulator runs on macOS (Keychain) and Windows (DPAPI); Linux
				// has no key store, so enabling there just shows a broken UI.
				if (params.enabled && process.platform !== 'darwin' && process.platform !== 'win32') {
					throw new Error('Emulator is only available on macOS and Windows')
				}
				// When turning the emulator off while it's running, stop it first
				// and fail CLOSED — if shutdown doesn't complete, the flag stays
				// on so the user keeps UI to retry. Hiding a live emulator with
				// no way out is worse than surfacing a shutdown error.
				if (!params.enabled && emulatorEnabled) {
					const { getEmulatorStatus, stopEmulator } = await import('./emulator')
					if (getEmulatorStatus().state === 'running') {
						const { closeEmulatorWindow } = await import('./emulator-window')
						closeEmulatorWindow()
						engine.disconnectEmulator()
						stopEmulator()
						const after = getEmulatorStatus()
						if (after.state !== 'stopped') {
							throw new Error(`Emulator could not be stopped (state=${after.state}); flag unchanged`)
						}
					}
				}
				emulatorEnabled = params.enabled
				setSetting('emulator_enabled', params.enabled ? '1' : '0')
				console.log('[settings] Emulator enabled:', params.enabled)
				return getAppSettings()
			},
			setPreReleaseUpdates: async (params) => {
				preReleaseUpdates = params.enabled
				setSetting('pre_release_updates', params.enabled ? '1' : '0')
				console.log('[settings] Pre-release updates:', params.enabled)
				return getAppSettings()
			},
			setAlphaFirmware: async (params) => {
				alphaFirmware = params.enabled
				setSetting('alpha_firmware', params.enabled ? '1' : '0')
				console.log('[settings] Alpha firmware channel:', params.enabled)
				engine.setAlphaFirmware(params.enabled)
				// Re-derive device state so needs_firmware_update reflects the new channel
				engine.syncState().catch(e => console.warn('[settings] syncState after alpha toggle failed:', e))
				return getAppSettings()
			},
			setAddressBookClearsignEnabled: async (params) => {
				addressBookClearsignEnabled = params.enabled
				setSetting('addressbook_clearsign_enabled', params.enabled ? '1' : '0')
				console.log('[settings] Address Book ClearSign:', params.enabled)
				return getAppSettings()
			},
			setPrivateModeEnabled: async (params) => {
				privateModeEnabled = params.enabled
				setSetting('private_mode_enabled', params.enabled ? '1' : '0')
				console.log('[settings] Private mode:', params.enabled)
				return getAppSettings()
			},
			// ── Factory Reset ─────────────────────────────────────────
			factoryReset: async () => {
				console.log('[factory-reset] Starting full app reset...')
				// Stop zcash sidecar if running
				if (isSidecarReady()) {
					stopSidecar()
				}
				// Nuke all databases (vault + zcash sidecar)
				factoryResetDb()
				console.log('[factory-reset] Complete — quitting app')
				// Give the RPC response a moment to flush, then quit
				setTimeout(() => cleanupAndQuit(), 500)
			},

			addPioneerServer: async (params) => {
				requireOnline('Pioneer server test')
				const url = normalizePioneerServer(params.url || '')
				const label = (params.label || '').trim()
				if (!label) throw new Error('Label is required')
				// Health-check the server before adding
				const healthUrl = `${url}/api/v1/health`
				try {
					const resp = await fetch(healthUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) })
					if (!resp.ok) throw new Error(`${healthUrl} returned HTTP ${resp.status}`)
				} catch (e: any) {
					throw new Error(`Health check failed for ${healthUrl}: ${e.message}`)
				}
				addPioneerServerDb(url, label)
				console.log('[settings] Pioneer server added:', label, url)
				return getAppSettings()
			},
			removePioneerServer: async (params) => {
				const url = (params.url || '').trim()
				if (!url) throw new Error('URL is required')
				// If the removed server was the active one, reset to default
				const currentBase = getPioneerApiBase()
				if (isActivePioneerServer(currentBase, url)) {
					await setConfiguredPioneerServer('')
					console.log('[settings] Active server removed, reset to default')
				}
				removePioneerServerDb(url)
				console.log('[settings] Pioneer server removed:', url)
				return getAppSettings()
			},
			setActivePioneerServer: async (params) => {
				requireOnline('Pioneer server test')
				const url = normalizePioneerServer(params.url || '')
				// Verify the server exists in our list
				const servers = getPioneerServers()
				if (!servers.some(s => isActivePioneerServer(url, s.url))) throw new Error(`Server "${url}" not found in saved list`)
				// Health-check before switching
				const healthUrl = `${url}/api/v1/health`
				try {
					const resp = await fetch(healthUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) })
					if (!resp.ok) throw new Error(`${healthUrl} returned HTTP ${resp.status}`)
				} catch (e: any) {
					throw new Error(`Health check failed for ${healthUrl}: ${e.message}`)
				}
				await setConfiguredPioneerServer(url)
				return getAppSettings()
			},

			// ── API Audit Log ────────────────────────────────────────
			getApiLogs: async (params) => {
				// PRIVACY: Don't expose standard-wallet activity logs during hidden sessions.
					if (engine.isPassphraseWallet) return []
					const scope = getWalletDbScope()
					if (!scope) return []
					return bitcoinOnlyActivityList(
						getApiLogs(params?.limit ?? 200, params?.offset ?? 0, scope.deviceId, scope.walletId),
						isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
					)
			},
			clearApiLogs: async () => {
				const scope = getWalletDbScope()
				if (scope) clearApiLogs(scope.deviceId, scope.walletId)
			},

			// ── Address Book ─────────────────────────────────────────
			matchAddress: async (params) => {
				// Instant recipient detection (R5) — wallet-agnostic, read-only.
				const chain = getAllChains().find(c => c.networkId === params.networkId)
				if (!chain) return null
				const vault = vaultAddressEntries(params.networkId).find(e => chain.chainFamily === 'evm' ? e.address.toLowerCase() === params.address.toLowerCase() : e.address === params.address)
				return vault || matchAddressBook(params.networkId, params.address, chain.chainFamily)
			},
			listAddressBook: async (params) => {
				// The Address Book is wallet-agnostic public data (own = watch-only public
				// addresses; external = saved contacts), so it loads regardless of which
				// wallet is active — including hidden/passphrase sessions. Only the SEED
				// (a write) is gated, since hidden sessions persist nothing new.
				if (!engine.isPassphraseWallet) { try { seedOwnFromCache() } catch { /* never block the read */ } }
				const labels = getDeviceLabelMap()
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				const networkId = params?.networkId
				const search = params?.search
				// own = every device's wallets (cross-device); external = all explicitly-saved
				// contacts (cross-wallet; R4 opt-in — history-only recipients stay hidden).
				const own = getAddressBookList({ kind: 'own', networkId, search, chainId: bitcoinOnly ? 'bitcoin' : undefined })
				// ZEC own rows hold an xpub — swap in the derived index-0 t-addr so
				// they're actual send targets (other devices' wallets included).
				for (const e of own) {
					if (e.chainId === 'zcash' && /^xpub/.test(e.address)) {
						const t = await zcashTAddrFromXpub(e.address)
						if (t) e.address = t
					}
				}
				const external = getAddressBookList({ kind: 'external', networkId, search, savedOnly: true, chainId: bitcoinOnly ? 'bitcoin' : undefined })
				// Directory reads must work offline and during an outstanding device prompt.
				// Ownership verification and discovery belong to Multisig, not this RPC.
				let vaultRows: ReturnType<typeof vaultAddressEntries> = []
				if (multisigFeature.enabled && getDb()) {
					try {
						if (!engine.isPassphraseWallet) syncBitcoinVaultBook()
					} catch { console.warn('[addressbook] saved Bitcoin policies unavailable') }
					try { vaultRows = vaultAddressEntries(networkId, true) }
					catch (err: any) { console.warn('[addressbook] vaults unavailable:', err?.message || err) }
				}
				const vaults = vaultRows.filter(e => (!bitcoinOnly || e.chainId === 'bitcoin') && (!search || `${e.label} ${e.address}`.toLowerCase().includes(search.toLowerCase())))
				const vaultIds = new Set(vaults.map(e => `${e.networkId}:${e.address.toLowerCase()}`))
				return [...own, ...external.filter(e => !vaultIds.has(`${e.networkId}:${e.address.toLowerCase()}`)), ...vaults].map(e => ({ ...e, deviceLabel: labels[e.deviceId] || e.deviceLabel }))
			},
			resolveAddressBookEns: async (params) => {
				requireOnline('ENS lookup')
				return withTimeout(resolveEnsContact(params.name, params.networkId), 10000, 'ENS lookup')
			},
			addAddressBook: async (params) => {
				// Wallet-agnostic: contacts can be saved from any session (incl. hidden).
				const scope = getWalletDbScope()
				if (!scope) return null
				// The scope names the hidden wallet's address; a Safe co-signer must not tie it to disk.
				if (params.cosigner && engine.isPassphraseWallet) throw new Error('Co-signers cannot be saved while a passphrase wallet is open')
				const sameNetwork = getAllChains().filter(c => c.networkId === params.networkId)
				const chain = sameNetwork[0]
				if (!chain) { console.warn('[addressbook] addAddressBook: unknown networkId', params.networkId); return null }
				let address = params.address.trim()
				let ensName: string | undefined
				if (isEnsName(address)) {
					requireOnline('ENS lookup')
					const resolved = await withTimeout(resolveEnsContact(address, chain.networkId), 10000, 'ENS lookup')
					if (params.expectedAddress && params.expectedAddress.toLowerCase() !== resolved.address.toLowerCase()) throw new Error('The ENS address changed. Look up the name again before saving.')
					address = resolved.address
					ensName = resolved.ensName
					if (scope.walletId !== getWalletDbScope()?.walletId) throw new Error('Wallet changed during ENS lookup. Add the contact again.')
				}
				// Validate the resolved destination as strictly as a pasted address.
				// zcash and zcash-shielded share a networkId: a u1/zs1 contact is checked as shielded.
				const contactCheck = validateContactOnNetwork(address, sameNetwork, matchAddressBook(chain.networkId, address, chain.chainFamily))
				if (!contactCheck.valid) throw new Error(`Address not saved (${contactCheck.error}): ${address}`)
				// Stored lowercase, a mistyped mixed-case address would lose its checksum and later pass as an owner.
				if (params.cosigner && chain.chainFamily === 'evm') {
					const { ethers } = await import('ethers')
					if (!ethers.utils.isAddress(address)) throw new Error(`Not a valid address (checksum failed): ${address}`)
				}
				const prior = params.cosigner ? matchAddressBook(chain.networkId, address, chain.chainFamily) : null
				const entry = addExternalEntry({
					walletId: scope.walletId, deviceId: scope.deviceId,
					networkId: chain.networkId, chainId: chain.id, chainFamily: chain.chainFamily,
					// No typed name is undefined, not null: db then keeps the contact's
					// current name (and falls back to the ENS name for a new one).
					address, label: params.label?.trim() || undefined, ensName, cosigner: params.cosigner,
				})
				if (entry) {
					// Certified contacts are labeled external EVM entries: a co-signer save that keeps the label changes none.
					if (!params.cosigner || (prior?.label || '') !== (entry.label || '')) invalidateAddressBookCertification()
					try { rpc.send['addressbook-changed']({}) } catch { /* webview not ready */ }
				}
				return entry
			},
			updateAddressBook: async (params) => {
				// Global (wallet-agnostic) — edit any contact from any session.
				if (params.cosigner && engine.isPassphraseWallet) throw new Error('Co-signers cannot be saved while a passphrase wallet is open')
				const ok = updateAddressBookEntry(params.id, null, { label: params.label, note: params.note, cosigner: params.cosigner })
				if (ok) {
					// The co-signer flag is not part of the certified contact bytes; only label/note edits void it.
					if (params.label !== undefined || params.note !== undefined) invalidateAddressBookCertification()
					try { rpc.send['addressbook-changed']({}) } catch { /* webview not ready */ }
				}
				return ok
			},
			deleteAddressBook: async (params) => {
				deleteAddressBookEntry(params.id, null)
				invalidateAddressBookCertification()
				try { rpc.send['addressbook-changed']({}) } catch { /* webview not ready */ }
			},
			getAddressBookHistory: async (params) => {
				return bitcoinOnlyAddressBookHistoryList(
					getAddressBookHistory(params.entryId, null),
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
				)
			},
			previewAddressBookCertification: async () => {
				return previewCertificationEntries(vaultCertificationEntries(), allChainContactsSupported())
			},
			certifyAddressBook: async (params) => {
				if (!addressBookClearsignEnabled) throw new Error('Address Book ClearSign is not enabled')
				if (!engine.wallet) throw new Error('No device connected')
				requireAddressBookClearsignFirmware()
				if (engine.isPassphraseWallet) throw new Error('Address Book certification is unavailable in a passphrase session')
				// A certificate is only used on the KeepKey that signed it (certificateForDevice).
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) throw new Error('Wait for KeepKey Desktop to identify the connected KeepKey, then try again')
				// The review dialog can drop contacts; it can never add one.
				const contacts = selectCertificationContacts(vaultCertificationEntries(), allChainContactsSupported(), params ? params.only : undefined)
				if (!contacts.length) throw new Error('Add at least one labeled contact on a supported network before certifying')
				if (contacts.length > 16) throw new Error('Choose at most 16 certified contacts')
				const revision = Math.max(0, Number(getSetting('addressbook_clearsign_revision') || '0')) + 1
				if (addressBookCertifyUnsupported()) throw new Error(ADDRESS_BOOK_CERTIFY_UNSUPPORTED)
				const built = buildCertificationRequest(contacts, revision)
				const attest = () => (engine.wallet as any).clearsignAttestorSign(new Uint8Array(built.payload))
				let result: any
				try {
					result = engine.isEmulator
						? await emuSigningOp(attest, { operation: 'clearsignAttestorSign', opLabel: 'Certify address book' })
						: await attest()
				} catch (error: any) {
					if (!isAddressBookCertifyUnsupported(deviceErrorMessage(error))) throw error
					const key = addressBookFirmwareKey()
					if (key) setSetting('addressbook_clearsign_unsupported', key)
					console.warn(`[addressbook-clearsign] firmware cannot certify contacts: ${deviceErrorMessage(error)}`)
					throw new Error(ADDRESS_BOOK_CERTIFY_UNSUPPORTED)
				}
				const publicKey = Buffer.from(result.publicKey as Uint8Array).toString('hex')
				const signature = Buffer.from(result.signature as Uint8Array).toString('hex')
				if (publicKey.length !== 66 || signature.length !== 128) throw new Error('Device returned an invalid address-book attestation')
				const certification: AddressBookCertification = {
					version: 1, revision, contacts, root: built.root.toString('hex'),
					publicKey, signature, certifiedAt: Date.now(), deviceId,
				}
				setSetting('addressbook_clearsign_certification', JSON.stringify(certification))
				setSetting('addressbook_clearsign_revision', String(revision))
				return { revision, count: contacts.length, root: certification.root, fingerprint: clearsignFingerprint(new Uint8Array(Buffer.from(publicKey, 'hex'))) }
			},

			// ── Accounting ledger ────────────────────────────────────
			getLedgerSummary: async () => {
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) return []
				return bitcoinOnlyLedgerSummaryList(
					getLedgerSummary(deviceId),
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
				)
			},
			getLedgerJournals: async ({ limit }: { limit?: number }) => {
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) return []
				return bitcoinOnlyLedgerJournalList(
					getLedgerJournals(deviceId, limit ?? 50),
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
				)
			},

			// ── Reports ─────────────────────────────────────────────
			generateReport: async () => {
				requireOnline('report generation')
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) throw new Error('No device connected')

				// PRIVACY: Reports read from DB cache, which is intentionally empty
				// for passphrase wallets. Generating a report would either fail or
				// create a persistent record of the hidden wallet.
				if (engine.isPassphraseWallet) {
					throw new Error('Reports are not available for passphrase-protected wallets. Hidden wallet data is not stored for privacy.')
				}

				const reportId = `rpt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
				const reportChain = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) ? 'bitcoin' : 'all'

				// Get cached balances for report data
				const cached = getCachedBalances(deviceId)
				const balances = bitcoinOnlyBalanceList(cached?.balances || [], isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant))
				if (balances.length === 0) {
					throw new Error('No cached balances available. Please refresh your portfolio first.')
				}

				// Gather BTC xpubs from BtcAccountManager (try init if needed)
				let btcXpubs: Array<{ xpub: string; scriptType: string; path: number[] }> | undefined
				console.log(`[generateReport] btcAccounts.isInitialized=${btcAccounts.isInitialized}`)
				if (!btcAccounts.isInitialized && engine.wallet) {
					try {
						console.log('[generateReport] Initializing BTC accounts for report...')
						await btcAccounts.initialize(engine.wallet as any)
					} catch (e: any) {
						console.warn('[generateReport] BTC accounts init failed:', e.message)
					}
				}
				if (btcAccounts.isInitialized) {
					const btcSet = btcAccounts.toAccountSet()
					btcXpubs = []
					for (const acct of btcSet.accounts) {
						for (const x of acct.xpubs) {
							if (x.xpub) btcXpubs.push({ xpub: x.xpub, scriptType: x.scriptType, path: x.path })
						}
					}
					console.log(`[generateReport] btcXpubs from BtcAccountManager: ${btcXpubs.length}`)
				}
				// Add every BTC xpub this device has cached (accounts added in earlier
				// sessions), so the report covers the whole wallet, not just the
				// accounts loaded right now.
				const PURPOSE: Record<string, number> = { p2pkh: 44, 'p2sh-p2wpkh': 49, p2wpkh: 84, p2tr: 86 }
				// The cache only holds the no-passphrase wallet — never mix it into a passphrase wallet's report.
				const cachedBtc = engine.isPassphraseWallet ? [] : getCachedPubkeys(deviceId).filter(p => p.chainId === 'bitcoin' && p.xpub && PURPOSE[p.scriptType])
				btcXpubs = btcXpubs || []
				for (const p of cachedBtc) {
					if (btcXpubs.some(x => x.xpub === p.xpub && x.scriptType === p.scriptType)) continue
					let account = 0
					try { const b = bs58.decode(p.xpub); account = new DataView(b.buffer, b.byteOffset).getUint32(9) & 0x7FFFFFFF } catch {}
					btcXpubs.push({ xpub: p.xpub, scriptType: p.scriptType, path: btcAccountPath(PURPOSE[p.scriptType], account) })
				}
				console.log(`[generateReport] btcXpubs total (loaded + cached): ${btcXpubs.length}`)
				if (btcXpubs.length === 0) console.warn('[generateReport] No BTC xpubs found anywhere — BTC sections will be skipped')

				const deviceLabel = engine.getDeviceState().label || 'KeepKey'

				// Save placeholder (lod=5 always)
				saveReport(deviceId, reportId, reportChain, 5, 0, 'generating', '{}')

				// Send initial progress
				try { rpc.send['report-progress']({ id: reportId, message: 'Starting...', percent: 0 }) } catch {}

				try {
					const reportData = await generateReport({
						balances,
						btcXpubs,
						deviceId,
						deviceLabel,
						onProgress: (message, percent) => {
							try { rpc.send['report-progress']({ id: reportId, message, percent }) } catch {}
						},
					})

					const totalUsd = balances.reduce((s, b) => s + (b.balanceUsd || 0), 0)
					// M7: Only save final result if report wasn't deleted during generation
					if (reportExists(reportId)) {
						saveReport(deviceId, reportId, reportChain, 5, totalUsd, 'complete', JSON.stringify(reportData))
					}

					try { rpc.send['report-progress']({ id: reportId, message: 'Complete', percent: 100 }) } catch {}

					return {
						id: reportId,
						createdAt: Date.now(),
						chain: 'all',
						totalUsd,
						status: 'complete' as const,
					}
				} catch (e: any) {
					// M9: Sanitize error messages — strip auth keys and URLs
					const safeMsg = e.message?.replace(/key:[^\s"',}]+/gi, 'key:***').replace(/https?:\/\/[^\s"',}]+/gi, '<url>') || 'Report generation failed'
					saveReport(deviceId, reportId, reportChain, 5, 0, 'error', '{}', safeMsg)
					try { rpc.send['report-progress']({ id: reportId, message: `Error: ${safeMsg}`, percent: 100 }) } catch {}
					throw new Error(safeMsg)
				}
			},

			listReports: async () => {
				// PRIVACY: Don't expose standard-wallet reports during hidden sessions.
				if (engine.isPassphraseWallet) return []
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) return []
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				return getReportsList(deviceId).filter(report => bitcoinOnlyReportAllowed(report.chain, bitcoinOnly))
			},

			// H1: Scope getReport/deleteReport to the current device
			getReport: async (params) => {
				if (engine.isPassphraseWallet) return null
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) throw new Error('No device connected')
				const report = getReportById(params.id, deviceId)
				if (!report) return null
				return bitcoinOnlyReportAllowed(
					report.meta.chain,
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
				) ? report : null
			},

			deleteReport: async (params) => {
				if (engine.isPassphraseWallet) return
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) throw new Error('No device connected')
				deleteReport(params.id, deviceId)
			},

			saveReportFile: async (params) => {
				if (engine.isPassphraseWallet) throw new Error('Reports are not available for passphrase-protected wallets (privacy).')
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) throw new Error('No device connected')
				const report = getReportById(params.id, deviceId)
				if (!report) throw new Error('Report not found')
				if (!bitcoinOnlyReportAllowed(report.meta.chain, isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant))) {
					throw new Error('This report contains full-firmware data and is unavailable while a Bitcoin-only device is connected.')
				}

				const dateSuffix = new Date(report.meta.createdAt).toISOString().split('T')[0]
				const year = new Date(report.meta.createdAt).getFullYear()
				const downloadsDir = path.join(os.homedir(), 'Downloads')

				console.log(`[reports] saveReportFile: format=${params.format}, id=${params.id}`)

				let filePath: string
				if (params.format === 'csv') {
					const shortId = params.id.slice(-6).replace(/[^a-zA-Z0-9]/g, '')
					filePath = path.join(downloadsDir, `keepkey-report-${dateSuffix}-${shortId}.csv`)
					await Bun.write(filePath, reportToCsv(report.data))
					console.log(`[reports] Full CSV written: ${report.data.sections.length} sections`)
				} else if (params.format === 'cointracker') {
					filePath = path.join(downloadsDir, `keepkey_cointracker_${year}.csv`)
					const txs = extractTransactionsFromReport(report.data)
					console.log(`[reports] CoinTracker: ${txs.length} transactions extracted`)
					await Bun.write(filePath, toCoinTrackerCsv(txs))
				} else if (params.format === 'zenledger') {
					filePath = path.join(downloadsDir, `keepkey_zenledger_${year}.csv`)
					const txs = extractTransactionsFromReport(report.data)
					console.log(`[reports] ZenLedger: ${txs.length} transactions extracted`)
					await Bun.write(filePath, toZenLedgerCsv(txs))
				} else if (params.format === 'pdf') {
					const shortId = params.id.slice(-6).replace(/[^a-zA-Z0-9]/g, '')
					const safeChain = (report.meta.chain || 'all').replace(/[^a-zA-Z0-9_-]/g, '_')
					filePath = path.join(downloadsDir, `keepkey-report-${safeChain}-${dateSuffix}-${shortId}.pdf`)
					console.log(`[reports] Generating PDF to ${filePath}...`)
					const pdfBuffer = await reportToPdfBuffer(report.data)
					console.log(`[reports] PDF buffer ready: ${pdfBuffer.length} bytes`)
					await Bun.write(filePath, pdfBuffer)
					console.log(`[reports] PDF written to disk`)
				} else {
					throw new Error(`Unknown export format: ${params.format}`)
				}

				// L3: Reveal in Finder / file manager (with error handling)
				try {
					const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'linux' ? 'xdg-open' : 'open'
					const args = process.platform === 'darwin' ? ['-R', filePath] : [filePath]
					Bun.spawn([cmd, ...args])
				} catch (e: any) {
					console.warn('[reports] Failed to reveal file:', e.message)
				}

				console.log(`[reports] File saved: ${filePath}`)
				return { filePath }
			},

			// ── Swap (quote cache for tracker) ──────────────────────
			getSwappableChainIds: async () => {
				requireOnline('swap asset discovery')
				const { getSwapAssets } = await import('./swap')
				const assets = await getSwapAssets()
				const fw = engine.getDeviceState().firmwareVersion
				const chainMap = new Map(getAllChains().map(c => [c.id, c]))
				const chainIds = new Set(
					assets
						.filter(a => !a.contractAddress)
						.filter(a => { const c = chainMap.get(a.chainId); return c ? isChainSupported(c, fw) : false })
						.map(a => a.chainId)
				)
				return [...chainIds]
			},
			getSwapAssets: async (params) => {
				requireOnline('swap asset discovery')
				return deviceSwapAssets(params?.retry === true)
			},
			searchSwapAssets: async (params) => {
				requireOnline('swap asset search')
				const { searchDiscoveryAssets } = await import('./swap')
				return searchDiscoveryAssets(params.query)
			},

			getSwapHealth: async () => {
				requireOnline('swap health')
				const base = await (await import('./pioneer')).getPioneerApiBase()
				return (await import('./swap-health')).fetchSwapHealth(base)
			},

			/** Look up an unknown EVM token by contract address.
			 *  Tries Ethereum + common L2s/sidechains in parallel via Pioneer's
			 *  GetMarketInfo + GetTokenDecimals. Frontend uses this to "add custom
			 *  token" when the user pastes a contract into the picker search and
			 *  nothing matches. */
			lookupTokenContract: async (params) => {
				const raw = (params.contractAddress || '').trim()

				// ── Solana SPL mint (base58, not 0x) ──────────────────────────
				// Only in Solana context (the picker's Solana step) or when no chain
				// was specified — never resolve a base58 mint against Solana while an
				// EVM chainId was passed, which would silently cross chains. Validates
				// on-chain + enriches via Jupiter; returns a single SwapAsset hit.
				const isSolanaCtx = params.chainId === 'solana' || (params.chainId?.startsWith('solana:') ?? false)
				const { SOLANA_MINT_RE, resolveSolanaMint } = await import('./solana-token')
				if (!raw.startsWith('0x') && (isSolanaCtx || !params.chainId) && SOLANA_MINT_RE.test(raw)) {
					const solChain = getAllChains().find(c => c.id === 'solana')
					if (!solChain) return { hits: [] as SwapAsset[], reason: 'solana-not-configured' }
					const endpoint = getSetting('solana_rpc_endpoint') || undefined
					const meta = await resolveSolanaMint(raw, endpoint)
					if (!meta) return { hits: [] as SwapAsset[], reason: 'not-a-solana-mint' }
					const hit: SwapAsset = {
						asset: meta.symbol,
						caip: `${solChain.networkId}/token:${raw}`,
						chainId: solChain.id,
						chainFamily: 'solana',
						contractAddress: raw,
						decimals: meta.decimals,
						symbol: meta.symbol,
						name: meta.name,
						icon: meta.iconUrl,
					}
					return { hits: [hit] }
				}

				if (!/^0x[a-fA-F0-9]{40}$/.test(raw)) {
					return { hits: [] as SwapAsset[], reason: 'invalid-evm-contract' }
				}
				const lower = raw.toLowerCase()

				/* Pioneer resolves token metadata on-chain, including unindexed
				 * tokens. Probe built-in EVM networks or the requested custom chain. */
				const allChains = getAllChains()
				const chainsToProbe = params.chainId
					? [params.chainId.replace(/^eip155:/, '')]
					: CHAINS.filter(c => c.chainFamily === 'evm' && c.chainId).map(c => c.chainId!)

				const hits = (await Promise.all(chainsToProbe.map(async (numericId) => {
					// Resolve vault's internal chain id (e.g. 'base') from the EIP-155
					// network id. SwapAsset.chainId per types.ts is the vault id, NOT
					// CAIP-2 — every downstream consumer (balance lookup, addCustomToken
					// handler, swap-discovery merge) keys on it. Returning the CAIP-2
					// form here previously silently broke the picker's add flow:
					// keepKeyToAddress/balances find returned undefined, canQuote was
					// false, and no quote ever fired.
					const networkId = `eip155:${numericId}`
					const vaultChain = allChains.find(c => c.networkId === networkId)
					if (!vaultChain) return null
					const rpcUrl = getEvmRpcSource(vaultChain)
					if (!rpcUrl) return null
					try {
						const meta = await withTimeout(
							getTokenMetadata(rpcUrl, lower),
							8000,
							`getTokenMetadata(${numericId})`,
						)
						/* Reject empty responses — RPCs sometimes return zero-length
						 * strings for EOA addresses or bogus contracts. We need a real
						 * symbol + decimals to safely build a swap. */
						if (!meta.symbol || typeof meta.decimals !== 'number') return null
						const caip = `${networkId}/erc20:${lower}`
						return {
							asset: meta.symbol,
							caip,
							chainId: vaultChain.id,
							chainFamily: 'evm',
							contractAddress: lower,
							decimals: meta.decimals,
							symbol: meta.symbol,
							name: meta.name || meta.symbol,
						} as SwapAsset
					} catch (e: any) {
						/* Per-chain failure is fine — most RPCs will return "execution
						 * reverted" because the contract doesn't exist on that chain. */
						return null
					}
				}))).filter((h): h is SwapAsset => h !== null)

				return { hits }
			},
			getSwapQuote: (params) => params.isMax
				? engine.withDeviceOperation(() => headlessSwapQuote(params), { unlock: true, rejectIfBusy: true, origin: 'desktop' })
				: restRequest.run({ whileLocked: false, cachedOnly: true }, () => headlessSwapQuote(params)),
			executeSwap: (params) => headlessExecuteSwap(params, (stage, tx) => {
				try { rpc.send["swap-substage"]({ stage, quoteId: params.quoteId, ...(tx ? { tx } : {}) }) } catch { /* webview not ready */ }
			}, true),
			// One-time durable-nonce account for opaque Solana swaps. The UI shows
			// the rent and gets consent first; the device still signs (blind).
			setupSolanaNonce: async (params) => {
				requireOnline('Solana nonce setup')
				const wallet = engine.wallet
				if (!wallet) throw new Error('No device connected')
				const { setupSolanaNonce, NOOP_PUSH_SUBSTAGE } = await import('./swap')
				return engine.withDeviceOperation(() => setupSolanaNonce({
					wallet: wallet as any,
					getAllChains,
					getEvmRpcSource,
					getBtcXpub: () => undefined,
					getAllBtcXpubs: () => [],
					wrapSign: (fn, details) => engine.isEmulator ? emuSigningOp(fn, details) : fn(),
					pushSubStage: NOOP_PUSH_SUBSTAGE,
					getFirmwareVersion: () => engine.getDeviceState().firmwareVersion,
					getSolanaRpcEndpoint: () => getSetting('solana_rpc_endpoint') || undefined,
				}, params.rentLamports, undefined, params.fromPath), { unlock: true, rejectIfBusy: true, origin: 'desktop' })
			},
			getPendingSwaps: async () => {
				// Hidden sessions DO get pending swaps: the tracker holds them in RAM
				// (registerSwap with skipPersist → noPersistSwaps), so this exposes only
				// live in-session state. The rehydrate inside swap-tracker reads
				// swap_history scoped to walletId — a hidden walletId has zero persisted
				// rows (write gates), so nothing from the standard wallet can leak here,
				// and the in-memory filter (s.walletId === walletId) keeps the two
				// sessions' swaps apart in both directions.
				const { getPendingSwaps } = await import('./swap-tracker')
				const scope = getWalletDbScope()
				if (!scope) return []
				return getPendingSwaps(scope.deviceId, scope.walletId)
			},
			dismissSwap: async (params) => {
				const { dismissSwap } = await import('./swap-tracker')
				dismissSwap(params.txid)
			},
			previewSwapBuild: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const { previewSwapBuild, NOOP_PUSH_SUBSTAGE } = await import('./swap')
				if (params.isMax && params.fromChainId === 'bitcoin') btcAccounts.assertReadyForMax()
				const preview: VaultRPCSchema['bun']['requests']['previewSwapBuild']['response'] = await previewSwapBuild(params, {
					wallet: engine.wallet,
					getAllChains,
					getEvmRpcSource,
					getTrackedUtxoPaths,
					getBtcXpub: () => {
						if (btcAccounts.isInitialized) {
							const selected = btcAccounts.getSelectedXpub()
							if (selected) return { xpub: selected.xpub, scriptType: selected.scriptType, accountPath: selected.path }
						}
						return undefined
					},
					getAllBtcXpubs: () => {
						if (btcAccounts.isInitialized) return btcAccounts.getSpendableXpubs()
						return []
					},
					wrapSign: (fn) => fn(), // unused in preview
					pushSubStage: NOOP_PUSH_SUBSTAGE,
					// The card names the ClearSign provider only when it will be asked.
					isAdvancedModeEnabled: getAdvancedModeEnabled,
					getFirmwareVersion: () => engine.getDeviceState().firmwareVersion,
					getDeviceCapabilities: () => engine.getDeviceState().capabilities,
					getSolanaRpcEndpoint: () => getSetting('solana_rpc_endpoint') || undefined,
				}).catch((error: any) => {
					console.error(`[swap] preview failed (${params.fromChainId}): ${deviceErrorMessage(error)}`)
					throw error
				})
				const fromChain = getAllChains().find(chain => chain.id === params.fromChainId)
				const from = params.fromAddressOverride
				// Address recognition is independent of simulation. Start both together
				// and reuse the one provider response for the existing safety report.
				const nearIntents = isNearIntentsRoute(params)
				const deviceReview = preview.nearDepositIdentity?.verdict === 'verified'
					? params.oneClickReview ?? params.nearOrderReview : undefined
				const nearCheck = fromChain?.chainFamily === 'evm' && nearIntents && !deviceReview
					? import('./near-deposit-identity').then(({ readNearEvmDeposit }) =>
						readNearEvmDeposit(preview.unsignedTx, params.fromCaip, fromChain.networkId)).catch(() => undefined)
					: undefined
				try {
					if (fromChain?.chainFamily === 'evm' && from) {
						const { buildEvmReportForTx, buildOneClickReport } = await import('./evm-presign-report')
						const caipChainId = Number(String(params.fromCaip || '').split(':')[1]?.split('/')[0])
						const chainId = Number(preview.unsignedTx?.chainId || fromChain.chainId || caipChainId || 1)
						const endpoint = getEvmSimulationEndpoint(chainId)
						const firmwareVersion = engine.getDeviceState().firmwareVersion
						// The same preview, verdict and words the Desktop signing
						// approval gives these exact bytes (evm-presign-report), not a
						// separate artifact-only check. The tx is read as a dapp would
						// send it; the certified lookup inside is the one the signer
						// attaches, so the card and the device agree.
						const reportFor = async (tx: any) => {
							if (!tx) return undefined
							// Only the preview builder may mark a signed device order as verified.
							if (tx === preview.unsignedTx && deviceReview) {
								return buildOneClickReport({ ...tx, from, chainId }, deviceReview, endpoint)
							}
							const { report, simulation, artifactResolution } = await buildEvmReportForTx({
								tx: {
									chainId, from, to: tx.to, data: tx.data || '0x', value: tx.value || '0x0',
									gas: tx.gas, gasLimit: tx.gasLimit, gasPrice: tx.gasPrice,
									maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas, nonce: tx.nonce,
								},
								firmwareVersion, endpoint, signerVerdict: true,
								deviceId: engine.isPassphraseWallet ? undefined : engine.getDeviceState().deviceId,
								// An ERC-7730 definition only where the swap build attached
								// one (Relay), as the signer sends it: never a lookup of its
								// own for a THOR/Maya router call the signer sends without.
								capabilities: tx.erc7730 ? engine.getDeviceState().capabilities : undefined,
							})
							if (artifactResolution.status !== 'selected' && tx.data && tx.data !== '0x') {
								const draft = observeEvmCall({
									chainId, to: tx.to, data: tx.data,
									source: tx.erc7730 ? 'erc7730' : tx.txMetadata || (tx === preview.unsignedTx && preview.runtimeProvider) ? 'runtime' : 'none',
									simulated: simulation.status === 'success', simulationStatus: simulation.status,
									definitionResolution: artifactResolution.status,
									exposureClass: classifyEffectExposure(simulation),
								})
								draft.protectionLevel = report.protectionLevel
								enqueueClearSignAuditDemand(draft)
								void auditUnknownClearSignShape(draft, { evm: endpoint })
							}
							return report
						}
						const [approval, transaction] = await Promise.all([reportFor(preview.approveTx), reportFor(preview.unsignedTx)])
						// The runtime provider the swap will ask: named on the card, never as KeepKey.
						if (transaction && preview.runtimeProvider) transaction.descriptor = {
							...transaction.descriptor,
							provider: { alias: preview.runtimeProvider.alias, fingerprint: preview.runtimeProvider.fingerprint, status: 'requested' },
						}
						preview.clearSignReports = { approval, transaction }
						// A swap that pays a provider's deposit address: name the provider,
						// say the device cannot verify the address, and for NEAR Intents ask
						// NEAR Intents itself what that address does.
						const { swapDepositAddressFromTx, swapDepositFindings, nearIntentsDepositFindings } = await import('./swap-parsing')
						const depositAddress = swapDepositAddressFromTx(preview.unsignedTx, params.fromCaip)
						if (transaction && depositAddress && !deviceReview) {
							const lines = swapDepositFindings(params.swapper || params.integration)
							if (nearIntents) {
								const record = await nearCheck
								const near = nearIntentsDepositFindings(record?.status, { depositAddress, from, recipient: params.toAddressOverride })
								if (record?.identity.verdict === 'mismatch' && !near.findings.some(f => f.severity === 'danger')) {
									near.findings.push({ code: 'NEAR_INTENTS_NETWORK_MISMATCH', severity: 'danger', message: 'NEAR Intents deposit network mismatch. Do not sign.' })
								}
								lines.findings.push(...near.findings)
								lines.limitations.push(...near.limitations)
							}
							transaction.findings.push(...lines.findings)
							transaction.limitations.push(...lines.limitations)
							// The device shows the transfer either way, but a provider record
							// that contradicts the swap must not sit under a "ready" headline.
							if (lines.findings.some((line) => line.severity === 'danger')) {
								transaction.protectionLevel = 'P1'
								transaction.headline = 'The swap provider\'s record does not match this swap'
							}
						}
					} else if (fromChain?.chainFamily === 'solana' && from && preview.unsignedTx?.rawTx) {
						const [{ simulateSolanaEffects }, { buildClearSignReport, solanaDecodedReportFindings }, { buildSolanaDecodedInfo }] = await Promise.all([
							import('./solana-effects'), import('../shared/clearsign-report'), import('./solana-clearsign'),
						])
						const solanaEndpoint = getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com'
						const simulation = await simulateSolanaEffects(preview.unsignedTx.rawTx, from, solanaEndpoint)
						let decodedFindings = { findings: [], limitations: [] } as ReturnType<typeof solanaDecodedReportFindings>
						try {
							decodedFindings = solanaDecodedReportFindings(await buildSolanaDecodedInfo(
								preview.unsignedTx.rawTx, createRpcAltFetcher(solanaEndpoint),
							))
						} catch {
							decodedFindings.limitations.push({ code: 'SOLANA_HOST_DECODE_UNAVAILABLE', message: 'The bounded Solana instruction decoder could not analyze this transaction.', severity: 'warning' })
						}
						const artifactResolution = resolvePromotedSolanaArtifact(preview.unsignedTx.rawTx, engine.getDeviceState().firmwareVersion)
						const promoted = artifactResolution.status === 'selected' ? artifactResolution.artifact : undefined
						const report = buildClearSignReport({
							requestedLevel: simulation.status === 'success' ? 'P3' : 'P1',
							descriptor: {
								source: promoted ? 'certified' : preview.unsignedTx.schema ? 'runtime' : 'none',
								authenticated: false, format: promoted || preview.unsignedTx.schema ? 'KKSOLSC1' : undefined,
								label: promoted?.label, artifactHash: promoted?.bundleHash,
								codeIdentityBound: Boolean(promoted), expiresAt: promoted?.expiresAt,
								resolution: artifactResolution.status,
							},
							simulation,
							hostFindings: decodedFindings.findings,
							hostLimitations: decodedFindings.limitations,
						})
						preview.clearSignReports = { transaction: report }
						if (!promoted) {
							let draft
							try {
								draft = observeSolanaTransaction({
									rawTxBase64: preview.unsignedTx.rawTx,
									source: preview.unsignedTx.schema ? 'runtime' : 'none',
									simulated: simulation.status === 'success', simulationStatus: simulation.status,
									definitionResolution: artifactResolution.status,
									exposureClass: classifyEffectExposure(simulation),
								})
							} catch { draft = observeMalformedSolanaTransaction(preview.unsignedTx.rawTx) }
							draft.protectionLevel = report.protectionLevel
							enqueueClearSignAuditDemand(draft)
							void auditUnknownClearSignShape(draft, { solana: getSetting('solana_rpc_endpoint') || 'https://api.mainnet-beta.solana.com' })
						}
					}
				} catch (error: any) {
					console.warn('[swap] ClearSign preview report unavailable:', error?.message || error)
				}
				if (nearCheck) preview.nearDepositIdentity = (await nearCheck)?.identity
				return preview
			},

			// ── Swap History (SQLite-persisted) ─────────────────────
			getSwapByTxid: async (params) => {
				// PRIVACY via scoping, NOT a blanket passphrase block. Hidden-wallet
				// swaps are in-memory only (skipPersist) — there is no DB row — so a
				// blanket block left the hidden session unable to read its OWN swap
				// (status stuck "pending" in the detail view). Scope by walletId and
				// fall back to the live tracker copy: a hidden walletId never matches a
				// standard swap (DB lookup is walletId-scoped; in-memory filter too), so
				// standard-wallet swaps stay invisible here.
				const scope = params.watchOnly ? (await getWatchOnlyHistoryContext(params.deviceId)).scope : getWalletDbScope()
				if (!scope) return null
				const record = getSwapHistoryByTxid(params.txid, scope.deviceId, scope.walletId)
				const { inferConfirmationsFromStatus, getPendingSwaps } = await import('./swap-tracker')
				// Prefer the in-memory tracker copy when present — it has live
				// outboundConfirmations / required / swapper that the DB row doesn't
				// store, and IS the only source for in-memory-only hidden swaps.
				const live = getPendingSwaps(scope.deviceId, scope.walletId).find(s => s.txid === params.txid)
				const swap = record ?? live
				if (!swap) return null
				// Lazy CAIP backfill for swaps inserted before the from_caip/to_caip
				// columns existed — derive on the fly from the THORChain asset id.
				let fromCaip = record?.fromCaip ?? live?.fromCaip
				let toCaip = record?.toCaip ?? live?.toCaip
				const fromAssetId = swap.fromAsset
				const toAssetId = swap.toAsset
				if (!fromCaip || !toCaip) {
					const { assetToCaip } = await import('./swap-parsing')
					if (!fromCaip && fromAssetId) try { fromCaip = assetToCaip(fromAssetId) } catch { /* unknown chain */ }
					if (!toCaip && toAssetId) try { toCaip = assetToCaip(toAssetId) } catch { /* unknown chain */ }
				}
				const status = swap.status
				return {
					deviceId: record?.deviceId ?? live?.deviceId,
					walletId: record?.walletId ?? live?.walletId,
					txid: swap.txid,
					fromAsset: fromAssetId,
					toAsset: toAssetId,
					fromSymbol: swap.fromSymbol,
					toSymbol: swap.toSymbol,
					fromChainId: swap.fromChainId,
					toChainId: swap.toChainId,
					fromCaip,
					toCaip,
					fromAmount: swap.fromAmount,
					expectedOutput: 'quotedOutput' in swap ? swap.quotedOutput : swap.expectedOutput,
					payouts: live?.payouts ?? record?.payouts,
					minimumOutput: record?.minimumOutput ?? live?.minimumOutput,
					receivedOutput: live?.receivedOutput ?? record?.receivedOutput,
					memo: swap.memo,
					inboundAddress: swap.inboundAddress,
					router: record?.router ?? live?.router,
					integration: swap.integration,
					swapper: record?.swapper || live?.swapper,
					status,
					confirmations: live?.confirmations ?? inferConfirmationsFromStatus(status),
					outboundConfirmations: live?.outboundConfirmations,
					outboundRequiredConfirmations: live?.outboundRequiredConfirmations,
					outboundTxid: record?.outboundTxid ?? live?.outboundTxid,
					error: record?.error ?? live?.error,
					createdAt: swap.createdAt,
					updatedAt: swap.updatedAt,
					completedAt: record?.completedAt ?? live?.completedAt,
					estimatedTime: 'estimatedTimeSeconds' in swap ? swap.estimatedTimeSeconds : swap.estimatedTime,
					slippageBps: record?.slippageBps ?? live?.slippageBps,
					relayRequestId: live?.relayRequestId ?? record?.relayRequestId,
					nearTxHash: live?.nearTxHash ?? record?.nearTxHash,
					outboundChainId: live?.outboundChainId ?? record?.outboundChainId,
					refundReason: live?.refundReason ?? record?.refundReason,
				}
			},
			refreshSwap: async (params) => {
				requireOnline('swap refresh')
				// PRIVACY via scoping, NOT a blanket passphrase block. A hidden session
				// must still refresh ITS OWN in-memory swaps (they're skipPersist, so
				// the live poll is the only thing that can advance them to completed —
				// e.g. a NEAR Intents Solana deposit waiting on 1Click). The tracker
				// filters by walletId (live.walletId === walletId, and hydrateFromDb is
				// walletId-scoped), and a hidden walletId (deviceId:hiddenSeedEthAddr)
				// never matches a standard swap's walletId — so standard-wallet swaps
				// remain unreachable from here. Same posture as getPendingSwaps.
				const { refreshSwap } = await import('./swap-tracker')
				const scope = params.watchOnly ? (await getWatchOnlyHistoryContext(params.deviceId)).scope : getWalletDbScope()
				if (!scope) return null
				return await refreshSwap(params.txid, scope.deviceId, scope.walletId, params.rescan)
			},
			debugSwapLookup: async (params) => {
				// PRIVACY: Mirror getSwapByTxid / refreshSwap — passphrase sessions
				// must not see standard-wallet diagnostic data. The function-level
				// noPersistSwaps gate inside debugSwapLookup catches passphrase-
				// tagged txids regardless of caller; this is the session-level
				// gate that refuses the call entirely from a hidden session.
				if (engine.isPassphraseWallet) return null
				const { debugSwapLookup } = await import('./swap-tracker')
				const scope = getWalletDbScope()
				if (!scope) return null
				return await debugSwapLookup(params.txid, scope.deviceId, scope.walletId)
			},
			getSwapHistory: async (params) => {
				if (engine.isPassphraseWallet) return []
				const scope = getWalletDbScope()
				if (!scope) return []
				return getSwapHistory({ ...(params || {}), ...scope })
			},
			getSwapHistoryStats: async () => {
				if (engine.isPassphraseWallet) return { totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 }
				const scope = getWalletDbScope()
				if (!scope) return { totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 }
				return getSwapHistoryStats(scope.deviceId, scope.walletId)
			},
			// Fire-and-forget mirror — SwapDialog calls this on every state change
			// so Bun (and REST) can observe what the user sees. Phase 'closed' on
			// dialog dismount resets the snapshot.
			publishSwapUiState: async (params) => {
				swapUiState = params
				swapUiUpdatedAt = Date.now()
			},

			exportSwapReport: async (params) => {
				if (engine.isPassphraseWallet) throw new Error('Swap reports are not available for passphrase-protected wallets (privacy).')
				const scope = getWalletDbScope()
				if (!scope) throw new Error('No device connected')
				const records = getSwapHistory({
					...scope,
					fromDate: params.fromDate,
					toDate: params.toDate,
					limit: 10000,
				})
				if (records.length === 0) throw new Error('No swap records to export')

				const dir = path.join(os.homedir(), 'Downloads')

				if (params.format === 'csv') {
					const { generateSwapCsv } = await import('./swap-report')
					const csv = generateSwapCsv(records)
					const fileName = `keepkey-swaps-${new Date().toISOString().slice(0, 10)}.csv`
					const filePath = path.join(dir, fileName)
					await Bun.write(filePath, csv)
					return { filePath }
				} else {
					const { generateSwapPdf } = await import('./swap-report')
					const pdfBuffer = await generateSwapPdf(records)
					const fileName = `keepkey-swaps-${new Date().toISOString().slice(0, 10)}.pdf`
					const filePath = path.join(dir, fileName)
					await Bun.write(filePath, pdfBuffer)
					return { filePath }
				}
			},

			// ── Recent Activity (from api_log + swap_history) ────────
			getRecentActivity: async (params) => {
				if (params?.watchOnly) {
					const { snapshot, scope } = await getWatchOnlyHistoryContext(params.deviceId)
					const rows = getRecentActivityFromLog(params.limit, params.chainId, scope.deviceId, scope.walletId)
					return bitcoinOnlyActivityList(rows, bitcoinOnlyWatchOnlyScope(isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant), snapshot.featuresJson))
				}
				// PRIVACY: Don't expose standard-wallet activity during hidden sessions.
				// Hidden sessions get the RAM-only session store instead (populated by
				// scanChainHistory's live fetch below) — display without persistence.
				if (engine.isPassphraseWallet) {
					const rows = await relabelZcashShieldedRows(getSessionActivity(params?.limit, params?.chainId))
					return bitcoinOnlyActivityList(rows, isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant))
				}
				const scope = getWalletDbScope()
				if (!scope) return []
				const rows = await relabelZcashShieldedRows(getRecentActivityFromLog(params?.limit, params?.chainId, scope.deviceId, scope.walletId))
				return bitcoinOnlyActivityList(rows, isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant))
			},
			getActivityScanState: async () => ({ running: activityScanRunning }),
			// What a finished EVM tx did, in plain words: Desktop's decode of the
			// call, what moved in and out of this wallet (Pioneer LookupTx, mined
			// results cached per txid), and how it was signed when Desktop kept the card.
			getTxDetails: async ({ networkId, txid, walletId }: { networkId: string; txid: string; walletId?: string }) => {
				if (!/^eip155:[1-9]\d*$/.test(networkId) || !/^0x[0-9a-f]{64}$/i.test(txid)) return null
				const scope = engine.isPassphraseWallet ? null : getWalletDbScope()
				if (walletId && scope?.walletId !== walletId) return null
				const record = scope ? getSignedTxReview(networkId, txid, scope.deviceId, scope.walletId) : null
				const key = `${networkId}:${txid.toLowerCase()}`
				let found = minedEvmTxCache.get(key)
				if (!found && !offlineMode) {
					found = await lookupEvmTx(getPioneer(), networkId, txid).catch(() => undefined)
					if (found?.receipt) minedEvmTxCache.set(key, found)
				}
				const chainId = Number(networkId.slice(7))
				const book = walletBook(chainId, scope?.deviceId)
				// The sender is this wallet only when Desktop kept the card it signed:
				// Pioneer's "send" also covers others moving this wallet's tokens.
				const own = new Set([...book.own, scope?.walletId.slice(scope.deviceId.length + 1), record ? found?.tx.from?.toLowerCase() : ''].filter((a): a is string => !!a))
				return txDetails({ record, ...found, chainId, own, tokenOf: book.tokenOf, nameOf: book.nameOf }).catch(() => null)
			},
			getWatchOnlyHistoryChains: async (params) => {
				const { snapshot, scope } = await getWatchOnlyHistoryContext(params?.deviceId)
				const chains = bitcoinOnlyChainList(getAllChains(), bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson))
				const balances = getCachedBalances(scope.deviceId)?.balances || []
				const pubkeys = getCachedPubkeys(scope.deviceId)
				return chains.filter(chain => cachedHistoryQueries(chain, balances, pubkeys).length > 0).map(chain => chain.id)
			},
			scanChainHistory: async (params) => {
				requireOnline('activity history')
				if (params.watchOnly) {
					const { snapshot, scope } = await getWatchOnlyHistoryContext(params.deviceId)
					const chains = bitcoinOnlyChainList(getAllChains(), bitcoinOnlyWatchOnlyScope(isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant), snapshot.featuresJson))
					const chain = chains.find(c => c.id === params.chainId)
					if (!chain) throw new Error(`Unsupported chain: ${params.chainId}`)
					// Same answer as the connected path for a chain the rebuild never scans.
					if (!isHistoryScanChain(chain, snapshot.firmwareVer, true)) return { count: 0, skipped: true }
					const queries = cachedHistoryQueries(chain, getCachedBalances(scope.deviceId)?.balances || [], getCachedPubkeys(scope.deviceId))
					if (!queries.length) throw new Error(`No saved public address for ${chain.symbol}`)
					if (chain.id === 'bitcoin') btcFlowContinuations.cancel(scope.walletId)
					const watchOnlyCurrent = () => !engine.isPassphraseWallet
						&& (bitcoinOnlyWatchOnlyScope(false, snapshot.featuresJson)
							? watchOnlyBitcoinScope(scope.deviceId, getCachedPubkeys(scope.deviceId))
							: watchOnlyWalletScope(scope.deviceId, getSetting(`seed_eth_${scope.deviceId}`)))?.walletId === scope.walletId
					const result = await rebuildActivityHistory({
						wallet: null, scope, chains: [chain], firmwareVersion: snapshot.firmwareVer,
						cachedQueries: { [chain.id]: queries },
						options: { chainId: chain.id, includeHidden: true, forceRefresh: true },
						// Watch-only: the saved xpubs are the wallet's accounts, as for its balance.
						btcWalletXpubs: () => queries.map(query => ({ pubkey: query.pubkey })),
						btcContinue: btcAmountContinuation(scope.walletId, watchOnlyCurrent, false),
						isCurrent: watchOnlyCurrent,
					})
					if (result.totals.failedChains) throw new Error(result.chains.find(c => c.error)?.error || 'History scan failed')
					notifyActivityChanged()
					if (result.totals.partialChains) throw new Error(partialHistoryMessage(chain.id))
					return { count: result.totals.inserted }
				}
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!engine.wallet) throw new Error('No device connected')
				// Decide skips only on a settled device: before features load the firmware version is
				// unknown and every firmware-gated chain would look unsupported.
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device is not ready')
				// Same chain set scanOneChain hands the rebuild: a chain outside it is skipped by design
				// (shielded, Hive off, network off, firmware too old), not a failure (audit v6 U4). So is
				// Bitcoin on a non-Pioneer backend: Vault never falls back to Pioneer for its history.
				if ((chain.id === 'hive' && !hiveEnabled) || !networkOn(chain.id)
					|| !isHistoryScanChain(chain, engine.getDeviceState().firmwareVersion)
					|| (chain.id === 'bitcoin' && getBtcBackend().kind !== 'pioneer')) {
					return { count: 0, skipped: true }
				}
				// PRIVACY: hidden sessions fetch live and hold rows in RAM only (scanOneChain).
				const { added, txs, updated } = await scanOneChain(params.chainId)
				console.log(`[activity] Scanned ${chain.symbol}${engine.isPassphraseWallet ? ' (hidden session, RAM only)' : ''}: ${txs} txs, ${added} new, ${updated} updated`)
				return { count: added }
			},
			dismissActivity: async (params) => {
				// Only an unsent signature is hidden; the api_log row stays for the audit log.
				const scope = engine.isPassphraseWallet ? null : getWalletDbScope()
				if (scope && dismissActivity(params.id, scope.deviceId, scope.walletId)) notifyActivityChanged()
			},
			clearRecentActivity: async () => {
				// No-op: api_log entries are audit records
			},

			// ── Balance cache (instant portfolio) ────────────────────
			// ── NFTs (KEEPKEY-215): DB first; only scanNfts reaches the gateway ──
			getNfts: async (params) => nftView(params?.chainId),
			scanNfts: async (params) => {
				const ctx = nftContext(params?.chainId)
				if (!ctx) throw new Error(NFT_ERRORS.scanNeedsBalance)
				await ensurePioneerQueryKeyRegistered()
				const items = await gatewayScan(getPioneerApiBase(), getPioneerQueryKey(), ctx.networkId, ctx.owner, params?.force === true)
				saveScan(ctx.db, ctx.deviceId, ctx.networkId, ctx.owner, items)
				return nftView(params.chainId)
			},
			getNftImage: async (params) => {
				const imageId = String(params?.imageId || '')
				const db = nftDb()
				const stored = db ? readImage(db, imageId) : null
				const image = stored ?? await gatewayImage(getPioneerApiBase(), getPioneerQueryKey(), imageId)
				if (!stored && db) saveImage(db, imageId, image.type, image.bytes)
				return { dataUrl: `data:${image.type};base64,${Buffer.from(image.bytes).toString('base64')}` }
			},
			addNft: async (params) => {
				const ctx = nftContext(params?.chainId)
				if (!ctx) throw new Error(NFT_ERRORS.addNeedsBalance)
				const parsed = parseNftId(ctx.networkId, String(params?.id || ''))
				const name = String(params?.name || '').trim().slice(0, 100) || undefined
				const link = String(params?.imageUrl || '').trim()
				if (link && !/^https:\/\/\S+$/.test(link)) throw new Error(NFT_ERRORS.link)
				const card = { networkId: ctx.networkId, owner: ctx.owner, ...parsed, standard: ctx.networkId.startsWith('solana:') ? 'solana' : 'erc721', name, amount: '1', manual: true, manualImageUrl: link || undefined }
				addManualNft(ctx.db, ctx.deviceId, card)
				return nftView(params.chainId)
			},
			removeNft: async (params) => {
				const ctx = nftContext(params?.chainId)
				if (!ctx) return nftView(params?.chainId)
				const id = String(params?.id || '')
				removeManualNft(ctx.db, ctx.deviceId, ctx.networkId, ctx.owner, id)
				return nftView(params.chainId)
			},
			getCachedBalances: async () => {
				// PRIVACY: Hidden wallet sessions must not see standard-wallet cached data.
				if (engine.isPassphraseWallet) return null
				const deviceId = engine.getDeviceState().deviceId
				if (!deviceId) { console.log('[cache-health] No deviceId — skipping'); return null }
				const result = getCachedBalances(deviceId)
				if (!result) { console.log('[cache-health] No cached balances for device', deviceId); return null }

				// Detect incomplete/stale cache — frontend can auto-refresh when staleReasons is non-empty
				const staleReasons: string[] = []

				// Incomplete: fewer cached chains than supported (e.g. app update added new chains)
				const fwVersion = engine.getDeviceState().firmwareVersion
				// Mirror the user-facing dashboard filter, not the raw `!c.hidden`:
				//   - zcash-shielded never gets its own cache row (rendered as a token of native zcash)
				//   - transparent Zcash does not require a shielded wallet
				//   - other hidden chains stay internal-only
				// Without this, freshly-enabled chains are never flagged as missing and
				// the dashboard never auto-refreshes them into the cache.
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				const supportedChains = bitcoinOnlyChainList(getAllChains(), bitcoinOnly).filter(c => {
					if (!isChainSupported(c, fwVersion)) return false
					if (c.id === 'zcash-shielded') return false
					if (!networkOn(c.id)) return false
					if (c.id === 'hive') return hiveEnabled
					return !c.hidden
				})
				const cachedChainIds = new Set(result.balances.map(b => b.chainId))
				const missingChains = supportedChains.filter(c => !cachedChainIds.has(c.id))
				if (missingChains.length > 0) {
					staleReasons.push(`missing_chains:${missingChains.map(c => c.id).join(',')}`)
				}
				// Broadcast or swap settlement after the cached row (audit v4 H3).
				const txAfterCache = result.balances.filter(b => b.syncState === 'stale').map(b => b.chainId)
				if (txAfterCache.length > 0) staleReasons.push(`tx_after_cache:${txAfterCache.join(',')}`)
				console.log(`[cache-health] ${result.balances.length} cached chains, ${supportedChains.length} supported, ${missingChains.length} missing`)

				// Missing BTC xpub balances: BTC has a cached aggregate but no per-xpub breakdown
				if (btcAccounts.restoreIncomplete) staleReasons.push('btc_accounts_incomplete')
				const btcCached = result.balances.find(b => b.chainId === 'bitcoin')
				if (btcCached && parseFloat(btcCached.balance || '0') > 0) {
					const allBtcPks = getCachedPubkeys(deviceId).filter(p => p.chainId === 'bitcoin')
					const withXpub = allBtcPks.filter(p => p.xpub)
					const withBalance = withXpub.filter(p => p.balance !== '0' || p.balanceUsd > 0)
					console.log(`[cache-health] BTC: aggregate=${btcCached.balance}, cached_pubkeys=${allBtcPks.length} total, ${withXpub.length} with xpub, ${withBalance.length} with balance`)
					if (withBalance.length === 0) {
						staleReasons.push('btc_xpub_balances_missing')
					}
				}

				if (staleReasons.length > 0) {
					console.log(`[cache-health] STALE: ${staleReasons.join(', ')}`)
				} else {
					console.log('[cache-health] Cache OK — no staleness detected')
				}

				// Strip balances for chains the current firmware doesn't support.
				// Stale cache from a prior 7.14+ session can contain Solana/TRON/TON
				// entries — without this filter they bleed into the swap FROM picker,
				// letting the user select them and then hitting a device signing error.
				const filteredBalances = bitcoinOnlyBalanceList(result.balances, bitcoinOnly).filter(b => {
					const chain = getAllChains().find(c => c.id === b.chainId)
					if (!chain) return true // keep unknowns (tokens)
					if (chain.id === 'hive' && !hiveEnabled) return false // honor feature flag — drop stale Hive rows
					if (!networkOn(chain.id)) return false // turned off in the network picker
					return isChainSupported(chain, fwVersion)
				})
				return { balances: filteredBalances, updatedAt: oldestBalanceUpdatedAt(filteredBalances), staleReasons: staleReasons.length > 0 ? staleReasons : undefined }
			},

			// ── Watch-only mode ─────────────────────────────────────
			// The UI opened (active) or left watch-only. A Bitcoin-only saved wallet may use the
			// user's own node, exactly like a connected Bitcoin-only device.
			watchOnlySetView: async (params): Promise<{ bitcoinOnly: boolean }> => {
				const snap = params?.active ? (params.deviceId ? getDeviceSnapshotById(params.deviceId) : getLatestDeviceSnapshot()) : null
				watchOnlyViewRevision++
				watchOnlyViewDeviceId = snap?.deviceId ?? null
				watchOnlyViewBtcOnly = !!snap && bitcoinOnlyWatchOnlyScope(false, snap.featuresJson)
				setBtcNodeWatchOnlyEligible(watchOnlyViewBtcOnly)
				return { bitcoinOnly: watchOnlyViewBtcOnly }
			},
			checkWatchOnlyCache: async () => {
				const snap = getLatestDeviceSnapshot()
				if (!snap) return { available: false }
				return { available: true, deviceLabel: snap.label || undefined, lastSynced: snap.updatedAt }
			},
			getWatchOnlyBalances: async (params) => {
				const { getDeviceSnapshotById } = await import('./db')
				const snap = params?.deviceId
					? getDeviceSnapshotById(params.deviceId)
					: getLatestDeviceSnapshot()
				if (!snap) return null
				const result = getCachedBalances(snap.deviceId)
				const bitcoinOnly = bitcoinOnlyWatchOnlyScope(
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
					snap.featuresJson,
				)
				// Cached rows, never live: the UI shows them as cached with their age.
				return result ? bitcoinOnlyBalanceList(result.balances, bitcoinOnly).map(b => ({ ...b, syncState: b.syncState === 'degraded' ? 'degraded' as const : 'stale' as const })) : null
			},
			// Re-fetch watch-only balances from the selected backend using public keys reconstructed
			// from cache — NO device required. Self-contained: deliberately does NOT
			// touch the device getBalances managers.
			// ponytail: display-only simplified parse — no per-owner EVM token map and
			// no addressbook sync (those need device-derived state). Good enough for a
			// read-only snapshot view; do not use this path for signing/sends.
			refreshWatchOnlyBalances: savedBalanceRefresh = async (params) => {
				requireOnline('watch-only balance refresh')
				const readStartedAt = Date.now()
				const viewRevision = watchOnlyViewRevision
				const { getDeviceSnapshotById } = await import('./db')
				const snap = params?.deviceId
					? getDeviceSnapshotById(params.deviceId)
					: getLatestDeviceSnapshot()
				if (!snap) return null
				const deviceId = snap.deviceId

				// 1. Reconstruct the pubkey list from cache (no device available)
				const walletBitcoinOnly = bitcoinOnlyWatchOnlyScope(false, snap.featuresJson)
				const snapshotBitcoinOnly = bitcoinOnlyWatchOnlyScope(
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant), snap.featuresJson,
				)
				const allChains = bitcoinOnlyChainList(getAllChains(), snapshotBitcoinOnly)
				const cached = getCachedBalances(deviceId)
				const cachedBalances = bitcoinOnlyBalanceList(cached?.balances ?? [], snapshotBitcoinOnly)
				const { pubkeys, incomplete } = watchOnlyPortfolioKeys(allChains, cachedBalances, getCachedPubkeys(deviceId))
				if (pubkeys.length === 0) return cachedBalances.map(b => ({ ...b, syncState: b.syncState === 'degraded' ? 'degraded' as const : 'stale' as const }))

				// 3. networkId → chainId lookup (non-hidden takes priority)
				const networkToChain = new Map<string, string>()
				for (const chain of allChains) {
					if (!chain.networkId) continue
					if (chain.hidden && networkToChain.has(chain.networkId.toLowerCase())) continue
					networkToChain.set(chain.networkId.toLowerCase(), chain.id)
				}

				// 4. Chunked GetPortfolioBalances. With the user's own node active, BTC comes from the
				// node (below) and its xpubs never reach Pioneer (the guard would refuse them anyway).
				const btcBackend = getWatchOnlyBtcBackend(walletBitcoinOnly)
				const nodeBtc = btcBackend.kind !== 'pioneer' ? pubkeys.filter(p => p.chainId === 'bitcoin') : []
				const pubkeyChunks = chunkArray(nodeBtc.length ? pubkeys.filter(p => p.chainId !== 'bitcoin') : pubkeys, PIONEER_PORTFOLIO_CHUNK_SIZE)
				// A Bitcoin-only node refresh must work even when Pioneer cannot initialize.
				const pioneer = pubkeyChunks.length ? await getPioneer() : null
				const chunkResults = await withTimeout(
					mapWithConcurrency(pubkeyChunks, PIONEER_PORTFOLIO_MAX_CONCURRENCY, async (chunk, i) => {
						try {
							const resp = await withTimeout(
								pioneer!.GetPortfolioBalances({ pubkeys: chunk.map(p => ({ caip: p.caip, pubkey: p.pubkey })), ...DEFI_REQUEST, ...paidProviderRefreshOptions(params?.refreshReason ?? 'manual') }, { forceRefresh: true }),
								PIONEER_PORTFOLIO_CHUNK_TIMEOUT_MS,
								`watch-only chunk ${i + 1}/${pubkeyChunks.length}`
							)
							return { ...unwrapPortfolioResponse(resp), failed: false }
						} catch (err: any) {
							console.warn(`[refreshWatchOnlyBalances] chunk ${i + 1}/${pubkeyChunks.length} failed:`, err?.message || err)
							return { entries: [] as any[], meta: null, defiPositions: null as ServerDefiPosition[] | null, failed: true }
						}
					}),
					PIONEER_PORTFOLIO_TOTAL_TIMEOUT_MS,
					'watch-only GetPortfolioBalances chunks'
				)
				const allEntries = chunkResults.flatMap(r => r.entries)

				// Chains whose chunk failed must NOT be confirmed below — otherwise a
				// transient Pioneer error would write a 0 over good cached balances.
				const failedChainIds = new Set<string>(incomplete)
				const errorChainIds = new Set<string>()
				for (let i = 0; i < chunkResults.length; i++) {
					const { failed, meta } = chunkResults[i]
					for (const p of pubkeyChunks[i]) {
						if (p.sourcePubkey && !failed && !utxoNetworkFault(p.caip, meta)) continue
						if (failed || meta?.degraded || meta?.failures?.length || meta?.staleChains?.length) failedChainIds.add(p.chainId)
						if (failed || meta?.degraded || meta?.failures?.length) errorChainIds.add(p.chainId)
					}
				}
				let nodeFiatState: ChainBalance['fiatValueState']
				if (nodeBtc.length) {
					try {
						const btcChain = allChains.find(c => c.id === 'bitcoin')!
						const oldBtc = cachedBalances.find(b => b.chainId === 'bitcoin')
						const cachedPrice = oldBtc && Number(oldBtc.balance) > 0 ? (oldBtc.nativeBalanceUsd ?? oldBtc.balanceUsd) / Number(oldBtc.balance) : 0
						const own = await watchOnlyNodeBalances(btcBackend, nodeBtc, () => withTimeout(
							getPioneer().then(client => client.GetMarketInfo([btcChain.caip])).then(marketPriceUsd),
							PIONEER_TIMEOUT_MS, 'optional BTC fiat quote',
						), cachedPrice)
						allEntries.push(...own.entries)
						nodeFiatState = own.fiatValueState
					} catch (err: any) {
						console.warn(`[refreshWatchOnlyBalances] BTC via ${btcBackend.kind} failed:`, err?.message || err)
						failedChainIds.add('bitcoin')
						errorChainIds.add('bitcoin')
					}
				}

				// 5. Classify natives vs tokens (shared isTokenEntry)
				const pureNatives: any[] = []
				const tokenEntries: any[] = []
				for (const entry of allEntries) {
					if (isTokenEntry(entry)) tokenEntries.push(entry)
					else pureNatives.push(entry)
				}

				// 6. Group tokens by parent chain
				const tokensByChainId = new Map<string, TokenBalance[]>()
				const tokensByOwner = new Map<string, TokenBalance[]>()
				const incompleteTokenChains = new Set<string>()
				for (const f of chunkResults.flatMap(r => r.meta?.quietTokenFailures ?? [])) {
					const parent = networkToChain.get(f.caip.split('/')[0].toLowerCase())
					if (parent) incompleteTokenChains.add(parent)
				}
				const ownersByChain = new Map<string, string[]>()
				for (const pk of pubkeys) {
					const owners = ownersByChain.get(pk.chainId) ?? []
					owners.push(pk.pubkey)
					ownersByChain.set(pk.chainId, owners)
				}
				const seenByOwnerCaip = new Set<string>()
				for (const tok of tokenEntries) {
					const tokNetworkId = String(tok.networkId || '').toLowerCase()
					const caipPrefix = String(tok.caip || '').split('/')[0].toLowerCase()
					const parentChainId = networkToChain.get(caipPrefix) || networkToChain.get(tokNetworkId)
					if (!parentChainId) { continue }
					const ownerAddr = requestedTokenOwner(tok, ownersByChain.get(parentChainId) ?? [])
					const bal = Number(tok.balance)
					if (!ownerAddr || networkToChain.get(caipPrefix) !== parentChainId || (tokNetworkId && tokNetworkId !== caipPrefix && networkToChain.get(tokNetworkId) !== parentChainId)
						|| tok.balance == null || !String(tok.balance).trim() || !Number.isFinite(bal) || bal < 0) {
						incompleteTokenChains.add(parentChainId)
						continue
					}
					const token = parseTokenEntry(tok)
					const caipNorm = normalizeAssetCaip(token.caip)
					const ownerCaipKey = caipNorm + '|' + ownerAddr
					if (bal === 0 || seenByOwnerCaip.has(ownerCaipKey)) { continue }
					seenByOwnerCaip.add(ownerCaipKey)
					tokensByOwner.set(`${parentChainId}:${ownerAddr}`, [...tokensByOwner.get(`${parentChainId}:${ownerAddr}`) ?? [], { ...token }])
					const existing = tokensByChainId.get(parentChainId) || []
					const sameAsset = existing.find(t => normalizeAssetCaip(t.caip) === caipNorm)
					if (sameAsset) {
						sameAsset.balance = String(Number(sameAsset.balance) + Number(token.balance))
						sameAsset.balanceUsd += token.balanceUsd
					} else existing.push(token)
					tokensByChainId.set(parentChainId, existing)
				}

				// 7. Group DeFi positions by chain (dedup by pubkey|protocol|networkId)
				const rawDefi: ServerDefiPosition[] = chunkResults.flatMap(r => r.defiPositions || [])
				const defiByChain = new Map<string, DefiPosition[]>()
				const seenDefiKey = new Set<string>()
				for (const sp of rawDefi) {
					const key = `${String(sp.pubkey || '').toLowerCase()}|${sp.protocol || ''}|${(sp.networkId || '').toLowerCase()}`
					if (seenDefiKey.has(key)) continue
					seenDefiKey.add(key)
					const chainId = sp.networkId ? networkToChain.get(sp.networkId.toLowerCase()) : null
					if (!chainId) continue
					const dp = mapServerDefiPosition(sp)
					const list = defiByChain.get(chainId) || []
					list.push(dp)
					defiByChain.set(chainId, list)
				}

				// Sum every requested owner once, and attach chain-level tokens/DeFi once.
				const results = watchOnlyNativeBalances(pubkeys, pureNatives, failedChainIds)
				const latestCachedBalances = bitcoinOnlyBalanceList(getCachedBalances(deviceId)?.balances ?? cachedBalances, snapshotBitcoinOnly)
				for (const row of results) {
					if (row.chainId === 'bitcoin' && nodeBtc.length) row.fiatValueState = nodeFiatState
					row.tokens = tokensByChainId.get(row.chainId)
					// Coins with added accounts: the same split per account as a refresh with the KeepKey.
					const accounts = pubkeys.filter(p => p.chainId === row.chainId)
					if (accounts.some(p => p.path && !p.sourcePubkey)) {
						const sum = await sumAccounts({ ...accountReads(allChains.find(c => c.id === row.chainId)!, accounts, true),
							natives: pureNatives, tokensOf: owner => tokensByOwner.get(`${row.chainId}:${owner}`),
							previous: latestCachedBalances.find(old => old.chainId === row.chainId), tokensIncomplete: incompleteTokenChains.has(row.chainId) })
						if (!sum?.verified) failedChainIds.add(row.chainId)
						if (sum) Object.assign(row, sum.row, { balanceUsd: sum.row.nativeBalanceUsd })
					}
					row.defiPositions = defiByChain.get(row.chainId)
					row.balanceUsd += (row.tokens?.reduce((sum, t) => sum + t.balanceUsd, 0) || 0)
						+ (row.defiPositions?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0)
					if (incompleteTokenChains.has(row.chainId)) {
						Object.assign(row, keepLastKnownTokens(row, latestCachedBalances.find(old => old.chainId === row.chainId)))
					}
					row.syncState = 'confirmed'
					const chain = allChains.find(chain => chain.id === row.chainId)
					const rows = allEntries.filter((entry: any) => String(entry.caip || '').split('/')[0].toLowerCase() === chain?.networkId?.toLowerCase()
						|| (entry.networkId && String(entry.networkId).toLowerCase() === chain?.networkId?.toLowerCase()))
					const fallback = (row.chainId === 'bitcoin' && nodeBtc.length) || paidProviderRefreshOptions(params?.refreshReason ?? 'manual').providerRefreshPolicy === 'on-demand'
						? readStartedAt : cachedBalances.find(balance => balance.chainId === row.chainId)?.updatedAt
					row.updatedAt = portfolioObservedAt(rows, readStartedAt, fallback) ?? 0
					const previousAt = latestCachedBalances.find(balance => balance.chainId === row.chainId)?.updatedAt
					if (previousAt && row.updatedAt < previousAt) failedChainIds.add(row.chainId)
					if (!(row.chainId === 'bitcoin' && nodeBtc.length)
						&& paidProviderRefreshOptions(params?.refreshReason ?? 'manual').providerRefreshPolicy === 'cache-only'
						&& portfolioObservedAt(rows, readStartedAt) === undefined) failedChainIds.add(row.chainId)
				}
				// Never pass partial positives to the guarded DB upsert: it accepts them.
				const confirmedResults = results.filter(r => !failedChainIds.has(r.chainId))
				setCachedBalances(deviceId, confirmedResults, new Set(confirmedResults.map(r => r.chainId)), readStartedAt)
				tokenChangeRescan.observe(confirmedResults.map(next => ({ previous: latestCachedBalances.find(row => row.chainId === next.chainId), next })))
				for (const row of confirmedResults) {
					for (const part of row.breakdown || []) {
						if (part.xpub) saveCachedPubkey(deviceId, row.chainId, part.path || part.xpub, part.xpub, '', part.scriptType, part.balance, part.balanceUsd, true)
					}
				}
				const merged = new Map<string, ChainBalance>(latestCachedBalances.map(b => [b.chainId, { ...b, syncState: b.syncState === 'degraded' ? 'degraded' as const : 'stale' as const }]))
				for (const row of confirmedResults) merged.set(row.chainId, row)
				// A saved-wallet request can finish after switching views. Its cache
				// belongs to that wallet, but its notice must not reach the new view.
				if (viewRevision === watchOnlyViewRevision && watchOnlyViewDeviceId === deviceId) {
					try {
						const staleChainIds = [...failedChainIds].filter(id => !errorChainIds.has(id))
						const labels = (ids: Iterable<string>) => [...ids].map(id => allChains.find(chain => chain.id === id)?.symbol || id)
						sendPortfolioFault({
							message: '', url: getPioneerApiBase(), severity: failedChainIds.size ? 'warning' : 'none', fullSnapshot: true,
							checkedChainIds: [...new Set(pubkeys.map(row => row.chainId))],
							degradedChainIds: [...errorChainIds], degradedChains: labels(errorChainIds),
							staleChainIds, staleChains: labels(staleChainIds), unresolvedFaultCount: 0, unresolvedErrorCount: 0,
						})
					} catch { /* webview not ready */ }
				}
				return [...merged.values()]
			},
			getWatchOnlyPubkeys: async (params) => {
				const { getDeviceSnapshotById } = await import('./db')
				const snap = params?.deviceId
					? getDeviceSnapshotById(params.deviceId)
					: getLatestDeviceSnapshot()
				if (!snap) return []
				const pubkeys = getCachedPubkeys(snap.deviceId)
				return bitcoinOnlyWatchOnlyScope(
					isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant),
					snap.featuresJson,
				) ? pubkeys.filter(p => p.chainId === 'bitcoin') : pubkeys
			},

			// ── Registered devices (device history) ─────────────────
			getRegisteredDevices: async () => {
				const { getAllDeviceSnapshots } = await import('./db')
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant) || watchOnlyViewBtcOnly
				const vaults = vaultAddressEntries().map(e => e.vault!).filter(v => !bitcoinOnly || v.type === 'bitcoin-multisig')
				return getAllDeviceSnapshots().map(device => ({ ...device, vaultIds: linkedVaultIds(vaults,
					getCachedPubkeys(device.deviceId).map(key => ({ ...key, family: key.chainId === 'bitcoin' ? 'bitcoin' as const : CHAINS.some(c => c.id === key.chainId && c.chainFamily === 'evm') ? 'evm' as const : 'other' as const }))) }))
			},
			forgetDevice: async (params) => {
				const { deleteDeviceSnapshot } = await import('./db')
				await revokeKnownWalletMonitoring(params.deviceId)
				forgottenMonitorEpochs.set(params.deviceId, activitySessionEpoch)
				deleteDeviceSnapshot(params.deviceId)
				if (engine.getDeviceState().deviceId === params.deviceId) { safeMultisig.clear(); sessionVaults = undefined }
				invalidateAddressBookCertification()
				notifyVaultsChanged()
				if (engine.getDeviceState().deviceId !== params.deviceId) bootstrapActiveWalletWatches()
			},

			// ── Sweep (non-standard BTC path recovery) ──────────────
			sweepScan: async (params) => {
				requireOnline('sweep scan')
				if (!engine.wallet) throw new Error('No device connected')
				const { startScan, getScan } = await import('./sweep-engine')
				// Capture the signing guard BEFORE starting the scan worker — USB is
				// serial, so deriving the seed identity after startScan would race the
				// worker's device calls. Re-checked in sweepExecute before signing.
				const capturedWallet = engine.wallet
				const seedIdentity = await engine.deriveSeedIdentity().catch(() => null)
				// streamProgress (audit "unusual paths" panel): push each path to the
				// WebView as it's derived/checked so the user sees what's happening.
				const onProgress = params.streamProgress
					? (evt: any) => { try { rpc.send['audit-sweep-progress'](evt) } catch { /* webview not ready */ } }
					: undefined
				const scanId = await startScan(engine.wallet, {
					accountRange: params.accountRange,
					mismatchAccounts: params.mismatchAccounts,
					currentMaxAccount: params.currentMaxAccount,
					higherAccountScanLimit: params.higherAccountScanLimit,
					gapLimitReceive: params.gapLimitReceive,
					gapLimitChange: params.gapLimitChange,
					higherReceiveLimit: params.higherReceiveLimit,
				}, onProgress)
				const scan = getScan(scanId)
				if (scan) { scan.capturedWallet = capturedWallet; scan.seedIdentity = seedIdentity }
				return { scanId }
			},
			sweepGetStatus: async (params) => {
				const { getScan } = await import('./sweep-engine')
				const scan = getScan(params.scanId)
				if (!scan) throw new Error('Scan not found')
				return {
					id: scan.id,
					status: scan.status,
					progress: scan.progress,
					startedAt: scan.startedAt,
					completedAt: scan.completedAt,
					totalFoundSats: scan.totalFoundSats,
					results: scan.results.map(r => ({
						path: r.pathStr,
						scriptType: r.scriptType,
						address: r.address,
						category: r.category,
						accountIndex: r.accountIndex,
						balanceSats: r.balanceSats,
						utxoCount: r.utxos.length,
					})),
					error: scan.error,
				}
			},
			sweepExecute: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const { getScan, buildSweepTx } = await import('./sweep-engine')
				const scan = getScan(params.scanId)
				if (!scan) throw new Error('Scan not found')
				if (scan.status !== 'complete') throw new Error(`Scan status is '${scan.status}', must be 'complete'`)
				if (scan.totalFoundSats === 0) throw new Error('No funds found to sweep')

				let destination = params.destinationAddress
				if (!destination) {
					const result = await engine.wallet.btcGetAddress({
						addressNList: [0x80000054, 0x80000000, 0x80000000, 0, 0],
						coin: 'Bitcoin', scriptType: 'p2wpkh', showDisplay: false,
					})
					destination = typeof result === 'string' ? result : result?.address
					if (!destination) throw new Error('Could not derive standard BTC receive address')
				}

				const sweepResult = await buildSweepTx(scan, destination)

				if (params.dryRun) {
					return { dryRun: true, destination, inputCount: sweepResult.inputCount, totalSweptSats: sweepResult.totalInputSats, fee: sweepResult.fee, outputSats: sweepResult.totalInputSats - sweepResult.fee, unsignedTx: sweepResult.unsignedTx }
				}

				// Gen-guard before signing: never sign UTXOs discovered under a
				// since-replaced wallet/seed (device swap OR a same-handle passphrase
				// toggle, which reuses engine.wallet so the handle check alone misses it).
				if (scan.capturedWallet && scan.capturedWallet !== engine.wallet) {
					throw new Error('Device changed since this scan ran — please re-scan before sweeping')
				}
				// Fail CLOSED if the seed identity couldn't be captured when the scan ran:
				// with no baseline we can't prove the seed is unchanged, and a recovery
				// sweep must never sign what it can't verify (a same-handle passphrase
				// toggle would otherwise pass the handle check above).
				if (!scan.seedIdentity) {
					throw new Error('Could not verify the wallet for this scan — please re-scan before sweeping')
				}
				const liveSeedIdentity = await engine.deriveSeedIdentity().catch(() => null)
				if (!liveSeedIdentity || liveSeedIdentity.toLowerCase() !== scan.seedIdentity.toLowerCase()) {
					throw new Error('Wallet seed changed since this scan ran — please re-scan before sweeping')
				}

				const signedTx = await engine.wallet.btcSignTx(sweepResult.unsignedTx)
				const serializedTx = signedTx?.serializedTx || signedTx?.serialized
				if (!serializedTx) throw new Error('Device signing failed')

				const { getBtcBackend } = await import('./btc-backend')
				const network = 'bip122:000000000019d6689c085ae165831e93'
				const { txid } = await pendingUtxos.submit(network, serializedTx,
					() => getBtcBackend().broadcast({ network, rawTxHex: serializedTx }))

				return { txid, destination, inputCount: sweepResult.inputCount, totalSweptSats: sweepResult.totalInputSats, fee: sweepResult.fee, outputSats: sweepResult.totalInputSats - sweepResult.fee }
			},

			// ── Balance Audit (multi-chain "where's my money" wizard) ────
			auditStart: async (params) => {
				requireOnline('balance audit')
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const wallet = engine.wallet
				const fwVersion = engine.getDeviceState().firmwareVersion
				const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
				const enabledChains = bitcoinOnlyChainList(getAllChains(), bitcoinOnly).filter(c => {
					if (!isChainSupported(c, fwVersion)) return false
					// Monero balances come from the watch-only sidecar, not an address audit.
					if (c.chainFamily === 'monero') return false
					if (c.id === 'zcash-shielded' && !zcashPrivacyEnabled) return false
					if (c.id === 'hive' && !hiveEnabled) return false
					return true
				})
				const coverageChains = enabledChains.map(c => ({ chainId: c.id, symbol: c.symbol, chainFamily: c.chainFamily }))
				const btcMax = btcAccounts.isInitialized && btcAccounts.toAccountSet().accounts.length > 0
					? Math.max(...btcAccounts.toAccountSet().accounts.map(a => a.accountIndex))
					: 0
				// Fast: identity + coverage only. BTC paths scan lazily on the Bitcoin
				// page (auditScanBtc); EVM/other accounts scan lazily per page. No up-front sweeps.
				const deps: AuditDeps = {
					wallet,
					currentWallet: () => engine.wallet,
					deriveSeedIdentity: () => engine.deriveSeedIdentity(),
					evmIdx0: () => (evmAddresses.isInitialized ? (evmAddresses.getAddressByIndex(0)?.address ?? null) : null),
					coverageChains,
					btcCurrentMaxAccount: btcMax,
					isHidden: engine.isPassphraseWallet,
					deviceId: engine.getDeviceState().deviceId || 'unknown',
				}
				const snapshot = params?.snapshot || { chains: [], degradedChainIds: [], staleChainIds: [], unresolvedFaultCount: 0 }
				const auditId = startAudit(deps, params?.mode === 'deep' ? 'deep' : 'light', snapshot)
				return { auditId }
			},
			// Lazy Bitcoin path scan — triggered when the user opens the Bitcoin page.
			auditScanBtc: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				if (!startBtcScan(params.auditId)) throw new Error('Audit not found')
				return { started: true }
			},
			auditGetStatus: async (params) => {
				const report = getAudit(params.auditId)
				if (!report) throw new Error('Audit not found')
				return report
			},
			// Recover BTC found on non-standard paths / account-level keys (higher
			// accounts are recovered via addBtcAccount, not swept). Gen-guarded so
			// stale-seed UTXOs from a since-replaced wallet are never signed.
			auditSweep: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				const entry = getAuditEntry(params.auditId)
				if (!entry) throw new Error('Audit not found')
				// Gen-guard 1: device handle replaced (reconnect/purge).
				if (entry.capturedWallet !== engine.wallet) {
					throw new Error('Device changed since this audit ran — re-run the audit')
				}
				// Gen-guard 2: the audit must have completed cleanly (not stale/aborted).
				if (entry.report.status !== 'complete') {
					throw new Error('Audit is no longer current — re-run the audit')
				}
				// Gen-guard 3: a same-handle seed change (passphrase toggle) reuses
				// engine.wallet, so the object check above can't see it. Re-derive the
				// live seed identity and refuse if it differs from the scan's — never
				// sign UTXOs captured under a since-replaced seed.
				const liveIdentity = await engine.deriveSeedIdentity()
				if (entry.report.seedIdentity && (!liveIdentity || liveIdentity.toLowerCase() !== entry.report.seedIdentity.toLowerCase())) {
					throw new Error('Wallet seed changed since this audit ran — re-run the audit')
				}
				const raw = getAuditBtcRaw(params.auditId)
				if (!raw || raw.length === 0) throw new Error('No funds found to sweep')

				const { buildSweepTx } = await import('./sweep-engine')
				let destination = params.destinationAddress
				if (!destination) {
					const result = await engine.wallet.btcGetAddress({
						addressNList: [0x80000054, 0x80000000, 0x80000000, 0, 0],
						coin: 'Bitcoin', scriptType: 'p2wpkh', showDisplay: false,
					})
					destination = typeof result === 'string' ? result : result?.address
					if (!destination) throw new Error('Could not derive standard BTC receive address')
				}

				// buildSweepTx only reads scan.results — hand it the audit's raw findings.
				const sweepResult = await buildSweepTx({ results: raw } as any, destination)

				if (params.dryRun) {
					return { dryRun: true, destination, inputCount: sweepResult.inputCount, totalSweptSats: sweepResult.totalInputSats, fee: sweepResult.fee, outputSats: sweepResult.totalInputSats - sweepResult.fee }
				}

				const signedTx = await engine.wallet.btcSignTx(sweepResult.unsignedTx)
				const serializedTx = signedTx?.serializedTx || signedTx?.serialized
				if (!serializedTx) throw new Error('Device signing failed')

				const pioneer = await getPioneer()
				const txid = await broadcastBtcTx(pioneer, 'bip122:000000000019d6689c085ae165831e93', serializedTx)
				return { txid, destination, inputCount: sweepResult.inputCount, totalSweptSats: sweepResult.totalInputSats, fee: sweepResult.fee, outputSats: sweepResult.totalInputSats - sweepResult.fee }
			},
			auditDismiss: async (params) => {
				dismissAudit(params.auditId)
			},

			// Per-chain walkthrough: derive `count` addresses for `chainId` starting
			// at account/index `fromLevel`, balance-check each via Pioneer. Read-only
			// (no signing). Gen-guarded so a mid-scan device swap stops cleanly.
			auditScanLevels: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!chainSupportsLevelScan(chain)) throw new Error(`${chain.symbol} can't be account-scanned`)
				const captured = engine.wallet
				const count = Math.min(Math.max(params.count ?? 3, 1), 10)
				const from = Math.max(params.fromLevel ?? 0, 0)
				const results: any[] = []
				for (let i = 0; i < count; i++) {
					if (engine.wallet !== captured) break // device changed — stop
					const level = from + i
					const path = chainLevelPath(chain, level)
					const { method, params: dp } = deriveAddressParams(chain, path)
					let address = ''
					try { address = extractAddress(await (engine.wallet as any)[method](dp)) } catch (e: any) {
						console.warn(`[audit] scan ${chain.id} L${level} derive failed: ${e?.message}`)
						continue
					}
					if (!address) continue
					const { native, hasBalance, balanceError, tokens } = await auditBalanceForAddress(chain, address)
					results.push({ level, pathStr: pathToBip32(path), address, native, symbol: chain.symbol, hasBalance, balanceError, tokens, explorerUrl: explorerAddressUrl(chain, address) })
				}
				return { results }
			},
			// UTXO multi-account scan: for non-BTC UTXO chains (DOGE/LTC/BCH/DASH/DGB),
			// derive each account's xpub(s) and balance-check via Pioneer's xpub gap
			// scan (GetPortfolioBalances) — the path the dashboard uses for account 0.
			// xpub-based (not single-address), so it correctly reads a UTXO account tree.
			auditScanUtxoAccounts: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.chainFamily !== 'utxo') throw new Error(`${chain.symbol} is not a UTXO chain`)
				const captured = engine.wallet
				const includeBitcoinTaproot = chain.id === 'bitcoin' && await btcTaprootSupported(captured)
				const count = Math.min(Math.max(params.count ?? 3, 1), 10)
				const from = Math.max(params.fromLevel ?? 0, 0)
				const includeDgbTaproot = chain.id === 'digibyte' && supportsDgbTaproot(process.env.FEATURE_TAPROOT_DGB === 'true', engine.getDeviceState().firmwareVersion)
				const results = []
				for (let i = 0; i < count; i++) {
					if (engine.wallet !== captured) break
					const account = from + i
					const paths = utxoAccountScriptPaths(chain, account, includeBitcoinTaproot, includeDgbTaproot)
					results.push(await auditUtxoAccount(chain, account, paths, requests => (captured as any).getPublicKeys(requests), async pubkeys => {
						const pioneer = await getPioneer()
						return auditPatientFetch(`audit utxo-acct ${chain.id}`, async () => {
							const resp = await pioneer.GetPortfolioBalances({ pubkeys }, { forceRefresh: true })
							const snapshot = unwrapPortfolioResponse(resp)
							if (portfolioBalanceSyncState(snapshot.meta) !== 'confirmed') throw new Error('Balance API unavailable')
							return snapshot
						})
					}))
				}
				return { results }
			},
			// Derive + balance-check one user-supplied path (custom-path search).
			auditDeriveCustom: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!chainSupportsDeepScan(chain)) throw new Error(`${chain.symbol} doesn't support custom-path search`)
				const path = params.addressNList
				if (!Array.isArray(path) || path.length < 2 || path.length > 10 || path.some(n => !isPathElement(n))) {
					throw new Error('Invalid derivation path')
				}
				const { method, params: dp } = deriveAddressParams(chain, path)
				if (params.scriptType) dp.scriptType = params.scriptType
				const address = extractAddress(await (engine.wallet as any)[method](dp))
				if (!address) throw new Error('Device returned no address for that path')
				const { native, hasBalance, balanceError, tokens } = await auditBalanceForAddress(chain, address)
				return { pathStr: pathToBip32(path), address, native, symbol: chain.symbol, hasBalance, balanceError, tokens, explorerUrl: explorerAddressUrl(chain, address), addressNList: path, scriptType: dp.scriptType }
			},
			// Batch derive + balance-check a list of explicit paths (EVM known-paths
			// grid). Read-only, gen-guarded.
			auditScanPaths: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!chainSupportsDeepScan(chain)) throw new Error(`${chain.symbol} doesn't support path scanning`)
				const captured = engine.wallet
				const paths = (params.paths || []).slice(0, 40)
				const results: any[] = []
				for (const path of paths) {
					if (engine.wallet !== captured) break
					if (!Array.isArray(path) || path.length < 2 || path.length > 10 || path.some(n => !isPathElement(n))) continue
					const { method, params: dp } = deriveAddressParams(chain, path)
					if (params.scriptType) dp.scriptType = params.scriptType
					let address = ''
					try { address = extractAddress(await (engine.wallet as any)[method](dp)) } catch { continue }
					if (!address) continue
					const { native, hasBalance, balanceError, tokens } = await auditBalanceForAddress(chain, address)
					results.push({ pathStr: pathToBip32(path), address, native, symbol: chain.symbol, hasBalance, balanceError, tokens, explorerUrl: explorerAddressUrl(chain, address), addressNList: path, scriptType: dp.scriptType })
				}
				return { results }
			},
			// Sweep ONE funded address-level audit find to the chain's standard
			// receive address. For funds on path+scriptType combos the portfolio
			// can't spend from the Send page (uncommon branches, custom paths).
			// Signs with the exact found path — no xpub/account machinery, nothing
			// persisted (hidden-wallet safe). Two-step: dryRun quotes, then signs.
			auditSweepPath: async (params) => {
					rejectUnsupportedZcashSweep(params?.chainId)
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (chain.chainFamily !== 'utxo') throw new Error(`${chain.symbol} can't be swept this way`)
				const path = params.addressNList
				if (!Array.isArray(path) || path.length < 2 || path.length > 10 || path.some(n => !isPathElement(n))) {
					throw new Error('Invalid derivation path')
				}
				const captured = engine.wallet
				// Device-swap guard: the find may be from a scan on a DIFFERENT physical
				// device/seed. Re-derive on the connected device and require an exact
				// match before touching funds — never sign with the wrong wallet.
				const { method, params: dp } = deriveAddressParams(chain, path)
				if (params.scriptType) dp.scriptType = params.scriptType
				const derived = extractAddress(await (engine.wallet as any)[method](dp))
				if (!derived || derived !== params.expectedAddress) {
					throw new Error('The connected device does not derive this address — reconnect the wallet the funds were found with and re-run the scan')
				}
				// Destination: the chain's standard receive address (account 0).
				let destination = params.destinationAddress
				if (!destination) {
					const { method: m2, params: dp2 } = deriveAddressParams(chain, chain.defaultPath)
					destination = extractAddress(await (engine.wallet as any)[m2](dp2))
				}
				if (!destination) throw new Error(`Could not derive standard ${chain.symbol} receive address`)
				if (destination === derived) throw new Error('These funds are already on the standard receive address')

				const { fetchUtxos, buildSweepTx } = await import('./sweep-engine')
				const utxos = await fetchUtxos(derived, chain.networkId)
				if (!utxos.length) throw new Error('No spendable funds found on this address')
				const balanceSats = utxos.reduce((s, u) => s + u.value, 0)
				const scriptType = dp.scriptType || chain.scriptType || 'p2pkh'
				const sweep = await buildSweepTx(
					{ results: [{ path, pathStr: pathToBip32(path), scriptType, address: derived, category: 'mismatch', balanceSats, utxos }] } as any,
					destination,
					{ coin: chain.coin, networkId: chain.networkId },
				)
				const summary = {
					fromAddress: derived, destination, inputCount: sweep.inputCount,
					totalSats: sweep.totalInputSats, fee: sweep.fee, outputSats: sweep.totalInputSats - sweep.fee,
					symbol: chain.symbol,
				}
				if (params.dryRun) return { ...summary, dryRun: true }
				if (engine.wallet !== captured) throw new Error('Device changed — re-run the scan')
				const signed = await signUtxoTx(engine.wallet, sweep.unsignedTx)
				const pioneer = await getPioneer()
				const { txid } = await broadcastTx(pioneer, chain, signed)
				return { ...summary, txid, explorerTxUrl: chain.explorerTxUrl ? chain.explorerTxUrl.replace('{{txid}}', txid) : null }
			},
			// Raw-path inspector: derive an address + its pubkey/xpub + balance for a
			// power user verifying derivations. Read-only.
			auditInspectPath: async (params) => {
				if (!engine.wallet) throw new Error('No device connected')
				if (engine.getDeviceState().state !== 'ready') throw new Error('Device not ready')
				const chain = getAllChains().find(c => c.id === params.chainId)
				if (!chain) throw new Error(`Unknown chain: ${params.chainId}`)
				if (!chainSupportsDeepScan(chain)) throw new Error(`${chain.symbol} doesn't support path inspection`)
				const path = params.addressNList
				if (!Array.isArray(path) || path.length < 2 || path.length > 10 || path.some(n => !isPathElement(n))) {
					throw new Error('Invalid derivation path')
				}
				const { method, params: dp } = deriveAddressParams(chain, path)
				if (params.scriptType) dp.scriptType = params.scriptType
				const address = extractAddress(await (engine.wallet as any)[method](dp))
				if (!address) throw new Error('Device returned no address for that path')
				// Pubkey/xpub via getPublicKeys (best-effort — not all curves/paths return both).
				let pubkey: string | null = null, xpub: string | null = null
				try {
					const pk = await engine.wallet.getPublicKeys([{ addressNList: path, coin: chain.coin, scriptType: publicKeyScriptType(params.scriptType || chain.scriptType), curve: 'secp256k1' }])
					const entry = pk?.[0]
					xpub = entry?.xpub || null
					const raw = entry && 'publicKey' in entry ? entry.publicKey : undefined
					pubkey = raw instanceof Uint8Array ? Buffer.from(raw).toString('base64') : (typeof raw === 'string' ? raw : null)
				} catch (e: any) {
					console.warn(`[audit] inspect ${chain.id} getPublicKeys failed: ${e?.message}`)
				}
				const { native, hasBalance, balanceError } = await auditNativeBalance(chain, address)
				return { pathStr: pathToBip32(path), address, pubkey, xpub, native, symbol: chain.symbol, hasBalance, balanceError, explorerUrl: explorerAddressUrl(chain, address) }
			},

            // Monero wallet and node use the same explicit opt-in.
            moneroGetStatus: async () => {
                if (!moneroEnabled) return moneroDisabledStatus()
                if (moneroHiddenWallet(engine)) { invalidateMoneroWallet(); return moneroHiddenWalletStatus(moneroEnabled) }
                return getMoneroWallet().getStatus()
            },
            moneroConnect: async (params) => {
                requireMoneroEnabled()
                assertMoneroStandardWallet(engine)
                // The scan start chosen on the connect card is saved first, so the wallet scans from it.
                if (params?.restoreHeight !== undefined) {
                    const node = validateMoneroNode({ daemonUrl: getSetting('monero_daemon_url') || MONERO_DEFAULT_NODE, restoreHeight: params.restoreHeight })
                    setSetting('monero_restore_height', String(node.restoreHeight))
                }
                return getMoneroWallet().connect({})
            },
            moneroSuggestRestoreHeight: async (params) => {
                requireMoneroEnabled()
                requireOnline('connecting to a Monero node')
                return suggestRestoreHeight(params?.daemonUrl || getSetting('monero_daemon_url') || MONERO_DEFAULT_NODE)
            },
            moneroGetAddress: async (params) => getMoneroWallet().getAddress(params),
            moneroSyncKeyImages: async () => getMoneroWallet().syncKeyImages(),
            moneroPrepareSend: async (params) => getMoneroWallet().prepareSend(params),
            moneroSend: async (params) => getMoneroWallet().send(params),
            moneroRetryRelay: async () => getMoneroWallet().retryRelay(),
            moneroDiscardPending: async (params) => getMoneroWallet().discardPending(params),
            setMoneroEnabled: async ({ enabled }) => {
                if (typeof enabled !== 'boolean') throw new Error(MONERO_ERRORS.enabledBoolean)
                if (enabled && !MONERO_FEATURE) throw new Error('Monero is not available in this version')
                if (enabled && offlineMode) throw new Error(MONERO_ERRORS.offlineEnable)
                if (enabled && !engine.isEmulator && !supportsMoneroSigning(engine.getDeviceState().capabilities))
                    throw new Error(MONERO_ERRORS.signing)
                if (enabled) { if (!moneroHiddenWallet(engine)) await startMoneroSidecar() }
                else {
                    // A research emulator selection stays selected: the next start names it and
                    // says to turn Monero on, instead of silently running other firmware.
                    invalidateMoneroWallet(); stopMoneroSidecar(); await localMoneroNode.stop()
                }
                moneroEnabled = enabled
                setMoneroEmulatorEnabled(enabled)
                setSetting(MONERO_OPT_IN_SETTING, enabled ? '1' : '0')
                return getAppSettings()
            },
            setMoneroNode: async (params) => {
                requireMoneroEnabled()
                if (params.mode !== undefined && !['local', 'remote'].includes(params.mode)) throw new Error(MONERO_ERRORS.nodeMode)
                if (params.mode === 'local') params = { ...params, daemonUrl: MONERO_LOCAL_URL }
                const node = validateMoneroNode(params)
                if (params.mode === 'remote' || (params.mode === undefined && node.daemonUrl !== MONERO_LOCAL_URL)) {
                    requireOnline('connecting to a Monero node')
                    // The explicit offline-chain QA mode is checked again by
                    // the sidecar. Public remote nodes always need mainnet.
                    const localQa = process.env.KEEPKEY_MONERO_LOCAL_REGTEST === '1'
                        && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(node.daemonUrl).hostname)
                    if (!localQa) await checkMoneroNode(node.daemonUrl)
                }
                invalidateMoneroWallet()
                setSetting('monero_daemon_url', node.daemonUrl)
                setSetting('monero_restore_height', String(node.restoreHeight))
                setSetting('monero_node_mode', params.mode ?? (node.daemonUrl === MONERO_LOCAL_URL ? 'local' : 'remote'))
                if (moneroEnabled && !offlineMode && !moneroHiddenWallet(engine)) await startMoneroSidecar()
                return getAppSettings()
            },
            moneroNodeStatus: async () => {
                requireMoneroEnabled()
                return localMoneroNode.status()
            },
            moneroNodeConfigure: async (params) => {
                requireMoneroEnabled()
                if (typeof params?.dataDir !== 'string') throw new Error('Choose a folder for the Monero blockchain')
                return localMoneroNode.configure(params.dataDir)
            },
            moneroNodeStart: async () => {
                requireMoneroEnabled()
                requireOnline('starting a Monero node')
                const status = await localMoneroNode.start()
                setSetting('monero_node_autostart', '1')
                if (getSetting('monero_daemon_url') !== MONERO_LOCAL_URL) invalidateMoneroWallet()
                setSetting('monero_node_mode', 'local')
                setSetting('monero_daemon_url', MONERO_LOCAL_URL)
                return status
            },
            moneroNodeStop: async () => {
                requireMoneroEnabled()
                setSetting('monero_node_autostart', '0')
                return localMoneroNode.stop()
            },
			// ── Emulator (macOS only, feature-flagged off by default) ────
			emulatorPair: async () => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { pairEmulator, getEmulatorStatus } = await import('./emulator')
				pairEmulator()
				return getEmulatorStatus()
			},
			emulatorInit: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { initEmulator, getActiveFlashName } = await import('./emulator')
				const { selectedEmulatorBuild, resolveEmulatorWalletName, selectEmulatorWallet } = await import('./emulator-library')
				const selected = selectedEmulatorBuild()
				const flashName = resolveEmulatorWalletName({ explicit: params?.flashName, buildId: selected })
				const status = initEmulator(flashName)
				if (status.state !== 'running') throw new Error(status.error || 'Emulator failed to start')
				// Open the emulator device window
				const { openEmulatorWindow } = await import('./emulator-window')
				openEmulatorWindow()
				// Bridge emulator to engine so UI transitions through onboarding
				await engine.connectEmulator()
				selectEmulatorWallet(getActiveFlashName())
				return status
			},
			emulatorStop: async () => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { closeEmulatorWindow } = await import('./emulator-window')
				closeEmulatorWindow()
				const { stopEmulator } = await import('./emulator')
				engine.disconnectEmulator()
				return stopEmulator()
			},
			emulatorSave: async () => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { saveEmulatorState } = await import('./emulator')
				await saveEmulatorState()
			},
			signingReviewFrame: async (params) => {
				if (!emulatorEnabled || !engine.isEmulator || params.deviceId !== engine.getDeviceState().deviceId) return null
				const { signingReviewFrame } = await import('./emulator-window')
				return signingReviewSessions.read(params.signingId, params.deviceId, activitySessionEpoch, engine.isEmulator, () => {
					const frame = signingReviewFrame()
					return frame ? { frame, deviceId: params.deviceId } : null
				})
			},
			emulatorStatus: async () => {
				if (!emulatorEnabled) {
					return { state: 'stopped' as const, bridgeReady: false, host: 'not loaded', paired: false, platform: process.platform, flashImages: [], storagePath: '' }
				}
				const { getEmulatorStatus, getActiveFlashName, getLoadedEmulatorLibrary } = await import('./emulator')
				const status = getEmulatorStatus()
				if (status.state !== 'running') return status
				const { runningEmulatorIdentity } = await import('./emulator-session')
				const { getAllEmulatorWalletMeta } = await import('./db')
				const flashName = getActiveFlashName()
				const live = engine.isEmulator ? engine.getDeviceState() : null
				return { ...status, ...runningEmulatorIdentity({
					flashName, loaded: getLoadedEmulatorLibrary(), firmwareVersion: live?.firmwareVersion,
					label: live?.label || getAllEmulatorWalletMeta().find(m => m.name === flashName)?.label,
				}) }
			},
			emulatorListBuilds: async () => {
				const { listEmulatorBuilds, selectedEmulatorBuild } = await import('./emulator-library')
				const { getRuntimeLibrary } = await import('./emulator')
				const { path: _path, ...next } = getRuntimeLibrary()
				return { builds: listEmulatorBuilds(), selected: selectedEmulatorBuild(), next }
			},
			emulatorShowWindow: async () => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { getEmulatorStatus } = await import('./emulator')
				if (getEmulatorStatus().state !== 'running') throw new Error('The emulator is not running')
				const { showEmulatorWindow } = await import('./emulator-window')
				return { window: showEmulatorWindow() }
			},
			emulatorSelectBuild: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { getEmulatorStatus } = await import('./emulator')
				if (getEmulatorStatus().state === 'running') throw new Error('Stop the emulator before changing builds')
				const { listEmulatorBuilds, selectEmulatorBuild } = await import('./emulator-library')
				if (!listEmulatorBuilds().some(build => build.id === params.id)) throw new Error('Emulator build is not installed')
				selectEmulatorBuild(params.id)
				return { builds: listEmulatorBuilds(), selected: params.id }
			},
			emulatorActivateBuild: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { activateEmulatorBuild } = await import('./emulator-session')
				return activateEmulatorBuild(await emulatorSessionDeps(), params.id)
			},
			emulatorInstallDylib: async (params) => {
				// Keep user-supplied libraries side by side under their content IDs.
				// Auto-enable emulator tools because dropping a binary is an explicit opt-in.
				const isWin = process.platform === 'win32'
				if (process.platform !== 'darwin' && !isWin) throw new Error('Emulator is only available on macOS and Windows')
				if (!params?.data) throw new Error('Missing emulator library payload')

				const buf = Buffer.from(params.data, 'base64')
				if (buf.length < 4) throw new Error('Empty emulator library payload')
				// Validate the binary header so we never dlopen() an arbitrary file:
				// PE/'MZ' on Windows, Mach-O (thin or fat) on macOS.
				if (isWin) {
					if (buf.readUInt16BE(0) !== 0x4d5a) {
						throw new Error('File is not a Windows DLL (PE/MZ header expected)')
					}
				} else {
					const magic = buf.readUInt32BE(0)
					const MACHO_MAGIC = new Set([0xfeedfacf, 0xcffaedfe, 0xfeedface, 0xcefaedfe, 0xcafebabe, 0xbebafeca])
					if (!MACHO_MAGIC.has(magic)) {
						throw new Error('File is not a Mach-O dynamic library')
					}
				}

				// Content-addressed paths let us install while another build runs;
				// no loaded dylib is replaced. Write to a temp file then atomically rename so a partial copy
				// can never leave a half-written dylib in place.
				const { writeFileSync, renameSync, mkdirSync, statSync } = await import('fs')
				const { dirname } = await import('path')
				const { createHash } = await import('crypto')
				const { emulatorBuildPath } = await import('./emulator-library')
				const buildId = createHash('sha256').update(buf).digest('hex')
				const finalPath = emulatorBuildPath(buildId)
				const dir = dirname(finalPath)
				mkdirSync(dir, { recursive: true, mode: 0o700 })
				const tmp = `${finalPath}.tmp-${Date.now()}`
				writeFileSync(tmp, buf, { mode: 0o600 })
				renameSync(tmp, finalPath)
				const size = statSync(finalPath).size
				console.log(`[emulator] Installed dylib at ${finalPath} (${size} bytes)`)

				// Auto-enable emulator setting — dropping a dylib is an explicit
				// opt-in to dev features.
				if (!emulatorEnabled) {
					emulatorEnabled = true
					setSetting('emulator_enabled', '1')
					console.log('[settings] Emulator enabled by dylib install')
				}
				return { path: finalPath, size, buildId, emulatorEnabled }
			},
			emulatorDeleteFlash: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { deleteFlash, getEmulatorStatus, getActiveFlashName, stopEmulator } = await import('./emulator')
				const { deleteMnemonic } = await import('./emulator-keychain')
				const { deleteEmulatorWalletMeta, getAllEmulatorWalletMeta, deleteDeviceSnapshot } = await import('./db')
				const { deleteEmulatorWallet } = await import('./emulator-session')
				const { closeEmulatorWindow } = await import('./emulator-window')
				const { selectedEmulatorWallet, clearSelectedEmulatorWallet } = await import('./emulator-library')
				// Look up the deviceId BEFORE deleting metadata so we can purge
				// all keyed-by-deviceId data (balances, cached_pubkeys, reports,
				// device_snapshot) — the same set physical forgetDevice purges.
				// Without this, deleting an emulator wallet leaves stale balance
				// + xpub cache + report rows on disk keyed by an emulator
				// deviceId that no longer maps to anything.
				const meta = getAllEmulatorWalletMeta().find(m => m.name === params.name)
				await deleteEmulatorWallet({
					isRunning: (name) => getEmulatorStatus().state === 'running' && getActiveFlashName() === name,
					prepare: async () => {
						if (!meta?.deviceId) return
						await revokeKnownWalletMonitoring(meta.deviceId)
						forgottenMonitorEpochs.set(meta.deviceId, activitySessionEpoch)
					},
					stopRunning: () => { closeEmulatorWindow(); engine.disconnectEmulator(); stopEmulator() },
					erase: (name) => {
						deleteFlash(name)
						deleteMnemonic(name)
						deleteEmulatorWalletMeta(name)
						if (selectedEmulatorWallet() === name) clearSelectedEmulatorWallet()
						if (meta?.deviceId) deleteDeviceSnapshot(meta.deviceId)
					},
				}, params)
				if (meta?.deviceId && engine.getDeviceState().deviceId !== meta.deviceId) bootstrapActiveWalletWatches()
				return getEmulatorStatus()
			},
			emulatorListWallets: async () => {
				if (!emulatorEnabled) return []
				const { listFlashImages, hasMnemonic } = await import('./emulator-keychain')
				const { getActiveFlashName, getEmulatorStatus } = await import('./emulator')
				const { getAllEmulatorWalletMeta } = await import('./db')
				const { selectedEmulatorBuild, emulatorBuildFlashName, selectedEmulatorWallet } = await import('./emulator-library')
				const selectedBuild = selectedEmulatorBuild()
				let selectedWallet: string | null = null
				try { selectedWallet = selectedEmulatorWallet() } catch { /* an invalid saved selection marks nothing */ }
				const status = getEmulatorStatus()
				const activeFlash = status.state === 'running' ? getActiveFlashName() : null
				const metaByName = new Map(getAllEmulatorWalletMeta().map(m => [m.name, m]))
				// Saved wallets remain selectable independently of the firmware.
				const saved = listFlashImages().sort()
				const names = saved.length ? saved : [selectedBuild ? emulatorBuildFlashName(selectedBuild) : 'default']
				return names.map(name => {
					const meta = metaByName.get(name)
					return {
						name,
						hasMnemonic: hasMnemonic(name),
						isActive: name === activeFlash,
						isSelected: name === selectedWallet,
						label: meta?.label || undefined,
						firmwareVersion: meta?.firmwareVersion || undefined,
						channel: meta?.channel || undefined,
						deviceId: meta?.deviceId || undefined,
						totalUsd: meta?.totalUsd ?? 0,
						lastUsed: meta?.updatedAt || undefined,
						ethAddress: meta?.ethAddress || undefined,
					}
				})
			},
			emulatorImportWallet: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { selectEmulatorWallet } = await import('./emulator-library')
				// Wallet name validation lives in emulator-keychain.validateFlashName
				// (called by every path builder) — call here too so we surface the
				// error before doing any work.
				const { validateFlashName } = await import('./emulator-keychain')
				params = { ...params, name: validateFlashName(params.name) }

				const { stopEmulator, initEmulator, getEmulatorStatus, flushRingBuffers, getActiveFlashName } = await import('./emulator')
				const { saveMnemonic, deleteMnemonic } = await import('./emulator-keychain')
				const { deleteFlash } = await import('./emulator')

				// Remember previous state for rollback
				const prevStatus = getEmulatorStatus()
				const prevFlashName = prevStatus.state === 'running' ? getActiveFlashName() : null

				// Stop current emulator if running
				if (prevStatus.state === 'running') {
					const { closeEmulatorWindow } = await import('./emulator-window')
					closeEmulatorWindow()
					engine.disconnectEmulator()
					stopEmulator()
				}

				// Init with the new flash name + channel (creates flash file on disk)
				const status = initEmulator(params.name)
				if (status.state !== 'running') throw new Error(status.error || 'Emulator failed to start')

				try {
					// Open window + connect engine
					const { openEmulatorWindow } = await import('./emulator-window')
					openEmulatorWindow()
					await engine.connectEmulator()

					// Wipe if already initialized
					if (engine.getCachedFeaturesSnapshot()?.initialized) {
						await emuConfirmOp(() => engine.wallet!.wipe())
						flushRingBuffers()
						await engine.connectEmulator()
					}

					// Load the seed onto the emulator device
					if (!engine.getCachedFeaturesSnapshot()?.initialized) {
						await emuConfirmOp(() => (engine.wallet as any).loadDevice({
							mnemonic: params.mnemonic, pin: false, passphrase: false, skipChecksum: false,
						}))
					}

					// Set label if provided
					const label = params.label || params.name
					try {
						await emuConfirmOp(() => engine.applySettings({ label, skipRefresh: true }))
					} catch {}

					flushRingBuffers()
					await engine.connectEmulator()

					// Verify the firmware holds the mnemonic via DebugLink (3s race
					// — a stuck read is a verification failure, not silently OK).
					const verifyResult = await raceVerifyMnemonic(params.mnemonic)
					if (!verifyResult.ok) {
						throw new Error(`Seed verification failed — ${verifyResult.reason}`)
					}

					// Only persist mnemonic AFTER seed is verified on device
					saveMnemonic(params.name, params.mnemonic)
					selectEmulatorWallet(params.name)
					return getEmulatorStatus()
				} catch (err) {
					// Rollback: stop the failed emulator and clean up the orphaned
					// flash + mnemonic + emulator_wallet metadata + device cache.
					// connectEmulator persists metadata as part of its success path,
					// so a failed verify can leave a metadata row + cached balances
					// keyed to a wallet that no longer exists.
					console.error('[Emulator] Import failed, rolling back:', (err as Error).message)
					const failedDeviceId = engine.getCachedFeaturesSnapshot()?.deviceId
					const { closeEmulatorWindow } = await import('./emulator-window')
					const { deleteEmulatorWalletMeta, deleteDeviceSnapshot } = await import('./db')
					closeEmulatorWindow()
					engine.disconnectEmulator()
					stopEmulator()
					try { deleteFlash(params.name) } catch {}
					try { deleteMnemonic(params.name) } catch {}
					try { deleteEmulatorWalletMeta(params.name) } catch {}
					if (failedDeviceId) { try { deleteDeviceSnapshot(failedDeviceId) } catch {} }

					// Restore previous emulator if one was running
					if (prevFlashName) {
						const restored = initEmulator(prevFlashName)
						if (restored.state === 'running') {
							const { openEmulatorWindow } = await import('./emulator-window')
							openEmulatorWindow()
							await engine.connectEmulator()
						}
					}
					throw err
				}
			},
			emulatorSwitchWallet: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				const { startEmulatorWallet } = await import('./emulator-session')
				return startEmulatorWallet(await emulatorSessionDeps(), { name: params.name, buildId: params.buildId })
			},
			emulatorGetMnemonic: async () => {
				if (!emulatorEnabled) return null
				return await engine.getEmulatorMnemonic()
			},
            // Recovery words go directly to the emulator window, never back to the main UI.
            emulatorRevealSeed: async () => {
                const { revealEmulatorSeed } = await import('./emulator-seed-runtime')
                return revealEmulatorSeed(engine, () => emulatorEnabled)
            },

			// Grabs whatever is currently on the emulator's OLED and writes it to
			// disk as a PNG — visual proof for an automated test driver to attach
			// alongside a txid (e.g. the mainnet test suite). Defaults to
			// ~/.keepkey/emulator/screenshots/ so ad-hoc calls don't need a dir;
			// callers with a real run in progress should pass one under their own
			// results folder.
			emulatorCaptureFrame: async (params) => {
				if (!engine.isEmulator) throw new Error('Screen capture is emulator-only')
				const { captureCurrentFrame } = await import('./emulator-window')
				const dataUrl = await captureCurrentFrame()
				const match = /^data:image\/png;base64,(.+)$/.exec(dataUrl)
				if (!match) throw new Error('Unexpected capture format from emulator webview')

				const dir = params?.dir || path.join(os.homedir(), '.keepkey', 'emulator', 'screenshots')
				await fs.promises.mkdir(dir, { recursive: true })
				const safeLabel = (params?.label || 'frame').replace(/[^A-Za-z0-9._-]+/g, '-')
				const filePath = path.join(dir, `${Date.now()}-${safeLabel}.png`)
				await fs.promises.writeFile(filePath, Buffer.from(match[1], 'base64'))
				return { path: filePath }
			},
			emulatorCreateWallet: async (params) => {
				if (!emulatorEnabled) throw new Error('Emulator is disabled')
				if (!engine.wallet) throw new Error('No device connected')

				const bip39 = require('bip39')
				const wc = params?.wordCount || 12
				const strength = wc === 24 ? 256 : wc === 18 ? 192 : 128
				const mnemonic = bip39.generateMnemonic(strength)
				console.log(`[Emulator] Generated ${wc}-word mnemonic`)

				// Save mnemonic FIRST — connectEmulator's auto-reload uses it
				const { saveMnemonic, deleteMnemonic } = await import('./emulator-keychain')
				const { getActiveFlashName, deleteFlash, stopEmulator } = await import('./emulator')
				const flashName = getActiveFlashName()
				saveMnemonic(flashName, mnemonic)

				try {
					// Wipe first if already initialized — firmware rejects loadDevice otherwise
					if (engine.getCachedFeaturesSnapshot()?.initialized) {
						console.log('[Emulator] Already initialized — wiping before create')
						await emuConfirmOp(() => engine.wallet!.wipe())
						const { flushRingBuffers } = await import('./emulator')
						flushRingBuffers()
						await engine.connectEmulator()
					}

					// If auto-reload already initialized with the new seed, skip manual load
					if (!engine.getCachedFeaturesSnapshot()?.initialized) {
						await emuConfirmOp(() => (engine.wallet as any).loadDevice({
							mnemonic, pin: false, passphrase: false, skipChecksum: false,
						}))
						console.log('[Emulator] loadDevice complete')
					} else {
						console.log('[Emulator] Device initialized by auto-reload — skipping manual loadDevice')
					}

					// Auto-set label with EMU prefix
					try {
						await emuConfirmOp(() => engine.applySettings({ label: 'EMU KeepKey', skipRefresh: true }))
						console.log('[Emulator] Label set')
					} catch (e: any) {
						console.warn('[Emulator] Label set failed (non-critical):', e?.message)
					}

					// Drain stale data + reconnect for clean transport
					const { flushRingBuffers } = await import('./emulator')
					flushRingBuffers()
					await engine.connectEmulator()

					// Verify the firmware actually holds the mnemonic we generated.
					// MUST be fatal — a successful return tells the wizard to show
					// the user a seed they should write down. If the firmware doesn't
					// hold this seed, the user backs up a recovery phrase that won't
					// recover the wallet. raceVerifyMnemonic caps at 3s so a stuck
					// DebugLink read doesn't hang the RPC — timeout = failure.
					const verifyResult = await raceVerifyMnemonic(mnemonic)
					if (!verifyResult.ok) {
						throw new Error(`Seed verification failed — ${verifyResult.reason}`)
					}
					console.log('[Emulator] SEED VERIFY OK — firmware mnemonic matches generated seed')

					// Show seed words on emulator device window (NOT the main UI).
					// displaySeedWords throws if the window can't be brought up OR
					// if the user closes the window without acking — so we never
					// tell the wizard "seedDisplayed: true" when the user didn't
					// actually see (and ack) the words.
					const { displaySeedWords } = await import('./emulator-window')
					await displaySeedWords(mnemonic)

					return { seedDisplayed: true as const }
				} catch (err) {
					// Rollback: a saved mnemonic + initialized firmware would let
					// connectEmulator's auto-reload silently resurrect the wallet
					// next session — meaning the user could end up using a wallet
					// that the wizard told them failed to create and which they
					// were never given the chance to back up. Also drop the
					// emulator_wallet metadata + cached device data that
					// connectEmulator persisted en route to the failed verify.
					console.error('[Emulator] create-wallet failed, rolling back:', (err as Error).message)
					const failedDeviceId = engine.getCachedFeaturesSnapshot()?.deviceId
					try {
						const { closeEmulatorWindow } = await import('./emulator-window')
						closeEmulatorWindow()
					} catch {}
					try { engine.disconnectEmulator() } catch {}
					try { stopEmulator() } catch {}
					try { deleteMnemonic(flashName) } catch {}
					try { deleteFlash(flashName) } catch {}
					try {
						const { deleteEmulatorWalletMeta, deleteDeviceSnapshot } = await import('./db')
						deleteEmulatorWalletMeta(flashName)
						if (failedDeviceId) deleteDeviceSnapshot(failedDeviceId)
					} catch {}
					throw err
				}
			},

			// ── WalletConnect (native v2) ────────────────────────────
			wcPair: async (params) => {
				console.log('[wcPair] called with URI prefix:', params.uri?.slice(0, 24), 'len:', params.uri?.length)
				if (!walletConnectEnabled) throw new Error('WalletConnect is disabled')
				if (!engine.wallet) throw new Error('No device connected')
				// EVM derivation is now lazy and namespace-scoped — handled by
				// ensureEvmAddressInfo() inside onSessionProposal, only when the
				// dApp actually requests eip155.
				const wc = getOrCreateWcManager()
				await wc.pair(params.uri)
				console.log('[wcPair] pair() returned (session_proposal handled async via listener)')
			},
			wcGetSessions: async () => {
				if (!wcManager) return []
				return wcManager.getSessions()
			},
			wcDisconnectSession: async (params) => {
				if (!wcManager) return
				await wcManager.disconnectSession(params.topic)
			},
			wcApprovePair: async (params) => {
				if (!wcManager) return
				wcManager.approvePair(params.id)
			},
			wcRejectPair: async (params) => {
				if (!wcManager) return
				wcManager.rejectPair(params.id)
			},

			// ── Utility ──────────────────────────────────────────────
			getSupportReport: async ({deviceView, appPhase, ...options}) => {
				const [version, channel] = await Promise.all([Updater.localInfo.version(), Updater.localInfo.channel()])
				return buildSupportReport({
					app: {version,channel,platform:process.platform,release:os.release(),arch:os.arch(),offline:offlineMode,
						apiBridge:restApiEnabled,customServer:getPioneerApiBase() !== DEFAULT_API_BASE},
					state:engine.getDeviceState(),diagnostics:engine.getSupportDiagnostics(),usbCheck:supportUsbChecks.get(engine.supportConnectionEpoch),deviceView,appPhase,
				}, options)
			},
			saveSupportReport: async ({json}) => {
				const report = supportReportSchema.parse(json)
				const dir = path.join(os.homedir(), 'Downloads')
				await fs.promises.mkdir(dir, {recursive:true})
				const file = path.join(dir, 'keepkey-support-'+randomUUID()+'.txt')
				await fs.promises.writeFile(file, formatSupportReport(report), {flag:'wx',mode:0o600})
				if (process.platform === 'darwin') Bun.spawn(['open','-R',file])
				else if (process.platform === 'win32') Bun.spawn(['explorer','/select,'+file])
				else Bun.spawn(['xdg-open',dir])
			},
			openUrl: async (params) => {
				try {
					const parsed = new URL(params.url)
					if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error()
					if (process.platform === 'win32') {
						// `cmd /c start` re-parses its command line with cmd.exe's own quoting
						// rules (not Bun.spawn's Win32 argv-escaping), so URLs with `&` get split
						// into separate commands and quoted URLs get corrupted. rundll32 takes the
						// URL as a normal argv element — no shell re-parsing involved.
						Bun.spawn(['rundll32', 'url.dll,FileProtocolHandler', parsed.href])
					} else {
						const cmd = process.platform === 'linux' ? 'xdg-open' : 'open'
						Bun.spawn([cmd, parsed.href])
					}
				} catch {
					throw new Error('Invalid URL')
				}
			},
			getPendingDeepLink: async () => {
				// Return but don't consume — frontend will clear via consumePendingDeepLink
				// so the user can retry if processing fails
				return pendingDeepLinkUri
			},
			consumePendingDeepLink: async () => {
				pendingDeepLinkUri = null
			},

			// ── Linux: install udev rules for KeepKey ────────────────
			// Writes /etc/udev/rules.d/51-keepkey.rules via pkexec, then
			// reloads udev and re-triggers detection. Polkit-aware desktop
			// sessions show a graphical password prompt automatically.
			//
			// Uses TAG+="uaccess" (systemd-logind) instead of GROUP="plugdev"
			// so access is granted to the active seat user without requiring
			// the user be in a specific group — works out-of-the-box on every
			// modern systemd distro (Ubuntu 22.04+, Fedora, Arch, Debian 12+).
			installLinuxUdevRules: async () => {
				if (process.platform !== 'linux') {
					return { success: false, error: 'Only available on Linux' }
				}
				const RULE_PATH = '/etc/udev/rules.d/51-keepkey.rules'
				const RULE_BODY = `# KeepKey hardware wallet — installed by KeepKey Desktop
# Grants the active seat user raw USB + hidraw access to the device.
SUBSYSTEMS=="usb", ATTRS{idVendor}=="2b24", ATTRS{idProduct}=="0001", TAG+="uaccess"
SUBSYSTEMS=="usb", ATTRS{idVendor}=="2b24", ATTRS{idProduct}=="0002", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="2b24", TAG+="uaccess"
`
				// Heredoc with a quoted sentinel ('KKEOF') prevents the shell
				// from interpolating any character in the rule body.
				const script = `set -e
cat > ${RULE_PATH} <<'KKEOF'
${RULE_BODY}KKEOF
chmod 0644 ${RULE_PATH}
udevadm control --reload-rules
udevadm trigger --subsystem-match=usb --attr-match=idVendor=2b24 || udevadm trigger
`
				try {
					const proc = Bun.spawn(['pkexec', '/bin/sh', '-c', script], {
						stdout: 'pipe',
						stderr: 'pipe',
					})
					const exitCode = await proc.exited
					if (exitCode === 0) {
						console.log('[udev] Installed KeepKey udev rules — re-syncing device state')
						// Give udev a moment, then re-probe so the UI updates without manual retry.
						setTimeout(() => engine.syncState().catch(() => {}), 500)
						return { success: true }
					}
					// pkexec exit codes: 126 = auth dismissed, 127 = pkexec/command not found,
					// other = command failed. stderr usually carries the cause.
					const stderr = await new Response(proc.stderr as any).text()
					if (exitCode === 127) {
						return { success: false, error: 'pkexec is not installed. Install policykit-1 (Debian/Ubuntu) or polkit (Fedora/Arch), or copy the rule manually — see the link below.' }
					}
					if (exitCode === 126) {
						return { success: false, error: 'Authentication was cancelled.' }
					}
					return { success: false, error: stderr.trim() || `pkexec exited ${exitCode}` }
				} catch (err: any) {
					return { success: false, error: err?.message || String(err) }
				}
			},

			// ── Windows USB troubleshooter (read-only diagnostic) ────
			// Returns a labelled report (likely cause + guidance + copy-ready
			// text) for the device-not-detected wizard. Never throws.
			runUsbDiagnostic: async () => {
				const version = await Updater.localInfo.version().catch(() => 'unknown')
				return supportUsbChecks.run(() => runUsbDiagnosticProbe(version, engine.lastUsbDiscovery), () => engine.supportConnectionEpoch)
			},

			// ── App Updates ──────────────────────────────────────────
			checkForUpdate: async () => {
				requireOnline('update check')
				const localVer = await Updater.localInfo.version()

				// Always use GitHub API to check for updates.
				// Electrobun's native check is unreliable:
				// - Windows: no update.json published → 404
				// - macOS: update.json version is stale (generated before release)
				try {
					const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=10`, {
						signal: AbortSignal.timeout(15000),
						headers: { 'Accept': 'application/vnd.github.v3+json' },
					})
					if (!resp.ok) throw new Error(`GitHub API ${resp.status}`)

					const releases = await resp.json() as Array<{ tag_name: string; prerelease: boolean; draft: boolean }>
					const candidate = selectDesktopUpdateRelease(releases, preReleaseUpdates)

					if (candidate) {
						const remoteVer = candidate.tag_name.replace(/^v/, '')
						if (localVer && versionCompare(remoteVer, localVer) > 0) {
							console.log(`[Updater] Update available: ${remoteVer} > ${localVer}`)
							pendingUpdateVersion = remoteVer
							return {
								updateAvailable: true,
								updateReady: false,
								version: remoteVer,
								hash: '',
								preRelease: candidate.prerelease,
							}
						}
						console.log(`[Updater] Up to date: ${remoteVer} <= ${localVer}`)
					}

					return {
						updateAvailable: false,
						updateReady: false,
						version: '',
						hash: '',
					}
				} catch (e: any) {
					console.warn('[Updater] GitHub API check failed:', e.message)
					return {
						updateAvailable: false,
						updateReady: false,
						version: '',
						hash: '',
						error: `Update check failed: ${e.message}`,
					}
				}
			},
			downloadUpdate: async () => {
				requireOnline('app update download')
				if (!selfUpdates()) {
					openUpdatePage()
					return
				}
				await Updater.downloadUpdate()
			},
			applyUpdate: async () => {
				if (!selfUpdates()) {
					openUpdatePage()
					return
				}
				await Updater.applyUpdate()
			},
			getUpdateInfo: async () => {
				return Updater.updateInfo() || null
			},
			getAppVersion: async () => ({
				version: await Updater.localInfo.version(),
				channel: await Updater.localInfo.channel(),
			}),
			// Real reachability probe — navigator.onLine is unreliable in the
			// WebView (it stays true after wifi drops). Any HTTP response = online;
			// a thrown fetch (DNS/socket/timeout) = offline. Skipped by the client
			// when offline mode is on, so this never fires in airplane mode.
            pingPioneer: async () => {
                if (offlineMode) return { online: false }
                const result = await probeNetworkReachability(getPioneerApiBase())
                networkProbes.push(result); if(networkProbes.length>40)networkProbes.shift()
                if(!result.online)console.warn('[connectivity]',JSON.stringify(result))
                return result
            },

			// ── REST API UI-active gate ───────────────────────────────
			// The WebView calls uiSetActive(true) on mount and uiSetActive(false)
			// before unload, plus a periodic heartbeat. Without a fresh heartbeat,
			// rest-api.ts refuses to serve pubkeys/addresses to 3rd-party clients.
			uiSetActive: async ({ active, viewDeviceId }) => {
				setUiActive(Boolean(active), viewDeviceId ?? null)
			},
			uiHeartbeat: async (params) => {
				uiHeartbeat((params as any)?.viewDeviceId ?? null)
			},
			// ── Window controls (for custom titlebar) ─────────────────
			windowClose: async () => { _mainWindow?.close() },
			windowMinimize: async () => { _mainWindow?.minimize() },
			windowMaximize: async () => { _mainWindow?.maximize() },
			windowGetFrame: async () => { if (!_mainWindow) throw new Error('Window not ready'); return _mainWindow.getFrame() },
			windowSetPosition: async ({ x, y }) => { _mainWindow?.setPosition(x, y) },
			windowSetFrame: async ({ x, y, width, height }) => { _mainWindow?.setFrame(x, y, width, height) },
			}, {
				scope: () => ({ wallet: engine.wallet, epoch: activitySessionEpoch, seed: engine.currentSeedEthAddress }),
				locked: () => engine.isLocked,
				lockedRead: lockedSavedRefresh,
				run: (action, options) => engine.withDeviceOperation(action, { ...options, rejectIfBusy: true, ...(options.unlock ? { origin: 'desktop' as const } : {}) }),
				preflight: (method, params) => {
					if (!requiresNu7DeviceRpc(method, params)) return
					const qualified = qualifiedNu7Wallet(engine.wallet)
					preflightNu7DeviceRpc(method, params, engine.getDeviceState().firmwareVersion,
						qualified && getZcashNu7Support().available, qualified)
				},
			}))),
			messages: {},
	},
})

// Replace the early `sendFatal` stub now that rpc is live. From here on, an
// uncaught exception or unhandled rejection pushes a typed message to the UI.
sendFatal = (source, err) => {
	const e: any = err
	const message = e?.message ?? String(err)
	const stack = typeof e?.stack === 'string' ? e.stack : undefined
	try { rpc.send['fatal']({ source, message, stack }) } catch { /* webview not ready */ }
}

// Tracker init moved into deferredInit() so it runs after DB ready + settings loaded.

// Hoisted above the state-change listener: engine.start() (later in the file)
// can synchronously emit 'ready', and the listener's deep-link replay path
// would TDZ on this binding if it were declared near the URL handler.
let pendingDeepLinkUri: string | null = null

function onPioneerSocketEvent(event: string, data: unknown): void {
	if (event !== 'transaction:incoming' || offlineMode) return
	let hint: any = data
	if (typeof hint === 'string') { try { hint = JSON.parse(hint) } catch { return } }
	const chain = findChainByNetwork(hint?.networkId, hint?.caip, getAllChains())
		|| getAllChains().find(chain => chain.id === hint?.chain)
	if (!chain) return
	const confirmation = hint?.type === 'confirmation_update' || hint?.type === 'confirmed'
	activeWalletWatches.event({ type: confirmation ? 'tx:confirmed' : 'tx:incoming', data: { ...hint, address: hint?.address || hint?.pubkey, networkId: chain.networkId, txid: hint?.txid || hint?.tx?.txid } } as any)
}

function startPioneerSocketIfAllowed(): void {
	if (pioneerServerSwitching || offlineMode || pioneerSocket || engine.getDeviceState().state !== 'ready') return
	pioneerSocket = new PioneerSocket({
		queryKey: getPioneerQueryKey(),
		onEvent: onPioneerSocketEvent,
		onConnect: () => {
			console.log('[PioneerSocket] connected to Pioneer')
			activeWalletWatches.event({ type: 'sync:required', data: { refreshHint: true, reason: 'upstream_reconnected' } })
		},
		onDisconnect: () => console.log('[PioneerSocket] disconnected from Pioneer'),
	})
	pioneerSocket.start()
}

// Push engine events to WebView
engine.on('state-change', (state) => {
	if (state.state !== 'ready' || moneroSession !== engine.wallet || moneroHiddenWallet(engine)) {
		invalidateMoneroWallet()
		moneroSession = state.state === 'ready' && !moneroHiddenWallet(engine) ? engine.wallet : null
	}
	try { rpc.send['device-state'](state) } catch { /* webview not ready yet */ }
	// The Studio provider key belongs to the device it was derived with.
	providerKeySession.onDeviceState(state)
	if (state.state !== 'ready') passwordScope = undefined
	if (state.state === 'disconnected' || state.state === 'bootloader' || state.state === 'error') passwordBank.lock()
	const bitcoinOnly = isBitcoinOnlyVariant(state.firmwareVariant)
	// Scope the self-host node to the connected device: only a btc-only device may
	// use the (global) persisted node. A multichain device — which can't even see
	// the node control to disable it — keeps its BTC on Pioneer. Absent variant
	// (connecting/disconnected) → suppressed.
	setBtcNodeDeviceEligible(bitcoinOnly)
	// Hiding WalletConnect is not enough: a persisted session remains capable of
	// delivering signing requests. Drop every live session on the transition to
	// Bitcoin-only and discard queued deep links. Device callbacks independently
	// re-check the variant so the asynchronous teardown has no signing window.
	if (bitcoinOnly) {
		pendingDeepLinkUri = null
		if (wcManager) {
			const staleManager = wcManager
			wcManager = null
			staleManager.destroy().catch(e => console.warn('[WC] bitcoin-only shutdown failed:', e?.message || e))
		}
	}
	// Device-to-device swap: a *different* device just reached 'ready'. Reset the
	// in-memory account managers so device B re-derives its own xpubs/addresses
	// instead of reusing device A's (the existing `if (!isInitialized)` guards
	// re-init on the next account/balance fetch, which emits 'change' and pushes
	// fresh data). Runs here — before any frontend-initiated getBtcAccounts /
	// getCachedBalances round-trip — and edge-triggered on a changed truthy
	// deviceId, so the 2-4 benign 'ready' re-emits per device (post-PIN /
	// passphrase / probe / seed-check, all same deviceId) are no-ops, and the
	// first device (lastReadyDeviceId === null) never resets, avoiding the
	// cold-start race that sank the prior attempt. We do NOT clear DB caches here
	// (they are deviceId-scoped and self-correct); that stays exclusive to the
	// seed-changed handler. See src/shared/device-switch.ts.
	const deviceChanged = shouldResetManagersOnReady(state, lastReadyDeviceId)
	const variantChanged = state.state === 'ready' && !!state.firmwareVariant
		&& !!lastReadyFirmwareVariant && state.firmwareVariant !== lastReadyFirmwareVariant
	if (deviceChanged || variantChanged) {
		console.warn(`[Vault] Device/firmware identity changed (${lastReadyDeviceId}/${lastReadyFirmwareVariant} → ${state.deviceId}/${state.firmwareVariant}): resetting in-memory account managers`)
		resetSeedManagers()
		// Device-to-device swap is exactly the case `seed-changed` does NOT catch.
		// Force Zcash to re-prove the cached FVK against the NEW device before any
		// shielded balance is shown or spend is built (anti-bleed).
		zcashDeviceVerified = false
		zcashVerifiedThisSession = false
		// Proactively push the now-empty sets so the frontend drops device-A's
		// addresses immediately, rather than showing them until the next re-init.
		try { rpc.send['btc-accounts-update'](btcAccounts.toAccountSet()) } catch { /* webview not ready yet */ }
		try { rpc.send['evm-addresses-update'](evmAddresses.toAddressSet()) } catch { /* webview not ready yet */ }
		// Same for the portfolio: without this the dashboard keeps rendering
		// device-A's balances until the next poll. The frontend handler clears
		// them and immediately refreshes for device B.
		alphaReview.clear()
		try { rpc.send['wallet-data-purged']({ reason: 'device-swap' }) } catch { /* webview not ready yet */ }
	}
	lastReadyDeviceId = nextReadyDeviceId(state, lastReadyDeviceId)
	if (state.state === 'ready' && state.firmwareVariant) lastReadyFirmwareVariant = state.firmwareVariant
	// Seed-staleness guard (event-driven leg): once the engine has classified the
	// session and derived the seed identity (checkSeedIdentity / hidden-wallet
	// scope derive / reconnect probe — all re-emit state-change after setting it),
	// verify the in-memory managers belong to that seed and purge if not. Catches
	// same-device seed changes the deviceId-based reset above can't see, BEFORE
	// the frontend round-trips for accounts/balances. getBalances has its own
	// device-verified leg for fetches that race this. No-op when the identity
	// isn't known yet (currentSeedEthAddress null → never purge on uncertainty).
	if (state.state === 'ready') {
		reconcileSeedManagers(engine.currentSeedEthAddress, 'device-ready')
	}
	notifyVaultWalletMembership()
	// Replay any WC deep link that was queued while no device was connected.
	// Without this, a deep link delivered before the device was ready would
	// sit in pendingDeepLinkUri until the next mount of WalletConnectPanel.
	if (state.state === 'ready' && pendingDeepLinkUri && walletConnectEnabled && !bitcoinOnly) {
		const uri = pendingDeepLinkUri
		pendingDeepLinkUri = null
		try { rpc.send['wc-deep-link-pair']({ uri }) }
		catch { pendingDeepLinkUri = uri /* webview not ready — keep queued */ }
	}
	// Auto-disable advanced features if firmware doesn't support them
	if (state.state === 'ready') {
		const fw = state.firmwareVersion
		// Zcash + Hive are capabilities, not user toggles. Zcash requires firmware
		// >= 7.17.0; Hive requires >= 7.15.0. Zcash also needs its native sidecar
		// in this app build. The setting row mirrors the derived value so
		// the getSetting() gates in rest-api.ts read the same answer.
		const has715 = !bitcoinOnly && !!fw && versionCompare(fw, '7.15.0') >= 0
		const hasZcashFirmware = !bitcoinOnly && !!fw && versionCompare(fw, ZCASH_NU7_MIN_FIRMWARE) >= 0
		const zcashSidecarBinary = findZcashCliBinary()
		const hasZcashPrivacy = hasZcashFirmware && supportsZcashPrivacyBuild(fw, zcashSidecarBinary)
		const flagsChanged = zcashPrivacyEnabled !== hasZcashPrivacy || hiveEnabled !== has715
		if (zcashPrivacyEnabled !== hasZcashPrivacy) {
			zcashPrivacyEnabled = hasZcashPrivacy
			setSetting('zcash_privacy_enabled', hasZcashPrivacy ? '1' : '0')
			const reason = hasZcashFirmware && !hasZcashPrivacy
				? 'compatible zcash-cli sidecar missing from this build'
				: `firmware ${fw || 'unknown'}`
			console.log(`[settings] Zcash privacy auto-${hasZcashPrivacy ? 'enabled' : 'disabled'} — ${reason}`)
			if (!hasZcashPrivacy) stopSidecar()
			else if (!isSidecarReady()) {
				console.log('[zcash] Starting sidecar on firmware capability detect...')
				startSidecar().catch((e: any) => console.error('[zcash] Sidecar failed to start:', e.message))
			}
		}
		if (hiveEnabled !== has715) {
			hiveEnabled = has715
			setSetting('hive_enabled', has715 ? '1' : '0')
			console.log(`[settings] Hive auto-${has715 ? 'enabled' : 'disabled'} — firmware ${fw || 'unknown'}`)
		}
		if (flagsChanged) notifySettingsChanged()
	}
	if (state.state === 'ready') { startPioneerSocketIfAllowed(); bootstrapActiveWalletWatches() }
	const btcBackendForHistory = getBtcBackend()
	const localHistoryChains = getAllChains().filter(chain => chain.id === 'bitcoin' && networkOn(chain.id)
		&& btcBackendForHistory.kind !== 'pioneer' && btcBackendForHistory.capabilities.history)
	if (state.state === 'ready' && !engine.isPassphraseWallet && !offlineMode && localHistoryChains.length) {
		// Pioneer chains catch up through the bounded wallet-watch coordinator.
		// A self-host Bitcoin backend keeps its independent history scan.
		activityScanRunning = true
		setTimeout(() => {
			if (offlineMode) { activityScanRunning = false; return }
			const scope = getWalletDbScope()
			if (!scope || !engine.wallet) { activityScanRunning = false; return }
			console.log('[activity] Auto-scanning history on device ready...')
			const wallet = engine.wallet
			// Load the saved accounts first (same seed check as getBtcAccounts), so History
			// covers the same accounts as the balance. On failure the scan keeps account 0.
			ensureManagersForSeed('activity-auto-scan').then(async ({ truth }) => {
				if (!btcAccounts.isInitialized) await btcAccounts.initialize(wallet as any)
				stampManagers(truth)
			}).catch(e => console.warn('[activity] Bitcoin accounts unavailable for the auto-scan:', e?.message || e))
				.then(() => { btcFlowContinuations.cancel(scope.walletId) })
				.then(() => rebuildActivityHistory({
				wallet,
				scope,
				chains: localHistoryChains,
				firmwareVersion: engine.getDeviceState().firmwareVersion,
				options: { accountIndices: btcAccountIndices() },
				addedAccounts: chain => addedAccounts(chain, accountOwner()),
				btcWalletXpubs,
				// A PIN/passphrase prompt mid-scan must not let another wallet's
				// history land on disk under this walletId.
				isCurrent: () => !engine.isPassphraseWallet && engine.getDeviceState().state === 'ready' && getWalletDbScope()?.walletId === scope.walletId,
				})).then(result => {
				console.log(`[activity] Auto-scan complete: ${result.totals.inserted} new txs across ${result.totals.chains} chains`)
				try { rpc.send['activity-scan-complete']({ inserted: result.totals.inserted, chains: result.totals.chains }) } catch { /* webview not ready */ }
			}).catch(e => {
				console.warn('[activity] Auto-scan failed:', e?.message || e)
				try { rpc.send['activity-scan-complete']({ inserted: 0, chains: 0 }) } catch { /* webview not ready */ }
			}).finally(() => {
				activityScanRunning = false
				notifyActivityChanged()
				rearmPendingWatches(scope.walletId)
			})
		}, 3000)
	}
	if (state.state === 'disconnected') {
		// Keep btcAccounts + evmAddresses in memory across disconnect so the
		// watch-only / cache-only UI (sidebar account drop-down, per-account
		// balances) keeps rendering the last-known per-account data after the
		// device is unplugged. They get re-derived on reconnect via
		// initialize(wallet); a real seed change resets them via the
		// seed-changed handler below.
		console.log('[Vault] Device disconnected: keeping in-memory account managers for watch-only')
		pioneerSocket?.stop()
		pioneerSocket = null
		clearPioneerEventDebounce() // pending timers would getBalance a gone device
		stopEventStream()
	}
	// needs_init = wiped: the seed that queued/owned anything here is gone.
	if (state.state === 'disconnected' || state.state === 'needs_passphrase' || state.state === 'needs_init') {
		safeMultisig.clear()
		vaultImporter.clear()
		sessionVaults = undefined
		pendingScopedApiLogs.splice(0)
		// Watched txs + cached history addresses belong to the session that is ending.
		txWatch.clear()
		postTxBalances.clear()
		stopActiveWalletWatches()
		pioneerSocket?.stop(); pioneerSocket = null
		clearHistoryQueryCache()
		alphaReview.clear()
		activitySessionEpoch++
		// PRIVACY: hidden-session activity must not outlive its session — drop the
		// RAM store the moment the session ends (unplug) or a new one starts
		// (device requests a passphrase). No-op for standard sessions (store empty).
		clearSessionActivity()
		clearHiddenAccounts()
	}
	// When entering passphrase mode, the seed is about to change — clear all
	// cached addresses so they get re-derived from the new passphrase seed.
	if (state.state === 'needs_passphrase') {
		// Reset in-memory managers so they re-derive after passphrase entry.
		resetSeedManagers()
		// NOTE: We do NOT clear DB caches (clearCachedPubkeys, clearBalances) here.
		// needs_passphrase fires when the device *requests* a passphrase — before the
		// user enters it. We don't know yet if this is the standard wallet (empty
		// passphrase) or a hidden wallet. Clearing DB prematurely destroys the standard
		// wallet's cache for every passphrase-protected unlock. Instead, the write-time
		// guards (isPassphraseWallet checks) prevent hidden wallet data from ever
		// reaching the DB during the session.
		console.log('[Vault] Passphrase mode: reset in-memory address managers — will re-derive after passphrase entry')
		// An open Audit run belongs to the pre-passphrase seed — mark it stale AND
		// push an audit-specific signal so the wizard stops and prompts a re-run
		// instead of mixing seeds. markAuditsStale alone is invisible to a COMPLETED
		// audit (status stays 'complete' and the dialog has stopped polling). We use
		// the dedicated 'audit-stale' push, NOT wallet-data-purged: needs_passphrase
		// fires on every passphrase-protected unlock (incl. the standard
		// empty-passphrase wallet) and must not churn the dashboard cache.
		markAuditsStale('needs_passphrase')
		try { rpc.send['audit-stale']({ reason: 'needs_passphrase' }) } catch { /* webview not ready */ }
	}
})
engine.on('wallet-scope-ready', ({ deviceId, seedAddress }) => {
	console.log(`[Vault] Wallet scope ready on ${deviceId}: ${seedAddress?.slice(0, 10)}...`)
	flushPendingScopedApiLogs()
	flushPendingSettlementRefreshes()
	bootstrapActiveWalletWatches()
})
// Seed changed — different mnemonic loaded on the same hardware.
// Reset in-memory address managers so they re-derive from the new seed.
// Don't wipe DB — let the fresh Pioneer fetch naturally overwrite stale entries.
engine.on('seed-changed', ({ deviceId, oldAddress, newAddress }) => {
	safeMultisig.clear()
	vaultImporter.clear()
	sessionVaults = undefined
	invalidateMoneroWallet()
	console.warn(`[Vault] SEED CHANGED on ${deviceId}: ${oldAddress?.slice(0, 10)} → ${newAddress?.slice(0, 10)}`)
	resetSeedManagers()
	clearSessionActivity()
	clearHiddenAccounts()
	txWatch.clear()
	postTxBalances.clear()
	stopActiveWalletWatches()
	clearHistoryQueryCache()
	// Rows queued while scope was null can only be for the seed now on the device
	// (disconnect/needs_passphrase already emptied the queue) — carry them over.
	for (const e of pendingScopedApiLogs) e.sessionEpoch = activitySessionEpoch + 1
	alphaReview.clear()
	activitySessionEpoch++
	// Zcash sidecar holds a per-seed FVK + scanned notes both in memory and in
	// ~/.keepkey/zcash_wallet.db. After a seed change those are wrong for the
	// new wallet — but `hasFvkLoaded()` would still return true (cache is
	// populated for the old seed), so `ensureFvkLoaded()` would short-circuit
	// and the next send would build a tx against the wrong FVK. Stop the
	// sidecar (clears in-memory cache + verification flag), wipe the on-disk
	// DB so the next start boots without auto-loading the stale FVK, and let
	// the next access re-init from the device.
	stopSidecar()
	wipeSidecarWalletDb()
	zcashVerifiedThisSession = false
	zcashDeviceVerified = false
	zcashBackgroundVerifyInFlight = false
	// Clear stale DB caches — old seed's pubkeys and balances are wrong for the new seed
	if (deviceId) {
		clearCachedPubkeys(deviceId)
		clearBalances(deviceId)
		console.log('[Vault] Seed changed: cleared cached pubkeys + balances for', deviceId)
	}
	// The old seed's balances are now wrong: clear the dashboard's displayed
	// balances and invalidate any open Audit run (mirrors the reconciliation purge
	// path so the wizard can't mix an old report with new-seed scans).
	try { rpc.send['wallet-data-purged']({ reason: 'seed-changed' }) } catch { /* webview not ready */ }
	markAuditsStale('seed-changed')
	// Push fresh state to frontend so it re-renders
	try { rpc.send['device-state'](engine.getDeviceState()) } catch {}
})

engine.on('firmware-progress', (progress) => {
	try { rpc.send['firmware-progress'](progress) } catch { /* webview not ready yet */ }
})
function sendWalletEvent<K extends keyof VaultRPCSchema['webview']['messages']>(name: K, payload: VaultRPCSchema['webview']['messages'][K]) {
	const send = rpc.send[name] as (value: VaultRPCSchema['webview']['messages'][K]) => void
	try { send(payload) } catch { /* webview not ready yet */ }
}
onScanProgress(progress => sendWalletEvent('scan-progress', progress), result => {
	if ('error' in result) sendWalletEvent('zcash-scan-failed', result)
	else {
		// Keep the current wallet's snapshot even when Receive was closed
		// before the scan finished or the transparent provider is offline.
		if (zcashDeviceVerified) void refreshShieldedBalance().catch(() =>
			console.warn('[zcash] Balance after scan unavailable'))
		sendWalletEvent('zcash-rescan-complete', result)
	}
})
let emulatorPinPromptShown = false
engine.on('pin-request', (req) => {
	try { rpc.send['pin-request'](req) } catch { /* webview not ready yet */ }
	if (engine.isEmulator) {
		emulatorPinPromptShown = true
		import('./emulator-window').then(({ displayPinPrompt }) => displayPinPrompt(req.type))
			.catch((err) => console.warn('[emulator] PIN instructions unavailable:', err?.message))
	}
})
engine.on('state-change', (state) => {
	if (!emulatorPinPromptShown || state.pinPromptOpen) return
	emulatorPinPromptShown = false
	import('./emulator-window').then(({ clearPinPrompt }) => clearPinPrompt()).catch(() => { /* window closed */ })
})
engine.on('pin-error', (err) => {
	try { rpc.send['pin-error'](err) } catch { /* webview not ready yet */ }
})
engine.on('character-request', (req) => {
	try { rpc.send['character-request'](req) } catch { /* webview not ready yet */ }
})
engine.on('passphrase-request', () => {
	try { rpc.send['passphrase-request']({}) } catch { /* webview not ready yet */ }
})
engine.on('button-request', () => {
	try { rpc.send['device-button-request']({}) } catch { /* webview not ready yet */ }
})
engine.on('zcash-device-progress', (p) => {
	// ponytail: cast because every rpc.send message types as never here (the
	// typecheck baseline counts them); fix the RPC typing, then drop the cast.
	try { (rpc.send as any)['zcash-device-progress'](p) } catch { /* webview not ready yet */ }
})
engine.on('recovery-error', (err) => {
	try { rpc.send['recovery-error'](err) } catch { /* webview not ready yet */ }
})
engine.on('reset-error', (err) => {
	try { rpc.send['reset-error'](err) } catch { /* webview not ready yet */ }
})

// BtcAccountManager change events → push to WebView
btcAccounts.on('change', (set) => {
	notifyVaultWalletMembership()
	try { rpc.send['btc-accounts-update'](set) } catch { /* webview not ready yet */ }
	// PRIVACY: hidden-wallet sessions persist nothing (engine-controller snapshot rule).
	const deviceId = engine.getDeviceState().deviceId
	if (btcAccounts.masterFingerprint && deviceId && !engine.isPassphraseWallet && !engine.isEmulator) {
		setDeviceMasterFingerprint(deviceId, btcAccounts.masterFingerprint)
	}
	// An imported watch-only key that this KeepKey (never the emulator) returns at the same path is verified.
	// Never throws: this listener runs inside the account fetch.
	if (!engine.isEmulator) for (const snap of getAllDeviceSnapshots()) {
		if (!snap.imported || snap.verified) continue
		try {
			const { account } = watchOnlyReceiveAccount(snap.deviceId)
			const meta = btcAccounts.getAllXpubMeta().find(x => x.scriptType === account.scriptType && formatPath(x.path) === formatPath(account.path))
			if (meta && toStandardXpub(meta.xpub).xpub === account.xpub) {
				setImportedWalletVerified(snap.deviceId, engine.isPassphraseWallet ? null : btcAccounts.masterFingerprint)
			}
		} catch (e: any) {
			console.warn(`[watch-only] verification skipped for ${snap.deviceId}:`, e?.message || e)
		}
	}
})

// EvmAddressManager change events → push to WebView
evmAddresses.on('change', (set: EvmAddressSet) => {
	notifyVaultWalletMembership()
	try { rpc.send['evm-addresses-update'](set) } catch { /* webview not ready yet */ }
})

// Updater status changes → push to WebView (debounced to prevent spam)
let lastUpdateStatus = ''
let lastUpdateStatusTime = 0
Updater.onStatusChange(async (entry: any) => {
	try {
		const status = entry.status || ''
		const now = Date.now()
		// Debounce: skip duplicate error statuses within 5 seconds
		if ((status === 'error' || status === 'download-error') && status === lastUpdateStatus && now - lastUpdateStatusTime < 5000) return
		// Suppress "update-available" when running a pre-release newer than latest stable
		if (status === 'update-available' || status === 'update-available-full' || status === 'update-available-delta') {
			const info = Updater.updateInfo()
			const localVer = await Updater.localInfo.version()
			if (info?.version && localVer && versionCompare(info.version, localVer) < 0) {
				console.log(`[Updater] Suppressing status ${status}: remote ${info.version} < local ${localVer}`)
				return
			}
		}
		lastUpdateStatus = status
		lastUpdateStatusTime = now
		rpc.send['update-status']({
			status,
			message: entry.message,
			timestamp: entry.timestamp,
			progress: entry.details?.progress,
			bytesDownloaded: entry.details?.bytesDownloaded,
			totalBytes: entry.details?.totalBytes,
			errorMessage: entry.details?.errorMessage,
		})
	} catch { /* webview not ready */ }
})

// ── Window Setup ──────────────────────────────────────────────────────
const pinSmoke = process.env.KEEPKEY_PACKAGED_PIN_SMOKE ? await import('./packaged-pin-smoke') : null
const pinSmokeDirectory = pinSmoke?.packagedPinSmokeDirectory()
async function getMainViewUrl(): Promise<string> {
	if (pinSmokeDirectory) return "views://mainview/index.html"
	try {
		const channel = await Updater.localInfo.channel()
		if (channel === "dev") {
			try {
				await fetch(DEV_SERVER_URL, { method: "HEAD" })
				console.log(`HMR enabled: Using Vite dev server at ${DEV_SERVER_URL}`)
				return DEV_SERVER_URL
			} catch {
				console.log("Vite dev server not running. Run 'bun run dev:hmr' for HMR support.")
			}
		}
	} catch (e) {
		console.warn('[Vault] Failed to detect channel, falling back to production view:', e)
	}
	return "views://mainview/index.html"
}

const url = await getMainViewUrl()

// ── Application Menu (required for Cmd+C/V clipboard in WKWebView on macOS) ──
// On Windows, Electrobun renders a menu bar but macOS roles are no-ops — hide it.
function updateApplicationMenu() {
if (process.platform !== 'darwin') return
const text = (source: string) => backendText(getSetting('app_language'), source)
ApplicationMenu.setApplicationMenu([
	{
		label: "KeepKey Vault",
		submenu: [
			// Role names are Electrobun's (nativeWrapper.mm getMenuRoleToSelectorMap): an
			// unknown role sets no selector, so the item does nothing.
			{ role: "hide" },
			{ role: "hideOthers" },
			{ role: "showAll" },
			{ type: "separator" },
			// Not role "terminate": Electrobun has no such role, so Cmd+Q did nothing (KEEPKEY-282).
			quitMenuItem(text("Quit")),
		],
	},
	{
		label: text("Edit"),
		submenu: [
			{ role: "undo", accelerator: "Cmd+Z" },
			{ role: "redo", accelerator: "Cmd+Shift+Z" },
			{ type: "separator" },
			{ role: "cut", accelerator: "Cmd+X" },
			{ role: "copy", accelerator: "Cmd+C" },
			{ role: "paste", accelerator: "Cmd+V" },
			{ role: "pasteAndMatchStyle", accelerator: "Cmd+Shift+V" },
			{ role: "selectAll", accelerator: "Cmd+A" },
		],
	},
	{
		label: text("Window"),
		submenu: [
			{ role: "minimize", accelerator: "Cmd+M" },
			// Not role "close": closing the main window quits the app. Cmd+W hides it; the Dock icon brings it back.
			closeWindowMenuItem(text("Close")),
		],
	},
])
}
updateApplicationMenu()

// One Desktop per identifier and channel, settled before any window exists. A
// second copy used to open its window and then block in the port-in-use alert:
// a UI with no backend. Dev, stable and other channels still run side by side.
let _mainWindow: BrowserWindow | null = null
const appInfo = await Updater.getLocalInfo()
const instanceClaim = await startupInstanceGate({
	path: instanceSocketPath(os.homedir(), appInfo.identifier, appInfo.channel),
	version: pkg.version,
	onFocusRequest: () => {
		const window = _mainWindow
		if (!window) return
		if (window.isMinimized()) window.unminimize()
		window.activate()
	},
	showDialog: (dialog) => Utils.showMessageBox({ type: 'warning', title: 'KeepKey Desktop', ...dialog, buttons: ['OK'] }),
	notify: (text) => Utils.showNotification({ title: 'KeepKey Desktop', body: text }),
	exit: (code) => process.exit(code),
})

perf('creating BrowserWindow')
// Fit the screen it opens on (1366×768 laptops, 125–150% scaling), centred.
// macOS sizes the content area; its ~28px title bar sits on top of that.
const initialWindowFrame = fitWindowFrame((() => {
	try {
		const area = Screen.getPrimaryDisplay().workArea
		return process.platform === "darwin" && area?.height ? { ...area, height: area.height - 28 } : area
	} catch { return null }
})())
const mainWindow = new BrowserWindow({
	title: `KeepKey Desktop v${pkg.version}`,
	url,
	rpc,
	// titleBarStyle left as default — "hidden" breaks WKWebView keyboard input
	frame: initialWindowFrame,
})
_mainWindow = mainWindow
uiWatchdog.start()

// Set window icon on Windows via Win32 API (SendMessage WM_SETICON).
// Electrobun's setWindowIcon is a no-op on Windows (stub in nativeWrapper.cpp).
// mainWindow.ptr is the HWND, so we call user32.dll directly.
if (process.platform === 'win32') {
	try {
		const { dlopen, FFIType } = require("bun:ffi")
		const path = require("path")
		const appRoot = path.resolve(import.meta.dir, "..", "..", "..")
		const { existsSync } = require("fs")
		// Prefer app-real.ico (proper ICO from production build) over app.ico (may be renamed PNG)
		const realIco = path.join(appRoot, "Resources", "app-real.ico")
		const fallbackIco = path.join(appRoot, "Resources", "app.ico")
		const iconPath = existsSync(realIco) ? realIco : fallbackIco

		// LoadImageW from user32.dll to load .ico file
		const user32 = dlopen("user32.dll", {
			LoadImageW: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32],
				returns: FFIType.ptr,
			},
			SendMessageW: {
				args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
				returns: FFIType.ptr,
			},
			GetSystemMetrics: {
				args: [FFIType.i32],
				returns: FFIType.i32,
			},
		})

		const IMAGE_ICON = 1
		const LR_LOADFROMFILE = 0x00000010
		const WM_SETICON = 0x0080
		const ICON_BIG = 1
		const ICON_SMALL = 0
		const SM_CXICON = 11
		const SM_CYICON = 12
		const SM_CXSMICON = 49
		const SM_CYSMICON = 50

		// Encode icon path as UTF-16LE for LoadImageW
		const iconPathW = Buffer.from(iconPath + '\0', 'utf16le')

		const cxIcon = user32.symbols.GetSystemMetrics(SM_CXICON)
		const cyIcon = user32.symbols.GetSystemMetrics(SM_CYICON)
		const cxSmIcon = user32.symbols.GetSystemMetrics(SM_CXSMICON)
		const cySmIcon = user32.symbols.GetSystemMetrics(SM_CYSMICON)

		const bigIcon = user32.symbols.LoadImageW(null, iconPathW, IMAGE_ICON, cxIcon, cyIcon, LR_LOADFROMFILE)
		const smallIcon = user32.symbols.LoadImageW(null, iconPathW, IMAGE_ICON, cxSmIcon, cySmIcon, LR_LOADFROMFILE)

		const hwnd = mainWindow.ptr
		if (bigIcon) user32.symbols.SendMessageW(hwnd, WM_SETICON, ICON_BIG, bigIcon)
		if (smallIcon) user32.symbols.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, smallIcon)
		console.log('[Vault] Window icon set via Win32 API:', iconPath)
	} catch (e: any) {
		console.warn("[Vault] Failed to set window icon:", e.message)
	}
}

// ── Deferred startup: DB → settings → REST API → engine ──────────────
// Window is already created above — now initialize backend services.
perf('window created, starting deferred init')
deferredInit()
auth.reloadPairings()
loadSettings()
void resumeLocalMoneroNode().catch(error => console.warn('[monero-node]', error.message))
await applyRestApiState('startup')
if (!restApiEnabled) console.log('[Vault] REST API disabled by user setting')
perf('REST API applied, starting engine')
engine.setAlphaFirmware(alphaFirmware)
await engine.start()

// Deterministic local integration-test entry point. Electrobun encrypts the
// renderer RPC transport, so an external test driver cannot safely call the
// emulator methods directly. Normal launches are unchanged; the operator must
// explicitly name an existing flash in the process environment.
const autostartEmulatorFlash = process.env.KEEPKEY_AUTOSTART_EMULATOR_FLASH
if (autostartEmulatorFlash) {
	if (!emulatorEnabled) throw new Error('KEEPKEY_AUTOSTART_EMULATOR_FLASH requires emulator_enabled=1')
	const { resolveEmulatorWalletName, selectEmulatorWallet } = await import('./emulator-library')
	const flashName = resolveEmulatorWalletName({ explicit: autostartEmulatorFlash })
	const { initEmulator } = await import('./emulator')
	const status = initEmulator(flashName)
	if (status.state !== 'running') throw new Error(status.error || 'Emulator failed to start')
	const { openEmulatorWindow } = await import('./emulator-window')
	openEmulatorWindow()
	await engine.connectEmulator()
	selectEmulatorWallet(flashName)
	console.log(`[emulator] Auto-started explicit flash ${flashName}`)
	if (pinSmoke && pinSmokeDirectory) {
		void pinSmoke.runPackagedPinSmoke(engine, pinSmokeDirectory).then(cleanupAndQuit, error => {
			console.error('[PIN smoke]', error)
			process.exitCode = 1
			cleanupAndQuit()
		})
	}
}

// Age out pending swaps older than 24h — prevents accumulation of test/failed
// swaps as permanent dashboard banners. Deferred 5s so the DB is fully open.
setTimeout(() => {
	import('./swap-tracker').then(({ cleanupStalePendingSwaps }) => {
		if (!offlineMode) return cleanupStalePendingSwaps()
	}).catch((e: any) => console.warn('[Vault] swap cleanup failed:', e.message))
	setInterval(() => {
		if (!offlineMode) import('./swap-tracker').then(({ cleanupStalePendingSwaps }) => cleanupStalePendingSwaps()).catch(() => {})
	}, 60 * 60 * 1000)
}, 5_000)

// The DMG renamed keepkey-vault.app to "KeepKey Vault.app"; offer once to
// trash an old copy left beside the new one. Deferred so it doesn't land on
// top of the first window paint.
if (process.platform === 'darwin' && !pinSmokeDirectory) {
	setTimeout(() => {
		import('./legacy-app-cleanup').then(({ offerLegacyAppCleanup }) => offerLegacyAppCleanup({
			platform: process.platform,
			execPath: process.execPath,
			homeDir: os.homedir(),
			exists: p => fs.existsSync(p),
			realpath: p => fs.realpathSync(p),
			bundleIdentifier: appPath => {
				const r = Bun.spawnSync(['/usr/bin/plutil', '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')])
				return r.exitCode === 0 ? r.stdout.toString().trim() : null
			},
			bundleVersion: appPath => {
				const r = Bun.spawnSync(['/usr/bin/plutil', '-extract', 'CFBundleVersion', 'raw', '-o', '-', path.join(appPath, 'Contents', 'Info.plist')])
				return r.exitCode === 0 ? r.stdout.toString().trim() : null
			},
			getSetting,
			setSetting,
			ask: async dialog => (await Utils.showMessageBox({ title: 'KeepKey Vault', ...dialog })).response,
			moveToTrash: p => Utils.moveToTrash(p),
			log: msg => console.log(msg),
		})).then(result => {
			if (result !== 'none-found' && result !== 'not-applicable') console.log(`[legacy-app] ${result}`)
		}).catch((e: any) => console.warn('[legacy-app] cleanup failed:', e.message))
	}, 3_000)
}

// Zcash sidecar is started eagerly at the end of boot (see bottom of file)

// Cache app version for REST health endpoint
Updater.localInfo.version().then(v => { appVersionCache = v }).catch(() => {})

// Background update check (skip in dev, delay to let webview initialize)
// Always uses GitHub API instead of Electrobun's native checker because:
// - Windows: no update.json is published, so Electrobun check always 404s
// - macOS: update.json version is stale (generated before release is published)
Updater.localInfo.channel().then(ch => {
	if (ch !== 'dev' && !offlineMode) {
		setTimeout(async () => {
			if (offlineMode) return
			try {
				const localVer = await Updater.localInfo.version()
				if (!localVer) return

				const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=10`, {
					signal: AbortSignal.timeout(15000),
					headers: { 'Accept': 'application/vnd.github.v3+json' },
				})
				if (!resp.ok) {
					console.warn(`[Vault] Background update check: GitHub API ${resp.status}`)
					return
				}

				const releases = await resp.json() as Array<{ tag_name: string; prerelease: boolean; draft: boolean }>
				const candidate = selectDesktopUpdateRelease(releases, preReleaseUpdates)

				if (!candidate) {
					console.log('[Vault] Background update check: no suitable release found')
					return
				}

				const remoteVer = candidate.tag_name.replace(/^v/, '')
				if (versionCompare(remoteVer, localVer) > 0) {
					console.log(`[Vault] Update available: ${remoteVer} > ${localVer}`)
					pendingUpdateVersion = remoteVer
					rpc.send['update-status']({ status: 'update-available', timestamp: Date.now(), message: `Version ${remoteVer} available` })
				} else {
					console.log(`[Vault] Up to date: ${remoteVer} <= ${localVer}`)
				}
			} catch (e: any) {
				console.warn('[Vault] Background update check failed:', e.message)
			}
		}, 5000)
	}
})

function findMacAppBundlePath(): string | null {
	const starts = [
		process.execPath,
		process.argv[1],
		import.meta.dir,
		process.cwd(),
	].filter((p): p is string => !!p)

	for (const start of starts) {
		let current = start
		try {
			if (fs.existsSync(current) && fs.statSync(current).isFile()) current = path.dirname(current)
		} catch { /* best effort */ }

		for (let i = 0; i < 10; i++) {
			if (current.endsWith('.app') && fs.existsSync(path.join(current, 'Contents', 'Info.plist'))) {
				return current
			}
			const next = path.dirname(current)
			if (next === current) break
			current = next
		}
	}

	return null
}

// ── Force keepkey:// protocol registration (override old keepkey-desktop) ──
if (process.platform === 'darwin' && !pinSmokeDirectory) {
	// Re-register this app as the handler for keepkey:// via Launch Services.
	// When both keepkey-desktop (Electron) and keepkey-vault (Electrobun) are
	// installed, the last one to register wins. We force it on every launch.
	try {
		const appPath = findMacAppBundlePath()
		if (!appPath) throw new Error('Could not locate enclosing .app bundle')
		const lsregister = '/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister'
		// -f forces re-registration of the app's URL schemes from its Info.plist,
		// ensuring keepkey:// points to this vault instead of the old Electron desktop app.
		Bun.spawn([lsregister, '-f', appPath], {
			stdout: 'ignore',
			stderr: 'ignore',
		})
		console.log('[Vault] Re-registered keepkey:// protocol handler for:', appPath)
	} catch (e: any) {
		console.warn('[Vault] Failed to re-register protocol:', e.message)
	}
}

// ── keepkey:// and keepkey-vault:// Protocol Handler ──────────────────
// (declared above; moved earlier to avoid TDZ access from the state-change
// listener that replays queued deep links on device-ready.)

function getWalletConnectUri(inputUri: string): string | undefined {
	const uri = inputUri
		.replace('keepkey://launch/wc?uri=', '')
		.replace('keepkey://wc?uri=', '')
		.replace('keepkey-vault://launch/wc?uri=', '')
		.replace('keepkey-vault://wc?uri=', '')
	if (!uri.startsWith('wc')) return undefined
	return decodeURIComponent(uri.replace('wc/?uri=', '').replace('wc?uri=', ''))
}

function handleKeepKeyUrl(url: string) {
	console.log('[Vault] URL handler:', url)
	const wcUri = getWalletConnectUri(url)
	if (wcUri) {
		const bitcoinOnly = isBitcoinOnlyVariant(engine.getDeviceState().firmwareVariant)
		if (bitcoinOnly) {
			pendingDeepLinkUri = null
			try { rpc.send['walletconnect-uri'](wcUri) } catch {}
		} else if (walletConnectEnabled && engine.wallet) {
			// Hand the URI to the panel so it mounts *before* the WC
			// session_proposal arrives. The pair-approval modal lives inside
			// WalletConnectPanel; pairing directly from here while the panel
			// is closed would let the modal render invisibly and the proposal
			// would silently time out at 120s.
			try {
				rpc.send['wc-deep-link-pair']({ uri: wcUri })
				pendingDeepLinkUri = null
			} catch {
				// Webview not ready — let the cold-start path pick it up.
				pendingDeepLinkUri = wcUri
			}
		} else if (walletConnectEnabled && !engine.wallet) {
			// Device not ready — queue for later
			pendingDeepLinkUri = wcUri
			console.log('[Vault] Device not ready, queued WC URI for later')
		} else {
			// WC disabled — notify frontend to show "not supported" dialog
			try {
				rpc.send['walletconnect-uri'](wcUri)
				pendingDeepLinkUri = null
			} catch {
				pendingDeepLinkUri = wcUri
			}
		}
	}
	// Bring window to front
	try { focusMainWindow(mainWindow) } catch {}
}

// Use global Electrobun event emitter — BrowserWindow.on() scopes to window-{id},
// but open-url is an APPLICATION-level event fired by the native URL handler.
Electrobun.events.on("open-url", (e: any) => {
	const url = typeof e === 'string' ? e : e?.data?.url || e?.url || ''
	if (url.startsWith('keepkey://') || url.startsWith('keepkey-vault://')) handleKeepKeyUrl(url)
})

// Cleanup and quit helper — shared between window close and app quit
let quitting = false
function cleanupAndQuit() {
	if (quitting) return
	quitting = true
	// Hand off first: a copy launched while this one cleans up (cleanup can block the
	// event loop for seconds) then takes the instance and the REST port at once.
	instanceClaim?.release()
	restServer?.stop()
	restServer = null
	stopMoneroSidecar()
	localMoneroNode.shutdown()
	// Zero the Studio provider key: the window (and its close effect) is going away.
	try { providerKeySession.clear() } catch { /* nothing to zero */ }
	try { passwordClipboard.clear() } catch { /* clipboard already gone */ }

	// Force-exit safety net — if cleanup blocks (e.g. FFI busy-wait), exit anyway.
	// stopEmulator() below disarms the emulator-owned watchdog.
	setTimeout(() => {
		console.error('[cleanup] Force-exiting after 5s timeout')
		process.exit(1)
	}, 5000).unref?.()

	// Close emulator window + persist flash before exit
	try {
		const { closeEmulatorWindow } = require('./emulator-window')
		closeEmulatorWindow()
	} catch {}
	try {
		const { stopEmulator, getEmulatorStatus } = require('./emulator')
		if (getEmulatorStatus().state === 'running') {
			stopEmulator()
		}
	} catch {}
	// Disconnect WalletConnect sessions so dApps aren't left in stale state.
	// Fire-and-forget — relay WebSocket close is best-effort within the 5s force-exit.
	try { wcManager?.destroy().catch((e: any) => console.warn('[cleanup] WC destroy:', e.message)) } catch {}
	stopSidecar()
	// Flip REST UI-active flag off + flush pubkey/address caches so a late
	// in-flight request during the 5s force-exit window can't leak state.
	try { setUiActive(false, null) } catch {}
	postTxBalances.clear()
	stopActiveWalletWatches()
	// Let an already queued encrypted balance observation reach disk on normal
	// close/reopen, while the existing force-exit timer still bounds cleanup.
	void (async () => {
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			await Promise.race([moneroWallet?.flushBalanceCache() ?? Promise.resolve(),
				new Promise<void>(resolve => { timer = setTimeout(resolve, 1500) })])
		} catch { /* Secure-storage failure must not prevent quitting. */ }
		finally { clearTimeout(timer); engine.stop(); Utils.quit() }
	})()
}

// Quit the app when the main window is closed
mainWindow.on("close", cleanupAndQuit)
// Cmd+Q / menu Quit run the cleanup; a native quit (Dock, logout, update restart) starts it too.
wireAppQuit(Electrobun.events, cleanupAndQuit, () => quitting)
// Cmd+W hides the main window (the app keeps running); a Dock click shows it again.
wireMainWindowHide(Electrobun.events, () => mainWindow)

// Explicit Cmd+Q / app terminate handler (Electrobun may not fire window "close")
if (typeof process !== 'undefined') {
	process.on('SIGTERM', cleanupAndQuit)
	process.on('SIGINT', cleanupAndQuit)
}

// Emulator FFI liveness watchdog has moved to ./emulator-watchdog.ts and is
// now armed/disarmed by emulator.ts on init/stop. It no longer runs for
// physical-device flows — a slow button press on an old bootloader is a
// recoverable operation error, not a reason to SIGKILL the whole app.

// ── Start Zcash sidecar only if feature flag is ON ──────────────────
if (zcashPrivacyEnabled) {
	console.log('[zcash] Starting sidecar (feature flag ON)...')
	try {
		await startSidecar()
		console.log('[zcash] Sidecar started successfully, ready:', isSidecarReady())
	} catch (e: any) {
		console.error('[zcash] SIDECAR FAILED TO START:', e.message)
		console.error('[zcash] Zcash shielded features will be unavailable')
	}
} else {
	console.log('[zcash] Sidecar skipped (feature flag OFF)')
}

perf('boot complete')
if (moneroEnabled && !offlineMode && !moneroHiddenWallet(engine)) {
    startMoneroSidecar().catch(error => console.error('[monero] Sidecar startup failed:', error.message))
}
console.log("KeepKey Vault started!")
