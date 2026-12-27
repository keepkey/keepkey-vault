import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { Box, Flex, Text, Input, Button, Dialog, Portal, useBreakpointValue } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import { Z } from "../lib/z-index"
import { moveItem, snapSize, stepSize } from "../lib/dashboard-layout"
import { useUiTranslation } from "../i18n/ui"
import i18n from "../i18n"
import { useFiat } from "../lib/fiat-context"
import { getDateLocale } from "../lib/date-locale"
import { relativeTime } from "../lib/relative-time"
import { formatCompactBalance } from "../lib/formatting"
import { DUST_USD } from "../lib/token-dust"
import { caipToNetworkId, findChainByNetwork } from "../../shared/chains"
import type { DashboardEntry, DashboardGroup } from "../../bun/dashboard-snapshot"
import { ALL_EVM, KEEPKEY_COLORS, MAX_SIZE, safeUrl, type AddressPortfolio, type DashboardTile, type TileKind, type TileLink } from "../../shared/dashboard-tiles"
import { AddTileDialog } from "./AddTileDialog"
import { AddressIdenticon } from "./AddressIdenticon"
import { AssetIcon } from "./AssetIcon"
import { ChainContextMenu, isContextMenuKey, type ChainMenuItem } from "./ChainContextMenu"
import { Shield } from "./SafeMultisigView"
import { DeviceModel, KEEPKEY_COLOR_HEX } from "./v3/DeviceModel"
import { LogoTile } from "./v3/LogoTile"
import { Icon } from "./v3/Icon"
import kkIcon from "../assets/icon.png"

export type Sources = { devices: Array<{ deviceId: string; label: string; totalUsd: number | null; updatedAt: number }>; vaults: Array<{ id: string; name: string; address: string; chainId: string }> }
type UiText = ReturnType<typeof useUiTranslation>
type Drag = { id: string; order: string[]; x: number; y: number; ox: number; oy: number; w: number; h: number }
const ROW_PX = 138, GAP_PX = 14, DRAG_START_PX = 5, ACTIVE_KEY = "kk.dashboard.active", KINDS: TileKind[] = ["token", "address", "keepkey", "vault"]
const ACCENT: Record<TileKind, string> = { token: "var(--tile-token)", address: "var(--tile-address)", keepkey: "var(--tile-keepkey)", vault: "var(--tile-vault)" }
const SANS = "var(--font-ui-sans)", MONO = "var(--font-mono)"
export const kindName = (k: TileKind, uiText: UiText) => k === "token" ? uiText("Token") : k === "address" ? uiText("Address") : k === "vault" ? uiText("Vault") : "KeepKey"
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
/** Tiles that watch an address: its own, or a Safe's. */
const watched = (c: DashboardTile["config"]) => c.kind === "address" ? { networkId: c.networkId, address: c.address }
	: c.kind === "vault" && vaultAddress(c.vaultId) ? { networkId: c.vaultId.split(":").slice(0, 2).join(":"), address: vaultAddress(c.vaultId) } : null
const shortAddress = (a: string) => a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
/** undefined: still reading. null: could not be read. */
type Watch = AddressPortfolio | null | undefined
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
	// Moving and resizing happen only while customizing, so reading the board can never disturb it.
	const [customizing, setCustomizing] = useState(false)
	const [menu, setMenu] = useState<{ x: number; y: number; for: "board" | "boards" | { tile: string }; trigger?: HTMLElement | null } | null>(null)
	const [announce, setAnnounce] = useState("")
	// A tile being dragged: the live order (the grid reflows as it moves) and where the pointer holds it.
	const [drag, setDrag] = useState<Drag | null>(null)
	// A tile being resized from its corner: the size it snaps to so far.
	const [sizing, setSizing] = useState<{ id: string; w: number; h: number } | null>(null)
	const columns = useBreakpointValue({ base: 2, lg: 4 }) ?? 4
	const gridRef = useRef<HTMLDivElement>(null)
	const tileEls = useRef(new Map<string, HTMLElement>())
	const penEls = useRef(new Map<string, HTMLElement>())
	const dragRef = useRef<Drag | null>(null)
	const sizeRef = useRef<{ id: string; x: number; y: number; w: number; h: number; colPx: number; next: { w: number; h: number } } | null>(null)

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
	const select_ = (id: string) => { setActiveId(id); localStorage.setItem(ACTIVE_KEY, id); setEditing(null); setAdding(false); setPanel(null); setConfirmDelete(false); setRenaming(null); setCustomizing(false) }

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

	// What the addresses on this board hold. The backend keeps each one five minutes, so opening the board again is free.
	const [watch, setWatch] = useState<Record<string, AddressPortfolio | null>>({})
	const readWatch = useCallback((t: DashboardEntry, force = false) => {
		const params = watched(t.config)
		if (!params) return
		if (force) setWatch(w => { const next = { ...w }; delete next[t.id]; return next })
		rpcRequest<AddressPortfolio>("getAddressPortfolio", { ...params, force }, 60000)
			.then(p => setWatch(w => ({ ...w, [t.id]: p }))).catch(() => setWatch(w => ({ ...w, [t.id]: w[t.id] ?? null })))
	}, [])
	const watchKey = tiles.flatMap(t => { const w = watched(t.config); return w ? [`${t.id}:${w.networkId}`] : [] }).sort().join()
	const tilesRef = useRef(tiles); tilesRef.current = tiles
	useEffect(() => {
		if (!watchKey) return
		const read = () => { for (const t of tilesRef.current) readWatch(t) }
		read()
		const timer = setInterval(read, 5 * 60_000)
		return () => clearInterval(timer)
	}, [watchKey, readWatch])

	const save = async (tile: DashboardTile) => { try { await rpcRequest("saveDashboardTile", tile, 8000); await load() } catch (e: any) { fail(e, uiText("Could not save the tile")) } }
	const remove = async (id: string) => { try { await rpcRequest("deleteDashboardTile", { id }, 8000); await load() } catch (e: any) { fail(e, uiText("Could not remove the tile")) } }
	const plain = (t: DashboardEntry): DashboardTile => ({ id: t.id, dashboardId: t.dashboardId, position: t.position, w: t.w, h: t.h, label: t.label, notes: t.notes, links: t.links, config: t.config })
	const nameOf = (t: DashboardEntry) => t.label || t.name || kindName(t.config.kind, uiText)
	/** Shows the change at once, then saves it; a failed save puts the board back and says so. */
	const optimistic = async (next: DashboardEntry[], persist: () => Promise<unknown>, failText: string) => {
		const before = groups, id = active?.id
		setGroups(gs => gs.map(g => g.id === id ? { ...g, tiles: next } : g))
		try { await persist(); setError("") } catch (e: any) { setGroups(before); fail(e, failText) }
	}
	const reorder = (ids: string[], movedId: string) => {
		if (!active || ids.join() === tiles.map(t => t.id).join()) return
		const byId = new Map(tiles.map(t => [t.id, t] as const)), moved = byId.get(movedId)
		if (moved) setAnnounce(uiText("Moved {{name}} to position {{position}} of {{count}}", { name: nameOf(moved), position: ids.indexOf(movedId) + 1, count: ids.length }))
		void optimistic(ids.map((id, position) => ({ ...byId.get(id)!, position })), () => rpcRequest("reorderDashboardTiles", { dashboardId: active.id, ids }, 8000), uiText("Could not reorder"))
	}
	const setSize = (t: DashboardEntry, w: number, h: number) => {
		if (w === t.w && h === t.h) return
		setAnnounce(uiText("{{name}} is now {{w}} wide and {{h}} tall", { name: nameOf(t), w: Math.min(w, columns), h }))
		void optimistic(tiles.map(x => x.id === t.id ? { ...x, w, h } : x), () => rpcRequest("saveDashboardTile", { ...plain(t), w, h }, 8000), uiText("Could not save the tile"))
	}
	const move = (index: number, by: number) => { if (tiles[index + by]) reorder(moveItem(tiles, index, index + by).map(t => t.id), tiles[index].id) }

	// Drag to rearrange. The pointer is followed on window, because the grid moves the dragged tile's
	// element as the order changes. Escape puts everything back.
	const endDrag = useRef<() => void>(() => {})
	// WebKit ignores the unprefixed property, so both are set.
	const noSelect = (on: boolean) => { const st = document.body.style; st.userSelect = st.webkitUserSelect = on ? "none" : "" }
	const grab = (e: ReactPointerEvent<HTMLElement>, t: DashboardEntry) => {
		if (!customizing || e.button !== 0 || dragRef.current || sizeRef.current || (e.target as HTMLElement).closest("button, a, input, textarea, select, [data-no-drag]")) return
		const r = e.currentTarget.getBoundingClientRect(), start = { x: e.clientX, y: e.clientY }, original = tiles.map(x => x.id)
		let over = t.id
		const onMove = (ev: PointerEvent) => {
			// No button held means the release was lost (ctrl-click opens a menu and sends no pointerup): end without moving.
			if ((ev.buttons & 1) === 0) { finish(false); return }
			let d = dragRef.current
			if (!d) {
				if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_START_PX) return
				d = { id: t.id, order: original, x: 0, y: 0, ox: start.x - r.left, oy: start.y - r.top, w: r.width, h: r.height }
				noSelect(true)
			}
			// WebKit keeps growing the selection the press started, so it is cleared on every move.
			window.getSelection()?.removeAllRanges()
			const inside = (el?: HTMLElement) => { const b = el?.getBoundingClientRect(); return !!b && ev.clientX >= b.left && ev.clientX <= b.right && ev.clientY >= b.top && ev.clientY <= b.bottom }
			let order = d.order
			const hit = order.find(id => id !== t.id && inside(tileEls.current.get(id)))
			if (hit && hit !== over) { order = moveItem(order, order.indexOf(t.id), order.indexOf(hit)); over = hit }
			else if (!hit) {
				over = ""
				// Past the last tile (below it, or right of it on its row): drop at the end.
				const last = tileEls.current.get(order[order.length - 1])?.getBoundingClientRect(), grid = gridRef.current?.getBoundingClientRect()
				if (last && grid && order[order.length - 1] !== t.id && ev.clientY <= grid.bottom + ROW_PX && (ev.clientY > last.bottom || (ev.clientY >= last.top && ev.clientX > last.right))) order = moveItem(order, order.indexOf(t.id), order.length - 1)
			}
			d = { ...d, order, x: ev.clientX, y: ev.clientY }
			dragRef.current = d; setDrag(d)
			// Near the top or bottom of the scrolling board, keep scrolling.
			const scroller = gridRef.current?.parentElement, box = scroller?.getBoundingClientRect()
			if (scroller && box) { if (ev.clientY < box.top + 48) scroller.scrollBy(0, -16); else if (ev.clientY > box.bottom - 48) scroller.scrollBy(0, 16) }
		}
		const finish = (commit: boolean) => {
			window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onCancel); window.removeEventListener("keydown", onKey, true)
			window.removeEventListener("contextmenu", onCancel); window.removeEventListener("blur", onCancel); document.removeEventListener("selectstart", onSelect)
			const d = dragRef.current
			dragRef.current = null; setDrag(null)
			if (d) { noSelect(false); window.getSelection()?.removeAllRanges() }
			if (d && commit) reorderRef.current(d.order, t.id)
		}
		const onUp = () => finish(true), onCancel = () => finish(false)
		const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape" && dragRef.current) { ev.preventDefault(); ev.stopPropagation(); finish(false) } }
		const onSelect = (ev: Event) => { if (dragRef.current) ev.preventDefault() }
		window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", onUp); window.addEventListener("pointercancel", onCancel); window.addEventListener("keydown", onKey, true)
		window.addEventListener("contextmenu", onCancel); window.addEventListener("blur", onCancel); document.addEventListener("selectstart", onSelect)
		endDrag.current = onCancel
	}
	// The drop is saved with the handler of the render it ends in, so it sees the tiles as they are then.
	const reorderRef = useRef(reorder); reorderRef.current = reorder
	useEffect(() => () => endDrag.current(), [])

	// Drag the bottom-right corner to resize; it snaps to whole cells. Arrow keys on the same handle step one cell.
	const startResize = (e: ReactPointerEvent<HTMLElement>, t: DashboardEntry) => {
		if (e.button !== 0 || dragRef.current) return
		e.preventDefault(); e.stopPropagation()
		const grid = gridRef.current?.getBoundingClientRect()
		if (!grid) return
		sizeRef.current = { id: t.id, x: e.clientX, y: e.clientY, w: t.w, h: t.h, colPx: (grid.width - (columns - 1) * GAP_PX) / columns, next: { w: t.w, h: t.h } }
		setSizing({ id: t.id, w: t.w, h: t.h })
		e.currentTarget.setPointerCapture(e.pointerId)
	}
	const moveResize = (e: ReactPointerEvent<HTMLElement>) => {
		const s = sizeRef.current
		if (!s) return
		const next = snapSize(s, e.clientX - s.x, e.clientY - s.y, { colPx: s.colPx, rowPx: ROW_PX, gap: GAP_PX, columns, max: MAX_SIZE })
		if (next.w !== s.next.w || next.h !== s.next.h) { s.next = next; setSizing({ id: s.id, ...next }) }
	}
	const endResize = (t: DashboardEntry, commit: boolean) => {
		const s = sizeRef.current
		if (!s) return
		sizeRef.current = null; setSizing(null)
		if (commit) setSize(t, s.next.w, s.next.h)
	}
	const keyResize = (e: ReactKeyboardEvent<HTMLElement>, t: DashboardEntry) => {
		const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key]
		if (!step) return
		e.preventDefault()
		const next = stepSize(t, step[0], step[1], columns, MAX_SIZE)
		setSize(t, next.w, next.h)
	}
	const shown = drag ? drag.order.map(id => tiles.find(t => t.id === id)).filter((t): t is DashboardEntry => !!t) : tiles
	const dragged = drag ? tiles.find(t => t.id === drag.id) : undefined
	const open = (url: string) => { const safe = safeUrl(url); if (safe) void rpcRequest("openUrl", { url: safe }, 5000).catch(() => {}) }
	const copyTile = async (id: string) => {
		try { await navigator.clipboard.writeText(await rpcRequest<string>("exportDashboardTile", { id }, 8000)); setCopied(id); setTimeout(() => setCopied(c => c === id ? "" : c), 1800) } catch (e: any) { fail(e, uiText("Could not export the tile")) }
	}
	const newDashboard = async () => {
		try { const { id } = await rpcRequest<{ id: string }>("createDashboard", { name: uiText("Dashboard {{count}}", { count: groups.length + 1 }) }, 8000); await load(); select_(id); setRenaming(id) } catch (e: any) { fail(e, uiText("Could not add a dashboard")) }
	}
	const openTileMenu = (id: string) => { const trigger = penEls.current.get(id), r = trigger?.getBoundingClientRect(); if (r) setMenu({ x: r.left, y: r.bottom + 6, for: { tile: id }, trigger }) }
	const menuItems = (): ChainMenuItem[] => {
		const what = menu?.for
		if (what === "boards") return [
			...groups.map(g => ({ key: g.id, label: g.name, checked: g.id === active?.id, onSelect: () => select_(g.id) })),
			{ key: "new", label: uiText("New dashboard"), divider: true, onSelect: () => void newDashboard() },
			{ key: "rename", label: uiText("Rename"), divider: true, onSelect: () => setRenaming(active?.id ?? null) },
			...(tiles.length ? [{ key: "export", label: uiText("Export"), onSelect: () => setPanel("export") }] : []),
			{ key: "import", label: uiText("Import"), onSelect: () => setPanel("import") },
			...(groups.length > 1 ? [{ key: "delete", label: uiText("Delete"), divider: true, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
		]
		if (what === "board") return [
			{ key: "token", label: uiText("Add a token"), onSelect: () => setAdding("token") },
			{ key: "address", label: uiText("Add an address"), onSelect: () => setAdding("address") },
			{ key: "keepkey", label: uiText("Add a KeepKey"), onSelect: () => setAdding("keepkey") },
			{ key: "vault", label: uiText("Add a vault"), onSelect: () => setAdding("vault") },
			...(tiles.length ? [{ key: "customize", label: customizing ? uiText("Done customizing") : uiText("Customize"), divider: true, onSelect: () => setCustomizing(on => !on) }] : []),
			{ key: "new", label: uiText("New dashboard"), divider: !tiles.length, onSelect: () => void newDashboard() },
		]
		const at = typeof what === "object" ? tiles.findIndex(t => t.id === what.tile) : -1, t = tiles[at]
		if (!t) return []
		const c = t.config, address = c.kind === "address" ? c.address : c.kind === "vault" ? vaultAddress(c.vaultId) : c.kind === "token" ? tokenAddress(c.caip) : ""
		const sizes: Array<[string, number, number]> = [[uiText("Small"), 1, 1], [uiText("Wide"), 2, 1], [uiText("Tall"), 1, 2], [uiText("Large"), 2, 2]]
		return [
			{ key: "edit", label: uiText("Edit"), onSelect: () => setEditing(t.id) },
			...(c.kind === "keepkey" ? [{ key: "color", label: uiText("Change color"), onSelect: () => setEditing(t.id) }] : []),
			...(address ? [{ key: "address", label: uiText("Copy address"), onSelect: () => void navigator.clipboard.writeText(address).then(() => { setCopied(t.id); setTimeout(() => setCopied(""), 1800) }).catch(() => {}) }] : []),
			...(c.kind === "address" && c.networkId.startsWith("eip155:") && c.networkId !== ALL_EVM ? [{ key: "all-evm", label: uiText("Show all EVM networks"), onSelect: () => void save({ ...plain(t), config: { ...c, networkId: ALL_EVM } }) }] : []),
			...(watched(c) ? [{ key: "refresh", label: uiText("Refresh balance"), onSelect: () => readWatch(t, true) }] : []),
			{ key: "share", label: uiText("Copy this tile to share"), onSelect: () => void copyTile(t.id) },
			...sizes.map(([label, w, h], i) => ({ key: `${w}x${h}`, label, checked: t.w === w && t.h === h, divider: i === 0, onSelect: () => setSize(t, w, h) })),
			...(at > 0 ? [{ key: "earlier", label: uiText("Move earlier"), divider: true, onSelect: () => move(at, -1) }] : []),
			...(at < tiles.length - 1 ? [{ key: "later", label: uiText("Move later"), divider: at === 0, onSelect: () => move(at, 1) }] : []),
			{ key: "remove", label: uiText("Remove"), divider: true, danger: true, onSelect: () => void remove(t.id) },
		]
	}
	const editingTile = editing ? tiles.find(t => t.id === editing) : undefined

	return (
		<Flex direction="column" flex="1" px="28px" py="22px" gap="16px" overflowY="auto"
			onContextMenu={(e: ReactMouseEvent<HTMLElement>) => { if (e.defaultPrevented || (e.target as HTMLElement).closest("input, textarea")) return; e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, for: "board" }) }}>
			<Flex align="center" justify="space-between" gap="12px" wrap="wrap">
				{active && renaming === active.id
					? <RenameBox key={active.id} initial={active.name} onDone={async name => { setRenaming(null); if (name && name !== active.name) { try { await rpcRequest("renameDashboard", { id: active.id, name }, 8000); await load() } catch (e: any) { fail(e, uiText("Could not rename")) } } }} />
					: <Box as="button" display="flex" alignItems="center" gap="8px" minW="0" px="10px" py="4px" ml="-10px" borderRadius="10px" cursor="pointer" color="var(--text-0)" aria-haspopup="menu" aria-expanded={menu?.for === "boards"} title={uiText("Your dashboards")}
						css={{ "& svg": { color: "var(--text-2)", flex: "none" }, "&:hover, &[aria-expanded=true]": { background: "rgba(var(--tint),.06)" }, "&:focus-visible": { outline: "2px solid var(--gold)" } }}
						onClick={(e: ReactMouseEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); setMenu(m => m?.for === "boards" ? null : { x: r.left, y: r.bottom + 6, for: "boards", trigger: e.currentTarget }) }}>
						<Text as="h1" m="0" fontSize="22px" fontWeight="600" letterSpacing="-0.01em" lineHeight="1.3" truncate>{active?.name ?? ""}</Text>
						<Icon name="chevronDown" size={16} aria-hidden="true" />
					</Box>}
				<Flex gap="8px">
					{tiles.length > 0 && <Button size="sm" variant={customizing ? "solid" : "outline"} aria-pressed={customizing} onClick={() => setCustomizing(on => !on)}>{customizing ? uiText("Done") : uiText("Customize")}</Button>}
					{!customizing && tiles.length > 0 && <Button size="sm" onClick={() => setAdding(null)}>{uiText("+ Add tile")}</Button>}
				</Flex>
			</Flex>
			{confirmDelete && active && (
				<Flex {...card} align="center" justify="space-between" gap="12px" wrap="wrap" role="alertdialog" aria-label={uiText("Delete this dashboard")}>
					<Text fontSize="14px" color="var(--text-0)">{tiles.length === 1 ? uiText("Delete “{{name}}” and its {{count}} tile?", { name: active.name, count: tiles.length }) : uiText("Delete “{{name}}” and its {{count}} tiles?", { name: active.name, count: tiles.length })}</Text>
					<Flex gap="8px">
						<Button size="sm" variant="ghost" autoFocus onClick={() => setConfirmDelete(false)}>{uiText("Cancel")}</Button>
						<Button size="sm" colorPalette="red" onClick={async () => { try { await rpcRequest("deleteDashboard", { id: active.id }, 8000); setConfirmDelete(false); await load() } catch (e: any) { fail(e, uiText("Could not delete")) } }}>{uiText("Delete")}</Button>
					</Flex>
				</Flex>
			)}
			{error && <Text fontSize="12px" color="var(--rose)">{error}</Text>}
			{panel === "export" && active && <ExportPanel dashboardId={active.id} name={active.name} />}
			{panel === "import" && active && <ImportPanel dashboardId={active.id} onDone={async id => { await load(); if (id !== active.id) select_(id) }} />}
			{adding !== false && active && <AddTileDialog kind={adding ?? "token"} board={active.name} tiles={tiles} sources={sources} mark={kind => <KindMark kind={kind} />} onClose={() => setAdding(false)}
				onAdd={(config, label) => { setAdding(false); void save({ id: Math.random().toString(36).slice(2, 10), dashboardId: active.id, position: tiles.length, w: 1, h: 1, label, notes: "", links: [], config }) }} />}

			{tiles.length === 0 && (
				<Box w="100%" maxW="1080px" mx="auto" pt={{ base: "20px", md: "48px" }}>
					<Text as="h1" m="0" fontSize={{ base: "28px", md: "36px" }} fontWeight="500" letterSpacing="-0.01em" lineHeight="1.15" color="var(--text-0)">{active?.name ? uiText("Start your {{name}}", { name: active.name }) : uiText("Start your dashboard")}</Text>
					<Text mt="12px" fontSize="15px" lineHeight="1.5" color="var(--text-2)" maxW="520px">{uiText("One grid for every wallet. Pin the things you watch, with links to where you trade them.")}</Text>
					{/* Same cards as Explore. The kind's colour stays on its mark; the board's tiles use it later. */}
					<Box mt="32px" display="grid" gap="16px" gridTemplateColumns="repeat(auto-fill, minmax(220px, 1fr))">
						{KINDS.map(k => (
							<Box key={k} as="button" onClick={() => setAdding(k)} p="20px" borderRadius="var(--r-lg)" textAlign="left" display="flex" flexDirection="column" alignItems="flex-start" gap="16px" cursor="pointer"
								css={{ border: "1px solid var(--line)", background: "var(--glass)", transition: "background .15s, border-color .15s", "&:hover": { borderColor: "var(--line-2)", background: "rgba(var(--tint),.06)" }, "&:focus-visible": { outline: "2px solid var(--gold)", outlineOffset: "2px" } }}>
								<KindMark kind={k} />
								<Box>
									<Text fontSize="15px" fontWeight="600" color="var(--text-0)">{kindName(k, uiText)}</Text>
									<Text mt="2px" fontSize="13px" lineHeight="1.45" color="var(--text-2)">{kindHint(k, uiText)}</Text>
								</Box>
							</Box>
						))}
					</Box>
				</Box>
			)}

			<Box ref={gridRef} display="grid" gap={`${GAP_PX}px`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: `${ROW_PX}px` }}>
				{shown.map(t => {
					const accent = ACCENT[t.config.kind], selected = editing === t.id
					const bare = t.config.kind === "keepkey", placeholder = drag?.id === t.id, live = sizing?.id === t.id ? { ...t, w: sizing.w, h: sizing.h } : t
					return (
						<Box key={t.id} ref={(el: HTMLDivElement | null) => { if (el) tileEls.current.set(t.id, el); else tileEls.current.delete(t.id) }}
							onPointerDown={e => grab(e, t)} onDragStart={e => e.preventDefault()}
							onContextMenu={(e: ReactMouseEvent<HTMLElement>) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, for: { tile: t.id }, trigger: penEls.current.get(t.id) }) }}
							onKeyDown={(e: ReactKeyboardEvent<HTMLElement>) => { if (isContextMenuKey(e)) { e.preventDefault(); openTileMenu(t.id) } }}
							p={bare ? "0" : "16px"} borderRadius="14px" overflow={bare ? "visible" : "hidden"} display="flex" flexDirection="column" gap="8px" position="relative"
							css={{
								containerType: "inline-size",
								cursor: drag ? "grabbing" : customizing ? "grab" : undefined,
								background: bare ? "transparent" : "var(--ink-1)",
								border: bare && !selected ? `1px ${customizing ? "dashed var(--line-2)" : "solid transparent"}` : selected ? `1px solid color-mix(in srgb, ${accent} 70%, var(--line))` : "1px solid var(--line)",
								transition: "border-color .15s",
								"& .tile-more, & .tile-resize": { opacity: customizing || (menu && typeof menu.for === "object" && menu.for.tile === t.id) ? 1 : 0, transition: "opacity .15s" },
								"&:hover, &:focus-within": { borderColor: `color-mix(in srgb, ${accent} ${selected ? 70 : 40}%, var(--line))` },
								"&:hover .tile-more, & .tile-more:focus-visible": { opacity: 1 },
								// The drop spot: where the dragged tile will land, dashed in its colour.
								...(placeholder ? { background: `color-mix(in srgb, ${accent} 8%, transparent)`, border: `2px dashed color-mix(in srgb, ${accent} 70%, transparent)`, boxShadow: "none", "& > *": { visibility: "hidden" } } : {}),
								// The size a resize will save, outlined while the corner is held.
								...(live !== t ? { border: `2px dashed ${accent}`, "& .tile-resize": { opacity: 1 } } : {}),
								"& button:focus-visible, & a:focus-visible": { outline: `2px solid ${accent}`, outlineOffset: "2px" },
								"@media (prefers-reduced-motion: reduce)": { transition: "none", "& .tile-more, & .tile-resize": { transition: "none" } },
							}}
							style={{ gridColumn: `span ${Math.min(live.w, columns)}`, gridRow: `span ${live.h}` }}>
							<Button {...tool} className="tile-more" ref={(el: HTMLButtonElement | null) => { if (el) penEls.current.set(t.id, el); else penEls.current.delete(t.id) }} onClick={() => openTileMenu(t.id)} position="absolute" top="8px" right="8px" zIndex={2} bg="var(--ink-2)" border="1px solid var(--line-2)" title={uiText("Tile actions")} aria-label={`${uiText("Tile actions")}: ${nameOf(t)}`} aria-haspopup="menu"><MoreIcon /></Button>
							<TileFace tile={live} columns={columns} watch={watch[t.id]} price={t.config.kind === "token" ? prices[t.config.caip] : undefined} onOpen={open} />
							{live !== t && <Box aria-hidden="true" position="absolute" right="34px" bottom="9px" zIndex={2} px="8px" py="2px" borderRadius="999px" bg="var(--ink-2)" border={`1px solid ${accent}`} fontFamily={MONO} fontSize="11px" color="var(--text-0)">{Math.min(live.w, columns)} × {live.h}</Box>}
							{customizing && <Box as="button" className="tile-resize" title={uiText("Resize: drag the corner, or use the arrow keys")} aria-label={uiText("Resize: drag the corner, or use the arrow keys")}
								onPointerDown={e => startResize(e, t)} onPointerMove={moveResize} onPointerUp={() => endResize(t, true)} onPointerCancel={() => endResize(t, false)} onLostPointerCapture={() => endResize(t, true)} onKeyDown={e => keyResize(e, t)}
								position="absolute" right="0" bottom="0" zIndex={2} w="18px" h="18px" display="flex" alignItems="center" justifyContent="center" borderRadius="6px" color="var(--text-2)" bg="transparent" border="0" p="0"
								css={{ cursor: "nwse-resize", touchAction: "none", "&:hover": { color: accent }, "&:focus-visible": { outline: `2px solid ${accent}`, outlineOffset: "-2px", color: accent } }}>
								<CornerIcon />
							</Box>}
						</Box>
					)
				})}
				{customizing && !drag && (
					<Box as="button" onClick={() => setAdding(null)} display="flex" alignItems="center" justifyContent="center" gap="8px" borderRadius="14px" border="1.5px dashed var(--line-2)" bg="transparent" color="var(--text-1)" fontFamily={SANS} fontSize="14px" cursor="pointer"
						_hover={{ color: "var(--text-0)", borderColor: "var(--text-2)", bg: "rgba(var(--tint),.04)" }} _focusVisible={{ outline: "2px solid var(--gold)", outlineOffset: "2px" }}>
						<Icon name="plus" size={16} aria-hidden="true" />{uiText("Add a tile")}
					</Box>
				)}
			</Box>
			<span aria-live="polite" style={srOnly}>{announce}{copied && uiText("Copied")}</span>
			{menu && <ChainContextMenu x={menu.x} y={menu.y} key={`${menu.x},${menu.y}`} returnFocusTo={menu.trigger} onClose={() => setMenu(null)}
				label={menu.for === "boards" ? uiText("Your dashboards") : menu.for === "board" ? active?.name ?? "" : uiText("Tile actions")} items={menuItems()} />}
			{drag && dragged && (
				<Portal>
					<Box aria-hidden="true" position="fixed" left="0" top="0" zIndex={Z.dialog} pointerEvents="none" p={dragged.config.kind === "keepkey" ? "0" : "16px"} borderRadius="14px" overflow={dragged.config.kind === "keepkey" ? "visible" : "hidden"} display="flex" flexDirection="column" gap="8px"
						css={{
							containerType: "inline-size",
							...(dragged.config.kind === "keepkey" ? {} : { background: "var(--ink-1)", border: `1px solid ${ACCENT[dragged.config.kind]}`, boxShadow: `0 18px 40px rgba(0,0,0,calc(.55 * var(--shade)))` }), transform: "rotate(-1deg)",
							"@media (prefers-reduced-motion: reduce)": { transform: "none" },
						}}
						style={{ width: drag.w, height: drag.h, translate: `${drag.x - drag.ox}px ${drag.y - drag.oy}px` }}>
						<TileFace tile={dragged} columns={columns} watch={watch[dragged.id]} price={dragged.config.kind === "token" ? prices[dragged.config.caip] : undefined} onOpen={() => {}} />
					</Box>
				</Portal>
			)}
			{editingTile && <EditTile key={editingTile.id} tile={plain(editingTile)} name={nameOf(editingTile)} returnFocus={() => penEls.current.get(editingTile.id) ?? null} onSave={async t => { await save(t); setEditing(null) }} onCancel={() => setEditing(null)} />}
		</Flex>
	)
}

/** Two diagonal strokes in the corner: the usual resize grip. */
function CornerIcon() {
	return <svg width={12} height={12} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true"><path d="M10.5 4.5l-6 6M10.5 8.5l-2 2" /></svg>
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
function Money({ usd, quiet = "var(--text-2)" }: { usd: number; quiet?: string }) {
	const { locale, privateModeEnabled } = useFiat()
	if (privateModeEnabled) return <>••••••</>
	const options: Intl.NumberFormatOptions = { style: "currency", currency: "USD", maximumFractionDigits: usd < 1 ? 6 : 2 }
	let parts: Intl.NumberFormatPart[]
	try { parts = new Intl.NumberFormat(locale, options).formatToParts(usd) } catch { parts = new Intl.NumberFormat("en-US", options).formatToParts(usd) }
	if (usd < 1) return <span style={{ fontSize: "0.8em" }}>{parts.map(p => p.value).join("")}</span>
	return <>{parts.map((p, i) => p.type === "currency"
		? <span key={i} style={{ fontSize: "0.5em", fontWeight: 400, color: quiet, verticalAlign: "0.42em", letterSpacing: 0 }}>{p.value}</span>
		: p.type === "decimal" || p.type === "fraction"
			? <span key={i} style={{ fontSize: "0.5em", fontWeight: 400, color: quiet, letterSpacing: "-0.02em" }}>{p.value}</span>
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
	/** Centre of the single pool of light behind the object. */
	pool?: string
}

function TileLinks({ tile, onOpen }: { tile: DashboardTile; onOpen: (url: string) => void }) {
	const uiText = useUiTranslation(), accent = ACCENT[tile.config.kind]
	return (
		<>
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
		</>
	)
}

/** A KeepKey is shown as itself, not as a card: its name and last known total are on its screen. */
function KeepKeyFace({ tile, onOpen }: { tile: DashboardEntry; onOpen: (url: string) => void }) {
	const uiText = useUiTranslation()
	const v = tile.value, title = tile.label || tile.name || "KeepKey"
	const own = tile.label && tile.name && tile.name !== tile.label ? tile.name : ""
	const line = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const
	return (
		<>
			<Box flex="1" minH="0" display="flex" alignItems="center" justifyContent="center" css={{ containerType: "size" }}>
				<Box w="min(100cqw, 185cqh)">
					<DeviceModel color={tile.config.kind === "keepkey" ? tile.config.color : undefined}>
						<span style={{ ...line, fontFamily: SANS, fontSize: "max(11px, 5.4cqw)", fontWeight: 600, lineHeight: 1.25 }}>{title}{own && <span style={{ fontWeight: 400, opacity: 0.65 }}> · {own}</span>}</span>
						{v.state === "cached"
							? <>
								<span style={{ ...line, marginTop: "1.6cqw", fontFamily: MONO, fontSize: "11.5cqw", fontWeight: 500, letterSpacing: "-0.04em", lineHeight: 1.05, fontVariantNumeric: "tabular-nums" }}><Money usd={v.usd} quiet="rgba(243,248,255,.68)" /></span>
								<span style={{ ...line, marginTop: "1.8cqw", fontFamily: MONO, fontSize: "max(10px, 3.4cqw)", opacity: 0.68 }} title={new Date(v.asOf).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" })}>{uiText("Updated {{time}}", { time: relativeTime(v.asOf, i18n.resolvedLanguage) })}</span>
							</>
							: <span style={{ marginTop: "2cqw", fontFamily: SANS, fontSize: "max(11px, 4cqw)", lineHeight: 1.35, opacity: 0.72 }}>{uiText("No saved balance for this KeepKey")}</span>}
					</DeviceModel>
				</Box>
			</Box>
			{tile.notes && tile.h >= 2 && <Text px="8px" fontFamily={SANS} fontSize="13px" lineHeight="1.5" color="var(--text-1)" whiteSpace="pre-wrap" overflow="hidden" css={{ display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical" }}>{tile.notes}</Text>}
			{tile.links.length > 0 && <Flex px="8px" pb="10px" gap="6px" align="center" wrap="wrap"><TileLinks tile={tile} onOpen={onOpen} /></Flex>}
		</>
	)
}

/** The largest holdings, as many whole rows as the tile has room for. */
function Holdings({ portfolio, rows, wide }: { portfolio: AddressPortfolio; rows: number; wide: boolean }) {
	const uiText = useUiTranslation(), { privateModeEnabled, fmtCompact } = useFiat()
	const room = rows * (wide ? 2 : 1), list = portfolio.holdings.slice(0, portfolio.count > room ? Math.max(1, room - 1) : room), rest = portfolio.count - list.length
	return (
		<Box position="relative" flex="1" minH="0" display="grid" alignContent="start" columnGap="28px" css={{ gridTemplateColumns: `repeat(${wide ? 2 : 1}, minmax(0, 1fr))`, gridAutoRows: "40px" }}>
			{list.map((h, i) => {
				const chain = findChainByNetwork(h.networkId, undefined), amount = h.amount ? `${formatCompactBalance(h.amount)} ${h.symbol}` : ""
				const value = h.usd >= DUST_USD ? fmtCompact(h.usd) : ""
				return (
					<Flex key={i} align="center" gap="10px" minW="0" borderTop="1px solid var(--line)" fontFamily={SANS}>
						<AssetIcon caip={iconCaip(h.caip)} iconUrl={h.icon} chainCaip={chain?.caip} size={24} alt={h.symbol} />
						<Text flex="1" minW="0" fontSize="13px" color="var(--text-0)" truncate title={h.name}>{h.symbol}<Box as="span" color="var(--text-2)" fontSize="12px" ml="6px">{chain?.coin !== h.symbol ? chain?.coin : ""}</Box></Text>
						<Text flexShrink={0} fontFamily={MONO} fontSize="12px" color="var(--text-1)" css={{ fontVariantNumeric: "tabular-nums" }} title={amount || undefined}>{privateModeEnabled ? "••••" : value || amount}</Text>
					</Flex>
				)
			})}
			{rest > 0 && room > 1 && <Flex align="center" borderTop="1px solid var(--line)" fontFamily={SANS} fontSize="13px" color="var(--text-2)">{uiText("+{{count}} more", { count: rest })}</Flex>}
		</Box>
	)
}

/** An address or a Safe: what it holds first, the address itself in the footer. */
function WatchFace({ tile, object, title, subline, address, networkId, watch, columns, onOpen }: { tile: DashboardEntry; object: ReactNode; title: string; subline?: string; address: string; networkId: string; watch: Watch; columns: number; onOpen: (url: string) => void }) {
	const uiText = useUiTranslation(), accent = ACCENT[tile.config.kind]
	const w = Math.min(tile.w, columns), tall = tile.h >= 2, explorer = findChainByNetwork(networkId === ALL_EVM ? "eip155:1" : networkId, undefined)?.explorerAddressUrl
	// Header, total, footer and padding take 154px; notes take one line more, or three once the tile has room.
	const noteLines = tile.h > 2 ? 3 : 1
	const rows = Math.floor((tile.h * ROW_PX + (tile.h - 1) * GAP_PX - 154 - (tile.notes ? 8 + noteLines * 20 : 0)) / 40)
	const quiet = (text: string) => <Text fontFamily={SANS} fontSize="13px" lineHeight="30px" color="var(--text-2)">{text}</Text>
	return (
		<>
			<Box aria-hidden="true" position="absolute" inset="0" pointerEvents="none" css={{ background: `radial-gradient(140px circle at 34px 34px, color-mix(in srgb, ${accent} 12%, transparent), transparent)` }} />
			<Flex position="relative" align="center" gap="12px" minW="0" pr="24px">
				{object}
				<Box minW="0">
					<Text fontFamily={SANS} fontSize={w >= 2 ? "18px" : "15px"} fontWeight="600" letterSpacing="-0.01em" lineHeight="1.25" color="var(--text-0)" truncate>{title}</Text>
					{subline && <Text fontFamily={SANS} fontSize="12px" lineHeight="1.4" color="var(--text-2)" truncate>{subline}</Text>}
				</Box>
			</Flex>
			<Flex position="relative" align="center" justify="space-between" gap="12px" minH="30px" data-watch-total>
				{watch === undefined ? quiet(uiText("Reading balance…")) : watch === null ? quiet(uiText("Could not read the balance"))
					: !watch.count ? quiet(watch.incomplete ? uiText("Some networks did not answer") : uiText("Nothing here yet"))
					: <Text fontFamily={MONO} fontWeight="500" fontSize={w >= 2 ? "30px" : "clamp(24px, 10cqi, 30px)"} letterSpacing="-0.04em" lineHeight="1" color="var(--text-0)" whiteSpace="nowrap" css={{ fontVariantNumeric: "tabular-nums" }}><Money usd={watch.usd} /></Text>}
				{watch && watch.count > 0 && !tall && w >= 2 && (
					<Flex align="center" minW="0">
						{watch.holdings.slice(0, 5).map((h, i) => <Box key={i} ml={i ? "-6px" : "0"} title={h.symbol}><AssetIcon caip={iconCaip(h.caip)} iconUrl={h.icon} size={24} alt={h.symbol} ring="var(--ink-1)" /></Box>)}
						{watch.count > 5 && <Text ml="6px" fontFamily={SANS} fontSize="12px" color="var(--text-2)">+{watch.count - 5}</Text>}
					</Flex>
				)}
			</Flex>
			{watch && watch.count > 0 && tall && rows > 0 && <Holdings portfolio={watch} rows={rows} wide={w >= 2} />}
			{tile.notes && tall && <Text position="relative" fontFamily={SANS} fontSize="13px" lineHeight="1.5" color="var(--text-1)" whiteSpace="pre-wrap" css={{ display: "-webkit-box", WebkitLineClamp: noteLines, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{tile.notes}</Text>}
			<Flex position="relative" mt="auto" gap="2px" align="center" minW="0" h="26px">
				<Text data-no-drag="" fontFamily={MONO} fontSize="12px" color="var(--text-2)" title={address} truncate>{w >= 2 && !tile.links.length && address.length <= 44 ? address : shortAddress(address)}</Text>
				<CopyButton value={address} label={uiText("Copy address")} />
				{explorer && <Button {...tool} flexShrink={0} onClick={() => onOpen(explorer.replace("{{address}}", address))} title={uiText("View address on explorer")} aria-label={uiText("View address on explorer")}><Icon name="external" size={14} aria-hidden="true" /></Button>}
				<Flex ml="auto" gap="6px" align="center" minW="0" overflow="hidden">
					{watch && watch.count > 0 && watch.incomplete && <Text fontFamily={SANS} fontSize="12px" color="var(--gold)" truncate title={uiText("Some networks did not answer")}>{uiText("Partial")}</Text>}
					<TileLinks tile={tile} onOpen={onOpen} />
				</Flex>
			</Flex>
		</>
	)
}

function TileFace({ tile, price, watch, columns, onOpen }: { tile: DashboardEntry; price?: number; watch?: Watch; columns: number; onOpen: (url: string) => void }) {
	const uiText = useUiTranslation()
	const { privateModeEnabled, fmtCompact } = useFiat()
	const c = tile.config, accent = ACCENT[c.kind], tall = tile.h >= 2
	// Same mark size across a row: 36 like a 1-row coin, 44 once the tile is wider or taller.
	const markSize = tall || tile.w >= 2 ? 44 : 36
	const big = (child: ReactNode, cls?: string) => <Text className={cls} fontFamily={MONO} fontWeight="500" fontSize="clamp(24px, 10cqi, 36px)" letterSpacing="-0.04em" lineHeight="1" color="var(--text-0)" whiteSpace="nowrap" overflow="hidden" textOverflow="ellipsis" css={{ fontVariantNumeric: "tabular-nums" }}>{child}</Text>
	const quiet = (text: string) => <Text fontFamily={SANS} fontSize="13px" color="var(--text-2)">{text}</Text>
	if (c.kind === "keepkey") return <KeepKeyFace tile={tile} onOpen={onOpen} />
	const target = watched(c)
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
	} else if (c.kind === "vault") {
		const chain = vaultChain(c.vaultId), address = vaultAddress(c.vaultId)
		if (target) return <WatchFace tile={tile} watch={watch} columns={columns} onOpen={onOpen} {...target} object={<VaultMark chainCaip={chain?.caip} chainName={chain?.coin} size={36} />} title={tile.label || tile.name || uiText("Vault")} subline={chain ? uiText("Safe on {{chain}}", { chain: chain.coin }) : uiText("Shared vault")} />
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
		const where = c.networkId === ALL_EVM ? uiText("All EVM networks") : chain ? uiText("Address on {{chain}}", { chain: chain.coin }) : uiText("Address")
		return <WatchFace tile={tile} watch={watch} columns={columns} onOpen={onOpen} networkId={c.networkId} address={c.address} object={c.networkId === ALL_EVM ? <AddressIdenticon seed={c.address} size={36} /> : <AssetIcon caip={iconCaip(chain?.caip || c.networkId)} alt={chain?.coin || "?"} size={36} bare />} title={tile.label || where} subline={tile.label ? where : undefined} />
	}

	const footerCopy = face.address && !face.address.onFace
	const h = tile.held, held = h ? uiText("You hold {{amount}}", { amount: privateModeEnabled ? "••••" : `${formatCompactBalance(String(h.amount))} ${h.symbol}${h.usd >= DUST_USD ? ` · ${fmtCompact(h.usd)}` : ""}` }) : ""
	return (
		<>
			{face.pool && <Box aria-hidden="true" position="absolute" inset="0" pointerEvents="none" css={{ background: `radial-gradient(140px circle at ${face.pool}, color-mix(in srgb, ${accent} 16%, transparent), transparent)` }} />}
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
					<Box data-no-drag="" minW="0" flex="0 1 auto" overflow="hidden" cursor="text" css={{ display: "-webkit-box", WebkitLineClamp: tall ? 3 : 2, WebkitBoxOrient: "vertical" }}><AddressGroups value={face.address.value} /></Box>
					<CopyButton value={face.address.value} label={face.address.label} />
				</Flex>
			)}
			{tile.notes && tall && (
				<Text position="relative" flex="1" minH="0" overflow="hidden" fontFamily={SANS} fontSize="13px" lineHeight="1.5" color="var(--text-1)" maxW="64ch" whiteSpace="pre-wrap"
					css={{ maskImage: "linear-gradient(to bottom, #000 calc(100% - 18px), transparent)" }}>{tile.notes}</Text>
			)}
			{(tile.links.length > 0 || footerCopy || held) && (
				<Flex position="relative" mt="auto" pt="8px" gap="6px" align="center" wrap="wrap">
					{held && <Text fontFamily={SANS} fontSize="12px" color="var(--text-2)" truncate>{held}</Text>}
					<TileLinks tile={tile} onOpen={onOpen} />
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

const colorName = (k: typeof KEEPKEY_COLORS[number] | undefined, uiText: UiText) => k === "gold" ? uiText("Gold") : k === "orange" ? uiText("Orange") : k === "red" ? uiText("Red") : k === "pink" ? uiText("Pink") : k === "purple" ? uiText("Purple") : k === "blue" ? uiText("Blue") : k === "green" ? uiText("Green") : uiText("Classic black")

/** The tile editor opens over the board, where the pen was pressed; Escape or Cancel closes it and focus goes back to the pen. */
function EditTile({ tile, name, returnFocus, onSave, onCancel }: { tile: DashboardTile; name: string; returnFocus: () => HTMLElement | null; onSave: (t: DashboardTile) => Promise<void>; onCancel: () => void }) {
	const uiText = useUiTranslation()
	const [label, setLabel] = useState(tile.label), [notes, setNotes] = useState(tile.notes)
	const [links, setLinks] = useState<TileLink[]>(tile.links)
	const [config, setConfig] = useState(tile.config)
	const bad = links.some(l => !safeUrl(l.url))
	const set = (i: number, patch: Partial<TileLink>) => setLinks(links.map((x, k) => k === i ? { ...x, ...patch } : x))
	return (
		<Dialog.Root open onOpenChange={({ open }) => { if (!open) onCancel() }} placement="center" scrollBehavior="inside" finalFocusEl={returnFocus}>
			<Portal>
				<Dialog.Backdrop bg="blackAlpha.700" zIndex={Z.dialog} />
				<Dialog.Positioner zIndex={Z.dialog + 1} p="4">
					<Dialog.Content w="560px" maxW="100%" maxH="85dvh" borderRadius="14px" color="var(--text-0)" css={{ background: "var(--ink-1)", border: `1px solid color-mix(in srgb, ${ACCENT[tile.config.kind]} 45%, var(--line))`, boxShadow: `0 24px 60px rgba(0,0,0,calc(.6 * var(--shade)))` }}>
						<Dialog.Header pb="2" flexDirection="column" alignItems="flex-start" gap="2px">
							<Dialog.Title fontFamily={SANS} fontSize="15px" fontWeight="600">{uiText("Edit tile")}</Dialog.Title>
							<Dialog.Description fontFamily={SANS} fontSize="12px" color="var(--text-2)">{name}</Dialog.Description>
						</Dialog.Header>
						<Dialog.Body display="flex" flexDirection="column" gap="8px">
							<Input {...field} placeholder={uiText("Label (shown on the tile header)")} aria-label={uiText("Label (shown on the tile header)")} maxLength={60} value={label} onChange={e => setLabel(e.target.value)} />
							{config.kind === "keepkey" && (
								<Box role="radiogroup" aria-label={uiText("KeepKey color")} py="4px">
									<Box w="220px" mx="auto" mb="12px" aria-hidden="true"><DeviceModel color={config.color}><span style={{ fontFamily: SANS, fontSize: "7cqw", fontWeight: 600 }}>{label || name}</span></DeviceModel></Box>
									<Flex justify="center" gap="10px" wrap="wrap">
										{([undefined, ...KEEPKEY_COLORS] as const).map(k => {
											const text = colorName(k, uiText), on = config.color === k
											return <Box key={text} as="button" role="radio" aria-checked={on} aria-label={text} title={text} onClick={() => setConfig({ kind: "keepkey", deviceId: config.deviceId, ...(k ? { color: k } : {}) })}
												w="30px" h="30px" borderRadius="full" cursor="pointer" border="0" p="0"
												css={{ background: k ? KEEPKEY_COLOR_HEX[k] : "linear-gradient(135deg, #c9ccd1 0 34%, #0b0c0f 34%)", boxShadow: on ? "0 0 0 2px var(--ink-1), 0 0 0 4px var(--text-0)" : "inset 0 0 0 1px rgba(var(--tint),.2)", "&:focus-visible": { outline: "2px solid var(--gold)", outlineOffset: "5px" } }} />
										})}
									</Flex>
								</Box>
							)}
							<textarea placeholder={uiText("Notes")} aria-label={uiText("Notes")} maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} rows={4} style={{ ...select, padding: 8, border: "1px solid var(--line)", resize: "vertical" }} />
							{links.map((l, i) => (
								<Flex key={i} gap="6px">
									<Input {...field} placeholder={uiText("Title")} aria-label={uiText("Title")} maxLength={60} value={l.title} onChange={e => set(i, { title: e.target.value })} />
									<Input {...field} placeholder="https://…" aria-label="URL" value={l.url} onChange={e => set(i, { url: e.target.value })} />
									<Button size="xs" variant={l.kind === "trade" ? "solid" : "outline"} onClick={() => set(i, { kind: l.kind === "trade" ? "link" : "trade" })} title={uiText("Mark as a place to trade")}>{uiText("Trade")}</Button>
									<Button size="xs" variant="ghost" onClick={() => setLinks(links.filter((_, k) => k !== i))} aria-label={uiText("Remove")}>✕</Button>
								</Flex>
							))}
							{bad && <Text fontSize="11px" color="var(--rose)">{uiText("Every link must be an http or https address.")}</Text>}
						</Dialog.Body>
						<Dialog.Footer gap="8px">
							<Button size="xs" variant="outline" disabled={links.length >= 20} onClick={() => setLinks([...links, { title: "", url: "", kind: "link" }])}>{uiText("+ Link")}</Button>
							<Box flex="1" />
							<Button size="sm" variant="ghost" onClick={onCancel}>{uiText("Cancel")}</Button>
							<Button size="sm" disabled={bad} onClick={() => onSave({ ...tile, label, notes, links, config })}>{uiText("Save")}</Button>
						</Dialog.Footer>
					</Dialog.Content>
				</Dialog.Positioner>
			</Portal>
		</Dialog.Root>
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
