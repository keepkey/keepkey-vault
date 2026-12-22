// Exercise the desktop controller, real threaded firmware, emulator window JS,
// loopback bridge and button protocol together. Disposable public fixture only.
// Count screen updates without saving any frame or reading words via DebugLink.
import { mock } from 'bun:test'
import { strict as assert } from 'node:assert'
import { dlopen, FFIType, ptr } from 'bun:ffi'
import { JSDOM, VirtualConsole } from 'jsdom'
import { DYLIB_PATH, EmuHarness } from './harness'

const harness = new EmuHarness(true)
const display = dlopen(DYLIB_PATH, { kkemu_pop_frame: { args: [FFIType.ptr], returns: FFIType.i32 } })
let decisions = 0
let screens = 0
let cleared = false
let lastId = ''
let bridge = ''
let tape = 0
let windowMock: WebView
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
class WebView {
  dom: JSDOM
  onClose = () => {}
  constructor({ html }: { html: string }) {
    windowMock = this
    this.dom = new JSDOM(html, { runScripts: 'outside-only', virtualConsole: new VirtualConsole() })
    const w = this.dom.window
    w.fetch = (url: string, options: RequestInit) => {
      const parsed = new URL(url)
      assert.equal(parsed.hostname, '127.0.0.1')
      bridge = parsed.origin
      if (parsed.pathname === '/_emu/confirm') lastId = JSON.parse(String(options.body)).id
      return fetch(url, options)
    }
    w.HTMLCanvasElement.prototype.getContext = () => ({
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: { data: Uint8ClampedArray }) => {
        if (image.data.some((value, i) => !(i % 4) && !!value)) screens++
        image.data.fill(0)
        cleared = false
      },
      clearRect: () => { cleared = true },
    })
    w.eval(w.document.querySelector('script')!.textContent!)
  }
  on(key: string, fn: () => void) { if (key === 'close') this.onClose = fn }
  focus() {}
  get webview() { return { executeJavascript: (s: string) => this.dom.window.eval(s) } }
  close() { this.onClose(); this.dom.window.close() }
  get buttons() { return this.dom?.window?.document?.querySelector('#buttons.visible') }
}
mock.module('electrobun/main', () => ({ BrowserWindow: WebView, BrowserView: { defineRPC: () => ({}) } }))
mock.module('usb', () => ({ usb: {} }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: {} }))
mock.module('../../src/bun/test-review-tape', () => ({ reviewTapeRecording: () => true, recordReviewScreen: () => { tape++ } }))
mock.module('../../src/bun/emulator', () => ({
  getActiveFlashName: () => 'fixture',
  flushRingBuffers: () => { throw new Error('Unexpected transport drain') },
  emuRead: (iface: number) => harness.rawRead(iface),
  getEmulatorStatus: () => ({ state: 'running' }),
  saveEmulatorState: () => { throw new Error('Private display saved emulator state') },
  getEmulatorInstance: () => 1,
  emuWrite: (frame: Uint8Array, iface: number) => {
    assert.equal(iface, 1)
    assert.equal(frame[4], 100)
    decisions++
    assert.ok(harness.rawWrite(frame, iface))
  },
  emuPopFrames: () => {
    const frames: Uint8Array[] = []
    while (frames.length < 64) {
      const frame = new Uint8Array(2048)
      if (!display.symbols.kkemu_pop_frame(ptr(frame))) break
      frames.push(frame)
    }
    return frames
  },
}))
const { EngineController } = await import('../../src/bun/engine-controller')
const controller = Object.create(EngineController.prototype)
const win = await import('../../src/bun/emulator-window')
const attempt = async (wordCount: number, stopAt = 0, close = false) => {
  const start = decisions
  let steps = 0
  let done = false
  let lastScreen = screens
  const deadline = Date.now() + 15000
  const result = controller.getBip85Mnemonic({ wordCount, index: 0 }).then(
    (r: unknown) => { done = true; return r },
    (e: Error) => { done = true; return e },
  )
  while (!done) {
    if (Date.now() >= deadline) throw new Error('BIP-85 prompt stalled after ' + steps + ' decisions')
    if (!windowMock?.buttons) { await pause(15); continue }
    steps++
    assert.ok(steps <= 40)
    assert.ok(screens > lastScreen)
    lastScreen = screens
    assert.equal(win.signingReviewFrame(), null)
    assert.equal(win.decidePendingEmulatorConfirm(true), false)
    await assert.rejects(win.captureCurrentFrame(), /private display/i)
    assert.equal(windowMock.buttons.querySelector('#confirmBtn')!.textContent, steps === 1 ? 'Derive seed' : 'Continue')
    assert.equal(windowMock.buttons.querySelector('#rejectBtn')!.textContent, 'Cancel')
    if (steps === 1 && !stopAt && wordCount === 12) await pause(700) // recording never presses
    if (steps > 1) {
      const stale = await fetch(bridge + '/_emu/confirm', { method: 'POST', body: JSON.stringify({ id: lastId, approved: true }) })
      assert.equal(stale.status, 409)
    }
    assert.equal(decisions - start, steps - 1)
    if (steps === stopAt && close) windowMock.close()
    else (windowMock.buttons.querySelector(steps === stopAt ? '#rejectBtn' : '#confirmBtn') as HTMLElement).click()
    await pause(8)
  }
  const output = await result
  if (!steps && output instanceof Error) throw output
  if (stopAt) {
    assert.equal(steps, stopAt)
    assert.match(output?.message || '', /cancelled/i)
  } else {
    if (output instanceof Error) throw output
    assert.ok(steps > 1)
    assert.deepEqual(Object.keys(output).sort(), ['derivationPath', 'displayed', 'index', 'wordCount'])
    assert.equal(output.displayed, true)
    assert.equal(output.wordCount, wordCount)
  }
  assert.equal(decisions - start, steps)
  assert.equal(tape, 0)
  if (!close) assert.ok(cleared)
  assert.equal(controller.emuDelegate.onButtonRequest, null)
  assert.ok((await harness.getFeatures()).initialized)
  return steps
}
try {
  await harness.boot()
  await harness.connect()
  await harness.getFeatures()
  await harness.loadSeed()
  Object.assign(controller, { wallet: harness.wallet, activeTransport: 'emulator', lastState: 'ready', hiddenWalletActive: false })
  const owner = '0x' + '1'.repeat(40)
  controller.seedEthAddress = owner
  assert.equal(controller.sessionSeedForDisplay, owner)
  controller.wallet = {}
  assert.equal(controller.sessionSeedForDisplay, null)
  controller.wallet = harness.wallet
  controller.hiddenWalletActive = true
  assert.equal(controller.sessionSeedForDisplay, null)
  controller.hiddenWalletActive = false
  controller.lastState = 'needs_pin'
  assert.equal(controller.sessionSeedForDisplay, null)
  controller.lastState = 'ready'
  await assert.rejects(controller.getBip85Mnemonic({ wordCount: 13, index: 0 }), /wordCount/)
  await assert.rejects(controller.getBip85Mnemonic({ wordCount: 12, index: -1 }), /Index/)
  process.env.KEEPKEY_TEST_EMULATOR_CONTROL = '1'
  const stopped = [await attempt(12, 1), await attempt(12, 2), await attempt(12, 2, true)]
  const counts = [await attempt(12), await attempt(18), await attempt(24)]
  console.log('BIP85_TEST ' + JSON.stringify({ stopped, counts, tape }))
} finally {
  win.closeEmulatorWindow()
  display.close()
  harness.shutdown()
}
// The desktop runtime starts long-lived workers on import. This script runs only
// in the isolated test child and has released the firmware and window above.
process.exit(0)
