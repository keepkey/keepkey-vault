import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nearNetwork, sameNearDeposit, type NearDepositIdentity } from '../../shared/near-deposit'
import type { SwapQuote } from '../../shared/types'
import { isNearIntentsRoute } from '../../shared/swap-deposit-routing'

type Verdict = NearDepositIdentity['verdict'] | 'checking'

function DepositLabel({ verdict, address, networkName }: {
  verdict: Verdict; address?: string; networkName: string
}) {
  const { t } = useTranslation('swap')
  const text = {
    checking: t('nearDeposit.checking'),
    verified: t('nearAddressVerified'),
    'not-found': t('nearDeposit.unknown'),
    mismatch: t('nearDeposit.mismatch'),
    unverified: t('nearDeposit.unverified'),
  }[verdict]
  const color = verdict === 'verified' ? 'var(--teal)' : verdict === 'checking' ? 'var(--text-1)'
    : verdict === 'unverified' ? 'var(--gold)' : 'var(--rose)'
  return (
    <div role="status" data-near-deposit={verdict} style={{ minWidth: 0, fontSize: 14, lineHeight: 1.5 }}>
      <span style={{ color, fontWeight: 600 }}>{verdict === 'verified' && <span aria-hidden="true">✓ </span>}{text}</span>
      <div style={{ marginTop: 5, color: 'var(--text-1)', fontSize: 12 }}>{t('nearDepositAddress')} · {networkName}</div>
      {address && <bdi dir="ltr" style={{ display: 'block', color: 'var(--text-0)', fontFamily: 'var(--font-mono, monospace)', fontSize: 13, overflowWrap: 'anywhere', userSelect: 'text' }}>{address}</bdi>}
      {verdict === 'verified' && <div style={{ fontSize: 12, color: 'var(--text-1)' }}>
        {t('nearAddressScope')}
      </div>}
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
      background: verified ? 'rgba(106,224,184,.06)' : 'rgba(233,196,106,.05)',
      border: '1px solid ' + (verified ? 'rgba(106,224,184,.36)' : 'var(--line-2)'),
    }}>
      <DepositLabel verdict={checking ? 'checking' : review.verdict} address={review.address} networkName={networkName} />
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
