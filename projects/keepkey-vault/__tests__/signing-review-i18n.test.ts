// Audit v9 V9-13: the signing screen showed English to pt users. UTXO warnings
// and numbered output labels were built with the values inside the text, so no
// catalog entry could match them, and the network showed as a route id ("eth").
import { describe, expect, test } from 'bun:test'
import en from '../src/mainview/i18n/locales/en/ui.json'
import pt from '../src/mainview/i18n/locales/pt/ui.json'
import { messageKey } from '../src/shared/message-key'
import { utxoPreview, type UiMessage } from '../src/shared/utxoPreview'
import { signingReviewGuide } from '../src/shared/signing-review-guide'
import type { SigningRequestInfo } from '../src/shared/types'

const english = en as Record<string, string>
const portuguese = pt as Record<string, string>
/** What uiText shows a pt user: the catalog text with its values filled in. */
const inPortuguese = (m: UiMessage) => {
  const text = portuguese[messageKey(m.text)]
  return text === undefined ? undefined : text.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(m.values?.[name]))
}
const untranslated = (texts: string[]) => texts.filter(text => english[messageKey(text)] !== text || !portuguese[messageKey(text)])

const PATH = [0x80000054, 0x80000000, 0x80000000, 1, 0]
const swapMemo = btoa('=:ETH.ETH:0x1111111111111111111111111111111111111111:1')
const utxoBodies = [
  { coin: 'Litecoin', inputs: [{ amount: '4' }], outputs: [{ address: 'ltc1vault', amount: '1' }, { amount: '0', opReturnData: swapMemo }] },
  { coin: 'Bitcoin', inputs: [{ amount: '3' }], outputs: [{ address: 'bc1x', amount: '1' }, { amount: '0', opReturnData: btoa('\x00\x01') }] },
  { coin: 'Bitcoin', inputs: [{ amount: '3' }], outputs: [{ address: 'bc1x', addressType: 'change', amount: '1' }] },
  { coin: 'Bitcoin', inputs: [{ amount: '5' }], outputs: [{ address: 'bc1x', isChange: true, amount: '1' }, { address: 'bc1y', isChange: true, amount: '1' }, { isChange: true, addressNList: PATH, amount: '1' }] },
]
const request = (fields: Partial<SigningRequestInfo>): SigningRequestInfo => ({ id: 'r', method: '/eth/sign-transaction', appName: 'Example app', ...fields })

describe('UTXO signing warnings are translated', () => {
  test('every warning is catalog text, with its values kept apart', () => {
    const warnings = utxoBodies.flatMap(body => utxoPreview(body)!.warnings)
    expect(warnings).toHaveLength(4)
    expect(untranslated(warnings.map(w => w.text))).toEqual([])
  })
  test('pt shows the unit and the count', () => {
    const [swap] = utxoPreview(utxoBodies[0])!.warnings
    expect(inPortuguese(swap!)).toContain('LTC')
    const [many] = utxoPreview(utxoBodies[3])!.warnings
    expect(many!.values).toEqual({ n: 2 })
    expect(inPortuguese(many!)).toContain('2')
  })
})

describe('signing review guide is translated', () => {
  const requests = [
    ...utxoBodies.map(rawRequestBody => request({ method: '/utxo/sign-transaction', chain: 'utxo', rawRequestBody })),
    request({ method: '/eth/sign', chain: 'eth', ethMessageDecoded: { address: 'a', messageRaw: 'hex', messageText: 'hi‮', isUtf8Text: true } }),
    request({ chainId: 1, data: `0x095ea7b3${'0'.repeat(24)}${'ab'.repeat(20)}${'f'.repeat(64)}`, to: `0x${'cd'.repeat(20)}`, firmwareCannotSign: true, needsBlindSigning: true }),
    request({ method: '/xrp/sign-transaction', chain: 'xrp', rawRequestBody: { payment: { destinationTag: 7 } } }),
  ]
  test('titles, steps, warnings and field labels all have pt text', () => {
    const texts = requests.flatMap(r => {
      const g = signingReviewGuide(r)
      return [g.purpose, ...g.steps.flatMap(s => [s.title, s.why, s.compare]), ...g.warnings.map(w => w.text), ...g.fields.map(f => f.label)]
    })
    expect(untranslated([...new Set(texts)])).toEqual([])
  })
  test('numbered labels keep the number as a value', () => {
    const guide = signingReviewGuide(requests[3]!)
    expect(guide.fields).toContainEqual({ label: 'Output {{n}} address (unverified change)', value: 'bc1y', values: { n: 2 } })
    expect(inPortuguese({ text: 'Output {{n}} address', values: { n: 2 } })).toContain('2')
  })
  test('the network is named, never a route id', () => {
    const network = (r: SigningRequestInfo) => signingReviewGuide(r).fields.find(f => f.label === 'Network')?.value
    // An EVM message or typed-data request with no chainId is bound to no
    // network: never claim one (the route id "eth" matches Ethereum's symbol).
    expect(network(requests[4]!)).toBeUndefined()
    expect(network(request({ method: '/eth/sign-typed-data', chain: 'eth' }))).toBeUndefined()
    expect(network(request({ method: '/eth/sign', chain: 'eth', chainId: 8453 }))).toBe('Base')
    expect(network(requests[5]!)).toBe('Ethereum')
    expect(network(requests[0]!)).toBe('Litecoin')
    expect(network(request({ method: '/cosmos/sign-amino', chain: 'cosmos' }))).toBe('Cosmos')
    expect(network(request({ method: '/xrp/sign-transaction', chain: 'xrp' }))).toBe('Ripple')
    expect(network(request({ method: '/hive/sign-message', chain: 'hive' }))).toBe('Hive')
  })
})
