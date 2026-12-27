import { useEffect, useRef, useState } from "react"
import { Box, Button, Dialog, Flex, Image, Portal, Spinner, Text } from "@chakra-ui/react"
import kkIcon from "../assets/icon.png"
import { useUiTranslation } from "../i18n/ui"
import { rpcRequest } from "../lib/rpc"
import { MAX_UPLOAD_BYTES, WALLET_PICTURE_EVENT, makePicture, setWalletPicture, useWalletPicture } from "../lib/wallet-picture"
import { Z } from "../lib/z-index"
import { CHAINS } from "../../shared/chains"
import { nftKey, type NftCard, type NftView } from "../../shared/nfts"

const NFT_CHAINS = CHAINS.filter(chain => !chain.hidden && (chain.chainFamily === "evm" || chain.id === "solana"))

/** A wallet's own picture, or the KeepKey logo. It fills the box it is put in. */
export function WalletPicture({ deviceId, alt = "" }: { deviceId?: string | null; alt?: string }) {
	return <Image src={useWalletPicture(deviceId) ?? kkIcon} alt={alt} w="100%" h="100%" objectFit="cover" draggable={false} />
}

/** Listens for openWalletPicture(). `ownNfts` is the wallet whose NFTs can be read now: the connected, not hidden one. */
export function WalletPictureHost({ ownNfts }: { ownNfts: string | null }) {
	const [wallet, setWallet] = useState<{ deviceId: string; label: string } | null>(null)
	useEffect(() => {
		const open = (event: Event) => setWallet((event as CustomEvent).detail)
		window.addEventListener(WALLET_PICTURE_EVENT, open)
		return () => window.removeEventListener(WALLET_PICTURE_EVENT, open)
	}, [])
	return wallet && <WalletPictureDialog key={wallet.deviceId} {...wallet} nfts={ownNfts === wallet.deviceId} onClose={() => setWallet(null)} />
}

function WalletPictureDialog({ deviceId, label, nfts, onClose }: { deviceId: string; label: string; nfts: boolean; onClose: () => void }) {
	const uiText = useUiTranslation()
	const current = useWalletPicture(deviceId)
	const file = useRef<HTMLInputElement>(null)
	const [cards, setCards] = useState<NftCard[] | null>(null)
	const [chains, setChains] = useState<string[]>([])
	const [scan, setScan] = useState<{ done: number; failed: number } | null>(null)
	const [error, setError] = useState("")
	const scanning = !!scan && scan.done < chains.length
	const live = useRef(true)
	useEffect(() => { live.current = true; return () => { live.current = false } }, [])

	const read = async () => {
		const [views, visibility] = await Promise.all([
			Promise.all(NFT_CHAINS.map(chain => rpcRequest<NftView>("getNfts", { chainId: chain.id }, 10000).catch(() => null))),
			rpcRequest<Record<string, string>>("getTokenVisibilityMap", undefined, 5000).catch(() => ({} as Record<string, string>)),
		])
		if (!live.current) return
		setChains(NFT_CHAINS.flatMap((chain, i) => views[i]?.owner ? [chain.id] : []))
		// Hidden and spam NFTs stay out, as on the coin's own page.
		setCards(views.flatMap(view => view?.items ?? []).filter(card => {
			const status = visibility[nftKey(card.networkId, card.id)]
			return card.imageId && status !== "hidden" && (!card.isSpam || status === "visible")
		}))
	}
	useEffect(() => { if (nfts) void read() }, [nfts])

	const find = async () => {
		setError(""); setScan({ done: 0, failed: 0 })
		const queue = [...chains]
		const next = async () => {
			for (let id = queue.shift(); id && live.current; id = queue.shift()) {
				const ok = await rpcRequest("scanNfts", { chainId: id }, 120000).then(() => true, () => false)
				if (live.current) setScan(s => s && { done: s.done + 1, failed: s.failed + (ok ? 0 : 1) })
			}
		}
		await Promise.all([next(), next(), next()])
		if (live.current) await read()
	}
	const use = async (source: string) => {
		setError("")
		try { setWalletPicture(deviceId, await makePicture(source)) } catch { setError(uiText("This picture could not be used. Try a PNG or JPG.")) }
	}
	const upload = async (picked?: File) => {
		if (!picked) return
		if (!picked.type.startsWith("image/") || picked.size > MAX_UPLOAD_BYTES) { setError(uiText("Choose an image file of up to 20 MB.")); return }
		const url = URL.createObjectURL(picked)
		await use(url)
		URL.revokeObjectURL(url)
	}

	return (
		<Dialog.Root open onOpenChange={({ open }) => { if (!open) onClose() }} placement="center" scrollBehavior="inside">
			<Portal>
				<Dialog.Backdrop bg="blackAlpha.700" zIndex={Z.dialog} />
				<Dialog.Positioner zIndex={Z.dialog + 1} p="4">
					<Dialog.Content w="520px" maxW="100%" m="0" bg="var(--ink-1)" color="var(--text-0)" border="1px solid var(--line)" borderRadius="18px" data-wallet-picture>
						<Dialog.Body p="24px">
							<Flex gap="18px" align="center">
								<Box w="84px" h="84px" flexShrink={0} borderRadius="20px" overflow="hidden" bg="#000"><WalletPicture deviceId={deviceId} /></Box>
								<Box minW="0" flex="1">
									<Dialog.Title fontSize="18px" fontWeight="600" lineHeight="1.3" truncate>{uiText("Picture for {{name}}", { name: label })}</Dialog.Title>
									<Text mt="2px" fontSize="13px" color="var(--text-2)">{uiText("Saved only on this computer.")}</Text>
									<Flex mt="12px" gap="8px" wrap="wrap">
										<Button size="sm" onClick={() => file.current?.click()}>{uiText("Upload an image")}</Button>
										{current && <Button size="sm" variant="ghost" color="var(--text-1)" onClick={() => { setError(""); setWalletPicture(deviceId, null) }}>{uiText("Use the KeepKey logo")}</Button>}
									</Flex>
									<input ref={file} type="file" accept="image/*" hidden aria-label={uiText("Upload an image")} onChange={e => { const picked = e.currentTarget.files?.[0]; e.currentTarget.value = ""; void upload(picked) }} />
								</Box>
							</Flex>
							{error && <Text role="alert" mt="14px" fontSize="13px" color="var(--rose)">{error}</Text>}

							<Flex mt="24px" align="center" justify="space-between" gap="12px" minH="32px">
								<Text as="h3" m="0" fontSize="14px" fontWeight="600">{uiText("Your NFTs")}</Text>
								{nfts && chains.length > 0 && <Button size="xs" variant="outline" disabled={scanning} onClick={find}>{scanning ? <><Spinner size="xs" /> {scan!.done}/{chains.length}</> : uiText("Find my NFTs")}</Button>}
							</Flex>
							{!nfts ? <Text mt="6px" fontSize="13px" color="var(--text-2)">{uiText("Connect this KeepKey to choose from its NFTs.")}</Text>
								: !cards ? <Spinner mt="12px" size="sm" color="var(--gold)" />
								: cards.length === 0 ? <Text mt="6px" fontSize="13px" lineHeight="1.5" color="var(--text-2)">{!chains.length ? uiText("Load your balances first, then look for NFTs here.")
									: scan && !scanning ? uiText("No NFTs with a picture found.") : uiText("Looks up your public addresses on Ethereum, Solana and other networks.")}</Text>
								: <Box mt="10px" display="grid" gridTemplateColumns="repeat(auto-fill, minmax(88px, 1fr))" gap="10px" maxH="300px" overflowY="auto" p="3px" mx="-3px">
									{cards.map(card => <NftChoice key={nftKey(card.networkId, card.id)} card={card} onPick={use} />)}
								</Box>}
							{scan && !scanning && scan.failed > 0 && <Text mt="8px" fontSize="12px" color="var(--text-2)">{uiText("{{count}} networks could not be checked. Try again later.", { count: scan.failed })}</Text>}

							<Flex mt="24px" justify="flex-end"><Button size="sm" variant="outline" onClick={onClose}>{uiText("Done")}</Button></Flex>
						</Dialog.Body>
					</Dialog.Content>
				</Dialog.Positioner>
			</Portal>
		</Dialog.Root>
	)
}

/** Loads its image when it scrolls into view; one without an image cannot be chosen, so it is not shown. */
function NftChoice({ card, onPick }: { card: NftCard; onPick: (source: string) => void }) {
	const uiText = useUiTranslation()
	const ref = useRef<HTMLButtonElement>(null)
	const [src, setSrc] = useState<string | null | false>(null)
	useEffect(() => {
		let live = true
		const seen = new IntersectionObserver(entries => {
			if (!entries.some(entry => entry.isIntersecting)) return
			seen.disconnect()
			rpcRequest<{ dataUrl: string }>("getNftImage", { imageId: card.imageId! }, 30000).then(r => { if (live) setSrc(r.dataUrl) }, () => { if (live) setSrc(false) })
		})
		if (ref.current) seen.observe(ref.current)
		return () => { live = false; seen.disconnect() }
	}, [card.imageId])
	if (src === false) return null
	const name = card.name || card.collection || "NFT"
	return (
		<Box as="button" ref={ref} aria-label={uiText("Use {{name}}", { name })} title={name} aria-disabled={!src} onClick={() => { if (src) onPick(src) }}
			aspectRatio="1" borderRadius="14px" overflow="hidden" bg="var(--ink-2)" p="0" cursor={src ? "pointer" : "default"} transition="opacity .15s" _hover={{ opacity: 0.85 }} _focusVisible={{ outline: "2px solid var(--gold)", outlineOffset: "2px" }}>
			{src && <Image src={src} alt="" w="100%" h="100%" objectFit="cover" />}
		</Box>
	)
}
