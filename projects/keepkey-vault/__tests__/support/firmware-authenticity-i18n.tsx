// Audit v9 V9-13: the firmware check screen showed English headlines and rows in
// every language. Renders the real screen for each verdict with a uiText that
// marks what it translated, and prints any visible text it did not.
import { mock } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const fill = (text: string, values: Record<string, unknown> = {}) => text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(values[k]))
mock.module('../../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (text: string, values?: Record<string, unknown>) => `⟦${fill(text, values)}⟧` }))
const element = (tag: string) => (props: any) => React.createElement(tag, Object.fromEntries(Object.entries(props).filter(([k]) => /^aria-/.test(k))), props.children)
mock.module('@chakra-ui/react', () => ({ Box: element('div'), Flex: element('div'), Text: element('span'), Image: element('img') }))
// The device mock-up draws the device's own (English) screen; not app copy.
mock.module('../../src/mainview/components/v3', () => ({ SpinningDevice: () => null, OledText: () => null }))
mock.module('../../src/mainview/lib/rpc', () => ({ rpcRequest: async () => ({}) }))

const { FirmwareAuthenticity } = await import('../../src/mainview/components/FirmwareAuthenticity')
const FW = 'a'.repeat(64), BL = 'b'.repeat(64)
const cases: Record<string, any> = {
  verifiedSigned: { firmwareHash: FW, firmwareVerified: true, firmwareRelease: 'v7.14.2', firmwareSignaturesVerified: true, bootloaderHash: BL, bootloaderVerified: true, bootloaderRelease: 'v2.1.4' },
  verifiedNoRelease: { firmwareHash: FW, firmwareVerified: true },
  genuineInstalls: { bootloaderHash: BL, bootloaderVerified: true, bootloaderRelease: 'v2.1.4', installFirmware: { version: '7.14.2', signed: true }, installBootloader: { version: '2.1.5', signed: true } },
  genuineFirmwareOnly: { bootloaderHash: BL, bootloaderVerified: true, installFirmware: { version: '7.14.2', signed: true } },
  genuineFactory: { bootloaderHash: BL, bootloaderVerified: true },
  unrecognized: { firmwareHash: FW, firmwareVerified: false, bootloaderHash: BL, bootloaderVerified: false, onInstallOfficialFirmware: () => {} },
  unreported: {},
}
const untranslated: Record<string, string[]> = {}
for (const [name, props] of Object.entries(cases)) {
  const html = renderToStaticMarkup(<FirmwareAuthenticity onContinue={() => {}} {...props} />)
  const visible = html.replace(/<style>[\s\S]*?<\/style>/g, ' ')
    .replace(/aria-label="([^"]*)"/g, ' $1 ').replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/⟦[^⟧]*⟧/g, ' ')
    .replace(/[0-9a-f]{8,}(…[0-9a-f]+)?/g, ' ').replace(/v?\d+\.\d+\.\d+/g, ' ')
  const words = visible.split(/\s{2,}/).map(s => s.trim()).filter(s => /[A-Za-z]{2}/.test(s))
  if (words.length) untranslated[name] = words
}
console.log(JSON.stringify(untranslated))
