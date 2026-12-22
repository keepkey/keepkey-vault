// Real lock card and matrix. Chakra is replaced by native elements to exercise the handlers.
import { JSDOM } from 'jsdom'
import { afterEach, expect, mock, test } from 'bun:test'
import * as React from 'react'
import type { DeviceLockCardProps } from '../src/mainview/components/device/DeviceLockCard'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) (globalThis as any)[key] = (dom.window as any)[key]
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const KEEP = new Set(['onClick', 'onChange', 'checked', 'disabled', 'type', 'children', 'role', 'open', 'aria-label', 'data-device-view'])
const element = (tag: string) => ({ as, ...props }: any) =>
  React.createElement(typeof as === 'string' ? as : tag, Object.fromEntries(Object.entries(props).filter(([key]) => KEEP.has(key))))
mock.module('../src/mainview/components/AssetIcon', () => ({ AssetIcon: () => null }))
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), VStack: element('div'), Text: element('span'), Button: element('button') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o: any = {}) =>
  o.error ? `${key}: ${o.error}` : o.seconds !== undefined ? `${key} ${o.seconds}` : o.position ? `Position ${o.position}` : key }) }))
mock.module('../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (text: string, vars?: { count: number }) =>
  vars ? text.replace('{{count}}', String(vars.count)) : text }))
mock.module('../src/mainview/components/DocsLink', () => ({ DocsLink: () => null }))

const helpRequests: any[] = []
mock.module('../src/mainview/lib/rpc', () => ({ rpcFire: () => {}, rpcRequest: async (_method: string, params: any) => {
  helpRequests.push(params)
  return { json: { state: 'needs_pin' }, text: 'synthetic report' }
} }))
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }

const { act } = React
const { createRoot } = await import('react-dom/client')
const { DeviceLockCard } = await import('../src/mainview/components/device/DeviceLockCard')
const { SUPPORT_DIALOG_EVENT } = await import('../src/mainview/lib/support-dialog')
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })
async function mount(props: Partial<DeviceLockCardProps> = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  let current: DeviceLockCardProps = { device: { state: 'needs_pin', updatePhase: 'idle', activeTransport: 'hid', deviceId: 'test',
    firmwareVersion: '7.14.2', pinUnlockWaiting: true, unlockRequestedAt: Date.now() - 8_000 },
    view: 'pin-wait', pinType: null, requestSeq: 0, failed: false, errorDetail: null, unlockError: null, showUnlockButton: true,
    onUnlock() {}, onSubmit() {}, onCancel() {}, onWipe: async () => {}, onCancelDeferredWipe: async () => {}, ...props }
  const render = async (update: Partial<DeviceLockCardProps> = {}) => {
    current = { ...current, ...update }
    await act(async () => root.render(<DeviceLockCard {...current} />))
  }
  const button = (text: string) => [...container.querySelectorAll('button')].find(node => node.textContent === text)!
  const click = async (target: string | HTMLElement) => { await act(async () => { (typeof target === 'string' ? button(target) : target).click() }) }
  const key = async (value: string) => { await act(async () => { document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: value })) }) }
  cleanups.push(async () => { await act(async () => root.unmount()); container.remove() })
  await render()
  return { container, device: current.device, text: () => container.textContent ?? '', render, button, click, key }
}

test('waiting shows elapsed time, observed failures, requester and help; Stop requires a second click and Unlock resumes', async () => {
  let stops = 0, resumes = 0, helps = 0
  const v = await mount({ onCancel() { stops++ }, onUnlock() { resumes++ } })
  expect(v.text()).toContain('status.waitForPin')
  expect(v.text()).toContain('pin.waitingForDevice')
  expect(v.text()).toMatch(/status.elapsed [89]/)
  expect(v.text()).not.toContain('pin.waitKnownFailures')
  expect(v.container.querySelector('input[type=number], form')).toBeNull()
  const onHelp = () => { helps++ }
  window.addEventListener(SUPPORT_DIALOG_EVENT, onHelp, { once: true })
  await v.click('status.help')
  expect(helps).toBe(1)
  await v.render({ device: { ...v.device, desktopPinFailures: 4, retryAfterWrongPin: true, unlockRequester: 'paired-app' }, failed: true, errorDetail: { code: 7 } })
  expect(v.text()).toContain('pin.incorrectPin')
  expect(v.text()).toContain('pin.waitKnownFailures')
  expect(v.text()).toContain('pin.waitDoubled')
  expect(v.text()).toContain('pin.waitRequester')
  await v.click('cancel')
  expect(stops).toBe(0)
  await v.click('pin.keepWaiting')
  expect(v.text()).not.toContain('pin.stopAnyway')
  await v.click('cancel')
  await v.click('pin.stopAnyway')
  expect(stops).toBe(1)
  await v.render({ view: 'locked', device: { ...v.device, pinUnlockWaiting: false, pinUnlockPaused: true, desktopPinFailures: 4 } })
  expect(v.text()).toContain('pin.stopWhileWaiting')
  expect(v.text()).toContain('pin.waitKnownFailures')
  await v.click('pin.unlock')
  expect(resumes).toBe(1)
})

test('only a real matrix accepts positions; another matrix discards partial input, and each submits once', async () => {
  const sent: string[] = []
  const v = await mount({ onSubmit(pin) { sent.push(pin) } })
  await v.key('1'); await v.key('Enter')
  expect(sent).toEqual([])
  await v.render({ view: 'locked', pinType: 'current', requestSeq: 1 })
  expect(document.activeElement?.tagName).toBe('FORM')
  expect(v.container.querySelectorAll('button[aria-label^="Position "]')).toHaveLength(9)
  await v.key('9')
  await v.render({ requestSeq: 2 })
  expect(v.button('pin.unlock').disabled).toBe(true)
  await v.click(v.container.querySelector<HTMLButtonElement>('[aria-label="Position 7"]')!)
  await v.key('2'); await v.key('Backspace'); await v.key('1'); await v.key('Enter')
  await v.key('3'); await v.key('Enter')
  expect(sent).toEqual(['71'])
  const other = document.createElement('input')
  document.body.appendChild(other); other.focus()
  try {
    await v.render({ view: 'not-set-up', device: { ...v.device, state: 'needs_init' }, pinType: 'new-first', requestSeq: 3 })
    expect(document.activeElement).toBe(other)
    expect(v.container.querySelector('[data-device-view="not-set-up"]')).toBeTruthy()
    expect(v.text()).toContain('pin.createDescription')
    expect(v.text()).not.toContain('pin.forgotPinWipe')
    await v.key('1'); await v.key('Enter')
    expect(sent).toEqual(['71'])
  } finally { other.remove() }
  await v.render({ pinType: 'new-second', requestSeq: 4 })
  expect(v.text()).toContain('pin.confirmDescription')
  expect(v.button('confirm').disabled).toBe(true)
})

test('wipe requires acknowledgement, takes precedence over the pad, and a deferred wipe can be cancelled before or after the snapshot', async () => {
  let wipes = 0, cancellations = 0
  const v = await mount({ pinType: 'current', view: 'locked', onWipe: async () => { wipes++; return { deferred: true } },
    onCancelDeferredWipe: async () => { cancellations++ } })
  await v.click('pin.forgotPinWipe')
  expect(v.container.querySelector('form')).toBeNull()
  expect(v.button('pin.wipeDevice').disabled).toBe(true)
  await v.click(v.container.querySelector('input')!)
  await v.render({ requestSeq: 1 })
  expect(v.text()).not.toContain('pin.wipeAcknowledge')
  expect(wipes).toBe(0)
  await v.click('pin.forgotPinWipe')
  await v.click(v.container.querySelector('input')!)
  await v.click('pin.wipeDevice')
  expect(wipes).toBe(1)
  expect(v.text()).toContain('replugToWipe')
  expect(v.text()).not.toContain('pin.wipeFailed')
  expect(v.container.querySelector('form')).toBeNull()
  await v.click('cancel')
  expect(cancellations).toBe(1)
  await v.render({ device: { ...v.device, wipePending: 'replug' } })
  await v.click('cancel')
  expect(cancellations).toBe(2)
  await v.render({ device: { ...v.device, wipePending: 'confirm' } })
  expect(v.text()).toContain('confirmWipeOnDevice')
  expect(v.button('cancel')).toBeUndefined()
})

test('a failed wipe retains the warning and presents the actual reason', async () => {
  const v = await mount({ onWipe: async () => { throw new Error('Action cancelled by user') } })
  await v.click('pin.forgotPinWipe')
  await v.click(v.container.querySelector('input')!)
  await v.click('pin.wipeDevice')
  expect(v.text()).toContain('pin.wipeFailed: Action cancelled by user')
  expect(v.text()).not.toContain('replugToWipe')
})

test('Help from the active lock card opens its own headline and context above an earlier card', async () => {
  const { SupportDialogHost } = await import('../src/mainview/components/SupportDialog')
  const background = document.createElement('div')
  background.dataset.appPhase = 'setup'
  background.innerHTML = '<section data-device-view="not-set-up" aria-label="Setup"></section>'
  document.body.appendChild(background)
  const hostRoot = createRoot(background.appendChild(document.createElement('div')))
  cleanups.push(async () => { await act(async () => hostRoot.unmount()); background.remove() })
  await act(async () => hostRoot.render(<SupportDialogHost />))
  const v = await mount({ view: 'locked', pinType: 'current' })
  v.container.dataset.appPhase = 'main'
  await v.click('status.help')
  expect(document.querySelector('dialog[open]')).toBeTruthy()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)) })
  expect(helpRequests.at(-1)).toMatchObject({ deviceView: 'locked', appPhase: 'main' })
  expect(document.querySelector('dialog')?.textContent).toContain('pin.enterPin')
})

test('PIN review keeps the device, entry and pinned controls in one preflight panel', async () => {
  const values: string[] = []
  const v = await mount({ view: 'locked', pinType: 'current', onSubmit: value => values.push(value) })
  const frame = v.container.querySelector('[data-flow="pin"]')!
  const pad = frame.querySelector<HTMLFormElement>('[data-pin-pad]')!
  const cells = frame.querySelectorAll('.kk-flow-device [role="img"] .kk-sd-stage span')
  expect([...cells].map(cell => cell.textContent)).toEqual(Array(9).fill('?'))
  expect(frame.querySelector('.kk-flow-steps [aria-current="step"]')?.textContent).toContain('Unlock')
  expect(pad.querySelectorAll('.kk-pin-grid button')).toHaveLength(9)
  const count = pad.querySelector('.kk-pin-side [role="status"]')!
  expect(count.textContent).toBe('0 digits entered')
  const submit = frame.querySelector<HTMLButtonElement>('.kk-pf-foot button[type="submit"]')!
  expect(submit.form).toBe(pad)
  expect(submit.disabled).toBe(true)
  await v.key('8')
  await v.key('2')
  expect(count.textContent).toBe('2 digits entered')
  expect(pad.querySelector('.kk-pin-dots')?.textContent).toBe('')
  await v.click(pad.querySelector<HTMLButtonElement>('.kk-pin-back')!)
  expect(count.textContent).toBe('1 digits entered')
  await v.click(submit)
  expect(values).toEqual(['8'])
  expect(submit.disabled).toBe(true)
  expect(count.textContent).toBe('0 digits entered')
})

test('setup keeps the matrix and its own step without offering unlock or wipe controls', async () => {
  const v = await mount({ view: 'not-set-up', pinType: 'new-first' })
  expect(v.container.querySelector('.kk-pf-kicker')?.textContent).toBe('pin.setupStep')
  expect(v.container.querySelectorAll('.kk-pin-key')).toHaveLength(9)
  expect(v.container.querySelector('.kk-flow-steps, .kk-pin-forgot, .kk-pf-cancel')).toBeNull()
  await v.key('2')
  await v.render({ requestSeq: 2, pinType: 'new-second' })
  expect(v.text()).toContain('pin.confirmDescription')
  expect(v.button('confirm').disabled).toBe(true)
  expect(v.container.querySelector('.kk-pin-count')?.textContent).toBe('0 digits entered')
})

test('passphrase uses the same preflight panel and cannot be dismissed during device confirmation', async () => {
  const { PassphraseEntry } = await import('../src/mainview/components/device/PassphraseEntry')
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  cleanups.push(async () => { await act(async () => root.unmount()); container.remove() })
  let submissions = 0, cancellations = 0
  const device = { state: 'needs_passphrase', deviceId: 'test' } as DeviceLockCardProps['device']
  await act(async () => root.render(<PassphraseEntry device={device}
    onSubmit={async () => { submissions++ }} onCancel={() => { cancellations++ }} />))
  const panel = container.querySelector('[data-flow="passphrase"]')!
  expect(panel.querySelector('input[type="password"]')).toBeTruthy()
  expect(panel.querySelector('.kk-flow-device [role="img"]')).toBeTruthy()
  await act(async () => panel.querySelector<HTMLButtonElement>('.kk-pf-go')!.click())
  expect(submissions).toBe(1)
  expect(panel.textContent).toContain('passphrase.confirmOnDevice')
  expect(panel.querySelector('input, .kk-pf-cancel, .kk-pf-go, .kk-flow-close')).toBeNull()
  await act(async () => { panel.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(cancellations).toBe(0)
})
