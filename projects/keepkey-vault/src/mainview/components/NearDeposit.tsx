import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nearNetwork, sameNearDeposit, type NearDepositIdentity } from '../../shared/near-deposit'
import type { SwapQuote } from '../../shared/types'
import { isNearIntentsRoute } from '../../shared/swap-deposit-routing'
import { rpcRequest } from '../lib/rpc'

type Verdict = NearDepositIdentity['verdict'] | 'checking'

function DepositLabel({ verdict, address, networkName, swap }: {
  verdict: Verdict; address?: string; networkName: string; swap?: boolean
}) {
  const { t } = useTranslation('common')
  const { t: swapText } = useTranslation('swap')
  const text = {
    checking: t('nearDeposit.checking', 'Checking with NEAR Intents…'),
    verified: swap ? swapText('nearAddressVerified') : t('nearDeposit.verified', 'NEAR Intents deposit'),
    'not-found': t('nearDeposit.unknown', 'Address not recognized by NEAR 1Click'),
    mismatch: t('nearDeposit.mismatch', 'NEAR Intents address or network mismatch'),
    unverified: t('nearDeposit.unverified', 'Could not verify with NEAR Intents'),
  }[verdict]
  const color = verdict === 'verified' ? 'var(--teal)' : verdict === 'checking' ? 'var(--text-1)'
    : verdict === 'unverified' ? 'var(--gold)' : 'var(--rose)'
  return (
    <div role="status" data-near-deposit={verdict} style={{ minWidth: 0, fontSize: swap ? 14 : 12, lineHeight: 1.5 }}>
      <span style={{ color, fontWeight: 600 }}>{swap && verdict === 'verified' && <span aria-hidden="true">✓ </span>}{text}</span>
      {swap && <div style={{ marginTop: 5, color: 'var(--text-1)', fontSize: 12 }}>{swapText('nearDepositAddress')} · {networkName}</div>}
      {!swap && <span style={{ color: 'var(--text-1)' }}> · {networkName}</span>}
      {address && <bdi dir="ltr" style={{ display: 'block', color: 'var(--text-0)', fontFamily: 'var(--font-mono, monospace)', fontSize: 13, overflowWrap: 'anywhere', userSelect: 'text' }}>{address}</bdi>}
      {verdict === 'verified' && <div style={{ fontSize: swap ? 12 : 11, color: 'var(--text-1)' }}>
        {swap ? swapText('nearAddressScope') : t('nearDeposit.scope', '1Click signed this address. Check the order separately.')}
      </div>}
    </div>
  )
}

/** Remount on every edit, including a scan that restores a previous address. */
export function CheckNearRecipient({ chainId, network, networkName, address }: {
  chainId: string; network: string; networkName: string; address: string
}) {
  const { t } = useTranslation('common')
  const [verdict, setVerdict] = useState<Verdict>()
  if (!nearNetwork(network)) return null
  async function check() {
    setVerdict('checking')
    try {
      const result = await rpcRequest<NearDepositIdentity>('checkNearDepositAddress', { chainId, address }, 10000)
      setVerdict(result.network === network && sameNearDeposit(network, result.address, address)
        ? result.verdict : 'unverified')
    } catch { setVerdict('unverified') }
  }
  return (
    <div style={{ marginTop: 4 }}>
      {verdict && <DepositLabel verdict={verdict} networkName={networkName} />}
      {(!verdict || verdict === 'unverified') && (
        <button type="button" data-check-near-deposit onClick={check}
          style={{ color: 'var(--gold)', fontSize: 11, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3, padding: '3px 0' }}>
          {t('nearDeposit.check', 'Check address with NEAR Intents')}
        </button>
      )}
    </div>
  )
}

export function swapDepositReview(quote: SwapQuote, network: string, preview: NearDepositIdentity | undefined, loading: boolean) {
  if (!isNearIntentsRoute(quote)) return null
  const evm = network.startsWith('eip155:')
  // For ERC-20 the inbound address may be the token contract. Only display
  // the recipient decoded by Bun from the actual transaction preview.
  const result = evm ? preview : quote.nearDepositIdentity
  const expected = evm ? quote.nearIntentsDepositAddress : quote.inboundAddress
  const nativePayment = evm && quote.relayTx && (!quote.relayTx.data || quote.relayTx.data === '0x')
    ? quote.relayTx.to : undefined
  const address = !loading && result && /^[A-Za-z0-9:]{1,160}$/.test(result.address) ? result.address : undefined
  let verdict: Verdict = 'unverified'
  if (loading) verdict = 'checking'
  else if (result && address && nearNetwork(network)) {
    verdict = nearNetwork(network) !== nearNetwork(result.network)
      || (expected && !sameNearDeposit(network, address, expected))
      || (nativePayment && !sameNearDeposit(network, address, nativePayment)) ? 'mismatch' : result.verdict
  }
  return { verdict, address }
}

export function SwapNearDeposit({ review, networkName, device, pairSupported, retry }: {
  review: NonNullable<ReturnType<typeof swapDepositReview>>
  networkName: string
  device: boolean
  pairSupported: boolean
  retry?: { check: () => Promise<boolean>; newQuote: () => void }
}) {
  const { t } = useTranslation('swap')
  const [retrying, setRetrying] = useState<'idle' | 'checking' | 'failed'>('idle')
  const verified = review.verdict === 'verified'
  const checking = !!retry && retrying === 'checking'
  const recheck = async () => {
    if (!retry || checking) return
    setRetrying('checking')
    try { setRetrying(await retry.check() ? 'idle' : 'failed') }
    catch { setRetrying('failed') }
  }
  return (
    <section data-near-review style={{
      padding: '12px 14px', borderRadius: 12, marginBottom: 12, overflowWrap: 'anywhere',
      background: verified ? 'rgba(106,224,184,.06)' : 'rgba(var(--gold-rgb),.05)',
      border: '1px solid ' + (verified ? 'rgba(106,224,184,.36)' : 'var(--line-2)'),
    }}>
      <DepositLabel swap verdict={checking ? 'checking' : review.verdict} address={review.address} networkName={networkName} />
      {retry && (
        <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.5 }}>
          <div role="alert" style={{ color: 'var(--gold)' }}>
            {retrying === 'failed' ? t('nearRecheckFailed') : t('nearSignatureRequired')}
          </div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 6 }}>
            <button type="button" className="kk-pf-link" disabled={checking} data-recheck-near-deposit onClick={recheck}>{t('retry')}</button>
            <button type="button" className="kk-pf-link" data-renew-near-deposit onClick={retry.newQuote}>{t('getNewQuote')}</button>
          </div>
        </div>
      )}
      {verified && <div data-near-device={device ? 'clearsign' : 'vault-only'}
        style={{ marginTop: 7, color: device ? 'var(--teal)' : 'var(--gold)', fontSize: 12, lineHeight: 1.5 }}>
        {device ? t('nearDeviceReview') : pairSupported ? t('nearDeviceUnsupportedFirmware') : t('nearDeviceUnsupportedPair')}
      </div>}
    </section>
  )
}
