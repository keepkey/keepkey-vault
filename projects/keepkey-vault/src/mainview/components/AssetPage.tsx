import { MAGI_SWAPS } from "../../shared/flags"
import { nativePriceFromBalance } from '../hooks/useMarketPrice'
import { getNumberLocale } from "../lib/number-locale"
import { useUiTranslation } from "../i18n/ui"
import { MULTISIG_POLICY_EVENT } from "../../shared/multisig-policy"
import { BITCOIN_QR_SCAN_EVENT } from "./BitcoinQrImport"
import React, { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { NftSection } from "./NftSection"
import { IlliquidMark, illiquidValue, NoPrice } from "./IlliquidMark"
import { createPortal } from "react-dom"
import { ChainContextMenu, type ChainMenuItem } from "./ChainContextMenu"
import { DUST_USD } from "../lib/token-dust"
import { hasNoPrice } from "../../shared/price-state"
import { canRenameToken, displayTokenSymbol } from "../../shared/token-identity"
import { assetHeaderFiat } from "../lib/asset-header-fiat"
import { chakra, Box, Flex, Text, Button, Image, VStack, HStack, IconButton, Spinner, Input } from "@chakra-ui/react"
import { FaPlus, FaEye, FaEyeSlash, FaShieldAlt, FaCheck, FaCopy, FaTag, FaChevronDown, FaChevronUp, FaPen } from "react-icons/fa"
import { rpcRequest, onRpcMessage } from "../lib/rpc"
import { useAppSettingsLoader } from "../hooks/useAppSettingsLoader"
import type { ChainDef } from "../../shared/chains"
import { CHAINS, LTC_SCRIPT_TYPES, btcScriptTypeConfig, btcAccountPath, evmAddressPath, isChainSupported } from "../../shared/chains"
import { hardenedAccount, isAccountIndex } from "../../shared/bip32-account"
import { accountBalance, chainAtPath, hasPathAccounts, parseAccountPath, requestPath } from "../../shared/chain-accounts"
import type { ChainBalance, TokenBalance, TokenVisibilityStatus, AppSettings, SwapAsset, BtcWatchOnlyReceive, EvmAddressSet } from "../../shared/types"
import { SWAP_ASSET_RPC_TIMEOUT_MS, VAULT_CHAIN_TO_THOR } from "../../shared/swap-discovery"
import { getAssetIcon } from "../../shared/assetLookup"
import { AnimatedUsd } from "./AnimatedUsd"
import { AssetIcon } from "./AssetIcon"
import { formatBalance } from "../lib/formatting"
import { pathToString } from "../lib/bip44"
import { useFiat } from "../lib/fiat-context"
import { ReceiveView } from "./ReceiveView"
import { btcAddressIndexLimit } from "../lib/btc-receive"
import { HiveAccountPanel } from "./HiveAccountPanel"
import { SendForm } from "./SendForm"
import { ZcashBalanceSummary } from './ZcashBalanceSummary'
import type { ZcashPool, ZcashPrivacyPage } from '../../shared/zcash-privacy'
import { MoneroHeaderBalance, MoneroReceiveSection, MoneroSendSection, MoneroStatusChip, useMoneroView } from './MoneroAssetSections'
import { MoneroNodePanel } from './MoneroNodePanel'
import { useMoneroStatus } from "../hooks/useMoneroStatus"
import { rpcMoneroClient } from "../lib/monero-client"

// Lazy-load optional feature components — defers module evaluation to avoid
// bundler TDZ issues when these heavy modules are statically imported.
const MagiSwapDialog = lazy(() => import("./MagiSwapDialog").then(m => ({ default: m.MagiSwapDialog })))
const SwapDialog = lazy(() => import("./SwapDialog").then(m => ({ default: m.SwapDialog })).catch(err => { console.error("[SwapDialog lazy] TDZ or load error:", err, err?.stack); throw err }))
const MultisigPanel = lazy(() => import("./MultisigPanel").then(m => ({ default: m.MultisigPanel })))
const ZcashPrivacyTab = lazy(() => import("./ZcashPrivacyTab").then(m => ({ default: m.ZcashPrivacyTab })))
const StakingPanel = lazy(() => import("./StakingPanel").then(m => ({ default: m.StakingPanel })))
const DefiPositionsPanel = lazy(() => import("./DefiPositionsPanel").then(m => ({ default: m.DefiPositionsPanel })))
const NameRegistrationPanel = lazy(() => import("./NameRegistrationPanel").then(m => ({ default: m.NameRegistrationPanel })))

import { SweepDialog } from "./SweepDialog"
import { ActivityTable, TxDetailDialog, recentFirst, nativePriceByChain, type TxDetail } from "./ActivityPanel"
import { ReportDialog } from "./ReportDialog"
import { useRecentActivity } from "../hooks/useRecentActivity"
import { BtcXpubSelector } from "./BtcXpubSelector"
import { UtxoAccountSelector } from "./UtxoAccountSelector"
import { PathAccountSelector } from "./PathAccountSelector"
import { EvmAddressSelector } from "./EvmAddressSelector"
import { useBtcAccounts } from "../hooks/useBtcAccounts"
import { isBalanceUnverified } from "../../shared/balance-display-state"
import { ownerUsdAtAggregatePrice } from "../lib/effective-balance"
import { useEvmAddresses } from "../hooks/useEvmAddresses"
import { shouldReadOnOpen } from "../lib/balance-age"
import { AddTokenDialog } from "./AddTokenDialog"
import { PSBT_PASTE_EVENT } from "./PsbtSignDialog"
import { WatchOnlyExportDialog } from "./WatchOnlyExportDialog"
import { CreatePsbtPanel } from "./CreatePsbtPanel"
import { detectSpamToken, categorizeTokens, type SpamResult } from "../../shared/spamFilter"
import { createLatestReceiveRequest, selectedReceiveScriptType } from "../../shared/receive-request"
import { DIRECT_TOKEN_PROOF_MAX_AGE_MS, applyNativeProof, reconcileSelectedToken, type DirectNativeProof, type SelectedTokenState } from "../../shared/selected-token-balance"
import { BASE_NETWORK, BITCOIN_NETWORK, type VaultIdentity } from '../../shared/vault-identity'
import { VaultAccountSelector } from './VaultAccountSelector'
import { VaultAssetAccount } from './VaultAssetAccount'
import { VaultAssetPage } from './VaultAssetPage'
import { useBtcMultisigEnabled } from "../hooks/useBtcMultisigEnabled"
import { showWatchOnlyAddress } from "../../shared/watch-only-verify"
import { getDateLocale } from '../lib/date-locale'
import { addressFromDeriveResult } from '../lib/derived-address'

type AssetView = "receive" | "send" | "privacy" | "psbt" | "multisig"

type BtcAddressIndexResult = {
	receiveIndex: number
	changeIndex: number
	discoveryAvailable: boolean
	source: 'pioneer' | 'blockbook' | 'core' | 'electrum' | 'esplora' | 'device-only'
	warning?: string
}

class SwapErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
	state = { error: null as Error | null }
	static getDerivedStateFromError(error: Error) { return { error } }
	componentDidCatch(error: Error, info: React.ErrorInfo) {
		console.error("[SwapErrorBoundary]", error.message, error.stack, info.componentStack)
	}
	render() {
		if (this.state.error) return <Box p="4" color="red.300" fontSize="sm"><Text fontWeight="bold">Swap load error:</Text><Text fontFamily="mono" whiteSpace="pre-wrap">{this.state.error.message}{"\n"}{this.state.error.stack}</Text></Box>
		return this.props.children
	}
}

interface AssetPageProps {
	xmrPrice?: number
	vault?: VaultIdentity
	chain: ChainDef
	balance?: ChainBalance
	/** The wallet's EVM accounts as the Dashboard holds them now, shown until this page has read them itself. */
	knownEvmAddresses?: EvmAddressSet
	/** A same-wallet portfolio refresh is still in flight. Keep unknown rows pending. */
	balanceLoading?: boolean
	onBack: () => void
	firmwareVersion?: string
	/** Open the page on a specific action ("send" / "receive" / "swap" / "privacy"). */
	initialAction?: "send" | "receive" | "swap" | "privacy"
	/** Pre-select a specific token so the page lands directly on its detail view. */
	initialToken?: TokenBalance
	/** Navigate to the full Activity page filtered by this chain */
	onViewActivity?: (chainId: string) => void
	/**
	 * Watch-only mode: balances come from a cached non-connected wallet.
	 * Signing flows (Send / Swap / Privacy / Sweep / Sign-message) must be
	 * suppressed so the live USB device isn't asked to sign against another
	 * wallet's balances.
	 */
	watchOnly?: boolean
	watchOnlyDeviceId?: string
	/** Hidden (passphrase) wallet: UTXO altcoin accounts are never persisted, so hide the account selector. */
	isHiddenWallet?: boolean
	/** btc-only device uses this page AS the dashboard — there's nowhere to go "back" to, so hide the back arrow. */
	hideBack?: boolean
}

export function AssetPage(props: AssetPageProps) {
	if (props.vault) return <VaultAssetPage {...props} vault={props.vault} />
	if (hasPathAccounts(props.chain)) return <AccountAssetPage {...props} />
	return <PersonalAssetPage {...props} />
}

/** THORChain, XRP, Solana…: the page shows one account of the coin (shared/chain-accounts.ts). Everything below sees
 *  that account as the coin itself, and is mounted anew per account: nothing of one account can stay on another's page. */
function AccountAssetPage(props: AssetPageProps) {
	const { chain, balance, watchOnly, isHiddenWallet } = props
	const own = pathToString(chain.defaultPath)
	const inRow = balance?.breakdown?.filter(row => row.address).map(row => row.path).join(' ') ?? ''
	const [saved, setSaved] = useState<Array<{ path: string; address?: string }>>()
	// A token opened from the Dashboard may be on another account than the coin's own one.
	const [selected, setSelected] = useState(() => props.initialToken
		&& balance?.breakdown?.find(row => row.address && row.tokens?.some(token => token.caip === props.initialToken!.caip))?.path || own)
	const [opened, setOpened] = useState<Pick<AssetPageProps, 'initialAction' | 'initialToken'>>({ initialAction: props.initialAction, initialToken: props.initialToken })
	const [busy, setBusy] = useState(false)
	const [reading, setReading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const view = useRef<AssetView>('receive')
	const wallet = useRef(0)
	useEffect(() => {
		if (watchOnly) return
		let live = true
		const load = () => {
			rpcRequest<{ accounts: Array<{ path: string; address?: string }> }>('getChainAccounts', { chainId: chain.id }, 15000)
				.then(r => { if (live) setSaved(r.accounts) })
				.catch(e => console.warn(`[AssetPage] ${chain.coin} getChainAccounts failed:`, e))
		}
		load()
		const off = onRpcMessage('wallet-data-purged', () => { wallet.current++; setSaved(undefined); setError(null); load() })
		return () => { live = false; off() }
	// Again with every new read: right after the KeepKey is plugged in the wallet is not known yet, and this is refused.
	}, [chain.id, chain.coin, watchOnly, isHiddenWallet, inRow, balance?.updatedAt])
	const paths = !watchOnly && saved ? saved.map(account => account.path) : inRow ? inRow.split(' ') : [own]
	// Never stay on an account this wallet does not have (removed, or another wallet was connected).
	const path = paths.includes(selected) ? selected : own
	const at = useMemo(() => path === own ? chain : chainAtPath(chain, parseAccountPath(path)), [chain, own, path])
	const row = useMemo(() => accountBalance(balance, path, own), [balance, path, own])
	const select = (next: string) => {
		if (next === path) return
		setOpened({ initialAction: view.current === 'send' ? 'send' : 'receive' })
		setSelected(next)
	}
	// The amounts follow with the coin's next read; until then a new account shows "—", never zero.
	const readCoin = () => {
		setReading(true)
		rpcRequest('getBalance', { chainId: chain.id }, 90000)
			.catch(e => console.warn(`[AssetPage] ${chain.id} accounts not read yet:`, e)).finally(() => setReading(false))
	}
	const change = async (request: () => Promise<{ accounts: Array<{ path: string; address?: string }>; path?: string }>) => {
		const before = wallet.current
		setBusy(true)
		setError(null)
		try {
			const result = await request()
			if (before !== wallet.current) return
			setSaved(result.accounts)
			if (result.path) select(result.path)
			readCoin()
		} catch (e: any) {
			if (before === wallet.current) setError(String(e?.message ?? e))
		} finally { setBusy(false) }
	}
	const add = (text?: string) => { void change(() => rpcRequest('addChainAccount', { chainId: chain.id, path: text }, 120000)) }
	const remove = (text: string) => { void change(() => rpcRequest('removeChainAccount', { chainId: chain.id, path: text }, 15000)) }
	return <PersonalAssetPage key={path} {...props} {...opened} chain={at} balance={row}
		savedAddress={row?.address || saved?.find(account => account.path === path)?.address}
		initialToken={opened.initialToken && (row?.tokens?.find(token => token.caip === opened.initialToken!.caip) ?? opened.initialToken)}
		balanceLoading={props.balanceLoading || reading}
		onView={next => { view.current = next }}
		onCustomPath={watchOnly ? undefined : next => add(pathToString(next))}
		accountSelector={(!watchOnly || paths.length > 1) && <PathAccountSelector coin={chain} paths={paths} selected={path} balance={balance}
			onSelect={select} onAdd={watchOnly ? undefined : add} onRemove={watchOnly ? undefined : remove} busy={busy} error={error} />} />
}

interface PersonalAssetPageProps extends AssetPageProps {
	/** Address of `chain.defaultPath` before the balance row has it. */
	savedAddress?: string
	accountSelector?: React.ReactNode
	onView?: (view: AssetView) => void
	/** An edited receive path becomes an account of its own. */
	onCustomPath?: (path: number[]) => void
}

function PersonalAssetPage({ chain, balance, knownEvmAddresses, xmrPrice, balanceLoading = false, onBack, firmwareVersion, initialAction, initialToken, onViewActivity, watchOnly, watchOnlyDeviceId, isHiddenWallet, hideBack, savedAddress = balance?.address, accountSelector, onView, onCustomPath }: PersonalAssetPageProps) {
  const uiText = useUiTranslation()

	const { t } = useTranslation("asset")
	const { fmtCompact, symbol: fiatSymbol, privateModeEnabled } = useFiat()
	// Monero: balance and sync come from the local watch wallet (monero* RPCs), not Pioneer.
	const isMonero = chain.chainFamily === 'monero'
	const monero = useMoneroStatus(isMonero && !watchOnly)
	const moneroView = useMoneroView(monero)
	// Watch-only mode never lands on a signing view, regardless of the
	// requested initialAction.
	const safeInitial = watchOnly ? "receive" : initialAction
	const [view, setViewRaw] = useState<AssetView>(safeInitial === "send" ? "send" : safeInitial === "privacy" ? "privacy" : "receive")
	// Every setView call inside AssetPage flows through this guard. Watch-only
	// view of a non-connected wallet must NEVER reach a signing flow — the
	// live USB device would sign against the wrong wallet's balances. Any
	// attempt to switch to 'send' or 'privacy' is redirected to 'receive'.
	const setView = (v: AssetView) => {
		if (watchOnly && (v === "send" || v === "privacy")) {
			setViewRaw("receive")
			return
		}
		setViewRaw(v)
	}
	useEffect(() => { onView?.(view) }, [view]) // eslint-disable-line react-hooks/exhaustive-deps
	const [selectedTokenState, setSelectedTokenState] = useState<SelectedTokenState | null>(() => initialToken && !(chain.id === 'zcash' && initialToken.type === 'shielded') ? {
		token: initialToken, chainId: chain.id,
		// EVM dashboard tokens may aggregate owners. Bind their amounts only
		// after the selected address's own cache has answered.
		ownerAddress: chain.chainFamily === 'evm' ? undefined : balance?.address,
	} : null)
	const [copiedCaip, setCopiedCaip] = useState<string | null>(null)
	// Aggregate EVM addresses/amounts cannot stand in for the selected owner.
	const [address, setAddress] = useState<string | null>(chain.chainFamily === 'evm' && !watchOnly ? null : savedAddress || null)
	const [loading, setLoading] = useState(chain.chainFamily === 'evm' && !watchOnly)
	const [deriveError, setDeriveError] = useState<string | null>(null)
	const [currentPath, setCurrentPath] = useState<number[]>(chain.defaultPath)
	const [vaultChoices, setVaultChoices] = useState<VaultIdentity[]>([])
	const [vaultChoiceError, setVaultChoiceError] = useState('')
	const [vaultSelection, setVaultSelection] = useState<{ vault: VaultIdentity; assetCaip: string }>()
	const [vaultBusy, setVaultBusy] = useState(false)
	// One Settings toggle (btcMultisigEnabled) gates Bitcoin multisig, Safe and Vaults.
	const multisigEnabled = useBtcMultisigEnabled()
	const hasVaultAccounts = multisigEnabled && (chain.networkId === BASE_NETWORK || chain.networkId === BITCOIN_NETWORK)

	// BTC multi-account support
	const isBtc = chain.id === 'bitcoin'
	const { btcAccounts, selectXpub, addAccount, refresh: refreshBtcAccounts, loading: btcLoading, error: btcAccountsError } = useBtcAccounts(isBtc && !watchOnly)

	// Single-chain refresh. Always forced (bun getBalance passes forceRefresh:true
	// to Pioneer). The result is NOT kept locally: the backend pushes the identical
	// data back as 'balance-updated' (and 'btc-accounts-update' / 'evm-addresses-update'),
	// which Dashboard merges into the `balance` prop — a local snapshot would only
	// shadow newer push/bulk-refresh data for the rest of the mount.
	const [refreshing, setRefreshing] = useState(false)
	// Last time THIS page saw fresh data for the chain (manual refresh success
	// or a balance push). Mount-time data is of unknown age, so no stamp then —
	// the Synced badge only shows a time it can vouch for.
	const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null)
	const [walletRevision, setWalletRevision] = useState(0)
	useEffect(() => onRpcMessage('wallet-data-purged', () => {
		setWalletRevision(n => n + 1)
		setLastSyncedAt(null)
		setZcashScanning(false)
	}), [])
	// Bumped on every manual refresh so chain-specific panels that fetch their own
	// data (HiveAccountPanel) re-fetch too.
	const [refreshNonce, setRefreshNonce] = useState(0)
	// Shielded ZEC: the refresh button asks the Zcash panel for a quick scan and shows its progress.
	const [zcashScanRequest, setZcashScanRequest] = useState(0)
	const [zcashScanning, setZcashScanning] = useState(false)
	const handleRefresh = useCallback(async (automatic = false) => {
		if (isMonero) { setRefreshing(true); try { await monero.refresh() } finally { setRefreshing(false) } return }
		setRefreshing(true)
		try {
			// 90s: backend budget is 60s of Pioneer time plus device derivation —
			// the 30s rpc default made slow forced refreshes fail invisibly.
			const refreshed = await rpcRequest<ChainBalance>("getBalance", { chainId: chain.id, ...(automatic && { refreshReason: 'automatic' as const }) }, 90000)
			if (refreshed.txPending) return // the last tx has not landed yet: "Cached", not a failure (H3)
			// Not refreshed yet is not an error: the chip shows "Cached · <time>" (or
			// "Balance unverified") until a read lands. Never cry wolf over a missed read.
			if (refreshed.syncState === 'degraded' || refreshed.syncState === 'stale') throw new Error(`${chain.id} not refreshed yet`)
			setRefreshNonce(n => n + 1)
			setLastSyncedAt(new Date())
		} catch (e) {
			console.warn(`[AssetPage] refresh ${chain.id} failed:`, e)
			setNativeProofEpoch(n => n + 1)
		} finally {
			setRefreshing(false)
		}
	}, [chain.id, isMonero, monero.refresh])
	// Opening the page reads again only when the last read is over 5 minutes old.
	useEffect(() => {
		if (watchOnly || isMonero || balanceLoading) return
		if (shouldReadOnOpen(chain.id, balance?.updatedAt)) void handleRefresh(true)
	// Decided once the first balance is there, not again as it ages while the page is open.
	}, [chain.id, watchOnly, isMonero, balanceLoading, !balance])
	// A fresh balance for this chain from any refresh path (incl. a backend
	// getBalance that outlived the 90s rpc timeout above) updates "Synced · <time>".
	useEffect(() => {
		return onRpcMessage("balance-updated", (updated: ChainBalance) => {
			if (updated.chainId !== chain.id || updated.txPending) return
			if (updated.syncState !== 'degraded' && updated.syncState !== 'stale') setLastSyncedAt(new Date())
		})
	}, [chain.id])

	// Feature flags: zcash privacy
	const [swappableChainIds, setSwappableChainIds] = useState<Set<string>>(new Set())
	const [zcashPrivacyEnabled, setZcashPrivacyEnabled] = useState(false)
	const [zcashPrivacyAction, setZcashPrivacyAction] = useState<ZcashPrivacyPage>(safeInitial === 'privacy' ? 'shield' : 'receive')
	const [zcashPool, setZcashPool] = useState<ZcashPool>(initialToken?.type === 'shielded' || safeInitial === 'privacy' ? 'shielded' : 'transparent')
	// EVM chains Safe supports: the Multisig pill shows only there.
	const [safeChainIds, setSafeChainIds] = useState<number[]>([])
	useEffect(() => {
		// Refetch when the flag turns on: with it off the backend gate answers [].
		if (chain.chainFamily !== 'evm' || !multisigEnabled) return
		rpcRequest<number[]>('safeChains', undefined, 15000).then(setSafeChainIds).catch(() => {})
	}, [chain.chainFamily, multisigEnabled])
	const evmMultisig = multisigEnabled && chain.chainFamily === 'evm' && safeChainIds.includes(Number(chain.chainId))
	const settingsLoaded = useRef(false)
	// A failed settings read is retried so the Zcash privacy sections are not left hidden (audit v6 H10).
	const loadSettings = useAppSettingsLoader((s: AppSettings) => {
		settingsLoaded.current = true
		setZcashPrivacyEnabled(s.zcashPrivacyEnabled)
	}, 30000)
	const refreshFeatureFlags = useCallback(() => {
		loadSettings()
		rpcRequest<string[]>("getSwappableChainIds", undefined, SWAP_ASSET_RPC_TIMEOUT_MS)
			.then(ids => setSwappableChainIds(new Set(ids)))
			.catch(() => {})
	}, [loadSettings])
	useEffect(() => { refreshFeatureFlags() }, [refreshFeatureFlags])
	useEffect(() => {
		window.addEventListener('keepkey-settings-changed', refreshFeatureFlags)
		return () => window.removeEventListener('keepkey-settings-changed', refreshFeatureFlags)
	}, [refreshFeatureFlags])

	// Leave an advanced Zcash tool when its flag turns off. Keep the selected
	// pool so unavailable shielded actions cannot become transparent actions.
	// Wait for settings to load before replacing a legacy privacy deep link.
	useEffect(() => {
		if (settingsLoaded.current && view === "privacy" && !zcashPrivacyEnabled) setView("receive")
	}, [view, zcashPrivacyEnabled])
	// Same when Multisig is switched off while its panel is open.
	useEffect(() => {
		if (view === "multisig" && !multisigEnabled) setView("receive")
	}, [view, multisigEnabled])

	// EVM multi-address support
	const isEvm = chain.chainFamily === 'evm'
	const { evmAddresses, selectIndex: evmSelectIndex, addIndex: evmAddIndex, removeIndex: evmRemoveIndex, loading: evmLoading, initialLoaded: evmInitialLoaded } = useEvmAddresses(isEvm && !watchOnly)
	const previousEvmSelectedIndex = useRef<number | null>(null)
	const selectedEvmAddress = isEvm
		? evmAddresses.addresses.find(a => a.addressIndex === evmAddresses.selectedIndex)
		: undefined
	// While the KeepKey confirms its addresses again, the header keeps the amounts the Dashboard already
	// shows. The address itself is never taken from there: Receive and Send wait for the KeepKey.
	const knownEvm = isEvm && !watchOnly && !evmInitialLoaded ? knownEvmAddresses?.addresses.find(a => a.addressIndex === knownEvmAddresses.selectedIndex) : undefined
	const shownEvmAddress = selectedEvmAddress ?? knownEvm
	const selectedEvmChainBalance = shownEvmAddress?.chainBalances?.[chain.id]
	const portfolioBalance: ChainBalance | undefined = isEvm && !watchOnly
		? shownEvmAddress && selectedEvmChainBalance ? {
			chainId: chain.id,
			symbol: chain.symbol,
			balance: selectedEvmChainBalance.balance,
			// Priced like the sidebar (the `balance` aggregate), not the owner row's older price (H18).
			...ownerUsdAtAggregatePrice(balance, selectedEvmChainBalance),
			address: shownEvmAddress.address,
			tokens: selectedEvmChainBalance.tokens,
			defiPositions: selectedEvmChainBalance.defiPositions,
			syncState: selectedEvmChainBalance.syncState,
			updatedAt: selectedEvmChainBalance.updatedAt,
			confirmedAssetCaips: selectedEvmChainBalance.confirmedAssetCaips,
		} : undefined
		: balance
	// While the portfolio can't vouch for the native coin (provider outage), read
	// it on chain for the selected owner, like the token proof below (audit v4 H4).
	const [nativeProof, setNativeProof] = useState<DirectNativeProof | null>(null)
	// Re-read before the proof expires, after every push for this chain and after
	// a refresh that came back degraded: the page never falls back to "—" while
	// the outage lasts (audit v4 H7; SwapDialog does the same).
	const [nativeProofEpoch, setNativeProofEpoch] = useState(0)
	const activeBalance = applyNativeProof(portfolioBalance, chain.caip, nativeProof)
	/** What Send and Swap may spend from: only an account the KeepKey has confirmed. */
	const spendable = knownEvm ? undefined : activeBalance
	const nativeProofKey = isEvm && !watchOnly && portfolioBalance?.address && isBalanceUnverified(portfolioBalance, chain.caip)
		? `${chain.id}|${portfolioBalance.address}|${refreshNonce}|${nativeProofEpoch}` : null
	useEffect(() => {
		if (!nativeProofKey) return
		const [chainId, owner] = nativeProofKey.split('|')
		let cancelled = false
		rpcRequest<{ balance: string }>("verifyTokenBalance", { chainId, owner, caip: chain.caip }, 30000)
			.then(({ balance }) => { if (!cancelled) setNativeProof({ chainId, owner, balance, verifiedAt: Date.now() }) })
			.catch(e => console.warn(`[AssetPage] on-chain native balance check failed for ${chainId}:`, e))
		const timer = setTimeout(() => setNativeProofEpoch(n => n + 1), DIRECT_TOKEN_PROOF_MAX_AGE_MS / 2)
		return () => { cancelled = true; clearTimeout(timer) }
	}, [nativeProofKey, chain.caip])
	useEffect(() => {
		if (!nativeProof) return
		const timer = setTimeout(() => setNativeProof(null), DIRECT_TOKEN_PROOF_MAX_AGE_MS)
		return () => clearTimeout(timer)
	}, [nativeProof])
	useEffect(() => onRpcMessage("balance-updated", (updated: ChainBalance) => {
		if (updated.chainId !== chain.id) return
		setNativeProof(null)
		setNativeProofEpoch(n => n + 1)
	}), [chain.id])
	const balanceReadPending = balanceLoading || refreshing || (isEvm && !watchOnly && !evmInitialLoaded && !selectedEvmChainBalance)
	const selectedTokenOwner = isEvm && !watchOnly ? selectedEvmAddress?.address : activeBalance?.address || address
	// The aggregate balance prop can contain tokens summed across EVM owners.
	// It must never fill an absent selected-owner cache or prove token absence.
	const selectedTokenBalanceSource = isEvm && !watchOnly && !selectedEvmChainBalance ? undefined : spendable
	// ponytail: the page shows the last-known token balance and never waits on the
	// network; the send path reads it fresh (txbuilder/evm.ts Max).
	const tokenReconciliation = reconcileSelectedToken(selectedTokenState, {
		chainId: chain.id, chainCaip: chain.caip, ownerAddress: selectedTokenOwner,
	}, selectedTokenBalanceSource)
	const selectedToken = tokenReconciliation.selection?.token ?? null
	const vaultAssetCaip = vaultSelection?.assetCaip || selectedToken?.caip || chain.caip
	const [assetMenu, setAssetMenu] = useState<{ x: number; y: number; el: HTMLElement } | null>(null)
	const setSelectedToken = (token: TokenBalance | null) => {
		if (chain.id === 'zcash' && token?.type === 'shielded') {
			setZcashPool('shielded')
			setSelectedTokenState(null)
			return
		}
		setSelectedTokenState(token ? { token, chainId: chain.id, ownerAddress: selectedTokenOwner || undefined } : null)
	}
	useEffect(() => {
		// Retain the newest owner-scoped amount for a later failed refresh; the
		// synchronously reconciled value above also prevents a stale render.
		setSelectedTokenState(tokenReconciliation.selection)
	}, [selectedTokenState, chain.id, chain.caip, selectedTokenOwner, selectedTokenBalanceSource])
	useEffect(() => {
		if (!hasVaultAccounts) return
		let live = true
		const load = () => { void rpcRequest<VaultIdentity[]>('listSavedVaults', undefined, 10000).then(v => { if (live) { setVaultChoices(v); setVaultChoiceError('') } }).catch(e => { if (live) setVaultChoiceError(e.message) }) }
		load()
		const off = onRpcMessage('vaults-changed', load)
		return () => { live = false; off() }
	}, [chain.networkId, hasVaultAccounts])

	// Multi-address total: show when >1 EVM address has funds on this chain
	const evmAddressesWithChainBalance = isEvm
		? evmAddresses.addresses.filter(a => parseFloat(a.chainBalances?.[chain.id]?.balance || '0') > 0)
		: []
	const showEvmMultiTotal = evmAddressesWithChainBalance.length > 1
	const evmTotalChainBalance = showEvmMultiTotal
		? evmAddressesWithChainBalance.reduce((sum, a) => sum + parseFloat(a.chainBalances![chain.id]!.balance), 0)
		: 0

	// BTC address index state: change (0=receive, 1=change) and address index
	const [btcChangeIndex, setBtcChangeIndex] = useState<0 | 1>(0)
	const [btcAddressIndex, setBtcAddressIndex] = useState(0)
	const [btcAddressDiscoveryLoading, setBtcAddressDiscoveryLoading] = useState(false)
	// Cache backend-reported indices so we don't re-fetch on every toggle.
	// Core/offline return an explicit unavailable result — never a silent Pioneer fallback.
	const [btcAddressIndices, setBtcAddressIndices] = useState<BtcAddressIndexResult | null>(null)
	// True while the shown address is the backend's next unused one for its branch. A balance sync
	// may then move it forward; once the user steps to another index, syncs leave it alone (audit v6 U2).
	const btcFollowNextRef = useRef(true)
	const btcChangeIndexRef = useRef(btcChangeIndex)
	btcChangeIndexRef.current = btcChangeIndex
	const btcIndicesKeyRef = useRef<string | null>(null)

	// Derive active BTC script type config and path from selected xpub + change/index
	const btcSelected = useMemo(() => {
		if (!isBtc || !btcAccounts.selectedXpub) return null
		const { accountIndex, scriptType } = btcAccounts.selectedXpub
		const stConfig = btcScriptTypeConfig(scriptType)
		// btcAccountPath throws for an index that cannot be derived; never let that break the page while it renders.
		if (!stConfig || !isAccountIndex(accountIndex)) return null
		const accountPath = btcAccountPath(stConfig.purpose, accountIndex)
		const fullPath = [...accountPath, btcChangeIndex, btcAddressIndex]
		const account = btcAccounts.accounts.find(a => a.accountIndex === accountIndex)
		const xpubData = account?.xpubs.find(x => x.scriptType === scriptType)
		return { scriptType, fullPath, accountPath, xpubData, stConfig }
	}, [isBtc, btcAccounts, btcChangeIndex, btcAddressIndex])

	// Effective path and scriptType — BTC overrides from multi-account selector
	const effectivePath = (isBtc && btcSelected) ? btcSelected.fullPath : currentPath

	// TON: bounceable toggle (default: non-bounceable / UQ for safe receiving)
	const isTon = chain.chainFamily === 'ton'
	const isHive = chain.chainFamily === 'hive'
	const [tonBounceable, setTonBounceable] = useState(false)

	// UTXO altcoin script-type picker (Litecoin only — same three types as
	// Bitcoin, standard purpose per type: 44 legacy / 49 wrapped / 84 native).
	const utxoScripts = chain.id === 'litecoin' ? LTC_SCRIPT_TYPES : null
	const [utxoScriptType, setUtxoScriptType] = useState(chain.scriptType || 'p2pkh')
	const effectiveScriptType = selectedReceiveScriptType(chain.scriptType, isBtc ? btcSelected?.scriptType : undefined, utxoScripts ? utxoScriptType : undefined)
	const addressRequests = useMemo(() => createLatestReceiveRequest(), [])
	useEffect(() => () => addressRequests.invalidate(), [addressRequests, chain.id, watchOnly])

	const deriveAddress = useCallback(async (path?: number[], overrideBounceable?: boolean, overrideScriptType?: string) => {
		const usePath = path || effectivePath
		if (path) setCurrentPath(path)
		// Watch-only: no device to derive from — show the cached address only.
		// Re-deriving a different path requires the device, so isn't possible offline.
		if (watchOnly) {
			addressRequests.invalidate()
			setAddress(balance?.address || null)
			setDeriveError(balance?.address ? null : 'Address unavailable offline')
			setLoading(false)
			return
		}
		// The saved balance address belongs to the default path only. For an edited
		// path it is a DIFFERENT address than Verify on device checks, so it must not
		// stand in while that path derives or when the device can't answer (audit v6 U1).
		const atDefaultPath = usePath.length === chain.defaultPath.length && usePath.every((n, i) => n === chain.defaultPath[i])
		const dbAddress = chain.chainFamily !== 'utxo' && atDefaultPath && savedAddress || null
		await addressRequests.run(async () => {
			const params: any = {
				addressNList: usePath,
				showDisplay: false,
				coin: chain.chainFamily === 'evm' ? 'Ethereum' : chain.coin,
			}
			const st = overrideScriptType || effectiveScriptType
			if (st) params.scriptType = st
			if (isTon) params.bounceable = overrideBounceable ?? tonBounceable
			const result = await rpcRequest(chain.rpcMethod, params, 60000)
			const addr = addressFromDeriveResult(result)
			if (!addr) throw new Error(`Unexpected address result from ${chain.rpcMethod}`)
			return addr
		}, {
			// The DB address stays on screen while the device answers or can't
			// (locked). UTXO rows can hold an xpub, never shown as an address.
			pending: () => { setLoading(!dbAddress); setDeriveError(null); setAddress(dbAddress) },
			resolved: setAddress,
			rejected: (e: any) => {
				console.error(`${chain.coin} address:`, e)
				setDeriveError(dbAddress ? null : e.message || 'Address derivation failed')
				setAddress(dbAddress)
			},
			settled: () => setLoading(false),
		})
	}, [chain, effectivePath, effectiveScriptType, isTon, tonBounceable, watchOnly, balance?.address, savedAddress, addressRequests])

	// Re-derive address when BTC xpub selection or change/index changes
	// Cancellation guard prevents stale responses from overwriting current address (Finding 5)
	useEffect(() => {
		if (!isBtc || !btcSelected) return
		// Watch-only: the host derives the address from the saved xpub (effect below), never the connected device.
		if (watchOnly) return
		let cancelled = false
		const path = btcSelected.fullPath
		;(async () => {
			setLoading(true)
			setDeriveError(null)
			try {
				const params: any = { addressNList: path, showDisplay: false, coin: chain.coin }
				if (btcSelected.scriptType) params.scriptType = btcSelected.scriptType
				const result = await rpcRequest(chain.rpcMethod, params, 60000)
				if (cancelled) return
				const addr = addressFromDeriveResult(result)
				if (!addr) throw new Error(`Unexpected address result from ${chain.rpcMethod}`)
				setAddress(addr)
				setCurrentPath(path)
			} catch (e: any) {
				if (cancelled) return
				console.error(`${chain.coin} address:`, e)
				setDeriveError(e.message || 'Address derivation failed')
				setAddress(null)
			}
			setLoading(false)
		})()
		return () => { cancelled = true }
	// btcSelected?.xpubData?.xpub is in the deps so the address re-derives whenever
	// the underlying xpub identity changes — a device swap (device B reuses A's
	// default account/scriptType, so neither scriptType nor fullPath change, but
	// the xpub does), a standard<->hidden switch, or a seed change. Without it an
	// already-open Receive tab would keep showing the previous wallet's address.
	}, [btcSelected?.scriptType, btcSelected?.fullPath?.[2], btcChangeIndex, btcAddressIndex, btcSelected?.xpubData?.xpub]) // eslint-disable-line react-hooks/exhaustive-deps

	// Fetch next unused address indices from the active BTC backend when xpub selection changes.
	// Cancellation guard prevents stale responses from snapping to wrong index (Finding 4)
	const selectedBtcScriptType = btcAccounts.selectedXpub?.scriptType
	const selectedBtcAccountIndex = btcAccounts.selectedXpub?.accountIndex
	const selectedBtcXpub = btcAccounts.accounts
		.find(a => a.accountIndex === (selectedBtcAccountIndex ?? 0))
		?.xpubs.find(x => x.scriptType === (selectedBtcScriptType ?? 'p2wpkh'))
		?.xpub
	useEffect(() => {
		if (!isBtc || watchOnly) { btcIndicesKeyRef.current = null; return }
		// A new xpub, script type or account starts over at its next unused receive address.
		// A balance sync on the same selection only refreshes the cached indices.
		const key = `${selectedBtcAccountIndex ?? 0}|${selectedBtcScriptType ?? 'p2wpkh'}|${selectedBtcXpub ?? ''}`
		if (btcIndicesKeyRef.current !== key) {
			btcIndicesKeyRef.current = key
			btcFollowNextRef.current = true
			setBtcChangeIndex(0)
			setBtcAddressIndices(null)
		}
		if (!selectedBtcXpub) return
		let cancelled = false
		// Never expose a fallback/stale address while history discovery is in
		// flight. It could be an already-used address from this or another xpub.
		// An address the user picked stays visible: discovery will not replace it.
		if (btcFollowNextRef.current) setBtcAddressDiscoveryLoading(true)
		rpcRequest<BtcAddressIndexResult>('getBtcAddressIndices', {
			xpub: selectedBtcXpub,
			scriptType: selectedBtcScriptType ?? 'p2wpkh',
		}, 30000)
			.then((indices) => {
				if (cancelled) return
				setBtcAddressIndices(indices)
				if (btcFollowNextRef.current) {
					setBtcAddressIndex(btcChangeIndexRef.current === 1 ? indices.changeIndex : indices.receiveIndex)
				}
			})
			.catch(e => console.warn('[AssetPage] getBtcAddressIndices failed:', e.message))
			.finally(() => { if (!cancelled) setBtcAddressDiscoveryLoading(false) })
		return () => { cancelled = true }
	// Re-run after every successful balance sync. A receive address that was
	// unused when the page opened may have become used since the prior scan.
	}, [isBtc, selectedBtcScriptType, selectedBtcAccountIndex, selectedBtcXpub, lastSyncedAt, watchOnly])

	// Watch-only Bitcoin: next unused receive address derived on the host from the saved xpub
	// (index from the active backend). An imported key stays "not verified" until a KeepKey that
	// holds it is connected; only then is "Show on KeepKey" offered.
	const [woReceive, setWoReceive] = useState<BtcWatchOnlyReceive | null>(null)
	const [woDeviceMatch, setWoDeviceMatch] = useState(false)
	const [woAck, setWoAck] = useState(false)
	useEffect(() => { setWoAck(false) }, [watchOnlyDeviceId])
	useEffect(() => {
		if (!watchOnly || !isBtc) return
		let cancelled = false
		setLoading(true)
		setDeriveError(null)
		setAddress(null)
		;(async () => {
			try {
				// Asked first: a match also marks an imported key verified.
				const match = watchOnlyDeviceId
					? (await rpcRequest<{ match: boolean }>('btcWatchOnlyDeviceMatch', { deviceId: watchOnlyDeviceId }, 60000).catch(() => ({ match: false }))).match
					: false
				const r = await rpcRequest<BtcWatchOnlyReceive>('btcWatchOnlyReceive', watchOnlyDeviceId ? { deviceId: watchOnlyDeviceId } : undefined, 60000)
				if (cancelled) return
				setWoDeviceMatch(match)
				setWoReceive(r)
				setAddress(r.address)
				setCurrentPath(r.path)
			} catch (e: any) {
				if (!cancelled) setDeriveError(e?.message || 'Receive address unavailable')
			}
			if (!cancelled) setLoading(false)
		})()
		return () => { cancelled = true }
	}, [watchOnly, isBtc, watchOnlyDeviceId, lastSyncedAt])
	const woUnverified = watchOnly && isBtc && !!woReceive && !woReceive.verified

	// When toggling Receive/Change, set index to the active backend's cached value.
	const handleBtcChangeIndex = useCallback((v: 0 | 1) => {
		btcFollowNextRef.current = true
		setBtcChangeIndex(v)
		if (btcAddressIndices) {
			setBtcAddressIndex(v === 0 ? btcAddressIndices.receiveIndex : btcAddressIndices.changeIndex)
		} else {
			setBtcAddressIndex(0)
		}
	}, [btcAddressIndices])
	const handleBtcAddressIndex = useCallback((index: number) => {
		btcFollowNextRef.current = false
		setBtcAddressIndex(index)
	}, [])

	// When EVM selected index changes, update address from the cached value. When
	// the cache empties — a device swap resets the backend managers and pushes an
	// empty set before device B's addresses re-derive — drop the stale address
	// immediately so the previous device's address can't linger on screen; the
	// next non-empty push reseeds it with device B's address.
	useEffect(() => {
		if (!isEvm) return
		// Watch-only: balance.address is the source of truth; the evmAddresses hook is
		// device-backed and stays empty offline, which would wipe the cached address.
		if (watchOnly) return
		if (!evmInitialLoaded) { setLoading(true); return }
		setLoading(false)
		if (evmAddresses.addresses.length === 0) { setAddress(null); return }
		const selected = evmAddresses.addresses.find(a => a.addressIndex === evmAddresses.selectedIndex)
		if (!selected) { setAddress(null); return }
		if (selected) {
			if (previousEvmSelectedIndex.current !== null && previousEvmSelectedIndex.current !== selected.addressIndex) {
				setSelectedToken(null)
			}
			previousEvmSelectedIndex.current = selected.addressIndex
			setAddress(selected.address)
			// Must match the path the address was derived at (evmAddressPath, account-
			// hardened) — the old address-index literal made verify-on-device show a
			// DIFFERENT address than the one on screen.
			setCurrentPath(evmAddressPath(selected.addressIndex))
		}
	}, [isEvm, evmAddresses.selectedIndex, evmAddresses.addresses, evmInitialLoaded, watchOnly])

	// Auto-derive once on mount; TON always re-derives to ensure correct bounceable flag;
	// UTXO chains always re-derive because balance.address may be empty (xpub is not an address)
	// BTC is excluded — it has its own cancellation-guarded effect (line 170) that uses
	// the selected account/script path instead of the default path.
	const isUtxo = chain.chainFamily === 'utxo'
	useEffect(() => {
		if (isBtc) return // BTC address derived by account-aware effect above
		if (isEvm) return // EVM addresses come from the selected account cache above
		if (isMonero) return // MoneroReceiveSection reads its addresses from the connected watch wallet
		if (isTon || isUtxo || (!address && !deriveError)) deriveAddress()
	}, []) // eslint-disable-line react-hooks/exhaustive-deps

	// UTXO altcoin multi-account (LTC/DOGE/DASH/…): tracked accounts come from
	// the device-scoped pubkey cache (addUtxoAccount / audit "track"); the
	// selector switches the receive path to m/purpose'/coin'/N'/0/0, with the
	// purpose taken from the selected script type when the chain has a picker.
	const isAltUtxo = isUtxo && !isBtc
	const [utxoAccounts, setUtxoAccounts] = useState<number[]>([0])
	const [utxoAccount, setUtxoAccount] = useState(0)
	const [utxoAdding, setUtxoAdding] = useState(false)
	const utxoPath = useCallback((n: number, st?: string) => {
		const p = [...chain.defaultPath]
		const purpose = utxoScripts?.find(s => s.scriptType === (st || utxoScriptType))?.purpose
		if (purpose != null) p[0] = (0x80000000 + purpose) >>> 0
		p[2] = hardenedAccount(n)
		return p
	}, [chain.defaultPath, utxoScripts, utxoScriptType])
	useEffect(() => {
		if (!isAltUtxo || watchOnly) return
		rpcRequest<{ accounts: number[] }>('getUtxoAccounts', { chainId: chain.id }, 15000)
			.then(res => { const accounts = (res?.accounts || []).filter(isAccountIndex); if (accounts.length) setUtxoAccounts(accounts) })
			.catch(e => console.warn(`[AssetPage] ${chain.coin} getUtxoAccounts failed:`, e))
	}, [isAltUtxo, watchOnly, chain.id, chain.coin])
	const selectUtxoAccount = useCallback((n: number) => {
		setUtxoAccount(n)
		deriveAddress(utxoPath(n))
	}, [deriveAddress, utxoPath])
	const selectUtxoScript = useCallback((st: string) => {
		setUtxoScriptType(st)
		deriveAddress(utxoPath(utxoAccount, st), undefined, st)
	}, [deriveAddress, utxoPath, utxoAccount])
	const addUtxoAccount = useCallback(async () => {
		setUtxoAdding(true)
		try {
			const next = Math.max(...utxoAccounts) + 1
			await rpcRequest('addUtxoAccount', { chainId: chain.id, level: next }, 60000)
			setUtxoAccounts(prev => [...new Set([...prev, next])].sort((a, b) => a - b))
			setUtxoAccount(next)
			deriveAddress(utxoPath(next))
		} catch (e: any) {
			console.error(`[AssetPage] addUtxoAccount ${chain.coin}:`, e)
			setDeriveError(e.message || 'Could not add account')
		} finally {
			setUtxoAdding(false)
		}
	}, [utxoAccounts, chain.id, chain.coin, deriveAddress, utxoPath])

	// Fetch the account xpub for non-BTC UTXO chains (Litecoin, DASH, DOGE, BCH)
	// — encoding follows the selected script type (xpub/Ltub vs Mtub vs zpub).
	const [utxoXpub, setUtxoXpub] = useState<string | null>(null)
	const xpubRequests = useMemo(() => createLatestReceiveRequest(), [])
	useEffect(() => {
		if (!isAltUtxo) return
		void xpubRequests.run(() => rpcRequest<Array<{ xpub: string }>>('getPublicKeys', {
			paths: [{
				addressNList: utxoPath(utxoAccount).slice(0, 3),
				coin: chain.coin,
				scriptType: utxoScripts ? utxoScriptType : chain.scriptType,
				curve: 'secp256k1',
			}],
		}, 30000), {
			pending: () => setUtxoXpub(null),
			resolved: result => setUtxoXpub(result?.[0]?.xpub || null),
			rejected: e => console.warn(`[AssetPage] ${chain.coin} xpub fetch failed:`, e),
		})
		return () => xpubRequests.invalidate()
	}, [isAltUtxo, chain.coin, chain.scriptType, utxoPath, utxoAccount, utxoScripts, utxoScriptType, xpubRequests])

	// ── Token spam filter ──────────────────────────────────────────────
	// The private pool is a balance selector on Zcash's account, not another
	// token detail page. Preserve existing dashboard deep links to that pool.
	// Custom tokens are local data: their stored balance shows whatever the gateway returned last, with its own time.
	const localOwner = isEvm && !watchOnly ? selectedEvmAddress?.address : undefined
	const [localTokens, setLocalTokens] = useState<TokenBalance[]>([])
	useEffect(() => {
		if (!localOwner) { setLocalTokens([]); return }
		let alive = true
		rpcRequest<TokenBalance[]>("getLocalTokens", { chainId: chain.id, owner: localOwner }, 10000)
			.then(rows => { if (alive) setLocalTokens(Array.isArray(rows) ? rows : []) }).catch(() => { if (alive) setLocalTokens([]) })
		return () => { alive = false }
	}, [localOwner, chain.id, refreshNonce, activeBalance?.updatedAt, activeBalance?.tokens?.length])
	const tokens = useMemo(() => {
		const live = (activeBalance?.tokens || []).filter(token => chain.id !== 'zcash' || token.type !== 'shielded')
		const have = new Set(live.map(token => token.caip.toLowerCase()))
		return [...live.map(token => (localTokens.find(l => l.caip.toLowerCase() === token.caip.toLowerCase())?.local ? { ...token, local: true, localUpdatedAt: token.localUpdatedAt ?? localTokens.find(l => l.caip.toLowerCase() === token.caip.toLowerCase())?.localUpdatedAt } : token)),
			...localTokens.filter(l => !have.has(l.caip.toLowerCase()))]
	}, [activeBalance?.tokens, chain.id, localTokens])
	const [visibilityMap, setVisibilityMap] = useState<Record<string, TokenVisibilityStatus>>({})
	const [showHidden, setShowHidden] = useState(false)

	// Load visibility overrides + refetch on push so changes from Dashboard
	// or another AssetPage tab stay in sync without a full reload.
	useEffect(() => {
		const refetch = () => {
			rpcRequest<Record<string, TokenVisibilityStatus>>('getTokenVisibilityMap', undefined, 5000)
				.then(setVisibilityMap)
				.catch(() => {})
		}
		refetch()
		return onRpcMessage('token-visibility-changed', refetch)
	}, [])

	const { cleanTokens, listedTokens, spamTokens, zeroValueTokens, reviewTokens, spamResults } = useMemo(() => {
		const overrides = new Map(
			Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const),
		)
		const results = new Map<string, SpamResult>()
		console.log(`[spamFilter] evaluating ${tokens.length} tokens, ${overrides.size} overrides`)
		for (const t of tokens) {
			const override = overrides.get(t.caip?.toLowerCase()) ?? null
			const result = detectSpamToken(t, override)
			results.set(t.caip, result)
			console.log(`[spamFilter] ${t.symbol} caip="${t.caip}" contract="${t.contractAddress}" qty=${t.balance} usd=${t.balanceUsd} override=${override} → ${result.isSpam ? `SPAM(${result.level})` : 'clean'} — ${result.reason}`)
		}
		const { clean, spam, zeroValue, indicative, unpriced, review } = categorizeTokens(tokens, overrides)
		const cleanSorted = clean.sort((a, b) => (b.balanceUsd || 0) - (a.balanceUsd || 0))
		return {
			cleanTokens: cleanSorted,
			// Listed rows: counted ones first, then "≈ $X" and "No price" rows (never counted).
			listedTokens: [...cleanSorted, ...indicative, ...unpriced],
			spamTokens: spam,
			zeroValueTokens: zeroValue,
			reviewTokens: review,
			spamResults: results,
		}
	}, [tokens, visibilityMap])

	const hiddenCount = spamTokens.length + zeroValueTokens.length
	const tokenTotalUsd = useMemo(() => cleanTokens.reduce((sum, t) => sum + (t.balanceUsd || 0), 0), [cleanTokens])
	// Value outside the total: spam and review rows (D13) are in the chain's balanceUsd.
	const spamTotalUsd = useMemo(() => [...spamTokens, ...reviewTokens].reduce((sum, t) => sum + (t.balanceUsd || 0), 0), [spamTokens, reviewTokens])
	// Receive can outlive a partial refresh. Preserve only this owner's last
	// trusted display values. Send, Swap and Max still read activeBalance.
	const ownerScope = JSON.stringify([walletRevision, chain.caip, watchOnly, watchOnlyDeviceId, isHiddenWallet,
		isEvm && !watchOnly ? selectedEvmAddress?.address : undefined])
	const lastHeader = useRef<{ scope: string; balance: ChainBalance; spamUsd: number }>()
	const trusted = !isBalanceUnverified(activeBalance, chain.caip)
	useEffect(() => {
		if (trusted && activeBalance) lastHeader.current = { scope: ownerScope, balance: activeBalance, spamUsd: spamTotalUsd }
		else if (lastHeader.current?.scope !== ownerScope) lastHeader.current = undefined
	}, [trusted, activeBalance, ownerScope, spamTotalUsd])
	const fallback = !trusted && view === 'receive' && lastHeader.current?.scope === ownerScope ? lastHeader.current : undefined
	const displayed = trusted ? activeBalance : fallback?.balance
	const headerBalanceKnown = !!displayed
	const cleanBalanceUsd = chain.id === 'zcash' ? displayed?.nativeBalanceUsd ?? 0 : (displayed?.balanceUsd || 0) - (fallback?.spamUsd ?? spamTotalUsd)
	// zZEC is the chain's own coin in the shielded pool, and the USD above
	// already counts it. Fold it into the header amount too, as the Dashboard
	// does, so "0 ZEC" never sits next to a nonzero USD total.
	const shieldedAmount = tokens.reduce((sum, t) => t.type === 'shielded' ? sum + parseFloat(t.balance || '0') : sum, 0)
	const pendingAmount = tokens.reduce((sum, t) => t.type === 'shielded' ? sum + parseFloat(t.pendingBalance || '0') : sum, 0)
	const headerBalance = chain.id !== 'zcash' && displayed && shieldedAmount + pendingAmount > 0
		? String(parseFloat(displayed.balance || '0') + shieldedAmount + pendingAmount)
		: displayed?.balance ?? '0'
	const headerBalanceTitle = chain.id === 'zcash' ? t('zcashTransparentOnly') : shieldedAmount + pendingAmount > 0
		? `${shieldedAmount} shielded + ${activeBalance?.balance ?? '0'} transparent${pendingAmount > 0 ? ` + ${pendingAmount} pending` : ''} ${chain.symbol}`
		: headerBalanceKnown ? `${headerBalance} ${chain.symbol}` : uiText("Balance unverified")

	// The native amount gets the native value; the chain total (tokens included) only labelled as the total.
	const headerFiat = assetHeaderFiat({ nativeBalanceUsd: activeBalance?.nativeBalanceUsd, chainTotalUsd: cleanBalanceUsd, tokensUsd: tokenTotalUsd })

	const [showAddToken, setShowAddToken] = useState(false)
	const [showWatchOnlyExport, setShowWatchOnlyExport] = useState(false)
	// Watch-only mode never opens signing dialogs, regardless of how they're
	// triggered (initialAction prop, action-row button, hotkey, dApp request).
	const [showSwapDialog, setShowSwapDialogRaw] = useState(initialAction === "swap" && !watchOnly)
	const setShowSwapDialog = (open: boolean) => { if (open && watchOnly) return; setShowSwapDialogRaw(open) }
	// Magi (VSC) swaps: HIVE/HBD from the Hive page, BTC in from the Bitcoin swap dialog.
	const [magiFrom, setMagiFromRaw] = useState<null | "HIVE" | "BTC">(null)
	const setMagiFrom = (from: null | "HIVE" | "BTC") => { if (from && (!MAGI_SWAPS || watchOnly)) return; setMagiFromRaw(from) }
	// BTC send prefilled with a Magi deposit address.
	const [sendPrefill, setSendPrefill] = useState("")
	// SendForm takes the initial value on mount. Future sends must start empty.
	useEffect(() => { if (sendPrefill) setSendPrefill("") }, [sendPrefill])
	const [showSweep, setShowSweepRaw] = useState(false)
	const setShowSweep = (open: boolean) => { if (open && watchOnly) return; setShowSweepRaw(open) }
	const [showNameReg, setShowNameRegRaw] = useState(false)
	const setShowNameReg = (open: boolean) => { if (open && watchOnly) return; setShowNameRegRaw(open) }

	// NOTE: no scoped push subscription here. App.tsx's always-mounted
	// 'tx-push-received' listener already force-resyncs whatever chain a push
	// matches (this page's chain, a swap output, custom chains) and the backend's
	// 'balance-updated' push flows back into this page via the `balance` prop —
	// a second subscription here just doubled the forced Pioneer fetch.

	// Activity preview: this chain's newest rows from the live, uncapped list, so
	// sends (in-app or REST), receives, swaps and confirmations show up here as
	// they happen, and a quiet chain isn't pushed out by busier chains' rows.
	const { activities: allActivities } = useRecentActivity(watchOnly, watchOnlyDeviceId)
	const previewActivities = useMemo(() => recentFirst(allActivities.filter(a =>
		a.chainId ? a.chainId === chain.id : (a.chain === chain.symbol || a.chain === chain.id)
	)).slice(0, 5), [allActivities, chain.id, chain.symbol])
	const [previewPrices, setPreviewPrices] = useState<Record<string, number>>({})
	const [activityDetail, setActivityDetail] = useState<TxDetail | null>(null)
	const [showReports, setShowReports] = useState(false)
	const [activityScanning, setActivityScanning] = useState(false)

	useEffect(() => {
		rpcRequest<{ balances: ChainBalance[] } | null>('getCachedBalances')
			.then(r => { if (r?.balances) setPreviewPrices(nativePriceByChain(r.balances)) })
			.catch(() => {})
		// Reflect any in-flight startup/background history scan so the empty state
		// reads "Syncing…" instead of a false "no activity" while it runs.
		rpcRequest<{ running: boolean } | null>('getActivityScanState')
			.then(r => setActivityScanning(!!r?.running))
			.catch(() => {})
	}, [])

	// The engine's background history scan on device-ready ends with this; the
	// freshly indexed rows themselves arrive via 'activity-changed'.
	useEffect(() => {
		return onRpcMessage('activity-scan-complete', () => setActivityScanning(false))
	}, [])
	const isEvmChain = chain.chainFamily === 'evm'

	// Toggle token visibility via RPC
	const handleSetVisibility = useCallback(async (caip: string, status: TokenVisibilityStatus) => {
		console.log(`[hideToken] ▶ caip="${caip}" status="${status}"`)
		try {
			await rpcRequest('setTokenVisibility', { caip, status }, 5000)
			console.log(`[hideToken] ✓ stored`)
			setVisibilityMap(prev => ({ ...prev, [caip.toLowerCase()]: status }))
			// Collapse the "show filtered" section when hiding so the token disappears
			// immediately. Without this, the token moves to spam bucket but stays visible
			// because the section is expanded, making the hide appear broken.
			if (status === 'hidden') setShowHidden(false)
		} catch (e: any) {
			console.error(`[hideToken] ✗ RPC failed: ${e.message}`, e)
		}
	}, [])

	const handleRemoveVisibility = useCallback(async (caip: string) => {
		try {
			await rpcRequest('removeTokenVisibility', { caip }, 5000)
			setVisibilityMap(prev => {
				const next = { ...prev }
				delete next[caip.toLowerCase()]
				return next
			})
		} catch (e: any) {
			console.warn('[AssetPage] removeTokenVisibility failed:', e.message)
		}
	}, [])

	// The user's own name for a token (e.g. one shown as its mint). Saved names
	// come back from the backend on the next load; this shows a new one at once.
	const [tokenNames, setTokenNames] = useState<Record<string, string>>({})
	const [renaming, setRenaming] = useState<{ caip: string; value: string } | null>(null)
	const saveTokenName = useCallback(async () => {
		if (!renaming) return
		const symbol = renaming.value.trim().slice(0, 16)
		setRenaming(null)
		try {
			await rpcRequest('setTokenName', { caip: renaming.caip, symbol }, 5000)
			setTokenNames(prev => ({ ...prev, [renaming.caip.toLowerCase()]: symbol }))
		} catch (e: any) {
			console.warn('[AssetPage] setTokenName failed:', e.message)
		}
	}, [renaming])

	const isZcash = chain.id === 'zcash'
	const zcashShieldedDef = CHAINS.find(c => c.id === 'zcash-shielded')
	const zcashShieldedSupported = isZcash && zcashShieldedDef && isChainSupported(zcashShieldedDef, firmwareVersion)
	// A shielded token deep link selects the shielded pool within this same page.
	// It must never fall through to a transparent QR or send form, even when the
	// privacy flag is disabled or the wallet is watch-only.
	const isShieldedToken = isZcash && !!selectedToken && selectedToken.type === 'shielded'
	const shieldedSelected = isZcash && (zcashPool === 'shielded' || isShieldedToken)
	useEffect(() => {
		if (isShieldedToken) setZcashPool('shielded')
	}, [isShieldedToken])

	// Pre-build a SwapAsset from the selected token so SwapDialog can use it
	// directly without needing to find it in Pioneer's limited GetAvailableAssets list.
	const initialFromAsset = useMemo<SwapAsset | undefined>(() => {
		if (!selectedToken || parseFloat(selectedToken.balance) <= 0) return undefined
		const chainShort = VAULT_CHAIN_TO_THOR[chain.id] ?? chain.coin.toUpperCase()
		const contract = selectedToken.contractAddress
		const thorAsset = contract
			? `${chainShort}.${selectedToken.symbol}-${contract.toUpperCase()}`
			: `${chainShort}.${selectedToken.symbol}`
		return {
			asset: thorAsset,
			chainId: chain.id,
			symbol: selectedToken.symbol,
			name: selectedToken.name,
			chainFamily: chain.chainFamily,
			decimals: selectedToken.decimals ?? 18,
			caip: selectedToken.caip,
			icon: selectedToken.icon,
			contractAddress: selectedToken.contractAddress,
		}
	}, [selectedToken, chain])

	// Action pills. Neutralized palette — each pill uses the same muted
	// `--text-2` color regardless of action; active state lifts to white
	// + a subtle hairline. Reads more standard / sober alongside the rest
	// of the glassy chrome.
	const PILLS: { id: AssetView | 'swap'; label: string; icon: JSX.Element }[] = [
		...(!selectedToken || isShieldedToken ? [{ id: "receive" as const, label: t("receive"), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><polyline points="5 12 12 19 19 12" /></svg>
		) }] : []),
		...(!watchOnly ? [{ id: "send" as const, label: t("send"), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
		) }] : []),
		// Watch-only Bitcoin: Send becomes Create PSBT (unsigned; a KeepKey signs it later).
		...(watchOnly && isBtc && !selectedToken ? [{ id: "psbt" as const, label: t("createPsbt", { defaultValue: "Create PSBT" }), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
		) }] : []),
		// Zcash: Shield/Unshield is a main action, next to Receive and Send.
		...(isZcash && !watchOnly && zcashPrivacyEnabled && zcashShieldedSupported && (!selectedToken || isShieldedToken) ? [{ id: "privacy" as const, label: t("zcashShield", { defaultValue: "Shield" }), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
		) }] : []),
		...(!watchOnly && (isHive ? MAGI_SWAPS : swappableChainIds.has(chain.id)) && !shieldedSelected ? [{ id: "swap" as const, label: t("swap"), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="17 1 21 5 17 9" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><polyline points="7 23 3 19 7 15" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></svg>
		) }] : []),
		// Multisig: Safe on supported EVM chains; Bitcoin co-signing when enabled.
		...(!watchOnly && !selectedToken && (evmMultisig || (isBtc && multisigEnabled)) ? [{ id: "multisig" as const, label: t("multisig", { defaultValue: "Multisig" }), icon: (
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>
		) }] : []),
	]

	// Shared token row renderer
	const renderTokenRow = (tok: TokenBalance, opts?: { showSpamBadge?: boolean; showActions?: boolean }) => {
		const spamResult = spamResults.get(tok.caip)
		const override = visibilityMap[tok.caip?.toLowerCase()]
		const isUserHidden = override === 'hidden'
		const isUserSafe = override === 'visible'

		return (
			<Box
				key={tok.caip}
				className="v3-glass-row"
				w="100%"
				py="2.5"
				px="3"
				borderRadius="12px"
				opacity={isUserHidden ? 0.5 : 1}
				css={{ "& .kk-row-hide": { opacity: 0, transition: "opacity .15s" }, "&:hover .kk-row-hide, &:focus-within .kk-row-hide": { opacity: 1 } }}
			>
				<Flex align="center" justify="space-between">
					<HStack
						gap="3"
						flex="1"
						minW="0"
						cursor="pointer"
						onClick={() => { setSelectedToken(tok); setView('send') }}
					>
						<AssetIcon
							caip={tok.caip}
							iconUrl={tok.icon}
							chainCaip={chain.caip}
							alt={tok.symbol}
							size={36}
						/>
						<Box minW="0">
							<HStack gap="1">
								{renaming?.caip === tok.caip ? (
									<Input
										size="xs" w="110px" autoFocus maxLength={16}
										value={renaming.value}
										aria-label={t("renameToken")}
										onClick={(e) => e.stopPropagation()}
										onChange={(e) => setRenaming({ caip: tok.caip, value: e.target.value })}
										onKeyDown={(e) => { if (e.key === 'Enter') saveTokenName(); if (e.key === 'Escape') setRenaming(null) }}
										onBlur={saveTokenName}
									/>
								) : (
									<>
										<Text fontSize="sm" fontWeight="600" color="var(--text-0)" lineHeight="1.2">
											{displayTokenSymbol(tok, tokenNames[tok.caip?.toLowerCase()])}
										</Text>
										{/* Only a token the providers can't name (e.g. a mint shown as "2kma6V"),
										    or one the user already named, so the name can be changed or cleared. */}
										{canRenameToken(tok, tokenNames[tok.caip?.toLowerCase()]) && <IconButton
											aria-label={t("renameToken")} title={t("renameToken")}
											size="2xs" variant="ghost" color="kk.textMuted" minW="auto" h="auto" p="0.5"
											_hover={{ color: "var(--text-0)" }}
											onClick={(e) => { e.stopPropagation(); setRenaming({ caip: tok.caip, value: displayTokenSymbol(tok, tokenNames[tok.caip?.toLowerCase()]) }) }}
										>
											<FaPen size={8} />
										</IconButton>}
									</>
								)}
								{opts?.showSpamBadge && spamResult?.level === 'confirmed' && (
									<Text fontSize="9px" bg="red.900" color="red.300" px="1" py="0.5" borderRadius="sm" lineHeight="1">
										{t("scam")}
									</Text>
								)}
								{opts?.showSpamBadge && spamResult?.level === 'possible' && !isUserSafe && (
									<Text fontSize="9px" bg="orange.900" color="orange.300" px="1" py="0.5" borderRadius="sm" lineHeight="1">
										{t("spamSuspected")}
									</Text>
								)}
								{isUserSafe && (
									<Box as={FaCheck} fontSize="9px" color="green.400" />
								)}
							</HStack>
							<HStack gap="1.5" mt="1" fontSize="12px" lineHeight="1.3" color="var(--text-2)">
								{tok.name && tok.name.toLowerCase() !== tok.symbol?.toLowerCase() && <Text fontSize="inherit" maxW="200px" truncate>{tok.name}</Text>}
								{tok.contractAddress && (
									<Flex
										as="button"
										align="center"
										gap="1.5"
										onClick={(e: React.MouseEvent) => {
											e.stopPropagation()
											navigator.clipboard.writeText(tok.contractAddress!)
											setCopiedCaip(tok.caip)
											setTimeout(() => setCopiedCaip(c => c === tok.caip ? null : c), 1500)
										}}
										_hover={{ color: "var(--text-0)" }}
										title={`${uiText("Copy contract address")}: ${tok.contractAddress}`}
									>
										<Text fontSize="11px" fontFamily="mono">{tok.contractAddress.length > 14 ? `${tok.contractAddress.slice(0, 6)}…${tok.contractAddress.slice(-4)}` : tok.contractAddress}</Text>
										<Box as={copiedCaip === tok.caip ? FaCheck : FaCopy} fontSize="9px" color={copiedCaip === tok.caip ? "var(--teal)" : "inherit"} />
									</Flex>
								)}
							</HStack>
						</Box>
					</HStack>
					<Flex align="center" gap="1.5">
						<Box textAlign="right">
							<Text fontSize="sm" fontFamily="mono" fontWeight="500" color="var(--text-0)" lineHeight="1.2">
								{formatBalance(tok.balance)}
							</Text>
							{tok.balanceUsd >= DUST_USD && (
								<Text mt="1" fontSize="12px" color="var(--text-2)" lineHeight="1.3">
									{fmtCompact(tok.balanceUsd)}
								</Text>
							)}
							{illiquidValue(tok) !== null && (
								<Text fontSize="11px" color="kk.textMuted" lineHeight="1.2">
									≈ {fmtCompact(illiquidValue(tok)!)}<IlliquidMark />
								</Text>
							)}
							{hasNoPrice(tok) && (
								<Text fontSize="11px" color="kk.textMuted" lineHeight="1.2">
									<NoPrice />
								</Text>
							)}
							{tok.local && (
								<Text fontSize="9px" fontFamily="mono" color="kk.textMuted" lineHeight="1.2"
									title={uiText("A custom token you added. Its balance is kept on this computer, whatever the server returns.")}>
									{uiText("Local")}{tok.localUpdatedAt ? ` · ${uiText("last updated {{time}}", { time: new Date(tok.localUpdatedAt).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" }) })}` : ''}
								</Text>
							)}
						</Box>
						{spamResult?.isSpam && !isUserSafe && (
							<IconButton
								aria-label={t("markAsSafe")}
								size="xs"
								variant="ghost"
								color="green.500"
								_hover={{ bg: "rgba(72,187,120,0.15)" }}
								onClick={(e) => { e.stopPropagation(); handleSetVisibility(tok.caip, 'visible') }}
								title={t("markAsSafe")}
							>
								<FaShieldAlt />
							</IconButton>
						)}
						{/* Hide always available: clean tokens + spam tokens in expanded section */}
						{(!spamResult?.isSpam || opts?.showActions) && !isUserHidden && !isUserSafe && (
							<IconButton
								className="kk-row-hide"
								aria-label={t("hideToken")}
								size="xs"
								variant="ghost"
								color="kk.textMuted"
								_hover={{ color: "red.400", bg: "rgba(245,101,101,0.1)" }}
								onClick={(e) => { e.stopPropagation(); handleSetVisibility(tok.caip, 'hidden') }}
								title={t("hideToken")}
							>
								<FaEyeSlash />
							</IconButton>
						)}
						{isUserSafe && (
							<IconButton
								aria-label={t("revertToAutoDetect")}
								size="xs"
								variant="ghost"
								color="kk.textMuted"
								_hover={{ color: "orange.400", bg: "rgba(237,137,54,0.1)" }}
								onClick={(e) => { e.stopPropagation(); handleRemoveVisibility(tok.caip) }}
								title={t("revertToAutoDetect")}
							>
								<FaEyeSlash />
							</IconButton>
						)}
						{isUserHidden && (
							<IconButton
								aria-label={t("unhide")}
								size="xs"
								variant="ghost"
								color="kk.textMuted"
								_hover={{ color: "green.400", bg: "rgba(72,187,120,0.1)" }}
								onClick={(e) => { e.stopPropagation(); handleSetVisibility(tok.caip, 'visible') }}
								title={t("unhide")}
							>
								<FaEye />
							</IconButton>
						)}
					</Flex>
				</Flex>
			</Box>
		)
	}

	const chooseVaultAccount = (vault?: VaultIdentity) => {
		if (vault) {
			if (vault.networkId !== chain.networkId || !vault.receiveEnabled ||
				!vaultAssetCaip.startsWith(`${chain.networkId}/`) ||
				!vault.supportedAssets.some(asset => asset.caip.toLowerCase() === vaultAssetCaip.toLowerCase())) return
			setVaultSelection({ vault, assetCaip: vaultAssetCaip })
			if (view !== 'send' && view !== 'receive') setView('receive')
		} else {
			if (vaultSelection) {
				if (vaultSelection.assetCaip === chain.caip) setSelectedToken(null)
				else {
					const metadata = vaultSelection.vault.supportedAssets.find(a=>a.caip.toLowerCase()===vaultSelection.assetCaip.toLowerCase())
					const ownToken = activeBalance?.tokens?.find(a=>a.caip.toLowerCase()===vaultSelection.assetCaip.toLowerCase())
					if (metadata) setSelectedToken(ownToken || { symbol: metadata.symbol, name: metadata.symbol, caip: metadata.caip, contractAddress: metadata.contract, decimals: metadata.decimals, balance: '0', balanceUsd: 0, priceUsd: 0, type: 'token' })
				}
			}
			setVaultSelection(undefined)
		}
	}
	const bitcoinAccountControls = !watchOnly && isBtc && (
							btcAccounts.accounts.length > 0 ? (
								<>
									{btcAccounts.restoreIncomplete && (
										<Flex role="status" align="center" gap="2" mb="2">
											<Text color="var(--gold)" fontSize="12px">{uiText("Some Bitcoin accounts haven’t loaded. Refresh Bitcoin to see your full balance.")}</Text>
											<Button size="xs" variant="outline" disabled={btcLoading} onClick={() => void refreshBtcAccounts()}>{uiText("Retry")}</Button>
										</Flex>
									)}
									<BtcXpubSelector
										btcAccounts={btcAccounts}
										onSelectXpub={selectXpub}
										onAddAccount={addAccount}
										addingAccount={btcLoading}
									/>
								</>
							) : btcLoading ? (
								<Flex align="center" gap="2" minH="38px" color="var(--text-2)">
									<Spinner size="xs" color="var(--gold)" />
									<Text fontSize="12px">{uiText("Loading Bitcoin account types…")}</Text>
								</Flex>
							) : (
								<Flex
									align={{ base: "stretch", sm: "center" }}
									direction={{ base: "column", sm: "row" }}
									gap="2"
									p="2.5"
									border="1px solid rgba(245,101,101,0.35)"
									borderRadius="10px"
									bg="rgba(245,101,101,0.06)"
								>
									<Box flex="1" minW="0">
										<Text fontSize="12px" fontWeight="600" color="red.300">{uiText("Bitcoin account types unavailable")}</Text>
										<Text fontSize="10px" color="var(--text-2)" title={btcAccountsError || undefined} truncate>
											{btcAccountsError || uiText("KeepKey Desktop did not receive the required Bitcoin xpubs.")}
										</Text>
									</Box>
									<Button size="xs" variant="outline" color="red.200" borderColor="rgba(245,101,101,0.45)" onClick={() => void refreshBtcAccounts()}>{uiText("Retry")}</Button>
								</Flex>
							)
						)
	const vaultAccountSelector = hasVaultAccounts ? <VaultAccountSelector
		vaults={vaultChoices} networkId={chain.networkId} assetCaip={vaultAssetCaip}
		selected={vaultSelection?.vault} onSelect={chooseVaultAccount} disabled={vaultBusy}
		personalAccounts={!watchOnly && isEvm ? evmAddresses.addresses : undefined}
		selectedIndex={evmAddresses.selectedIndex} onSelectIndex={evmSelectIndex}
		onAddIndex={!watchOnly && isEvm ? () => void evmAddIndex() : undefined} adding={evmLoading}
		walletLabel={watchOnly ? uiText("Saved wallet") : isBtc ? `${uiText("Account #")}${btcAccounts.selectedXpub?.accountIndex ?? 0} · ${btcScriptTypeConfig(selectedBtcScriptType || 'p2wpkh')?.label || ''}` : undefined}
		walletAddress={isEvm && !watchOnly ? selectedEvmAddress?.address : address || undefined}
		walletControls={bitcoinAccountControls}
	/> : null
	// Refresh sits beside the balance status it updates. It needs a connected
	// device (bun getBalance derives on-device), so watch-only pages have none.
	const refreshButton = !watchOnly && (!shieldedSelected || (zcashPrivacyEnabled && !!zcashShieldedSupported)) && <chakra.button
		onClick={(shieldedSelected ? zcashScanning : refreshing) ? undefined : shieldedSelected ? () => setZcashScanRequest(n => n + 1) : () => void handleRefresh()}
		disabled={shieldedSelected ? zcashScanning : refreshing}
		className="electrobun-webkit-app-region-no-drag"
		w="26px"
		h="26px"
		borderRadius="8px"
		bg="transparent"
		color={(shieldedSelected ? zcashScanning : refreshing) ? "var(--text-3)" : "var(--text-2)"}
		display="grid"
		placeItems="center"
		cursor={(shieldedSelected ? zcashScanning : refreshing) ? "default" : "pointer"}
		_hover={(shieldedSelected ? zcashScanning : refreshing) ? {} : { bg: "var(--ink-2)", color: "var(--text-0)" }}
		transition="all 0.18s"
		flexShrink={0}
		title={String(t("refresh"))}
		aria-label={String(t("refresh"))}
	>
		{(shieldedSelected ? zcashScanning : refreshing) ? (
			<Spinner size="xs" color="var(--gold)" />
		) : (
			<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
				<path d="M21 2v6h-6" /><path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
				<path d="M3 22v-6h6" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
			</svg>
		)}
	</chakra.button>

	// The title is the asset switch: the coin and its tokens, each with its own balance.
	const assetChoices: ChainMenuItem[] = isZcash || isMonero || !cleanTokens.length ? [] : [
		{ key: 'native', label: chain.coin, icon: <AssetIcon caip={chain.caip} alt={chain.symbol} size={22} />, checked: !selectedToken,
			hint: headerBalanceKnown ? `${formatBalance(headerBalance)} ${chain.symbol}` : '—',
			onSelect: () => { setSelectedToken(null) } },
		...cleanTokens.map((tok): ChainMenuItem => ({ key: tok.caip, label: tok.symbol, icon: <AssetIcon caip={tok.caip} iconUrl={tok.icon} alt={tok.symbol} size={22} />,
			checked: selectedToken?.caip === tok.caip, hint: formatBalance(tok.balance),
			onSelect: () => { setSelectedToken(tok); setView('send') } })),
	]
	const assetTitle = (title: ReactNode) => assetChoices.length ? (
		<chakra.button className="electrobun-webkit-app-region-no-drag" aria-haspopup="menu" aria-expanded={!!assetMenu} title={uiText("Choose an asset")}
			onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setAssetMenu(m => m ? null : { x: r.left - 8, y: r.bottom + 8, el: e.currentTarget }) }}
			display="flex" alignItems="center" gap="2" minW="0" ml="-2" px="2" py="0.5" borderRadius="10px" cursor="pointer" _hover={{ bg: "rgba(var(--tint),0.06)" }}>
			{title}
			<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}><path d="m6 9 6 6 6-6" /></svg>
		</chakra.button>
	) : title

	if (vaultSelection) return <VaultAssetAccount key={`${vaultSelection.vault.id}:${vaultSelection.assetCaip}`} vault={vaultSelection.vault} assetCaip={vaultSelection.assetCaip} networkId={chain.networkId} action={view==='send'?'send':'receive'} watchOnly={watchOnly} selector={vaultAccountSelector} onAction={setView} onAsset={assetCaip=>setVaultSelection(old=>old?{...old,assetCaip}:old)} onBack={hideBack?()=>chooseVaultAccount():onBack} onBusy={setVaultBusy}/>
	return (
		// pb: the last row scrolls clear of the floating Sweep button and Activity pill.
		<Flex flex="1" direction="column" align="center" px={{ base: "3", md: "6" }} pt={{ base: "5", md: "8" }} pb="16" className="v3-page-enter">
			{/* In body: the glass header would trap a fixed menu. */}
			{assetMenu && createPortal(<ChainContextMenu x={assetMenu.x} y={assetMenu.y} label={uiText("Choose an asset")} items={assetChoices} onClose={() => setAssetMenu(null)} returnFocusTo={assetMenu.el} />, document.body)}
			<Box w="100%" maxW={{ base: "100%", sm: "640px", md: "880px" }}>
				{/* Header — back button + chain identity hero + sync status + refresh.
				    Wrapped in its own glass card to read as a unified pill, matching
				    the rest of the panels below. */}
				<Flex
					align="center"
					justify="space-between"
					flexWrap={isZcash ? { base: "wrap", md: "nowrap" } : undefined}
					gap={{ base: "3", md: "4" }}
					mb="6"
					className="v3-glass-card"
					px={{ base: "3", md: "4" }}
					py={{ base: "3", md: "3.5" }}
				>
					<Flex align="center" gap={{ base: "3", md: "4" }} flex="1" minW="0">
						{(!hideBack || selectedToken) && (
						<Box
							as="button"
							onClick={selectedToken ? () => { setSelectedToken(null); setView('receive') } : onBack}
							w="36px"
							h="36px"
							borderRadius="12px"
							color="var(--text-1)"
							display="grid"
							placeItems="center"
							cursor="pointer"
							_hover={{ color: "var(--text-0)", borderColor: "rgba(var(--tint),0.16)", bg: "rgba(var(--tint),0.06)" }}
							transition="all 0.18s"
							flexShrink={0}
							className="electrobun-webkit-app-region-no-drag v3-glass-pill"
							aria-label={uiText("Back")}
						>
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
								<path d="M19 12H5M12 19l-7-7 7-7"/>
							</svg>
						</Box>
						)}

						{selectedToken && !isShieldedToken ? (
							<>
								<AssetIcon
									caip={selectedToken.caip}
									iconUrl={selectedToken.icon}
									chainCaip={chain.caip}
									alt={selectedToken.symbol}
									size={52}
								/>
								<Box flex="1" minW="0">
									<Flex align="center" gap="2" flexWrap="wrap">
										{assetTitle(<Text fontWeight="500" fontSize={{ base: "22px", md: "28px" }} letterSpacing="-0.01em" color="var(--text-0)" lineHeight="1.05" truncate>
											{selectedToken.name || selectedToken.symbol}
										</Text>)}
										{balanceReadPending ? <Spinner size="xs" color="var(--gold)" aria-label={uiText("Refreshing balance")} /> : refreshButton}
									</Flex>
									<Flex align="center" gap="2" mt="0.5" flexWrap="wrap">
										<Flex align="center" gap="1">
											<Image src={getAssetIcon(chain.caip)} w="11px" h="11px" borderRadius="full" />
											<Text fontSize="10px" color="var(--text-3)">{uiText("on")}{" "}{chain.coin}</Text>
										</Flex>
										{selectedToken.contractAddress && (
											<Flex
												as="button"
												align="center"
												gap="1"
												cursor="pointer"
												color="var(--text-3)"
												_hover={{ color: "var(--text-1)" }}
												title={selectedToken.contractAddress}
												onClick={() => {
													navigator.clipboard.writeText(selectedToken.contractAddress!)
													setCopiedCaip(selectedToken.caip)
													setTimeout(() => setCopiedCaip(c => c === selectedToken.caip ? null : c), 1500)
												}}
											>
												<Text fontSize="9px" fontFamily="mono">
													{selectedToken.contractAddress.slice(0, 6)}…{selectedToken.contractAddress.slice(-4)}
												</Text>
												<Box as={copiedCaip === selectedToken.caip ? FaCheck : FaCopy} fontSize="7px" color={copiedCaip === selectedToken.caip ? "green.400" : "inherit"} />
											</Flex>
										)}
										{selectedToken.contractAddress && chain.explorerAddressUrl && (
											<Box
												as="button"
												color="var(--text-3)"
												_hover={{ color: "var(--teal)" }}
												cursor="pointer"
												title={uiText("View contract on explorer")}
												onClick={() => rpcRequest("openUrl", { url: chain.explorerAddressUrl!.replace('{{address}}', selectedToken.contractAddress!) }).catch(() => {})}
											>
												<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
													<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>
												</svg>
											</Box>
										)}
									</Flex>
								</Box>
							</>
						) : (
							<>
								<Image
									src={getAssetIcon(chain.caip)}
									alt={chain.symbol}
									w={{ base: "44px", md: "52px" }}
									h={{ base: "44px", md: "52px" }}
									borderRadius="full"
									flexShrink={0}
									bg="transparent"
								/>
								<Box flex="1" minW="0">
									<Flex align="center" gap="2.5" flexWrap="wrap">
										{assetTitle(<Text
											fontWeight="500"
											fontSize={{ base: "26px", md: "34px" }}
											letterSpacing="-0.01em"
											color="var(--text-0)"
											lineHeight="1.05"
											truncate
										>
											{chain.coin}
										</Text>)}
										{/* Sync status — design study: replaces the redundant chain symbol
										    that used to sit here. Single source of sync truth (the duplicate
										    badge on the right column was removed below). */}
										{isMonero ? (
											<MoneroStatusChip view={moneroView} />
									) : balanceReadPending ? (
										<Flex align="center" gap="1.5" minH="20px" color="var(--text-2)" role="status" data-asset-balance-loading>
											<Spinner size="xs" color="var(--gold)" aria-label={uiText("Refreshing balance")} />
											<Text fontSize="10px" fontFamily="mono">{uiText("Refreshing balance")}</Text>
										</Flex>
										) : fallback || displayed?.syncState === "stale" ? (
											// Cache (watch-only, or older than this chain's last tx): never "Synced".
											// Say it is cached and how old it is (audit v4 H3).
											<Flex align="center" gap="1" color="var(--gold)" className="v3-glass-chip" px="2" py="0.5"
												title={displayed?.updatedAt ? `${t("cached", { defaultValue: "Cached" })} · ${new Date(displayed.updatedAt).toLocaleString(getDateLocale())}` : undefined}>
												<Box w="6px" h="6px" borderRadius="full" bg="var(--gold-fill)" />
												<Text fontSize="10px" fontFamily="mono" fontWeight="500" letterSpacing="0.02em">
													{t("cached", { defaultValue: "Cached" })}{displayed?.updatedAt ? ` · ${new Date(displayed.updatedAt).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" })}` : ""}
												</Text>
											</Flex>
										) : chain.id === 'zcash' ? (
											<Text fontSize="10px" fontFamily="mono" color="var(--text-2)" title={t('zcashSeparateSync')}>
												{shieldedSelected ? t('zcashShieldedPrivate') : lastSyncedAt ? t('zcashTransparentUpdated') : zcashPrivacyEnabled && zcashShieldedSupported ? null : t('zcashTransparentOnly')}
											</Text>
									) : headerBalanceKnown ? (
											<Flex align="center" gap="1" color="var(--teal)" className="v3-glass-chip" px="2" py="0.5"
												title={lastSyncedAt ? uiText("Last updated {{time}}", { time: lastSyncedAt.toLocaleString(getDateLocale()) }) : undefined}>
												<Box as={FaCheck} fontSize="9px" />
												<Text fontSize="10px" fontFamily="mono" fontWeight="500" letterSpacing="0.02em">
													{t("synced")}{lastSyncedAt ? ` · ${lastSyncedAt.toLocaleTimeString(getDateLocale(), { timeStyle: 'short' })}` : ''}
												</Text>
											</Flex>
										) : (
										<Flex align="center" gap="1" color="var(--text-3)" className="v3-glass-chip" px="2" py="0.5">
											<Text fontSize="10px" fontFamily="mono" fontWeight="500" letterSpacing="0.02em">{uiText("Balance unverified")}</Text>
											</Flex>
										)}
										{(isMonero || !balanceReadPending) && refreshButton}
									</Flex>
									<Flex align="center" gap="2" mt="0.5" flexWrap="wrap">
										{!isMonero && <Text fontSize="11px" fontFamily="mono" color="var(--text-3)" letterSpacing="0.02em" truncate>
											{chain.caip}
										</Text>}
										{address && chain.explorerAddressUrl && !shieldedSelected && (
											<Box
												as="button"
												color="var(--text-3)"
												_hover={{ color: "var(--teal)" }}
												cursor="pointer"
												title={uiText("View address on explorer")}
												onClick={() => rpcRequest("openUrl", { url: chain.explorerAddressUrl!.replace('{{address}}', address) }).catch(() => {})}
											>
												<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
													<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>
												</svg>
											</Box>
										)}
									</Flex>
								</Box>
							</>
						)}
					</Flex>

					{isZcash ? ((!selectedToken || isShieldedToken) ? <Box flexShrink={0} maxW="100%" w={{ base: "full", md: "auto" }} order={{ base: 1, md: 0 }}><ZcashBalanceSummary
					key={ownerScope} transparent={displayed?.balance} enabled={zcashPrivacyEnabled} supported={!!zcashShieldedSupported}
					watchOnly={watchOnly} refreshNonce={refreshNonce}
					pool={shieldedSelected ? 'shielded' : 'transparent'}
					hideScanHint={shieldedSelected && !watchOnly && zcashPrivacyEnabled && !!zcashShieldedSupported}
					onSelectPool={pool => { setZcashPool(pool); setSelectedToken(null); if (view === 'privacy') setView('receive') }}
				/></Box> : null) : selectedToken ? (
						<Flex direction="column" align="flex-end" gap="1" flexShrink={0} display={{ base: "none", sm: "flex" }}>
							<Text fontFamily="mono" fontSize={{ base: "26px", md: "34px" }} fontWeight="600" color="var(--text-0)" letterSpacing="-0.02em" lineHeight="1.05">
								{formatBalance(selectedToken.balance)}
								<Box as="span" color="var(--text-2)" ml="2" fontSize={{ base: "15px", md: "18px" }} fontWeight="500" letterSpacing="0.02em">{selectedToken.symbol}</Box>
							</Text>
							{selectedToken.balanceUsd >= DUST_USD && (
								<Text fontSize="14px" fontFamily="mono" color="var(--text-2)">≈ {fmtCompact(selectedToken.balanceUsd)}</Text>
							)}
							{selectedToken.priceUsd > 0 && (
								<Text fontSize="10px" fontFamily="mono" color="var(--text-3)">
									${selectedToken.priceUsd.toLocaleString(getNumberLocale(), { maximumFractionDigits: 6 })} / {selectedToken.symbol}
								</Text>
							)}
						</Flex>
					) : isMonero ? (
						<Box flexShrink={0} display={{ base: "none", sm: "block" }}>
							<MoneroHeaderBalance view={moneroView} privateMode={privateModeEnabled} />
						</Box>
					) : (
						<Flex
							direction="column"
							align="flex-end"
							gap="0.5"
							flexShrink={0}
							minW="160px"
							display={{ base: "none", sm: "flex" }}
							css={{ fontVariantNumeric: "tabular-nums" }}
						>
							{/* Sync status moved inline next to the chain name (above) per the
							    design study — single source of truth, no duplicate badge here. */}
							{/* Balance display (only when available) */}
							{(
								<>
									{/* The page's main number: the native amount and symbol, large;
									    under it its own value. Tokens have their own balance under the
									    title's switch, so the chain total shows only when it is all we know. */}
									<Flex align="baseline" gap="2" data-asset-header-balance>
										<Text
											fontFamily="mono"
											fontSize={{ base: "26px", md: "34px" }}
											fontWeight="600"
											color="var(--text-0)"
											letterSpacing="-0.02em"
											lineHeight="1.05"
											title={headerBalanceTitle}
											cursor="help"
										>
											{headerBalanceKnown ? formatBalance(headerBalance) : '—'}
										</Text>
										<Text
											fontFamily="mono"
											fontSize={{ base: "15px", md: "18px" }}
											fontWeight="500"
											color="var(--text-2)"
											letterSpacing="0.02em"
										>
											{chain.symbol}
										</Text>
									</Flex>
									{headerBalanceKnown && (headerFiat.nativeUsd !== null || headerFiat.totalUsd !== null) && (
										<Flex align="baseline" gap="2" mt="1" fontFamily="mono" data-asset-header-fiat>
											{headerFiat.nativeUsd !== null && (
												<AnimatedUsd value={headerFiat.nativeUsd} prefix="≈ " fontSize="14px" fontFamily="mono" color="var(--text-2)" fontWeight="400" />
											)}
											{headerFiat.nativeUsd === null && headerFiat.totalUsd !== null && (
												<Box data-asset-header-total>
													<AnimatedUsd value={headerFiat.totalUsd} prefix={`${uiText("Total")} `} fontSize="12px" fontFamily="mono" color="var(--text-3)" fontWeight="400" />
												</Box>
											)}
										</Flex>
									)}

									{/* Multi-address total — only when funds are spread across
									    >1 address on this chain. */}
									{showEvmMultiTotal && (
										<Text fontSize="10px" fontFamily="mono" color="var(--text-3)" mt="0.5" letterSpacing="0.02em">
											∞ {evmTotalChainBalance.toFixed(4)} {chain.symbol}{" "}{uiText("total ·")}{" "}{evmAddressesWithChainBalance.length}{" "}{uiText("addrs")}</Text>
									)}
								</>
							)}
						</Flex>
					)}

				</Flex>

				{/* Mobile-only balance row */}
				{isZcash ? null : selectedToken ? (
					<Flex display={{ base: "flex", sm: "none" }} align="baseline" justify="space-between" mb="4" gap="3">
						<Text fontFamily="mono" fontSize="18px" fontWeight="500" color="var(--text-0)" letterSpacing="0.01em">
							{formatBalance(selectedToken.balance)}
							<Box as="span" color="var(--text-3)" ml="1.5" fontSize="13px">{selectedToken.symbol}</Box>
						</Text>
						{selectedToken.balanceUsd > 0 && (
							<Text fontSize="13px" fontFamily="mono" color="var(--text-2)">≈ {fmtCompact(selectedToken.balanceUsd)}</Text>
						)}
					</Flex>
				) : isMonero ? (
					<Box display={{ base: "block", sm: "none" }} mb="4"><MoneroHeaderBalance view={moneroView} privateMode={privateModeEnabled} /></Box>
				) : (
					<>
						<Flex display={{ base: "flex", sm: "none" }} align="baseline" justify="space-between" mb="1" gap="3">
							<Text fontFamily="mono" fontSize="24px" fontWeight="600" color="var(--text-0)" letterSpacing="-0.01em" title={headerBalanceTitle}>
								{headerBalanceKnown ? formatBalance(headerBalance) : '—'}
								<Box as="span" color="var(--text-2)" ml="1.5" fontSize="15px" fontWeight="500">{chain.symbol}</Box>
							</Text>
							{headerBalanceKnown && (headerFiat.nativeUsd !== null || headerFiat.totalUsd !== null) && (
								<Flex direction="column" align="flex-end" fontFamily="mono">
									{headerFiat.nativeUsd !== null && <AnimatedUsd value={headerFiat.nativeUsd} prefix="≈ " fontSize="13px" fontFamily="mono" color="var(--text-2)" fontWeight="400" />}
									{headerFiat.totalUsd !== null && <AnimatedUsd value={headerFiat.totalUsd} prefix={`${uiText("Total")} `} fontSize="11px" fontFamily="mono" color="var(--text-3)" fontWeight="400" />}
								</Flex>
							)}
						</Flex>
						{showEvmMultiTotal && (
							<Flex display={{ base: "flex", sm: "none" }} align="center" gap="1" mb="3">
								<Text fontSize="9px" color="kk.gold" lineHeight="1">⬡⬡</Text>
								<Text fontSize="9px" fontFamily="mono" color="kk.textMuted">
									{evmTotalChainBalance.toFixed(4)} {chain.symbol}{" "}{uiText("total ·")}{" "}{evmAddressesWithChainBalance.length}{" "}{uiText("addrs")}</Text>
							</Flex>
						)}
					</>
				)}

				{/* Action row — account dropdown + colorful pill toggle, on the
				    same line per the design study so the page is tighter vertically.
				    On narrow widths the account selector stacks above the pills. */}
				<Flex
					align="center"
					justify={{ base: "center", md: "space-between" }}
					gap="3"
					mb="5"
					flexWrap="wrap"
				>
					{/* Account selector slot — populated below when there's more than
					    one address; empty <Box flex /> keeps the pills centered when
					    there isn't. */}
					<Box minW={{ base: "0", md: "200px" }} flex={{ base: "0 0 100%", md: "1" }}>
						{vaultAccountSelector}
						{vaultChoiceError && <Text fontSize="11px" color="var(--rose)" role="alert">{uiText("Vault accounts unavailable:")}{" "}{vaultChoiceError}</Text>}
						{/* Account selectors call device/backend account RPCs and mix live
						    wallet account state with the cached receive address — hidden
						    in watch-only. */}
						{!hasVaultAccounts && bitcoinAccountControls}
						{watchOnly && isAltUtxo && activeBalance?.breakdown?.length ? (
							<Box aria-label={uiText("Saved account balances")}>
								{activeBalance.breakdown.map(row => (
									<Flex key={`${row.path}:${row.scriptType}`} gap="3" justify="space-between" fontSize="12px">
										<Text color="var(--text-2)">{row.scriptType} · {row.path}</Text>
										<Text fontFamily="mono">{formatBalance(row.balance)} {chain.symbol}</Text>
									</Flex>
								))}
							</Box>
						) : null}
						{shieldedSelected && <Text fontSize="12px" color="var(--text-2)">{uiText('Account #')}0</Text>}
						{accountSelector}
						{!watchOnly && !isHiddenWallet && isAltUtxo && !shieldedSelected && (
							<UtxoAccountSelector
								accounts={utxoAccounts}
								selected={utxoAccount}
								onSelect={selectUtxoAccount}
								onAddAccount={addUtxoAccount}
								adding={utxoAdding}
								symbol={chain.symbol}
								scripts={utxoScripts || undefined}
								selectedScript={utxoScriptType}
								onSelectScript={selectUtxoScript}
								breakdown={activeBalance?.breakdown}
							/>
						)}
						{!hasVaultAccounts && !watchOnly && isEvm && evmAddresses.addresses.length >= 1 && (
							<EvmAddressSelector
								evmAddresses={evmAddresses}
								onSelectIndex={evmSelectIndex}
								onAddIndex={() => evmAddIndex()}
								onRemoveIndex={evmRemoveIndex}
								adding={evmLoading}
								compact
							/>
						)}
					</Box>

					<Flex gap="2px" p="3px" className="v3-glass-pill" maxW="100%" wrap="wrap" justify="center"
						w={{ base: PILLS.length > 3 ? "full" : "auto", sm: "auto" }}>
						{PILLS.map((p) => {
							// Zcash pages share one view: Shield is active on the Shield page, Receive also covers the history page.
							const isActive = p.id === 'privacy' ? view === 'privacy' && zcashPrivacyAction === 'shield'
								: p.id === 'receive' && isZcash ? view === 'receive' || (view === 'privacy' && zcashPrivacyAction === 'history')
								: view === p.id
							return (
								<Box
									key={p.id}
									as="button"
									className="electrobun-webkit-app-region-no-drag"
									onClick={() => {
										if (p.id === 'swap') { if (isHive) setMagiFrom('HIVE'); else setShowSwapDialog(true); return }
										if (p.id === 'multisig' && isBtc) { window.dispatchEvent(new Event(MULTISIG_POLICY_EVENT)); return }
										if (p.id === 'privacy') { setZcashPool('shielded'); setSelectedToken(null); setZcashPrivacyAction('shield') }
										setView(p.id as AssetView); if (p.id === 'receive' && !isShieldedToken) setSelectedToken(null)
									}}
									display="flex"
									alignItems="center"
									flex={{ base: PILLS.length > 3 ? "1 1 0" : "0 1 auto", sm: "0 1 auto" }}
									flexDirection={{ base: PILLS.length > 3 ? "column" : "row", sm: "row" }}
									overflowWrap="anywhere"
									gap={{ base: "1", sm: "1.5" }}
									px={{ base: "1", sm: "4" }}
									py="2"
									borderRadius="999px"
									fontSize="13px"
									fontWeight="600"
									letterSpacing="-0.01em"
									color={isActive ? "var(--text-0)" : "var(--text-2)"}
									bg={isActive ? "rgba(var(--tint),0.06)" : "transparent"}
									border="1px solid"
									borderColor={isActive ? "rgba(var(--tint),0.14)" : "transparent"}
									_hover={{ bg: "rgba(var(--tint),0.04)", color: "var(--text-0)" }}
									transition="all 0.15s"
									cursor="pointer"
									minW={{ base: "0", sm: "100px" }}
									justifyContent="center"
								>
									{p.icon}
									{p.label}
								</Box>
							)
						})}
					</Flex>
				</Flex>

				{/* Account selector now lives inline with the action pills above
				    (per the design study). Original duplicate block removed. */}


				{/* Content */}
				{isMonero && <Box mb="3"><MoneroNodePanel compact /></Box>}
				<Box className="v3-glass-card" borderRadius="var(--r-lg)" p={{ base: "4", md: "6" }} minH="280px">
					{isMonero ? (
						// Monero's standard Receive/Send: connect (view-key consent), key-image sync and the
						// device review are Monero-specific steps inside them.
						view === "send"
							? <MoneroSendSection monero={monero} priceUsd={xmrPrice} client={rpcMoneroClient} privateMode={privateModeEnabled} />
							: <MoneroReceiveSection chain={chain} monero={monero} client={rpcMoneroClient} privateMode={privateModeEnabled} />
					) : shieldedSelected ? (
						!watchOnly && zcashPrivacyEnabled && zcashShieldedSupported ? (
						<Suspense fallback={<Spinner size="sm" color="kk.gold" />}>
							<ZcashPrivacyTab key={ownerScope} embedded
								priceUsd={activeBalance?.tokens?.find(t => t.type === 'shielded')?.priceUsd || nativePriceFromBalance(activeBalance)}
								scanRequest={zcashScanRequest} onScanningChange={setZcashScanning} initialPage={view === 'send' ? 'send' : view === 'privacy' ? zcashPrivacyAction : 'receive'}
								onPageChange={page => { setZcashPrivacyAction(page); setView(page === 'send' || page === 'receive' ? page : 'privacy') }} />
						</Suspense>
						) : <Text role="status" fontSize="sm" color="var(--text-2)">{watchOnly ? t('zcashConnectForPrivacy') : !zcashPrivacyEnabled ? t('zcashEnablePrivacy') : t('zcashPrivacyFirmware')}</Text>
					) : view === "multisig" && evmMultisig ? (
						<Suspense fallback={<Spinner size="sm" color="kk.gold" />}>
							<MultisigPanel chainId={Number(chain.chainId)} chainName={chain.coin} symbol={chain.symbol} />
						</Suspense>
					) : view === "psbt" ? (
						<CreatePsbtPanel deviceId={watchOnlyDeviceId} balance={headerBalanceKnown ? activeBalance : undefined} />
					) : view === "send" ? (
						isBtc && !btcSelected?.xpubData ? (
							<Flex align="center" justify="center" minH="200px">
								<Spinner size="sm" color="kk.gold" mr="2" />
								<Text color="kk.textMuted" fontSize="sm">{uiText("Loading BTC accounts...")}</Text>
							</Flex>
						) : (
						<SendForm
							key="send"
							initialRecipient={MAGI_SWAPS && isBtc ? sendPrefill : ""}
							chain={chain}
							address={isEvm ? selectedEvmAddress?.address ?? null : address}
							balanceLoading={balanceReadPending}
							balance={isBtc && btcSelected?.xpubData ? {
								...activeBalance!,
								balance: btcSelected.xpubData.balance,
								balanceUsd: btcSelected.xpubData.balanceUsd,
								nativeBalanceUsd: btcSelected.xpubData.balanceUsd,
							} : spendable}
							token={selectedToken}
							xpubOverride={isBtc ? btcSelected?.xpubData?.xpub : undefined}
							scriptTypeOverride={isBtc ? btcSelected?.scriptType : undefined}
							evmAddressIndex={isEvm ? selectedEvmAddress?.addressIndex : undefined}
						/>
						)
					) : isHive ? (
						<HiveAccountPanel activeKey={address} color={chain.color} loading={loading} deriveError={deriveError} onRetryDerive={deriveAddress} refreshNonce={refreshNonce} />
					) : (
						<>
						{woUnverified && (
							<Box w="100%" mb="4" p="3" borderRadius="10px" border="1px solid rgba(245,101,101,0.45)" bg="rgba(245,101,101,0.08)">
								<Text fontSize="13px" fontWeight="700" color="red.300">{t("watchOnlyNotVerifiedTitle", { defaultValue: "Addresses NOT verified on a KeepKey" })}</Text>
								<Text fontSize="12px" color="var(--text-2)" mt="1">
									{t("watchOnlyNotVerifiedBody", { defaultValue: "This wallet was imported from a key, not read from your KeepKey. If that key was swapped or mistyped, coins sent here are not yours. Connect the KeepKey that holds it to verify." })}
								</Text>
								{!woAck && (
									<Button size="xs" mt="2" variant="outline" color="red.200" borderColor="rgba(245,101,101,0.45)" onClick={() => setWoAck(true)}>
										{t("watchOnlyShowUnverified", { defaultValue: "I understand, show the address" })}
									</Button>
								)}
							</Box>
						)}
						{watchOnly && isBtc && woReceive?.warning && (
							<Text fontSize="11px" color="orange.300" lineHeight="1.45" mb="3">{woReceive.warning}</Text>
						)}
						{!(woUnverified && !woAck) && <ReceiveView
							chain={chain}
							address={address}
							assetCaip={selectedToken?.caip || chain.caip}
							loading={loading || btcAddressDiscoveryLoading}
							error={deriveError}
							currentPath={isBtc && btcSelected && !watchOnly ? btcSelected.fullPath : currentPath}
							onDerive={path => path && onCustomPath ? onCustomPath(path) : deriveAddress(path)}
							pathAddsAccount={!!onCustomPath}
							// BTC addresses come from the account/change/index controls, which the device check also uses (audit v6 U1).
							pathEditable={!isBtc}
							scriptType={watchOnly && isBtc ? woReceive?.scriptType : effectiveScriptType}
							xpub={isBtc ? (watchOnly ? woReceive?.xpub : btcSelected?.xpubData?.xpub) : utxoXpub ?? undefined}
							isBtc={isBtc}
							btcChangeIndex={btcChangeIndex}
							btcAddressIndex={btcAddressIndex}
							btcAddressWarning={btcAddressIndices?.discoveryAvailable === false ? btcAddressIndices.warning : undefined}
							onBtcChangeIndex={handleBtcChangeIndex}
							onBtcAddressIndex={handleBtcAddressIndex}
							btcAddressIndexLimit={btcAddressIndexLimit(btcAddressIndices, btcChangeIndex)}
							isTon={isTon}
							tonBounceable={tonBounceable}
							onTonBounceableChange={(v) => { setTonBounceable(v); deriveAddress(undefined, v) }}
							watchOnly={watchOnly}
							onShowOnDevice={watchOnly && isBtc && woDeviceMatch && woReceive && watchOnlyDeviceId
								? () => showWatchOnlyAddress(
									() => rpcRequest('btcWatchOnlyShowAddress', { deviceId: watchOnlyDeviceId, index: woReceive.path[4] }, 120000),
									// A device that shows another address makes the host one suspect: hide it and say why.
									// Cancel, timeout or a busy device reach ReceiveView, which says the address was not confirmed.
									(message) => { setAddress(null); setDeriveError(message) },
								)
								: undefined}
						/>}
						</>
					)}
				</Box>

				{/* Staking section — Cosmos-family chains */}
				{chain.chainFamily === 'cosmos' && (chain.id === 'cosmos' || chain.id === 'osmosis') && (
					<Box mt="5" bg="linear-gradient(180deg, var(--ink-2), var(--ink-1))" border="1px solid var(--line)" borderRadius="var(--r-lg)" p={{ base: "4", md: "6" }}>
						<Suspense fallback={<Spinner size="sm" color="kk.gold" />}>
							<StakingPanel
								priceUsd={nativePriceFromBalance(activeBalance)}
								chain={chain}
								address={address}
								availableBalance={activeBalance?.balance || '0'}
								watchOnly={watchOnly || !address}
							/>
						</Suspense>
					</Box>
				)}

				{/* THORName / MAYAName registration — THORChain & Maya. Niche feature,
				    collapsed by default so it stays out of the way of the main flow. */}
				{(chain.id === 'thorchain' || chain.id === 'mayachain') && (
					<Box mt="5" bg="linear-gradient(180deg, var(--ink-2), var(--ink-1))" border="1px solid var(--line)" borderRadius="var(--r-lg)" px={{ base: "4", md: "6" }} py={showNameReg ? { base: "4", md: "6" } : "3"}>
						<Flex
							as="button"
							w="100%"
							align="center"
							justify="space-between"
							onClick={() => setShowNameReg(!showNameReg)}
							cursor="pointer"
						>
							<HStack gap="2">
								<Box as={FaTag} fontSize="11px" color="var(--text-3)" />
								<Text fontSize="12px" fontWeight="500" color="var(--text-2)">
									{chain.id === 'thorchain' ? uiText("THORName") : uiText("MAYAName")}
								</Text>
							</HStack>
							<Box as={showNameReg ? FaChevronUp : FaChevronDown} fontSize="10px" color="var(--text-3)" />
						</Flex>
						{showNameReg && (
							<Box mt="4">
								<Suspense fallback={<Spinner size="sm" color="kk.gold" />}>
									<NameRegistrationPanel
										chain={chain}
										address={address}
										availableBalance={activeBalance?.balance || '0'}
										watchOnly={!address}
									/>
								</Suspense>
							</Box>
						)}
					</Box>
				)}

				{/* Tokens Section — with spam filter. Hidden when viewing a specific token.
				    Wrapped in a glass card so the rows look like a single bordered surface,
				    matching the design study. */}
				{!selectedToken && (tokens.length > 0 || isEvmChain) && (
					<Box mt="6" className="v3-glass-card" p={{ base: "3", md: "4" }}>
						<Flex align="center" justify="space-between" mb="3" px="1">
							<Text fontSize="11px" fontWeight="500" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em">
								{t("tokens")}{listedTokens.length > 0 && ` · ${listedTokens.length}`}
							</Text>
							<HStack gap="2">
								{tokenTotalUsd >= DUST_USD && (
									<Text fontSize="12px" fontFamily="mono" color="var(--text-2)" fontWeight="500">{fmtCompact(tokenTotalUsd)}</Text>
								)}
								{isEvmChain && (
									<IconButton
										aria-label={t("addCustomToken")}
										size="xs"
										variant="ghost"
										color="var(--text-3)"
										_hover={{ color: "var(--gold)", bg: "var(--ink-2)" }}
										onClick={() => setShowAddToken(true)}
									>
										<FaPlus />
									</IconButton>
								)}
							</HStack>
						</Flex>

						<VStack gap="0" align="stretch">
							{listedTokens.map((tok) => renderTokenRow(tok, { showSpamBadge: true, showActions: true }))}
						</VStack>

						{reviewTokens.length > 0 && (
							<VStack gap="1.5" mt="3" align="stretch">
								<Text fontSize="10px" color="orange.400" w="100%" px="1">
									{t("reviewTokens", { count: reviewTokens.length })}
								</Text>
								{reviewTokens.map((tok) => renderTokenRow(tok, { showSpamBadge: true, showActions: true }))}
							</VStack>
						)}

						{hiddenCount > 0 && (
							<Box mt="3">
								<Button
									size="xs"
									variant="ghost"
									color={showHidden ? "kk.gold" : "kk.textMuted"}
									_hover={{ color: "kk.gold", bg: "rgba(var(--tint),0.04)" }}
									onClick={() => setShowHidden(!showHidden)}
									w="100%"
									justifyContent="center"
									gap="1.5"
									py="1.5"
								>
									<Box as={showHidden ? FaEyeSlash : FaEye} fontSize="10px" />
									{showHidden ? t("hideFiltered", { count: hiddenCount }) : t("showFiltered", { count: hiddenCount })}
								</Button>

								{showHidden && (
									<VStack gap="1.5" mt="2">
										{zeroValueTokens.length > 0 && (
											<>
												<Text fontSize="10px" color="kk.textMuted" w="100%" px="1" mt="1">
													{t("zeroValueTokens", { count: zeroValueTokens.length, zeroValue: fmtCompact(0) || `${fiatSymbol}0` })}
												</Text>
												{zeroValueTokens.map((tok) => renderTokenRow(tok))}
											</>
										)}
										{spamTokens.length > 0 && (
											<>
												<Text fontSize="10px" color="orange.400" w="100%" px="1" mt="1">
													{t("suspectedSpam", { count: spamTokens.length })}
												</Text>
												{spamTokens.map((tok) => renderTokenRow(tok, { showSpamBadge: true, showActions: true }))}
											</>
										)}
									</VStack>
								)}
							</Box>
						)}
					</Box>
				)}

				{/* DeFi Positions — EVM chains only, below the token table. Protocol
				    holdings (staked / supplied / borrowed / LP / claimable) sourced
				    from the dashboard refresh (GetPortfolioBalances includeDefi=true).
				    EVM chains are always queried with includeDefi, so the server
				    result is authoritative — pass `?? []` (never undefined) so an
				    empty result renders empty instead of falling back to the legacy
				    address-wide getDefiPositions RPC, which would surface this
				    address's positions from OTHER chains on this chain's page. */}
				{!selectedToken && (isEvmChain || chain.id === 'solana') && address && (activeBalance?.defiPositions?.length ?? 0) > 0 && (
					<Box mt="6" className="v3-glass-card" p={{ base: "3", md: "4" }}>
						<Suspense fallback={null}>
							<DefiPositionsPanel address={address} positions={activeBalance?.defiPositions ?? []} />
						</Suspense>
					</Box>
				)}

				{/* NFTs (KEEPKEY-215): opt-in scan, cards from the local DB. */}
				{/* The scan reads the coin's own address: not on the page of an added account. */}
				{!selectedToken && (isEvmChain || chain.id === 'solana') && !requestPath(chain) && <NftSection chain={chain} />}

				{showAddToken && (
					<AddTokenDialog
						defaultChainId={chain.id}
						onClose={() => setShowAddToken(false)}
					/>
				)}
				{showWatchOnlyExport && (
					<WatchOnlyExportDialog accounts={btcAccounts.accounts} isHiddenWallet={isHiddenWallet} onClose={() => setShowWatchOnlyExport(false)} />
				)}

				{/* Activity preview (Monero lists its incoming transactions in its Receive section) */}
				{!isMonero && <Box mt="6">
					<Flex align="center" justify="space-between" mb="3" px="1">
						<Text fontSize="11px" fontWeight="500" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em">{uiText("Recent Activity")}{previewActivities.length > 0 && ` · ${previewActivities.length}`}
						</Text>
						<Flex align="center" gap="3">
						{isBtc && !watchOnly && !isHiddenWallet && (
							<Box
								as="button" fontSize="11px" color="var(--gold)" fontWeight="500"
								cursor="pointer" _hover={{ opacity: 0.75 }} transition="opacity 0.15s"
								onClick={() => setShowReports(true)}
								className="electrobun-webkit-app-region-no-drag"
							>{uiText("Reports")}</Box>
						)}
						{isBtc && <Button size="xs" variant="ghost" color="var(--gold)" onClick={() => window.dispatchEvent(new Event(BITCOIN_QR_SCAN_EVENT))}>{uiText("Scan Bitcoin QR")}</Button>}
						{isBtc && multisigEnabled && <Button size="xs" variant="ghost" color="var(--gold)" onClick={()=>window.dispatchEvent(new Event(MULTISIG_POLICY_EVENT))}>{uiText("Multisig co-signing")}</Button>}
						{isBtc && !watchOnly && (
							<Box
								as="button" fontSize="11px" color="var(--gold)" fontWeight="500"
								cursor="pointer" _hover={{ opacity: 0.75 }} transition="opacity 0.15s"
								onClick={() => window.dispatchEvent(new Event(PSBT_PASTE_EVENT))}
								className="electrobun-webkit-app-region-no-drag"
							>{uiText("Sign PSBT")}</Box>
						)}
						{isBtc && !watchOnly && btcAccounts.accounts.length > 0 && (
							<Box
								as="button" fontSize="11px" color="var(--gold)" fontWeight="500"
								cursor="pointer" _hover={{ opacity: 0.75 }} transition="opacity 0.15s"
								onClick={() => setShowWatchOnlyExport(true)}
								className="electrobun-webkit-app-region-no-drag"
							>{uiText("Watch-only export")}</Box>
						)}
						{onViewActivity && (
							<Box
								as="button"
								fontSize="11px"
								color="var(--teal)"
								fontWeight="500"
								cursor="pointer"
								display="flex"
								alignItems="center"
								gap="1"
								_hover={{ opacity: 0.75 }}
								transition="opacity 0.15s"
								onClick={() => onViewActivity(chain.id)}
								className="electrobun-webkit-app-region-no-drag"
							>{uiText("View all")}<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
									<path d="M5 12h14M12 5l7 7-7 7"/>
								</svg>
							</Box>
						)}
						</Flex>
					</Flex>

					{previewActivities.length === 0 ? (
						<Flex
							align="center" justify="space-between"
							py="3" px="4"
							bg="var(--ink-1)" border="1px solid var(--line)"
							borderRadius="var(--r-sm)"
						>
							{activityScanning ? (
								<Flex align="center" gap="2">
									<Spinner size="xs" color="var(--teal)" />
									<Text fontSize="12px" color="var(--text-3)">{uiText("Syncing recent activity…")}</Text>
								</Flex>
							) : (
								<>
									<Text fontSize="12px" color="var(--text-3)">{uiText("No indexed activity yet")}</Text>
									{onViewActivity && (
										<Box
											as="button"
											fontSize="11px" color="var(--teal)" fontWeight="500"
											cursor="pointer" _hover={{ opacity: 0.75 }} transition="opacity 0.15s"
											onClick={() => onViewActivity(chain.id)}
											className="electrobun-webkit-app-region-no-drag"
										>{uiText("Scan history →")}</Box>
									)}
								</>
							)}
						</Flex>
					) : (
						<ActivityTable
							activities={previewActivities}
							nativePrices={previewPrices}
							onSelect={act => setActivityDetail({ kind: 'activity', activity: act })}
						/>
					)}
				</Box>}
			</Box>
			{/* SwapDialog rendered outside overflow container so position:fixed works */}
			{showSwapDialog && (
				<SwapErrorBoundary>
					<Suspense fallback={null}>
						<SwapDialog
							open={showSwapDialog}
							onClose={() => setShowSwapDialog(false)}
							onMagiBtc={MAGI_SWAPS && isBtc && !watchOnly ? () => { setShowSwapDialog(false); setMagiFrom('BTC') } : undefined}
							chain={chain}
							balance={isBtc && btcSelected?.xpubData ? {
								...activeBalance!,
								balance: btcSelected.xpubData.balance,
								balanceUsd: btcSelected.xpubData.balanceUsd,
								nativeBalanceUsd: btcSelected.xpubData.balanceUsd,
							} : spendable}
							address={address}
							initialFromAsset={initialFromAsset}
							initialFromCaip={
								selectedToken && parseFloat(selectedToken.balance) > 0
									? selectedToken.caip
									: chain.caip
							}
						/>
					</Suspense>
				</SwapErrorBoundary>
			)}
			{MAGI_SWAPS && !watchOnly && magiFrom && (
				<SwapErrorBoundary>
					<Suspense fallback={null}>
						<MagiSwapDialog
							open
							initialFrom={magiFrom}
							onClose={() => setMagiFrom(null)}
							onSendBtc={isBtc ? (address) => { setSendPrefill(address); setSelectedToken(null); setMagiFrom(null); setView('send') } : undefined}
						/>
					</Suspense>
				</SwapErrorBoundary>
			)}

			{/* BTC Sweep broom — bottom left on receive tab */}
			{isBtc && view === 'receive' && (
				<Box
					as="button"
					position="fixed"
					bottom="24px"
					left="24px"
					w="40px"
					h="40px"
					borderRadius="full"
					bg="rgba(var(--teal-rgb),0.08)"
					border="1px solid"
					borderColor="rgba(var(--teal-rgb),0.18)"
					display="flex"
					alignItems="center"
					justifyContent="center"
					cursor="pointer"
					transition="all 0.2s"
					opacity={0.6}
					_hover={{
						opacity: 1,
						bg: "rgba(var(--teal-rgb),0.18)",
						borderColor: "rgba(var(--teal-rgb),0.4)",
						transform: "scale(1.08)",
					}}
					_active={{ transform: "scale(0.95)" }}
					onClick={() => setShowSweep(true)}
					zIndex={10}
					title={uiText("Sweep Scanner — find BTC on non-standard paths & higher accounts")}
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
						<path d="M3 21h4l-1-3-3 3z" />
						<path d="M6 18L18 6" />
						<path d="M14 6h4v4" />
						<path d="M18 2l4 4-4 4" />
					</svg>
				</Box>
			)}

			{showSweep && (
				<SweepDialog
					onClose={() => setShowSweep(false)}
					currentMaxAccountHint={btcAccounts.accounts.length > 0 ? Math.max(...btcAccounts.accounts.map(a => a.accountIndex)) : 0}
					refreshAccounts={refreshBtcAccounts}
				/>
			)}

			{activityDetail && (
				<TxDetailDialog
					detail={activityDetail}
					nativePrices={previewPrices}
					onClose={() => setActivityDetail(null)}
				/>
			)}

			{showReports && <ReportDialog onClose={() => setShowReports(false)} />}
		</Flex>
	)
}
