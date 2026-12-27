import { readableTint } from "../lib/appearance"
import { useUiTranslation } from "../i18n/ui"
import { useState, useEffect, useRef } from "react"
import { Box, Flex, Text, Button, Spinner, IconButton, Input } from "@chakra-ui/react"
import { FaCopy, FaCheck, FaTimes, FaChevronDown, FaChevronUp, FaExternalLinkAlt } from "react-icons/fa"
import { rpcRequest } from "../lib/rpc"
import { CHAINS } from "../../shared/chains"
import { HiveSelfServe, type HiveSelfServeMode } from "./HiveSelfServe"
import { classifyHiveSponsorConflict, offersExistingAccount, type HiveSponsorConflict } from "../lib/hive-sponsor-conflict"

// One explorer for Hive, from the chain config (no hard-coded host).
const hiveTxUrl = (txid: string) =>
	(CHAINS.find(c => c.id === "hive")?.explorerTxUrl ?? "https://hivehub.dev/tx/{{txid}}").replace("{{txid}}", txid)

type RoleKeys = { owner: string; active: string; posting: string; memo: string }
type HiveAccount = { name: string; hive: string; hbd: string; hp?: string; rcPercent?: number }
type AccountResp = { noAccount?: boolean; account?: HiveAccount }

// Lightweight, dependency-free confetti burst.
function Confetti() {
	const pieces = Array.from({ length: 80 })
	const colors = ["#E31337", "var(--green-2)", "var(--amber)", "var(--blue)", "#F472B6", "#FBBF24"]
	return (
		<Box position="absolute" inset="0" overflow="hidden" pointerEvents="none" zIndex={5}>
			{pieces.map((_, i) => {
				const left = Math.round((i * 137.5) % 100)
				const delay = (i % 10) * 0.06
				const dur = 1.6 + (i % 7) * 0.18
				const color = colors[i % colors.length]
				const size = 6 + (i % 3) * 3
				return (
					<Box key={i} position="absolute" top="-12px" left={`${left}%`}
						w={`${size}px`} h={`${size}px`} bg={color} borderRadius={i % 2 ? "1px" : "50%"}
						css={{ animation: `kkConfettiFall ${dur}s ${delay}s ease-in forwards` }} />
				)
			})}
			<style>{`@keyframes kkConfettiFall {
				0% { transform: translateY(-10px) rotate(0deg); opacity: 1 }
				100% { transform: translateY(620px) rotate(720deg); opacity: 0 } }`}</style>
		</Box>
	)
}
type Avail = { success: boolean; available: boolean; reason?: string }

type CreateResp = { status: number; success?: boolean; txid?: string; username?: string; error?: string; retryAfter?: number }

// Chakra's bare `variant="outline"` resolves to the gray palette's light-mode
// pair (dark text on a bright border), which inverts against the glass card.
// Outline buttons use the shared dark-shell outline variant (theme.ts).

// Standalone copy-icon button with its own transient "copied" state.
function CopyBtn({ value, label }: { value: string; label: string }) {
	const [copied, setCopied] = useState(false)
	return (
		<IconButton aria-label={label} size="xs" variant="ghost" flexShrink="0"
			onClick={() => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>
			<Box as={copied ? FaCheck : FaCopy} fontSize="13px" color={copied ? "var(--green-2)" : "var(--text-3)"} />
		</IconButton>
	)
}

function KeyRow({ label, value }: { label: string; value: string }) {
	const [copied, setCopied] = useState(false)
	return (
		<Flex justify="space-between" align="center" py="1.5">
			<Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" minW="62px" whiteSpace="nowrap" flexShrink="0">{label}</Text>
			<Text fontSize="11px" fontFamily="mono" color="var(--text-2)" flex="1" mx="2" minW="0" wordBreak="break-all">{value}</Text>
			<IconButton aria-label={`copy ${label} key`} size="xs" variant="ghost" flexShrink="0"
				onClick={() => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>
				<Box as={copied ? FaCheck : FaCopy} fontSize="11px" color={copied ? "var(--green-2)" : "var(--text-3)"} />
			</IconButton>
		</Flex>
	)
}

/**
 * Hive receive / onboarding panel. Hive is account-based (you receive to an
 * @username, not a key). Resolves the device's active key to an account via
 * Pioneer and shows account view, or the in-app sponsor onboarding wizard.
 */
export function HiveAccountPanel({ activeKey, color, loading, deriveError, onRetryDerive, refreshNonce }: {
	activeKey: string | null; color: string
	loading?: boolean; deriveError?: string | null; onRetryDerive?: () => void
	// Bumped by the parent's refresh button — re-fetches HIVE/HBD/HP without
	// flashing back to the loading state (this panel is the page's primary
	// balance display and was previously unreachable by any refresh path).
	refreshNonce?: number
}) {
  const uiText = useUiTranslation()

	const [state, setState] = useState<"loading" | "has" | "none" | "error">("loading")
	const [account, setAccount] = useState<HiveAccount | null>(null)

	const refresh = () => {
		if (!activeKey) return
		setState("loading")
		rpcRequest<AccountResp>("hiveGetAccount", { pubkey: activeKey }, 15000)
			.then(r => { if (r.account) { setAccount(r.account); setState("has") } else setState("none") })
			.catch(() => setState("error"))
	}
	// On a refreshNonce refetch over a displayed account, a transient failure or
	// flaky noAccount must not tear down good data (error card / onboarding
	// wizard replacing real balances) — only downgrade when nothing is shown yet.
	// A different key (device swap, new seed, passphrase) is a different wallet:
	// drop the previous account so its name and balance never show for this key.
	// The refresh effect below keeps "has" sticky only across refreshes of the same key.
	useEffect(() => { setAccount(null); setState("loading") }, [activeKey])
	useEffect(() => { let c = false; if (activeKey) { rpcRequest<AccountResp>("hiveGetAccount", { pubkey: activeKey }, 15000).then(r => { if (c) return; if (r.account) { setAccount(r.account); setState("has") } else setState(s => s === "has" ? s : "none") }).catch(() => { if (!c) setState(s => s === "has" ? s : "error") }) } return () => { c = true } }, [activeKey, refreshNonce])

	// No active key yet: distinguish a failed/absent derivation (actionable) from
	// one still in flight (transient spinner) — otherwise a null key spins forever.
	if (!activeKey) {
		if (deriveError || !loading) return (
			<Box className="v3-glass-card" p="4" mt="4">
				<Text fontSize="13px" color="var(--text-2)">{deriveError || uiText("Couldn't derive your Hive key from the device.")}</Text>
				{onRetryDerive && <Button mt="3" size="sm" variant="outline" onClick={onRetryDerive}>{uiText("Retry")}</Button>}
			</Box>
		)
		return <Flex justify="center" py="10"><Spinner color={color} /></Flex>
	}

	if (state === "loading") return <Flex justify="center" py="10"><Spinner color={color} /></Flex>

	if (state === "error") return (
		<Box className="v3-glass-card" p="4" mt="4">
			<Text fontSize="13px" color="var(--text-2)">{uiText("Couldn't reach the Hive account service. Try again shortly.")}</Text>
			<Button mt="3" size="sm" variant="outline" onClick={refresh}>{uiText("Retry")}</Button>
		</Box>
	)

	if (state === "has" && account) return (
		<Box className="v3-glass-card" p="4" mt="4">
			<Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em">{uiText("Hive Account")}</Text>
			<Flex align="center" gap="1" mt="1">
				<Text fontSize="22px" fontWeight="700" color="var(--text-0)">@{account.name}</Text>
				<CopyBtn value={account.name} label={uiText("copy Hive account name")} />
			</Flex>
			<Flex gap="6" mt="3" wrap="wrap">
				<Box><Text fontSize="11px" color="var(--text-3)">HIVE</Text><Text fontSize="14px" fontFamily="mono" color="var(--text-1)">{account.hive}</Text></Box>
				<Box><Text fontSize="11px" color="var(--text-3)">HBD</Text><Text fontSize="14px" fontFamily="mono" color="var(--text-1)">{account.hbd}</Text></Box>
				{account.hp != null && <Box><Text fontSize="11px" color="var(--text-3)">HP</Text><Text fontSize="14px" fontFamily="mono" color="var(--text-1)">{account.hp}</Text></Box>}
				{account.rcPercent != null && <Box><Text fontSize="11px" color="var(--text-3)">RC</Text><Text fontSize="14px" fontFamily="mono" color="var(--text-1)">{account.rcPercent}%</Text></Box>}
			</Flex>
			<Flex gap="2" mt="4" wrap="wrap" align="center">
				<Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em" mr="1">{uiText("Profile")}</Text>
				{[
					{ label: "PeakD", url: `https://peakd.com/@${account.name}` },
					{ label: "Hive.blog", url: `https://hive.blog/@${account.name}` },
					{ label: "Ecency", url: `https://ecency.com/@${account.name}` },
					{ label: "Skatehive", url: `https://skatehive.app/user/${account.name}` },
				].map(l => (
					<Button key={l.label} size="xs" variant="outline" gap="1.5" px="2.5" fontWeight="500"
						aria-label={`Open ${l.label} profile`}
						onClick={() => rpcRequest("openUrl", { url: l.url }).catch(() => {})}>
						{l.label}<Box as={FaExternalLinkAlt} fontSize="9px" opacity="0.55" />
					</Button>
				))}
			</Flex>
		</Box>
	)

	return <HiveOnboardWizard key={activeKey} color={color} activeKey={activeKey} onCreated={refresh} />
}

function HiveOnboardWizard({ color, activeKey, onCreated }: { color: string; activeKey: string; onCreated: () => void }) {
  const uiText = useUiTranslation()

	const [keys, setKeys] = useState<RoleKeys | null>(null)
	const [showKeys, setShowKeys] = useState(false)
	const [username, setUsername] = useState("")
	// avail is tagged with the name it describes, so a late/out-of-order response
	// for an old input can't enable creation for the current (unchecked) name.
	const [avail, setAvail] = useState<(Avail & { name: string }) | null>(null)
	const [checking, setChecking] = useState(false)
	const [creating, setCreating] = useState(false)
	const [error, setError] = useState<string | null>(null)
	// A sponsor limit (409) other than a taken name. Kept apart from `error` so
	// the copy is translated and can carry the "use an existing account" exit.
	const [conflict, setConflict] = useState<Exclude<HiveSponsorConflict, "name-taken"> | null>(null)
	// "Use it with your KeepKey" in the conflict copy jumps straight to path B.
	const [selfServeMode, setSelfServeMode] = useState<HiveSelfServeMode>("choose")
	// Any sponsor refusal (409 of any kind, 401/403/503/400, or an error) offers
	// the self-serve path (KEEPKEY-187) so the user is never stuck. Sticky for
	// the session: renaming the input must not hide a path already opened.
	const [selfServe, setSelfServe] = useState(false)
	const [needsFunding, setNeedsFunding] = useState<string | null>(null) // 0x ETH address to fund, or null
	const [created, setCreated] = useState<{ name: string; txid?: string } | null>(null)
	const [viewing, setViewing] = useState(false)        // "View account" lookup in flight
	const [viewMsg, setViewMsg] = useState<string | null>(null)
	const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)
	const latestName = useRef("")     // current input; guards stale availability responses
	const stopped = useRef(false)     // set on unmount to halt the success poll

	useEffect(() => { rpcRequest<RoleKeys>("hiveGetRoleKeys", {}, 30000).then(setKeys).catch(() => {}) }, [])
	useEffect(() => () => { stopped.current = true }, [])

	// Debounced availability check as the user types.
	useEffect(() => {
		setAvail(null); setError(null); setConflict(null)
		if (debounce.current) clearTimeout(debounce.current)
		const name = username.trim().toLowerCase()
		latestName.current = name
		if (!name) { setChecking(false); return }
		setChecking(true)
		debounce.current = setTimeout(() => {
			rpcRequest<Avail>("hiveUsernameAvailable", { name }, 10000)
				// Only apply if the input hasn't changed since this request fired.
				.then(r => { if (latestName.current === name) setAvail({ ...r, name }) })
				.catch(() => { if (latestName.current === name) setAvail(null) })
				.finally(() => { if (latestName.current === name) setChecking(false) })
		}, 400)
		return () => { if (debounce.current) clearTimeout(debounce.current) }
	}, [username])

	// Guarded hand-off: only leave the success screen once Pioneer actually
	// resolves the new account. Shared by the auto-poll and the "View account"
	// button so neither can bounce the celebration back to the wizard.
	const resolveToAccount = async (): Promise<boolean> => {
		try {
			const rr = await rpcRequest<AccountResp>("hiveGetAccount", { pubkey: activeKey }, 15000)
			if (rr.account) { onCreated(); return true }
		} catch { /* not resolved yet */ }
		return false
	}

	const onViewAccount = async () => {
		if (viewing) return
		setViewing(true); setViewMsg(null)
		const ok = await resolveToAccount()
		if (stopped.current) return
		setViewing(false)
		if (!ok) setViewMsg("Still finalizing on-chain — give it a few seconds and try again.")
	}

	const create = async () => {
		const name = username.trim().toLowerCase()
		if (!name || avail?.available !== true || avail.name !== name || creating) return
		setCreating(true); setError(null); setConflict(null); setNeedsFunding(null)
		try {
			const r = await rpcRequest<CreateResp>("hiveCreateAccount", { username: name }, 120000)
			if (r.status === 200 && (r.success || r.txid)) {
				setCreated({ name, txid: r.txid })
				// Account is on-chain but the pubkey→account lookup may lag a block or two.
				// Poll (backing off) and only hand off to the parent once it resolves —
				// otherwise the parent would see noAccount and bounce back to this wizard.
				// If it never resolves, the celebration stays with its "View account" button.
				const deadline = Date.now() + 90000
				const poll = (delay: number) => setTimeout(async () => {
					if (stopped.current) return
					const ok = await resolveToAccount()
					if (!ok && !stopped.current && Date.now() < deadline) poll(Math.min(delay * 1.5, 8000))
				}, delay)
				poll(2500)
				return
			}
			setSelfServe(true)
			// 403: ETH gate — the device's ETH address must hold mainnet ETH (one
			// sponsored account per funded address). Show a dedicated fund-me screen.
			if (r.status === 403) {
				rpcRequest<{ addresses: { addressIndex: number; address: string }[] }>("getEvmAddresses", undefined, 10000)
					.then(s => setNeedsFunding(s.addresses.find(a => a.addressIndex === 0)?.address ?? ""))
					.catch(() => setNeedsFunding(""))
			}
			// 409 is overloaded: the name was just taken, this KeepKey's ETH address
			// already claimed its sponsored account, or this vault installation
			// (Pioneer "client") already sponsored one. Only the server's prose tells
			// them apart — see hive-sponsor-conflict.ts.
			else if (r.status === 409) {
				const kind = classifyHiveSponsorConflict(r.error)
				if (kind === "name-taken") { setError(uiText("That name was just taken — pick another.")); setAvail({ success: true, available: false, reason: "taken", name }) }
				else setConflict(kind)
			}
			else if (r.status === 401) setError(uiText("Device confirmation didn't verify. Try again."))
			else if (r.status === 503) setError(uiText("Sponsor is busy. Try again in {{seconds}}s.", { seconds: r.retryAfter ?? 60 }))
			else if (r.status === 400) setError(uiText("Request rejected (invalid). This is a client bug — don't retry."))
			else setError(r.error || uiText("Account creation failed. Try again later."))
		} catch (e) {
			// Surface the real backend reason instead of blaming device/network — a
			// bare "device or network error" here masked a missing hdwallet binding
			// (wallet.hiveSignAccountCreate is not a function) and sent us hunting Pioneer.
			const m = (e as any)?.message
			setSelfServe(true)
			setError(m ? uiText("Account creation failed — {{reason}}", { reason: m }) : uiText("Account creation failed — device or network error."))
		} finally { setCreating(false) }
	}

	const name = username.trim().toLowerCase()
	// Gate on avail belonging to the CURRENT name — never sign for an unchecked name.
	const canCreate = !!name && avail?.available === true && avail.name === name && !creating

	if (needsFunding !== null) return (
		<Box className="v3-glass-card" p="5" mt="4">
			<Text fontSize="15px" fontWeight="700" color="var(--text-0)">{uiText("Fund your ETH address first")}</Text>
			<Text fontSize="12px" color="var(--text-2)" mt="2" lineHeight="1.55">{uiText("Sponsored Hive accounts are free, but each one needs a funded Ethereum address so the service can't be drained. Send")}{" "}<b>{uiText("any")}</b>{" "}{uiText("amount of mainnet ETH to your KeepKey ETH address below, then retry. One sponsored account per ETH address.")}</Text>
			{needsFunding ? (
				<Flex mt="3" p="3" borderRadius="md" bg="var(--ink-2)" align="center" gap="2">
					<Text fontSize="12px" fontFamily="mono" color="var(--text-1)" flex="1" truncate>{needsFunding}</Text>
					<IconButton aria-label={uiText("copy ETH address")} size="xs" variant="ghost"
						onClick={() => navigator.clipboard.writeText(needsFunding)}>
						<Box as={FaCopy} fontSize="12px" color="var(--text-3)" />
					</IconButton>
				</Flex>
			) : <Text fontSize="11px" color="var(--text-3)" mt="3">{uiText("Open the Ethereum asset to view your receive address.")}</Text>}
			<Button mt="4" w="100%" bg={color} color="white" _hover={{ filter: "brightness(1.1)" }}
				onClick={() => setNeedsFunding(null)}>{uiText("I've funded it — retry")}</Button>
			<HiveSelfServe keys={keys} activeKey={activeKey} initialName={name} onResolved={onCreated} />
		</Box>
	)

	if (created) return (
		<Box className="v3-glass-card" p="6" mt="4" position="relative" overflow="hidden" textAlign="center">
			<Confetti />
			<Text fontSize="40px" lineHeight="1">🎉</Text>
			<Text fontSize="18px" fontWeight="700" color="var(--text-0)" mt="2">{uiText("Account created!")}</Text>
			<Text fontSize="24px" fontWeight="700" color={readableTint(color)} mt="1">@{created.name}</Text>
			<Text fontSize="12px" color="var(--text-2)" mt="2" lineHeight="1.5">{uiText("Secured by KeepKey — sponsored by @keepkey, no fee. Loading your account…")}</Text>
			{created.txid && (
				<Text fontSize="10px" fontFamily="mono" color="var(--text-3)" mt="2" truncate cursor="pointer"
					onClick={() => rpcRequest("openUrl", { url: hiveTxUrl(created.txid!) }).catch(() => {})}>{uiText("tx")}{" "}{created.txid.slice(0, 16)}…
				</Text>
			)}
			<Button mt="3" size="sm" bg={color} color="white" _hover={{ filter: "brightness(1.1)" }}
				disabled={viewing} opacity={viewing ? 0.6 : 1} onClick={onViewAccount}>
				{viewing ? <><Spinner size="sm" mr="2" />{" "}{uiText("Checking…")}</> : uiText("View account")}
			</Button>
			{viewMsg && <Text fontSize="11px" color="var(--text-3)" mt="2">{viewMsg}</Text>}
		</Box>
	)

	return (
		<Box className="v3-glass-card" p="4" mt="4">
			<Text fontSize="15px" fontWeight="700" color="var(--text-0)">{uiText("Create your Hive account")}</Text>
			<Text fontSize="12px" color="var(--text-2)" mt="1.5" lineHeight="1.55">{uiText("Hive funds go to a")}{" "}<b>{uiText("username")}</b>{uiText(", not a key. KeepKey sponsors the on-chain creation — you pay nothing and your keys never leave the device. Pick a name and confirm on your device.")}</Text>

			<Box mt="3" position="relative">
				<Input value={username} onChange={e => setUsername(e.target.value)} placeholder={uiText("username")}
					autoCapitalize="none" autoCorrect="off" spellCheck={false}
					bg="var(--ink-2)" border="1px solid" borderColor="var(--line-2)" fontSize="14px" pr="9" />
				<Box position="absolute" right="3" top="50%" transform="translateY(-50%)">
					{checking ? <Spinner size="xs" color={color} />
						: avail?.available ? <Box as={FaCheck} color="var(--green-2)" fontSize="13px" />
						: avail && !avail.available ? <Box as={FaTimes} color="var(--red-4)" fontSize="13px" /> : null}
				</Box>
			</Box>
			{avail && !avail.available && avail.reason && (
				<Text fontSize="11px" color="var(--red-4)" mt="1.5">{avail.reason}</Text>
			)}
			{avail?.available && <Text fontSize="11px" color="var(--green-2)" mt="1.5">@{name}{" "}{uiText("is available")}</Text>}

			<Button mt="3" w="100%" bg={color} color="white" _hover={{ filter: "brightness(1.1)" }}
				disabled={!canCreate} opacity={canCreate ? 1 : 0.5} onClick={create}>
				{creating ? <><Spinner size="sm" mr="2" />{" "}{uiText("Confirm on your device…")}</> : uiText("Create account")}
			</Button>
			{error && <Text fontSize="11px" color="var(--red-4)" mt="2" textAlign="center">{error}</Text>}
			{conflict && (
				<Box mt="3" p="3" borderRadius="md" bg="var(--ink-2)" data-hive-conflict={conflict}>
					<Text fontSize="12px" color="var(--text-1)" lineHeight="1.5">
						{conflict === "eth-address" ? uiText("This KeepKey's Ethereum address already claimed its free Hive account. KeepKey sponsors one account per ETH address.")
							: conflict === "client" ? uiText("This copy of KeepKey Desktop already created its free Hive account. KeepKey sponsors one account per installation, even with a different KeepKey.")
							: uiText("A free Hive account was already claimed, either by this KeepKey's Ethereum address or by this copy of KeepKey Desktop. KeepKey sponsors one account per ETH address and one per installation.")}
					</Text>
					{offersExistingAccount(conflict) && (<>
						<Text fontSize="12px" fontWeight="600" color="var(--text-0)" mt="3">{uiText("Already have a Hive account?")}</Text>
						<Button mt="2" w="100%" size="sm" variant="outline" data-hive-use-existing onClick={() => { setSelfServe(true); setSelfServeMode("bring") }}>
							{uiText("Use it with your KeepKey")}
						</Button>
					</>)}
				</Box>
			)}
			{/* Bringing an existing account is offered from the start, not only after the
			    sponsor refuses (owner 11-30: "dont we put import here?"). */}
			{!selfServe && !(conflict && offersExistingAccount(conflict)) && (
				<Box mt="3" textAlign="center">
					<Text fontSize="12px" color="var(--text-1)">{uiText("Already have a Hive account?")}</Text>
					<Button mt="1.5" w="100%" size="sm" variant="outline" data-hive-import onClick={() => { setSelfServe(true); setSelfServeMode("bring") }}>
						{uiText("Use it with your KeepKey")}
					</Button>
				</Box>
			)}

			{selfServe && <HiveSelfServe key={selfServeMode} initialMode={selfServeMode} keys={keys} activeKey={activeKey} initialName={name} onResolved={onCreated} />}

			<Flex mt="3" align="center" gap="1.5" cursor="pointer" onClick={() => setShowKeys(s => !s)}>
				<Box as={showKeys ? FaChevronUp : FaChevronDown} fontSize="9px" color="var(--text-3)" />
				<Text fontSize="11px" color="var(--text-3)">{uiText("Device keys for this account")}</Text>
			</Flex>
			{showKeys && (
				<Box mt="2" p="3" borderRadius="md" bg="var(--ink-2)">
					{keys ? (<>
						<KeyRow label={uiText("owner")} value={keys.owner} />
						<KeyRow label={uiText("active")} value={keys.active} />
						<KeyRow label={uiText("posting")} value={keys.posting} />
						<KeyRow label={uiText("memo")} value={keys.memo} />
					</>) : <Flex justify="center" py="3"><Spinner size="sm" color={color} /></Flex>}
				</Box>
			)}
		</Box>
	)
}
