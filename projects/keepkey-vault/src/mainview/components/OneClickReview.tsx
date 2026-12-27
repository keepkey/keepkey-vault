import { useUiTranslation } from '../i18n/ui'
import { useEffect, useState } from 'react'
import type { OneClickReview } from '../../shared/near-oneclick'

export function OneClickSummary({ review, input, output, expires }: {
  review: OneClickReview; input: string; output: string; expires?: number
}) {
  const uiText = useUiTranslation()
  const until = Math.min(expires ?? Infinity, review.expiresAt)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= until) clearInterval(timer)
    }, 500)
    return () => clearInterval(timer)
  }, [until])
  const left = Math.max(0, Math.ceil((until - now) / 1000))
  return <div style={{ borderLeft: '2px solid var(--gold)', padding: '2px 12px', margin: '10px 0',
    fontSize: 13, lineHeight: 1.55, overflowWrap: 'anywhere' }}>
    <strong>{'NEAR 1Click'} · {uiText("Signed quote")}</strong>
    <span role="timer" style={{ color: 'var(--gold)', marginLeft: 8, fontVariantNumeric: 'tabular-nums' }}>
      {left ? uiText("{{seconds}}s left", { seconds: left }) : uiText("Expired · refresh quote")}
    </span>
    <div>{uiText("Minimum {{amount}} {{asset}}", { amount: review.minimum, asset: output })} · {uiText("Payout and refund to Ethereum account 1")}</div>
    <div style={{ opacity: 0.82, fontSize: 12 }}>
      {review.withdrawFee != null && <>{uiText("Withdrawal fee included")} · {review.withdrawFee} {output}<br /></>}
      {review.refundFee != null && <>{uiText("Fee if refunded")} · {review.refundFee} {input}<br /></>}
      {uiText("Check all four screens on KeepKey. Advance three times, then hold to sign.")}
    </div>
  </div>
}
