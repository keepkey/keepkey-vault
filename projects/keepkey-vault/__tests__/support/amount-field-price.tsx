// KEEPKEY-294: the shared AmountField (Staking, Safe, PSBT, Monero, Zcash) while the price
// moves. The parent owns the amount, as the real panels do. No device, network or signing.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
import * as React from 'react'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en' } }) }))
mock.module('../../src/mainview/i18n/ui', () => ({ useUiTranslation: () => (k: string) => k }))
mock.module('../../src/mainview/lib/fiat-context', () => ({ useFiat: () => ({ locale: 'en-US', fmt: String, fmtCompact: String }) }))
const { act } = React
const { createRoot } = await import('react-dom/client')
const { AmountField } = await import('../../src/mainview/components/AmountControls')

let amount = ''
function Panel({ price, disabled }: { price: number; disabled?: boolean }) {
  const [value, setValue] = React.useState('')
  amount = value
  return <AmountField label="Amount" symbol="BTC" decimals={8} priceUsd={price} amount={value} onAmountChange={setValue}
    maxAmount="1" maxLabel="Max" disabled={disabled} />
}
const host = document.createElement('div'); document.body.appendChild(host)
const root = createRoot(host)
const render = (price: number, disabled = false) => act(async () => root.render(<Panel price={price} disabled={disabled} />))
const input = () => host.querySelector('input')!
const unit = () => input().getAttribute('aria-label')!.replace(/^Amount \((.*)\)$/, '$1')
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
  input().dispatchEvent(new window.Event('input', { bubbles: true }))
})
const click = (label: string) => act(async () => {
  [...host.querySelectorAll('button')].find(b => b.textContent === label)!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
})
const out: Record<string, unknown> = {}

// $100 typed at $50,000, the price doubles while editing.
await render(50000); await click('USD'); await type('100')
await click('USD') // Reselecting the active unit preserves a typed draft.
await render(100000)
out.usdFollowsPrice = { unit: unit(), field: input().value, amount }
// Disabled (building or signing): the amount stays.
await render(200000, true)
out.disabledFrozen = amount
// Back to editing: the draft follows today's price again.
await render(200000)
out.resumed = amount

// Crypto typing and a fraction never move with the price.
await act(async () => root.render(null))
await render(50000); await type('0.002'); await render(100000)
out.cryptoFixed = { field: input().value, amount }
await act(async () => root.render(null))
await render(50000); await click('USD'); await click('25%'); await render(100000)
out.fractionFixed = { field: input().value, amount }

// USD chosen, the price disappears, BTC typed, the price returns.
await act(async () => root.render(null))
await render(50000); await click('USD'); await render(0); await type('0.5'); await render(50000)
out.cryptoAfterPriceGap = { unit: unit(), field: input().value, amount }
await act(async () => root.unmount())
console.log(JSON.stringify(out))
