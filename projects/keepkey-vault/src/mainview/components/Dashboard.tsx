import { useBackgroundFocus } from "../lib/background-focus"
import { readableTint } from "../lib/appearance"
import type { TFunction } from 'i18next'
import { BalanceSyncProgress } from './BalanceSyncProgress'
import { paidProviderRefreshOptions, type ProviderRefreshReason } from '../../shared/provider-refresh'
import { getNumberLocale } from "../lib/number-locale"
import { openSupportDialog } from "../lib/support-dialog"
import { useUiTranslation } from "../i18n/ui"
import { Component, Fragment, lazy, Suspense, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, type ReactNode, type ErrorInfo } from "react"
import { Box, Flex, Text, Spinner, Image, Button } from "@chakra-ui/react"
import { CHAIN_TOKEN_LIST_ID, chainCrownLayout } from "../lib/chain-crown-layout"
import { copyableAddress } from "../lib/chain-copy-address"
import { useTranslation } from "react-i18next"
import { CHAINS, customChainToChainDef, isChainSupported, type ChainDef } from "../../shared/chains"
import { isBitcoinOnlyVariant } from "../../shared/flags"
import { balanceDisplayState } from "../../shared/balance-display-state"
import { confirmedDashboardBalance, dashboardBalanceUpdatedAt, dashboardCacheIsQuiet, dashboardLastRefreshedAt, dashboardRefreshIsDue, mergeDashboardPortfolioFault, recoverDashboardPortfolioFault, usableDashboardBalance, type DashboardPortfolioFault } from '../../shared/dashboard-balance-policy'
import { isLocalDeviceAccessError } from "../../shared/device-access-error"
import { versionCompare } from "../../shared/firmware-versions"
import { formatBalance, formatCompactBalance, hasNonZeroBalance } from "../lib/formatting"
import { DUST_USD, splitDustTokens } from "../lib/token-dust"
import { getAssetIcon, registerCustomAsset } from "../../shared/assetLookup"
import { moneroChainVisible } from "../../shared/monero-asset"
import { MoneroChainRow, useMoneroView } from "./MoneroAssetSections"
import { useMoneroStatus } from "../hooks/useMoneroStatus"
import { useMarketPrice } from "../hooks/useMarketPrice"
import { AssetPage } from "./AssetPage"
import { ActivityPage } from "./ActivityPage"
import { DonutChart, SelectedSlice, type DonutChartItem } from "./DonutChart"
import { AddChainDialog } from "./AddChainDialog"
import { ReportDialog } from "./ReportDialog"
import { AuditDialog } from "./AuditDialog"
import { FILE_VAULT } from '../../shared/flags'
import { VaultToolsButton } from "./VaultToolsButton"
import { DashboardMenu } from "./DashboardMenu"
import { PassphraseIntroDialog } from "./PassphraseIntroDialog"
import { DogeEasterEgg } from "./DogeEasterEgg"
import { HeatmapView, buildAllChainsTiles, buildChainDetailTiles } from "./HeatmapView"
import { StackedBarView, type StackedBarItem } from "./StackedBarView"

// SwapDialog is heavy (loads swapper providers) — lazy so it doesn't enter the
// initial Dashboard chunk. Used to open Swap directly from the action row
// without routing through AssetPage.
const LazySwapDialog = lazy(() => import("./SwapDialog").then(m => ({ default: m.SwapDialog })))
const LazyDefiPositionsPanel = lazy(() => import("./DefiPositionsPanel").then(m => ({ default: m.DefiPositionsPanel })))

import { rpcRequest, onRpcMessage } from "../lib/rpc"
import { useAppSettingsLoader } from "../hooks/useAppSettingsLoader"
import { subscribeVaultCommand, publishBalances, clearBalances } from "../lib/commandBus"
import { useIconColor } from "../lib/iconColor"
import { preloadIcons } from "../lib/iconPreload"
import { useDashboardView } from "../lib/dashboardViewContext"
import { useFiat } from "../lib/fiat-context"
import { ViewPickerButton } from "./ViewPickerMenu"
import { ChainContextMenu, isContextMenuKey, type ChainMenuItem } from "./ChainContextMenu"
import { canHideNetwork, setNetworkHidden } from "../lib/network-visibility"
import { DashboardLoading } from "./DashboardLoading"
import { AssetIcon } from "./AssetIcon"
import { categorizeTokens } from "../../shared/spamFilter"
import { IlliquidMark, illiquidValue, NoPrice } from "./IlliquidMark"
import { hasNoPrice } from "../../shared/price-state"
import { useBtcAccounts } from "../hooks/useBtcAccounts"
import { useEvmAddresses } from "../hooks/useEvmAddresses"
import { useVaultPortfolios } from "../hooks/useVaultPortfolios"
import { VaultPortfolioRows } from "./VaultPortfolioRows"
import { VaultIdentityBadge, VaultIdentityDetails } from "./VaultIdentityBadge"
import type { VaultIdentity } from "../../shared/vault-identity"
import { assertVaultPortfolioResponse, vaultPortfolioAccountKey } from "../../shared/vault-portfolio"
import { vaultLinkColor } from "../../shared/vault-wallet-links"
import type { ChainBalance, CustomChain, TokenVisibilityStatus, AppSettings, TokenBalance, PendingSwap, SwapStatusUpdate, AuditPortfolioSnapshot } from "../../shared/types"
import {
	beginSwapBalanceReconciliation,
	reconcileTerminalSwapBalance,
	expireBalanceReconciliations,
	observeBalanceRefresh,
	protectedBalanceChainIds,
	mergeTrustedBalanceSnapshot,
	shouldReplaceBalanceSnapshot,
	RECONCILIATION_CEILING_MS,
	type BalanceReconciliation,
	type SwapExecutionBalanceDetail,
} from "../../shared/balance-reconciliation"
import { ownerUsdAtAggregatePrice, selectedOwnerBalance } from "../lib/effective-balance"
import { playChaChing } from "../lib/sounds"
import { getDateLocale } from '../lib/date-locale'

/** Error boundary wrapping AssetPage — ensures user can always go back to Dashboard */
class AssetPageErrorBoundary extends Component<
	{ children: ReactNode; onBack: () => void; chainName: string },
	{ hasError: boolean; error: Error | null }
> {
	state: { hasError: boolean; error: Error | null } = { hasError: false, error: null }
	static getDerivedStateFromError(error: Error) { return { hasError: true, error } }
	componentDidCatch(error: Error, info: ErrorInfo) {
		console.error('[AssetPageErrorBoundary]', error, info)
	}
	render() {
		if (this.state.hasError) {
			return (
				<Flex direction="column" align="center" justify="center" gap="4" py="12" px="6" minH="300px">
					<Text fontSize="lg" fontWeight="600" color="red.400">
						Failed to load {this.props.chainName}
					</Text>
					<Text fontSize="sm" color="kk.textMuted" textAlign="center" maxW="440px">
						{this.state.error?.message || 'An unexpected error occurred while loading this asset page.'}
					</Text>
					<Flex gap="3">
						<Button
							size="sm"
							variant="ghost"
							color="kk.gold"
							onClick={() => this.setState({ hasError: false, error: null })}
						>
							Try Again
						</Button>
						<Button
							size="sm"
							variant="ghost"
							color="kk.textSecondary"
							_hover={{ color: "var(--text-0)" }}
							onClick={this.props.onBack}
						>
							&larr; Back to Dashboard
						</Button>
					</Flex>
				</Flex>
			)
		}
		return this.props.children
	}
}

const DASHBOARD_ANIMATIONS = `
	@keyframes kkValueWait { 50% { opacity: .4; } }
	@keyframes pulseGold {
		0%, 100% { box-shadow: 0 0 12px rgba(var(--gold-rgb),0.4); }
		50% { box-shadow: 0 0 24px rgba(var(--gold-rgb),0.7); }
	}
	@keyframes pulseTeal {
		0%, 100% { opacity: 1; box-shadow: 0 0 4px rgba(80,200,120,0.6); }
		50% { opacity: 0.5; box-shadow: 0 0 8px rgba(80,200,120,0.9); }
	}
	@keyframes glowCta {
		0% { box-shadow: 0 0 8px rgba(var(--gold-rgb),0.3), 0 0 20px rgba(var(--gold-rgb),0.1); }
		50% { box-shadow: 0 0 16px rgba(var(--gold-rgb),0.5), 0 0 40px rgba(var(--gold-rgb),0.2); }
		100% { box-shadow: 0 0 8px rgba(var(--gold-rgb),0.3), 0 0 20px rgba(var(--gold-rgb),0.1); }
	}
	@keyframes v3-spin {
		from { transform: rotate(0deg); }
		to   { transform: rotate(360deg); }
	}
`

/** Shielded portion of a chain's tokens (zZEC) — same denomination as the
 *  chain coin, so displays fold it into the coin amount and break it out as
 *  its own "shielded" field. Zero for every chain without shielded tokens. */
function shieldedPortion(bal?: ChainBalance): { amount: number; pending: number; usd: number } {
	let amount = 0, pending = 0, usd = 0
	for (const t of bal?.tokens ?? []) {
		if (t.type === 'shielded') {
			amount += parseFloat(t.balance || '0')
			pending += parseFloat(t.pendingBalance || '0')
			usd += t.balanceUsd || 0
		}
	}
	return { amount, pending, usd }
}

/** Some amount on the chain went up: its coin or any token, by symbol+caip. */
function amountIncreased(old: ChainBalance, next: ChainBalance): boolean {
	const amounts = (b: ChainBalance) => {
		const m = new Map<string, number>([['', parseFloat(b.balance || '0')]])
		for (const t of b.tokens ?? []) m.set(t.caip, parseFloat(t.balance || '0'))
		return m
	}
	const before = amounts(old)
	for (const [k, v] of amounts(next)) if (v > (before.get(k) ?? 0) + 1e-12) return true
	return false
}

/** Tiny shield glyph for the shielded-balance field. */
/** Holds a figure's place until its first value arrives. Quieter than a spinner per row. */
function ValuePlaceholder({ w, h }: { w: string; h: string }) {
	return <Box aria-hidden="true" display="inline-block" w={w} h={h} my="2px" borderRadius="4px" bg="rgba(var(--tint),0.10)" css={{ animation: "kkValueWait 1.6s ease-in-out infinite", "@media (prefers-reduced-motion: reduce)": { animation: "none" } }} />
}

function ShieldGlyph({ size = 9 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
			<path d="M12 2l8 3v6c0 5.2-3.4 8.6-8 11-4.6-2.4-8-5.8-8-11V5z" />
		</svg>
	)
}

/** Orbital portfolio view — chain logos placed on a slowly rotating ring
 *  around a center total. Ported from the design handoff (balances.jsx
 *  OrbitalView) with vault tokens. Logos sized by sqrt(usd) so a
 *  $10k chain isn't 1000× the diameter of a $10 chain — the ring still
 *  reads even when one wallet dominates. */
function OrbitalView({
	chains,
	balances,
	cleanBalanceUsd,
	totalUsd,
	totalDollars,
	totalCents,
	partial,
	cleanTokenTotal,
	onSelect,
	privateModeEnabled,
}: {
	chains: ChainDef[]
	balances: Map<string, ChainBalance>
	cleanBalanceUsd: Map<string, { usd: number; cleanTokenCount: number }>
	totalUsd: number
	totalDollars: number
	totalCents: string
	/** A chain could not be reached, so the total is a floor, not a figure. */
	partial: boolean
	cleanTokenTotal: number
	onSelect: (c: ChainDef) => void
	privateModeEnabled: boolean
}) {
  const uiText = useUiTranslation()

	const [hover, setHover] = useState<string | null>(null)
	const [size, setSize] = useState(540)
	const boxRef = useRef<HTMLDivElement>(null)
	useBackgroundFocus(boxRef)

	// Size from the hero slot this renders in, not the window: the sidebar is
	// 260/320px and banners/status bars move the slot, so window maths clipped
	// the orbit on short windows. Satellites reach ~0.36 × size from the centre;
	// the square's empty corners may overflow the slot's height (it clips) but
	// never its width (mx="auto" would push the orbit off-centre).
	useLayoutEffect(() => {
		const slot = boxRef.current?.parentElement
		if (!slot) return
		const compute = () => {
			const cs = getComputedStyle(slot)
			const px = (v: string) => parseFloat(v) || 0
			const w = slot.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight)
			const h = slot.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom) - 16 // my="2"
			setSize(Math.max(0, Math.floor(Math.min(640, w, h / 0.8))))
		}
		compute()
		if (typeof ResizeObserver === 'undefined') return
		const ro = new ResizeObserver(compute)
		ro.observe(slot)
		return () => ro.disconnect()
	}, [])

	const cx = size / 2
	const cy = size / 2
	const orbitR = size * 0.294 // ~30% smaller orbit diameter
	const ringR  = size * 0.322 // scaled with orbitR to keep satellites on the ring

	const orbitChains = chains
		.map(c => ({ chain: c, usd: cleanBalanceUsd.get(c.id)?.usd || 0, bal: balances.get(c.id) }))
		.filter(x => x.usd > 0)
		.slice(0, 8)

	return (
		<Box ref={boxRef} position="relative" w={`${size}px`} h={`${size}px`} mx="auto" my="2" flexShrink={0}>
			<svg width={size} height={size} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
				<circle
					cx={cx}
					cy={cy}
					r={ringR}
					fill="none"
					stroke="rgba(var(--tint),0.10)"
					strokeWidth="1"
					strokeDasharray="2 6"
					style={{
						transformOrigin: `${cx}px ${cy}px`,
						animation: 'v3-spin 90s linear infinite',
					}}
				/>
			</svg>

			{/* Center total */}
			<Box
				position="absolute"
				top="50%"
				left="50%"
				transform="translate(-50%, -50%)"
				textAlign="center"
				w="60%"
				pointerEvents="none"
			>
				<Text
					fontSize="10px"
					color="var(--text-3)"
					letterSpacing="0.20em"
					textTransform="uppercase"
					mb="2"
					fontWeight="500"
				>{uiText("Total")}</Text>
				<Flex align="baseline" justify="center" gap="0">
					{privateModeEnabled ? (
						<Text
							fontSize={{ base: "38px", md: "48px" }}
							fontWeight="500"
							color="var(--text-0)"
							letterSpacing="-0.04em"
							lineHeight="1"
						>
							••••••
						</Text>
					) : (
						<>
							<Text
								fontSize={{ base: "38px", md: "48px" }}
								fontWeight="500"
								color="var(--text-0)"
								letterSpacing="-0.04em"
								lineHeight="1"
							>
								{partial ? '≥ ' : ''}${totalDollars.toLocaleString(getNumberLocale())}
							</Text>
							<Text
								fontSize={{ base: "20px", md: "24px" }}
								fontWeight="400"
								color="var(--text-2)"
								letterSpacing="-0.02em"
								lineHeight="1"
								ml="1"
							>
								.{totalCents}
							</Text>
						</>
					)}
				</Flex>
				<Text
					fontSize="10px"
					color="var(--text-3)"
					letterSpacing="0.14em"
					textTransform="uppercase"
					mt="3"
					fontFamily="mono"
				>
					{chains.length} CHAINS
					{cleanTokenTotal > 0 && ` · ${cleanTokenTotal} ASSETS`}
				</Text>
			</Box>

			{/* Satellite chains */}
			{orbitChains.map(({ chain, usd, bal }, i) => {
				const angle = (Math.PI * 2 * i) / orbitChains.length - Math.PI / 2
				const x = cx + Math.cos(angle) * orbitR
				const y = cy + Math.sin(angle) * orbitR
				const sat = Math.max(40, Math.min(72, 30 + Math.sqrt(usd) * 1.4))
				const isHover = hover === chain.id
				const pct = totalUsd > 0 ? (usd / totalUsd) * 100 : 0
				// Flip the hover tip below the satellite when it's in the upper
				// half of the orbit so the TopNav doesn't clip it.
				const tipBelow = y < cy
				return (
					<Box
						key={chain.id}
						as="button"
						onMouseEnter={() => setHover(chain.id)}
						onMouseLeave={() => setHover(null)}
						onClick={() => onSelect(chain)}
						position="absolute"
						left={`${x - sat / 2}px`}
						top={`${y - sat / 2}px`}
						w={`${sat}px`}
						h={`${sat}px`}
						borderRadius="full"
						bg="transparent"
						border="0"
						p={0}
						display="grid"
						placeItems="center"
						// Only the hover zoom moves, on its own layer: animating position under a filter left slices of the logo behind in WebKit.
						transition="transform 0.3s cubic-bezier(0.2,0.8,0.2,1)"
						willChange="transform"
						transform={isHover ? 'scale(1.12)' : 'scale(1)'}
						filter="drop-shadow(0 4px 14px rgba(0,0,0,calc(0.55 * var(--shade))))"
						zIndex={isHover ? 10 : 1}
						cursor="pointer"
						aria-label={chain.coin}
					>
						<Image
							src={getAssetIcon(chain.caip)}
							alt={chain.symbol}
							w="100%"
							h="100%"
							objectFit="contain"
						/>
						{(bal?.tokens?.length ?? 0) > 0 && (
							<Box
								position="absolute"
								bottom="-4px"
								right="-4px"
								w="22px"
								h="22px"
								borderRadius="full"
								bg="var(--ink-3)"
								border="1px solid var(--line-2)"
								fontSize="10px"
								fontFamily="mono"
								color="var(--text-1)"
								display="grid"
								placeItems="center"
							>
								+{bal!.tokens!.length}
							</Box>
						)}
						{isHover && (
							<Box
								position="absolute"
								{...(tipBelow ? { bottom: "-58px" } : { top: "-58px" })}
								left="50%"
								transform="translateX(-50%)"
								bg="var(--ink-3)"
								border="1px solid rgba(var(--tint),0.10)"
								px="3"
								py="1.5"
								borderRadius="10px"
								whiteSpace="nowrap"
								boxShadow="0 8px 24px -8px rgba(0,0,0,calc(0.6 * var(--shade)))"
								pointerEvents="none"
								zIndex={20}
							>
								<Text fontSize="12px" fontWeight="600" color="var(--text-0)" textAlign="center">
									{chain.coin}
								</Text>
								<Text fontSize="11px" fontFamily="mono" color="var(--text-2)" textAlign="center">
									${usd.toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
									{totalUsd > 0 && ` · ${pct.toFixed(1)}%`}
								</Text>
							</Box>
						)}
					</Box>
				)
			})}
		</Box>
	)
}

/** Single token satellite — separate component so each call site gets its own
 *  hook stack (useIconColor) keyed by the token icon. */
function TokenSatellite({
	tok,
	x,
	y,
	sat,
	angle,
	isHover,
	fallbackColor,
	onEnter,
	onLeave,
	onClick,
}: {
	tok: import("../../shared/types").TokenBalance
	x: number
	y: number
	sat: number
	/** Satellite's angle around the chain icon; the tooltip opens radially outward along it. */
	angle: number
	isHover: boolean
	fallbackColor: string
	onEnter: () => void
	onLeave: () => void
	onClick: () => void
}) {
	const iconUrl = tok.icon || getAssetIcon(tok.caip)
	const glow = useIconColor(iconUrl, fallbackColor)
	const usd = tok.balanceUsd ?? 0
	const tipRef = useRef<HTMLDivElement>(null)
	const [flip, setFlip] = useState({ x: 1, y: 1 })

	// Outward unit vector; snap near-axis components to 0 so the top satellite's
	// tooltip sits centred above it rather than drifting sideways.
	const snap = (v: number) => (Math.abs(v) < 0.2 ? 0 : v)
	const ux = snap(Math.cos(angle)) * flip.x
	const uy = snap(Math.sin(angle)) * flip.y
	const reach = sat / 2 + 10

	// Flip an axis when the tooltip would leave the window.
	useLayoutEffect(() => {
		if (!isHover) { setFlip({ x: 1, y: 1 }); return }
		const r = tipRef.current?.getBoundingClientRect()
		if (!r) return
		const fx = r.left < 0 || r.right > window.innerWidth ? -1 : 1
		const fy = r.top < 0 || r.bottom > window.innerHeight ? -1 : 1
		if (fx !== 1 || fy !== 1) setFlip(f => ({ x: f.x * fx, y: f.y * fy }))
	}, [isHover])

	return (
		<Box
			as="button"
			onMouseEnter={onEnter}
			onMouseLeave={onLeave}
			onFocus={onEnter}
			onBlur={onLeave}
			onClick={onClick}
			position="absolute"
			left={`${x - sat / 2}px`}
			top={`${y - sat / 2}px`}
			w={`${sat}px`}
			h={`${sat}px`}
			borderRadius="full"
			bg="transparent"
			border="0"
			p={0}
			zIndex={isHover ? 10 : 1}
			cursor="pointer"
			aria-label={tok.symbol}
		>
			{/* Round halo in the token's colour. A real element instead of a CSS
			    filter on this button: drop-shadow() on an ancestor of the tooltip
			    also shadows the tooltip box, which rendered as a hard-edged block. */}
			<Box
				position="absolute"
				inset={`${-sat * 0.5}px`}
				borderRadius="full"
				pointerEvents="none"
				bg={`radial-gradient(circle, color-mix(in srgb, ${glow} 40%, transparent) 0%, color-mix(in srgb, ${glow} 14.9%, transparent) 38%, color-mix(in srgb, ${glow} 0%, transparent) 70%)`}
				opacity={isHover ? 1 : 0.6}
				transition="opacity 0.3s ease"
			/>
			<Box
				position="relative"
				w="100%"
				h="100%"
				borderRadius="full"
				display="grid"
				placeItems="center"
				boxShadow="0 4px 14px rgba(0,0,0,calc(0.55 * var(--shade)))"
				transition="transform 0.3s cubic-bezier(0.2,0.8,0.2,1)"
				transform={isHover ? 'scale(1.08)' : 'scale(1)'}
			>
				<AssetIcon caip={tok.caip} iconUrl={tok.icon} alt={tok.symbol} size={sat} />
			</Box>
			{isHover && (
				<Box
					ref={tipRef}
					position="absolute"
					left={`calc(50% + ${ux * reach}px)`}
					top={`calc(50% + ${uy * reach}px)`}
					// Pin the tooltip edge nearest the satellite to the anchor point,
					// so it grows away from the crown instead of over its neighbours.
					transform={`translate(calc(-50% + ${ux * 50}%), calc(-50% + ${uy * 50}%))`}
					bg="var(--ink-3)"
					border={`1px solid ${glow}`}
					px="3"
					py="1.5"
					borderRadius="10px"
					whiteSpace="nowrap"
					boxShadow={`inset 0 0 0 1px color-mix(in srgb, ${glow} 25.1%, transparent), 0 8px 24px -8px color-mix(in srgb, ${glow} 40%, transparent), 0 8px 24px -8px rgba(0,0,0,calc(0.6 * var(--shade)))`}
					pointerEvents="none"
					zIndex={20}
				>
					<Text fontSize="12px" fontWeight="600" color={glow === fallbackColor ? "var(--text-0)" : glow} textAlign="center">
						{tok.symbol}
					</Text>
					<Text fontSize="11px" color="var(--text-2)" textAlign="center">
						{formatBalance(tok.balance)} · ${usd.toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
					</Text>
				</Box>
			)}
		</Box>
	)
}

/** Heatmap canvas — fills the chart-slot height set by the Dashboard.
 *  When drilled (sharing space with the token list), caps at a smaller maxW
 *  for visual consistency with the other view modes. In All Chains view, the
 *  chart slot is full-pane so the heatmap expands wider too. */
function HeatmapHost({ tiles, drilled }: { tiles: Parameters<typeof HeatmapView>[0]["tiles"]; drilled: boolean }) {
	return (
		<Box w="100%" maxW={drilled ? "640px" : "1100px"} mx="auto" h="100%">
			<HeatmapView tiles={tiles} />
		</Box>
	)
}

/** USD with two decimals in the sidebar's style ($ + locale grouping). */
const formatUsd = (usd: number) => `$${usd.toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** One token row on the chain page: name/label in sans on the left, USD
 *  value leading on the right with the (abbreviated) quantity under it. */
function ChainTokenRow({ tok, chain, privateMode, onOpen }: {
	tok: TokenBalance
	chain: ChainDef
	privateMode: boolean
	onOpen: (tok: TokenBalance) => void
}) {
	const amount = `${formatCompactBalance(tok.balance)} ${tok.symbol}`
	// Worth less than a cent: "$0.00" says nothing, so the amount leads alone.
	const dust = illiquidValue(tok) === null && !hasNoPrice(tok) && (tok.balanceUsd ?? 0) < DUST_USD
	const subtitle = tok.name && tok.name !== tok.symbol ? tok.name : tok.name ? null : chain.coin
	return (
		<Flex
			as="button"
			onClick={() => onOpen(tok)}
			align="center"
			gap="2.5"
			px="2"
			py="1.5"
			borderRadius="md"
			bg="transparent"
			_hover={{ bg: "rgba(var(--tint),0.05)" }}
			cursor="pointer"
			transition="background 0.15s"
			border="0"
			title={tok.name || tok.symbol}
		>
			{/* No chain badge: every token here belongs to the page's own chain. */}
			<AssetIcon caip={tok.caip} iconUrl={tok.icon} alt={tok.symbol} size={26} />
			<Box flex="1" minW="0" textAlign="left" fontFamily="var(--font-ui-sans)">
				<Text fontSize="13px" fontWeight="600" color="var(--text-0)" lineHeight="1.25" truncate>
					{tok.symbol}
				</Text>
				{subtitle && <Text fontSize="11px" color="var(--text-2)" lineHeight="1.3" truncate>
					{subtitle}
				</Text>}
			</Box>
			<Box textAlign="right" flexShrink={0} fontFamily="var(--font-mono)" style={{ fontVariantNumeric: 'tabular-nums' }}>
				<Text fontSize="13px" fontWeight="500" color="var(--text-0)" lineHeight="1.25">
					{privateMode ? '••••' : illiquidValue(tok) !== null ? <>≈ {formatUsd(illiquidValue(tok)!)}<IlliquidMark /></> : hasNoPrice(tok) ? <NoPrice /> : dust ? amount : formatUsd(tok.balanceUsd ?? 0)}
				</Text>
				{!dust && <Text fontSize="11px" color="var(--text-2)" lineHeight="1.3">
					{privateMode ? '••••' : amount}
				</Text>}
			</Box>
		</Flex>
	)
}

/** Chain-page token list: "TOKENS · N · $total" header, rows sorted by USD,
 *  and dust (< $0.01, priced) folded into a collapsible "Small balances".
 *  Review rows (pool-priced, not in discovery) follow, outside the total. */
export function ChainTokenList({ tokens, review = [], chain, privateMode, onOpen }: {
	tokens: TokenBalance[]
	review?: TokenBalance[]
	chain: ChainDef
	privateMode: boolean
	onOpen: (tok: TokenBalance) => void
}) {
	const { t } = useTranslation("dashboard")
	const { t: tAsset } = useTranslation("asset")
	const [dustOpen, setDustOpen] = useState(false)
	const byUsd = (a: TokenBalance, b: TokenBalance) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0)
	const { main, dust } = useMemo(() => {
		const split = splitDustTokens(tokens)
		return { main: split.main.slice().sort(byUsd), dust: split.dust.slice().sort(byUsd) }
	}, [tokens])
	const sumUsd = tokens.reduce((s, tok) => s + (tok.balanceUsd ?? 0), 0)
	return (
		<Box w="100%" mt="1" id={CHAIN_TOKEN_LIST_ID}>
			<Text fontSize="11px" fontFamily="var(--font-ui-sans)" color="var(--text-2)" letterSpacing="0.14em" textTransform="uppercase" fontWeight="500" mb="1.5" px="2">
				{!privateMode && sumUsd < DUST_USD ? `${tAsset("tokens")} · ${tokens.length}`
					: t("tokensHeader", { n: tokens.length, usd: privateMode ? '••••' : formatUsd(sumUsd) })}
			</Text>
			<Flex direction="column" gap="0.5" maxH="38vh" overflowY="auto" pr="1" className="kk-tokens-scroll">
				{main.map(tok => <ChainTokenRow key={tok.caip} tok={tok} chain={chain} privateMode={privateMode} onOpen={onOpen} />)}
				{dust.length > 0 && (
					<>
						<Box
							as="button"
							onClick={() => setDustOpen(o => !o)}
							aria-expanded={dustOpen}
							display="flex"
							alignItems="center"
							gap="2"
							mt="1"
							px="2"
							py="2"
							borderTop="1px dashed var(--line-2)"
							bg="transparent"
							color="var(--text-2)"
							fontFamily="var(--font-ui-sans)"
							fontSize="12px"
							textAlign="left"
							cursor="pointer"
							_hover={{ color: "var(--text-1)" }}
						>
							<Box as="span" display="inline-block" transition="transform 0.15s" transform={dustOpen ? 'rotate(90deg)' : 'none'}>▸</Box>
							<span>{t("smallBalances", { n: dust.length })}</span>
							<span>· {t("smallBalancesHint", { usd: '$0.01' })}</span>
						</Box>
						{dustOpen && dust.map(tok => <ChainTokenRow key={tok.caip} tok={tok} chain={chain} privateMode={privateMode} onOpen={onOpen} />)}
					</>
				)}
				{review.length > 0 && (
					<>
						<Text fontSize="11px" fontFamily="var(--font-ui-sans)" color="orange.400" mt="1" px="2" py="1" borderTop="1px dashed var(--line-2)">
							{tAsset("reviewTokens", { count: review.length })}
						</Text>
						{review.map(tok => <ChainTokenRow key={tok.caip} tok={tok} chain={chain} privateMode={privateMode} onOpen={onOpen} />)}
					</>
				)}
			</Flex>
		</Box>
	)
}

/** Chain-detail crown — chain icon as the anchor, tokens on an arc above it,
 *  balance as the hero below. Shown when the user picks a chain. */
function ChainDetailOrbital({
	chain,
	balance,
	nativeBalanceUsd,
	cleanTokens,
	onSelectChain,
	onSelectToken,
	onShowAllTokens,
	chainTotalUsd,
}: {
	chain: ChainDef
	balance?: ChainBalance
	nativeBalanceUsd: number
	cleanTokens: import("../../shared/types").TokenBalance[]
	onSelectChain: () => void
	onSelectToken: (tok: import("../../shared/types").TokenBalance) => void
	/** "+N" chip handler; defaults to scrolling to the token list. */
	onShowAllTokens?: () => void
	/** Chain total (native + clean tokens) as the sidebar shows it. When
	 *  omitted it is summed from the native and token values passed in. */
	chainTotalUsd?: number
}) {
	const uiText = useUiTranslation()
	const { t } = useTranslation("dashboard")

	const [hover, setHover] = useState<string | null>(null)
	const [avail, setAvail] = useState(380)
	const rootRef = useRef<HTMLDivElement>(null)
	const coinRef = useRef<HTMLDivElement>(null)
	useBackgroundFocus(coinRef)

	useEffect(() => {
		const el = rootRef.current
		if (!el) return
		const measure = () => setAvail(el.clientWidth || 380)
		measure()
		const ro = new ResizeObserver(measure)
		ro.observe(el)
		return () => ro.disconnect()
	}, [])

	const { privateModeEnabled } = useFiat()
	// Dust stays out of the crown; the list groups it under "Small balances".
	const tokenSats = useMemo(() => splitDustTokens(cleanTokens).main
		.slice()
		.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0)), [cleanTokens])

	const full = chainCrownLayout(tokenSats.length)
	const scale = Math.max(0.7, Math.min(1, avail / full.width))
	const g = scale === 1 ? full : chainCrownLayout(tokenSats.length, scale)

	const nativeBal = balance?.balance || '0'
	const shielded = shieldedPortion(balance)
	const combinedBal = parseFloat(nativeBal) + shielded.amount + shielded.pending
	const unknown = !balance || balance.syncState === 'degraded'
	const amountText = `${unknown ? '—' : formatBalance(String(combinedBal))} ${chain.symbol}`
	const nativeUsd = nativeBalanceUsd + shielded.usd
	const totalUsd = chainTotalUsd ?? nativeUsd + cleanTokens.reduce((s, tok) => s + (tok.balanceUsd ?? 0), 0)
	// Hero = chain total in USD, the same figure as the sidebar. Without a
	// price (feed down, or held funds valued at $0) fall back to the native
	// amount: "$0.00" next to a real holding reads as lost money.
	const fiatKnown = balance?.fiatValueState !== 'unavailable' && (totalUsd > 0 || !hasNonZeroBalance(combinedBal))
	const heroText = privateModeEnabled ? '••••' : unknown ? '—' : fiatKnown ? formatUsd(totalUsd) : amountText
	// The coin is everything here: its value is already the big number.
	const onlyNative = cleanTokens.length === 0 && Math.abs(totalUsd - nativeUsd) < 0.01
	const subText = privateModeEnabled || unknown || !fiatKnown ? null
		: onlyNative ? amountText : t('chainNativeLine', { amount: amountText, usd: formatUsd(nativeUsd) })
	// Hero auto-shrink: mono glyphs are ~0.62em wide, so size the line to fit.
	const heroPx = Math.max(22, Math.min(44, Math.floor((avail - 32) / (heroText.length * 0.62))))

	const showAll = onShowAllTokens ?? (() => {
		const list = document.getElementById(CHAIN_TOKEN_LIST_ID)
		if (!list) return
		list.scrollIntoView({ behavior: 'smooth', block: 'start' })
		list.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true })
	})

	const first = g.points[0]
	const last = g.points[g.points.length - 1]
	const arcPath = g.points.length > 1 && first && last
		? `M ${first.x} ${first.y} A ${g.r} ${g.r} 0 ${g.span > Math.PI ? 1 : 0} 1 ${last.x} ${last.y}`
		: null

	return (
		<Flex ref={rootRef} direction="column" align="center" w="100%" my="2">
			<Box position="relative" w={`${g.width}px`} h={`${g.height}px`} flexShrink={0}>
				{arcPath && (
					<svg width={g.width} height={g.height} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden="true">
						<path d={arcPath} fill="none" stroke="rgba(var(--tint),0.10)" strokeWidth="1" strokeDasharray="2 6" />
					</svg>
				)}

				<Box
					as="button"
					ref={coinRef}
					onClick={onSelectChain}
					position="absolute"
					left={`${g.cx - g.core / 2}px`}
					top={`${g.cy - g.core / 2}px`}
					w={`${g.core}px`}
					h={`${g.core}px`}
					borderRadius="full"
					bg="transparent"
					border="0"
					p={0}
					cursor="pointer"
					title={`Open ${chain.coin}`}
					transition="transform 0.2s"
					_hover={{ transform: 'scale(1.05)' }}
				>
					<Image
						src={getAssetIcon(chain.caip)}
						alt={chain.symbol}
						w="100%"
						h="100%"
						objectFit="contain"
						// No disc behind the mark: the official logo stands on the
						// page with only a soft neutral shadow, no colour glow.
						filter="drop-shadow(0 8px 18px rgba(0,0,0,calc(0.55 * var(--shade))))"
					/>
				</Box>

				{/* Token satellites — each pulls its glow color from its own icon. */}
				{tokenSats.slice(0, g.visible).map((tok, i) => {
					const p = g.points[i]!
					return (
						<TokenSatellite
							key={tok.caip}
							tok={tok}
							x={p.x}
							y={p.y}
							sat={g.sat}
							angle={p.angle}
							isHover={hover === tok.caip}
							fallbackColor={chain.color}
							onEnter={() => setHover(tok.caip)}
							onLeave={() => setHover(null)}
							onClick={() => onSelectToken(tok)}
						/>
					)
				})}

				{g.extra > 0 && (() => {
					const p = g.points[g.visible]!
					return (
						<Box
							as="button"
							onClick={showAll}
							position="absolute"
							left={`${p.x - g.sat / 2}px`}
							top={`${p.y - g.sat / 2}px`}
							w={`${g.sat}px`}
							h={`${g.sat}px`}
							borderRadius="full"
							bg="var(--ink-2)"
							border="1px solid var(--line)"
							color="var(--text-1)"
							fontSize={`${Math.round(13 * scale)}px`}
							fontWeight="600"
							fontFamily="var(--font-mono)"
							display="grid"
							placeItems="center"
							cursor="pointer"
							transition="all 0.2s"
							_hover={{ borderColor: chain.color, color: 'var(--text-0)', transform: 'scale(1.08)' }}
							aria-label={t("tokensCount", { count: tokenSats.length })}
							title={t("tokensCount", { count: tokenSats.length })}
						>
							+{g.extra}
						</Box>
					)
				})()}
			</Box>

			{/* Label + hero total + native line — normal flow, always below the crown. */}
			<Flex direction="column" align="center" gap="1.5" mt="3" w="100%" px="4" textAlign="center">
				<Text fontSize="12px" fontFamily="var(--font-ui-sans)" color="var(--text-1)" letterSpacing="0.16em" textTransform="uppercase" fontWeight="500">
					{fiatKnown && !onlyNative ? t('chainTotalLabel', { chain: chain.coin }) : chain.coin}
				</Text>
				<Text
					fontSize={`${heroPx}px`}
					fontFamily="var(--font-mono)"
					fontWeight="500"
					color="var(--text-0)"
					letterSpacing="-0.02em"
					lineHeight="1.05"
					whiteSpace="nowrap"
					maxW="100%"
					overflow="hidden"
					textOverflow="ellipsis"
					style={{ fontVariantNumeric: 'tabular-nums' }}
					title={heroText}
				>
					{heroText}
				</Text>
				{subText && (
					<Text fontSize="13px" fontFamily="var(--font-mono)" color="var(--text-2)" fontWeight="400" style={{ fontVariantNumeric: 'tabular-nums' }}>
						{subText}
					</Text>
				)}
				{!privateModeEnabled && (shielded.amount > 0 || shielded.pending > 0) && (
					<Flex align="center" justify="center" gap="1" mt="0.5">
						<ShieldGlyph size={11} />
						<Text fontSize="12px" color="var(--gold)" fontWeight="500">
							{formatBalance(String(shielded.amount))}{" "}{uiText("shielded ·")}{" "}{formatBalance(nativeBal)}{" "}{uiText("transparent")}{shielded.pending > 0 && ` · ${formatBalance(String(shielded.pending))} pending`}
						</Text>
					</Flex>
				)}
			</Flex>
		</Flex>
	)
}

interface PioneerError {
	message: string
	url: string
	status?: number
	statusCode?: number
}

// Keep stale metadata for Audit; only actual failures produce a notice.
type PortfolioFault = DashboardPortfolioFault

interface DashboardProps {
	vault?: VaultIdentity
	onOpenVault?: (vault: VaultIdentity) => void
	onLoaded?: () => void
	watchOnly?: boolean
	/** When in watchOnly mode, load cached data for this specific device (defaults to latest) */
	watchOnlyDeviceId?: string
	onOpenSettings?: () => void
	capabilities?: readonly number[]
	isEmulator?: boolean
	firmwareVersion?: string
	/** Device firmware variant — when bitcoin-only, the chain list is restricted to Bitcoin */
	firmwareVariant?: string
	/** When true (e.g. after OOB setup), skip stale cache and auto-refresh live balances */
	forceRefresh?: boolean
	/** Called after forceRefresh has been consumed (one-shot) — parent should clear the flag */
	onForceRefreshConsumed?: () => void
	/** True when using a hidden wallet — reports and some features are unavailable */
	isHiddenWallet?: boolean
	/** Seed generated during this session's setup: every balance is known to be 0.
	 *  Rows still loading show 0 with a small spinner while the fetch confirms. */
	knownEmpty?: boolean
}

const PIONEER_ERROR_GRACE_MS = 5 * 60 * 1000

/** Format a timestamp as a relative "time ago" string (i18n-aware) */
function formatTimeAgo(ts: number, t: TFunction<'dashboard'>): string {
	const diff = Date.now() - ts
	const mins = Math.floor(diff / 60_000)
	if (mins < 1) return t('timeJustNow')
	if (mins < 60) return t('timeMinutesAgo', { count: mins })
	const hours = Math.floor(mins / 60)
	if (hours < 24) return t('timeHoursAgo', { count: hours })
	const days = Math.floor(hours / 24)
	return t('timeDaysAgo', { count: days })
}

/** Dispatch before mounting personal-wallet hooks: a vault must never derive
 * addresses or borrow the connected owner's spendable balance. */
export function Dashboard(props: DashboardProps) {
	return props.vault
		? <VaultPortfolioDashboard key={props.vault.id} {...props} vault={props.vault} />
		: <PersonalDashboard key={`${props.watchOnly ? 'watch:' + (props.watchOnlyDeviceId || 'latest') : 'live'}:${props.isHiddenWallet ? 'hidden' : 'standard'}`} {...props} />
}

function VaultPortfolioDashboard({ vault, onLoaded, watchOnly, firmwareVersion }: DashboardProps & { vault: VaultIdentity }) {
	const uiText = useUiTranslation()
	const { fmt, privateModeEnabled } = useFiat()
	const { portfolios, loading, error, reload, setIncluded } = useVaultPortfolios({ bitcoinOnly: vault.type === 'bitcoin-multisig' })
	const [selection, setSelection] = useState<{ action?: 'receive' | 'send'; token?: TokenBalance }>()
	const [preferenceError, setPreferenceError] = useState('')
	const [savingPreference, setSavingPreference] = useState(false)
	const chain = CHAINS.find(c => c.id === vault.chainId && c.networkId === vault.networkId)
	const candidate = portfolios.find(p => p.identity.id === vault.id)
	let portfolio = candidate
	let validationError = ''
	if (candidate) {
		try { assertVaultPortfolioResponse(vault, candidate) }
		catch (err) { portfolio = undefined; validationError = err instanceof Error ? err.message : String(err) }
	}
	const identity = portfolio?.identity ?? vault
	const balance = portfolio?.balance
	const tokens = balance?.tokens ?? []
	const color = vaultLinkColor(vault.id)
	const loaded = useRef(false)
	useEffect(() => {
		if (!loading && !loaded.current) { loaded.current = true; onLoaded?.() }
	}, [loading, onLoaded])
	const changeInclusion = async (include: boolean) => {
		setSavingPreference(true)
		setPreferenceError('')
		try { await setIncluded(vault.id, include) }
		catch (err) { setPreferenceError(err instanceof Error ? err.message : String(err)) }
		finally { setSavingPreference(false) }
	}
	if (!chain) return <Text role="alert" color="var(--rose)">{uiText('Vault network is unavailable')}</Text>
	if (selection) return <AssetPageErrorBoundary onBack={() => setSelection(undefined)} chainName={chain.coin}>
		<AssetPage key={`${vault.id}:${selection.token?.caip ?? chain.caip}`} chain={chain} vault={identity}
			balance={balance} onBack={() => setSelection(undefined)} initialAction={selection.action}
			initialToken={selection.token} firmwareVersion={firmwareVersion} watchOnly={watchOnly} />
	</AssetPageErrorBoundary>
	const openAsset = (token?: TokenBalance, action?: 'receive' | 'send') => setSelection({ token, action })
	const failure = validationError || error || portfolio?.error
	return <Flex w="100%" pt="2" align="stretch" gap={{ base: 3, md: 5 }} px={{ base: 0, md: 3 }} minH="100%" flexWrap={{ base: 'wrap', md: 'nowrap' }}>
		<style>{DASHBOARD_ANIMATIONS}</style>
		<Box w={{ base: '100%', md: '280px' }} flexShrink="0">
			<Box p="4" borderRadius="xl" bg="kk.cardBg" border="1px solid" borderColor="kk.border" borderTop={`3px solid ${color}`}>
				<Text fontSize="10px" color={color} letterSpacing="0.14em" textTransform="uppercase">{uiText('Shared vault')}</Text>
				<Text fontSize="19px" fontWeight="600" color="var(--text-0)" mt="1">{identity.name}</Text>
				<Text fontSize="25px" color="var(--text-0)" mt="3">
					{privateModeEnabled ? '••••' : portfolio?.totalUsd === undefined ? '—' : fmt(portfolio.totalUsd)}
				</Text>
				<Flex align="center" gap="2" mt="4" p="2" borderRadius="md" bg="var(--ink-2)">
					<Image src={getAssetIcon(chain.caip)} alt={chain.symbol} boxSize="28px" borderRadius="full" />
					<Box><Text fontSize="13px" fontWeight="600">{chain.coin}</Text><Text fontSize="10px" color="var(--text-2)">{uiText('Only enabled network')}</Text></Box>
				</Flex>
				<Text fontSize="10px" color="var(--text-2)" mt="2" overflowWrap="anywhere">{identity.networkId}</Text>
				<Box mt="4">
					<label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-1)', cursor: 'pointer' }}>
						<input type="checkbox" checked={portfolio?.includeInTotal ?? true} disabled={!portfolio || savingPreference}
							onChange={event => { void changeInclusion(event.target.checked) }} style={{ accentColor: color }} />
						{uiText('Include in portfolio total')}
					</label>
					<Text fontSize="10px" color="var(--text-3)" mt="2">{uiText('Includes the full shared balance, not an ownership share.')}</Text>
					{preferenceError && <Text role="alert" fontSize="11px" color="var(--rose)" mt="2">{preferenceError}</Text>}
				</Box>
			</Box>
		</Box>
		<Box flex="1" minW="0" pb="6">
			<Flex align="center" justify="space-between" gap="3" mb="2">
				<VaultIdentityBadge vault={identity} />
				<Button size="xs" variant="ghost" color="var(--gold)" disabled={loading} onClick={() => { void reload(true) }}>
					{loading ? <Spinner size="xs" /> : '↻'} {uiText('Refresh balances')}
				</Button>
			</Flex>
			{failure && <Text role="alert" fontSize="12px" color="var(--gold)" mb="2">{failure}</Text>}
			{loading && !balance ? <Flex justify="center" align="center" minH="300px"><Spinner color="kk.gold" /></Flex>
				: <ChainDetailOrbital chain={chain} balance={privateModeEnabled ? undefined : balance} nativeBalanceUsd={privateModeEnabled ? 0 : balance?.nativeBalanceUsd ?? 0}
					cleanTokens={privateModeEnabled ? [] : tokens} onSelectChain={() => openAsset()} onSelectToken={token => openAsset(token)} />}
			<Flex justify="center" mb="5" gap="1" p="1" w="fit-content" mx="auto" borderRadius="full" bg="var(--ink-2)" border="1px solid var(--line)">
				<Button borderRadius="full" bg="rgba(74,222,128,0.12)" color="var(--green-4)" onClick={() => openAsset(undefined, 'receive')}>↓ {uiText('Receive')}</Button>
				{!watchOnly && <Button borderRadius="full" bg="rgba(251,146,60,0.12)" color="var(--orange)" disabled={!balance || !!validationError}
					onClick={() => openAsset(undefined, 'send')}>↑ {uiText('Send')}</Button>}
			</Flex>
			<Box id={CHAIN_TOKEN_LIST_ID}>
			<Text fontSize="10px" color="var(--text-3)" letterSpacing="0.2em" textTransform="uppercase" mb="2">{uiText('Assets')}</Text>
			{identity.supportedAssets.map(asset => {
				const native = asset.caip.toLowerCase() === chain.caip.toLowerCase()
				const token = native ? undefined : tokens.find(t => t.caip.toLowerCase() === asset.caip.toLowerCase())
				const amount = native ? balance?.balance : token?.balance
				const usd = native ? balance?.nativeBalanceUsd : token?.balanceUsd
				return <Flex key={asset.caip} asChild align="center" gap="3" w="100%" textAlign="left" p="3" mb="1" borderRadius="lg"
					bg="transparent" border="0" _hover={{ bg: 'kk.cardBg' }} cursor={native || token ? 'pointer' : 'default'}>
					<button type="button" disabled={!native && !token} onClick={() => openAsset(token)}>
					<AssetIcon caip={asset.caip} iconUrl={token?.icon} alt={asset.symbol} size={32} />
					<Box flex="1" minW="0"><Text fontSize="14px" fontWeight="600">{asset.symbol}</Text><Text fontSize="11px" color="var(--text-2)">{chain.coin}</Text></Box>
					<Box textAlign="right"><Text fontSize="14px">{privateModeEnabled ? '••••' : amount === undefined ? '—' : formatBalance(amount)}</Text>
						<Text fontSize="11px" color="var(--text-2)">{privateModeEnabled ? '••••' : usd === undefined || balance?.fiatValueState === 'unavailable' ? '—' : fmt(usd)}</Text></Box>
					</button>
				</Flex>
			})}
			</Box>
			<details style={{ borderTop: '1px solid var(--line)', marginTop: 20, paddingTop: 16, color: 'var(--text-2)', fontSize: 12 }}>
				<summary style={{ cursor: 'pointer' }}>{identity.threshold} {uiText('of')} {identity.cosigners.length} · {uiText('Cosigners & account details')}</summary>
				<Box mt="4"><VaultIdentityDetails vault={identity} compact showCertification={false} /></Box>
			</details>
		</Box>
	</Flex>
}

function PersonalDashboard({ capabilities, isEmulator, onLoaded, watchOnly, watchOnlyDeviceId, onOpenSettings, firmwareVersion, firmwareVariant, forceRefresh, onForceRefreshConsumed, isHiddenWallet, knownEmpty, onOpenVault }: DashboardProps) {
  const uiText = useUiTranslation()
	const { portfolios: vaultPortfolios, loading: vaultsLoading, error: vaultsError, reload: reloadVaultPortfolios, setIncluded: setVaultIncluded } = useVaultPortfolios({ bitcoinOnly: isBitcoinOnlyVariant(firmwareVariant) })

	const { t } = useTranslation("dashboard")
	const [selectedChain, setSelectedChain] = useState<ChainDef | null>(null)
	const [selectedChainAction, setSelectedChainAction] = useState<"send" | "receive" | "swap" | "privacy" | undefined>(undefined)
	const [selectedChainInitialToken, setSelectedChainInitialToken] = useState<TokenBalance | undefined>(undefined)
	const [showActivityPage, setShowActivityPage] = useState(false)
	const [activityDefaultChain, setActivityDefaultChain] = useState('')
	const [activityResumeSwap, setActivityResumeSwap] = useState<import('../../shared/types').PendingSwap | null>(null)
	const handleViewActivity = useCallback((chainId: string) => {
		setActivityDefaultChain(chainId)
		setShowActivityPage(true)
	}, [])
	// Listen for the global event dispatched by ActivityTracker's panel
	useEffect(() => {
		const handler = () => { setActivityDefaultChain(''); setShowActivityPage(true) }
		window.addEventListener('keepkey-open-activity', handler)
		return () => window.removeEventListener('keepkey-open-activity', handler)
	}, [])
	const [drilledChainId, setDrilledChainId] = useState<string | null>(null)
	const [swapDialogChain, setSwapDialogChain] = useState<ChainDef | null>(null)
	const openChainPage = useCallback((chain: ChainDef, action?: "send" | "receive" | "swap" | "privacy", token?: TokenBalance) => {
		// Watch-only mode views a non-connected wallet's cached balances.
		// Any signing action would build the tx against the live USB device
		// using THIS wallet's balances — a wrong-balance signing foot-gun.
		// Demote signing actions to Receive (or no-op for swap, which doesn't
		// land on the AssetPage shell).
		if (watchOnly && (action === "send" || action === "swap" || action === "privacy")) {
			if (action === "swap") return
			action = "receive"
		}
		// Swap routes directly to SwapDialog — skip the AssetPage shell that
		// would otherwise show the Receive view underneath.
		if (action === "swap") {
			setSwapDialogChain(chain)
			return
		}
		setSelectedChainAction(action)
		setSelectedChainInitialToken(token)
		setSelectedChain(chain)
	}, [watchOnly])
	const [balances, setBalances] = useState<Map<string, ChainBalance>>(new Map())
	const balancesRef = useRef(balances)
	useEffect(() => { balancesRef.current = balances }, [balances])
	const [balanceReconciliations, setBalanceReconciliations] = useState<BalanceReconciliation[]>([])
	const balanceReconciliationsRef = useRef<BalanceReconciliation[]>([])
	const externalDestinationTxidsRef = useRef(new Set<string>())
	const completedReconciliationTxidsRef = useRef(new Set<string>())
	const commitBalanceReconciliations = useCallback((
		update: BalanceReconciliation[] | ((current: BalanceReconciliation[]) => BalanceReconciliation[]),
	) => {
		const next = typeof update === 'function' ? update(balanceReconciliationsRef.current) : update
		balanceReconciliationsRef.current = next
		setBalanceReconciliations(next)
	}, [])
	// Per-account (BTC) and per-address (EVM) balances for the sidebar account drop-down.
	// The Bun side already derives + tracks these; we only render what's already there.
	const { btcAccounts: btcAccountSet, selectXpub: btcSelectXpub } = useBtcAccounts()
	const { evmAddresses: evmAddressSet, selectIndex: evmSelectIndex } = useEvmAddresses()
	const [loadingBalances, setLoadingBalances] = useState(false)
	const [initialLoaded, setInitialLoaded] = useState(false)
	const [activeSliceIndex, setActiveSliceIndex] = useState<number | null>(0)
	const [customChainDefs, setCustomChainDefs] = useState<ChainDef[]>([])
	const [showAddChain, setShowAddChain] = useState(false)
	const [showReports, setShowReports] = useState(false)
	const [showAudit, setShowAudit] = useState(false)
	const [zcashEnabled, setZcashEnabled] = useState(false)
	const [moneroEnabled, setMoneroEnabled] = useState(false)
	const [hiveEnabled, setHiveEnabled] = useState(false)
	// Networks turned off in the network picker: not loaded, not shown, not totalled.
	const [disabledNetworks, setDisabledNetworks] = useState<string[]>([])
	// One-time passphrase/hidden-wallet intro. `passphraseIntroSeen` starts true so
	// the dialog never flashes before settings load; refreshFeatureFlags sets the
	// real value. `introDismissed` suppresses it for the rest of this session.
	const [passphraseIntroSeen, setPassphraseIntroSeen] = useState(true)
	const [introDismissed, setIntroDismissed] = useState(false)
	const [pioneerError, setPioneerError] = useState<PioneerError | null>(null)
	const [portfolioFault, setPortfolioFault] = useState<PortfolioFault | null>(null)
	const [streamStatus, setStreamStatus] = useState<{ connected: boolean; watching: number } | null>(null)
	const [cacheUpdatedAt, setCacheUpdatedAt] = useState<number | null>(null)
	const [hasEverRefreshed, setHasEverRefreshed] = useState(false)
	const [clockNow, setClockNow] = useState(Date.now)
	const cacheUpdatedAtRef = useRef(cacheUpdatedAt)
	cacheUpdatedAtRef.current = cacheUpdatedAt
	const visibleChainIdsRef = useRef<string[]>([])
	const balanceActivityRef = useRef(new Set<string>())
	const [visibilityMap, setVisibilityMap] = useState<Record<string, TokenVisibilityStatus>>({})
	const [activeSwaps, setActiveSwaps] = useState<PendingSwap[]>([])
	const dismissedSwapTxids = useRef<Set<string>>((() => {
		try {
			const stored = localStorage.getItem('kk-dismissed-swaps')
			const parsed = stored ? JSON.parse(stored) : []
			return new Set<string>(Array.isArray(parsed) ? parsed.filter((x: unknown) => typeof x === 'string') : [])
		} catch { return new Set<string>() }
	})())
	const refreshGenRef = useRef(0)
	const loadingBalancesRef = useRef(false)
	// Last time a live balance refresh was attempted — drives the window-focus
	// re-fetch (skip if recently refreshed) and degraded-chain backoff retries.
	// Seed with mount time so an immediate focus round-trip after loading cached
	// balances doesn't read as "idle > 5 min" and force a refresh on startup.
	const lastFetchAttemptRef = useRef(Date.now())
	// Records when each chain's balance was last set via a single-chain balance-updated event.
	// Used by full refreshes to skip chains that received a fresher per-chain update while
	// the bulk request was in-flight (prevents old getBalances response from overwriting newer data).
	const chainLastUpdatedRef = useRef(new Map<string, number>())
	// Cache reads may return after a newer balance read, push, or wallet purge.
	// Use revisions rather than wall time so same-millisecond updates still win.
	const balanceSnapshotRevisionRef = useRef(0)
	const chainSnapshotRevisionRef = useRef(new Map<string, number>())
	const cacheScopeRevisionRef = useRef(0)

	// Capture a destination baseline as soon as a swap is broadcast. This must
	// happen before any post-transaction portfolio refresh can replace the
	// source-chain row with an indexer snapshot that does not contain the output.
	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<SwapExecutionBalanceDetail>).detail
			if (!detail?.txid) return
			if (detail.isWalletDestination === false) {
				externalDestinationTxidsRef.current.add(detail.txid)
				return
			}
			const record = beginSwapBalanceReconciliation(detail, balancesRef.current)
			if (!record) return
			commitBalanceReconciliations(current => [
				...current.filter(item => item.txid !== record.txid),
				record,
			])
		}
		window.addEventListener('keepkey-swap-executed', handler)
		return () => window.removeEventListener('keepkey-swap-executed', handler)
	}, [commitBalanceReconciliations])

	// Fetch pending swaps on mount and keep them live via swap-update messages.
	// Non-terminal swaps mean funds are in-flight — we surface a banner so the
	// user knows their balance isn't missing, it's in a swap.
	useEffect(() => {
		const TERMINAL = new Set(['completed', 'failed', 'refunded'])
		rpcRequest<PendingSwap[]>('getPendingSwaps', undefined, 5000)
			.then(r => { if (r) setActiveSwaps(r.filter(s => !TERMINAL.has(s.status) && !dismissedSwapTxids.current.has(s.txid))) })
			.catch(() => {})
		const unsub = onRpcMessage('swap-update', (update: SwapStatusUpdate) => {
			if (dismissedSwapTxids.current.has(update.txid)) return
			setActiveSwaps(prev => {
				const next = prev.filter(s => s.txid !== update.txid)
				if (!TERMINAL.has(update.status)) {
					const existing = prev.find(s => s.txid === update.txid)
					if (existing) {
						next.push({ ...existing, ...update })
					} else {
						// New swap started after mount — fetch full details
						rpcRequest<PendingSwap[]>('getPendingSwaps', undefined, 5000)
							.then(r => { if (r) setActiveSwaps(r.filter(s => !TERMINAL.has(s.status) && !dismissedSwapTxids.current.has(s.txid))) })
							.catch(() => {})
					}
				}
				return next
			})
		})
		return unsub
	}, [])

	const pioneerErrorFirstSeenRef = useRef<number | null>(null)
	const pioneerErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const hasUsableBalanceSnapshot = [...balances.values()].some(usableDashboardBalance)
	const recoverBalanceFaults = useCallback((ids: string[]) => {
		if (ids.length) setPortfolioFault(current => recoverDashboardPortfolioFault(current, ids, [...CHAINS, ...customChainDefs]))
	}, [customChainDefs])
	useEffect(() => {
		const timer = setInterval(() => setClockNow(Date.now()), 60_000)
		return () => clearInterval(timer)
	}, [])

	const clearPioneerError = useCallback(() => {
		pioneerErrorFirstSeenRef.current = null
		if (pioneerErrorTimerRef.current) {
			clearTimeout(pioneerErrorTimerRef.current)
			pioneerErrorTimerRef.current = null
		}
		setPioneerError(null)
	}, [])

	// A previous device-admission failure may have been shown as an outage.
	// Remove only that local error; a real provider failure must stay visible.
	const clearLocalPioneerError = useCallback(() => {
		setPioneerError(current => isLocalDeviceAccessError(current) ? null : current)
	}, [])

	const stagePioneerError = useCallback((error: PioneerError) => {
		if (isLocalDeviceAccessError(error)) {
			clearLocalPioneerError()
			return
		}
		if (!hasUsableBalanceSnapshot) {
			pioneerErrorFirstSeenRef.current = Date.now()
			if (pioneerErrorTimerRef.current) {
				clearTimeout(pioneerErrorTimerRef.current)
				pioneerErrorTimerRef.current = null
			}
			setPioneerError(error)
			return
		}
		if (!pioneerErrorFirstSeenRef.current) pioneerErrorFirstSeenRef.current = Date.now()
		const elapsed = Date.now() - pioneerErrorFirstSeenRef.current
		if (elapsed >= PIONEER_ERROR_GRACE_MS) {
			setPioneerError(error)
			return
		}
		if (!pioneerErrorTimerRef.current) {
			pioneerErrorTimerRef.current = setTimeout(() => {
				pioneerErrorTimerRef.current = null
				setPioneerError(error)
			}, PIONEER_ERROR_GRACE_MS - elapsed)
		}
	}, [hasUsableBalanceSnapshot, clearLocalPioneerError])

	useEffect(() => {
		return () => {
			if (pioneerErrorTimerRef.current) clearTimeout(pioneerErrorTimerRef.current)
		}
	}, [])

	// Publish balances to the command bus so out-of-tree consumers
	// (CommandPalette) can render token results without us having to lift
	// balances state up to App. Clear on unmount so stale balances from a
	// previous wallet session don't persist after disconnect.
	useEffect(() => {
		publishBalances(balances)
	}, [balances])
	useEffect(() => {
		return () => { clearBalances() }
	}, [])

	// Subscribe to imperative vault commands from CommandPalette (⌘K). These
	// drive the existing drill/open behavior without exposing Dashboard's
	// internal state to App.
	useEffect(() => {
		return subscribeVaultCommand((cmd) => {
			if (cmd.type === "open-chain") {
				setDrilledChainId(cmd.chainId)
				return
			}
			if (cmd.type === "open-token") {
				const chain = [...CHAINS, ...customChainDefs].find(c => c.id === cmd.chainId)
				if (!chain) return
				setDrilledChainId(cmd.chainId)
				const bal = balances.get(cmd.chainId)
				const token = bal?.tokens?.find(tk => tk.caip === cmd.tokenCaip)
				if (token) openChainPage(chain, undefined, token)
			}
		})
	}, [customChainDefs, balances, openChainPage])

	// Load token visibility overrides (for spam filtering). Refetch on
	// `token-visibility-changed` push so a "mark as scam" action in
	// AssetPage immediately removes the spam USD from the dashboard total
	// (and a "mark as safe" puts it back). Without this subscription, the
	// initial on-mount snapshot would persist and the dashboard would keep
	// showing the spam balance until full reload.
	useEffect(() => {
		const refetch = () => {
			rpcRequest<Record<string, TokenVisibilityStatus>>('getTokenVisibilityMap', undefined, 5000)
				.then(setVisibilityMap)
				.catch(() => {})
		}
		refetch()
		return onRpcMessage('token-visibility-changed', refetch)
	}, [])

	// Load feature flags (re-check when settings change). A failed read is retried instead of leaving Zcash, Hive and
	// Monero hidden until something else changes (audit v6 H10).
	const refreshFeatureFlags = useAppSettingsLoader((s: AppSettings) => {
		setZcashEnabled(s.zcashPrivacyEnabled)
		setMoneroEnabled(s.moneroEnabled)
		setHiveEnabled(s.hiveEnabled)
		setDisabledNetworks(s.disabledNetworks)
		setPassphraseIntroSeen(s.passphraseIntroShown)
	})

	// Zcash/Hive are derived from the connected device's firmware — refetch when
	// the reported version changes, not just on mount.
	useEffect(() => { refreshFeatureFlags() }, [refreshFeatureFlags, firmwareVersion])

	useEffect(() => {
		window.addEventListener('keepkey-settings-changed', refreshFeatureFlags)
		return () => window.removeEventListener('keepkey-settings-changed', refreshFeatureFlags)
	}, [refreshFeatureFlags])

	// Listen for Pioneer faults from backend. severity distinguishes a hard
	// failure (server unreachable → blocking error banner) from a soft fault
	// (some chains degraded/stale, balances still shown → dismissable warning).
	useEffect(() => {
		return onRpcMessage("pioneer-error", (payload) => {
			const p = payload as PioneerError & Partial<PortfolioFault> & { severity?: 'error' | 'warning' | 'none'; checkedChainIds?: string[]; fullSnapshot?: boolean }
			if (isLocalDeviceAccessError(p)) {
				clearLocalPioneerError()
				return
			}
			if (p.severity === 'none') {
				setPortfolioFault(current => mergeDashboardPortfolioFault(current, { ...p, severity: 'none' }, [...CHAINS, ...customChainDefs]))
				return
			}
			if (p.severity === 'warning') {
				setPortfolioFault(current => mergeDashboardPortfolioFault(current, { ...p, severity: 'warning' }, [...CHAINS, ...customChainDefs]))
				return
			}
			// Hard error supersedes any soft-fault banner.
			setPortfolioFault(null)
			// Boundary guard: message is rendered as a React child, and a non-string
			// payload (e.g. a {code, message} JSON-RPC error) would crash the tree.
			const message = typeof p.message === 'string' ? p.message : JSON.stringify(p.message)
			if (typeof p.message !== 'string') console.error('[Dashboard] pioneer-error carried non-string message:', p.message)
			stagePioneerError({ message, url: p.url, status: p.status, statusCode: p.statusCode })
		})
	}, [stagePioneerError, clearLocalPioneerError, customChainDefs])

	// Load custom chains on mount and register their explorer links
	useEffect(() => {
		rpcRequest<CustomChain[]>('getCustomChains', undefined, 5000)
			.then(chains => {
				setCustomChainDefs(chains.map(customChainToChainDef))
				for (const c of chains) {
					if (c.explorerAddressLink || c.explorerTxLink) {
						registerCustomAsset(`eip155:${c.chainId}/slip44:60`, {
							symbol: c.symbol, name: c.name,
							explorer: c.explorerUrl,
							explorerAddressLink: c.explorerAddressLink,
							explorerTxLink: c.explorerTxLink,
						})
					}
				}
			})
			.catch(() => {})
	}, [])

	// On mount: load cached balances ONLY (no live fetch — saves API credits)
	// When forceRefresh (e.g. new seed after OOB setup), skip stale cache entirely.
	useEffect(() => {
		let cancelled = false
		const cacheScope = cacheScopeRevisionRef.current
		const requestedSnapshotRevision = balanceSnapshotRevisionRef.current

		async function loadCached() {
			let needsAutoRefresh = false
			let autoRefreshReason: ProviderRefreshReason = 'wallet-open'

			if (watchOnly) {
				try {
					const result = await rpcRequest<ChainBalance[] | null>('getWatchOnlyBalances', watchOnlyDeviceId ? { deviceId: watchOnlyDeviceId } : undefined, 5000)
					if (!cancelled && result && result.length > 0) {
						const map = new Map<string, ChainBalance>()
						for (const b of result) map.set(b.chainId, b)
						setBalances(map)
						// Cached rows: show the oldest row's age, never present them as current.
						clearLocalPioneerError()
						setCacheUpdatedAt(dashboardBalanceUpdatedAt(result))
					}
				} catch { /* watch-only cache unavailable */ }
				if (!cancelled) { setInitialLoaded(true); onLoaded?.() }
				return
			}

			// New seed: cache belongs to the old seed — skip it
			if (!forceRefresh) {
				try {
					const cached = await rpcRequest<{ balances: ChainBalance[]; updatedAt: number; staleReasons?: string[] } | null>('getCachedBalances', undefined, 3000)
					if (!cancelled && cacheScope === cacheScopeRevisionRef.current && cached && cached.balances.length > 0) {
						autoRefreshReason = 'automatic'
						setBalances(current => {
							const map = new Map(current)
							for (const b of cached.balances) {
								if ((chainSnapshotRevisionRef.current.get(b.chainId) ?? 0) > requestedSnapshotRevision) continue
								const merged = mergeTrustedBalanceSnapshot(map.get(b.chainId), b, false)
								if (merged) map.set(b.chainId, merged)
							}
							balancesRef.current = map
							return map
						})
						setCacheUpdatedAt(cached.updatedAt > 0 ? cached.updatedAt : null)
						for (const reason of cached.staleReasons ?? []) {
							if (reason.startsWith('tx_after_cache:')) for (const id of reason.slice('tx_after_cache:'.length).split(',')) balanceActivityRef.current.add(id)
						}
						clearLocalPioneerError()
						console.log(`[Dashboard] Cache hit: ${cached.balances.length} chains, $${cached.balances.reduce((s, b) => s + (b.balanceUsd || 0), 0).toFixed(2)}, age: ${formatTimeAgo(cached.updatedAt, t)}`)
						// Missing structure alone does not invalidate recent figures.
						// Known activity must still bypass this quiet window, even if its
						// affected chain has no cached row yet.
						const hasKnownActivity = cached.staleReasons?.some(reason => reason.startsWith('tx_after_cache:')) ?? false
						needsAutoRefresh = hasKnownActivity || !dashboardCacheIsQuiet(cached.balances, cached.balances.map(row => row.chainId), cached.updatedAt, balanceActivityRef.current)
					} else {
						// Empty cache — passphrase wallets intentionally skip DB writes,
						// and first-run devices also have no cache. Auto-refresh live.
						console.log('[Dashboard] Cache empty — will auto-refresh live balances')
						needsAutoRefresh = true
					}
				} catch {
					// A failed cache read cannot establish that this is a new wallet.
					autoRefreshReason = 'automatic'
					needsAutoRefresh = true
				}
			} else {
				console.log('[Dashboard] forceRefresh: skipping stale cache (new seed detected)')
			}

			if (!cancelled) {
				setInitialLoaded(true)
				onLoaded?.()
				// Only an empty first-wallet cache opts into the wallet-open policy.
				if (needsAutoRefresh) refreshBalances(false, [], false, autoRefreshReason)
			}
		}

		loadCached()
		return () => { cancelled = true }
	}, [watchOnly, watchOnlyDeviceId, forceRefresh])

	// One-shot price refresh: update cached USD values with fresh market prices on load/navigate.
	// Does NOT re-fetch balances from Pioneer — only reprices existing cached amounts.
	const priceRefreshedRef = useRef(false)
	useEffect(() => {
		if (!initialLoaded || balances.size === 0 || watchOnly || loadingBalances) return
		if (priceRefreshedRef.current) return
		priceRefreshedRef.current = true

		const allChains = [...CHAINS, ...customChainDefs].filter(c => !c.hidden)
		const chainsWithBalance = allChains.filter(c => {
			const bal = balances.get(c.id)
			return bal && parseFloat(bal.balance || '0') > 0
		})
		if (chainsWithBalance.length === 0) return
		const caips = chainsWithBalance.map(c => c.caip).filter(Boolean)
		if (caips.length === 0) return

		let cancelled = false
		rpcRequest<any>('getMarketData', { caips }, 15000)
			.then(resp => {
				if (cancelled) return
				// resp.data is an array of USD prices in the same order as caips
				const prices: number[] = resp?.data || (Array.isArray(resp) ? resp : [])
				if (prices.length !== caips.length) return

				setBalances(prev => {
					const next = new Map(prev)
					let changed = false
					for (let i = 0; i < chainsWithBalance.length; i++) {
						const chain = chainsWithBalance[i]
						const freshPrice = prices[i]
						if (!freshPrice || freshPrice <= 0) continue
						const bal = next.get(chain.id)
						if (!bal) continue
						const amount = parseFloat(bal.balance || '0')
						if (amount <= 0) continue
						const newNativeUsd = amount * freshPrice
						const tokenUsd = bal.tokens?.reduce((s, t) => s + (t.balanceUsd || 0), 0) || 0
						const updated = { ...bal, nativeBalanceUsd: newNativeUsd, balanceUsd: newNativeUsd + tokenUsd, fiatValueState: undefined }
						next.set(chain.id, updated)
						changed = true
					}
					return changed ? next : prev
				})
				console.log(`[Dashboard] Price refresh: ${prices.length} prices updated`)
			})
			.catch(() => { /* price refresh is best-effort */ })

		return () => { cancelled = true }
	}) // runs on every render but ref-gated to fire once

	// Manual refresh: fetch live data from Pioneer API
	// forceRefresh=true bypasses Pioneer's balance cache — only pass it on explicit user action
	// swapDestCaips: CAIP-19 ids of just-received swap outputs — forwarded so the
	// backend can verify token balances directly while portfolio indexers catch up.
	const refreshBalances = useCallback(async (forceRefresh = false, swapDestCaips: string[] = [], userInitiated = false, refreshReason: ProviderRefreshReason = userInitiated ? 'manual' : 'wallet-open') => {
		if (paidProviderRefreshOptions(refreshReason).providerRefreshPolicy === 'cache-only' && loadingBalancesRef.current) return
        if (forceRefresh && paidProviderRefreshOptions(refreshReason).providerRefreshPolicy === 'on-demand') void reloadVaultPortfolios(true)
		// Watch-only: no device, so re-fetch from Pioneer using cached addresses.
		if (watchOnly) {
			if (loadingBalancesRef.current) return
			loadingBalancesRef.current = true
			setLoadingBalances(true)
			try {
				const result = await rpcRequest<ChainBalance[] | null>('refreshWatchOnlyBalances', { ...(watchOnlyDeviceId ? { deviceId: watchOnlyDeviceId } : {}), refreshReason }, 200000)
				if (result) {
					setBalances(prev => {
						const map = new Map(prev)
						for (const b of result) {
							if (shouldReplaceBalanceSnapshot(map.get(b.chainId), b, false)) map.set(b.chainId, b)
						}
						balancesRef.current = map
						return map
					})
					// A chain that failed comes back as its cached row (syncState 'stale'): keep its age,
					// and when nothing refreshed say so instead of "just now".
					setCacheUpdatedAt(dashboardBalanceUpdatedAt(result))
					setHasEverRefreshed(true)
					const confirmed = result.filter(confirmedDashboardBalance)
					recoverBalanceFaults(confirmed.map(row => row.chainId))
					if (confirmed.length) clearPioneerError()
					else clearLocalPioneerError()
				}
			} catch (e: any) {
				const message = e?.message || 'Unable to refresh balances'
				console.warn('[Dashboard] refreshWatchOnlyBalances failed:', message)
				stagePioneerError({ message, url: 'the configured balance server', status: e?.status, statusCode: e?.statusCode })
			} finally {
				loadingBalancesRef.current = false
				setLoadingBalances(false)
			}
			return
		}
		// Non-forced calls yield to any in-progress refresh (avoids non-forced swap-complete
		// poll superseding an already-running forced user refresh).
		if (!forceRefresh && loadingBalancesRef.current) return
		// Generation counter: discard responses from older concurrent full refreshes.
		const gen = ++refreshGenRef.current
		const refreshStartedAt = Date.now()
		lastFetchAttemptRef.current = refreshStartedAt
		loadingBalancesRef.current = true
		setLoadingBalances(true)

		try {
			const params = { forceRefresh, refreshReason, ...(swapDestCaips.length ? { swapDestCaips } : {}), ...(userInitiated ? { userInitiated } : {}) }
			// A pressed refresh really scans: it waits out a busy KeepKey quietly
			// instead of returning at once with nothing new (owner rule: busy = wait).
			// A background refresh gives up and keeps the cached balances, unless
			// there are none (new KeepKey, switched KeepKey, purged wallet): then it
			// waits too, or the user would have to press Refresh to see anything.
			const waitWhileBusy = userInitiated || balancesRef.current.size === 0
			const result = await rpcRequest<ChainBalance[]>('getBalances', params, 200000,
				waitWhileBusy ? () => gen === refreshGenRef.current : () => false)
			if (result && gen === refreshGenRef.current) {
				const tokenTotal = result.reduce((n, b) => n + (b.tokens?.length || 0), 0)
				const balTotal = result.reduce((n, b) => n + (b.balanceUsd || 0), 0)
				console.log(`[Dashboard] Live: ${result.length} chains, ${tokenTotal} tokens, $${balTotal.toFixed(2)}`)
				// DEBUG: dump token data that arrived via RPC
				for (const b of result) {
					if (b.tokens && b.tokens.length > 0) {
						console.log(`[Dashboard:rpc-tokens] ${b.chainId}: ${b.tokens.length} tokens`)
						for (const t of b.tokens.slice(0, 3)) {
							console.log(`  ${t.symbol}: balanceUsd=${t.balanceUsd}, priceUsd=${t.priceUsd}, balance=${t.balance}, caip=${t.caip?.substring(0, 40)}`)
						}
					}
				}
				const reconciled = observeBalanceRefresh(balanceReconciliationsRef.current, result)
				const protectedChains = protectedBalanceChainIds(reconciled)
				commitBalanceReconciliations(reconciled)
				// Merge only trusted rows. Stale/degraded data remains available to
				// explain the fault, but never replaces a last-known-good snapshot.
				// A swap destination stays protected until its output is confirmed.
				setBalances(prev => {
					const map = new Map(prev)
					for (const b of result) {
						if ((chainLastUpdatedRef.current.get(b.chainId) ?? 0) > refreshStartedAt) continue
						const merged = mergeTrustedBalanceSnapshot(
							map.get(b.chainId),
							b,
							protectedChains.has(b.chainId),
						)
						if (merged) {
							map.set(b.chainId, merged)
							if (b.syncState !== 'stale' && b.syncState !== 'degraded') {
								chainSnapshotRevisionRef.current.set(b.chainId, ++balanceSnapshotRevisionRef.current)
							}
						}
					}
					balancesRef.current = map
					return map
				})
				const confirmed = result.filter(confirmedDashboardBalance)
				for (const row of confirmed) balanceActivityRef.current.delete(row.chainId)
				recoverBalanceFaults(confirmed.map(row => row.chainId))
				if (confirmed.length) {
					const updatedAt = dashboardBalanceUpdatedAt(result)
					if (updatedAt !== null) setCacheUpdatedAt(updatedAt)
					setHasEverRefreshed(true)
					clearPioneerError()
				} else {
					// Device contention can return the scoped RAM snapshot. It is
					// useful data, but neither a new balance check nor proof that a
					// previous provider failure recovered.
					clearLocalPioneerError()
				}
			}
		} catch (e: any) {
			if (gen === refreshGenRef.current) {
				const message = e?.message || 'Unable to refresh balances'
				console.warn('[Dashboard] getBalances failed:', message)
				stagePioneerError({ message, url: 'the configured balance server', status: e?.status, statusCode: e?.statusCode })
			}
		}

		if (gen === refreshGenRef.current) {
			loadingBalancesRef.current = false
			setLoadingBalances(false)
		}
	}, [watchOnly, watchOnlyDeviceId, clearPioneerError, clearLocalPioneerError, stagePioneerError, commitBalanceReconciliations, reloadVaultPortfolios, recoverBalanceFaults])

	// Phase 2 trigger — window focus: catch long idle periods. If the last live
	// fetch is older than 5 min, force-refresh on return to the window.
	useEffect(() => {
		if (watchOnly) return
		const onFocus = () => {
			if (dashboardCacheIsQuiet([...balancesRef.current.values()], visibleChainIdsRef.current, cacheUpdatedAtRef.current, balanceActivityRef.current)) return
			const AGE_BEFORE_REFETCH_MS = 5 * 60 * 1000
			if (Date.now() - lastFetchAttemptRef.current > AGE_BEFORE_REFETCH_MS) {
				refreshBalances(true, [], false, 'focus')
			}
		}
		window.addEventListener('focus', onFocus)
		return () => window.removeEventListener('focus', onFocus)
	}, [watchOnly, refreshBalances])

	// Explicit balance refresh (e.g. right after a self-host node is connected, so
	// balances re-fetch from the node instead of waiting for the next poll).
	useEffect(() => {
		const onRefresh = () => { if (!watchOnly) refreshBalances(true, [], false, 'manual') }
		window.addEventListener('keepkey-refresh-balances', onRefresh)
		return () => window.removeEventListener('keepkey-refresh-balances', onRefresh)
	}, [watchOnly, refreshBalances])

	// Auto-refresh balances when Zcash feature flag is enabled mid-session
	const prevZcashRef = useRef(zcashEnabled)
	useEffect(() => {
		const becameEnabled = zcashEnabled && !prevZcashRef.current
		if (becameEnabled && !loadingBalances) {
			console.log('[Dashboard] Zcash enabled — refreshing balances')
			refreshBalances()
			prevZcashRef.current = true
		} else if (!zcashEnabled) {
			prevZcashRef.current = false
		}
	}, [zcashEnabled, refreshBalances, loadingBalances])

	// A network turned back on has no balances yet — load them.
	const prevDisabledRef = useRef(disabledNetworks)
	useEffect(() => {
		const turnedOn = prevDisabledRef.current.some(id => !disabledNetworks.includes(id))
		if (turnedOn && loadingBalances) return // retried when the running load ends
		prevDisabledRef.current = disabledNetworks
		if (turnedOn) refreshBalances()
	}, [disabledNetworks, refreshBalances, loadingBalances])

	// Auto-refresh balances when Hive feature flag is enabled mid-session
	const prevHiveRef = useRef(hiveEnabled)
	useEffect(() => {
		const becameEnabled = hiveEnabled && !prevHiveRef.current
		if (becameEnabled && !loadingBalances) {
			console.log('[Dashboard] Hive enabled — refreshing balances')
			refreshBalances()
			prevHiveRef.current = true
		} else if (!hiveEnabled) {
			prevHiveRef.current = false
		}
	}, [hiveEnabled, refreshBalances, loadingBalances])

	// Auto-refresh after new seed (OOB setup) — one-shot, then clear the flag
	useEffect(() => {
		if (forceRefresh && initialLoaded && !hasEverRefreshed && !loadingBalances) {
			console.log('[Dashboard] New seed detected — auto-refreshing balances (one-shot)')
			refreshBalances(true)
			onForceRefreshConsumed?.()
		}
	}, [forceRefresh, initialLoaded, hasEverRefreshed, loadingBalances, refreshBalances, onForceRefreshConsumed])

	// A protocol can report terminal before its portfolio index has observed the
	// output. Keep the reconciliation banner and last trusted chain snapshot
	// until a confirmed response (or direct token RPC check) proves the asset.
	useEffect(() => {
		const timers = new Set<ReturnType<typeof setTimeout>>()
		const reconcileSwap = (swap: PendingSwap) => {
			if (swap?.status !== 'completed' && swap?.status !== 'refunded' && swap?.status !== 'failed') return
			if (!swap?.txid || completedReconciliationTxidsRef.current.has(swap.txid)) return
			completedReconciliationTxidsRef.current.add(swap.txid)
			if (swap.status === 'failed') {
				commitBalanceReconciliations(current =>
					reconcileTerminalSwapBalance(current, swap, balancesRef.current),
				)
				externalDestinationTxidsRef.current.delete(swap.txid)
				console.log(`[Dashboard] Swap failed — released balance reconciliation for ${swap.txid}`)
				return
			}
			const externalDestination = externalDestinationTxidsRef.current.has(swap.txid)
			if (!externalDestination) {
				commitBalanceReconciliations(current =>
					reconcileTerminalSwapBalance(current, swap, balancesRef.current),
				)
			}
			const reconcileCaip = swap.status === 'refunded' ? swap.fromCaip : swap.toCaip
			const assets = reconcileCaip ? [reconcileCaip] : []
			console.log(`[Dashboard] Swap terminal — reconciling ${reconcileCaip || swap.toChainId}`)
			// One paid read: the gateway serves 'swap-reconcile' from cache only, so every EVM chain came back
			// degraded, and a degraded chain is never proof the funds arrived. The retries below stay cache-only.
			refreshBalances(true, assets, false, 'manual')
			for (const delay of [30_000, 90_000]) {
				const timer = setTimeout(() => {
					timers.delete(timer)
					refreshBalances(true, assets, false, 'swap-reconcile')
				}, delay)
				timers.add(timer)
			}
		}
		const handler = (e: Event) => {
			const detail = (e as CustomEvent<PendingSwap & { swap?: PendingSwap }>).detail
			reconcileSwap(detail?.swap || detail)
		}
		const unsubscribe = onRpcMessage('swap-complete', reconcileSwap)
		window.addEventListener('keepkey-swap-completed', handler)
		return () => {
			unsubscribe()
			window.removeEventListener('keepkey-swap-completed', handler)
			for (const timer of timers) clearTimeout(timer)
		}
	}, [refreshBalances, commitBalanceReconciliations])

	// Expire reconciliation protection at its wall-clock deadline even if every
	// balance refresh fails or a refresh is still active. Network state must not
	// control the 15-minute UI/protection ceiling.
	useEffect(() => {
		const waiting = balanceReconciliations.filter(item => item.terminal && !item.observed && !item.expired)
		if (waiting.length === 0) return
		const nextDeadline = Math.min(...waiting.map(
			item => (item.completedAt ?? item.startedAt) + RECONCILIATION_CEILING_MS,
		))
		const timer = setTimeout(() => {
			commitBalanceReconciliations(current => expireBalanceReconciliations(current))
		}, Math.max(0, nextDeadline - Date.now()) + 1)
		return () => clearTimeout(timer)
	}, [balanceReconciliations, commitBalanceReconciliations])

	// Keep retrying at a low cadence if a terminal swap is still waiting on a
	// trusted balance response after the eager 0/30/90-second refreshes.
	useEffect(() => {
		const waiting = balanceReconciliations.filter(item => item.terminal && !item.observed && !item.expired)
		if (watchOnly || waiting.length === 0) return
		const timer = setInterval(() => {
			if (!loadingBalancesRef.current) {
				refreshBalances(true, waiting.flatMap(item => item.assetCaip ? [item.assetCaip] : []), false, 'swap-reconcile')
			}
		}, 120_000)
		return () => clearInterval(timer)
	}, [balanceReconciliations, watchOnly, refreshBalances])


	// SSE stream status updates from backend
	useEffect(() => {
		return onRpcMessage("stream-status", (s) => setStreamStatus(s))
	}, [])

	// A scheduled post-tx Orchard rescan finished — re-pull the zcash row so
	// spent notes / new outputs reconcile without user action. getBalance
	// pushes 'balance-updated' itself, which the handler below merges.
	useEffect(() => {
		return onRpcMessage("zcash-rescan-complete", () => {
			rpcRequest("getBalance", { chainId: "zcash" }).catch((e: any) =>
				console.warn("[zcash] post-rescan balance refresh failed:", e?.message))
		})
	}, [])

	// Live balance sync: merge single-chain updates from backend (e.g. AssetPage refresh)
	useEffect(() => {
		return onRpcMessage("balance-updated", (updated: ChainBalance) => {
			const receivedAt = Date.now()
			chainLastUpdatedRef.current.set(updated.chainId, receivedAt)
			chainSnapshotRevisionRef.current.set(updated.chainId, ++balanceSnapshotRevisionRef.current)
			const reconciled = observeBalanceRefresh(balanceReconciliationsRef.current, [updated])
			const protectedChains = protectedBalanceChainIds(reconciled)
			commitBalanceReconciliations(reconciled)
			setBalances(prev => {
				const merged = mergeTrustedBalanceSnapshot(
					prev.get(updated.chainId),
					updated,
					protectedChains.has(updated.chainId),
				)
				if (!merged) return prev
				const old = prev.get(updated.chainId)
				const newUsd = merged.balanceUsd ?? 0
				// Cha-ching when an amount increased (coin or token) — not when a
				// price tick raised the USD value.
				if (old && newUsd > 0 && amountIncreased(old, merged)) {
					playChaChing()
				}
				const next = new Map(prev)
				next.set(updated.chainId, merged)
				balancesRef.current = next
				return next
			})
			if (confirmedDashboardBalance(updated)) {
				balanceActivityRef.current.delete(updated.chainId)
				recoverBalanceFaults([updated.chainId])
				if (updated.updatedAt && updated.updatedAt <= receivedAt) setCacheUpdatedAt(updated.updatedAt)
			}
			clearLocalPioneerError()
		})
	}, [commitBalanceReconciliations, clearLocalPioneerError, recoverBalanceFaults])

	// A broadcast or swap settlement made this chain's figure out of date: it
	// stays shown, but no longer as synced, until a confirmed read replaces it (audit v4 H3).
	useEffect(() => onRpcMessage("balance-stale", ({ chainId }: { chainId: string }) => {
		balanceActivityRef.current.add(chainId)
		setBalances(prev => {
			const row = prev.get(chainId)
			if (!row || row.txPending || row.syncState === 'degraded') return prev
			const next = new Map(prev)
			next.set(chainId, { ...row, syncState: 'stale', txPending: true })
			balancesRef.current = next
			return next
		})
	}), [])

	// Seed-staleness purge: the backend detected the wallet data belonged to a
	// DIFFERENT seed than the device (passphrase toggle, hidden↔standard
	// transition, cached-passphrase reconnect) and dropped it. Clear the
	// displayed balances immediately — rendering the previous wallet's funds is
	// the bug — then pull fresh data.
	useEffect(() => {
		return onRpcMessage("wallet-data-purged", ({ reason }: { reason: string }) => {
			console.warn(`[Dashboard] Wallet data purged (${reason}) — clearing displayed balances`)
			cacheScopeRevisionRef.current++
			chainSnapshotRevisionRef.current.clear()
			chainLastUpdatedRef.current.clear()
			balanceActivityRef.current.clear()
			setPortfolioFault(null)
			setCacheUpdatedAt(null)
			setHasEverRefreshed(false)
			clearPioneerError()
			commitBalanceReconciliations([])
			externalDestinationTxidsRef.current.clear()
			completedReconciliationTxidsRef.current.clear()
			balancesRef.current = new Map()
			setBalances(new Map())
			// If a fetch is already in flight it self-heals (the purge ran at its
			// start, before any derivation) and its result repopulates the cleared
			// map. Otherwise force-refresh now.
			if (!loadingBalancesRef.current) refreshBalances(true, [], false, 'wallet-open')
		})
	}, [refreshBalances, commitBalanceReconciliations, clearPioneerError])

	const cleanBalanceUsd = useMemo(() => {
		const overrides = new Map(
			Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const),
		)
		const result = new Map<string, { usd: number; cleanTokenCount: number }>()
		for (const [chainId, bal] of balances) {
			// Honor the Hive feature flag — stale Hive rows in the map must not count toward totals
			if (chainId === 'hive' && !hiveEnabled) continue
			if (disabledNetworks.includes(chainId)) continue
			if (bal.tokens && bal.tokens.length > 0) {
				const { clean } = categorizeTokens(bal.tokens, overrides)
				const spamUsd = (bal.tokens.length - clean.length) > 0
					? bal.tokens.reduce((s, t) => s + (t.balanceUsd || 0), 0) - clean.reduce((s, t) => s + (t.balanceUsd || 0), 0)
					: 0
				result.set(chainId, {
					usd: (bal.balanceUsd || 0) - spamUsd,
					cleanTokenCount: clean.length,
				})
			} else {
				result.set(chainId, { usd: bal.balanceUsd || 0, cleanTokenCount: 0 })
			}
		}
		// Shared accounts affect portfolio valuation only. They never replace an
		// owner's native/token balances used to prepare a transaction.
		const seen = new Set<string>()
		for (const portfolio of vaultPortfolios) {
			const vault = portfolio.identity
			const key = vaultPortfolioAccountKey(vault)
			if (seen.has(key)) continue
			seen.add(key)
			if (!portfolio.includeInTotal || disabledNetworks.includes(vault.chainId)) continue
			const chain = CHAINS.find(c => c.id === vault.chainId && c.networkId === vault.networkId)
			if (!chain || (isBitcoinOnlyVariant(firmwareVariant) && chain.id !== 'bitcoin')) continue
			const walletAddress = balances.get(chain.id)?.address
			if (walletAddress && walletAddress.toLowerCase() === vault.address.toLowerCase()) continue
			if (portfolio.totalUsd === undefined || !Number.isFinite(portfolio.totalUsd)) continue
			const existing = result.get(chain.id) ?? { usd: 0, cleanTokenCount: 0 }
			result.set(chain.id, { ...existing, usd: existing.usd + portfolio.totalUsd })
		}
		return result
	}, [balances, visibilityMap, hiveEnabled, disabledNetworks, vaultPortfolios, firmwareVariant])

	const totalUsd = useMemo(() => Array.from(cleanBalanceUsd.values()).reduce((sum, b) => sum + b.usd, 0), [cleanBalanceUsd])

	const allChains = useMemo(() => [...CHAINS, ...customChainDefs], [customChainDefs])

	// Per-account scoping for drilled-view rendering. When an EVM account is
	// selected in the sidebar drop-down, the center chart, native ETH balance,
	// and token list should show ONLY that account's holdings — not the
	// chain-wide aggregate. Non-EVM chains and absent per-account data fall
	// back to the aggregate balance.
	const getEffectiveBalance = useCallback((chainId: string): ChainBalance | undefined => {
		const agg = balances.get(chainId)
		const chain = allChains.find(c => c.id === chainId)
		if (!chain || chain.chainFamily !== 'evm') return agg
		const selected = evmAddressSet.addresses.find(a => a.addressIndex === evmAddressSet.selectedIndex)
		if (!selected) return agg
		return selectedOwnerBalance(agg, selected.chainBalances?.[chainId], selected.address, evmAddressSet.addresses.length === 1)
	}, [balances, allChains, evmAddressSet])

	// Warm the browser-level image cache + hold live Image references so chain
	// and token logos don't visibly re-fetch when the user switches between
	// chains in the sidebar.
	useEffect(() => {
		const urls: (string | undefined)[] = []
		for (const chain of allChains) urls.push(getAssetIcon(chain.caip))
		for (const bal of balances.values()) {
			if (!bal.tokens) continue
			for (const tok of bal.tokens) urls.push(tok.icon || getAssetIcon(tok.caip))
		}
		preloadIcons(urls)
	}, [allChains, balances])

	const existingChainIds = useMemo(() => [
		...CHAINS.filter(c => c.chainFamily === 'evm' && c.chainId).map(c => Number(c.chainId)),
		...customChainDefs.filter(c => c.chainId).map(c => Number(c.chainId)),
	], [customChainDefs])

	const allChainsChartData = useMemo<DonutChartItem[]>(() => allChains
		.map((chain) => {
			const clean = cleanBalanceUsd.get(chain.id)
			return { name: chain.coin, value: clean?.usd || 0, color: chain.color, chainId: chain.id }
		})
		.filter((d) => d.value > 0)
		.sort((a, b) => b.value - a.value), [allChains, cleanBalanceUsd])

	// Token palette used for the drilled-chain donut so each slice reads as a
	// distinct color even though tokens don't carry a brand color of their own.
	const TOKEN_PALETTE = ['var(--gold)', 'var(--teal)', '#6c7be8', 'var(--rose)', 'var(--violet)', '#f0a85c', '#4eb591', '#4f7fc8']
	// DeFi positions are folded into the chain's balanceUsd, so the drilled
	// breakdowns must include them too or the slice sum won't reconcile with the
	// chain total. Distinct (cooler/purple) palette so protocol slices read apart
	// from native + wallet tokens.
	const DEFI_PALETTE = ['#7c5cff', 'var(--purple)', '#5b8def', '#43c1c9', '#b06ad6', '#6f86ff']

	const drilledChainTokensChartData = useMemo<DonutChartItem[]>(() => {
		if (!drilledChainId) return []
		const chain = allChains.find(c => c.id === drilledChainId)
		const bal = getEffectiveBalance(drilledChainId)
		if (!chain || !bal) return []
		const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
		const cleanTokens = bal.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
		const defiPositions = bal.defiPositions ?? []
		const cleanTokensUsd = cleanTokens.reduce((s, t) => s + (t.balanceUsd || 0), 0)
		const defiUsd = defiPositions.reduce((s, p) => s + (p.balanceUsd || 0), 0)
		const nativeUsd = bal.nativeBalanceUsd ?? Math.max(0, (bal.balanceUsd || 0) - cleanTokensUsd - defiUsd)
		const out: DonutChartItem[] = []
		if (nativeUsd > 0) {
			out.push({ name: chain.symbol, value: nativeUsd, color: chain.color })
		}
		cleanTokens
			.slice()
			.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))
			.forEach((tok, i) => {
				out.push({ name: tok.symbol, value: tok.balanceUsd ?? 0, color: TOKEN_PALETTE[i % TOKEN_PALETTE.length] })
			})
		// DeFi protocol slices — folded into balanceUsd, so include them or the
		// donut sum won't match the chain total.
		defiPositions
			.slice()
			.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))
			.forEach((p, i) => {
				out.push({ name: p.displayName || p.protocol || 'DeFi', value: p.balanceUsd ?? 0, color: DEFI_PALETTE[i % DEFI_PALETTE.length] })
			})
		return out.filter(d => d.value > 0)
	}, [drilledChainId, allChains, getEffectiveBalance, visibilityMap])

	// When drilled but no balance data yet, synthesise a single placeholder slice
	// so the donut always renders something for the selected chain.
	const drilledPlaceholder = useMemo<DonutChartItem[]>(() => {
		if (!drilledChainId || drilledChainTokensChartData.length > 0) return drilledChainTokensChartData
		const chain = allChains.find(c => c.id === drilledChainId)
		if (!chain) return []
		return [{ name: chain.symbol, value: 0, color: chain.color + '55' }]
	}, [drilledChainId, drilledChainTokensChartData, allChains])

	// Token-level breakdown for a chain — native asset plus each non-spam token —
	// as stacked-bar items. Shared by the stacked-bar view and the donut's
	// selected-slice breakdown.
	const buildChainTokenItems = (chain: ChainDef): StackedBarItem[] => {
		const bal = getEffectiveBalance(chain.id)
		const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
		const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
		const defiPositions = bal?.defiPositions ?? []
		const cleanTokensUsd = cleanTokens.reduce((s, t) => s + (t.balanceUsd ?? 0), 0)
		const defiUsd = defiPositions.reduce((s, p) => s + (p.balanceUsd ?? 0), 0)
		const nativeUsd = bal?.nativeBalanceUsd ?? Math.max(0, (bal?.balanceUsd ?? 0) - cleanTokensUsd - defiUsd)
		const arr: StackedBarItem[] = []
		if (nativeUsd > 0) arr.push({ id: `${chain.id}:native`, label: chain.symbol, color: chain.color, value: nativeUsd, onSelect: () => openChainPage(chain) })
		cleanTokens
			.slice()
			.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))
			.forEach((tok, i) => arr.push({
				id: tok.caip,
				label: tok.symbol,
				color: TOKEN_PALETTE[i % TOKEN_PALETTE.length]!,
				value: tok.balanceUsd ?? 0,
				onSelect: () => openChainPage(chain, undefined, tok),
			}))
		// DeFi protocol items — folded into balanceUsd, so include them or the
		// stacked bar won't sum to the chain total. Selecting one drills into the
		// chain page where the DeFi panel lists the positions.
		defiPositions
			.slice()
			.sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))
			.forEach((p, i) => arr.push({
				id: `${chain.id}:defi:${p.protocol || p.displayName}:${i}`,
				label: p.displayName || p.protocol || 'DeFi',
				color: DEFI_PALETTE[i % DEFI_PALETTE.length]!,
				value: p.balanceUsd ?? 0,
				onSelect: () => openChainPage(chain),
			}))
		if (!drilledChainId) {
			const seen = new Set<string>()
			for (const portfolio of vaultPortfolios) {
				const vault = portfolio.identity
				const key = vaultPortfolioAccountKey(vault)
				if (seen.has(key) || !portfolio.includeInTotal || vault.networkId !== chain.networkId || vault.chainId !== chain.id) continue
				seen.add(key)
				if (balances.get(chain.id)?.address.toLowerCase() === vault.address.toLowerCase()) continue
				if (portfolio.totalUsd === undefined || portfolio.totalUsd <= 0) continue
				arr.push({ id: vault.id, label: vault.name, color: vaultLinkColor(vault.id), value: portfolio.totalUsd, onSelect: () => onOpenVault?.(vault) })
			}
		}
		return arr
	}

	const chartData = drilledChainId ? drilledPlaceholder : allChainsChartData

	// Reset active slice whenever the drill target changes so the index never
	// points at a stale item from the previous dataset.
	useEffect(() => { setActiveSliceIndex(0) }, [drilledChainId])

	const hasAnyBalance = allChainsChartData.length > 0

	/* Portfolio view mode — pulled from a shared context so the toggle living
	 * in the TopNav can drive Dashboard's rendering. Persistence happens in
	 * the provider. */
	const { viewMode } = useDashboardView()
	const { privateModeEnabled } = useFiat()

	/* Splits totalUsd into dollars + cents so the orbital can render the
	 * cents in a smaller weight (matches handoff layout). */
	const totalDollars = Math.floor(totalUsd)
	const totalCents = (totalUsd % 1).toFixed(2).slice(2) || '00'

	/* cleanTokenTotal — sum of non-spam tokens across all chains. Used for
	 * the "N CHAINS · M ASSETS" subtitle on the orbital. */
	const cleanTokenTotal = useMemo(() => {
		let n = 0
		for (const v of cleanBalanceUsd.values()) n += v.cleanTokenCount
		return n
	}, [cleanBalanceUsd])

	const btcOnly = isBitcoinOnlyVariant(firmwareVariant)
	const deviceToolsAvailable = !watchOnly && !!firmwareVersion
	const supportsSeedAndPasskeys = deviceToolsAvailable && versionCompare(firmwareVersion!, '7.16.0') >= 0
	const visibleChains = useMemo(() => allChains.filter(c => {
		// Bitcoin-only firmware physically can't touch other chains — show only BTC.
		if (btcOnly) return c.id === 'bitcoin'
		if (!isChainSupported(c, firmwareVersion)) return false
		if (disabledNetworks.includes(c.id)) return false
		// Zcash transparent balance shows on any firmware; send is gated in SendForm.
		if (c.id === 'zcash') return true
		if (c.id === 'hive') return hiveEnabled
		return !c.hidden
	}), [allChains, btcOnly, firmwareVersion, hiveEnabled, disabledNetworks])
	visibleChainIdsRef.current = visibleChains.map(chain => chain.id)
	const visibleBalances = visibleChains.map(chain => balances.get(chain.id))
	const renderNow = Math.max(clockNow, Date.now())
	const displayedUpdatedAt = dashboardLastRefreshedAt(visibleBalances, cacheUpdatedAt, renderNow)

	// XMR: a row in the chain list (setting + device capability), opening the standard asset page.
	// Its balance comes from the local watch wallet, not the Pioneer portfolio, so it stays out of
	// visibleChains; its USD value is the watch balance times Pioneer's XMR price.
	const moneroChain = useMemo(() => moneroChainVisible({ settingEnabled: moneroEnabled, capabilities, isEmulator, watchOnly, bitcoinOnly: btcOnly })
		&& !disabledNetworks.includes('monero') ? CHAINS.find(c => c.id === 'monero') : undefined, [moneroEnabled, capabilities, isEmulator, watchOnly, btcOnly, disabledNetworks])
	const moneroView = useMoneroView(useMoneroStatus(!!moneroChain))
	const xmrPrice = useMarketPrice(moneroChain?.caip)
	const xmrBalance = moneroView.lastKnown || moneroView.spendVerified || moneroView.balanceAtomic === '0' ? moneroView.balanceAtomic : null
	const xmrUsd = xmrBalance ? Number(BigInt(xmrBalance)) / 1e12 * xmrPrice : 0

	// Built-in networks the user turned off: offered back in the Add network dialog.
	const turnedOffChains = useMemo(() => btcOnly ? [] : allChains.filter(c =>
		disabledNetworks.includes(c.id) && !c.hidden && isChainSupported(c, firmwareVersion)
		&& (c.id !== 'hive' || hiveEnabled)
	), [allChains, btcOnly, disabledNetworks, firmwareVersion, hiveEnabled])

	// ── Sidebar chain menu (right-click / Shift+F10 / Menu key) ─────────
	// Hiding a chain turns its network off through the same setting the
	// network picker uses, so Bun stops fetching it too (lib/network-visibility).
	const [chainMenu, setChainMenu] = useState<{ chainId: string; x: number; y: number; trigger: HTMLElement | null } | null>(null)
	const [refreshingChainIds, setRefreshingChainIds] = useState<ReadonlySet<string>>(() => new Set())
	const [showHiddenChains, setShowHiddenChains] = useState(false)
	const setChainHidden = useCallback(async (chainId: string, hidden: boolean) => {
		// Never leave the detail pane on a chain that just disappeared from the list.
		if (hidden && drilledChainId === chainId) setDrilledChainId(null)
		const s = await setNetworkHidden(disabledNetworks, chainId, hidden)
		setDisabledNetworks(s.disabledNetworks) // turning one back on: the reload effect fetches it
		window.dispatchEvent(new Event('keepkey-settings-changed'))
	}, [disabledNetworks, drilledChainId])
	const refreshChain = useCallback(async (chainId: string) => {
		setRefreshingChainIds(prev => new Set(prev).add(chainId))
		try {
			// Bun pushes 'balance-updated', which the live-sync handler merges.
			await rpcRequest<ChainBalance>("getBalance", { chainId, forceRefresh: true }, 90000)
		} catch (e: any) {
			console.warn(`[Dashboard] refresh ${chainId} failed:`, e?.message || e)
		} finally {
			setRefreshingChainIds(prev => { const next = new Set(prev); next.delete(chainId); return next })
		}
	}, [])
	// Hive account names by active public key, looked up when the Hive menu opens.
	const [hiveNames, setHiveNames] = useState<ReadonlyMap<string, string | null>>(() => new Map())
	const chainMenuItems = (chain: ChainDef): ChainMenuItem[] => {
		const bal = balances.get(chain.id)
		const address = copyableAddress(chain, bal?.address, bal?.address ? hiveNames.get(bal.address) : null)
		const items: ChainMenuItem[] = [
			{ key: 'refresh', label: uiText("Refresh balance"), onSelect: () => { refreshChain(chain.id) }, disabled: refreshingChainIds.has(chain.id) },
		]
		// Receive: the address shown there can be checked on the KeepKey screen ("Show on KeepKey").
		items.push({ key: 'receive', label: uiText("Receive"), onSelect: () => openChainPage(chain, "receive") })
		if (address) items.push({ key: 'copy', label: uiText("Copy address"), onSelect: () => { navigator.clipboard?.writeText(address).catch(() => {}) } })
		items.push(canHideNetwork(chain.id)
			? { key: 'hide', label: uiText("Hide chain"), onSelect: () => { setChainHidden(chain.id, true).catch(e => console.warn('[Dashboard] hide chain failed:', e?.message || e)) } }
			: { key: 'hide', label: uiText("Hide chain"), onSelect: () => {}, disabled: true, hint: uiText("Always on") })
		return items
	}
	const openChainMenu = (chainId: string, x: number, y: number, trigger: HTMLElement | null) => {
		setChainMenu({ chainId, x, y, trigger })
		const pubkey = chainId === 'hive' ? balances.get('hive')?.address : undefined
		if (pubkey && !hiveNames.has(pubkey)) {
			rpcRequest<{ account?: { name: string } }>("hiveGetAccount", { pubkey }, 15000)
				.then(r => { if (r.account?.name) setHiveNames(prev => new Map(prev).set(pubkey, r.account!.name)) })
				.catch(e => console.warn('[Dashboard] Hive account lookup failed:', e?.message || e))
		}
	}

	const sortedChains = useMemo(() => [...visibleChains].sort((a, b) => {
		const aUsd = cleanBalanceUsd.get(a.id)?.usd || 0
		const bUsd = cleanBalanceUsd.get(b.id)?.usd || 0
		const aHas = aUsd > 0 || parseFloat(balances.get(a.id)?.balance || '0') > 0
		const bHas = bUsd > 0 || parseFloat(balances.get(b.id)?.balance || '0') > 0
		if (aHas && !bHas) return -1
		if (!aHas && bHas) return 1
		if (aHas && bHas) return bUsd - aUsd
		return 0
	}), [visibleChains, balances, cleanBalanceUsd])

	// XMR sits where its USD value ranks it among the other chains (funded first, then empty).
	const moneroAt = useMemo(() => {
		if (!moneroChain) return -1
		const xmrHas = !!xmrBalance && xmrBalance !== '0'
		const i = sortedChains.findIndex(c => {
			const usd = cleanBalanceUsd.get(c.id)?.usd || 0
			const has = usd > 0 || parseFloat(balances.get(c.id)?.balance || '0') > 0
			return xmrHas ? !has || usd < xmrUsd : !has
		})
		return i < 0 ? sortedChains.length : i
	}, [moneroChain, xmrBalance, xmrUsd, sortedChains, cleanBalanceUsd, balances])

	// Every default chain stays in the sidebar, always. sortedChains already puts
	// funded chains first, so empty defaults just sit lower in the list instead of
	// being hidden behind an "add" step. Custom EVM chains are the only thing that
	// needs adding — that's what the "Add chain" button below does.
	const sidebarChains = sortedChains

	// The "All Chains" total may only be shown once every row it sums has
	// actually answered. The old test was `balances.size === 0`, which is far
	// stricter than "all rows known": with a BTC-only cache and a refresh in
	// flight it rendered a confident total above nine spinning rows.
	const sidebarChainStates = sidebarChains.map(c => balanceDisplayState({
		hasEntry: balances.has(c.id),
		syncState: balances.get(c.id)?.syncState,
		loadingBalances,
		initialLoaded,
	}))
	const anyChainPending = sidebarChainStates.includes('pending') || (vaultsLoading && vaultPortfolios.length === 0)
	// An unknown row contributes 0 to totalUsd, so the sum is a floor, not a
	// total — showing it bare would reassert the same confident zero the rows
	// below just stopped claiming. It can't spin like `pending` does: a chain
	// the backend keeps failing would spin forever. Mark it instead.
	const anyChainUnknown = sidebarChainStates.includes('unknown') || !!vaultsError || vaultPortfolios.some(p =>
		p.includeInTotal && !disabledNetworks.includes(p.identity.chainId) && p.totalUsd === undefined)

	const refreshIsDue = !loadingBalances && dashboardRefreshIsDue(displayedUpdatedAt, renderNow)

	if (showActivityPage) {
		return (
			<>
				<ActivityPage
					key={`${watchOnly ? "watch" : "live"}:${watchOnlyDeviceId || "latest"}`}
					defaultChainId={activityDefaultChain}
					watchOnly={watchOnly}
					watchOnlyDeviceId={watchOnlyDeviceId}
					onBack={() => setShowActivityPage(false)}
					onResumeSwap={watchOnly ? undefined : (swap) => setActivityResumeSwap(swap)}
					bitcoinOnly={btcOnly}
				/>
				<Suspense fallback={null}>
					<LazySwapDialog
						open={!!activityResumeSwap}
						onClose={() => setActivityResumeSwap(null)}
						resumeSwap={activityResumeSwap}
					/>
				</Suspense>
			</>
		)
	}

	// Bitcoin-only device: the "dashboard" IS the Bitcoin asset page — no donut,
	// no chain list, no allocation. Big balance, per-account breakdown, receive/
	// send/swap all already live in AssetPage, so reuse it rather than fork a
	// parallel dashboard. Audit-balances entry point is dropped here (only lived
	// on the multi-chain view); re-add if btc-only power users need it.
	if (btcOnly) {
		const btc = visibleChains.find(c => c.id === 'bitcoin') || allChains.find(c => c.id === 'bitcoin')
		if (btc) {
			return (
				<AssetPageErrorBoundary onBack={() => {}} chainName={btc.coin}>
                    <BalanceSyncProgress loading={loadingBalances} overlay />
					<AssetPage chain={btc} knownEvmAddresses={evmAddressSet} balance={balances.get('bitcoin')} balanceLoading={loadingBalances || !initialLoaded} onBack={() => {}} hideBack firmwareVersion={firmwareVersion} onViewActivity={handleViewActivity} watchOnly={watchOnly} watchOnlyDeviceId={watchOnlyDeviceId} isHiddenWallet={isHiddenWallet} />
				</AssetPageErrorBoundary>
			)
		}
	}

	if (selectedChain) {
		const bal = balances.get(selectedChain.id)
		return (
			<AssetPageErrorBoundary onBack={() => setSelectedChain(null)} chainName={selectedChain.coin}>
                <BalanceSyncProgress loading={loadingBalances} overlay />
				{/* key: remount on chain switch — AssetPage's mount-only effects (address
				    derive, initial view) must not leak chain A state into chain B */}
				<AssetPage key={selectedChain.id} chain={selectedChain} knownEvmAddresses={evmAddressSet} balance={bal} xmrPrice={xmrPrice} balanceLoading={loadingBalances || !initialLoaded} onBack={() => { setSelectedChain(null); setSelectedChainAction(undefined); setSelectedChainInitialToken(undefined) }} firmwareVersion={firmwareVersion} initialAction={selectedChainAction} initialToken={selectedChainInitialToken} onViewActivity={handleViewActivity} watchOnly={watchOnly} watchOnlyDeviceId={watchOnlyDeviceId} isHiddenWallet={isHiddenWallet} />
			</AssetPageErrorBoundary>
		)
	}

	const moneroRow = moneroChain && <MoneroChainRow chain={moneroChain} iconSrc={getAssetIcon(moneroChain.caip)} privateMode={privateModeEnabled} view={moneroView} usd={xmrUsd} onOpen={() => openChainPage(moneroChain)} />

	return (
		<Flex w="100%" pt="2" align="stretch" gap={{ base: 0, md: 3 }} px={{ base: 0, md: 3 }} minH="100%">
			<style>{DASHBOARD_ANIMATIONS}</style>

			{/* ── Sidebar: chains list (replaces the cards grid) ─────────────
			    Always rendered, even before the first balance answer: the chain
			    set is known from firmware alone, so hiding it until Pioneer
			    replied made the app look empty on every cold start. Rows whose
			    balance hasn't landed yet show a spinner instead of "0". */}
				<Box
					className="kk-sidebar-scroll"
					w={{ base: "260px", md: "320px" }}
					flexShrink={0}
					alignSelf="stretch"
					position="sticky"
					top="2"
					// Nav + page padding + bottom status bar, plus the update banner when shown.
					maxH="calc(100vh - 110px - var(--kk-update-banner-h, 0px))"
					overflowY="auto"
					pr="1"
					style={{ colorScheme: "inherit" }}
					css={{
						"&::-webkit-scrollbar": {
							width: "6px",
							height: "6px",
							background: "transparent",
						},
						"&::-webkit-scrollbar-track": {
							background: "transparent",
							border: "0",
						},
						"&::-webkit-scrollbar-thumb": {
							background: "transparent",
							borderRadius: "3px",
							border: "0",
							transition: "background-color 0.2s ease",
						},
						"&::-webkit-scrollbar-corner": { background: "transparent" },
						"&:hover::-webkit-scrollbar-thumb": {
							background: "rgba(var(--tint),0.08)",
						},
						"&::-webkit-scrollbar-thumb:hover": {
							background: "rgba(var(--tint),0.18)",
						},
						"@supports (-moz-appearance: none)": {
							scrollbarWidth: "thin",
							scrollbarColor: "transparent transparent",
							"&:hover": { scrollbarColor: "rgba(var(--tint),0.10) transparent" },
						},
					}}
				>
					{/* "All Chains" reset row */}
					<Box
						as="button"
						onClick={() => setDrilledChainId(null)}
						w="100%"
						textAlign="left"
						p="2.5"
						mb="2"
						borderRadius="lg"
						bg={drilledChainId === null ? "kk.cardBgHover" : "transparent"}
						border="1px solid"
						borderColor={drilledChainId === null ? "kk.border" : "transparent"}
						_hover={{ bg: "kk.cardBg" }}
						cursor="pointer"
						transition="all 0.15s"
					>
						<Flex align="center" gap="2.5">
							<Box w="28px" h="28px" borderRadius="full" bg="kk.cardBg" border="1px solid" borderColor="kk.border" display="grid" placeItems="center" flexShrink={0}>
								<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
									<circle cx="12" cy="12" r="9" strokeDasharray="2 3"/>
									<circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>
								</svg>
							</Box>
							<Box flex="1" minW="0">
								<Text fontSize="14px" fontWeight="600" color="var(--text-0)" lineHeight="1.2">{uiText("All Chains")}</Text>
								{anyChainPending && knownEmpty ? (
									<Flex align="center" gap="1.5">
										<Text fontSize="14px" color="var(--text-1)" fontWeight="500" lineHeight="1.3">{privateModeEnabled ? "••••••" : "$0"}</Text>
									</Flex>
								) : anyChainPending ? (
									<ValuePlaceholder w="72px" h="14px" />
								) : (
									<Flex align="center" gap="1.5">
										<Text
											fontSize="14px"
											color="var(--text-1)"
											fontWeight="500"
											lineHeight="1.3"
											letterSpacing="-0.01em"
											title={anyChainUnknown ? "At least this much — one or more chains could not be reached, so their balances are missing from the total" : undefined}
										>
											{privateModeEnabled
												? "••••••"
												: `${anyChainUnknown ? '≥ ' : ''}$${(totalUsd + xmrUsd).toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })}`}
										</Text>
									</Flex>
								)}
							</Box>
						</Flex>
					</Box>

					{sidebarChains.map((chain, chainIndex) => {
						const bal = balances.get(chain.id)
						// Three states, not two. A spinner covers "an answer is still
						// coming"; it does NOT cover "the fetch settled and this chain
						// never arrived", which is what a partial portfolio response
						// leaves behind. That case renders "—", not a confident "0".
						const displayState = balanceDisplayState({
							hasEntry: !!bal,
							syncState: bal?.syncState,
							loadingBalances,
							initialLoaded,
						})
						const pending = displayState === 'pending'
						const unknown = displayState === 'unknown'
						// Cached figures remain visible while the bulk request checks
						// them again. Confidence and refresh activity are separate.
						// The bulk refresh is reported once, by the refresh button. A row only
						// spins when that chain alone is being checked.
						const refreshing = !loadingBalances && refreshingChainIds.has(chain.id) && displayState === 'known'
						const clean = cleanBalanceUsd.get(chain.id)
						const balNum = parseFloat(bal?.balance || '0')
						const usdNum = clean?.usd || 0
						const hasBalance = balNum > 0 || usdNum > 0
						const tokenCount = clean?.cleanTokenCount || 0
						// Shielded ZEC is the chain's own coin, just in a different pool —
						// fold it into the displayed amount so "0 ZEC" never sits next to
						// a nonzero USD total when the value is all shielded.
						const shielded = shieldedPortion(bal)
						// Low-gas: tokens are stranded on the chain but the NATIVE
						// balance can't pay network fees — every family, not just EVM
						// (TRC-20 needs TRX, ERC-20 needs ETH, SPL needs SOL, …).
						// Shielded funds pay their own fees, so they're never stranded.
						const nativeUsd = bal?.nativeBalanceUsd ?? 0
						const lowGas = nativeUsd < 1 && ((bal?.balanceUsd ?? 0) - nativeUsd - shielded.usd) > 1
						const isActive = drilledChainId === chain.id
						// Per-account (BIP44) sub-rows: BTC accountIndex or EVM addressIndex.
						// Only chains that have multiple funded accounts/addresses get a drop-down.
						const evmSelectedIndex = evmAddressSet.selectedIndex
						const btcSelected = btcAccountSet.selectedXpub
						const accountRows: Array<{
							key: string; index: number; balance: number; balanceUsd: number;
							isSelected: boolean; address: string; onSelect: () => void;
						}> = chain.id === 'bitcoin'
							? btcAccountSet.accounts
								.map(acc => {
									const xp = acc.xpubs.find(x => x.scriptType === (btcSelected?.scriptType ?? 'p2wpkh')) || acc.xpubs[0]
									return {
										key: `btc-${acc.accountIndex}`,
										index: acc.accountIndex,
										balance: acc.xpubs.reduce((s, x) => s + parseFloat(x.balance || '0'), 0),
										balanceUsd: acc.totalBalanceUsd,
										isSelected: btcSelected?.accountIndex === acc.accountIndex,
										address: xp?.xpub || '',
										onSelect: () => btcSelectXpub(acc.accountIndex, btcSelected?.scriptType ?? 'p2wpkh'),
									}
								})
								.filter(a => a.balanceUsd > 0 || a.balance > 0)
							: chain.chainFamily === 'evm'
								? evmAddressSet.addresses
									.map(addr => ({
										key: `evm-${addr.addressIndex}`,
										index: addr.addressIndex,
										balance: parseFloat(addr.chainBalances?.[chain.id]?.balance || '0'),
										balanceUsd: (addr.chainBalances?.[chain.id] ? ownerUsdAtAggregatePrice(balances.get(chain.id), addr.chainBalances[chain.id]!).balanceUsd : 0) || 0,
										isSelected: evmSelectedIndex === addr.addressIndex,
										address: addr.address,
										onSelect: () => evmSelectIndex(addr.addressIndex),
									}))
									.filter(a => a.balanceUsd > 0 || a.balance > 0)
								: []
						// Show the per-account drop-down only for the currently drilled
						// chain and only when there are 2+ funded accounts — a single
						// funded account is already represented by the chain row itself.
						const showAccountRows = isActive && accountRows.length > 1
						return (
							<Fragment key={chain.id}>
							{chainIndex === moneroAt && moneroRow}
							<Box
								as="button"
								// Always drill in — never toggle off when re-clicking the same
								// chain. Use the explicit "All Chains" row above to deselect.
								onClick={() => setDrilledChainId(chain.id)}
								onContextMenu={(e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); openChainMenu(chain.id, e.clientX, e.clientY, e.currentTarget) }}
								onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
									if (!isContextMenuKey(e)) return
									e.preventDefault()
									const r = e.currentTarget.getBoundingClientRect()
									openChainMenu(chain.id, r.left + 24, r.bottom - 6, e.currentTarget)
								}}
								aria-haspopup="menu"
								aria-expanded={chainMenu?.chainId === chain.id}
								data-chain-row={chain.id}
								w="100%"
								textAlign="left"
								p="2.5"
								mb={showAccountRows ? "1" : "1.5"}
								borderRadius="lg"
								bg={isActive ? "kk.cardBgHover" : "transparent"}
								border="1px solid"
								borderColor={isActive ? `color-mix(in srgb, ${chain.color} 50.2%, transparent)` : "transparent"}
								_hover={{ bg: "kk.cardBg", borderColor: `color-mix(in srgb, ${chain.color} 31.4%, transparent)` }}
								cursor="pointer"
								transition="all 0.15s"
								opacity={hasBalance || pending || unknown || refreshing ? 1 : 0.55}
							>
								<Flex align="center" gap="3">
									{/* Official logo on the page, no disc behind it (same as the orbit and the chain hero). */}
									<Image src={getAssetIcon(chain.caip)} alt={chain.symbol} w="32px" h="32px" objectFit="contain" flexShrink={0} />
									<Box flex="1" minW="0">
										<Flex align="baseline" justify="space-between" gap="2">
											<Text fontSize="14px" fontWeight="600" color="var(--text-0)" lineHeight="1.2" truncate>
												{chain.coin}
											</Text>
											{usdNum > 0 && (
												<Text fontSize="14px" color="var(--text-0)" fontWeight="500" lineHeight="1.2" letterSpacing="-0.01em" flexShrink={0}>
													{privateModeEnabled ? "••••" : `$${usdNum.toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })}`}
												</Text>
											)}
										</Flex>
										<Flex align="baseline" justify="space-between" gap="2" mt="0.5">
											{pending ? (
												<Flex align="center" gap="1.5">
													<Text fontSize="12px" color="var(--text-2)" lineHeight="1.3">{knownEmpty ? `0 ${chain.symbol}` : chain.symbol}</Text>
													{!knownEmpty && <ValuePlaceholder w="44px" h="10px" />}
												</Flex>
											) : unknown ? (
												<Text
													fontSize="12px"
													color="var(--text-2)"
													lineHeight="1.3"
													title={`${chain.coin} balance unavailable — the last refresh could not reach this chain`}
												>
													{`— ${chain.symbol}`}
												</Text>
											) : (
												<Flex align="center" gap="1.5" minW={0}>
													<Text fontSize="12px" color="var(--text-2)" lineHeight="1.3" truncate>
														{`${formatBalance(String(balNum + shielded.amount + shielded.pending))} ${chain.symbol}`}
													</Text>
													{refreshing && <Spinner size="xs" color="kk.gold" flexShrink={0} aria-label={uiText("Refreshing balance")} title={uiText("Refreshing balance")} />}
												</Flex>
											)}
											{lowGas && (
												<Flex
													as="span"
													align="center"
													gap="1"
													flexShrink={0}
													cursor="help"
													title={`Low ${chain.symbol} for gas — deposit ${chain.symbol} to move tokens on ${chain.coin}`}
												>
													<svg width="10" height="10" viewBox="0 0 24 24" fill="var(--red-3)" xmlns="http://www.w3.org/2000/svg">
														<path d="M3 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v9h1a3 3 0 0 1 3 3v3a1 1 0 0 0 2 0v-7.5l-2.4-2.4a1 1 0 0 1 1.4-1.4l3.3 3.3c.2.2.3.4.3.7V19a3 3 0 0 1-6 0v-3a1 1 0 0 0-1-1h-1v7H3zM7 6h4v5H7V6z"/>
													</svg>
													<Text as="span" fontSize="8px" fontWeight="700" color="var(--red-3)" lineHeight="1">{uiText("LOW GAS")}</Text>
												</Flex>
											)}
											{tokenCount > 0 && (
												<Text fontSize="10px" color={readableTint(chain.color)} fontWeight="600" lineHeight="1.3" flexShrink={0}>
													+{tokenCount}
												</Text>
											)}
										</Flex>
										{shielded.amount > 0 && (
											<Flex align="center" gap="1" mt="0.5">
												<ShieldGlyph />
												<Text fontSize="10px" color="var(--text-2)" lineHeight="1">
													{privateModeEnabled ? "••••" : formatBalance(String(shielded.amount))}{" "}{uiText("shielded")}</Text>
											</Flex>
										)}
									</Box>
								</Flex>
							</Box>
							{showAccountRows && (
								<Box pl="2" mb="1.5" ml="5">
									{accountRows.map(acc => {
										const snippet = acc.address
											? (acc.address.startsWith('0x')
												? `${acc.address.slice(0, 6)}…${acc.address.slice(-4)}`
												: `${acc.address.slice(0, 6)}…${acc.address.slice(-4)}`)
											: ''
										return (
											<Flex
												key={acc.key}
												as="button"
												onClick={acc.onSelect}
												w="100%"
												align="center"
												justify="space-between"
												gap="2"
												py="1.5"
												pl="2.5"
												pr="2"
												mb="0.5"
												borderRadius="md"
												bg={acc.isSelected ? `color-mix(in srgb, ${chain.color} 8.2%, transparent)` : "transparent"}
												borderLeft="2px solid"
												borderLeftColor={acc.isSelected ? chain.color : `color-mix(in srgb, ${chain.color} 14.5%, transparent)`}
												cursor="pointer"
												transition="all 0.15s"
												_hover={{ bg: acc.isSelected ? `color-mix(in srgb, ${chain.color} 13.3%, transparent)` : "kk.cardBg", borderLeftColor: chain.color }}
												textAlign="left"
											>
												<Box minW="0" flex="1">
													<Text fontSize="11px" color={acc.isSelected ? "var(--text-0)" : "var(--text-1)"} fontWeight={acc.isSelected ? "600" : "500"} lineHeight="1.2">{uiText("Account #")}{acc.index}
													</Text>
													{snippet && (
														<Text fontSize="9px" color="var(--text-2)" lineHeight="1.2" fontFamily="mono" mt="0.5">
															{snippet}
														</Text>
													)}
												</Box>
												<Box textAlign="right" flexShrink={0}>
													<Text fontSize="11px" color="var(--text-0)" fontWeight={acc.isSelected ? "600" : "500"} lineHeight="1.2">
														{privateModeEnabled ? "••••" : `$${acc.balanceUsd.toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })}`}
													</Text>
													<Text fontSize="9px" color="var(--text-2)" lineHeight="1.2" mt="0.5">
														{formatBalance(String(acc.balance))} {chain.symbol}
													</Text>
												</Box>
											</Flex>
										)
									})}
								</Box>
							)}
							</Fragment>
						)
					})}

					{moneroAt === sidebarChains.length && moneroRow}

					{/* Chains hidden from this list (networks turned off). Showing one
					    turns its network back on, same as AddChainDialog's "turn on". */}
					{turnedOffChains.length > 0 && (
						<Box mt="2" data-hidden-chains>
							<Box
								as="button"
								onClick={() => setShowHiddenChains(v => !v)}
								aria-expanded={showHiddenChains}
								w="100%"
								textAlign="left"
								px="2.5"
								py="1.5"
								fontSize="11px"
								fontWeight="500"
								letterSpacing="0.02em"
								color="var(--text-2)"
								_hover={{ color: "var(--text-0)" }}
								cursor="pointer"
							>
								{showHiddenChains ? "▾ " : "▸ "}{uiText("Hidden chains ({{count}})", { count: turnedOffChains.length })}
							</Box>
							{showHiddenChains && turnedOffChains.map(c => (
								<Flex key={c.id} align="center" gap="3" px="2.5" py="1.5" borderTop="1px solid var(--line)">
									<Image src={getAssetIcon(c.caip)} alt="" w="22px" h="22px" objectFit="contain" flexShrink={0} opacity={0.7} />
									<Text flex="1" minW="0" fontSize="13px" color="var(--text-1)" truncate>{c.coin}</Text>
									<Box
										as="button"
										onClick={() => { setChainHidden(c.id, false).catch(e => console.warn('[Dashboard] show chain failed:', e?.message || e)) }}
										aria-label={uiText("Show {{chain}}", { chain: c.coin })}
										fontSize="12px"
										fontWeight="600"
										color="var(--gold)"
										cursor="pointer"
										_hover={{ textDecoration: "underline" }}
									>
										{uiText("Show")}
									</Box>
								</Flex>
							))}
						</Box>
					)}

					{/* Add network — turns a network back on that the network picker
					    turned off, or adds a custom EVM network (by chainId / RPC, or
					    from the Pioneer catalog). Opens AddChainDialog.
					    Hidden on bitcoin-only firmware — the device can't touch EVM. */}
					{!watchOnly && !btcOnly && (
						<Box
							as="button"
							onClick={() => setShowAddChain(true)}
							w="100%"
							mt="2"
							p="2.5"
							borderRadius="lg"
							bg="transparent"
							border="1px dashed rgba(var(--tint),0.10)"
							_hover={{ borderColor: "rgba(var(--tint),0.20)", bg: "rgba(var(--tint),0.04)" }}
							cursor="pointer"
							transition="all 0.15s"
						>
							<Flex align="center" gap="2" justify="center">
								<Text fontSize="14px" color="var(--text-2)">+</Text>
								<Text fontSize="11px" color="var(--text-2)" fontWeight="500" letterSpacing="0.02em">
									{t("addNetwork", { defaultValue: "Add network" })}
								</Text>
							</Flex>
						</Box>
					)}
				</Box>

			<Flex flex="1" direction="column" minW="0" px={{ base: 2, md: 4 }} w="100%">

			{/* Top-right row: one status (live, last refresh, refresh now) and one menu.
			    Reports, Audit and the vault tools are management actions gated to
			    full mode; refresh is read-only and stays in watch-only mode. */}
			<Flex justify="flex-end" align="center" gap="2" mb="2" pt="1">
					<Box
						as="button"
						px="3"
						py="1"
						fontSize="11px"
						fontWeight="600"
						color={loadingBalances ? "kk.textMuted" : "var(--text-1)"}
						data-balance-refresh-due={refreshIsDue ? 'true' : 'false'}
						title={streamStatus?.connected ? uiText("Live: watching {{count}} addresses", { count: streamStatus.watching }) : undefined}
						bg="transparent"
						borderRadius="full"
						cursor={loadingBalances ? "default" : "pointer"}
						transition="all 0.2s"
						_hover={loadingBalances ? {} : {
							color: "var(--text-0)",
							bg: "rgba(var(--gold-rgb),0.12)",
						}}
						onClick={loadingBalances ? undefined : () => refreshBalances(true, [], true)}
						css={refreshIsDue ? { animation: "pulseGold 2s ease-in-out infinite" } : undefined}
					>
						<Flex align="center" gap="1.5">
							{loadingBalances ? (
								<Spinner size="xs" color="kk.gold" />
							) : (
								<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
									<path d="M21 2v6h-6" /><path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
									<path d="M3 22v-6h6" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
								</svg>
							)}
							{loadingBalances
								? t("refreshing")
								: displayedUpdatedAt
									? <>
										{streamStatus?.connected && <Box as="span" display="inline-block" w="6px" h="6px" mr="1.5" borderRadius="full" bg="var(--teal)" verticalAlign="middle" aria-hidden="true" />}
										<Text as="span" color={(() => {
											const age = renderNow - displayedUpdatedAt
											if (age < 3_600_000) return "var(--teal)"
											if (age < 86_400_000) return "var(--gold)"
											return "var(--rose)"
										})()}>
											{formatTimeAgo(displayedUpdatedAt, t)}
										</Text>
										{" · "}{t("refreshBalances")}
									</>
									: t("refreshPrompt")}
						</Flex>
					</Box>

					<VaultToolsButton
						isEmulator={isEmulator}
						seedVaultAvailable={supportsSeedAndPasskeys}
						passwordsAvailable={deviceToolsAvailable && !btcOnly}
						passkeysAvailable={supportsSeedAndPasskeys}
						filesAvailable={FILE_VAULT && deviceToolsAvailable && !btcOnly && !isEmulator}
						trigger={tools => <DashboardMenu items={[
							...(!watchOnly && !isHiddenWallet ? [{ id: 'reports', label: t("reports"), hint: uiText("Balances and history as PDF or CSV"), onSelect: () => setShowReports(true) }] : []),
							...(!watchOnly ? [{ id: 'audit', label: uiText("Audit balances"), hint: uiText("Find funds on other paths, accounts or chains"), onSelect: () => setShowAudit(true) }] : []),
							...(tools ? [{ id: 'vault', label: tools.label, hint: uiText("Protected by your KeepKey"), onSelect: tools.open }] : []),
						]} />} />
				</Flex>

			{!watchOnly && <BalanceSyncProgress loading={loadingBalances} />}

			{/* Watch-only banner */}
			{watchOnly && balances.get('bitcoin')?.fiatValueState && (
				<Text fontSize="xs" color="var(--gold)" mb="3" role="status">{uiText("Bitcoin balance refreshed from your node.")}{" "}{balances.get('bitcoin')?.fiatValueState === 'stale'
						? uiText("Fiat values use a cached price.") : uiText("Fiat prices are unavailable; displayed USD totals exclude this Bitcoin balance.")}
				</Text>
			)}
			{watchOnly && (
				<Flex
					align="center"
					justify="center"
					gap="2"
					mb="3"
					px="3"
					py="2"
					bg="rgba(var(--gold-rgb),0.08)"
					border="1px solid"
					borderColor="rgba(var(--gold-rgb),0.2)"
					borderRadius="lg"
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
						<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
						<circle cx="12" cy="12" r="3" />
					</svg>
					<Text fontSize="xs" color="kk.gold" fontWeight="500">
						{t("watchOnlyBanner")}{displayedUpdatedAt ? ` · ${t("lastUpdated", { time: new Date(displayedUpdatedAt).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" }) })}` : ""}
					</Text>
				</Flex>
			)}

			{/* Protocol completion and portfolio reconciliation are distinct.
			    Keep this non-dismissible until a trusted balance confirms output. */}
			{balanceReconciliations
				.filter(item => item.terminal && !item.observed && !item.expired)
				.map(item => (
					<Box
						key={`balance-reconcile-${item.txid}`}
						mb="2"
						px="3"
						py="2.5"
						bg="rgba(var(--gold-rgb),0.07)"
						border="1px solid"
						borderColor="rgba(var(--gold-rgb),0.28)"
						borderRadius="lg"
					>
						<Flex align="center" gap="2">
							<Spinner size="xs" color="kk.gold" flexShrink={0} />
							<Box flex="1">
								<Text fontSize="11px" color="kk.gold" fontWeight="600">
									{t("swapBalanceSyncTitle", {
										symbol: item.symbol,
										defaultValue: `Swap complete — syncing ${item.symbol} balance`,
									})}
								</Text>
								<Text fontSize="10px" color="kk.textMuted">
									{t("swapBalanceSyncDesc", {
										defaultValue: "Keeping your last verified balances visible until the new funds are independently confirmed.",
									})}
								</Text>
							</Box>
						</Flex>
					</Box>
				))}

			{/* Ceiling reached: we couldn't independently confirm the output within
			    the reconciliation window (e.g. a lagging single-node indexer).
			    Stop spinning, surface the real balance, and let the user dismiss. */}
			{balanceReconciliations
				.filter(item => item.terminal && !item.observed && item.expired)
				.map(item => (
					<Box
						key={`balance-reconcile-expired-${item.txid}`}
						mb="2"
						px="3"
						py="2.5"
						bg="rgba(var(--gold-rgb),0.07)"
						border="1px solid"
						borderColor="rgba(var(--gold-rgb),0.28)"
						borderRadius="lg"
					>
						<Flex align="center" gap="2">
							<Box flex="1">
								<Text fontSize="11px" color="kk.gold" fontWeight="600">
									{t("swapBalanceUnconfirmedTitle", {
										symbol: item.symbol,
										defaultValue: `Couldn't confirm your ${item.symbol} balance yet`,
									})}
								</Text>
								<Text fontSize="10px" color="kk.textMuted">
									{t("swapBalanceUnconfirmedDesc", {
										defaultValue: "The swap completed on-chain. Your balance service hasn't reported the new funds yet — check the block explorer if it doesn't appear shortly.",
									})}
								</Text>
							</Box>
							<Box
								as="button"
								aria-label={uiText("Dismiss")}
								onClick={() => commitBalanceReconciliations(current => current.filter(r => r.txid !== item.txid))}
								fontSize="14px"
								color="kk.textMuted"
								px="1"
								flexShrink={0}
								_hover={{ color: "kk.gold" }}
							>
								✕
							</Box>
						</Flex>
					</Box>
				))}

			{/* In-flight swap banners — shown when funds are in a pending swap so
			    users don't think their balance is missing */}
			{activeSwaps.map(swap => (
				<Box
					key={swap.txid}
					mb="2"
					px="3"
					py="2.5"
					bg="rgba(var(--teal-rgb),0.06)"
					border="1px solid"
					borderColor="rgba(var(--teal-rgb),0.22)"
					borderRadius="lg"
					cursor="pointer"
					_hover={{ bg: "rgba(var(--teal-rgb),0.10)", borderColor: "rgba(var(--teal-rgb),0.40)" }}
					onClick={() => setActivityResumeSwap(swap)}
				>
					<Flex align="center" gap="2">
						<Box
							as="button"
							flexShrink={0}
							w="14px"
							h="14px"
							display="flex"
							alignItems="center"
							justifyContent="center"
							color="whiteAlpha.400"
							_hover={{ color: "var(--rose)" }}
							onClick={(e) => { e.stopPropagation(); dismissedSwapTxids.current.add(swap.txid); try { localStorage.setItem('kk-dismissed-swaps', JSON.stringify([...dismissedSwapTxids.current])) } catch {} ; setActiveSwaps(prev => prev.filter(s => s.txid !== swap.txid)) }}
							title={uiText("Dismiss")}
						>
							<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
								<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
							</svg>
						</Box>
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
							<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
						</svg>
						<Text fontSize="11px" color="var(--teal)" fontWeight="600" flex="1">
							{swap.fromAmount} {swap.fromSymbol} → {swap.toSymbol}{" "}{uiText("swap in progress")}</Text>
						<Text fontSize="10px" color="kk.textMuted" textTransform="capitalize">{swap.status.replace(/_/g, ' ')}</Text>
						<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: 'var(--teal)' }}>
							<polyline points="9 18 15 12 9 6"/>
						</svg>
					</Flex>
				</Box>
			))}

            {/* Pioneer connection error banner */}
			{pioneerError && (
				<Box
					mb="3"
					px="4"
					py="3"
					bg="rgba(var(--rose-rgb),0.08)"
					border="1px solid"
					borderColor="rgba(var(--rose-rgb),0.3)"
					borderRadius="lg"
				>
					<Flex direction="column" gap="2">
						<Flex align="center" gap="2">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--rose)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<circle cx="12" cy="12" r="10" />
								<line x1="12" y1="8" x2="12" y2="12" />
								<line x1="12" y1="16" x2="12.01" y2="16" />
							</svg>
							<Text fontSize="sm" fontWeight="600" color="var(--rose)">
								{t("pioneerOfflineTitle")}
							</Text>
						</Flex>
						<Text fontSize="xs" color="kk.textSecondary" lineHeight="1.4">
							{t("pioneerOfflineDesc", { url: pioneerError.url })}
						</Text>
						{pioneerError.message && (
							<Text fontSize="11px" color="kk.textMuted" lineHeight="1.4" fontFamily="mono">
								{pioneerError.message}
							</Text>
						)}
						<Flex gap="2" mt="1">
							{onOpenSettings && (
								<Box
									as="button"
									px="3"
									py="1.5"
									fontSize="xs"
									fontWeight="600"
									color="var(--text-0)"
									bg="rgba(var(--gold-rgb),0.2)"
									border="1px solid"
									borderColor="kk.gold"
									borderRadius="md"
									cursor="pointer"
									_hover={{ bg: "rgba(var(--gold-rgb),0.35)" }}
									onClick={() => {
										clearPioneerError()
										onOpenSettings()
									}}
								>
									{t("changeServer")}
								</Box>
							)}
							<Box
								as="button"
								px="3"
								py="1.5"
								fontSize="xs"
								fontWeight="600"
								color="kk.textSecondary"
								bg="transparent"
								border="1px solid"
								borderColor="kk.border"
								borderRadius="md"
								cursor="pointer"
								_hover={{ borderColor: "kk.textMuted", color: "var(--text-0)" }}
								onClick={openSupportDialog}
							>
								{t("getSupport")}
							</Box>
							<Box
								as="button"
								px="3"
								py="1.5"
								fontSize="xs"
								fontWeight="600"
								color="kk.textMuted"
								bg="transparent"
								cursor="pointer"
								_hover={{ color: "var(--text-0)" }}
								onClick={() => {
									clearPioneerError()
									refreshBalances(true, [], true)
								}}
							>
								{t("retry")}
							</Box>
						</Flex>
					</Flex>
				</Box>
			)}

			<Flex direction="column" w="100%" minH={viewMode === 'heatmap' ? "0" : "auto"} position="relative">
				{/* Chain page: the background mesh is drawn by the native window
				    behind this transparent webview, so it can't be masked here.
				    Instead a soft ink scrim fades it out behind the content column
				    (crown, hero, token list) and leaves it visible at the edges. */}
				{drilledChainId && (
					<Box
						position="absolute"
						inset="0"
						pointerEvents="none"
						zIndex={0}
						aria-hidden="true"
						style={{ background: 'radial-gradient(ellipse 420px 44% at 50% 40%, color-mix(in srgb, var(--ink-0) 60%, transparent) 0%, color-mix(in srgb, var(--ink-0) 32%, transparent) 55%, color-mix(in srgb, var(--ink-0) 0%, transparent) 100%)' }}
					/>
				)}
				{/* View picker — top center of the hero area */}
				{/* position+zIndex: above the scrim, and its menu above the hero slot (z 1). */}
				<Flex justify="center" pt="2" pb="1" position="relative" zIndex={3}>
					<ViewPickerButton assetCount={(() => {
						if (drilledChainId) {
							const dchain = visibleChains.find(c => c.id === drilledChainId)
							const bal = dchain ? getEffectiveBalance(dchain.id) : undefined
							const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
							const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
							const nativeUsd = bal?.nativeBalanceUsd ?? Math.max(0, (bal?.balanceUsd ?? 0) - cleanTokens.reduce((s, t) => s + (t.balanceUsd ?? 0), 0))
							return (nativeUsd > 0 ? 1 : 0) + cleanTokens.filter(t => (t.balanceUsd ?? 0) > 0).length
						}
						return Array.from(cleanBalanceUsd.values()).filter(b => b.usd > 0).length
					})()} />
				</Flex>
				{/* Top: orbital widget / donut / welcome — vertically centered.
				    Drilled into a chain, the slot sizes to its content (the crown
				    computes its own height) so logos are never clipped; only the
				    heatmap, which fills its parent, keeps a fixed clipped slot. */}
				<Flex
					h={drilledChainId ? (viewMode === 'heatmap' ? "380px" : "auto") : "62vh"}
					minH={drilledChainId
						? (viewMode !== 'heatmap' && viewMode !== 'orbital' ? "380px" : undefined)
						// Short windows: 62vh left the orbit/donut ~220px and clipped them;
						// the page scrolls instead (300px chart + pt).
						: (viewMode !== 'heatmap' ? "324px" : undefined)}
					align="center"
					justify="center"
					w="100%"
					px="3"
					pt="6"
					overflow={drilledChainId && viewMode !== 'heatmap' ? "visible" : "hidden"}
					position="relative"
					zIndex={1}
				>
					{/* `|| drilledChainId`: hasAnyBalance is false on a fresh wallet (every
					    chain $0), which fenced off the drilled-chain zero-state below and
					    dropped through to a `null` — picking a chain rendered a blank
					    panel. A picked chain always has something to say, funded or not. */}
					{(hasAnyBalance || drilledChainId) ? (() => {
						// Drilled into a chain that holds nothing (no native, no tokens):
						// drilledChainTokensChartData is already [] in that case. Show an
						// explicit $0.00 / "no balance" state instead of a near-invisible
						// zero-value orbital/donut/heatmap (which read as a blank panel).
						// BUT: getEffectiveBalance returns the SELECTED EVM account's per-
						// chain row, while the sidebar shows the chain AGGREGATE. If the
						// selected account is empty but the chain holds funds on a
						// different account, surface those instead of pretending the
						// chain is empty — and tell the user where to find them.
						if (drilledChainId && drilledChainTokensChartData.length === 0) {
							const dchain = visibleChains.find(c => c.id === drilledChainId)
							if (dchain) {
								const agg = balances.get(drilledChainId)
								const isEvm = dchain.chainFamily === 'evm'
								const fundedAddrs = isEvm
									? evmAddressSet.addresses.filter(a => {
										const cb = a.chainBalances?.[drilledChainId]
										return (cb?.balanceUsd ?? 0) > 0 || hasNonZeroBalance(cb?.balance)
									})
									: []
								// Chains whose price feed is missing (e.g. Arbitrum native ETH)
								// report balanceUsd 0 while still holding funds. Gate on the
								// token amount so held funds never render as "no balance".
								const hasAggregate = (agg?.balanceUsd ?? 0) > 0 || hasNonZeroBalance(agg?.balance)
								// Same rule as the chain header: a missing or degraded row is
								// unknown, never "$0.00 / no balance" (Zcash never shows zero).
								const unknownBalance = !agg || agg.syncState === 'degraded'
								return (
									<Flex direction="column" align="center" justify="center" gap="4" maxW="360px" textAlign="center">
										<Image
											src={getAssetIcon(dchain.caip)}
											alt={dchain.coin}
											w="56px" h="56px"
											borderRadius="full"
											bg="transparent"
											boxShadow="0 0 0 1px rgba(var(--tint),0.06)"
											opacity={hasAggregate ? 1 : 0.85}
										/>
										<Box>
											{hasAggregate ? (
												<>
													<Text fontSize="28px" fontWeight="600" fontFamily="mono" color="var(--text-0)" lineHeight="1.1">
														{privateModeEnabled ? "••••" : `$${(agg!.balanceUsd || 0).toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
													</Text>
													<Text fontSize="12px" color="var(--text-2)" fontFamily="mono" mt="1">
														{(() => {
															// Say where the money is on the same line, so the amount is never repeated below.
															const coin = `${formatBalance(agg!.balance || '0')} ${dchain.symbol}`
															// The value above counts tokens too, so the coin alone would not explain it.
															const amount = agg!.tokens?.some(tok => (tok.balanceUsd ?? 0) >= 0.01) ? uiText("{{amount}} and tokens", { amount: coin }) : coin
															return fundedAddrs.length === 1 ? uiText("{{amount}} in account #{{index}}", { amount, index: fundedAddrs[0].addressIndex })
																: fundedAddrs.length > 1 ? uiText("{{amount}} in {{count}} accounts", { amount, count: fundedAddrs.length }) : amount
														})()}
													</Text>
													{isEvm && fundedAddrs.length > 0 && (
														<Flex justify="center" wrap="wrap" gap="2" mt="4" mb="6">
															{fundedAddrs.slice(0, 3).map(a => (
																<Box
																	key={a.addressIndex}
																	as="button"
																	onClick={() => evmSelectIndex(a.addressIndex)}
																	className="v3-glass-pill electrobun-webkit-app-region-no-drag"
																	display="inline-flex"
																	alignItems="center"
																	gap="2"
																	px="3"
																	py="1"
																	cursor="pointer"
																	_hover={{ bg: "rgba(var(--tint),0.06)" }}
																	transition="all 0.15s"
																>
																	{fundedAddrs.length === 1 ? (
																		<Text fontSize="12px" fontWeight="500" color="var(--text-0)">{uiText("Use this account")}</Text>
																	) : (
																		<>
																			<Text fontSize="11px" fontFamily="mono" color="var(--text-2)" fontWeight="600">#{a.addressIndex}</Text>
																			<Text fontSize="11px" fontFamily="mono" color="var(--text-0)">
																				{formatBalance(String(a.chainBalances?.[drilledChainId]?.balance || '0'))} {dchain.symbol}
																			</Text>
																		</>
																	)}
																</Box>
															))}
														</Flex>
													)}
												</>
											) : unknownBalance ? (
												<>
													<Text fontSize="28px" fontWeight="600" fontFamily="mono" color="var(--text-1)" lineHeight="1.1">
														{privateModeEnabled ? "••••" : "—"}
													</Text>
													<Text fontSize="13px" color="var(--text-3)" mt="1">{uiText("Balance unavailable")}</Text>
												</>
											) : (
												<>
													<Text fontSize="28px" fontWeight="600" fontFamily="mono" color="var(--text-1)" lineHeight="1.1">
														{privateModeEnabled ? "••••" : "$0.00"}
													</Text>
													<Text fontSize="13px" color="var(--text-3)" mt="1">{uiText("No {{chain}} balance yet", { chain: dchain.coin })}</Text>
												</>
											)}
										</Box>
									</Flex>
								)
							}
						}
						if (drilledChainId && viewMode === 'orbital') {
							const dchain = visibleChains.find(c => c.id === drilledChainId)
							if (!dchain) return null
							const bal = getEffectiveBalance(dchain.id)
							const overrides = new Map(
								Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const),
							)
							const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
							const nativeUsd = bal?.nativeBalanceUsd ?? bal?.balanceUsd ?? 0
							return (
								<ChainDetailOrbital
									chain={dchain}
									balance={bal}
									nativeBalanceUsd={nativeUsd}
									cleanTokens={cleanTokens}
									onSelectChain={() => openChainPage(dchain)}
									chainTotalUsd={cleanBalanceUsd.get(dchain.id)?.usd}
									onSelectToken={(tok) => openChainPage(dchain, undefined, tok)}
								/>
							)
						}
						if (viewMode === 'orbital') {
							return (
								<OrbitalView
									chains={visibleChains}
									balances={balances}
									cleanBalanceUsd={cleanBalanceUsd}
									totalUsd={totalUsd}
									totalDollars={totalDollars}
									totalCents={totalCents}
									partial={anyChainUnknown}
									cleanTokenTotal={cleanTokenTotal}
									onSelect={(c) => setDrilledChainId(c.id)}
									privateModeEnabled={privateModeEnabled}
								/>
							)
						}
						if (viewMode === 'heatmap') {
							const tiles = drilledChainId
								? (() => {
									const dchain = visibleChains.find(c => c.id === drilledChainId)
									if (!dchain) return []
									const bal = getEffectiveBalance(dchain.id)
									const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
									const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
									const cleanTokensUsd = cleanTokens.reduce((s, t) => s + (t.balanceUsd ?? 0), 0)
									const nativeUsd = bal?.nativeBalanceUsd ?? Math.max(0, (bal?.balanceUsd ?? 0) - cleanTokensUsd)
									return buildChainDetailTiles(dchain, bal, cleanTokens, nativeUsd, (tok) => openChainPage(dchain, undefined, tok))
								})()
								: buildAllChainsTiles(visibleChains, cleanBalanceUsd, (chainId) => setDrilledChainId(chainId))
							// Heatmap is a comparison view — needs 2+ tiles to be meaningful.
							// Fall back to the orbital view when there's only one (or zero)
							// asset, since a single-tile heatmap (or single-slice donut) is
							// visually meaningless. Orbital still reads well with one item.
							if (tiles.length < 2) {
								if (drilledChainId) {
									const dchain = visibleChains.find(c => c.id === drilledChainId)
									if (dchain) {
										const bal = getEffectiveBalance(dchain.id)
										const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
										const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
										const nativeUsd = bal?.nativeBalanceUsd ?? bal?.balanceUsd ?? 0
										return (
											<ChainDetailOrbital
												chain={dchain}
												balance={bal}
												nativeBalanceUsd={nativeUsd}
												cleanTokens={cleanTokens}
												onSelectChain={() => openChainPage(dchain)}
												chainTotalUsd={cleanBalanceUsd.get(dchain.id)?.usd}
												onSelectToken={(tok) => openChainPage(dchain, undefined, tok)}
											/>
										)
									}
								}
								return (
									<OrbitalView
										chains={visibleChains}
										balances={balances}
										cleanBalanceUsd={cleanBalanceUsd}
										totalUsd={totalUsd}
										totalDollars={totalDollars}
										totalCents={totalCents}
										partial={anyChainUnknown}
										cleanTokenTotal={cleanTokenTotal}
										onSelect={(c) => setDrilledChainId(c.id)}
										privateModeEnabled={privateModeEnabled}
									/>
								)
							}
							// Full-canvas: dynamically measure where the heatmap container
							// starts in the viewport and stretch it down to the bottom edge.
							// Static `calc(100vh - <fudge>)` got the offset wrong because of
							// banners / utility row variability.
							return <HeatmapHost tiles={tiles} drilled={!!drilledChainId} />
						}
						if (viewMode === 'stack') {
							const items: StackedBarItem[] = drilledChainId
								? (() => {
									const dchain = visibleChains.find(c => c.id === drilledChainId)
									return dchain ? buildChainTokenItems(dchain) : []
								})()
								: visibleChains.map(chain => ({
									id: chain.id,
									label: chain.coin,
									color: chain.color,
									value: cleanBalanceUsd.get(chain.id)?.usd ?? 0,
									onSelect: () => setDrilledChainId(chain.id),
								})).filter(it => it.value > 0)
							const stackTotal = drilledChainId
								? items.reduce((s, it) => s + it.value, 0)
								: totalUsd
							return <StackedBarView items={items} total={stackTotal} maxWidth={720} />
						}
						const safeIndex = activeSliceIndex !== null && activeSliceIndex < chartData.length ? activeSliceIndex : (chartData.length > 0 ? 0 : null)
						return (
							<DonutChart
								data={chartData}
								size={300}
								activeIndex={safeIndex}
								onHoverSlice={(i) => setActiveSliceIndex(i === null ? 0 : i)}
								onClickSlice={(i) => {
									if (drilledChainId) {
										// Drilled view: slices are tokens — open their AssetPage
										const dchain = visibleChains.find(c => c.id === drilledChainId)
										const bal = dchain ? getEffectiveBalance(dchain.id) : undefined
										const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
										const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
										const item = chartData[i]
										if (!item) return
										if (item.name === dchain?.symbol) { openChainPage(dchain!); return }
										const tok = cleanTokens.find(t => t.symbol === item.name)
										if (tok && dchain) openChainPage(dchain, undefined, tok)
									} else {
										const item = allChainsChartData[i]
										if (!item) return
										const chain = allChains.find(c => c.coin === (item as any).name)
										if (chain) setDrilledChainId(chain.id)
									}
								}}
							/>
						)
					{/* Loading UI only before the FIRST answer. After that, a background
					    refresh must not replace the hero with a progress bar — an empty
					    wallet auto-refreshes on mount, and gating on `loadingBalances`
					    made "$0" flip back to a loading state the user never asked for. */}
					})() : !initialLoaded && !pioneerError ? (
						<DashboardLoading />
					) : initialLoaded && !pioneerError && !drilledChainId ? (
						<Flex direction="column" align="center" gap="3" textAlign="center" maxW="400px" mx="auto" py="4">
							<Box
								w="48px" h="48px" borderRadius="full"
								bg="rgba(var(--gold-rgb),0.1)"
								display="flex" alignItems="center" justifyContent="center"
							>
								<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
									<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
									<path d="M9 12l2 2 4-4" />
								</svg>
							</Box>
							<Box>
								<Text fontSize="15px" fontWeight="600" color="var(--text-0)" mb="1">
									{t("welcomeTitle")}
								</Text>
								<Text fontSize="13px" color="var(--text-2)" lineHeight="1.5">{uiText("Pick a chain from the list on the left to get your deposit address.")}</Text>
							</Box>
							{visibleChains.length > 0 && (
								<Box
									as="button"
									onClick={() => openChainPage(visibleChains[0]!)}
									px="5" py="2.5"
									bg="var(--gold-fill)" color="var(--on-gold)"
									borderRadius="999px"
									fontSize="13px" fontWeight="600"
									cursor="pointer"
									_hover={{ bg: 'var(--gold-fill-2)' }}
									transition="all 0.15s"
									className="electrobun-webkit-app-region-no-drag"
								>{uiText("Get")}{" "}{visibleChains[0]!.symbol}{" "}{uiText("address →")}</Box>
							)}
						</Flex>
					) : null}
				</Flex>

				{/* Below the sun: token list / action buttons / donut legend / empty.
				    Fixed min-height keeps the sun's y-position stable across modes.
				    position+zIndex ensures this row sits above any orbital overflow. */}
				<Flex
					direction="column"
					align="center"
					w="100%"
					maxW="540px"
					mx="auto"
					px="3"
					position="relative"
					zIndex={2}
					minH={viewMode === 'heatmap' && !drilledChainId ? '0' : '140px'}
					pt={viewMode === 'heatmap' && !drilledChainId ? '0' : '0'}
					pb={viewMode === 'heatmap' && !drilledChainId ? '0' : '2'}
					gap="1"
				>
					{hasAnyBalance && viewMode === 'donut' && chartData.length > 0 && (() => {
						const safeIndex = activeSliceIndex !== null && activeSliceIndex < chartData.length ? activeSliceIndex : 0
						// Use real token sum when drilled; placeholder has value:0 so use real balance sum
						const legendTotal = drilledChainId
							? drilledChainTokensChartData.reduce((s, d) => s + d.value, 0)
							: totalUsd
						const active = chartData[safeIndex] ?? null
						// Top-level slices are chains — break the active chain down by token.
						// Drilled slices are already tokens, so they carry no nested breakdown.
						const activeChain = !drilledChainId && active
							? allChains.find(c => c.coin === active.name)
							: undefined
						const breakdown = activeChain ? buildChainTokenItems(activeChain) : undefined
						const handleClick = () => {
							if (!active) return
							if (drilledChainId) {
								// Drilled view: the selected key is a token
								const dchain = visibleChains.find(c => c.id === drilledChainId)
								const bal = dchain ? getEffectiveBalance(dchain.id) : undefined
								const overrides = new Map(Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const))
								const cleanTokens = bal?.tokens ? categorizeTokens(bal.tokens, overrides).clean : []
								if (active.name === dchain?.symbol) { openChainPage(dchain!); return }
								const tok = cleanTokens.find(t => t.symbol === active.name)
								if (tok && dchain) openChainPage(dchain, undefined, tok)
							} else if (activeChain) {
								setDrilledChainId(activeChain.id)
							}
						}
						return (
							<Box w="100%" maxW="440px">
								<SelectedSlice
									active={active}
									total={legendTotal}
									breakdown={breakdown}
									onClick={handleClick}
								/>
							</Box>
						)
					})()}

					{!drilledChainId && <>
						<VaultPortfolioRows portfolios={vaultPortfolios.filter(p => !disabledNetworks.includes(p.identity.chainId))}
							onOpen={onOpenVault} onSetIncluded={setVaultIncluded} />
						{vaultPortfolios.some(p => p.includeInTotal && !disabledNetworks.includes(p.identity.chainId)) &&
							<Text fontSize="10px" color="var(--text-3)" w="100%" mt="2">{uiText('Totals include the full balance of selected shared vaults, not an ownership share.')}</Text>}
						{vaultsError && <Text role="alert" color="var(--gold)" fontSize="11px" mt="2">{uiText('Vault balances unavailable')} · {vaultsError}</Text>}
					</>}

					{/* Drilled-chain action row (Receive/Send/Swap). NOT gated on
					    hasAnyBalance: a fresh wallet holds nothing, but the whole
					    point of picking a chain is to RECEIVE on it — gating this
					    on balance left new users unable to press Receive. */}
					{drilledChainId && (() => {
						const dchain = visibleChains.find(c => c.id === drilledChainId)
						if (!dchain) return null
						const bal = getEffectiveBalance(dchain.id)
						const overrides = new Map(
							Object.entries(visibilityMap).map(([k, v]) => [k.toLowerCase(), v] as const),
						)
						const buckets = bal?.tokens ? categorizeTokens(bal.tokens, overrides) : undefined
						// Listed: counted rows, then "≈ $X" and "No price" rows (balanceUsd 0, never counted).
						const listedTokens = buckets ? [...buckets.clean, ...buckets.indicative, ...buckets.unpriced] : []
						const reviewTokens = buckets?.review ?? []

						return (
							<>
								{/* Always-on action row: Receive / Send / Swap. Sits in the same
								    slot whether or not the chain has tokens.
								    Watch-only mode (viewing a non-connected wallet's cached
								    balances): only Receive is safe to surface. Send/Swap/Privacy
								    would build a transaction against the live USB device using
								    THIS wallet's balances as input — a wrong-balance signing
								    foot-gun. Hide them. */}
								<Flex
									align="center"
									gap="2px"
									bg="var(--ink-2)"
									border="1px solid var(--line)"
									p="3px"
									borderRadius="999px"
								>
									{([
										{ id: 'receive' as const, label: uiText('Receive'), color: 'var(--green-4)', bg: 'rgba(74,222,128,0.12)', icon: (
											<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--green-4)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><polyline points="5 12 12 19 19 12" /></svg>
										) },
										...(!watchOnly ? [
											{ id: 'send' as const, label: uiText('Send'), color: 'var(--orange)', bg: 'rgba(251,146,60,0.12)', icon: (
												<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--orange)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
											) },
											{ id: 'swap' as const, label: uiText('Swap'), color: 'var(--blue)', bg: 'rgba(96,165,250,0.12)', icon: (
												<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="17 1 21 5 17 9" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><polyline points="7 23 3 19 7 15" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></svg>
											) },
											...(dchain.id === 'zcash' && zcashEnabled ? [
												{ id: 'privacy' as const, label: uiText('Shield'), color: 'var(--yellow)', bg: 'rgba(245,197,66,0.12)', icon: (
													<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--yellow)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
												) },
											] : []),
										] : []),
									]).map((p) => (
										<Box
											key={p.id}
											as="button"
											onClick={() => openChainPage(dchain, p.id)}
											display="flex"
											alignItems="center"
											gap="1.5"
											px="4"
											py="2"
											borderRadius="999px"
											fontSize="13px"
											fontWeight="600"
											letterSpacing="-0.01em"
											color={p.color}
											bg={p.bg}
											border="1px solid transparent"
											_hover={{ borderColor: p.color, bg: p.bg, opacity: 0.9 }}
											transition="all 0.15s"
											cursor="pointer"
											minW="100px"
											justifyContent="center"
											fontFamily="var(--font-ui-sans)"
										>
											{p.icon}
											{p.label}
										</Box>
									))}
								</Flex>

								{/* Token list (only when the chain has clean tokens).
								    maxH + overflowY="auto" keep the chart+actions pinned while
								    the user scrolls through a long token list independently. */}
								{(listedTokens.length > 0 || reviewTokens.length > 0) && (
									<ChainTokenList tokens={listedTokens} review={reviewTokens} chain={dchain} privateMode={privateModeEnabled}
										onOpen={(tok) => openChainPage(dchain, undefined, tok)} />
								)}

								<VaultPortfolioRows portfolios={vaultPortfolios.filter(p => p.identity.networkId === dchain.networkId && p.identity.chainId === dchain.id)}
									onOpen={onOpenVault} onSetIncluded={setVaultIncluded} />

								{/* DeFi positions for the drilled chain. Mirrors the
								    AssetPage section; reads from the ChainBalance the
								    backend filled when includeDefi=true. Self-hides when
								    the chain has no positions. */}
								{(bal?.defiPositions?.length ?? 0) > 0 && (
									<Box w="100%" mt="2">
										<Suspense fallback={null}>
											<LazyDefiPositionsPanel
												address={bal?.address || null}
												positions={bal?.defiPositions}
											/>
										</Suspense>
									</Box>
								)}
							</>
						)
					})()}
				</Flex>

			</Flex>


			{drilledChainId === 'dogecoin' && <DogeEasterEgg />}

			{swapDialogChain && (
				<Suspense fallback={null}>
					<LazySwapDialog
						open={true}
						onClose={() => setSwapDialogChain(null)}
						chain={swapDialogChain}
						balance={balances.get(swapDialogChain.id)}
						address={balances.get(swapDialogChain.id)?.address}
					/>
				</Suspense>
			)}

			{/* An in-flight swap banner reopens its swap here (the Activity page mounts its own). */}
			{activityResumeSwap && (
				<Suspense fallback={null}>
					<LazySwapDialog
						open={true}
						onClose={() => setActivityResumeSwap(null)}
						resumeSwap={activityResumeSwap}
					/>
				</Suspense>
			)}

			{chainMenu && (() => {
				const chain = allChains.find(c => c.id === chainMenu.chainId)
				if (!chain) return null
				return (
					<ChainContextMenu
						x={chainMenu.x}
						y={chainMenu.y}
						label={chain.coin}
						items={chainMenuItems(chain)}
						onClose={() => setChainMenu(null)}
						returnFocusTo={chainMenu.trigger}
					/>
				)
			})()}

			{showAddChain && (
				<AddChainDialog
					onClose={() => setShowAddChain(false)}
					onAdded={(chain) => {
						setCustomChainDefs(prev => [...prev, customChainToChainDef(chain)])
						if (chain.explorerAddressLink || chain.explorerTxLink) {
							registerCustomAsset(`eip155:${chain.chainId}/slip44:60`, {
								symbol: chain.symbol, name: chain.name,
								explorer: chain.explorerUrl,
								explorerAddressLink: chain.explorerAddressLink,
								explorerTxLink: chain.explorerTxLink,
							})
						}
					}}
					existingChainIds={existingChainIds}
					turnedOff={turnedOffChains}
					onTurnOn={(id) => setChainHidden(id, false)}
				/>
			)}

			{showReports && (
				<ReportDialog onClose={() => setShowReports(false)} />
			)}

			{showAudit && (
				<AuditDialog
					onClose={() => setShowAudit(false)}
					isHidden={!!isHiddenWallet}
					chainCatalog={allChains}
					chainAddresses={Object.fromEntries([...balances.values()].filter(b => b.address).map(b => [b.chainId, b.address]))}
					snapshot={{
						chains: [...balances.values()].map(b => ({ chainId: b.chainId, balanceUsd: b.balanceUsd })),
						degradedChainIds: portfolioFault?.degradedChainIds || [],
						staleChainIds: portfolioFault?.staleChainIds || [],
						unresolvedFaultCount: portfolioFault?.unresolvedFaultCount || 0,
					} satisfies AuditPortfolioSnapshot}
					onRecovered={() => refreshBalances(true, [], false, 'automatic')}
				/>
			)}


			{/* One-time passphrase/hidden-wallet intro — shown the first time a user
			    reaches the dashboard, then persisted so it never reappears. Skipped
			    in watch-only mode and for users who already saw it (incl. OOB). */}
			{!passphraseIntroSeen && !introDismissed && !watchOnly && initialLoaded && (
				<PassphraseIntroDialog
					onClose={() => {
						setIntroDismissed(true)
						rpcRequest('markPassphraseIntroShown').catch(() => {})
					}}
				/>
			)}

			{/* Room at the end so the last rows scroll clear of the Activity pill. */}
			<Box aria-hidden="true" flexShrink={0} h="72px" display={{ base: "block", xl: "none" }} />

			</Flex>
		</Flex>
	)
}
