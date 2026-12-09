import { useCallback, useEffect, useMemo, useState } from "react"
import { Box, Flex, Text, Input, Button } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import type { DashboardEntry } from "../../bun/dashboard-snapshot"
import { MAX_SIZE, safeUrl, type DashboardTile, type TileConfig, type TileKind, type TileLink } from "../../shared/dashboard-tiles"

type Sources = { devices: Array<{ deviceId: string; label: string; totalUsd: number | null; updatedAt: number }>; vaults: Array<{ id: string; name: string; address: string; chainId: string }> }
const COLUMNS = 4, ROW_PX = 130
const usd = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: n < 1 ? 6 : 2 })
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
const field = { size: "sm" as const, bg: "var(--bg-2)", borderColor: "var(--line)", color: "var(--text-0)" }
const small = { size: "xs" as const, variant: "ghost" as const, color: "var(--text-2)", minW: "22px", px: "6px" }
const select = { background: "var(--bg-2)", color: "var(--text-0)", padding: 6, borderRadius: 6 }
const ACCENT: Record<TileKind, string> = { token: "#e8b84a", address: "#6aa9ff", keepkey: "#46d39a", vault: "#b58cff" }
const kindName = (c: TileConfig) => c.kind === "token" ? "Token" : c.kind === "address" ? "Address" : c.kind === "keepkey" ? "KeepKey" : "Vault"

export function SharedDashboard() {
	const [tiles, setTiles] = useState<DashboardEntry[]>([])
	const [sources, setSources] = useState<Sources>({ devices: [], vaults: [] })
	const [prices, setPrices] = useState<Record<string, number>>({})
	const [error, setError] = useState("")
	const [adding, setAdding] = useState(false)
	const [editing, setEditing] = useState<string | null>(null)
	const [panel, setPanel] = useState<"share" | "import" | null>(null)

	const load = useCallback(async () => {
		try {
			const [list, src] = await Promise.all([rpcRequest<DashboardEntry[]>("getDashboard", undefined, 8000), rpcRequest<Sources>("getDashboardSources", undefined, 8000)])
			setTiles(list); setSources(src); setError("")
		} catch (e: any) { setError(e?.message || "Could not load the dashboard") }
	}, [])
	useEffect(() => { void load() }, [load])

	const tokenCaips = useMemo(() => tiles.flatMap(t => (t.config.kind === "token" ? [t.config.caip] : [])), [tiles])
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

	const save = async (tile: DashboardTile) => {
		try { await rpcRequest("saveDashboardTile", tile, 8000); await load() } catch (e: any) { setError(e?.message || "Could not save the tile") }
	}
	const remove = async (id: string) => { try { await rpcRequest("deleteDashboardTile", { id }, 8000); await load() } catch (e: any) { setError(e?.message || "Could not remove the tile") } }
	const plain = (t: DashboardEntry): DashboardTile => ({ id: t.id, position: t.position, w: t.w, h: t.h, label: t.label, notes: t.notes, links: t.links, config: t.config })
	const resize = (t: DashboardEntry, dw: number, dh: number) => save({ ...plain(t), w: Math.min(MAX_SIZE, Math.max(1, t.w + dw)), h: Math.min(MAX_SIZE, Math.max(1, t.h + dh)) })
	const move = async (index: number, by: number) => {
		if (!tiles[index + by]) return
		// Positions are renumbered so a swap never ties.
		const order = tiles.map(plain); [order[index], order[index + by]] = [order[index + by], order[index]]
		try { await Promise.all(order.map((t, i) => rpcRequest("saveDashboardTile", { ...t, position: i }, 8000))); await load() } catch (e: any) { setError(e?.message || "Could not reorder") }
	}
	const open = (url: string) => { const safe = safeUrl(url); if (safe) void rpcRequest("openUrl", { url: safe }, 5000).catch(() => {}) }
	const editingTile = editing ? tiles.find(t => t.id === editing) : undefined

	return (
		<Flex direction="column" flex="1" p="20px" gap="14px" overflowY="auto">
			<Flex align="center" justify="space-between">
				<Text fontSize="18px" fontWeight="600" color="var(--text-0)">Dashboard</Text>
				<Flex gap="8px">
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "share" ? null : "share")}>Share</Button>
					<Button size="sm" variant="outline" onClick={() => setPanel(p => p === "import" ? null : "import")}>Import</Button>
					<Button size="sm" onClick={() => setAdding(a => !a)}>{adding ? "Close" : "+ Add tile"}</Button>
				</Flex>
			</Flex>
			{error && <Text fontSize="12px" color="var(--red)">{error}</Text>}
			{panel === "share" && <SharePanel />}
			{panel === "import" && <ImportPanel onDone={async () => { await load() }} />}
			{adding && <AddTile sources={sources} next={tiles.length} onSave={async t => { await save(t); setAdding(false) }} />}
			{tiles.length === 0 && !adding && <Text fontSize="13px" color="var(--text-2)">Nothing here yet. Add a token, an address, a KeepKey or a vault. Every wallet sees the same dashboard.</Text>}
			<Box display="grid" gap="12px" style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))`, gridAutoRows: `${ROW_PX}px` }}>
				{tiles.map((t, i) => (
					<Box key={t.id} p="14px" borderRadius="14px" overflow="hidden" display="flex" flexDirection="column" gap="6px" position="relative"
						css={{ background: `linear-gradient(160deg, color-mix(in srgb, ${ACCENT[t.config.kind]} 9%, var(--bg-1)), var(--bg-1) 60%)`, border: `1px solid color-mix(in srgb, ${ACCENT[t.config.kind]} 22%, var(--line))`, boxShadow: `0 0 0 0 transparent, inset 3px 0 0 ${ACCENT[t.config.kind]}`, transition: "box-shadow .18s, transform .18s, border-color .18s", "& .tile-tools": { opacity: 0, transition: "opacity .15s" }, "&:hover": { transform: "translateY(-1px)", boxShadow: `0 8px 28px -12px ${ACCENT[t.config.kind]}, inset 3px 0 0 ${ACCENT[t.config.kind]}`, borderColor: ACCENT[t.config.kind] }, "&:hover .tile-tools": { opacity: 1 } }}
						style={{ gridColumn: `span ${Math.min(t.w, COLUMNS)}`, gridRow: `span ${t.h}` }}>
						<Flex align="center" justify="space-between" gap="6px">
							<Box minW="0">
								<Text fontSize="14px" fontWeight="600" color="var(--text-0)" truncate>{t.label || t.name || kindName(t.config)}</Text>
								<Text fontSize="10px" letterSpacing="0.08em" textTransform="uppercase" style={{ color: ACCENT[t.config.kind] }} truncate>{kindName(t.config)}{t.label && t.name ? ` · ${t.name}` : ""}</Text>
							</Box>
							<Flex flexShrink={0} className="tile-tools">
								<Button {...small} onClick={() => move(i, -1)} disabled={i === 0} title="Move earlier">‹</Button>
								<Button {...small} onClick={() => move(i, 1)} disabled={i === tiles.length - 1} title="Move later">›</Button>
								<Button {...small} onClick={() => resize(t, -1, 0)} title="Narrower">↔−</Button>
								<Button {...small} onClick={() => resize(t, 1, 0)} title="Wider">↔+</Button>
								<Button {...small} onClick={() => resize(t, 0, -1)} title="Shorter">↕−</Button>
								<Button {...small} onClick={() => resize(t, 0, 1)} title="Taller">↕+</Button>
								<Button {...small} onClick={() => setEditing(editing === t.id ? null : t.id)} title="Edit">✎</Button>
								<Button {...small} onClick={() => remove(t.id)} title="Remove">✕</Button>
							</Flex>
						</Flex>
						<Body tile={t} price={t.config.kind === "token" ? prices[t.config.caip] : undefined} />
						{t.links.length > 0 && (
							<Flex gap="6px" wrap="wrap">
								{t.links.map((l, k) => <Button key={k} size="xs" variant={l.kind === "trade" ? "solid" : "outline"} onClick={() => open(l.url)}>{l.kind === "trade" ? "Trade · " : ""}{l.title || new URL(l.url).hostname}</Button>)}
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

function Body({ tile, price }: { tile: DashboardEntry; price?: number }) {
	const c = tile.config, v = tile.value
	if (c.kind === "token") return (
		<Box>
			<Text fontSize="26px" fontWeight="700" color="var(--text-0)" letterSpacing="-0.02em">{price ? usd(price) : "—"}</Text>
			{/* The gateway market call returns prices only, so market cap is not shown rather than guessed. */}
			<Text fontSize="11px" color="var(--text-2)">{price ? "Price" : "No price from the server"} · market cap not available</Text>
			<Text fontSize="10px" color="var(--text-3)" truncate>{c.caip}</Text>
		</Box>
	)
	if (c.kind === "address") return <Box><Text fontSize="12px" color="var(--text-1)" wordBreak="break-all">{c.address}</Text><Text fontSize="10px" color="var(--text-3)">{c.networkId}</Text></Box>
	if (c.kind === "keepkey") return v.state === "cached"
		? <Box><Text fontSize="26px" fontWeight="700" color="var(--text-0)" letterSpacing="-0.02em">{usd(v.usd)}</Text><Text fontSize="11px" color="var(--text-2)">Last known · {ago(v.asOf)}</Text></Box>
		: <Text fontSize="12px" color="var(--text-2)">No saved balance for this KeepKey</Text>
	return <Box><Text fontSize="12px" color="var(--text-1)">{tile.name || "Vault"}</Text><Text fontSize="10px" color="var(--text-3)" wordBreak="break-all">{c.vaultId}</Text></Box>
}

function AddTile({ sources, next, onSave }: { sources: Sources; next: number; onSave: (t: DashboardTile) => Promise<void> }) {
	const [kind, setKind] = useState<TileKind>("token")
	const [a, setA] = useState(""), [b, setB] = useState("")
	const config: TileConfig | null = kind === "token" ? (a.trim() ? { kind, caip: a.trim() } : null)
		: kind === "address" ? (a.trim() && b.trim() ? { kind, networkId: a.trim(), address: b.trim() } : null)
		: kind === "keepkey" ? (a ? { kind, deviceId: a } : null) : (a ? { kind, vaultId: a } : null)
	return (
		<Flex direction="column" gap="8px" p="12px" borderRadius="10px" bg="var(--bg-1)" border="1px solid var(--line)">
			<Flex gap="6px">{(["token", "address", "keepkey", "vault"] as TileKind[]).map(k => <Button key={k} size="xs" variant={kind === k ? "solid" : "outline"} onClick={() => { setKind(k); setA(""); setB("") }}>{k === "keepkey" ? "KeepKey" : k[0].toUpperCase() + k.slice(1)}</Button>)}</Flex>
			{kind === "token" && <Input {...field} placeholder="Asset id, e.g. eip155:1/erc20:0x… or solana:…/token:…" value={a} onChange={e => setA(e.target.value)} />}
			{kind === "address" && <><Input {...field} placeholder="Network, e.g. eip155:1" value={a} onChange={e => setA(e.target.value)} /><Input {...field} placeholder="Address" value={b} onChange={e => setB(e.target.value)} /></>}
			{kind === "keepkey" && <select value={a} onChange={e => setA(e.target.value)} style={select}><option value="">Choose a KeepKey</option>{sources.devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId}</option>)}</select>}
			{kind === "vault" && <select value={a} onChange={e => setA(e.target.value)} style={select}><option value="">Choose a vault</option>{sources.vaults.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
			<Button size="sm" disabled={!config} onClick={() => config && onSave({ id: Math.random().toString(36).slice(2, 10), position: next, w: 1, h: 1, label: "", notes: "", links: [], config })}>Add</Button>
		</Flex>
	)
}

function EditTile({ tile, onSave, onCancel }: { tile: DashboardTile; onSave: (t: DashboardTile) => Promise<void>; onCancel: () => void }) {
	const [label, setLabel] = useState(tile.label), [notes, setNotes] = useState(tile.notes)
	const [links, setLinks] = useState<TileLink[]>(tile.links)
	const bad = links.some(l => !safeUrl(l.url))
	const set = (i: number, patch: Partial<TileLink>) => setLinks(links.map((x, k) => k === i ? { ...x, ...patch } : x))
	return (
		<Flex direction="column" gap="8px" p="12px" borderRadius="10px" bg="var(--bg-1)" border="1px solid var(--line)">
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">Edit tile</Text>
			<Input {...field} placeholder="Label (shown on the tile header)" maxLength={60} value={label} onChange={e => setLabel(e.target.value)} />
			<textarea placeholder="Notes" maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} rows={3} style={{ background: "var(--bg-2)", color: "var(--text-0)", padding: 8, borderRadius: 6 }} />
			{links.map((l, i) => (
				<Flex key={i} gap="6px">
					<Input {...field} placeholder="Title" maxLength={60} value={l.title} onChange={e => set(i, { title: e.target.value })} />
					<Input {...field} placeholder="https://…" value={l.url} onChange={e => set(i, { url: e.target.value })} />
					<Button size="xs" variant={l.kind === "trade" ? "solid" : "outline"} onClick={() => set(i, { kind: l.kind === "trade" ? "link" : "trade" })}>Trade</Button>
					<Button size="xs" variant="ghost" onClick={() => setLinks(links.filter((_, k) => k !== i))}>✕</Button>
				</Flex>
			))}
			<Flex gap="8px">
				<Button size="xs" variant="outline" disabled={links.length >= 20} onClick={() => setLinks([...links, { title: "", url: "", kind: "link" }])}>+ Link</Button>
				<Box flex="1" />
				<Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
				<Button size="sm" disabled={bad} onClick={() => onSave({ ...tile, label, notes, links })}>Save</Button>
			</Flex>
			{bad && <Text fontSize="11px" color="var(--red)">Every link must be an http or https address.</Text>}
		</Flex>
	)
}

function SharePanel() {
	const [includePrivate, setIncludePrivate] = useState(false)
	const [text, setText] = useState("")
	const [copied, setCopied] = useState(false)
	useEffect(() => { setCopied(false); rpcRequest<string>("exportDashboard", { includePrivate }, 8000).then(setText).catch(e => setText(e?.message || "Could not export")) }, [includePrivate])
	return (
		<Flex direction="column" gap="8px" p="12px" borderRadius="12px" bg="var(--bg-1)" border="1px solid var(--line)">
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">Share this dashboard</Text>
			<Text fontSize="12px" color="var(--text-2)">Send the text below to a friend; they paste it into Import. Tokens, links and notes only by default.</Text>
			<label style={{ fontSize: 12, color: "var(--text-1)" }}><input type="checkbox" checked={includePrivate} onChange={e => setIncludePrivate(e.target.checked)} /> Also include my addresses, KeepKeys and vaults (they name your accounts, so only for your own backup)</label>
			<textarea readOnly value={text} rows={6} style={{ background: "var(--bg-2)", color: "var(--text-1)", padding: 8, borderRadius: 6, fontFamily: "monospace", fontSize: 11 }} />
			<Button size="sm" onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true)) }}>{copied ? "Copied" : "Copy"}</Button>
		</Flex>
	)
}

function ImportPanel({ onDone }: { onDone: () => Promise<void> }) {
	const [json, setJson] = useState("")
	const [result, setResult] = useState<{ added: number; skipped: string[] } | null>(null)
	const [error, setError] = useState("")
	const run = async () => {
		try { setResult(await rpcRequest("importDashboard", { json }, 8000)); setError(""); await onDone() } catch (e: any) { setError(e?.message || "Could not import") }
	}
	return (
		<Flex direction="column" gap="8px" p="12px" borderRadius="12px" bg="var(--bg-1)" border="1px solid var(--line)">
			<Text fontSize="13px" fontWeight="600" color="var(--text-0)">Import a dashboard</Text>
			<Text fontSize="12px" color="var(--text-2)">Tiles are added after yours. Links from someone else open in your browser only when you click them.</Text>
			<textarea placeholder="Paste a shared dashboard" value={json} onChange={e => setJson(e.target.value)} rows={6} style={{ background: "var(--bg-2)", color: "var(--text-0)", padding: 8, borderRadius: 6, fontFamily: "monospace", fontSize: 11 }} />
			<Button size="sm" disabled={!json.trim()} onClick={run}>Import</Button>
			{error && <Text fontSize="12px" color="var(--red)">{error}</Text>}
			{result && <Text fontSize="12px" color="var(--text-1)">Added {result.added} tile{result.added === 1 ? "" : "s"}.{result.skipped.length ? ` Left out: ${result.skipped.join("; ")}` : ""}</Text>}
		</Flex>
	)
}
