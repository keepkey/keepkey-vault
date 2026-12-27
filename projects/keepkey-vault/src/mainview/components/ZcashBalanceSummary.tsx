import { useNumberLocale } from '../lib/number-locale'
import { useEffect, useState } from 'react'
import { Flex, Text, chakra } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import { rpcRequest, onRpcMessage } from '../lib/rpc'
import { formatBalance } from '../lib/formatting'
import type { VaultRPCSchema } from '../../shared/rpc-schema'
import { zcashShieldedAmounts, type ZcashShieldedBalance, type ZcashPool, type ZcashScanProgress } from '../../shared/zcash-privacy'

interface Props {
  transparent?: string
  enabled: boolean
  supported: boolean
  watchOnly?: boolean
  refreshNonce: number
  pool: ZcashPool
  onSelectPool: (pool: ZcashPool) => void
  /** The shielded panel below owns scan status and the Sync button; show only real problems here. */
  hideScanHint?: boolean
}

type PrivacyStatus = VaultRPCSchema['bun']['requests']['zcashShieldedStatus']['response']
type Phase =
  | { kind: 'checking' | 'unscanned' | 'verifying' | 'failed' }
  | { kind: 'scanning'; progress: ZcashScanProgress | null }
  | { kind: 'ready'; height: number }

// Recover a missed terminal event without polling the native wallet or
// triggering another scan. Each block-range event pushes this check back.
const QUIET_SCAN_MS = 15_000

/** Reads the shielded wallet separately; never treats a transparent refresh as
 * a privacy scan, or a missing private balance as zero. No key initialization. */
export function ZcashBalanceSummary({ transparent, enabled, supported, watchOnly, refreshNonce, pool, onSelectPool, hideScanHint }: Props) {
  const { t } = useTranslation('asset')
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const [amounts, setAmounts] = useState<{ available: number; pending: number } | null>(null)
  const [transparentPendingZat, setTransparentPendingZat] = useState(0)
  const canOpen = enabled && supported && !watchOnly
  useEffect(() => {
    // Clear only when the wallet changes. A slow cache read must never
    // replace a verified live response, including a confirmed zero.
    setPhase({ kind: 'checking' }); setAmounts(null); setTransparentPendingZat(0)
    if (watchOnly || !supported) return
    let cancelled = false
    const preview = () => {
      void rpcRequest<{ available: number; pending: number } | null>('zcashCachedBalance', undefined, 5000)
        .then(snapshot => {
          if (!cancelled && snapshot && [snapshot.available, snapshot.pending].every(n => Number.isSafeInteger(n) && n >= 0)) {
            setAmounts(current => current ?? snapshot)
          }
        }).catch(() => {})
    }
    preview()
    // The device may be ready before its seed identity has been derived.
    const unsubscribe = onRpcMessage('device-state', ({ state }) => { if (state === 'ready') preview() })
    return () => { cancelled = true; unsubscribe() }
  }, [supported, watchOnly])
  useEffect(() => {
    if (!canOpen) return
    let request = 0
    let quiet: ReturnType<typeof setTimeout> | undefined
    // Invalidate replies from before a progress, failure or completion event.
    function invalidate() {
      clearTimeout(quiet)
      return ++request
    }
    function waiting(next: Phase) {
      invalidate()
      setPhase(next)
      const tip = next.kind === 'scanning' ? next.progress?.tipHeight : undefined
      quiet = setTimeout(() => void readStatus('peek', tip), QUIET_SCAN_MS)
    }
    async function readStatus(mode: 'summary' | 'peek', minimumHeight?: number) {
      const id = invalidate()
      try {
        const next = await rpcRequest<PrivacyStatus>('zcashShieldedStatus', { mode }, 10000)
        if (id !== request) return
        if (next.scanning) return waiting({ kind: 'scanning', progress: next.scanProgress })
        // The completion event may arrive just before the background
        // verifier clears its busy flag. A verified device can already read.
        if (next.verifying && (!next.verified || !minimumHeight)) return waiting({ kind: 'verifying' })
        if (!next.ready || next.scanFailed) return setPhase({ kind: 'failed' })
        if (!next.fvk_loaded || !next.verified || next.synced_to == null) {
          return setPhase({ kind: mode === 'peek' ? 'failed' : 'unscanned' })
        }
        const snapshot = await rpcRequest<ZcashShieldedBalance>('zcashShieldedBalance', undefined, 10000)
        if (id !== request) return
        const fresh = zcashShieldedAmounts(snapshot)
        const height = snapshot.synced_to
        if (!fresh || height == null || !Number.isSafeInteger(height) || height < Math.max(1, next.synced_to, minimumHeight ?? 0)) {
          return setPhase({ kind: 'failed' })
        }
        setAmounts(fresh)
        setPhase({ kind: 'ready', height })
      } catch { if (id === request) setPhase({ kind: 'failed' }) }
    }
    const offProgress = onRpcMessage('scan-progress', (progress: ZcashScanProgress) => waiting({ kind: 'scanning', progress }))
    const offFailed = onRpcMessage('zcash-scan-failed', () => {
      invalidate()
      setPhase({ kind: 'failed' })
    })
    const offComplete = onRpcMessage('zcash-rescan-complete', ({ syncedTo }) => {
      setPhase({ kind: 'checking' })
      void readStatus('peek', syncedTo)
    })
    setPhase({ kind: 'checking' })
    void readStatus('summary')
    return () => { invalidate(); offProgress(); offFailed(); offComplete() }
  }, [canOpen, refreshNonce])
  useEffect(() => {
    if (!canOpen) return
    let request = 0
    // Public funds still maturing (e.g. a fresh unshield) are not in the confirmed balance.
    const refresh = () => {
      const id = ++request
      void rpcRequest<{ pendingZat: number }>('zcashTransparentBalance', undefined, 20000)
        .then(r => { if (id === request && Number.isFinite(r.pendingZat)) setTransparentPendingZat(r.pendingZat) }).catch(() => {})
    }
    refresh()
    const unsubscribe = onRpcMessage('zcash-rescan-complete', refresh)
    return () => { request++; unsubscribe() }
  }, [canOpen, refreshNonce])
  const cached = amounts && (!canOpen || phase.kind !== 'ready')
  const failed = canOpen && phase.kind === 'failed'
  const progress = canOpen && !hideScanHint && phase.kind === 'scanning' ? phase.progress : null
  const locale = useNumberLocale()
  const fullHint = watchOnly ? t('zcashConnectForPrivacy')
    : !supported ? t('zcashPrivacyFirmware')
    : !enabled ? t('zcashEnablePrivacy')
    : failed ? t('zcashPrivateUnavailable')
    : phase.kind === 'verifying' ? t('validatingWallet')
    : phase.kind === 'scanning' ? t('zcashPrivateScanning')
    : phase.kind === 'checking' ? t('refreshing')
    : phase.kind === 'ready' ? t('zcashLastScanned', { height: phase.height.toLocaleString(locale) })
    : t('zcashPrivateScanNeeded')
  const hint = hideScanHint && !failed ? '' : fullHint
  // Public = orange (visible on chain), Private = teal (hidden); the selected pool gets a tinted fill.
  const PUBLIC = 'var(--public)', PRIVATE = 'var(--teal)'
  const tile = (selected: boolean, disabled: boolean, color: string, tint: string) => ({
    type: 'button' as const, textAlign: 'left' as const, px: '3', py: '2', borderRadius: '12px', minW: '136px', flex: '1 0 auto',
    border: '1px solid', borderColor: selected ? color : 'var(--line)', borderLeftWidth: '3px', borderLeftColor: color,
    bg: selected ? tint : 'transparent', opacity: disabled ? 0.5 : selected ? 1 : 0.8, cursor: disabled ? 'not-allowed' : 'pointer',
    _hover: disabled ? {} : { opacity: 1, bg: tint }, _focusVisible: { outline: `2px solid ${color}`, outlineOffset: '2px' },
  })
  const label = (text: string, color: string, selected: boolean) => (
    <Text fontSize="11px" fontWeight="600" letterSpacing="0.04em" textTransform="uppercase" color={color}>{text}{selected ? ' ✓' : ''}</Text>
  )
  // Header: both pools side by side, each one a selector.
  return (
    <Flex direction="column" align="flex-end" gap="1.5" role="group" aria-label={t('zcashBalances')} css={{ fontVariantNumeric: 'tabular-nums' }}>
      <Flex gap="2" w="100%" wrap="wrap" justify="flex-end">
        <chakra.button {...tile(pool === 'transparent', false, PUBLIC, 'rgba(240,136,62,0.10)')} aria-pressed={pool === 'transparent'} aria-label={t('zcashTransparentPublic')}
          onClick={() => onSelectPool('transparent')}>
          {label(t('zcashTransparentPublic'), PUBLIC, pool === 'transparent')}
          <Text fontFamily="mono" fontSize="18px" fontWeight="600" color="var(--text-0)" whiteSpace="nowrap">{transparent == null ? '—' : formatBalance(transparent)} ZEC</Text>
          {transparentPendingZat > 0 && <Text fontSize="11px" color={PUBLIC}>{t('zcashPrivatePending', { amount: formatBalance(String(transparentPendingZat / 1e8)) })}</Text>}
        </chakra.button>
        <chakra.button {...tile(pool === 'shielded', !canOpen, PRIVATE, 'rgba(45,212,191,0.10)')} aria-pressed={pool === 'shielded'} aria-label={t('zcashShieldedPrivate')} disabled={!canOpen}
          onClick={() => onSelectPool('shielded')}>
          {label(t('zcashShieldedPrivate'), PRIVATE, pool === 'shielded')}
          <Text fontFamily="mono" fontSize="18px" fontWeight="600" color="var(--text-0)" whiteSpace="nowrap">{amounts ? formatBalance(String(amounts.available / 1e8)) : '—'} ZEC</Text>
          {cached && <Text fontSize="10px" color="var(--gold)" data-zcash-cached="">{t('cached', { defaultValue: 'Cached' })}</Text>}
          {amounts && amounts.pending > 0 && <Text fontSize="11px" color={PRIVATE}>{t('zcashPrivatePending', { amount: formatBalance(String(amounts.pending / 1e8)) })}</Text>}
        </chakra.button>
      </Flex>
      {hint && <Flex direction="column" w="100%" gap="1">
        <Flex align="baseline" justify={progress ? 'space-between' : 'flex-end'} gap="2" wrap="wrap">
          <Text fontSize="11px" color={failed || !amounts ? 'var(--gold)' : 'var(--text-2)'} aria-live="polite">{hint}</Text>
          {progress && <Text fontSize="11px" color={PRIVATE} fontFamily="mono">
            {(progress.percent / 100).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })}
          </Text>}
        </Flex>
        {progress && <>
          <Flex role="progressbar" aria-label={hint} aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}
            h="3px" borderRadius="full" bg="var(--line)" overflow="hidden">
            <Flex bg={PRIVATE} w={String(progress.percent) + '%'} />
          </Flex>
          <Text fontSize="11px" fontFamily="mono" color="var(--text-2)" textAlign="right">
            {progress.scannedHeight.toLocaleString(locale)} / {progress.tipHeight.toLocaleString(locale)}
          </Text>
        </>}
      </Flex>}
    </Flex>
  )
}
