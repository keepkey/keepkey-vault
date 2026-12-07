// Setup tip "App connections are off" (owner 12-07): it shows the real Settings screenshot and lets the
// user turn the API Bridge on right there, for the browser extension and other apps.
import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const element = (tag: string) => ({ children, as: _as, ...props }: any) => React.createElement(tag,
  Object.fromEntries(Object.entries(props).filter(([, v]) => typeof v === 'string').map(([k, v]) => [/^(aria-|role|title|alt)/.test(k) ? k : `data-${k.toLowerCase()}`, v])), children)
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), Text: element('span'), Spinner: element('i') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
mock.module('../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (text: string) => text }))
mock.module('../src/mainview/components/v3', () => ({ OledCipher: () => null, OledPin: () => null, OledText: () => null, SpinningDevice: () => React.createElement('div', { 'data-device': '1' }) }))
mock.module('../src/mainview/components/preflight/PreflightConsole', () => ({ PreflightList: () => null, PreflightStyles: () => null }))
mock.module('../src/mainview/components/DocsLink', () => ({ DocsLink: () => null }))
mock.module('../src/mainview/lib/rpc', () => ({ rpcRequest: () => new Promise(() => {}) }))

const render = async (cardIndex: number) => {
  const { TutorialPage } = await import('../src/mainview/components/TutorialCards')
  return renderToStaticMarkup(<TutorialPage type="post" cardIndex={cardIndex} onNext={() => {}} onSkip={() => {}} />)
}

describe('setup tip: app connections', () => {
  test('shows the Settings screenshot instead of the device, and a switch to turn it on here', async () => {
    const html = await render(1)
    expect(html).toContain('tutorial.cards.appConnections.title')
    expect(html).toContain('settings-app-connections')
    expect(html).toContain('alt="Settings, App connections: the API Bridge switch turned on"')
    expect(html).not.toContain('data-device')
    expect(html).toContain('role="switch"')
    expect(html).toContain('tutorial.cards.appConnections.toggleLabel')
  })

  test('the switch flips the same setting as Settings (setRestApiEnabled)', async () => {
    const source = await Bun.file(new URL('../src/mainview/components/TutorialCards.tsx', import.meta.url)).text()
    expect(source).toContain("rpcRequest<AppSettings>('setRestApiEnabled', { enabled: next }, 10000)")
  })

  test('the other tips keep the device', async () => {
    const html = await render(0)
    expect(html).toContain('data-device')
    expect(html).not.toContain('settings-app-connections')
  })
})
