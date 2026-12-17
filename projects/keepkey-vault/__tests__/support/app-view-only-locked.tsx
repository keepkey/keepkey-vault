import assert from 'node:assert/strict'
/** The actual App with a locked KeepKey: auto PIN prompt, Cancel, "Open view-only".
 *  Synthetic RPC replies and device-state pushes only; no device, network or user data. */
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'localStorage', 'sessionStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
globalThis.fetch = (() => { throw new Error('Network forbidden in App fixture') }) as typeof fetch
const React = await import('react')
const { act } = React
const listeners = new Map<string, Set<(value: any) => void>>()
const calls: string[] = []
const submittedLengths: number[] = []
let rejectUnlock: ((error: Error) => void) | undefined
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: (method: string, params?: { pin?: string }) => {
    calls.push(method)
    if (method === 'sendPin') submittedLengths.push(params!.pin!.length)
    // The PIN prompt stays open until the user cancels it on the pad.
    if (method === 'requestDeviceUnlock') return new Promise((_resolve, reject) => { rejectUnlock = reject })
    if (method === 'getDeviceState') return Promise.resolve(device('disconnected'))
    if (method === 'getAppSettings') return Promise.resolve({ disabledNetworks: [], passphraseIntroShown: true })
    if (method === 'checkWatchOnlyCache') return Promise.resolve({ available: true, deviceLabel: 'Fixture KeepKey', lastSynced: 1 })
    if (method === 'watchOnlySetView') return Promise.resolve({ bitcoinOnly: false })
    return Promise.resolve(null)
  },
  rpcFire: () => {},
  dispatchLocalRpcMessage: (name: string, value: any) => { for (const callback of listeners.get(name) || []) callback(value) },
  onRpcMessage: (name: string, callback: (value: any) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name)!.add(callback)
    return () => listeners.get(name)!.delete(callback)
  },
}))
mock.module('../../src/mainview/components/OobSetupWizard', () => ({ OobSetupWizard: () => <div data-setup /> }))
mock.module('../../src/mainview/components/Dashboard', () => ({ Dashboard: ({ watchOnly }: any) => <div data-dashboard={watchOnly ? 'view-only' : 'live'} /> }))
mock.module('../../src/mainview/components/DeviceGrid', () => ({ DeviceGrid: ({ onViewPortfolio, onReady }: any) => {
  React.useEffect(() => { onReady?.() }, [])
  return <button data-open-view-only onClick={() => onViewPortfolio('fixture-device', 'Fixture KeepKey')}>Open view-only</button>
} }))
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { default: App } = await import('../../src/mainview/App')
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
const push = async (name: string, value: any) => { await act(async () => { for (const callback of listeners.get(name) || []) callback(value) }); await settle() }
function device(state: string) {
  return { state, deviceId: 'fixture-device', activeTransport: 'webusb', updatePhase: 'idle', bootloaderMode: false,
    needsBootloaderUpdate: false, needsFirmwareUpdate: false, needsInit: false, initialized: true, passphraseProtection: false, isOob: false, isEmulator: false }
}
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const unlocks = () => calls.filter(c => c === 'requestDeviceUnlock').length
const view = () => container.querySelector('[data-dashboard]')?.getAttribute('data-dashboard') ?? null
const result: Record<string, unknown> = {}
const matrices = () => container.querySelectorAll('form[aria-label="Enter PIN"]').length
const key = async (target: Element, key: string) => {
  await act(async () => { target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
}
try {
  await act(async () => root.render(<ChakraProvider value={defaultSystem}><App /></ChakraProvider>))
  await settle()
  await push('device-state', device('needs_pin'))
  result.pluggedInLocked = { unlockRequests: unlocks(), view: view() }
  // The first wait belongs on the startup screen, with no keypad or input listener.
  const locked = device('needs_pin')
  await push('device-state', { ...locked, pinUnlockWaiting: true, pinPromptOpen: false, unlockRequestedAt: Date.now() })
  await key(document.body, '9'); await key(document.body, 'Enter')
  result.waiting = { matrices: matrices(), positions: container.querySelectorAll('button[aria-label^="Keypad position"]').length,
    overlays: container.querySelectorAll('[role="dialog"][aria-modal="true"]').length, submissions: [...submittedLengths] }

  await push('device-state', { ...locked, pinUnlockWaiting: true, pinPromptOpen: true })
  await push('pin-request', { type: 'current' })
  const matrix = container.querySelector('form[aria-label="Enter PIN"]')!
  const inlineMatrices = matrices()
  const inlineCards = container.querySelectorAll('section[data-device-view]').length
  // Input outside the form must not be captured even while the inline card is visible.
  await key(document.body, '7')
  await key(matrix, '2')
  await push('pair-request', { name: 'Fixture offline client', url: 'http://localhost', origin: '', imageUrl: '', requestId: 'fixture-pair' })
  result.pairingDuringEntry = { sameForm: container.querySelector('form[aria-label="Enter PIN"]') === matrix,
    clientVisible: document.body.textContent?.includes('Fixture offline client') }
  await key(matrix, 'Enter')
  result.coldMatrix = { matrices: inlineMatrices, cards: inlineCards, submissions: [...submittedLengths], unlockRequests: unlocks() }

  // A previous request's type must not open the grid after pausing a retry.
  await push('pin-request', { type: 'current' })
  await push('device-state', { ...locked, pinUnlockWaiting: false, pinUnlockPaused: true, pinPromptOpen: false })
  result.pausedRetry = { matrices: matrices(), unlockRequests: unlocks() }
  // Once the owner pauses this unlock, the pending pairing review can be shown.
  result.pairingAfterPause = document.body.textContent?.includes('Fixture offline client')
  await push('pair-dismissed', {})
  // Cancel the pending unlock before entering the cached wallet.
  await act(async () => { rejectUnlock?.(new Error('PIN cancelled')) }); await settle()
  const chooseWallet = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Continue view-only')
  assert.ok(chooseWallet, 'the paused lock still offers view-only access')
  await act(async () => { chooseWallet.click() })
  assert.ok(container.querySelector('[data-connect-dock="locked"]'))
  await act(async () => { container.querySelector('[data-open-view-only]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await settle(); await settle()
  result.viewOnlyAfterCancel = { unlockRequests: unlocks(), view: view() }
  // A state re-push for the same locked device keeps view-only and asks for nothing.
  await push('device-state', device('needs_pin'))
  result.stillLocked = { unlockRequests: unlocks(), view: view() }
  // Replugged, still locked: no PIN prompt opens over the cached wallet.
  await push('device-state', { ...device('disconnected'), deviceId: undefined, activeTransport: null })
  await push('device-state', device('needs_pin'))
  result.replugLocked = { unlockRequests: unlocks(), view: view() }
  await push('device-state', device('ready'))
  result.unlockedOnDevice = { view: view() }
  // A setup matrix belongs to its open wizard even though there is no pre-ready lock.
  await push('device-state', { ...device('needs_init'), initialized: false, pinPromptOpen: true })
  await push('pin-request', { type: 'new-first' })
  const setupForm = document.querySelector('form[aria-label="Create a NEW PIN"]')
  result.setupMatrix = { wizardMounted: !!container.querySelector('[data-setup]'), dialogContainsMatrix: !!setupForm?.closest('[role="dialog"]') }
} finally { await act(async () => root.unmount()); container.remove(); dom.window.close() }
console.log(JSON.stringify(result))
