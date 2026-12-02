// "Forgot your PIN? Wipe" on a KeepKey counting down after wrong PINs: the wipe
// is scheduled for the replug. The PIN window said "Wipe failed: …" and hid the
// replug step (design 12-02, slice 1; device-wipe.ts deferral). Real component,
// Chakra replaced by plain elements that keep the handlers.
import { JSDOM } from 'jsdom'
import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node']) (globalThis as any)[key] = (dom.window as any)[key]
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const KEEP = new Set(['onClick', 'onChange', 'checked', 'disabled', 'type', 'children'])
const element = (tag: string) => ({ as, ...props }: any) =>
  React.createElement(typeof as === 'string' ? as : tag, Object.fromEntries(Object.entries(props).filter(([k]) => KEEP.has(k))))
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), VStack: element('div'), Text: element('span'), Button: element('button') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: any) => o?.error ? `${key}: ${o.error}` : key }) }))
mock.module('../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (text: string) => text }))
mock.module('../src/mainview/lib/rpc', () => ({ rpcRequest: async () => ({}), onRpcMessage: () => () => {} }))
mock.module('../src/mainview/components/DocsLink', () => ({ DocsLink: () => null }))
mock.module('../src/mainview/components/logo/keepkey-ui', () => ({ KeepKeyUILogo: () => null }))

const { act } = React
const { createRoot } = await import('react-dom/client')
const { PinEntry } = await import('../src/mainview/components/device/PinEntry')

async function mount(onWipe: () => Promise<{ deferred?: boolean } | void>) {
  const container = document.createElement('div'); document.body.appendChild(container)
  const root = createRoot(container)
  const render = (wipeDeferred: boolean) => act(async () => root.render(
    <PinEntry type="current" deviceAsking={false} onSubmit={() => {}} onCancel={() => {}} onWipe={onWipe} wipeDeferred={wipeDeferred} />))
  await render(false)
  const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }) }
  const byText = (text: string) => [...container.querySelectorAll('span,button')].find(e => e.textContent === text)
  await click(byText('pin.forgotPinWipe'))
  await click(container.querySelector('input[type="checkbox"]'))
  await click(byText('pin.wipeDevice'))
  return { text: () => container.textContent ?? '', render, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

describe('PIN window: a wipe scheduled for the replug', () => {
  test('shows the replug step, never "Wipe failed", before the wipePending push arrives', async () => {
    const view = await mount(async () => ({ deferred: true }))
    expect(view.text()).toContain('replugToWipe')
    expect(view.text()).not.toContain('pin.wipeFailed')
    await view.render(true) // the engine's wipePending: 'replug' push
    expect(view.text()).toContain('replugToWipe')
    expect(view.text()).not.toContain('pin.wipeFailed')
    await view.unmount()
  })

  test('control: a real failure still says the wipe failed', async () => {
    const view = await mount(async () => { throw new Error('Action cancelled by user') })
    expect(view.text()).toContain('pin.wipeFailed: Action cancelled by user')
    expect(view.text()).not.toContain('replugToWipe')
    await view.unmount()
  })
})
