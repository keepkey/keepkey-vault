/**
 * Line art for the app background, computed once and drawn as SVG paths.
 * Colour comes from CSS variables in AppBackground, so each drawing follows
 * the chosen style. Everything lives in a 1536 × 1024 box.
 */
export const ART_W = 1536
export const ART_H = 1024

const n = (value: number) => Math.round(value * 10) / 10
const once = <T,>(make: () => T) => { let value: T | undefined; return () => value ??= make() }

/** A triangle mesh seen through a lens: KeepKey Desktop's original backdrop. */
export const meshArt = once(() => {
  const cx = 720, cy = 520, dx = 116, dy = 92, cols = 9, rows = 7
  const at = (row: number, col: number) => {
    const x = (col + (Math.abs(row) % 2) / 2) * dx, y = row * dy
    const bulge = 1 + 0.16 * Math.exp(-(x * x + y * y) / 180000)
    return [n(cx + x * bulge), n(cy + y * bulge)] as const
  }
  let lines = ''
  const nodes: Array<readonly [number, number]> = []
  for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
    const [x, y] = at(row, col), shift = Math.abs(row) % 2
    for (const [r, c] of [[row, col + 1], [row + 1, col + shift - 1], [row + 1, col + shift]]) {
      const [x2, y2] = at(r, c)
      lines += `M${x} ${y}L${x2} ${y2}`
    }
    if (Math.hypot(x - cx, y - cy) < 520) nodes.push([x, y])
  }
  return { lines, nodes }
})

/** One petal curve; AppBackground repeats it around the centre, like the engraving on a banknote. */
export const engravingArt = once(() => {
  const curve = (radius: number, depth: number, petals: number) => {
    let d = ''
    for (let i = 0; i <= 240; i++) {
      const a = (i / 240) * Math.PI * 2
      const r = radius * (1 + depth * Math.sin(petals * a))
      d += `${i ? 'L' : 'M'}${n(r * Math.cos(a))} ${n(r * Math.sin(a))}`
    }
    return d + 'Z'
  }
  return { outer: curve(430, 0.16, 6), middle: curve(270, 0.22, 5), inner: curve(130, 0.3, 4) }
})

/** Height lines of an imaginary terrain (marching squares over a few hills). */
export const contourArt = once(() => {
  const hills = [[300, 260, 260, 1], [980, 420, 330, 1.25], [560, 820, 300, 0.9], [1380, 900, 260, 0.95], [1300, 80, 220, 0.7], [40, 760, 240, 0.8]]
  const height = (x: number, y: number) => hills.reduce((sum, [hx, hy, size, h]) =>
    sum + h * Math.exp(-((x - hx) ** 2 + (y - hy) ** 2) / (2 * size * size * 0.55)), 0)
    + 0.05 * Math.sin(x / 90) * Math.cos(y / 70)
  const cell = 16, cols = ART_W / cell, rows = ART_H / cell
  const grid = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: cols + 1 }, (_, c) => height(c * cell, r * cell)))
  const levels: string[] = []
  for (let level = 0.14; level < 1.4; level += 0.09) {
    let d = ''
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const [a, b, e, f] = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]
      const x = c * cell, y = r * cell, t = (from: number, to: number) => (level - from) / (to - from)
      const cuts: string[] = []
      if ((a > level) !== (b > level)) cuts.push(`${n(x + cell * t(a, b))} ${y}`)
      if ((b > level) !== (e > level)) cuts.push(`${x + cell} ${n(y + cell * t(b, e))}`)
      if ((f > level) !== (e > level)) cuts.push(`${n(x + cell * t(f, e))} ${y + cell}`)
      if ((a > level) !== (f > level)) cuts.push(`${x} ${n(y + cell * t(a, f))}`)
      for (let i = 0; i + 1 < cuts.length; i += 2) d += `M${cuts[i]}L${cuts[i + 1]}`
    }
    levels.push(d)
  }
  return levels
})

/** Tilted rings with a few bodies on them, an echo of the Orbital view. */
export const orbitArt = once(() => [0, 1, 2, 3, 4, 5, 6].map(i => {
  const rx = 150 + i * 118, ry = rx * 0.42, a = 0.7 + i * 2.05
  return { rx, ry, x: n(rx * Math.cos(a)), y: n(ry * Math.sin(a)), r: i % 3 === 0 ? 5 : 3, dashed: i % 2 === 1 }
}))
