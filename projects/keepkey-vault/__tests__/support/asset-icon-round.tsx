// AssetIcon clips every token logo to a circle — `bare` included — so a logo
// shipped as a square PNG on white (BSC USDT from api.keepkey.info/coins)
// never shows as a white square. The chain badge stays outside the clip.
// jsdom computes no layout, so this reads the styles that actually reach the
// DOM (Chakra/Emotion rules resolved through getComputedStyle).
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
const { AssetIcon } = await import('../../src/mainview/components/AssetIcon')

const BSC_USDT = 'eip155:56/bep20:0x55d398326f99059ff775485246999027b3197955'
const BSC = 'eip155:56/slip44:60'
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const render = async (el: any) => { await act(async () => { root.render(<ChakraProvider value={defaultSystem}>{el}</ChakraProvider>) }) }
const css = (el: Element) => getComputedStyle(el)
const round = (v: string) => v === '50%' || v === '9999px' || /^\d{3,}px$/.test(v) || v.includes('9999') || v === 'var(--chakra-radii-full)'
const ruleText = (el: Element) => [...document.styleSheets].flatMap(sh => { try { return [...sh.cssRules] } catch { return [] } })
  .map(r => r.cssText).filter(t => [...el.classList].some(c => t.includes('.' + c))).join('\n')
const radius = (el: Element) => css(el).borderTopLeftRadius || css(el).borderRadius

function inspect() {
  const outer = container.querySelector(':scope > *') as HTMLElement | null
  const kids = outer ? [...outer.children] as HTMLElement[] : []
  const [clip, badge] = kids
  const logo = clip?.querySelector('img') as HTMLElement | null
  return {
    clipRound: !!clip && round(radius(clip)),
    clipHidden: !!clip && css(clip).overflow === 'hidden',
    logoCover: !!logo && css(logo).objectFit === 'cover',
    logoRound: !!logo && round(radius(logo)),
    // Chakra's `bg` lands as the `background` shorthand, which jsdom does not
    // expand into getComputedStyle — read it from the injected rule instead.
    noDisc: !!clip && /background(-color)?:\s*(transparent|var\(--chakra-colors-transparent\)|rgba\(0,\s*0,\s*0,\s*0\))\s*;/.test(ruleText(clip)),
    noRing: !!clip && (css(clip).borderTopWidth === '0px' || css(clip).borderTopWidth === '0' || css(clip).borderStyle === 'none' || css(clip).border === '0px'),
    badgeOutsideClip: !!badge && !clip!.contains(badge) && css(badge).position === 'absolute',
  }
}

const result: Record<string, unknown> = {}
try {
  // The swap picker / list usage: bare, token with chain badge.
  await render(<AssetIcon caip={BSC_USDT} iconUrl="https://api.keepkey.info/coins/x.png" chainCaip={BSC} size={32} alt="USDT" bare />)
  result.bare = inspect()
  // The default (disc + ring) look keeps clipping too.
  await render(<AssetIcon caip={BSC_USDT} iconUrl="https://api.keepkey.info/coins/x.png" chainCaip={BSC} size={40} alt="USDT" />)
  const d = inspect()
  result.default = { clipRound: d.clipRound, clipHidden: d.clipHidden, logoCover: d.logoCover, badgeOutsideClip: d.badgeOutsideClip }
  // Render count: a re-render with the same props must not remount the logo.
  const before = container.querySelector('img')
  await render(<AssetIcon caip={BSC_USDT} iconUrl="https://api.keepkey.info/coins/x.png" chainCaip={BSC} size={40} alt="USDT" />)
  result.sameImgNode = container.querySelector('img') === before
} catch (e) {
  result.error = String((e as Error)?.stack || e)
}
console.log('ASSET_ICON_RESULT ' + JSON.stringify(result))
process.exit(0)
