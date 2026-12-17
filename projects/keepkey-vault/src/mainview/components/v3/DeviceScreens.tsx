/**
 * OLED screen contents for SpinningDevice's `screen` slot.
 *
 * The device shell already sets the OLED font, colour, pixel grid and gloss;
 * these only lay out what the KeepKey itself would show, in the style of the
 * Swap and dashboard-loading screens, with type a step larger so it stays
 * legible when the device is drawn small (scale ~0.66). Sizes are in
 * device-face pixels (the face is 380×158 before SpinningDevice's `scale`).
 *
 * Device text arrives as props: it mirrors firmware strings, which are not
 * translated on the device either.
 */
import type { ReactNode } from "react";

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

/** Kicker / headline / detail — the generic two-or-three line screen. */
export function OledText({ kicker, headline, sub }: { kicker?: ReactNode; headline?: ReactNode; sub?: ReactNode }) {
	return (
		<div style={{ width: "100%", minWidth: 0 }}>
			{kicker && <div style={{ fontSize: 17, opacity: 0.6, letterSpacing: 2, marginBottom: 8 }}>{kicker}</div>}
			{headline && (
				<div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 0.5, lineHeight: 1.1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
					{headline}
				</div>
			)}
			{sub && (
				<div style={{ fontSize: 17, opacity: 0.65, letterSpacing: 1, marginTop: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
					{sub}
				</div>
			)}
		</div>
	);
}

/** The scrambled PIN matrix: 3×3 digits, centred, as the firmware draws it. */
export function OledPin({ digits }: { digits: readonly number[] }) {
	return (
		<div style={{ width: "100%", display: "flex", justifyContent: "center" }}>
			<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 44px)", rowGap: 2, fontSize: 30, fontWeight: 700, lineHeight: 1.25, textAlign: "center" }}>
				{digits.map((n, i) => <span key={i}>{n}</span>)}
			</div>
		</div>
	);
}

/** The recovery cipher: the alphabet scrambled into 2 rows of 13, mirroring
 *  firmware app_layout.h CIPHER_ROWS. The order here is illustrative; the
 *  device draws a new one for every word. */
export const CIPHER_COLS = 13;
export const CIPHER_ROWS = 2;
const SAMPLE_CIPHER = "QWFPGJLUYARSTDHNEIOZXCVBKM".split("");

export function OledCipher({ letters = SAMPLE_CIPHER }: { letters?: readonly string[] }) {
	return (
		<div style={{ display: "grid", gridTemplateColumns: `repeat(${CIPHER_COLS}, 1fr)`, rowGap: 14, width: "100%", fontSize: 22, fontWeight: 700, textAlign: "center" }}>
			{letters.map((l, i) => <span key={i}>{l}</span>)}
		</div>
	);
}

/** One firmware confirm screen (layout_standard_notification), placed at the
 *  OLED's own coordinates: the 256×64 canvas spans the face, the title sits at
 *  y = 7 / 13 / 20 for 3+ / 2 / 1 body rows, body rows 14 px apart starting
 *  17 px lower, left margin 4. Rows arrive already wrapped (shared/
 *  hive-device-screens), so nothing here re-wraps or clips them. */
export function OledConfirm({ title, rows }: { title: string; rows: readonly string[] }) {
	const top = rows.length === 1 ? 20 : rows.length === 2 ? 13 : 7;
	const pct = (v: number, of: number) => `${(v / of) * 100}%`;
	const line = (text: string, y: number, bold: boolean, key: string) => (
		<div key={key} style={{
			position: "absolute", left: pct(4, 256), top: pct(y, 64), right: 0,
			fontFamily: '"Helvetica Neue", Arial, system-ui, sans-serif', fontSize: 14, lineHeight: 1,
			fontWeight: bold ? 700 : 400, whiteSpace: "pre", overflow: "hidden",
		}}>{text}</div>
	);
	return (
		<div data-oled-screen style={{ position: "relative", width: "100%", aspectRatio: "256 / 64" }}>
			{line(title, top, true, "t")}
			{rows.slice(0, 3).map((r, i) => line(r, top + 17 + i * 14, false, `r${i}`))}
		</div>
	);
}
