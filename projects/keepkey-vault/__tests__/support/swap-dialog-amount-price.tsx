// KEEPKEY-294: the real SwapDialog amount entry while the price moves. Synthetic RPC replies;
// no network, signing or device.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let networkAttempts = 0
;(globalThis as any).fetch = async () => { networkAttempts++; throw new Error('Network access is forbidden in this SwapDialog fixture') }

const { CHAINS } = await import('../../src/shared/chains')
const chain = CHAINS.find(row => row.id === 'zcash')!
const owner = '0x1111111111111111111111111111111111111111'
// Deliberately wrong provider precision: native ZEC must still use its chain's 8.
const zec = { asset: 'ZEC.ZEC', chainId: 'zcash', symbol: 'ZEC', name: 'Zcash', chainFamily: 'utxo', decimals: 18, caip: chain.caip }
const eth = { asset: 'ETH.ETH', chainId: 'ethereum', symbol: 'ETH', name: 'Ethereum', chainFamily: 'evm', decimals: 18, caip: 'eip155:1/slip44:60' }
let price = 2000
let balance = '1'
const balanceRow = () => ({ chainId: 'zcash', symbol: 'ZEC', balance, address: 'public-synthetic-zcash-address', nativeBalanceUsd: Number(balance) * price, balanceUsd: Number(balance) * price, tokens: [], syncState: 'confirmed', updatedAt: Date.now() })
const quotes: any[] = []
let forbiddenRpcCalls = 0
let state: any = null
const listeners: Record<string, ((message: any) => void) | undefined> = {}
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: any) => {
    switch (method) {
      case 'getSwapAssets': return [zec, eth]
      case 'getCachedBalances': return { balances: [balanceRow()], updatedAt: Date.now() }
      case 'getCustomTokens': return []
      case 'getSwapHealth': return { fetchedAt: Date.now(), integrations: [] }
      case 'getSwapQuote':
        quotes.push(params)
        return { quoteId: `synthetic-${quotes.length}`, expectedOutput: '0.00001', minimumOutput: '0.000009', inboundAddress: 'public-synthetic-vault', memo: '', fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 30, slippageBps: 100, integration: 'mayachain', swapper: 'mayachain' }
      case 'previewSwapBuild': throw new Error('No build preview in this fixture')
      case 'executeSwap': case 'getBalances': case 'btcGetAddress':
        forbiddenRpcCalls++
        throw new Error(`Unexpected RPC in amount-only fixture: ${method}`)
      default: return {}
    }
  },
  rpcFire(method: string, payload: any) { if (method === 'publishSwapUiState') state = payload },
  onRpcMessage(name: string, handler: (message: any) => void) {
    listeners[name] = handler
    return () => { if (listeners[name] === handler) listeners[name] = undefined }
  },
}))
const evm = { evmAddresses: { addresses: [{ addressIndex: 0, address: owner }], selectedIndex: 0, totalBalanceUsd: 0 }, initialLoaded: true, refresh: async () => {}, selectIndex() {} }
mock.module('../../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => evm }))
mock.module('../../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => ({ firmwareVersion: '7.17.0' }) }))

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { SwapDialog } = await import('../../src/mainview/components/SwapDialog')
let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null
const settle = async (ms = 25) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
const until = async (condition: () => boolean, label: string) => {
  for (const start = Date.now(); !condition();) {
    if (Date.now() - start > 5000) throw new Error(`Timed out waiting for ${label}; state=${JSON.stringify(state)}`)
    await settle()
  }
}
const mount = async () => {
  state = null
  container = document.createElement('div'); document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(<ChakraProvider value={defaultSystem}><SwapDialog open chain={chain} onClose={() => {}} /></ChakraProvider>) })
  await until(() => state?.fromAsset === zec.asset && state?.toAsset === eth.asset && (!!state.amount || state.isMax), 'the automatic amount')
}
const pushPrice = async (next: number) => {
  price = next
  await act(async () => listeners['balance-updated']?.({ ...balanceRow(), updatedAt: Date.now() }))
  await settle()
}
const field = () => container!.querySelector('input[inputmode="decimal"]') as HTMLInputElement
const unmount = async () => {
  if (!root) return
  await act(async () => root!.unmount())
  container!.remove(); root = null; container = null
}
const clickLabel = async (label: string) => {
  const button = [...container!.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
  if (!button) throw new Error(`Missing ${label} button`)
  await act(async () => button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  await settle()
}
const typeAmount = async (value: string) => {
  const field = container!.querySelector('input[inputmode="decimal"]') as HTMLInputElement | null
  if (!field) throw new Error('Missing amount input')
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await settle()
}
const payload = () => {
  const last = quotes.at(-1)
  return last && { fromCaip: last.fromCaip, toCaip: last.toCaip, amount: last.amount, isMax: last.isMax }
}

const out: Record<string, unknown> = {}
// Waits past the 800 ms quote debounce; null when no new quote came.
const quoteAfter = async (before: number) => {
  for (let i = 0; i < 80 && quotes.length <= before; i++) await settle()
  return quotes.length > before ? quotes.at(-1).amount : null
}
try {
  // A) $150 typed at $2000, then the price doubles while editing.
  await mount()
  await clickLabel('USD')
  let before = quotes.length
  await typeAmount('150')
  const first = await quoteAfter(before)
  before = quotes.length
  await pushPrice(4000)
  out.usdFollowsPrice = { first, requoted: await quoteAfter(before), amount: state.amount, field: field().value }

  // An unchanged price is not a new amount: no extra quote.
  before = quotes.length
  await pushPrice(4000)
  await settle(1000)
  out.samePriceNoRequote = quotes.length === before

  // Under review the amount is frozen.
  await until(() => !!container!.querySelector<HTMLButtonElement>('.kk-pf-go:not([disabled])'), 'review ready')
  await act(async () => container!.querySelector<HTMLButtonElement>('.kk-pf-go')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  await settle()
  before = quotes.length
  await pushPrice(8000)
  await settle(1000)
  out.reviewFrozen = { phase: state.phase, amount: state.amount, requoted: quotes.length !== before }
  await unmount()

  // A second click on USD refocuses the input without changing the unit.
  price = 2000
  await mount()
  await clickLabel('USD')
  before = quotes.length
  await typeAmount('150')
  await quoteAfter(before)
  await clickLabel('USD')
  before = quotes.length
  await pushPrice(4000)
  out.activeUsdFollowsPrice = { requoted: await quoteAfter(before), amount: state.amount, field: field().value }
  await unmount()

  // Crypto typing never moves with the price, and a price tick does not re-quote it.
  price = 2000
  await mount()
  before = quotes.length
  await typeAmount('0.05')
  await quoteAfter(before)
  before = quotes.length
  await pushPrice(4000)
  await settle(1000)
  out.cryptoFixed = { amount: state.amount, requoted: quotes.length !== before }
  await unmount()

  // B) USD chosen, the price disappears, 0.5 ZEC typed, the price returns.
  price = 2000
  await mount()
  await clickLabel('USD')
  await pushPrice(0)
  await typeAmount('0.5')
  await pushPrice(2000)
  out.cryptoAfterPriceGap = { mode: state.inputMode, field: field().value, amount: state.amount }
  await unmount()

  // One base unit over the balance is over the balance.
  // As floats, 1000000000.00000001 and 1000000000 are the same number.
  price = 0.000001
  balance = '1000000000'
  await mount()
  await typeAmount('1000000000.00000001')
  out.oneUnitOver = field().getAttribute('aria-invalid') === 'true'
  out.noSigningDeviceOrNetwork = forbiddenRpcCalls === 0 && networkAttempts === 0
} finally {
  await unmount()
}
console.log('SWAP_AMOUNT_PRICE_RESULT ' + JSON.stringify(out))
