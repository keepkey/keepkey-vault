/**
 * Before the wallet opens: one flow dialog that says where the KeepKey is —
 * plugged in, detected, locked, waiting for the PIN — and the one thing to do
 * next. Closing it is always allowed: the view-only screen (saved wallets,
 * watch-only import) stays underneath, and a pill at the bottom brings the
 * flow back, so nobody is ever stuck behind a dialog.
 */
import type { ReactNode } from "react"
import { useUiTranslation } from "../../i18n/ui"
import { NAV_HEIGHT } from "../../layout"
import { OledText } from "../v3"
import { FlowFrame } from "./FlowFrame"
import { connectStep, type ConnectView } from "../../../shared/connect-flow"
import { LinuxUdevWarning } from "../LinuxUdevWarning"

/** The scrambled PIN matrix as a shape only: the real digits are on the KeepKey. */
export function OledPinMatrix() {
	return (
		<div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 28 }}>
			<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 34px)", rowGap: 4, fontSize: 26, fontWeight: 700, lineHeight: 1.2, textAlign: "center", opacity: 0.9 }}>
				{Array.from({ length: 9 }, (_, i) => <span key={i}>?</span>)}
			</div>
		</div>
	)
}

const ROSE = "var(--rose)", GOLD = "var(--gold)", TEAL = "var(--teal)", DIM = "var(--text-3)"

export interface ConnectFlowProps {
	view: ConnectView
	/** The step's instruction and its one-line explanation (copy lives with the caller's i18n keys). */
	title: string
	lede?: string
	/** Raw technical code (libusb / WebUSB) for support, error screens only. */
	errorCode?: string | null
	/** Localized reason shared with the heading; a timeout is not another app. */
	errorStatus?: string
	onClose: () => void
	onRetry: () => void
	onUnlock: () => void
	unlocking: boolean
	unlockError: string | null
	/** False while the automatic PIN prompt is opening: no second Unlock. */
	showUnlockButton: boolean
	/** Windows: offered while no KeepKey is seen (WinUSB may not have bound). */
	troubleshooter?: ReactNode
	/** Bitcoin-only firmware: the flow carries the orange ₿ mark, as the splash did. */
	bitcoinOnly?: boolean
	/** Bootloader screen only: tucked behind a caret, for reinstalling the official release. */
	onReinstallOfficial?: () => void
}

export function ConnectFlow({ view, title, lede, errorCode, errorStatus, onClose, onRetry, onUnlock, unlocking, unlockError, showUnlockButton, troubleshooter, bitcoinOnly, onReinstallOfficial }: ConnectFlowProps) {
	const uiText = useUiTranslation()
	const { step, problem } = connectStep(view)
	const kicker = bitcoinOnly
		? <span style={{ color: "#F7931A" }}>₿ {uiText("Bitcoin-Only KeepKey")}</span>
		: uiText("Connect your KeepKey")
	const viewOnly = uiText("Continue view-only")

	const screens: Record<ConnectView, { screen: ReactNode; label: string; status: { text: string; color: string; pulse?: boolean } }> = {
		// An unplugged KeepKey's screen is dark (null would draw SpinningDevice's demo screen).
		searching: { screen: <span />, label: uiText("No KeepKey connected"), status: { text: uiText("Searching for your KeepKey"), color: DIM, pulse: true } },
		connecting: { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey detected"), status: { text: uiText("Detected · connecting"), color: TEAL, pulse: true } },
		error: { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey detected"), status: { text: uiText("Detected · can’t connect"), color: ROSE } },
		claimed: { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey detected"), status: { text: uiText("Detected · in use by another app"), color: ROSE } },
		udev: { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey detected"), status: { text: uiText("Detected · blocked by Linux"), color: ROSE } },
		bootloader: { screen: <OledText kicker="BOOTLOADER" />, label: uiText("KeepKey in bootloader mode"), status: { text: uiText("Bootloader mode"), color: GOLD } },
		locked: { screen: <OledPinMatrix />, label: uiText("KeepKey locked"), status: { text: uiText("Detected · locked"), color: GOLD } },
		passphrase: { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey waiting for a passphrase"), status: { text: uiText("Detected · passphrase needed"), color: GOLD } },
		"wipe-confirm": { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey asking to confirm a wipe"), status: { text: uiText("Confirm on the KeepKey"), color: ROSE, pulse: true } },
		"wipe-replug": { screen: <OledText kicker="KEEPKEY" />, label: uiText("KeepKey waiting to be replugged"), status: { text: uiText("Unplug and replug"), color: GOLD } },
	}
	const s = screens[view]
	const unlockView = view === "locked" || view === "passphrase"

	let primary: ReactNode = null
	if (view === "error" || view === "claimed") {
		primary = <button type="button" className="kk-pf-go" onClick={onRetry}>{uiText("Retry")}</button>
	} else if (view === "searching" || view === "connecting") {
		// Plugging in is enough; this is the old "tap the logo to retry".
		primary = <button type="button" className="kk-pf-outline" onClick={onRetry}>{uiText("Search again")}</button>
	} else if (unlockView) {
		primary = showUnlockButton
			? <button type="button" className="kk-pf-go" onClick={onUnlock} disabled={unlocking}>{unlocking && <span className="kk-pf-spin" aria-hidden="true" />}{uiText("Unlock")}</button>
			: <button type="button" className="kk-pf-go" disabled><span className="kk-pf-spin" aria-hidden="true" />{uiText("Opening PIN entry")}</button>
	}

	return (
		<FlowFrame
			testId={view}
			kicker={kicker}
			title={title}
			lede={lede}
			screen={s.screen}
			screenLabel={s.label}
			unplugged={view === "searching"}
			status={errorStatus && (view === "claimed" || view === "error") ? { ...s.status, text: errorStatus } : s.status}
			track={{ step, problem }}
			onClose={onClose}
			closeLabel={viewOnly}
			foot={
				<>
					<div className={`kk-pf-actions${primary ? "" : " kk-pf-wrap"}`}>
						<button type="button" className="kk-pf-cancel" onClick={onClose}>{viewOnly}</button>
						{primary}
					</div>
					<div className="kk-pf-hint">{uiText("View-only shows your saved wallets. Reopen this any time from the bottom of the window.")}</div>
				</>
			}
		>
			{(view === "error" || view === "claimed") && errorCode && (
				<p className="kk-flow-code">{uiText("Error code: {{code}}", { code: errorCode })}</p>
			)}
			{view === "udev" && <LinuxUdevWarning />}
			{unlockView && unlockError && <p className="kk-flow-error" role="alert">{unlockError}</p>}
			{view === "searching" && troubleshooter}
			{view === "bootloader" && onReinstallOfficial && (
				<details>
					<summary style={{ cursor: "pointer", color: DIM, fontSize: 12 }}>{uiText("Advanced")}</summary>
					<button type="button" className="kk-pf-cancel" onClick={onReinstallOfficial}>{uiText("Reinstall official firmware")}</button>
				</details>
			)}
		</FlowFrame>
	)
}

/** The view-only screen under the flow: saved wallets and watch-only import. */
export function ConnectHome({ children }: { children: ReactNode }) {
	return (
		<div style={{ position: "fixed", top: NAV_HEIGHT, left: 0, right: 0, bottom: 0, overflowY: "auto", overflowX: "hidden" }}>
			<div style={{ maxWidth: 760, margin: "0 auto", padding: "24px 16px 96px", display: "flex", flexDirection: "column", alignItems: "center", gap: 20 }}>
				{children}
			</div>
		</div>
	)
}

/** Shown while the flow is closed: where the KeepKey is, and the way back. */
export function ConnectDock({ view, onOpen, errorStatus }: { view: ConnectView; onOpen: () => void; errorStatus?: string }) {
	const uiText = useUiTranslation()
	const { problem } = connectStep(view)
	const text: Record<ConnectView, string> = {
		searching: uiText("No KeepKey connected"),
		connecting: uiText("KeepKey detected"),
		error: uiText("KeepKey can’t connect"),
		claimed: uiText("KeepKey in use by another app"),
		udev: uiText("KeepKey blocked by Linux"),
		bootloader: uiText("KeepKey in bootloader mode"),
		locked: uiText("KeepKey locked"),
		passphrase: uiText("KeepKey waiting for a passphrase"),
		"wipe-confirm": uiText("Confirm the wipe on your KeepKey"),
		"wipe-replug": uiText("Unplug and replug your KeepKey"),
	}
	const action = view === "searching" ? uiText("Connect") : view === "locked" || view === "passphrase" ? uiText("Unlock") : problem ? uiText("Fix") : uiText("Open")
	const color = problem ? ROSE : view === "searching" ? DIM : view === "connecting" ? TEAL : GOLD
	return (
		<div style={{ position: "fixed", left: 0, right: 0, bottom: 16, display: "flex", justifyContent: "center", padding: "0 12px", pointerEvents: "none", zIndex: 900 }}>
			<button type="button" onClick={onOpen} data-connect-dock={view}
				style={{ pointerEvents: "auto", display: "inline-flex", alignItems: "center", gap: 10, maxWidth: "100%", height: 44, padding: "0 6px 0 16px", borderRadius: 999, border: 0, cursor: "pointer",
					background: "rgba(16,16,21,.92)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.1), 0 12px 32px -12px rgba(0,0,0,.8)", color: "var(--text-0)", fontFamily: "var(--font-ui-sans)", fontSize: 13 }}>
				<span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: color, flex: "none" }} />
				<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{errorStatus && (view === "claimed" || view === "error") ? errorStatus : text[view]}</span>
				<span style={{ flex: "none", height: 32, display: "inline-flex", alignItems: "center", padding: "0 14px", borderRadius: 999, background: "linear-gradient(180deg, var(--gold-2), #c9aa5c)", color: "#17140a", fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 600 }}>{action}</span>
			</button>
		</div>
	)
}
