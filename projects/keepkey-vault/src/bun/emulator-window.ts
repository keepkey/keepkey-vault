/**
 * Emulator Window — a second BrowserWindow that shows a "fake KeepKey"
 * device screen and Confirm/Reject buttons for signing operations.
 *
 * Communication bypasses Electrobun's encrypted WebSocket because the
 * inline HTML loads at about:blank which has no crypto.subtle (not a
 * secure context in WKWebView).
 *
 * Transport:
 *   bun → webview:  executeJavascript → window.handlePacket(...)
 *   webview → bun:  fetch('http://localhost:EMU_BRIDGE_PORT/_emu/confirm')
 */
import { randomUUID } from 'node:crypto'
import { recoverEmulatorView } from './emulator-view-recovery'
import { BrowserView, BrowserWindow, type RPCSchema } from 'electrobun/main'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { getActiveFlashName } from './emulator'
import { recordReviewScreen, reviewTapeRecording } from './test-review-tape'
import type { PinRequestType } from '../shared/types'

const TAG = '[emu-window]'

// ── Window state persistence ────────────────────────────────────────────

const STATE_DIR = join(homedir(), '.keepkey', 'emulator')
const STATE_FILE = join(STATE_DIR, 'window-state.json')

interface WindowState { x: number; y: number; width: number; height: number }

const DEFAULT_STATE: WindowState = { x: 50, y: 50, width: 400, height: 380 }
const MIN_WIDTH = 320
const MIN_HEIGHT = 360 // header + OLED + confirm meta + buttons

function loadWindowState(): WindowState {
  try {
    if (existsSync(STATE_FILE)) {
      const data = JSON.parse(readFileSync(STATE_FILE, 'utf-8'))
      if (data.x != null && data.y != null && data.width > 0 && data.height > 0) {
        return {
          x: data.x,
          y: data.y,
          width: Math.max(MIN_WIDTH, data.width),
          height: Math.max(MIN_HEIGHT, data.height),
        }
      }
    }
  } catch {}
  return { ...DEFAULT_STATE }
}

function saveWindowState(state: WindowState): void {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(state))
  } catch (e: any) {
    console.warn(`${TAG} Failed to save window state:`, e.message)
  }
}

// ── Confirm details ─────────────────────────────────────────────────────

export interface EmulatorConfirmDetails {
  operation: string
  /** Human label override for the operation header (e.g. "Token Approval"). */
  opLabel?: string
  chain?: string
  to?: string
  /** Label for the `to` row — "To" (default), "Spender", "Contract", "Validator". */
  toLabel?: string
  toIdentity?: string
  tokenAddress?: string
  tokenIdentity?: string
  value?: string
  /** Network fee, pre-formatted by the sign handler (shown before approval). */
  fee?: string
  memo?: string
  /** Override firmware confirmation count (default: auto-detected from operation) */
  confirmCount?: number
}

// ── Bridge server (webview → bun) ───────────────────────────────────────
//
// Tiny HTTP server that the emulator webview fetches to send button clicks
// back to bun. Separate from the REST API (port 1646) to avoid auth/CORS.

let bridgeServer: ReturnType<typeof Bun.serve> | null = null
let bridgePort = 0

// BIP-85 pages are for the live emulator display only. Never put them in the
// signing mirror, the reopen cache, the integration tape or the capture RPC.
let privateDisplay: { generation: number; drawn: boolean } | null = null

/** Pending confirm — resolved when the webview POSTs to the bridge */
let pendingConfirm: {
  id: string
  resolve: (approved: boolean) => void
} | null = null

/** Authenticated integration-test control; unavailable unless the caller's
 * process explicitly enables its REST route. This advances the same pending
 * decision as the visible Confirm/Reject buttons. */
export function decidePendingEmulatorConfirm(approved: boolean): boolean {
  if (!pendingConfirm || privateDisplay) return false
  pendingConfirm.resolve(approved)
  pendingConfirm = null
  return true
}

/**
 * Pending seed ack — resolved on explicit "I've recorded my words" click,
 * rejected if the user closes the window without acking. Without the
 * reject path, the OS close button looks identical to an ack and the
 * wizard advances even though the user never confirmed they wrote down
 * the recovery phrase.
 */
let pendingSeedAck: {
  resolve: () => void
  reject: (err: Error) => void
} | null = null

/**
 * Pending screen capture — resolved when the webview posts back the current
 * oledCanvas as a PNG data URL. Reuses the canvas's existing 1bpp-unpack
 * logic (onDisplayUpdate) instead of re-implementing PNG encoding on the Bun
 * side; the webview always has the last-rendered frame, capture or not.
 */
let pendingCapture: {
  id: string
  resolve: (dataUrl: string) => void
  cancel: () => void
} | null = null

/**
 * True once the webview has POSTed /_emu/ready. Until then, `sendToWindow`
 * drops messages — calling executeJavascript on a not-yet-loaded WebView
 * crashes the WebContent process (EXC_BREAKPOINT in WebPageProxy launch).
 */
let viewReady = false
let activeViewLoad = ''
let stopViewRecovery: (() => void) | null = null
// Close events and bridge requests can arrive after a replacement window opens.
// Each window owns its callbacks; an old one must never mutate the new display.
let windowGeneration = 0

function startBridge(generation: number): number {
  if (bridgeServer) return bridgePort

  bridgeServer = Bun.serve({
    port: 0, // OS picks a free port
    hostname: '127.0.0.1', // localhost only — bridge carries confirm/reject decisions
    reusePort: true,
    // A confirmation response can resume firmware work (signature generation,
    // flash encryption, and ring-buffer cleanup) before Bun flushes the small
    // HTTP response. Keep the localhost bridge alive across that work instead
    // of emitting Bun's default 10-second request timeout after a valid click.
    idleTimeout: 120,
    fetch(req) {
      if (generation !== windowGeneration) {
        return new Response('window closed', { status: 410, headers: { 'Access-Control-Allow-Origin': '*' } })
      }
      const url = new URL(req.url)

      if (url.pathname === '/_emu/confirm' && req.method === 'POST') {
        return req.json().then((body: any) => {
          if (generation !== windowGeneration || typeof body?.approved !== 'boolean' || !pendingConfirm || pendingConfirm.id !== body.id) {
            return new Response('stale decision', { status: 409, headers: { 'Access-Control-Allow-Origin': '*' } })
          }
          // Integration captures must advance one firmware prompt at a time via
          // the authenticated REST control. Ignore stale mouse/keyboard events
          // from the visible emulator window while that control is enabled.
          if (!privateDisplay && process.env.KEEPKEY_TEST_EMULATOR_CONTROL === '1') {
            console.log(`${TAG} Bridge: ignored UI decision while test control is enabled`)
            return new Response('ignored', { headers: { 'Access-Control-Allow-Origin': '*' } })
          }
          pendingConfirm.resolve(body.approved)
          pendingConfirm = null
          return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } })
        })
      }

      if (url.pathname === '/_emu/ready' && req.method === 'POST') {
        return req.json().then((body: any) => {
          // An older HTML attempt may finish after a retry has begun loading.
          // Never inject JS into the replacement until its own script is ready.
          if (generation !== windowGeneration || body.loadId !== activeViewLoad) return new Response('stale load', { status: 410, headers: { 'Access-Control-Allow-Origin': '*' } })
          viewReady = true
          stopViewRecovery?.(); stopViewRecovery = null
          console.log(`${TAG} Bridge: webview signaled ready`)
          if (openPinPrompt) sendToWindow('pin-request', { type: openPinPrompt })
          return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } })
        })
      }

      if (url.pathname === '/_emu/seed-ack' && req.method === 'POST') {
        console.log(`${TAG} Bridge: seed acknowledged`)
        if (pendingSeedAck) {
          pendingSeedAck.resolve()
          pendingSeedAck = null
        }
        return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } })
      }

      if (url.pathname === '/_emu/capture' && req.method === 'POST') {
        return req.json().then((body: any) => {
          if (pendingCapture && pendingCapture.id === body.id) {
            pendingCapture.resolve(body.dataUrl)
            pendingCapture = null
          }
          return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } })
        })
      }

      // CORS preflight
      if (req.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        })
      }

      return new Response('not found', { status: 404 })
    },
  })

  if (!bridgeServer.port) {
    bridgeServer.stop(true)
    bridgeServer = null
    throw new Error('Emulator bridge did not receive a loopback port')
  }
  bridgePort = bridgeServer.port
  console.log(`${TAG} Bridge server on port ${bridgePort}`)
  return bridgePort
}

function stopBridge(): void {
  if (bridgeServer) {
    bridgeServer.stop()
    bridgeServer = null
    bridgePort = 0
  }
}

// ── RPC Schema (still needed for BrowserWindow constructor) ─────────────

type EmulatorWindowRPC = {
  bun: RPCSchema<{ requests: {}; messages: {} }>
  webview: RPCSchema<{ requests: {}; messages: {} }>
}

const emuRpc = BrowserView.defineRPC<EmulatorWindowRPC>({
  maxRequestTime: 600_000,
  handlers: { requests: {}, messages: {} },
})

// ── Window state ────────────────────────────────────────────────────────

let emuWindow: BrowserWindow<typeof emuRpc> | null = null
/** The PIN prompt the device has open, if any: a reopened window shows it again. */
let openPinPrompt: PinRequestType | null = null
/** The screen the device was on when the user closed the window while it ran.
 *  An idle firmware (a PIN grid waiting) draws no new frame for a reopened window. */
let retainedFrame: Uint8Array | null = null

// ── Window lifecycle ────────────────────────────────────────────────────

export function openEmulatorWindow(): void {
  if (emuWindow) return

  // A fresh window's webview hasn't loaded handlePacket yet. Close the gate
  // until the new page posts /_emu/ready, so a stale `true` left over from a
  // prior window can't let sendToWindow inject before this webview is ready.
  viewReady = false

  const generation = ++windowGeneration
  const port = startBridge(generation)
  const saved = loadWindowState()
  console.log(`${TAG} Opening emulator window at (${saved.x}, ${saved.y}) ${saved.width}x${saved.height}`)

  const nextHTML = () => { activeViewLoad = randomUUID(); return buildEmulatorHTML(port, activeViewLoad) }
  const window = new BrowserWindow({
    title: `KeepKey Emulator: ${getActiveFlashName()}`,
    html: nextHTML(),
    rpc: emuRpc,
    frame: { width: saved.width, height: saved.height, x: saved.x, y: saved.y },
  })
  emuWindow = window
  stopViewRecovery = recoverEmulatorView({
    needsLoad: () => emuWindow === window && !viewReady,
    reload: () => { console.warn(`${TAG} Retrying initial display load`); window.webview.loadHTML(nextHTML()) },
    onError: () => console.warn(`${TAG} Initial display reload failed`),
  })
  if (retainedFrame) { playbackQueue.push(retainedFrame); retainedFrame = null }

  window.on('close', () => {
    if (emuWindow !== window) return
    try {
      const frame = window.getFrame?.()
      if (frame) saveWindowState(frame)
    } catch {}

    stopViewRecovery?.(); stopViewRecovery = null
    console.log(`${TAG} Emulator window closed`)
    // The emulator keeps running: keep its screen for the EMU badge's reopen.
    retainedFrame = privateDisplay ? null : latestFrame
    emuWindow = null
    viewReady = false
    windowGeneration++
    stopDisplayPoll()
    stopBridge()
    if (pendingConfirm) {
      pendingConfirm.resolve(false)
      pendingConfirm = null
    }
    if (pendingSeedAck) {
      // Closing the window mid-seed-display is NOT an ack — caller must
      // see this as failure so it can roll back the saved mnemonic and
      // not advance the wizard with an unbacked-up wallet.
      pendingSeedAck.reject(new Error('Emulator window closed before seed words were acknowledged'))
      pendingSeedAck = null
    }
  })

  startDisplayPoll()
}

export function closeEmulatorWindow(): void {
  stopViewRecovery?.(); stopViewRecovery = null
  // Called when the emulator stops or switches: its screen and prompt go with it.
  retainedFrame = null
  openPinPrompt = null
  if (!emuWindow) return
  const window = emuWindow
  // Retire this owner before close(): Electrobun can deliver the close event
  // synchronously or after the caller has already opened another window.
  emuWindow = null
  viewReady = false
  windowGeneration++
  stopDisplayPoll()
  try {
    const frame = window.getFrame?.()
    if (frame) saveWindowState(frame)
  } catch {}
  console.log(`${TAG} Closing emulator window`)
  if (pendingConfirm) {
    pendingConfirm.resolve(false)
    pendingConfirm = null
  }
  if (pendingSeedAck) {
    pendingSeedAck.reject(new Error('Emulator window closed before seed words were acknowledged'))
    pendingSeedAck = null
  }
  try { window.close() } catch {}
  stopBridge()
}

export function isEmulatorWindowOpen(): boolean {
  return emuWindow !== null
}

/** The EMU badge: bring the running emulator's window to the front (restoring
 *  it if minimized), or reopen it if the user closed it. */
export function showEmulatorWindow(): 'focused' | 'reopened' {
  if (emuWindow) {
    try {
      if (emuWindow.isMinimized()) emuWindow.unminimize()
      emuWindow.activate()
    } catch (e: any) { console.warn(`${TAG} activate failed:`, e?.message) }
    return 'focused'
  }
  openEmulatorWindow()
  return 'reopened'
}

// ── Send to webview (bun → webview via executeJavascript) ───────────────

/**
 * Push a message into the webview via executeJavascript.
 *
 * Returns true if the call was issued (window present + viewReady + no
 * thrown error), false otherwise. Callers that install a pending promise
 * keyed off this delivery (e.g. displaySeedWords + pendingSeedAck) MUST
 * check the return value — if delivery failed silently and the caller
 * still installs the pending state, it can hang forever waiting for a
 * webview interaction that the webview never received the request for.
 */
function sendToWindow(messageName: string, payload: any): boolean {
  if (!emuWindow || !viewReady) return false
  const packet = JSON.stringify({ type: 'message', id: messageName, payload })
  try {
    // Guard handlePacket: executeJavascript against a webview whose page hasn't
    // finished loading — or was rebuilt without a close event resetting
    // viewReady — throws inside WebKit and crashes the WKWebView process with
    // EXC_BREAKPOINT (SIGTRAP / exit 133). The `if` makes a not-yet-ready
    // injection a harmless no-op instead of killing the app.
    emuWindow.webview.executeJavascript(`if(window.handlePacket)window.handlePacket(${packet})`)
    return true
  } catch (err: any) {
    console.warn(`${TAG} sendToWindow ${messageName} failed:`, err?.message)
    return false
  }
}

// ── Seed word display ───────────────────────────────────────────────────

export async function displaySeedWords(mnemonic: string, flashName?: string): Promise<void> {
  if (pendingSeedAck) throw new Error('An emulator recovery phrase is already displayed')
  const words = mnemonic.trim().split(/\s+/)

  if (!emuWindow) {
    console.warn(`${TAG} No emulator window — opening for seed display`)
    openEmulatorWindow()
  }

  // Wait for the bridge handshake before installing the pending ack —
  // otherwise sendToWindow silently no-ops and the awaiter blocks forever.
  // Throw on failure so callers (e.g. emulatorCreateWallet) don't tell the
  // user "seed displayed" when the words were never actually shown — that
  // would lead to backing up a seed the device doesn't hold.
  if (!viewReady) {
    const deadline = Date.now() + EMU_VIEW_READY_TIMEOUT_MS
    while (Date.now() < deadline && !viewReady && emuWindow) {
      await new Promise(r => setTimeout(r, 50))
    }
    if (!emuWindow || !viewReady) {
      throw new Error(
        `Emulator window not ready (emuWindow=${!!emuWindow} viewReady=${viewReady}) — cannot display seed`
      )
    }
  }

  try { emuWindow!.focus() } catch {}

  if (pendingSeedAck) throw new Error('An emulator recovery phrase is already displayed')
  return new Promise<void>((resolve, reject) => {
    pendingSeedAck = { resolve, reject }

    // sendToWindow returns false on delivery failure (window gone, view
    // not ready, executeJavascript threw). Without this check, the pending
    // ack stays installed and the RPC hangs forever waiting for an "I've
    // recorded my words" click on a webview that never got the request.
    const delivered = sendToWindow('seed-display', { words, flashName }) && sendToWindow('emu-state', { state: 'seed-display' })
    if (!delivered) {
      pendingSeedAck = null
      reject(new Error('Failed to deliver seed display to emulator webview'))
    }
  })
}

export function dismissSeedDisplay(): void {
  sendToWindow('seed-dismiss', {})
  sendToWindow('emu-state', { state: 'idle' })
}

// ── Screen capture ───────────────────────────────────────────────────────

const CAPTURE_TIMEOUT_MS = 5_000

/**
 * Grab whatever is currently on the emulator's OLED as a PNG data URL — for
 * an automated test driver to save alongside a txid as visual proof of what
 * the device actually showed. Reads the webview's live canvas rather than
 * the raw frame ring, so it captures exactly what a human looking at the
 * window would see (including the "no real display yet" idle placeholder).
 */
export async function captureCurrentFrame(requireVisible = false): Promise<string> {
  if (privateDisplay) throw new Error('Capture is unavailable during a private display')
  if (!emuWindow || !viewReady) {
    throw new Error(`Emulator window not ready (emuWindow=${!!emuWindow} viewReady=${viewReady}) — cannot capture`)
  }

  const id = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return new Promise<string>((resolve, reject) => {
    if (pendingCapture) pendingCapture = null // stale request — drop it, no one is awaiting it anymore

    const timer = setTimeout(() => {
      if (pendingCapture?.id === id) pendingCapture = null
      reject(new Error('Screen capture timed out — emulator webview did not respond'))
    }, CAPTURE_TIMEOUT_MS)

    pendingCapture = {
      id,
      resolve: (dataUrl: string) => { clearTimeout(timer); resolve(dataUrl) },
      cancel: () => { clearTimeout(timer); reject(new Error('Capture cancelled for a private display')) },
    }

    const delivered = sendToWindow('capture-request', { id, requireVisible })
    if (!delivered) {
      clearTimeout(timer)
      pendingCapture = null
      reject(new Error('Failed to deliver capture request to emulator webview'))
    }
  })
}

// ── Interactive confirm ─────────────────────────────────────────────────

const CONFIRM_TIMEOUT_MS = 120_000 // 2 minutes — reject if emulator window is dead/unresponsive
// How long to wait for a freshly-opened emulator webview to finish loading and
// post /_emu/ready. A cold webview on `make dev` can take well over 5s; the
// wait loop exits the instant viewReady flips, so a higher ceiling only avoids
// spuriously rejecting a confirm (e.g. a swap) before the window is up.
const EMU_VIEW_READY_TIMEOUT_MS = 20_000

async function requestUserConfirm(details: EmulatorConfirmDetails & { id: string }, isActive: () => boolean): Promise<boolean> {
  if (privateDisplay && privateDisplay.generation !== windowGeneration) return false
  if (!emuWindow) {
    // Window may have been dismissed (user clicked the OS close button) but
    // the engine is still connected — re-open it so signing can proceed.
    // This can also happen on the very first sign after a fresh start when
    // the wizard's transitions raced the window's first paint.
    console.warn(`${TAG} No emulator window for confirm — re-opening`)
    openEmulatorWindow()
  }

  // Wait for the bridge handshake regardless of whether we just opened the
  // window or it was already up. A window can exist with viewReady=false
  // immediately after open (HTML hasn't loaded yet) — sendToWindow would
  // silently no-op and the user would never see the prompt.
  const generation = windowGeneration
  if (!viewReady || (privateDisplay && !privateDisplay.drawn)) {
    const deadline = Date.now() + EMU_VIEW_READY_TIMEOUT_MS
    while (Date.now() < deadline && (!viewReady || (privateDisplay && !privateDisplay.drawn)) && emuWindow && isActive() && generation === windowGeneration) {
      await new Promise(r => setTimeout(r, 50))
    }
    if (!isActive() || generation !== windowGeneration) return false
    if (!emuWindow || !viewReady || (privateDisplay && !privateDisplay.drawn)) {
      console.error(`${TAG} Emulator window not ready (emuWindow=${!!emuWindow} viewReady=${viewReady}) — rejecting`)
      return false
    }
  }

  // Bring the emu window to front so the user actually sees the prompt.
  // Without this, a user focused on the dashboard never realizes a sign
  // is waiting on a click in another window.
  try { emuWindow!.focus() } catch (e: any) {
    console.warn(`${TAG} focus() failed:`, e?.message)
  }

  return new Promise((resolve) => {
    // Reject any stale pending confirm
    if (pendingConfirm) {
      pendingConfirm.resolve(false)
    }

    const timer = setTimeout(() => {
      console.error(`${TAG} Confirm timed out after ${CONFIRM_TIMEOUT_MS / 1000}s — rejecting`)
      if (pendingConfirm?.id === details.id) {
        pendingConfirm = null
      }
      resolve(false)
    }, CONFIRM_TIMEOUT_MS)

    pendingConfirm = {
      id: details.id,
      resolve: (value: boolean) => {
        clearTimeout(timer)
        resolve(value)
      },
    }

    console.log(`${TAG} Sending confirm-request: op=${details.operation}`)
    if (!sendToWindow('confirm-request', details)) {
      pendingConfirm.resolve(false)
      pendingConfirm = null
      return
    }
    sendToWindow('emu-state', { state: 'confirming' })
    // Test tape: let the held frame land, record it, then press for the driver.
    if (!privateDisplay && process.env.KEEPKEY_TEST_EMULATOR_CONTROL === '1' && reviewTapeRecording()) {
      setTimeout(() => {
        if (pendingConfirm?.id !== details.id || !reviewTapeRecording()) return
        recordReviewScreen(details.operation, latestFrame)
        decidePendingEmulatorConfirm(true)
      }, 600)
    }
  })
}

function sendDismiss(): void {
  sendToWindow('confirm-dismiss', {})
  sendToWindow('emu-state', { state: 'idle' })
}

/** Update instructions without exposing or copying the firmware's PIN grid. */
export function displayPinPrompt(type: PinRequestType): void {
  openPinPrompt = type
  sendToWindow('pin-request', { type })
}

/** The device stopped asking (PIN sent or refused): drop the stale instructions. */
export function clearPinPrompt(): void {
  openPinPrompt = null
  sendToWindow('confirm-dismiss', {})
}

// ── Display polling (real OLED framebuffer) ─────────────────────────────
//
// Strategy: the dylib's libkkemu_capture_frame() callback fires from inside
// every display_refresh() — including the ones inside confirm_helper's busy
// loop within a single synchronous kkemu_poll() call. Those frames would
// otherwise be invisible to JS (the canvas has reverted to home by the time
// kkemu_poll returns).
//
// Each poll tick: drain the C-side capture ring into our local playback
// queue, then emit one frame to the webview. This gives the user a visible
// playback of intermediate screens (confirm, cipher, recovery) at ~15fps.
// The C-side ring dedupes adjacent identical frames so an idle firmware
// doesn't fill the queue.

let displayPollTimer: ReturnType<typeof setInterval> | null = null
let displayPollStarting = false
let displayPollGeneration = 0
let cachedPopFrames: (() => Uint8Array[]) | null = null
const playbackQueue: Uint8Array[] = []
/** Newest frame the firmware drew, whatever the window has played back so far. */
let latestFrame: Uint8Array | null = null
/** A read-only copy of the newest captured firmware frame; no USB request. */
export function signingReviewFrame(): string | null {
  return !privateDisplay && latestFrame?.length === 2048 ? Buffer.from(latestFrame).toString('base64') : null
}
const PLAYBACK_QUEUE_CAP = 90 // ~6s at 15fps; older frames dropped
const PLAYBACK_TICK_MS = 66 // ~15fps normal/idle cadence
const PLAYBACK_TICK_SLOW_MS = 350 // post-approval: linger so confirm screens are readable
let slowPlaybackUntil = 0 // epoch ms; emit at the slow cadence until then (F4)

export function startDisplayPoll(): void {
  if (displayPollTimer || displayPollStarting) return
  const generation = ++displayPollGeneration
  displayPollStarting = true
  import('./emulator').then(mod => {
    if (generation !== displayPollGeneration) return
    displayPollStarting = false
    cachedPopFrames = mod.emuPopFrames
    // Self-rescheduling timer so the cadence can change per tick: normal
    // ~15fps, but slower right after an approval so the burst of confirm
    // screens (rendered in one synchronous kkemu_poll) is readable (F4).
    const tick = () => {
      if (generation !== displayPollGeneration) return
      if (!emuWindow || !cachedPopFrames) { displayPollTimer = setTimeout(tick, PLAYBACK_TICK_MS); return }

      // Always drain the C ring so the dylib doesn't overflow during the
      // bridge handshake. Frames captured before viewReady are held in the
      // playback queue (capped, oldest dropped) and start emitting as soon
      // as the webview is up — without this hold, setup-period OLED frames
      // (boot, wipe, recovery cipher prompts) were silently lost.
      // Leave the first held screen in the ring until the new webview is
      // ready. Once ready, private pages go straight to that window, never
      // through the queue that replays ordinary signing animations.
      if (privateDisplay) {
        if (viewReady && privateDisplay.generation === windowGeneration) {
          const frames = cachedPopFrames()
          const page = frames[frames.length - 1]
          if (page?.length === 2048 && page.some(Boolean)) {
            privateDisplay.drawn = sendToWindow('display-update', { fb: Buffer.from(page.buffer, page.byteOffset, page.byteLength).toString('base64'), w: 256, h: 64 })
          }
          for (const frame of frames) frame.fill(0)
        }
        displayPollTimer = setTimeout(tick, PLAYBACK_TICK_MS)
        return
      }
      const fresh = cachedPopFrames()
      if (fresh.length > 0) {
        latestFrame = fresh[fresh.length - 1]
        playbackQueue.push(...fresh)
        while (playbackQueue.length > PLAYBACK_QUEUE_CAP) playbackQueue.shift()
      }

      // sendToWindow is a no-op until viewReady. Don't shift off the queue
      // until then — emitted frames would be discarded mid-flight.
      if (viewReady && playbackQueue.length > 0) {
        const fb = playbackQueue.shift()!
        const b64 = Buffer.from(fb).toString('base64')
        sendToWindow('display-update', { fb: b64, w: 256, h: 64 })
      }
      // No queued frame: leave the last frame on screen. (Don't emit
      // display-lost; the device hasn't gone away, it's just idle.)

      const delay = Date.now() < slowPlaybackUntil ? PLAYBACK_TICK_SLOW_MS : PLAYBACK_TICK_MS
      displayPollTimer = setTimeout(tick, delay)
    }
    displayPollTimer = setTimeout(tick, PLAYBACK_TICK_MS)
  }).catch(err => {
    if (generation !== displayPollGeneration) return
    displayPollStarting = false
    console.warn(`${TAG} Failed to start display polling:`, err?.message)
  })
}

export function stopDisplayPoll(): void {
  displayPollGeneration++
  displayPollStarting = false
  if (displayPollTimer) { clearTimeout(displayPollTimer); displayPollTimer = null }
  cachedPopFrames = null
  playbackQueue.length = 0
  latestFrame = null
}

/** Transport delegate fields the confirm gate needs (a subset of EmulatorTransportDelegate). */
type ConfirmDelegate = { onButtonRequest: (() => void) | null }

/**
 * Run a wallet op on the emulator with screen-first confirm gating.
 *
 * Thread-driven model (Approach B): the dylib poll thread keeps the firmware
 * running, so confirm_helper renders the REAL OLED frame and then blocks in C
 * waiting for a button decision — without freezing the Bun event loop. The
 * frame streams to the emulator window via the capture ring + display poll, so
 * the user sees and reviews exactly what the device drew, HELD, before
 * deciding — like a physical KeepKey.
 *
 * We hook the transport (delegate.onButtonRequest, fired from readChunk when
 * the firmware emits a ButtonRequest) to gate the decision:
 *   - interactive: show Confirm/Reject over the held frame, wait for the click,
 *     then deliver the DebugLinkDecision. One ButtonRequest = one screen = one
 *     click, so multi-screen signs (BTC per-output, ETH data+fee) advance
 *     press-by-press.
 *   - auto: deliver an approve immediately (setup ops: wipe / load / settings).
 *
 * hdwallet auto-sends the ButtonAck (which sets button_request_acked); we only
 * supply the DebugLinkDecision (the simulated press). A reject writes
 * yes_no=false → confirm_helper returns false → the firmware aborts with a
 * Failure, which rejects fn().
 */
export async function emuGatedConfirm(
  fn: () => Promise<any>,
  delegate: ConfirmDelegate | null,
  opts: { interactive: true; details: EmulatorConfirmDetails } | { interactive: false },
): Promise<any> {
  const { saveEmulatorState, getEmulatorInstance, emuPopFrames } = await import('./emulator')
  const { writeDecision } = await import('./emulator-transport')

  const bip85 = opts.interactive && opts.details.operation === 'bip85GetMnemonic'
  const instance = getEmulatorInstance()
  const prevHandler = delegate ? delegate.onButtonRequest : null
  if (privateDisplay || (bip85 && (pendingConfirm || prevHandler))) throw new Error('Finish the current emulator request first')
  if (bip85 && !delegate) throw new Error('Reconnect the emulator before displaying a BIP-85 seed')
  let active = true
  let rejected = false
  let promptId = ''
  const isActive = () => active && instance === getEmulatorInstance()

  if (delegate) {
    delegate.onButtonRequest = () => {
      if (!opts.interactive) {
        // Setup op (wipe / load / settings) — auto-press through each confirm.
        // Signing ops are always interactive and must be approved by the user.
        writeDecision(true)
        return
      }
      // Interactive sign — the real frame is already on screen (display poll).
      // Hold it and gate on the user's click. Fire-and-forget: hdwallet still
      // gets its ButtonRequest back and sends the ButtonAck; the DLD we write
      // on click is what releases confirm_helper.
      const firstPage = !promptId
      const id = promptId = randomUUID()
      const details = bip85
        ? { operation: 'bip85GetMnemonic', firstPage, opLabel: firstPage ? 'BIP-85 · Check the word count and index' : 'BIP-85 · Record these words before continuing' }
        : opts.details
      const current = () => isActive() && promptId === id
      requestUserConfirm({ ...details, id }, current)
        .then((approved) => {
          if (!current()) return
          if (privateDisplay) privateDisplay.drawn = false
          if (!approved) rejected = true
          writeDecision(approved)
        })
        .catch((e: any) => {
          // A failed prompt must not strand confirm_helper waiting forever —
          // reject so the firmware aborts cleanly.
          if (!current()) return
          console.warn(`${TAG} confirm prompt failed — rejecting:`, e?.message)
          rejected = true
          writeDecision(false)
        })
    }
  }

  try {
    if (opts.interactive && !emuWindow) openEmulatorWindow()
    if (bip85) {
      pendingCapture?.cancel()
      pendingCapture = null
      privateDisplay = { generation: windowGeneration, drawn: false }
      playbackQueue.length = 0
      latestFrame = retainedFrame = null
      // Drop the preceding operation's idle screen before waiting for the
      // first actual BIP-85 frame. This is the OLED ring only, never USB.
      emuPopFrames()
      sendToWindow('display-lost', {})
    }
    const result = await fn()
    if (!bip85) await saveEmulatorState()
    return result
  } catch (e) {
    // If the user rejected, surface a clean message rather than the raw
    // firmware Failure that bubbled up through hdwallet.
    if (rejected && bip85) throw new Error('BIP-85 display cancelled on emulator')
    if (rejected) throw new Error('Transaction rejected by user on emulator')
    throw e
  } finally {
    active = false
    if (pendingConfirm?.id === promptId) {
      pendingConfirm.resolve(false)
      pendingConfirm = null
    }
    if (bip85) {
      if (instance === getEmulatorInstance()) {
        for (const frame of emuPopFrames()) frame.fill(0)
        sendToWindow('display-lost', {})
      }
      privateDisplay = null
    }
    if (delegate) delegate.onButtonRequest = prevHandler
    // Do not drain the transport here. fn() owns its complete request/response
    // exchange and releases hdwallet's transport lock before this finally runs.
    // A queued request can therefore acquire the lock and receive its response
    // in this gap; draining globally would steal that response and strand the
    // queued call until its read timeout. This happened when a background
    // getFeatures followed an EIP-712 sign, blocking the next sign for 240s.
    if (instance === getEmulatorInstance()) sendDismiss()
  }
}

/**
 * Interactive (user-gated) confirm wrapper for emulator signing/address ops.
 */
export async function emuInteractiveConfirm(
  fn: () => Promise<any>,
  details: EmulatorConfirmDetails,
  engineDelegate?: ConfirmDelegate | null,
): Promise<any> {
  return emuGatedConfirm(fn, engineDelegate ?? null, { interactive: true, details })
}

// ── Inline HTML ─────────────────────────────────────────────────────────

function buildEmulatorHTML(bridgePort: number, loadId: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KeepKey Emulator</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    background: #1a1a1a;
    color: #e0e0e0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    user-select: none;
    overflow-x: hidden;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  .header {
    background: #2d1b00;
    border-bottom: 2px solid #e67e22;
    padding: 6px 12px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .header .dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: #e67e22;
    animation: pulse 2s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 1; }
  }
  .header h1 {
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #e67e22;
    text-transform: uppercase;
  }
  .display-area {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding: 12px 12px 4px;
  }
  .oled {
    background: #000;
    border: 2px solid #333;
    border-radius: 4px;
    width: min(320px, calc(100vw - 24px));
    height: auto;
    aspect-ratio: 4 / 1;
    flex: 0 0 auto;
    position: relative;
    overflow: hidden;
  }
  #oledCanvas {
    position: absolute;
    top: 0; left: 0;
    width: 100%; height: 100%;
    image-rendering: pixelated;
    image-rendering: -moz-crisp-edges;
  }
  .oled-content {
    position: absolute;
    top: 0; left: 0; right: 0; bottom: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    font-family: 'Courier New', monospace;
    font-size: 11px;
    line-height: 1.4;
    text-align: center;
    word-break: break-all;
    padding: 8px 12px;
  }
  .idle-text { color: #666; font-size: 12px; }
  .confirm-meta {
    display: none;
    width: min(320px, calc(100vw - 24px));
    margin: 0 auto;
    padding: 6px 0 2px;
    font-family: 'Courier New', monospace;
    font-size: 11px;
    line-height: 1.5;
    color: #ddd;
    text-align: center;
  }
  .confirm-meta.visible { display: block; }
  .confirm-meta .op-label { color: #4fc3f7; font-weight: bold; font-size: 13px; margin-bottom: 4px; }
  .confirm-meta .detail { color: #ccc; font-size: 11px; }
  .confirm-meta .addr { color: #81c784; font-size: 11px; word-break: break-all; }
  .buttons {
    display: none;
    width: min(320px, calc(100vw - 24px));
    margin: 0 auto;
    padding: 6px 0 12px;
    gap: 12px;
    justify-content: center;
    flex-wrap: wrap;
  }
  .buttons.visible { display: flex; }
  .btn {
    padding: 8px 24px; border: none; border-radius: 6px;
    font-size: 13px; font-weight: 600; cursor: pointer; transition: all 0.15s;
  }
  .btn:active { transform: scale(0.96); }
  .btn-confirm { background: #2e7d32; color: #fff; }
  .btn-confirm:hover { background: #388e3c; }
  .btn-reject { background: #c62828; color: #fff; }
  .btn-reject:hover { background: #d32f2f; }
  .seed-section { display: none; padding: 8px 12px; }
  .seed-section.visible { display: block; }
  .seed-title {
    font-size: 11px; font-weight: 700; color: #e67e22;
    text-transform: uppercase; letter-spacing: 1px; text-align: center; margin-bottom: 6px;
  }
  .seed-grid { display: flex; flex-wrap: wrap; gap: 4px; justify-content: center; }
  .seed-word {
    background: #2a2a2a; border: 1px solid #444; border-radius: 4px;
    padding: 2px 6px; font-size: 10px; font-family: 'Courier New', monospace;
    min-width: 70px; text-align: center;
  }
  .seed-word .num { color: #666; font-size: 9px; }
  .seed-word .word { color: #81c784; font-weight: 600; }
  .seed-ack-btn {
    display: none; margin: 8px auto; padding: 8px 20px;
    background: #2e7d32; color: #fff; border: none; border-radius: 6px;
    font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .seed-ack-btn.visible { display: block; }
  .seed-ack-btn:hover { background: #388e3c; }
  .seed-ack-btn:active { transform: scale(0.96); }
</style>
</head>
<body>
  <div class="header">
    <div class="dot"></div>
    <h1>Emulator</h1>
  </div>
  <div class="display-area" id="displayArea">
    <div class="oled">
      <canvas id="oledCanvas" width="256" height="64"></canvas>
      <div class="oled-content" id="oled">
        <div class="idle-text">KeepKey Emulator Ready</div>
      </div>
    </div>
  </div>
  <div class="confirm-meta" id="confirmMeta"></div>
  <div class="seed-section" id="seedSection">
    <div class="seed-title">Recovery Phrase</div>
    <div class="seed-grid" id="seedGrid"></div>
  </div>
  <button class="seed-ack-btn" id="seedAckBtn">I've recorded my words</button>
  <div class="buttons" id="buttons">
    <button class="btn btn-confirm" id="confirmBtn">Confirm</button>
    <button class="btn btn-reject" id="rejectBtn">Reject</button>
  </div>

<script>
(function() {
  var BRIDGE = 'http://127.0.0.1:${bridgePort}';
  var oled = document.getElementById('oled');
  var buttons = document.getElementById('buttons');
  var confirmBtn = document.getElementById('confirmBtn');
  var rejectBtn = document.getElementById('rejectBtn');
  var displayArea = document.getElementById('displayArea');
  var seedSection = document.getElementById('seedSection');
  var seedGrid = document.getElementById('seedGrid');
  var seedAckBtn = document.getElementById('seedAckBtn');
  var oledCanvas = document.getElementById('oledCanvas');
  var oledCtx = oledCanvas.getContext('2d');
  var confirmMeta = document.getElementById('confirmMeta');
  var hasRealDisplay = false;
  var currentConfirmId = null;

  // ── Receive messages from bun (via executeJavascript) ──

  window.handlePacket = function(packet) {
    if (packet.type === 'message') {
      if (packet.id === 'display-update') { onDisplayUpdate(packet.payload); return; }
      if (packet.id === 'display-lost') { onDisplayLost(); return; }
      console.log('[emu-ui] Received:', packet.id);
      if (packet.id === 'confirm-request') onConfirmRequest(packet.payload);
      if (packet.id === 'confirm-dismiss') onConfirmDismiss();
      if (packet.id === 'pin-request') onPinRequest(packet.payload);
      if (packet.id === 'seed-display') onSeedDisplay(packet.payload);
      if (packet.id === 'seed-dismiss') onSeedDismiss();
      if (packet.id === 'capture-request') onCaptureRequest(packet.payload);
    }
  };

  // ── OLED framebuffer rendering ──

  function onDisplayUpdate(data) {
    var raw = atob(data.fb);
    var w = data.w;
    var h = data.h;
    if (oledCanvas.width !== w) oledCanvas.width = w;
    if (oledCanvas.height !== h) oledCanvas.height = h;
    var imgData = oledCtx.createImageData(w, h);
    var px = imgData.data;
    // SSD1306 page format: 8 pages x 256 cols, each byte = 8 vertical pixels
    var pages = h >> 3;
    for (var page = 0; page < pages; page++) {
      for (var x = 0; x < w; x++) {
        var b = raw.charCodeAt(page * w + x);
        for (var bit = 0; bit < 8; bit++) {
          var y = page * 8 + bit;
          var on = (b >> bit) & 1;
          var idx = (y * w + x) << 2;
          px[idx] = on ? 255 : 0;
          px[idx + 1] = on ? 255 : 0;
          px[idx + 2] = on ? 255 : 0;
          px[idx + 3] = 255;
        }
      }
    }
    oledCtx.putImageData(imgData, 0, 0);
    if (!hasRealDisplay) {
      hasRealDisplay = true;
      oled.style.display = 'none';
    }
  }

  function onDisplayLost() {
    hasRealDisplay = false;
    oledCtx.clearRect(0, 0, oledCanvas.width, oledCanvas.height);
    oled.style.display = '';
  }

  // ── Send responses to bun (via fetch to bridge server) ──

  function postBridge(path, body) {
    fetch(BRIDGE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(function(err) {
      console.error('[emu-ui] Bridge POST failed:', err);
    });
  }

  // ── UI handlers ──

  function onConfirmRequest(details) {
    console.log('[emu-ui] Confirm request: op=' + details.operation + ' id=' + details.id);
    currentConfirmId = details.id;
    var privatePage = details.operation === 'bip85GetMnemonic';
    confirmBtn.textContent = privatePage ? (details.firstPage ? 'Derive seed' : 'Continue') : 'Confirm';
    rejectBtn.textContent = privatePage ? 'Cancel' : 'Reject';
    var opName = details.opLabel || details.operation
      .replace(/([A-Z])/g, ' $1').replace(/^ /, '')
      .replace('Sign Tx', 'Sign Transaction')
      .replace('Get Address', 'Verify Address');
    var html = '<div class="op-label">' + esc(opName) + '</div>';
    if (details.chain) html += '<div class="detail">Chain: ' + esc(details.chain) + '</div>';
    if (details.to) {
      var addr = details.to;
      if (details.toIdentity) html += '<div class="detail">' + esc(details.toLabel || 'To') + ': ' + esc(details.toIdentity) + '</div>';
      html += '<div class="addr">' + esc(details.toLabel || 'To') + ': ' + esc(addr) + '</div>';
    }
    if (details.tokenAddress) {
      html += '<div class="detail">Token: ' + esc(details.tokenIdentity || 'Unidentified token') + '</div>';
      html += '<div class="addr">Token contract: ' + esc(details.tokenAddress) + '</div>';
    }
    if (details.value) html += '<div class="detail">Amount: ' + esc(details.value) + '</div>';
    if (details.fee) html += '<div class="detail">Fee: ' + esc(details.fee) + '</div>';
    if (details.memo) html += '<div class="detail">Memo: ' + esc(details.memo) + '</div>';
    confirmMeta.innerHTML = html;
    confirmMeta.classList.add('visible');
    buttons.classList.add('visible');
  }

  function onConfirmDismiss() {
    currentConfirmId = null;
    confirmMeta.innerHTML = '';
    confirmMeta.classList.remove('visible');
    buttons.classList.remove('visible');
  }

  function onPinRequest(data) {
    currentConfirmId = null;
    buttons.classList.remove('visible');
    var heading = data.type === 'new-first' ? 'Create PIN (1 of 2)'
      : data.type === 'new-second' ? 'Confirm PIN (2 of 2)' : 'Enter current PIN';
    confirmMeta.innerHTML = '<div class="op-label">' + heading + '</div>'
      + '<div class="detail">Use the numbers on this screen to select the matching positions in KeepKey Desktop.</div>';
    confirmMeta.classList.add('visible');
  }

  function onSeedDisplay(data) {
    var words = data.words || [];
    document.querySelector('.seed-title').textContent = data.flashName ? 'Recovery phrase — ' + data.flashName : 'Recovery Phrase';
    seedGrid.innerHTML = '';
    words.forEach(function(word, i) {
      var el = document.createElement('div');
      el.className = 'seed-word';
      el.innerHTML = '<span class="num">' + (i+1) + '</span> <span class="word">' + esc(word) + '</span>';
      seedGrid.appendChild(el);
    });
    displayArea.style.display = 'none';
    seedSection.classList.add('visible');
    seedAckBtn.classList.add('visible');
    buttons.classList.remove('visible');
  }

  function onSeedDismiss() {
    displayArea.style.display = '';
    seedSection.classList.remove('visible');
    seedAckBtn.classList.remove('visible');
    seedGrid.innerHTML = '';
    if (!hasRealDisplay) {
      oled.innerHTML = '<div class="idle-text">KeepKey Emulator Ready</div>';
    }
  }

  function onCaptureRequest(data) {
    if (data.requireVisible) {
      var bounds = oledCanvas.getBoundingClientRect();
      var style = window.getComputedStyle(oledCanvas);
      if (!hasRealDisplay || style.visibility !== 'visible' || style.opacity === '0' ||
          bounds.width === 0 || bounds.height === 0 ||
          bounds.top < 0 || bounds.left < 0 || bounds.bottom > window.innerHeight || bounds.right > window.innerWidth) {
        postBridge('/_emu/capture', { id: data.id, dataUrl: '' });
        return;
      }
    }
    var dataUrl = oledCanvas.toDataURL('image/png');
    postBridge('/_emu/capture', { id: data.id, dataUrl: dataUrl });
  }

  function esc(str) {
    var d = document.createElement('div');
    d.textContent = str || '';
    return d.innerHTML;
  }

  // ── Button clicks → bridge POST ──

  confirmBtn.addEventListener('click', function() {
    if (!currentConfirmId) return;
    console.log('[emu-ui] CONFIRM clicked');
    postBridge('/_emu/confirm', { id: currentConfirmId, approved: true });
    currentConfirmId = null;
    confirmMeta.innerHTML = '<div class="op-label" style="color:#4fc3f7">Processing…</div>';
    buttons.classList.remove('visible');
  });

  rejectBtn.addEventListener('click', function() {
    if (!currentConfirmId) return;
    console.log('[emu-ui] REJECT clicked');
    postBridge('/_emu/confirm', { id: currentConfirmId, approved: false });
    currentConfirmId = null;
    confirmMeta.innerHTML = '<div class="op-label" style="color:#e57373">Rejected</div>';
    buttons.classList.remove('visible');
    setTimeout(function() {
      if (currentConfirmId) return;
      confirmMeta.innerHTML = '';
      confirmMeta.classList.remove('visible');
    }, 1200);
  });

  seedAckBtn.addEventListener('click', function() {
    console.log('[emu-ui] Seed acknowledged');
    postBridge('/_emu/seed-ack', {});
    onSeedDismiss();
  });

  console.log('[emu-ui] Ready, bridge=' + BRIDGE);
  // Tell bun the WebView is ready to receive executeJavascript packets.
  // Without this, display-update polls fire before window.handlePacket is
  // defined and crash the WKWebView process (EXC_BREAKPOINT in WebKit).
  postBridge('/_emu/ready', { loadId: '${loadId}' });
})();
</script>
</body>
</html>
`
}
