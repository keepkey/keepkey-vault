// Real signing components with layout-only mocks; no device, wallet or network.
import { JSDOM } from 'jsdom'
import { expect, mock } from 'bun:test'
import * as React from 'react'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const translate = (key: string, fallback?: unknown) => typeof fallback === 'string' ? fallback : key
const element = (tag: string) => React.forwardRef<any, any>((props, ref) => {
  const attrs = Object.fromEntries(Object.entries(props).filter(([key]) => /^(on[A-Z]|aria-|data-)/.test(key)
    || ['value', 'disabled', 'checked', 'title', 'role', 'type', 'tabIndex'].includes(key)))
  return React.createElement(typeof props.as === 'string' ? props.as : tag, { ...attrs, ref }, props.children)
})
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), Text: element('span'), VStack: element('div'),
  HStack: element('div'), Button: element('button'), Badge: element('span'), Link: element('a'), Image: element('img') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }))
mock.module('../../src/mainview/i18n/ui', () => ({ useUiTranslation: () => translate }))
const calls: Array<{ method: string; params: any }> = []
mock.module('../../src/mainview/lib/rpc', () => ({ rpcRequest: async (method: string, params: any) => {
  calls.push({ method, params }); if (method === 'signingReviewFrame') return null
  throw new Error(`Unexpected RPC: ${method}`)
} }))
globalThis.fetch = (() => { throw new Error('Network forbidden in signing review fixture') }) as typeof fetch
const { createRoot } = await import('react-dom/client')
const { SigningApproval } = await import('../../src/mainview/components/device/SigningApproval')
const { SigningReviewOverview } = await import('../../src/mainview/components/device/SigningReviewOverview')
const { SIGNING_REVIEW_EXAMPLES } = await import('../../src/shared/signing-review-examples')
const base = SIGNING_REVIEW_EXAMPLES[0].request
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const settle = async (ms = 0) => { await React.act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
const render = async (node: React.ReactNode) => { await React.act(async () => root.render(node)); await settle() }
const button = (label: string) => [...container.querySelectorAll('button')].find(node => node.textContent === label)!
const click = async (label: string) => {
  expect(button(label)).toBeDefined(); expect(button(label).disabled).toBe(false)
  await React.act(async () => button(label).click()); await settle()
}
// The decision row stays outside the scrolling column, so a long request never hides it.
const pinned = (label: string) => {
  expect(button(label)).toBeDefined()
  expect(button(label).closest('.kk-pf-scroll')).toBeNull()
  expect(button(label).closest('.kk-pf-split > .kk-pf-foot')).not.toBeNull()
}
let approved = 0, rejected = 0, cancelled = 0
const callbacks = { onApprove: () => { approved++ }, onReject: () => { rejected++ }, onCancel: () => { cancelled++ } }
// Simplifying explanations cannot grant consent or dismiss a device warning.
await render(<SigningApproval startExpanded key="consent" request={{ ...base, requiresBlindSigningConsent: true }} phase="approve" {...callbacks} />)
await click('Simple'); await click('Larger text')
const row = container.querySelector('.kk-pf-actions')!
for (const node of row.querySelectorAll('button')) pinned(node.textContent!)
expect(row.querySelectorAll('button')).toHaveLength(2)
// Without a clamped row the columns grow past the dialog and are cut, not scrolled.
expect([...container.querySelectorAll('style')].map(s => s.textContent).join('\n')).toContain('.kk-pf.kk-pf-fit { grid-template-rows: minmax(0, 1fr); }')
expect(container.querySelector('[data-review-warning]')).not.toBeNull()
expect(container.querySelector('[data-screen-guide]')).toBeNull()
expect(approved).toBe(0)
const approvalButtons = [...container.querySelectorAll('button')].filter(node => /approve|continue|understand/i.test(node.textContent || ''))
expect(approvalButtons.some(node => node.disabled)).toBe(true)
expect(JSON.parse(window.localStorage.getItem('keepkey.signing-review.v1')!)).toEqual({ depth: 'essentials', largeText: true })
await click('Audit'); expect(approved).toBe(0)
// A firmware refusal remains a refusal in all display modes.
await render(<SigningApproval startExpanded key="refusal" request={{ ...base, firmwareCannotSign: true }} phase="approve" {...callbacks} />)
await click('Simple')
expect(container.textContent).toContain('cannot sign this request')
expect([...container.querySelectorAll('button')].some(node => /Update firmware|Cannot sign|Firmware update/i.test(node.textContent || '') && node.disabled)).toBe(true)
expect(approved).toBe(0)
// The swap handler builds its own request. Do not inherit a decoded sign-in message.
const swapRequest = {
  id: 'swap-review', appName: 'Example app', method: '/api/v2/swap/execute',
  value: '1 (example-input)', to: 'router-address',
  swapOutput: { expectedOutput: '2.750001', asset: 'example-asset', network: 'Example network', recipient: 'complete-payout-address' },
}
await render(<SigningApproval key="swap" request={swapRequest} phase="approve" {...callbacks} />)
const stake = container.querySelector('[data-approval-row="stake"]')
expect(stake?.textContent).toContain('Expected receive')
expect(stake?.textContent).toContain('2.750001 example-asset')
expect(stake?.textContent).toContain('Example network')
const destinations = container.querySelectorAll('[data-approval-destination]')
expect(destinations).toHaveLength(2)
expect(destinations[0].textContent).toContain('Recipient')
expect(destinations[0].querySelector('[data-approval-address]')?.textContent).toBe('complete-payout-address')
expect(destinations[1].textContent).toContain('Router')
expect(destinations[1].querySelector('[data-approval-address]')?.textContent).toBe('router-address')
expect(approved).toBe(0)
await render(<SigningApproval startExpanded key="swap-full" request={swapRequest} phase="approve" {...callbacks} />)
const payout = container.querySelector('section[aria-label="You receive"]')
expect(payout?.textContent).toContain('Expected receive')
expect(payout?.textContent).toContain('2.750001 example-asset')
expect(payout?.textContent).toContain('Example network')
expect(payout?.textContent).toContain('complete-payout-address')
expect(approved).toBe(0)
// The Simple review must show each address and its amount without opening raw details.
await render(<SigningApproval key="utxo" request={{ id: 'utxo-review', appName: 'Example app',
  method: '/utxo/sign-transaction', firmwareVersion: '7.14.2', rawRequestBody: {
    coin: 'Bitcoin', inputs: [{ amount: '5000' }], outputs: [
      { address: 'first-payment-address', amount: '1000', opReturnData: null },
      { amount: '0', opReturnData: btoa('invoice 42') },
      { address: 'second-payment-address', amount: '2000' },
    ],
  } }} phase="approve" {...callbacks} />)
const utxoFacts = Array.from(container.querySelectorAll('[data-approval-destination]'), output => [
  output.querySelector('[data-approval-address]')?.textContent,
  output.querySelector('[data-approval-amount]')?.textContent,
])
expect(utxoFacts).toEqual([
  ['first-payment-address', '0.00001000 BTC'],
  ['second-payment-address', '0.00002000 BTC'],
])
expect(container.querySelector('[data-approval-memo] bdi')?.textContent).toBe('invoice 42')
expect(approved).toBe(0)
// Memo numbers count all outputs. A readable memo cannot hide earlier bytes.
for (const expanded of [false, true]) for (const binary of [false, true]) {
  await render(<SigningApproval key={'multi-' + expanded + binary} startExpanded={expanded} request={{
    id: 'review-many', appName: 'Example app', method: '/utxo/sign-transaction', firmwareVersion: '7.14.2',
    rawRequestBody: { coin: 'Bitcoin', inputs: [{ amount: '5000' }], outputs: [
      { address: 'same-recipient', amount: '1000' },
      { amount: '0', opReturnData: btoa(binary ? '\x00\xff' : 'invoice A') },
      { address: 'same-recipient', amount: '1000' },
      { amount: '0', opReturnData: btoa('invoice B') },
    ] },
  }} phase="approve" {...callbacks} />)
  const memos = Array.from(container.querySelectorAll('[data-approval-memo]'))
  expect(memos.map(m => m.getAttribute('data-approval-memo'))).toEqual(['2', '4'])
  expect(memos[0].textContent).toContain(binary ? 'cannot be shown as readable text' : 'invoice A')
  expect(memos[1].textContent).toContain('invoice B')
  if (binary) await React.act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' })) })
  expect(approved).toBe(0)
}
// Physical signing never polls a display RPC; Cancel still reaches the owner.
calls.length = 0
await render(<SigningApproval startExpanded key="physical" request={{ ...base, deviceReview: { emulator: false, deviceId: 'physical' } }} phase="device-confirm" {...callbacks} />)
// Owner rule: an address is never shortened while the user compares with the device.
expect(container.textContent).not.toMatch(/[0-9A-Za-z]{4,}…[0-9A-Za-z]{4,}/)
await settle(220); expect(calls).toHaveLength(0)
expect(container.textContent).toContain('Compare with your KeepKey')
pinned('Cancel'); await click('Cancel'); expect(cancelled).toBe(1)
// The active emulator asks for exactly its request/device, then stops on unmount.
await render(<SigningApproval startExpanded key="emulator" request={{ ...base, id: 'signing-1', deviceReview: { emulator: true, deviceId: 'emulator-1' } }} phase="device-confirm" {...callbacks} />)
expect(calls.length).toBeGreaterThan(0)
expect(calls.every(call => call.method === 'signingReviewFrame' && call.params.signingId === 'signing-1' && call.params.deviceId === 'emulator-1')).toBe(true)
await render(<div />); const after = calls.length; await settle(250); expect(calls).toHaveLength(after)
// Default: the three rows only. Enter never approves a dangerous request;
// Expand opens the full review.
const danger = { id: 'd1', method: '/eth/sign-transaction', appName: 'dapp', chainId: 1, firmwareVersion: '7.17.0', deviceClearSigns: true,
  from: '0x' + '11'.repeat(20), to: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', value: '0x0',
  data: '0x095ea7b3' + '0'.repeat(24) + '22'.repeat(20) + 'f'.repeat(64) }
const enter = async () => { await React.act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' })) }); await settle() }
// An app cannot approve the loss of posting access. Both layouts identify every removal.
const posting = { id: 'hive-posting', method: '/hive/posting-authority', appName: 'Example', firmwareVersion: '7.17.0',
  hivePostingReview: { account: 'fixtureuser', previousThreshold: 2, droppedApps: ['fixtureapp', 'anotherapp'],
    droppedKeys: ['STMremovedkey'], postingKey: 'STMremainingkey' } }
for (const expanded of [false, true]) {
  await render(<SigningApproval key={'hive' + expanded} request={posting} phase="approve" startExpanded={expanded} {...callbacks} />)
  const card = container.querySelector('[data-approval-card]')!
  for (const text of ['@fixtureuser', '@fixtureapp', '@anotherapp', 'STMremovedkey', 'STMremainingkey', '2 → 1']) {
    expect(card.textContent).toContain(text)
  }
  expect(container.textContent).toContain('signing.methodHivePosting')
  await enter()
  expect(approved).toBe(0)
}

await render(<SigningApproval key="short" request={danger} phase="approve" {...callbacks} />)
expect(container.querySelectorAll('[data-approval-row]')).toHaveLength(3)
expect(container.querySelector('[data-approval-danger]')).not.toBeNull()
expect(container.textContent).toContain('0x' + '22'.repeat(20))
expect(container.querySelector('[data-signing-review-depth]')).toBeNull()
pinned('Continue on KeepKey')
await enter(); expect(approved).toBe(0)
await click('Expand'); expect(container.querySelector('[data-signing-review-depth]')).not.toBeNull()
await click('Collapse'); expect(container.querySelector('[data-signing-review-depth]')).toBeNull()
await render(<SigningApproval key="plain" request={{ ...danger, to: '0x' + '22'.repeat(20), data: '0x', value: '0x1' }} phase="approve" {...callbacks} />)
await enter(); expect(approved).toBe(1)
approved = 0
// Native button activation follows an uncancelled keydown in the WebView. JSDOM
// dispatches the event but does not synthesize that click, so model it here.
const keydown = async (target: HTMLElement, init: KeyboardEventInit = {}, handled = false) => {
  const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
  if (handled) event.preventDefault()
  await React.act(async () => {
    target.focus()
    target.dispatchEvent(event)
    if (!event.defaultPrevented && target.tagName === 'BUTTON') target.click()
  })
  await settle()
  return event.defaultPrevented
}
const reject = button('signing.reject')
const rejectedBefore = rejected
await keydown(reject)
expect(approved).toBe(0)
expect(rejected).toBe(rejectedBefore + 1)
rejected = rejectedBefore
const details = container.querySelector<HTMLElement>('[data-approval-expand]')!
await keydown(details)
expect(approved).toBe(0)
expect(container.querySelector('[data-approval-collapse]')).not.toBeNull()
for (const event of [{ repeat: true }, { isComposing: true }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) {
  await keydown(document.body, event)
}
await keydown(document.body, {}, true)
const field = document.createElement('input')
document.body.append(field)
expect(await keydown(field)).toBe(false)
field.remove()
expect(approved).toBe(0)
const proceed = () => container.querySelector<HTMLButtonElement>('.kk-pf-actions button:last-child')!
expect(await keydown(proceed(), { repeat: true })).toBe(true)
expect(await keydown(proceed(), { isComposing: true })).toBe(true)
expect(approved).toBe(0)
await keydown(proceed())
expect(approved).toBe(1)
approved = 0
await render(<SigningApproval key="risky-focused" request={danger} phase="approve" {...callbacks} />)
expect(await keydown(proceed())).toBe(true)
expect(approved).toBe(0)
await keydown(document.body, { key: 'Escape', isComposing: true })
expect(rejected).toBe(rejectedBefore)
await keydown(document.body, { key: 'Escape' })
expect(rejected).toBe(rejectedBefore + 1)
rejected = rejectedBefore
// The overview has no signing callback and never requests frames or policy changes.
calls.length = 0
await render(<SigningReviewOverview open onClose={() => { rejected++ }} />)
await click('Token allowances'); await click('Simple')
expect(container.textContent).toContain('unlimited allowance')
await click('Close'); expect(rejected).toBe(1); expect(approved).toBe(0); expect(calls).toHaveLength(0)
await React.act(async () => root.unmount())
console.log(JSON.stringify({ consent: true, refused: true, cancel: true, frames: true, overview: true }))
process.exit(0)
