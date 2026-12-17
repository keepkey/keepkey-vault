// Exercise the actual forms with a synthetic read-only bridge. A separate
// process keeps React's DOM and the RPC mock out of other test files.
import { JSDOM } from 'jsdom'
import { expect, mock } from 'bun:test'
import * as React from 'react'
import { CHAINS } from '../../src/shared/chains'

const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const owner = '0x' + 'aa'.repeat(20)
const safe = '0x' + 'bb'.repeat(20)
const unexpected: string[] = []
mock.module('../../src/mainview/lib/rpc', () => ({
  onRpcMessage: () => () => {},
  rpcRequest: async (method: string, params: any) => {
    switch (method) {
      case 'getAppSettings': return { evmSimulationRpcUrls: {} }
      case 'getMarketData': return { data: [params.caips[0].includes('erc20:') ? 1 : 2000] }
      case 'btcWatchOnlyAccounts': return { accounts: [
        { accountIndex: 0, scriptType: 'p2wpkh', balance: '0.44000003' },
        { accountIndex: 1, scriptType: 'p2tr', balance: '0.2' },
      ] }
      case 'getStakingPositions': return [{ type: 'delegation', validatorAddress: 'cosmosvaloper1test', validator: 'Test', balance: '3.000003', ticker: 'ATOM' }]
      case 'safeList': return { owner, session: 'test', rpcReady: true, proposals: [],
        accounts: [{ name: 'Test', address: safe, owners: [owner], threshold: 1, nonce: '0', deployed: true, balanceEth: '0.4', balanceUsdc: '12.000003' }] }
      case 'safeDiscover': return { session: 'test', owner, issues: [] }
      case 'safeSync': return { address: safe, checkedAt: Date.now(), pending: 0, imported: 0, issues: [] }
      default: unexpected.push(method); throw new Error(method)
    }
  },
}))
globalThis.fetch = (() => { throw new Error('Unexpected network request') }) as typeof fetch
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n/index')
const { CreatePsbtPanel } = await import('../../src/mainview/components/CreatePsbtPanel')
const { StakingPanel } = await import('../../src/mainview/components/StakingPanel')
const { SafeMultisigView } = await import('../../src/mainview/components/SafeMultisigView')
const host = document.querySelector('main')!
const root = createRoot(host)
const render = (child: React.ReactNode) => act(async () => { root.render(<ChakraProvider value={defaultSystem}>{child}</ChakraProvider>) })
const input = () => host.querySelector<HTMLInputElement>('.kk-amount-field input')!
const click = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.trim().toLowerCase() === label.toLowerCase())
  expect(button).toBeDefined()
  expect(button!.disabled).toBe(false)
  await act(async () => { button!.click() })
}
const select = async (value: string) => act(async () => {
  const el = host.querySelector('select')!
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
})
const dollars = async (text: string, symbol: string, amount: string) => {
  await click('USD')
  expect(document.activeElement).toBe(input())
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input().value).toBe(text)
  await click(symbol)
  expect(input().value).toBe(amount)
}
await render(<CreatePsbtPanel balance={{ chainId: 'bitcoin', address: '', symbol: 'BTC', balance: '1', balanceUsd: 50000 }} />)
await click('25%')
expect(input().value).toBe('0.11')
await click('Taproot · account 1')
expect(input().value).toBe('')
await click('50%')
expect(input().value).toBe('0.1')
await click('Send max')
await dollars('10', 'BTC', '0.0002')

const cosmos = CHAINS.find(c => c.id === 'cosmos')!
const stake = <StakingPanel chain={cosmos} priceUsd={8} address="cosmos1test" availableBalance="12" />
await render(stake)
await click('Delegate')
await click('25%')
expect(input().value).toBe('3')
await dollars('10', 'ATOM', '1.25')
await render(null)
await render(stake)
await click('Undelegate')
await select('cosmosvaloper1test')
await click('50%')
expect(input().value).toBe('1.500001')
await dollars('5', 'ATOM', '0.625')

await render(<SafeMultisigView initialAddress={safe} initialCompose />)
await click('25%')
expect(input().value).toBe('0.1')
await dollars('20', 'ETH', '0.01')
await select('USDC')
expect(input().value).toBe('')
await click('50%')
expect(input().value).toBe('6.000001')
await dollars('7', 'USDC', '7')
await act(async () => { root.unmount() })
expect(unexpected).toEqual([])
dom.window.close()
console.log('Amount panels passed')
