import { useEffect, useReducer, type ReactNode } from 'react'
import { useUiTranslation } from '../../i18n/ui'
import { assetDataReady, getAsset } from '../../../shared/assetLookup'
import { units as formatUnits } from '../../../shared/clearsign-risk'
import { CHAINS } from '../../../shared/chains'
import { getDateLocale } from '../../lib/date-locale'
import { DEVICE_CANNOT_SHOW, type ApprovalFact, type ApprovalLine, type ApprovalSummary } from '../../../shared/approval-summary'
import './ApprovalCard.css'

/** A full address in groups of four, ends heavier: easier to compare with the
 *  device. The gaps are margins, so a copy holds the plain address. */
export function FullAddress({ value }: { value: string }) {
	const groups = /^0x[0-9a-fA-F]{40}$/.test(value) ? [value.slice(0, 6), ...value.slice(6).match(/.{1,4}/g)!] : value.match(/.{1,4}/g) ?? []
	return <bdi dir="ltr" data-approval-address className="kk-ac-address">{groups.map((group, i) =>
		<span key={i} data-end={i === 0 || i === groups.length - 1 ? '' : undefined}>{group}</span>)}</bdi>
}

const textOf = (line: ApprovalLine | undefined) => (typeof line === 'string' ? undefined : line?.text)

/**
 * What a request does, once: a title that says it, one warning at most, then
 * the facts. Only exceptions are marked; a normal row carries no badge.
 */
export function ApprovalCard({ summary, compact, deviceNoteElsewhere }: {
	summary: ApprovalSummary
	/** Under another title, on the device confirm step. */
	compact?: boolean
	/** The caller already says that the KeepKey cannot show this. */
	deviceNoteElsewhere?: boolean
}) {
	const uiText = useUiTranslation()
	// Token names load after the first paint.
	const [, redraw] = useReducer((n: number) => n + 1, 0)
	useEffect(() => { let on = true; void assetDataReady().then(() => { if (on) redraw() }); return () => { on = false } }, [])
	const line = (l: ApprovalLine) => (typeof l === 'string' ? l : uiText(l.text, l.values))
	const { what, atStake, who, calls } = summary
	const destinations = summary.destinations

	// "Send" and its amount are one fact, so they are one sentence.
	const verb = textOf(what.lines[0]), first = atStake.lines[0]
	const joined = !summary.facts && typeof first === 'string' && (destinations?.length ?? 1) <= 2 && !atStake.unknown
		? verb === 'Send' || verb === 'Send tokens' ? uiText('Send {{amount}}', { amount: first })
			: verb === 'Swap' ? uiText('Swap {{amount}}', { amount: first }) : undefined : undefined
	const oneSend = !!joined && verb !== 'Swap' && (destinations?.length ?? 1) <= 1
	const title = oneSend || verb === 'Swap' ? joined ?? line(what.lines[0] ?? '') : line(what.lines[0] ?? '')
	const said = title === joined ? 1 : 0
	const perOutput = new Set((destinations ?? []).map((d) => d.amount))
	const rest = atStake.lines.slice(said)
		.filter((l) => !(destinations && destinations.length > 1 && typeof l === 'string' && perOutput.has(l)))
	const fees = rest.filter((l) => textOf(l) === 'Network fee up to {{fee}}')
	// The danger line already says it.
	const stakes = rest.filter((l) => !fees.includes(l) && l !== summary.notice && !(summary.danger && textOf(l) === 'Everything your Safe holds'))

	// On the KeepKey step the rows are there to compare; the short line about them was already accepted.
	const notice = summary.notice && !(compact && summary.facts && typeof summary.notice !== 'string') && !(deviceNoteElsewhere && textOf(summary.notice) === DEVICE_CANNOT_SHOW) ? summary.notice : null
	const party = verb === 'Send' || verb === 'Send tokens' ? uiText('To') : calls ? uiText('Your Safe') : uiText('Who')
	const fact = (key: string, label: string, body: ReactNode) => <div key={key} className="kk-ac-fact"><div className="kk-ac-label">{label}</div>{body}</div>

	const orderFact = ({ label, text, address, units, time, flag }: ApprovalFact, i: number) => {
		// The name comes from the app's own list; without reviewed decimals the amount stays exactly as signed.
		const listed = (chainId: number | string) => units && (getAsset(`eip155:${chainId}/erc20:${units.token.toLowerCase()}`) ?? getAsset(`eip155:${chainId}/bep20:${units.token.toLowerCase()}`))?.symbol
		const symbol = units && listed(units.chainId)
		// A token address from another network: the usual sign of a request sent to the wrong one.
		const elsewhere = units && !symbol ? CHAINS.find((c) => c.chainFamily === 'evm' && listed(c.chainId!)) : undefined
		return <div key={i} className="kk-ac-fact" data-approval-fact>
			<div className="kk-ac-label">{line(label)}{flag && <> · <em>{line(flag)}</em></>}</div>
			{text !== undefined && <div className="kk-ac-value">{line(text)}</div>}
			{time !== undefined && <div className="kk-ac-value">{Number.isFinite(time) ? new Date(time * 1000).toLocaleString(getDateLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : '—'}</div>}
			{units && <>
				<div className="kk-ac-value">{units.amount && units.decimals !== undefined ? `${formatUnits(units.amount, units.decimals)} ` : ''}{symbol ?? uiText('Unknown token')}</div>
				{elsewhere && <div className="kk-ac-label"><em>{uiText('This address is {{token}} on {{network}}. Check that the network is right.', { token: listed(elsewhere.chainId!)!, network: elsewhere.coin })}</em></div>}
				{units.amount && <div className="kk-ac-label">{units.decimals !== undefined
					? uiText('Exact number signed: {{amount}}. The token reports {{decimals}} decimals.', { amount: units.amount, decimals: units.decimals })
					: uiText('{{amount}} of its smallest units. Its decimals are not known here.', { amount: units.amount })}</div>}
				<FullAddress value={units.token} />
			</>}
			{address && <FullAddress value={address} />}
		</div>
	}

	return (
		<div data-approval-card data-tone={summary.tone} className="kk-ac" data-compact={compact ? '' : undefined}>
			<div data-approval-row="what">
				<h2 className="kk-ac-title">{title}</h2>
				{/* A long message scrolls inside its row, so the decision stays on screen. */}
				{what.lines.length > 1 && <div className="kk-ac-body">{what.lines.slice(1).map((l, i) => <div key={i}>{line(l)}</div>)}</div>}
			</div>
			{summary.danger && <p role="alert" data-approval-danger className="kk-ac-warning" data-level="danger">{line(summary.danger)}</p>}
			{notice && <p data-approval-notice className="kk-ac-warning">{line(notice)}</p>}
			<div className="kk-ac-facts">
				{calls && <ol className="kk-ac-calls" data-approval-calls>
					{calls.map((call, i) => <li key={i} data-unread={call.unread ? '' : undefined}>
						<span aria-hidden="true">{i + 1}</span>
						<div><b>{line(call.text)}</b>{(call.label || call.name) && <div className="kk-ac-label">{[call.label && line(call.label), call.name].filter(Boolean).join(' · ')}</div>}
							{calls.findIndex((c) => c.address === call.address) < i
								? <div className="kk-ac-label">{uiText('Same address as call {{n}}', { n: calls.findIndex((c) => c.address === call.address) + 1 })}</div>
								: <FullAddress value={call.address} />}</div>
					</li>)}
				</ol>}
				{summary.callTokens && fact('tokens', uiText('Names these tokens give themselves'), summary.callTokens.map((token) => <div key={token.address} className="kk-ac-token"><span>{token.symbol}</span><FullAddress value={token.address} /></div>))}
				{summary.facts ? summary.facts.map(orderFact) : <>
				<div data-approval-row="stake">
					{/* The amount is in the title; assistive text and tests still find it in its row. */}
					{said > 0 && <span className="kk-ac-sr">{String(first)}</span>}
					{stakes.length > 0 && <div className="kk-ac-fact kk-ac-body">{stakes.map((l, i) => <div key={i}>{line(l)}</div>)}</div>}
				</div>
				<div data-approval-row="who">
					{destinations
						? destinations.map((dest, index) => <div key={index} data-approval-destination className="kk-ac-fact">
							<div className="kk-ac-label">{uiText(dest.label)}{dest.unverified && <> · <em>{uiText('Not verified')}</em></>}</div>
							{dest.amount && <strong data-approval-amount className={oneSend ? 'kk-ac-sr' : undefined}>{dest.amount}</strong>}
							<FullAddress value={dest.address} />
						</div>)
						: who.labels ? who.addresses.map((address, i) => fact(address + i, who.labels?.[i] ? line(who.labels[i]!) : party, <>
							{i === 0 && <div className="kk-ac-name">{who.lines.map(line).join(' ')}</div>}
							<FullAddress value={address} />
						</>))
						: (who.lines.length > 0 || who.addresses.length > 0) && fact('who', party, <>
							{!(calls && textOf(who.lines[0]) === 'Not identified') && who.lines.map((l, i) => <div key={i} className="kk-ac-name">{line(l)}</div>)}
							{who.addresses.map((address, i) => <FullAddress key={i} value={address} />)}
						</>)}
				</div>
				</>}
				{!summary.facts && fees.map((l, i) => <div key={i} className="kk-ac-fact kk-ac-quiet"><span className="kk-ac-label">{uiText('Network fee, at most')}</span><span>{typeof l === 'string' ? l : l.values?.fee}</span></div>)}
			</div>
			{summary.memos?.map(memo => (
				<div key={memo.output} data-approval-memo={memo.output} className="kk-ac-fact">
					<div className="kk-ac-label">{uiText('Memo')} · {uiText("Output")} {memo.output}</div>
					{memo.text
						? <bdi style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{memo.text}</bdi>
						: <div role="alert" className="kk-ac-warning">{uiText("OP_RETURN data is present but cannot be shown as readable text. Review the raw payload and device.")}</div>}
				</div>
			))}
		</div>
	)
}
