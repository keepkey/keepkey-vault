import type { TFunction } from 'i18next'
import { useUiTranslation } from "../../i18n/ui"
import { ApprovalCard } from './ApprovalCard'
import { approvalSummary, DEVICE_CANNOT_SHOW } from '../../../shared/approval-summary'
import { useEffect, useRef, useState, useCallback } from "react"
import { Box, Text, VStack, Flex, Button } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import { Z } from "../../lib/z-index"
import { rpcRequest } from "../../lib/rpc"
import type { SigningRequestInfo, EIP712DecodedInfo, CalldataDecodedInfo, SolanaTxDecodedInfo, EthMessageDecodedInfo, SolanaMessageDecodedInfo, Erc7730Description } from "../../../shared/types"
import { evmContractIdentity } from "../../../shared/evm-contract-identity"
import { versionCompare } from "../../../shared/firmware-versions"
import { erc20Preview } from "../../../shared/erc20Preview"
import { evmMaxFee, evmNativeValue } from "../../../shared/evmFeePreview"
import { CHAINS, evmChainLabel } from "../../../shared/chains"
import { isRelayBridgeDeposit } from "../../../shared/relayBridgePreview"
import { decodeAcrossDepositV3 } from "../../../shared/acrossDeposit"
import { utxoPreview, UNREADABLE_MEMO } from "../../../shared/utxoPreview"
import { cosmosDepositPreview } from "../../../shared/cosmosDepositPreview"
import { cosmosTxPreview } from "../../../shared/cosmosTxPreview"
import { typedDataRows } from "../../../shared/typedDataRows"
import { assessSigningRisk, formatCertifiedArg, type RiskLevel, type SigningTier } from "../../../shared/clearsign-risk"
import { ClearSignReportCard } from "../ClearSignReportCard"
import { KeepKeyUILogo } from "../logo/keepkey-ui"
import { DocsLink } from "../DocsLink"
import { DOCS_LINKS, watch } from "../../../shared/docs-links"
import { DeviceMirrorPanel, PairedEmulatorDisplay, SigningDevicePanel, SigningReviewCompanion, useDeviceMirror } from "./SigningReviewCompanion"
import { Beam, ChainNode, PreflightList, PreflightStyles, usePreflightScroll, usePreflightShort, type PreflightRow } from "../preflight/PreflightConsole"
import { signingReviewGuide } from "../../../shared/signing-review-guide"
import { useSigningReviewPreferences } from "../../lib/signing-review-preferences"
import { namedProviderLine } from "../../../shared/clearsign-report"

interface SigningApprovalProps {
	/** Open the full review at once (tests). */
	startExpanded?: boolean
	request: SigningRequestInfo
	phase: 'approve' | 'sending-payload' | 'device-confirm'
	devicePrompts?: number
	onApprove: (approval?: { allowBlindSigning?: boolean }) => void
	onReject: () => void
	onCancel: () => void
}

const METHOD_LABEL_KEYS = {
	"/hive/posting-authority": "signing.methodHivePosting",
	"/eth/sign-transaction": "signing.methodEthSignTx",
	"/eth/sign-typed-data": "signing.methodEthSignTypedData",
	"/eth/sign": "signing.methodEthSignMessage",
	"/utxo/sign-transaction": "signing.methodBtcSignTx",
	"/xrp/sign-transaction": "signing.methodXrpSignTx",
	"/cosmos/sign-amino": "signing.methodCosmosSign",
	"/thorchain/sign-amino-transfer": "signing.methodThorchainTransfer",
	"/thorchain/sign-amino-deposit": "signing.methodThorchainDeposit",
	"/mayachain/sign-amino-transfer": "signing.methodMayaTransfer",
	"/mayachain/sign-amino-deposit": "signing.methodMayaDeposit",
	"/osmosis/sign-amino": "signing.methodOsmosisSign",
	"/solana/sign-transaction": "signing.methodSolanaSignTx",
	"/solana/sign-transfer-two-step": "signing.methodSolanaSignTx",
	"/solana/sign-transaction-blind": "signing.methodSolanaSignTx",
	"/solana/sign-and-send": "signing.methodSolanaSignTx",
	"/solana/sign-and-send-blind": "signing.methodSolanaSignTx",
	"/solana/sign-message": "signing.methodSolanaSignMessage",
	"/ton/sign-transaction": "signing.methodTonSignTx",
	"/tron/sign-transaction": "signing.methodTronSignTx",
	"/tron/sign-message": "signing.methodTronSignMessage",
	"/tron/sign-typed-hash": "signing.methodTronSignTypedHash",
	"/ton/sign-message": "signing.methodTonSignMessage",
	"/solana/sign-offchain-message": "signing.methodSolanaSignOffchainMessage",
	"/api/v2/swap/execute": "signing.methodSwapExecute",
	"/api/v2/swap/execute-solana-two-step": "signing.methodSwapExecute",
} as const

const SIGNING_ANIMATIONS = `
  @media (prefers-reduced-motion: reduce) { [data-signing-overlay] *, [data-signing-overlay] { animation: none !important; } }
	@keyframes signingOverlayIn {
		0% { opacity: 0; }
		100% { opacity: 1; }
	}
	@keyframes signingCardIn {
		0% { opacity: 0; transform: scale(0.92) translateY(12px); }
		100% { opacity: 1; transform: scale(1) translateY(0); }
	}
`

// ── Compact key/value row ─────────────────────────────────────────────

function Row({ label, value, mono = true }: { label: string; value?: string; mono?: boolean }) {
	if (!value) return null
	return (
		<Flex gap="3" w="100%" align="flex-start">
			<Text fontSize="2xs" color="kk.textMuted" flexShrink={0} minW="60px" pt="0.5">
				{label}
			</Text>
			<Text
				fontSize="sm"
				color="kk.textPrimary"
				fontFamily={mono ? "mono" : "inherit"}
				wordBreak="break-all"
				flex="1"
			>
				{value}
			</Text>
		</Flex>
	)
}

// ── Trust badge (inline) ──────────────────────────────────────────────

function TrustBadge({ level, hasSigned, schemaOnly, label, t }: { level: 'verified' | 'known' | 'unknown'; hasSigned?: boolean; schemaOnly?: boolean; label?: string; t: TFunction<'device'> }) {
	const cfg = level === 'verified'
		? { bg: "rgba(34,197,94,0.12)", border: "rgba(34,197,94,0.3)", color: "var(--teal)", label: schemaOnly ? "Call schema verified" : hasSigned ? t("signing.signedVerified", "Signed & Verified") : t("signing.verified", "Verified Contract") }
		: level === 'known'
			? { bg: "rgba(var(--gold-rgb),0.12)", border: "rgba(var(--gold-rgb),0.3)", color: "var(--gold)", label: t("signing.knownPattern", "Known Pattern") }
			: { bg: "rgba(239,68,68,0.12)", border: "rgba(239,68,68,0.3)", color: "var(--rose)", label: t("signing.unverifiedContract", "Unverified Contract") }
	if (label) cfg.label = label

	return (
		<Flex
			align="center" gap="1.5" px="3" py="1" borderRadius="full"
			bg={cfg.bg} border="1px solid" borderColor={cfg.border}
			css={level === 'unknown' ? { animation: "none" } : undefined}
		>
			<Box w="8px" h="8px" borderRadius="full" bg={cfg.color} />
			<Text fontSize="2xs" fontWeight="600" color={cfg.color}>{cfg.label}</Text>
		</Flex>
	)
}

// ── Blind signing warning ─────────────────────────────────────────────

function BlindSigningBanner({ enabled, confirming, onEnable, onCancel, t, title, description, confirmDescription, enableLabel, error, explainOnly = false }: {
	enabled: boolean; confirming: boolean; onEnable: () => void; onCancel: () => void; t: TFunction<'device'>
	title?: string; description?: string; confirmDescription?: string; enableLabel?: string; error?: string | null
	/** The card's bottom button turns Advanced Mode on; the banner only explains why. */
	explainOnly?: boolean
}) {
	if (enabled) return null
	return (
		<Flex
			direction="column" gap="2" w="100%"
			bg="rgba(245,163,59,0.1)" border="1px solid rgba(245,163,59,0.4)"
			borderRadius="lg" px="3" py="2"
		>
			<Flex align="center" gap="2">
				<Box flex="1">
					<Text fontSize="2xs" fontWeight="600" color="var(--amber)">
						{title ?? t("signing.blindSigningRequired", "Blind Signing Required")}
					</Text>
					<Text fontSize="2xs" color="kk.textSecondary">
						{confirming
							? (confirmDescription ?? t("signing.advancedModeWarning", "This enables blind signing for ALL transactions until the device locks or is unplugged. You can also turn it off in Settings."))
							: (description ?? t("signing.blindSigningDescription", "Enable Advanced Mode on device to sign unverified contract data."))}
					</Text>
				</Box>
				{!confirming && !explainOnly && (
					<Box
						as="button" px="3" py="1" borderRadius="full"
						bg="rgba(245,163,59,0.2)" color="var(--amber)" fontSize="2xs" fontWeight="600"
						cursor="pointer" _hover={{ bg: "rgba(245,163,59,0.35)" }}
						flexShrink={0} onClick={onEnable}
					>
						{enableLabel ?? t("signing.enableNow", "Enable")}
					</Box>
				)}
			</Flex>
			{error && (
				<Text fontSize="2xs" color="var(--red)">
					{error}
				</Text>
			)}
			{confirming && (
				<Flex gap="2" justify="flex-end">
					<Box
						as="button" px="3" py="1" borderRadius="full"
						bg="transparent" color="kk.textSecondary" fontSize="2xs" fontWeight="600"
						cursor="pointer" border="1px solid" borderColor="kk.border"
						_hover={{ color: "var(--text-0)" }}
						onClick={onCancel}
					>
						{t("signing.cancel", "Cancel")}
					</Box>
					<Box
						as="button" px="3" py="1" borderRadius="full"
						bg="rgba(229,62,62,0.3)" color="var(--red)" fontSize="2xs" fontWeight="600"
						cursor="pointer" _hover={{ bg: "rgba(229,62,62,0.5)" }}
						onClick={onEnable}
					>
						{t("signing.confirmEnable", "Yes, enable for this session")}
					</Box>
				</Flex>
			)}
		</Flex>
	)
}

// ── Solana clear-sign failure warning ─────────────────────────────────
//
// Shown whenever a /solana/sign-transaction request arrives but the Vault
// could not decode it (malformed wire layout, unsupported message version,
// ALT RPC outage, etc.). The point is to never silently downgrade a Solana
// approval to the generic "simple transfer" view — the user must see that
// clear-signing failed and is knowingly approving an opaque payload.
function SolanaDecodeFailureBanner({
	error, t,
}: { error?: string; t: TFunction<'device'> }) {
	return (
		<Flex
			direction="column" gap="1" w="100%"
			bg="rgba(239,68,68,0.1)" border="1px solid rgba(239,68,68,0.4)"
			borderRadius="lg" px="3" py="2"
		>
			<Text fontSize="2xs" fontWeight="600" color="var(--rose)">
				{t("signing.solanaDecodeFailedTitle", "Clear-Signing Unavailable")}
			</Text>
			<Text fontSize="2xs" color="kk.textSecondary">
				{t(
					"signing.solanaDecodeFailedDescription",
					"KeepKey Desktop could not decode this Solana transaction for preview. Approving will sign an opaque message — verify the details on your KeepKey screen before confirming.",
				)}
			</Text>
			{error && (
				<Text fontSize="2xs" color="kk.textMuted" fontFamily="mono">
					{error}
				</Text>
			)}
		</Flex>
	)
}

// Versioned (v0+) Solana txs route through the device's message-signing path,
// which shows raw bytes — not per-instruction details. The user genuinely
// cannot verify what they are signing on either side. Stronger warning than
// the decode-failure banner, which still tells users to "verify on screen."
function SolanaBlindSignBanner({ t }: { t: TFunction<'device'> }) {
	return (
		<Flex
			direction="column" gap="1" w="100%"
			bg="rgba(239,68,68,0.15)" border="1px solid rgba(239,68,68,0.6)"
			borderRadius="lg" px="3" py="2"
		>
			<Text fontSize="2xs" fontWeight="700" color="var(--rose)">
				{t("signing.solanaBlindSignTitle", "⚠ Blind Signing — Versioned Transaction")}
			</Text>
			<Text fontSize="2xs" color="kk.textSecondary">
				{t(
					"signing.solanaBlindSignDescription",
					"This is a versioned (v0) Solana transaction. The KeepKey firmware cannot parse it, so the device screen will show only an opaque hash instead of per-instruction details. Only approve if you fully trust this dApp.",
				)}
			</Text>
		</Flex>
	)
}

function SolanaBlindSigningConsent({
	granted,
	onGrant,
	t,
}: {
	granted: boolean
	onGrant: () => void
	t: TFunction<'device'>
}) {
	return (
		<Flex
			direction="column" gap="2" w="100%"
			bg={granted ? "rgba(34,197,94,0.1)" : "rgba(239,68,68,0.15)"}
			border="1px solid"
			borderColor={granted ? "rgba(34,197,94,0.4)" : "rgba(239,68,68,0.6)"}
			borderRadius="lg" px="3" py="2"
		>
			<Flex align="center" gap="2">
				<Box flex="1">
					<Text fontSize="2xs" fontWeight="700" color={granted ? "var(--teal)" : "var(--rose)"}>
						{granted
							? t("signing.solanaBlindSignAllowedOnce", "Blind signing allowed for this request")
							: t("signing.solanaBlindSignConsentTitle", "Opaque Solana transaction")}
					</Text>
					<Text fontSize="2xs" color="kk.textSecondary">
						{t(
							"signing.solanaBlindSignConsentDescription",
							"KeepKey Desktop and the device cannot fully verify this transaction. Only continue if you trust the requesting app and independently verified the payload. This permission applies once.",
						)}
					</Text>
				</Box>
				{!granted && (
					<Box
						as="button"
						px="3"
						py="1"
						borderRadius="full"
						bg="rgba(229,62,62,0.3)"
						color="var(--red)"
						fontSize="2xs"
						fontWeight="700"
						cursor="pointer"
						_hover={{ bg: "rgba(229,62,62,0.5)" }}
						flexShrink={0}
						onClick={onGrant}
					>
						{t("signing.allowBlindSigningOnce", "Allow once")}
					</Box>
				)}
			</Flex>
		</Flex>
	)
}

// ── Request a human clearsign review for an unknown contract call ─────

function RequestClearSignReview({ request }: { request: SigningRequestInfo }) {
	const { t } = useTranslation("device")
	const [state, setState] = useState<"idle" | "sending" | "queued" | "failed">("idle")
	const [error, setError] = useState<string>()
	const data = String(request.data || "")
	const chainId = Number(request.chainId)
	if (request.method !== "/eth/sign-transaction" || !request.needsBlindSigning || request.clearSignReport?.definitionReview
		|| !Number.isSafeInteger(chainId) || chainId < 1
		|| !/^0x[0-9a-fA-F]{40}$/.test(String(request.to || "")) || !/^0x[0-9a-fA-F]{8}/.test(data)) return null
	const submit = async () => {
		setState("sending")
		try {
			await rpcRequest("requestClearSignReview", { chainId, to: String(request.to), data }, 15000)
			setState("queued")
		} catch (e: any) {
			setError(e?.message || String(e))
			setState("failed")
		}
	}
	return (
		<Flex direction="column" gap="1" w="100%" bg="rgba(0,0,0,calc(0.2 * var(--shade)))" borderRadius="lg" px="3" py="2" data-clearsign-review-request={state}>
			<Text fontSize="2xs" color="kk.textSecondary">
				{state === "queued"
					? t("signing.reviewQueued", "Requested. KeepKey reviewers will audit this contract; once published, future signings show a reviewed description and risk rating.")
					: t("signing.reviewOffer", "KeepKey has not reviewed this contract. You can ask for a review. Only the contract address, function selector and call length are sent — not your address or amounts.")}
			</Text>
			{state === "failed" && <Text fontSize="2xs" color="var(--rose)">{error}</Text>}
			{state !== "queued" && (
				// ponytail: CSS hover tip, no tooltip library in the app
				<Box position="relative" alignSelf="flex-start" css={{ "&:hover > [data-tip], &:focus-within > [data-tip]": { opacity: 1 } }}>
					<Button size="xs" variant="outline" gap="1.5" onClick={submit} loading={state === "sending"}
						color="kk.gold" borderColor="rgba(var(--gold-rgb),0.45)" _hover={{ bg: "rgba(var(--gold-rgb),0.12)" }}
						aria-describedby="clearsign-review-tip">
						<Box w="16px" h="16px" borderRadius="3px" overflow="hidden" flexShrink={0} border="1px solid rgba(var(--gold-rgb),0.6)"><KeepKeyUILogo /></Box>
						{t("signing.requestReview", "Submit to KeepKey for review")}
					</Button>
					{!request.unverifiedOnDevice && <Box data-tip id="clearsign-review-tip" role="tooltip" position="absolute" bottom="calc(100% + 6px)" left="0" w="260px"
						bg="kk.cardBg" border="1px solid" borderColor="kk.border" borderRadius="md" px="2.5" py="2"
						fontSize="2xs" color="kk.textPrimary" lineHeight="1.4" boxShadow="0 4px 16px rgba(0,0,0,calc(0.5 * var(--shade)))"
						opacity={0} pointerEvents="none" transition="opacity 0.15s" zIndex={1}>
						{t("signing.requestReviewTip", "KeepKey reviews ClearSign submissions for third-party contracts. Once a contract is reviewed, your KeepKey shows what each call does instead of signing blind.")}
					</Box>}
				</Box>
			)}
		</Flex>
	)
}

// ── Risk bar: level + the payload facts behind it ─────────────────────

const RISK_STYLE: Record<RiskLevel, { color: string }> = {
	low: { color: "var(--teal)" },
	medium: { color: "var(--gold)" },
	high: { color: "var(--rose)" },
	critical: { color: "var(--rose)" },
}
const TIER_STYLE: Record<SigningTier, { color: string; filled: number }> = {
	green: { color: "var(--teal)", filled: 1 },
	yellow: { color: "var(--gold)", filled: 2 },
	red: { color: "var(--rose)", filled: 3 },
}

function RiskBar({ request, t }: { request: SigningRequestInfo; t: TFunction<'device'> }) {
	const risk = assessSigningRisk(request)
	if (!risk) return null
	const style = TIER_STYLE[risk.tier]
	return (
		<Flex direction="column" gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.2 * var(--shade)))" borderRadius="lg" px="3" py="2" data-risk-level={risk.level} data-risk-tier={risk.tier}>
			<Flex align="center" gap="2">
				<Text fontSize="xs" fontWeight="700" color={style.color}>
					{t(`signing.tier_${risk.tier}`, risk.headline)}
				</Text>
				<Flex gap="1" flex="1" minW="60px">
					{[1, 2, 3].map((i) => (
						<Box key={i} flex="1" h="6px" borderRadius="full" bg={i <= style.filled ? style.color : "rgba(var(--tint),0.1)"} />
					))}
				</Flex>
			</Flex>
			<Text fontSize="2xs" color="kk.textMuted" fontWeight="600">{t("signing.riskWhatItDoes", "What signing this does:")}</Text>
			{/* ponytail: reason sentences are English-only; i18n when the rule set settles */}
			{risk.reasons.map((r, i) => (
				<Text key={i} fontSize="xs" color={r.level === "low" ? "kk.textSecondary" : RISK_STYLE[r.level].color}>
					• {r.text}
				</Text>
			))}
			<Text fontSize="2xs" color="kk.textMuted">
				{t("signing.riskFootnote", "Checked on this computer. Your KeepKey screen is the final word.")}
			</Text>
		</Flex>
	)
}

function SolanaUnsafeMessageBanner({ classification, t }: {
	classification?: SolanaMessageDecodedInfo['classification']; t: TFunction<'device'>
}) {
	const looksLikeTx = classification === 'solana-transaction' || classification === 'solana-transaction-message'
	return (
		<Flex
			direction="column" gap="1" w="100%"
			bg="rgba(239,68,68,0.15)" border="1px solid rgba(239,68,68,0.6)"
			borderRadius="lg" px="3" py="2"
		>
			<Text fontSize="2xs" fontWeight="700" color="var(--rose)">
				{looksLikeTx
					? t("signing.solanaMessageLooksLikeTxTitle", "Unsafe Solana Message - Transaction-Like Payload")
					: t("signing.solanaUnsafeMessageTitle", "Unsafe Solana Message Signing")}
			</Text>
			<Text fontSize="2xs" color="kk.textSecondary">
				{looksLikeTx
					? t(
						"signing.solanaMessageLooksLikeTxDescription",
						"This payload looks like Solana transaction data but was submitted as a raw message. Reject unless you fully trust this dApp.",
					)
					: t(
						"signing.solanaUnsafeMessageDescription",
						"This dApp does not use KeepKey's safe Solana off-chain message format. Continue at your own risk.",
					)}
			</Text>
		</Flex>
	)
}

// ── Collapsible raw payload viewer ────────────────────────────────────

function RawPayload({ data, label }: { data: unknown; label: string }) {
	const [open, setOpen] = useState(false)
	if (!data) return null
	const jsonStr = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
	return (
		<VStack gap="0" w="100%">
			<Flex
				as="button" w="100%" justify="space-between" align="center"
				px="3" py="1.5" bg="rgba(0,0,0,calc(0.2 * var(--shade)))" borderRadius={open ? "lg lg 0 0" : "lg"}
				cursor="pointer" onClick={() => setOpen(!open)} _hover={{ bg: "rgba(0,0,0,calc(0.3 * var(--shade)))" }}
			>
				<Text fontSize="2xs" color="kk.textMuted" fontWeight="500">{label}</Text>
				<Text fontSize="2xs" color="kk.textMuted">{open ? "\u25B2" : "\u25BC"}</Text>
			</Flex>
			{open && (
				<Box
					w="100%" bg="rgba(0,0,0,calc(0.4 * var(--shade)))" borderRadius="0 0 lg lg"
					px="3" py="2" maxH="200px" overflowY="auto"
				>
					<Text fontSize="2xs" fontFamily="mono" color="kk.textSecondary" whiteSpace="pre-wrap" wordBreak="break-all">
						{jsonStr}
					</Text>
				</Box>
			)}
		</VStack>
	)
}

// ── ERC-7730 description: what the KeepKey will show ─────────────────

/** The intent and fields the attached definition makes the KeepKey show, read
 *  here from the same bytes, under Desktop's own name for the protocol. Links
 *  open through the openUrl RPC (an anchor is a dead click in Electrobun). */
function Erc7730Section({ d }: { d: Erc7730Description }) {
	const links = [d.protocol?.url, d.explorerUrl].filter((url): url is string => !!url && url.startsWith("https://"))
	return (
		<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3" align="stretch" data-erc7730-description>
			<Text fontSize="sm" fontWeight="800" color="var(--text-0)">{d.protocol ? `${d.protocol.name} · ${d.intent}` : d.intent}</Text>
			{d.summary && d.summary !== d.intent && <Text fontSize="xs" color="kk.textPrimary" whiteSpace="pre-line">{d.summary}</Text>}
			{d.protocol?.about && <Text fontSize="xs" color="kk.textSecondary">{d.protocol.about}</Text>}
			{d.fields.map((f, i) => (
				<Flex key={i} gap="3" w="100%" align="flex-start" pl={f.depth ? `${f.depth * 12}px` : undefined}>
					<Text fontSize="2xs" color="kk.textMuted" flexShrink={0} minW="60px" pt="0.5">{f.label}</Text>
					<Box flex="1">
						{/* One device line per line, as the KeepKey shows it. */}
						<Text fontSize="2xs" color="kk.textPrimary" fontFamily="mono" wordBreak="break-all" whiteSpace="pre-line">{f.value}</Text>
						{f.note && <Text fontSize="2xs" color="kk.textSecondary">{f.note}</Text>}
					</Box>
				</Flex>
			))}
			{links.length > 0 && (
				<Flex gap="3" wrap="wrap">
					{links.map((url) => (
						<Text key={url} as="a" fontSize="2xs" color="kk.textSecondary" textDecoration="underline" cursor="pointer"
							// @ts-expect-error -- Chakra's polymorphic props don't model anchor attrs
							href={url}
							onClick={(e: React.MouseEvent) => { e.preventDefault(); rpcRequest("openUrl", { url }).catch(() => {}) }}
						>{new URL(url).hostname}</Text>
					))}
				</Flex>
			)}
		</VStack>
	)
}

// ── Calldata decoded section ──────────────────────────────────────────

function CalldataSection({ decoded, request, t }: { decoded: CalldataDecodedInfo; request: SigningRequestInfo; t: TFunction<'device'> }) {
  const uiText = useUiTranslation()

	const erc20 = erc20Preview(request.to, request.chainId, request.data, request.recognizedSpender)
	return (
		<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
			<Flex gap="2" align="center" w="100%">
				<Text fontSize="2xs" fontWeight="700" color="kk.gold">
					{decoded.dappName}
				</Text>
				<Text fontSize="2xs" px="2" py="0.5" borderRadius="full" bg="rgba(var(--gold-rgb),0.15)" color="kk.gold" fontWeight="500">
					{decoded.method}
				</Text>
			</Flex>
			{erc20 && <Text fontSize="sm" fontWeight="700" color="kk.textPrimary" alignSelf="flex-start" wordBreak="break-word">{erc20.summary}</Text>}
			{erc20 && <>
				<Row label={uiText("Token")} value={erc20.tokenIdentity || 'Unidentified token'} mono={false} />
				<Row label={uiText("Token contract")} value={erc20.tokenAddress} />
				<Row label={erc20.counterpartyLabel} value={erc20.counterpartyIdentity || 'Unidentified address'} mono={false} />
				<Row label={`${erc20.counterpartyLabel} address`} value={erc20.counterpartyAddress} />
			</>}
			{decoded.fields.map((field, i) => (
				<Row key={i} label={field.name} value={field.name === 'Amount' && erc20 ? `${erc20.amount} (raw: ${erc20.rawAmount})` : field.value} />
			))}
			{decoded.functionType && (
				<Text fontSize="2xs" color="kk.textMuted" alignSelf="flex-start">
					{t("signing.functionType", "Type")}: {decoded.functionType}
				</Text>
			)}
		</VStack>
	)
}

function SwapDecisionCard({ decoded }: { decoded: CalldataDecodedInfo }) {
  const uiText = useUiTranslation()

	const fields = new Map(decoded.fields.map(field => [field.name, field.value]))
	const input = fields.get('Input amount')
	const output = fields.get('Output asset')
	const chain = fields.get('Output chain')
	const minimum = fields.get('Minimum output')
	const destination = fields.get('Output destination')
	const noMinimum = !minimum || minimum === 'No minimum specified' || /^0(?:\.0+)?\s/.test(minimum)
	const warning = fields.get('Token warning') || fields.get('Input token warning')
	return (
		<VStack w="100%" align="stretch" gap="3" p="4" borderRadius="xl"
			bg={noMinimum || warning ? 'rgba(239,68,68,0.09)' : 'rgba(var(--gold-rgb),0.08)'}
			border="1px solid" borderColor={noMinimum || warning ? 'rgba(239,68,68,0.55)' : 'rgba(var(--gold-rgb),0.3)'}>
			<Text fontSize="2xs" fontWeight="700" color="kk.textSecondary" textTransform="uppercase" letterSpacing="wide">{uiText("Review this swap")}</Text>
			<Text fontSize="lg" fontWeight="700" color="var(--text-0)" lineHeight="short" wordBreak="break-word">{uiText("Send")}{" "}{input || uiText("an unknown amount")}
			</Text>
			<Text fontSize="sm" color="kk.textPrimary" lineHeight="tall" wordBreak="break-word">{uiText("Receive")}{" "}{noMinimum ? uiText("an unguaranteed amount") : uiText('at least {{minimum}}', { minimum })}{" "}{uiText("on")}{" "}{chain || uiText("an unknown chain")}
			</Text>
			{destination && <Text fontSize="xs" color="kk.textSecondary" wordBreak="break-all">{uiText("To")}{" "}<Box as="span" color="var(--text-0)" fontFamily="mono">{destination}</Box></Text>}
			{noMinimum && <Text fontSize="sm" fontWeight="700" color="var(--rose)">{uiText("No minimum output is guaranteed. You could send the input and receive far less than expected.")}</Text>}
			{warning && <Text fontSize="xs" fontWeight="700" color="var(--rose)">{warning}</Text>}
			<Text fontSize="2xs" color="kk.textMuted">{uiText("Via")}{" "}{fields.get('Protocol') || decoded.dappName}{output ? ` · ${output}` : ''}{fields.get('Affiliate fee') ? ` · Affiliate fee ${fields.get('Affiliate fee')}` : ''}</Text>
		</VStack>
	)
}

// ── Raw calldata inspector (Etherscan-style hex / decoded toggle) ─────

type CalldataWord = { index: number; hex: string; asAddress?: string; asUint?: string }

/**
 * ABI-less calldata split, mirroring Etherscan's "Decode Input Data" default
 * view. Without an ABI we cannot name parameters, but the 4-byte selector plus
 * indexed 32-byte words is exactly what makes a blind-signing payload auditable:
 * a reviewer can spot recipient addresses and amounts in the argument slots.
 *
 * Heuristics per word (both may be shown; neither is authoritative):
 *   - 12 leading zero bytes + 20 non-zero bytes  -> likely an address
 *   - fits in a JS-safe integer                  -> show the decimal value
 *
 * Dynamic types (offsets, arrays, bytes) still appear as words, matching how
 * Etherscan renders them when no ABI is available.
 */
function decodeRawCalldata(data: string): { selector: string; words: CalldataWord[]; trailing?: string } | null {
	const hex = data.startsWith("0x") || data.startsWith("0X") ? data.slice(2) : data
	if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length < 8) return null

	const selector = "0x" + hex.slice(0, 8)
	const body = hex.slice(8)
	const words: CalldataWord[] = []
	const fullWords = Math.floor(body.length / 64)

	for (let i = 0; i < fullWords; i++) {
		const word = body.slice(i * 64, i * 64 + 64)
		const w: CalldataWord = { index: i, hex: "0x" + word }
		if (/^0{24}/.test(word) && !/^0{64}$/.test(word)) {
			w.asAddress = "0x" + word.slice(24)
		}
		// Only surface a decimal when it round-trips exactly — a truncated
		// big number is worse than no number at all.
		const asBig = BigInt("0x" + word)
		if (asBig <= BigInt(Number.MAX_SAFE_INTEGER)) w.asUint = asBig.toString()
		words.push(w)
	}

	const rest = body.slice(fullWords * 64)
	return { selector, words, trailing: rest.length ? "0x" + rest : undefined }
}

function CalldataInspector({ data, t }: { data: string; t: TFunction<'device'> }) {
	const [view, setView] = useState<"hex" | "decoded">("hex")
	const parsed = view === "decoded" ? decodeRawCalldata(data) : null

	return (
		<VStack gap="1.5" w="100%" align="stretch">
			<Flex gap="3" w="100%" align="center">
				<Text fontSize="2xs" color="kk.textMuted" flexShrink={0} minW="60px">
					{t("signing.data", "Data")}
				</Text>
				<Flex gap="1" ml="auto">
					{(["hex", "decoded"] as const).map(mode => (
						<Button
							key={mode} size="2xs" h="5" px="2" minW="0" variant="ghost"
							fontSize="2xs" fontWeight={view === mode ? "600" : "400"}
							color={view === mode ? "kk.gold" : "kk.textMuted"}
							bg={view === mode ? "rgba(var(--gold-rgb),0.12)" : "transparent"}
							_hover={{ color: "kk.gold" }}
							onClick={() => setView(mode)}
						>
							{mode === "hex" ? t("signing.dataHex", "Hex") : t("signing.dataDecoded", "Decoded")}
						</Button>
					))}
				</Flex>
			</Flex>

			<Box bg="rgba(0,0,0,calc(0.35 * var(--shade)))" borderRadius="lg" p="2" maxH="220px" overflowY="auto" w="100%">
				{view === "hex" || !parsed ? (
					<Text fontSize="2xs" fontFamily="mono" color="kk.textPrimary" wordBreak="break-all">
						{view === "decoded" && !parsed
							? t("signing.dataNotDecodable", "Payload is not valid hex calldata — showing raw value.") + " " + data
							: data}
					</Text>
				) : (
					<VStack gap="1" align="stretch">
						<Flex gap="2" align="baseline">
							<Text fontSize="2xs" color="kk.textMuted" minW="52px">
								{t("signing.selector", "Selector")}
							</Text>
							<Text fontSize="2xs" fontFamily="mono" color="kk.gold" fontWeight="600">{parsed.selector}</Text>
						</Flex>
						{parsed.words.map(w => (
							<Flex key={w.index} gap="2" align="baseline" borderTop="1px solid" borderColor="rgba(var(--tint),0.06)" pt="1">
								<Text fontSize="2xs" color="kk.textMuted" minW="52px" flexShrink={0}>[{w.index}]</Text>
								<VStack gap="0" align="stretch" flex="1" minW="0">
									<Text fontSize="2xs" fontFamily="mono" color="kk.textSecondary" wordBreak="break-all">{w.hex}</Text>
									{(w.asAddress || w.asUint) && (
										<Flex gap="3" flexWrap="wrap">
											{w.asAddress && (
												<Text fontSize="2xs" fontFamily="mono" color="kk.textPrimary">
													{t("signing.asAddress", "addr")}: {w.asAddress}
												</Text>
											)}
											{w.asUint && (
												<Text fontSize="2xs" fontFamily="mono" color="kk.textPrimary">
													{t("signing.asUint", "uint")}: {w.asUint}
												</Text>
											)}
										</Flex>
									)}
								</VStack>
							</Flex>
						))}
						{parsed.trailing && (
							<Flex gap="2" align="baseline" borderTop="1px solid" borderColor="rgba(var(--tint),0.06)" pt="1">
								<Text fontSize="2xs" color="orange.300" minW="52px" flexShrink={0}>
									{t("signing.trailing", "extra")}
								</Text>
								<Text fontSize="2xs" fontFamily="mono" color="orange.300" wordBreak="break-all">{parsed.trailing}</Text>
							</Flex>
						)}
					</VStack>
				)}
			</Box>
		</VStack>
	)
}

// ── Certified ClearSign description ───────────────────────────────────

/**
 * What the ClearSign service recognised, and — just as important — what that
 * recognition is NOT.
 *
 * The delegate's signature covers three things: the program's address, the name
 * of this instruction, and the layout the values below were read at. It says
 * nothing about the site that asked, about who receives the money, or about
 * whether the program plays fair. The wording here has to survive being read by
 * someone who wants it to mean "KeepKey says this is safe" — it must not.
 */
// ponytail: English-only, like the risk-bar sentences next to it — i18n once
// this wording has been read by real users.
/** The device's own Limits wording for each v3 role (SRS-7.16 R-7.3). */
const ROLE_TEXT: Record<number, string> = {
	1: "You spend at most",
	2: "You receive at least",
	3: "You spend",
	4: "You receive",
	5: "Each use at most",
}

function CertifiedVouch({ certified, appName }: {
	certified: NonNullable<SigningRequestInfo['solanaCertified']>
	appName: string
}) {
  const uiText = useUiTranslation()

	return (
		<VStack
			gap="1.5" w="100%" align="stretch" px="3" py="2" borderRadius="lg"
			bg="rgba(var(--gold-rgb),0.08)" border="1px solid rgba(var(--gold-rgb),0.35)"
			data-testid="certified-vouch"
		>
			<Flex gap="2" align="center" justify="space-between" flexWrap="wrap">
				<Text fontSize="2xs" fontWeight="700" color="kk.gold">{uiText("KeepKey ClearSign recognises this program")}</Text>
				<Text fontSize="2xs" color="kk.textMuted">{uiText("Asked for by")}{" "}{appName}
				</Text>
			</Flex>
			<Text fontSize="xs" fontWeight="600" color="var(--text-0)">
				{certified.programName} — {certified.summary ?? certified.instructionName}
			</Text>
			{certified.args.some((a) => a.role) && (
				<VStack gap="0.5" align="stretch" data-testid="certified-limits">
					{certified.args.filter((a) => a.role).map((a, i) => (
						<Row key={i} label={ROLE_TEXT[a.role!] ?? a.label} value={formatCertifiedArg(a, true)} />
					))}
				</VStack>
			)}
			<Row label={uiText("Program")} value={certified.programId} />
			{certified.args.map((a, i) => (
				<Row key={i} label={a.label} value={formatCertifiedArg(a, true)} />
			))}
			<Text fontSize="2xs" color="kk.textSecondary">{uiText("That signature covers the program's address, the name of this instruction and the layout of the values above — nothing else. Your KeepKey checks the signature itself and shows you the same values on its own screen.")}</Text>
			<Text fontSize="2xs" color="kk.textMuted">{uiText("It is not a check of this site, of where the money goes, or of whether the program treats you fairly. The program's own code decides all of that.")}</Text>
		</VStack>
	)
}

// ── Solana decoded section ────────────────────────────────────────────


function SolanaDecodedSection({ decoded, t, certified }: {
	decoded: SolanaTxDecodedInfo
	t: TFunction<'device'>
	/** Present when the device clear-signs this call from a KeepKey-certified schema. */
	certified?: SigningRequestInfo['solanaCertified']
}) {
  const uiText = useUiTranslation()

	return (
		<VStack gap="2" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3" align="stretch">
			<Flex gap="2" align="center" w="100%">
				<Text fontSize="2xs" fontWeight="700" color="kk.gold">
					{t("signing.solanaTx", "Solana Transaction")}
				</Text>
				<Text fontSize="2xs" px="2" py="0.5" borderRadius="full" bg="rgba(var(--gold-rgb),0.15)" color="kk.gold" fontWeight="500">
					{decoded.version}
				</Text>
				<Text fontSize="2xs" color="kk.textMuted">
					{decoded.instructions.length} {decoded.instructions.length === 1 ? uiText("instruction") : uiText("instructions")}
				</Text>
			</Flex>

			{decoded.hasUnknownProgram && (certified ? (
				<Text fontSize="2xs" color="var(--teal)" bg="rgba(72,187,120,0.1)" px="2" py="1" borderRadius="md">
					✓ {t("signing.solanaCertifiedProgram", "Decoded by your KeepKey from a KeepKey-certified schema:")} {certified.programName} — {certified.instructionName}
				</Text>
			) : (
				<Text fontSize="2xs" color="orange.300" bg="rgba(255,140,0,0.1)" px="2" py="1" borderRadius="md">
					⚠ {t("signing.solanaUnknownProgram", "Contains instructions from programs KeepKey Desktop can't clear-sign.")}
				</Text>
			))}
			{decoded.altResolutionIncomplete && (
				<Text fontSize="2xs" color="orange.300" bg="rgba(255,140,0,0.1)" px="2" py="1" borderRadius="md">
					⚠ {t("signing.solanaAltIncomplete", "Some address lookup tables couldn't be resolved — account names may be missing.")}
				</Text>
			)}

			{decoded.instructions.map((ix, i) => (
				<Box key={i} borderTop="1px solid" borderColor="rgba(var(--tint),0.08)" pt="2" _first={{ borderTop: 'none', pt: 0 }}>
					<Flex gap="2" align="center" w="100%" mb="1">
						<Text fontSize="2xs" fontWeight="600" color={ix.status === 'known' ? 'kk.gold' : 'kk.textSecondary'}>
							#{i + 1} {ix.programName}
						</Text>
						{ix.instructionName && (
							<Text fontSize="2xs" px="1.5" py="0.5" borderRadius="full" bg="rgba(var(--tint),0.08)" color="var(--text-0)">
								{ix.instructionName}
							</Text>
						)}
						{ix.programCategory && (
							<Text fontSize="2xs" color="kk.textMuted">
								{ix.programCategory}
							</Text>
						)}
					</Flex>
					{ix.args.length > 0 && ix.args.map((arg, ai) => (
						<Row key={ai} label={arg.name} value={arg.value} />
					))}
					{ix.accounts.length > 0 && (
						<Box pt="1">
							{ix.accounts.map((acct, ai) => (
								<Row
									key={ai}
									label={acct.label ?? `account[${ai}]`}
									value={acct.pubkey}
								/>
							))}
						</Box>
					)}
					{ix.note && (
						<Text fontSize="2xs" color="kk.textMuted" mt="1">⚠ {ix.note}</Text>
					)}
				</Box>
			))}

			{decoded.altPubkeys.length > 0 && (
				<Box borderTop="1px solid" borderColor="rgba(var(--tint),0.08)" pt="2">
					<Text fontSize="2xs" fontWeight="600" color="kk.textSecondary" mb="1">
						{t("signing.solanaAlts", "Address Lookup Tables")}
					</Text>
					{decoded.altPubkeys.map((pk) => (
						<Row key={pk} label="ALT" value={pk} />
					))}
				</Box>
			)}
		</VStack>
	)
}

function solanaClassificationLabel(classification: SolanaMessageDecodedInfo['classification'], t: TFunction<'device'>): string {
	switch (classification) {
		case 'text-message': return t("signing.solanaMessageText", "Text message")
		case 'binary-message': return t("signing.solanaMessageBinary", "Binary message")
		case 'solana-transaction': return t("signing.solanaMessageSerializedTx", "Serialized transaction")
		case 'solana-transaction-message': return t("signing.solanaMessageRawTxMessage", "Raw transaction message")
	}
}

function SolanaMessageSection({ decoded, t }: {
	decoded: SolanaMessageDecodedInfo; t: TFunction<'device'>
}) {
  const uiText = useUiTranslation()

	const [showRaw, setShowRaw] = useState(!decoded.messageText)
	return (
		<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3" align="stretch">
			<Flex gap="2" align="center">
				<Text fontSize="2xs" fontWeight="700" color="kk.gold">
					{t("signing.solanaMessageToSign", "Message to Sign")}
				</Text>
				<Text fontSize="2xs" px="2" py="0.5" borderRadius="full" bg="rgba(var(--gold-rgb),0.15)" color="kk.gold" fontWeight="500">
					{decoded.encoding.toUpperCase()}
				</Text>
			</Flex>
			<Row label={uiText("Signer")} value={decoded.signer} />
			<Row label={t("signing.solanaMessageKind", "Looks Like")} value={solanaClassificationLabel(decoded.classification, t)} mono={false} />
			<Row label={uiText("Bytes")} value={String(decoded.byteLength)} mono={false} />
			{decoded.sanityCheck && (
				<Text fontSize="2xs" color="orange.300" bg="rgba(255,140,0,0.1)" px="2" py="1" borderRadius="md">
					{decoded.sanityCheck}
				</Text>
			)}
			{decoded.messageText !== undefined ? (
				<Box
					bg="rgba(0,0,0,calc(0.35 * var(--shade)))" borderRadius="lg"
					p="2" maxH="240px" overflowY="auto"
				>
					<Text fontSize="xs" color="kk.textPrimary" whiteSpace="pre-wrap" wordBreak="break-word">
						{decoded.messageText}
					</Text>
				</Box>
			) : (
				<Text fontSize="2xs" color="orange.300" bg="rgba(255,140,0,0.1)" px="2" py="1" borderRadius="md">
					{t(
						"signing.solanaMessageNotUtf8",
						"Message is not readable UTF-8. Verify the raw bytes before approving.",
					)}
				</Text>
			)}
			<Flex
				as="button" justify="space-between" align="center"
				onClick={() => setShowRaw((s) => !s)} cursor="pointer"
				fontSize="2xs" color="kk.textMuted" py="1"
				_hover={{ color: "kk.textSecondary" }}
			>
				<Text fontSize="2xs">{t("signing.solanaMessageRaw", "Raw bytes")}</Text>
				<Text fontSize="2xs">{showRaw ? "▲" : "▼"}</Text>
			</Flex>
			{showRaw && (
				<Box bg="rgba(0,0,0,calc(0.35 * var(--shade)))" borderRadius="lg" p="2" maxH="200px" overflowY="auto">
					<Text fontSize="2xs" fontFamily="mono" color="kk.textSecondary" whiteSpace="pre-wrap" wordBreak="break-all">
						{decoded.messageHex || uiText("(empty)")}
					</Text>
				</Box>
			)}
		</VStack>
	)
}

// ── EIP-191 personal_sign section ─────────────────────────────────────
//
// /eth/sign receives a hex-encoded message. The wire format is opaque —
// showing raw hex alone means the user can't meaningfully consent to what
// they're signing. This section renders the UTF-8 decoding prominently
// (it's almost always a SIWE login challenge or similar text) and keeps
// the raw hex as a collapsed fallback for hash verification.
function EthMessageSection({ decoded, t }: {
	decoded: EthMessageDecodedInfo; t: TFunction<'device'>
}) {
  const uiText = useUiTranslation()

	const [showHex, setShowHex] = useState(!decoded.isUtf8Text)
	return (
		<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3" align="stretch">
			<Flex gap="2" align="center">
				<Text fontSize="2xs" fontWeight="700" color="kk.gold">
					{t("signing.ethPersonalSign", "Message to Sign")}
				</Text>
				<Text fontSize="2xs" px="2" py="0.5" borderRadius="full" bg="rgba(var(--gold-rgb),0.15)" color="kk.gold" fontWeight="500">
					{decoded.standard ?? "EIP-191"}
				</Text>
			</Flex>
			<Row label={uiText("Signer")} value={decoded.address} />
			{decoded.isUtf8Text && decoded.messageText !== undefined ? (
				<Box
					bg="rgba(0,0,0,calc(0.35 * var(--shade)))" borderRadius="lg"
					p="2" maxH="240px" overflowY="auto"
				>
					<Text fontSize="xs" color="kk.textPrimary" whiteSpace="pre-wrap" wordBreak="break-word">
						{decoded.messageText}
					</Text>
				</Box>
			) : (
				<Text fontSize="2xs" color="orange.300" bg="rgba(255,140,0,0.1)" px="2" py="1" borderRadius="md">
					{t(
						"signing.ethMessageNotUtf8",
						"Message is not valid UTF-8 — shown below as raw hex. Verify byte-for-byte before approving.",
					)}
				</Text>
			)}
			<Flex
				as="button" justify="space-between" align="center"
				onClick={() => setShowHex((s) => !s)} cursor="pointer"
				fontSize="2xs" color="kk.textMuted" py="1"
				_hover={{ color: "kk.textSecondary" }}
			>
				<Text fontSize="2xs">{t("signing.ethMessageHex", "Raw hex")}</Text>
				<Text fontSize="2xs">{showHex ? "▲" : "▼"}</Text>
			</Flex>
			{showHex && (
				<Box bg="rgba(0,0,0,calc(0.35 * var(--shade)))" borderRadius="lg" p="2" maxH="200px" overflowY="auto">
					<Text fontSize="2xs" fontFamily="mono" color="kk.textSecondary" whiteSpace="pre-wrap" wordBreak="break-all">
						{decoded.messageRaw || uiText("(empty)")}
					</Text>
				</Box>
			)}
		</VStack>
	)
}

// ── Typed data section ────────────────────────────────────────────────

function TypedDataSection({ decoded, t }: { decoded: EIP712DecodedInfo; t: TFunction<'device'> }) {
  const uiText = useUiTranslation()

	const chainId = Number(decoded.domain.chainId || 0)
	const identified = (value: string) => {
		const identity = /^0x[0-9a-fA-F]{40}$/.test(value) ? evmContractIdentity(chainId, value) : undefined
		return identity ? `${identity} · ${value}` : value
	}
	return (
		<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
			<Text fontSize="2xs" fontWeight="600" color={decoded.isKnownType ? "kk.gold" : "kk.textSecondary"}>
				{decoded.operationName}
			</Text>
			{decoded.domain.name && <Row label={uiText("Domain")} value={decoded.domain.name} />}
			{decoded.domain.verifyingContract && <Row label={uiText("Contract")} value={identified(decoded.domain.verifyingContract)} />}
			{decoded.domain.chainId !== undefined && <Row label={uiText("Chain ID")} value={String(decoded.domain.chainId)} />}
			{typedDataRows(decoded).map((row, i) => (
				<Row key={i} label={row.label} value={identified(row.value)} />
			))}
			{decoded.hashes ? <>
				<Text fontSize="2xs" color="kk.textSecondary" mt="2">
					{t('signing.compareDigests', 'If your KeepKey displays hash digests, compare the full values below before approving.')}
				</Text>
				<Row label={uiText("TYPED DATA DOMAIN")} value={decoded.hashes.domainHash} />
				<Row label={uiText("TYPED DATA MESSAGE")} value={decoded.hashes.messageHash} />
			</> : <Text fontSize="2xs" color="kk.textSecondary">
				{t('signing.digestsUnavailable', 'Digest comparison is unavailable for this request.')}
			</Text>}
		</VStack>
	)
}

/** Keep the reviewed request beside the OLED throughout transport and confirmation. */
function SigningReference({ request }: { request: SigningRequestInfo }) {
  const uiText = useUiTranslation()

	const { t } = useTranslation('device')
	return <VStack w="100%" gap="3" maxH="42vh" overflowY="auto" textAlign="left" flexShrink={1} minH="0">
		<Row label={uiText("Account")} value={request.from} />
		<Row label={request.swapOutput ? uiText("Router") : uiText("Recipient")} value={request.to} />
		<SelfTransferNote from={request.from} to={request.to} />
		<Row label={uiText("Value")} value={request.chain === 'eth' ? evmNativeValue(request.value, request.chainId) ?? request.value : request.value} />
		{request.method === '/eth/sign-transaction' && <Row label={uiText("Max network fee")} value={evmMaxFee(request.rawRequestBody, request.chainId) ?? undefined} />}
		{request.erc7730 && request.erc7730Description && <Erc7730Section d={request.erc7730Description} />}
		{request.typedDataDecoded && <TypedDataSection decoded={request.typedDataDecoded} t={t} />}
		{request.calldataDecoded && <CalldataSection decoded={request.calldataDecoded} request={request} t={t} />}
		{request.ethMessageDecoded && <EthMessageSection decoded={request.ethMessageDecoded} t={t} />}
		{request.solanaMessageDecoded && <SolanaMessageSection decoded={request.solanaMessageDecoded} t={t} />}
		{request.solanaDecoded && <SolanaDecodedSection decoded={request.solanaDecoded} t={t} certified={request.solanaCertified} />}
	</VStack>
}

// ═══════════════════════════════════════════════════════════════════════
// Main Component
// ═══════════════════════════════════════════════════════════════════════

/** dApp requests that send to the signing address itself: nothing moves except the fee. */
function SelfTransferNote({ from, to }: { from?: string; to?: string }) {
	const { t } = useTranslation('device')
	if (!from || !to || from.toLowerCase() !== to.toLowerCase()) return null
	return (
		<Text fontSize="11px" color="kk.gold" alignSelf="flex-start" role="note">
			{t('signing.selfTransfer', { defaultValue: 'From and To are the same address: this sends to yourself, and only the network fee is spent.' })}
		</Text>
	)
}

export function SigningApproval({ request, phase, devicePrompts = 0, startExpanded = false, onApprove, onReject, onCancel }: SigningApprovalProps) {
  const uiText = useUiTranslation()
  const [reviewPreferences] = useSigningReviewPreferences()
  // The KeepKey sits large in the left column in both phases, for every
  // request: its firmware-exact screens when Desktop can compute them (Hive
  // today), a sketch otherwise. The emulator keeps its live capture instead.
  const deviceOnLeft = !request.deviceReview?.emulator
  const deviceMirror = useDeviceMirror(request)
  // The console fits the window: each column scrolls, the decision row stays put.
  const short = usePreflightShort()
  const mirrorScale = short ? 0.8 : 1
  const leftScroll = usePreflightScroll<HTMLDivElement>()
  const rightScroll = usePreflightScroll<HTMLDivElement>()
  // Body copy only: the console's own small print (.kk-pf-note) keeps its size.
  const readableDetails = { "& p:not(.kk-pf-note), & span, & pre": { fontSize: reviewPreferences.largeText ? "16px" : short ? "13px" : "14px", lineHeight: short ? "1.5" : "1.65" } }

	const { t } = useTranslation("device")
	const [elapsed, setElapsed] = useState(0)
	const [advancedModeEnabled, setAdvancedModeEnabled] = useState(request.advancedModeEnabled ?? false)
	const [enablingPolicy, setEnablingPolicy] = useState(false)
	const [advancedModeError, setAdvancedModeError] = useState<string | null>(null)
	// Bind consent to the signing id instead of carrying a boolean between
	// renders. A new request can never inherit the previous request's grant,
	// even for the render before effects run.
	const [blindSigningConsentRequestId, setBlindSigningConsentRequestId] = useState<string | null>(null)
	const blindSigningConsentGranted = blindSigningConsentRequestId === request.id

	// Only show blind-signing warnings on firmware 7.14.0+
	const fwSupportsBlindSignGate = request.firmwareVersion
		? versionCompare(request.firmwareVersion, '7.14.0') >= 0
		: false

	const decoded = request.calldataDecoded
	const swapDecision = decoded?.fields.some(field => field.name === 'Action' && field.value.startsWith('Swap '))
		&& decoded.fields.some(field => field.name === 'Protocol' && /^((THORChain|Mayachain|Relay) Router|0x Settler|CoW EthFlow)$/.test(field.value))
	const hasCalldata = fwSupportsBlindSignGate
		&& (request.needsBlindSigning !== undefined || (decoded && decoded.source !== undefined))
	const hasSignedBlob = !!decoded?.signedInsightBlob
	const relayBridgeDeposit = request.method === '/eth/sign-transaction'
		&& isRelayBridgeDeposit(request.to, request.data, request.chainId)
	// A pinned Across SpokePool on this chain: name the contract instead of
	// "Unverified Contract". The device still blind-signs it, so the
	// AdvancedMode gate below is untouched.
	const acrossDeposit = request.method === '/eth/sign-transaction'
		? decodeAcrossDepositV3(request.to, request.data, request.chainId) : null
	// A protocol this computer knows and decodes in full. The device may still
	// need AdvancedMode for it on this firmware, but it is not "unknown".
	const knownProtocol = acrossDeposit ? 'Across'
		: relayBridgeDeposit ? 'Relay'
		: swapDecision ? decoded!.fields.find(field => field.name === 'Protocol')!.value.replace(/ Router$/, '')
		: decoded?.fields.some(field => field.name === 'Protocol' && field.value === 'Uniswap Universal Router') ? 'Uniswap'
		: null
	const utxo = request.method === '/utxo/sign-transaction' ? utxoPreview(request.rawRequestBody) : undefined
	const cosmosDeposit = request.method === '/thorchain/sign-amino-deposit'
		? cosmosDepositPreview(request.rawRequestBody, 'THORChain')
		: request.method === '/mayachain/sign-amino-deposit'
			? cosmosDepositPreview(request.rawRequestBody, 'Maya') : undefined
	const cosmosTx = cosmosDeposit ? undefined : cosmosTxPreview(request.method, request.rawRequestBody)

	let trustLevel: 'verified' | 'known' | 'unknown' = hasCalldata ? 'unknown' : 'verified'
	if (hasCalldata) {
		// needsBlindSigning is authoritative: it mirrors what the FIRMWARE
		// clear-signs. A contract our decoder recognizes (source 'local') but the
		// firmware blind-signs (e.g. Uniswap) must still read 'unknown' — the badge
		// can't claim "known" for a tx the device shows as raw hex.
		// A signed blob never outranks it: a runtime-signer blob only annotates
		// a call the device still blind-signs. Otherwise a blob is unverified on
		// this computer, so it earns "known" at most, never a green "verified".
		if (request.needsBlindSigning) trustLevel = 'unknown'
		// An ERC-7730 definition is signed bytes this computer cannot verify
		// either; the device verifies it and shows the call from it.
		else if (hasSignedBlob || request.erc7730) trustLevel = 'known'
		else if (decoded?.source === 'pioneer' || decoded?.source === 'local') trustLevel = 'known'
	}
	if (request.typedDataDecoded) {
		// needsBlindSigning is the backend's prediction of what the device
		// reviews natively (x402; canonical Permit2 PermitSingle on 7.16+).
		// Everything else is signed as a bare hash under AdvancedMode — blind.
		// Firmware 7.15+ drives the EIP-712 traversal; older firmware has no
		// structured typed-data path. A failed protocol identity is not verified.
		const structuredEip712 = !!request.firmwareVersion && versionCompare(request.firmwareVersion, '7.15.0') >= 0
		trustLevel = request.needsBlindSigning || !structuredEip712 ? 'unknown'
			: request.typedDataDecoded.isKnownType && request.typedDataDecoded.protocolIdentityVerified !== false ? 'verified' : 'known'
	}
	if (acrossDeposit && trustLevel === 'unknown') trustLevel = 'known'

	// Solana is never a "simple transfer". Transactions need a clear-sign
	// preview; raw message signing is AdvancedMode-gated because it lacks the
	// safe off-chain Solana domain separator supported by the firmware.
	const isSolanaSignTx =
		request.method === '/solana/sign-transaction' ||
		request.method === '/solana/sign-transfer-two-step' ||
		request.method === '/solana/sign-transaction-blind' ||
		request.method === '/solana/sign-and-send' ||
		request.method === '/solana/sign-and-send-blind'
	const isSolanaSignMessage = request.method === '/solana/sign-message'
	const isSolanaRequest =
		isSolanaSignTx ||
		isSolanaSignMessage ||
		request.chain === 'solana'
	const isSimpleTransfer =
		!hasCalldata && !request.typedDataDecoded && !request.ethMessageDecoded && !request.solanaMessageDecoded && !isSolanaRequest
	const blindSigningConsentRequired = !!request.requiresBlindSigningConsent && !request.unverifiedOnDevice
	const solanaPlainText = isSolanaSignMessage && request.solanaMessageDecoded?.plainText === true
	// A request this firmware refuses outright: AdvancedMode would not help,
	// so it is never offered, and Approve stays off (the risk bar says why).
	const firmwareCannotSign = !!request.firmwareCannotSign
	const solanaRefused = firmwareCannotSign && !!request.firmwareVersion &&
		versionCompare(request.firmwareVersion, '7.17.0') >= 0
	const advancedModeRequired = !firmwareCannotSign && !request.unverifiedOnDevice && (
		(isSolanaSignMessage && !solanaPlainText)
		|| !!request.requiresAdvancedMode
		|| (fwSupportsBlindSignGate && !!request.needsBlindSigning && !blindSigningConsentRequired))
	const advancedModeBlocked = advancedModeRequired && !advancedModeEnabled
	const blindSigningConsentBlocked = blindSigningConsentRequired && !blindSigningConsentGranted
	const order = request.solanaDecoded?.jupiterZ
	const orderDeadline = order?.expiresAt
	const expired = orderDeadline !== undefined && Date.now() >= orderDeadline
	const approveDisabled = expired || enablingPolicy || firmwareCannotSign || advancedModeBlocked || blindSigningConsentBlocked

	const [showAdvancedConfirm, setShowAdvancedConfirm] = useState(false)

	// One click from the card's main button: the device's own ENABLE POLICY
	// screen is the confirmation. No timeout: the device also asks for a full
	// PIN re-entry, and a timeout could fire while the device still turns it on.
	const handleEnableAdvancedMode = useCallback(async () => {
		if (enablingPolicy) return
		setEnablingPolicy(true)
		setAdvancedModeError(null)
		try {
			await rpcRequest("applyPolicy", { policyName: "AdvancedMode", enabled: true }, 0)
			setAdvancedModeEnabled(true)
		} catch (e: any) {
			console.error("Failed to enable AdvancedMode:", e)
			const msg = e?.message || ''
			setAdvancedModeError(/cancel|denied|rejected/i.test(msg)
				? t("signing.advancedModeDeclined", "Declined on your KeepKey. Advanced Mode is still off.")
				: (msg || t("signing.advancedModeEnableFailed", "Failed to enable Advanced Mode.")))
		}
		setEnablingPolicy(false)
		setShowAdvancedConfirm(false)
	}, [enablingPolicy, t])

	const cardRef = useRef<HTMLDivElement>(null)
	// The three-row card is the default; Expand opens the full review below.
	const summary = approvalSummary(request)
	const [expandedRequestId, setExpandedRequestId] = useState<string | null>(startExpanded ? request.id : null)
	const expanded = !summary || expandedRequestId === request.id
	// Enter never approves a dangerous or unknown request.
	const enterApproves = !!summary && !summary.enterBlocked
	const submitApproval = useCallback(() => {
		if (approveDisabled || (orderDeadline !== undefined && Date.now() >= orderDeadline)) return
		onApprove({
			allowBlindSigning: blindSigningConsentRequired && blindSigningConsentGranted,
		})
	}, [
		approveDisabled,
		orderDeadline,
		blindSigningConsentGranted,
		blindSigningConsentRequired,
		onApprove,
	])

	// Emulator test tape (request.testReview): once the card has settled,
	// report the text it renders, then answer it the way its own buttons allow.
	const answeredForTape = useRef<string | null>(null)
	useEffect(() => {
		if (!request.testReview || phase !== 'approve' || answeredForTape.current === request.id) return
		const timer = setTimeout(async () => {
			answeredForTape.current = request.id // once per request, even if approval fails
			await rpcRequest("reportSigningCard", { id: request.id, text: cardRef.current?.innerText ?? "" }).catch(() => {})
			if (approveDisabled) onReject()
			else submitApproval()
		}, 1500)
		return () => clearTimeout(timer)
	}, [request.testReview, request.id, phase, approveDisabled, submitApproval, onReject])

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.key === "Enter" && phase === 'approve') {
				e.preventDefault()
				if (enterApproves) submitApproval()
			}
			if (e.key === "Escape" && phase === 'approve') { e.preventDefault(); onReject() }
		}
		document.addEventListener("keydown", handler)
		return () => document.removeEventListener("keydown", handler)
	}, [onReject, phase, submitApproval, enterApproves])

	useEffect(() => {
		if (phase !== 'approve' && !orderDeadline) return
		const iv = setInterval(() => setElapsed((s) => s + 1), orderDeadline ? 250 : 1000)
		return () => clearInterval(iv)
	}, [phase, orderDeadline])

	const safeAppName = (request.appName || 'Unknown').replace(/[^\w\s\-.:()]/g, '').slice(0, 50)
	const labelKey = Object.prototype.hasOwnProperty.call(METHOD_LABEL_KEYS, request.method)
		? METHOD_LABEL_KEYS[request.method as keyof typeof METHOD_LABEL_KEYS]
		: undefined
	const evmChainName = request.method === '/eth/sign-transaction'
		? evmChainLabel(request.chainId)?.name
		: undefined
	const methodLabel = request.method === '/utxo/sign-transaction' && utxo
		? uiText("{{chain}} Sign Transaction", { chain: utxo.coin })
		: evmChainName ? uiText("{{chain}} Sign Transaction", { chain: evmChainName })
		: labelKey ? t(labelKey) : cosmosTx?.title ?? request.method
	const remaining = Math.max(0, orderDeadline ? Math.ceil((orderDeadline - Date.now()) / 1000) : 120 - elapsed)
	// A countdown is pressure, so it only appears when it matters. An order's own
	// deadline is part of the deal and always shows.
	const showTime = !!orderDeadline || remaining <= 30
	const timeStr = `${Math.floor(remaining / 60)}:${(remaining % 60).toString().padStart(2, "0")}`

	const guide = signingReviewGuide(request)
	const account = guide.fields.find(f => f.label === 'Account')?.value
	const networkName = guide.fields.find(f => f.label === 'Network')?.value
	// The network's own logo for the account node (never a lowercase id).
	const chainKey = (request.chain || '').toLowerCase()
	const chainDef = request.method.startsWith('/eth/') && request.chainId !== undefined
		? CHAINS.find(c => c.chainFamily === 'evm' && c.chainId !== undefined && Number(c.chainId) === Number(request.chainId))
		: CHAINS.find(c => c.id === chainKey || c.symbol.toLowerCase() === chainKey || c.coin.toLowerCase() === chainKey)
			?? (utxo ? CHAINS.find(c => c.symbol.toUpperCase() === utxo.coin.toUpperCase() || c.coin === utxo.coin) : undefined)
	const consoleBox = { width: 'min(1080px, 95vw)', maxHeight: '92vh', animation: 'signingCardIn 0.18s ease-out' }
	const solanaReviewNote = order
		? <Box borderLeft="2px solid" borderColor={expired || remaining <= 10 ? "var(--rose)" : "var(--gold)"} pl="3">
			<Text fontWeight="600" color={expired || remaining <= 10 ? "var(--rose)" : "var(--text-0)"} fontSize="13px">
				{expired ? uiText("Order expired. Decline and request a new quote.") :
					uiText("Expires {{deadline}} UTC", { deadline: new Date(order.expiresAt).toISOString().slice(0, 19).replace('T', ' ') })}
				{!expired && phase !== 'approve' && ' · ' + timeStr}
			</Text>
			{!expired && <Text fontSize="13px" color="var(--text-1)">
				{request.jupiterZBuildMatched
					? uiText("Check both amounts and costs, then tap and release. Check the maker and expiry before holding once. Decline if the details are missing.")
					: uiText("Check the amounts, costs, maker and expiry on KeepKey. Decline if you see only a hash or cannot verify every term.")}
			</Text>}
		</Box>
		: request.method === "/solana/sign-transfer-two-step"
		? <p className="kk-pf-lede">{uiText("Review the SOL transfer on KeepKey. Desktop refreshes the blockhash before your final hold. The recipient, amount and fee must stay the same.")}</p>
		: request.method === "/api/v2/swap/execute-solana-two-step" &&
		<p className="kk-pf-lede">{uiText("For eligible Solana deposits, KeepKey Desktop refreshes only the blockhash after you review the transaction on KeepKey. Confirm on the device to sign. Other deposits use standard review.")}</p>
	const whoLine = (
		<div className="kk-pf-vers kk-pf-who" aria-label={uiText("From {{from}} to {{to}}", { from: safeAppName, to: account || networkName || '' })}>
			<span className="kk-pf-app"><span className="kk-pf-appic">{safeAppName.slice(0, 2).toUpperCase()}</span>{safeAppName}</span>
			<Beam />
			<span className="kk-pf-acct" title={account}>
				<ChainNode chainId={chainDef?.id} glyph="network" />
				<span>{account || chainDef?.coin || networkName}</span>
			</span>
		</div>
	)
	const technical = <>
		<SigningReference request={request} />
		<RawPayload data={request.rawRequestBody} label={uiText("Full Request Payload")} />
	</>

	const oneColumn = { ...consoleBox, width: 'min(620px, 95vw)', gridTemplateColumns: 'minmax(0, 1fr)' }
	const detailsButton = <button type="button" className="kk-pf-link" data-approval-expand onClick={() => setExpandedRequestId(request.id)}>{uiText("All details")}</button>

	// ── Sending-payload / device-confirm phases ────────────────────────
	if (phase === 'sending-payload' || phase === 'device-confirm') {
		// Said once, where the instruction is.
		const unseen = !!summary?.notice && typeof summary.notice !== 'string' && summary.notice.text === DEVICE_CANNOT_SHOW
		// The device's first ButtonRequest means it is already showing screens,
		// even while the payload animation's minimum time is still running.
		const sending = phase === 'sending-payload' && devicePrompts === 0
		if (summary && !expanded) return (
			<Box
				data-signing-overlay position="fixed" inset="0" zIndex={Z.overlay + 1}
				bg="rgba(0,0,0,calc(0.85 * var(--veil)))" backdropFilter="blur(8px)"
				display="flex" alignItems="center" justifyContent="center"
			>
				<style>{SIGNING_ANIMATIONS}</style>
				<PreflightStyles />
				<div className="kk-pf kk-pf-sg kk-pf-fit" role="group" aria-label={String(methodLabel)} style={oneColumn}>
					<div className="kk-pf-left kk-pf-split">
						<div className="kk-pf-body kk-pf-scroll" tabIndex={0} ref={leftScroll}>
							<Box>
								<Text as="h2" fontSize="26px" lineHeight="1.22" fontWeight="600" letterSpacing="-0.01em" color="var(--text-0)">
									{sending ? t("signing.sendingPayload", "Sending payload to device") : uiText("Check your KeepKey")}
								</Text>
								<Text mt="2" fontSize="15px" lineHeight="1.5" color="var(--text-1)">
									{sending
										? t("signing.sendingPayloadDescription", "Keep your KeepKey connected. The confirmation prompt will appear when the device is ready.")
										: order
											? uiText("Compare the swap with your quote. Decline a blind or hash-only prompt.")
											: unseen ? uiText("It cannot show all of this. Hold its button only if you expect everything below.")
												: uiText("Hold its button only if its screen matches this request.")}
								</Text>
							</Box>
							{/* Only screens Desktop knows exactly. A sketch would compete with the real one; it is in All details. */}
							{request.deviceReview?.emulator
								? <PairedEmulatorDisplay key={`${request.id}:${request.deviceReview.deviceId}`} request={request} />
								: deviceMirror ? <DeviceMirrorPanel key={request.id} request={request} mirror={deviceMirror} devicePrompts={devicePrompts} following={!sending} scale={mirrorScale} />
									: !sending && devicePrompts > 0 && <Text fontSize="13px" color="var(--text-2)" role="status">{uiText("Confirmation {{n}} on your KeepKey.", { n: devicePrompts })}</Text>}
							{solanaReviewNote}
							<div className={reviewPreferences.largeText ? 'kk-ac-large' : undefined}><ApprovalCard summary={summary} compact deviceNoteElsewhere={unseen} /></div>
							{detailsButton}
						</div>
						<div className="kk-pf-foot"><div className="kk-pf-actions" style={{ gridTemplateColumns: 'auto 1fr' }}>
							<button type="button" className="kk-pf-reject" onClick={onCancel}>{t("signing.cancel", "Cancel")}</button>
						</div></div>
					</div>
				</div>
			</Box>
		)
		return (
			<Box
				data-signing-overlay position="fixed" inset="0" zIndex={Z.overlay + 1}
				bg="rgba(0,0,0,calc(0.85 * var(--veil)))" backdropFilter="blur(8px)"
				display="flex" alignItems="center" justifyContent="center"
			>
				<style>{SIGNING_ANIMATIONS}</style>
				<PreflightStyles />
				<div className="kk-pf kk-pf-sg kk-pf-fit" role="group" aria-label={String(methodLabel)} style={consoleBox}>
					<div className="kk-pf-left kk-pf-split">
						<div className="kk-pf-body kk-pf-scroll" tabIndex={0} ref={leftScroll}>
						<div className="kk-pf-top">
							<div className="kk-pf-kicker">{methodLabel}</div>
							{summary && <Button size="xs" variant="ghost" color="kk.gold" onClick={() => setExpandedRequestId(null)}>{uiText("Back")}</Button>}
						</div>
						{whoLine}
						<Box>
							<Text fontSize="20px" fontWeight="600" color="var(--text-0)">
								{sending ? t("signing.sendingPayload", "Sending payload to device") : t("signing.confirmOnDevice", "Confirm on your KeepKey")}
							</Text>
							<p className="kk-pf-lede" style={{ marginTop: 6 }}>
								{sending
									? t("signing.sendingPayloadDescription", "Keep your KeepKey connected. The confirmation prompt will appear when the device is ready.")
									: order
										? uiText("Compare the swap with your quote. Decline a blind or hash-only prompt.")
										: t("signing.confirmOnDeviceDescription", "Check your KeepKey screen and press the button to approve the transaction.")}
							</p>
						</Box>
						{solanaReviewNote}
						{summary && <Box>
							<Text fontSize="13px" fontWeight="600" color="var(--text-1)">{uiText("Check these on your KeepKey")}</Text>
							<ApprovalCard summary={summary} />
						</Box>}
						{deviceOnLeft
							? <SigningDevicePanel request={request} devicePrompts={devicePrompts} following={!sending} scale={mirrorScale} />
							: <Flex gap="2" align="center" aria-hidden="true">
								{[0, 1, 2].map((i) => <Box key={i} w="6px" h="6px" borderRadius="full" bg="var(--gold-fill)" opacity={0.4 + i * 0.25} />)}
							</Flex>}
						</div>
						<div className="kk-pf-foot">
						<div className="kk-pf-actions" style={{ gridTemplateColumns: '1fr' }}>
							<button type="button" className="kk-pf-reject" onClick={onCancel}>{t("signing.cancel", "Cancel")}</button>
						</div>
						</div>
					</div>
					<Box ref={rightScroll} className="kk-pf-right kk-pf-scroll" css={readableDetails}>
						<SigningReviewCompanion request={request} phase={phase} devicePrompts={devicePrompts} showDevice={!deviceOnLeft} technical={technical} />
					</Box>
				</div>
			</Box>
		)
	}

	// ── Approve phase ─────────────────────────────────────────────────
	// One status mark per row. "No funds move" comes only from the request
	// type (signing-review-guide), never from the requesting app; "Paired app"
	// (neutral) only when the backend vouched for the pairing token.
	const preflight: PreflightRow[] = []
	if (firmwareCannotSign) preflight.push({ key: 'fw', status: 'block', tag: uiText("blocks"), title: t("signing.firmwareCannotSign", "This KeepKey firmware cannot sign this") })
	if (advancedModeBlocked) preflight.push({ key: 'adv', status: 'block', tag: uiText("blocks"), title: t("signing.turnOnAdvancedMode", "Turn on Advanced Mode"), detail: t("signing.advancedModeScopeHint", "Advanced Mode stays on until your KeepKey locks or is unplugged, for every app that uses it.") })
	if (request.unverifiedOnDevice) preflight.push({ key: 'unverified', status: 'warn', title: uiText("Not verified: check your KeepKey screen") })
	if (blindSigningConsentBlocked) preflight.push({ key: 'consent', status: 'block', tag: uiText("blocks"), title: t("signing.allowBlindSigningOnceFirst", "Choose Allow once to approve") })
	guide.warnings.forEach((w, i) => preflight.push({ key: `w${i}`, status: 'warn', title: uiText(w.text, w.values), attrs: { 'data-review-warning': '' } }))
	if (guide.noFundsMove) preflight.push({ key: 'funds', status: 'ok', title: uiText("No funds move now"), detail: uiText("A message signature, not a transaction.") })
	// The app name is self-declared; the origin is what the browser reported when it paired. Neutral, not a check.
	if (request.appPaired) preflight.push({ key: 'paired', status: 'info', title: uiText("Paired app"), detail: request.appOrigin === undefined
		? uiText("Calls itself {{app}}, origin unknown.", { app: safeAppName })
		: request.appOrigin
			? uiText("Calls itself {{app}}, paired from {{origin}}.", { app: safeAppName, origin: request.appOrigin })
			: uiText("Calls itself {{app}}, paired from a local app (no web origin).", { app: safeAppName }) })

	// On the short card, one-time consent is the main button itself.
	const allowOnce = !expanded && blindSigningConsentBlocked && !firmwareCannotSign && !advancedModeBlocked
	// When something is wrong or unknown, Reject is the main button.
	const rejectFirst = !!summary && summary.tone !== 'calm'
	const decision = (
					<div className="kk-pf-foot">
					{advancedModeBlocked && <p className="kk-pf-why" role={enablingPolicy ? 'status' : undefined}>{enablingPolicy ? t("signing.advancedModeConfirmOnDevice", "Confirm on your KeepKey, then re-enter your PIN") : uiText("Your KeepKey can’t show all of this, so signing needs Advanced Mode. It stays on for every app until your KeepKey locks or is unplugged.")}</p>}
					<div className="kk-pf-actions" data-reject-first={rejectFirst ? '' : undefined}>
						<button type="button" className={rejectFirst ? 'kk-pf-reject' : 'kk-pf-cancel'} onClick={onReject}>{t("signing.reject")}</button>
						<button
							type="button"
							className={rejectFirst ? 'kk-pf-anyway' : 'kk-pf-go'}
							onClick={() => {
								if (orderDeadline !== undefined && Date.now() >= orderDeadline) return
								if (advancedModeBlocked) return handleEnableAdvancedMode()
								if (allowOnce) return onApprove({ allowBlindSigning: true })
								submitApproval()
							}}
							disabled={expired || enablingPolicy || (!advancedModeBlocked && !allowOnce && approveDisabled)}
						>
							{expired ? uiText("Order expired") : enablingPolicy
								? uiText("Waiting for KeepKey…")
								: firmwareCannotSign
								? t("signing.firmwareCannotSign", "This KeepKey firmware cannot sign this")
								: advancedModeBlocked
								? t("signing.turnOnAdvancedMode", "Turn on Advanced Mode")
								: allowOnce
									? uiText("Allow once and continue")
								: blindSigningConsentBlocked
									? t("signing.allowBlindSigningOnceFirst", "Choose Allow once to approve")
									: rejectFirst ? uiText("Continue anyway") : uiText("Continue on KeepKey")}
						</button>
					</div>
					<div className="kk-pf-hint">
						{enterApproves && !approveDisabled ? t("signing.keyboardHint") : uiText("Esc to reject")}
					</div>
					</div>
	)

	if (summary && !expanded) {
		return (
			<Box
				ref={cardRef}
				data-signing-overlay position="fixed" inset="0" zIndex={Z.overlay + 1}
				bg="rgba(0,0,0,calc(0.85 * var(--veil)))" backdropFilter="blur(8px)"
				display="flex" alignItems="center" justifyContent="center"
				css={{ animation: "signingOverlayIn 0.25s ease-out" }}
			>
				<style>{SIGNING_ANIMATIONS}</style>
				<PreflightStyles />
				<div className="kk-pf kk-pf-sg kk-pf-fit" role="group" aria-label={uiText("Signature request")} data-tone={summary.tone} style={oneColumn}>
					<div className="kk-pf-left kk-pf-split">
						<div className="kk-pf-body kk-pf-scroll" tabIndex={0} ref={leftScroll}>
							<Flex align="baseline" gap="1.5" flexWrap="wrap" fontSize="14px" color="var(--text-2)" title={String(methodLabel)}>
								<Text as="span" color="var(--text-1)">{safeAppName}</Text>
								{networkName && <Text as="span">· {networkName}</Text>}
								{request.hivePostingReview && <Text as="span">· {methodLabel}</Text>}
								{showTime && <Text as="span" ml="auto" fontFamily="var(--font-mono)" color={remaining <= 30 ? "var(--rose)" : "var(--text-2)"}>{timeStr}</Text>}
							</Flex>
							<div className={reviewPreferences.largeText ? 'kk-ac-large' : undefined}><ApprovalCard summary={summary} deviceNoteElsewhere={advancedModeBlocked} /></div>
							{solanaReviewNote}
							{advancedModeError && <Text fontSize="13px" color="var(--rose)" role="alert">{advancedModeError}</Text>}
							{detailsButton}
						</div>
						{decision}
					</div>
				</div>
			</Box>
		)
	}

	return (
		<Box
			ref={cardRef}
			data-signing-overlay position="fixed" inset="0" zIndex={Z.overlay + 1}
			bg="rgba(0,0,0,calc(0.85 * var(--veil)))" backdropFilter="blur(8px)"
			display="flex" alignItems="center" justifyContent="center"
			css={{ animation: "signingOverlayIn 0.25s ease-out" }}
		>
			<style>{SIGNING_ANIMATIONS}</style>
			<PreflightStyles />
			<div className="kk-pf kk-pf-sg kk-pf-fit" role="group" aria-label={uiText("Signature request")} style={consoleBox}>
				{/* ── Left: who, what, preflight, decision ── */}
				<div className="kk-pf-left kk-pf-split">
					<div className="kk-pf-body kk-pf-scroll" tabIndex={0} ref={leftScroll}>
					<div className="kk-pf-top">
						<div className="kk-pf-kicker">{uiText("Signature request")}</div>
						{summary && <Button size="xs" variant="ghost" color="kk.gold" data-approval-collapse onClick={() => setExpandedRequestId(null)}>{uiText("Back")}</Button>}
					</div>
					<Flex align="center" gap="2" flexWrap="wrap" fontSize="11px" color="var(--text-2)" mt="-2">
						<Text as="span" fontFamily="var(--font-mono)" color="var(--text-1)">{methodLabel}</Text>
						{/*
						  The TrustBadge communicates contract-level trust (verified
						  source, known selector, etc.). EIP-191 personal_sign has
						  no contract to vouch for, so showing a "Verified Contract"
						  / "Signed & Verified" badge there is misleading — the user
						  might think the *message* has been audited when nothing of
						  the sort has happened. Hide the badge for plain EIP-191
						  requests. Solana has program/message semantics, not an
						  EVM verified-contract trust signal, so hide it there too.
						*/}
						{/* An unknown contract is said once, by the risk bar's verdict. */}
						{!request.hivePostingReview && !isSimpleTransfer && !request.ethMessageDecoded && !isSolanaRequest && !(trustLevel === 'unknown' && assessSigningRisk(request)) && (
							<TrustBadge level={trustLevel} hasSigned={hasSignedBlob} schemaOnly={relayBridgeDeposit}
								label={acrossDeposit ? t("signing.acrossKnownContract", "Across SpokePool · known contract") : undefined} t={t} />
						)}
						{showTime && <Text as="span" fontFamily="var(--font-mono)" color={remaining <= 30 ? "var(--rose)" : "var(--text-2)"} fontWeight={remaining <= 30 ? "600" : "400"}>{timeStr}</Text>}
						<DocsLink href={DOCS_LINKS.verifyOnDevice} />
						<DocsLink href={watch('course-06-verify')} label={uiText("Watch video")} />
					</Flex>
					{whoLine}
					<p className="kk-pf-lede">{uiText(guide.purpose)}</p>
					{solanaReviewNote}
					{request.swapOutput && <section aria-label={uiText("You receive")}>
						<b>{uiText("You receive")}</b>
						{request.swapOutput.expectedOutput && <Row label={uiText("Expected receive")} value={request.swapOutput.expectedOutput + " " + request.swapOutput.asset} />}
						<Row label={uiText("Asset")} value={request.swapOutput.asset} />
						<Row label={uiText("Network")} value={request.swapOutput.network} />
						<Row label={uiText("Recipient")} value={request.swapOutput.recipient} />
					</section>}
					{request.hivePostingReview && summary && <ApprovalCard summary={summary} />}
					{/* The KeepKey, large, as in the confirm phase: its first screen when exact. */}
					{deviceOnLeft && <SigningDevicePanel request={request} scale={mirrorScale} />}
					<PreflightList rows={preflight} />

					{/* Report and risk first, so they are read before blind-sign consent. */}
					<VStack align="stretch" gap="3" css={readableDetails}>
						<ClearSignReportCard report={request.clearSignReport} verdictBelow={Boolean(assessSigningRisk(request))} />
						{/* No report (an addressNList caller): the provider the sign step pins is still named. */}
						{(() => {
							const line = namedProviderLine(request.runtimeProvider, request.clearSignReport)
							return line ? <Text fontSize="2xs" color="kk.textSecondary" data-clearsign-provider>{line}</Text> : null
						})()}
						<RiskBar request={request} t={t} />
						<RequestClearSignReview request={request} />
						{/* What the certified description is, and what it is not. Below
						    the risk bar on purpose: the verdict is read first, and this
						    explains the name the verdict used. */}
						{request.solanaCertified && (
							<CertifiedVouch certified={request.solanaCertified} appName={safeAppName} />
						)}

						{/* ── AdvancedMode gate ── */}
						{advancedModeRequired && (
							<BlindSigningBanner
								enabled={advancedModeEnabled}
								confirming={showAdvancedConfirm}
								onEnable={handleEnableAdvancedMode}
								onCancel={() => setShowAdvancedConfirm(false)}
								t={t}
								title={isSolanaSignMessage ? t("signing.solanaAdvancedModeRequired", "Advanced Mode Required")
									: knownProtocol ? t("signing.knownNotOnFirmwareTitle", "Known, not shown on this KeepKey yet") : undefined}
								description={isSolanaSignMessage
									? t("signing.solanaAdvancedModeDescription", "Advanced Mode is off, so your KeepKey will reject this raw Solana message. Enable Advanced Mode here before approving.")
									: knownProtocol
										// ponytail: English-only, like the risk reasons; t() here has no interpolation.
										? `KeepKey knows this contract (${knownProtocol}). ${request.firmwareVersion ? `Firmware ${request.firmwareVersion}` : 'This firmware'} cannot show it on the device yet, so signing it needs Advanced Mode. Later firmware may add it.`
										: undefined}
								enableLabel={isSolanaSignMessage ? t("signing.enableAdvancedMode", "Enable Advanced Mode") : undefined}
								error={advancedModeError}
								explainOnly
							/>
						)}

						{isSolanaSignMessage && !solanaPlainText && (
							<SolanaUnsafeMessageBanner classification={request.solanaMessageDecoded?.classification} t={t} />
						)}

						{/* ── Solana clear-sign failure / blind-sign warning ── */}
						{isSolanaSignTx && !request.solanaDecoded && !request.unverifiedOnDevice && !solanaRefused && (
							(request.method === '/solana/sign-transaction-blind' || request.method === '/solana/sign-and-send-blind')
								? <SolanaBlindSignBanner t={t} />
								: <SolanaDecodeFailureBanner error={request.solanaDecodeError} t={t} />
						)}

						{blindSigningConsentRequired && (
							<SolanaBlindSigningConsent
								granted={blindSigningConsentGranted}
								onGrant={() => setBlindSigningConsentRequestId(request.id)}
								t={t}
							/>
						)}
					</VStack>

					</div>

					{/* ── Decision (pinned at the bottom of the column, outside the scroll) ── */}
					{decision}
				</div>

				{/* ── Right: device sketch, steps, every decoded detail ── */}
				<Box ref={rightScroll} className="kk-pf-right kk-pf-scroll" css={readableDetails}>
					{/* What the call does, as the KeepKey will show it. */}
					{request.erc7730 && request.erc7730Description && <Erc7730Section d={request.erc7730Description} />}
					<SigningReviewCompanion request={request} phase="approve" showWarnings={false} showDevice={!deviceOnLeft} technical={technical} />
					<VStack align="stretch" gap="4">
					{request.typedDataDecoded && <Row label={uiText("Account")} value={request.from} />}
					{swapDecision && decoded && <SwapDecisionCard decoded={decoded} />}
					{cosmosDeposit && (
						<VStack w="100%" align="stretch" gap="1.5" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
							<Text fontSize="xs" fontWeight="700" color="var(--text-0)">{cosmosDeposit.chain}{" "}{uiText("deposit")}</Text>
							<Row label={uiText("Input")} value={`${cosmosDeposit.inputAmount} ${cosmosDeposit.inputAsset}`} />
							<Row label={uiText("Signer")} value={cosmosDeposit.signer} />
							<Row label={uiText("Memo output asset")} value={cosmosDeposit.outputAsset} />
							<Row label={uiText("Memo destination")} value={cosmosDeposit.destination} />
							<Row label={uiText("Memo minimum")} value={cosmosDeposit.minimum} />
							<Row label={uiText("Memo affiliate fee")} value={cosmosDeposit.affiliateFee} />
							<Row label={uiText("Exact memo")} value={cosmosDeposit.memo} />
							<Text fontSize="2xs" color="var(--rose)">{cosmosDeposit.warning}</Text>
						</VStack>
					)}
					{cosmosTx && (
						<VStack w="100%" align="stretch" gap="1.5" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
							{cosmosTx.messages.map((message, i) => (
								<VStack key={i} w="100%" align="stretch" gap="1.5">
									<Text fontSize="xs" fontWeight="700" color="var(--text-0)">{message.type}</Text>
									{message.rows.map((row, j) => <Row key={j} label={row.label} value={row.value} />)}
								</VStack>
							))}
							<Row label={uiText("Fee")} value={cosmosTx.fee} />
							<Row label={uiText("Memo")} value={cosmosTx.memo} />
						</VStack>
					)}
					{request.method === '/tron/sign-transaction' && request.tronDecoded && (
						<VStack w="100%" align="stretch" gap="1.5" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
							<Text fontSize="xs" fontWeight="700" color="var(--text-0)">{uiText("TRON signed transaction")}</Text>
							<Row label={uiText("Action")} value={`Send ${request.tronDecoded.amount} to ${request.tronDecoded.to}`} />
							<Row label={uiText("Owner")} value={request.tronDecoded.owner} />
							<Row label={uiText("Token contract")} value={request.tronDecoded.tokenContract} />
							<Row label={uiText("Max network fee")} value={request.tronDecoded.feeLimit} />
							<Row label={uiText("Memo output asset")} value={request.tronDecoded.outputAsset} />
							<Row label={uiText("Memo destination")} value={request.tronDecoded.outputDestination} />
							<Row label={uiText("Memo minimum")} value={request.tronDecoded.minimumOutput} />
							<Row label={uiText("Memo affiliate fee")} value={request.tronDecoded.affiliateFee} />
							<Row label={uiText("Exact signed memo")} value={request.tronDecoded.memo} />
							<Text fontSize="2xs" color="var(--rose)">{request.tronDecoded.warning}</Text>
						</VStack>
					)}
					{request.method === '/tron/sign-transaction' && !request.tronDecoded && !request.tronCallShown && (
						<Box w="100%" bg="rgba(239,68,68,0.15)" border="1px solid rgba(239,68,68,0.6)" borderRadius="lg" px="3" py="2">
							<Text fontSize="xs" fontWeight="700" color="var(--rose)">{uiText("TRON transaction cannot be verified from signed bytes")}</Text>
							{!request.unverifiedOnDevice && <Text fontSize="2xs" color="kk.textSecondary">{uiText("Amount and destination in the request are untrusted. The device requires Advanced Mode for unsupported TRON payloads.")}</Text>}
						</Box>
					)}
					{utxo && (
						<VStack w="100%" align="stretch" gap="1.5" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
							<Text fontSize="xs" fontWeight="700" color="var(--text-0)">{utxo.coin}{" "}{uiText("transaction")}</Text>
							{utxo.sends.map((send, index) => <Box key={index}><Row label={send.unverified ? uiText("Send {{n}} (unverified)", { n: index + 1 }) : uiText("Send {{n}}", { n: index + 1 })} value={send.amount} /><Row label={uiText("To")} value={send.address} /></Box>)}
							{utxo.change.map((amount, index) => <Row key={index} label={uiText("Change {{n}}", { n: index + 1 })} value={amount} />)}
							<Row label={uiText("Network fee")} value={utxo.fee} />
							{utxo.swap && <><Row label={uiText("Memo output asset")} value={utxo.swap.asset} /><Row label={uiText("Memo destination")} value={utxo.swap.destination} /><Row label={uiText("Memo minimum")} value={utxo.swap.minimum} /><Row label={uiText("Memo affiliate fee")} value={utxo.swap.affiliate} /></>}
							{utxo.memos.map(memo => <div key={memo.output} data-approval-memo={memo.output}>
								<Row label={uiText("OP_RETURN memo") + " · " + uiText("Output") + " " + memo.output} value={memo.text || uiText("OP_RETURN data is present but cannot be shown as readable text. Review the raw payload and device.")} />
							</div>)}
							{utxo.warnings.filter(w => w.text !== UNREADABLE_MEMO).map((w, i) => <Text key={i} fontSize="2xs" color="var(--rose)">{uiText(w.text, w.values)}</Text>)}
						</VStack>
					)}
					{relayBridgeDeposit && (
						<Box w="100%" bg="rgba(239,68,68,0.15)" border="1px solid rgba(239,68,68,0.6)" borderRadius="lg" px="3" py="2">
							<Text fontSize="xs" fontWeight="700" color="var(--rose)">{uiText("Relay output cannot be verified from this signature")}</Text>
							<Text fontSize="2xs" color="kk.textSecondary">{uiText("The verified schema covers bridgeDeposit, the ETH amount, depositor, and opaque order ID. This signed call does not contain the output chain, asset, recipient, or minimum. Do not treat schema verification as approval of the swap outcome.")}</Text>
						</Box>
					)}

					{/* ── Decoded payload and transaction fields ── */}
					<Box as={swapDecision ? 'details' : 'div'} w="100%">
						{swapDecision && <Box as="summary" cursor="pointer" px="3" py="2" mb="2" borderRadius="lg" bg="rgba(0,0,0,calc(0.2 * var(--shade)))" color="kk.textSecondary" fontSize="xs">{uiText("Verify contract, addresses and exact memo")}</Box>}
					<VStack w="100%" gap="3" align="stretch">
						{(request.solanaDecoded || request.solanaMessageDecoded || request.typedDataDecoded || request.ethMessageDecoded || (decoded && decoded.source !== 'none')) && (
							<Box minW="0">
								{request.solanaDecoded
									? <SolanaDecodedSection decoded={request.solanaDecoded} t={t} certified={request.solanaCertified} />
									: request.solanaMessageDecoded
										? <SolanaMessageSection decoded={request.solanaMessageDecoded} t={t} />
										: request.typedDataDecoded
											? <TypedDataSection decoded={request.typedDataDecoded} t={t} />
											: request.ethMessageDecoded
												? <EthMessageSection decoded={request.ethMessageDecoded} t={t} />
												: decoded && decoded.source !== 'none' && <CalldataSection decoded={decoded} request={request} t={t} />
								}
							</Box>
						)}

						{!request.typedDataDecoded && !request.solanaDecoded && !request.solanaMessageDecoded && !request.ethMessageDecoded && (
							<Box minW="0">
								<VStack gap="1.5" w="100%" bg="rgba(0,0,0,calc(0.25 * var(--shade)))" borderRadius="xl" p="3">
									<Text fontSize="2xs" fontWeight="600" color="kk.textSecondary" alignSelf="flex-start">{uiText("Transaction")}</Text>
									<Row label={uiText("Chain")} value={evmChainName ?? networkName} />
									<Row label={uiText("From")} value={request.from} />
									<Row label={request.swapOutput ? uiText("Router") : uiText("To")} value={request.to} />
									<SelfTransferNote from={request.from} to={request.to} />
									<Row label={uiText("Value")} value={request.method === '/eth/sign-transaction'
										? (evmNativeValue(request.value, request.chainId) ?? request.value) : request.value} />
									<Row label={uiText("Memo")} value={request.tonMemo} />
									{request.method === '/eth/sign-transaction' && <Row label={uiText("Max network fee")} value={evmMaxFee(request.rawRequestBody, request.chainId) ?? undefined} />}
									{request.chainId !== undefined && <Row label={uiText("ChainID")} value={String(request.chainId)} />}
									{request.data && (!decoded || decoded.source === 'none') && (
										<CalldataInspector data={request.data} t={t} />
									)}
								</VStack>
							</Box>
						)}
					</VStack>
					</Box>
					</VStack>
				</Box>
			</div>
		</Box>
	)
}
