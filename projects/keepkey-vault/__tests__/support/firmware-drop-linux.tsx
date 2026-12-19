// FirmwareDropZone on Linux, with drag events shaped like WebKitGTK's:
// a desktop file drag shows only "text/uri-list" and no files, and the file
// arrives only through the native drop on an <input type="file">.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const platform = process.argv[2] || 'Linux x86_64'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
Object.defineProperty(dom.window.navigator, 'platform', { value: platform })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'CustomEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).fetch = async () => { throw new Error('Network access is forbidden in this fixture') }
globalThis.requestAnimationFrame = () => 0
// File and Blob stay Bun's own: jsdom's lack arrayBuffer().
import assert from 'node:assert/strict'
mock.module('../../src/mainview/lib/rpc', () => ({
  onRpcMessage: () => () => {},
  rpcRequest: async () => { throw new Error('No RPC in this fixture') },
}))

const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { FirmwareDropZone } = await import('../../src/mainview/components/FirmwareDropZone')
const { PSBT_DROP_EVENT } = await import('../../src/mainview/components/PsbtSignDialog')

const container = document.createElement('div')
document.body.appendChild(container)
const root = createRoot(container)
await act(async () => root.render(<ChakraProvider value={defaultSystem}><FirmwareDropZone /></ChakraProvider>))

const linux = platform.startsWith('Linux')
const catcher = () => document.querySelector('[data-kk-drop-catcher]') as HTMLInputElement | null
const overlayShown = () => document.body.textContent!.includes('Drop File')
// A WebKitGTK file drag: the URI list is listed but its value stays hidden.
const FILE_DRAG = { 'text/uri-list': '', 'text/html': '<a></a>' }
const LINK_DRAG = { 'text/plain': 'https://example.invalid/x', 'text/html': '<a></a>', 'text/uri-list': 'https://example.invalid/x\r\n' }
function drag(type: string, target: EventTarget, data: Record<string, string> = FILE_DRAG) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'dataTransfer', { value: { types: Object.keys(data), files: [], getData: (t: string) => data[t] ?? '' } })
  target.dispatchEvent(e)
  return e
}

if (!linux) {
  // Windows and macOS: no catcher, and a URI-only drag is not treated as a file drag.
  assert.equal(catcher(), null)
  await act(async () => { drag('dragenter', document.body) })
  assert.equal(overlayShown(), false)
} else {
  const input = catcher()
  assert.ok(input, 'Linux renders the drop catcher input')
  assert.equal(input.type, 'file')
  assert.equal(input.style.pointerEvents, 'none', 'idle catcher must not take clicks')

  // A WebKitGTK file drag shows the overlay and makes the catcher the drop target.
  await act(async () => { drag('dragenter', document.body) })
  assert.ok(overlayShown(), 'overlay shows for a URI-list drag on Linux')
  assert.equal(catcher(), input, 'catcher is not remounted')
  assert.equal(input.style.pointerEvents, 'auto')

  // dragover and drop on the catcher are not cancelled, so WebKitGTK gives it the file.
  let over!: Event, drop!: Event
  await act(async () => { over = drag('dragover', input) })
  assert.equal(over.defaultPrevented, false)
  await act(async () => { drop = drag('drop', input) })
  assert.equal(drop.defaultPrevented, false)
  assert.equal(overlayShown(), false, 'overlay hides after the drop')
  assert.equal(catcher(), input, 'catcher survives the drop so its change event is not lost')

  // A dragged link (from a browser or the app itself) is cancelled on the catcher,
  // so WebKit never loads its URL into the webview.
  await act(async () => { drag('dragenter', document.body, LINK_DRAG) })
  assert.equal(input.style.pointerEvents, 'auto')
  await act(async () => { drop = drag('drop', input, LINK_DRAG) })
  assert.equal(drop.defaultPrevented, true, 'link drop on the catcher is cancelled')
  assert.equal(overlayShown(), false)

  // A click never opens the file chooser.
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  input.dispatchEvent(click)
  assert.equal(click.defaultPrevented, true)

  // The native drop fills the input; its change event routes the file like a Windows drop.
  const psbt = new File([new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01, 0x00])], 'unsigned.psbt')
  let routed: File | null = null
  window.addEventListener(PSBT_DROP_EVENT, (e: Event) => { routed = (e as CustomEvent).detail })
  Object.defineProperty(input, 'files', { configurable: true, value: [psbt] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  for (let i = 0; i < 40 && !routed; i++) await act(async () => { await Bun.sleep(10) })
  assert.equal(routed, psbt, 'dropped PSBT reaches PsbtSignDialog')

  // Native WebKit rejects a multi-file drag unless the input allows multiple files.
  assert.equal(input.multiple, true)
  const { BITCOIN_QR_SCAN_EVENT } = await import('../../src/mainview/components/BitcoinQrImport')
  const frames = ['01.png', '02.png'].map(name => new File([], name))
  let images: File[] = []
  window.addEventListener(BITCOIN_QR_SCAN_EVENT, e => { images = (e as CustomEvent).detail }, { once: true })
  Object.defineProperty(input, 'files', { configurable: true, value: frames })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  assert.deepEqual(images, frames)

  // Drops elsewhere are still cancelled, so the webview never navigates to the file.
  await act(async () => { drag('dragenter', document.body) })
  await act(async () => { over = drag('dragover', document.body) })
  assert.equal(over.defaultPrevented, true)
}

await act(async () => root.unmount())
process.exit(0)
