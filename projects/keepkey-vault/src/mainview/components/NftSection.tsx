import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Box, Flex, Text, Button, HStack, VStack, IconButton, Input, SimpleGrid, Image, Spinner } from "@chakra-ui/react"
import { FaPlus, FaEye, FaEyeSlash, FaShieldAlt, FaPen, FaTrash, FaExternalLinkAlt, FaCopy, FaCheck } from "react-icons/fa"
import { rpcRequest, onRpcMessage } from "../lib/rpc"
import { getDateLocale } from "../lib/date-locale"
import { useUiTranslation } from "../i18n/ui"
import type { ChainDef } from "../../shared/chains"
import { nftKey, type NftCard, type NftView } from "../../shared/nfts"

/** NFTs on a chain page (KEEPKEY-215). Opt-in: nothing is fetched until "Scan for NFTs";
 *  everything shown comes from the local DB (images too, once loaded). */
export function NftSection({ chain }: { chain: ChainDef }) {
	const { t } = useTranslation("asset")
	const uiText = useUiTranslation()
	const [view, setView] = useState<NftView | null>(null)
	const [scanning, setScanning] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [visibility, setVisibility] = useState<Record<string, 'visible' | 'hidden'>>({})
	const [showHidden, setShowHidden] = useState(false)
	const [open, setOpen] = useState<string | null>(null)
	const [adding, setAdding] = useState<{ id: string; name: string; imageUrl: string } | null>(null)
	const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)

	useEffect(() => {
		let live = true
		rpcRequest<NftView>('getNfts', { chainId: chain.id }, 10000).then(v => { if (live) setView(v) }).catch(() => {})
		const refetch = () => rpcRequest<Record<string, 'visible' | 'hidden'>>('getTokenVisibilityMap', undefined, 5000).then(m => { if (live) setVisibility(m) }).catch(() => {})
		refetch()
		const off = onRpcMessage('token-visibility-changed', refetch)
		return () => { live = false; off() }
	}, [chain.id])

	const run = useCallback(async (method: 'scanNfts' | 'addNft' | 'removeNft', params: Record<string, unknown>) => {
		setError(null)
		try { setView(await rpcRequest<NftView>(method, { chainId: chain.id, ...params }, method === 'scanNfts' ? 120000 : 10000)); return true }
		catch (e: any) {
			// The backend throws English; its NFT errors are UI catalog text.
			const message = String(e?.message || e)
			const failed = /^NFT scan failed \((\d+)\)$/.exec(message)
			setError(failed ? uiText("NFT scan failed ({{status}})", { status: failed[1] }) : uiText(message))
			return false
		}
	}, [chain.id, uiText])

	const scan = async () => { setScanning(true); await run('scanNfts', {}); setScanning(false) }
	const setVis = async (card: NftCard, status: 'visible' | 'hidden' | null) => {
		const key = nftKey(card.networkId, card.id)
		if (status) await rpcRequest('setTokenVisibility', { caip: key, status }, 5000).catch(() => {})
		else await rpcRequest('removeTokenVisibility', { caip: key }, 5000).catch(() => {})
		setVisibility(prev => { const next = { ...prev }; if (status) next[key] = status; else delete next[key]; return next })
	}
	const saveName = async () => {
		if (!renaming || !view) return
		const card = view.items.find(i => i.id === renaming.id)
		setRenaming(null)
		if (!card) return
		const name = renaming.value.trim().slice(0, 16)
		await rpcRequest('setTokenName', { caip: nftKey(card.networkId, card.id), symbol: name }, 5000).catch(() => {})
		setView(await rpcRequest<NftView>('getNfts', { chainId: chain.id }, 10000))
	}

	const { shown, hidden } = useMemo(() => {
		const shown: NftCard[] = [], hidden: NftCard[] = []
		for (const card of view?.items ?? []) {
			const status = visibility[nftKey(card.networkId, card.id)]
			if (status === 'hidden' || (card.isSpam && status !== 'visible')) hidden.push(card); else shown.push(card)
		}
		const byValue = (a: NftCard, b: NftCard) => (b.meteora?.valueUsd ?? 0) - (a.meteora?.valueUsd ?? 0) || (a.name ?? '').localeCompare(b.name ?? '')
		return { shown: shown.sort(byValue), hidden }
	}, [view, visibility])

	if (!view?.owner) return null
	const solana = chain.networkId.startsWith('solana:')
	const openUrl = (url: string) => rpcRequest('openUrl', { url }).catch(() => {})

	const renderCard = (card: NftCard) => {
		const key = nftKey(card.networkId, card.id)
		const status = visibility[key]
		const expanded = open === card.id
		const explorer = solana ? `https://solscan.io/token/${card.id}` : chain.explorerAddressUrl?.replace('{{address}}', card.contract || '')
		return (
			<Box key={card.id} className="v3-glass-row" borderRadius="md" p="2" gridColumn={expanded ? "1 / -1" : undefined} opacity={status === 'hidden' ? 0.6 : 1}>
				<Flex gap="3" cursor="pointer" onClick={() => setOpen(expanded ? null : card.id)} direction={expanded ? "row" : "column"}>
					<NftImage imageId={card.imageId} alt={card.name || card.id} size={expanded ? "140px" : "100%"} />
					<Box minW="0" flex="1">
						{renaming?.id === card.id ? (
							<Input size="xs" autoFocus maxLength={16} value={renaming.value} aria-label={t("nftRename")}
								onClick={e => e.stopPropagation()} onChange={e => setRenaming({ id: card.id, value: e.target.value })}
								onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') setRenaming(null) }} onBlur={saveName} />
						) : (
							<Text fontSize="sm" fontWeight="600" color="var(--text-0)" truncate={!expanded}>{card.name || card.symbol || t("nftUnnamed")}</Text>
						)}
						{card.collection && <Text fontSize="10px" color="kk.textMuted" truncate={!expanded}>{card.collection}</Text>}
						{card.meteora && (
							<Text fontSize="11px" fontFamily="mono" color="var(--text-2)">
								${card.meteora.valueUsd.toFixed(2)}{card.meteora.locked ? ` · ${t("nftLocked")}` : ''}
							</Text>
						)}
						{card.isSpam && status !== 'visible' && <Text fontSize="9px" color="orange.300">{t("nftSpam")}</Text>}
						{card.manual && <Text fontSize="9px" color="kk.textMuted">{t("nftAddedByHand")}</Text>}
						{expanded && (
							<VStack align="stretch" gap="1.5" mt="2" onClick={e => e.stopPropagation()}>
								{card.description && <Text fontSize="xs" color="var(--text-2)" whiteSpace="pre-wrap">{card.description}</Text>}
								<IdRow label={solana ? t("nftMint") : t("nftContract")} value={solana ? card.id : (card.contract || '')} />
								{!solana && card.tokenId && <IdRow label={t("nftTokenId")} value={card.tokenId} />}
								{card.meteora && (
									<Box fontSize="xs" color="var(--text-2)">
										<Text fontWeight="600">{t("nftPositionValue")}</Text>
										{card.meteora.tokens.map(tok => (
											<Text key={tok.mint} fontFamily="mono">{tok.amount} {tok.symbol}{tok.valueUsd > 0 ? ` · $${tok.valueUsd.toFixed(2)}` : ''}</Text>
										))}
										<IdRow label={t("nftPosition")} value={card.meteora.position} />
									</Box>
								)}
								<HStack gap="2" flexWrap="wrap">
									{explorer && <Button size="xs" variant="ghost" onClick={() => openUrl(explorer)}><FaExternalLinkAlt /> {t("nftExplorer")}</Button>}
									{card.externalUrl && <Button size="xs" variant="ghost" onClick={() => openUrl(card.externalUrl!)}><FaExternalLinkAlt /> {t("nftProject")}</Button>}
									{card.manualImageUrl && <Button size="xs" variant="ghost" onClick={() => openUrl(card.manualImageUrl!)}><FaExternalLinkAlt /> {t("nftImageLink")}</Button>}
								</HStack>
								<HStack gap="1">
									<IconButton aria-label={t("nftRename")} title={t("nftRename")} size="xs" variant="ghost" onClick={() => setRenaming({ id: card.id, value: card.name || '' })}><FaPen /></IconButton>
									{status === 'hidden'
										? <IconButton aria-label={t("nftShow")} title={t("nftShow")} size="xs" variant="ghost" onClick={() => setVis(card, null)}><FaEye /></IconButton>
										: <IconButton aria-label={t("nftHide")} title={t("nftHide")} size="xs" variant="ghost" onClick={() => setVis(card, 'hidden')}><FaEyeSlash /></IconButton>}
									{card.isSpam && status !== 'visible' && <IconButton aria-label={t("nftMarkSafe")} title={t("nftMarkSafe")} size="xs" variant="ghost" color="green.400" onClick={() => setVis(card, 'visible')}><FaShieldAlt /></IconButton>}
									{card.manual && <IconButton aria-label={t("nftRemove")} title={t("nftRemove")} size="xs" variant="ghost" color="red.300" onClick={() => run('removeNft', { id: card.id })}><FaTrash /></IconButton>}
								</HStack>
							</VStack>
						)}
					</Box>
				</Flex>
			</Box>
		)
	}

	return (
		<Box mt="6" className="v3-glass-card" p={{ base: "3", md: "4" }}>
			<Flex align="center" justify="space-between" mb="3" px="1" gap="2" flexWrap="wrap">
				<Text fontSize="11px" fontWeight="500" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em">
					{t("nftsTitle")}{shown.length > 0 && ` · ${shown.length}`}
				</Text>
				<HStack gap="2">
					{view.scannedAt && <Text fontSize="10px" color="kk.textMuted">{t("nftLastScanned", { time: new Date(view.scannedAt).toLocaleString(getDateLocale(), { dateStyle: "medium", timeStyle: "short" }) })}</Text>}
					<Button size="xs" variant="outline" onClick={scan} disabled={scanning}>
						{scanning ? <><Spinner size="xs" /> {t("nftScanning")}</> : view.scannedAt ? t("nftRescan") : t("nftScan")}
					</Button>
					<IconButton aria-label={t("nftAdd")} title={t("nftAdd")} size="xs" variant="ghost" onClick={() => setAdding({ id: '', name: '', imageUrl: '' })}><FaPlus /></IconButton>
				</HStack>
			</Flex>
			{error && <Text fontSize="xs" color="red.300" px="1" mb="2">{error}</Text>}
			{adding && (
				<VStack align="stretch" gap="2" mb="3" px="1">
					<Input size="sm" autoFocus placeholder={solana ? t("nftIdSolana") : t("nftIdEvm")} value={adding.id} onChange={e => setAdding({ ...adding, id: e.target.value })} />
					<Input size="sm" placeholder={t("nftNameOptional")} value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} />
					<Input size="sm" placeholder={t("nftImageLinkOptional")} value={adding.imageUrl} onChange={e => setAdding({ ...adding, imageUrl: e.target.value })} />
					<HStack>
						<Button size="xs" onClick={async () => { if (await run('addNft', adding)) setAdding(null) }} disabled={!adding.id.trim()}>{t("nftSave")}</Button>
						<Button size="xs" variant="ghost" onClick={() => setAdding(null)}>{t("nftCancel")}</Button>
					</HStack>
				</VStack>
			)}
			{!view.scannedAt && view.items.length === 0 && <Text fontSize="xs" color="kk.textMuted" px="1">{t("nftOptIn")}</Text>}
			{view.scannedAt && view.items.length === 0 && <Text fontSize="xs" color="kk.textMuted" px="1">{t("nftNone")}</Text>}
			<SimpleGrid columns={{ base: 2, md: 4 }} gap="2">{shown.map(renderCard)}</SimpleGrid>
			{hidden.length > 0 && (
				<Box mt="3">
					<Button size="xs" variant="ghost" color="kk.textMuted" onClick={() => setShowHidden(v => !v)}>{t("nftHiddenCount", { count: hidden.length })}</Button>
					{showHidden && <SimpleGrid columns={{ base: 2, md: 4 }} gap="2" mt="2">{hidden.map(renderCard)}</SimpleGrid>}
				</Box>
			)}
		</Box>
	)
}

/** Full id, never shortened, with copy. */
function IdRow({ label, value }: { label: string; value: string }) {
	const [copied, setCopied] = useState(false)
	if (!value) return null
	return (
		<HStack gap="1" align="start" fontSize="10px" color="kk.textMuted" cursor="pointer" title={value}
			onClick={() => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
			<Text flexShrink={0}>{label}</Text>
			<Text fontFamily="mono" wordBreak="break-all" color="var(--text-2)">{value}</Text>
			<Box as={copied ? FaCheck : FaCopy} flexShrink={0} mt="0.5" />
		</HStack>
	)
}

/** Loaded once from the KeepKey gateway, then from the local DB. */
function NftImage({ imageId, alt, size }: { imageId?: string; alt: string; size: string }) {
	const [src, setSrc] = useState<string | null>(null)
	useEffect(() => {
		let live = true
		setSrc(null)
		if (imageId) rpcRequest<{ dataUrl: string }>('getNftImage', { imageId }, 30000).then(r => { if (live) setSrc(r.dataUrl) }).catch(() => {})
		return () => { live = false }
	}, [imageId])
	return (
		<Box w={size} maxW={size} flexShrink={0} aspectRatio="1" borderRadius="md" overflow="hidden" bg="var(--ink-2)" display="flex" alignItems="center" justifyContent="center">
			{src ? <Image src={src} alt={alt} w="100%" h="100%" objectFit="cover" /> : <Text fontSize="9px" color="kk.textMuted">NFT</Text>}
		</Box>
	)
}
