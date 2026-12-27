import { useId } from 'react'
import { useAppearance, type Appearance } from '../lib/appearance'
import { ART_H, ART_W, contourArt, engravingArt, meshArt, orbitArt } from '../lib/background-art'
import './AppBackground.css'

/** The drawing behind the app. Still on purpose: it never moves, so it costs nothing while the app is idle. */
export function BackgroundArt({ kind, preview }: { kind: Appearance['background']; preview?: boolean }) {
  const id = useId()
  if (kind === 'none') return null
  if (kind === 'aurora') return <div className="kk-art kk-art-aurora" aria-hidden="true" />
  const glow = `${id}glow`, line = `${id}line`
  const [cx, cy] = kind === 'mesh' ? [720, 520] : kind === 'contours' ? [980, 420] : [1000, 500]
  // A thumbnail shows the middle of the drawing, large enough to read.
  const view = preview ? `${cx - 330} ${cy - 180} 660 360` : `0 0 ${ART_W} ${ART_H}`
  return (
    <svg className="kk-art" viewBox={view} preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={glow} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r="620">
          <stop offset="0" className="kk-art-warm" stopOpacity=".16" />
          <stop offset=".45" className="kk-art-warm" stopOpacity=".05" />
          <stop offset="1" className="kk-art-warm" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={line} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r="800">
          <stop offset="0" className="kk-art-warm" stopOpacity=".62" />
          <stop offset=".34" className="kk-art-warm" stopOpacity=".34" />
          <stop offset=".62" className="kk-art-cool" stopOpacity=".16" />
          <stop offset="1" className="kk-art-cool" stopOpacity=".03" />
        </radialGradient>
      </defs>
      <rect width={ART_W} height={ART_H} fill={`url(#${glow})`} />
      <g fill="none" stroke={`url(#${line})`} strokeWidth={preview ? 2.4 : .9}>
        {kind === 'mesh' && <path d={meshArt().lines} />}
        {kind === 'contours' && contourArt().map((d, i) => <path key={i} d={d} strokeWidth={(i % 4 === 3 ? 1.5 : .8) * (preview ? 2.4 : 1)} />)}
      </g>
      {kind === 'mesh' && <g fill={`url(#${line})`}>{meshArt().nodes.map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r="2" />)}</g>}
      {kind === 'engraving' && <Engraving id={id} />}
      {kind === 'orbits' && <g transform={`translate(${cx} ${cy}) rotate(-16)`}>
        <circle r="26" className="kk-art-fill-warm" opacity=".22" /><circle r="9" className="kk-art-fill-warm" opacity=".7" />
        {orbitArt().map((ring, i) => <g key={i} opacity={.62 - i * .065}>
          <ellipse rx={ring.rx} ry={ring.ry} fill="none" className={i < 3 ? 'kk-art-line-warm' : 'kk-art-line-cool'} strokeWidth="1"
            strokeOpacity=".55" strokeDasharray={ring.dashed ? '2 9' : undefined} strokeLinecap="round" />
          <circle cx={ring.x} cy={ring.y} r={ring.r} className={i < 3 ? 'kk-art-fill-warm' : 'kk-art-fill-cool'} />
        </g>)}
      </g>}
    </svg>
  )
}

function Engraving({ id }: { id: string }) {
  const art = engravingArt()
  const bands = [['outer', art.outer, 30, 60, .2, 'cool'], ['middle', art.middle, 24, 72, .27, 'warm'], ['inner', art.inner, 18, 90, .36, 'warm']] as const
  return <g transform="translate(1000 500)" fill="none" strokeWidth=".8">
    <defs>{bands.map(([name, d]) => <path key={name} id={`${id}${name}`} d={d} />)}</defs>
    {bands.map(([name, , count, period, opacity, tone]) => <g key={name} opacity={opacity} className={`kk-art-line-${tone}`}>
      {Array.from({ length: count }, (_, i) => <use key={i} href={`#${id}${name}`} transform={`rotate(${(i * period) / count})`} />)}
    </g>)}
    <g className="kk-art-line-cool" opacity=".12"><circle r="520" /><circle r="528" strokeDasharray="1 7" strokeWidth="4" /><circle r="536" /></g>
  </g>
}

/** Behind every screen and overlay. The page colour itself is on <body>. */
export function AppBackground() {
  const { background } = useAppearance()
  return <div className="kk-app-background" data-background={background}><BackgroundArt kind={background} /></div>
}
