import { useUiTranslation } from "../i18n/ui"
import { useEffect, useRef, useState } from "react"
import { Box, Flex, Text } from "@chakra-ui/react"
import { FaPlus, FaCheck, FaChevronDown, FaTimes, FaPen } from "react-icons/fa"
import { useFiat } from "../lib/fiat-context"
import { formatBalance } from "../lib/formatting"
import { pathToString } from "../lib/bip44"
import { accountNumber, parseAccountPath } from "../../shared/chain-accounts"
import type { ChainDef } from "../../shared/chains"
import type { ChainBalance } from "../../shared/types"
import { PathEditDialog } from "./PathEditDialog"

interface PathAccountSelectorProps {
	coin: ChainDef
	/** The coin's own account first. */
	paths: string[]
	selected: string
	balance?: ChainBalance
	onSelect: (path: string) => void
	/** Absent without a KeepKey (watch-only): accounts can be looked at, not added. Without a path: the next account. */
	onAdd?: (path?: string) => void
	onRemove?: (path: string) => void
	busy?: boolean
	error?: string | null
}

const Badge = ({ children, active }: { children: React.ReactNode; active?: boolean }) => (
	<Box w="22px" h="22px" borderRadius="full" bg={active ? "rgba(var(--teal-rgb),0.15)" : "rgba(var(--tint),0.06)"}
		display="flex" alignItems="center" justifyContent="center" flexShrink={0}
		fontSize="9px" fontFamily="mono" color={active ? "var(--teal)" : "var(--text-2)"} fontWeight="600">{children}</Box>
)

/** Accounts of THORChain, XRP, Solana… on the asset page: #0, #1, …, custom paths, "Add account". */
export function PathAccountSelector({ coin, paths, selected, balance, onSelect, onAdd, onRemove, busy, error }: PathAccountSelectorProps) {
	const uiText = useUiTranslation()
	const { privateModeEnabled } = useFiat()
	const [open, setOpen] = useState(false)
	const [custom, setCustom] = useState(false)
	const [removing, setRemoving] = useState<string | null>(null)
	const ref = useRef<HTMLDivElement | null>(null)
	useEffect(() => {
		if (!open) { setRemoving(null); return }
		const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false) }
		document.addEventListener("mousedown", onDown)
		document.addEventListener("keydown", onKey)
		return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey) }
	}, [open])

	const number = (path: string) => accountNumber(coin, parseAccountPath(path))
	const badge = (path: string) => { const n = number(path); return n === null ? <FaPen size="8px" /> : `#${n}` }
	const title = (path: string) => { const n = number(path); return n === null ? uiText("Custom path") : `${uiText("Account #")}${n}` }
	// With one account there is no split: the coin's own row is that account's.
	const amount = (path: string) => {
		const own = balance?.breakdown?.length ? balance.breakdown.find(row => row.path === path)?.balance : path === paths[0] ? balance?.balance : undefined
		return own === undefined ? "—" : privateModeEnabled ? "••••" : `${formatBalance(own)} ${coin.symbol}`
	}
	const action = (label: string, icon: React.ReactNode, run: () => void) => (
		<Box as="button" w="100%" px="3" py="2" bg="transparent" _hover={{ bg: "rgba(var(--tint),0.08)" }} textAlign="left"
			cursor={busy ? "wait" : "pointer"} opacity={busy ? 0.5 : 1} aria-disabled={busy}
			onClick={() => { if (!busy) { run(); setOpen(false) } }}>
			<Flex align="center" gap="2.5">
				<Box w="22px" h="22px" borderRadius="full" bg="rgba(var(--teal-rgb),0.10)" color="var(--teal)"
					display="flex" alignItems="center" justifyContent="center" flexShrink={0}>{icon}</Box>
				<Text fontSize="12px" fontWeight="500" color="var(--teal)">{label}</Text>
			</Flex>
		</Box>
	)

	return (
		<Box ref={ref} position="relative" display="inline-block" data-path-accounts="">
			<Box as="button" onClick={() => setOpen(o => !o)} className="v3-glass-pill electrobun-webkit-app-region-no-drag"
				display="flex" alignItems="center" gap="2" px="3" py="1.5" minW="180px" cursor="pointer" transition="all 0.15s"
				_hover={{ bg: "rgba(var(--tint),0.06)" }} aria-haspopup="menu" aria-expanded={open}>
				<Badge>{badge(selected)}</Badge>
				<Box flex="1" textAlign="left" minW="0">
					<Text fontSize="12px" fontWeight="600" color="var(--text-0)" lineHeight="1.1" truncate>{title(selected)}</Text>
					<Text fontSize="10px" fontFamily="mono" color="var(--text-3)" lineHeight="1.2">{selected}</Text>
				</Box>
				<Box as={FaChevronDown} fontSize="9px" color="var(--text-3)" flexShrink={0} />
			</Box>
			{error && <Text role="alert" fontSize="11px" color="var(--rose)" mt="1" maxW="320px">{error}</Text>}

			{open && (
				<Box position="absolute" top="calc(100% + 6px)" left="0" minW="300px" maxH="320px" overflowY="auto" zIndex={9999}
					className="v3-glass-card-overlay electrobun-webkit-app-region-no-drag" py="1.5">
					{paths.map(path => (
						<Flex key={path} align="center" _hover={{ bg: "rgba(var(--tint),0.08)" }}>
							<Box as="button" flex="1" minW="0" px="3" py="2" bg="transparent" cursor="pointer" textAlign="left"
								onClick={() => { onSelect(path); setOpen(false) }} role="menuitemradio" aria-checked={path === selected}>
								<Flex align="center" gap="2.5">
									<Badge active={path === selected}>{badge(path)}</Badge>
									<Box flex="1" minW="0">
										<Flex justify="space-between" gap="3">
											<Text fontSize="12px" fontWeight="600" color="var(--text-0)" lineHeight="1.2">{title(path)}</Text>
											<Text fontSize="11px" fontFamily="mono" color="var(--text-2)" lineHeight="1.2">{amount(path)}</Text>
										</Flex>
										<Text fontSize="10px" fontFamily="mono" color="var(--text-3)" lineHeight="1.3">{path}</Text>
									</Box>
									<Box w="10px" color="var(--teal)" fontSize="10px" flexShrink={0}>{path === selected && <FaCheck />}</Box>
								</Flex>
							</Box>
							{onRemove && (path === paths[0] ? <Box w="33px" flexShrink={0} /> : removing === path
								? <Box as="button" px="3" py="2" fontSize="11px" fontWeight="600" color="var(--rose)" cursor="pointer"
									onClick={() => { onRemove(path); setOpen(false) }}>{uiText("Remove")}</Box>
								: <Box as="button" px="3" py="2" color="var(--text-3)" _hover={{ color: "var(--rose)" }} cursor="pointer"
									aria-label={`${uiText("Remove")} ${title(path)} ${path}`} title={uiText("Remove from this list. The coins stay at this address.")}
									onClick={() => setRemoving(path)}><FaTimes size="9px" /></Box>)}
						</Flex>
					))}
					{onAdd && (
						<Box borderTop="1px solid rgba(var(--tint),0.06)" mt="1" pt="1">
							{action(uiText("Add account"), <FaPlus size="9px" />, () => onAdd())}
							{action(uiText("Custom path"), <FaPen size="9px" />, () => setCustom(true))}
						</Box>
					)}
				</Box>
			)}
			{custom && onAdd && <PathEditDialog path={parseAccountPath(selected)} addsAccount
				onApply={path => { setCustom(false); onAdd(pathToString(path)) }}
				onClose={() => setCustom(false)} />}
		</Box>
	)
}
