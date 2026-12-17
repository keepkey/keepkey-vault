import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nearNetwork, sameNearDeposit, type NearDepositIdentity } from '../../shared/near-deposit'
import type { SwapQuote } from '../../shared/types'
import { rpcRequest } from '../lib/rpc'

type Verdict = NearDepositIdentity['verdict'] | 'checking'

function DepositLabel({ verdict, address, networkName }: {
  verdict: Verdict; address?: string; networkName: string
}) {
  const { t } = useTranslation('common')
  const text = {
    checking: t('nearDeposit.checking', 'Checking with NEAR Intents…'),
    verified: t('nearDeposit.verified', 'NEAR Intents deposit'),
    'not-found': t('nearDeposit.unknown', 'Address not recognized by NEAR 1Click'),
    mismatch: t('nearDeposit.mismatch', 'NEAR Intents address or network mismatch'),
    unverified: t('nearDeposit.unverified', 'Could not verify with NEAR Intents'),
  }[verdict]
  const color = verdict === 'verified' ? 'var(--teal)' : verdict === 'checking' ? 'var(--text-1)'
    : verdict === 'unverified' ? 'var(--gold)' : 'var(--rose)'
  return (
    <div role="status" data-near-deposit={verdict} style={{ minWidth: 0, fontSize: 12, lineHeight: 1.5 }}>
      <span style={{ color, fontWeight: 600 }}>{text}</span>
      <span style={{ color: 'var(--text-1)' }}> · {networkName}</span>
      {address && <bdi dir="ltr" style={{ display: 'block', color: 'var(--text-0)', fontFamily: 'var(--font-mono, monospace)', fontSize: 12, overflowWrap: 'anywhere', userSelect: 'text' }}>{address}</bdi>}
      {verdict === 'verified' && <div style={{ fontSize: 11, color: 'var(--text-1)' }}>
        {t('nearDeposit.scope', '1Click signed this address. Check the order separately.')}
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

export function SwapNearDeposit({ quote, network, networkName, preview, loading }: {
  quote: SwapQuote; network: string; networkName: string; preview?: NearDepositIdentity; loading: boolean
}) {
  if (quote.swapper !== 'NEAR Intents' && quote.integration !== 'nearIntents') return null
  const evm = network.startsWith('eip155:')
  // For ERC-20 the inbound address may be the token contract. Only display
  // the recipient decoded by Bun from the actual transaction preview.
  const result = evm ? preview : quote.nearDepositIdentity
  const expected = evm ? quote.nearIntentsDepositAddress : quote.inboundAddress
  const address = !loading && result && /^[A-Za-z0-9:]{1,160}$/.test(result.address) ? result.address : undefined
  let verdict: Verdict = 'unverified'
  if (loading) verdict = 'checking'
  else if (result && address && nearNetwork(network)) {
    verdict = nearNetwork(network) !== nearNetwork(result.network)
      || (expected && !sameNearDeposit(network, address, expected)) ? 'mismatch' : result.verdict
  }
  return (
    <div style={{ padding: '10px 12px', border: '1px solid var(--line-2)', borderRadius: 12, margin: '8px 0' }}>
      <DepositLabel verdict={verdict} address={address} networkName={networkName} />
    </div>
  )
}
