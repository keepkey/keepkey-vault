import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { Box, Flex, Text, Input, Button, useBreakpointValue } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import { useUiTranslation } from "../i18n/ui"
import i18n from "../i18n"
import { useFiat } from "../lib/fiat-context"
import { getDateLocale } from "../lib/date-locale"
import { relativeTime } from "../lib/relative-time"
import { caipToNetworkId, findChainByNetwork } from "../../shared/chains"
import type { DashboardEntry, DashboardGroup } from "../../bun/dashboard-snapshot"
import { MAX_SIZE, safeUrl, type DashboardTile, type TileConfig, type TileKind, type TileLink } from "../../shared/dashboard-tiles"
import { AssetIcon } from "./AssetIcon"
import { Shield } from "./SafeMultisigView"
import { SpinningDevice } from "./v3/SpinningDevice"
import { OledText } from "./v3/DeviceScreens"
import { LogoTile } from "./v3/LogoTile"
import { Icon } from "./v3/Icon"
import kkIcon from "../assets/icon.png"

type Sources = { devices: Array<{ deviceId: string; label: string; totalUsd: number | null; updatedAt: number }>; vaults: Array<{ id: string; name: string; address: string; chainId: string }> }
type UiText = ReturnType<typeof useUiTranslation>
const ROW_PX = 138, ACTIVE_KEY = "kk.dashboard.active", KINDS: TileKind[] = ["token", "address", "keepkey", "vault"]
const ACCENT: Record<TileKind, string> = { token: "#e8b84a", address: "#6aa9ff", keepkey: "#46d39a", vault: "#b58cff" }
const SANS = "var(--font-ui-sans)", MONO = "var(--font-mono)"
const kindName = (k: TileKind, uiText: UiText) => k === "token" ? uiText("Token") : k === "address" ? uiText("Address") : k === "vault" ? uiText("Vault") : "KeepKey"
const kindHint = (k: TileKind, uiText: UiText) => k === "token" ? uiText("Price, links and notes") : k === "address" ? uiText("Bookmark any address") : k === "vault" ? uiText("A saved vault") : uiText("Total value of a KeepKey")
const field = { size: "sm" as const, bg: "var(--ink-2)", borderColor: "var(--line)", color: "var(--text-0)" }
const tool = { size: "xs" as const, variant: "ghost" as const, color: "var(--text-2)", minW: "26px", w: "26px", h: "26px", p: "0", borderRadius: "999px", _hover: { color: "var(--text-0)", bg: "var(--ink-3)" } }
const select = { background: "var(--ink-2)", color: "var(--text-0)", padding: 6, borderRadius: 6 }
const card = { p: "14px", borderRadius: "14px", bg: "var(--ink-1)", border: "1px solid var(--line)" }
const srOnly = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const

/** CAIP helpers: the chain a tile lives on, and the plain address inside an id. */
const tokenChain = (caip: string) => findChainByNetwork(caipToNetworkId(caip), caip)
/** Only contract and mint namespaces carry an address; slip44:60 or denom:uatom are not one. */
const ADDRESS_NAMESPACES = new Set(["erc20", "erc721", "erc1155", "token", "spl", "trc20"])
const tokenAddress = (caip: string) => { const asset = caip.split("/")[1] || "", i = asset.indexOf(":"); return i > 0 && ADDRESS_NAMESPACES.has(asset.slice(0, i)) ? asset.slice(i + 1) : "" }
/** The icon lookup ends in btoa, which throws on non-Latin-1 text; a typed or imported id must never crash the board. */
const iconCaip = (caip?: string) => caip && /^[\x21-\x7e]+$/.test(caip) ? caip : undefined
const vaultChain = (id: string) => findChainByNetwork(id.split(":").slice(0, 2).join(":"), undefined)
const vaultAddress = (id: string) => id.startsWith("eip155:") ? id.split(":").slice(2).join(":") : ""
const hostOf = (url: string) => { try { return new URL(url).hostname } catch { return url } }

export function SharedDashboard() {
	const uiText = useUiTranslation()
	const [groups, setGroups] = useState<DashboardGroup[]>([])
	const [activeId, setActiveId] = useState<string>(() => localStorage.getItem(ACTIVE_KEY) || "main")
	const [sources, setSources] = useState<Sources>({ devices: [], vaults: [] })
	const [prices, setPrices] = useState<Record<string, number>>({})
	const [error, setError] = useState("")
	const [adding, setAdding] = useState<TileKind | null | false>(false)
	const [editing, setEditing] = useState<string | null>(null)
	const [panel, setPanel] = useState<"export" | "import" | null>(null)
	const [renaming, setRenaming] = useState<string | null>(null)
	const [confirmDelete, setConfirmDelete] = useState(false)
	const [copied, setCopied] = useState("")
	const columns = useBreakpointValue({ base: 2, lg: 4 }) ?? 4

	const fail = (e: any, fallback: string) => setError(e?.message || fallback)
	const load = useCallback(async () => {
		try {
			const [list, src] = await Promise.all([rpcRequest<DashboardGroup[]>("getDashboard", undefined, 8000), rpcRequest<Sources>("getDashboardSources", undefined, 8000)])
			setGroups(list); setSources(src); setError("")
		} catch (e: any) { fail(e, uiText("Could not load the dashboard")) }
	}, [uiText])
	useEffect(() => { void load() }, [load])

	const active = groups.find(g => g.id === activeId) || groups[0]
	const tiles = active?.tiles ?? []
	useEffect(() => { if (active && active.id !== activeId) setActiveId(active.id) }, [active, activeId])
	const select_ = (id: string) => { setActiveId(id); localStorage.setItem(ACTIVE_KEY, id); setEditing(null); setAdding(false); setPanel(null); setConfirmDelete(false); setRenaming(null) }

	const tokenCaips = useMemo(() => [...new Set(groups.flatMap(g => g.tiles).flatMap(t => (t.config.kind === "token" ? [t.config.caip] : [])))], [groups])
	useEffect(() => {
		if (!tokenCaips.length) return
		let live = true
		rpcRequest<any>("getMarketData", { caips: tokenCaips }, 15000).then(resp => {
			const list: number[] = resp?.data || (Array.isArray(resp) ? resp : [])
			if (!live || list.length !== tokenCaips.length) return
			setPrices(Object.fromEntries(tokenCaips.map((c, i) => [c, list[i]] as const).filter(([, p]) => Number(p) > 0)))
		}).catch(() => {})
		return () => { live = false }
	}, [tokenCaips])

	const save = async (tile: DashboardTile) => { try { await rpcRequest("saveDashboardTile", tile, 8000); await load() } catch (e: any) { fail(e, uiText("Could not save the tile")) } }
	const remove = async (id: string) => { try { await rpcRequest("deleteDashboardTile", { id }, 8000); await load() } catch (e: any) { fail(e, uiText("Could not remove the tile")) } }
	const plain = (t: DashboardEntry): DashboardTile => ({ id: t.id, dashboardId: t.dashboardId, position: t.position, w: t.w, h: t.h, label: t.label, notes: t.notes, links: t.links, config: t.config })
	const resize = (t: DashboardEntry, dw: number, dh: number) => save({ ...plain(t), w: Math.min(MAX_SIZE, Math.max(1, t.w + dw)), h: Math.min(MAX_SIZE, Math.max(1, t.h + dh)) })
	const move = async (index: number, by: number) => {
		if (!tiles[index + by]) return
		const order = tiles.map(plain); [order[index], order[index + by]] = [order[index + by], order[index]]
		try { await Promise.all(order.map((t, i) => rpcRequest("saveDashboardTile", { ...t, position: i }, 8000))); await load() } catch (e: any) { fail(e, uiText("Could not reorder")) }
	}
	const open = (url: string) => { const safe = safeUrl(url); if (safe) void rpcRequest("openUrl", { url: safe }, 5000).catch(() => {}) }
	const copyTile = async (id: string) => {
		try { await navigator.clipboard.writeText(await rpcRequest<string>("exportDashboardTile", { id }, 8000)); setCopied(id); setTimeout(() => setCopied(c => c === id ? "" : c), 1800) } catch (e: any) { fail(e, uiText("Could not export the tile")) }
	}
	const newDashboard = async () => {
		try { const { id } = await rpcRequest<{ id: string }>("createDashboard", { name: uiText("Dashboard {{count}}", { count: groups.length + 1 }) }, 8000); await load(); select_(id); setRenaming(id) } catch (e: any) { fail(e, uiText("Could not add a dashboard")) }
	}
	const editingTile = editing ? tiles.find(t => t.id === editing) : undefined

	return (
		<Flex direction="column" flex="1" px="28px" py="22px" gap="16px" overflowY="auto">
			<Flex align="center" justify="space-between" gap="12px" wrap="wrap">
				<Flex align="center" gap="6px" wrap="wrap">
					{groups.map(g => (
						g.id === active?.id && renaming === g.id
							? <RenameBox key={g.id} initial={g.name} onDone={async name => { setRenaming(null); if (name && name !== g.name) { try { await rpcRequest("renameDashboard", { id: g.id, name }, 8000); await load() } catch (e: any) { fail(e, uiText("Could not rename")) } } }} />
							: <Button key={g.id} size="sm" borderRadius="999px" variant={g.id === active?.id ? "solid" : "ghost"} color={g.id === active?.id ? undefined : "var(--text-1)"} onClick={() => g.id === active?.id ? setRenaming(g.id) : select_(g.id)} title={g.id === active?.id ? uiText("Click to rename") : undefined}>{g.name} <Text as="span" fontSize="11px" opacity={0.6} ml="6px">{g.tiles.length}</Text></Button>
					))}
					<Button size="sm" variant="ghost" borderRadius="999px" color="var(--text-2)" onClick={newDashboard} title={uiText("New dashboard")} aria-label={uiText("New dashboard")}><Icon name="plus" size={14} aria-hidden="true" /></Button>
					{active && groups.length > 1 && (confirmDelete
						? <Button size="xs" colorPalette="red" onClick={async () => { try { await rpcRequest("deleteDashboard", { id: active.id }, 8000); setConfirmDelete(false); await load() } catch (e: any) { fail(e, uiText("Could not delete")) } }}>{tiles.length === 1 ? uiText("Delete “{{name}}” and its {{count}} tile?", { name: active.name, count: tiles.length }) : uiText("Delete “{{name}}” and its {{count}} tiles?", { name: active.name, count: tiles.length })}</Button>
						: <Button {...tool} onClick={() => setConfirmDelete(true)} title={uiText("Delete this dashboard")} aria-label={uiText("Delete this dashboard")}><Icon name="close" size={14} aria-hidden="true" /></Button>)}
				</Flex>
				<Flex gap="8px">
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "export" ? null : "export")}>{uiText("Export")}</Button>
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "import" ? null : "import")}>{uiText("Import")}</Button>
					<Button size="sm" onClick={() => setAdding(a => a === false ? null : false)}>{adding === false ? uiText("+ Add tile") : uiText("Close")}</Button>
				</Flex>
			</Flex>
			{error && <Text fontSize="12px" color="var(--rose)">{error}</Text>}
			{panel === "export" && active && <ExportPanel dashboardId={active.id} name={active.name} />}
			{panel === "import" && active && <ImportPanel dashboardId={active.id} onDone={async id => { await load(); if (id !== active.id) select_(id) }} />}
			{adding !== false && active && <AddTile key={String(adding)} kind={adding} sources={sources} dashboardId={active.id} next={tiles.length} onSave={async t => { await save(t); setAdding(false) }} />}

			{tiles.length === 0 && adding === false && (
				<Flex direction="column" align="center" gap="14px" py="48px" {...card} style={{ borderStyle: "dashed" }}>
					<LogoTile src={kkIcon} alt="" size={40} />
					<Text fontFamily={SANS} fontSize="18px" fontWeight="600" letterSpacing="-0.01em" color="var(--text-0)">{active?.name ? uiText("Start your {{name}}", { name: active.name }) : uiText("Start your dashboard")}</Text>
					<Text fontFamily={SANS} fontSize="13px" color="var(--text-2)" textAlign="center" maxW="420px">{uiText("One grid for every wallet. Pin the things you watch, with links to where you trade them.")}</Text>
					<Flex gap="10px" wrap="wrap" justify="center">
						{KINDS.map(k => (
							<Box key={k} as="button" onClick={() => setAdding(k)} p="12px 16px" borderRadius="12px" textAlign="left" display="flex" alignItems="center" gap="12px"
								css={{ border: `1px solid color-mix(in srgb, ${ACCENT[k]} 35%, var(--line))`, background: `color-mix(in srgb, ${ACCENT[k]} 7%, var(--ink-1))`, transition: "border-color .15s", "&:hover": { borderColor: ACCENT[k] }, "&:focus-visible": { outline: `2px solid ${ACCENT[k]}`, outlineOffset: "2px" }, "@media (prefers-reduced-motion: reduce)": { transition: "none" } }}>
								<KindMark kind={k} />
								<Box>
									<Text fontFamily={SANS} fontSize="13px" fontWeight="600" style={{ color: ACCENT[k] }}>{kindName(k, uiText)}</Text>
									<Text fontFamily={SANS} fontSize="11px" color="var(--text-2)">{kindHint(k, uiText)}</Text>
								</Box>
							</Box>
						))}
					</Flex>
				</Flex>
			)}

			<Box display="grid" gap="14px" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: `${ROW_PX}px` }}>
				{tiles.map((t, i) => {
					const accent = ACCENT[t.config.kind], selected = editing === t.id
					return (
						<Box key={t.id} p="16px" borderRadius="14px" overflow="hidden" display="flex" flexDirection="column" gap="8px" position="relative"
							css={{
								containerType: "inline-size",
								background: "var(--ink-1)",
								border: `1px solid color-mix(in srgb, ${accent} ${selected ? 70 : 22}%, var(--line))`,
								boxShadow: `inset 3px 0 0 ${accent}`,
								transition: "border-color .15s",
								"& .tile-tools": { opacity: 0, transition: "opacity .15s" },
								"&:hover, &:focus-within": { borderColor: `color-mix(in srgb, ${accent} ${selected ? 70 : 55}%, var(--line))` },
								"&:hover .tile-tools, &:focus-within .tile-tools": { opacity: 1 },
								"& button:focus-visible, & a:focus-visible": { outline: `2px solid ${accent}`, outlineOffset: "2px" },
								"@container (max-width: 259px)": { "& .kk-device": { display: "none" }, "& .kk-money": { maxWidth: "100%" } },
								// A tile too narrow for the toolbar beside its name shows a small ⋯ pill; the actions open
								// when the pointer reaches the pill or the keyboard reaches an action, so the name stays readable.
								"& .tile-more": { display: "none" },
								"@container (max-width: 439px)": {
									"& .tile-more": { display: "flex" },
									"& .tile-tools": { right: "6px", maxWidth: "calc(100% - 12px)", flexWrap: "wrap", justifyContent: "flex-end" },
									"& .tile-tools > [aria-hidden=true]:not(.tile-more)": { display: "none" },
									"& .tile-tools button": { minWidth: "24px", width: "24px" },
									"& .tile-tools:not(:hover):not(:focus-within) > :not(.tile-more)": { position: "absolute", clipPath: "inset(50%)", pointerEvents: "none" },
								},
								"@media (prefers-reduced-motion: reduce)": { transition: "none", "& .tile-tools": { transition: "none" } },
							}}
							style={{ gridColumn: `span ${Math.min(t.w, columns)}`, gridRow: `span ${t.h}` }}>
							<Flex className="tile-tools" role="toolbar" aria-label={uiText("Tile actions")} position="absolute" top="10px" right="10px" zIndex={2} align="center" gap="1px" p="2px" borderRadius="999px" bg="var(--ink-2)" border="1px solid var(--line-2)">
								<Button {...tool} onClick={() => move(i, -1)} disabled={i === 0} title={uiText("Move earlier")} aria-label={uiText("Move earlier")}><Icon name="back" size={14} aria-hidden="true" /></Button>
								<Button {...tool} onClick={() => move(i, 1)} disabled={i === tiles.length - 1} title={uiText("Move later")} aria-label={uiText("Move later")}><Icon name="arrowRight" size={14} aria-hidden="true" /></Button>
								<ToolRule />
								<Button {...tool} onClick={() => resize(t, t.w >= MAX_SIZE ? -(MAX_SIZE - 1) : 1, 0)} title={uiText("Wider (wraps back to narrow)")} aria-label={uiText("Wider (wraps back to narrow)")}><ResizeIcon /></Button>
								<Button {...tool} onClick={() => resize(t, 0, t.h >= MAX_SIZE ? -(MAX_SIZE - 1) : 1)} title={uiText("Taller (wraps back to short)")} aria-label={uiText("Taller (wraps back to short)")}><ResizeIcon tall /></Button>
								<ToolRule />
								<Button {...tool} onClick={() => copyTile(t.id)} title={uiText("Copy this tile to share")} aria-label={uiText("Copy this tile to share")}><Icon name={copied === t.id ? "check" : "copy"} size={14} aria-hidden="true" /></Button>
								<Button {...tool} onClick={() => setEditing(editing === t.id ? null : t.id)} title={uiText("Edit")} aria-label={uiText("Edit")} aria-pressed={selected}><Icon name="edit" size={14} aria-hidden="true" /></Button>
								<ToolRule />
								<Button {...tool} _hover={{ color: "var(--rose)", bg: "var(--ink-3)" }} onClick={() => remove(t.id)} title={uiText("Remove")} aria-label={uiText("Remove")}><Icon name="close" size={14} aria-hidden="true" /></Button>
								<span aria-live="polite" style={srOnly}>{copied === t.id ? uiText("Copied") : ""}</span>
								<Box className="tile-more" aria-hidden="true" w="26px" h="26px" alignItems="center" justifyContent="center" color="var(--text-2)"><MoreIcon /></Box>
							</Flex>
							<TileFace tile={t} price={t.config.kind === "token" ? prices[t.config.caip] : undefined} onOpen={open} />
						</Box>
					)
				})}
			</Box>
			{editingTile && <EditTile key={editingTile.id} tile={plain(editingTile)} onSave={async t => { await save(t); setEditing(null) }} onCancel={() => setEditing(null)} />}
		</Flex>
	)
}

function ToolRule() {
	return <Box aria-hidden="true" w="1px" h="14px" mx="2px" bg="var(--line-2)" />
}

function ResizeIcon({ tall = false }: { tall?: boolean }) {
	return <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={tall ? { transform: "rotate(90deg)" } : undefined}><path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4" /></svg>
}

function MoreIcon() {
	return <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
}

/** The vault's mark: the in-app multisig shield on a violet plate, with the chain it lives on. */
function VaultMark({ chainCaip, chainName, size = 44 }: { chainCaip?: string; chainName?: string; size?: number }) {
	return (
		<Box position="relative" flexShrink={0} w={`${size}px`} h={`${size}px`} borderRadius={size > 30 ? "10px" : "8px"} display="flex" alignItems="center" justifyContent="center"
			css={{ background: `color-mix(in srgb, ${ACCENT.vault} 14%, var(--ink-2))`, boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${ACCENT.vault} 45%, transparent)`, color: ACCENT.vault, "& svg": { width: `${Math.round(size * 0.55)}px`, height: `${Math.round(size * 0.55)}px` } }}>
			<Shield />
			{chainCaip && size > 30 && <ChainBadge caip={chainCaip} name={chainName} />}
		</Box>
	)
}

/** The chain a mark lives on, bottom-right. Same icon lookup as the coin itself (bundled first). */
function ChainBadge({ caip, name, size = 18 }: { caip: string; name?: string; size?: number }) {
	return <Box position="absolute" right="-5px" bottom="-5px"><AssetIcon caip={caip} size={size} alt={name} ring="var(--ink-1)" /></Box>
}

function CoinMark({ caip, alt, size, ring, chainCaip, chainName }: { caip: string; alt: string; size: number; ring: string; chainCaip?: string; chainName?: string }) {
	return (
		<Box position="relative" flexShrink={0}>
			<AssetIcon caip={iconCaip(caip)} alt={alt} size={size} ring={ring} />
			{chainCaip && chainCaip !== caip && <ChainBadge caip={chainCaip} name={chainName} size={size >= 48 ? 22 : 16} />}
		</Box>
	)
}

/** Small marks for the empty board's kind buttons. */
function KindMark({ kind }: { kind: TileKind }) {
	if (kind === "keepkey") return <LogoTile src={kkIcon} alt="" size={28} />
	if (kind === "vault") return <VaultMark size={28} />
	return (
		<Box flexShrink={0} w="28px" h="28px" borderRadius="full" display="flex" alignItems="center" justifyContent="center" css={{ boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${ACCENT[kind]} 55%, transparent)`, color: ACCENT[kind] }}>
			<Icon name={kind === "token" ? "plus" : "eye"} size={14} aria-hidden="true" />
		</Box>
	)
}

/** Large figure: the whole dollars carry the size; symbol and cents step back. */
function Money({ usd }: { usd: number }) {
	const { locale, privateModeEnabled } = useFiat()
	if (privateModeEnabled) return <>••••••</>
	const options: Intl.NumberFormatOptions = { style: "currency", currency: "USD", maximumFractionDigits: usd < 1 ? 6 : 2 }
	let parts: Intl.NumberFormatPart[]
	try { parts = new Intl.NumberFormat(locale, options).formatToParts(usd) } catch { parts = new Intl.NumberFormat("en-US", options).formatToParts(usd) }
	if (usd < 1) return <span style={{ fontSize: "0.8em" }}>{parts.map(p => p.value).join("")}</span>
	return <>{parts.map((p, i) => p.type === "currency"
		? <span key={i} style={{ fontSize: "0.5em", fontWeight: 400, color: "var(--text-2)", verticalAlign: "0.42em", letterSpacing: 0 }}>{p.value}</span>
		: p.type === "decimal" || p.type === "fraction"
			? <span key={i} style={{ fontSize: "0.5em", fontWeight: 400, color: "var(--text-2)", letterSpacing: "-0.02em" }}>{p.value}</span>
			: <span key={i}>{p.value}</span>)}</>
}

/** Full address in groups of four. Spacing is margin, not spaces, so a selection copies it whole. */
function AddressGroups({ value }: { value: string }) {
	const head = value.startsWith("0x") ? ["0x"] : []
	const groups = [...head, ...(value.slice(head.length ? 2 : 0).match(/.{1,4}/g) || [])]
	return <Text as="span" fontFamily={MONO} fontSize="12px" lineHeight="1.6" color="var(--text-1)" title={value}>{groups.map((g, i) => <span key={i} style={{ display: "inline-block", marginRight: i < groups.length - 1 ? ".35em" : 0 }}>{g}</span>)}</Text>
}

function CopyButton({ value, label }: { value: string; label: string }) {
	const uiText = useUiTranslation()
	const [done, setDone] = useState(false)
	const copy = () => { void navigator.clipboard.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1600) }).catch(() => {}) }
	return (
		<>
			<Button {...tool} flexShrink={0} onClick={copy} title={label} aria-label={label}><Icon name={done ? "check" : "copy"} size={14} aria-hidden="true" /></Button>
			<span aria-live="polite" style={srOnly}>{done ? uiText("Copied") : ""}</span>
		</>
	)
}

type Face = {
	object?: ReactNode
	title: string
	subline?: string
	sublineTitle?: string
	main?: ReactNode
	address?: { value: string; label: string; onFace: boolean }
	device?: ReactNode
	/** Centre of the single pool of light behind the object. */
	pool?: string
}

function TileFace({ tile, price, onOpen }: { tile: DashboardEntry; price?: number; onOpen: (url: string) => void }) {
	const uiText = useUiTranslation()
	const c = tile.config, v = tile.value, accent = ACCENT[c.kind], tall = tile.h >= 2
	// Same mark size across a row: 36 like a 1-row coin, 44 once the tile is wider or taller.
	const markSize = tall || tile.w >= 2 ? 44 : 36
	const big = (child: ReactNode, cls?: string) => <Text className={cls} fontFamily={MONO} fontWeight="500" fontSize="clamp(24px, 10cqi, 36px)" letterSpacing="-0.04em" lineHeight="1" color="var(--text-0)" whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis" css={{ fontVariantNumeric: "tabular-nums" }}>{child}</Text>
	const quiet = (text: string) => <Text fontFamily={SANS} fontSize="13px" color="var(--text-2)">{text}</Text>
	let face: Face

	if (c.kind === "token") {
		const chain = tokenChain(c.caip), size = tall ? 56 : 36
		face = {
			object: <CoinMark caip={c.caip} alt={tile.label || "?"} size={size} ring={`color-mix(in srgb, ${accent} 45%, transparent)`} chainCaip={chain?.caip} chainName={chain?.coin} />,
			title: tile.label || uiText("Token"),
			subline: chain ? uiText("Token on {{chain}}", { chain: chain.coin }) : undefined,
			main: price ? big(<Money usd={price} />) : quiet(uiText("No price available")),
			address: tokenAddress(c.caip) ? { value: tokenAddress(c.caip), label: uiText("Copy token address"), onFace: tall } : undefined,
			pool: `${16 + size / 2}px ${16 + size / 2}px`,
		}
	} else if (c.kind === "keepkey") {
		const name = tile.name && tile.name !== tile.label ? tile.name : undefined
		const cached = v.state === "cached"
		face = {
			object: <LogoTile src={kkIcon} alt="" size={markSize} />,
			title: tile.label || tile.name || "KeepKey",
			subline: tile.label ? name : undefined,
			main: cached
				? <Box className="kk-money" maxW={tall && tile.w < 2 ? "calc(100% - 150px)" : undefined}>
					{big(<Money usd={v.usd} />)}
					<Text mt="6px" fontFamily={MONO} fontSize="11px" color="var(--text-2)" title={new Date(v.asOf).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" })}>{uiText("Updated {{time}}", { time: relativeTime(v.asOf, i18n.resolvedLanguage) })}</Text>
				</Box>
				: quiet(uiText("No saved balance for this KeepKey")),
			// The device itself only where it is big enough to read and there is a balance to stand behind.
			// Straight on: at this size the turned pose showed the side face as a bright seam.
			device: tall && cached && (
				<Box className="kk-device" position="absolute" right={tile.w >= 2 ? "28px" : "8px"} bottom={tile.w >= 2 ? "28px" : "18px"} pointerEvents="none" css={{ "& .kk-sd-stage": { transform: "none !important" } }}>
					<Box position="absolute" inset="-40px" css={{ background: `radial-gradient(closest-side, color-mix(in srgb, ${accent} 16%, transparent), transparent)` }} />
					<SpinningDevice motion="still" scale={tile.w >= 2 ? 0.56 : 0.34} screen={<OledText kicker="KEEPKEY" headline={tile.name} />} showWordmark={false} />
				</Box>
			),
			pool: tall && cached ? undefined : `${16 + markSize / 2}px ${16 + markSize / 2}px`,
		}
	} else if (c.kind === "vault") {
		const chain = vaultChain(c.vaultId), address = vaultAddress(c.vaultId)
		face = {
			object: <VaultMark chainCaip={chain?.caip} chainName={chain?.coin} size={markSize} />,
			title: tile.label || tile.name || uiText("Vault"),
			subline: c.vaultId.startsWith("eip155:") && chain ? uiText("Safe on {{chain}}", { chain: chain.coin }) : c.vaultId.includes(":policy:") ? uiText("Bitcoin multisig") : uiText("Shared vault"),
			sublineTitle: c.vaultId,
			address: address ? { value: address, label: uiText("Copy address"), onFace: true } : undefined,
			pool: `${16 + markSize / 2}px ${16 + markSize / 2}px`,
		}
	} else {
		const chain = findChainByNetwork(c.networkId, undefined)
		const where = chain ? uiText("Address on {{chain}}", { chain: chain.coin }) : uiText("Address")
		face = {
			object: <AssetIcon caip={iconCaip(chain?.caip || c.networkId)} alt={chain?.coin || "?"} size={36} ring={`color-mix(in srgb, ${accent} 45%, transparent)`} />,
			title: tile.label || where,
			subline: tile.label ? where : undefined,
			sublineTitle: c.networkId,
			address: { value: c.address, label: uiText("Copy address"), onFace: true },
			pool: "34px 34px",
		}
	}

	const footerCopy = face.address && !face.address.onFace
	return (
		<>
			{face.pool && <Box aria-hidden="true" position="absolute" inset="0" pointerEvents="none" css={{ background: `radial-gradient(140px circle at ${face.pool}, color-mix(in srgb, ${accent} 16%, transparent), transparent)` }} />}
			{face.device}
			<Flex position="relative" align="center" gap="12px" minW="0">
				{face.object}
				<Box minW="0">
					<Text fontFamily={SANS} fontSize={tile.w >= 2 ? "18px" : "15px"} fontWeight="600" letterSpacing="-0.01em" lineHeight="1.25" color="var(--text-0)" truncate>{face.title}</Text>
					{face.subline && <Text fontFamily={SANS} fontSize="12px" lineHeight="1.4" color="var(--text-2)" truncate title={face.sublineTitle}>{face.subline}</Text>}
				</Box>
			</Flex>
			{face.main && <Box position="relative" mt={tall ? "6px" : "2px"}>{face.main}</Box>}
			{face.address?.onFace && (
				<Flex position="relative" align="flex-start" gap="4px" minW="0">
					<Box minW="0" flex="0 1 auto" overflow="hidden" css={{ display: "-webkit-box", WebkitLineClamp: tall ? 3 : 2, WebkitBoxOrient: "vertical" }}><AddressGroups value={face.address.value} /></Box>
					<CopyButton value={face.address.value} label={face.address.label} />
				</Flex>
			)}
			{tile.notes && tall && (
				<Text position="relative" flex="1" minH="0" overflow="hidden" fontFamily={SANS} fontSize="13px" lineHeight="1.5" color="var(--text-1)" maxW="64ch" whiteSpace="pre-wrap"
					css={{ maskImage: "linear-gradient(to bottom, #000 calc(100% - 18px), transparent)" }}>{tile.notes}</Text>
			)}
			{(tile.links.length > 0 || footerCopy) && (
				<Flex position="relative" mt="auto" pt="8px" gap="6px" align="center" wrap="wrap">
					{tile.links.map((l, k) => {
						const venue = l.title || hostOf(l.url), trade = l.kind === "trade"
						return (
							<Button key={k} size="xs" h="26px" px="10px" gap="6px" borderRadius="999px" fontFamily={SANS} fontSize="12px" fontWeight="500" variant="outline" onClick={() => onOpen(l.url)}
								css={trade
									? { background: `color-mix(in srgb, ${accent} 14%, var(--ink-2))`, borderColor: `color-mix(in srgb, ${accent} 45%, transparent)`, color: "var(--text-0)", "&:hover": { background: `color-mix(in srgb, ${accent} 24%, var(--ink-2))` } }
									: { borderColor: "var(--line-2)", color: "var(--text-1)", "&:hover": { color: "var(--text-0)", background: "var(--ink-2)" } }}>
								{trade ? uiText("Trade on {{venue}}", { venue }) : venue}
								<Icon name="external" size={12} aria-hidden="true" />
							</Button>
						)
					})}
					{footerCopy && <Box ml="auto"><CopyButton value={face.address!.value} label={face.address!.label} /></Box>}
				</Flex>
			)}
		</>
	)
}

function RenameBox({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
	const [v, setV] = useState(initial)
	return <Input {...field} autoFocus w="170px" maxLength={40} value={v} onChange={e => setV(e.target.value)} onBlur={() => onDone(v.trim())} onKeyDown={e => { if (e.key === "Enter") onDone(v.trim()); if (e.key === "Escape") onDone(initial) }} />
}

function AddTile({ kind: preset, sources, dashboardId, next, onSave }: { kind: TileKind | null; sources: Sources; dashboardId: string; next: number; onSave: (t: DashboardTile) => Promise<void> }) {
	const uiText = useUiTranslation()
	const [kind, setKind] = useState<TileKind>(preset ?? "token")
	const [a, setA] = useState(""), [b, setB] = useState("")
	const config: TileConfig | null = kind === "token" ? (a.trim() ? { kind, caip: a.trim() } : null)
		: kind === "address" ? (a.trim() && b.trim() ? { kind, networkId: a.trim(), address: b.trim() } : null)
		: kind === "keepkey" ? (a ? { kind, deviceId: a } : null) : (a ? { kind, vaultId: a } : null)
	return (
		<Flex direction="column" gap="8px" {...card}>
			<Flex gap="6px">{KINDS.map(k => <Button key={k} size="xs" borderRadius="999px" variant={kind === k ? "solid" : "outline"} onClick={() => { setKind(k); setA(""); setB("") }}>{kindName(k, uiText)}</Button>)}</Flex>
			{kind === "token" && <Input {...field} placeholder={uiText("Asset id, e.g. eip155:8453/erc20:0x… or solana:…/token:…")} value={a} onChange={e => setA(e.target.value)} />}
			{kind === "address" && <><Input {...field} placeholder={uiText("Network, e.g. eip155:1")} value={a} onChange={e => setA(e.target.value)} /><Input {...field} placeholder={uiText("Address")} value={b} onChange={e => setB(e.target.value)} /></>}
			{kind === "keepkey" && <select value={a} onChange={e => setA(e.target.value)} style={select}><option value="">{uiText("Choose a KeepKey")}</option>{sources.devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId}</option>)}</select>}
			{kind === "vault" && <select value={a} onChange={e => setA(e.target.value)} style={select}><option value="">{uiText("Choose a vault")}</option>{sources.vaults.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
			<Button size="sm" disabled={!config} onClick={() => config && onSave({ id: Math.random().toString(36).slice(2, 10), dashboardId, position: next, w: 1, h: 1, label: "", notes: "", links: [], config })}>{uiText("Add")}</Button>
		</Flex>
	)
}

function EditTile({ tile, onSave, onCancel }: { tile: DashboardTile; onSave: (t: DashboardTile) => Promise<void>; onCancel: () => void }) {
	const uiText = useUiTranslation()
	const [label, setLabel] = useState(tile.label), [notes, setNotes] = useState(tile.notes)
	const [links, setLinks] = useState<TileLink[]>(tile.links)
	const bad = links.some(l => !safeUrl(l.url))
	const set = (i: number, patch: Partial<TileLink>) => setLinks(links.map((x, k) => k === i ? { ...x, ...patch } : x))
	return (
		<Flex direction="column" gap="8px" {...card}>
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">{uiText("Edit tile")}</Text>
			<Input {...field} placeholder={uiText("Label (shown on the tile header)")} maxLength={60} value={label} onChange={e => setLabel(e.target.value)} />
			<textarea placeholder={uiText("Notes")} maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} rows={3} style={{ ...select, padding: 8 }} />
			{links.map((l, i) => (
				<Flex key={i} gap="6px">
					<Input {...field} placeholder={uiText("Title")} maxLength={60} value={l.title} onChange={e => set(i, { title: e.target.value })} />
					<Input {...field} placeholder="https://…" value={l.url} onChange={e => set(i, { url: e.target.value })} />
					<Button size="xs" variant={l.kind === "trade" ? "solid" : "outline"} onClick={() => set(i, { kind: l.kind === "trade" ? "link" : "trade" })} title={uiText("Mark as a place to trade")}>{uiText("Trade")}</Button>
					<Button size="xs" variant="ghost" onClick={() => setLinks(links.filter((_, k) => k !== i))}>✕</Button>
				</Flex>
			))}
			<Flex gap="8px">
				<Button size="xs" variant="outline" disabled={links.length >= 20} onClick={() => setLinks([...links, { title: "", url: "", kind: "link" }])}>{uiText("+ Link")}</Button>
				<Box flex="1" />
				<Button size="sm" variant="ghost" onClick={onCancel}>{uiText("Cancel")}</Button>
				<Button size="sm" disabled={bad} onClick={() => onSave({ ...tile, label, notes, links })}>{uiText("Save")}</Button>
			</Flex>
			{bad && <Text fontSize="11px" color="var(--rose)">{uiText("Every link must be an http or https address.")}</Text>}
		</Flex>
	)
}

function ExportPanel({ dashboardId, name }: { dashboardId: string; name: string }) {
	const uiText = useUiTranslation()
	const [includePrivate, setIncludePrivate] = useState(false)
	const [text, setText] = useState("")
	const [copied, setCopied] = useState(false)
	useEffect(() => { setCopied(false); rpcRequest<string>("exportDashboard", { dashboardId, includePrivate }, 8000).then(setText).catch(e => setText(e?.message || uiText("Could not export"))) }, [dashboardId, includePrivate])
	return (
		<Flex direction="column" gap="8px" {...card}>
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">{uiText("Export “{{name}}”", { name })}</Text>
			<Text fontSize="12px" color="var(--text-2)">{uiText("Send the text to a friend; they paste it into Import and get this dashboard. Tokens, links and notes only by default. To share one tile, use the copy button on the tile.")}</Text>
			<label style={{ fontSize: 12, color: "var(--text-1)" }}><input type="checkbox" checked={includePrivate} onChange={e => setIncludePrivate(e.target.checked)} /> {uiText("Also include my addresses, KeepKeys and vaults (they name your accounts, so only for your own backup)")}</label>
			<textarea readOnly value={text} rows={6} style={{ ...select, padding: 8, fontFamily: "monospace", fontSize: 11 }} />
			<Button size="sm" onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true)) }}>{copied ? uiText("Copied") : uiText("Copy")}</Button>
		</Flex>
	)
}

function ImportPanel({ dashboardId, onDone }: { dashboardId: string; onDone: (dashboardId: string) => Promise<void> }) {
	const uiText = useUiTranslation()
	const [json, setJson] = useState("")
	const [result, setResult] = useState<{ added: number; skipped: string[] } | null>(null)
	const [error, setError] = useState("")
	const run = async () => {
		try { const r = await rpcRequest<{ added: number; skipped: string[]; dashboardId: string }>("importDashboard", { json, dashboardId }, 8000); setResult(r); setError(""); await onDone(r.dashboardId) } catch (e: any) { setError(e?.message || uiText("Could not import")) }
	}
	return (
		<Flex direction="column" gap="8px" {...card}>
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">{uiText("Import")}</Text>
			<Text fontSize="12px" color="var(--text-2)">{uiText("A whole dashboard becomes a new dashboard; a single tile is added here. Links from someone else open in your browser only when you click them.")}</Text>
			<textarea placeholder={uiText("Paste a shared dashboard or tile")} value={json} onChange={e => setJson(e.target.value)} rows={6} style={{ ...select, padding: 8, fontFamily: "monospace", fontSize: 11 }} />
			<Button size="sm" disabled={!json.trim()} onClick={run}>{uiText("Import")}</Button>
			{error && <Text fontSize="12px" color="var(--rose)">{error}</Text>}
			{result && <Text fontSize="12px" color="var(--text-1)">{result.added === 1 ? uiText("Added {{count}} tile.", { count: result.added }) : uiText("Added {{count}} tiles.", { count: result.added })}{result.skipped.length ? ` ${uiText("Left out: {{items}}", { items: result.skipped.join("; ") })}` : ""}</Text>}
		</Flex>
	)
}
