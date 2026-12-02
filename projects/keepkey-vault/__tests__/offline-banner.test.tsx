// The offline strip says what is actually wrong: no network at all, or only the
// KeepKey server not answering (Audit v9 V9-18).
import { expect, mock, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const element = (tag: string) => ({ children }: any) => React.createElement(tag, null, children)
mock.module('@chakra-ui/react', () => ({ Flex: element('div'), Text: element('span') }))
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => `${key}${opts?.host ? `:${opts.host}` : ''}` }) }))

const render = async (props: { airplane?: boolean; unreachableServer?: string }) => {
  const { OfflineBanner } = await import('../src/mainview/components/OfflineBanner')
  return renderToStaticMarkup(<OfflineBanner {...props} />)
}

test('no network at all says no network', async () => {
  expect(await render({})).toContain('offlineBannerNoNet')
})

test('a KeepKey server that does not answer is named, not called a network outage', async () => {
  const html = await render({ unreachableServer: 'api.keepkey.info' })
  expect(html).toContain('offlineBannerServer:api.keepkey.info')
  expect(html).not.toContain('offlineBannerNoNet')
})

test('offline mode keeps its own wording', async () => {
  expect(await render({ airplane: true, unreachableServer: 'api.keepkey.info' })).toContain('offlineBannerAirplane')
})
