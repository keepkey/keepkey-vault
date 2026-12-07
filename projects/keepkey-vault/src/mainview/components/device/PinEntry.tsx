import { useUiTranslation } from "../../i18n/ui"
import { useState, useEffect, useCallback } from "react"
import { useTranslation } from "react-i18next"
import type { PinRequestType } from "../../../shared/types"
import { FlowFrame, type FlowTrack } from "../flow/FlowFrame"
import { OledPinMatrix } from "../flow/ConnectFlow"
import { Z } from "../../lib/z-index"
import { rpcRequest } from "../../lib/rpc"
import { DOCS_LINKS, watch } from "../../../shared/docs-links"
import { DocsLink } from "../DocsLink"

interface PinEntryProps {
	type?: PinRequestType
	failed?: boolean
	/** Device's Failure for the last PIN sent; code 7 = Failure_PinInvalid. */
	errorDetail?: { code?: number; message?: string } | null
	/** Bumps on every device PinMatrixRequest (new scramble). */
	requestSeq?: number
	onSubmit: (pin: string) => void
	onCancel: () => void
	onWipe?: () => Promise<void>
	wipeDeferred?: boolean
	onCancelDeferredWipe?: () => Promise<void>
	/** False while the device counts down after wrong PINs: it reads nothing, so typed PINs are lost. */
	deviceAsking?: boolean
	/** Unlocking before the wallet opens: show where this sits on the connect flow. */
	track?: FlowTrack
}

const TITLE_KEYS: Record<PinRequestType, string> = {
	"current": "pin.enterPin",
	"new-first": "pin.createPin",
	"new-second": "pin.confirmPin",
}

const DESCRIPTION_KEYS: Record<PinRequestType, string> = {
	"current": "pin.enterDescription",
	"new-first": "pin.createDescription",
	"new-second": "pin.confirmDescription",
}

/* Pad left, entry right; stacks under 420px of column width. Keys are hairline
   cells like the recovery cipher, tall enough to hit on a touch screen. */
const PIN_CSS = `
.kk-pin { display: flex; gap: 18px; align-items: stretch; flex-wrap: wrap; }
.kk-pin-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: min(100%, 222px); flex: none;
  border-top: 1px solid rgba(255,255,255,.1); border-left: 1px solid rgba(255,255,255,.1); border-radius: 12px; overflow: hidden; }
.kk-pin-key { height: clamp(44px, 8.5vh, 64px); }
@media (max-height: 540px) and (max-width: 760px) { .kk-pin-key { height: 38px; } .kk-pin { gap: 12px; } }
.kk-pin-key span { width: 7px; height: 7px; }
.kk-pin-side { flex: 1 1 140px; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.kk-pin-field { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid rgba(255,255,255,.14); padding: 4px 0 6px; }
.kk-pin-field[data-error] { border-bottom-color: var(--rose); }
.kk-pin-dots { flex: 1; min-width: 0; display: grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap: 2px; font-family: var(--font-mono); font-size: 20px; color: var(--gold); line-height: 1.2; text-align: center; }
.kk-pin-field[data-error] .kk-pin-dots { color: var(--rose); }
.kk-pin-dots > span { display: block; width: 6px; height: 6px; margin: 9px auto; border-radius: 50%; background: currentColor; font-size: 0; }
.kk-pin-back { flex: none; width: 44px; height: 44px; border: 0; border-radius: 10px; background: transparent; color: var(--text-1); cursor: pointer; display: grid; place-items: center; }
.kk-pin-back:hover:not(:disabled) { color: var(--text-0); background: rgba(255,255,255,.06); }
.kk-pin-back:disabled { opacity: .35; cursor: default; }
.kk-pin-back:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
`

const PIN_ANIMATIONS = `
	@keyframes pinDotPop {
		0%   { transform: scale(0.5); opacity: 0; }
		60%  { transform: scale(1.2); }
		100% { transform: scale(1); opacity: 1; }
	}
	@keyframes pinShake {
		0%, 100% { transform: translateX(0); }
		10%, 50%, 90% { transform: translateX(-4px); }
		30%, 70% { transform: translateX(4px); }
	}
	@keyframes pinErrorFadeIn {
		0%   { opacity: 0; transform: translateY(-4px); }
		100% { opacity: 1; transform: translateY(0); }
	}
`

/**
 * PIN entry pad matching KeepKey's scrambled 3x3 layout.
 * The device screen shows scrambled numbers; the user taps
 * position-based buttons (1-9) on this grid.
 */
export function PinEntry({ type = "current", failed, errorDetail, requestSeq, onSubmit, onCancel, onWipe, deviceAsking = true, wipeDeferred = false, onCancelDeferredWipe, track }: PinEntryProps) {
  const uiText = useUiTranslation()

	const { t } = useTranslation("device")
	const [pin, setPin] = useState("")
	const [showError, setShowError] = useState(false)
	const [showWipeConfirm, setShowWipeConfirm] = useState(false)
	const [wipeAcknowledged, setWipeAcknowledged] = useState(false)
	const [wiping, setWiping] = useState(false)
	const [wipeError, setWipeError] = useState<string | null>(null)
	// Cancel during the countdown asks first: stopping can cost a whole new wait.
	const [confirmStop, setConfirmStop] = useState(false)
	const showingWipe = showWipeConfirm || wipeDeferred
	useEffect(() => { if (deviceAsking) setConfirmStop(false) }, [deviceAsking])
	// A wipe put off until the replug is not a failure: the translated replug hint
	// says what to do. Dropping the error whenever the deferral starts or ends keeps
	// Desktop's English deferral text from showing as "Wipe failed" (KEEPKEY-197).
	useEffect(() => { setWipeError(null) }, [wipeDeferred])

	// Show error banner when failed prop becomes true
	useEffect(() => {
		if (failed) setShowError(true)
	}, [failed])

	// The device re-scrambles on every PinMatrixRequest, so a partial entry is stale.
	useEffect(() => { setPin("") }, [requestSeq])

	// Reset pin when type changes (e.g. new-first -> new-second)
	useEffect(() => {
		setPin("")
		setShowWipeConfirm(false)
		setWipeAcknowledged(false)
	}, [type])

	const handleWipe = useCallback(async () => {
		if (!onWipe) return
		setWiping(true)
		setWipeError(null)
		try {
			await onWipe()
		} catch (e: any) {
			console.error("wipeDevice from PIN:", e)
			setWipeError(e?.message || String(e))
		} finally {
			setWiping(false)
		}
	}, [onWipe])

	const handleDigit = useCallback((digit: string) => {
		if (!deviceAsking) return
		setShowError(false)
		setPin((p) => (p.length < 9 ? p + digit : p))
	}, [deviceAsking])

	const handleBackspace = useCallback(() => {
		setPin((p) => p.slice(0, -1))
	}, [])

	const handleSubmit = useCallback(() => {
		if (pin.length > 0 && deviceAsking) {
			onSubmit(pin)
			setPin("")
		}
	}, [pin, onSubmit, deviceAsking])

	// Keyboard support: 1-9 digits, backspace, enter
	useEffect(() => {
		if (showingWipe) return
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key >= "1" && e.key <= "9") {
				handleDigit(e.key)
			} else if (e.key === "Backspace") {
				handleBackspace()
			} else if (e.key === "Enter") {
				handleSubmit()
			}
		}
		window.addEventListener("keydown", onKeyDown)
		return () => window.removeEventListener("keydown", onKeyDown)
	}, [showingWipe, handleDigit, handleBackspace, handleSubmit])

	// KeepKey PIN pad layout: 7 8 9 / 4 5 6 / 1 2 3
	const rows = [
		["7", "8", "9"],
		["4", "5", "6"],
		["1", "2", "3"],
	]
	const wrong = showError && type === "current"
	const setupStep = type === "new-first" ? 1 : type === "new-second" ? 2 : 0

	const wipePanel = (
		<div className="kk-flow-error" style={{ display: "grid", gap: 10 }} data-pin-wipe>
			<div><b>{t("pin.wipeWarningTitle")}</b>{t("pin.wipeWarningDescription")}</div>
			<label className="kk-pf-check" style={{ marginTop: 0 }}>
				<input type="checkbox" checked={wipeAcknowledged} onChange={(e) => setWipeAcknowledged(e.target.checked)} />
				<span style={{ fontWeight: 500 }}>{t("pin.wipeAcknowledge")}</span>
			</label>
			{wiping && <span style={{ color: "var(--gold)", fontSize: 12 }}>{t("pin.wipeConfirmOnDevice")}</span>}
			{wipeDeferred && <span style={{ color: "var(--gold)", fontSize: 12 }}>{t("replugToWipe", { ns: "nav" })}</span>}
			{wipeError && !wipeDeferred && <span style={{ color: "var(--rose)", fontSize: 12 }}>{t("pin.wipeFailed", { error: wipeError })}</span>}
		</div>
	)

	const pad = (
		<div className="kk-pin" data-pin-pad>
			<div className="kk-pin-grid" style={{ opacity: deviceAsking ? 1 : 0.4 }}>
				{rows.flat().map((digit) => (
					<button key={digit} type="button" className="kk-pf-pos kk-pin-key" onClick={() => handleDigit(digit)}
						disabled={pin.length >= 9 || !deviceAsking} aria-label={uiText("Position {{n}}", { n: digit })}>
						<span />
					</button>
				))}
			</div>
			<div className="kk-pin-side">
				<div className="kk-pin-field" data-error={showError ? "" : undefined}
					style={showError ? { animation: "pinShake 0.4s ease-out" } : undefined}>
					<span role="status" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>
						{uiText("{{count}} digits entered", { count: pin.length })}
					</span>
					<span className="kk-pin-dots" aria-hidden="true">
						{pin.length > 0
							? pin.split("").map((_, i) => <span key={i} style={{ animation: `pinDotPop 0.15s ease-out ${i * 0.03}s both` }}>{"•"}</span>)
							: " "}
					</span>
					<button type="button" className="kk-pin-back" onClick={handleBackspace} disabled={pin.length === 0} aria-label={t("pin.backspace")}>
						<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" /><path d="M12 9l6 6M18 9l-6 6" />
						</svg>
					</button>
				</div>
				{wrong && (
					<p className="kk-flow-error" role="alert" style={{ animation: "pinErrorFadeIn 0.25s ease-out" }}>
						<b>{t("pin.incorrectPin")}</b>
						{errorDetail?.code !== undefined && errorDetail.code !== 7 && errorDetail.message
							? `Device: ${errorDetail.message}`
							: t("pin.tryAgainDescription")}
					</p>
				)}
				{!deviceAsking && (
					<p className="kk-pf-note" style={{ fontSize: 12 }}>
						{t("pin.waitingForDevice", { defaultValue: "Waiting for your KeepKey. After wrong PINs it makes you wait before it asks again; the keypad turns on when it does." })}
					</p>
				)}
			</div>
		</div>
	)

	const foot = confirmStop && !deviceAsking && !showingWipe ? (
		<div data-testid="pin-stop-confirm">
			<p className="kk-pf-note">{t("pin.stopWhileWaiting")}</p>
			<div className="kk-pf-actions">
				<button type="button" className="kk-pf-cancel" onClick={onCancel}>{t("pin.stopAnyway")}</button>
				<button type="button" className="kk-pf-go" onClick={() => setConfirmStop(false)}>{t("pin.keepWaiting")}</button>
			</div>
		</div>
	) : showingWipe ? (
		<div className="kk-pf-actions">
			<button type="button" className="kk-pf-cancel" disabled={wiping}
				onClick={async () => {
					try {
						if (wipeDeferred) await onCancelDeferredWipe?.()
						setShowWipeConfirm(false)
						setWipeAcknowledged(false)
						setWipeError(null)
					} catch (e: any) { setWipeError(e?.message || String(e)) }
				}}>
				{t("cancel", { ns: "common" })}
			</button>
			<button type="button" className="kk-pf-go kk-pf-go-danger" onClick={handleWipe} disabled={!wipeAcknowledged || wiping || wipeDeferred}>
				{wiping ? t("pin.wiping") : t("pin.wipeDevice")}
			</button>
		</div>
	) : (
		<>
			{/* Cancel only while unlocking, as before: setting a PIN finishes on the device. */}
			<div className={`kk-pf-actions${type === "current" ? "" : " kk-pf-wrap"}`}>
				{type === "current" && <button type="button" className="kk-pf-cancel" onClick={deviceAsking ? onCancel : () => setConfirmStop(true)}>{t("cancel", { ns: "common" })}</button>}
				<button type="button" className="kk-pf-go" onClick={handleSubmit} disabled={pin.length === 0 || !deviceAsking}>
					{type === "current" ? t("pin.unlock") : t("confirm", { ns: "common" })}
				</button>
			</div>
			{type === "current" && onWipe && (
				<button type="button" className="kk-pf-link" style={{ justifySelf: "center", color: "var(--text-2)", fontSize: 11 }} onClick={() => setShowWipeConfirm(true)}>
					{t("pin.forgotPinWipe")}
				</button>
			)}
		</>
	)

	return (
		<FlowFrame
			testId="pin"
			zIndex={Z.overlay + 10}
			kicker={setupStep ? t("pin.setupStep", { step: setupStep }) : uiText("Unlock your KeepKey")}
			keepKicker={!!setupStep}
			title={t(TITLE_KEYS[type])}
			lede={t(DESCRIPTION_KEYS[type])}
			screen={<OledPinMatrix />}
			screenLabel={uiText("Your KeepKey shows a scrambled number grid")}
			status={{ text: deviceAsking ? uiText("Look at your KeepKey") : uiText("Waiting for your KeepKey"), color: "var(--gold)", pulse: !deviceAsking }}
			track={track}
			foot={foot}
		>
			<style>{PIN_ANIMATIONS + PIN_CSS}</style>
			{/* openUrl RPC: target="_blank" is a dead click in Electrobun. */}
			<div className="kk-flow-links">
				<button type="button" className="kk-pf-link" onClick={() => rpcRequest("openUrl", { url: DOCS_LINKS.pinScrambled }).catch(() => {})}>
					{t("pin.howPinWorks")}
				</button>
				<DocsLink href={watch('intro-more-forgot-pin')} label={uiText("Watch video")} />
			</div>
			{showingWipe ? wipePanel : pad}
		</FlowFrame>
	)
}
