// The real PairingApproval with Chakra's provider, in jsdom.
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { PairingApproval } = await import('../../src/mainview/components/device/PairingApproval')

const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
let approved = 0, rejected = 0
const render = async (request: any) => { await act(async () => { root.render(<ChakraProvider value={defaultSystem}><PairingApproval request={request} onApprove={() => approved++} onReject={() => rejected++} /></ChakraProvider>) }) }
const key = async (k: string) => { await act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
const onScreen = () => { const c = container.cloneNode(true) as HTMLElement; c.querySelectorAll('details').forEach(d => d.remove()); return c.textContent || '' }
const result: Record<string, unknown> = {}
try {
  const ext = 'chrome-extension://iilbclbaojnjbeokklgbakballmfppnm/'
  const extOrigin = 'chrome-extension://iilbclbaojnjbeokklgbakballmfppnm'
  const warning = () => [...container.querySelectorAll('[data-pairing-warning]')].map(e => e.getAttribute('data-pairing-warning')).sort().join(',')
  const observed = () => container.querySelector('[data-pairing-origin]')?.textContent || ''
  await render({ name: 'Skate Wallet', url: ext, imageUrl: '', origin: extOrigin })
  result.extensionWarned = warning() === 'extension' && /KeepKey Desktop can’t verify this extension/.test(container.textContent || '')
  result.observedOriginShown = observed() === `Request from ${extOrigin}`
  result.neverVault = !/KeepKey Vault/.test(container.textContent || '')
  // No letter disc: the fallback is an outline glyph, no image, no initials.
  const who = container.querySelector('.kk-pf-who')!
  result.glyphNotDisc = !who.querySelector('img') && !!who.querySelector('svg') && !/^S$|^SK$/m.test(who.textContent || '') && (who.textContent || '').includes('Skate Wallet')
  const go = [...container.querySelectorAll('button')].find(b => b.textContent === 'Connect app')
  const no = [...container.querySelectorAll('button')].find(b => b.textContent === 'Decline')
  result.actionsPinned = !!go && !!no && !go.closest('.kk-pf-scroll') && !!go.closest('.kk-pf-foot')
  // Height-bound like the signing dialog: the row is clamped and the split right column scrolls under a pinned foot.
  const css = [...container.querySelectorAll('style')].map(s => s.textContent).join('\n')
  result.fitsWindow = !!container.querySelector('[role="dialog"].kk-pf.kk-pf-fit > .kk-pf-right.kk-pf-split > .kk-pf-foot')
    && css.includes('.kk-pf.kk-pf-fit { grid-template-rows: minmax(0, 1fr); }')
    && css.includes('.kk-pf-fit > .kk-pf-right.kk-pf-split > .kk-pf-body { flex: 1 1 auto; }')
    && css.includes('.kk-pf-fit > .kk-pf-right, .kk-pf-fit > .kk-pf-left { flex: none; overflow: visible; }')
  result.noOldCopy = !/wants to connect to your KeepKey|^Approve$|^Reject$/m.test(container.textContent || '')
  // The prompt steals focus when it appears: an Enter typed for another app right then is ignored.
  await key('Enter'); result.enterIgnoredRightAway = approved === 0
  await Bun.sleep(1050)
  await key('Enter'); result.enterConnects = approved === 1
  await key('Escape'); result.escDeclines = rejected === 1
  // A site: same origin as the URL it sends, so no warning; its full URL stays in Technical details.
  await render({ name: 'swaps.pro', url: 'https://swaps.pro/app', imageUrl: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E', origin: 'https://swaps.pro' })
  result.webNotWarned = warning() === ''
  result.claimedUrlOnlyInDetails = !onScreen().includes('swaps.pro/app') && container.querySelector('[data-pairing-tech] [data-pairing-url]')?.textContent === 'https://swaps.pro/app'
  result.iconShown = !!container.querySelector('.kk-pf-who img')
  // The app claims a site, Desktop saw another: warn, and show what Desktop saw.
  await render({ name: 'swaps.pro', url: 'https://swaps.pro', imageUrl: '', origin: 'https://swaps-pro.example' })
  result.mismatchWarned = warning() === 'mismatch' && (container.querySelector('[data-pairing-warning="mismatch"]')?.textContent || '').includes('https://swaps.pro') && observed() === 'Request from https://swaps-pro.example'
  // Classified from the origin Desktop saw, not the URL the app sent.
  await render({ name: 'swaps.pro', url: 'https://swaps.pro', imageUrl: '', origin: extOrigin })
  result.extensionFromOrigin = warning() === 'extension,mismatch'
  await render({ name: 'Skate Wallet', url: ext, imageUrl: '', origin: 'https://skate.example' })
  result.urlClaimNotTrusted = warning() === 'mismatch'
  // No origin: a program on this computer.
  await render({ name: 'CLI', url: '', imageUrl: '', origin: '' })
  result.localWarned = warning() === 'local' && observed() === 'Request from a local app (no web origin)'
  // An MCP OAuth sign-in (e.g. Claude Code's /mcp): marked as a sign-in, not a generic local app.
  await render({ name: 'Claude Code (keepkey)', url: '', imageUrl: '', origin: '', oauth: true })
  result.oauthMarked = warning() === 'oauth' && /Sign-in from an app on this computer/.test(container.textContent || '') && /Claude Code \(keepkey\) opened this sign-in in your browser/.test(container.textContent || '')
  // Too many paired apps: the prompt says how to make room and cannot be approved.
  await render({ name: 'CLI', url: '', imageUrl: '', origin: '', atCapacity: true })
  const cap = container.querySelector('[data-pairing-warning="capacity"]')?.textContent || ''
  const connect = [...container.querySelectorAll('button')].find(b => b.textContent === 'Connect app') as HTMLButtonElement | undefined
  const before = approved
  await Bun.sleep(1050)
  await key('Enter')
  result.capacityBlocks = /Too many paired apps/.test(cap) && /Settings → Paired Apps/.test(cap) && !!connect?.disabled && approved === before
} catch (error: any) {
  result.error = error?.message || String(error)
} finally {
  await act(async () => root.unmount())
}
console.log('PAIRING_RESULT ' + JSON.stringify(result))
process.exit(0)
