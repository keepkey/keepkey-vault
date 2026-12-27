import { normalizeAssetCaip } from '../../shared/balance-reconciliation'
import i18n from '../i18n'
import { formatBalance } from "../lib/formatting"
import { useUiTranslation } from "../i18n/ui"
/**
 * ActivityPanel — drawer showing recent transaction activity per network.
 *
 * Opens in "All" mode showing every chain. User picks a specific chain to
 * enable the refresh/scan button. Each tx row shows chain icon + symbol.
 */
import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import { ChainImage } from "./ChainImage"
import { Box, Text, Flex, VStack, HStack } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import { Z } from "../lib/z-index"
import { DocsLink } from "./DocsLink"
import { DOCS_LINKS } from "../../shared/docs-links"
import { CHAINS, getExplorerTxUrl } from "../../shared/chains"
import { activityExplorerUrl } from "../lib/activity-explorer"
import { caipToIcon } from "../../shared/assetLookup"
import { getRequiredConfs } from "../../shared/confirmations"
import type { RecentActivity, PendingSwap, ChainBalance, SwapTrackingStatus } from "../../shared/types"
import { isSwapFullySettled } from "../../shared/swap-settlement"
import { scanOutcome, summarizeRescan, type RescanSummary } from "../lib/rescan-summary"
import type { TxDetailLine } from "../../shared/tx-clearsign"
import { getDateLocale } from '../lib/date-locale'

interface ActivityPanelProps {
  open: boolean
  onClose: () => void
  activities: RecentActivity[]
  pendingSwaps: PendingSwap[]
  onRefresh: () => void
  onResumeSwap?: (swap: PendingSwap) => void
  onOpenFullPage?: () => void
}

const CHAIN_COLORS: Record<string, string> = {}
CHAINS.forEach(c => { CHAIN_COLORS[c.symbol] = c.color; CHAIN_COLORS[c.id] = c.color })

// Colors are spec-palette hex (not CSS vars) because they're alpha-appended as
// `color-mix(in srgb, ${color} 13.3%, transparent)` for badge backgrounds — `var(--x)22` is invalid CSS. Hex maps:
// rose #e08c7b, teal #8be3c4, gold #e9c46a (see theme.ts).
const TYPE_CONFIG: Record<string, { color: string }> = {
  send: { color: 'var(--rose)' },
  receive: { color: 'var(--teal)' },
  swap: { color: 'var(--gold)' },
  sign: { color: 'var(--indigo)' },
  message: { color: '#8247E5' },
  approve: { color: 'var(--rose)' },
  shield: { color: 'var(--green)' },
  unshield: { color: 'var(--gold)' },
  contract: { color: 'var(--slate)' },
}

const STATUS_CONFIG: Record<string, { color: string }> = {
  broadcast: { color: 'var(--teal)' },
  signed: { color: 'var(--gold)' },
  not_sent: { color: 'var(--rose)' },
  completed: { color: 'var(--teal)' },
  refunded: { color: 'var(--gold)' },
  failed: { color: 'var(--rose)' },
}

// Labels, translated. Each is a literal uiText("…") call so the i18n extractor and check see it;
// the configs above only hold colors (audit v6 U6). Source = how a record reached us.
type UiText = ReturnType<typeof useUiTranslation>
function typeLabel(type: string, uiText: UiText): string {
  switch (type) {
    case 'send': return uiText("Sent")
    case 'receive': return uiText("Received")
    case 'swap': return uiText("Swap")
    case 'message': return uiText("Message")
    case 'approve': return uiText("Approve")
    case 'shield': return uiText("Shield")
    case 'unshield': return uiText("Unshield")
    case 'contract': return uiText("Contract call")
    default: return uiText("Signed") // same fallback as TYPE_CONFIG.sign
  }
}
function statusLabel(status: string, uiText: UiText): string {
  switch (status) {
    case 'broadcast': return uiText("Broadcasted") // status, not the "Broadcast" button verb
    case 'not_sent': return uiText("Not sent")
    case 'completed': return uiText("Completed")
    case 'refunded': return uiText("Refunded")
    case 'failed': return uiText("Failed")
    default: return uiText("Signed") // same fallback as STATUS_CONFIG.signed
  }
}
function sourceLabel(source: string, uiText: UiText): string {
  switch (source) {
    case 'scan': return uiText("On-chain scan")
    case 'app': return uiText("In-app")
    case 'api': return uiText("External app")
    default: return source
  }
}
function swapStatusLabel(status: string, uiText: UiText): string {
  switch (status) {
    case 'signing': return uiText("Signing")
    case 'pending': return uiText("Pending")
    case 'confirming': return uiText("Confirming")
    case 'output_detected': return uiText("Output Detected")
    case 'output_confirming': return uiText("Confirming Output")
    case 'output_confirmed': return uiText("Output Confirmed")
    case 'completed': return uiText("Complete")
    case 'failed': return uiText("Failed")
    case 'refunded': return uiText("Refunded")
    default: return status
  }
}

const SWAP_STATUS_CONFIG: Record<string, { color: string; dot?: boolean }> = {
  signing:             { color: 'var(--indigo)', dot: true },
  pending:             { color: 'var(--bitcoin)', dot: true },
  confirming:          { color: 'var(--indigo)', dot: true },
  output_detected:     { color: 'var(--cyan)', dot: true },
  output_confirming:   { color: 'var(--cyan)', dot: true },
  output_confirmed:    { color: 'var(--teal)' },
  completed:           { color: 'var(--teal)' },
  failed:              { color: 'var(--red-3)' },
  refunded:            { color: 'var(--orange)' },
}

function SwapStatusBadge({ status }: { status?: SwapTrackingStatus | string }) {
  const uiText = useUiTranslation()
  if (!status) return null
  const conf = SWAP_STATUS_CONFIG[status] || { color: 'var(--indigo)' }
  return (
    <HStack gap="1" px="1.5" py="0.5" borderRadius="md" bg={`color-mix(in srgb, ${conf.color} 9.4%, transparent)`}>
      {conf.dot && <Box w="6px" h="6px" borderRadius="full" bg={conf.color} flexShrink={0} style={{ animation: 'kkActivityPulse 2s ease-in-out infinite' }} />}
      <Text fontSize="2xs" fontWeight="700" color={conf.color}>{swapStatusLabel(status, uiText)}</Text>
    </HStack>
  )
}


/** A signed tx Desktop never saw broadcast (audit H15). */
function NotSentBadge() {
  const uiText = useUiTranslation()
  return <Text fontSize="9px" color={STATUS_CONFIG.not_sent.color} fontWeight="600">{uiText("Not sent")}</Text>
}

/** Confirmation badge: red = unconfirmed, yellow = partial, green = confirmed */
function ConfBadge({ confirmations, chain }: { confirmations?: number; chain: string }) {
  const uiText = useUiTranslation()
  if (confirmations === undefined) return null
  const required = getRequiredConfs(chain)
  const isConfirmed = confirmations >= required
  const isUnconfirmed = confirmations === 0
  const color = isUnconfirmed ? 'var(--red-3)' : isConfirmed ? 'var(--cyan)' : 'var(--bitcoin)'
  const label = isUnconfirmed ? uiText("Unconfirmed") : isConfirmed ? uiText("Confirmed") : `${confirmations}/${required}`
  return (
    <HStack gap="1">
      <Box w="6px" h="6px" borderRadius="full" bg={color} flexShrink={0} />
      <Text fontSize="9px" color={color} fontWeight="600">{label}</Text>
    </HStack>
  )
}

export function timeAgo(ts: number): string {
  const diff = Date.now() - ts
  const formatter = new Intl.RelativeTimeFormat(i18n.resolvedLanguage || 'en', { numeric: 'auto' })
  if (diff < 60_000) return formatter.format(0, 'second')
  if (diff < 3600_000) return formatter.format(-Math.floor(diff / 60_000), 'minute')
  if (diff < 86400_000) return formatter.format(-Math.floor(diff / 3600_000), 'hour')
  return formatter.format(-Math.floor(diff / 86400_000), 'day')
}

function recentTimestamp(item: { createdAt: number }): number {
  const timestamp = Number(item.createdAt)
  return Number.isFinite(timestamp) ? timestamp : 0
}

export function recentFirst<T extends { createdAt: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => recentTimestamp(b) - recentTimestamp(a))
}

const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function formatUsd(value: number | null | undefined): string | null {
  if (!Number.isFinite(value ?? NaN)) return null
  const n = Number(value)
  if (n > 0 && n < 0.01) return '<$0.01'
  return USD_FORMATTER.format(n)
}

function commifyInteger(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function formatBaseUnits(raw: string | undefined, decimals: number, maxFraction = 8): string | null {
  const value = String(raw ?? '').trim()
  if (!value) return null
  if (!/^-?\d+$/.test(value)) return value
  const negative = value.startsWith('-')
  const abs = BigInt(negative ? value.slice(1) : value)
  const denom = 10n ** BigInt(decimals)
  const whole = abs / denom
  const fraction = abs % denom
  let fractionText = decimals > 0
    ? fraction.toString().padStart(decimals, '0').slice(0, maxFraction).replace(/0+$/, '')
    : ''
  if (whole === 0n && fraction > 0n && !fractionText) {
    fractionText = `${'0'.repeat(Math.max(maxFraction - 1, 0))}1`
    return `${negative ? '-' : ''}<0.${fractionText}`
  }
  return `${negative ? '-' : ''}${commifyInteger(whole.toString())}${fractionText ? `.${fractionText}` : ''}`
}

function numericDisplayValue(display: string | null): number | null {
  if (!display || display.startsWith('<')) return null
  const n = Number(display.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

export function formatNativeValue(raw: string | undefined, chainDef: { decimals: number; symbol: string } | undefined, source: string, priceUsd?: number) {
  if (!raw) return null
  const amount = source === 'scan' && chainDef
    ? formatBaseUnits(raw, chainDef.decimals)
    : /e/i.test(raw) ? formatBalance(raw) : raw // never "1.26e-7"
  if (!amount) return null
  // Price the raw number: the locale-formatted display ("0,00000013") is not parseable.
  const n = source === 'scan' && chainDef ? numericDisplayValue(amount) : Number(raw)
  const usd = priceUsd ? formatUsd((Number.isFinite(n) ? n! : 0) * priceUsd) : null
  return { amount, usd }
}

export function activityAssetLabel(activity: RecentActivity, chain: { coin: string; symbol: string; caip: string } | undefined, unknownToken: string) {
  const network = chain?.coin || activity.chain
  const symbol = chain?.symbol || activity.chain
  const legs = activity.tokenTransfers ?? []
  const tokens = [...new Set(legs.map(t => t.asset || unknownToken))]
  if (tokens.length) return `${tokens.join(' / ')} · ${network}`
  const token = activity.txKind === 'token_transfer' || (activity.assetCaip && normalizeAssetCaip(activity.assetCaip) !== normalizeAssetCaip(chain?.caip))
  if (token || (activity.asset && activity.asset !== symbol && (activity.type === 'send' || activity.type === 'receive'))) {
    return `${activity.asset || unknownToken} · ${network}`
  }
  return `${network} (${symbol})`
}

/**
 * The amount of an activity row, in the asset it moved (KEEPKEY-305).
 * - A token row (assetCaip other than the chain's) uses the row's own decimals and
 *   symbol, priced only by that token's price (or not at all) — never the chain coin's.
 * - A token transfer without token info (older gateway) shows no amount: `token` is
 *   set so the row reads "Token transfer" instead of a native figure.
 * - Anything else is the native amount, as before.
 */
export function activityAmount(activity: Pick<RecentActivity, 'amount' | 'source' | 'asset' | 'assetCaip' | 'assetDecimals' | 'txKind' | 'tokenTransfers'>,
  chainDef: { caip?: string; decimals: number; symbol: string } | undefined, prices: Record<string, number>, chainId?: string):
  { amount: string; usd: string | null; symbol: string } | { token: true } | null {
  const assetCaip = normalizeAssetCaip(activity.assetCaip)
  // A scan can store both the top-level token amount and the individual logs.
  // Show that token once and keep any separate native payment visible.
  if (assetCaip && activity.tokenTransfers?.some(t => normalizeAssetCaip(t.assetCaip) === assetCaip)) return null
  const tokenRow = !!assetCaip && assetCaip !== normalizeAssetCaip(chainDef?.caip)
  const legacyToken = !assetCaip && activity.asset && chainDef && activity.asset !== chainDef.symbol
  if (activity.source !== 'scan' && (tokenRow || legacyToken)) {
    // Desktop logs its send amount in display units. A missing token price is unknown.
    const value = formatNativeValue(activity.amount, undefined, activity.source, assetCaip ? prices[assetCaip] : undefined)
    return value && activity.asset ? { ...value, symbol: activity.asset } : { token: true }
  }
  if (tokenRow) {
    if (typeof activity.assetDecimals !== 'number' || !Number.isInteger(activity.assetDecimals)
      || activity.assetDecimals < 0 || activity.assetDecimals > 36 || !activity.amount) return { token: true }
    const value = formatNativeValue(activity.amount, { decimals: activity.assetDecimals, symbol: activity.asset || '' }, activity.source, prices[assetCaip!])
    return value && activity.asset ? { ...value, symbol: activity.asset } : { token: true }
  }
  if (activity.txKind === 'token_transfer' && activity.source === 'scan') return { token: true }
  const native = formatNativeValue(activity.amount, chainDef, activity.source, chainId ? prices[chainId] : undefined)
  return native ? { ...native, symbol: activity.asset || chainDef?.symbol || '' } : null
}

export function nativePriceByChain(balances: ChainBalance[]): Record<string, number> {
  const prices: Record<string, number> = {}
  for (const b of balances) {
    // Token prices by lowercased CAIP (no clash with chain ids): an activity row for a token
    // is priced by its own price, and only a counted one (indicative/unpriced rows carry 0).
    for (const t of b.tokens || []) {
      const price = Number(t.priceUsd)
      if (t.caip && Number.isFinite(price) && price > 0) prices[normalizeAssetCaip(t.caip)] = price
    }
    const balance = Number(b.balance)
    const tokenUsd = b.tokens?.reduce((sum, t) => sum + (t.balanceUsd || 0), 0) || 0
    const nativeUsd = Number(b.nativeBalanceUsd ?? Math.max((b.balanceUsd || 0) - tokenUsd, 0))
    if (Number.isFinite(balance) && balance > 0 && Number.isFinite(nativeUsd) && nativeUsd > 0) {
      prices[b.chainId] = nativeUsd / balance
    }
  }
  return prices
}

// ── Detail types for the TX detail dialog ───────────────────────────
export type TxDetail = {
  kind: 'activity'
  activity: RecentActivity
} | {
  kind: 'swap'
  swap: PendingSwap
}

export type ActivityTimelineItem =
  | { kind: 'activity'; id: string; createdAt: number; activity: RecentActivity }
  | { kind: 'swap'; id: string; createdAt: number; swap: PendingSwap }

export function formatFullDate(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

function TxDetailRow({ label, value, mono, color: c, prose }: { label: string; value: string; mono?: boolean; color?: string; prose?: boolean }) {
  return (
    <Flex justify="space-between" align="center" py="1.5" gap="3">
      <Text fontSize="11px" color="kk.textMuted" minW="100px" flexShrink={0}>{label}</Text>
      <Text fontSize="11px" color={c || 'kk.textSecondary'} textAlign="right" fontFamily={mono ? 'mono' : undefined} wordBreak={prose ? 'normal' : 'break-all'} maxW="280px">{value}</Text>
    </Flex>
  )
}

function CopyableRow({ label, value, explorerUrl }: { label: string; value: string; explorerUrl?: string | null }) {
  const uiText = useUiTranslation()

  const [copied, setCopied] = useState(false)
  const handleCopy = () => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  return (
    <Flex justify="space-between" align="center" py="1.5" gap="3">
      <Text fontSize="11px" color="kk.textMuted" minW="100px" flexShrink={0}>{label}</Text>
      <HStack gap="1" justify="flex-end" minW="0">
        <Text
          fontSize="11px" color="var(--teal)" fontFamily="mono" cursor="pointer" wordBreak="break-all" textAlign="right"
          _hover={{ opacity: 0.8 }} onClick={handleCopy} title={copied ? uiText("Copied!") : uiText("Click to copy")}
        >
          {copied ? uiText("Copied!") : value}
        </Text>
        {explorerUrl && (
          <Text as="button" fontSize="10px" color="kk.textMuted" _hover={{ color: 'var(--teal)' }} flexShrink={0}
            onClick={() => rpcRequest('openUrl', { url: explorerUrl }).catch(() => {})}>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              <polyline points="15 3 21 3 21 9" />
              <line x1="10" y1="14" x2="21" y2="3" />
            </svg>
          </Text>
        )}
      </HStack>
    </Flex>
  )
}

/** What the transaction did, in plain words. Loads after the dialog opens, so
 *  it never holds the dialog up; nothing to say renders nothing. */
function TxDetailsSection({ networkId, txid }: { networkId: string; txid: string }) {
  const uiText = useUiTranslation()

  const [lines, setLines] = useState<TxDetailLine[] | null>(null)
  useEffect(() => {
    let live = true
    setLines(null)
    rpcRequest('getTxDetails', { networkId, txid })
      .then(r => { if (live) setLines(r) })
      .catch(() => { if (live) setLines(null) })
    return () => { live = false }
  }, [networkId, txid])
  if (!lines?.length) return null
  return (
    <Box mt="2" pt="2" borderTop="1px solid" borderColor="kk.border">
      <Text fontSize="11px" fontWeight="700" color="kk.textPrimary">{uiText("Details")}</Text>
      {lines.map((l, i) => <TxDetailRow key={i} label={l.label} value={l.value} prose />)}
    </Box>
  )
}

export function TxDetailDialog({ detail, onClose, nativePrices }: { detail: TxDetail; onClose: () => void; nativePrices: Record<string, number> }) {
  const uiText = useUiTranslation()

  if (detail.kind === 'activity') {
    const a = detail.activity
    const typeConf = TYPE_CONFIG[a.type] || TYPE_CONFIG.sign
    const statusConf = STATUS_CONFIG[a.status] || STATUS_CONFIG.signed
    const chainDef = CHAINS.find(c => a.chainId && c.id === a.chainId) || CHAINS.find(c => c.symbol === a.chain || c.id === a.chain)
    const chainSymbol = chainDef?.symbol || a.chain
    const nativePrice = chainDef ? nativePrices[chainDef.id] : undefined
    const amountValue = activityAmount(a, chainDef, nativePrices, chainDef?.id)
    const feeValue = formatNativeValue(a.fee, chainDef, a.source, nativePrice)
    const explorerUrl = a.txid && chainDef ? getExplorerTxUrl(chainDef.id, a.txid) : null
    // Only build address explorer links for a single address (not "addr +N" fan-out summaries).
    const explorerAddrUrl = a.to && !a.to.includes(' ') && chainDef?.explorerAddressUrl ? chainDef.explorerAddressUrl.replace('{{address}}', a.to) : null
    const explorerFromUrl = a.from && !a.from.includes(' ') && chainDef?.explorerAddressUrl ? chainDef.explorerAddressUrl.replace('{{address}}', a.from) : null
    const verificationLinks = a.txid && chainDef?.id === 'bitcoin' ? [
      { label: 'Mempool.space', url: `https://mempool.space/tx/${a.txid.replace(/^0x/i, '')}` },
      { label: 'Blockchair', url: `https://blockchair.com/bitcoin/transaction/${a.txid.replace(/^0x/i, '')}` },
    ] : explorerUrl ? [{ label: uiText("Block explorer"), url: explorerUrl }] : []
    const required = getRequiredConfs(chainSymbol)

    return (
      <Box position="fixed" inset="0" zIndex={Z.dialog} display="flex" alignItems="center" justifyContent="center" onClick={onClose}>
        <Box position="absolute" inset="0" bg="blackAlpha.700" />
        <Box
          position="relative" bg="kk.cardBg" border="1px solid" borderColor="kk.border"
          borderRadius="xl" w="620px" maxW="95vw" maxH="88vh" overflow="auto"
          onClick={e => e.stopPropagation()}
          boxShadow="0 12px 40px rgba(0,0,0,calc(0.6 * var(--shade)))"
          style={{ animation: 'kkTxDetailFadeIn 0.15s ease-out' }}
        >
          {/* Header */}
          <Flex px="5" py="3" borderBottom="1px solid" borderColor="kk.border" align="center" justify="space-between">
            <HStack gap="2" flexWrap="wrap">
			  <Text fontSize="sm" fontWeight="700" color="kk.textPrimary" mr="1">{uiText("Transaction details")}</Text>
              <Box px="2" py="0.5" borderRadius="md" fontSize="xs" fontWeight="700" bg={`color-mix(in srgb, ${typeConf.color} 13.3%, transparent)`} color={typeConf.color}>{typeLabel(a.type, uiText)}</Box>
              {a.type === 'swap' && a.swapStatus ? (
                <SwapStatusBadge status={a.swapStatus} />
              ) : (
                <Box px="2" py="0.5" borderRadius="md" fontSize="xs" fontWeight="600" bg={`color-mix(in srgb, ${statusConf.color} 13.3%, transparent)`} color={statusConf.color}>{statusLabel(a.status, uiText)}</Box>
              )}
              {a.source === 'api' && <Box px="2" py="0.5" borderRadius="md" fontSize="xs" fontWeight="600" bg="rgba(130,71,229,0.15)" color="#8247E5">API</Box>}
            </HStack>
            <Text as="button" fontSize="lg" color="kk.textMuted" _hover={{ color: 'kk.textPrimary' }} onClick={onClose}>{uiText("×")}</Text>
          </Flex>

          {/* Body */}
          <VStack px="5" py="4" gap="0" align="stretch">
            {/* Chain */}
            <Flex justify="space-between" align="center" py="1.5" gap="3">
              <Text fontSize="11px" color="kk.textMuted" minW="100px" flexShrink={0}>{uiText("Chain")}</Text>
              <HStack gap="2">
                {chainDef && (
                  <ChainImage src={caipToIcon(chainDef.caip)} w="16px" h="16px" borderRadius="full"
                    fallback={<Box w="16px" h="16px" borderRadius="full" bg={chainDef.color} />}
                  />
                )}
                <Text fontSize="11px" color="kk.textPrimary" fontWeight="600">{chainDef?.coin || a.chain} ({chainSymbol})</Text>
              </HStack>
            </Flex>

            {/* Amount */}
            {a.tokenTransfers?.length ? <TransferLines activity={a} prices={nativePrices} /> : null}
            {amountValue && <TxDetailRow label={uiText("Amount")} value={'token' in amountValue ? (a.asset || uiText("Token transfer")) : `${amountValue.amount} ${amountValue.symbol}${amountValue.usd ? ` (${amountValue.usd})` : ''}`} />}

            {/* Received (swap output, when this activity is a swap) */}
            {a.type === 'swap' && a.outAmount && <TxDetailRow label={uiText("Received")} value={`${a.outAmount} ${a.outAsset || ''}`.trim()} color="var(--teal)" />}

            {/* Fee */}
            {feeValue && <TxDetailRow label={uiText("Fee")} value={`${feeValue.amount} ${chainSymbol}${feeValue.usd ? ` (${feeValue.usd})` : ''}`} />}

            {/* Separator */}
            <Box h="1px" bg="kk.border" my="2" />

            {/* TxID */}
            {a.txid && <CopyableRow label={uiText("Transaction ID")} value={a.txid} explorerUrl={explorerUrl} />}

            {/* From address (counterparty — most useful for received txs) */}
            {a.from && <CopyableRow label={uiText("From")} value={a.from} explorerUrl={explorerFromUrl} />}

            {/* To address */}
            {a.to && <CopyableRow label={uiText("To")} value={a.to} explorerUrl={explorerAddrUrl} />}

            {/* Confirmations */}
            {a.confirmations !== undefined && (
              <Flex justify="space-between" align="center" py="1.5" gap="3">
                <Text fontSize="11px" color="kk.textMuted" minW="100px" flexShrink={0}>{uiText("Confirmations")}</Text>
                <HStack gap="2">
                  <ConfBadge confirmations={a.confirmations} chain={a.chain} />
                  <Text fontSize="11px" color="kk.textMuted">({a.confirmations} / {required})</Text>
                </HStack>
              </Flex>
            )}

            {/* Block height */}
            {a.blockHeight ? <TxDetailRow label={uiText("Block")} value={String(a.blockHeight)} mono /> : null}

            {/* Source — how this record reached us (on-chain scan / in-app / external app) */}
            <TxDetailRow label={uiText("Source")} value={sourceLabel(a.source, uiText)} />

            {/* App name */}
            {a.appName && <TxDetailRow label={uiText("App")} value={a.appName} />}

            {/* Timestamp */}
            <TxDetailRow label={uiText("Time")} value={formatFullDate(a.createdAt)} />

            {/* Explorer button */}
            {verificationLinks.length > 0 && (
              <Box mt="3">
                <Text fontSize="10px" color="kk.textMuted" mb="2">{uiText("Verify independently on a third-party block explorer")}</Text>
                <Flex gap="2" wrap="wrap">
                  {verificationLinks.map(link => (
                    <Flex
                      key={link.url} as="button" flex="1" minW="150px" justify="center" align="center" gap="2"
                      bg="rgba(var(--teal-rgb),0.10)" border="1px solid" borderColor="rgba(var(--teal-rgb),0.30)"
                      borderRadius="lg" py="2" cursor="pointer"
                      _hover={{ bg: 'rgba(var(--teal-rgb),0.18)' }} transition="all 0.15s"
                      onClick={() => rpcRequest('openUrl', { url: link.url }).catch(() => {})}
                    >
                      <Text fontSize="xs" fontWeight="600" color="var(--teal)">{link.label}</Text>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        <polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" />
                      </svg>
                    </Flex>
                  ))}
                </Flex>
              </Box>
            )}

            {/* Below the button, so it does not move when this loads. */}
            {a.txid && chainDef?.chainFamily === 'evm' && <TxDetailsSection networkId={chainDef.networkId} txid={a.txid} />}

            {/* A signature Desktop never saw broadcast can be discarded; the audit log keeps it. */}
            {a.type === 'sign' && a.source !== 'scan' && a.status === 'not_sent' && (
              <Flex mt="3" gap="3" align="center" justify="space-between">
                <Text fontSize="10px" color="kk.textMuted">{uiText("Desktop never saw this signed transaction broadcast. Discard it if it was never sent.")}</Text>
                <Text as="button" fontSize="xs" fontWeight="600" color={STATUS_CONFIG.not_sent.color} flexShrink={0}
                  onClick={() => { rpcRequest('dismissActivity', { id: a.id }).then(onClose).catch(() => {}) }}>{uiText("Discard")}</Text>
              </Flex>
            )}
          </VStack>
        </Box>
      </Box>
    )
  }

  // ── Swap detail ───────────────────────────────────────────────────
  const s = detail.swap
  const inboundUrl = getExplorerTxUrl(s.fromChainId, s.txid)
  // Refunds outbound on source chain (Maya returns inbound asset). Prefer the
  // classifier-populated outboundChainId so refunded ETH→ZEC opens Etherscan,
  // not a Zcash explorer pointed at a non-existent hash.
  const outboundUrl = s.outboundTxid ? getExplorerTxUrl(s.outboundChainId || s.toChainId, s.outboundTxid) : null
  const settlementVerified = isSwapFullySettled({ status: s.status, integration: s.integration, swapper: s.swapper,
    payouts: s.payouts, receivedOutput: s.receivedOutput, minimumOutput: s.minimumOutput })
  const displayStatus = s.status === 'completed' && !settlementVerified ? 'output_confirming' : s.status
  const showReceived = s.receivedOutput && (!/thor|maya/i.test(`${s.integration || ''} ${s.swapper || ''}`) || !!s.payouts?.length)

  return (
    <Box position="fixed" inset="0" zIndex={Z.dialog} display="flex" alignItems="center" justifyContent="center" onClick={onClose}>
      <Box position="absolute" inset="0" bg="blackAlpha.700" />
      <Box
        position="relative" bg="kk.cardBg" border="1px solid" borderColor="kk.border"
        borderRadius="xl" w="440px" maxW="95vw" maxH="85vh" overflow="auto"
        onClick={e => e.stopPropagation()}
        boxShadow="0 12px 40px rgba(0,0,0,calc(0.6 * var(--shade)))"
        style={{ animation: 'kkTxDetailFadeIn 0.15s ease-out' }}
      >
        {/* Header */}
        <Flex px="5" py="3" borderBottom="1px solid" borderColor="kk.border" align="center" justify="space-between">
          <HStack gap="2">
            <Box px="2" py="0.5" borderRadius="md" fontSize="xs" fontWeight="700" bg="rgba(var(--gold-rgb),0.15)" color="var(--gold)">{uiText("Swap")}</Box>
            <Text fontSize="sm" fontWeight="600" color="kk.textPrimary">{s.fromSymbol}{" "}{uiText("→")}{" "}{s.toSymbol}</Text>
            <SwapStatusBadge status={displayStatus} />
          </HStack>
          <Text as="button" fontSize="lg" color="kk.textMuted" _hover={{ color: 'kk.textPrimary' }} onClick={onClose}>{uiText("×")}</Text>
        </Flex>

        {/* Body */}
        <VStack px="5" py="4" gap="0" align="stretch">
          <TxDetailRow label={uiText("From")} value={`${s.fromAmount} ${s.fromSymbol}`} />
          <TxDetailRow label={uiText("Originally quoted")} value={`${s.expectedOutput} ${s.toSymbol}`} />
          {showReceived && <TxDetailRow label={settlementVerified ? uiText("Reported received") : uiText("Partial payout")} value={`${s.receivedOutput} ${s.toSymbol}`} color="var(--teal)" />}
          {s.status === 'completed' && !settlementVerified && <Text fontSize="xs" color="var(--gold)">{uiText("Verifying all settlement payments before marking this swap done.")}</Text>}
          {s.payouts?.map((payout, index) => <CopyableRow key={`${payout.txid}-${index}`} label={uiText("Payment {{number}}: {{amount}}", { number: index + 1, amount: `${payout.amount} ${s.toSymbol}` })} value={payout.txid} explorerUrl={getExplorerTxUrl(s.outboundChainId || s.toChainId, payout.txid)} />)}
          {s.integration && <TxDetailRow label={uiText("Integration")} value={s.integration} />}

          <Box h="1px" bg="kk.border" my="2" />

          <CopyableRow label={uiText("Inbound TX")} value={s.txid} explorerUrl={inboundUrl} />
          {s.outboundTxid && <CopyableRow label={uiText("Outbound TX")} value={s.outboundTxid} explorerUrl={outboundUrl} />}
          {s.inboundAddress && <CopyableRow label={uiText("Inbound Address")} value={s.inboundAddress} />}
          {s.memo && <CopyableRow label={uiText("Memo")} value={s.memo} />}
          {s.router && <CopyableRow label={uiText("Router")} value={s.router} />}

          <Box h="1px" bg="kk.border" my="2" />

          {/* Confirmations */}
          {s.confirmations > 0 && <TxDetailRow label={uiText("Inbound Confs")} value={String(s.confirmations)} />}
          {s.outboundConfirmations !== undefined && s.outboundRequiredConfirmations !== undefined && (
            <TxDetailRow label={uiText("Outbound Confs")} value={`${s.outboundConfirmations} / ${s.outboundRequiredConfirmations}`} />
          )}

          {s.error && <TxDetailRow label={uiText("Error")} value={s.error} color="var(--rose)" />}

          <TxDetailRow label={uiText("Started")} value={formatFullDate(s.createdAt)} />
          {s.estimatedTime > 0 && <TxDetailRow label={uiText("Est. Time")} value={`${Math.floor(s.estimatedTime / 60)}m ${s.estimatedTime % 60}s`} />}

          {/* Explorer buttons */}
          <HStack gap="2" mt="3">
            {inboundUrl && (
              <Flex
                as="button" flex="1" justify="center" align="center" gap="2"
                bg="rgba(var(--teal-rgb),0.10)" border="1px solid" borderColor="rgba(var(--teal-rgb),0.30)"
                borderRadius="lg" py="2" cursor="pointer"
                _hover={{ bg: 'rgba(var(--teal-rgb),0.18)' }} transition="all 0.15s"
                onClick={() => rpcRequest('openUrl', { url: inboundUrl }).catch(() => {})}
              >
                <Text fontSize="xs" fontWeight="600" color="var(--teal)">{uiText("Inbound Explorer")}</Text>
              </Flex>
            )}
            {outboundUrl && (
              <Flex
                as="button" flex="1" justify="center" align="center" gap="2"
                bg="rgba(var(--gold-rgb),0.10)" border="1px solid" borderColor="rgba(var(--gold-rgb),0.30)"
                borderRadius="lg" py="2" cursor="pointer"
                _hover={{ bg: 'rgba(var(--gold-rgb),0.18)' }} transition="all 0.15s"
                onClick={() => rpcRequest('openUrl', { url: outboundUrl }).catch(() => {})}
              >
                <Text fontSize="xs" fontWeight="600" color="var(--gold)">{uiText("Outbound Explorer")}</Text>
              </Flex>
            )}
          </HStack>
        </VStack>
      </Box>
    </Box>
  )
}

function TransferLines({ activity, prices }: { activity: RecentActivity; prices: Record<string, number> }) {
  const uiText = useUiTranslation()
  const anchor = useRef<HTMLDivElement>(null)
  const [receipt, setReceipt] = useState<{ key: string; lines: TxDetailLine[] }>()
  const { walletId, txid } = activity
  const networkId = activity.chainId === 'base' ? 'eip155:8453' : activity.chainId === 'ethereum' ? 'eip155:1' : undefined
  // Older scans only stored the native call or an unnamed token transfer.
  // Read its mined receipt when the row becomes visible, using Desktop's cache.
  const legacy = !activity.tokenTransfers?.length && !activity.assetCaip && activity.source === 'scan' &&
    (activity.txKind === 'token_transfer' || activity.amount === '0')
  const key = JSON.stringify([walletId, networkId, txid])
  useEffect(() => {
    if (!legacy || !walletId || !networkId || !txid || !anchor.current || typeof IntersectionObserver === 'undefined') return
    let active = true
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      rpcRequest<TxDetailLine[] | null>('getTxDetails', { networkId, txid, walletId }).then(lines => {
        if (active) setReceipt({ key, lines: (lines ?? []).filter(l => l.label === 'Sent' || l.label === 'Received') })
      }).catch(() => {})
    })
    observer.observe(anchor.current)
    return () => { active = false; observer.disconnect() }
  }, [legacy, walletId, networkId, txid, key])
  if (legacy && networkId && walletId) return <Box ref={anchor} minH="1px">
    {receipt?.key === key && receipt.lines.map((line, index) => <Text key={index} fontSize="xs" color="var(--text-1)">{uiText(line.label)} {line.value}</Text>)}
  </Box>
  return <>{activity.tokenTransfers?.map((transfer, index) => {
    const value = activityAmount({ ...transfer, source: 'scan' }, undefined, prices)
    const amount = value && 'amount' in value ? `${value.amount} ${value.symbol}${value.usd ? ` (${value.usd})` : ''}` : transfer.asset || uiText("Token transfer")
    return <Text key={index} fontSize="xs" color="var(--text-1)">{transfer.direction === 'send' ? uiText("Sent") : uiText("Received")} {amount}</Text>
  })}</>
}

export function ActivityRow({ activity, onSelect, nativePrices }: { activity: RecentActivity; onSelect: (a: RecentActivity) => void; nativePrices: Record<string, number> }) {
  const uiText = useUiTranslation()

  const [copied, setCopied] = useState(false)
  const typeConf = TYPE_CONFIG[activity.type] || TYPE_CONFIG.sign
  const chainDef = CHAINS.find(c => activity.chainId && c.id === activity.chainId) || CHAINS.find(c => c.symbol === activity.chain || c.id === activity.chain)
  const chainSymbol = chainDef?.symbol || activity.chain
  const nativePrice = chainDef ? nativePrices[chainDef.id] : undefined

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const explorerUrl = activityExplorerUrl(activity.chainId || activity.chain, activity.txid)

  const isUnconfirmed = activity.confirmations !== undefined && activity.confirmations === 0
  const chainLabel = activityAssetLabel(activity, chainDef, uiText("Token transfer"))
  const nativeAmount = activityAmount(activity, chainDef, nativePrices, chainDef?.id)
  const nativeFee = formatNativeValue(activity.fee, chainDef, activity.source, nativePrice)
  const amountLine = activity.type === 'swap' && (activity.amount || activity.outAmount)
    ? `${activity.amount ? `${activity.amount} ${activity.asset || activity.chain}` : ''}${activity.amount || activity.outAmount ? ' \u2192 ' : ''}${activity.outAmount ? `${activity.swapStatus === 'completed' ? '' : '~'}${activity.outAmount} ${activity.outAsset || ''}` : activity.outAsset || '?'}`
    : nativeAmount || nativeFee
      ? `${nativeAmount ? ('token' in nativeAmount ? (activity.asset || uiText("Token transfer")) : `${nativeAmount.amount} ${nativeAmount.symbol}${nativeAmount.usd ? ` (${nativeAmount.usd})` : ''}`) : ''}${nativeAmount && nativeFee ? '  ' : ''}${nativeFee ? uiText("fee: {{amount}}", { amount: `${nativeFee.amount} ${chainSymbol}${nativeFee.usd ? ` (${nativeFee.usd})` : ''}` }) : ''}`
      : null

  return (
    <Box
      bg="rgba(var(--tint),0.03)"
      border="1px solid"
      borderColor={isUnconfirmed ? 'rgba(229,62,62,0.3)' : 'rgba(var(--tint),0.06)'}
      borderRadius="lg" px="3" py="2.5"
      cursor="pointer"
      _hover={{ bg: "rgba(var(--tint),0.06)", borderColor: 'rgba(var(--cyan-rgb),0.25)' }}
      transition="all 0.15s"
      onClick={() => onSelect(activity)}
    >
      <Flex justify="space-between" align="flex-start" gap="2">
        <HStack gap="2" minW="0" flex="1" align="flex-start">
          {chainDef ? (
            <ChainImage src={caipToIcon(chainDef.caip)} w="16px" h="16px" mt="1px" borderRadius="full" flexShrink={0}
              fallback={<Box w="16px" h="16px" mt="1px" borderRadius="full" bg={chainDef.color} flexShrink={0} />}
            />
          ) : (
            <Box w="16px" h="16px" mt="1px" borderRadius="full" bg="whiteAlpha.200" flexShrink={0} />
          )}
          <Box minW="0" flex="1">
            <HStack gap="1.5" minW="0">
              <Text fontSize="xs" fontWeight="700" color="var(--text-0)" truncate>{chainLabel}</Text>
              <Box px="1.5" py="0.5" borderRadius="sm" fontSize="2xs" lineHeight="1" fontWeight="700" bg={`color-mix(in srgb, ${typeConf.color} 13.3%, transparent)`} color={typeConf.color} flexShrink={0}>{typeLabel(activity.type, uiText)}</Box>
              {activity.source === 'api' && (
                <Box px="1.5" py="0.5" borderRadius="sm" fontSize="2xs" lineHeight="1" fontWeight="700" bg="rgba(130,71,229,0.15)" color="#8247E5" flexShrink={0}>API</Box>
              )}
            </HStack>
            <TransferLines activity={activity} prices={nativePrices} />
            {amountLine && <Text fontSize="2xs" color="whiteAlpha.500" mt="0.5" truncate>{amountLine}</Text>}
          </Box>
        </HStack>
        <VStack gap="0.5" align="flex-end" flexShrink={0}>
          {activity.type === 'swap' && activity.swapStatus ? (
            <SwapStatusBadge status={activity.swapStatus} />
          ) : activity.status === 'not_sent' ? <NotSentBadge /> : (
            <ConfBadge confirmations={activity.confirmations} chain={chainSymbol} />
          )}
          <Text fontSize="2xs" color="whiteAlpha.300">{timeAgo(activity.createdAt)}</Text>
        </VStack>
      </Flex>
      <Flex justify="space-between" align="center" gap="2" mt="1.5">
        {activity.txid ? (
          <Text flex="1" minW="0" fontSize="2xs" color="whiteAlpha.600" fontFamily="mono" cursor="pointer" wordBreak="break-all" _hover={{ color: "var(--teal)" }} onClick={(e) => { e.stopPropagation(); handleCopy(activity.txid!) }} title={copied ? uiText("Copied!") : uiText("Click to copy")}>
            {copied ? uiText("Copied!") : activity.txid}
          </Text>
        ) : (
          <Text flex="1" minW="0" fontSize="2xs" color="whiteAlpha.400" fontStyle="italic">{uiText("no txid")}</Text>
        )}
        <HStack gap="2" flexShrink={0}>
          {activity.blockHeight ? <Text fontSize="9px" color="whiteAlpha.200" fontFamily="mono">{uiText("blk")}{" "}{activity.blockHeight}</Text> : null}
          {explorerUrl && <Text as="button" fontSize="2xs" color="whiteAlpha.400" _hover={{ color: "var(--teal)" }} onClick={(e) => { e.stopPropagation(); rpcRequest('openUrl', { url: explorerUrl }) }}>{uiText("Explorer")}</Text>}
        </HStack>
      </Flex>
    </Box>
  )
}

export function ActivityTableRow({ activity, onSelect, nativePrices }: { activity: RecentActivity; onSelect: (a: RecentActivity) => void; nativePrices: Record<string, number> }) {
  const uiText = useUiTranslation()

  const typeConf = TYPE_CONFIG[activity.type] || TYPE_CONFIG.sign
  const chainDef = CHAINS.find(c => activity.chainId && c.id === activity.chainId) || CHAINS.find(c => c.symbol === activity.chain || c.id === activity.chain)
  const chainSymbol = chainDef?.symbol || activity.chain
  const nativePrice = chainDef ? nativePrices[chainDef.id] : undefined
  const explorerUrl = activityExplorerUrl(activity.chainId || activity.chain, activity.txid)
  const nativeAmount = activityAmount(activity, chainDef, nativePrices, chainDef?.id)
  const nativeFee = formatNativeValue(activity.fee, chainDef, activity.source, nativePrice)
  const amountLine = activity.type === 'swap' && (activity.amount || activity.outAmount)
    ? `${activity.amount ? `${activity.amount} ${activity.asset || activity.chain}` : ''}${activity.amount || activity.outAmount ? ' → ' : ''}${activity.outAmount ? `${activity.swapStatus === 'completed' ? '' : '~'}${activity.outAmount} ${activity.outAsset || ''}` : activity.outAsset || '?'}`
    : nativeAmount || nativeFee
      ? `${nativeAmount ? ('token' in nativeAmount ? (activity.asset || uiText("Token transfer")) : `${nativeAmount.amount} ${nativeAmount.symbol}${nativeAmount.usd ? ` (${nativeAmount.usd})` : ''}`) : ''}${nativeAmount && nativeFee ? '  ' : ''}${nativeFee ? uiText("fee: {{amount}}", { amount: `${nativeFee.amount} ${chainSymbol}${nativeFee.usd ? ` (${nativeFee.usd})` : ''}` }) : ''}`
      : (activity.txid ? activity.txid : null)

  return (
    <Flex
      align="center" gap="2" px="3" py="1.5"
      cursor="pointer"
      _hover={{ bg: 'rgba(var(--tint),0.04)' }}
      transition="background 0.1s"
      onClick={() => onSelect(activity)}
    >
      {chainDef ? (
        <ChainImage src={caipToIcon(chainDef.caip)} w="18px" h="18px" borderRadius="full" flexShrink={0}
          fallback={<Box w="18px" h="18px" borderRadius="full" bg={chainDef.color} flexShrink={0} />}
        />
      ) : (
        <Box w="18px" h="18px" borderRadius="full" bg="whiteAlpha.200" flexShrink={0} />
      )}
      <HStack gap="1.5" w="170px" flexShrink={0} minW="0">
        <Text fontSize="xs" fontWeight="600" color="var(--text-0)" truncate>{activityAssetLabel(activity, chainDef, uiText("Token transfer"))}</Text>
        <Box px="1.5" py="0.5" borderRadius="sm" fontSize="2xs" lineHeight="1" fontWeight="700" bg={`color-mix(in srgb, ${typeConf.color} 13.3%, transparent)`} color={typeConf.color} flexShrink={0}>{typeLabel(activity.type, uiText)}</Box>
      </HStack>
      <Box flex="1" minW="0"><TransferLines activity={activity} prices={nativePrices} />
      <Text fontSize="xs" color="whiteAlpha.500" truncate minW="0" fontFamily={amountLine && activity.txid && !nativeAmount ? 'mono' : undefined}>
        {amountLine || '—'}
      </Text></Box>
      <Box flexShrink={0} w="90px" display="flex" justifyContent="flex-end">
        {activity.type === 'swap' && activity.swapStatus ? (
          <SwapStatusBadge status={activity.swapStatus} />
        ) : activity.status === 'not_sent' ? <NotSentBadge /> : (
          <ConfBadge confirmations={activity.confirmations} chain={chainSymbol} />
        )}
      </Box>
      <Text fontSize="2xs" color="whiteAlpha.300" flexShrink={0} minW="50px" whiteSpace="nowrap" textAlign="right">{timeAgo(activity.createdAt)}</Text>
      {explorerUrl ? (
        <Text as="button" fontSize="2xs" color="whiteAlpha.400" _hover={{ color: 'var(--teal)' }} flexShrink={0} minW="50px" whiteSpace="nowrap" textAlign="right"
          onClick={e => { e.stopPropagation(); rpcRequest('openUrl', { url: explorerUrl }).catch(() => {}) }}>{uiText("Explorer")}</Text>
      ) : (
        <Box w="50px" flexShrink={0} />
      )}
    </Flex>
  )
}

export function ActivityTable({ activities, nativePrices, onSelect }: { activities: RecentActivity[]; nativePrices: Record<string, number>; onSelect: (a: RecentActivity) => void }) {
  const uiText = useUiTranslation()

  return (
    <Box border="1px solid" borderColor="rgba(var(--tint),0.08)" borderRadius="lg" overflow="hidden">
      <Flex align="center" gap="2" px="3" py="1.5" borderBottom="1px solid" borderColor="rgba(var(--tint),0.08)" bg="rgba(var(--tint),0.02)">
        <Box w="18px" flexShrink={0} />
        <Text fontSize="9px" fontWeight="700" color="whiteAlpha.400" textTransform="uppercase" letterSpacing="0.12em" w="170px" flexShrink={0}>{uiText("Asset")}</Text>
        <Text fontSize="9px" fontWeight="700" color="whiteAlpha.400" textTransform="uppercase" letterSpacing="0.12em" flex="1">{uiText("Amount")}</Text>
        <Text fontSize="9px" fontWeight="700" color="whiteAlpha.400" textTransform="uppercase" letterSpacing="0.12em" w="90px" textAlign="right">{uiText("Status")}</Text>
        <Text fontSize="9px" fontWeight="700" color="whiteAlpha.400" textTransform="uppercase" letterSpacing="0.12em" w="50px" textAlign="right">{uiText("Time")}</Text>
        <Box w="50px" flexShrink={0} />
      </Flex>
      {activities.map((a, i) => (
        <Box key={a.id} borderBottom={i < activities.length - 1 ? '1px solid' : undefined} borderColor="rgba(var(--tint),0.06)">
          <ActivityTableRow activity={a} nativePrices={nativePrices} onSelect={onSelect} />
        </Box>
      ))}
    </Box>
  )
}

export function SwapRow({ swap, onSelect }: { swap: PendingSwap; onSelect: (s: PendingSwap) => void }) {
  const uiText = useUiTranslation()

  const settlementVerified = isSwapFullySettled({ status: swap.status, integration: swap.integration, swapper: swap.swapper,
    payouts: swap.payouts, receivedOutput: swap.receivedOutput, minimumOutput: swap.minimumOutput })
  const displayStatus = swap.status === 'completed' && !settlementVerified ? 'output_confirming' : swap.status
  const [copied, setCopied] = useState(false)
  const handleCopy = (text: string) => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  // Tickers are not network identities (ETH and USDC exist on many chains).
  // Persisted swaps carry the Vault source-chain ID; unknown/legacy identities
  // stay unlinked rather than opening an unrelated chain's explorer.
  const explorerUrl = swap.fromChainId && swap.txid ? getExplorerTxUrl(swap.fromChainId, swap.txid) : null
  const amountLine = swap.fromAmount
    ? `${swap.fromAmount} ${swap.fromSymbol}${swap.expectedOutput ? ` \u2192 ${swap.expectedOutput} ${swap.toSymbol}` : ''}`
    : null

  return (
    <Box bg="rgba(var(--tint),0.03)" border="1px solid" borderColor="rgba(var(--tint),0.06)" borderRadius="lg" px="3" py="2.5"
      cursor="pointer"
      _hover={{ bg: "rgba(var(--tint),0.06)", borderColor: 'rgba(var(--cyan-rgb),0.25)' }}
      transition="all 0.15s"
      onClick={() => onSelect(swap)}
    >
      <Flex justify="space-between" align="flex-start" gap="2">
        <Box minW="0" flex="1">
          <HStack gap="1.5" minW="0">
            <Text fontSize="xs" fontWeight="700" color="var(--text-0)" truncate>{swap.fromSymbol} {'\u2192'} {swap.toSymbol}</Text>
            <Box px="1.5" py="0.5" borderRadius="sm" fontSize="2xs" lineHeight="1" fontWeight="700" bg="rgba(247,147,26,0.15)" color="var(--bitcoin)" flexShrink={0}>{uiText("Swap")}</Box>
          </HStack>
          {amountLine && <Text fontSize="2xs" color="whiteAlpha.500" mt="0.5" truncate>{amountLine}</Text>}
        </Box>
        <VStack gap="0.5" align="flex-end" flexShrink={0}>
          <SwapStatusBadge status={displayStatus} />
          <Text fontSize="2xs" color="whiteAlpha.300">{timeAgo(swap.createdAt)}</Text>
        </VStack>
      </Flex>
      <Flex justify="space-between" align="center" gap="2" mt="1.5">
        <Text flex="1" minW="0" fontSize="2xs" color="whiteAlpha.600" fontFamily="mono" cursor="pointer" wordBreak="break-all" _hover={{ color: "var(--teal)" }} onClick={(e) => { e.stopPropagation(); handleCopy(swap.txid) }} title={copied ? uiText("Copied!") : uiText("Click to copy")}>
          {copied ? uiText("Copied!") : swap.txid}
        </Text>
        <HStack gap="2" flexShrink={0}>
          {explorerUrl && <Text as="button" fontSize="2xs" color="whiteAlpha.400" _hover={{ color: "var(--teal)" }} onClick={(e) => { e.stopPropagation(); rpcRequest('openUrl', { url: explorerUrl }) }}>{uiText("Explorer")}</Text>}
        </HStack>
      </Flex>
    </Box>
  )
}

/** Refresh/scan icon SVG */
const RefreshIcon = ({ spinning }: { spinning?: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={spinning ? { animation: 'spin 1s linear infinite' } : {}}>
    <path d="M13.65 2.35A7.96 7.96 0 0 0 8 0C3.58 0 0 3.58 0 8s3.58 8 8 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 8 14 6 6 0 1 1 8 2c1.66 0 3.14.69 4.22 1.78L9 7h7V0l-2.35 2.35z" fill="currentColor" />
  </svg>
)

type ChainOption = { id: string; symbol: string; coin: string; caip: string; networkId: string; color: string; balanceUsd: number }

/** Custom dropdown with chain logos */
function NetworkSelector({ chainOptions, selectedChain, selectedDef, scanning, scanResult, onSelect, onScan }: {
  chainOptions: ChainOption[]
  selectedChain: string
  selectedDef: ReturnType<typeof CHAINS['find']>
  scanning: boolean
  scanResult: RescanSummary | null
  onSelect: (id: string) => void
  onScan: () => void
}) {
  const uiText = useUiTranslation()

  const [dropdownOpen, setDropdownOpen] = useState(false)

  return (
    <Flex px="3" pb="2.5" gap="2" align="center" flexShrink={0} position="relative">
      {/* Trigger */}
      <Flex
        flex="1" align="center" gap="2" cursor="pointer"
        bg="rgba(var(--tint),0.05)" border="1px solid" borderColor={dropdownOpen ? 'rgba(var(--cyan-rgb),0.4)' : 'rgba(var(--tint),0.1)'}
        borderRadius="lg" px="3" py="1.5"
        _hover={{ borderColor: 'rgba(var(--cyan-rgb),0.3)' }}
        transition="border-color 0.15s"
        onClick={() => setDropdownOpen(!dropdownOpen)}
      >
        {selectedDef ? (
          <ChainImage src={caipToIcon(selectedDef.caip)} w="18px" h="18px" borderRadius="full" flexShrink={0}
            fallback={<Box w="18px" h="18px" borderRadius="full" bg={selectedDef.color} flexShrink={0} />}
          />
        ) : (
          <Box w="18px" h="18px" borderRadius="full" bg="whiteAlpha.200" display="flex" alignItems="center" justifyContent="center" flexShrink={0}>
            <Text fontSize="9px" color="whiteAlpha.600" fontWeight="700">*</Text>
          </Box>
        )}
        <Text flex="1" fontSize="xs" fontWeight="600" color="var(--text-0)" truncate>
          {selectedDef ? `${selectedDef.coin} (${selectedDef.symbol})` : uiText("All Networks")}
        </Text>
        {selectedDef && <Text fontSize="9px" color="whiteAlpha.300" flexShrink={0} truncate maxW="100px" fontFamily="mono">{selectedDef.networkId}</Text>}
        <Text fontSize="2xs" color="whiteAlpha.400" flexShrink={0}>{dropdownOpen ? '\u25B2' : '\u25BC'}</Text>
      </Flex>

      {/* Refresh icon — disabled when "All" is selected */}
      <Box
        as="button"
        display="flex" alignItems="center" justifyContent="center"
        w="34px" h="34px" borderRadius="lg" flexShrink={0}
        bg={scanning ? 'rgba(var(--tint),0.03)' : !selectedChain ? 'rgba(var(--tint),0.03)' : 'rgba(var(--cyan-rgb),0.12)'}
        border="1px solid"
        borderColor={scanning || !selectedChain ? 'rgba(var(--tint),0.05)' : 'rgba(var(--cyan-rgb),0.3)'}
        color={scanning || !selectedChain ? 'whiteAlpha.300' : 'var(--cyan)'}
        cursor={scanning || !selectedChain ? 'not-allowed' : 'pointer'}
        opacity={!selectedChain ? 0.3 : 1}
        _hover={scanning || !selectedChain ? {} : { bg: 'rgba(var(--cyan-rgb),0.2)' }}
        transition="all 0.15s"
        onClick={onScan}
        title={!selectedChain ? uiText("Select a chain to scan") : scanning ? uiText("Scanning…") : uiText("Scan {{symbol}} history", { symbol: selectedDef?.symbol || '' })}
      >
        <RefreshIcon spinning={scanning} />
      </Box>

      {/* Scan result */}
      {scanResult && (
        <Text data-rescan-result={scanResult.tone} fontSize="2xs" flexShrink={0} color={scanResult.tone === 'new' ? 'var(--cyan)' : scanResult.tone === 'idle' ? 'whiteAlpha.500' : 'var(--red-3)'}>
          {scanResult.text}
        </Text>
      )}

      {/* Dropdown list */}
      {dropdownOpen && (
        <>
          {/* Click-away */}
          <Box position="fixed" inset="0" zIndex={0} onClick={() => setDropdownOpen(false)} />
          <Box
            position="absolute" top="100%" left="16px" right="60px"
            mt="2px" zIndex={1}
            bg="kk.bg" border="1px solid" borderColor="rgba(var(--cyan-rgb),0.3)"
            borderRadius="lg" overflow="hidden"
            boxShadow="0 8px 24px rgba(0,0,0,calc(0.5 * var(--shade)))"
          >
            <Box maxH="180px" overflowY="auto" py="1">
              {/* "All" option */}
              <Flex
                align="center" gap="2" px="3" py="1.5"
                cursor="pointer"
                bg={!selectedChain ? 'rgba(var(--cyan-rgb),0.1)' : 'transparent'}
                _hover={{ bg: 'rgba(var(--tint),0.06)' }}
                transition="background 0.1s"
                onClick={() => { onSelect(''); setDropdownOpen(false) }}
              >
                <Box w="18px" h="18px" borderRadius="full" bg="whiteAlpha.200" display="flex" alignItems="center" justifyContent="center" flexShrink={0}>
                  <Text fontSize="9px" color="whiteAlpha.600" fontWeight="700">*</Text>
                </Box>
                <Text fontSize="xs" fontWeight="600" color="var(--text-0)">{uiText("All")}</Text>
                <Text fontSize="2xs" color="whiteAlpha.400" flex="1">{uiText("All Networks")}</Text>
                {!selectedChain && <Text fontSize="2xs" color="var(--teal)">{'\u2713'}</Text>}
              </Flex>
              {chainOptions.map(c => (
                <Flex
                  key={c.id}
                  align="center" gap="2" px="3" py="1.5"
                  cursor="pointer"
                  bg={selectedChain === c.id ? 'rgba(var(--cyan-rgb),0.1)' : 'transparent'}
                  _hover={{ bg: 'rgba(var(--tint),0.06)' }}
                  transition="background 0.1s"
                  onClick={() => { onSelect(c.id); setDropdownOpen(false) }}
                >
                  <ChainImage src={caipToIcon(c.caip)} w="18px" h="18px" borderRadius="full" flexShrink={0}
                    fallback={<Box w="18px" h="18px" borderRadius="full" bg={c.color} flexShrink={0} />}
                  />
                  <Text fontSize="xs" fontWeight="600" color="var(--text-0)">{c.symbol}</Text>
                  <Text fontSize="2xs" color="whiteAlpha.400" flex="1" truncate>{c.coin}</Text>
                  <Text fontSize="9px" color="whiteAlpha.200" flexShrink={0} truncate maxW="90px" fontFamily="mono">{c.networkId}</Text>
                  {selectedChain === c.id && <Text fontSize="2xs" color="var(--teal)">{'\u2713'}</Text>}
                </Flex>
              ))}
            </Box>
          </Box>
        </>
      )}
    </Flex>
  )
}

export function ActivityPanel({ open, onClose, activities, pendingSwaps, onRefresh, onResumeSwap, onOpenFullPage }: ActivityPanelProps) {
  const uiText = useUiTranslation()

  const [tab, setTab] = useState<'activity' | 'swaps'>('activity')
  const [selectedChain, setSelectedChain] = useState<string>('')
  const [scanning, setScanning] = useState(false)
  const [scanResult, setScanResult] = useState<RescanSummary | null>(null)
  const [availableChains, setAvailableChains] = useState<ChainBalance[]>([])
  const [selectedDetail, setSelectedDetail] = useState<TxDetail | null>(null)

  // Load chains that have balances
  useEffect(() => {
    if (!open) return
    rpcRequest<{ balances: ChainBalance[]; updatedAt: number } | null>('getCachedBalances')
      .then(result => {
        if (result?.balances) {
          setAvailableChains(result.balances)
        }
      })
      .catch(() => {})
  }, [open])

  const chainMap = useMemo(() => new Map(CHAINS.map(c => [c.id, c])), [])
  const chainOptions = useMemo(() => {
    return availableChains
      .map(b => {
        const def = chainMap.get(b.chainId)
        if (!def) return null
        return { id: def.id, symbol: def.symbol, coin: def.coin, caip: def.caip, networkId: def.networkId, color: def.color, balanceUsd: b.balanceUsd }
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => b.balanceUsd - a.balanceUsd)
  }, [availableChains, chainMap])
  const nativePrices = useMemo(() => nativePriceByChain(availableChains), [availableChains])

  const selectedDef = useMemo(() => CHAINS.find(c => c.id === selectedChain), [selectedChain])

  // Filter activities to selected chain (empty = all)
  const filteredActivities = useMemo(() => {
    const next = selectedDef
      ? activities.filter(a => a.chainId ? a.chainId === selectedDef.id : (a.chain === selectedDef.symbol || a.chain === selectedDef.id))
      : activities
    return recentFirst(next)
  }, [activities, selectedDef])

  const activeSwaps = useMemo(() =>
    recentFirst(pendingSwaps.filter(s => s.status !== 'completed' && s.status !== 'failed' && s.status !== 'refunded')),
    [pendingSwaps]
  )

  const filteredSwaps = useMemo(() => {
    const next = selectedDef
      ? activeSwaps.filter(s => s.fromSymbol === selectedDef.symbol || s.toSymbol === selectedDef.symbol || s.fromChainId === selectedDef.id || s.toChainId === selectedDef.id)
      : activeSwaps
    return recentFirst(next)
  }, [activeSwaps, selectedDef])

  // Hide any row for a swap's deposit tx (the swap row itself, or a hidden
  // session's scanned "send") only while its live SwapRow is actually rendered.
  // Terminal swaps stay in pendingSwaps all session; suppressing against those
  // made completed swaps vanish from History.
  const nonSwapActivities = useMemo(() => {
    const renderedSwapTxids = new Set(filteredSwaps.map(s => s.txid))
    return recentFirst(filteredActivities.filter(a => !(a.txid && renderedSwapTxids.has(a.txid))))
  }, [filteredActivities, filteredSwaps])

  const activityTimeline = useMemo<ActivityTimelineItem[]>(() => {
    return recentFirst([
      ...filteredSwaps.map(swap => ({ kind: 'swap' as const, id: `swap-${swap.txid}`, createdAt: swap.createdAt, swap })),
      ...nonSwapActivities.map(activity => ({ kind: 'activity' as const, id: `activity-${activity.id}`, createdAt: activity.createdAt, activity })),
    ])
  }, [filteredSwaps, nonSwapActivities])

  const recentPendingSwaps = useMemo(() => recentFirst(pendingSwaps), [pendingSwaps])

  const fetchingSwapRef = useRef(false)
  const scanningRef = useRef(false)
  const handleScan = useCallback(async () => {
    if (!selectedChain || scanningRef.current) return
    scanningRef.current = true
    setScanning(true)
    setScanResult(null)
    try {
      const outcome = await scanOutcome(() => rpcRequest<{ count: number; skipped?: boolean }>('scanChainHistory', { chainId: selectedChain }, 60000))
      const summary = summarizeRescan([outcome], i18n.t)
      setScanResult(summary)
      if (summary.tone !== 'error') onRefresh()
    } finally {
      scanningRef.current = false
      setScanning(false)
    }
  }, [selectedChain, onRefresh])

  useEffect(() => { setScanResult(null) }, [selectedChain])

  if (!open) return null

  return (
    <>
      <style>{`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes kkTxDetailFadeIn { from { opacity: 0; transform: scale(0.96) translateY(8px); } to { opacity: 1; transform: scale(1) translateY(0); } }
      `}</style>
      <Box position="fixed" inset="0" bg="blackAlpha.600" zIndex={Z.drawerBackdrop} onClick={onClose} />

      <Box
        position="fixed" bottom="0" right="0"
        w="min(100vw, 430px)" h="min(72vh, 680px)" maxH="calc(100vh - 20px)"
        bg="kk.bg" border="1px solid" borderColor="kk.border" borderTopLeftRadius="xl"
        zIndex={Z.drawerPanel} display="flex" flexDirection="column" overflow="hidden"
      >
        {/* Header */}
        <Flex px="4" pt="4" pb="2" justify="space-between" align="center" flexShrink={0}>
          <HStack gap="3">
            <Text fontSize="sm" fontWeight="700" color="var(--text-0)">{uiText("Recent Activity")}</Text>
            <DocsLink href={DOCS_LINKS.activity} />
          </HStack>
          <HStack gap="2">
            {onOpenFullPage && (
              <Text
                as="button" fontSize="xs" color="var(--teal)" fontWeight="600"
                _hover={{ opacity: 0.75 }} transition="opacity 0.15s"
                onClick={() => { onClose(); onOpenFullPage() }}
                display="flex" alignItems="center" gap="1"
              >{uiText("Full page")}<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12h14M12 5l7 7-7 7"/>
                </svg>
              </Text>
            )}
            <Text as="button" fontSize="sm" color="whiteAlpha.500" _hover={{ color: "var(--text-0)" }} onClick={onClose} fontWeight="600">{uiText("×")}</Text>
          </HStack>
        </Flex>

        {/* Tabs */}
        <Flex px="4" pb="2" gap="3" flexShrink={0}>
          <Text
            as="button" fontSize="xs"
            fontWeight={tab === 'activity' ? '700' : '500'}
            color={tab === 'activity' ? 'var(--cyan)' : 'whiteAlpha.500'}
            borderBottom={tab === 'activity' ? '2px solid var(--cyan)' : '2px solid transparent'}
            pb="1" onClick={() => setTab('activity')}
          >{uiText("History")}</Text>
          {pendingSwaps.length > 0 && (
            <Text
              as="button" fontSize="xs"
              fontWeight={tab === 'swaps' ? '700' : '500'}
              color={tab === 'swaps' ? 'var(--bitcoin)' : 'whiteAlpha.500'}
              borderBottom={tab === 'swaps' ? '2px solid var(--bitcoin)' : '2px solid transparent'}
              pb="1" onClick={() => setTab('swaps')}
            >{uiText("Swaps ({{count}})", { count: pendingSwaps.length })}
            </Text>
          )}
        </Flex>

        {/* Network selector + refresh */}
        {tab === 'activity' && (
          <NetworkSelector
            chainOptions={chainOptions}
            selectedChain={selectedChain}
            selectedDef={selectedDef}
            scanning={scanning}
            scanResult={scanResult}
            onSelect={setSelectedChain}
            onScan={handleScan}
          />
        )}

        {/* Content */}
        <Box flex="1" overflowY="auto" px="3" pb="3">
          <VStack gap="1.5" align="stretch">
            {tab === 'activity' && (
              <>
                {activityTimeline.map(item => item.kind === 'swap' ? (
                  <SwapRow key={item.id} swap={item.swap} onSelect={s => onResumeSwap ? onResumeSwap(s) : setSelectedDetail({ kind: 'swap', swap: s })} />
                ) : (
                  <ActivityRow key={item.id} activity={item.activity} nativePrices={nativePrices} onSelect={a => {
                    if (a.type === 'swap' && a.txid && onResumeSwap) {
                      if (fetchingSwapRef.current) return
                      fetchingSwapRef.current = true
                      rpcRequest<PendingSwap | null>('getSwapByTxid', { txid: a.txid })
                        .then(swap => { if (swap) onResumeSwap(swap); else setSelectedDetail({ kind: 'activity', activity: a }) })
                        .catch(() => setSelectedDetail({ kind: 'activity', activity: a }))
                        .finally(() => { fetchingSwapRef.current = false })
                    } else {
                      setSelectedDetail({ kind: 'activity', activity: a })
                    }
                  }} />
                ))}
                {activityTimeline.length === 0 && (
                  <Text fontSize="xs" color="whiteAlpha.400" textAlign="center" py="8">
                    {selectedDef ? uiText("No indexed {{symbol}} activity. Refresh to scan.", { symbol: selectedDef.symbol }) : uiText("No indexed activity loaded. Choose a network to scan.")}
                  </Text>
                )}
              </>
            )}
            {tab === 'swaps' && (
              <>
                {recentPendingSwaps.map(swap => (
                  <SwapRow key={`swap-${swap.txid}`} swap={swap} onSelect={s => onResumeSwap ? onResumeSwap(s) : setSelectedDetail({ kind: 'swap', swap: s })} />
                ))}
                {recentPendingSwaps.length === 0 && (
                  <Text fontSize="xs" color="whiteAlpha.400" textAlign="center" py="8">{uiText("No swaps")}</Text>
                )}
              </>
            )}
          </VStack>
        </Box>
      </Box>

      {/* TX Detail Dialog */}
      {selectedDetail && (
        <TxDetailDialog detail={selectedDetail} nativePrices={nativePrices} onClose={() => setSelectedDetail(null)} />
      )}
    </>
  )
}
