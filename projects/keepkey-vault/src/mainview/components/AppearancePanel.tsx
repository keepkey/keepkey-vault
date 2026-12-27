import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useUiTranslation } from '../i18n/ui'
import { BACKGROUNDS, FONTS, MODES, STYLES, setAppearance, useAppearance, type Appearance } from '../lib/appearance'
import { useSigningReviewPreferences } from '../lib/signing-review-preferences'
import { isMoving } from '../lib/background-shaders'
import { BackgroundArt } from './AppBackground'
import './AppearancePanel.css'

/** One radio group of preview cards. Arrow keys move and choose, like native radios. */
function Choices<T extends string>({ label, options, value, onChange, wide }: {
  label: string; value: T; onChange: (value: T) => void; wide?: boolean
  options: Array<{ id: T; name: string; hint?: string; preview: ReactNode }>
}) {
  const group = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (options.findIndex(option => option.id === value) + step + options.length) % options.length
    onChange(options[next].id)
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
  }
  return <div ref={group} role="radiogroup" aria-label={label} className="kk-look" data-wide={wide ? '' : undefined} onKeyDown={move}>
    {options.map(({ id, name, hint, preview }) => <button key={id} type="button" role="radio" aria-checked={value === id}
      tabIndex={value === id ? 0 : -1} className="kk-look-card" onClick={() => onChange(id)}>
      {preview}
      <span className="kk-look-name">{name}<i aria-hidden="true" /></span>
      {hint && <span className="kk-look-hint">{hint}</span>}
    </button>)}
  </div>
}

/** Shown in each font; the same in every language. */
const SAMPLE = ['Aa', '0.107621 ETH']

/** A tiny wallet in the style itself: data-style re-declares the tokens for this subtree only. */
function StylePreview({ style }: { style: Appearance['style'] }) {
  return <span className="kk-look-art kk-look-style" data-style={style} aria-hidden="true">
    <span className="kk-look-side"><b /><b /><b /></span>
    <span className="kk-look-main"><em /><b /><u /></span>
  </span>
}

/** The same tiny wallet, light or dark. "System" shows half of each. */
function ModePreview({ mode }: { mode: Appearance['mode'] }) {
  const halves = mode === 'system' ? ['dark', 'light'] : [mode]
  return <span className="kk-look-art" aria-hidden="true">{halves.map(half => <span key={half} className="kk-look-style kk-look-half" data-mode={half}>
    <span className="kk-look-side"><b /><b /><b /></span>
    <span className="kk-look-main"><em /><b /><u /></span>
  </span>)}</span>
}

export function AppearancePanel({ part }: { part: 'mode' | 'style' | 'background' | 'font' }) {
  const uiText = useUiTranslation()
  const look = useAppearance()
  const [signing, setSigning] = useSigningReviewPreferences()
  if (part === 'mode') {
    const names = { dark: uiText('Dark'), light: uiText('Light'), system: uiText('Same as computer') }
    return <Choices label={uiText('Light or dark')} value={look.mode} onChange={mode => setAppearance({ mode })}
      options={MODES.map(id => ({ id, name: names[id], preview: <ModePreview mode={id} /> }))} />
  }
  if (part === 'style') {
    const names = { graphite: uiText('Graphite'), midnight: uiText('Midnight'), forest: uiText('Forest'), plum: uiText('Plum'), contrast: uiText('High contrast') }
    return <Choices label={uiText('Style')} value={look.style} onChange={style => setAppearance({ style })}
      options={STYLES.map(id => ({ id, name: names[id], preview: <StylePreview style={id} /> }))} />
  }
  if (part === 'background') {
    const names = { mesh: uiText('Mesh'), engraving: uiText('Engraving'), contours: uiText('Contours'), orbits: uiText('Orbits'), silk: uiText('Silk'), ferrofluid: uiText('Ferrofluid'), aurora: uiText('Aurora'), chrome: uiText('Liquid chrome'), iridescence: uiText('Mother of pearl'), none: uiText('No background') }
    return <><Choices label={uiText('Background')} value={look.background} onChange={background => setAppearance({ background })}
      options={BACKGROUNDS.map(id => ({ id, name: names[id], hint: isMoving(id) ? uiText('Animated') : undefined, preview: <span className="kk-look-art kk-look-bg" aria-hidden="true"><BackgroundArt kind={id} preview /></span> }))} />
      <p className="kk-look-note">{uiText('Animated backgrounds pause while you sign and while you use another app.')}</p></>
  }
  const fonts: Record<Appearance['font'], { name: string; hint: string }> = {
    'geist-mono': { name: 'Geist Mono', hint: uiText('The KeepKey Desktop default') },
    'jetbrains-mono': { name: 'JetBrains Mono', hint: uiText('Fixed width, taller letters') },
    geist: { name: 'Geist', hint: uiText('Clean and compact') },
    atkinson: { name: 'Atkinson Hyperlegible', hint: uiText('Made for low vision') },
    system: { name: uiText('System font'), hint: uiText('The same font as your computer') },
  }
  return <>
    <Choices wide label={uiText('Font')} value={look.font} onChange={font => setAppearance({ font })}
      options={FONTS.map(id => ({ id, ...fonts[id], preview: <span className="kk-look-font" data-font={id} aria-hidden="true">{SAMPLE[0]} <small>{SAMPLE[1]}</small></span> }))} />
    <p className="kk-look-note">{uiText('Amounts and addresses keep a fixed-width font, so every character stays easy to compare.')}</p>
    <label className="kk-look-check"><input type="checkbox" checked={signing.largeText} onChange={event => setSigning({ largeText: event.target.checked })} />{uiText('Larger text on signing screens')}</label>
  </>
}
