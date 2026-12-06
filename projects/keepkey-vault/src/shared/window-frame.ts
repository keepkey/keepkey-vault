/**
 * The main window's first frame. It opened at a fixed 1200×800 at (100, 100),
 * which runs off a 1366×768 laptop and off any 1280×720 screen at 125–150%
 * scaling. Fit the preferred size into the display's work area (logical
 * pixels, taskbar/menu bar excluded) and centre it.
 */
export interface Rect { x: number; y: number; width: number; height: number }

export const PREFERRED_WINDOW = { width: 1200, height: 800 }
/** Same floor as the in-app resize handles (WindowResizeHandles). */
export const MIN_WINDOW = { width: 600, height: 400 }
const MARGIN = 16
const LEGACY: Rect = { x: 100, y: 100, ...PREFERRED_WINDOW }

export function fitWindowFrame(workArea: Rect | null | undefined): Rect {
	// No display info (no FFI, or an empty answer): keep the old frame.
	if (!workArea || workArea.width <= 0 || workArea.height <= 0) return LEGACY
	const fit = (preferred: number, min: number, room: number) => Math.round(Math.max(Math.min(preferred, room - 2 * MARGIN), Math.min(min, room)))
	const width = fit(PREFERRED_WINDOW.width, MIN_WINDOW.width, workArea.width)
	const height = fit(PREFERRED_WINDOW.height, MIN_WINDOW.height, workArea.height)
	return {
		x: Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2)),
		y: Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2)),
		width,
		height,
	}
}
