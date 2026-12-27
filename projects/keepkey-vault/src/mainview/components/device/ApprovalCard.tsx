import { useUiTranslation } from '../../i18n/ui'
import type { ApprovalBadge, ApprovalLine, ApprovalRow, ApprovalSummary } from '../../../shared/approval-summary'

const BADGE: Record<ApprovalBadge, { text: string; color: string }> = {
	device: { text: 'KeepKey verified', color: 'var(--green-4)' },
	desktop: { text: 'Desktop checked', color: 'var(--gold)' },
	none: { text: 'Not verified', color: 'var(--text-2)' },
}

/** The three rows with the one red strip and the one amber line. */
export function ApprovalCard({ summary }: { summary: ApprovalSummary }) {
	const uiText = useUiTranslation()
	const line = (l: ApprovalLine) => (typeof l === 'string' ? l : uiText(l.text, l.values))
	const row = (id: string, label: string, r: ApprovalRow) => {
		const badge = BADGE[r.badge]
		return (
			<div data-approval-row={id} style={{ display: 'grid', gridTemplateColumns: '84px minmax(0,1fr)', gap: 10, padding: '10px 0', borderTop: '1px solid rgba(var(--tint),0.08)' }}>
				<div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-2)', paddingTop: 3 }}>{label}</div>
				<div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
					<div style={{ float: 'right', marginLeft: 8, fontSize: 11, color: badge.color, border: `1px solid ${badge.color}`, borderRadius: 99, padding: '0 8px' }}>{uiText(badge.text)}</div>
					{/* A long message scrolls inside its row, so the decision stays on screen. */}
					<div style={{ maxHeight: 150, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
						{r.lines.map((l, i) => <div key={i} style={{ fontSize: i ? 13 : 15, color: i ? 'var(--text-1)' : 'var(--text-0)' }}>{line(l)}</div>)}
					</div>
					{id === 'who' && summary.destinations ? summary.destinations.map((dest, index) => (
						<div key={index} data-approval-destination style={{ marginTop: 8 }}>
							<div style={{ fontSize: 12, color: 'var(--text-1)' }}>
								{uiText(dest.label)}{dest.unverified && <span> · {uiText('Not verified')}</span>}
							</div>
							<bdi dir="ltr" data-approval-address style={{ display: 'block', fontFamily: 'var(--font-mono)', fontSize: 12, wordBreak: 'break-all' }}>{dest.address}</bdi>
							{dest.amount && <strong data-approval-amount>{dest.amount}</strong>}
						</div>
					)) : r.addresses.map((a, index) => <div key={index} style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-1)', wordBreak: 'break-all' }}>{a}</div>)}
				</div>
			</div>
		)
	}
	const box = (color: string, bg: string) => ({ border: `1px solid ${color}`, background: bg, borderRadius: 8, padding: '8px 12px', fontSize: 13, color: 'var(--text-0)', overflowWrap: 'anywhere' as const })
	return (
		<div data-approval-card style={{ display: 'flex', flexDirection: 'column', gap: 8, textAlign: 'left' }}>
			{summary.danger && <div role="alert" data-approval-danger style={box('rgb(239,68,68)', 'rgba(239,68,68,0.25)')}>{line(summary.danger)}</div>}
			<div>
				{row('what', uiText('What'), summary.what)}
				{row('stake', uiText('At stake'), summary.atStake)}
				{row('who', uiText('Who'), summary.who)}
			</div>
			{summary.memos?.map(memo => (
				<div key={memo.output} data-approval-memo={memo.output} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
					<strong>{uiText('Memo')} · {uiText("Output")} {memo.output}</strong>
					{memo.text
						? <bdi style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{memo.text}</bdi>
						: <div role="alert">{uiText("OP_RETURN data is present but cannot be shown as readable text. Review the raw payload and device.")}</div>}
				</div>
			))}
			{summary.notice && <div data-approval-notice style={box('rgba(var(--gold-rgb),0.7)', 'rgba(var(--gold-rgb),0.12)')}>{line(summary.notice)}</div>}
		</div>
	)
}
