import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Dialog, Portal, Spinner } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import i18n from "../i18n"
import { useUiTranslation } from "../i18n/ui"
import { rpcRequest } from "../lib/rpc"
import { Z } from "../lib/z-index"
import { useFiat } from "../lib/fiat-context"
import { formatBalance } from "../lib/formatting"
import { relativeTime } from "../lib/relative-time"
import { addressBookLabel } from "../lib/addressbook-label"
import { matchesAll, networksForAddress, searchTokens } from "../lib/tile-search"
import { useDeviceState } from "../hooks/useDeviceState"
import { findChainByNetwork } from "../../shared/chains"
import { ALL_EVM, type TileConfig, type TileKind, type DashboardTile } from "../../shared/dashboard-tiles"
import { isSymbolSquatter } from "../../shared/symbolSquatter"
import { assessWithFirmware, buildAssetEntries, compareForPicker, networkDisplayName, type AssetEntry } from "../../shared/swap-discovery"
import type { AddressBookEntry, ChainBalance, CustomToken, SwapAsset } from "../../shared/types"
import { AssetIcon } from "./AssetIcon"
import { AddressIdenticon } from "./AddressIdenticon"
import { chainBadgeCaip, CloseIcon, Empty, moveBetweenRows, PICKER_CSS, PickRow, SearchBar, Section } from "./AssetPickerDialog"
import { FullAddress } from "./device/ApprovalCard"
import { PreflightStyles } from "./preflight/PreflightConsole"
import { WalletPicture } from "./WalletPictureDialog"
import { kindName, type Sources } from "./SharedDashboard"

const PAGE = 60
const KINDS: TileKind[] = ["token", "address", "keepkey", "vault"]
const CSS = `
.kk-ap.kk-at { width: 100%; height: min(640px, calc(100vh - 32px)); }
.kk-at-kinds { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 24px 10px; flex: none; }
.kk-at-kinds button { padding: 6px 14px; border: 1px solid var(--line-2); border-radius: 999px; background: transparent; color: var(--text-1); font: inherit; font-size: 13px; cursor: pointer; }
.kk-at-kinds button:hover { background: rgba(var(--tint),.05); }
.kk-at-kinds button[aria-selected="true"] { background: var(--text-0); border-color: var(--text-0); color: var(--ink-1); font-weight: 600; }
.kk-at-kinds button:focus-visible, .kk-at-more:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
.kk-at .kk-ac-address { margin-top: 3px; font-size: 12px; color: var(--text-2); }
.kk-at .kk-ac-address [data-end] { color: var(--text-1); }
.kk-at .kk-ap-row[aria-disabled="true"] { cursor: default; }
.kk-at-more { align-self: center; margin-top: 10px; padding: 8px 16px; border: 1px solid var(--line-2); border-radius: 999px; background: transparent; color: var(--text-1); font: inherit; font-size: 13px; cursor: pointer; }
`
/** The same thing twice on one board is never what someone meant. */
const keyOf = (c: TileConfig) => c.kind === "token" ? c.caip.toLowerCase() : c.kind === "address" ? `${c.networkId}|${c.address.toLowerCase()}` : c.kind === "keepkey" ? c.deviceId : c.vaultId

type Item = { config: TileConfig; name: string; title: ReactNode; sub?: ReactNode; tags?: ReactNode; right?: ReactNode; icon: ReactNode; tooltip?: string }
type Group = { title: string; items: Item[]; /** How many there are, when only some are listed. */ total?: number }

/** Search what to pin, press it, done. One dialog for the four kinds of tile. */
export function AddTileDialog({ kind: first, board, tiles, sources, mark, onAdd, onClose }: {
	kind: TileKind; board: string; tiles: DashboardTile[]; sources: Sources
	mark: (kind: TileKind) => ReactNode
	onAdd: (config: TileConfig, label: string) => void
	onClose: () => void
}) {
	const uiText = useUiTranslation()
	const { t } = useTranslation("addressbook")
	const { fmtCompact, privateModeEnabled } = useFiat()
	const { firmwareVersion } = useDeviceState()
	const [kind, setKind] = useState(first)
	const [search, setSearch] = useState("")
	const [limit, setLimit] = useState(PAGE)
	const [tokens, setTokens] = useState<AssetEntry[] | null>(null)
	const [book, setBook] = useState<AddressBookEntry[] | null>(null)
	const [contract, setContract] = useState<{ address: string; hits: SwapAsset[] } | null>(null)
	const input = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null)
	const query = useDeferredValue(search.trim())
	const usd = (value: number) => privateModeEnabled ? "••••••" : fmtCompact(value)
	const show = (next: TileKind) => { setKind(next); setSearch(""); setLimit(PAGE) }

	useEffect(() => {
		let live = true
		void Promise.all([
			rpcRequest<{ balances: ChainBalance[] } | null>("getCachedBalances", undefined, 8000).catch(() => null),
			rpcRequest<CustomToken[]>("getCustomTokens", undefined, 8000).catch(() => []),
		]).then(([cached, customTokens]) => buildAssetEntries({ swappable: [], balances: cached?.balances ?? [], customTokens: customTokens ?? [], firmwareVersion }))
			.then(list => { if (live) setTokens(list.sort(compareForPicker)) })
			.catch(() => { if (live) setTokens([]) })
		return () => { live = false }
	}, [firmwareVersion])
	useEffect(() => {
		let live = true
		rpcRequest<AddressBookEntry[]>("listAddressBook", { limit: 1000 }, 10000).then(rows => { if (live) setBook(rows ?? []) }).catch(() => { if (live) setBook([]) })
		return () => { live = false }
	}, [])

	const found = useMemo(() => kind === "token" && tokens ? searchTokens(tokens, query) : [], [kind, tokens, query])
	// A pasted contract that no list knows: ask the networks themselves.
	const unknownContract = kind === "token" && tokens && !found.length && /^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/i.test(query) ? query : null
	useEffect(() => {
		if (!unknownContract) return
		let live = true
		const timer = setTimeout(() => {
			rpcRequest<{ hits: SwapAsset[] }>("lookupTokenContract", { contractAddress: unknownContract }, 20000)
				.then(r => { if (live) setContract({ address: unknownContract, hits: r?.hits ?? [] }) })
				.catch(() => { if (live) setContract({ address: unknownContract, hits: [] }) })
		}, 350)
		return () => { live = false; clearTimeout(timer) }
	}, [unknownContract])

	const tokenItem = (e: AssetEntry): Item => {
		const fake = isSymbolSquatter(e.caip, e.symbol, e.name)
		return {
			config: { kind: "token", caip: e.caip }, name: e.symbol, title: e.symbol, tooltip: e.caip, sub: [...new Set([e.name, networkDisplayName(e.chainId)])].join(" · "),
			tags: fake && <span className="kk-ap-tag kk-ap-warn">{uiText("NOT THE REAL")} {e.symbol.toUpperCase()}</span>,
			icon: <AssetIcon caip={e.caip} iconUrl={fake ? undefined : e.iconUrl} chainCaip={chainBadgeCaip(e)} size={32} alt={e.symbol} bare />,
			right: e.balance && <>{privateModeEnabled ? "••••" : formatBalance(e.balance.amount)}<small>{usd(e.balance.usd)}</small></>,
		}
	}

	let groups: Group[] = [], loading = false, empty = uiText("No matches"), hint: string | undefined
	if (kind === "token") {
		const held = found.filter(e => e.balance), rest = found.filter(e => !e.balance)
		const pasted = unknownContract && contract?.address === unknownContract ? contract.hits : []
		loading = !tokens || (!!unknownContract && contract?.address !== unknownContract)
		groups = [{ title: uiText("Your assets"), items: held.map(tokenItem) }, { title: uiText("All tokens"), items: rest.slice(0, limit).map(tokenItem), total: rest.length },
			{ title: uiText("Found by contract"), items: pasted.flatMap(a => a.caip ? [tokenItem({ caip: a.caip, symbol: a.symbol, name: a.name, chainId: a.caip.split("/")[0], decimals: a.decimals, iconUrl: a.icon, isNative: !a.contractAddress, availability: assessWithFirmware(a.caip, firmwareVersion) })] : []) }]
		hint = uiText("Try the symbol with a network, like “USDC Base”, or paste the token’s contract.")
	} else if (kind === "address") {
		const item = (e: AddressBookEntry): Item => {
			const label = addressBookLabel(e, t) || e.ensName || ""
			const evm = e.networkId.startsWith("eip155:"), chain = evm ? uiText("All EVM networks") : networkDisplayName(e.networkId)
			return {
				config: { kind: "address", networkId: evm ? ALL_EVM : e.networkId, address: e.address }, name: label || chain, title: label || chain,
				sub: undefined, tags: <span style={{ fontSize: 12, color: "var(--text-2)", marginLeft: 8 }}>{[label && chain, e.kind === "own" && e.deviceLabel].filter(Boolean).join(" · ")}</span>,
				icon: <AddressIdenticon seed={e.kind === "own" ? e.deviceId || e.address : e.address} size={32} />, tooltip: e.address,
			}
		}
		// An extended public key is an account, not an address.
		const rows = (book ?? []).filter(e => !e.vault && !/^[a-z]pub/i.test(e.address)
			&& matchesAll(query, addressBookLabel(e, t), e.ensName, e.address, networkDisplayName(e.networkId), e.deviceLabel))
		// The book has an EVM address once per network; here it is one address on all of them.
		const seen = new Set<string>(), once = rows.filter(e => { if (!e.networkId.startsWith("eip155:")) return true; const key = e.address.toLowerCase(); return !seen.has(key) && !!seen.add(key) })
		const typed = networksForAddress(query), typedEvm = typed.chains.some(c => c.chainFamily === "evm")
		const saved = once.filter(e => e.kind !== "own"), own = once.filter(e => e.kind === "own")
		loading = !book
		groups = [
			{ title: uiText("Saved addresses"), items: saved.map(item) },
			{ title: uiText("Your addresses"), items: own.slice(0, limit).map(item), total: own.length },
			{ title: uiText("Add this address on"), items: [...(typedEvm ? [{ config: { kind: "address", networkId: ALL_EVM, address: query }, name: "", title: uiText("All EVM networks"), icon: <AddressIdenticon seed={query} size={32} />, tooltip: query } satisfies Item] : []), ...typed.chains.map(chain => ({
				config: { kind: "address", networkId: chain.networkId, address: query }, name: "", title: chain.coin, icon: <AssetIcon caip={chain.caip} size={32} alt={chain.coin} bare />, tooltip: query,
			} satisfies Item))] },
		]
		if (typed.mistyped) empty = uiText("This address has a typo. Copy it again from where you got it.")
		else hint = uiText("Paste a full address to add one that isn’t saved.")
	} else if (kind === "keepkey") {
		groups = [{ title: uiText("Your KeepKeys"), items: sources.devices.filter(d => matchesAll(query, d.label, d.deviceId)).map(d => ({
			config: { kind: "keepkey", deviceId: d.deviceId }, name: "", title: d.label || d.deviceId, icon: <span style={{ width: 32, height: 32, borderRadius: 9, overflow: "hidden", background: "#000" }}><WalletPicture deviceId={d.deviceId} /></span>, tooltip: d.deviceId,
			sub: uiText("Updated {{time}}", { time: relativeTime(d.updatedAt, i18n.resolvedLanguage) }), right: d.totalUsd === null ? undefined : usd(d.totalUsd),
		} satisfies Item)) }]
		if (!sources.devices.length) { empty = uiText("No KeepKey here yet"); hint = uiText("Connect one and open its wallet once.") }
	} else {
		groups = [{ title: uiText("Your vaults"), items: sources.vaults.filter(v => matchesAll(query, v.name, v.address)).map(v => ({
			config: { kind: "vault", vaultId: v.id }, name: "", title: v.name, icon: mark("vault"), tooltip: v.address,
			tags: <span style={{ fontSize: 12, color: "var(--text-2)", marginLeft: 8 }}>{findChainByNetwork(v.id.split(":").slice(0, 2).join(":"), undefined)?.coin}</span>,
		} satisfies Item)) }]
		if (!sources.vaults.length) { empty = uiText("No saved vaults yet"); hint = undefined }
	}
	groups = groups.filter(g => g.items.length)
	const more = groups.some(g => (g.total ?? 0) > g.items.length)

	const added = new Set(tiles.filter(tile => tile.config.kind === kind).map(tile => keyOf(tile.config)))
	const placeholder = kind === "token" ? uiText("Search by name, symbol or contract") : kind === "address" ? uiText("Search a name or network, or paste an address") : uiText("Search by name")
	const addressOf = (item: Item) => item.config.kind === "address" ? item.config.address : kind === "vault" ? item.tooltip : undefined

	return (
		<Dialog.Root open onOpenChange={({ open }) => { if (!open) onClose() }} placement="center" initialFocusEl={() => input.current?.querySelector("input") ?? null}>
			<Portal>
				<Dialog.Backdrop zIndex={Z.dialog} css={{ background: "color-mix(in srgb, var(--ink-0) 72%, transparent)", backdropFilter: "blur(12px)" }} />
				<Dialog.Positioner zIndex={Z.dialog + 1} p="4">
					<Dialog.Content w="640px" maxW="100%" bg="transparent" boxShadow="none" m="0">
						<style>{PICKER_CSS}{CSS}</style>
						<PreflightStyles />
						<div className="kk-ap kk-at" data-add-tile={kind}>
							<div className="kk-ap-head">
								<Dialog.Title asChild><h2 style={{ margin: 0 }}>{uiText("Add to {{name}}", { name: board })}</h2></Dialog.Title>
								<button type="button" className="kk-ap-x" aria-label={uiText("Close")} onClick={onClose}><CloseIcon /></button>
							</div>
							<div className="kk-at-kinds" role="tablist" aria-label={uiText("Kind of tile")}>
								{KINDS.map(k => <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => show(k)}>{kindName(k, uiText)}</button>)}
							</div>
							<div ref={input} style={{ flex: "none" }}><SearchBar key={kind} autoFocus value={search} onChange={v => { setSearch(v); setLimit(PAGE); body.current?.scrollTo?.(0, 0) }} placeholder={placeholder} listRef={body} /></div>
							<div className="kk-ap-body" ref={body} onKeyDown={moveBetweenRows}>
								{groups.map(group => <Section key={group.title} title={group.title} count={group.total ?? group.items.length}>
									{group.items.map(item => {
										const on = added.has(keyOf(item.config)), address = addressOf(item)
										return <PickRow key={keyOf(item.config)} icon={item.icon} title={item.title} tooltip={item.tooltip} disabled={on}
											tags={item.tags} sub={item.sub} right={on ? <span className="kk-ap-tag">{uiText("Added")}</span> : item.right}
											detail={address && <FullAddress value={address} />}
											onClick={() => { if (!on) onAdd(item.config, item.name.slice(0, 60)) }} attrs={{ "data-tile-option": keyOf(item.config) }} />
									})}
								</Section>)}
								{more && <button type="button" className="kk-at-more" onClick={() => setLimit(n => n + PAGE)}>{uiText("Show more")}</button>}
								{!groups.length && (loading
									? <div className="kk-ap-empty"><Spinner size="sm" color="var(--gold)" /><b style={{ marginTop: 12 }}>{uiText("Loading…")}</b></div>
									: <Empty title={empty} hint={hint} />)}
							</div>
						</div>
					</Dialog.Content>
				</Dialog.Positioner>
			</Portal>
		</Dialog.Root>
	)
}
