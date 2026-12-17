/**
 * The pre-unlock connect flow: which screen the flow dialog shows and where it
 * sits on the Plug in → Detected → Unlock → Ready track. Kept out of the UI so
 * the mapping from device state has a test.
 */
import type { AppPhase } from "./app-phase"

export const CONNECT_STEPS = ["plug", "detected", "unlock", "ready"] as const
export type ConnectStep = typeof CONNECT_STEPS[number]

export type ConnectView =
	| "searching" | "connecting" | "error" | "claimed" | "udev" | "bootloader"
	| "locked" | "passphrase" | "wipe-confirm" | "wipe-replug"

/** The flow screen for a phase, or null when the flow is not shown (setup, ready). */
export function connectView(p: { phase: AppPhase; state: string; linuxUdevBlocked?: boolean; wipePending?: string }): ConnectView | null {
	if (p.phase === "claimed") return "claimed"
	if (p.phase === "leave-bootloader") return "bootloader"
	if (p.phase !== "splash") return null
	if (p.linuxUdevBlocked) return "udev"
	if (p.state === "needs_pin" && p.wipePending === "confirm") return "wipe-confirm"
	if (p.state === "needs_pin" && p.wipePending === "replug") return "wipe-replug"
	if (p.state === "needs_pin") return "locked"
	if (p.state === "needs_passphrase") return "passphrase"
	if (p.state === "connected_unpaired") return "connecting"
	if (p.state === "error") return "error"
	// Setup can still own a device during the hand-off to the wallet.
	return p.state === "disconnected" ? "searching" : null
}

/** Where a screen sits on the track; `problem` marks the current step as blocked. */
export function connectStep(view: ConnectView): { step: ConnectStep; problem: boolean } {
	switch (view) {
		case "searching": return { step: "plug", problem: false }
		case "connecting": return { step: "detected", problem: false }
		case "bootloader": return { step: "detected", problem: false }
		case "error": case "claimed": case "udev": return { step: "detected", problem: true }
		case "locked": case "passphrase": case "wipe-confirm": case "wipe-replug": return { step: "unlock", problem: false }
	}
}

export type StepState = "done" | "current" | "problem" | "todo"

/** Each step's mark: everything before the current step is done. */
export function stepStates(current: ConnectStep, problem = false): Record<ConnectStep, StepState> {
	const at = CONNECT_STEPS.indexOf(current)
	return Object.fromEntries(CONNECT_STEPS.map((s, i) => [s, i < at ? "done" : i > at ? "todo" : problem ? "problem" : "current"])) as Record<ConnectStep, StepState>
}
