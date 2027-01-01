import { EventEmitter } from 'events'
import { pollsForDevice } from './platform-policy'
import { bootloaderTooOldForFirmware } from '../shared/bootloader-compat'
import { existsSync, readFileSync } from 'fs'
import { classifyFirmwareImage, type EmbeddedBootloader, type FirmwareImageKind } from './firmware-image-kind'
import { scanBundledImages, verifyFirmwareSignatures, type BundledImage } from './firmware-signature'
import * as path from 'path'
import * as core from '@keepkey/hdwallet-core'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import { HIDKeepKeyAdapter } from '@keepkey/hdwallet-keepkey-nodehid'
import { NodeWebUSBKeepKeyAdapter } from '@keepkey/hdwallet-keepkey-nodewebusb'
import { usb } from 'usb'
import { readPinHistory, recordWrongPin, clearPinHistory, saveDeviceSnapshot, saveEmulatorWalletMeta, clearNonBitcoinBalances, getSnapshotFeaturesByFirmwareHash } from './db'
import { HttpError } from './auth'
import { isBitcoinOnlyVariant, DEFAULT_AUTO_LOCK_MS, RECOVERY_AUTO_LOCK_MS } from '../shared/flags'
import type { UsbDiscoveryResult, DeviceStateInfo, ActiveTransport, UpdatePhase, DeviceState, FirmwareManifest, PinRequestType, Bip85DeriveParams, Bip85DisplayResult } from '../shared/types'
import { resolveOndeviceFirmwareVersion } from '../shared/firmware-versions'
import { OFFICIAL_RELEASE_TAG, assertInstallAllowed, installedFromBootloader, installedInFirmwareMode, isBitcoinOnlyImage, latestFor, mergeManifests, needsFirmware, planInstall, type CoinVariant, type InstalledFirmware } from '../shared/firmware-install'
import { flashWipeReason, type WipeReason } from '../shared/flash-wipe'
import { EmulatorKeepKeyAdapter } from './emulator-transport'
import { requestUnlock, isTransportTimeout, UNLOCK_TIMEOUT_MESSAGE, EMULATOR_UNLOCK_FIRST_REPLY_MS, EMULATOR_UNLOCK_TIMEOUT_MESSAGE } from './pin-unlock'
import { DeviceEvents, reportError } from './device-events'
import { deviceErrorMessage as extractErrorMessage, deviceFailureCode } from '../shared/device-error'
import {
  connectForResync, createReconnectBudget, disconnectAfterResync, drainKeepKeyReplies, ResyncError,
  resyncKeepKey, watchTransportTimeouts, type TransportTimeoutInfo,
} from './device-timeout'
import { forceReleaseWebUsb, isUnreleasable, webUsbSession } from './webusb-recovery'
import { usbHandle, type UsbTransferStats } from './webusb-session'
import type { DeviceFailure } from './device-refusal'
import { flushRingBuffers, getActiveFlashName } from './emulator'
import { wipeOwningDevice, WIPE_BUSY_MESSAGE, WIPE_REPLUG_PENDING_MESSAGE, type WipeHost } from './device-wipe'
import { awaitingInput, DEVICE_NOT_ASKING_MESSAGE, gateRestWrites, guardInputWait, restRequest } from './device-gate'
import { DeviceOperationCoordinator, backgroundDeviceRead, deviceOperationContext, type DeviceOperationOptions } from './device-operation'
import { installNativeContactProof } from './native-contact-proof'
import { installXrpMemoGuard } from './xrp-memo'
import type { AddressBookCertification } from './addressbook-clearsign'
import { isPairTimeout } from '../shared/usb-connection-error'
import { DEVICE_UNRESPONSIVE_MESSAGE, DEVICE_RECONNECTING_MESSAGE, PAIR_GAVE_UP_MESSAGE, DEVICE_READ_FAILED_PREFIX } from '../shared/device-messages'

const KEEPKEY_VENDOR_ID = 0x2B24 // 11044
// Firmware manifest lives in keepkey-vault (migrated from keepkey-desktop, which is now stale).
const MANIFEST_URL = 'https://raw.githubusercontent.com/keepkey/keepkey-vault/master/firmware/releases.json'

/**
 * Locate firmware-bundle/ — copied into app by electrobun.config.ts (see firmware-bundle/README.md).
 * firmware-bundle/ lives inside the app bundle at Resources/app/firmware-bundle/ for packaged apps,
 * or at projects/keepkey-vault/firmware-bundle/ for source-tree dev runs. Walk up from
 * import.meta.dir checking multiple depths, pick the first that contains releases.json.
 * Caches the resolved path so we only walk once.
 */
let _bundledFirmwareDirCache: string | null = null
function getBundledFirmwareDir(): string {
  if (_bundledFirmwareDirCache) return _bundledFirmwareDirCache
  const candidates: string[] = []
  for (let depth = 1; depth <= 12; depth++) {
    candidates.push(path.resolve(import.meta.dir, ...Array(depth).fill('..'), 'firmware-bundle'))
  }
  candidates.push(path.resolve(process.cwd(), 'firmware-bundle'))
  candidates.push(path.resolve(process.cwd(), 'projects', 'keepkey-vault', 'firmware-bundle'))
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'releases.json'))) {
      _bundledFirmwareDirCache = dir
      console.log(`[Engine] Bundled firmware dir resolved: ${dir}`)
      return dir
    }
  }
  // Fallback — caller will handle the missing file gracefully
  console.warn(`[Engine] Could not locate firmware-bundle (tried ${candidates.length} paths from import.meta.dir=${import.meta.dir})`)
  return candidates[0]
}

const FALLBACK_FIRMWARE = '7.10.0'
const FALLBACK_BOOTLOADER = '2.1.4'

// Delay before trying to pair after USB attach — device needs time to enumerate
const ATTACH_DELAY_MS = 1500
export { DEVICE_UNRESPONSIVE_MESSAGE, DEVICE_RECONNECTING_MESSAGE }
// Timeout for pairRawDevice — it can hang if device is in a bad state
const PAIR_TIMEOUT_MS = 10000
// Retry interval when device is claimed by another app
const CLAIMED_RETRY_MS = 5000

// Initial pairing may be waiting through the firmware's wrong-PIN countdown.
// Only a previously established session is eligible for bounded recovery.
interface InterruptedSession {
  deviceId?: string
  idleStatus: boolean
  drainPending: boolean
}

const WORD_COUNT_TO_ENTROPY: Record<number, 128 | 192 | 256> = {
  12: 128, 18: 192, 24: 256,
}

/** SHA-256 hex digest of a Buffer (for binary integrity checks). */
function sha256Hex(data: Buffer): string {
  const hasher = new Bun.CryptoHasher('sha256')
  hasher.update(data)
  return hasher.digest('hex')
}

/** Convert hdwallet's firmwareHash (base64 string or Uint8Array) to lowercase hex. */
function base64ToHex(value: any): string | undefined {
  if (!value) return undefined
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return Buffer.from(value).toString('hex')
  }
  if (typeof value === 'string') {
    // Already hex?
    if (/^[0-9a-fA-F]+$/.test(value)) return value.toLowerCase()
    // Base64
    return Buffer.from(value, 'base64').toString('hex')
  }
  return undefined
}

// HDWallet can throw a Failure event with a nested message or just a code.
// Keep transport diagnostics, retry handling and the renderer on the same string.
function pairingErrorMessage(err: unknown): string {
  const message = extractErrorMessage(err)
  if (message && message !== '[object Object]') return message
  const code = deviceFailureCode(err)
  return code === undefined ? 'Device detected but cannot be claimed' : `Device pairing failed (code ${code})`
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  // Suppress unhandled rejection on the original promise if the timeout fires first.
  promise.catch(() => {})
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer!))
}

export class EngineController extends EventEmitter {
  private supportEvents = new DeviceEvents()
  private supportManifest: 'bundled'|'remote'|'fallback' = 'fallback'
  supportConnectionEpoch = 0
  private supportProductId?: number
  private lastMeasuredWaitSeconds?: number

  private wipeCodeConfigured(): boolean | undefined {
    const f = this.cachedFeatures
    if (!f || f.bootloaderMode) return undefined
    // 7.14.2 emits field 25 with the default value false if a wipe code is
    // configured and omits the field otherwise. hdwallet preserves presence.
    if (this.extractVersion(f) === '7.14.2') return f.wipeCodeProtection !== undefined
    return f.wipeCodeProtection
  }

  getSupportDiagnostics() {
    const f = this.cachedFeatures
    return {events:this.supportEvents.snapshot(), retryCount:this.retryCount, reconnectsLeft:this.reconnectBudget.remaining(),
      usbSeen:this.usbDeviceCount === undefined ? undefined : this.usbDeviceCount > 0, usbProductId:this.usbDeviceCount === 1 ? this.supportProductId : undefined, firstError:this.retryCount && (this.lastState === 'connected_unpaired' || this.lastState === 'error') ? this.firstPairError : undefined,
      manifest:this.supportManifest, model:f?.model, initialized:f?.initialized, pinSet:f?.pinProtection,
      passphraseOn:f?.passphraseProtection, pinCached:f?.pinCached, wipeCodeSet:this.wipeCodeConfigured(),
      lastMeasuredWaitSeconds:this.lastMeasuredWaitSeconds}
  }

  private keyring: core.Keyring
  private hidAdapter: ReturnType<typeof HIDKeepKeyAdapter.useKeyring>
  private webUsbAdapter: ReturnType<typeof NodeWebUSBKeepKeyAdapter.useKeyring>
  // Typed as HDWallet with KeepKey-specific extensions (firmware, PIN, etc.)
  // Cast to `any` when calling KeepKey-only methods not in the HDWallet interface
  wallet: (core.HDWallet & Pick<core.ETHWallet, 'ethSignTx'> & {
    getFeatures(cached?: boolean): Promise<Record<string, unknown>>
  } & Record<string, any>) | null = null
  contactProofState?: () => { enabled: boolean; certificate?: AddressBookCertification }
  private activeTransport: ActiveTransport = null
  private activeWebUsbHandle?: object
  /** One automatic attempt, only on the USB handle whose Desktop review expired. */
  private expiredButtonHandle?: object
  private activeUsbStats?: UsbTransferStats
  private usbGeneration = 0
  private updatePhase: UpdatePhase = 'idle'
  // After a firmware/bootloader flash the device must be physically unplugged and
  // replugged before we trust it again — it does NOT auto-reboot. Re-pairing to
  // the still-connected, non-power-cycled device yields a stale session that reads
  // features fine but fails at signing. This flag flips true only when a real USB
  // detach is seen during the reboot phase, gating acceptance of the reconnect.
  private sawDetachSinceFlash = false
  private lastState: DeviceState = 'disconnected'
  /** Last Failure the device sent. hdwallet drops the text of a code-4 Failure. */
  lastFailure: DeviceFailure | null = null
  private lastPinRequestAt?: number
  private possibleWipeDevice?: string
  private erasedDevice?: string
  private cachedFeatures: any = null
  private latestFirmware = FALLBACK_FIRMWARE
  private latestBootloader = FALLBACK_BOOTLOADER
  private manifest: FirmwareManifest | null = null
  private alphaFirmware = false
  private offlineMode = false
  private syncing = false
  private lastError: string | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryCount = 0
  /** Why the first pairing attempt of this retry run failed; shown when they run out. */
  private firstPairError: string | null = null
  // Resync follows the USB handle. Pairing another device cannot clear a
  // stale reply left by a failed Initialize or an active wallet request.
  private readonly timedOutPairHandles = new WeakMap<object, { error: string; session?: InterruptedSession }>()
  private hidRecovery?: InterruptedSession
  private resyncTimeoutMs = 5_000
  private usbNeedsReplug = false
  /** Automatic reopens after a device timeout; a replug or a manual retry refills it. */
  private reconnectBudget = createReconnectBudget()
  /** Wait before reopening a timed-out device (tests set 0). */
  timeoutReconnectDelayMs = 1_000
  /** A timed-out request's late reply may still sit in the USB pipe: drain it before the next pair. */
  private resyncBeforePair = false
  private static readonly MAX_PAIR_RETRIES = 24 // ~2 minutes at 5s intervals
  private rebootPollTimer: ReturnType<typeof setInterval> | null = null
  // Windows: WinUSB can take longer than ATTACH_DELAY_MS to bind interface 0
  // (composite device behind a hub/dock), during which the device is invisible
  // to libusb. A single post-attach syncState() then sees nothing and gives up.
  // This bounded poll re-probes so a slow-binding device is still detected
  // without an app restart. See docs/WINDOWS-USB-AUDIT.md (Cause A).
  private idleUsbTimer: ReturnType<typeof setInterval> | null = null
  private idleUsbSkip = 0
  private idleUsbBlocked = false
  private connectingEmulator = false
  private discoveryResult: UsbDiscoveryResult = 'unavailable'
  get lastUsbDiscovery(): UsbDiscoveryResult { return this.discoveryResult }

  private discoveryPollTimer: ReturnType<typeof setInterval> | null = null
  private discoveryPollCount = 0
  private lastFirmwareModeIdentity?: { label: string; disconnectedAt: number }
  private identityExpiry?: ReturnType<typeof setTimeout>
  private usbDeviceCount?: number
  private keepKeyOnBus = false
  private listedOnlyRetries = 0 // macOS: looks after a KeepKey was listed but could not be opened
  private static readonly DISCOVERY_POLL_MS = 1500
  private static readonly MAX_DISCOVERY_POLLS = 12 // ~18s of post-attach grace
  // Linux: KeepKey was enumerated on the bus but neither transport could open
  // it. Surfaces in DeviceStateInfo so the UI can offer the udev-rules auto-fix.
  private linuxUdevPermissionDenied = false
  private _loggedBlHash = false

  // PIN flow tracking — device sends PIN_REQUEST mid-operation
  private setupInProgress = false
  private verifyInProgress = false // dry-run verify seed (PIN type stays 'current')
  // Latest cipher-recovery CharacterRequest (transport event 80), exposed for
  // REST/SDK callers driving recovery without the UI. seq increments on each
  // request so a caller can wait for the device to ask for the next character.
  private lastCharacterRequest: { wordPos: number; characterPos: number } | null = null
  private characterRequestSeq = 0
  private recoveryActive = false // true only while a recover/reset flow drives the cipher
  // Identity (bearer apiKey) of the REST/SDK client that started the active
  // cipher recovery. Only that client may drive character input — a second
  // paired client (or a stray parallel request) must not inject or reorder
  // recovery characters. null when recovery is UI-driven or not running.
  private recoveryOwner: string | null = null
  // Highest character seq already accepted this recovery session, and an
  // in-flight guard — together they serialize character sends so two
  // concurrent same-seq sends can't both reach the device (the claim is set
  // synchronously before the await, so the second request sees it).
  private lastAcceptedCharSeq = -1
  private recoverySendInFlight = false
  private pinRequestCount = 0
  /** True from sendPin until the device answers it — a Failure in that window is the PIN verdict. */
  private pinAwaitingResult = false
  // Tracks whether promptPin() → getPublicKeys() is still awaiting resolution.
  // While active, sendPin/sendPassphrase must NOT call getFeatures — that would
  // race with the pending getPublicKeys and cause transport "Unexpected message".
  private promptPinActive = false
  /** Set while wipeDevice owns the device; keeps the PIN auto-prompt and REST device calls off it. */
  wipeInProgress = false
  /** Set while Desktop must be the device's only user (see GateState.exclusive). */
  exclusiveHolder: string | null = null
  /** Device id of a wipe the device couldn't hear (PIN-failure countdown): sent on its next connection, before any PIN request. */
  wipeOnReconnect: string | null = null
  /** The connection the wipe was deferred on: the wipe goes out only on a newer one. */
  private wipeDeferredWallet: unknown = null
  private wipeDeferredHandle?: object
  private sawDetachSinceWipeDeferred = false
  /** The device sent PinMatrixRequest and no PIN or answer has followed. Before that, after
   *  wrong PINs, it is counting down and reads no USB: a PIN typed then is lost. */
  private pinPromptOpen = false
  /** The matrix type of the open PIN prompt, to replay it (requestDeviceUnlock). */
  private lastPinRequestType: PinRequestType | null = null
  /** Emulator reconnects after a PIN wait outlived hdwallet's deadline, since the user last
   *  entered a PIN or (re)started the emulator. One is allowed; then the user is told. */
  private emulatorUnlockReconnects = 0
  private unlockReadyAfter = 0
  /** promptPin's seed-access request while it waits on the PIN (device-wipe.ts reads it). */
  unlockRequest: Promise<unknown> | null = null
  private pinUnlock: { retryAfterWrongPin?: boolean; checkingIdentity?: boolean; requester: 'desktop' | 'paired-app'; requestedAt?: number; wallet: unknown; promise: Promise<{ status: string; message: string }>; abort: AbortController } | null = null
  private desktopOperation: {
    abort: AbortController; wallet: unknown; deviceId?: string; seedAddress: string | null; dispatched: boolean
    swapQuoteId?: string; broadcasting: boolean
  } | null = null
  private deviceOperations = new DeviceOperationCoordinator({
    snapshot: () => ({
      wallet: this.wallet, deviceId: this.cachedFeatures?.deviceId,
      seedAddress: this.seedEthAddress, state: this.lastState,
      blocked: this.wipeInProgress ? WIPE_BUSY_MESSAGE : this.wipeOnReconnect ? WIPE_REPLUG_PENDING_MESSAGE
        : this.exclusiveHolder || (this.setupInProgress || this.verifyInProgress ? 'KeepKey is busy with device setup.' : null),
    }),
    prepare: signal => this.prepareDeviceOperation(signal),
    unlock: (signal, origin) => this.unlockForOperation(signal, origin),
  })

  get isSyncing(): boolean { return this.syncing }
  /** PIN and passphrase are device access requirements, independent of API availability. */
  get isLocked(): boolean { return this.lastState === 'needs_pin' || this.lastState === 'needs_passphrase' }

  acquireDeviceOperation(options: DeviceOperationOptions = {}): Promise<() => void> {
    // A queued request can be released by a different caller. Capture the
    // request origin at admission while its own async context is active.
    const origin = options.origin ?? (restRequest.getStore() ? 'paired-app' : 'desktop')
    return this.deviceOperations.acquire({ ...options, origin })
  }

  async withDeviceOperation<T>(action: () => Promise<T>, options: DeviceOperationOptions = {}): Promise<T> {
    if (options.origin === 'desktop') return this.withDesktopDeviceOperation(action, options)
    const release = await this.acquireDeviceOperation(options)
    try { return await action() } finally { release() }
  }

  private async withDesktopDeviceOperation<T>(action: () => Promise<T>, options: DeviceOperationOptions): Promise<T> {
    if (this.desktopOperation || (options.rejectIfBusy && this.deviceOperations.busy)) {
      throw new HttpError(409, 'KeepKey is busy with another request. Wait for it to finish, then try again.')
    }
    if (options.signal?.aborted) throw new HttpError(499, 'KeepKey request cancelled')
    const operation = {
      abort: new AbortController(), wallet: this.wallet as unknown,
      deviceId: this.cachedFeatures?.deviceId as string | undefined,
      seedAddress: this.seedEthAddress, dispatched: false, swapQuoteId: options.swapQuoteId, broadcasting: false,
    }
    // Set once before acquiring. A second Desktop request is refused rather
    // than replacing the controller that the visible Cancel button belongs to.
    this.desktopOperation = operation
    const abort = () => operation.abort.abort()
    let cancellation: Promise<void> | undefined
    const cancelOwnedInput = () => {
      const transport = this.wallet?.transport as any
      if (cancellation || !operation.abort.signal.aborted) return
      const waitingForButton = transport?.lastReadType === Messages.MessageType.MESSAGETYPE_BUTTONREQUEST
      if (operation.swapQuoteId && !awaitingInput(transport) && !(waitingForButton && transport.buttonAckSent)) return
      if (operation.dispatched && this.desktopOperation === operation && this.wallet === operation.wallet
        && this.cachedFeatures?.deviceId === operation.deviceId && this.seedEthAddress === operation.seedAddress
        && !this.setupInProgress && !this.verifyInProgress && !this.wipeInProgress && !this.exclusiveHolder
        && (awaitingInput(transport) || waitingForButton || transport?.userActionRequired)) {
        cancellation = restRequest.exit(() => this.cancelDevicePrompt()).catch(() => {
          console.warn('[Engine] Could not deliver Cancel. Waiting for the active device request to finish.')
        })
      }
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    let release: (() => void) | undefined
    try {
      if (options.signal?.aborted) abort()
      release = await this.acquireDeviceOperation({ ...options, signal: operation.abort.signal })
      if (operation.abort.signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
      operation.wallet = this.wallet
      operation.deviceId = this.cachedFeatures?.deviceId
      operation.seedAddress = this.seedEthAddress
      operation.abort.signal.addEventListener('abort', cancelOwnedInput, { once: true })
      // No await between this check and dispatch: a cancelled acquisition can
      // never wake later and run the original GUI signing/build action.
      if (operation.abort.signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
      operation.dispatched = true
      return await deviceOperationContext.run({
        onPromptReady: operation.swapQuoteId ? cancelOwnedInput : undefined,
        setBroadcasting: active => { operation.broadcasting = active },
        assertCurrent: () => {
          if (operation.abort.signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
          if (this.desktopOperation !== operation || this.wallet !== operation.wallet
            || this.cachedFeatures?.deviceId !== operation.deviceId || this.seedEthAddress !== operation.seedAddress) {
            throw new HttpError(409, 'The KeepKey wallet changed. Start the request again with the current wallet.')
          }
        },
      }, action)
    } finally {
      operation.dispatched = false
      operation.abort.signal.removeEventListener('abort', cancelOwnedInput)
      if (cancellation) await cancellation
      options.signal?.removeEventListener('abort', abort)
      if (this.desktopOperation === operation) this.desktopOperation = null
      // Do not hand the transport to another owner before the actual action
      // has drained, even when Cancel was pressed during a device prompt.
      release?.()
    }
  }

  cancelDesktopDeviceOperation(swapQuoteId?: string): boolean {
    const operation = this.desktopOperation
    if (!operation || operation.broadcasting || operation.abort.signal.aborted || operation.swapQuoteId !== swapQuoteId) return false
    operation.abort.abort()
    return true
  }

  /** An explicit unlock click joins the existing prompt; it never queues a
   * second GetPublicKey behind an operation already waiting for its PIN. */
  async requestDeviceUnlock(): Promise<void> {
    // The device already waits on its PIN matrix (a REST call at launch can start
    // it before the webview listens): send the prompt again, the first push may
    // have been lost and the user would see no PIN pad (audit v4 H8).
    this.replayPinPrompt()
    if (this.pinUnlock?.wallet === this.wallet) {
      // Cancelled during the countdown: its request is still on the device, which
      // reads no USB until the wait ends. Take it back instead of starting a new
      // full countdown; its PIN grid then opens the prompt.
      if (this.pinUnlock.abort.signal.aborted && !awaitingInput(this.wallet?.transport)) {
        console.log('[Engine] Unlock resumes the cancelled PIN countdown')
        this.pinUnlock.abort = new AbortController()
        this.emit('state-change', this.getDeviceState())
      }
      await this.pinUnlock.promise
      return
    }
    if (awaitingInput(this.wallet?.transport)) return
    await this.withDeviceOperation(async () => {}, { unlock: true })
  }

  private async prepareDeviceOperation(signal: AbortSignal): Promise<void> {
    const wallet = this.wallet
    if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
    if (!wallet) return
    if (this.pinUnlock?.wallet === wallet) { await this.pinUnlock.promise; return }
    if (this.lastState !== 'ready' || awaitingInput(wallet.transport)) return
    // Auto-lock may have happened since the last snapshot. Read Features while
    // this foreground request owns the queue, before its original device action.
    const features = await restRequest.exit(() => wallet.getFeatures())
    if (this.wallet !== wallet) throw new HttpError(409, 'The KeepKey connection changed before the operation')
    if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
    if (this.wipeInProgress || this.setupInProgress || this.verifyInProgress) throw new HttpError(409, 'KeepKey is busy with device setup.')
    this.cachedFeatures = features
    const state = this.deriveState(features)
    if (state !== this.lastState) this.updateState(state)
  }

  private async unlockForOperation(signal: AbortSignal, requester: 'desktop' | 'paired-app'): Promise<unknown> {
    const wallet = this.wallet
    const ownsUnlock = !this.pinUnlock || this.pinUnlock.wallet !== wallet
    let unlock: typeof this.pinUnlock = null
    const cancel = () => {
      if (ownsUnlock && unlock && this.pinUnlock === unlock && this.wallet === wallet) {
        unlock.abort.abort()
        // A countdown reads no USB. Do not drop hdwallet's call queue or
        // send Cancel before this request has an answerable input wait.
        if (awaitingInput(wallet?.transport)) void this.cancelDevicePrompt().catch(() => {})
      }
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
      // The unlock belongs to Desktop, even if a REST request asked for it.
      const promise = restRequest.exit(() => this.promptPin(requester))
      unlock = this.pinUnlock
      return await promise
    } finally { signal.removeEventListener('abort', cancel) }
  }

  get isEmulator(): boolean { return this.activeTransport === 'emulator' }
  /** Get the emulator transport delegate (for chunk counting in confirmOp). */
  get emuDelegate(): any { return this.isEmulator ? (this.wallet as any)?.transport?.delegate : null }
  /** Read-only snapshot used by signing approval UI; avoids transport calls mid-prompt. */
  getCachedFeaturesSnapshot(): any | null { return this.cachedFeatures }
  /** Refresh feature policy state after explicit settings/policy mutations. */
  async refreshFeaturesSnapshot(): Promise<any> {
    if (!this.wallet) throw new Error('No device connected')
    this.cachedFeatures = await this.wallet.getFeatures()
    this.updateState(this.deriveState(this.cachedFeatures))
    return this.cachedFeatures
  }
  /** Drop stale features when a refresh fails so signing UI does not trust old policy state. */
  invalidateFeaturesSnapshot(): void {
    this.cachedFeatures = null
    this.emit('state-change', this.getDeviceState())
  }

  constructor() {
    super()
    this.keyring = new core.Keyring()
    this.hidAdapter = HIDKeepKeyAdapter.useKeyring(this.keyring)
    this.webUsbAdapter = NodeWebUSBKeepKeyAdapter.useKeyring(this.keyring)
  }

  /**
   * Clear the old wallet + keyring state so the next pairRawDevice starts fresh.
   * Without this, the keyring still tracks the old connection and WebUSB
   * rejects with "cannot connect an already-connected connection".
   */
  private clearWallet() {
    if (this.cachedFeatures && !this.cachedFeatures.bootloaderMode && !this.isEmulator) {
      clearTimeout(this.identityExpiry)
      const label = this.cachedFeatures.label
      this.lastFirmwareModeIdentity = label ? { label, disconnectedAt: Date.now() } : undefined
      if (label) {
        this.identityExpiry = setTimeout(() => {
          this.lastFirmwareModeIdentity = undefined
          this.emit('state-change', this.getDeviceState())
        }, 5 * 60_000)
        this.identityExpiry.unref?.()
      }
    }
    this.deviceOperations.invalidate()
    this.cleanupTransportListeners()
    if (this.wallet) this.supportConnectionEpoch++
    this.wallet = null
    this.activeTransport = null
    this.activeWebUsbHandle = undefined
    this.activeUsbStats = undefined
    this.cachedFeatures = null
    this.cachedFingerprint = null
    this.seedEthAddress = null
    this.hiddenWalletActive = false
    this.passphraseSetThisSession = false
    this.unlockRequest = null // belonged to the old connection
    this.pinUnlock = null
    this.lastPinRequestAt = undefined
    this.lastFailure = null
    this.pinAwaitingResult = false
    this.possibleWipeDevice = undefined
    this.erasedDevice = undefined
    this.promptPinActive = false // so did its unlock request
    this.pinPromptOpen = false
    this.resetRecoveryState()
    this.keyring.removeAll().catch(() => {})
  }

  /**
   * Attach transport event listeners to catch PIN_REQUEST / BUTTON_REQUEST
   * events emitted mid-operation by the hdwallet transport layer.
   */
  private cleanupTransportListeners() {
    if (!this.wallet?.transport) return
    const transport = this.wallet.transport
    transport.removeAllListeners(String(core.Events.PIN_REQUEST))
    transport.removeAllListeners(String(Messages.MessageType.MESSAGETYPE_PINMATRIXREQUEST))
    transport.removeAllListeners(core.Events.FAILURE)
    transport.removeAllListeners(String(core.Events.BUTTON_REQUEST))
    transport.removeAllListeners(String(core.Events.PASSPHRASE_REQUEST))
    transport.removeAllListeners("80")
    for (const [type, fn] of this.zcashProgressListeners) transport.removeListener(type, fn)
    this.zcashProgressListeners = []
  }

  private zcashProgressListeners: [string, (e: any) => void][] = []

  private attachTransportListeners() {
    if (!this.wallet?.transport) return
    installNativeContactProof(this.wallet, () => ({
      ...(this.contactProofState?.() || { enabled: false }),
      passphrase: this.isPassphraseWallet,
      capabilities: this.cachedFeatures?.capabilitiesList,
    }))
    installXrpMemoGuard(this.wallet, () => this.getDeviceState().firmwareVersion)

    // Clean up any existing listeners to prevent leaks on re-pair
    this.cleanupTransportListeners()

    const transport = this.wallet.transport
    // First, so its write wrapper sits under the gate's: a refused write is never recorded as sent.
    // Recovery belongs to the engine. A timer created inside the failed
    // request inherits its wallet guard and rejects the replacement's
    // Initialize with 409. Leave the guards intact on the original action.
    watchTransportTimeouts(transport, info => {
      deviceOperationContext.exit(() => restRequest.exit(() => backgroundDeviceRead.exit(() =>
        this.handleTransportTimeout(transport, info))))
    }, () => this.setupInProgress || this.verifyInProgress)
    // REST writes that would collide with a wipe or ask a locked device for its PIN are refused (device-gate.ts).
    gateRestWrites(transport, () => ({
      wipeInProgress: this.wipeInProgress,
      wipeOnReconnect: !!this.wipeOnReconnect,
      // Paired but not read yet counts as locked: the read may well say needs_pin.
      locked: this.isLocked || !this.cachedFeatures,
      exclusive: this.exclusiveHolder,
    }))
    // Nothing but the answer reaches a device waiting for its PIN or passphrase.
    guardInputWait(transport)

    // The convenience PIN_REQUEST event drops the firmware's matrix type.
    // Change PIN may ask for Current before NewFirst/NewSecond, so a request
    // counter cannot tell the UI which PIN it is entering.
    transport.on(String(Messages.MessageType.MESSAGETYPE_PINMATRIXREQUEST), (ev: any) => {
      this.pinAwaitingResult = false
      this.supportEvents.record({type:'pin-request'})
      if (this.pinUnlock?.requestedAt) this.lastMeasuredWaitSeconds = Math.max(0,Math.floor((Date.now()-this.pinUnlock.requestedAt)/1000))
      this.pinRequestCount++
      this.lastPinRequestAt = Date.now()
      if (this.pinUnlock?.wallet === this.wallet && this.pinUnlock?.abort.signal.aborted) {
        void this.cancelDevicePrompt().catch(() => {})
        return
      }
      const matrixType = ev?.message?.type ?? ev?.proto?.getType?.()
      const type: PinRequestType = matrixType === 2 ? 'new-first' : matrixType === 3 ? 'new-second' : 'current'
      console.log(`[Engine] PIN_REQUEST → type=${type} (count=${this.pinRequestCount}, setup=${this.setupInProgress})`)
      // A background read found the device auto-locked: no lock screen. Cancel the
      // device's matrix and remember the lock; the next action the user starts unlocks
      // on demand (unlockForOperation) and that is when the PIN prompt opens.
      if (backgroundDeviceRead.getStore() && !this.promptPinActive && !this.setupInProgress && !this.verifyInProgress) {
        console.log('[Engine] PIN_REQUEST from a background read: staying locked until an action needs the KeepKey')
        if (this.lastState === 'ready') this.updateState('needs_pin')
        void this.cancelDevicePrompt().catch(() => {})
        return
      }
      // A request found the device locked (auto-lock, clear-session): from here Desktop's
      // prompt owns the unlock, and other REST requests are refused (device-gate.ts).
      if (this.lastState === 'ready' && !this.setupInProgress && !this.verifyInProgress) this.updateState('needs_pin')
      // The countdown ended without a replug: the device hears Desktop again, so a wipe needs a new click.
      this.cancelDeferredWipe()
      this.setPinPromptOpen(true)
      this.lastPinRequestType = type
      this.emit('pin-request', { type })
    })

    // Any Failure the device sends right after we sent a PIN is the device's
    // verdict on that PIN — surface it, whichever call owned the transport.
    // Failure_PinInvalid = 7 (device-protocol types.proto).
    transport.on(core.Events.FAILURE, (ev: any) => {
      const code = ev?.message?.code
      this.supportEvents.record({type:'failure',code:Number.isSafeInteger(code) && code >= 0 ? code : undefined})
      const message = ev?.message?.message
      console.warn(`[Engine] Device FAILURE code=${code} message="${message}" (pinAwaitingResult=${this.pinAwaitingResult}, state=${this.lastState})`)
      this.lastFailure = { code, message, at: Date.now() }
      const features = this.cachedFeatures
      if (this.pinAwaitingResult && code === 7 && this.lastPinRequestType === 'current' && features?.deviceId) {
        recordWrongPin(features.deviceId, this.lastFailure.at)
        this.possibleWipeDevice = this.wipeCodeConfigured() ? features.deviceId : undefined
      }
      this.setPinPromptOpen(false)
      if (!this.pinAwaitingResult) return
      this.pinAwaitingResult = false
      this.emit('pin-error', { code, message })
    })

    transport.on(String(core.Events.BUTTON_REQUEST), () => {
      this.pinAwaitingResult = false
      console.log('[Engine] BUTTON_REQUEST — confirm on device')
      // Forward to listeners (e.g. Zcash tab's TxFlowStatus) so the UI can
      // distinguish "device computing silently" from "user must press the
      // button NOW". Fires globally for any device flow that needs a press.
      this.emit('button-request')
      // Emulator button presses are handled reactively by emuGatedConfirm via
      // the transport delegate's onButtonRequest hook (one DebugLinkDecision
      // per ButtonRequest, gated on the user's click) — NOT here.
    })

    // Zcash signing: ZcashSignPCZT (1300) announces how many transparent
    // outputs (1310), inputs (1306) and actions (1301) follow; each one sent
    // is a step of the progress bar the Zcash tab shows while the device works.
    const zcashSteps = { done: 0, total: 0 }
    const count = (m: any, snake: string) =>
      Number(m?.[snake] ?? m?.[snake.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] ?? 0) || 0
    const onStart = (e: any) => {
      if (e?.from_wallet) return
      zcashSteps.done = 0
      zcashSteps.total = count(e?.message, 'n_transparent_outputs') + count(e?.message, 'n_transparent_inputs') + count(e?.message, 'n_actions')
      this.emit('zcash-device-progress', { ...zcashSteps, phase: 'confirm' })
    }
    this.zcashProgressListeners = [['1300', onStart]]
    for (const [type, phase] of [['1310', 'output'], ['1306', 'input'], ['1301', 'action']] as const) {
      this.zcashProgressListeners.push([type, (e: any) => {
        if (e?.from_wallet || !zcashSteps.total) return
        zcashSteps.done = Math.min(zcashSteps.done + 1, zcashSteps.total)
        this.emit('zcash-device-progress', { ...zcashSteps, phase })
      }])
    }
    for (const [type, fn] of this.zcashProgressListeners) transport.on(type, fn)

    transport.on(String(core.Events.PASSPHRASE_REQUEST), () => {
      this.pinAwaitingResult = false
      if (this.pinUnlock?.wallet === this.wallet && this.pinUnlock?.abort.signal.aborted) {
        void this.cancelDevicePrompt().catch(() => {})
        return
      }
      console.log('[Engine] PASSPHRASE_REQUEST → emitting to UI')
      // Device has moved past PIN and now waits for passphrase — update derived
      // state immediately so the UI reflects what the device actually needs.
      // Without this, state stays 'needs_pin' and App.tsx's cleanup effect
      // dismisses the passphrase overlay before the user can interact with it.
      if (this.lastState !== 'needs_passphrase') {
        this.updateState('needs_passphrase')
      }
      this.emit('passphrase-request')
    })

    // CHARACTER_REQUEST — raw numeric event (80) contains wordPos/characterPos
    // The named "CHARACTER_REQUEST" event lacks this positional data
    transport.on("80", (event: any) => {
      this.pinAwaitingResult = false
      if (event.message) {
        const { wordPos, characterPos } = event.message
        console.log(`[Engine] CHARACTER_REQUEST → word=${wordPos} char=${characterPos}`)
        this.lastCharacterRequest = { wordPos: wordPos ?? 0, characterPos: characterPos ?? 0 }
        this.characterRequestSeq++
        this.emit('character-request', this.lastCharacterRequest)
      }
    })
  }

  /** Send the open PIN prompt again (see requestDeviceUnlock). */
  private replayPinPrompt(): void {
    if (this.pinPromptOpen && this.lastPinRequestType) this.emit('pin-request', { type: this.lastPinRequestType })
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  async start() {
    // OBSERVABILITY: log every JS↔native transition. The previous version of
    // this method had no log lines between fetchFirmwareManifest() and
    // syncState(), which meant a native crash anywhere in that window
    // (libusb segfault on getDeviceList, attach/detach handler registration
    // failure, etc.) was invisible — the synchronous log writer makes these
    // boundaries the actual ground truth for post-mortem.
    console.log('[Engine] start() begin — registering USB listeners')

    // Register USB listeners BEFORE any await — if fetchFirmwareManifest() hangs
    // or takes time, device attach/detach events during that window would be lost.
    try {
      usb.on('attach', (device) => {
        if (device.deviceDescriptor.idVendor !== KEEPKEY_VENDOR_ID) return
        if (this.usbDeviceCount !== undefined) this.usbDeviceCount++
        this.supportProductId = device.deviceDescriptor.idProduct
        this.supportConnectionEpoch++
        this.firstPairError = null
        this.supportEvents.record({type:'attach'})
        this.listedOnlyRetries = 0
        console.log('[Engine] KeepKey USB attached')
        // During recovery/verify, the device is already paired and the transport
        // is locked by the cipher session — don't touch state or trigger syncState.
        if (this.setupInProgress || this.verifyInProgress || this.wipeInProgress) return
        this.updateState('connected_unpaired')
        setTimeout(() => this.syncState(), ATTACH_DELAY_MS)
        // Backstop: WinUSB binding can outlast ATTACH_DELAY_MS on hubs/docks,
        // so keep re-probing until paired (or the grace window expires).
        this.startDiscoveryPoll()
      })

      usb.on('detach', (device) => {
        if (device.deviceDescriptor.idVendor !== KEEPKEY_VENDOR_ID) return
        this.usbGeneration++
        this.expiredButtonHandle = undefined
        this.timedOutPairHandles.delete(usbHandle(device))
        this.hidRecovery = undefined
        if (this.usbDeviceCount !== undefined) this.usbDeviceCount = Math.max(0, this.usbDeviceCount - 1)
        this.supportProductId = undefined
        this.lastMeasuredWaitSeconds = undefined
        this.supportConnectionEpoch++
        this.supportEvents.record({type:'detach'})
        // A software reconnect must never stand in for a requested replug.
        if (this.wipeOnReconnect && (!this.wipeDeferredHandle || device === this.wipeDeferredHandle)) {
          this.sawDetachSinceWipeDeferred = true
        }
        console.log('[Engine] KeepKey USB detached')
        this.idleUsbSkip = 0
        this.idleUsbBlocked = false
        this.discoveryResult = 'unavailable'
        this.clearRetry()
        // A replug power-cycles the KeepKey: no late reply survives it, and a
        // device that timed out before gets its automatic reopens back.
        this.resyncBeforePair = false
        this.reconnectBudget.reset()
        this.retryCount = 0 // a new plug-in gets the full pairing budget
        this.firstPairError = null
        // M1 fix: During firmware reboot, device disconnects/reconnects — don't
        // clear wallet state or emit disconnected (reboot poll handles reconnection)
        if (this.updatePhase === 'rebooting') {
          console.log('[Engine] Detach during reboot phase — physical unplug seen, reconnect can be trusted')
          // The user physically unplugged after the flash — a reconnect now means
          // a genuine power-cycle, so it's safe to re-pair (see the gate in syncState).
          this.sawDetachSinceFlash = true
          this.clearWallet()
          return
        }
        this.clearWallet()
        this.lastError = null
        // An unplug is a natural stop point for the post-attach discovery poll —
        // otherwise it keeps re-probing a now-absent device until the grace window.
        this.stopDiscoveryPoll()
        // Clear the Linux udev flag — otherwise getDeviceState() keeps reporting
        // "KeepKey detected, install rules" after the user has unplugged.
        this.linuxUdevPermissionDenied = false
        this.updateState('disconnected')
      })
      console.log('[Engine] USB listeners registered')
    } catch (err: any) {
      console.error('[Engine] FATAL: failed to register USB listeners:', err?.message || err)
      throw err
    }

    console.log('[Engine] calling fetchFirmwareManifest()')
    await this.fetchFirmwareManifest()
    console.log('[Engine] fetchFirmwareManifest() returned')

    // Device may already be plugged in.  If a KeepKey is present, give
    // libusb the same stabilisation window as the hot-plug attach handler
    // before calling pairRawDevice() — without it, the native addon can
    // SIGTRAP on macOS when the device is connected at launch.
    console.log('[Engine] calling usb.getDeviceList() (native)')
    let alreadyConnected = false
    try {
      const list = usb.getDeviceList()
      console.log(`[Engine] usb.getDeviceList() returned ${list.length} device(s)`)
      this.usbDeviceCount = list.filter(d => d.deviceDescriptor.idVendor === KEEPKEY_VENDOR_ID).length
      alreadyConnected = this.usbDeviceCount > 0
    } catch (err: any) {
      if (process.platform !== 'win32') throw err
      this.discoveryResult = 'list-error'
      console.warn('[Engine] Initial USB list failed, retrying during Windows discovery')
    }
    console.log(`[Engine] alreadyConnected=${alreadyConnected}`)
    if (alreadyConnected) {
      await new Promise(r => setTimeout(r, ATTACH_DELAY_MS))
    }
    console.log('[Engine] calling syncState()')
    await this.syncState()
    // If a device is present but not yet visible (slow WinUSB bind on Windows),
    // keep re-probing instead of waiting for another attach event.
    if (!this.wallet) this.startDiscoveryPoll()
    if (process.platform === 'win32' && !this.idleUsbTimer) {
      this.idleUsbTimer = setInterval(() => this.checkIdleUsb(), 5000)
      this.idleUsbTimer.unref()
    }
    console.log('[Engine] start() complete')
  }

  stop() {
    this.usbGeneration++
    if (this.idleUsbTimer) clearInterval(this.idleUsbTimer)
    this.idleUsbTimer = null
    clearTimeout(this.identityExpiry)
    this.lastFirmwareModeIdentity = undefined
    this.clearRetry()
    this.stopRebootPoll()
    this.stopDiscoveryPoll()
    usb.removeAllListeners('attach')
    usb.removeAllListeners('detach')
  }

  /** Never inside a REST request's store (device-gate.ts): what a state change starts
   *  (the PIN auto-prompt, seed checks, Pioneer) is Desktop's own work, not that request's. */
  private updateState(state: DeviceState) {
    restRequest.exit(() => this.applyState(state))
  }

  private applyState(state: DeviceState) {
    const previousState = this.lastState
    if (previousState !== state) this.supportEvents.record({type:'state',from:previousState,to:state})
    this.lastState = state
    if (state !== 'connected_unpaired' && state !== 'error') this.usbNeedsReplug = false
    const id = this.cachedFeatures?.deviceId
    if (id && (state === 'ready' || state === 'needs_passphrase' || state === 'needs_init')) {
      clearPinHistory(id)
      if (state === 'needs_init' && this.cachedFeatures.initialized === false && this.possibleWipeDevice === id) this.erasedDevice = id
      if (state !== 'needs_init') this.erasedDevice = undefined
      this.possibleWipeDevice = undefined
    }
    if (state === 'needs_passphrase' && previousState !== state) this.deviceOperations.invalidateQueued()
    if (!['ready', 'needs_pin', 'needs_passphrase'].includes(state)) this.deviceOperations.invalidate()
    if (state !== 'needs_pin') this.pinAwaitingResult = false
    if (state === 'ready') {
      this.wipeOnReconnect = null
      this.wipeDeferredWallet = null
      this.wipeDeferredHandle = undefined
    }
    console.log(`[Engine] State → ${state}`)

    // Reconnect detection: if the device reaches ready with a cached passphrase
    // but we didn't call sendPassphrase() this session, conservatively assume
    // hidden wallet BEFORE emitting state-change so getDeviceState() is accurate.
    // An async probe (probeReconnectPassphraseState) will reclassify to standard
    // wallet if the derived ETH address matches the stored seed identity.
    if (state === 'ready' && this.cachedFeatures?.passphraseProtection && this.cachedFeatures?.passphraseCached && !this.passphraseSetThisSession) {
      this.hiddenWalletActive = true
      console.log('[Engine] Reconnect with pre-cached passphrase — conservatively assuming hidden wallet (privacy)')
    }

    this.emit('state-change', this.getDeviceState())

    // Persist device snapshot for watch-only mode (fire-and-forget).
    // PRIVACY: Skip ALL persistent caching for passphrase wallets — writing
    // addresses, snapshots, or seed identity to disk leaks the hidden wallet.
    if (state === 'ready' && this.cachedFeatures) {
      // If we detected a reconnect with cached passphrase, probe to see if this
      // is actually the standard wallet (empty passphrase) by comparing the
      // derived ETH address against the stored seed identity.
      if (this.isPassphraseWallet && !this.passphraseSetThisSession) {
        this.probeReconnectPassphraseState()
          .catch(err => console.warn('[Engine] Passphrase probe failed (staying conservative):', err?.message))
      }

      if (this.isPassphraseWallet) {
        console.log('[Engine] Hidden wallet active — skipping device snapshot, seed identity (privacy)')
      } else if (this.isEmulator) {
        // Emulators get their own metadata table keyed by flash name so the
        // splash UI can show label / firmware / USD per wallet without
        // contaminating real-device snapshots. Synchronous write — a fire-
        // and-forget here would race rollback paths in create/import/load
        // that delete this metadata when verification fails.
        try {
          const features = this.cachedFeatures
          const fwVer = this.extractVersion(features)
          saveEmulatorWalletMeta(
            getActiveFlashName(),
            features.label || '',
            features.deviceId || '',
            fwVer,
            '',
          )
        } catch (e: any) {
          console.warn('[Engine] saveEmulatorWalletMeta failed:', e?.message)
        }
      } else {
        try {
          const deviceId = this.cachedFeatures.deviceId || 'unknown'
          const label = this.cachedFeatures.label || ''
          const fwVer = this.extractVersion(this.cachedFeatures)
          saveDeviceSnapshot(deviceId, label, fwVer, JSON.stringify(this.cachedFeatures))
          // Bitcoin-only firmware is seed-locked to BTC — it can't derive or hold
          // any other chain. Purge multi-chain balances cached from this device's
          // prior firmware, else the dashboard sums phantom balances (e.g. an ETH
          // address this firmware can't produce) into the "All Chains" total.
          if (deviceId !== 'unknown' && isBitcoinOnlyVariant(this.cachedFeatures.firmwareVariant)) {
            const removed = clearNonBitcoinBalances(deviceId)
            if (removed) console.log(`[Engine] btc-only ${deviceId}: purged ${removed} stale non-BTC cached balances`)
          }
        } catch { /* never block on cache failure */ }

        // Check if the seed changed since last session — emits 'seed-changed'
        // if the ETH primary address differs from what's stored.
        this.checkSeedIdentity()
          .catch(err => console.warn('[Engine] Seed identity check failed:', err?.message))
      }

      // Pre-cache wallet fingerprint so BIP-85 and other ops don't need
      // a separate btcGetAddress call (which can trigger BUTTON_REQUEST).
      // Skip for emulator — the first address call may fail with code 11
      // on stale/incompatible flash, and the fire-and-forget error can
      // leave the transport in a bad state for subsequent REST calls.
      // Note: fingerprint is in-memory only (not persisted), so it's safe
      // for passphrase wallets — it's cleared on disconnect/passphrase change.
      if (!this.cachedFingerprint && this.activeTransport !== 'emulator') {
        this.getWalletFingerprint()
          .then(fp => console.log('[Engine] Fingerprint pre-cached:', fp.slice(0, 12) + '...'))
          .catch(err => console.warn('[Engine] Fingerprint pre-cache failed (will retry on demand):', err?.message || err))
      }
    }

    // Detecting a locked device is passive. Only an explicit unlock or an
    // intentional device operation may ask for a PIN/passphrase. A deferred
    // wipe remains explicit intent and must run on its requested replug.
    const connection = this.wallet
    if (state === 'needs_pin' && !this.wipeInProgress && this.wipeOnReconnect && connection !== this.wipeDeferredWallet && !this.unlockRequest) {
      const sameDevice = this.wipeOnReconnect === this.cachedFeatures?.deviceId
      if (!sameDevice) this.cancelDeferredWipe()
      else if (this.sawDetachSinceWipeDeferred) setTimeout(() => {
        if (this.wallet !== connection || !this.wipeOnReconnect || this.wipeInProgress || this.lastState !== 'needs_pin') return
        if (this.wipeOnReconnect !== this.cachedFeatures?.deviceId) return
        this.wipeOnReconnect = null
        this.wipeDeferredWallet = null
        this.wipeDeferredHandle = undefined
        const wipe = this.wipeDevice()
        this.emit('state-change', this.getDeviceState())
        void wipe.catch(err => console.warn('[Engine] Wipe after replug failed:', err?.message))
          .finally(() => { if (this.wallet === connection) this.emit('state-change', this.getDeviceState()) })
      }, 0)
    }
    if (state === 'needs_pin' && this.updatePhase === 'rebooting') {
      this.unlockReadyAfter = Date.now() + 2000
      this.updatePhase = 'idle'
      this.emit('state-change', this.getDeviceState())
    }
  }

  // ── Firmware Manifest ──────────────────────────────────────────────────

  setOfflineMode(value: boolean) {
    this.offlineMode = value
  }

  private async fetchFirmwareManifest() {
    // Always load bundled manifest first — guaranteed to exist, ships inside signed DMG.
    const bundled = this.loadBundledManifest()
    this.supportManifest = bundled ? 'bundled' : 'fallback'
    if (this.offlineMode) {
      console.log('[Engine] Offline mode — using bundled firmware manifest without a network request')
      this.manifest = this.mergeManifests(bundled, null)
      this.applyChannel()
      return
    }
    // Try remote — newer versions may exist between vault releases.
    let remote: FirmwareManifest | null = null
    try {
      const res = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(10000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const parsed = await res.json()
      if (!this.isValidManifest(parsed)) {
        throw new Error('remote manifest failed schema validation')
      }
      this.supportManifest = 'remote'
      remote = parsed
    } catch (err: any) {
      console.warn('[Engine] Remote manifest fetch failed, using bundled only:', err.message)
    }

    console.log('[Engine] fetchFirmwareManifest: calling mergeManifests')
    this.manifest = this.mergeManifests(bundled, remote)
    console.log('[Engine] fetchFirmwareManifest: mergeManifests returned, calling applyChannel')
    this.applyChannel()
    console.log('[Engine] fetchFirmwareManifest: applyChannel returned, fetchFirmwareManifest complete')
  }

  /**
   * Validate a manifest has the minimum required shape. Returns true if valid,
   * false otherwise. Prevents garbage input from causing downstream crashes.
   */
  private isValidManifest(m: any): m is FirmwareManifest {
    const isRef = (r: any) => typeof r?.version === 'string' && typeof r?.url === 'string' && typeof r?.hash === 'string'
    const isEntry = (e: any) => e
      && isRef(e.firmware)
      && isRef(e.bootloader)
      && (e.firmwareBitcoinOnly === undefined || isRef(e.firmwareBitcoinOnly))
    return !!(m && isEntry(m.latest) && (m.beta === undefined || isEntry(m.beta)))
  }

  /** Read the bundled manifest from disk. Returns null if missing or malformed. */
  private loadBundledManifest(): FirmwareManifest | null {
    try {
      const manifestPath = path.join(getBundledFirmwareDir(), 'releases.json')
      if (!existsSync(manifestPath)) {
        console.warn(`[Engine] No bundled manifest at ${manifestPath}`)
        return null
      }
      const raw = readFileSync(manifestPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!this.isValidManifest(parsed)) {
        console.warn('[Engine] Bundled manifest failed schema validation — ignoring')
        return null
      }
      console.log(`[Engine] Loaded bundled manifest: latest=${parsed.latest?.firmware?.version} beta=${parsed.beta?.firmware?.version ?? '(none)'}`)
      return parsed
    } catch (err: any) {
      console.warn('[Engine] Failed to load bundled manifest:', err.message)
      return null
    }
  }

  /**
   * Merge bundled + remote manifests. For each channel (latest, beta), pick the
   * entry with the higher version. Hashes are preserved from whichever entry
   * won — so when we download the binary, it verifies against the matching hash.
   *
   * Trust rule: if remote has a strictly newer version, trust the remote hash
   * for that new binary (we'll verify on download). If bundled has >= version,
   * trust bundled (it's inside the Apple-signed DMG).
   */
  private mergeManifests(bundled: FirmwareManifest | null, remote: FirmwareManifest | null): FirmwareManifest | null {
    const merged = mergeManifests(bundled, remote)
    if (merged && bundled && remote) console.log(`[Engine] Merged manifest: latest=${merged.latest.firmware.version} beta=${merged.beta?.firmware.version ?? '(none)'} btc=${merged.latest.firmwareBitcoinOnly?.version ?? '(none)'}`)
    return merged
  }

  /** Return the active channel entry (beta when alpha opt-in, else latest). */
  private bundledImagesCache?: Map<string, BundledImage>
  /** Bundled release images by full-file hash, signatures checked once. */
  private bundledImages(): Map<string, BundledImage> {
    return this.bundledImagesCache ??= scanBundledImages(getBundledFirmwareDir())
  }

  /** Signature status of a release Desktop would install. Undefined unless the
   *  file ships in the bundle: a download is checked when it is fetched, not here. */
  private installTarget(ref?: { version: string; url: string }): { version: string; signed: boolean } | undefined {
    if (!ref) return undefined
    for (const image of this.bundledImages().values()) {
      if (image.relPath === ref.url) return { version: ref.version, signed: image.signed }
    }
    return undefined
  }

  private getChannelEntry(): FirmwareManifest['latest'] | null {
    if (!this.manifest) return null
    if (this.alphaFirmware && this.manifest.beta) return this.manifest.beta
    return this.manifest.latest
  }

  /**
   * Resolve a manifest URL (relative path) to either a local bundled file or
   * an HTTPS URL. Bundled files preferred when present (offline + pre-verified
   * via DMG signature).
   */
  private resolveBinarySource(relativeUrl: string): { kind: 'file'; path: string } | { kind: 'http'; url: string } {
    // Bundled URLs are always relative paths like "v7.14.0/firmware.keepkey.bin"
    const bundledPath = path.join(getBundledFirmwareDir(), relativeUrl)
    if (existsSync(bundledPath)) {
      return { kind: 'file', path: bundledPath }
    }
    const httpUrl = new URL(relativeUrl, MANIFEST_URL.replace('releases.json', '')).toString()
    return { kind: 'http', url: httpUrl }
  }

  /** Read a binary from bundled file or fetch over HTTPS. */
  private async loadBinary(relativeUrl: string): Promise<Buffer> {
    const source = this.resolveBinarySource(relativeUrl)
    if (source.kind === 'file') {
      console.log(`[Engine] Loading firmware from bundle: ${relativeUrl}`)
      return Buffer.from(readFileSync(source.path))
    }
    console.log(`[Engine] Downloading firmware: ${source.url}`)
    const response = await fetch(source.url)
    if (!response.ok) throw new Error(`Failed to download ${relativeUrl}: ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  }

  /** Recompute latestFirmware/latestBootloader from the manifest + current channel. */
  private applyChannel() {
    console.log('[Engine] applyChannel: enter')
    const channel = this.getChannelEntry()
    console.log(`[Engine] applyChannel: getChannelEntry returned ${channel ? 'channel' : 'null'}`)
    if (!channel) {
      console.warn('[Engine] applyChannel: no channel entry — manifest may be missing latest/beta. Returning early.')
      return
    }
    console.log(`[Engine] applyChannel: channel.firmware.version=${channel.firmware?.version} channel.bootloader.version=${channel.bootloader?.version}`)
    this.latestFirmware = channel.firmware.version.replace(/^v/, '')
    this.latestBootloader = channel.bootloader.version.replace(/^v/, '')
    const channelName = this.alphaFirmware && this.manifest?.beta ? 'beta' : 'latest'
    console.log(`[Engine] Firmware manifest (${channelName}): fw=${this.latestFirmware} bl=${this.latestBootloader}`)
    // If alpha is on but beta == latest (or beta missing), the toggle has no effect.
    if (this.alphaFirmware && this.manifest) {
      const betaFw = this.manifest.beta?.firmware?.version
      const latestFw = this.manifest.latest?.firmware?.version
      if (!betaFw || betaFw === latestFw) {
        console.warn(`[Engine] Alpha firmware ON but beta channel == latest (${latestFw}) — toggle has no effect until beta publishes newer version`)
      }
    }
  }

  /** Toggle alpha firmware channel. Caller should invoke syncState() to refresh device state. */
  setAlphaFirmware(enabled: boolean) {
    if (this.alphaFirmware === enabled) return
    this.alphaFirmware = enabled
    this.applyChannel()
  }

  /**
   * Verify device firmware/bootloader against known-good hashes.
   *
   * Firmware: the device reports SHA-256(meta_descriptor + app_code), which
   * equals the full-file SHA-256 of the released .bin, and because the meta
   * descriptor covers the signature slots that hash pins the exact signed
   * artifact. It is looked up in ONDEVICE_FIRMWARE_HASHES, which is compiled
   * into this bundle, so a compromised update server cannot rewrite it.
   *
   * This replaced a version-STRING check against the manifest. That check
   * asked the device what version it was and believed the answer, so any
   * modified firmware reporting "7.14.1" was marked verified. Do not
   * reintroduce it: manifest.hashes.firmware holds payload-only hashes (the
   * .bin minus its 256-byte KPKY header) and cannot be compared to what the
   * device reports.
   *
   * SCOPE: corroboration, not proof. The running firmware self-reports this
   * hash, so a hostile firmware can report anything. What actually refuses to
   * boot unsigned firmware is the bootloader's signatures_ok(), on the device,
   * every power-on. Bootloader hashes are looked up in the manifest, which
   * does carry on-device bootloader hashes.
   */
  private verifyHashes(features: any): {
    firmwareHash?: string
    bootloaderHash?: string
    firmwareVerified?: boolean
    bootloaderVerified?: boolean
    firmwareRelease?: string
    bootloaderRelease?: string
    firmwareSignaturesVerified?: boolean
  } {
    const fwHash = base64ToHex(features?.firmwareHash)
    const blHash = base64ToHex(features?.bootloaderHash)

    let firmwareVerified: boolean | undefined
    let bootloaderVerified: boolean | undefined

    // Left undefined when the device reports no hash — firmware too old to
    // send one is "unknown", never "verified". Fail closed on a missing field.
    const firmwareRelease = resolveOndeviceFirmwareVersion(fwHash) ?? undefined
    if (fwHash) {
      // The table also carries unsigned in-house builds (v7.14.0-zcash, ...)
      // so recognising a hash is not the same as it being an official release.
      firmwareVerified = !!firmwareRelease && OFFICIAL_RELEASE_TAG.test(firmwareRelease)
    }

    let bootloaderRelease: string | undefined
    if (blHash && this.manifest?.hashes) {
      bootloaderRelease = this.manifest.hashes.bootloader?.[blHash]
      bootloaderVerified = !!bootloaderRelease
    }

    // The device hash is the full-file hash, so a bundled match names the exact
    // file — and that file's signatures are checkable here.
    const firmwareSignaturesVerified = fwHash && this.bundledImages().get(fwHash)?.signed === true ? true : undefined

    return { firmwareHash: fwHash, bootloaderHash: blHash, firmwareVerified, bootloaderVerified, firmwareRelease, bootloaderRelease, firmwareSignaturesVerified }
  }

  // ── State Sync (called on USB attach + startup) ────────────────────────

  async syncState() {
    if (this.syncing) return
    // Only Retry or a new USB attachment should restart an exhausted recovery.
    if (this.lastState === 'error' && this.lastError === DEVICE_UNRESPONSIVE_MESSAGE) return
    // Recovery/verify owns the transport — a concurrent getFeatures() would
    // corrupt the CHARACTER_REQUEST / CharacterAck message flow (the device
    // receives GetFeatures instead of the next CharacterAck, garbling the
    // decoded word and triggering "Word not found in BIP39 wordlist").
    // A wipe confirmation breaks on any other message (device-wipe.ts).
    if (this.setupInProgress || this.verifyInProgress || this.wipeInProgress) return

    // Post-flash reconnect gate: after a firmware/bootloader flash the device must
    // be physically unplugged and replugged before we trust it. Re-pairing to the
    // still-connected, non-power-cycled device binds a stale session that reads
    // features fine but fails at signing — leaving the user stranded mid-send with
    // a cryptic error. Until a real detach is seen, leave the device alone and let
    // the reboot poll keep waiting (the UI shows manual unplug/replug guidance).
    if (this.updatePhase === 'rebooting' && !this.sawDetachSinceFlash) {
      return
    }

    this.syncing = true

    try {
      // The timeout watcher can retire this wallet while getFeatures is
      // pending. Its retry timer (or exhausted budget) owns the next attempt.
      if (this.wallet && this.updatePhase === 'idle') {
        const wallet = this.wallet
        if (this.promptPinActive || this.wipeOnReconnect || awaitingInput(wallet.transport)) return
        try {
          const features = await wallet.getFeatures(true)
          if (this.wallet !== wallet) return
          this.cachedFeatures = features
          const newState = this.deriveState(this.cachedFeatures)
          if (newState !== this.lastState) {
            this.updateState(newState)
          }
          return
        } catch (err) {
          if (this.wallet !== wallet) return
          console.warn('[Engine] Lost connection to wallet:', err)
          this.clearWallet()
        }
      }

      // Try to pair via WebUSB then HID
      const generation = this.usbGeneration
      const result = await this.initializeWallet()
      if (generation !== this.usbGeneration) return

      // Linux only: detect "device on the bus, but the OS won't let us open it"
      // → udev rules are missing. Two signals, OR'd:
      //   1. permissionDenied: pairRawDevice() threw LIBUSB_ERROR_ACCESS / EACCES.
      //      Primary signal — fires when enumeration succeeds (so usbDetected is
      //      true) but the open() call inside pairRawDevice() is rejected.
      //   2. keepKeyOnBus && !usbDetected: libusb sees the device but neither
      //      adapter's getDevice() returned anything. Backstop for adapters
      //      that swallow access errors during enumeration.
      // Cleared on any successful pair (early return paths above).
      // Track transitions so we can force a state-change emit when the flag
      // flips while the device-state itself stays "disconnected" — without
      // this the UI never learns the udev rule is missing.
      if (this.keepKeyOnBus !== result.keepKeyOnBus) this.supportConnectionEpoch++
      this.keepKeyOnBus = result.keepKeyOnBus
      // macOS lists a KeepKey that just came back a moment before it can be opened.
      // One look after the attach left Desktop "disconnected" until the next replug.
      if (process.platform === 'darwin' && result.keepKeyOnBus && !result.usbDetected && this.listedOnlyRetries++ < EngineController.MAX_DISCOVERY_POLLS) {
        setTimeout(() => { if (!this.wallet) void this.syncState() }, EngineController.DISCOVERY_POLL_MS)
      }
      const prevLinuxUdevDenied = this.linuxUdevPermissionDenied
      this.linuxUdevPermissionDenied =
        process.platform === 'linux' &&
        (result.permissionDenied || (result.keepKeyOnBus && !result.usbDetected))
      const linuxUdevFlagChanged = this.linuxUdevPermissionDenied !== prevLinuxUdevDenied

      if (result.wallet) {
        if (this.wallet !== result.wallet) this.supportConnectionEpoch++
        this.wallet = result.wallet
        this.retryCount = 0
        this.firstPairError = null
        this.stopDiscoveryPoll()
        this.attachTransportListeners()
        this.lastError = null
        try {
          // Use initialize() instead of getFeatures() — getFeatures() sends
          // GetFeatures which fails in bootloader mode with "Unknown message".
          // initialize() sends Initialize → Features and works in both modes.
          console.log('[Engine] Initializing device...')
          const features = await withTimeout<{ deviceId?: string }>(result.wallet.initialize(), PAIR_TIMEOUT_MS, 'initialize')
          if (this.wallet !== result.wallet) return
          if (result.recovery?.deviceId && features?.deviceId !== result.recovery.deviceId) {
            console.warn('[Engine] Device identity changed during USB recovery')
            this.clearWallet()
            this.stopRecovery()
            return
          }
          if (this.activeWebUsbHandle) this.timedOutPairHandles.delete(this.activeWebUsbHandle)
          if (this.activeTransport === 'hid') this.hidRecovery = undefined
          this.cachedFeatures = features
          const hashVerification = this.verifyHashes(this.cachedFeatures)
          console.log('[Engine] Features:', JSON.stringify({
            deviceId: this.cachedFeatures?.deviceId || '(empty)',
            initialized: this.cachedFeatures?.initialized ?? '(undefined)',
            firmwareVersion: this.extractVersion(this.cachedFeatures),
            bootloaderMode: this.cachedFeatures?.bootloaderMode,
            label: this.cachedFeatures?.label || '(none)',
            firmwareHash: hashVerification.firmwareHash,
            firmwareVerified: hashVerification.firmwareVerified,
            bootloaderHash: hashVerification.bootloaderHash,
            bootloaderVerified: hashVerification.bootloaderVerified,
          }))
          // Device reconnected after firmware/bootloader flash — stop polling
          if (this.updatePhase === 'rebooting') {
            console.log('[Engine] Device reconnected after reboot, clearing reboot phase')
            this.updatePhase = 'idle'
            this.stopRebootPoll()
          }
          this.updateState(this.deriveState(this.cachedFeatures))
        } catch (err) {
          // A timeout watcher or detach may already have retired this wallet.
          // Do not replace its recovery state or invalidate the new connection.
          if (this.wallet !== result.wallet) return
          console.error('[Engine] Failed to get features after pairing:', err)
          this.clearWallet()
          this.lastError = `${DEVICE_READ_FAILED_PREFIX}${err}`
          this.updateState('error')
        }
      } else if (result.recoveryFailure) {
        // These retries belong to an established wallet. Never send them
        // through scheduleRetry's unlimited first-pair PIN countdown path.
        this.retryCount++
        this.firstPairError ??= result.error
        if (result.recoveryFailure === 'stop') this.stopRecovery(result.usbNeedsReplug)
        else this.scheduleRecovery()
      } else if (this.linuxUdevPermissionDenied) {
        // Linux udev block: enumeration sets result.usbDetected=true even
        // when pairRawDevice() failed with EACCES, which would otherwise
        // route us into the connected_unpaired+error branch below — and
        // App.tsx renders that as the DeviceClaimedDialog, not the splash
        // with LinuxUdevWarning. Treat it as disconnected instead so the
        // UI hits the splash branch and reads linuxUdevPermissionDenied
        // off DeviceStateInfo. updateState() always emits state-change,
        // so calling it when lastState is already 'disconnected' still
        // refreshes the flag for the renderer.
        this.lastError = null
        this.updateState('disconnected')
      } else if (result.usbDetected) {
        this.usbNeedsReplug = !!result.usbNeedsReplug
        this.lastError = result.error || 'Device detected but cannot be claimed'
        console.warn(`[Engine] Device seen but not paired: ${this.lastError}`)
        this.updateState('connected_unpaired')
      } else if (this.lastState !== 'disconnected') {
        // During reboot phase, device is expected to be absent — don't emit
        // 'disconnected' which would cause unnecessary state churn in the UI.
        // The detach handler already suppresses for the USB event; this covers
        // the rebootPoll → syncState() path.
        if (this.updatePhase === 'rebooting') {
          console.log('[Engine] syncState: no device during reboot phase — suppressing disconnected')
          return
        }
        this.lastError = null
        this.updateState('disconnected')
      } else if (linuxUdevFlagChanged) {
        // No state transition (still disconnected), but the udev-permission flag
        // flipped — push a state-change so the UI can render or clear the
        // Linux udev warning.
        console.log(`[Engine] linuxUdevPermissionDenied → ${this.linuxUdevPermissionDenied}`)
        this.emit('state-change', this.getDeviceState())
      }
    } catch (err) {
      console.error('[Engine] syncState error:', err)
    } finally {
      this.syncing = false
      // Auto-retry when device is claimed — other app may release it
      if (this.lastState === 'connected_unpaired' && this.lastError && !this.retryTimer) {
        this.scheduleRetry()
      }
    }
  }

  private scheduleRetry() {
    this.clearRetry()
    this.retryCount++
    if (this.retryCount === 1) this.firstPairError = this.lastError
    // A KeepKey counting down after wrong PINs reads no USB until the wait ends
    // (2^fails s, 1024 s at 10). Pairing times out the whole time; a replug would
    // start the wait again, so keep retrying until it answers. Only a pairing
    // timeout: a stuck handle ("not responding. Unplug…") needs the replug.
    const countingDown = isPairTimeout(this.lastError)
    if (this.retryCount > EngineController.MAX_PAIR_RETRIES && !countingDown) {
      console.error(`[Engine] Pairing failed after ${this.retryCount} retries (~2 min) — giving up`)
      this.lastError = `${PAIR_GAVE_UP_MESSAGE} First error: ${this.firstPairError ?? this.lastError}`
      this.updateState('error')
      return
    }
    console.log(`[Engine] Will retry pairing in ${CLAIMED_RETRY_MS / 1000}s... (attempt ${this.retryCount}${countingDown ? ', KeepKey not answering, no limit' : `/${EngineController.MAX_PAIR_RETRIES}`})`)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.syncState()
    }, CLAIMED_RETRY_MS)
  }

  private clearRetry() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  /**
   * hdwallet quarantined this transport: it will never answer again. Retire it and
   * reopen the device, a bounded number of times, rather than keep a dead connection
   * "ready" (device-timeout.ts). Leaving 'ready' also stops wallet watch and the seed
   * fingerprint from asking it. Flows that own the device handle their own timeouts.
   */
  private handleTransportTimeout(transport: unknown, info: TransportTimeoutInfo) {
    if (this.wallet?.transport !== transport) return
    this.supportEvents.record({type:'timeout'})
    if (this.isEmulator) return
    console.warn(`[Engine] KeepKey stopped answering — last request sent: ${info.request ?? 'none'} (${info.message})`)
    if (this.activeUsbStats?.phase) {
      console.warn('[Engine] Last WebUSB transfer', JSON.stringify(this.activeUsbStats))
    }
    // Whoever pairs next, now or after a manual retry, drains the late reply first.
    this.resyncBeforePair = true
    const handle = this.activeWebUsbHandle
    if (handle && !this.timedOutPairHandles.has(handle)) this.timedOutPairHandles.set(handle, { error: info.message })
    if (this.setupInProgress || this.verifyInProgress || this.wipeInProgress || this.wipeOnReconnect || this.updatePhase !== 'idle') return
    // Unlock owns the long PIN/passphrase wait. The subsequent status and
    // identity reads are ordinary requests on an already unlocked wallet.
    if (this.promptPinActive && info.request !== 'GETFEATURES' && !this.pinUnlock?.checkingIdentity) return
    if (this.cachedFeatures && !this.cachedFeatures.bootloaderMode && info.request !== 'INITIALIZE') {
      const idleStatus = info.request === 'GETFEATURES' && this.lastState === 'ready' &&
        !this.promptPinActive && !this.pinAwaitingResult && !this.exclusiveHolder &&
        !this.desktopOperation?.dispatched && !awaitingInput(this.wallet?.transport) && !!this.cachedFeatures.deviceId
      const session = { deviceId: this.cachedFeatures.deviceId, idleStatus, drainPending: !!handle && idleStatus }
      if (info.request === 'BUTTONACK' && this.lastState === 'ready' && !this.promptPinActive &&
          this.desktopOperation?.dispatched && !this.exclusiveHolder && !awaitingInput(this.wallet?.transport)) {
        this.expiredButtonHandle = handle
      }
      if (handle) this.timedOutPairHandles.set(handle, { error: info.message, session })
      else if (this.activeTransport === 'hid') this.hidRecovery = session
    }
    this.clearRetry()
    this.clearWallet()
    this.retryCount = 0
    this.firstPairError = null
    this.scheduleRecovery()
  }

  private stopRecovery(needsReplug = false) {
    this.expiredButtonHandle = undefined
    this.clearRetry()
    this.stopDiscoveryPoll()
    this.usbNeedsReplug = needsReplug
    this.lastError = DEVICE_UNRESPONSIVE_MESSAGE
    this.updateState('error')
  }

  private scheduleRecovery() {
    this.clearRetry()
    this.stopDiscoveryPoll()
    const reopen = this.reconnectBudget.take()
    this.supportEvents.record({type:'reconnect',remaining:this.reconnectBudget.remaining()})
    if (!reopen) {
      console.warn('[Engine] Automatic USB recovery exhausted — waiting for Retry or a replug')
      this.stopRecovery()
      return
    }
    const delay = this.timeoutReconnectDelayMs * 2 ** Math.min(this.retryCount, 2)
    console.log(`[Engine] Reopening the KeepKey connection in ${delay}ms`)
    this.lastError = DEVICE_RECONNECTING_MESSAGE
    this.updateState('connected_unpaired')
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.syncState()
    }, delay)
  }

  /** Open the device on its own handle, drain what the timed-out connection left, close it again. */
  private async resyncDevice(adapter: any, device: any, label: string, session?: InterruptedSession, cancelExpiredButton = false) {
    const delegate = await adapter.getTransportDelegate(device)
    if (!delegate) throw new Error('Cannot resynchronize without a KeepKey transport')
    // WebUSB sessions track claim completion even if the deadline expires.
    if (label === 'WebUSB') await connectForResync(delegate, this.resyncTimeoutMs)
    else await delegate.connect()
    // resyncKeepKey retires a failed exchange itself.
    const discarded = await resyncKeepKey(delegate, {
      timeoutMs: this.resyncTimeoutMs,
      // Discovery can select a second KeepKey. Only the original WebUSB
      // handle owns an abandoned prompt. HID has no stable handle here.
      cancelPrompts: label === 'WebUSB' && !!session && !session.idleStatus,
      cancelExpiredButton,
    })
    await disconnectAfterResync(delegate)
    console.log(`[Engine] ${label} connection back in step with the KeepKey (${discarded} late repl${discarded === 1 ? 'y' : 'ies'} discarded)`)
    this.resyncBeforePair = false
  }

  /** Force a fresh pairing attempt — clears stale state and resets retry counter. */
  async retryConnect() {
    // A software retry must not replace a user prompt or count as a wipe replug.
    if (this.wipeOnReconnect || this.wipeInProgress || this.promptPinActive || this.setupInProgress ||
        this.verifyInProgress || this.updatePhase !== 'idle' || awaitingInput(this.wallet?.transport)) return
    // syncState publishes the wallet before Initialize receives Features.
    // Closing it mid-read can leave a pending WebUSB transfer until replug.
    if (this.syncing) {
      console.log('[Engine] Retry skipped — device sync already in progress')
      return
    }
    console.log('[Engine] Manual retry requested — clearing state and reconnecting')
    this.expiredButtonHandle = undefined
    this.clearRetry()
    this.retryCount = 0
    this.firstPairError = null
    this.reconnectBudget.reset()
    this.clearWallet()
    this.lastError = null
    this.updateState('disconnected')
    // Small delay to let USB settle after state reset
    await new Promise(r => setTimeout(r, 500))
    await this.syncState()
  }

  /**
   * Start polling syncState() every 5s while updatePhase === 'rebooting'.
   * On Windows 10, usb.on('attach') may not fire after a device reboot,
   * so this ensures the device is re-detected via periodic scanning.
   * The existing `syncing` guard prevents concurrent runs.
   */
  private rebootPollCount = 0
  private static readonly MAX_REBOOT_POLLS = 60 // 60 × 5s = 5 minutes max

  private startRebootPoll() {
    this.stopRebootPoll()
    this.rebootPollCount = 0
    console.log('[Engine] Starting reboot poll (5s interval, max 5 min)')
    this.rebootPollTimer = setInterval(() => {
      if (this.updatePhase !== 'rebooting') {
        console.log('[Engine] Reboot poll: updatePhase is no longer rebooting, stopping')
        this.stopRebootPoll()
        return
      }
      this.rebootPollCount++
      if (this.rebootPollCount >= EngineController.MAX_REBOOT_POLLS) {
        console.warn('[Engine] Reboot poll: max attempts reached (5 min), stopping')
        this.idleUsbBlocked = !this.sawDetachSinceFlash
        this.updatePhase = 'idle'
        this.stopRebootPoll()
        this.updateState('disconnected')
        return
      }
      if (this.rebootPollCount % 6 === 0) console.log(`[Engine] Reboot poll ${this.rebootPollCount}/${EngineController.MAX_REBOOT_POLLS}: calling syncState()`)
      // Confirm the physical power-cycle even when the detach event never fires
      // (Windows attach/detach are unreliable after a reboot — the whole reason
      // this poll exists). Watch the raw bus: once the KeepKey is absent, a later
      // reconnect is a genuine power-cycle and syncState's gate may re-pair it.
      // Until then the device is still the stale post-flash session — leave it.
      if (!this.sawDetachSinceFlash) {
        try {
          const present = usb.getDeviceList().some(d => d.deviceDescriptor.idVendor === KEEPKEY_VENDOR_ID)
          if (!present) {
            console.log('[Engine] Reboot poll: device absent from bus — power-cycle confirmed')
            this.sawDetachSinceFlash = true
          }
        } catch (err: any) {
          console.warn('[Engine] Reboot poll: getDeviceList() failed:', err?.message || err)
        }
      }
      this.syncState()
    }, 5000)
  }

  private stopRebootPoll() {
    if (this.rebootPollTimer) {
      clearInterval(this.rebootPollTimer)
      this.rebootPollTimer = null
    }
  }

  // Windows notifications can precede libusb visibility. No second event is
  // guaranteed. While disconnected, only run full discovery for a listed wallet.
  private checkIdleUsb() {
    if (this.wallet || this.syncing || this.lastState !== 'disconnected' || this.retryTimer ||
        this.discoveryPollTimer || this.updatePhase !== 'idle' || this.setupInProgress ||
        this.verifyInProgress || this.wipeInProgress || this.promptPinActive ||
        this.connectingEmulator || this.isEmulator || this.idleUsbBlocked) return
    let present: boolean
    try {
      present = usb.getDeviceList().some(({ deviceDescriptor: d }) =>
        d.idVendor === KEEPKEY_VENDOR_ID && (d.idProduct === 1 || d.idProduct === 2))
    } catch {
      this.discoveryResult = 'list-error'
      return
    }
    if (!present) {
      this.idleUsbSkip = 0
      return
    }
    // A persistent driver failure must not cause pairing churn. Retry once
    // per 30s while continuously listed, immediately after an observed absence.
    if (this.idleUsbSkip > 0) {
      this.idleUsbSkip--
      return
    }
    this.idleUsbSkip = 5
    void this.syncState()
  }

  /**
   * Bounded poll that re-runs syncState() after a USB attach so a device whose
   * WinUSB interface binds slower than ATTACH_DELAY_MS (composite device behind
   * a hub/dock on Windows) is still detected without an app restart. The single
   * post-attach syncState() otherwise sees nothing — the device is invisible to
   * libusb until WinUSB binds — lands in the `disconnected` branch with no
   * lastError, and never re-probes (scheduleRetry only arms on
   * connected_unpaired + lastError). Self-stops once paired or after the grace
   * window. The existing `syncing` guard prevents concurrent runs.
   * See docs/WINDOWS-USB-AUDIT.md (Cause A) and docs/WINDOWS-USB-FIX-PLAN.md (FIX-1).
   *
   * Windows always; Linux only while a KeepKey is on the bus but not paired (see
   * pollsForDevice). macOS and device-less Linux startups skip ~18s of enumeration.
   */
  private startDiscoveryPoll() {
    if (!pollsForDevice(process.platform, this.keepKeyOnBus)) return
    if (this.discoveryPollTimer) {
      if (process.platform === 'win32') this.discoveryPollCount = 0
      return
    }
    this.discoveryPollCount = 0
    console.log('[Engine] Starting discovery poll (1.5s interval, ~18s grace)')
    this.discoveryPollTimer = setInterval(() => {
      // Stop if we've paired or another phase has taken over the transport.
      if (this.wallet || this.updatePhase !== 'idle' || this.setupInProgress || this.verifyInProgress || this.wipeInProgress || this.connectingEmulator || this.promptPinActive) {
        this.stopDiscoveryPoll()
        return
      }
      this.discoveryPollCount++
      if (this.discoveryPollCount > EngineController.MAX_DISCOVERY_POLLS) {
        console.log('[Engine] Discovery poll: grace window elapsed, stopping')
        this.stopDiscoveryPoll()
        return
      }
      this.syncState()
    }, EngineController.DISCOVERY_POLL_MS)
  }

  private stopDiscoveryPoll() {
    if (this.discoveryPollTimer) {
      clearInterval(this.discoveryPollTimer)
      this.discoveryPollTimer = null
    }
  }

  // ── Dual-Transport Wallet Init (Desktop Pattern) ─────────────────────
  //
  // Uses getDevice() + pairRawDevice() instead of getDevices() + pairDevice().
  // getDevice() calls requestDevice() which scans the USB bus directly.
  // getDevices() only returns previously-granted devices (empty on first run).

  private async initializeWallet(): Promise<{
    wallet: any | undefined
    recovery?: InterruptedSession
    recoveryFailure?: 'retry' | 'stop'
    usbDetected: boolean
    usbNeedsReplug?: boolean
    /** True when libusb sees a KeepKey on the bus (vendor 0x2B24) regardless of
     *  whether we could open it. Used on Linux to distinguish "no device plugged
     *  in" from "device plugged in but we can't talk to it" (udev rules). */
    keepKeyOnBus: boolean
    /** True when an adapter enumerated the device but pairRawDevice() failed
     *  with a permission/access error (LIBUSB_ERROR_ACCESS / EACCES). On Linux
     *  this is the canonical "udev rules missing" signal — usbDetected alone
     *  is not enough, since it gets set on enumeration *before* the failed open. */
    permissionDenied: boolean
    error: string | null
  }> {
    const generation = this.usbGeneration
    const expiredButton = this.expiredButtonHandle
    this.expiredButtonHandle = undefined
    let usbDetected = false
    let usbNeedsReplug = false
    let permissionDenied = false
    let lastError: string | null = null
    const isPermissionError = (msg: string | null) =>
      /LIBUSB_ERROR_ACCESS|EACCES|permission denied/i.test(msg ?? '')

    // Snapshot the USB bus before trying to open the device. libusb's
    // getDeviceList() reads /sys/bus/usb and works for unprivileged users —
    // it's the actual open() that needs udev permissions on Linux.
    let listFailed = false
    let keepKeyOnBus = false
    try {
      const keepKeys = usb.getDeviceList().filter(d => d.deviceDescriptor.idVendor === KEEPKEY_VENDOR_ID)
      this.usbDeviceCount = keepKeys.length
      this.supportProductId = keepKeys.length === 1 ? keepKeys[0].deviceDescriptor.idProduct : undefined
      keepKeyOnBus = this.usbDeviceCount > 0
    } catch (err: any) {
      listFailed = true
      console.warn('[Engine] initializeWallet: getDeviceList() threw:', err?.message || err)
    }

    // Clear stale keyring entries before attempting to pair — without this,
    // a previous failed pairing leaves the transport in "opened" state and
    // WebUSB rejects with "cannot connect an already-connected connection".
    try { await this.keyring.removeAll() } catch (_) {}

    // Try WebUSB first (modern firmware, PID 0x0002)
    console.log('[Engine] Scanning for WebUSB device...')
    try {
      const webUsbDevice = await this.webUsbAdapter.getDevice().catch((err: any) => {
        if (process.platform === 'win32' && isPermissionError(err?.message || '')) permissionDenied = true
        console.log('[Engine] WebUSB getDevice() returned nothing:', err?.message || 'no device')
        return undefined
      })
      if (webUsbDevice) {
        usbDetected = true
        // Tell UI we found it before the potentially-hanging pair call
        if (this.lastState === 'disconnected') {
          this.updateState('connected_unpaired')
        }
        // A previous wallet dropped with a transfer still pending leaves this
        // (cached) device half-open; release it or pairing loops forever.
        const handle = usbHandle(webUsbDevice)
        const pending = this.timedOutPairHandles.get(handle)
        const recovery = pending?.session
        let stop = false
        // Join any disconnect already started by hdwallet, including a native
        // cancellation whose completion callback has not arrived yet.
        await forceReleaseWebUsb(webUsbDevice)
        if (isUnreleasable(webUsbDevice)) {
          // Release failed (now or on an earlier retry). Touching this handle
          // again crashed the app, so wait for the user to replug instead.
          usbNeedsReplug = true
          lastError = pending?.error ?? 'Your KeepKey is not responding. Unplug it and plug it back in.'
          console.warn('[Engine] WebUSB device stuck — waiting for a replug')
        } else {
          console.log('[Engine] WebUSB device found, attempting pairRawDevice...')
          try {
            if (generation !== this.usbGeneration) throw new Error('USB connection changed')
            if (recovery?.drainPending && 'getEndpoint' in webUsbDevice) {
              // A multi-packet Features reply can hold up the next OUT. Only
              // read on the original idle handle, never on another device.
              const drain = await this.webUsbAdapter.getTransportDelegate(webUsbSession(webUsbDevice))
              if (!drain) throw new Error('No WebUSB recovery delegate')
              await connectForResync(drain, this.resyncTimeoutMs)
              const result = await drainKeepKeyReplies(drain)
              console.log('[Engine] WebUSB passive drain', JSON.stringify(result))
              if (!await forceReleaseWebUsb(webUsbDevice) || result.prompt || result.limitReached) {
                stop = true
                throw new Error('WebUSB passive drain could not safely continue')
              }
              recovery.drainPending = false
            }
            if (generation !== this.usbGeneration) throw new Error('USB connection changed')
            if (this.resyncBeforePair || pending) {
              const cancelExpiredButton = !!recovery && expiredButton === handle && !this.wipeOnReconnect &&
                !this.wipeInProgress && !this.setupInProgress && !this.verifyInProgress && this.updatePhase === 'idle'
              await this.resyncDevice(this.webUsbAdapter, webUsbSession(webUsbDevice), 'WebUSB', recovery, cancelExpiredButton)
              if (generation !== this.usbGeneration || isUnreleasable(webUsbDevice)) throw new Error('USB connection changed')
              if (!recovery) this.timedOutPairHandles.delete(handle)
            }
            const stats: UsbTransferStats = { reportsIn: 0, reportsOut: 0 }
            const wallet = await withTimeout(
              this.webUsbAdapter.pairRawDevice(webUsbSession(webUsbDevice, stats)),
              PAIR_TIMEOUT_MS,
              'WebUSB pairRawDevice'
            )
            if (generation !== this.usbGeneration) throw new Error('USB connection changed')
            if (wallet) {
              this.discoveryResult = 'paired'
              this.activeTransport = 'webusb'
              this.activeWebUsbHandle = handle
              this.activeUsbStats = stats
              this.supportEvents.record({type:'transport',transport:'webusb',result:'opened'})
              console.log('[Engine] Paired via WebUSB')
              return { wallet, usbDetected: true, keepKeyOnBus, permissionDenied: false, error: null, recovery }
            }
            throw new Error('WebUSB pairRawDevice returned no wallet')
          } catch (err: any) {
            lastError = pairingErrorMessage(err)
            if (err instanceof ResyncError) {
              // Only phase, timing, counts and allowlisted native error codes.
              console.warn('[Engine] WebUSB resync failed', JSON.stringify(err))
              stop = err.prompt
              // A late continuation can block the next OUT even after an
              // earlier empty drain. Only repeat the read for an idle status.
              if (recovery?.idleStatus && !stop && (err.stage === 'ping-out' || err.stage === 'continuation-in')) {
                recovery.drainPending = true
              }
            }
            this.supportEvents.record({type:'transport',transport:'webusb',result:'failed',error:reportError(lastError)})
            console.warn('[Engine] WebUSB pair failed:', lastError)
            // Close the raw USB device so its `opened` flag resets — without this,
            // the next retry sees opened=true and throws "already-connected".
            await forceReleaseWebUsb(webUsbDevice)
            usbNeedsReplug = isUnreleasable(webUsbDevice)
            if (generation !== this.usbGeneration) return { wallet: undefined, usbDetected, keepKeyOnBus, permissionDenied, error: null }
            if (lastError && isPairTimeout(lastError)) this.timedOutPairHandles.set(handle, { error: lastError, session: recovery })
            if (isPermissionError(lastError)) {
              permissionDenied = true
              console.warn('[Engine] WebUSB open denied (likely missing udev rules), trying HID...')
            }
          }
        }
        if ((recovery || stop) && !permissionDenied) {
          this.discoveryResult = 'pair-failed'
          return { wallet: undefined, usbDetected, keepKeyOnBus, permissionDenied, error: lastError, usbNeedsReplug,
            recoveryFailure: stop || usbNeedsReplug ? 'stop' : 'retry' }
        }
      }
    } catch (err: any) {
      console.warn('[Engine] WebUSB getDevice error:', err?.message || err)
    }

    // Fallback to HID (bootloader, legacy, or OS-blocked USB)
    console.log('[Engine] Scanning for HID device...')
    try {
      const hidDevice = await this.hidAdapter.getDevice().catch((err: any) => {
        if (process.platform === 'win32' && isPermissionError(err?.message || '')) permissionDenied = true
        console.log('[Engine] HID getDevice() returned nothing:', err?.message || 'no device')
        return undefined
      })
      if (hidDevice) {
        usbDetected = true
        if (this.lastState === 'disconnected') {
          this.updateState('connected_unpaired')
        }
        console.log('[Engine] HID device found, attempting pairRawDevice...')
        const recovery = this.hidRecovery
        try {
          if (this.resyncBeforePair || recovery) await this.resyncDevice(this.hidAdapter, hidDevice, 'HID', recovery)
          if (generation !== this.usbGeneration) throw new Error('USB connection changed')
          const wallet = await withTimeout(
            this.hidAdapter.pairRawDevice(hidDevice),
            PAIR_TIMEOUT_MS,
            'HID pairRawDevice'
          )
          if (wallet) {
            this.discoveryResult = 'paired'
            this.activeTransport = 'hid'
            this.supportEvents.record({type:'transport',transport:'hid',result:'opened'})
            console.log('[Engine] Paired via HID')
            return { wallet, usbDetected: true, keepKeyOnBus, permissionDenied: false, error: null, recovery }
          }
          console.warn('[Engine] HID pairRawDevice returned falsy')
        } catch (err: any) {
          lastError = pairingErrorMessage(err)
          this.supportEvents.record({type:'transport',transport:'hid',result:'failed',error:reportError(lastError)})
          console.warn('[Engine] HID pair failed:', lastError)
          if (err instanceof ResyncError) console.warn('[Engine] HID resync failed', JSON.stringify(err))
          if (isPermissionError(lastError)) {
            permissionDenied = true
            console.warn('[Engine] HID open denied (likely missing udev/hidraw rules)')
          } else if (recovery || (err instanceof ResyncError && err.prompt)) {
            this.discoveryResult = 'pair-failed'
            return { wallet: undefined, usbDetected, keepKeyOnBus, permissionDenied, error: lastError,
              recoveryFailure: err instanceof ResyncError && err.prompt ? 'stop' : 'retry' }
          }
        }
      }
    } catch (err: any) {
      console.warn('[Engine] HID getDevice error:', err?.message || err)
    }

    this.discoveryResult = permissionDenied ? 'access-denied' : usbDetected ? 'pair-failed' :
      listFailed ? 'list-error' : keepKeyOnBus ? 'listed-only' : 'no-match'
    console.log(`[Engine] initializeWallet done — usbDetected=${usbDetected}, keepKeyOnBus=${keepKeyOnBus}, permissionDenied=${permissionDenied}, error=${lastError}`)
    return { wallet: undefined, usbDetected, keepKeyOnBus, permissionDenied, error: lastError, ...(usbNeedsReplug && { usbNeedsReplug }) }
  }

  // ── Emulator Transport ────────────────────────────────────────────────

  /**
   * Run a firmware operation that requires button confirmations on the emulator.
   * Shared by loadDevice, wipe, applySettings, and auto-reload recovery.
   */
  async emuConfirmOp(fn: () => Promise<any>, _confirmCount = 2): Promise<any> {
    // Reactive auto-confirm: the dylib poll thread runs the firmware; each
    // ButtonRequest gets an immediate approve via emuGatedConfirm (auto mode).
    // confirmCount is legacy/ignored. Shared by loadDevice, wipe, applySettings,
    // and auto-reload recovery.
    const { emuGatedConfirm } = await import('./emulator-window')
    return emuGatedConfirm(fn, this.emuDelegate, { interactive: false })
  }

  /** Setup choices and PIN changes need the same visible buttons as signing.
   * Auto-confirm would decide questions such as "Create PIN?" for the user. */
  private async confirmDeviceSetup<T>(fn: () => Promise<T>, operation: string): Promise<T> {
    if (!this.isEmulator) return fn()
    const { emuInteractiveConfirm } = await import('./emulator-window')
    try {
      return await emuInteractiveConfirm(fn, { operation }, this.emuDelegate)
    } catch (err) {
      // Keep reset/recovery's cancellation classification when the visible
      // emulator Reject button supplied the firmware's negative decision.
      if (/rejected by user on emulator/i.test(extractErrorMessage(err))) {
        throw new Error('Action cancelled on emulator')
      }
      throw err
    }
  }

  /**
   * Connect the engine to the running emulator.
   * Creates an hdwallet adapter backed by FFI emuRead/emuWrite,
   * pairs it, and runs syncState to derive the UI phase (needs_init, ready, etc.).
   */
  async connectEmulator(): Promise<void> {
    console.log('[Engine] Connecting to emulator...')

    this.connectingEmulator = true
    try {
      this.clearWallet()
      const adapter = EmulatorKeepKeyAdapter.useKeyring(this.keyring)
      const device = await adapter.getDevice()
      const wallet = await adapter.pairRawDevice(device, true /* tryDebugLink */)

      if (!wallet) {
        throw new Error('pairRawDevice returned falsy')
      }

      this.wallet = wallet as any
      this.activeTransport = 'emulator'
      this.attachTransportListeners()
      this.lastError = null

      // Initialize — sends Initialize → Features (works for both fresh and configured devices)
      console.log('[Engine] Initializing emulator device...')
      this.cachedFeatures = await withTimeout(
        wallet.initialize(),
        PAIR_TIMEOUT_MS,
        'emulator initialize'
      )

      console.log('[Engine] Emulator features:', JSON.stringify({
        deviceId: this.cachedFeatures?.deviceId || '(empty)',
        initialized: this.cachedFeatures?.initialized ?? '(undefined)',
        firmwareVersion: this.extractVersion(this.cachedFeatures),
        label: this.cachedFeatures?.label || '(none)',
        pinProtection: this.cachedFeatures?.pinProtection,
        pinCached: this.cachedFeatures?.pinCached,
        passphraseProtection: this.cachedFeatures?.passphraseProtection,
        passphraseCached: this.cachedFeatures?.passphraseCached,
      }))

      const derivedState = this.deriveState(this.cachedFeatures)

      // Smoke-test: if state looks 'ready', verify the firmware can actually
      // derive keys.  After kkemu_init() with existing flash, the firmware may
      // need extra poll cycles before key derivation works.  The test harness
      // gets these naturally (loadSeed → drain → reconnect), but the app goes
      // straight from Initialize to key ops.
      //
      // Recovery: flush ring buffers, reconnect transport, re-initialize, retry.
      if (derivedState === 'ready') {
        // Captures the live m/44'/0'/0' BTC xpub from whichever probe succeeds,
        // so we can verify the running seed matches the saved mnemonic below.
        let liveBtcXpub: string | null = null
        try {
          liveBtcXpub = await this.probeBtcXpub()
          console.log('[Engine] Emulator smoke-test passed (key derivation OK)')
        } catch (probeErr: any) {
          console.warn('[Engine] Emulator smoke-test failed, flushing + reconnecting...', probeErr?.message || probeErr)
          // Flush stale ring-buffer data and let firmware settle
          const { flushRingBuffers } = await import('./emulator')
          flushRingBuffers()

          // Reconnect transport (same pattern as test harness after loadSeed)
          const freshAdapter = EmulatorKeepKeyAdapter.useKeyring(this.keyring)
          const freshDevice = await freshAdapter.getDevice()
          const freshWallet = await freshAdapter.pairRawDevice(freshDevice, true)
          if (freshWallet) {
            this.wallet = freshWallet as any
            this.attachTransportListeners()
            this.cachedFeatures = await withTimeout(
              freshWallet.initialize(),
              PAIR_TIMEOUT_MS,
              'emulator re-initialize'
            )
          }

          // Retry
          try {
            liveBtcXpub = await this.probeBtcXpub()
            console.log('[Engine] Emulator smoke-test passed after reconnect')
          } catch (retryErr: any) {
            // Storage key persistence is broken — the firmware can't decrypt its
            // own stored seed after a restart. Wipe the stale flash and reload
            // the saved mnemonic. reloadSavedSeed verifies the live xpub and
            // sets engine state; if no mnemonic is saved, fall back to setup.
            console.warn('[Engine] Emulator storage key stale —', retryErr?.message || retryErr)
            const { getActiveFlashName } = await import('./emulator')
            const { hasMnemonic } = await import('./emulator-keychain')
            if (hasMnemonic(getActiveFlashName())) {
              await this.reloadSavedSeed('Emulator storage key stale')
            } else {
              console.log('[Engine] No saved mnemonic — showing setup wizard')
              this.updateState(this.deriveState(this.cachedFeatures))
            }
            return
          }
        }

        // Deterministic seed-identity guard. The persisted flash is NOT a
        // trustworthy seed store — the firmware's storage key changes per
        // kkemu_init (see emulator-keychain.ts:374), so a stale flash can boot
        // a DIFFERENT seed than the one the user saved. The smoke-test above
        // passes on any valid seed, so compare the live BTC xpub against the
        // saved mnemonic and force a reload on mismatch. No flaky DebugLink
        // read — the probe already gave us the live xpub.
        if (liveBtcXpub) {
          const { getActiveFlashName } = await import('./emulator')
          const { loadMnemonic } = await import('./emulator-keychain')
          const saved = loadMnemonic(getActiveFlashName())
          if (saved && this.expectedBtcXpub(saved) !== liveBtcXpub) {
            await this.reloadSavedSeed('Running seed does not match saved mnemonic')
            return
          }
        }
      } else if (this.cachedFeatures && this.cachedFeatures.initialized === false) {
        // Flash booted blank/uninitialized but a mnemonic is saved for this
        // wallet — same flash-untrustworthy failure. Restore the saved seed
        // instead of dropping the user into setup. (A genuinely new wallet
        // saves its mnemonic before connect, so "uninitialized + has-mnemonic"
        // only happens when the flash lost its seed.)
        const { getActiveFlashName } = await import('./emulator')
        const { hasMnemonic } = await import('./emulator-keychain')
        if (hasMnemonic(getActiveFlashName())) {
          await this.reloadSavedSeed('Flash booted uninitialized but a saved mnemonic exists')
          return
        }
      }

      this.updateState(derivedState)
    } catch (err: any) {
      console.error('[Engine] Emulator connection failed:', err?.message || err)
      this.clearWallet()
      this.lastError = `Emulator: ${err?.message || err}`
      this.updateState('error')
      throw err
    } finally {
      this.connectingEmulator = false
    }
  }

  /**
   * Fetch the live m/44'/0'/0' BTC legacy xpub from the device. Throws on
   * timeout/transport failure (used as the connect smoke-test); returns null
   * only if the device responds without an xpub.
   */
  private async probeBtcXpub(timeoutMs = 10_000, label = 'emulator smoke-test'): Promise<string | null> {
    const r = await withTimeout(
      (this.wallet as any).getPublicKeys([{
        addressNList: [0x80000000 + 44, 0x80000000 + 0, 0x80000000 + 0],
        coin: 'Bitcoin',
        scriptType: 'p2pkh',
        showDisplay: false,
      }]),
      timeoutMs,
      label
    )
    return (r as any)?.[0]?.xpub ?? null
  }

  /**
   * Derive the m/44'/0'/0' BTC legacy xpub for a mnemonic — the same key the
   * smoke-test probe fetches from the device. Pure/offline, used to detect when
   * the running emulator seed differs from the saved one.
   */
  private expectedBtcXpub(mnemonic: string): string {
    const { mnemonicToSeedSync } = require('@scure/bip39')
    const { HDKey } = require('@scure/bip32')
    const seed = mnemonicToSeedSync(mnemonic.trim())
    return HDKey.fromMasterSeed(seed).derive("m/44'/0'/0'").publicExtendedKey
  }

  /**
   * Force the emulator's running seed to match the saved mnemonic for the active
   * flash: wipe the (untrustworthy) flash and re-load the saved seed. No-op if
   * no mnemonic is saved. Sets engine state on completion.
   */
  private async reloadSavedSeed(reason: string): Promise<void> {
    const { stopEmulator, initEmulator, getActiveFlashName, flushRingBuffers } = await import('./emulator')
    const { deleteFlash, loadMnemonic } = await import('./emulator-keychain')
    const flashName = getActiveFlashName()
    const savedMnemonic = loadMnemonic(flashName)
    if (!savedMnemonic) {
      console.warn(`[Engine] ${reason} — no saved mnemonic, cannot reload`)
      return
    }
    console.warn(`[Engine] ${reason} — wiping flash + reloading saved seed for "${flashName}"`)
    stopEmulator()
    deleteFlash(flashName)
    const status = initEmulator(flashName)
    if (status.state !== 'running') {
      this.lastError = `Emulator restart failed: ${status.error}`
      this.updateState('error')
      return
    }
    const adapter = EmulatorKeepKeyAdapter.useKeyring(this.keyring)
    const device = await adapter.getDevice()
    const wallet = await adapter.pairRawDevice(device, true)
    if (!wallet) {
      this.lastError = 'Emulator reconnect failed after wipe'
      this.updateState('error')
      return
    }
    this.wallet = wallet as any
    this.activeTransport = 'emulator'
    this.attachTransportListeners()
    this.cachedFeatures = await withTimeout(wallet.initialize(), PAIR_TIMEOUT_MS, 'emulator fresh-init')
    await this.emuConfirmOp(() => (this.wallet as any).loadDevice({
      mnemonic: savedMnemonic, pin: false, passphrase: false, skipChecksum: false,
    }), 2)
    flushRingBuffers()
    const reAdapter = EmulatorKeepKeyAdapter.useKeyring(this.keyring)
    const reDevice = await reAdapter.getDevice()
    const reWallet = await reAdapter.pairRawDevice(reDevice, true)
    if (reWallet) {
      this.wallet = reWallet as any
      this.attachTransportListeners()
      this.cachedFeatures = await withTimeout(reWallet.initialize(), PAIR_TIMEOUT_MS, 'emulator post-reload')
    }

    // Prove the reload took: the live xpub must now match the saved mnemonic.
    // Without this, a failed reload could still report success (the same trap
    // the connect-time guard exists to catch).
    let reloadedXpub: string | null = null
    try {
      reloadedXpub = await this.probeBtcXpub(10_000, 'post-reload verify')
    } catch (err: any) {
      console.error('[Engine] Post-reload verify could not read xpub:', err?.message || err)
    }
    if (!reloadedXpub || reloadedXpub !== this.expectedBtcXpub(savedMnemonic)) {
      this.lastError = 'Emulator seed restore failed — running seed still does not match saved mnemonic. Re-import to recover.'
      this.updateState('error')
      return
    }
    this.updateState(this.deriveState(this.cachedFeatures))
    console.log('[Engine] Saved seed reloaded — running seed verified against saved mnemonic')
  }

  /**
   * Disconnect the emulator from the engine (called when emulator stops).
   */
  disconnectEmulator(): void {
    if (this.activeTransport !== 'emulator') return
    console.log('[Engine] Disconnecting emulator')
    this.emulatorUnlockReconnects = 0 // stopped or switched by the user
    this.clearWallet()
    this.lastError = null
    this.updateState('disconnected')
  }

  // ── State Derivation ───────────────────────────────────────────────────

  private deriveState(features: any): DeviceState {
    if (!features) return 'disconnected'
    if (features.bootloaderMode) return 'bootloader'

    const fwVersion = this.extractVersion(features)
    const bitcoinOnly = isBitcoinOnlyVariant(features.firmwareVariant)
    if (needsFirmware({
      bootloaderMode: false,
      fwVersion,
      installed: { version: fwVersion, bitcoinOnly, present: true },
      latestMulti: this.latestFirmware,
      latestBitcoinOnly: latestFor(this.getChannelEntry(), true),
    })) {
      return 'needs_firmware'
    }

    if (!features.initialized) return 'needs_init'
    if (features.pinProtection && !features.pinCached) return 'needs_pin'
    if (features.passphraseProtection && !features.passphraseCached) return 'needs_passphrase'

    return 'ready'
  }

  /**
   * Set while the device last seen in firmware mode ran factory firmware
   * (4.0.0, no wallet). In bootloader mode that firmware's hash is not in the
   * release table, so this is how a new KeepKey stays "new" across the OOB
   * replugs. Any other firmware-mode read, or a recognised bootloader-mode
   * hash, clears it. It is not tied to a device, so it only shapes the setup
   * UI: planInstall still warns that an unidentified firmware may be wiped.
   */
  private factorySeen = false

  /**
   * Version, signing status and variant of the firmware INSTALLED on the device.
   * In bootloader mode the device reports only that firmware's hash: the release
   * table names official builds of both lineages, and a firmware-mode snapshot
   * with the same hash fills in anything else. Unknown fields stay
   * undefined/null — never a guess.
   */
  private installedFirmware(): InstalledFirmware {
    const f = this.cachedFeatures
    if (!f) return { version: null, present: false }
    if (f.bootloaderMode !== true) {
      const installed = installedInFirmwareMode({
        version: this.extractVersion(f),
        verified: this.verifyHashes(f).firmwareVerified,
        bitcoinOnly: isBitcoinOnlyVariant(f.firmwareVariant),
        initialized: f.initialized,
      })
      this.factorySeen = installed.factory === true
      return installed
    }
    const hashHex = base64ToHex(f.firmwareHash)
    const release = resolveOndeviceFirmwareVersion(hashHex)
    if (release) this.factorySeen = false
    const seen = hashHex && !release ? getSnapshotFeaturesByFirmwareHash(f.firmwareHash) : null
    return installedFromBootloader({
      hashHex,
      release,
      snapshot: seen ? { version: this.extractVersion(seen), bitcoinOnly: isBitcoinOnlyVariant(seen.firmwareVariant) } : null,
      factorySeen: this.factorySeen,
    })
  }

  private extractVersion(features: any): string {
    if (features.majorVersion) {
      return `${features.majorVersion}.${features.minorVersion}.${features.patchVersion}`
    }
    return features.firmwareVersion || '0.0.0'
  }

  private versionLessThan(current: string, target: string): boolean {
    const c = current.split('.').map(Number)
    const t = target.split('.').map(Number)
    for (let i = 0; i < 3; i++) {
      if ((c[i] || 0) < (t[i] || 0)) return true
      if ((c[i] || 0) > (t[i] || 0)) return false
    }
    return false
  }

  // ── Public State ───────────────────────────────────────────────────────

  getDeviceState(): DeviceStateInfo {
    const features = this.cachedFeatures
    const pinHistory = features?.deviceId ? readPinHistory(features.deviceId) : undefined
    const fwVersion = features ? this.extractVersion(features) : undefined
    const blVersion = features?.bootloaderVersion || undefined
    const bootloaderMode = features?.bootloaderMode ?? false
    // When features are unavailable (device detached/reconnecting), default to
    // true so needsInit stays false. Without this, the OOB wizard sees needsInit=true
    // during the featureless gap between detach and re-pair, skipping straight to
    // "Create New Wallet" instead of waiting for bootloader/firmware steps.
    // Only an EXPLICIT `initialized === false` means "this device has no wallet".
    // `undefined` means we don't know yet (partial features read, e.g. mid-reboot
    // after a firmware flash) and MUST NOT be read as "needs setup": that routed
    // the OOB wizard to "Create New Wallet" on a device that was fine, which reads
    // to the user as "my KeepKey was wiped". The two errors are not symmetric —
    // wrongly offering setup terrifies people about lost funds, wrongly skipping it
    // just means a genuine new device continues into the app and sets up from there.
    // Fail closed. Genuine out-of-box devices are identified by `isOob` below,
    // which uses firmware presence/version and does not depend on this field.
    const initialized = features ? features.initialized !== false : true

    // Compute hashes + resolved firmware version up front — needed by both
    // the state summary and the needsFirmwareUpdate check in bootloader mode.
    const hashes = features ? this.verifyHashes(features) : {}
    // In bootloader mode, resolve installed firmware version from on-device hash.
    // Known official hashes → version string; unknown hash → custom firmware.
    const resolvedFwVersion = bootloaderMode
      ? resolveOndeviceFirmwareVersion(hashes.firmwareHash) ?? undefined
      : undefined
    // Firmware is "present" if the on-device hash is non-empty (not all zeros)
    const firmwarePresent = !!hashes.firmwareHash && !/^0+$/.test(hashes.firmwareHash)

    // In bootloader mode, fwVersion (from extractVersion) is actually the BL version.
    // The installed firmware (hash table, else snapshot) decides instead:
    //   - known + older than the latest of ITS lineage → update available
    //   - known + current or newer                     → no update
    //   - unknown hash (custom firmware) or none        → offer update
    // A bitcoin-only device is compared to the bitcoin-only build only.
    const channel = this.getChannelEntry()
    const installed = this.installedFirmware()
    const latestBitcoinOnly = latestFor(channel, true)
    const needsFw = needsFirmware({
      bootloaderMode,
      fwVersion,
      installed,
      latestMulti: this.latestFirmware,
      latestBitcoinOnly,
    })
    // What the official install would do to this device, per lineage. The
    // device's own lineage is what Desktop offers; the other is only reachable
    // through the setup choice, and both carry their wipe reason.
    const planFor = (choice: CoinVariant) => {
      const plan = planInstall({ installed, choice, channel, fallbackMulti: this.latestFirmware })
      return plan.ok ? plan.wipeReason : undefined
    }
    const installWipeReason = features
      ? { multi: planFor('multi'), bitcoinOnly: latestBitcoinOnly ? planFor('bitcoin-only') : undefined }
      : undefined
    const ownEntry = installed.bitcoinOnly === true ? channel?.firmwareBitcoinOnly : channel?.firmware

    // Bootloader version check with hash-to-version fallback.
    // Some firmware versions don't report blVersion in features, but DO report
    // blHash. Use the manifest to resolve hash → version and avoid a false
    // "needs bootloader update" that causes an infinite update loop.
    let effectiveBlVersion = blVersion
    if (!effectiveBlVersion && bootloaderMode && fwVersion) {
      // In bootloader mode, majorVersion/minorVersion/patchVersion IS the BL version.
      // extractVersion() returns it as fwVersion — use it for comparison.
      effectiveBlVersion = fwVersion
      console.log(`[Engine] Bootloader mode: using extractVersion ${fwVersion} as BL version`)
    } else if (!effectiveBlVersion && !bootloaderMode && features) {
      const blHash = base64ToHex(features.bootloaderHash)
      if (blHash && this.manifest?.hashes?.bootloader) {
        const resolved = this.manifest.hashes.bootloader[blHash]
        if (resolved) {
          effectiveBlVersion = resolved.replace(/^v/, '')
          if (!this._loggedBlHash) {
            this._loggedBlHash = true
            console.log(`[Engine] Resolved BL hash ${blHash.slice(0, 8)}… → v${effectiveBlVersion}`)
          }
        }
      }
    }
    const needsBl = effectiveBlVersion
      ? this.versionLessThan(effectiveBlVersion, this.latestBootloader)
      : bootloaderMode

    return {
      state: this.lastState,
      activeTransport: this.activeTransport,
      updatePhase: this.updatePhase,
      connectionRetries: this.retryCount || undefined,
      usbNeedsReplug: this.usbNeedsReplug || undefined,
      usbDeviceCount: this.usbDeviceCount,
      lastFirmwareModeIdentity: (!features || bootloaderMode) && this.lastFirmwareModeIdentity
        && Date.now() - this.lastFirmwareModeIdentity.disconnectedAt < 5 * 60_000
        ? this.lastFirmwareModeIdentity : undefined,
      wipePending: this.wipeInProgress ? 'confirm' : this.wipeOnReconnect ? 'replug' : undefined,
      pinPromptOpen: this.pinPromptOpen,
      unlockRequestedAt: this.pinUnlock?.requestedAt,
      unlockRequester: this.pinUnlock?.requester,
      retryAfterWrongPin: this.pinUnlock?.retryAfterWrongPin,
      lastPinRequestAt: this.lastPinRequestAt,
      lastFailure: this.lastFailure ?? undefined,
      desktopPinFailures: pinHistory?.count,
      lastWrongPinAt: pinHistory?.lastWrongPinAt,
      erasedAfterPinFailure: this.lastState === 'needs_init' && !!features?.deviceId && this.erasedDevice === features.deviceId,
      pinUnlockWaiting: !!this.pinUnlock && this.pinUnlock.wallet === this.wallet && !this.pinUnlock.abort.signal.aborted,
      // Cancelled while the KeepKey counts down; Unlock can still take it back.
      pinUnlockPaused: !!this.pinUnlock && this.pinUnlock.wallet === this.wallet && this.pinUnlock.abort.signal.aborted,
      deviceId: features?.deviceId || undefined,
      label: features?.label || undefined,
      firmwareVersion: fwVersion,
      bootloaderVersion: effectiveBlVersion || blVersion,
      // The latest of this device's own lineage: a bitcoin-only device is
      // shown (and offered) the bitcoin-only build, never the multi-chain one.
      latestFirmware: installed.bitcoinOnly === true ? latestBitcoinOnly : this.latestFirmware,
      latestBootloader: this.latestBootloader,
      latestFirmwareHash: ownEntry?.hash,
      latestFirmwareBitcoinOnly: latestBitcoinOnly,
      latestFirmwareBitcoinOnlyHash: channel?.firmwareBitcoinOnly?.hash,
      installedBitcoinOnly: installed.bitcoinOnly,
      // Held through the setup replugs (no features while unplugged).
      factoryFirmware: features ? installed.factory === true || !installed.present : this.factorySeen,
      installWipeReason,
      firmwareChannel: this.alphaFirmware && this.manifest?.beta ? 'beta' : 'latest',
      bootloaderMode,
      needsBootloaderUpdate: needsBl,
      needsFirmwareUpdate: needsFw,
      needsInit: !initialized,
      initialized,
      passphraseProtection: features?.passphraseProtection ?? false,
      // Firmware variant, straight from the device Features. "KeepKeyBTC"/"EmulatorBTC"
      // = bitcoin-only firmware; "bitcoin-only-locked" = multi-chain firmware
      // refusing a btc-only seed (wipe required); else multi-chain. Drives the
      // BTC-only UI restriction (see isBitcoinOnlyVariant).
      firmwareVariant: features?.firmwareVariant || undefined,
      // Features.capabilities (7.15+), e.g. CAPABILITY_ERC7730_RUNTIME_REVIEW.
      capabilities: Array.isArray(features?.capabilitiesList) ? [...features.capabilitiesList] : undefined,
      // In bootloader mode the device can't report `initialized` — use firmware
      // hash presence instead. If firmware bytes exist on flash, the device has
      // been set up before and entered bootloader for an update (not OOB).
      isOob: bootloaderMode ? !firmwarePresent : fwVersion === '4.0.0',
      resolvedFwVersion,
      installedFirmwareVersion: installed.version ?? undefined,
      firmwareHash: hashes.firmwareHash,
      bootloaderHash: hashes.bootloaderHash,
      firmwareVerified: hashes.firmwareVerified,
      firmwareRelease: hashes.firmwareRelease,
      bootloaderVerified: hashes.bootloaderVerified,
      bootloaderRelease: hashes.bootloaderRelease,
      firmwareSignaturesVerified: hashes.firmwareSignaturesVerified,
      installFirmware: this.installTarget(ownEntry),
      installBootloader: this.installTarget(this.getChannelEntry()?.bootloader),
      error: this.lastError,
      isEmulator: this.activeTransport === 'emulator',
      isHiddenWallet: this.hiddenWalletActive,
      linuxUdevPermissionDenied: this.linuxUdevPermissionDenied || undefined,
    }
  }

  // ── Emulator Debug Link ───────────────────────────────────────────────

  /**
   * Read the mnemonic from the emulator via DebugLinkGetState.
   * Only works when connected to the emulator with debug link enabled.
   */
  async getEmulatorMnemonic(): Promise<string | null> {
    if (this.activeTransport !== 'emulator' || !this.wallet) {
      return null
    }
    try {
      const Messages = require('@keepkey/device-protocol/lib/messages_pb')
      const msg = new Messages.DebugLinkGetState()
      const response = await (this.wallet as any).transport.call(
        Messages.MessageType.MESSAGETYPE_DEBUGLINKGETSTATE,
        msg,
        { debugLink: true, msgTimeout: 5000 }
      )
      const mnemonic = response?.proto?.getMnemonic?.() || null
      if (mnemonic) {
        console.log('[Engine] Emulator mnemonic retrieved via DebugLink')
      }
      return mnemonic
    } catch (err: any) {
      console.warn('[Engine] Failed to read emulator mnemonic:', err?.message)
      return null
    }
  }

  // ── Firmware Update Operations ─────────────────────────────────────────

  async startBootloaderUpdate() {
    // Each stage is logged so a field report shows where an update stopped.
    const progress = (p: { percent: number; stage: string; message: string; error?: string }) => {
      console.log(`[Engine] Bootloader update: ${p.stage} ${p.percent}%${p.error ? ` — ${p.error}` : ''}`)
      this.emit('firmware-progress', p)
    }
    if (!this.wallet) throw new Error('No device connected')
    this.updatePhase = 'flashing'
    this.emit('state-change', this.getDeviceState())
    progress({ percent: 0, stage: 'startingBootloader', message: 'Starting bootloader update...' })

    try {
      const channel = this.getChannelEntry()
      progress({ percent: 10, stage: 'loadingBootloader', message: 'Loading bootloader...' })
      const firmware = channel
        ? await this.loadBinary(channel.bootloader.url)
        : Buffer.from(await (await fetch(`https://github.com/keepkey/keepkey-firmware/releases/download/v${this.latestBootloader}/blupdater.bin`)).arrayBuffer())

      // Binary integrity check — compare file hash against manifest
      if (channel?.bootloader?.hash) {
        const downloadedHash = sha256Hex(firmware)
        if (downloadedHash !== channel.bootloader.hash) {
          throw new Error(`Bootloader binary integrity check failed: expected ${channel.bootloader.hash}, got ${downloadedHash}`)
        }
        console.log('[Engine] Bootloader binary integrity verified')
      }

      // NOTE: we intentionally do NOT wrap firmwareErase/firmwareUpload in a
      // JS-level timeout. hdwallet's node-hid transport uses readSync() which
      // blocks the V8 thread; a setTimeout-based race would only fire if the
      // event loop were running, and during a button-press stall it isn't.
      // Real hang protection requires swapping readSync() for the async read
      // API in hdwallet-keepkey-nodehid — tracked as follow-up. Until then,
      // unrecoverable hangs are handled via user-initiated reconnect/retry.
      progress({ percent: 30, stage: 'confirmErase', message: 'Confirm on device, then erasing current firmware...' })
      await this.wallet.firmwareErase()

      progress({ percent: 50, stage: 'uploadBootloader', message: 'Look at your KeepKey — confirm to upload the bootloader…' })
      await this.wallet.firmwareUpload(firmware)

      progress({ percent: 90, stage: 'bootloaderUploaded', message: 'Bootloader uploaded. Follow the instructions on your KeepKey.' })
      this.updatePhase = 'rebooting'
      this.sawDetachSinceFlash = false
      this.clearWallet()
      this.emit('state-change', this.getDeviceState())
      progress({ percent: 100, stage: 'complete', message: 'Bootloader update complete' })
      this.startRebootPoll()
    } catch (err: any) {
      this.updatePhase = 'idle'
      this.emit('state-change', this.getDeviceState())
      progress({
        percent: 0,
        stage: 'failed', message: 'Bootloader update failed',
        error: extractErrorMessage(err),
      })
      throw err
    }
  }

  /**
   * Install the official firmware. `variant` is the user's explicit choice;
   * without one the device keeps its own lineage. Refuses (before anything is
   * erased) a flash that may wipe or lock the wallet unless `acknowledgeWipe`
   * names that exact outcome: `WIPE_ACK_REQUIRED:<reason>`.
   */
  async startFirmwareUpdate(opts: { variant?: CoinVariant; acknowledgeWipe?: WipeReason; requireOfficialSignatures?: boolean } = {}) {
    if (!this.wallet) throw new Error('No device connected')
    const plan = planInstall({
      installed: this.installedFirmware(),
      choice: opts.variant,
      channel: this.getChannelEntry(),
      fallbackMulti: this.latestFirmware,
    })
    assertInstallAllowed(plan, opts.acknowledgeWipe)
    this.updatePhase = 'flashing'
    this.emit('state-change', this.getDeviceState())
    this.emit('firmware-progress', { percent: 0, stage: 'startingFirmware', message: 'Starting firmware update...' })

    try {
      // Bitcoin-only lives in its own manifest field (firmwareBitcoinOnly) and
      // REQUIRES a manifest entry — there's no github fallback for it (planInstall).
      const fwEntry = plan.entry
      console.log(`[Engine] Installing ${plan.bitcoinOnly ? 'bitcoin-only' : 'multi-chain'} firmware v${plan.version}${plan.wipeReason ? ` (wipe acknowledged: ${plan.wipeReason})` : ''}`)
      this.emit('firmware-progress', { percent: 10, stage: 'loadingFirmware', message: 'Loading firmware...' })
      const firmware = fwEntry
        ? await this.loadBinary(fwEntry.url)
        : Buffer.from(await (await fetch(`https://github.com/keepkey/keepkey-firmware/releases/download/v${this.latestFirmware}/firmware.keepkey.bin`)).arrayBuffer())

      // Binary integrity check — compare file hash against manifest.
      // If the binary starts with "KPKY" magic bytes, strip the 256-byte container
      // header before hashing — the manifest hash covers only the payload.
      if (fwEntry?.hash) {
        const hasKpkyHeader = firmware.length >= 256
          && firmware[0] === 0x4B && firmware[1] === 0x50
          && firmware[2] === 0x4B && firmware[3] === 0x59 // "KPKY"
        const hashPayload = hasKpkyHeader ? firmware.subarray(256) : firmware
        const downloadedHash = sha256Hex(hashPayload)
        if (downloadedHash !== fwEntry.hash) {
          throw new Error(`Firmware binary integrity check failed: expected ${fwEntry.hash}, got ${downloadedHash}`)
        }
        console.log(`[Engine] Firmware binary integrity verified${hasKpkyHeader ? ' (KPKY header stripped)' : ''}`)
        this.emit('firmware-progress', { percent: 20, stage: 'verified', message: `Binary verified — sha256 matches the pinned release hash (${downloadedHash.slice(0, 16)}…)` })
      }

      // The hash pins the manifest entry; this pins the lineage, so a manifest
      // listing the wrong build under a variant can never get it flashed. Only
      // the bitcoin-only build compiles in this string (see analyzeFirmware).
      if (isBitcoinOnlyImage(firmware) !== plan.bitcoinOnly) {
        throw new Error(`Firmware image is not the ${plan.bitcoinOnly ? 'Bitcoin-only' : 'multi-chain'} build`)
      }

      // The official-install entry point promises a KeepKey release image.
      // Payload hashes do not cover the KPKY header's signature slots, so check
      // the actual bytes before erasing anything on the device.
      if (opts.requireOfficialSignatures && !verifyFirmwareSignatures(new Uint8Array(firmware))) {
        throw new Error('Official firmware installation requires valid KeepKey release signatures. No firmware was erased or uploaded.')
      }

      // See note in startBootloaderUpdate: no JS timeout can cover a readSync
      // stall; real fix is async HID reads in hdwallet.
      this.emit('firmware-progress', { percent: 30, stage: 'confirmErase', message: 'Confirm on device, then erasing current firmware...' })
      await this.wallet.firmwareErase()

      this.emit('firmware-progress', { percent: 50, stage: 'uploadFirmware', message: 'Look at your KeepKey — confirm the upload if prompted (unsigned firmware needs on-device approval)…' })
      await this.wallet.firmwareUpload(firmware)

      this.emit('firmware-progress', { percent: 90, stage: 'rebooting', message: 'Keep your KeepKey connected until its screen asks you to unplug it.' })
      this.updatePhase = 'rebooting'
      this.sawDetachSinceFlash = false
      this.clearWallet()
      this.emit('state-change', this.getDeviceState())
      this.emit('firmware-progress', { percent: 100, stage: 'complete', message: 'Firmware update complete' })
      this.startRebootPoll()
    } catch (err: any) {
      this.updatePhase = 'idle'
      this.emit('state-change', this.getDeviceState())
      this.emit('firmware-progress', {
        percent: 0,
        stage: 'failed', message: 'Firmware update failed',
        error: extractErrorMessage(err),
      })
      throw err
    }
  }

  async flashFirmware() {
    return this.startFirmwareUpdate()
  }

  // ── Wallet Setup Operations ────────────────────────────────────────────

  async resetDevice(opts: { wordCount: 12 | 18 | 24; pin: boolean; passphrase: boolean; diceEntropy?: boolean }) {
    if (!this.wallet) throw new Error('No device connected')
    this.setupInProgress = true
    this.pinRequestCount = 0
    try {
      await this.confirmDeviceSetup(() => this.wallet!.reset({
        entropy: WORD_COUNT_TO_ENTROPY[opts.wordCount],
        label: 'KeepKey',
        pin: opts.pin,
        passphrase: opts.passphrase,
        autoLockDelayMs: DEFAULT_AUTO_LOCK_MS,
        // Device-side dice entry. Only sent when asked: firmware older than
        // 7.15.0 has no such field and rejects unknown ones.
        ...(opts.diceEntropy ? { diceEntropy: true } : {}),
      }), 'resetDevice')
      this.cachedFeatures = await this.wallet.getFeatures()
      this.updateState(this.deriveState(this.cachedFeatures))
    } catch (err: any) {
      const rawMessage = extractErrorMessage(err)
      // Two PIN matrix prompts (NewFirst + NewSecond) followed by ActionCancelled
      // is the firmware's PIN-mismatch signature — the reset aborts before any
      // seed words are shown, so nothing was saved. One prompt or none means the
      // user declined on the device. Read the count here: finally zeroes it.
      let message = rawMessage
      let errorType: 'pin-mismatch' | 'cancelled' | 'unknown' = 'unknown'
      if (rawMessage.includes('Action cancelled') && this.pinRequestCount >= 2) {
        message = 'PINs did not match. Both entries must be identical.'
        errorType = 'pin-mismatch'
      } else if (rawMessage.includes('Action cancelled')) {
        errorType = 'cancelled'
      }
      this.emit('reset-error', { message, errorType })
      throw err
    } finally {
      this.setupInProgress = false
      this.pinRequestCount = 0
    }
  }

  async recoverDevice(opts: { wordCount: 12 | 18 | 24; pin: boolean; passphrase: boolean }, _retryCount = 0, sendAutoLock = true): Promise<void> {
    const MAX_WORD_RETRIES = 5

    if (_retryCount === 0) {
      if (!this.wallet) throw new Error('No device connected')
      this.setupInProgress = true
      this.pinRequestCount = 0

      // Firmware 7.14.2 aborts a recovery once the STORED auto-lock delay
      // passes (10 min on a wiped device); RecoveryDevice's own delay is only
      // written at the end. Store a long one first (one button press). Best
      // effort on every firmware: a refusal or a "no" just recovers as before.
      // Wiped devices only: on a set-up wallet RecoveryDevice is refused anyway
      // and must not change its lock on the way.
      if (sendAutoLock && this.cachedFeatures?.initialized === false) {
        try {
          await this.confirmDeviceSetup(() => this.wallet!.applySettings({ autoLockDelayMs: RECOVERY_AUTO_LOCK_MS }), 'recoveryAutoLock')
        } catch (err) {
          if (isTransportTimeout(err)) { this.setupInProgress = false; throw err }
          console.warn('[Engine] Recovery auto-lock not applied, recovering anyway:', extractErrorMessage(err))
        }
        if (!this.wallet) { this.setupInProgress = false; throw new Error('No device connected') }
      }
    }

    try {
      await this.confirmDeviceSetup(() => this.wallet!.recover({
        entropy: WORD_COUNT_TO_ENTROPY[opts.wordCount],
        label: 'KeepKey',
        pin: opts.pin,
        passphrase: opts.passphrase,
        autoLockDelayMs: sendAutoLock ? DEFAULT_AUTO_LOCK_MS : undefined,
      }), 'recoverDevice')
      this.cachedFeatures = await this.wallet!.getFeatures()
      this.updateState(this.deriveState(this.cachedFeatures))
      this.setupInProgress = false
      this.pinRequestCount = 0
    } catch (err: any) {
      const rawMessage = extractErrorMessage(err)
      console.error('[Engine] Recovery failed:', rawMessage)

      // A device that caps the auto-lock (the private ClearSign issuer firmware)
      // refuses our default before any word is entered: recover with its own.
      if (sendAutoLock && rawMessage.includes('Auto-lock delay must be')) {
        console.log('[Engine] Device refused the auto-lock default, recovering with the device default')
        return this.recoverDevice(opts, _retryCount, false)
      }

      // Word not found — firmware aborts session, but we auto-restart so user can retry
      if (rawMessage.includes('Word not found') && _retryCount < MAX_WORD_RETRIES) {
        console.log(`[Engine] Word rejected, auto-retrying recovery (attempt ${_retryCount + 1}/${MAX_WORD_RETRIES})`)
        this.emit('recovery-error', {
          message: 'Word not found in BIP39 wordlist. Restarting from word 1...',
          errorType: 'word-not-found',
          autoRetrying: true,
        })
        await new Promise(r => setTimeout(r, 2000))
        return this.recoverDevice(opts, _retryCount + 1, sendAutoLock)
      }

      // Terminal error — clean up. Capture the PIN prompt count BEFORE zeroing
      // it: the classifier below reads it, and reading after the reset made the
      // pin-mismatch branch unreachable.
      this.setupInProgress = false
      const pinRequests = this.pinRequestCount
      this.pinRequestCount = 0

      // Classify the failure for user-friendly messaging
      let message = rawMessage
      let errorType: 'pin-mismatch' | 'invalid-mnemonic' | 'bad-words' | 'word-not-found' | 'cancelled' | 'unknown' = 'unknown'
      if (rawMessage.includes('Action cancelled') && pinRequests >= 2) {
        message = 'PINs did not match. Both entries must be identical.'
        errorType = 'pin-mismatch'
      } else if (rawMessage.includes('Action cancelled')) {
        errorType = 'cancelled'
      } else if (rawMessage.includes('Invalid mnemonic')) {
        errorType = 'invalid-mnemonic'
      } else if (rawMessage.includes('Words were not entered correctly') || rawMessage.includes('substition cipher') || rawMessage.includes('substitution cipher')) {
        errorType = 'bad-words'
      } else if (rawMessage.includes('Word not found')) {
        errorType = 'word-not-found'
      }

      this.emit('recovery-error', { message, errorType })

      // Refresh device state after failure — device may now be in needs_init or needs_pin
      try {
        this.cachedFeatures = await this.wallet!.getFeatures()
        this.updateState(this.deriveState(this.cachedFeatures))
      } catch {
        // Device may be unresponsive after failure, state will sync on next USB event
      }

      throw err
    }
  }

  async verifySeed(opts: { wordCount: 12 | 18 | 24 }): Promise<{ success: boolean; message: string }> {
    if (!this.wallet) throw new Error('No device connected')
    if (!this.wallet.transport) throw new Error('No transport available')
    this.verifyInProgress = true
    this.lastFailure = null
    this.pinAwaitingResult = false
    this.pinRequestCount = 0

    try {
      await this.keepAwakeForDryRun()
      await this.wakeForDryRun()
      return await this.dryRunRecovery(opts, 0)
    } finally {
      this.verifyInProgress = false
      this.pinAwaitingResult = false
      this.pinRequestCount = 0
    }
  }

  /**
   * 7.14.2 drops a dry run without a word once the STORED auto-lock passes, and
   * typed letters do not restart that clock. So a shorter one becomes 1 hour
   * first, and stays: putting it back needs another button press and PIN, which
   * held up the result and looked stuck (1.7.7 Windows test).
   */
  private async keepAwakeForDryRun(): Promise<void> {
    const current = Number((await this.wallet!.getFeatures()).autoLockDelayMs)
    if (!(current < DEFAULT_AUTO_LOCK_MS)) return
    try {
      await this.confirmDeviceSetup(() => this.applySettings({ autoLockDelayMs: DEFAULT_AUTO_LOCK_MS, skipRefresh: this.isEmulator }), 'verifyAutoLock')
    } catch (err) {
      const reason = extractErrorMessage(err)
      // Firmware that caps the delay still gets its check.
      if (!reason.includes('Auto-lock delay must be')) {
        if (/cancelled/i.test(reason)) throw new Error('Verify Seed did not start. Your KeepKey would fall asleep during the check. Start again and confirm the 1 hour auto-lock on your KeepKey.')
        throw err
      }
      console.warn('[Engine] Verify auto-lock refused, verifying with the current one:', reason)
    }
    if (!this.wallet) throw new Error('No device connected')
  }

  /**
   * 7.14.2 does not restart its idle clock when a dry run begins on a sleeping
   * KeepKey: the cipher shows for a second, then the device locks and drops the
   * check. A message check with an empty signature always fails, needs no PIN or
   * button, and brings the device to its home screen with the clock at zero.
   */
  private async wakeForDryRun(): Promise<void> {
    const msg = new Messages.VerifyMessage()
    msg.setAddress('1')
    msg.setMessage(new Uint8Array([1]))
    msg.setCoinName('Bitcoin')
    try {
      await this.wallet!.transport!.call(Messages.MessageType.MESSAGETYPE_VERIFYMESSAGE, msg, { msgTimeout: 5000 })
    } catch (err) {
      if (isTransportTimeout(err)) throw err
    }
  }

  private async dryRunRecovery(opts: { wordCount: 12 | 18 | 24 }, _retryCount: number): Promise<{ success: boolean; message: string }> {
    const MAX_WORD_RETRIES = 5
    if (!this.wallet?.transport) throw new Error('No transport available')

    // hdwallet's recover() doesn't support dryRun, so we construct
    // the raw RecoveryDevice protobuf with dryRun=true and send via transport.
    // dryRun means the device verifies the seed WITHOUT modifying any state.
    const Messages = await import('@keepkey/device-protocol/lib/messages_pb')

    try {
      const msg = new Messages.RecoveryDevice()
      msg.setWordCount(opts.wordCount)
      msg.setPassphraseProtection(false)
      msg.setPinProtection(false)
      msg.setLabel('KeepKey')
      msg.setLanguage('english')
      msg.setEnforceWordlist(true)
      msg.setUseCharacterCipher(true)
      msg.setDryRun(true)
      msg.setAutoLockDelayMs(600000)

      await this.wallet.transport.call(
        Messages.MessageType.MESSAGETYPE_RECOVERYDEVICE,
        msg,
        { msgTimeout: 10 * 60 * 1000 }
      )

      return { success: true, message: 'Seed verified successfully' }
    } catch (err: any) {
      const rawMessage = extractErrorMessage(err)
      console.error('[Engine] Seed verification failed:', rawMessage)

      // Word not found — firmware aborts session, but we auto-restart so user can retry
      if (rawMessage.includes('Word not found') && _retryCount < MAX_WORD_RETRIES) {
        console.log(`[Engine] Word rejected, auto-retrying verification (attempt ${_retryCount + 1}/${MAX_WORD_RETRIES})`)
        this.emit('recovery-error', {
          message: 'Word not found in BIP39 wordlist. Restarting from word 1...',
          errorType: 'word-not-found',
          autoRetrying: true,
        })
        await new Promise(r => setTimeout(r, 2000))
        return this.dryRunRecovery(opts, _retryCount + 1)
      }

      let errorType: 'invalid-mnemonic' | 'bad-words' | 'word-not-found' | 'cancelled' | 'unknown' = 'unknown'
      if (rawMessage.includes('Action cancelled')) {
        errorType = 'cancelled'
      } else if (rawMessage.includes('Invalid mnemonic') || rawMessage.includes('does not match')) {
        errorType = 'invalid-mnemonic'
      } else if (rawMessage.includes('Words were not entered correctly') || rawMessage.includes('substition cipher') || rawMessage.includes('substitution cipher')) {
        errorType = 'bad-words'
      } else if (rawMessage.includes('Word not found')) {
        errorType = 'word-not-found'
      }

      this.emit('recovery-error', { message: rawMessage, errorType })
      throw err
    }
  }

  async loadDevice(opts: { mnemonic: string; pin?: string; passphrase?: boolean; label?: string; skipRefresh?: boolean }) {
    if (!this.wallet) throw new Error('No device connected')
    await (this.wallet as any).loadDevice({
      mnemonic: opts.mnemonic,
      pin: opts.pin || '',
      passphrase: opts.passphrase ?? false,
      label: opts.label || 'KeepKey',
    })
    // Emulator: skip getFeatures — the transport's auto-ButtonAck leaves a stale
    // message in rb_main_in that causes "Unexpected message". The caller should
    // reconnect via connectEmulator() which drains ring buffers and re-initializes.
    if (opts.skipRefresh) return
    this.cachedFeatures = await this.wallet.getFeatures()
    this.updateState(this.deriveState(this.cachedFeatures))
  }

  async applySettings(opts: { label?: string; usePassphrase?: boolean; autoLockDelayMs?: number; skipRefresh?: boolean }) {
    if (!this.wallet) throw new Error('No device connected')
    const wallet = this.wallet
    // ApplySettings can ask for the current PIN. It owns that request through
    // its terminal reply, just like ChangePin: spawning promptPin() from the
    // mid-operation PIN event queues a second seed-access request. On the
    // emulator the caller then reconnects and that old request steals the new
    // Initialize reply.
    const previousSetup = this.setupInProgress
    this.setupInProgress = true
    try {
      const settings: any = {}
      if (opts.label !== undefined) settings.label = opts.label
      if (opts.usePassphrase !== undefined) {
        settings.usePassphrase = opts.usePassphrase
        // Toggling passphrase changes the effective seed — clear fingerprint + seed ID
        this.cachedFingerprint = null
        this.seedEthAddress = null
      }
      if (opts.autoLockDelayMs !== undefined) settings.autoLockDelayMs = opts.autoLockDelayMs
      await wallet.applySettings(settings)
      if (this.wallet !== wallet) throw new Error('Device changed while applying settings')

      // Toggling passphrase protection changes the effective seed, but the firmware
      // caches the derived seed for the session INDEPENDENTLY of the
      // passphrase_protection flag. storage_setPassphraseProtected() only flips the
      // flag — it does not clear session.seedCached — so storage_getRootNode() keeps
      // returning the seed cached under the OLD setting (typically the empty-passphrase
      // standard wallet derived earlier this session). Every subsequent
      // GetPublicKey/GetAddress — including "view address on device" — then shows the
      // wrong wallet until a physical reconnect power-cycles the device and clears the
      // cache. Initialize drops the cached seed + passphrase (firmware
      // session_clear(false)) but keeps the PIN, so the device re-derives from the
      // correct seed and asks only for the passphrase. ClearSession would also drop
      // the PIN, and the user entered the PIN once for ApplySettings and again here.
      // Skipped on the emulator: a reset right after ApplySettings can leave a
      // stale ButtonAck in the ring buffer (emulators reconnect for clean state).
      if (opts.usePassphrase !== undefined && this.activeTransport !== 'emulator') {
        await wallet.initialize()
        if (this.wallet !== wallet) throw new Error('Device changed while applying settings')
        // Seed + passphrase are gone — the device will re-prompt for the passphrase. Drop our
        // session classification so it's re-established on re-entry (sendPassphrase sets
        // hiddenWalletActive; deriveState routes through needs_pin → needs_passphrase).
        this.passphraseSetThisSession = false
        this.hiddenWalletActive = false
      }

      // Emulator: skip getFeatures — stale ButtonAck in rb_main_in causes failure.
      // Caller should reconnect via connectEmulator() for clean state.
      if (opts.skipRefresh) return
      const features = await wallet.getFeatures()
      if (this.wallet !== wallet) throw new Error('Device changed while applying settings')
      this.cachedFeatures = features
      this.setupInProgress = previousSetup
      this.updateState(this.deriveState(this.cachedFeatures))
      // This settings change is intentional foreground work. Finish the
      // passphrase prompt after ApplySettings has released the transport.
      if (opts.usePassphrase === true && this.lastState === 'needs_passphrase') {
        void restRequest.exit(() => this.promptPin()).catch(err => console.warn('[Engine] Settings unlock failed:', err?.message))
      }
    } finally {
      if (this.wallet === wallet) this.setupInProgress = previousSetup
    }
  }

  async changePin() {
    if (!this.wallet) throw new Error('No device connected')
    const wallet = this.wallet
    this.setupInProgress = true
    this.pinRequestCount = 0
    try {
      await this.confirmDeviceSetup(() => wallet.changePin(), 'changePin')
      if (this.wallet !== wallet) throw new Error('Device changed while setting PIN')
      const features = await wallet.getFeatures()
      if (this.wallet !== wallet) throw new Error('Device changed while setting PIN')
      this.cachedFeatures = features
      this.emit('state-change', this.getDeviceState())
    } catch (err) {
      // hdwallet closes a timed-out transport. A visible Set PIN/Add PIN retry
      // must get a fresh emulator connection, rather than the same stored error.
      // Never reconnect a different wallet selected while this operation waited.
      if (this.wallet === wallet && this.isEmulator && isTransportTimeout(err)) {
        this.setPinPromptOpen(false)
        this.setupInProgress = false
        this.pinRequestCount = 0
        try {
          await this.connectEmulator()
        } catch {
          throw new Error('PIN setup timed out. Stop and start the emulator before trying again')
        }
        throw new Error('PIN setup timed out. The emulator has reconnected; try setting the PIN again')
      }
      throw err
    } finally {
      if (this.wallet === wallet) {
        this.setupInProgress = false
        this.pinRequestCount = 0
      }
    }
  }

  async removePin() {
    if (!this.wallet) throw new Error('No device connected')
    this.setupInProgress = true
    this.pinRequestCount = 0
    try {
      await this.confirmDeviceSetup(() => this.wallet!.removePin(), 'removePin')
      this.cachedFeatures = await this.wallet.getFeatures()
      this.emit('state-change', this.getDeviceState())
    } finally {
      this.setupInProgress = false
      this.pinRequestCount = 0
    }
  }

  /**
   * Trigger the PIN matrix on a locked device by requesting a public key.
   * GetPublicKey accesses the seed, which requires PIN on locked devices.
   * The transport PIN_REQUEST event will fire, prompting the UI overlay.
   */
  async promptPin(requester: 'desktop' | 'paired-app' = 'desktop') {
    const wallet = this.wallet
    if (!wallet?.transport) throw new Error('No device connected')
    if (this.pinUnlock?.wallet === wallet) return this.pinUnlock.promise
    if (this.wipeInProgress) throw new Error(WIPE_BUSY_MESSAGE)
    if (awaitingInput(wallet.transport)) throw new HttpError(409, 'KeepKey already has a PIN or passphrase request. Answer the current prompt.')
    // abort is replaced when Unlock resumes a cancelled countdown, so the unlock reads it live.
    const entry = { requester, wallet, promise: null as unknown as Promise<{ status: string; message: string }>, abort: new AbortController() }
    const promise = Promise.resolve().then(() => this.performPinUnlock(wallet, { get aborted() { return entry.abort.signal.aborted } }))
    entry.promise = promise
    this.pinUnlock = entry
    this.emit('state-change', this.getDeviceState())
    try { return await promise } finally {
      if (this.pinUnlock?.promise === promise) {
        this.pinUnlock = null
        this.emit('state-change', this.getDeviceState())
      }
    }
  }

  private async performPinUnlock(wallet: core.HDWallet & Record<string, any>, signal: { readonly aborted: boolean }) {
    const knownSeed = this.seedEthAddress
    if (!wallet.transport) throw new Error('No device connected')
    if (this.wallet !== wallet) throw new Error('The device connection changed during the unlock')
    this.promptPinActive = true
    try {
      const delay = this.unlockReadyAfter - Date.now()
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      if (this.wallet !== wallet) throw new Error('The device connection changed during the unlock')
      if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
      // Retry only the unlock exchange after a device-reported wrong PIN.
      // Cancellation, transport errors and wallet changes never replay work.
      for (;;) {
        if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
        const requestsBefore = this.pinRequestCount
        const promise = requestUnlock(wallet.transport, this.isEmulator ? EMULATOR_UNLOCK_FIRST_REPLY_MS : undefined)
        this.unlockRequest = promise
        if (this.pinUnlock && this.pinUnlock.wallet === wallet) {
          this.supportEvents.record({type:'unlock',requester:this.pinUnlock.requester})
          this.pinUnlock.requestedAt = Date.now()
          this.emit('state-change', this.getDeviceState())
        }
        try {
          await promise
          break
        } catch (err: any) {
          if (this.wallet !== wallet || this.wipeInProgress) throw err
          if ((err?.message?.code ?? err?.code) === 7 && this.pinRequestCount > requestsBefore) {
            // A wipe code returns the same Failure as an incorrect PIN. If one was
            // configured, check the wallet state before starting a fresh countdown.
            if (this.possibleWipeDevice && this.possibleWipeDevice === this.cachedFeatures?.deviceId) {
              const features = await wallet.getFeatures()
              if (this.wallet !== wallet || features.deviceId !== this.possibleWipeDevice || signal.aborted || this.wipeInProgress) throw err
              this.cachedFeatures = features
              if (features.initialized === false) {
                this.updateState(this.deriveState(features))
                throw err
              }
              this.possibleWipeDevice = undefined
            }
            if (this.pinUnlock) this.pinUnlock.retryAfterWrongPin = true
            continue
          }
          if (isTransportTimeout(err)) {
            if (this.isEmulator && this.emulatorUnlockReconnects++ === 0) {
              console.warn('[Engine] Emulator PIN wait outlived the transport deadline — reconnecting')
              await this.connectEmulator()
            } else {
              this.lastError = this.isEmulator ? EMULATOR_UNLOCK_TIMEOUT_MESSAGE : UNLOCK_TIMEOUT_MESSAGE
              this.updateState('error')
            }
          }
          throw err
        } finally { if (this.unlockRequest === promise) this.unlockRequest = null }
      }
      if (this.wallet !== wallet) throw new Error('The device connection changed during the unlock')
      if (signal.aborted) throw new HttpError(499, 'KeepKey request cancelled')
      const features = await wallet.getFeatures()
      if (this.wallet !== wallet) throw new Error('The device connection changed during the unlock')
      this.cachedFeatures = features
      this.updateState(this.deriveState(this.cachedFeatures))
      // Resolve a fresh effective-wallet identity before a queued operation
      // can be admitted. Never persist a hidden wallet's identity here.
      if (this.pinUnlock?.wallet === wallet) this.pinUnlock.checkingIdentity = true
      const freshSeed = await this.deriveSeedIdentity()
      if (knownSeed && !freshSeed) throw new HttpError(409, 'Could not verify the wallet after unlocking. Reconnect and start the request again.')
      if (this.wallet !== wallet) throw new Error('The device connection changed during the unlock')
      await this.deriveHiddenWalletScopeInMemory()
      return { status: 'unlocked', message: 'Device already unlocked' }
    } finally {
      if (this.wallet === wallet) this.promptPinActive = false
    }
  }

  /**
   * The user backed out of a device prompt. A PIN or passphrase wait gets Cancel
   * directly: hdwallet's cancel() sends nothing once any other call has cleared its
   * userActionRequired flag, and it drops the transport's call queue, so the next
   * call (sendPin's getFeatures) runs beside the request still reading and the two
   * take each other's replies. The device answers Cancel with PinCancelled to the
   * request that was waiting; whatever queued behind it then runs in turn.
   */
  async cancelDevicePrompt(): Promise<void> {
    const wallet = this.wallet as any
    if (!wallet) return
    const unlock = this.pinUnlock
    if (unlock && unlock.wallet === wallet) {
      unlock.abort.abort()
      this.emit('state-change', this.getDeviceState())
      // A backoff read is still owned by this unlock. Cancel it when the
      // firmware asks, without sending anything into the countdown.
      if (!awaitingInput(wallet.transport)) return
    }
    // ButtonAck keeps the original reader on the wire. wallet.cancel() drops
    // its call queue and can silently skip Cancel if userActionRequired cleared.
    if (!awaitingInput(wallet.transport) && wallet.transport?.lastReadType !== Messages.MessageType.MESSAGETYPE_BUTTONREQUEST) return wallet.cancel()
    this.setPinPromptOpen(false)
    await wallet.transport.call(Messages.MessageType.MESSAGETYPE_CANCEL, new Messages.Cancel(), {
      omitLock: true,
      noWait: true,
    })
  }

  private setPinPromptOpen(open: boolean) {
    if (this.pinPromptOpen === open) return
    this.pinPromptOpen = open
    this.emit('state-change', this.getDeviceState())
  }

  /** device-wipe.ts: the device can't hear Desktop. Only a locked, real device has a countdown to wait out by replugging. */
  deferWipeUntilReplug(): boolean {
    const deviceId = this.cachedFeatures?.deviceId
    const locked = this.lastState === 'needs_pin' || this.lastError === UNLOCK_TIMEOUT_MESSAGE
    if (!locked || this.isEmulator || !deviceId) return false
    this.supportEvents.record({type:'wipe-deferred'})
    this.wipeDeferredHandle = this.activeWebUsbHandle
    this.sawDetachSinceWipeDeferred = false
    this.wipeOnReconnect = deviceId
    this.wipeDeferredWallet = this.wallet
    this.emit('state-change', this.getDeviceState())
    return true
  }

  cancelDeferredWipe(): void {
    if (!this.wipeOnReconnect) return
    this.wipeOnReconnect = null
    this.wipeDeferredWallet = null
    this.wipeDeferredHandle = undefined
    this.emit('state-change', this.getDeviceState())
  }

  /** Re-issue the PIN prompt after something else (a failed wipe) cancelled it. */
  repromptPin() {
    if (this.lastState === 'needs_pin') void restRequest.exit(() => this.promptPin()).catch(err => console.warn('[Engine] PIN retry failed:', err?.message))
  }

  /** Wipe the device, owning it until it answers (see device-wipe.ts). Used by the UI and REST. */
  async wipeDevice(confirm: (wipe: () => Promise<unknown>) => Promise<unknown> = (wipe) => wipe()) {
    // `this.wallet` is typed as core.HDWallet; its transport is hdwallet-keepkey's, which has both fields.
    // Not a REST request even when REST asked for it: the wipe's own writes are never gated.
    return restRequest.exit(() => wipeOwningDevice(this as WipeHost, wipe => confirm(() => {
      this.supportEvents.record({type:'wipe-sent'})
      return wipe()
    }), async () => {
      if (this.isEmulator) {
        flushRingBuffers()
        await this.connectEmulator()
      } else {
        await this.syncState()
      }
    }))
  }

  async sendPin(pin: string) {
    if (!this.wallet) throw new Error('No device connected')
    // A PinMatrixAck during the wipe confirmation breaks the wipe (device-wipe.ts).
    if (this.wipeInProgress) throw new Error(WIPE_BUSY_MESSAGE)
    // Before any flag: no PIN goes unasked (countdown, stale UI).
    if (awaitingInput((this.wallet as any).transport) !== 'pin') throw new HttpError(409, DEVICE_NOT_ASKING_MESSAGE)
    this.setPinPromptOpen(false)
    console.log(`[Engine] sendPin (pinRequests=${this.pinRequestCount}, promptPinActive=${this.promptPinActive})`)
    this.pinAwaitingResult = true
    this.emulatorUnlockReconnects = 0 // the user is here
    await this.wallet.sendPin(pin)
    // Don't call getFeatures if another operation owns the transport:
    // - setupInProgress: reset/recover is still running
    // - verifyInProgress: dry-run seed verification is still running
    // - promptPinActive: getPublicKeys is still pending (may also need passphrase)
    // All will refresh features themselves when they complete.
    if (!this.setupInProgress && !this.verifyInProgress && !this.promptPinActive) {
      this.cachedFeatures = await this.wallet.getFeatures()
      this.updateState(this.deriveState(this.cachedFeatures))
    }
  }

  async sendPassphrase(passphrase: string) {
    if (!this.wallet) throw new Error('No device connected')
    if (awaitingInput((this.wallet as any).transport) !== 'passphrase') throw new HttpError(409, DEVICE_NOT_ASKING_MESSAGE)
    // Passphrase changes the effective seed — clear fingerprint + seed ID so they're re-derived
    this.cachedFingerprint = null
    this.seedEthAddress = null
    await this.wallet.sendPassphrase(passphrase)
    // Only set flags AFTER device accepted the passphrase — if the user
    // rejects on-device, the await throws and we don't misclassify the session.
    this.passphraseSetThisSession = true
    this.hiddenWalletActive = passphrase.length > 0
    // Don't call getFeatures if promptPin's getPublicKeys is still pending —
    // it owns the transport and will refresh features when it completes.
    if (!this.promptPinActive) {
      this.cachedFeatures = await this.wallet.getFeatures()
      this.updateState(this.deriveState(this.cachedFeatures))
    }
    if (this.hiddenWalletActive && !this.promptPinActive) {
      await this.deriveHiddenWalletScopeInMemory()
    }
  }

  async sendCharacter(character: string) {
    if (!this.wallet) throw new Error('No device connected')
    if (!this.setupInProgress && !this.verifyInProgress) return // Recovery/verify already ended, ignore stale input
    await this.wallet.sendCharacter(character)
  }

  async sendCharacterDelete() {
    if (!this.wallet) throw new Error('No device connected')
    if (!this.setupInProgress && !this.verifyInProgress) return
    await this.wallet.sendCharacterDelete()
  }

  async sendCharacterDone() {
    if (!this.wallet) throw new Error('No device connected')
    if (!this.setupInProgress && !this.verifyInProgress) return
    await this.wallet.sendCharacterDone()
  }

  /** Latest cipher-recovery character request, for REST/SDK callers driving
   *  recovery. `seq` advances each time the device asks for the next character. */
  getRecoveryState() {
    return {
      active: this.recoveryActive,
      word_pos: this.lastCharacterRequest?.wordPos ?? null,
      character_pos: this.lastCharacterRequest?.characterPos ?? null,
      seq: this.characterRequestSeq,
    }
  }

  /** Begin a REST/SDK-driven cipher recovery owned by `ownerId` (the caller's
   *  bearer apiKey). Sets setupInProgress so syncState()/getFeatures() back off
   *  the transport — a concurrent GetFeatures corrupts the CharacterAck flow
   *  (see syncState). The REST recover-device handler wraps wallet.recover()
   *  between this and endRecovery(). */
  beginRecovery(ownerId: string) {
    // Reject a concurrent start: without this, a second recover-device call
    // would overwrite recoveryOwner and steal the lock while the first device
    // operation is still running (and the first's finally would then clear the
    // second's session).
    if (this.recoveryActive || this.setupInProgress || this.verifyInProgress) {
      throw new HttpError(409, 'Another device setup or recovery is already in progress')
    }
    this.setupInProgress = true
    this.recoveryActive = true
    this.recoveryOwner = ownerId
    this.pinRequestCount = 0
    // Fresh session: clear the outstanding CharacterRequest so no send is
    // accepted until the device actually asks for this session's first
    // character. characterRequestSeq is deliberately NOT reset — it stays
    // MONOTONIC across sessions, so a stale seq from a prior recovery is always
    // < the current seq (rejected by the strict-equality check) and there is no
    // seq==0 window that would accept a character before the device requests one.
    this.lastCharacterRequest = null
    this.recoverySendInFlight = false
  }

  /** End a REST/SDK-driven recovery (success or failure). */
  endRecovery() {
    this.setupInProgress = false
    this.recoveryActive = false
    this.recoveryOwner = null
    this.recoverySendInFlight = false
    this.pinRequestCount = 0
  }

  /** Single atomic path for EVERY recovery acknowledgement (character / delete /
   *  done). All three share one in-flight guard so competing HTTP requests can't
   *  race or double-send unlocked CharacterAcks. Owner + seq checks and the
   *  seq-claim run synchronously before the await, so a second concurrent call
   *  sees the claim (or the guard) and is rejected with 409. A character is
   *  additionally refused until the device has actually issued a CharacterRequest
   *  (lastCharacterRequest present) — otherwise a send at the initial seq would
   *  corrupt the transport before the device asks for anything. */
  async submitRecoveryAck(
    ownerId: string,
    action: 'character' | 'delete' | 'done',
    opts: { character?: string; expectedSeq?: number } = {},
  ) {
    // done has no seq; delete may pin one; character requires one.
    this.assertRecoveryOwner(ownerId, action === 'done' ? undefined : opts.expectedSeq)
    // NO acknowledgement of any kind (character, delete, or done) before the
    // device has actually issued a CharacterRequest — an out-of-turn CharacterAck
    // during the recover-confirm window corrupts the in-flight recover() loop.
    if (!this.lastCharacterRequest) {
      throw new HttpError(409, 'Device has not requested a character yet')
    }
    if (action === 'character') {
      if (opts.expectedSeq === undefined) {
        throw new HttpError(400, 'character requires seq')
      }
      if (opts.expectedSeq <= this.lastAcceptedCharSeq) {
        throw new HttpError(409, `Recovery seq ${opts.expectedSeq} was already sent`)
      }
    }
    if (this.recoverySendInFlight) {
      throw new HttpError(409, 'A recovery acknowledgement is already in flight')
    }
    this.recoverySendInFlight = true
    const prevAcceptedCharSeq = this.lastAcceptedCharSeq
    if (action === 'character') this.lastAcceptedCharSeq = opts.expectedSeq! // claim before the await
    try {
      if (action === 'character') await this.sendCharacter(opts.character!)
      else if (action === 'delete') await this.sendCharacterDelete()
      else await this.sendCharacterDone()
    } catch (err) {
      // The send never reached the device (transport error) — roll the seq claim
      // back so a legitimate retry at the same (still-current) seq isn't wedged
      // as "already sent" until a disconnect.
      this.lastAcceptedCharSeq = prevAcceptedCharSeq
      throw err
    } finally {
      this.recoverySendInFlight = false
    }
  }

  /** Gate a recovery character mutation to the initiating client and, when the
   *  caller passes the seq it last saw, to that exact CharacterRequest — so a
   *  stale, duplicated, or reordered send (or one from another paired client)
   *  is rejected instead of silently corrupting the decoded word. Throws
   *  HttpError(409) on any mismatch. */
  assertRecoveryOwner(ownerId: string, expectedSeq?: number) {
    if (!this.recoveryActive || !this.recoveryOwner) {
      throw new HttpError(409, 'No cipher recovery is in progress')
    }
    if (this.recoveryOwner !== ownerId) {
      throw new HttpError(409, 'Cipher recovery is owned by a different client')
    }
    if (expectedSeq !== undefined && expectedSeq !== this.characterRequestSeq) {
      throw new HttpError(
        409,
        `Stale recovery seq: expected ${this.characterRequestSeq}, got ${expectedSeq}`,
      )
    }
  }

  /** True when `ownerId` may read live recovery state (owner, or no active
   *  recovery so there is nothing owned to protect). */
  canReadRecoveryState(ownerId: string): boolean {
    return !this.recoveryActive || this.recoveryOwner === ownerId
  }

  /** Clear recovery progress — called on disconnect so /system/recovery/state
   *  can't return stale word/character positions from a previous session. */
  private resetRecoveryState() {
    this.lastCharacterRequest = null
    this.characterRequestSeq = 0
    this.lastAcceptedCharSeq = -1
    this.recoverySendInFlight = false
    this.recoveryActive = false
    this.recoveryOwner = null
    // A device yanked mid-recovery also drops the transport lock; the REST
    // handler's finally will call endRecovery() too, but clear it here so a
    // UI-path recovery interrupted by unplug doesn't wedge setupInProgress.
    this.setupInProgress = false
  }

  resetUpdatePhase() {
    this.updatePhase = 'idle'
    this.emit('state-change', this.getDeviceState())
  }

  // ── Custom Firmware Flash (Drag & Drop) ──────────────────────────────

  /**
   * Analyze a firmware binary to determine signed/unsigned status,
   * version info, and compare with the currently-installed firmware.
   */
  analyzeFirmware(data: Buffer): {
    isSigned: boolean
    hasKpkyHeader: boolean
    detectedVersion: string | null
    payloadHash: string
    fileSize: number
    isBootloaderMode: boolean
    currentFirmwareVersion: string | null
    deviceBootloaderVersion: string | null
    currentFirmwareVerified: boolean | undefined
    isDowngrade: boolean
    isSameVersion: boolean
    willWipeDevice: boolean
    wipeReason?: WipeReason
    isBitcoinOnly: boolean
    bootloaderTooOld: boolean
    imageKind: FirmwareImageKind
    embeddedBootloader?: EmbeddedBootloader
  } {
    const fileSize = data.length
    const { kind: imageKind, embeddedBootloader } = classifyFirmwareImage(data, this.manifest?.hashes?.bootloader || {})
    const hasKpkyHeader = data.length >= 256
      && data[0] === 0x4B && data[1] === 0x50
      && data[2] === 0x4B && data[3] === 0x59 // "KPKY"

    // Hash the payload (skip 256-byte header for KPKY firmware, full file for bootloaders)
    const payload = hasKpkyHeader ? data.subarray(256) : data
    const payloadHash = sha256Hex(payload)

    // Signed = the header's three signatures verify against KeepKey's release
    // keys, as the bootloader checks them. Filled signature slots are not
    // enough: a test-key build fills them too, and the official bootloader
    // treats it as unsigned (and wipes the device crossing that boundary).
    const headerSigned = hasKpkyHeader && verifyFirmwareSignatures(new Uint8Array(data))

    // Manifest lookup — version label only. The manifest hash skips the
    // header that holds the signatures, so it cannot vouch for them.
    let manifestVersion: string | null = null

    if (this.manifest?.hashes) {
      const fwVersion = this.manifest.hashes.firmware?.[payloadHash]
      if (fwVersion) manifestVersion = fwVersion.replace(/^v/, '')
    }

    const isSigned = headerSigned

    // Version detection: manifest version is authoritative.
    // Fallback: scan binary for "VERSION" marker followed by semver pattern.
    // KeepKey firmware embeds "VERSION7.10.0" (no space) as a string constant.
    let detectedVersion = manifestVersion ?? embeddedBootloader?.version ?? null
    if (!detectedVersion) {
      const versionPattern = /VERSION(\d+\.\d+\.\d+)/
      // Search in the payload as a string (ASCII-safe scan)
      const asStr = payload.toString('ascii')
      const match = asStr.match(versionPattern)
      if (match) {
        detectedVersion = match[1]
      }
    }

    // Bitcoin-only variant detection. The BITCOIN_ONLY firmware build compiles in
    // the literal "KeepKeyBTC"/"EmulatorBTC" (fsm_msg_common.h, under #if BITCOIN_ONLY);
    // a full build never contains it. This is the only reliable signal at flash
    // time — the device can't report firmware_variant until it boots the new fw.
    const isBitcoinOnly = isBitcoinOnlyImage(payload)

    // Device state — distinguish bootloader mode from firmware mode
    const isBootloaderMode = this.cachedFeatures?.bootloaderMode === true
    // Use resolved BL version (hash→version from manifest) when raw features lack it
    const deviceBootloaderVersion = this.getDeviceState().bootloaderVersion || this.cachedFeatures?.bootloaderVersion || null

    // In bootloader mode, extractVersion() returns the BL version (not FW), but
    // the bootloader still reports the INSTALLED firmware's hash (usb_flash.c
    // handler_initialize, same meta+app hash as firmware mode), so the release
    // table names it. An unrecognized hash stays unknown — never a guess.
    const installed = this.installedFirmware()
    const currentFirmwareVersion = installed.version
    const currentFirmwareVerified = installed.verified

    // Version comparison (only meaningful when we know both versions)
    let isDowngrade = false
    let isSameVersion = false
    // Firmware images only: an updater's version is the BOOTLOADER's.
    if (imageKind === 'firmware' && detectedVersion && currentFirmwareVersion) {
      isSameVersion = detectedVersion === currentFirmwareVersion
      isDowngrade = this.versionLessThan(detectedVersion, currentFirmwareVersion)
    }

    // Crossing the signed/unsigned boundary in EITHER direction wipes the device
    // (bootloader should_restore). A downgrade wipes too: the older firmware
    // finds a newer storage format at boot and resets it (owner policy: a
    // downgrade wiping is expected; say so plainly). Unknown installed
    // firmware claims neither.
    const wipeReason = imageKind === 'firmware'
      ? flashWipeReason({
        isSigned, currentFirmwareVerified, isDowngrade,
        currentBitcoinOnly: installed.bitcoinOnly,
        targetBitcoinOnly: isBitcoinOnly,
        installedUnknown: installed.present && !currentFirmwareVersion,
        noFirmware: !installed.present,
      })
      : flashWipeReason({ isSigned, currentFirmwareVerified, isDowngrade })
    const willWipeDevice = wipeReason !== undefined

    return {
      isSigned,
      hasKpkyHeader,
      detectedVersion,
      payloadHash,
      fileSize,
      isBootloaderMode,
      currentFirmwareVersion,
      deviceBootloaderVersion,
      currentFirmwareVerified,
      isDowngrade,
      isSameVersion,
      willWipeDevice,
      wipeReason,
      isBitcoinOnly,
      bootloaderTooOld: bootloaderTooOldForFirmware({ imageKind, firmwareVersion: detectedVersion, bootloaderVersion: deviceBootloaderVersion }),
      imageKind,
      // An official bootloader inside an updater that does not itself verify
      // could be a decoy copy; only a signed updater vouches for it.
      embeddedBootloader: embeddedBootloader && { ...embeddedBootloader, official: embeddedBootloader.official && headerSigned },
    }
  }

  // ── Wallet Fingerprint (0th BTC address — identifies seed+passphrase) ───

  private cachedFingerprint: string | null = null

  // Tracks whether the user entered a non-empty passphrase this session.
  // An empty passphrase selects the standard wallet (safe to cache);
  // a non-empty one selects a hidden wallet (must not cache).
  private hiddenWalletActive = false
  // True if sendPassphrase() was called this session (vs reconnect with pre-cached passphrase)
  private passphraseSetThisSession = false

  /**
   * True when the current session is using a hidden (non-empty passphrase) wallet.
   * Hidden wallets MUST NOT have any data persisted to disk (addresses,
   * balances, snapshots, seed identity) — doing so leaks the existence and
   * contents of the hidden wallet.
   *
   * Note: an empty passphrase ("") selects the standard wallet and returns false,
   * even though the firmware still sets passphraseCached=true.
   *
   * On reconnect to a device with a pre-cached passphrase (not entered this
   * session), we conservatively assume hidden wallet since we can't distinguish.
   */
  get isPassphraseWallet(): boolean {
    return this.hiddenWalletActive
  }

  async getWalletFingerprint(): Promise<string> {
    const wallet = this.wallet
    if (!wallet) throw new Error('No device connected')
    if (this.cachedFingerprint) return this.cachedFingerprint
    const hidden = this.isPassphraseWallet
    const result = await (wallet as any).btcGetAddress({
      addressNList: [0x80000000 + 44, 0x80000000 + 0, 0x80000000 + 0, 0, 0],
      coin: 'Bitcoin',
      scriptType: 'p2pkh',
      showDisplay: false,
    })
    // btcGetAddress returns string in some adapters, {address} in others
    const address = typeof result === 'string' ? result : result?.address
    if (wallet !== this.wallet || hidden !== this.isPassphraseWallet) throw new Error('Wallet changed during fingerprint verification')
    if (!address) throw new Error('Failed to derive fingerprint address')
    this.cachedFingerprint = address
    return address
  }

  // ── Seed Change Detection ────────────────────────────────────────────
  //
  // The hardware deviceId (from Features) doesn't change when the seed
  // changes. On state → ready, derive ETH m/44'/60'/0'/0/0 and compare
  // against the last known address. If different, emit 'seed-changed'
  // so the app can reset in-memory caches and let fresh Pioneer data
  // overwrite the stale DB entries.

  private seedIdentity: { address: string; wallet: unknown; deviceId?: string; hidden: boolean } | null = null
  private get seedEthAddress(): string | null { return this.seedIdentity?.address ?? null }
  private set seedEthAddress(address: string | null) {
    this.seedIdentity = address ? { address, wallet: this.wallet, deviceId: this.cachedFeatures?.deviceId, hidden: this.isPassphraseWallet } : null
  }

  /** RAM only. A saved directory may be browsed during a device prompt, but
   * a previous connection's identity cannot authorize the new one. */
  get sessionSeedForDisplay(): string | null {
    const proof = this.seedIdentity
    return proof && this.wallet && proof.wallet === this.wallet && proof.deviceId === this.cachedFeatures?.deviceId
      && proof.hidden === this.isPassphraseWallet && this.lastState === 'ready' ? proof.address : null
  }

  get deviceOperationBusy(): boolean { return this.deviceOperations.busy || !!this.desktopOperation }

  /** The primary ETH address for the current seed (available after ready). */
  get currentSeedEthAddress(): string | null { return this.seedEthAddress }

  /**
   * Derive the seed-identity address (ETH m/44'/60'/0'/0/0) FRESH from the
   * device and return it. RAM-only: no settings write, no events — safe for
   * hidden wallets and callable on every balance fetch.
   *
   * This is the ground truth for the seed-staleness guard in getBalances:
   * cached classification (seedEthAddress) can be stale or null right after a
   * passphrase toggle / reconnect, so the guard re-reads the device instead of
   * trusting session state. Returns null if no wallet or derivation fails.
   */
  /**
   * Stable per-seed fingerprint. ETH primary address (m/44'/60'/0'/0/0) on
   * multi-chain firmware; btc-only firmware REFUSES ETH derivation, so fall back
   * to a fixed BTC address (m/84'/0'/0'/0/0, prefixed `btc:` so it can never
   * collide with an eth address). Deterministic per seed either way — which is
   * all the seed-change / wallet-scope / sweep-replay guards need.
   *
   * ponytail: a seed used first on multi-chain firmware then on btc-only (same
   * seed, different variant) fingerprints differently across the two. Harmless —
   * it emits a false "seed changed" (caches reset, fresh data reloads); it never
   * signs or loses funds. Revisit only if variant-swap-on-one-seed is a real flow.
   */
  private async deriveSeedFingerprint(): Promise<string | null> {
    const wallet = this.wallet
    if (!wallet) return null
    // Bitcoin-only firmware refuses ETH ("Unknown message"); asking anyway cost a
    // failed round trip on every connect. Go straight to the btc: fingerprint.
    const btcOnly = isBitcoinOnlyVariant(this.cachedFeatures?.firmwareVariant)
    if (!btcOnly) try {
      const result = await (wallet as any).ethGetAddress({
        addressNList: [0x80000000 + 44, 0x80000000 + 60, 0x80000000 + 0, 0, 0],
        showDisplay: false,
      })
      if (this.wallet !== wallet) return null
      const addr = (typeof result === 'string' ? result : result?.address)?.toLowerCase()
      if (addr) return addr
    } catch (err: any) {
      console.warn('[Engine] seed fingerprint (eth) failed:', err?.message)
    }
    // ETH produced no address — it threw, OR resolved undefined/{}/address-less.
    // Only btc-only firmware legitimately REFUSES ETH; on multi-chain firmware a
    // missing ETH address is a transient transport/USB hiccup, and flipping to the
    // btc: fingerprint would trigger a false "seed changed" purge. Multi-chain here
    // is uncertain → return null. (Guard sits AFTER the attempt so it catches the
    // resolve-empty case too, not just thrown errors.)
    if (this.wallet !== wallet) return null
    if (!isBitcoinOnlyVariant(this.cachedFeatures?.firmwareVariant)) {
      console.warn('[Engine] seed fingerprint: ETH unavailable on multi-chain fw — uncertain, returning null')
      return null
    }
    try {
      const result = await (wallet as any).btcGetAddress({
        addressNList: [0x80000000 + 84, 0x80000000 + 0, 0x80000000 + 0, 0, 0],
        coin: 'Bitcoin', scriptType: 'p2wpkh', showDisplay: false,
      })
      if (this.wallet !== wallet) return null
      const addr = (typeof result === 'string' ? result : result?.address)
      return addr ? `btc:${addr.toLowerCase()}` : null
    } catch (err: any) {
      console.warn('[Engine] seed fingerprint (btc fallback) failed:', err?.message)
      return null
    }
  }

  async deriveSeedIdentity(): Promise<string | null> {
    const wallet = this.wallet
    const addr = await this.deriveSeedFingerprint()
    if (this.wallet !== wallet) return null
    if (addr) this.seedEthAddress = addr
    return addr
  }

  /**
   * Hidden wallet: derive the seed identity IN MEMORY ONLY so getWalletDbScope()
   * works for fresh passphrase sessions. Deliberately NOT checkSeedIdentity():
   * that persists seed_eth_<deviceId> via setSetting, which would leave a disk
   * trace of the hidden wallet.
   */
  private async deriveHiddenWalletScopeInMemory(): Promise<void> {
    const wallet = this.wallet
    if (!wallet || !this.hiddenWalletActive) return
    try {
      const addr = await this.deriveSeedFingerprint()
      if (!addr || this.wallet !== wallet) return
      this.seedEthAddress = addr // RAM only — never written to disk for hidden wallets
      this.emit('wallet-scope-ready', { deviceId: this.cachedFeatures?.deviceId || 'unknown', seedAddress: addr })
      this.emit('state-change', this.getDeviceState())
    } catch (err: any) {
      console.warn('[Engine] Hidden-wallet scope derive failed (non-fatal):', err?.message)
    }
  }

  /**
   * Derive ETH primary address and check if the seed changed since last session.
   * Emits 'seed-changed' if the address differs from what's stored in settings DB.
   */
  async checkSeedIdentity(): Promise<void> {
    const wallet = this.wallet
    if (!wallet) return
    try {
      const addr = await this.deriveSeedFingerprint()
      if (this.wallet !== wallet) return
      if (!addr) {
        console.warn('[Engine] checkSeedIdentity: could not derive seed fingerprint')
        return
      }
      this.seedEthAddress = addr

      const deviceId = this.cachedFeatures?.deviceId || 'unknown'
      const { getSetting, setSetting } = await import('./db')
      const key = `seed_eth_${deviceId}`
      const stored = getSetting(key)?.toLowerCase() || null

      if (stored && stored !== addr) {
        console.warn(`[Engine] SEED CHANGED on ${deviceId}: ${stored.slice(0, 10)}... → ${addr.slice(0, 10)}...`)
        this.emit('seed-changed', { deviceId, oldAddress: stored, newAddress: addr })
      } else if (!stored) {
        console.log(`[Engine] First seed identity for ${deviceId}: ${addr.slice(0, 10)}...`)
      } else {
        console.log(`[Engine] Seed identity OK: ${addr.slice(0, 10)}...`)
      }
      setSetting(key, addr)
      this.emit('wallet-scope-ready', { deviceId, seedAddress: addr })
      this.emit('state-change', this.getDeviceState())
    } catch (err: any) {
      console.warn('[Engine] checkSeedIdentity failed:', err?.message)
    }
  }

  /**
   * On reconnect with a pre-cached passphrase, we conservatively assume hidden
   * wallet. This probe derives the ETH primary address and compares it against
   * the stored seed identity for this device.
   *
   * - Match      → standard wallet (reclassify, re-emit, save snapshot)
   * - Mismatch   → confirmed hidden wallet (stay conservative)
   * - No stored  → stay conservative. We CANNOT write anything to disk because
   *                the device may be in a hidden wallet cached from another app.
   *                Writing the address or a snapshot would break plausible
   *                deniability. Recovery: user re-enters passphrase through Vault
   *                (even empty), which calls sendPassphrase → checkSeedIdentity
   *                and bootstraps the identity safely.
   *
   * Session-safe: captures wallet ref + deviceId before the async call and
   * verifies both still match afterward to avoid stale-probe mutations.
   */
  private async probeReconnectPassphraseState(): Promise<void> {
    const probeWallet = this.wallet
    const probeDeviceId = this.cachedFeatures?.deviceId
    if (!probeWallet || !probeDeviceId) return

    const { getSetting } = await import('./db')
    const stored = getSetting(`seed_eth_${probeDeviceId}`)?.toLowerCase() || null
    if (!stored) {
      // No stored identity — fresh DB or reset. Cannot distinguish empty
      // passphrase (standard) from non-empty (hidden). Writing ANYTHING to
      // disk risks breaking plausible deniability for a hidden wallet user
      // under duress. Stay conservative; user must re-enter passphrase
      // through Vault to establish identity.
      console.log('[Engine] No stored seed identity — staying conservative (zero disk trace until passphrase re-entered through Vault)')
      return
    }

    let addr: string | null = null
    try {
      addr = await this.deriveSeedFingerprint()
    } catch (err: any) {
      console.warn('[Engine] Reconnect probe failed — staying conservative:', err?.message)
      return
    }
    if (!addr) return

    // Session guard: if wallet or deviceId changed during the await, discard
    if (this.wallet !== probeWallet || this.cachedFeatures?.deviceId !== probeDeviceId) {
      console.log('[Engine] Reconnect probe: session changed during probe — discarding result')
      return
    }

    if (addr === stored) {
      console.log('[Engine] Reconnect probe: ETH address matches stored identity — reclassifying as standard wallet')
      this.hiddenWalletActive = false
      this.seedEthAddress = addr
      this.emit('state-change', this.getDeviceState())
      // Now safe to run deferred standard-wallet operations
      try {
        const label = this.cachedFeatures?.label || ''
        const fwVer = this.extractVersion(this.cachedFeatures)
        saveDeviceSnapshot(probeDeviceId, label, fwVer, JSON.stringify(this.cachedFeatures))
      } catch { /* never block on cache failure */ }
    } else {
      console.log(`[Engine] Reconnect probe: ETH address differs from stored — confirmed hidden wallet`)
      this.seedEthAddress = addr
      // Re-emit so index.ts's ready handler re-runs the seed-staleness guard
      // with the now-known hidden identity (the match path above already emits;
      // without this, a confirmed-hidden reconnect never reconciles the
      // in-memory account managers and they keep the previous wallet's data).
      this.emit('state-change', this.getDeviceState())
    }
  }

  // ── BIP-85 Derived Seeds ────────────────────────────────────────────────

  async getBip85Mnemonic(opts: Bip85DeriveParams): Promise<Bip85DisplayResult> {
    if (!this.wallet) throw new Error('No device connected')
    if (![12, 18, 24].includes(opts.wordCount))
      throw new Error('wordCount must be 12, 18, or 24')
    if (!Number.isInteger(opts.index) || opts.index < 0 || opts.index > 2147483647)
      throw new Error('Index must be 0–2147483647')

    // Like PIN setup, every firmware ButtonRequest needs a decision in the
    // emulator window. This includes the word pages after the initial prompt.
    const wallet = this.wallet
    await this.confirmDeviceSetup(async () => {
      if (wallet !== this.wallet) throw new Error('Wallet changed during BIP-85 display')
      await (wallet as any).bip85GetMnemonic({ wordCount: opts.wordCount, index: opts.index })
    }, 'bip85GetMnemonic')

    // Seed is displayed on device screen only — never returned over USB
    return {
      displayed: true,
      wordCount: opts.wordCount,
      index: opts.index,
      derivationPath: `m/83696968'/39'/0'/${opts.wordCount}'/${opts.index}'`,
    }
  }

  /**
   * Flash a custom firmware binary (from drag & drop).
   * The binary is sent as raw Buffer data from the frontend.
   */
  async flashCustomFirmware(data: Buffer) {
    if (!this.wallet) throw new Error('No device connected')
    // Firmware can only be written in bootloader (updater) mode. Erasing a
    // wallet-mode device stalls the synchronous HID read (see firmwareErase
    // note below) — the flash hangs on "do not unplug" with no recovery. Fail
    // fast with an actionable message instead. The UI gates on this too, but
    // guard here so any RPC caller can't brick the flow.
    if (this.cachedFeatures?.bootloaderMode !== true) {
      throw new Error('Device is not in bootloader mode. Unplug your KeepKey, hold the button, and plug it back in while holding to enter bootloader mode, then try again.')
    }
    // Firmware 7.x does not run on a 1.x bootloader. The dialog disables the
    // button; refuse here too so no RPC caller can flash past it.
    if (this.analyzeFirmware(data).bootloaderTooOld) {
      throw new Error(`Bootloader ${this.getDeviceState().bootloaderVersion} is too old for this firmware. Update the bootloader first.`)
    }
    this.updatePhase = 'flashing'
    this.emit('state-change', this.getDeviceState())
    this.emit('firmware-progress', { percent: 0, stage: 'preparingCustom', message: 'Preparing custom firmware...' })

    try {
      // See note in startBootloaderUpdate: no JS timeout can cover a readSync
      // stall; real fix is async HID reads in hdwallet.
      this.emit('firmware-progress', { percent: 20, stage: 'confirmErase', message: 'Confirm on device, then erasing current firmware...' })
      await this.wallet.firmwareErase()

      this.emit('firmware-progress', { percent: 50, stage: 'uploadFirmware', message: 'Look at your KeepKey — confirm the upload if prompted (unsigned firmware needs on-device approval)…' })
      await this.wallet.firmwareUpload(data)

      this.emit('firmware-progress', { percent: 90, stage: 'rebooting', message: 'Keep your KeepKey connected until its screen asks you to unplug it.' })
      this.updatePhase = 'rebooting'
      this.sawDetachSinceFlash = false
      this.clearWallet()
      this.emit('state-change', this.getDeviceState())
      this.emit('firmware-progress', { percent: 100, stage: 'complete', message: 'Custom firmware flash complete' })
      this.startRebootPoll()
    } catch (err: any) {
      this.updatePhase = 'idle'
      this.emit('state-change', this.getDeviceState())
      this.emit('firmware-progress', {
        percent: 0,
        stage: 'failed', message: 'Custom firmware flash failed',
        error: extractErrorMessage(err),
      })
      throw err
    }
  }
}
