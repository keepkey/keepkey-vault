import { useEffect, useMemo, useState } from "react"
import { Box, Flex, Text, VStack, HStack, Image, Button, Spinner, IconButton, chakra } from "@chakra-ui/react"
import { FaChevronRight, FaEye, FaEyeSlash, FaShieldAlt } from "react-icons/fa"
import { useTranslation } from "react-i18next"
import { rpcRequest, onRpcMessage } from "../lib/rpc"
import { useFiat } from "../lib/fiat-context"
import { formatBalance } from "../lib/formatting"
import { DUST_USD } from "../lib/token-dust"
import { defiPositionName, defiVisibilityKey, splitDefiPositions } from "../lib/defi-position"
import { DefiPositionDialog } from "./DefiPositionDialog"
import { IlliquidMark } from "./IlliquidMark"
import type { DefiPosition } from "../../shared/types"

interface DefiPositionsPanelProps {
	/** EVM address to look up DeFi positions for. */
	address: string | null
	/**
	 * Positions sourced from GetPortfolioBalances (includeDefi=true). When
	 * provided, the panel skips its RPC fetch and renders directly. Used by
	 * AssetPage to surface server-merged DeFi without re-fetching.
	 */
	positions?: DefiPosition[]
}

/**
 * DeFi positions for an EVM address, rendered below the token table.
 *
 * Primary source: `props.positions` (server-merged via GetPortfolioBalances
 * includeDefi=true on dashboard refresh). Falls back to the legacy
 * `getDefiPositions` RPC when no props are provided — keeps the panel
 * functional against pre-v1.4 servers that don't return defiPositions.
 *
 * Hide-dust mirrors the token table: zero-USD positions are tucked behind a
 * "show hidden" toggle.
 */
export function DefiPositionsPanel({ address, positions: positionsFromProps }: DefiPositionsPanelProps) {
	const { t } = useTranslation("asset")
	const { fmtCompact } = useFiat()
	const [fetchedPositions, setFetchedPositions] = useState<DefiPosition[]>([])
	const [loading, setLoading] = useState(false)
	const [loaded, setLoaded] = useState(false)
	const [showHidden, setShowHidden] = useState(false)
	const [selectedPosition, setSelectedPosition] = useState<DefiPosition | null>(null)

	useEffect(() => { setSelectedPosition(null) }, [address])

	// "Mark as safe" for a filtered (no USD value) position, stored with the token overrides.
	const [visibility, setVisibility] = useState<Record<string, 'visible' | 'hidden'>>({})
	useEffect(() => {
		const refetch = () => rpcRequest<Record<string, 'visible' | 'hidden'>>('getTokenVisibilityMap', undefined, 5000).then(setVisibility).catch(() => {})
		refetch()
		return onRpcMessage('token-visibility-changed', refetch)
	}, [])
	const setSafe = (pos: DefiPosition, safe: boolean) => {
		const caip = defiVisibilityKey(pos)
		void rpcRequest(safe ? 'setTokenVisibility' : 'removeTokenVisibility', safe ? { caip, status: 'visible' } : { caip }, 5000).catch(() => {})
		setVisibility(prev => { const next = { ...prev }; if (safe) next[caip] = 'visible'; else delete next[caip]; return next })
	}

	const positions = positionsFromProps ?? fetchedPositions

	useEffect(() => {
		// When the parent supplied positions, we trust them — no RPC, no spinner.
		if (positionsFromProps !== undefined) { setLoaded(true); return }
		if (!address) { setFetchedPositions([]); setLoaded(true); return }
		let cancelled = false
		setLoading(true)
		rpcRequest<DefiPosition[]>("getDefiPositions", { address }, 30000)
			.then((res) => { if (!cancelled) setFetchedPositions(Array.isArray(res) ? res : []) })
			.catch((e) => { if (!cancelled) { console.warn("[DefiPanel] fetch failed:", e); setFetchedPositions([]) } })
			.finally(() => { if (!cancelled) { setLoading(false); setLoaded(true) } })
		return () => { cancelled = true }
	}, [address, positionsFromProps])

	// Hide-dust: zero-USD positions hidden behind a toggle (same rule as tokens).
	const { live, dust } = useMemo(() => splitDefiPositions(positions, visibility), [positions, visibility])

	const totalUsd = useMemo(() => live.reduce((sum, p) => sum + (p.balanceUsd || 0), 0), [live])

	// Nothing to show and nothing loading → render nothing (keeps the view tidy
	// for addresses with no DeFi activity).
	if (loaded && !loading && positions.length === 0) return null

	const renderRow = (pos: DefiPosition, key: string) => {
		const safe = visibility[defiVisibilityKey(pos)] === 'visible'
		return (
		<Flex key={key} align="center" gap="1">
		<chakra.button
			flex="1"
			minW="0"
			type="button"
			onClick={(event) => { event.stopPropagation(); setSelectedPosition(pos) }}
			aria-label={t("defiViewDetails", { name: defiPositionName(pos) })}
			aria-haspopup="dialog"
			textAlign="left"
			cursor="pointer"
			_hover={{ bg: "rgba(var(--tint),0.04)" }}
			_focusVisible={{ outline: "2px solid", outlineColor: "kk.gold", outlineOffset: "2px" }}
			className="v3-glass-row"
			w="100%"
			py="2"
			px="3"
			bg="transparent"
			borderRadius="12px"
			opacity={pos.balanceUsd > 0 || safe || pos.illiquid ? 1 : 0.6}
			transition="all 0.15s"
		>
			<Flex align="center" justify="space-between">
				<HStack gap="2" flex="1" minW="0">
					{pos.icon && (
						<Image src={pos.icon} alt={pos.symbol} w="24px" h="24px" borderRadius="full" flexShrink={0} bg="gray.700" />
					)}
					<Box minW="0">
						<HStack gap="1.5">
							<Text fontSize="sm" fontWeight="600" color="var(--text-0)" lineHeight="1.2" truncate>
								{defiPositionName(pos)}
							</Text>
							{pos.metaType && (
								<Text fontSize="9px" bg="rgba(96,165,250,0.15)" color="var(--blue)" px="1" py="0.5" borderRadius="sm" lineHeight="1" textTransform="capitalize">
									{pos.metaType}
								</Text>
							)}
						</HStack>
						<HStack gap="1.5" mt="0.5">
							{pos.protocol && (
								<Text fontSize="10px" color="kk.textSecondary" lineHeight="1.2" textTransform="capitalize" truncate>
									{pos.protocol}
								</Text>
							)}
							{pos.network && (
								<Text fontSize="9px" color="kk.textMuted" lineHeight="1.2" truncate>
									{pos.network}
								</Text>
							)}
						</HStack>
					</Box>
				</HStack>
				<Box textAlign="right" flexShrink={0}>
					{(() => {
						// Surface the absolute amount alongside USD. Three sources, in
						// order of preference:
						//   1. Legacy classifier shape (pos.balance + pos.symbol)
						//   2. Server-merged single-constituent (tokens[0].balance + symbol)
						//   3. Server-merged multi-constituent — combine token symbols
						let amount: string | null = null
						let symbol: string | undefined
						let titleFull: string | undefined
						if (pos.balance && Number(pos.balance) > 0) {
							amount = formatBalance(pos.balance)
							symbol = pos.symbol
							titleFull = `${pos.balance} ${pos.symbol || ''}`.trim()
						} else if (pos.tokens && pos.tokens.length > 0) {
							const withBal = pos.tokens.filter(t => t.balance && Number(t.balance) > 0)
							if (withBal.length === 1) {
								amount = formatBalance(withBal[0].balance!)
								symbol = withBal[0].symbol
								titleFull = `${withBal[0].balance} ${withBal[0].symbol || ''}`.trim()
							} else if (withBal.length > 1) {
								amount = withBal.map(t => `${formatBalance(t.balance!)} ${t.symbol || ''}`.trim()).join(' · ')
								titleFull = withBal.map(t => `${t.balance} ${t.symbol || ''}`.trim()).join('  +  ')
							}
						}
						// Worth less than a cent: "$0.00" says nothing, so the amount leads alone.
						const amountText = amount && `${amount}${symbol ? ` ${symbol}` : ''}`
						const amountOnly = !!amountText && pos.balanceUsd < DUST_USD && !(pos.illiquid && (pos.indicativeValueUsd ?? 0) > 0)
						return (
							<>
								<Text
									fontSize="13px"
									fontFamily="mono"
									fontWeight="600"
									color="var(--text-0)"
									lineHeight="1.2"
									title={titleFull}
									cursor={titleFull ? "help" : undefined}
								>
									{pos.illiquid && !(pos.balanceUsd > 0) && (pos.indicativeValueUsd ?? 0) > 0
										? <>{fmtCompact(pos.indicativeValueUsd!)}<IlliquidMark /></>
										: amountOnly ? amountText : fmtCompact(pos.balanceUsd)}
								</Text>
								{amountText && !amountOnly && (
									<Text
										fontSize="11px"
										color="kk.textMuted"
										lineHeight="1.3"
										mt="0.5"
										fontFamily="mono"
										title={titleFull}
										cursor={titleFull ? "help" : undefined}
									>
										{amountText}
									</Text>
								)}
							</>
						)
					})()}
				</Box>
				<Box as={FaChevronRight} color="kk.textMuted" fontSize="10px" ml="3" flexShrink={0} aria-hidden="true" />
			</Flex>
		</chakra.button>
		{(pos.balanceUsd ?? 0) <= 0 && !pos.illiquid && (safe
			? <IconButton aria-label={t("revertToAutoDetect")} title={t("revertToAutoDetect")} size="xs" variant="ghost" color="kk.textMuted" _hover={{ color: "orange.400" }} onClick={() => setSafe(pos, false)}><FaEyeSlash /></IconButton>
			: <IconButton aria-label={t("markAsSafe")} title={t("markAsSafe")} size="xs" variant="ghost" color="green.500" _hover={{ bg: "rgba(72,187,120,0.15)" }} onClick={() => setSafe(pos, true)}><FaShieldAlt /></IconButton>)}
		</Flex>
		)
	}

	return (
		<Box>
			{selectedPosition && <DefiPositionDialog position={selectedPosition} address={address} onClose={() => setSelectedPosition(null)} />}
			<Flex align="center" justify="space-between" mb="3" px="1">
				<Text fontSize="11px" fontWeight="500" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em">
					{t("defiPositions")}{live.length > 0 && ` · ${live.length}`}
				</Text>
				<HStack gap="2">
					{loading && <Spinner size="xs" color="kk.gold" />}
					{totalUsd >= DUST_USD && (
						<Text fontSize="12px" fontFamily="mono" color="var(--text-2)" fontWeight="500">{fmtCompact(totalUsd)}</Text>
					)}
				</HStack>
			</Flex>

			{live.length > 0 ? (
				<VStack gap="0" align="stretch">
					{live.map((p, i) => renderRow(p, `live-${i}`))}
				</VStack>
			) : (
				!loading && <Text fontSize="11px" color="kk.textMuted" px="1">{t("noDefiPositions")}</Text>
			)}

			{dust.length > 0 && (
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
						{showHidden ? t("hideFiltered", { count: dust.length }) : t("showFiltered", { count: dust.length })}
					</Button>
					{showHidden && (
						<VStack gap="0" align="stretch" mt="2">
							{dust.map((p, i) => renderRow(p, `dust-${i}`))}
						</VStack>
					)}
				</Box>
			)}
		</Box>
	)
}
