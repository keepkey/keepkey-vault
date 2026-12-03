import { expect, mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { SupportReport } from '../src/shared/support-report-schema'
mock.module('@chakra-ui/react', () => ({
  Button: ({ children, disabled }: any) => createElement('button', { disabled }, children),
  Flex: ({ children }: any) => createElement('div', {}, children),
  Text: ({ children }: any) => createElement('p', {}, children),
}))
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, opts: any) => opts?.defaultValue || key }),
}))
mock.module('../src/mainview/lib/rpc', () => ({
  rpcRequest: () => Promise.reject(new Error('unexpected request during render')),
}))

test('dialog defaults to name off, device tag on, sharing disabled while preview is unavailable', async () => {
  const { SupportDialog } = await import('../src/mainview/components/SupportDialog')
  const html = renderToStaticMarkup(<SupportDialog context={{ deviceView: 'pin-wait' }} close={() => {}} />)
  expect(html).toContain('aria-labelledby="support-title"')
  expect(html).toContain('type="checkbox" checked=""')
  expect(html).toContain('type="checkbox"/>')
  expect(html).toContain('disabled="">Copy report')
  expect(html).toContain('Report preview')
})

test('support receives the exact unicode report only through the URL fragment', async () => {
  const { supportUrl } = await import('../src/mainview/components/SupportDialog')
  const report = { schema: 'kk-desktop-support/1', note: '设备 🔑' } as SupportReport
  const url = new URL(supportUrl(report))
  expect(url.origin).toBe('https://support.keepkey.com')
  expect(url.search).toBe('')
  expect(url.hash).toMatch(/^#report=[\w-]+$/)
  expect(JSON.parse(Buffer.from(url.hash.slice('#report='.length), 'base64url').toString())).toEqual(report)
})
