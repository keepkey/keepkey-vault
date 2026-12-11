/** Grid math for dragging dashboard tiles: where a dragged tile lands, and how many cells a resize covers. */

export type Size = { w: number; h: number }

/** The list with the item at `from` taken out and put back at `to`. Out-of-range indexes leave it unchanged. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
	const out = list.slice()
	if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out
	const [item] = out.splice(from, 1)
	out.splice(to, 0, item)
	return out
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
/** Whole cells closest to `px`, where n cells measure n * cell + (n - 1) * gap. */
const cellsFor = (px: number, cell: number, gap: number) => Math.round((px + gap) / (cell + gap))

/**
 * The size a tile snaps to when its corner is dragged by (dx, dy) pixels.
 * Width is capped by the columns on screen; a stored width wider than the screen
 * is kept when the drag does not change the width shown, so a height-only drag
 * on a narrow window does not shrink the tile everywhere else.
 */
export function snapSize(start: Size, dx: number, dy: number, grid: { colPx: number; rowPx: number; gap: number; columns: number; max: number }): Size {
	const { colPx, rowPx, gap, columns, max } = grid
	const shownW = Math.min(start.w, columns)
	const w = clamp(cellsFor(shownW * colPx + (shownW - 1) * gap + dx, colPx, gap), 1, Math.min(max, columns))
	const h = clamp(cellsFor(start.h * rowPx + (start.h - 1) * gap + dy, rowPx, gap), 1, max)
	return { w: w === shownW ? start.w : w, h }
}

/** One keyboard step of a resize: dw / dh of -1, 0 or 1 cells, same limits as snapSize. */
export function stepSize(start: Size, dw: number, dh: number, columns: number, max: number): Size {
	const shownW = Math.min(start.w, columns)
	const w = clamp(shownW + dw, 1, Math.min(max, columns))
	return { w: w === shownW ? start.w : w, h: clamp(start.h + dh, 1, max) }
}
