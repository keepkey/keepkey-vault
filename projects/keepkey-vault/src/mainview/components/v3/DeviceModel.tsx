import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"
import type { KeepKeyColor } from "../../../shared/dashboard-tiles"
import "./DeviceModel.css"

export const KEEPKEY_COLOR_HEX: Record<KeepKeyColor, string> = { gold: "#d9a531", orange: "#e8702a", red: "#d3373f", pink: "#e0609b", purple: "#7f56d9", blue: "#2f6fe4", green: "#1f9d6b" }

/** Turns with the pointer, as in the extension, but less: this glass carries a balance to read. */
function followPointer(stage: HTMLElement) {
	const allowed = window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)")
	const set = (values: Record<string, string> | null) => { for (const key of ["--kk-yaw", "--kk-pitch", "--kk-roll", "--kk-light"]) values ? stage.style.setProperty(key, values[key]) : stage.style.removeProperty(key) }
	let frame = 0
	const move = (event: PointerEvent) => {
		if (!allowed.matches || event.pointerType !== "mouse" || event.buttons) return
		cancelAnimationFrame(frame)
		frame = requestAnimationFrame(() => {
			const box = stage.getBoundingClientRect()
			if (box.bottom < 0 || box.top > window.innerHeight) return
			const x = (event.clientX - box.left - box.width / 2) / window.innerWidth, y = (event.clientY - box.top - box.height / 2) / window.innerHeight
			const yaw = 18 * Math.tanh(x * 2)
			set({ "--kk-yaw": `${yaw.toFixed(1)}deg`, "--kk-pitch": `${(-11 - 11 * Math.tanh(y * 2.4)).toFixed(1)}deg`, "--kk-roll": `${(yaw * 0.11).toFixed(1)}deg`, "--kk-light": `${(yaw * 1.35).toFixed(1)}%` })
		})
	}
	const rest = (event: PointerEvent) => { if (!event.relatedTarget) { cancelAnimationFrame(frame); set(null) } }
	window.addEventListener("pointermove", move, { passive: true })
	window.addEventListener("pointerout", rest, { passive: true })
	return () => { cancelAnimationFrame(frame); window.removeEventListener("pointermove", move); window.removeEventListener("pointerout", rest) }
}

/** The KeepKey itself, with `children` on its screen. It fills the width it is given, about 54% as tall.
 *  Text inside is sized in cqw (1% of that width) so it scales with the device. */
export function DeviceModel({ children, color }: { children: ReactNode; color?: KeepKeyColor }) {
	const stage = useRef<HTMLSpanElement>(null)
	useEffect(() => stage.current ? followPointer(stage.current) : undefined, [])
	return (
		<span className="kk-model" data-color={color} style={color ? { "--kk-color": KEEPKEY_COLOR_HEX[color] } as CSSProperties : undefined}>
			<span className="kk-model-scene" ref={stage}>
				<span className="kk-model-body">
					<span className="kk-model-end kk-model-left" />
					<span className="kk-model-end kk-model-right" />
					<span className="kk-model-bottom" />
					<span className="kk-model-top"><span className="kk-model-switch" /></span>
					<span className="kk-model-glass">{children}</span>
				</span>
			</span>
		</span>
	)
}
