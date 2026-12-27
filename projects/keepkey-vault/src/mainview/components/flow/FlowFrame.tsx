/**
 * The device flow dialog, on the preflight console: the KeepKey and where you
 * are on the left, what to do now on the right, the decision row pinned.
 *
 * One frame for connecting, unlocking (PIN, passphrase) and the moments in
 * between, so every step looks like the same dialog. It never covers the top
 * bar (the window stays draggable) and it fits any window down to the app's
 * 600×400 minimum: one column below 760px wide, compact below 820px tall,
 * minimal below 540px tall — the body scrolls, the decision row stays.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { useUiTranslation } from "../../i18n/ui"
import { NAV_HEIGHT } from "../../layout"
import { Z } from "../../lib/z-index"
import { IS_MAC, IS_WINDOWS } from "../../lib/platform"
import { useWindowDrag } from "../../hooks/useWindowDrag"
import { rpcRequest } from "../../lib/rpc"
import { PreflightStyles, usePreflightShort } from "../preflight/PreflightConsole"
import { SpinningDevice } from "../v3/SpinningDevice"
import { CONNECT_STEPS, stepStates, type ConnectStep } from "../../../shared/connect-flow"

const CSS = `
.kk-flow-overlay { position: fixed; left: 0; right: 0; bottom: 0; top: calc(${NAV_HEIGHT} + var(--kk-update-banner-h, 0px)); display: flex; align-items: center; justify-content: center;
  padding: 12px 16px 16px; background: rgba(0,0,0,calc(.72 * var(--veil))); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); animation: kk-flow-in .2s ease-out; }
@keyframes kk-flow-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .kk-flow-overlay { animation: none; } }
.kk-flow { width: min(940px, 100%); max-height: 100%; }
.kk-flow-close { position: absolute; top: 10px; right: 10px; z-index: 3; width: 36px; height: 36px; border-radius: 50%; border: 0; cursor: pointer;
  background: transparent; color: var(--text-2); display: grid; place-items: center; }
.kk-flow-close:hover { color: var(--text-0); background: rgba(var(--tint),.06); }
.kk-flow-close:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
.kk-flow-stage { display: grid; justify-items: center; gap: 12px; }
.kk-flow-chip { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 6px 12px; border-radius: 999px; background: rgba(var(--tint),.04);
  box-shadow: inset 0 0 0 1px rgba(var(--tint),.08); font-size: 12px; color: var(--text-1); }
.kk-flow-chip i { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--c, var(--text-3)); }
.kk-flow-chip[data-pulse] i { animation: kk-flow-pulse 1.5s ease-in-out infinite; }
@keyframes kk-flow-pulse { 50% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .kk-flow-chip[data-pulse] i { animation: none; } }
.kk-flow-steps { list-style: none; width: max-content; max-width: 100%; margin: 4px auto auto; padding: 0; display: grid; gap: 8px; }
/* The device and the steps share one centre line; the space left over goes above and below them. */
.kk-flow-stage { margin-top: auto; }
.kk-flow-stage:last-child { margin-bottom: auto; }
.kk-flow-steps li { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 12px; align-items: center; font-size: 13px; color: var(--text-2); }
.kk-flow-steps li > span { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-family: var(--font-mono); font-size: 11px;
  box-shadow: inset 0 0 0 1px rgba(var(--tint),.2); }
.kk-flow-steps li[data-state="current"] { color: var(--text-0); font-weight: 600; }
.kk-flow-steps li[data-state="current"] > span { color: #17140a; background: linear-gradient(180deg, var(--gold-fill-2), var(--gold-fill-3)); box-shadow: 0 0 18px -4px var(--gold); }
.kk-flow-steps li[data-state="done"] { color: var(--text-1); }
.kk-flow-steps li[data-state="done"] > span { color: var(--teal); box-shadow: inset 0 0 0 1px rgba(var(--teal-rgb),.5); }
.kk-flow-steps li[data-state="problem"] { color: var(--rose); font-weight: 600; }
.kk-flow-steps li[data-state="problem"] > span { color: var(--rose); box-shadow: inset 0 0 0 1px var(--rose); }
.kk-flow-line { display: none; font-family: var(--font-mono); font-size: 11px; letter-spacing: .04em; color: var(--text-1); }
.kk-flow-line b { color: var(--gold); font-weight: 600; }
.kk-flow-line[data-problem] b { color: var(--rose); }
.kk-flow-body { display: flex; flex-direction: column; gap: 16px; }
.kk-flow-error { margin: 0; padding: 10px 12px; border-radius: 10px; font-size: 12.5px; line-height: 1.45; color: var(--text-0);
  background: rgba(var(--rose-rgb),.08); box-shadow: inset 0 0 0 1px rgba(var(--rose-rgb),.35); }
.kk-flow-error b { display: block; color: var(--rose); font-size: 13px; margin-bottom: 2px; }
.kk-flow-code { font-family: var(--font-mono); font-size: 11px; color: var(--text-3); overflow-wrap: anywhere; margin: 0; }
.kk-flow-links { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
/* Right column titles in the flow are the step's instruction: a notch smaller than a page title. */
.kk-flow .kk-pf-title { font-size: clamp(21px, 2.4vw, 28px); }
/* No room for the track: one line says where you are. */
@media (max-height: 540px), (max-width: 760px) {
  .kk-flow-steps { display: none; }
  .kk-flow-line { display: block; }
  .kk-flow-stage { grid-template-columns: auto minmax(0, 1fr); justify-items: start; align-items: center; margin-bottom: auto; }
}
@media (max-height: 540px) {
  .kk-flow-overlay { padding: 6px 8px 8px; }
  .kk-flow .kk-pf-left:not(.kk-pf-split) { padding: 14px 18px 12px; gap: 10px; }
  .kk-flow .kk-pf-split > .kk-pf-body { padding: 14px 18px 8px; gap: 10px; }
  .kk-flow .kk-pf-split > .kk-pf-foot { padding: 8px 18px 12px; }
  .kk-flow .kk-pf-title { font-size: 19px; }
  .kk-flow .kk-pf-lede { font-size: 13px; }
  .kk-flow-body { gap: 10px; }
}
@media (max-width: 760px) { .kk-flow-overlay { padding: 8px; } }
/* Narrow and short (down to the 600×400 floor): the task beats the picture. The status line stays; help links are one tap away on the docs. */
@media (max-height: 540px) and (max-width: 760px) {
  .kk-flow .kk-pf-kicker:not([data-keep]), .kk-flow-device, .kk-flow-links { display: none; }
  .kk-flow-stage { display: block; }
  .kk-flow-stage > div:not(.kk-flow-device) { display: flex !important; flex-wrap: wrap; align-items: center; gap: 6px 12px !important; }
  .kk-flow .kk-pf-left:not(.kk-pf-split) { padding: 10px 18px 8px; }
}
`

/** True while the media query matches (re-evaluated on resize). */
export function useMedia(query: string) {
	const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null
	const [on, setOn] = useState(() => !!get()?.matches)
	useEffect(() => {
		const mq = get()
		if (!mq) return
		const update = () => setOn(mq.matches)
		update()
		mq.addEventListener?.("change", update)
		return () => mq.removeEventListener?.("change", update)
	}, [query])
	return on
}

export interface FlowTrack {
	step: ConnectStep
	problem?: boolean
}

export interface FlowFrameProps {
	/** Small caps over the device, e.g. "Connect your KeepKey". */
	kicker: ReactNode
	/** Keep the kicker on the smallest windows (e.g. "Step 1 of 2" while setting a PIN). */
	keepKicker?: boolean
	title: ReactNode
	lede?: ReactNode
	/** OLED content for the KeepKey (SpinningDevice `screen` slot). */
	screen: ReactNode
	/** What the KeepKey shows, for screen readers. */
	screenLabel: string
	/** No KeepKey plugged in: the device turns slowly and dims. */
	unplugged?: boolean
	/** Status chip under the device. */
	status?: { text: ReactNode; color?: string; pulse?: boolean }
	/** Where the user is on Plug in → Detected → Unlock → Ready. Omitted outside the connect flow. */
	track?: FlowTrack
	/** Use the surrounding startup screen or modal for focus and placement. */
	embedded?: boolean
	/** The startup bar has its own drag handler and a help button. */
	allowHeader?: boolean
	/** Device details and help, independent of the active credential form. */
	aside?: ReactNode
	children?: ReactNode
	/** Decision row (and a hint line), pinned under the body. */
	foot?: ReactNode
	/** Shows the × that closes the dialog (Escape does the same). */
	onClose?: () => void
	closeLabel?: string
	zIndex?: number
	/** Data attribute for tests and automation. */
	testId?: string
}

export function FlowFrame({ kicker, keepKicker, title, lede, screen, screenLabel, unplugged, status, track, embedded, allowHeader, aside, children, foot, onClose, closeLabel, zIndex = Z.dialog, testId }: FlowFrameProps) {
	const uiText = useUiTranslation()
	const windowDrag = useWindowDrag()
	const short = usePreflightShort()
	const tiny = useMedia("(max-height: 540px), (max-width: 760px)")
	const stepLabel: Record<ConnectStep, string> = {
		plug: uiText("Plug in"), detected: uiText("Detected"), unlock: uiText("Unlock"), ready: uiText("Ready"),
	}
	const states = track ? stepStates(track.step, track.problem) : null
	const at = track ? CONNECT_STEPS.indexOf(track.step) : -1

	const titleId = useId()
	const dialogRef = useRef<HTMLDivElement>(null)
	// Take focus on open (it was on the dock button that just unmounted), unless something inside already has it.
	useEffect(() => {
		if (!embedded && !dialogRef.current?.contains(document.activeElement)) dialogRef.current?.focus()
	}, [embedded])

	useEffect(() => {
		if (!onClose) return
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return
			// Escape meant for a dialog opened above this one (pairing, PSBT, …) is not ours.
			const at = document.activeElement
			if (at?.closest('dialog[open], [role="dialog"], [role="alertdialog"]') && !dialogRef.current?.contains(at)) return
			onClose()
		}
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	}, [onClose])

	const panel = (
		<>
			<PreflightStyles />
			<style>{CSS}</style>
			<div ref={dialogRef} tabIndex={embedded ? undefined : -1} style={{ outline: "none" }} className="kk-pf kk-pf-fit kk-flow"
				data-flow={embedded ? testId : undefined} role={embedded ? "group" : "dialog"} aria-modal={embedded || allowHeader ? undefined : true} aria-labelledby={titleId}>
				<div className="kk-pf-left kk-pf-scroll">
					<div className="kk-pf-kicker" data-keep={keepKicker ? "" : undefined}>{kicker}</div>
					<div className="kk-flow-stage">
						<div className="kk-flow-device" style={{ opacity: unplugged ? 0.55 : 1, transition: "opacity .4s" }}>
							<SpinningDevice motion={unplugged ? "sway" : "still"} durationSeconds={9} scale={tiny ? 0.4 : short ? 0.62 : 0.8}
								label={screenLabel} screen={screen} />
						</div>
						<div style={{ display: "grid", gap: 8, justifyItems: tiny ? "start" : "center", minWidth: 0 }}>
							{status && (
								<span className="kk-flow-chip" role="status" data-pulse={status.pulse ? "" : undefined}
									style={{ ["--c" as string]: status.color }}><i />{status.text}</span>
							)}
							{track && states && (
								<span className="kk-flow-line" data-problem={track.problem ? "" : undefined}>
									{uiText("Step {{n}} of {{total}}", { n: at + 1, total: CONNECT_STEPS.length })} · <b>{stepLabel[track.step]}</b>
								</span>
							)}
						</div>
					</div>
					{track && states && (
						<ol className="kk-flow-steps" aria-label={uiText("Progress")}>
							{CONNECT_STEPS.map((s, i) => (
								<li key={s} data-state={states[s]} aria-current={states[s] === "current" || states[s] === "problem" ? "step" : undefined}>
									<span aria-hidden="true">{states[s] === "done" ? "✓" : states[s] === "problem" ? "!" : i + 1}</span>
									{stepLabel[s]}
								</li>
							))}
						</ol>
					)}
					{aside}
				</div>
				<div className="kk-pf-right kk-pf-split">
					<div className="kk-pf-body kk-pf-scroll">
						<div className="kk-flow-body">
							<div style={{ paddingRight: onClose ? 36 : 0 }}>
								<h2 className="kk-pf-title" id={titleId}>{title}</h2>
								{lede && <p className="kk-pf-lede" style={{ marginTop: 8 }}>{lede}</p>}
							</div>
							{children}
						</div>
					</div>
					{foot && <div className="kk-pf-foot">{foot}</div>}
				</div>
				{onClose && (
					<button type="button" className="kk-flow-close" onClick={onClose} aria-label={closeLabel ?? uiText("Close")}>
						<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
					</button>
				)}
			</div>
		</>
	)
	if (embedded) return panel

	return (
		<>
		{/* Covers the top bar so the app behind stays out of reach, but the window can still be dragged by it. */}
		{!allowHeader && <div className={IS_MAC ? "electrobun-webkit-app-region-drag" : undefined} aria-hidden="true"
			onMouseDown={windowDrag?.onMouseDown}
			onDoubleClick={IS_WINDOWS ? () => { void rpcRequest("windowMaximize").catch(() => {}) } : undefined}
			style={{ position: "fixed", top: 0, left: 0, right: 0, height: NAV_HEIGHT, zIndex }} />}
		<div className="kk-flow-overlay" style={{ zIndex }} data-flow={testId}>
			{panel}
		</div>
		</>
	)
}
