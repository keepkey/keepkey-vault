/** AssetPage and the Dashboard chain token list with gateway price states.
 *  Synthetic rows and RPC replies only: no wallet, device or network. */
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
globalThis.fetch = (() => { throw new Error('Network forbidden in token price state fixture') }) as typeof fetch
const React = await import('react')
const { act } = React
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string) => {
    if (method === 'getAppSettings') return { zcashPrivacyEnabled: false, moneroEnabled: false, btcMultisigEnabled: false }
    if (method === 'getSwappableChainIds') return []
    if (method === 'getTokenVisibilityMap') return {}
    if (method === 'getActivityScanState') return { running: false }
    if (method === 'getEvmAddresses') return { selectedIndex: 0, totalBalanceUsd: 0, addresses: [] }
    return null
  },
  onRpcMessage: () => () => {},
}))
mock.module('../../src/mainview/hooks/useBtcMultisigEnabled', () => ({ useBtcMultisigEnabled: () => false }))
mock.module('../../src/mainview/hooks/useRecentActivity', () => ({ useRecentActivity: () => ({ activities: [], loading: false }) }))
mock.module('../../src/mainview/components/ReceiveView', () => ({ ReceiveView: () => <div /> }))
mock.module('../../src/mainview/components/SendForm', () => ({ SendForm: () => <div /> }))
mock.module('../../src/mainview/components/AnimatedUsd', () => ({ AnimatedUsd: ({ value }: any) => <span data-usd={value} /> }))
mock.module('../../src/mainview/lib/iconPreload', () => ({ preloadIcons() {} }))
mock.module('../../src/mainview/lib/iconColor', () => ({ useIconColor: () => '#eeeeee', extractDominantColor: async () => null }))
mock.module('../../src/mainview/lib/sounds', () => ({ playChaChing() {}, playSent() {}, playAttention() {}, playBark() {} }))
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { CHAINS } = await import('../../src/shared/chains')
const { categorizeTokens } = await import('../../src/shared/spamFilter')
const { FiatProvider } = await import('../../src/mainview/lib/fiat-context')
const { AssetPage } = await import('../../src/mainview/components/AssetPage')
const { ChainTokenList } = await import('../../src/mainview/components/Dashboard')

const solana = CHAINS.find(chain => chain.id === 'solana')!
const SOL = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:'
const tokens = [
  { symbol: 'USDC', name: 'USD Coin', balance: '10', balanceUsd: 10, priceUsd: 1, caip: SOL + 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', priceState: 'priced', priceSource: 'coingecko-mapping' },
  { symbol: 'THINX', name: 'Thin', balance: '5', balanceUsd: 0, priceUsd: 0, caip: SOL + '2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg', priceState: 'indicative', priceSource: 'jupiter', illiquid: true, indicativePriceUsd: 246.8, indicativeValueUsd: 1234 },
  { symbol: 'USDT', name: 'Tether', balance: '3', balanceUsd: 0, priceUsd: 0, caip: SOL + 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', priceState: 'unpriced', priceSource: 'none' },
  { symbol: 'POOLX', name: 'Pool token', balance: '100', balanceUsd: 250, priceUsd: 2.5, caip: SOL + '1111111111111111111111111111111111111111111', priceState: 'priced', priceSource: 'jupiter' },
]
// The chain total from the server includes the review row's value (250); it must not be counted.
const balance = { chainId: 'solana', symbol: 'SOL', balance: '0.1', balanceUsd: 280, nativeBalanceUsd: 20, address: 'synthetic-public-address', tokens, syncState: 'confirmed', updatedAt: Date.now() }
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) }) }
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const result: Record<string, unknown> = {}
const text = () => container.textContent || ''
try {
  await act(async () => root.render(<ChakraProvider value={defaultSystem}><FiatProvider><AssetPage chain={solana} balance={balance as any} onBack={() => {}} firmwareVersion="7.17.0" /></FiatProvider></ChakraProvider>))
  await settle()
  result.assetPage = {
    headerUsd: [...new Set([...container.querySelectorAll('[data-usd]')].map(e => Number(e.getAttribute('data-usd'))))],
    indicative: /THINX.*≈ \$1,234\.00/.test(text()),
    noPrice: /USDT.*No price/.test(text()),
    review: /Needs review, not counted \(1\).*POOLX/.test(text()),
    listedCount: text().includes('Tokens · 3'),
    // A suspect indicative row (not in discovery) must still offer Hide.
    indicativeHide: [...container.querySelectorAll('.v3-glass-row')].filter(row => row.textContent?.includes('THINX'))
      .some(row => row.querySelector('[aria-label="Hide token"]')),
  }
  const { clean, indicative, unpriced, review } = categorizeTokens(tokens as any)
  await act(async () => root.render(<ChakraProvider value={defaultSystem}>
    <ChainTokenList tokens={[...clean, ...indicative, ...unpriced]} review={review} chain={solana} privateMode={false} onOpen={() => {}} />
  </ChakraProvider>))
  await settle()
  result.dashboardList = {
    header: text().includes("Tokens · 3 · $10.00"),
    indicative: /THINX.*≈ \$1,234\.00/.test(text()),
    noPrice: /USDT.*No price/.test(text()),
    review: /Needs review, not counted \(1\).*POOLX.*\$250\.00/.test(text()),
  }
} finally { await act(async () => root.unmount()); container.remove(); dom.window.close() }
console.log(JSON.stringify(result))
