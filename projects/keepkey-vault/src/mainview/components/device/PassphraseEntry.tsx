import { useUiTranslation } from "../../i18n/ui"
import { useState, useEffect, useCallback, useRef } from "react"
import type { DeviceStateInfo } from "../../../shared/types"
import { DeviceStatusCard } from "./DeviceStatusCard"
import { FlowFrame } from "../flow/FlowFrame"
import { OledText } from "../v3/DeviceScreens"
import { Z } from "../../lib/z-index"
import { useTranslation } from "react-i18next"
import { DocsLink } from "../DocsLink"
import { DOCS_LINKS, watch } from "../../../shared/docs-links"

interface PassphraseEntryProps {
	device?: DeviceStateInfo
	onSubmit: (passphrase: string) => Promise<void>
	onCancel: () => void
}

/**
 * Shown when the device requests a BIP-39 passphrase.
 * Submit empty string to use default (no passphrase) wallet.
 */
export function PassphraseEntry({ device, onSubmit, onCancel }: PassphraseEntryProps) {
	const uiText = useUiTranslation()

	const { t } = useTranslation("device")
	const [passphrase, setPassphrase] = useState("")
	const [showPassphrase, setShowPassphrase] = useState(false)
	const [submitting, setSubmitting] = useState(false)
	const inputRef = useRef<HTMLInputElement>(null)

	// Auto-focus the input on mount
	useEffect(() => {
		if (submitting) return
		const timer = setTimeout(() => inputRef.current?.focus(), 100)
		return () => clearTimeout(timer)
	}, [submitting])

	const handleSubmit = useCallback(async () => {
		if (submitting) return
		setSubmitting(true)
		try {
			await onSubmit(passphrase)
		} catch {
			// If sendPassphrase fails (e.g. device disconnected), reset so user can retry or cancel
			setSubmitting(false)
		}
		// Stay in "Confirm on device" state — the parent will unmount us
		// when the device state transitions away from needs_passphrase.
	}, [passphrase, onSubmit, submitting])

	const handleCancel = useCallback(() => {
		// Don't allow cancel while device is waiting for physical confirmation —
		// dismissing the overlay would hide the only indication that the device
		// expects a button press, and there's no path to re-show it.
		if (submitting) return
		onCancel()
	}, [onCancel, submitting])

	const handleInputKeyDown = useCallback((e: React.KeyboardEvent) => {
		if (e.key === "Enter" && !e.nativeEvent.isComposing) {
			e.preventDefault()
			void handleSubmit()
		}
	}, [handleSubmit])

	const eye = showPassphrase ? (
		<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
			<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
			<line x1="1" y1="1" x2="23" y2="23" />
		</svg>
	) : (
		<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
			<circle cx="12" cy="12" r="3" />
		</svg>
	)

	const title = submitting ? t("passphrase.confirmOnDevice") : t("passphrase.title")
	const flow = {
		testId: "passphrase",
		kicker: uiText("Unlock your KeepKey"),
		lede: submitting ? t("passphrase.confirmOnDeviceHint") : t("passphrase.description"),
		screen: <OledText kicker="KEEPKEY" headline={submitting ? uiText("Confirm") : undefined} />,
		screenLabel: submitting ? uiText("Your KeepKey asks you to confirm") : uiText("KeepKey waiting for a passphrase"),
		status: submitting
			? { text: uiText("Press the button on your KeepKey"), color: "var(--gold)", pulse: true }
			: { text: uiText("Detected · passphrase needed"), color: "var(--gold)" },
		foot: !submitting && (
			<div className="kk-pf-actions">
				<button type="button" className="kk-pf-cancel" onClick={handleCancel}>{t("cancel", { ns: "common" })}</button>
				<button type="button" className="kk-pf-go" onClick={handleSubmit}>{t("passphrase.unlock")}</button>
			</div>
		),
	}

	const form = (
		<div className="kk-flow-body" onKeyDown={e => { if (device && e.key === "Escape" && !e.nativeEvent.isComposing) handleCancel() }}>
			{submitting ? (
				<span className="kk-pf-spin" style={{ color: "var(--gold)" }} aria-hidden="true" />
			) : (
				<>
					<div className="kk-flow-links">
						<DocsLink href={DOCS_LINKS.passphrase} />
						<DocsLink href={watch('course-09-passphrase')} label={uiText("Watch video")} />
					</div>
					<div style={{ display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid rgba(255,255,255,.14)" }}>
						<input
							ref={inputRef}
							className="kk-pf-field"
							style={{ fontSize: 18, borderBottom: 0, flex: 1 }}
							type={showPassphrase ? "text" : "password"}
							value={passphrase}
							onChange={(e) => setPassphrase(e.target.value)}
							onKeyDown={handleInputKeyDown}
							placeholder={t("passphrase.placeholder")}
							aria-label={t("passphrase.title")}
							autoComplete="off"
							autoCorrect="off"
							spellCheck={false}
						/>
						<button type="button" onClick={() => setShowPassphrase((v) => !v)} aria-label={showPassphrase ? uiText("Hide passphrase") : uiText("Show passphrase")}
							style={{ flex: "none", width: 44, height: 44, border: 0, borderRadius: 10, background: "transparent", color: "var(--text-1)", cursor: "pointer", display: "grid", placeItems: "center" }}>
							{eye}
						</button>
					</div>
					<p className="kk-pf-note">{t("passphrase.warning")}</p>
				</>
			)}
		</div>
	)
	if (device) return <DeviceStatusCard device={device} view="passphrase" heading={title}
		flow={{ ...flow, track: { step: "unlock" } }} actions={form} />

	return <FlowFrame {...flow} title={title} zIndex={Z.overlay}
		onClose={submitting ? undefined : handleCancel} closeLabel={t("cancel", { ns: "common" })}>
		{form}
	</FlowFrame>
}
