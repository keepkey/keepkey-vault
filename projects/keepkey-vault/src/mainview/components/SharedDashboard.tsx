import { useCallback, useEffect, useMemo, useState } from "react"
import { Box, Flex, Text, Input, Button } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import { useUiTranslation } from "../i18n/ui"
import type { DashboardEntry, DashboardGroup } from "../../bun/dashboard-snapshot"
import { MAX_SIZE, safeUrl, type DashboardTile, type TileConfig, type TileKind, type TileLink } from "../../shared/dashboard-tiles"

type Sources = { devices: Array<{ deviceId: string; label: string; totalUsd: number | null; updatedAt: number }>; vaults: Array<{ id: string; name: string; address: string; chainId: string }> }
const COLUMNS = 4, ROW_PX = 138, ACTIVE_KEY = "kk.dashboard.active"
const ACCENT: Record<TileKind, string> = { token: "#e8b84a", address: "#6aa9ff", keepkey: "#46d39a", vault: "#b58cff" }
const KIND_NAME: Record<TileKind, string> = { token: "Token", address: "Address", keepkey: "KeepKey", vault: "Vault" }
const KIND_HINT: Record<TileKind, string> = { token: "Price, links and notes", address: "Bookmark any address", keepkey: "Total value of a KeepKey", vault: "A saved vault" }
const usd = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: n < 1 ? 6 : 2 })
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
const field = { size: "sm" as const, bg: "var(--bg-2)", borderColor: "var(--line)", color: "var(--text-0)" }
const tool = { size: "xs" as const, variant: "ghost" as const, color: "var(--text-2)", minW: "22px", h: "22px", px: "5px", _hover: { color: "var(--text-0)", bg: "var(--bg-2)" } }
const select = { background: "var(--bg-2)", color: "var(--text-0)", padding: 6, borderRadius: 6 }
const card = { p: "14px", borderRadius: "14px", bg: "var(--bg-1)", border: "1px solid var(--line)" }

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

	const fail = (e: any, fallback: string) => setError(e?.message || fallback)
	const load = useCallback(async () => {
		try {
			const [list, src] = await Promise.all([rpcRequest<DashboardGroup[]>("getDashboard", undefined, 8000), rpcRequest<Sources>("getDashboardSources", undefined, 8000)])
			setGroups(list); setSources(src); setError("")
		} catch (e: any) { fail(e, "Could not load the dashboard") }
	}, [])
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

	const save = async (tile: DashboardTile) => { try { await rpcRequest("saveDashboardTile", tile, 8000); await load() } catch (e: any) { fail(e, "Could not save the tile") } }
	const remove = async (id: string) => { try { await rpcRequest("deleteDashboardTile", { id }, 8000); await load() } catch (e: any) { fail(e, "Could not remove the tile") } }
	const plain = (t: DashboardEntry): DashboardTile => ({ id: t.id, dashboardId: t.dashboardId, position: t.position, w: t.w, h: t.h, label: t.label, notes: t.notes, links: t.links, config: t.config })
	const resize = (t: DashboardEntry, dw: number, dh: number) => save({ ...plain(t), w: Math.min(MAX_SIZE, Math.max(1, t.w + dw)), h: Math.min(MAX_SIZE, Math.max(1, t.h + dh)) })
	const move = async (index: number, by: number) => {
		if (!tiles[index + by]) return
		const order = tiles.map(plain); [order[index], order[index + by]] = [order[index + by], order[index]]
		try { await Promise.all(order.map((t, i) => rpcRequest("saveDashboardTile", { ...t, position: i }, 8000))); await load() } catch (e: any) { fail(e, "Could not reorder") }
	}
	const open = (url: string) => { const safe = safeUrl(url); if (safe) void rpcRequest("openUrl", { url: safe }, 5000).catch(() => {}) }
	const copyTile = async (id: string) => {
		try { await navigator.clipboard.writeText(await rpcRequest<string>("exportDashboardTile", { id }, 8000)); setCopied(id); setTimeout(() => setCopied(c => c === id ? "" : c), 1800) } catch (e: any) { fail(e, "Could not export the tile") }
	}
	const newDashboard = async () => {
		try { const { id } = await rpcRequest<{ id: string }>("createDashboard", { name: `Dashboard ${groups.length + 1}` }, 8000); await load(); select_(id); setRenaming(id) } catch (e: any) { fail(e, "Could not add a dashboard") }
	}
	const editingTile = editing ? tiles.find(t => t.id === editing) : undefined

	return (
		<Flex direction="column" flex="1" px="28px" py="22px" gap="16px" overflowY="auto">
			<Flex align="center" justify="space-between" gap="12px" wrap="wrap">
				<Flex align="center" gap="6px" wrap="wrap">
					{groups.map(g => (
						g.id === active?.id && renaming === g.id
							? <RenameBox key={g.id} initial={g.name} onDone={async name => { setRenaming(null); if (name && name !== g.name) { try { await rpcRequest("renameDashboard", { id: g.id, name }, 8000); await load() } catch (e: any) { fail(e, "Could not rename") } } }} />
							: <Button key={g.id} size="sm" borderRadius="999px" variant={g.id === active?.id ? "solid" : "ghost"} color={g.id === active?.id ? undefined : "var(--text-1)"} onClick={() => g.id === active?.id ? setRenaming(g.id) : select_(g.id)} title={g.id === active?.id ? uiText("Click to rename") : undefined}>{g.name} <Text as="span" fontSize="11px" opacity={0.6} ml="6px">{g.tiles.length}</Text></Button>
					))}
					<Button size="sm" variant="ghost" borderRadius="999px" color="var(--text-2)" onClick={newDashboard} title={uiText("New dashboard")}>+</Button>
					{active && groups.length > 1 && (confirmDelete
						? <Button size="xs" colorPalette="red" onClick={async () => { try { await rpcRequest("deleteDashboard", { id: active.id }, 8000); setConfirmDelete(false); await load() } catch (e: any) { fail(e, "Could not delete") } }}>{tiles.length === 1 ? uiText("Delete “{{name}}” and its {{count}} tile?", { name: active.name, count: tiles.length }) : uiText("Delete “{{name}}” and its {{count}} tiles?", { name: active.name, count: tiles.length })}</Button>
						: <Button {...tool} onClick={() => setConfirmDelete(true)} title={uiText("Delete this dashboard")}>✕</Button>)}
				</Flex>
				<Flex gap="8px">
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "export" ? null : "export")}>{uiText("Export")}</Button>
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "import" ? null : "import")}>{uiText("Import")}</Button>
					<Button size="sm" onClick={() => setAdding(a => a === false ? null : false)}>{adding === false ? uiText("+ Add tile") : uiText("Close")}</Button>
				</Flex>
			</Flex>
			{error && <Text fontSize="12px" color="var(--red)">{error}</Text>}
			{panel === "export" && active && <ExportPanel dashboardId={active.id} name={active.name} />}
			{panel === "import" && active && <ImportPanel dashboardId={active.id} onDone={async id => { await load(); if (id !== active.id) select_(id) }} />}
			{adding !== false && active && <AddTile key={String(adding)} kind={adding} sources={sources} dashboardId={active.id} next={tiles.length} onSave={async t => { await save(t); setAdding(false) }} />}

			{tiles.length === 0 && adding === false && (
				<Flex direction="column" align="center" gap="14px" py="56px" {...card} style={{ borderStyle: "dashed" }}>
					<Text fontSize="16px" fontWeight="600" color="var(--text-0)">{active?.name ? uiText("Start your {{name}}", { name: active.name }) : uiText("Start your dashboard")}</Text>
					<Text fontSize="13px" color="var(--text-2)" textAlign="center" maxW="420px">{uiText("One grid for every wallet. Pin the things you watch, with links to where you trade them.")}</Text>
					<Flex gap="10px" wrap="wrap" justify="center">
						{(Object.keys(KIND_NAME) as TileKind[]).map(k => (
							<Box key={k} as="button" onClick={() => setAdding(k)} p="12px 16px" borderRadius="12px" textAlign="left" css={{ border: `1px solid color-mix(in srgb, ${ACCENT[k]} 35%, var(--line))`, background: `color-mix(in srgb, ${ACCENT[k]} 7%, var(--bg-1))`, "&:hover": { borderColor: ACCENT[k] } }}>
								<Text fontSize="13px" fontWeight="600" style={{ color: ACCENT[k] }}>{KIND_NAME[k]}</Text>
								<Text fontSize="11px" color="var(--text-2)">{KIND_HINT[k]}</Text>
							</Box>
						))}
					</Flex>
				</Flex>
			)}

			<Box display="grid" gap="14px" style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))`, gridAutoRows: `${ROW_PX}px` }}>
				{tiles.map((t, i) => (
					<Box key={t.id} p="14px" borderRadius="14px" overflow="hidden" display="flex" flexDirection="column" gap="6px" position="relative"
						css={{ background: `linear-gradient(160deg, color-mix(in srgb, ${ACCENT[t.config.kind]} 9%, var(--bg-1)), var(--bg-1) 60%)`, border: `1px solid color-mix(in srgb, ${ACCENT[t.config.kind]} 22%, var(--line))`, boxShadow: `inset 3px 0 0 ${ACCENT[t.config.kind]}`, transition: "box-shadow .18s, transform .18s, border-color .18s", "& .tile-tools": { opacity: 0, transition: "opacity .15s" }, "&:hover": { transform: "translateY(-1px)", boxShadow: `0 8px 28px -12px ${ACCENT[t.config.kind]}, inset 3px 0 0 ${ACCENT[t.config.kind]}`, borderColor: ACCENT[t.config.kind] }, "&:hover .tile-tools, &:focus-within .tile-tools": { opacity: 1 } }}
						style={{ gridColumn: `span ${Math.min(t.w, COLUMNS)}`, gridRow: `span ${t.h}` }}>
						<Flex align="flex-start" justify="space-between" gap="6px">
							<Box minW="0">
								<Text fontSize="14px" fontWeight="600" color="var(--text-0)" truncate>{t.label || t.name || KIND_NAME[t.config.kind]}</Text>
								<Text fontSize="10px" letterSpacing="0.08em" textTransform="uppercase" style={{ color: ACCENT[t.config.kind] }} truncate>{KIND_NAME[t.config.kind]}{t.label && t.name ? ` · ${t.name}` : ""}</Text>
							</Box>
							<Flex flexShrink={0} className="tile-tools" align="center">
								<Button {...tool} onClick={() => move(i, -1)} disabled={i === 0} title={uiText("Move earlier")}>‹</Button>
								<Button {...tool} onClick={() => move(i, 1)} disabled={i === tiles.length - 1} title={uiText("Move later")}>›</Button>
								<Button {...tool} onClick={() => resize(t, t.w >= MAX_SIZE ? -(MAX_SIZE - 1) : 1, 0)} title={uiText("Wider (wraps back to narrow)")}>↔</Button>
								<Button {...tool} onClick={() => resize(t, 0, t.h >= MAX_SIZE ? -(MAX_SIZE - 1) : 1)} title={uiText("Taller (wraps back to short)")}>↕</Button>
								<Button {...tool} onClick={() => copyTile(t.id)} title={uiText("Copy this tile to share")}>{copied === t.id ? "✓" : "⤓"}</Button>
								<Button {...tool} onClick={() => setEditing(editing === t.id ? null : t.id)} title={uiText("Edit")}>✎</Button>
								<Button {...tool} onClick={() => remove(t.id)} title={uiText("Remove")}>✕</Button>
							</Flex>
						</Flex>
						<Body tile={t} price={t.config.kind === "token" ? prices[t.config.caip] : undefined} />
						{t.links.length > 0 && (
							<Flex gap="6px" wrap="wrap" mt="auto">
								{t.links.map((l, k) => <Button key={k} size="xs" borderRadius="999px" variant={l.kind === "trade" ? "solid" : "outline"} onClick={() => open(l.url)}>{l.kind === "trade" ? `${uiText("Trade")} · ` : ""}{l.title || new URL(l.url).hostname}</Button>)}
							</Flex>
						)}
						{t.notes && t.h > 1 && <Text fontSize="12px" color="var(--text-1)" whiteSpace="pre-wrap">{t.notes}</Text>}
					</Box>
				))}
			</Box>
			{editingTile && <EditTile key={editingTile.id} tile={plain(editingTile)} onSave={async t => { await save(t); setEditing(null) }} onCancel={() => setEditing(null)} />}
		</Flex>
	)
}

function RenameBox({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
	const [v, setV] = useState(initial)
	return <Input {...field} autoFocus w="170px" maxLength={40} value={v} onChange={e => setV(e.target.value)} onBlur={() => onDone(v.trim())} onKeyDown={e => { if (e.key === "Enter") onDone(v.trim()); if (e.key === "Escape") onDone(initial) }} />
}

function Body({ tile, price }: { tile: DashboardEntry; price?: number }) {
	const uiText = useUiTranslation()
	const c = tile.config, v = tile.value
	if (c.kind === "token") return (
		<Box>
			<Text fontSize="28px" fontWeight="700" color="var(--text-0)" letterSpacing="-0.02em" lineHeight="1.1">{price ? usd(price) : "—"}</Text>
			{/* The gateway market call returns prices only, so market cap is not shown rather than guessed. */}
			<Text fontSize="11px" color="var(--text-2)">{price ? uiText("Price · market cap not available") : uiText("No price from the server · market cap not available")}</Text>
		</Box>
	)
	if (c.kind === "address") return <Box><Text fontSize="12px" color="var(--text-1)" wordBreak="break-all">{c.address}</Text><Text fontSize="10px" color="var(--text-3)">{c.networkId}</Text></Box>
	if (c.kind === "keepkey") return v.state === "cached"
		? <Box><Text fontSize="28px" fontWeight="700" color="var(--text-0)" letterSpacing="-0.02em" lineHeight="1.1">{usd(v.usd)}</Text><Text fontSize="11px" color="var(--text-2)">{uiText("Last known · {{time}}", { time: ago(v.asOf) })}</Text></Box>
		: <Text fontSize="12px" color="var(--text-2)">{uiText("No saved balance for this KeepKey")}</Text>
	return <Box><Text fontSize="13px" color="var(--text-1)">{tile.name || "Vault"}</Text><Text fontSize="10px" color="var(--text-3)" wordBreak="break-all">{c.vaultId}</Text></Box>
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
			<Flex gap="6px">{(Object.keys(KIND_NAME) as TileKind[]).map(k => <Button key={k} size="xs" borderRadius="999px" variant={kind === k ? "solid" : "outline"} onClick={() => { setKind(k); setA(""); setB("") }}>{KIND_NAME[k]}</Button>)}</Flex>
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
			{bad && <Text fontSize="11px" color="var(--red)">{uiText("Every link must be an http or https address.")}</Text>}
		</Flex>
	)
}

function ExportPanel({ dashboardId, name }: { dashboardId: string; name: string }) {
	const uiText = useUiTranslation()
	const [includePrivate, setIncludePrivate] = useState(false)
	const [text, setText] = useState("")
	const [copied, setCopied] = useState(false)
	useEffect(() => { setCopied(false); rpcRequest<string>("exportDashboard", { dashboardId, includePrivate }, 8000).then(setText).catch(e => setText(e?.message || "Could not export")) }, [dashboardId, includePrivate])
	return (
		<Flex direction="column" gap="8px" {...card}>
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">{uiText("Export “{{name}}”", { name })}</Text>
			<Text fontSize="12px" color="var(--text-2)">{uiText("Send the text to a friend; they paste it into Import and get this dashboard. Tokens, links and notes only by default. To share one tile, use ⤓ on the tile.")}</Text>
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
			{error && <Text fontSize="12px" color="var(--red)">{error}</Text>}
			{result && <Text fontSize="12px" color="var(--text-1)">{result.added === 1 ? uiText("Added {{count}} tile.", { count: result.added }) : uiText("Added {{count}} tiles.", { count: result.added })}{result.skipped.length ? ` ${uiText("Left out: {{items}}", { items: result.skipped.join("; ") })}` : ""}</Text>}
		</Flex>
	)
}
