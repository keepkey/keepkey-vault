/**
 * How KeepKey Desktop looks on this computer: light or dark, style, background and font.
 *
 * Stored in localStorage, like the language, so main.tsx can apply it before
 * the first paint. The choice lands on <html> as data attributes and
 * styles/tokens.css does the rest; no component reads it to pick a colour.
 */
import { useSyncExternalStore } from 'react'

export const MODES = ['dark', 'light', 'system'] as const
export const STYLES = ['graphite', 'midnight', 'forest', 'plum', 'contrast'] as const
export const BACKGROUNDS = ['mesh', 'engraving', 'contours', 'orbits', 'silk', 'ferrofluid', 'aurora', 'chrome', 'iridescence', 'none'] as const
export const FONTS = ['geist-mono', 'jetbrains-mono', 'geist', 'atkinson', 'system'] as const

export interface Appearance {
  mode: typeof MODES[number]
  style: typeof STYLES[number]
  background: typeof BACKGROUNDS[number]
  font: typeof FONTS[number]
}
export const DEFAULT_APPEARANCE: Appearance = { mode: 'dark', style: 'graphite', background: 'mesh', font: 'geist-mono' }
export const APPEARANCE_STORAGE_KEY = 'keepkey-vault-appearance'

/** Anything unknown, from an older or newer version, falls back to its default. */
export function parseAppearance(raw: string | null | undefined): Appearance {
  let saved: Record<string, unknown> = {}
  try { saved = JSON.parse(raw || '{}') ?? {} } catch { /* keep the defaults */ }
  const pick = <T extends string>(options: readonly T[], value: unknown, fallback: T) =>
    options.includes(value as T) ? value as T : fallback
  return {
    mode: pick(MODES, saved.mode, DEFAULT_APPEARANCE.mode),
    style: pick(STYLES, saved.style, DEFAULT_APPEARANCE.style),
    background: pick(BACKGROUNDS, saved.background, DEFAULT_APPEARANCE.background),
    font: pick(FONTS, saved.font, DEFAULT_APPEARANCE.font),
  }
}

function read(): Appearance {
  try { return parseAppearance(localStorage.getItem(APPEARANCE_STORAGE_KEY)) } catch { return DEFAULT_APPEARANCE }
}

let current = read()
const listeners = new Set<() => void>()

const prefersLight = () => typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : undefined

export function applyAppearance(root: HTMLElement = document.documentElement) {
  const mode = current.mode === 'system' ? (prefersLight()?.matches ? 'light' : 'dark') : current.mode
  root.dataset.mode = mode
  // Chakra reads the class for its own tokens; the browser reads colorScheme for selects and scrollbars.
  root.classList.toggle('light', mode === 'light')
  root.classList.toggle('dark', mode === 'dark')
  root.style.colorScheme = mode
  root.dataset.style = current.style
  root.dataset.font = current.font
}

/** Follow the computer while the choice is "system". */
export function watchSystemMode() {
  prefersLight()?.addEventListener('change', () => { if (current.mode === 'system') applyAppearance() })
}

export function setAppearance(change: Partial<Appearance>) {
  current = { ...current, ...change }
  try { localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(current)) } catch { /* blocked storage: keep it for this session */ }
  applyAppearance()
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useAppearance = () => useSyncExternalStore(subscribe, () => current, () => current)

/** A chain's brand colour as text: unchanged in dark mode, darkened in light mode so it can be read. */
export const readableTint = (color: string) => `color-mix(in srgb, ${color}, var(--text-0) var(--deepen))`
