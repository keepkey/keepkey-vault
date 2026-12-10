import { useUiTranslation } from "./i18n/ui"
import { useState, useEffect, useCallback, useRef } from "react"
import { autoUnlockKey, resolveAppPhase, showWatchOnly, unlockErrorText, watchOnlyEndsForDevice } from "../shared/app-phase"
import { Box, Flex, Text, Button } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import { PinEntry } from "./components/device/PinEntry"
import { PassphraseEntry } from "./components/device/PassphraseEntry"
import { RecoveryWordEntry } from "./components/device/RecoveryWordEntry"
import { PairingApproval } from "./components/device/PairingApproval"
import { SigningApproval } from "./components/device/SigningApproval"
import { ApiAuditLog } from "./components/ApiAuditLog"
import { PairedAppsPanel } from "./components/PairedAppsPanel"
import { MobilePairingDialog } from "./components/MobilePairingDialog"
import { MobilePanel } from "./components/MobilePanel"
import { WalletConnectPanel } from "./components/WalletConnectPanel"
import { FirmwareDropZone } from "./components/FirmwareDropZone"
import { BitcoinQrImport } from "./components/BitcoinQrImport"
import { MultisigPolicyDialog } from "./components/MultisigPolicyDialog"
import { SafeMultisigView } from "./components/SafeMultisigView"
import { PsbtSignDialog } from "./components/PsbtSignDialog"
import { BroadcastSignedDialog } from "./components/BroadcastSignedDialog"
import { WatchOnlyImportDialog } from "./components/WatchOnlyImportDialog"
import { SplashScreen } from "./components/SplashScreen"
import { ConnectDock, ConnectFlow, ConnectHome } from "./components/flow/ConnectFlow"
import { connectView, type ConnectView } from "../shared/connect-flow"
import { isBitcoinOnlyVariant } from "../shared/flags"
import { useOnline } from "./hooks/useOnline"
import { useBtcNodeStatus } from "./hooks/useBtcNodeStatus"
import { useBtcMultisigEnabled } from "./hooks/useBtcMultisigEnabled"
import { OfflineBanner } from "./components/OfflineBanner"
import { NodeStatusBar } from "./components/NodeStatusBar"
import { NodeConnectedDialog } from "./components/NodeConnectedDialog"
import { BitcoinOnlyOnboardingDialog } from "./components/BitcoinOnlyOnboardingDialog"
import { NetworkPickerDialog } from "./components/NetworkPickerDialog"
import { usbConnectionErrorKind, isPairTimeout, type UsbConnectionErrorKind } from "../shared/usb-connection-error"
import { DeviceGrid } from "./components/DeviceGrid"
import type { VaultIdentity } from "../shared/vault-identity"
import { VaultIdentityDialog } from "./components/VaultCards"
import { EmulatorWalletChooser, loadEmulatorFirmware, type EmulatorFirmwareChoices } from "./components/EmulatorWalletChooser"
import { WindowsUsbTroubleshooter } from "./components/WindowsUsbTroubleshooter"
import { IS_WINDOWS } from "./lib/platform"
import { OobSetupWizard } from "./components/OobSetupWizard"
import { TopNav, SplashNav } from "./components/TopNav"
import { WindowResizeHandles } from "./components/WindowResizeHandles"
import type { NavTab } from "./components/TopNav"
import { SharedDashboard } from "./components/SharedDashboard"
import { Dashboard } from "./components/Dashboard"
import { CommandPalette } from "./components/CommandPalette"
import { useLatestBalances } from "./lib/commandBus"
import { AppStore } from "./components/AppStore"
import { AddressBookView } from "./components/AddressBookView"
import { DeviceSettingsDrawer } from "./components/DeviceSettingsDrawer"
import { UpdateBanner } from "./components/UpdateBanner"
import { IncomingTxToast, type IncomingTx } from "./components/IncomingTxToast"
import { useDeviceState } from "./hooks/useDeviceState"
import { useUpdateState } from "./hooks/useUpdateState"
import { rpcRequest, onRpcMessage, rpcFire } from "./lib/rpc"
import { useAppSettingsLoader } from "./hooks/useAppSettingsLoader"
import { dispatchBackendSettingsChanged } from "./lib/app-settings-loader"
import { CHAINS, customChainToChainDef, findChainByNetwork, isChainSupported, type ChainDef } from "../shared/chains"
import { loadSupportedChains } from "../shared/swap-support-matrix"
import { Z } from "./lib/z-index"
import { ActivityTracker } from "./components/ActivityTracker"
import { SwapRpcMount } from "./components/SwapRpcMount"
import { NAV_CONTENT_OFFSET, NAV_CONTENT_OFFSET_WITH_BANNER } from "./layout"
import type { PinRequestType, PairingRequestInfo, SigningRequestInfo, ApiLogEntry, AppSettings, EmulatorStatus, EmulatorWalletInfo, CustomChain } from "../shared/types"

type SigningPhase = "approve" | "sending-payload" | "device-confirm"

const SIGNING_PAYLOAD_MIN_MS = 15000

// Splash copy for a device error: the reason in plain words, then what to do.
const DEVICE_ERROR_COPY: Record<UsbConnectionErrorKind, { status: string; hint: string }> = {
	"in-use": { status: "deviceErrorInUse", hint: "deviceErrorInUseHint" },
	disconnected: { status: "deviceErrorDisconnected", hint: "deviceErrorDisconnectedHint" },
	"not-responding": { status: "deviceErrorNotResponding", hint: "deviceErrorNotRespondingHint" },
	unknown: { status: "deviceErrorUnknown", hint: "tryUnplugging" },
}
const DEVICE_ERROR_DEFAULTS: Record<UsbConnectionErrorKind, { status: string; hint: string }> = {
	"in-use": { status: "Another app is using your KeepKey", hint: "Close other wallet apps or browser tabs connected to it, then unplug and replug your KeepKey." },
	disconnected: { status: "Your KeepKey was disconnected", hint: "Plug it back in. If it keeps dropping, try another cable or USB port." },
	"not-responding": { status: "Your KeepKey stopped responding", hint: "Unplug and replug your KeepKey. If it happens again, try another cable or USB port." },
	unknown: { status: "Can't connect to your KeepKey", hint: "Try unplugging and replugging your KeepKey." },
}

// Pairing timed out on the claimed screen, which keeps retrying: mostly a KeepKey
// counting down after wrong PINs. It answers nothing until the wait ends, and a
// replug starts the wait again, so say to leave it plugged in.
const NOT_ANSWERING = { status: "deviceErrorNotAnswering", hint: "deviceErrorNotAnsweringHint" }
const NOT_ANSWERING_DEFAULTS = { status: "Your KeepKey isn't answering yet", hint: "If its screen says \"Previous PIN Failures: Wait\", leave it plugged in and keep this window open: Desktop connects by itself when the wait ends. Unplugging starts the wait again. If the KeepKey shows no countdown, try another cable or USB port." }

function App() {
  const uiText = useUiTranslation()
  const multisigEnabled = useBtcMultisigEnabled()

	const { t, i18n } = useTranslation()
	useEffect(() => {
		const syncLanguage = (language: string) => { void rpcRequest('setAppLanguage', { language }).catch(() => {}) }
		syncLanguage(i18n.resolvedLanguage || i18n.language || 'en')
		i18n.on('languageChanged', syncLanguage)
		return () => { i18n.off('languageChanged', syncLanguage) }
	}, [i18n])
	const deviceState = useDeviceState()
	const update = useUpdateState()
	const [wizardComplete, setWizardComplete] = useState(false)
	const [setupInProgress, setSetupInProgress] = useState(false)
	// Wallet generated during this session's setup: balances are known to be 0,
	// so the dashboard shows 0 while it confirms instead of a wall of spinners.
	const [freshWallet, setFreshWallet] = useState(false)
	const handleWalletCreated = useCallback(() => setFreshWallet(true), [])
	// Session-only firmware-update skip. When the user chooses "skip" in the OOB
	// wizard's firmware step we let them into the app on the older firmware, but
	// we deliberately never persist this — it resets on disconnect so the update
	// is re-offered on every reconnect.
	const [firmwareSkipped, setFirmwareSkipped] = useState(false)
	// Asked for from the bootloader screen: run setup's firmware step on a device that needs nothing.
	const [reinstallOfficial, setReinstallOfficial] = useState(false)
	// Ref-based OOB lock: once the device enters an OOB state, keep the wizard
	// mounted through disconnects. The state-based setupInProgress can lose races
	// with React render batching on fast USB detach/reattach cycles (Windows).
	const oobEnteredRef = useRef(false)
	const oobClaimStuckSince = useRef<number | null>(null)

	// If the device drops back into a setup state (wiped, or rebooted uninitialized
	// after a firmware flash) once the wizard already completed, wizardComplete is
	// stuck true — Dashboard, which normally consumes it, only mounts when ready, so
	// it never clears. That forces the app to the wallet-picker splash instead of
	// re-opening onboarding. Clear it so the OOB wizard can mount again.
	useEffect(() => {
		if (wizardComplete && ["bootloader", "needs_firmware", "needs_init"].includes(deviceState.state)) {
			setWizardComplete(false)
		}
	}, [wizardComplete, deviceState.state])
	// A seed restore (needs_init → ready) can finish without the wizard's
	// onComplete reaching Dashboard (the effect above clears it while the state
	// is still needs_init). Treat the transition itself as a new seed so the
	// Dashboard runs its one-shot full sync instead of showing "—" until refresh.
	const [seedInitialized, setSeedInitialized] = useState(false)
	const prevDeviceStateRef = useRef(deviceState.state)
	useEffect(() => {
		if (prevDeviceStateRef.current === 'needs_init' && deviceState.state === 'ready') setSeedInitialized(true)
		prevDeviceStateRef.current = deviceState.state
	}, [deviceState.state])
	const [portfolioLoaded, setPortfolioLoaded] = useState(false)
	// The connect flow closed by the user, for the screen it was closed on: a new screen reopens it.
	const [flowClosedFor, setFlowClosedFor] = useState<ConnectView | null>(null)
	// Hold the bitcoin-only branded splash for a beat on startup so it's actually
	// seen — a purged btc-only device loads its (BTC-only) portfolio near-instantly,
	// which would otherwise flash the splash by. Cleared by a timer once connected.
	const [btcSplashHold, setBtcSplashHold] = useState(false)
	const [settingsOpen, setSettingsOpen] = useState(false)
	const [activeTab, setActiveTab] = useState<NavTab>("vault")
	const [viewingVault, setViewingVault] = useState<VaultIdentity | null>(null)
	const [vaultDetailsOpen, setVaultDetailsOpen] = useState(false)
	useEffect(() => onRpcMessage('wallet-data-purged', () => { setViewingVault(null); setVaultDetailsOpen(false) }), [])
	// Multisig switched off while its tab is open: the tab disappears, so leave it.
	useEffect(() => {
		if (multisigEnabled) return
		if (activeTab === "multisig") setActiveTab("vault")
		setViewingVault(null); setVaultDetailsOpen(false)
	}, [activeTab, multisigEnabled])
	const [paletteOpen, setPaletteOpen] = useState(false)
	const paletteBalances = useLatestBalances()
	const [updateDismissed, setUpdateDismissed] = useState(false)
	const [appVersion, setAppVersion] = useState<{ version: string; channel: string } | null>(null)
	const [restApiEnabled, setRestApiEnabled] = useState(false)
	const [walletConnectEnabled, setWalletConnectEnabled] = useState(true)
	const [hiveEnabled, setHiveEnabled] = useState(false)
	const [emulatorEnabled, setEmulatorEnabled] = useState(false)
	const [offlineModeSetting, setOfflineModeSetting] = useState(false)
	// One-time btc-only data-source onboarding. Starts true so it never flashes
	// before settings load; the real value arrives from getAppSettings.
	const [btcOnboardingSeen, setBtcOnboardingSeen] = useState(true)
	const [btcOnboardingDismissed, setBtcOnboardingDismissed] = useState(false)
	// Network picker: asked once before the first multi-chain dashboard load, then from Settings.
	const [networksChosen, setNetworksChosen] = useState(true)
	const [disabledNetworks, setDisabledNetworks] = useState<string[]>([])
	const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
	const [btcNodeEnabledSetting, setBtcNodeEnabledSetting] = useState(false)
	const [nodeDialogOpen, setNodeDialogOpen] = useState(false)
	// Skip the reachability probe when airplane mode is on — we already know we're
	// offline and must make zero network calls.
	const { online, unreachableServer } = useOnline(!offlineModeSetting)
	// Self-host node status for the bottom bar (skip while offline — no point probing).
	const nodeStatus = useBtcNodeStatus(btcNodeEnabledSetting && !(offlineModeSetting || !online))
	const [pendingAppUrl, setPendingAppUrl] = useState<string | null>(null)
	const [pendingWcOpen, setPendingWcOpen] = useState(false)
	const [enablingApi, setEnablingApi] = useState(false)
	const [startingEmulator, setStartingEmulator] = useState(false)
	const [emulatorStartError, setEmulatorStartError] = useState<string | null>(null)

	// Escape hatch for hardware onboarding: development must never strand an
	// operator in Welcome/Intro when they intend to use an emulator instead.
	// null = closed. The wallet is always chosen by name; nothing is picked for the user.
	const [emulatorChoices, setEmulatorChoices] = useState<EmulatorWalletInfo[] | null>(null)
	const [emulatorFirmware, setEmulatorFirmware] = useState<EmulatorFirmwareChoices | null>(null)
	const startEmulatorFromSetup = useCallback(async (name: string, buildId?: string | null) => {
		if (startingEmulator) return
		setStartingEmulator(true)
		setEmulatorStartError(null)
		try {
			if (!emulatorEnabled) {
				const settings = await rpcRequest<AppSettings>('setEmulatorEnabled', { enabled: true }, 10000)
				setEmulatorEnabled(settings.emulatorEnabled)
			}
			try { await rpcRequest('emulatorPair', undefined, 10000) } catch { /* already paired */ }
			await rpcRequest('emulatorSwitchWallet', { name, buildId }, 30000)
			setEmulatorChoices(null)
			oobEnteredRef.current = false
			setSetupInProgress(false)
		} catch (error: any) {
			setEmulatorStartError(error?.message || 'Emulator failed to start')
		} finally {
			setStartingEmulator(false)
		}
	}, [emulatorEnabled, startingEmulator])

	// ── WalletConnect sidebar ────────────────────────────────────
	const [wcPanelOpen, setWcPanelOpen] = useState(false)
	const [wcUri, setWcUri] = useState<string | null>(null)
	const [wcNotSupportedOpen, setWcNotSupportedOpen] = useState(false)

	// ── Watch-only mode ──────────────────────────────────────────
	const [watchOnlyAvailable, setWatchOnlyAvailable] = useState(false)
	const [watchOnlyMode, setWatchOnlyMode] = useState(false)
	const [watchOnlyDeviceId, setWatchOnlyDeviceId] = useState<string | undefined>(undefined)
	const [watchOnlyLabel, setWatchOnlyLabel] = useState("")
	const [watchOnlyLastSynced, setWatchOnlyLastSynced] = useState(0)
	// A KeepKey connected while watching that does not hold the watched wallet ("other"), or could not be asked ("unchecked").
	const [watchOnlyOtherDevice, setWatchOnlyOtherDevice] = useState<"other" | "unchecked" | null>(null)
	const [watchOnlyScope, setWatchOnlyScope] = useState<{ deviceId?: string; bitcoinOnly: boolean }>({ bitcoinOnly: true })
	const handleOpenVault = useCallback((vault: VaultIdentity) => {
		setWatchOnlyMode(false)
		setVaultDetailsOpen(false)
		// Leave a device's cached-view restrictions before loading a separate
		// account scope. In particular a watched BTC wallet must not hide Base.
		void rpcRequest('watchOnlySetView', { active: false }).catch(() => {}).then(() => setViewingVault(vault))
	}, [])


	// A failed read is retried instead of leaving Zcash/Hive hidden until something else changes (audit v6 H10).
	const refreshSettings = useAppSettingsLoader((s: AppSettings) => {
		setRestApiEnabled(s.restApiEnabled); setWalletConnectEnabled(s.walletConnectEnabled); setEmulatorEnabled(s.emulatorEnabled); setHiveEnabled(s.hiveEnabled); setOfflineModeSetting(s.offlineMode); setBtcOnboardingSeen(s.btcOnboardingShown); setBtcNodeEnabledSetting(s.btcNodeEnabled); setNetworksChosen(s.networksChosen); setDisabledNetworks(s.disabledNetworks)
		if (s.pioneerApiBase) loadSupportedChains(s.pioneerApiBase).catch(() => {})
	}, 30000)

	// The backend changes some flags itself (Zcash/Hive follow the device firmware). Its push becomes the same window
	// event the UI dispatches, so every settings reader refreshes.
	useEffect(() => onRpcMessage('settings-changed', () => dispatchBackendSettingsChanged('push')), [])

	// Fetch app version + REST API state on mount
	useEffect(() => {
		rpcRequest<{ version: string; channel: string }>("getAppVersion")
			.then(setAppVersion)
			.catch(() => {})
		refreshSettings()
		// Other surfaces (settings drawer close, drop-zone dylib install) flip
		// server-side flags then dispatch this event so the React tree picks up
		// the new state without waiting for the user to reopen settings.
		window.addEventListener("keepkey-settings-changed", refreshSettings)
		return () => window.removeEventListener("keepkey-settings-changed", refreshSettings)
		// hiveEnabled is derived from the connected device's firmware, so refetch
		// whenever the reported version changes (connect / swap / upgrade).
	}, [deviceState.firmwareVersion, refreshSettings])

	// Re-offer a skipped firmware update on every reconnect: clear the skip flag
	// once the device is fully unplugged so the next connect routes back through
	// the firmware step instead of silently staying on the dashboard.
	useEffect(() => {
		if (deviceState.state === "disconnected") setFirmwareSkipped(false)
	}, [deviceState.state])

	// Hold the bitcoin-only branded splash ~2.2s once a btc-only device is
	// detected, so it's actually seen on startup instead of flashing by (a purged
	// btc-only device loads its BTC-only portfolio near-instantly). Re-arms on the
	// state/variant settling; a non-btc or disconnected device clears it.
	useEffect(() => {
		if (deviceState.state === "disconnected" || !isBitcoinOnlyVariant(deviceState.firmwareVariant)) {
			setBtcSplashHold(false)
			return
		}
		setBtcSplashHold(true)
		const t = setTimeout(() => setBtcSplashHold(false), 2200)
		return () => clearTimeout(t)
	}, [deviceState.state, deviceState.firmwareVariant])

	// A firmware swap can occur while Vault is sitting on Explore or has an old
	// WalletConnect panel open. Move to the only valid portfolio and close the
	// multi-chain surface as soon as the device reports its BTC-only identity.
	useEffect(() => {
		if (!isBitcoinOnlyVariant(deviceState.firmwareVariant)) return
		setActiveTab("vault")
		setWcPanelOpen(false)
		setWcUri(null)
	}, [deviceState.firmwareVariant])

	// ── REST API UI-active handshake ─────────────────────────────────
	// The Bun process refuses to serve pubkeys/addresses on port 1646 unless
	// the Vault UI signals it's open + heartbeats regularly. `viewDeviceId`
	// scopes serving to the device the user currently has open, so a
	// 3rd-party request can never get xpubs from a device the user isn't
	// actively viewing (incl. watch-only mode which uses the cached device).
	//
	// Defer activation until we know which device the UI is bound to. On
	// fresh mount `deviceState.deviceId` is null until the engine state
	// machine reports `ready`; activating with viewDeviceId=null in that
	// window would let a stale on-disk pubkey cache from a prior session
	// be served against the wrong (or no) device, since requireUiActive
	// only enforces device matching when uiState.viewDeviceId is truthy.
	useEffect(() => {
		const viewDeviceId = watchOnlyMode ? (watchOnlyDeviceId ?? null) : (deviceState.deviceId ?? null)
		if (!viewDeviceId) return
		rpcRequest("uiSetActive", { active: true, viewDeviceId }).catch(() => {})
		const heartbeat = setInterval(() => {
			rpcRequest("uiHeartbeat", { viewDeviceId }).catch(() => {})
		}, 15_000)
		const beforeUnload = () => {
			try { rpcRequest("uiSetActive", { active: false, viewDeviceId: null }).catch(() => {}) } catch { /* ignore */ }
		}
		window.addEventListener("beforeunload", beforeUnload)
		return () => {
			clearInterval(heartbeat)
			window.removeEventListener("beforeunload", beforeUnload)
			rpcRequest("uiSetActive", { active: false, viewDeviceId: null }).catch(() => {})
		}
	}, [deviceState.deviceId, watchOnlyMode, watchOnlyDeviceId])

	// Reset dismiss when update phase transitions to available or ready
	useEffect(() => {
		if (update.phase === "available" || update.phase === "ready") {
			setUpdateDismissed(false)
		}
	}, [update.phase])

	// ── Command Palette (⌘K / Ctrl+K) ───────────────────────────────
	// Global toggle. Ignore presses while the user is typing in an input or
	// textarea so we don't hijack search fields elsewhere in the app.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K"))) return
			const target = e.target
			// Allow toggle from inside the palette's own input — only ignore other inputs.
			if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
				const insidePalette = (target as HTMLElement).closest('[aria-label="Command Palette"]')
				if (!insidePalette) return
			}
			e.preventDefault()
			setPaletteOpen((o) => !o)
		}
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	}, [])

	// ── PIN overlay ─────────────────────────────────────────────────
	const [pinRequestType, setPinRequestType] = useState<PinRequestType | null>(null)
	const [pinFailed, setPinFailed] = useState(false)
	const [pinErrorDetail, setPinErrorDetail] = useState<{ code?: number; message?: string } | null>(null)
	const [pinRequestSeq, setPinRequestSeq] = useState(0)
	const [unlocking, setUnlocking] = useState(false)
	const [unlockError, setUnlockError] = useState<string | null>(null)
	const unlockAttempt = useRef(0)
	const unlockPending = useRef(false)
	const unlockConnection = useRef({ id: deviceState.deviceId, transport: deviceState.activeTransport })
	const unlockPaused = !!deviceState.pinUnlockPaused
	const handleRequestUnlock = useCallback(async () => {
		// Cancelled during the countdown: the first request is still pending.
		// Unlock again takes it back instead of starting a new full wait.
		if (unlockPending.current) {
			if (unlockPaused) void rpcRequest("requestDeviceUnlock", undefined, 0).catch(() => {})
			return
		}
		const attempt = ++unlockAttempt.current
		unlockPending.current = true
		setUnlocking(true)
		setUnlockError(null)
		try {
			await rpcRequest("requestDeviceUnlock", undefined, 0)
		} catch (error: any) {
			if (unlockAttempt.current === attempt) setUnlockError(unlockErrorText(error, uiText("Unable to unlock KeepKey")))
		} finally {
			if (unlockAttempt.current === attempt) {
				unlockPending.current = false
				setUnlocking(false)
			}
		}
	}, [uiText, unlockPaused])
	useEffect(() => {
		const changed = unlockConnection.current.id !== deviceState.deviceId || unlockConnection.current.transport !== deviceState.activeTransport
		unlockConnection.current = { id: deviceState.deviceId, transport: deviceState.activeTransport }
		if (changed || (deviceState.state !== "needs_pin" && deviceState.state !== "needs_passphrase")) {
			unlockAttempt.current++
			unlockPending.current = false
			setUnlocking(false)
			setUnlockError(null)
		}
	}, [deviceState.state, deviceState.deviceId, deviceState.activeTransport])

	useEffect(() => {
		return onRpcMessage("pin-request", (payload) => {
			setUnlockError(null)
			setPinRequestType(payload.type as PinRequestType)
			setPinRequestSeq((n) => n + 1) // device re-scrambled its matrix — clear partial entry
		})
	}, [])

	// Listen for pin-error from backend (wrong PIN detected).
	// Reset pinFailed first so the false→true transition fires the
	// useEffect inside PinEntry even if it was already true.
	useEffect(() => {
		return onRpcMessage("pin-error", (detail) => {
			setPinErrorDetail(detail ?? null)
			setUnlockError(detail?.code === 7 ? t("pin.incorrectPin", { ns: "device" }) : detail?.message || uiText("Unable to unlock KeepKey"))
			setPinFailed(false)
			// Batch in next tick so React sees the transition
			queueMicrotask(() => setPinFailed(true))
		})
	}, [t, uiText])

	const handlePinSubmit = useCallback(async (pin: string) => {
		setPinFailed(false)
		// Clear the submitted matrix before sending. Firmware can ask for the
		// next matrix while sendPin is pending; its event must stay visible.
		setPinRequestType(null)
		try { await rpcRequest("sendPin", { pin }) } catch (e) { console.error("sendPin:", e) }
	}, [])

	const handlePinCancel = useCallback(() => {
		setPinRequestType(null)
		setPinFailed(false)
		// Dismissing a real prompt also cancels the operation that owns it.
		void rpcRequest("cancelDeviceSigning", undefined, 0).catch((e) => console.error("cancel PIN:", e))
	}, [])

	const handlePinWipe = useCallback(async () => {
		// Errors propagate to PinEntry, which shows them and keeps the overlay open.
		await rpcRequest("wipeDevice", undefined, 0)
		setPinRequestType(null)
		setPinFailed(false)
	}, [])

	// ── Passphrase overlay ──────────────────────────────────────────
	const [passphraseRequested, setPassphraseRequested] = useState(false)

	useEffect(() => {
		return onRpcMessage("passphrase-request", () => {
			setPinRequestType(null) // PIN was already handled — dismiss its overlay
			setPassphraseRequested(true)
		})
	}, [])

	const handlePassphraseSubmit = useCallback(async (passphrase: string) => {
		try { await rpcRequest("sendPassphrase", { passphrase }) } catch (e) { console.error("sendPassphrase:", e) }
		setPinRequestType(null)
		// Don't dismiss overlay here — sendPassphrase returns instantly (omitLock/noWait)
		// but the device still needs physical confirmation. The overlay stays visible
		// showing "Confirm on your KeepKey" until state transitions to 'ready'.
	}, [])

	const handlePassphraseCancel = useCallback(() => {
		setPinRequestType(null)
		setPassphraseRequested(false)
		void rpcRequest("cancelDeviceSigning", undefined, 0).catch((e) => console.error("cancel passphrase:", e))
	}, [])

	// A rapid disconnect/reconnect can be batched into one React render. Retire
	// the old prompt as each event arrives, before a new connection's PIN event
	// can open its own matrix. Never let a PIN typed for one device reach another.
	const promptConnection = useRef<string | null>(null)
	useEffect(() => onRpcMessage("device-state", (state) => {
		const connection = `${state.deviceId || ''}:${state.activeTransport || ''}`
		const retired = (promptConnection.current !== null && promptConnection.current !== connection) || ["disconnected", "connected_unpaired", "error", "bootloader", "needs_firmware", "needs_init"].includes(state.state)
		promptConnection.current = connection
		if (retired) {
			setPinRequestType(null)
			setPassphraseRequested(false)
			setPinFailed(false)
			unlockAttempt.current++
			unlockPending.current = false
			setUnlocking(false)
			setUnlockError(null)
		}
		if (state.state === "needs_passphrase") setPinRequestType(null)
		if (state.state === "needs_pin") setPassphraseRequested(false)
	}), [])

	// ── Pairing approval overlay ────────────────────────────────────
	const [pairRequest, setPairRequest] = useState<PairingRequestInfo | null>(null)

	useEffect(() => {
		const unsub1 = onRpcMessage("pair-request", (payload) => {
			setPairRequest(payload as PairingRequestInfo)
		})
		// Dismiss overlay on timeout or external resolution
		const unsub2 = onRpcMessage("pair-dismissed", () => {
			setPairRequest(null)
		})
		return () => { unsub1(); unsub2() }
	}, [])

	// The request id ties the click to the request on screen, never to one that replaced it.
	const handleApprovePairing = useCallback(async () => {
		if (!pairRequest) return
		try { await rpcRequest("approvePairing", { requestId: pairRequest.requestId }) } catch (e) { console.error("approvePairing:", e) }
		setPairRequest(null)
	}, [pairRequest])

	const handleRejectPairing = useCallback(async () => {
		if (!pairRequest) return
		try { await rpcRequest("rejectPairing", { requestId: pairRequest.requestId }) } catch (e) { console.error("rejectPairing:", e) }
		setPairRequest(null)
	}, [pairRequest])

	// ── Signing approval overlay ────────────────────────────────────
	const [signingRequest, setSigningRequest] = useState<SigningRequestInfo | null>(null)
	const [signingPhase, setSigningPhase] = useState<SigningPhase>('approve')
	const [deviceReviewPrompts, setDeviceReviewPrompts] = useState(0)
	const signingRequestRef = useRef<SigningRequestInfo | null>(null)
	const signingPhaseRef = useRef<SigningPhase>('approve')
	const signingPayloadStartedAt = useRef<number | null>(null)
	const signingConfirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

	const setSigningPhaseTracked = useCallback((phase: SigningPhase) => {
		signingPhaseRef.current = phase
		setSigningPhase(phase)
	}, [])

	const clearSigningConfirmTimer = useCallback(() => {
		if (signingConfirmTimer.current) {
			clearTimeout(signingConfirmTimer.current)
			signingConfirmTimer.current = null
		}
	}, [])

	useEffect(() => {
		const unsub1 = onRpcMessage("signing-request", (payload) => {
			clearSigningConfirmTimer()
			signingPayloadStartedAt.current = null
			const request = payload as SigningRequestInfo
			signingRequestRef.current = request
			setDeviceReviewPrompts(0)
			setSigningPhaseTracked('approve')
			setSigningRequest(request)
		})
		const unsub2 = onRpcMessage("signing-dismissed", () => {
			clearSigningConfirmTimer()
			signingPayloadStartedAt.current = null
			signingRequestRef.current = null
			setSigningRequest(null)
			setSigningPhaseTracked('approve')
		})
		// The device now signs something other than the approved card described
		// (a refused description): show that card instead, in the same phase.
		const unsub3 = onRpcMessage("signing-updated", (payload) => {
			const request = payload as SigningRequestInfo
			if (signingRequestRef.current?.id !== request.id) return
			signingRequestRef.current = request
			setSigningRequest(request)
		})
		return () => { unsub1(); unsub2(); unsub3() }
	}, [clearSigningConfirmTimer, setSigningPhaseTracked])

	useEffect(() => {
		return () => clearSigningConfirmTimer()
	}, [clearSigningConfirmTimer])

	useEffect(() => {
		return onRpcMessage("device-button-request", () => {
			if (!signingRequestRef.current || signingPhaseRef.current === 'approve') return
			setDeviceReviewPrompts(count => count + 1)
			if (signingPhaseRef.current !== 'sending-payload') return

			const startedAt = signingPayloadStartedAt.current ?? Date.now()
			const elapsedMs = Date.now() - startedAt
			const delayMs = Math.max(0, SIGNING_PAYLOAD_MIN_MS - elapsedMs)

			clearSigningConfirmTimer()
			signingConfirmTimer.current = setTimeout(() => {
				signingConfirmTimer.current = null
				if (signingPhaseRef.current === 'sending-payload') {
					setSigningPhaseTracked('device-confirm')
				}
			}, delayMs)
		})
	}, [clearSigningConfirmTimer, setSigningPhaseTracked])

	const handleApproveSign = useCallback(async (approval?: { allowBlindSigning?: boolean }) => {
		if (!signingRequest) return
		clearSigningConfirmTimer()
		signingPayloadStartedAt.current = Date.now()
		// The backend is now unblocked and can start writing the request to the
		// device. Wait for the real device ButtonRequest before asking the user
		// to press the physical button.
		setSigningPhaseTracked('sending-payload')
		try {
			await rpcRequest("approveSigningRequest", {
				id: signingRequest.id,
				...(approval?.allowBlindSigning === true ? { allowBlindSigning: true } : {}),
			})
		} catch (e) {
			console.error("approveSign:", e)
			clearSigningConfirmTimer()
			signingPayloadStartedAt.current = null
			// RPC failed (device disconnected, timeout, etc.) — revert to actionable
			// approve/reject state so the user isn't stuck on a dead "confirm on device" overlay.
			setSigningPhaseTracked('approve')
		}
		// On success, overlay stays open until 'signing-dismissed' RPC arrives from bun side
	}, [clearSigningConfirmTimer, setSigningPhaseTracked, signingRequest])

	const handleRejectSign = useCallback(async () => {
		if (!signingRequest) return
		try { await rpcRequest("rejectSigningRequest", { id: signingRequest.id }) } catch (e) { console.error("rejectSign:", e) }
		clearSigningConfirmTimer()
		signingPayloadStartedAt.current = null
		signingRequestRef.current = null
		setSigningRequest(null)
		setSigningPhaseTracked('approve')
	}, [clearSigningConfirmTimer, setSigningPhaseTracked, signingRequest])

	const handleCancelSign = useCallback(async () => {
		if (!signingRequest) return
		clearSigningConfirmTimer()
		signingPayloadStartedAt.current = null
		try {
			// This sends the protocol Cancel message to the device, releasing the
			// transport even when the REST caller is blocked on confirmation.
			await rpcRequest("cancelDeviceSigning", undefined, 5000)
		} catch (e) {
			console.error("cancelDeviceSigning:", e)
		} finally {
			signingRequestRef.current = null
			setSigningRequest(null)
			setSigningPhaseTracked('approve')
		}
	}, [clearSigningConfirmTimer, setSigningPhaseTracked, signingRequest])

	// ── Paired Apps panel ───────────────────────────────────────────
	const [pairedAppsOpen, setPairedAppsOpen] = useState(false)

	// ── Mobile panel + pairing dialog ───────────────────────────────
	const [mobilePanelOpen, setMobilePanelOpen] = useState(false)
	const [mobilePairingOpen, setMobilePairingOpen] = useState(false)

	// ── API Audit Log ───────────────────────────────────────────────
	const [auditLogOpen, setAuditLogOpen] = useState(false)
	const [auditLogEntries, setAuditLogEntries] = useState<ApiLogEntry[]>([])
	// Load persisted API logs from SQLite on mount
	useEffect(() => {
		rpcRequest<ApiLogEntry[]>("getApiLogs", { limit: 200 })
			.then((logs) => {
				if (logs?.length) setAuditLogEntries(logs)
			})
			.catch(() => {})
	}, [])

	useEffect(() => {
		return onRpcMessage("api-log", (payload) => {
			const entry = payload as ApiLogEntry
			setAuditLogEntries((prev) => {
				const next = [entry, ...prev]
				return next.length > 200 ? next.slice(0, 200) : next
			})
			// Only auto-open for external dApp requests that need user attention
		// (never for internal vault operations like sending a tx)
		})
	}, [])

	// ── WalletConnect deep link listener ────────────────────────────
	// This fires only when WC is DISABLED (backend sends URI to frontend).
	// When WC is enabled, the backend pairs natively and never sends this message.
	useEffect(() => {
		return onRpcMessage("walletconnect-uri", (_uri) => {
			setWcNotSupportedOpen(true)
		})
	}, [])

	// Warm-path WC deep link: backend hands us the URI so the panel can mount
	// *before* the session_proposal arrives — the pair-approval modal lives
	// inside the panel, so opening it after the proposal would let the modal
	// render invisibly and silently time out at 120s.
	useEffect(() => {
		return onRpcMessage("wc-deep-link-pair", (data) => {
			const { uri } = data as { uri: string }
			if (!walletConnectEnabled || isBitcoinOnlyVariant(deviceState.firmwareVariant)) {
				setWcNotSupportedOpen(true)
				return
			}
			setWcUri(uri)
			setWcPanelOpen(true)
		})
	}, [walletConnectEnabled, deviceState.firmwareVariant])

	// Force-open the panel whenever a pair proposal arrives. The pair-approval
	// modal lives inside WalletConnectPanel and renders nothing while the panel
	// is closed — so a proposal landing after the user closed the panel (e.g.
	// closed it between hitting Pair and the session_proposal arriving) would
	// be invisible until the 120s backend timeout. The panel keeps its own
	// listener for the request payload; this one only ensures visibility.
	useEffect(() => {
		return onRpcMessage("wc-pair-request", () => {
			setWcPanelOpen(true)
		})
	}, [])

	// ── Incoming payment toast + live per-chain resync ──────────────
	// SSE event-stream pushes 'tx-push-received' when a watched address sees a
	// tx. This lives in App (always mounted) rather than Dashboard (mounted only
	// on the vault tab) so the resync also fires while the user is on another tab.
	// networkId is the reliable matching key; caip is the fallback.
	const [incomingTx, setIncomingTx] = useState<IncomingTx | null>(null)
	const dismissIncomingTx = useCallback(() => setIncomingTx(null), [])
	// Custom chains aren't in the built-in CHAINS list — load them so a tx on a
	// user-added chain still resolves. Reload on 'keepkey-settings-changed', which
	// AddChainDialog dispatches after a successful add (and the settings drawer on close).
	const [customChainDefs, setCustomChainDefs] = useState<ChainDef[]>([])
	useEffect(() => {
		const load = () => rpcRequest<CustomChain[]>("getCustomChains", undefined, 5000)
			.then(chains => setCustomChainDefs(chains.map(customChainToChainDef)))
			.catch(() => {})
		load()
		window.addEventListener("keepkey-settings-changed", load)
		return () => window.removeEventListener("keepkey-settings-changed", load)
	}, [])
	useEffect(() => {
		return onRpcMessage("tx-push-received", (payload: { chain?: string; networkId?: string; type?: "incoming" | "outgoing" | "confirmed" | "activity"; balanceRefreshHandled?: boolean }) => {
			const def = findChainByNetwork(payload.networkId, payload.chain, [...CHAINS, ...customChainDefs])
			// Resync the affected chain regardless of direction — both inbound and
			// outbound txs change the balance. Backend pushes 'balance-updated' back.
			if (def && !payload.balanceRefreshHandled) rpcRequest("getBalance", { chainId: def.id, forceRefresh: true }, 90000)
				.catch(error => console.warn(`[tx-push] ${def.id} balance refresh failed:`, error instanceof Error ? error.message : error))
			// Toast only for genuine inbound payments. New object identity on every
			// event → resets the auto-dismiss timer below.
			if (payload.type === "incoming") setIncomingTx({ chainName: def?.coin })
			else if (payload.type === "activity") setIncomingTx({ chainName: def?.coin, activityOnly: true })
		})
	}, [customChainDefs])
	// KEEPKEY-233: a tx the chain rejected after broadcast shows a notice right
	// away; Activity already marks it Failed.
	useEffect(() => {
		return onRpcMessage("tx-failed", (payload: { chainId: string; txid: string }) => {
			const def = [...CHAINS, ...customChainDefs].find(chain => chain.id === payload.chainId)
			setIncomingTx({ chainName: def?.coin, failed: true })
		})
	}, [customChainDefs])
	// Auto-dismiss after 6s. Armed here (not in the toast) so it fires even while
	// the toast is unmounted — e.g. device disconnects mid-display and the
	// ready-phase view unmounts — preventing a stale toast on reconnect.
	useEffect(() => {
		if (!incomingTx) return
		const timer = setTimeout(() => setIncomingTx(null), 6000)
		return () => clearTimeout(timer)
	}, [incomingTx])

	// ── Check for pending deep link from cold start ─────────────────
	useEffect(() => {
		rpcRequest<string | null>("getPendingDeepLink").then(uri => {
			if (uri) {
				if (walletConnectEnabled && !isBitcoinOnlyVariant(deviceState.firmwareVariant)) {
					// Set URI and open panel — panel's auto-pair effect handles pairing + errors
					setWcUri(uri)
					setWcPanelOpen(true)
				} else {
					setWcNotSupportedOpen(true)
				}
				// Consume so it's not re-delivered on next mount
				rpcRequest("consumePendingDeepLink").catch(() => {})
			}
		}).catch(() => {})
	}, [walletConnectEnabled, deviceState.firmwareVariant])

	// ── Character request overlay (cipher recovery) ─────────────────
	const [charRequest, setCharRequest] = useState<{ wordPos: number; characterPos: number } | null>(null)
	const [recoveryError, setRecoveryError] = useState<{ message: string; errorType: string } | null>(null)
	const [recoveryWordCount, setRecoveryWordCount] = useState(12)

	useEffect(() => {
		return onRpcMessage("character-request", (payload) => {
			setRecoveryError(null)
			setCharRequest({ wordPos: payload.wordPos, characterPos: payload.characterPos })
		})
	}, [])

	useEffect(() => {
		return onRpcMessage("recovery-error", (payload) => {
			setRecoveryError({ message: payload.message || "Recovery failed", errorType: payload.errorType || "unknown" })
		})
	}, [])

	const handleCharacter = useCallback(async (c: string) => {
		try { await rpcRequest("sendCharacter", { character: c }) } catch (e) { console.error(e) }
	}, [])
	const handleCharDelete = useCallback(async () => {
		try { await rpcRequest("sendCharacterDelete") } catch (e) { console.error(e) }
	}, [])
	const handleCharDone = useCallback(async () => {
		try { await rpcRequest("sendCharacterDone") } catch (e) { console.error(e) }
		setCharRequest(null)
	}, [])
	const handleRecoveryDismiss = useCallback(() => {
		// The device is still in recovery waiting for letters, holding the
		// transport; hiding the overlay alone left the app stuck until a replug.
		if (charRequest) rpcRequest("cancelDeviceSigning").catch(() => {})
		setCharRequest(null)
		setRecoveryError(null)
	}, [charRequest])
	const handleRecoveryRetry = useCallback(() => {
		// Dismiss error overlay — let the wizard/settings UI handle re-initiation
		setCharRequest(null)
		setRecoveryError(null)
	}, [])

	// PIN/passphrase overlays open only for actual device requests. A locked
	// device alone leaves the portfolio usable until an operation needs it.
	// A failed/disconnected transport cannot own a live device prompt.
	useEffect(() => {
		if (deviceState.state === "ready" || deviceState.state === "disconnected" || deviceState.state === "error") {
			setPinRequestType(null)
			setCharRequest(null)
			setPassphraseRequested(false)
			setPinFailed(false)
		}
		// Device re-locked during passphrase flow (auto-lock timer) — dismiss
		// passphrase overlay so PIN overlay can take priority.
		if (deviceState.state === "needs_pin" && passphraseRequested) {
			setPassphraseRequested(false)
		}
	}, [deviceState.state, passphraseRequested])

	const handlePortfolioLoaded = useCallback(() => setPortfolioLoaded(true), [])

	// Reset portfolioLoaded only on disconnect (not transient state changes)
	useEffect(() => {
		if (deviceState.state === "disconnected") { setPortfolioLoaded(false); setFreshWallet(false) }
	}, [deviceState.state])

	// Watch-only: note the cache when disconnected (tiles open it). A connected KeepKey ends watch-only
	// only when it holds the watched wallet; otherwise the view stays and says a different KeepKey is connected.
	useEffect(() => { setWatchOnlyOtherDevice(null) }, [watchOnlyMode, watchOnlyDeviceId])
	useEffect(() => {
		if (deviceState.state === "disconnected") {
			rpcRequest<{ available: boolean; deviceLabel?: string; lastSynced?: number }>("checkWatchOnlyCache")
				.then((res) => {
					if (res.available) {
						setWatchOnlyAvailable(true)
						setWatchOnlyLabel(res.deviceLabel || "")
						setWatchOnlyLastSynced(res.lastSynced || 0)
						// Unplugging returns to the home screen. Watch-only opens only when
						// the user picks a wallet tile there (owner decision 2026-10-06).
					}
				})
				.catch(() => {})
			return
		}
		setWatchOnlyAvailable(false)
	}, [deviceState.state])
	// Re-checked when the watched wallet changes too (picked or imported while a KeepKey is connected).
	useEffect(() => {
		if (deviceState.state === "disconnected") return
		const exit = () => { setWatchOnlyMode(false); setWatchOnlyDeviceId(undefined) }
		if (!watchOnlyMode || !watchOnlyDeviceId) { setWatchOnlyMode(false); return }
		// A device's own snapshot matches by id, known before unlock.
		if (!watchOnlyDeviceId.startsWith("wo:")) {
			if (deviceState.deviceId === watchOnlyDeviceId) { if (watchOnlyEndsForDevice(watchOnlyDeviceId, deviceState)) exit() }
			else if (deviceState.deviceId) setWatchOnlyOtherDevice("other")
			return
		}
		// An imported key: bun asks the unlocked device for the account xpub (PIN/passphrase prompts show over watch-only).
		if (deviceState.state !== "ready") return
		let cancelled = false
		rpcRequest<{ match: boolean }>("btcWatchOnlyDeviceMatch", { deviceId: watchOnlyDeviceId }, 60000)
			.then(({ match }) => { if (cancelled) return; if (match) exit(); else setWatchOnlyOtherDevice("other") })
			.catch((e) => { if (!cancelled) { console.warn("[watch-only] device match failed:", e?.message); setWatchOnlyOtherDevice("unchecked") } })
		return () => { cancelled = true }
	}, [deviceState.state, deviceState.deviceId, watchOnlyMode, watchOnlyDeviceId])


	// ── Launch an external app (gate on REST API) ──────────────────
	const launchApp = useCallback(async (url: string) => {
		try {
			await rpcRequest("openUrl", { url }, 5000)
		} catch (e) {
			console.error("Failed to open app:", e)
		}
		setAuditLogOpen(true)
	}, [])

	// ── Tab change handler ──────────────────────────────────────────
	const handleTabChange = useCallback(async (tab: NavTab) => {
		setActiveTab(tab)
	}, [])

	// ── Open app from AppStore ───────────────────────────────────────
	const handleOpenApp = useCallback(async (url: string) => {
		if (!restApiEnabled) {
			setPendingAppUrl(url)
			return
		}
		await launchApp(url)
	}, [restApiEnabled, launchApp])

	// ── Enable API dialog handlers ──────────────────────────────────
	const handleEnableApiAndLaunch = useCallback(async () => {
		if (!pendingAppUrl && !pendingWcOpen) return
		setEnablingApi(true)
		try {
			// Enable REST API if not already on
			if (!restApiEnabled) {
				const result = await rpcRequest<AppSettings>("setRestApiEnabled", { enabled: true }, 10000)
				setRestApiEnabled(result.restApiEnabled)
				if (!result.restApiEnabled) {
					setEnablingApi(false)
					setPendingAppUrl(null)
					setPendingWcOpen(false)
					return
				}
			}

			if (pendingWcOpen) {
				// Poll health endpoint — don't open panel until API is actually responding
				let ready = false
				for (let i = 0; i < 20; i++) {
					try {
						const resp = await fetch("http://localhost:1646/api/health")
						if (resp.ok) { ready = true; break }
					} catch { /* not yet */ }
					await new Promise(r => setTimeout(r, 300))
				}
				if (ready) {
					setWcPanelOpen(true)
				} else {
					console.error("REST API did not become ready in time")
				}
			} else if (pendingAppUrl) {
				await launchApp(pendingAppUrl)
			}
		} catch (e) {
			console.error("Failed to enable REST API:", e)
		}
		setEnablingApi(false)
		setPendingAppUrl(null)
		setPendingWcOpen(false)
	}, [pendingAppUrl, pendingWcOpen, restApiEnabled, launchApp])

	const handleCancelAppLaunch = useCallback(() => {
		setPendingAppUrl(null)
		setPendingWcOpen(false)
	}, [])

	const handleOpenKeepKey = useCallback(() => {
		setActiveTab("vault")
	}, [])

	// ── WalletConnect panel handlers ─────────────────────────────
	const handleOpenWalletConnect = useCallback(() => {
		if (!walletConnectEnabled) {
			setWcNotSupportedOpen(true)
			return
		}
		// Native WC — open the panel directly (no REST API needed)
		setWcPanelOpen(true)
	}, [walletConnectEnabled])

	const handleCloseWalletConnect = useCallback(() => {
		setWcPanelOpen(false)
		setWcUri(null)
	}, [])

	// ── Phase detection ─────────────────────────────────────────────
	const isClaimed = deviceState.state === "connected_unpaired" && !!deviceState.error

	// Track OOB entry — once the wizard is shown, lock it through disconnects.
	// A skipped firmware update is the one exception: don't re-arm the OOB lock,
	// otherwise the user would be yanked back into the wizard after skipping.
	// Bootloader mode with current firmware and bootloader: nothing for setup to do.
	const bootloaderIdle = !reinstallOfficial && deviceState.state === "bootloader" && !deviceState.needsFirmwareUpdate && !deviceState.needsBootloaderUpdate
	if (!wizardComplete && !firmwareSkipped && !bootloaderIdle && ["bootloader", "needs_firmware", "needs_init"].includes(deviceState.state)) {
		oobEnteredRef.current = true
	}
	if (wizardComplete) {
		oobEnteredRef.current = false
	}

	// Release OOB lock if device is persistently claimed/errored for >30s
	// (another app holding the device, not a transient reboot)
	if (oobEnteredRef.current && isClaimed) {
		if (!oobClaimStuckSince.current) oobClaimStuckSince.current = Date.now()
		else if (Date.now() - oobClaimStuckSince.current > 30000) oobEnteredRef.current = false
	} else {
		oobClaimStuckSince.current = null
	}

	const oobLock = !wizardComplete && (setupInProgress || oobEnteredRef.current)

	const phase = resolveAppPhase({ state: deviceState.state, oobLock, isClaimed, firmwareSkipped, wizardComplete, bootloaderIdle, lockedPortfolioAvailable: deviceState.lockedPortfolioAvailable })

	// Bun lets a Bitcoin-only saved wallet use the user's own node only while it is on screen.
	const watchOnlyShown = showWatchOnly(watchOnlyMode, phase)
	// Until the selected snapshot answers, keep the UI within Bitcoin. A scope
	// from the previous wallet must never expose multichain actions on a new one.
	const watchOnlyBitcoinOnly = isBitcoinOnlyVariant(deviceState.firmwareVariant)
		|| watchOnlyScope.deviceId !== watchOnlyDeviceId || watchOnlyScope.bitcoinOnly
	useEffect(() => {
		if (!watchOnlyShown) return
		let cancelled = false
		rpcRequest<{ bitcoinOnly: boolean }>("watchOnlySetView", { active: true, deviceId: watchOnlyDeviceId })
			.then(({ bitcoinOnly }) => { if (!cancelled) setWatchOnlyScope({ deviceId: watchOnlyDeviceId, bitcoinOnly }) })
			.catch(() => {})
		return () => { cancelled = true; rpcRequest("watchOnlySetView", { active: false }).catch(() => {}) }
	}, [watchOnlyShown, watchOnlyDeviceId])

	useEffect(() => {
		rpcRequest("logOnboarding", { event: `phase=${phase} state=${deviceState.state} wizardComplete=${wizardComplete} setupInProgress=${setupInProgress} oobEntered=${oobEnteredRef.current} firmwareSkipped=${firmwareSkipped}` }).catch(() => {})
	}, [phase, deviceState.state, wizardComplete, setupInProgress, firmwareSkipped])

	// Plugged in locked: open the PIN prompt right away. The Unlock button only
	// returns when that attempt ends without unlocking (cancelled or failed).
	const autoUnlock = watchOnlyMode ? null : autoUnlockKey({ phase, state: deviceState.state, deviceId: deviceState.deviceId, activeTransport: deviceState.activeTransport, wipePending: deviceState.wipePending })
	const [autoUnlockTried, setAutoUnlockTried] = useState<string | null>(null)
	useEffect(() => {
		// A replug, or a later lock after this one unlocked, asks again. A cancel does not.
		if (deviceState.state === "disconnected" || deviceState.state === "ready") { setAutoUnlockTried(null); return }
		if (!autoUnlock || autoUnlockTried === autoUnlock) return
		setAutoUnlockTried(autoUnlock)
		void handleRequestUnlock()
	}, [autoUnlock, autoUnlockTried, deviceState.state, handleRequestUnlock])
	const unlockBusy = unlocking && !unlockPaused
	const showUnlockButton = !unlockBusy && (!autoUnlock || autoUnlockTried === autoUnlock)

	// ── Overlays (render above everything) ──────────────────────────
	// PIN is highest priority (z-index 2010) — must show above signing
	// approval so users can unlock a PIN-locked device during API signing.
	const signingOverlay = signingRequest ? (
		<SigningApproval request={signingRequest} phase={signingPhase} devicePrompts={deviceReviewPrompts} onApprove={handleApproveSign} onReject={handleRejectSign} onCancel={handleCancelSign} />
	) : null

	const pairingOverlay = <>
		{pairRequest && <PairingApproval request={pairRequest} onApprove={handleApprovePairing} onReject={handleRejectPairing} />}
	</>

	// Before the wallet opens, PIN and passphrase are the Unlock step of the connect flow.
	const flowView = connectView({ phase, state: deviceState.state, linuxUdevBlocked: !!deviceState.linuxUdevPermissionDenied, wipePending: deviceState.wipePending })
	// Closing hides the flow for that screen only: any other screen (or the wallet opening) reopens it next time.
	if (flowClosedFor && flowView !== flowClosedFor) setFlowClosedFor(null)
	const unlockTrack = flowView ? { step: "unlock" as const } : undefined
	const passphraseOverlay = passphraseRequested ? (
		<PassphraseEntry onSubmit={handlePassphraseSubmit} onCancel={handlePassphraseCancel} track={unlockTrack} />
	) : null

	const waitingForPin = deviceState.state === "needs_pin" && deviceState.pinUnlockWaiting
	const wipeDeferred = deviceState.wipePending === "replug"
	const pinOverlay = (pinRequestType || waitingForPin || wipeDeferred) && !passphraseRequested ? (
		<PinEntry type={pinRequestType ?? "current"} failed={pinFailed} errorDetail={pinErrorDetail} requestSeq={pinRequestSeq} onSubmit={handlePinSubmit} onCancel={handlePinCancel} onWipe={handlePinWipe}
			deviceAsking={!!pinRequestType && (deviceState.pinPromptOpen ?? true)} wipeDeferred={wipeDeferred}
			onCancelDeferredWipe={() => rpcRequest("cancelDeferredWipe")} track={unlockTrack} />
	) : null

	const charOverlay = (charRequest || recoveryError) ? (
		<RecoveryWordEntry
			wordPos={charRequest?.wordPos ?? 0}
			characterPos={charRequest?.characterPos ?? 0}
			totalWords={recoveryWordCount}
			onCharacter={handleCharacter}
			onDelete={handleCharDelete}
			onDone={handleCharDone}
			onCancel={handleRecoveryDismiss}
			onRetry={handleRecoveryRetry}
			error={recoveryError?.message}
			errorType={recoveryError?.errorType}
		/>
	) : null

	const handleViewPortfolio = useCallback(() => setWatchOnlyMode(true), [])
	const handleConnectWallet = useCallback(() => {
		setWatchOnlyAvailable(false)
		setWatchOnlyMode(false)
	}, [])

	// ── Firmware drop zone (always active) + the PSBT/broadcast dialogs it dispatches to ──
	const firmwareDropZone = <><FirmwareDropZone /><PsbtSignDialog /><MultisigPolicyDialog /><BroadcastSignedDialog /><BitcoinQrImport />
		<WatchOnlyImportDialog onImported={(id, lbl) => {
			// The dialog hands the view back after its first refresh; re-importing the wallet on screen changes no state, so re-send it.
			if (id === watchOnlyDeviceId && watchOnlyShown) rpcRequest("watchOnlySetView", { active: true, deviceId: id }).catch(() => {})
			setWatchOnlyDeviceId(id); setWatchOnlyLabel(lbl); setWatchOnlyMode(true)
		}} /></>

	// ── Render phases ───────────────────────────────────────────────

	// SplashNav provides a drag-enabled nav bar with traffic lights for
	// splash / setup / claimed phases (where TopNav isn't rendered).
	const splashNav = <SplashNav />

	const resizeHandles = <WindowResizeHandles />

	// Always-visible update banner (all phases)
	const updateBanner = !updateDismissed && update.phase !== "idle" && update.phase !== "checking" ? (
		<UpdateBanner
			phase={update.phase}
			progress={update.progress}
			message={update.message}
			error={update.error}
			onDownload={update.downloadUpdate}
			onApply={update.applyUpdate}
			onDismiss={() => setUpdateDismissed(true)}
		/>
	) : null

	const incomingTxToast = <IncomingTxToast tx={incomingTx} onDismiss={dismissIncomingTx} />

	// Locked: a lock in the header status line, click to unlock (no banner).
	const lockProps = deviceState.lockedPortfolioAvailable
		? { locked: true, unlocking: unlockBusy, unlockError, onUnlock: handleRequestUnlock } : {}

	// Vault scope is independent of any owner's device portfolio. All balances
	// and actions below remain bound to the vault's exact network and account.
	if (viewingVault && !setupInProgress) {
		const exitVault = () => { setViewingVault(null); setVaultDetailsOpen(false) }
		return <>{resizeHandles}{updateBanner}{firmwareDropZone}{pinOverlay}{passphraseOverlay}{charOverlay}{signingOverlay}{pairingOverlay}
			<Flex direction="column" h="100vh" color="kk.textPrimary">
				<TopNav {...lockProps} label={viewingVault.name} connected={deviceState.state === 'ready' || deviceState.lockedPortfolioAvailable}
					firmwareVersion={deviceState.firmwareVersion} firmwareVerified={deviceState.firmwareVerified}
					isEmulator={deviceState.isEmulator} onStopEmulator={() => { rpcRequest('emulatorStop').catch(() => {}) }}
					onSettingsToggle={() => setVaultDetailsOpen(true)} activeTab="vault" onTabChange={() => {}}
					vaultView onExitToDeviceSelect={exitVault} watchOnly={deviceState.state !== 'ready' && !deviceState.lockedPortfolioAvailable}
					isBitcoinOnly={viewingVault.type === 'bitcoin-multisig'} />
				<Flex flex="1" direction="column" overflow="auto" pt={NAV_CONTENT_OFFSET} pb="4">
					<Dashboard vault={viewingVault} watchOnly={deviceState.state !== 'ready' && !deviceState.lockedPortfolioAvailable}
							firmwareVersion={deviceState.firmwareVersion} onLoaded={() => {}} onOpenVault={handleOpenVault} />
				</Flex>
			</Flex>
			{vaultDetailsOpen && <VaultIdentityDialog vault={viewingVault} onClose={() => setVaultDetailsOpen(false)} />}
		</>
	}

	// Watch-only mode: render dashboard with cached data (read-only) — never over setup
	if (showWatchOnly(watchOnlyMode, phase)) {
		return (
			<>{resizeHandles}{updateBanner}{firmwareDropZone}{passphraseOverlay}{pinOverlay}
				<Flex direction="column" h="100vh" bg="transparent" color="kk.textPrimary">
					<TopNav
						label={watchOnlyLabel || "KeepKey"}
						connected={false}
						firmwareVersion={undefined}
						firmwareVerified={undefined}
						onSettingsToggle={() => setSettingsOpen((o) => !o)}
						settingsOpen={settingsOpen}
						activeTab="vault"
						onTabChange={() => {}}
						watchOnly
						isBitcoinOnly={watchOnlyBitcoinOnly}
						onExitToDeviceSelect={() => { setWatchOnlyMode(false); setWatchOnlyDeviceId(undefined) }}
						connectedDeviceId={deviceState.deviceId || null}
						watchingDeviceId={watchOnlyDeviceId || null}
						onWatchWallet={(id, lbl) => { setWatchOnlyDeviceId(id); setWatchOnlyLabel(lbl); setWatchOnlyMode(true) }}
						onReturnToConnected={() => { setWatchOnlyMode(false); setWatchOnlyDeviceId(undefined) }}
					/>
					<Flex flex="1" direction="column" overflow="auto" pt={NAV_CONTENT_OFFSET} pb="4">
						{watchOnlyOtherDevice && deviceState.state !== "disconnected" && (
							<Text fontSize="xs" color="kk.gold" textAlign="center" py="1.5">
								{watchOnlyOtherDevice === "other"
									? t("watchOnlyOtherDevice", { ns: "nav", defaultValue: "Different KeepKey connected. Still showing {{label}}; switch wallets from the wallet menu.", label: watchOnlyLabel || "this wallet" })
									: t("watchOnlyDeviceUnchecked", { ns: "nav", defaultValue: "Could not check whether the connected KeepKey holds {{label}}. Still showing it as watch-only.", label: watchOnlyLabel || "this wallet" })}
							</Text>
						)}
						<Dashboard watchOnly watchOnlyDeviceId={watchOnlyDeviceId} firmwareVariant={watchOnlyBitcoinOnly ? 'KeepKeyBTC' : undefined} onLoaded={() => {}} onOpenVault={handleOpenVault} />
					</Flex>
				</Flex>
				<DeviceSettingsDrawer
					open={settingsOpen}
					onClose={() => setSettingsOpen(false)}
					deviceState={deviceState}
					appVersion={appVersion}
					onCheckForUpdate={update.checkForUpdate}
					onDownloadUpdate={update.downloadUpdate}
					onApplyUpdate={update.applyUpdate}
					updatePhase={update.phase}
					updateVersion={update.info?.version}
				/>
				<CommandPalette
					open={paletteOpen}
					onClose={() => setPaletteOpen(false)}
					onJumpToVault={() => setActiveTab("vault")}
					balances={paletteBalances}
					firmwareVersion={undefined}
					bitcoinOnly={watchOnlyBitcoinOnly}
					hiveEnabled={hiveEnabled}
				/>
			</>
		)
	}

	// Bitcoin-only firmware connected — brand the splash orange with a ₿ mark.
	const splashBitcoinOnly = isBitcoinOnlyVariant(deviceState.firmwareVariant)
	// Offline = deliberate airplane-mode setting OR the OS reports no network.
	const offline = offlineModeSetting || !online
	const showNodeBar = !offline && !!nodeStatus?.active
	const bottomBar = offline || showNodeBar

	// Before the wallet opens (no KeepKey, detected, locked, can't connect): the
	// connect flow over the view-only screen. Closing the flow shows the saved
	// wallets; the dock brings it back. PIN and passphrase replace it while open.
	if (flowView) {
		const errorKind = usbConnectionErrorKind(deviceState.error)
		const countingDown = flowView === "claimed" && isPairTimeout(deviceState.error)
		const errorKeys = countingDown ? NOT_ANSWERING : DEVICE_ERROR_COPY[errorKind]
		const errorDefaults = countingDown ? NOT_ANSWERING_DEFAULTS : DEVICE_ERROR_DEFAULTS[errorKind]
		const errorCopy = {
			title: t(errorKeys.status, { ns: "nav", defaultValue: errorDefaults.status }),
			lede: t(errorKeys.hint, { ns: "nav", defaultValue: errorDefaults.hint }),
		}
		// Claim "up to date" only from a live bootloader read with no flash in
		// progress or failed; features are cleared while a flash reboots.
		const installed = deviceState.bootloaderMode && deviceState.updatePhase === "idle"
			? deviceState.resolvedFwVersion?.replace(/^v/, "").replace(/-.*$/, "")
			: undefined
		const variant = deviceState.installedBitcoinOnly ? "Bitcoin-only firmware" : "Firmware"
		const copy: Record<ConnectView, { title: string; lede?: string }> = {
			searching: { title: uiText("Plug in your KeepKey"), lede: uiText("Use the USB cable that came with it. KeepKey Desktop finds it on its own.") },
			connecting: { title: t("keepkeyDetectedConnecting", { ns: "nav" }), lede: uiText("Keep it plugged in. This takes a few seconds.") },
			error: errorCopy,
			claimed: errorCopy,
			udev: { title: uiText("KeepKey detected, but Linux is blocking access"), lede: uiText("Your KeepKey is plugged in, but this user account doesn't have permission to talk to it. Linux requires a one-time udev rule to grant USB access to the device.") },
			bootloader: {
				title: t("leaveBootloader.title", { ns: "nav", defaultValue: "Your KeepKey is in bootloader mode" }),
				lede: installed
					? t("leaveBootloader.hintVersion", { ns: "nav", defaultValue: "{{variant}} v{{version}} is installed and up to date. Unplug your KeepKey and plug it back in without holding the button.", version: installed, variant })
					: t("leaveBootloader.hint", { ns: "nav", defaultValue: "Unplug your KeepKey and plug it back in without holding the button." }),
			},
			locked: { title: t("unlockYourKeepKey", { ns: "nav" }), lede: uiText("Enter your PIN using the scrambled grid on your KeepKey’s screen.") },
			passphrase: { title: t("passphraseRequired", { ns: "nav" }), lede: uiText("Your KeepKey uses a passphrase. Enter it to open this wallet.") },
			"wipe-confirm": { title: t("confirmWipeOnDevice", { ns: "nav", defaultValue: "Confirm the wipe on your KeepKey" }),
				// The device has no reject button on this screen: unplugging is the way out.
				lede: t("unplugToCancelWipe", { ns: "nav", defaultValue: "Changed your mind? Unplug your KeepKey to cancel." }) },
			"wipe-replug": { title: t("replugToWipe", { ns: "nav", defaultValue: "Unplug your KeepKey and plug it back in to wipe it" }) },
		}
		const retry = () => { rpcRequest("retryConnect").catch(() => {}) }
		const unlockPrompt = !!pinOverlay || !!passphraseOverlay
		const flowOpen = flowClosedFor !== flowView
		return (
			<>{splashNav}{resizeHandles}{updateBanner}{firmwareDropZone}{signingOverlay}{pairingOverlay}{passphraseOverlay}{charOverlay}{pinOverlay}
				<ConnectHome>
					{/* Unified device grid — registered devices + emulator wallets */}
					<DeviceGrid
						onOpenVault={handleOpenVault}
						onViewPortfolio={(id, label) => { setWatchOnlyDeviceId(id); setWatchOnlyLabel(label); setWatchOnlyMode(true) }}
						emulatorEnabled={emulatorEnabled}
						bitcoinOnly={splashBitcoinOnly}
					/>
				</ConnectHome>
				{!unlockPrompt && (flowOpen
					? <ConnectFlow view={flowView} title={copy[flowView].title} lede={copy[flowView].lede} errorCode={deviceState.error} errorStatus={errorCopy.title}
						bitcoinOnly={splashBitcoinOnly || (flowView === "bootloader" && !!deviceState.installedBitcoinOnly)}
						onClose={() => setFlowClosedFor(flowView)} onRetry={retry} onUnlock={handleRequestUnlock}
						// Always offered here (the installed version is often unknown in bootloader mode); the install page warns about any wipe.
						onReinstallOfficial={deviceState.updatePhase === "idle" ? () => { setReinstallOfficial(true); setWizardComplete(false) } : undefined}
						unlocking={unlockBusy} unlockError={unlockError} showUnlockButton={showUnlockButton}
						// Windows: a connected KeepKey can be invisible to the app if WinUSB
						// didn't bind. Offer a read-only diagnostic when nothing is detected.
						troubleshooter={IS_WINDOWS && deviceState.state === "disconnected" ? <WindowsUsbTroubleshooter /> : undefined} />
					: <ConnectDock view={flowView} errorStatus={errorCopy.title} onOpen={() => setFlowClosedFor(null)} />)}
			</>
		)
	}

	if (phase === "setup") {
		return (
			<>{splashNav}{resizeHandles}{updateBanner}{firmwareDropZone}{signingOverlay}{pairingOverlay}{passphraseOverlay}{charOverlay}{pinOverlay}
				<OobSetupWizard reinstallOfficial={reinstallOfficial} onComplete={() => { setReinstallOfficial(false); setWizardComplete(true); setSetupInProgress(false) }} onSkipFirmware={() => { setFirmwareSkipped(true); setWizardComplete(true); setSetupInProgress(false) }} onSetupInProgress={setSetupInProgress} onWordCountChange={setRecoveryWordCount} onWalletCreated={handleWalletCreated} />
				{/* Developer-only: shown once the emulator is enabled in Settings. */}
				{emulatorEnabled && <Box position="fixed" right="24px" bottom="24px" zIndex={1900} textAlign="right">
					{emulatorStartError && <Text mb="2" maxW="340px" fontSize="12px" color="kk.error">{emulatorStartError}</Text>}
					{emulatorChoices && <EmulatorWalletChooser wallets={emulatorChoices} firmware={emulatorFirmware} onPick={startEmulatorFromSetup} onClose={() => setEmulatorChoices(null)} busy={startingEmulator} error={emulatorStartError} />}
					<Button
						onClick={async () => {
							const [wallets, firmware] = await Promise.all([rpcRequest<EmulatorWalletInfo[]>('emulatorListWallets', undefined, 10000).catch(() => []), loadEmulatorFirmware()])
							setEmulatorFirmware(firmware)
							setEmulatorChoices(wallets)
						}}
						disabled={startingEmulator}
						bg="rgba(168,85,247,0.16)"
						border="1px solid rgba(168,85,247,0.55)"
						color="white"
						borderRadius="full"
						px="5"
						_hover={{ bg: "rgba(168,85,247,0.28)" }}
					>
						{startingEmulator ? uiText("Starting Emulator…") : uiText("Use Emulator")}
					</Button>
				</Box>}
			</>
		)
	}

	// What this device can show — the same set the Dashboard grid uses.
	const pickerChains = CHAINS.filter(c => !c.hidden && isChainSupported(c, deviceState.firmwareVersion) && (c.id !== "hive" || hiveEnabled))
	const saveNetworks = async (chainIds: string[]) => {
		const s = await rpcRequest<AppSettings>("setDisabledNetworks", { chainIds }).catch(() => null)
		if (s) { setDisabledNetworks(s.disabledNetworks); setNetworksChosen(s.networksChosen) }
		setNetworkPickerOpen(false)
		window.dispatchEvent(new Event("keepkey-settings-changed"))
	}
	// Before the Dashboard mounts, so the first load already skips what was turned off.
	if (!networksChosen && !splashBitcoinOnly) {
		return <NetworkPickerDialog chains={pickerChains} initialDisabled={disabledNetworks} onDone={saveNetworks} />
	}

	// ── Ready phase ─────────────────────────────────────────────────
	// Warning/error are now bottom-right toasts — only push content down for actionable top banners
	const showBanner = !updateDismissed && update.phase !== "idle" && update.phase !== "checking" && update.phase !== "warning" && update.phase !== "error"

	return (
		<>{resizeHandles}{updateBanner}{incomingTxToast}{firmwareDropZone}{signingOverlay}{pairingOverlay}{passphraseOverlay}{charOverlay}{pinOverlay}
			{offline && <OfflineBanner airplane={offlineModeSetting} unreachableServer={unreachableServer} />}
			{showNodeBar && nodeStatus && <NodeStatusBar status={nodeStatus} />}
			{nodeDialogOpen && <NodeConnectedDialog onClose={() => setNodeDialogOpen(false)} />}
			{networkPickerOpen && (
				<NetworkPickerDialog chains={pickerChains} initialDisabled={disabledNetworks} onDone={saveNetworks} onCancel={() => setNetworkPickerOpen(false)} />
			)}
			{splashBitcoinOnly && !btcOnboardingSeen && !btcOnboardingDismissed && portfolioLoaded && !btcSplashHold && (
				<BitcoinOnlyOnboardingDialog onClose={() => { setBtcOnboardingDismissed(true); rpcRequest("markBtcOnboardingShown").catch(() => {}) }} />
			)}
			{(!portfolioLoaded || btcSplashHold) && activeTab === "vault" && (
				<SplashScreen statusText={t("loadingPortfolio", { ns: "nav" })} variant="connecting" isBitcoinOnly={splashBitcoinOnly} />
			)}
			<Flex direction="column" h="100vh" bg="transparent" color="kk.textPrimary" position="relative"
				{...((!portfolioLoaded || btcSplashHold) && activeTab === "vault" ? { position: "absolute", w: 0, h: 0, overflow: "hidden" } as const : {})}
			>
				{/* Full-screen ambient radial glow — gentler, neutral-warm tint
				    so the page feels lit but doesn't read as a yellow wash. */}
				<Box
					position="absolute"
					inset="0"
					pointerEvents="none"
					zIndex={0}
					style={{
						background: 'radial-gradient(ellipse 70% 55% at 50% 42%, rgba(233,196,106,0.06) 0%, rgba(139,227,196,0.03) 35%, transparent 75%)',
					}}
				/>
				<TopNav
					{...lockProps}
					label={deviceState.label}
					connected={deviceState.state === "ready" || deviceState.lockedPortfolioAvailable}
					firmwareVersion={deviceState.firmwareVersion}
					firmwareVerified={deviceState.firmwareVerified}
					needsFirmwareUpdate={deviceState.needsFirmwareUpdate}
					latestFirmware={deviceState.latestFirmware}
					isEmulator={deviceState.isEmulator}
					onSettingsToggle={() => setSettingsOpen((o) => !o)}
					onMobileToggle={() => setMobilePanelOpen((o) => !o)}
					onWalletConnectToggle={walletConnectEnabled ? handleOpenWalletConnect : undefined}
					settingsOpen={settingsOpen}
					mobileOpen={mobilePanelOpen}
					walletConnectOpen={wcPanelOpen}
					activeTab={activeTab}
					onTabChange={handleTabChange}
					passphraseActive={deviceState.isHiddenWallet}
					isBitcoinOnly={splashBitcoinOnly}
					offline={offline}
					unreachableServer={unreachableServer}
					onExitToDeviceSelect={deviceState.isEmulator ? () => { rpcRequest("emulatorStop").catch(() => {}) } : undefined}
					connectedDeviceId={deviceState.deviceId || null}
					watchingDeviceId={null}
					onWatchWallet={(id, lbl) => { setWatchOnlyDeviceId(id); setWatchOnlyLabel(lbl); setWatchOnlyMode(true) }}
					onReturnToConnected={() => { /* already on connected wallet */ }}
				/>
				<Flex flex="1" direction="column" overflow="auto" pt={showBanner ? NAV_CONTENT_OFFSET_WITH_BANNER : NAV_CONTENT_OFFSET} pb={bottomBar ? "94px" : "72px"} transition="padding-top 0.2s">
				{/* TopNav offset plus banner height when visible. */}
					{/* Kept mounted while another tab is open: a remount re-ran the mount
					    fetch, so coming back from Address Book refreshed balances every
					    time (always for passphrase wallets, which keep no cache). Only
					    the refresh button fetches. */}
					<Flex flex="1" direction="column" display={activeTab === "vault" ? "flex" : "none"}>
						<Dashboard capabilities={deviceState.capabilities} isEmulator={deviceState.isEmulator} onLoaded={handlePortfolioLoaded} onOpenVault={handleOpenVault} onOpenSettings={() => setSettingsOpen(true)} firmwareVersion={deviceState.firmwareVersion} firmwareVariant={deviceState.firmwareVariant} forceRefresh={wizardComplete || seedInitialized} onForceRefreshConsumed={() => { setWizardComplete(false); setSeedInitialized(false) }} isHiddenWallet={deviceState.isHiddenWallet} knownEmpty={freshWallet} />
					</Flex>
					{activeTab === "explore" && <AppStore onOpenApp={handleOpenApp} onOpenKeepKey={handleOpenKeepKey} />}
					{activeTab === "addresses" && <AddressBookView />}
					{activeTab === "dashboard" && <SharedDashboard />}
					{activeTab === "multisig" && multisigEnabled && !splashBitcoinOnly && <SafeMultisigView key={`${deviceState.deviceId}:${deviceState.isHiddenWallet}`} />}
				</Flex>
			</Flex>
			<DeviceSettingsDrawer
				open={settingsOpen}
				onClose={() => {
					setSettingsOpen(false)
					// refreshSettings (the retrying loader) listens for this and re-reads every flag.
					window.dispatchEvent(new Event("keepkey-settings-changed"))
				}}
				deviceState={deviceState}
				onCheckForUpdate={update.checkForUpdate}
				onDownloadUpdate={update.downloadUpdate}
				onApplyUpdate={update.applyUpdate}
				updatePhase={update.phase}
				updateVersion={update.info?.version}
				appVersion={appVersion}
				onOpenAuditLog={() => setAuditLogOpen(true)}
				onOpenPairedApps={() => setPairedAppsOpen(true)}
				onOpenMobilePairing={() => setMobilePairingOpen(true)}
				onChooseNetworks={() => { setSettingsOpen(false); setNetworkPickerOpen(true) }}
				onRestApiChanged={setRestApiEnabled}
				onNodeConnected={() => {
					setSettingsOpen(false)
					setBtcNodeEnabledSetting(true)
					setNodeDialogOpen(true)
					window.dispatchEvent(new Event("keepkey-refresh-balances"))
				}}
				onWordCountChange={setRecoveryWordCount}
			/>
			<MobilePairingDialog
				open={mobilePairingOpen}
				onClose={() => setMobilePairingOpen(false)}
			/>
			<ApiAuditLog
				open={auditLogOpen}
				entries={auditLogEntries}
				onClose={() => setAuditLogOpen(false)}
				side={wcPanelOpen ? "left" : "right"}
			/>
			<PairedAppsPanel
				open={pairedAppsOpen}
				onClose={() => setPairedAppsOpen(false)}
			/>
			<MobilePanel
				open={mobilePanelOpen}
				onClose={() => setMobilePanelOpen(false)}
				deviceReady={deviceState.state === "ready"}
				onOpenPairing={() => { setMobilePanelOpen(false); setMobilePairingOpen(true) }}
			/>
			<WalletConnectPanel
				open={wcPanelOpen}
				wcUri={wcUri}
				onClose={handleCloseWalletConnect}
				nativeEnabled={walletConnectEnabled}
			/>
			<ActivityTracker />
			<CommandPalette
				open={paletteOpen}
				onClose={() => setPaletteOpen(false)}
				onJumpToVault={() => setActiveTab("vault")}
				balances={paletteBalances}
				firmwareVersion={deviceState.firmwareVersion}
				hiveEnabled={hiveEnabled}
			/>
			{/* Top-level swap dialog mount for REST-driven /api/v2/swap/open. */}
			<SwapRpcMount />
			{/* Enable API Bridge dialog — shown when user tries to launch an app with REST disabled */}
			{/* ── WalletConnect Not Supported dialog ──────────────────── */}
			{wcNotSupportedOpen && (
				<>
					<Box position="fixed" inset="0" bg="blackAlpha.700" zIndex={Z.dialog} onClick={() => setWcNotSupportedOpen(false)} />
					<Box
						position="fixed"
						top="50%"
						left="50%"
						transform="translate(-50%, -50%)"
						w="420px"
						maxW="90vw"
						bg="kk.bg"
						border="1px solid"
						borderColor="kk.border"
						borderRadius="xl"
						zIndex={Z.dialog + 1}
						overflow="hidden"
						role="dialog"
						aria-modal="true"
						aria-label={uiText("WalletConnect Not Supported")}
					>
						<Box px="6" pt="5" pb="4">
							<Flex align="center" gap="2" mb="3">
								<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3B99FC" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
									<path d="M6.5 9.5c3-3 8-3 11 0" />
									<path d="M4 7c4.5-4.5 11.5-4.5 16 0" />
									<circle cx="12" cy="15" r="1.5" fill="#3B99FC" />
								</svg>
								<Text fontSize="md" fontWeight="600" color="kk.textPrimary">{uiText("WalletConnect")}</Text>
							</Flex>
							<Text fontSize="sm" color="kk.textSecondary" lineHeight="1.6" mb="3">{uiText("WalletConnect is not supported in KeepKey Vault. Please use the KeepKey Browser Extension instead.")}</Text>
							<Box
								as="a"
								href="#"
								onClick={(e: React.MouseEvent) => {
									e.preventDefault()
									rpcRequest("openUrl", { url: "https://keepkey.com/keepkey-browser-extension" }).catch(() => {})
								}}
								color="kk.gold"
								fontSize="sm"
								fontWeight="500"
								_hover={{ textDecoration: "underline" }}
							>
								https://keepkey.com/keepkey-browser-extension
							</Box>
						</Box>
						<Flex
							px="6"
							py="4"
							gap="3"
							justify="flex-end"
							borderTop="1px solid"
							borderColor="kk.border"
							bg="rgba(255,255,255,0.02)"
						>
							<Button
								size="sm"
								px="4"
								py="2"
								bg="kk.gold"
								color="black"
								fontWeight="600"
								_hover={{ bg: "kk.goldHover" }}
								onClick={() => setWcNotSupportedOpen(false)}
							>
								OK
							</Button>
						</Flex>
					</Box>
				</>
			)}

			{(pendingAppUrl || pendingWcOpen) && (
				<>
					<Box position="fixed" inset="0" bg="blackAlpha.700" zIndex={Z.dialog} onClick={handleCancelAppLaunch} />
					<Box
						position="fixed"
						top="50%"
						left="50%"
						transform="translate(-50%, -50%)"
						w="380px"
						maxW="90vw"
						bg="kk.bg"
						border="1px solid"
						borderColor="kk.border"
						borderRadius="xl"
						zIndex={Z.dialog + 1}
						overflow="hidden"
						role="dialog"
						aria-modal="true"
						aria-label={t("apiBridge.title", { ns: "dialogs" })}
					>
						<Box px="6" pt="5" pb="4">
							<Flex align="center" gap="2" mb="3">
								<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#C0A860" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
									<path d="M4 11a9 9 0 0 1 9 9" />
									<path d="M4 4a16 16 0 0 1 16 16" />
									<circle cx="5" cy="19" r="1" />
								</svg>
								<Text fontSize="md" fontWeight="600" color="kk.textPrimary">
									{t("apiBridge.title", { ns: "dialogs" })}
								</Text>
							</Flex>
							<Text fontSize="sm" color="kk.textSecondary" lineHeight="1.5" mb="2">
								{restApiEnabled
									? t("apiBridge.descriptionEnabled", { ns: "dialogs" })
									: t("apiBridge.descriptionDisabled", { ns: "dialogs" })
								}
							</Text>
							{!restApiEnabled && (
								<Text fontSize="sm" color="kk.textSecondary" lineHeight="1.5">
									{t("apiBridge.enablePrompt", { ns: "dialogs" })} <Text as="span" color="kk.gold" fontWeight="500">{t("apiBridge.settingsApplication", { ns: "dialogs" })}</Text>.
								</Text>
							)}
						</Box>
						<Flex
							px="6"
							py="4"
							gap="3"
							justify="flex-end"
							borderTop="1px solid"
							borderColor="kk.border"
							bg="rgba(255,255,255,0.02)"
						>
							<Button
								size="sm"
								px="4"
								py="2"
								variant="ghost"
								color="kk.textSecondary"
								_hover={{ color: "kk.textPrimary" }}
								onClick={handleCancelAppLaunch}
								disabled={enablingApi}
							>
								{t("cancel", { ns: "common" })}
							</Button>
							<Button
								size="sm"
								px="4"
								py="2"
								bg="kk.gold"
								color="black"
								fontWeight="600"
								_hover={{ bg: "kk.goldHover" }}
								onClick={handleEnableApiAndLaunch}
								disabled={enablingApi}
							>
								{enablingApi
									? (restApiEnabled ? t("apiBridge.connecting", { ns: "dialogs" }) : t("apiBridge.enabling", { ns: "dialogs" }))
									: pendingWcOpen
										? (restApiEnabled ? t("apiBridge.openWalletConnect", { ns: "dialogs" }) : t("apiBridge.enableAndOpen", { ns: "dialogs" }))
										: t("apiBridge.enableAndLaunch", { ns: "dialogs" })
								}
							</Button>
						</Flex>
					</Box>
				</>
			)}
		</>
	)
}

export default App
