import { getNumberLocale } from "../lib/number-locale"
import { useUiTranslation } from "../i18n/ui"
import { useTranslation } from "react-i18next"
/**
 * AuditDialog — the "where's my money" recovery wizard.
 *
 * A large guided dialog (onboarding-wizard feel) in three acts:
 *   1. SCAN  — a brief, honest confidence beat. The backend audit is lazy
 *      (identity check + coverage classify, both fast), so this is intentionally
 *      minimal: verify the device, light up the chains, hand off to the walk.
 *      No fake multi-step "scanning Bitcoin paths…" — that work runs per page.
 *   2. WALK  — one chain per page. A coin-roll carousel pins the current chain;
 *      the body explains coverage and offers real recovery (sweep stranded BTC,
 *      track higher accounts, scan common/custom paths, support handoff).
 *   3. FINISH — a summary: total verified, what we recovered, per-chain status.
 *
 * Honest by construction: degraded/stale → "couldn't verify" (never "$0/clean");
 * single-address chains → "primary address only"; failed lookups → "couldn't
 * verify". Recovery is on-device; non-trackable finds route to a support handoff.
 */
import { useState, useEffect, useRef, useCallback } from "react"
import { Box, Flex, Text, Button, VStack, HStack, Spinner, Textarea, Image } from "@chakra-ui/react"
import { actionToneProps } from './ui/ActionButton'
import { rpcRequest, onRpcMessage } from "../lib/rpc"
import { Z } from "../lib/z-index"
import { ChainLogo } from "./ChainLogo"
import { getAssetIcon } from "../../shared/assetLookup"
import { AuditCustomPath } from "./AuditCustomPath"
import { AuditKnownPaths } from "./AuditKnownPaths"
import { AuditSweepButton } from "./AuditSweepButton"
import { AuditBtcDeep } from "./AuditBtcDeep"
import { AuditInspector } from "./AuditInspector"
import { DocsLink } from "./DocsLink"
import { DOCS_LINKS, watch } from "../../shared/docs-links"
import { auditTrackLevel, bitcoinAuditMatchesPortfolio, bitcoinAuditParent } from "../../shared/audit-recovery"
import { hasPathAccounts } from "../../shared/chain-accounts"
import type { ChainDef } from "../../shared/chains"
import type { AuditReport, AuditPortfolioSnapshot, AuditMode, AuditChainFinding, AuditDerivedAddress, BtcAccountSet, ChainBalance } from "../../shared/types"

const SUPPORT_URL = "https://support.keepkey.com"

/** Clipboard write that actually reports failure: async API first, hidden
 *  textarea + execCommand as the WKWebView fallback. */
async function copyTextRobust(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch { return false }
}

/** base64url-encode the audit payload for the support ?audit= GET param. */
function encodeAuditParam(payload: unknown): string {
  const json = JSON.stringify(payload)
  const b64 = btoa(unescape(encodeURIComponent(json)))
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function dedupXpubs(xpubs: Array<{ scriptType: string; xpub: string; pathStr: string }>) {
  const seen = new Set<string>()
  return xpubs.filter(x => x.xpub && !seen.has(x.xpub) && seen.add(x.xpub))
}

const ANIM = `
  @keyframes auditPulse { 0%,100% { box-shadow: 0 0 0 2px rgba(var(--gold-rgb),0.55); } 50% { box-shadow: 0 0 0 6px rgba(var(--gold-rgb),0.10); } }
  @keyframes auditGlow { 0%,100% { box-shadow: 0 0 14px rgba(var(--gold-rgb),0.18); } 50% { box-shadow: 0 0 34px rgba(var(--gold-rgb),0.45); } }
  @keyframes auditSonar { 0% { transform: scale(0.5); opacity: 0.7; } 100% { transform: scale(2.7); opacity: 0; } }
  @keyframes auditGold { 0%,100% { box-shadow: 0 0 24px rgba(var(--gold-rgb),0.24); } 50% { box-shadow: 0 0 50px rgba(var(--gold-rgb),0.5); } }
  @keyframes auditPop { 0% { opacity: 0; transform: scale(0.96) translateY(8px); } 60% { transform: scale(1.012) translateY(0); } 100% { opacity: 1; transform: scale(1); } }
  @keyframes auditRise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
`

function usd(n: number): string {
  return '$' + n.toLocaleString(getNumberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function scriptLabel(st: string): string {
  if (st === 'p2pkh') return 'Legacy'
  if (st === 'p2sh-p2wpkh') return 'SegWit'
  if (st === 'p2wpkh') return 'Native SegWit'
  if (st === 'p2tr') return 'Taproot'
  return st
}

const COVERAGE_PILL: Record<AuditChainFinding['coverage'], { label: string; color: string; bg: string; border: string }> = {
  'funded': { label: 'funded', color: 'var(--teal)', bg: 'rgba(var(--teal-rgb),0.12)', border: 'rgba(var(--teal-rgb),0.28)' },
  'empty-confirmed': { label: 'empty', color: 'var(--text-2)', bg: 'rgba(var(--tint),0.05)', border: 'rgba(var(--tint),0.10)' },
  'checked-shallow': { label: 'primary address only', color: 'var(--gold)', bg: 'rgba(var(--gold-rgb),0.12)', border: 'rgba(var(--gold-rgb),0.28)' },
  'unverified': { label: 'couldn’t verify', color: 'var(--rose)', bg: 'rgba(var(--rose-rgb),0.12)', border: 'rgba(var(--rose-rgb),0.28)' },
}

// Walk the chains people actually hold first — Bitcoin, then Ethereum, then the
// majors — so the audit front-loads what matters and leaves the long tail last.
// (Ordering only; every classified chain is still walked.)
const WALK_ORDER = [
  'bitcoin', 'ethereum', 'ripple', 'solana', 'dogecoin', 'litecoin', 'bitcoincash',
  'thorchain', 'cosmos', 'base', 'arbitrum', 'optimism', 'polygon', 'bsc',
  'avalanche', 'gnosis', 'osmosis', 'mayachain', 'dash', 'zcash', 'tron', 'ton',
  'digibyte', 'monad', 'hyperliquid', 'hive',
]
function walkRank(chainId: string): number {
  const i = WALK_ORDER.indexOf(chainId)
  return i === -1 ? WALK_ORDER.length : i
}

// Human-readable token amount — trims long decimal tails to 6 significant places.
function fmtAmt(s: string): string {
  const n = parseFloat(s)
  return Number.isFinite(n) ? n.toLocaleString(getNumberLocale(), { maximumFractionDigits: 8 }) : s
}

/** Split a CAIP-19 ("eip155:1/slip44:60") into its chain + asset halves. */
function parseCaip(caip: string): { chain: string; asset: string | null } {
  const slash = caip.indexOf('/')
  return slash === -1 ? { chain: caip, asset: null } : { chain: caip.slice(0, slash), asset: caip.slice(slash + 1) }
}

/** The full CAIP shown as a mono chip, with a tap-to-open "what's a CAIP?"
 *  popover that breaks it into its chain and asset halves. */
function CaipBadge({ caip }: { caip: string }) {
  const uiText = useUiTranslation()

  const [open, setOpen] = useState(false)
  const { chain, asset } = parseCaip(caip)
  return (
    <Box position="relative" display="inline-flex">
      <Flex as="button" align="center" gap="1.5" px="2" py="1px" borderRadius="full" bg="var(--ink-2)"
        border="1px solid" borderColor={open ? 'var(--gold)' : 'var(--line)'} _hover={{ borderColor: 'var(--gold)' }}
        onClick={() => setOpen(o => !o)}>
        <Text fontSize="11px" fontFamily="mono" color="var(--text-2)">{caip}</Text>
        <Box w="13px" h="13px" borderRadius="full" border="1px solid" borderColor="var(--text-3)" color="var(--text-3)"
          fontSize="9px" fontWeight="700" fontFamily="serif" lineHeight="1" display="flex" alignItems="center" justifyContent="center">i</Box>
      </Flex>
      {open && (
        <>
          <Box position="fixed" inset="0" zIndex={1} onClick={() => setOpen(false)} />
          <Box position="absolute" bottom="calc(100% + 9px)" left="50%" transform="translateX(-50%)" zIndex={2} w="320px"
            bg="var(--ink-4)" border="1px solid" borderColor="rgba(var(--gold-rgb),0.35)" borderRadius="14px" p="4" textAlign="left"
            boxShadow="0 16px 44px rgba(0,0,0,calc(0.55 * var(--shade)))">
            <Text fontSize="13px" fontWeight="700" color="var(--gold)" mb="1.5">{uiText("What’s a CAIP?")}</Text>
            <Text fontSize="12px" color="var(--text-1)" lineHeight="1.55" mb="3">{uiText("A Chain-Agnostic identifier — it names this asset the same way everywhere, so ETH on Ethereum is never confused with ETH on Arbitrum.")}</Text>
            <VStack gap="1.5" align="stretch" mb="3">
              <Flex justify="space-between" gap="3" align="center">
                <Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.06em">{uiText("chain")}</Text>
                <Text fontSize="11.5px" fontFamily="mono" color="var(--text-0)">{chain}</Text>
              </Flex>
              {asset && (
                <Flex justify="space-between" gap="3" align="center">
                  <Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.06em">{uiText("asset")}</Text>
                  <Text fontSize="11.5px" fontFamily="mono" color="var(--text-0)">{asset}</Text>
                </Flex>
              )}
            </VStack>
            <Text fontSize="11px" color="var(--text-3)" lineHeight="1.5">{uiText("KeepKey and Pioneer use CAIPs internally for every balance and address.")}</Text>
          </Box>
        </>
      )}
    </Box>
  )
}

function statusCopy(c: AuditChainFinding, levelScannable: boolean): string {
  switch (c.coverage) {
    case 'funded': return `Your ${c.symbol} is accounted for. If you expected more, scan deeper below — we’ll check every account.`
    case 'unverified': return `We couldn’t reach ${c.symbol}’s node just now — so we won’t pretend it’s empty. The number above may be incomplete. Confirm it before moving on.`
    case 'checked-shallow': return `We checked your main ${c.symbol} address. This chain can hold funds on accounts we can’t see automatically — look deeper if you expected more.`
    default: return levelScannable ? `Nothing on your main ${c.symbol} address — and the next few accounts are empty too. You’re all set here.` : `Nothing on your main ${c.symbol} address.`
  }
}
function finishStatus(c: AuditChainFinding): { label: string; color: string } {
  switch (c.coverage) {
    case 'funded': return { label: 'verified', color: 'var(--teal)' }
    case 'unverified': return { label: 'confirm in wallet', color: 'var(--rose)' }
    case 'checked-shallow': return { label: 'primary address', color: 'var(--gold)' }
    default: return { label: 'empty — confirmed', color: 'var(--text-2)' }
  }
}

type CoverageNote = 'outside' | 'unconfirmed'
/** English text of each coverage note, for the support report (always English). */
const COVERAGE_REPORT_TEXT: Record<CoverageNote, string> = {
  outside: "This address is outside the range the portfolio scans, so its coins aren’t counted or spendable from Send. Send the report to support.",
  unconfirmed: "Couldn’t confirm this address is counted in the portfolio. Run Audit again or send the report to support.",
}

interface Ladder {
  autoScanned: boolean
  autoScanning: boolean
  scanning: boolean
  scanned: AuditDerivedAddress[]
  nextLevel: number
  showCommon: boolean
  showCustom: boolean
  showEmpties: boolean
  customResults: AuditDerivedAddress[]
  extraFound: AuditDerivedAddress[]
  recovering: boolean
  recovered: string | null
  recoverErr: string | null
  /** Tracking worked and the balance matched, but the address may not be counted
   *  in the portfolio. Not a balance failure, so incomplete() ignores it. A code,
   *  not text: the screen translates it, the support report stays in English. */
  coverageNotes: Record<string, CoverageNote>
  showHandoff: boolean
  handoffNote: string
  scanErr: string | null
}

const EMPTY_LADDER: Ladder = {
  // showEmpties defaults true: the auto-scanned low accounts are shown as proof
  // we checked them, rather than hidden behind a "$0, all set" claim.
  autoScanned: false, autoScanning: false, scanning: false, scanned: [], nextLevel: 1,
  showCommon: false, showCustom: false, showEmpties: true, customResults: [], extraFound: [], recovering: false,
  recovered: null, recoverErr: null, coverageNotes: {}, showHandoff: false, handoffNote: '', scanErr: null,
}

interface AuditDialogProps {
  onClose: () => void
  snapshot: AuditPortfolioSnapshot
  isHidden: boolean
  chainCatalog: ChainDef[]
  chainAddresses: Record<string, string>
  onRecovered?: () => void
}

export function AuditDialog({ onClose, snapshot, isHidden, chainCatalog, chainAddresses, onRecovered }: AuditDialogProps) {
  const uiText = useUiTranslation()
  const { t: addressText } = useTranslation("addressbook")

  const [report, setReport] = useState<AuditReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [phase, setPhase] = useState<'scanning' | 'walkthrough' | 'finish'>('scanning')
  const [chainIdx, setChainIdx] = useState(0)
  const [ladders, setLadders] = useState<Record<string, Ladder>>({})

  const auditIdRef = useRef<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pollingRef = useRef(false)
  const unmountedRef = useRef(false)
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // One slow reveal-scroll per chain, the first time its auto-scan completes.
  const revealedChains = useRef(new Set<string>())

  const catalog = useRef(new Map<string, ChainDef>())
  catalog.current = new Map(chainCatalog.map(c => [c.id, c]))
  /** Every address of these coins can become a saved account, whatever its path. */
  const pathAccounts = (chain: AuditChainFinding) => { const coin = catalog.current.get(chain.chainId); return !!coin && hasPathAccounts(coin) }

  const stopPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
    pollingRef.current = false
  }, [])

  const start = useCallback(async (m: AuditMode) => {
    stopPoll()
    revealedChains.current.clear()
    setReport(null); setError(null); setStale(false); setPhase('scanning'); setChainIdx(0); setLadders({})
    try {
      const { auditId } = await rpcRequest<{ auditId: string }>('auditStart', { mode: m, snapshot: snapshotRef.current }, 60000)
      if (unmountedRef.current) return
      auditIdRef.current = auditId
      pollRef.current = setInterval(async () => {
        if (pollingRef.current) return
        pollingRef.current = true
        try {
          const r = await rpcRequest<AuditReport>('auditGetStatus', { auditId })
          if (auditId !== auditIdRef.current || unmountedRef.current) return
          setReport(r)
          // Do NOT auto-advance — the scan screen reveals "Walk me through it"
          // when complete and lets the user enter on their own beat.
          if (r.status !== 'running') stopPoll()
        } catch { /* transient */ }
        finally { pollingRef.current = false }
      }, 1500)
    } catch (e: any) { if (!unmountedRef.current) setError(e.message) }
  }, [stopPoll])

  useEffect(() => { start('light') }, [start])
  useEffect(() => () => { unmountedRef.current = true; stopPoll() }, [stopPoll])
  useEffect(() => onRpcMessage('wallet-data-purged', () => { setStale(true); stopPoll() }), [stopPoll])
  // needs_passphrase / other seed-context changes that invalidate this run without
  // a dashboard-wide purge — stop and show the re-run banner even if already complete.
  useEffect(() => onRpcMessage('audit-stale', () => { setStale(true); stopPoll() }), [stopPoll])

  const patchLadder = useCallback((chainId: string, patch: Partial<Ladder>) => {
    setLadders(prev => ({ ...prev, [chainId]: { ...(prev[chainId] || EMPTY_LADDER), ...patch } }))
  }, [])
  const pushCustom = useCallback((chainId: string, r: AuditDerivedAddress) => {
    setLadders(prev => {
      const cur = prev[chainId] || EMPTY_LADDER
      // Rechecking the same path after a retry or deposit replaces its old
      // result in both the list and the support report. Keep other scripts.
      const other = cur.customResults.filter(row => row.pathStr !== r.pathStr || row.scriptType !== r.scriptType)
      return { ...prev, [chainId]: { ...cur, customResults: [...other, r] } }
    })
  }, [])
  const pushExtra = useCallback((chainId: string, r: AuditDerivedAddress) => {
    setLadders(prev => { const cur = prev[chainId] || EMPTY_LADDER; return { ...prev, [chainId]: { ...cur, extraFound: [...cur.extraFound, r] } } })
  }, [])

  const busy = Object.values(ladders).some(l => l.scanning || l.recovering)
  const openUrl = (url: string) => rpcRequest('openUrl', { url }).catch(() => {})
  const scrollDown = useCallback(() => {
    requestAnimationFrame(() => { const el = scrollRef.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }) })
  }, [])
  const scrollTop = useCallback(() => {
    requestAnimationFrame(() => { const el = scrollRef.current; if (el) el.scrollTo({ top: 0 }) })
  }, [])
  // Slow, eased scroll to the bottom — for the "accounts loaded → reveal the
  // summary" moment. Browser smooth-scroll is too fast/fixed, so we animate
  // scrollTop ourselves (easeOutCubic) using rAF timestamps.
  const slowScrollToBottom = useCallback((duration = 1200) => {
    const el = scrollRef.current
    if (!el) return
    const startTop = el.scrollTop
    const dist = (el.scrollHeight - el.clientHeight) - startTop
    if (dist <= 4) return
    let t0: number | null = null
    const ease = (t: number) => 1 - Math.pow(1 - t, 3)
    const step = (ts: number) => {
      if (t0 == null) t0 = ts
      const p = Math.min((ts - t0) / duration, 1)
      el.scrollTop = startTop + dist * ease(p)
      if (p < 1) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, [])

  const walk = report ? [...report.chains].sort((a, b) => walkRank(a.chainId) - walkRank(b.chainId)) : []
  const current = walk[chainIdx]
  const ladder = current ? (ladders[current.chainId] || EMPTY_LADDER) : EMPTY_LADDER
  const currentDef = current ? catalog.current.get(current.chainId) : undefined
  // Single-address account scan (non-UTXO). UTXO altcoins use an xpub-based
  // per-account scan instead (BTC has its own deep scan). Either way the user
  // gets "accounts 1/2/3…" — accountScannable gates that whole affordance.
  const levelScannable = !!currentDef && currentDef.chainFamily !== 'utxo' && !['zcash-shielded', 'hive'].includes(currentDef.chainFamily)
  // All UTXO chains (incl. Bitcoin) use the xpub-based per-account scan.
  const utxoAccountScannable = !!currentDef && currentDef.chainFamily === 'utxo'
  const accountScannable = levelScannable || utxoAccountScannable
  const hasCommon = current?.family === 'evm' || current?.chainId === 'bitcoin' || current?.chainId === 'litecoin'

  const runScan = useCallback(async (chain: AuditChainFinding, fromLevel: number, count: number, markAuto: boolean) => {
    patchLadder(chain.chainId, markAuto ? { autoScanning: true, autoScanned: true, scanErr: null } : { scanning: true, scanErr: null })
    try {
      // UTXO altcoins: xpub-based per-account scan; everything else: single-address level scan.
      const { results } = chain.family === 'utxo'
        ? await rpcRequest<{ results: AuditDerivedAddress[] }>('auditScanUtxoAccounts', { chainId: chain.chainId, fromLevel, count }, 900000)
        : await rpcRequest<{ results: AuditDerivedAddress[] }>('auditScanLevels', { chainId: chain.chainId, fromLevel, count }, 900000)
      setLadders(prev => {
        const cur = prev[chain.chainId] || EMPTY_LADDER
        // Dedupe by account/index level so a re-run (or a double effect) never
        // shows the same account twice. Custom paths (level null) always append.
        const seen = new Set(cur.scanned.map(a => a.level).filter(l => l != null))
        const fresh = results.filter(r => r.level == null || !seen.has(r.level))
        return { ...prev, [chain.chainId]: { ...cur, scanning: false, autoScanning: false, scanned: [...cur.scanned, ...fresh], nextLevel: Math.max(cur.nextLevel, fromLevel + count) } }
      })
    } catch (e: any) {
      patchLadder(chain.chainId, markAuto ? { autoScanning: false, scanErr: e.message } : { scanning: false, scanErr: e.message })
    }
  }, [patchLadder])

  const handleClose = useCallback(() => {
    if (busy) return
    if (auditIdRef.current) rpcRequest('auditDismiss', { auditId: auditIdRef.current }).catch(() => {})
    onClose()
  }, [busy, onClose])

  // Auto-scan low accounts on arrival (read-only; does NOT block close). UTXO
  // chains cover accounts 0/1/2 (account 0 = the main wallet, verified directly
  // via its xpub); EVM/other start at index 1 (index 0 is the tracked primary).
  useEffect(() => {
    if (phase !== 'walkthrough' || !current || !accountScannable) return
    const l = ladders[current.chainId]
    if (l?.autoScanned || l?.autoScanning || l?.scanning) return
    const startLevel = current.family === 'utxo' ? 0 : 1
    const t = setTimeout(() => runScan(current, startLevel, 3, true), 450)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, current?.chainId, accountScannable])

  // Once a chain's auto-scan finishes, reveal the summary with a slow scroll to
  // the bottom — one time per chain (subsequent manual scans scroll on click).
  useEffect(() => {
    if (phase !== 'walkthrough' || !current || !accountScannable) return
    const l = ladders[current.chainId]
    const done = !!l?.autoScanned && !l.autoScanning && !l.scanning
    if (!done || revealedChains.current.has(current.chainId)) return
    revealedChains.current.add(current.chainId)
    const t = setTimeout(() => slowScrollToBottom(1300), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, current?.chainId, accountScannable, ladders[current?.chainId || '']?.autoScanned, ladders[current?.chainId || '']?.autoScanning, ladders[current?.chainId || '']?.scanning])

  const trackLevel = useCallback(async (chain: AuditChainFinding, level: number, finding: AuditDerivedAddress) => {
    patchLadder(chain.chainId, { recovering: true, recovered: null, recoverErr: null })
    try {
      if (chain.chainId === 'bitcoin') {
        const unverified = uiText("Couldn’t verify this account in the portfolio. Refresh and try again.")
        let set = await rpcRequest<BtcAccountSet>('getBtcAccounts')
        if (set.restoreIncomplete || !set.accounts.length) throw new Error(unverified)
        while (set.accounts.length <= level) {
          const previous = set.accounts.length
          set = await rpcRequest<BtcAccountSet>('addBtcAccount', undefined, 60000)
          if (set.restoreIncomplete || set.accounts.length <= previous) throw new Error(unverified)
        }
        // Track is a user action. The automatic Dashboard refresh is cache-only
        // and can be skipped. getBalance publishes both the chain and its accounts.
        const row = await rpcRequest<ChainBalance>('getBalance', { chainId: 'bitcoin', forceRefresh: true }, 90000)
        const current = await rpcRequest<BtcAccountSet>('getBtcAccounts')
        if (!bitcoinAuditMatchesPortfolio(finding, row, current)) throw new Error(unverified)
        const recovered = isHidden ? 'Tracking for this session.'
          : uiText("Portfolio refreshed for account #{{level}}. Branches checked: {{count}}.", { level, count: finding.xpubs!.length })
        patchLadder(chain.chainId, { recovering: false, recovered })
        return
      } else if (chain.family === 'evm') {
        await rpcRequest('addEvmAddressIndex', { index: level }, 60000)
      } else if (pathAccounts(chain)) {
        await rpcRequest('addChainAccount', { chainId: chain.chainId, path: finding.pathStr }, 120000)
        // Saved either way; its amount follows with the coin's next read if this one fails.
        await rpcRequest('getBalance', { chainId: chain.chainId, forceRefresh: true }, 90000).catch(() => {})
      } else if (chain.family === 'utxo') {
        if (isHidden || !auditIdRef.current) throw new Error(uiText("This account cannot be saved."))
        const find = finding.addressNList?.length && finding.scriptType
          ? { addressNList: finding.addressNList, scriptType: finding.scriptType }
          : undefined
        const { refreshed, covered } = await rpcRequest<{ refreshed?: Array<{ pathStr: string; scriptType: string; balance: string }> | null; covered?: boolean | null }>(
          'addUtxoAccount', { chainId: chain.chainId, level, auditId: auditIdRef.current, find }, 150000)
        if (!refreshed?.length) throw new Error(uiText("Couldn’t verify this account in the portfolio. Refresh and try again."))
        const mismatch = finding.xpubs?.some(x => x.balance != null && !refreshed.some(
          part => part.pathStr === x.pathStr && part.scriptType === x.scriptType && part.balance === x.balance))
        const branch = refreshed.find(part => part.scriptType === finding.scriptType && finding.pathStr.startsWith(part.pathStr + '/'))
        if (mismatch || (finding.addressNList && (!branch || Number(branch.balance) < Number(finding.native)))) {
          throw new Error(uiText("The refreshed portfolio differs from this scan. Run Audit again or send the report to support."))
        }
        if (find) {
          const key = finding.pathStr + ' ' + find.scriptType
          setLadders(prev => {
            const current = prev[chain.chainId] || EMPTY_LADDER
            const coverageNotes = { ...current.coverageNotes }
            if (covered === true) delete coverageNotes[key]
            else coverageNotes[key] = covered === false ? 'outside' : 'unconfirmed'
            return { ...prev, [chain.chainId]: { ...current, coverageNotes } }
          })
          if (covered !== true) {
            patchLadder(chain.chainId, { recovering: false, ...(covered === false && { showHandoff: true }) })
            if (covered === false) scrollDown()
            return
          }
        }
        // The backend already published the verified chain row to the Dashboard.
        patchLadder(chain.chainId, { recovering: false, recovered: uiText("Portfolio refreshed for account #{{level}}. Branches checked: {{count}}.", { level, count: refreshed.length }) })
        return
      }
      // Hidden-wallet tracking only lasts for the current session.
      const recovered = isHidden
        ? `Tracking for this session.`
        : `Added — it’ll show in your portfolio from now on.`
      patchLadder(chain.chainId, { recovering: false, recovered })
      onRecovered?.()
    } catch (e: any) { patchLadder(chain.chainId, { recovering: false, recoverErr: e.message }) }
  }, [isHidden, onRecovered, patchLadder, scrollDown, uiText])

  const buildHandoff = useCallback((chain: AuditChainFinding, l: Ladder, balanceUsd: number) => {
    const all = [...l.scanned, ...l.customResults, ...l.extraFound]
    const lines: string[] = []
    lines.push('KeepKey Desktop — Balance Audit handoff')
    lines.push(`Time: ${new Date().toISOString()}`)
    lines.push(`Chain: ${chain.symbol} (${chain.chainId})`)
    lines.push(`Dashboard balance: $${balanceUsd.toFixed(2)}`)
    if (l.handoffNote.trim()) lines.push(`User expected: ${l.handoffNote.trim()}`)
    for (const [key, note] of Object.entries(l.coverageNotes)) lines.push(`Coverage: ${COVERAGE_REPORT_TEXT[note]} (${key})`)
    lines.push('')
    lines.push('Addresses checked:')
    if (isHidden) lines.push('  [hidden wallet — addresses redacted]')
    for (const a of all) {
      const bal = a.balanceError ? '(unverified — balance check failed)' : `${a.native} ${a.symbol}${a.hasBalance ? ' (FUNDED)' : ''}`
      lines.push(isHidden || !a.address ? `  ${a.pathStr}: ${bal}` : `  ${a.pathStr}  ${a.address}  ${bal}`)
      for (const x of a.xpubs || []) {
        const amount = x.balance == null ? '(unverified)' : `${x.balance} ${a.symbol}`
        lines.push(`      ${scriptLabel(x.scriptType)} · ${x.pathStr}: ${amount}`)
      }
      for (const t of a.tokens || []) lines.push(`      + ${t.balance} ${t.symbol}${t.balanceUsd ? ` ($${t.balanceUsd.toFixed(2)})` : ''} (FUNDED)`)
    }
    if (!all.length) lines.push('  (none beyond the default address)')
    lines.push('')
    lines.push(`Support: ${SUPPORT_URL}`)

    // Structured payload for support.keepkey.com — carried in the ?audit= GET
    // param so the ticket auto-includes what was checked (see
    // docs/handoff-support-audit-get-param.md). Hidden wallets: no addresses,
    // no xpubs — path + balance shape only, same redaction as the text report.
    const xpubs = isHidden ? [] : dedupXpubs(all.flatMap(a => a.xpubs || []))
    const payload = {
      v: 1,
      time: new Date().toISOString(),
      chainId: chain.chainId,
      symbol: chain.symbol,
      dashboardUsd: Number(balanceUsd.toFixed(2)),
      expected: l.handoffNote.trim() || undefined,
      hidden: isHidden || undefined,
      results: all.map(a => ({
        path: a.pathStr,
        address: isHidden || !a.address ? undefined : a.address,
        branches: a.xpubs?.map(({ pathStr, scriptType, balance }) => ({ path: pathStr, scriptType, balance })),
        balance: a.native,
        symbol: a.symbol,
        funded: a.hasBalance || undefined,
        error: a.balanceError || undefined,
        tokens: a.tokens?.length ? a.tokens.map(t => ({ symbol: t.symbol, balance: t.balance, usd: t.balanceUsd })) : undefined,
      })),
      xpubs,
    }
    let chunk = encodeAuditParam(payload)
    if (chunk.length > 7000) {
      // URL-length guard: drop empty rows first, then tokens.
      chunk = encodeAuditParam({
        ...payload,
        results: payload.results.filter(r => r.funded || r.error).map(r => ({ ...r, tokens: undefined })),
        truncated: true,
      } as any)
    }
    return { text: lines.join('\n'), url: `${SUPPORT_URL}/?audit=${chunk}` }
  }, [isHidden])

  const [handoffCopied, setHandoffCopied] = useState(false)
  const copyHandoff = useCallback(async (chain: AuditChainFinding, l: Ladder, balanceUsd: number, openSupport: boolean) => {
    const { text, url } = buildHandoff(chain, l, balanceUsd)
    // Copy FIRST and await it — opening the browser steals focus, and a
    // focus-less clipboard write rejects (the old silent-failure bug).
    const ok = await copyTextRobust(`${text}\n${url}`)
    if (ok) { setHandoffCopied(true); setTimeout(() => setHandoffCopied(false), 2000) }
    if (openSupport) openUrl(url)
  }, [buildHandoff])

  // Navigation
  const goWalk = useCallback(() => { setPhase('walkthrough'); scrollTop() }, [scrollTop])
  const goChain = useCallback((i: number) => { setChainIdx(i); scrollTop() }, [scrollTop])
  const advance = useCallback(() => {
    if (chainIdx + 1 < walk.length) { setChainIdx(chainIdx + 1); scrollTop() }
    else setPhase('finish')
  }, [chainIdx, walk.length, scrollTop])

  const running = !report || report.status === 'running'
  const scanReady = !!report && report.status === 'complete'
  const finds = [...ladder.scanned, ...ladder.extraFound, ...ladder.customResults]
  // Keep account zero visible even when empty or unverified.
  const primaryFind = finds.find(a => a.level === 0)
  const fundedFinds = finds.filter(a => a.hasBalance && a.level !== 0)
  const errFinds = finds.filter(a => a.balanceError && a.level !== 0)
  const emptyFinds = finds.filter(a => !a.hasBalance && !a.balanceError && a.level !== 0)
  // A custom path may belong to an account already in the list. Count the
  // individual address checks separately from whole-account scans.
  const emptyAccounts = emptyFinds.filter(a => a.level != null && current?.family !== 'evm').length
  const emptyAddresses = emptyFinds.length - emptyAccounts
  const emptySummary = [
    emptyAccounts && `${emptyAccounts} ${emptyAccounts === 1 ? uiText("account") : uiText("accounts")}`,
    emptyAddresses && `${emptyAddresses} ${emptyAddresses === 1 ? uiText("address") : addressText("addressesLabel")}`,
  ].filter(Boolean).join(' · ')
  const checkedPrimary = finds.some(a => a.level === 0)
  const currentDef0 = currentDef
  const currentCaip = currentDef0?.caip
  const currentAddr = current ? chainAddresses[current.chainId] : undefined
  const explorerForCurrent = (currentAddr && currentDef0?.explorerAddressUrl) ? currentDef0.explorerAddressUrl.replace('{{address}}', currentAddr) : null
  const scanningNow = ladder.scanning || ladder.autoScanning

  // Constellation source — real chains if classified, else the enabled catalog.
  const constChains = report?.chains?.length
    ? report.chains.map(c => ({ chainId: c.chainId, symbol: c.symbol, caip: catalog.current.get(c.chainId)?.caip }))
    : chainCatalog.filter(c => !c.hidden).map(c => ({ chainId: c.id, symbol: c.symbol, caip: c.caip }))

  // Finish totals. NB: the sum includes chains we couldn't verify (degraded/
  // stale), so it's only labelled "verified" when none are unverified — otherwise
  // it's "Total balance" (honest: some figures may be incomplete).
  const incomplete = (l?: Ladder) => !!l && (l.autoScanning || l.scanning || !!l.scanErr || !!l.recoverErr
    || [...l.scanned, ...l.customResults, ...l.extraFound].some(a => a.balanceError))
  const anyUnverified = report?.anyUnverified || walk.some(c => incomplete(ladders[c.chainId]))
  const totalBalance = walk.reduce((t, c) => t + c.balanceUsd, 0)
  const recoveredCount = walk.filter(c => ladders[c.chainId]?.recovered).length

  const chip = {
    display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer',
    background: 'var(--ink-4)', border: '1px solid var(--line-2)', borderRadius: '10px',
    padding: '9px 15px', fontSize: '12.5px', color: 'var(--text-1)', whiteSpace: 'nowrap' as const,
  }
  const goldBtn = actionToneProps('primary')

  // UTXO per-account xpubs (one per script type) — shown as derivation proof.
  const XpubRows = ({ xpubs, gold, symbol }: { symbol: string; xpubs: NonNullable<AuditDerivedAddress['xpubs']>; gold?: boolean }) => (
    <VStack gap="1.5" align="stretch" mt="2" pt="2" borderTop="1px solid" borderColor={gold ? 'rgba(var(--gold-rgb),0.2)' : 'var(--line)'}>
      {xpubs.map((x, i) => (
        <Box key={i} minW="0">
          <Flex justify="space-between" gap="2" wrap="wrap">
            <Text fontSize="12px" color="var(--text-2)" fontWeight="600">{scriptLabel(x.scriptType)} · {x.pathStr}</Text>
            <Text fontSize="12px" color="var(--text-0)" fontFamily="mono">{x.balance == null ? uiText("unverified") : `${x.balance} ${symbol}`}</Text>
          </Flex>
          <Text fontSize="10px" color="var(--text-3)" fontFamily="mono" truncate title={x.xpub}>{x.xpub}</Text>
        </Box>
      ))}
    </VStack>
  )

  const AddrRow = ({ chain, a, gold }: { chain: AuditChainFinding; a: AuditDerivedAddress; gold?: boolean }) => {
    const uiText = useUiTranslation()

    // UTXO altcoins persist via the device-scoped pubkey cache, which deliberately
    // never holds hidden-wallet xpubs — so they're only trackable on the standard wallet.
    const target = (chain.chainId === 'bitcoin' && bitcoinAuditParent(a, ladder.scanned)) || a
    const trackAccount = auditTrackLevel(chain, target, isHidden)
    const canTrack = trackAccount != null || pathAccounts(chain)
    const displayLevel = a.level ?? trackAccount
    const fundedNoTrack = a.hasBalance && !canTrack
    const hasXpubs = !!a.xpubs?.length
    return (
      <Box bg={gold ? 'var(--ink-1)' : 'var(--ink-3)'} border="1px solid" borderColor={gold ? 'rgba(var(--gold-rgb),0.22)' : 'var(--line)'} borderRadius="12px" px="3.5" py="3">
        <Flex justify="space-between" align="center" gap="3">
          <Text fontSize="sm" color="var(--text-0)" whiteSpace="nowrap">{displayLevel != null ? (chain.family === 'evm' ? `Address #${displayLevel}` : `Account #${displayLevel}${hasXpubs ? ' · Combined total' : ''}`) : uiText("Custom path")}</Text>
          {a.balanceError
            ? <Text fontSize="sm" fontWeight="600" color="var(--rose)" whiteSpace="nowrap">{uiText("couldn’t verify")}</Text>
            : <Text fontSize="sm" fontWeight="700" whiteSpace="nowrap" color={parseFloat(a.native) > 0 ? 'var(--gold)' : 'var(--text-2)'}>{hasXpubs ? a.native : fmtAmt(a.native)} {a.symbol}</Text>}
        </Flex>
        <Flex justify="space-between" align="center" mt="1.5" gap="3">
          {hasXpubs
            ? <Text flex="1" minW="0" fontSize="11px" color="var(--text-3)">{uiText("Account branches: {{count}}", { count: a.xpubs!.length })}</Text>
            : <Text flex="1" minW="0" fontSize="11px" color="var(--text-3)" truncate title={`${a.pathStr} · ${a.address}`}>{a.pathStr} · {a.address}</Text>}
          <HStack gap="3" flexShrink={0}>
            {a.explorerUrl && <Box as="button" fontSize="11px" color="var(--teal)" onClick={() => openUrl(a.explorerUrl!)}>{uiText("explorer ↗")}</Box>}
            {a.hasBalance && canTrack && <Box as="button" fontSize="11px" color="var(--gold)" fontWeight="700" onClick={() => !ladder.recovering && trackLevel(chain, trackAccount ?? 0, target)}>{a.level == null ? uiText("track account") : uiText("track")}</Box>}
          </HStack>
        </Flex>
        {hasXpubs && <XpubRows symbol={a.symbol} xpubs={a.xpubs!} gold={gold} />}
        {/* Address-level UTXO finds (uncommon path/scriptType combos, custom
            paths) can't be spent from the Send page — sweep them to the
            standard receive address right here. sweepable === false marks a
            standard-scheme row (the sweep destination) — never offer those. */}
        {a.hasBalance && !canTrack && chain.family === 'utxo' && !!a.addressNList?.length && a.sweepable !== false && (
          <AuditSweepButton chainId={chain.chainId} addressNList={a.addressNList} scriptType={a.scriptType} address={a.address} onOpenUrl={openUrl} />
        )}
        {a.tokens && a.tokens.length > 0 && (
          <VStack gap="1.5" align="stretch" mt="2.5" pt="2.5" borderTop="1px solid" borderColor={gold ? 'rgba(var(--gold-rgb),0.2)' : 'var(--line)'}>
            {a.tokens.map((t, i) => (
              <Flex key={i} align="center" justify="space-between" gap="3">
                <Flex align="center" gap="2" minW="0">
                  <Image src={getAssetIcon(t.caip)} alt={t.symbol} w="17px" h="17px" borderRadius="full" bg="var(--ink-2)" flexShrink={0} />
                  <Text fontSize="12px" color="var(--text-1)" truncate>{t.symbol}</Text>
                </Flex>
                <Text fontSize="12px" color="var(--text-1)" whiteSpace="nowrap">{fmtAmt(t.balance)} {t.symbol}{t.balanceUsd > 0 ? ` · ${usd(t.balanceUsd)}` : ''}</Text>
              </Flex>
            ))}
          </VStack>
        )}
        {fundedNoTrack && <Text fontSize="11px" color="var(--gold)" mt="1.5">{uiText("Funds here, but KeepKey can’t track this path in-app.")}{" "}<Box as="button" textDecoration="underline" onClick={() => { patchLadder(chain.chainId, { showHandoff: true }); scrollDown() }}>{uiText("Send to support →")}</Box></Text>}
      </Box>
    )
  }

  return (
    <Box position="fixed" inset="0" zIndex={Z.dialog || 1500} display="flex" alignItems="center" justifyContent="center" p="4">
      <style>{ANIM}</style>
      <Box position="absolute" inset="0" bg="blackAlpha.700" backdropFilter="blur(3px)" onClick={handleClose} />

      <Flex position="relative" direction="column" w="1040px" maxW="96vw" h="min(880px, 94vh)" overflow="hidden"
        style={{ background: 'var(--panel-raised)' }}
        border="1px solid" borderColor="rgba(var(--gold-rgb),0.4)" borderRadius="24px" boxShadow="0 30px 90px rgba(0,0,0,calc(0.66 * var(--shade)))">

        {/* Header */}
        <Flex flexShrink={0} px="7" py="4.5" align="center" justify="space-between" borderBottom="1px solid" borderColor="var(--line)">
          <Flex align="center" gap="3">
            <Box w="36px" h="36px" borderRadius="11px" display="flex" alignItems="center" justifyContent="center"
              style={{ background: 'linear-gradient(145deg, var(--ink-4), var(--ink-3))' }} border="1px solid" borderColor="rgba(var(--gold-rgb),0.42)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2.5" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
            </Box>
            <Box>
              <Text fontSize="lg" fontWeight="700" color="var(--gold)" letterSpacing="-0.01em" lineHeight="1.15">{uiText("Audit balances")}</Text>
              <Text fontSize="xs" color="var(--text-2)">{uiText("Let’s walk every chain and make sure nothing’s hiding.")}</Text>
              <Flex mt="1" gap="3">
                <DocsLink href={DOCS_LINKS.audit} />
                <DocsLink href={watch('course-14-audit')} label={uiText("Watch video")} />
              </Flex>
            </Box>
          </Flex>
          <Flex align="center" gap="4">
            {phase === 'walkthrough' && <Text fontSize="sm" color="var(--text-2)">{chainIdx + 1} / {walk.length}</Text>}
            {phase !== 'scanning' && (
              <Box as="button" onClick={() => start('light')} color="var(--text-3)" _hover={{ color: "var(--text-0)" }} title={uiText("Restart audit")} opacity={busy ? 0.3 : 1} cursor={busy ? "not-allowed" : "pointer"}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>
              </Box>
            )}
            <Box as="button" onClick={handleClose} color="var(--text-3)" _hover={{ color: "var(--text-0)" }} opacity={busy ? 0.3 : 1} cursor={busy ? "not-allowed" : "pointer"}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
            </Box>
          </Flex>
        </Flex>

        {/* Stale / error banners (shown above any phase) */}
        {stale && (
          <Box p="6"><VStack gap="3" align="stretch">
            <Text fontSize="sm" color="var(--gold)">{uiText("The wallet changed while auditing — these results are no longer reliable.")}</Text>
            <Button size="sm" alignSelf="flex-start" {...goldBtn} onClick={() => start('light')}>{uiText("Re-run audit")}</Button>
          </VStack></Box>
        )}
        {!stale && error && <Box mx="7" mt="4" px="3.5" py="2.5" bg="rgba(var(--rose-rgb),0.08)" border="1px solid" borderColor="rgba(var(--rose-rgb),0.3)" borderRadius="md"><Text fontSize="sm" color="var(--rose)">{error}</Text></Box>}

        {/* ============ SCAN PHASE ============ */}
        {!stale && phase === 'scanning' && (
          <Flex flex="1" direction="column" align="center" justify="center" px="6" py="8" overflow="auto">
            <Box position="relative" w="300px" h="300px" flexShrink={0} mb="2">
              {/* sonar rings */}
              {running && [0, 0.85, 1.7].map((d, i) => (
                <Box key={i} position="absolute" inset="0" m="auto" w="120px" h="120px" borderRadius="full" border="1px solid" borderColor="rgba(var(--gold-rgb),0.4)" css={{ animation: `auditSonar 2.6s ${d}s ease-out infinite` }} />
              ))}
              {/* center lock */}
              <Box position="absolute" inset="0" m="auto" w="84px" h="84px" borderRadius="22px" display="flex" alignItems="center" justifyContent="center"
                style={{ background: 'linear-gradient(145deg, var(--ink-4), var(--ink-3))' }} border="1px solid" borderColor="rgba(var(--gold-rgb),0.5)" css={{ animation: "auditGold 2s ease-in-out infinite" }}>
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2.5" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
              </Box>
              {/* constellation */}
              {constChains.map((c, i) => {
                const N = constChains.length, R = 116, CX = 150, CY = 150
                const ang = (i / N) * Math.PI * 2 - Math.PI / 2
                const x = Math.round(CX + Math.cos(ang) * R - 17), y = Math.round(CY + Math.sin(ang) * R - 17)
                return (
                  <Box key={c.chainId} position="absolute" left={`${x}px`} top={`${y}px`} css={scanReady ? { animation: "auditPop 0.5s cubic-bezier(0.16,1,0.3,1) both" } : undefined}>
                    <ChainLogo caip={c.caip} symbol={c.symbol} size={34} dim={!scanReady} ring={scanReady ? 'rgba(var(--gold-rgb),0.6)' : null} />
                  </Box>
                )
              })}
            </Box>

            <Box textAlign="center" maxW="460px" mb="2">
              <Text fontSize="lg" color="var(--text-0)" lineHeight="1.5">{scanReady ? uiText("All chains lined up.") : uiText("Checking your funds across every chain.")}</Text>
              <Text fontSize="sm" color="var(--text-2)" mt="2" lineHeight="1.55">
                {scanReady
                  ? uiText("Nothing’s hiding that we couldn’t reach. Let’s walk through them together, chain by chain.")
                  : isHidden ? uiText("Auditing your hidden wallet — nothing is written to disk.") : uiText("Reading your device and lining up every chain. Nothing is written to disk.")}
              </Text>
            </Box>

            <Box mt="6" minH="52px" display="flex" alignItems="center">
              {report && report.status !== 'running' && report.status !== 'complete'
                ? <Text fontSize="sm" color="var(--gold)">{uiText("Scan stopped early (")}{report.error || uiText("device interrupted")}). <Box as="button" textDecoration="underline" onClick={() => start('light')}>{uiText("Retry")}</Box></Text>
                : scanReady
                  ? <Button size="lg" px="9" py="6" borderRadius="full" {...goldBtn} boxShadow="0 8px 26px -8px rgba(var(--gold-rgb),0.6)" onClick={goWalk}>{uiText("Walk me through it")}<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 8 }}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                    </Button>
                  : <Spinner size="md" color="var(--gold)" />}
            </Box>
          </Flex>
        )}

        {/* ============ WALKTHROUGH PHASE ============ */}
        {!stale && phase === 'walkthrough' && current && (
          <Flex direction="column" flex="1" minH="0">

            {/* pinned: progress + coin roll + identity */}
            <Box flexShrink={0} px="7" pt="4.5" pb="5" borderBottom="1px solid" borderColor="var(--line)">
              <Box h="3px" bg="var(--ink-2)" borderRadius="full" overflow="hidden" mb="5">
                <Box h="100%" borderRadius="full" transition="width 0.45s cubic-bezier(0.16,1,0.3,1)" w={`${Math.round(((chainIdx + 1) / walk.length) * 100)}%`} style={{ background: 'linear-gradient(90deg, var(--gold-fill), var(--gold-fill-2))' }} />
              </Box>

              {/* coin roll (windowed around current) */}
              <Flex align="center" justify="center" gap="4.5" h="74px" css={{ WebkitMaskImage: 'linear-gradient(90deg,transparent,#000 16%,#000 84%,transparent)', maskImage: 'linear-gradient(90deg,transparent,#000 16%,#000 84%,transparent)' }}>
                {(() => {
                  const out: any[] = []
                  for (let off = -2; off <= 2; off++) {
                    const i = chainIdx + off
                    if (i < 0 || i >= walk.length) continue
                    const c = walk[i]
                    const def = catalog.current.get(c.chainId)
                    const cur0 = off === 0
                    const size = cur0 ? 66 : Math.abs(off) === 1 ? 44 : 32
                    const ring = cur0 ? 'var(--gold)' : i < chainIdx ? 'rgba(var(--teal-rgb),0.5)' : null
                    out.push(
                      <Box key={c.chainId} onClick={() => goChain(i)} cursor="pointer" opacity={cur0 ? 1 : Math.abs(off) === 1 ? 0.6 : 0.32} transition="all 0.4s cubic-bezier(0.16,1,0.3,1)" css={cur0 ? { animation: "auditGlow 2.4s ease-in-out infinite" } : undefined} borderRadius="full">
                        <ChainLogo caip={def?.caip} symbol={c.symbol} size={size} ring={ring} scanning={cur0 && scanningNow} />
                      </Box>
                    )
                  }
                  return out
                })()}
              </Flex>

              {/* identity */}
              <Box textAlign="center" mt="3.5">
                <Flex align="baseline" justify="center" gap="2.5">
                  <Text fontSize="xl" fontWeight="700" color="var(--text-0)">{currentDef?.coin ?? current.symbol}</Text>
                  <Text fontSize="13px" fontWeight="600" color="var(--text-3)">{current.symbol}</Text>
                  <Text fontSize="2xl" fontWeight="700" color={current.balanceUsd > 0 ? 'var(--teal)' : 'var(--text-2)'}>{usd(current.balanceUsd)}</Text>
                </Flex>
                <HStack gap="2.5" justify="center" mt="2" wrap="wrap">
                  <Flex align="center" gap="1.5" px="3" py="1" borderRadius="full" fontSize="11.5px" bg={COVERAGE_PILL[current.coverage].bg} color={COVERAGE_PILL[current.coverage].color} border="1px solid" borderColor={COVERAGE_PILL[current.coverage].border}>
                    <Box w="6px" h="6px" borderRadius="full" bg={COVERAGE_PILL[current.coverage].color} />{COVERAGE_PILL[current.coverage].label}
                  </Flex>
                  {currentCaip && <CaipBadge key={currentCaip} caip={currentCaip} />}
                  {explorerForCurrent && <Box as="button" fontSize="11.5px" color="var(--text-3)" _hover={{ color: "var(--teal)" }} onClick={() => openUrl(explorerForCurrent)}>{uiText("explorer ↗")}</Box>}
                </HStack>
              </Box>
            </Box>

            {/* scrolling content */}
            <Box ref={scrollRef} flex="1" overflow="auto" px="7" pt="5" pb="2" minH="0">
              <Box maxW="640px" mx="auto">
                {/* While the auto-scan runs: a live status. The conclusion
                    ("…accounted for, scan deeper below") is held until all
                    accounts load and appears at the bottom (see the summary
                    block). Fixed-address chains have no per-account scan, so
                    they keep the conclusion up top. */}
                {ladder.autoScanning
                  ? <Text fontSize="sm" color="var(--text-1)" lineHeight="1.65" textAlign="center" mb="4.5">{uiText("Checking the first few")}{" "}{current.symbol}{" "}{uiText("accounts…")}</Text>
                  : !accountScannable && <Text fontSize="sm" color="var(--text-1)" lineHeight="1.65" textAlign="center" mb="4.5">{statusCopy(current, accountScannable)}</Text>}

                {/* Account 0 = the main wallet, verified directly from its xpub(s). */}
                {primaryFind && (
                  <Box bg="rgba(var(--teal-rgb),0.07)" border="1px solid" borderColor="rgba(var(--teal-rgb),0.24)" borderRadius="13px" px="4" py="3" mb="4" css={{ animation: "auditRise 0.5s cubic-bezier(0.16,1,0.3,1) both" }}>
                    <Flex justify="space-between" align="center" gap="3">
                      <Flex align="center" gap="2" minW="0">
                        <Text fontSize="sm" color="var(--text-1)" truncate>{uiText("Account #0 · Combined total")}</Text>
                      </Flex>
                      {primaryFind.balanceError
                        ? <Text fontSize="sm" fontWeight="600" color="var(--rose)" flexShrink={0}>{uiText("couldn’t verify")}</Text>
                        : <Text fontSize="sm" fontWeight="700" color="var(--text-0)" flexShrink={0}>{primaryFind.native} {primaryFind.symbol}</Text>}
                    </Flex>
                    {current.family === 'utxo' && current.chainId !== 'bitcoin' && auditTrackLevel(current, primaryFind, isHidden) === 0 && (
                      <Button size="xs" variant="outline" color="var(--gold)" mt="2" loading={ladder.recovering}
                        onClick={() => trackLevel(current, 0, primaryFind)}>{uiText("Refresh account #0")}</Button>
                    )}
                    {primaryFind.xpubs?.length
                      ? <XpubRows symbol={primaryFind.symbol} xpubs={primaryFind.xpubs} />
                      : <Text fontSize="10px" color="var(--text-3)" fontFamily="mono" truncate mt="2" title={`${primaryFind.pathStr} · ${primaryFind.address}`}>{primaryFind.pathStr} · {primaryFind.address}</Text>}
                  </Box>
                )}

                {/* unverified — offer a real, independent re-check of the primary
                    address (derive + native balance), bypassing the degraded
                    portfolio fetch. Only where a level scan is meaningful. */}
                {current.coverage === 'unverified' && accountScannable && !ladder.scanning && !checkedPrimary && (
                  <Box bg="rgba(var(--rose-rgb),0.09)" border="1px solid" borderColor="rgba(var(--rose-rgb),0.28)" borderRadius="16px" p="4.5" mb="4">
                    <Text fontSize="13px" color="var(--rose)" mb="3.5" lineHeight="1.55">{uiText("We couldn’t reach")}{" "}{current.symbol}{uiText("’s node just now — so we won’t pretend it’s empty. Let’s read your primary address straight from the device.")}</Text>
                    <Button size="sm" variant="outline" borderColor="var(--line-2)" color="var(--text-0)" _hover={{ borderColor: "var(--teal)", color: "var(--teal)" }} onClick={() => runScan(current, 0, 1, false)}>{uiText("Check it directly")}</Button>
                  </Box>
                )}

                {/* funded finds — the "found money" reveal */}
                {fundedFinds.length > 0 && (
                  <Box style={{ background: 'linear-gradient(135deg, rgba(var(--gold-rgb),0.15), rgba(var(--gold-rgb),0.05))' }} border="1px solid" borderColor="rgba(var(--gold-rgb),0.42)" borderRadius="16px" p="4.5" mb="4" css={{ animation: "auditPop 0.55s cubic-bezier(0.16,1,0.3,1)" }}>
                    <Flex align="center" gap="2.5" mb="2.5">
                      <Box w="26px" h="26px" borderRadius="full" bg="var(--gold-fill)" display="flex" alignItems="center" justifyContent="center" flexShrink={0}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-0)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg></Box>
                      <Text fontSize="15px" fontWeight="700" color="var(--gold)">{uiText("Funded accounts and addresses")}</Text>
                    </Flex>
                    <Text fontSize="12.5px" color="var(--text-1)" lineHeight="1.55" mb="3.5">{uiText("Address balances may already be included in the account totals above.")}</Text>
                    <VStack gap="2" align="stretch">{fundedFinds.map((a, i) => <AddrRow key={`f${i}`} chain={current} a={a} gold />)}</VStack>
                  </Box>
                )}

                {ladder.recovered && <Box bg="rgba(var(--teal-rgb),0.09)" border="1px solid" borderColor="rgba(var(--teal-rgb),0.26)" borderRadius="13px" p="3.5" mb="4" css={{ animation: "auditPop 0.5s cubic-bezier(0.16,1,0.3,1)" }}><Flex align="center" gap="2"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg><Text fontSize="sm" color="var(--teal)">{ladder.recovered}</Text></Flex></Box>}
                {ladder.recoverErr && <Text fontSize="sm" color="var(--rose)" mb="3">{ladder.recoverErr}</Text>}
                {Object.entries(ladder.coverageNotes).map(([key, note]) => <Text key={key} fontSize="sm" color="var(--rose)" mb="3">{key} · {note === 'outside'
                  ? uiText("This address is outside the range the portfolio scans, so its coins aren’t counted or spendable from Send. Send the report to support.")
                  : uiText("Couldn’t confirm this address is counted in the portfolio. Run Audit again or send the report to support.")}</Text>)}
                {ladder.scanErr && <Text fontSize="sm" color="var(--rose)" mb="3">{ladder.scanErr}</Text>}

                {/* unverified-but-confirmed-funded callouts come through fundedFinds above */}
                {errFinds.length > 0 && <VStack gap="2" align="stretch" mb="4">{errFinds.map((a, i) => <AddrRow key={`e${i}`} chain={current} a={a} />)}</VStack>}

                {/* empty accounts — one-line summary, expandable */}
                {emptyFinds.length > 0 && (
                  <Box mb="4">
                    <Flex align="flex-start" gap="2.5"><svg width="15" height="15" style={{ flexShrink: 0, marginTop: 2 }} viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                      <Text fontSize="sm" color="var(--text-2)">
                        {uiText("Empty")} · {emptySummary}{" "}
                        <Box as="button" color="var(--text-3)" textDecoration="underline" onClick={() => patchLadder(current.chainId, { showEmpties: !ladder.showEmpties })}>{ladder.showEmpties ? uiText("hide") : uiText("show")}</Box>
                      </Text>
                    </Flex>
                    {ladder.showEmpties && <VStack gap="2" align="stretch" mt="2.5" maxH="220px" overflow="auto">{emptyFinds.map((a, i) => <Box key={`s${i}`} css={{ animation: "auditRise 0.45s cubic-bezier(0.16,1,0.3,1) both", animationDelay: `${Math.min(i, 6) * 0.09}s` }}><AddrRow chain={current} a={a} /></Box>)}</VStack>}
                  </Box>
                )}

                {/* Conclusion — held back until the accounts have streamed in, then
                    revealed at the bottom (slow auto-scroll lands here). */}
                {accountScannable && ladder.autoScanned && !scanningNow && (
                  <Box mb="4" textAlign="center" css={{ animation: "auditRise 0.6s cubic-bezier(0.16,1,0.3,1) both", animationDelay: "0.32s" }}>
                    <Text fontSize="sm" color="var(--text-1)" lineHeight="1.65">{incomplete(ladder) ? uiText("Some balances could not be verified.") : current.family === 'utxo' ? uiText("Account totals include all listed branches. The dashboard may also include other tracked accounts.") : statusCopy(current, accountScannable)}</Text>
                  </Box>
                )}

                {/* common (other-wallet) paths */}
                {ladder.showCommon && (current.family === 'evm' || current.chainId === 'litecoin') && <Box mb="4"><AuditKnownPaths key={current.chainId} chainId={current.chainId}
                  trackLevel={r => auditTrackLevel(current, r, isHidden)} tracking={ladder.recovering}
                  onTrack={(level, row) => trackLevel(current, level, row)} defaultAddress={currentAddr} onFound={(r) => pushExtra(current.chainId, r)} onOpenUrl={openUrl} /></Box>}
                {ladder.showCommon && current.chainId === 'bitcoin' && <Box mb="4"><Text fontSize="11px" color="var(--text-2)" textTransform="uppercase" letterSpacing="0.08em" mb="1.5">{uiText("Deep Bitcoin scans")}</Text><AuditBtcDeep onRecovered={() => onRecovered?.()} /></Box>}

                {/* custom + inspector */}
                {ladder.showCustom && currentDef0 && (
                  <Box mb="4">
                    <AuditCustomPath chainId={current.chainId} family={currentDef0.chainFamily} defaultPath={currentDef0.defaultPath} scriptType={currentDef0.scriptType} onResult={(r) => pushCustom(current.chainId, r)} />
                    <Box mt="2"><AuditInspector chainId={current.chainId} family={currentDef0.chainFamily} defaultPath={currentDef0.defaultPath} scriptType={currentDef0.scriptType} onOpenUrl={openUrl} /></Box>
                  </Box>
                )}

                {/* handoff */}
                {ladder.showHandoff && (
                  <Box bg="var(--ink-3)" border="1px solid" borderColor="var(--line)" borderRadius="13px" p="4" mb="4">
                    <Text fontSize="sm" color="var(--text-0)" mb="2.5">{uiText("We’ll bundle everything we checked into a report you can hand to support.")}</Text>
                    <Textarea size="sm" placeholder={uiText("What balance did you expect? (optional)")} value={ladder.handoffNote} onChange={e => patchLadder(current.chainId, { handoffNote: e.target.value })} bg="var(--ink-1)" border="1px solid" borderColor="var(--line-2)" fontSize="sm" rows={2} mb="3" />
                    <Flex gap="2">
                      <Button size="sm" flex="1" variant="outline" borderColor="var(--line-2)" color="var(--text-1)" fontWeight="600"
                        _hover={{ borderColor: "var(--gold)", color: "var(--gold)" }}
                        onClick={() => copyHandoff(current, ladder, current.balanceUsd, false)}>
                        {handoffCopied ? uiText("Copied ✓") : uiText("Copy report")}
                      </Button>
                      <Button size="sm" flex="1" {...goldBtn} onClick={() => copyHandoff(current, ladder, current.balanceUsd, true)}>{uiText("Open support with report ↗")}</Button>
                    </Flex>
                  </Box>
                )}
              </Box>
            </Box>

            {/* persistent action bar */}
            <Flex flexShrink={0} align="center" gap="3" wrap="wrap" px="7" py="3.5" borderTop="1px solid" borderColor="var(--line)" bg="rgba(var(--tint),0.022)">
              <Text fontSize="12px" color="var(--text-2)" whiteSpace="nowrap">{uiText("Expected more?")}</Text>
              {accountScannable && (
                <Box as="button" style={chip} onClick={() => { runScan(current, ladder.nextLevel, 3, false); scrollDown() }}>
                  {ladder.scanning && <Spinner size="xs" color="var(--gold)" />}{uiText("Scan more accounts")}</Box>
              )}
              {hasCommon && (
                <Box as="button" style={chip} onClick={() => { patchLadder(current.chainId, { showCommon: !ladder.showCommon }); scrollDown() }}>
                  {current.family === 'evm' ? uiText("Scan common wallet paths") : current.chainId === 'litecoin' ? uiText("Scan uncommon paths") : uiText("Scan unusual paths")}
                </Box>
              )}
              <Box as="button" style={chip} onClick={() => { patchLadder(current.chainId, { showCustom: !ladder.showCustom }); scrollDown() }}>{uiText("Scan a custom path")}</Box>
              {!ladder.showHandoff && <Box as="button" ml="auto" fontSize="12px" color="var(--text-3)" _hover={{ color: "var(--text-1)" }} onClick={() => { patchLadder(current.chainId, { showHandoff: true }); scrollDown() }}>{uiText("Still missing? →")}</Box>}
            </Flex>

            {/* footer nav */}
            <Flex flexShrink={0} px="7" py="4" gap="3" align="center" justify="space-between" borderTop="1px solid" borderColor="var(--line)">
              <Box as="button" fontSize="13.5px" color={chainIdx === 0 ? 'var(--text-3)' : 'var(--text-2)'} cursor={chainIdx === 0 ? 'default' : 'pointer'} onClick={() => { if (chainIdx > 0) goChain(chainIdx - 1) }}>{uiText("← Back")}</Box>
              <Button size="lg" px="9" borderRadius="full" {...goldBtn} boxShadow="0 8px 24px -8px rgba(var(--gold-rgb),0.6)" _hover={{ bg: "var(--gold-fill-2)", transform: "translateY(-1px)" }} _active={{ transform: "scale(0.98)" }} onClick={advance}>
                {chainIdx + 1 < walk.length ? uiText("Looks right") : uiText("Finish")}
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 8 }}><polyline points="20 6 9 17 4 12" /></svg>
              </Button>
              <Box as="button" fontSize="13.5px" color="var(--text-2)" _hover={{ color: "var(--text-1)" }} visibility={chainIdx + 1 < walk.length ? 'visible' : 'hidden'} onClick={() => goChain(chainIdx + 1)}>{uiText("Skip →")}</Box>
            </Flex>
          </Flex>
        )}

        {/* ============ FINISH PHASE ============ */}
        {!stale && phase === 'finish' && (
          <Box flex="1" overflow="auto" px="8" py="9" css={{ animation: "auditRise 0.5s cubic-bezier(0.16,1,0.3,1)" }}>
            <Box textAlign="center" mb="7">
              <Box w="80px" h="80px" borderRadius="full" mx="auto" mb="4.5" display="flex" alignItems="center" justifyContent="center"
                style={{ background: 'linear-gradient(145deg, var(--ink-4), var(--ink-3))' }} border="1px solid" borderColor="rgba(var(--gold-rgb),0.5)" css={{ animation: "auditGold 2.4s ease-in-out infinite" }}>
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="9" /></svg>
              </Box>
              <Text fontSize="2xl" fontWeight="700" color="var(--text-0)" letterSpacing="-0.02em">{anyUnverified ? uiText("Audit complete — some balances need a second look.") : report?.anyShallow ? uiText("Audit complete — your tracked balances are accounted for.") : uiText("Everything’s accounted for.")}</Text>
              <Text fontSize="13.5px" color="var(--text-2)" mt="3" maxW="460px" mx="auto" lineHeight="1.6">{uiText("Chains reviewed: {{count}}", { count: walk.length })}</Text>
            </Box>

            <Flex gap="4" maxW="580px" mx="auto" mb="6">
              <Box flex="1" bg="var(--ink-3)" border="1px solid" borderColor="var(--line)" borderRadius="16px" p="4.5" textAlign="center">
                <Text fontSize="11px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.06em">{anyUnverified || report?.anyShallow ? uiText("Total balance") : uiText("Total verified")}</Text>
                <Text fontSize="26px" fontWeight="700" color="var(--text-0)" mt="1.5">{usd(totalBalance)}</Text>
              </Box>
              <Box flex="1" style={{ background: 'linear-gradient(135deg, rgba(var(--gold-rgb),0.14), rgba(var(--gold-rgb),0.04))' }} border="1px solid" borderColor="rgba(var(--gold-rgb),0.32)" borderRadius="16px" p="4.5" textAlign="center">
                <Text fontSize="11px" color="var(--gold)" textTransform="uppercase" letterSpacing="0.06em">{uiText("Recovered")}</Text>
                <Text fontSize="26px" fontWeight="700" color="var(--gold)" mt="1.5">{recoveredCount > 0 ? `${recoveredCount} ${recoveredCount === 1 ? 'account' : 'accounts'}` : uiText("none")}</Text>
              </Box>
            </Flex>

            <VStack gap="2" align="stretch" maxW="580px" mx="auto">
              {walk.map(c => {
                const def = catalog.current.get(c.chainId)
                // A coverage warning is not a failed balance (the totals stay verified),
                // but this row must not say "verified" for coins the portfolio can't count.
                const st = finishStatus(incomplete(ladders[c.chainId]) || Object.keys(ladders[c.chainId]?.coverageNotes || {}).length ? { ...c, coverage: 'unverified' } : c)
                return (
                  <Flex key={c.chainId} align="center" gap="3.5" bg="var(--ink-3)" border="1px solid" borderColor="var(--line)" borderRadius="12px" px="4" py="2.5">
                    <ChainLogo caip={def?.caip} symbol={c.symbol} size={26} />
                    <Box w="130px" flexShrink={0}>
                      <Text fontSize="13.5px" color="var(--text-0)" truncate title={def?.coin}>{def?.coin ?? c.symbol}</Text>
                      <Text fontSize="10.5px" color="var(--text-3)" lineHeight="1.1">{c.symbol}</Text>
                    </Box>
                    <Text flex="1" fontSize="12px" color={st.color}>{st.label}</Text>
                    <Text fontSize="13.5px" fontWeight="700" color="var(--text-1)">{usd(c.balanceUsd)}</Text>
                  </Flex>
                )
              })}
            </VStack>

            <Flex gap="3" justify="center" mt="8">
              <Button size="lg" px="6" borderRadius="full" variant="outline" borderColor="var(--line-2)" color="var(--text-1)" _hover={{ borderColor: "var(--text-2)", color: "var(--text-0)" }} onClick={() => start('light')}>{uiText("Run it again")}</Button>
              <Button size="lg" px="8" borderRadius="full" {...goldBtn} onClick={handleClose}>{uiText("Done — back to wallet")}</Button>
            </Flex>
          </Box>
        )}
      </Flex>
    </Box>
  )
}
