import { openSupportDialog } from "../lib/support-dialog"
import { useUiTranslation } from "../i18n/ui"
import { HeaderLock } from "./HeaderLock"
import { useRef, useState } from "react"
import { Flex, Text, Box, Image, IconButton, HStack } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import { Z } from "../lib/z-index"
import { IS_WINDOWS, IS_MAC } from "../lib/platform"
import { useWindowDrag } from "../hooks/useWindowDrag"
import { rpcRequest } from "../lib/rpc"
import kkIcon from "../assets/icon.png"
import { WalletPicture, WalletPictureHost } from "./WalletPictureDialog"
import { NAV_HEIGHT } from "../layout"
import { WalletSelector } from "./WalletSelector"
import { EmulatorBadge } from "./EmulatorIdentity"
import { useBtcMultisigEnabled } from "../hooks/useBtcMultisigEnabled"

export type NavTab = "vault" | "dashboard" | "explore" | "addresses" | "multisig"

interface TopNavProps {
	label?: string
	connected: boolean
	firmwareVersion?: string
	firmwareVerified?: boolean
	needsFirmwareUpdate?: boolean
	latestFirmware?: string
	isEmulator?: boolean
	onSettingsToggle: () => void
	onMobileToggle?: () => void
	onWalletConnectToggle?: () => void
	settingsOpen?: boolean
	mobileOpen?: boolean
	walletConnectOpen?: boolean
	activeTab: NavTab
	onTabChange: (tab: NavTab) => void
	watchOnly?: boolean
	onExitToDeviceSelect?: () => void
	onStopEmulator?: () => void
	passphraseActive?: boolean
	/** btc-only device: hide multi-chain surfaces (ShapeShift tab, WalletConnect). */
	isBitcoinOnly?: boolean
	/** Offline (airplane) mode or OS reports no network — show OFFLINE badge. */
	offline?: boolean
	/** The API host when the network is up but that server does not answer. */
	unreachableServer?: string
	/** Wallet picker plumbing — see WalletSelector. Optional so SplashNav and
	 *  any caller that doesn't want a picker can omit them. */
	connectedDeviceId?: string | null
	watchingDeviceId?: string | null
	onWatchWallet?: (deviceId: string, label: string) => void
	onReturnToConnected?: () => void
	vaultView?: boolean
	/** KeepKey auto-locked with the portfolio still on screen: lock icon, click to unlock. */
	locked?: boolean
	unlocking?: boolean
	unlockError?: string | null
	onUnlock?: () => void
}

const NAV_BG = "color-mix(in srgb, var(--ink-0) 92%, transparent)"
const FONT_SANS = "var(--font-sans, 'Space Grotesk', system-ui, sans-serif)"
const FONT_MONO = "var(--font-mono, 'Geist Mono', ui-monospace, monospace)"

/** Lock icon for passphrase mode */
const PassphraseLockIcon = () => (
	<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
		<rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
		<path d="M7 11V7a5 5 0 0 1 10 0v4" />
	</svg>
)

/** Construction/hard-hat icon for dev firmware */
const ConstructionIcon = () => (
	<svg width="11" height="11" viewBox="0 0 24 24" fill="none">
		<path d="M2 20h20v2H2zM4 18h16v-2H4z" fill="var(--violet)" />
		<path d="M12 2C8.69 2 6 4.69 6 8v2h12V8c0-3.31-2.69-6-6-6z" fill="var(--violet)" />
		<rect x="5" y="10" width="14" height="3" rx="1" fill="var(--violet)" opacity="0.7" />
	</svg>
)

/** Shield icon for verified/signed firmware */
const ShieldCheckIcon = ({ color }: { color: string }) => (
	<svg width="11" height="11" viewBox="0 0 24 24" fill="none">
		<path d="M12 2L3 7v5c0 5.25 3.75 10.14 9 11.25C17.25 22.14 21 17.25 21 12V7l-9-5z" fill={color} fillOpacity="0.18" stroke={color} strokeWidth="2" />
		<path d="M9 12l2 2 4-4" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
)

/** Logo tile reused by both nav variants. Subtle ambient glow when active
    /signing — gold/teal hint without the alarm-bell red of the old border. */
const LogoTile = ({ glow, onClick, title, deviceId }: { deviceId?: string | null; glow?: 'idle' | 'connected' | 'signing'; onClick?: () => void; title?: string }) => {
  const uiText = useUiTranslation()

	const halo =
		glow === 'signing'   ? '0 0 14px rgba(var(--gold-rgb),0.45)'
		: glow === 'connected' ? '0 0 12px rgba(var(--teal-rgb),0.30)'
		: 'none'
	return (
		<Box
			as="button"
			onClick={onClick}
			title={title}
			className="electrobun-webkit-app-region-no-drag"
			cursor={onClick ? "pointer" : "default"}
			w="29px"
			h="29px"
			borderRadius="7px"
			bg="#000"
			border="1px solid var(--line-2)"
			overflow="hidden"
			boxShadow={halo}
			transition="box-shadow 0.4s"
			flexShrink={0}
			p={0}
			display="grid"
			placeItems="center"
		>
			<WalletPicture deviceId={deviceId} alt={uiText("KeepKey")} />
		</Box>
	)
}

/** Minimal nav bar for splash / setup phases. */
export function SplashNav() {
  const { t } = useTranslation("common")
  const uiText = useUiTranslation()

	const windowDrag = useWindowDrag()
	return (
		<Flex
			position="fixed"
			top={0}
			left={0}
			right={0}
			h={NAV_HEIGHT}
			bg={NAV_BG}
			backdropFilter="blur(20px)"
			borderBottom="1px solid var(--line)"
			align="center"
			px="4"
			zIndex={Z.nav}
			{...(IS_MAC ? { className: "electrobun-webkit-app-region-drag" } : {})}
			{...(windowDrag ? { onMouseDown: windowDrag.onMouseDown } : {})}
			onDoubleClick={IS_WINDOWS ? () => rpcRequest("windowMaximize") : undefined}
		>
			<Flex align="center" gap="2.5">
				<LogoTile />
				<Text fontSize="13px" fontWeight="600" letterSpacing="-0.01em" color="var(--text-0)" fontFamily={FONT_SANS}>{uiText("KeepKey Desktop")}</Text>
			</Flex>
			<Box as="button" ml="auto" mr={IS_WINDOWS ? "110px" : "2"} className="electrobun-webkit-app-region-no-drag" onClick={openSupportDialog}>{t("supportReport.title", {defaultValue:"Get help"})}</Box>
		</Flex>
	)
}

export function TopNav({
	label,
	connected,
	firmwareVersion,
	firmwareVerified,
	needsFirmwareUpdate,
	latestFirmware,
	isEmulator,
	onSettingsToggle,
	onMobileToggle,
	onWalletConnectToggle,
	settingsOpen,
	mobileOpen,
	walletConnectOpen,
	activeTab,
	onTabChange,
	watchOnly,
	onExitToDeviceSelect,
	onStopEmulator,
	passphraseActive,
	isBitcoinOnly,
	offline,
	unreachableServer,
	connectedDeviceId,
	watchingDeviceId,
	onWatchWallet,
	onReturnToConnected,
	vaultView = false,
	locked = false,
	unlocking = false,
	unlockError = null,
	onUnlock,
}: TopNavProps) {
	const multisigEnabled = useBtcMultisigEnabled()
  const uiText = useUiTranslation()

	const { t } = useTranslation("nav")
	const windowDrag = useWindowDrag()

	// Wallet-selector popover state lives here so the LogoTile's bounding
	// box drives its anchor — keeps the menu pinned to the logo no matter
	// where the user has scrolled or resized.
	const logoTileRef = useRef<HTMLDivElement | null>(null)
	const [walletMenuOpen, setWalletMenuOpen] = useState(false)
	const [walletAnchor, setWalletAnchor] = useState<{ left: number; top: number } | null>(null)
	const walletSelectorEnabled = !!onWatchWallet
	const openWalletMenu = () => {
		const el = logoTileRef.current
		if (!el) return
		const r = el.getBoundingClientRect()
		setWalletAnchor({ left: r.left, top: r.bottom + 6 })
		setWalletMenuOpen(true)
	}

	const TAB_DEFS: { id: NavTab; label: string; icon: JSX.Element }[] = [
		{
			id: "dashboard",
			label: "Dashboard",
			icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></svg>,
		},
		{
			id: "explore",
			label: t("explore"),
			icon: (
				<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
					<rect x="3" y="3" width="7" height="7" rx="1.5"/>
					<rect x="14" y="3" width="7" height="7" rx="1.5"/>
					<rect x="3" y="14" width="7" height="7" rx="1.5"/>
					<rect x="14" y="14" width="7" height="7" rx="1.5"/>
				</svg>
			),
		},
		{
			id: "vault",
			label: t("keepkey"),
			icon: <Image src={kkIcon} alt={uiText("KeepKey")} w="14px" h="14px" borderRadius="3px" />,
		},
		{
			id: "addresses",
			label: t("addresses"),
			icon: (
				<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
					<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
					<path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
					<circle cx="11" cy="9" r="2" />
					<path d="M8 14c0-1.5 1.3-2.5 3-2.5s3 1 3 2.5" />
				</svg>
			),
		},
		{
			id: "multisig",
			label: "Multisig",
			icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 3 7v5c0 5 5 8 9 10 4-2 9-5 9-10V7z"/><circle cx="9" cy="11" r="2"/><path d="m10.5 12.5 3 3m-1.5-1.5 2-2M15 8h2v4"/></svg>,
		},
	]


	const dotColor = connected ? "var(--teal)" : "var(--text-3)"
	const logoGlow = passphraseActive ? 'signing' : connected ? 'connected' : 'idle'

	return (
		<Flex
			position="fixed"
			top={0}
			left={0}
			right={0}
			h={NAV_HEIGHT}
			bg={NAV_BG}
			backdropFilter="blur(20px)"
			borderBottom="1px solid var(--line)"
			align="center"
			px="4"
			zIndex={Z.nav}
			{...(IS_MAC ? { className: "electrobun-webkit-app-region-drag" } : {})}
			{...(windowDrag ? { onMouseDown: windowDrag.onMouseDown } : {})}
			onDoubleClick={IS_WINDOWS ? () => rpcRequest("windowMaximize") : undefined}
		>
			{/* Left: logo tile + identity stack */}
			<Flex align="center" gap="2.5" flex="1" minW={0}>
				<Box ref={logoTileRef} display="inline-block">
					<LogoTile
						glow={logoGlow}
						deviceId={watchingDeviceId || connectedDeviceId}
						onClick={walletSelectorEnabled
							? openWalletMenu
							: (onExitToDeviceSelect || (() => rpcRequest("openUrl", { url: "https://keepkey.com" }).catch(() => {})))}
						title={walletSelectorEnabled ? "Switch wallet" : (onExitToDeviceSelect ? "Back to device select" : "KeepKey")}
					/>
				</Box>
				<Flex direction="column" minW={0} gap="0">
					<Flex align="center" gap="1.5" minW={0}>
						<Text fontSize="13px" fontWeight="600" letterSpacing="-0.01em" color="var(--text-0)" fontFamily={FONT_SANS} truncate>
							{label || uiText("KeepKey")}
						</Text>
						{watchOnly && (
							<Text fontSize="9.5px" color="var(--gold)" fontWeight="500" bg="rgba(var(--gold-rgb),0.10)" px="1.5" py="0.5" borderRadius="sm" letterSpacing="0.04em" textTransform="uppercase" fontFamily={FONT_MONO}>
								{t("watchOnly")}
							</Text>
						)}
						{(watchOnly || vaultView) && onExitToDeviceSelect && (
							<Box
								as="button"
								fontSize="9.5px"
								color="var(--text-2)"
								fontWeight="500"
								px="1.5"
								py="0.5"
								borderRadius="sm"
								bg="var(--ink-3)"
								border="1px solid var(--line)"
								cursor="pointer"
								_hover={{ color: "var(--text-0)", bg: "var(--ink-4)" }}
								transition="all 0.15s"
								onClick={onExitToDeviceSelect}
								className="electrobun-webkit-app-region-no-drag"
								fontFamily={FONT_MONO}
								>{vaultView ? uiText("Wallets") : uiText("Exit")}</Box>
						)}
						{isEmulator && (
							<>
								<EmulatorBadge refreshKey={`${label}|${firmwareVersion}|${connectedDeviceId}`} fontFamily={FONT_MONO} />
								{(onStopEmulator || onExitToDeviceSelect) && (
									<Box
										as="button"
										minW="58px"
										h="28px"
										px="2"
										gap="1.5"
										flexShrink={0}
										borderRadius="md"
										display="flex"
										alignItems="center"
										justifyContent="center"
										fontSize="11px"
										fontWeight="700"
										color="var(--rose)"
										bg="rgba(var(--rose-rgb),0.10)"
										border="1px solid rgba(var(--rose-rgb),0.3)"
										cursor="pointer"
										_hover={{ bg: "rgba(var(--rose-rgb),0.25)" }}
										transition="all 0.15s"
										onClick={onStopEmulator || onExitToDeviceSelect}
										className="electrobun-webkit-app-region-no-drag"
										title={uiText("Stop emulator")}
										aria-label={uiText("Stop emulator")}
									>
										<svg aria-hidden="true" width="9" height="9" viewBox="0 0 9 9" fill="currentColor"><rect width="9" height="9" rx="1.5" /></svg>
										{uiText("Stop")}
									</Box>
								)}
							</>
						)}
						{passphraseActive && (
							<Flex align="center" gap="0.5" bg="rgba(var(--gold-rgb),0.10)" px="1.5" py="0.5" borderRadius="sm" color="var(--gold)">
								<PassphraseLockIcon />
								<Text fontSize="9px" fontWeight="500" letterSpacing="0.04em" textTransform="uppercase" fontFamily={FONT_MONO}>
									{t("passphraseMode")}
								</Text>
							</Flex>
						)}
						{offline && (
							<Flex align="center" gap="0.5" bg="rgba(var(--rose-rgb),0.12)" px="1.5" py="0.5" borderRadius="sm" color="var(--rose)" title={unreachableServer
								? t("offlineBannerServer", { host: unreachableServer, defaultValue: "{{host}} is not responding — your internet connection works. Device, addresses, receiving & PSBT signing (drop a PSBT here) still work; balances, history & sending are paused." })
								: t("offlineHint", { defaultValue: "No network — KeepKey Desktop is offline. Device, addresses, and signing still work." })}>
								<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
									<line x1="2" y1="2" x2="22" y2="22" />
									<path d="M8.5 16.5a5 5 0 0 1 7 0" />
									<path d="M2 8.82a15 15 0 0 1 4.17-2.65" />
									<path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76" />
									<path d="M16.85 11.25a10 10 0 0 1 2.22 1.68" />
									<path d="M5 13a10 10 0 0 1 5.24-2.76" />
									<line x1="12" y1="20" x2="12.01" y2="20" />
								</svg>
								<Text fontSize="9px" fontWeight="600" letterSpacing="0.06em" textTransform="uppercase" fontFamily={FONT_MONO}>
									{t("offline", { defaultValue: "Offline" })}
								</Text>
							</Flex>
						)}
					</Flex>
					{/* Sub-line: connection dot + version. Replaces the hot kk.gold border
					    of the old layout — same information, calmer signal. */}
					{!watchOnly && firmwareVersion ? (
						<Flex align="center" gap="1" mt="1px" lineHeight="1">
							<Box w="5px" h="5px" borderRadius="full" bg={dotColor} />
							{locked && <HeaderLock unlocking={unlocking} unlockError={unlockError} onUnlock={onUnlock} />}
							{firmwareVerified === false ? (
								<>
									<ConstructionIcon />
									<Text fontSize="10px" color="var(--violet)" fontFamily={FONT_MONO} letterSpacing="0.02em">
										v{firmwareVersion}{" "}{uiText("· dev")}</Text>
								</>
							) : needsFirmwareUpdate ? (
								<>
									<ShieldCheckIcon color="var(--gold)" />
									<Text fontSize="10px" color="var(--gold)" fontFamily={FONT_MONO} letterSpacing="0.02em">
										v{firmwareVersion}{latestFirmware ? ` → v${latestFirmware}` : ""}
									</Text>
								</>
							) : (
								<>
									<ShieldCheckIcon color="var(--teal)" />
									<Text fontSize="10px" color="var(--text-2)" fontFamily={FONT_MONO} letterSpacing="0.02em">
										v{firmwareVersion} · {connected ? uiText("connected") : uiText("offline")}
									</Text>
								</>
							)}
						</Flex>
					) : !watchOnly ? (
						<Flex align="center" gap="1" mt="1px" lineHeight="1">
							<Box w="5px" h="5px" borderRadius="full" bg={dotColor} />
							{locked && <HeaderLock unlocking={unlocking} unlockError={unlockError} onUnlock={onUnlock} />}
							<Text fontSize="10px" color="var(--text-3)" fontFamily={FONT_MONO} letterSpacing="0.02em">
								{connected ? uiText("connected") : uiText("offline")}
							</Text>
						</Flex>
					) : null}
				</Flex>
			</Flex>

			{/* Center: pill-style section nav. Icons only below 900px, and it may
			    shrink and scroll, so the right-side buttons always stay on screen. */}
			<HStack
				gap="0"
				bg="var(--ink-2)"
				border="1px solid var(--line)"
				borderRadius="999px"
				p="3px"
				minW={0}
				overflowX="auto"
				css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
				className="electrobun-webkit-app-region-no-drag"
			>
				{TAB_DEFS.filter((tab) => (!vaultView || tab.id === 'vault') && !(tab.id === "multisig" && (isBitcoinOnly || watchOnly || !multisigEnabled))).map((tab) => {
					const isActive = activeTab === tab.id
					const tabLabel = vaultView ? uiText("Vault") : tab.label
					return (
						<Box
							key={tab.id}
							as="button"
							aria-label={tabLabel}
							title={tabLabel}
							flexShrink={0}
							display="flex"
							alignItems="center"
							gap="1.5"
							px="2.5"
							py="1"
							borderRadius="999px"
							fontSize="11.5px"
							fontWeight="500"
							fontFamily={FONT_SANS}
							letterSpacing="-0.005em"
							color={isActive ? "var(--text-0)" : "var(--text-2)"}
							bg={isActive ? "var(--ink-4)" : "transparent"}
							_hover={{ color: "var(--text-0)", bg: isActive ? "var(--ink-4)" : "var(--ink-3)" }}
							transition="all 0.18s"
							cursor="pointer"
							onClick={() => onTabChange(tab.id)}
						>
							{tab.icon}
							<Box as="span" css={{ "@media (max-width: 899px)": { display: "none" } }}>{tabLabel}</Box>
						</Box>
					)
				})}
			</HStack>

			{/* Right: walletconnect + mobile + settings */}
			<Flex flex="1" justify="flex-end" align="center" gap="2" pl="2">
				{onWalletConnectToggle && !isBitcoinOnly && (
					<IconButton
						aria-label={t("walletConnect", { defaultValue: "WalletConnect" })}
						onClick={onWalletConnectToggle}
						size="sm"
						variant="ghost"
						color={walletConnectOpen ? "var(--gold)" : "var(--text-2)"}
						_hover={{ color: "var(--text-0)", bg: "var(--ink-2)" }}
						className="electrobun-webkit-app-region-no-drag"
					>
						<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
							<path d="M5.5 9.5c3.6-3.6 9.4-3.6 13 0" />
							<path d="M3 12l3 3 3-3 3 3 3-3 3 3 3-3" />
						</svg>
					</IconButton>
				)}
				{onMobileToggle && (
					<IconButton
						aria-label={t("mobileApp", { defaultValue: "Mobile App" })}
						onClick={onMobileToggle}
						size="sm"
						variant="ghost"
						color={mobileOpen ? "var(--gold)" : "var(--text-2)"}
						_hover={{ color: "var(--text-0)", bg: "var(--ink-2)" }}
						className="electrobun-webkit-app-region-no-drag"
					>
						<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
							<rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
							<line x1="12" y1="18" x2="12.01" y2="18" />
						</svg>
					</IconButton>
				)}
				<IconButton
					aria-label={t("deviceSettings")}
					onClick={onSettingsToggle}
					size="sm"
					variant="ghost"
					color={settingsOpen ? "var(--gold)" : "var(--text-2)"}
					_hover={{ color: "var(--text-0)", bg: "var(--ink-2)" }}
					className="electrobun-webkit-app-region-no-drag"
				>
					<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="12" cy="12" r="3" />
						<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
					</svg>
				</IconButton>
			</Flex>

			<WalletPictureHost ownNfts={connected && !watchOnly && !passphraseActive ? connectedDeviceId ?? null : null} />
			{walletSelectorEnabled && (
				<WalletSelector
					open={walletMenuOpen}
					close={() => setWalletMenuOpen(false)}
					anchor={walletAnchor}
					connectedDeviceId={connectedDeviceId ?? null}
					connectedLabel={label}
					watchingDeviceId={watchingDeviceId ?? null}
					onWatch={(id, lbl) => { onWatchWallet?.(id, lbl); setWalletMenuOpen(false) }}
					onReturnToConnected={() => { onReturnToConnected?.(); setWalletMenuOpen(false) }}
				/>
			)}
		</Flex>
	)
}
