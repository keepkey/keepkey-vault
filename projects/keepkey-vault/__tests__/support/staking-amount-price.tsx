// KEEPKEY-294: the real StakingPanel dialogs. A price change while the build is pending
// must not change the amount the review shows. Deferred synthetic builds; no device or network.
import { JSDOM } from 'jsdom'
import { stakingBuild } from './staking-build'
import { mock } from 'bun:test'
import * as React from 'react'
import { CHAINS } from '../../src/shared/chains'

const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const builds: Array<{ method: string; params: any; resolve: (value: any) => void }> = []
const unexpected: string[] = []
mock.module('../../src/mainview/lib/rpc', () => ({
  onRpcMessage: () => () => {},
  rpcRequest: async (method: string, params: any) => {
    switch (method) {
      case 'getStakingPositions': return [{ type: 'delegation', validatorAddress: 'cosmosvaloper1test', validator: 'Test', balance: '3', ticker: 'ATOM' }]
      case 'buildDelegateTx': case 'buildUndelegateTx':
        return new Promise(resolve => builds.push({ method, params, resolve }))
      default: unexpected.push(method); throw new Error(method)
    }
  },
}))
globalThis.fetch = (() => { throw new Error('Unexpected network request') }) as typeof fetch
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n/index')
const { StakingPanel } = await import('../../src/mainview/components/StakingPanel')
const host = document.querySelector('main')!
const root = createRoot(host)
const cosmos = CHAINS.find(c => c.id === 'cosmos')!
const render = (price: number) => act(async () => {
  root.render(<ChakraProvider value={defaultSystem}><StakingPanel chain={cosmos} priceUsd={price} address="cosmos1test" availableBalance="12" /></ChakraProvider>)
})
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const find = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.textContent?.trim().startsWith(label))
const click = async (label: string) => { const b = find(label); if (!b) throw new Error(`Missing ${label}`); await act(async () => { b.click() }); await settle() }
const field = () => document.querySelector<HTMLInputElement>('.kk-amount-field input')!
const type = (el: HTMLInputElement | HTMLSelectElement, value: string, event = 'input') => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event(event, { bubbles: true }))
})
const reviewAmount = () => {
  const label = [...document.querySelectorAll('p, span, div')].find(n => n.children.length === 0 && n.textContent?.trim() === 'Amount' && n.nextElementSibling)
  return label?.nextElementSibling?.textContent?.trim()
}
const out: Record<string, unknown> = {}

// Delegate: $10 at $8 = 1.25 ATOM. The price moves to $10 while the build is pending.
await render(8)
await click('Delegate')
await click('cosmosvaloper1sjll')
await click('USD'); await type(field(), '10')
await click('Build')
await render(10)
await act(async () => builds.at(-1)!.resolve(stakingBuild(builds.at(-1)!))); await settle()
out.delegate = { built: builds.at(-1)!.params.amount, review: reviewAmount() }
await render(8)
await click('Cancel')

// Undelegate: same, on the selected delegation.
await click('Undelegate')
await type(document.querySelector('select')!, 'cosmosvaloper1test', 'change')
await click('USD'); await type(field(), '10')
await click('Build')
await render(10)
await act(async () => builds.at(-1)!.resolve(stakingBuild(builds.at(-1)!))); await settle()
out.undelegate = { built: builds.at(-1)!.params.amount, review: reviewAmount() }
out.unexpected = unexpected
await act(async () => { root.unmount() })
dom.window.close()
console.log(JSON.stringify(out))
