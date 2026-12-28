// The actual Dashboard with synthetic RPC replies: no wallet, device or network.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).fetch = async () => { throw new Error('Network access is forbidden in this Dashboard fixture') }
const listeners = new Map<string, Set<(value: unknown) => void>>()
const calls: string[] = []
const balanceReads: unknown[] = []
const busy = 'KeepKey is busy with another request. Wait for it to finish, then try again.'
const row = { chainId: 'bitcoin', symbol: 'BTC', balance: '0.25', balanceUsd: 16250, nativeBalanceUsd: 16250, priceUsd: 65000, address: 'synthetic-public-address', tokens: [], syncState: 'confirmed', updatedAt: Date.now() - 60_000 }
let cached = true
let staleReasons: string[] = []
let enabledChains = ['bitcoin']
let pendingCache = false
let readError: Error | null = new Error(busy)
let staleReply = false
let holdCache = false
let holdNextRefresh = false
let finishPreviousRefresh: ((value: unknown) => void) | undefined
let holdNextSwaps = false
let finishPreviousSwaps: ((value: unknown) => void) | undefined
const swap = { txid: 'fixture-swap', fromAmount: '4.218731', fromSymbol: 'SRC', toSymbol: 'DEST', status: 'pending' }
let privateMode = false
let finishCache: ((value: unknown) => void) | undefined
let extraRows: any[] = []
const realNow = Date.now
let clockOffset = 0
Date.now = () => realNow() + clockOffset
const { CHAINS } = await import('../../src/shared/chains')
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: unknown) => {
    calls.push(method)
    switch (method) {
      case 'getCachedBalances': return holdCache ? new Promise(resolve => { finishCache = resolve }) : cached ? { balances: [{ ...row, txPending: pendingCache }, ...extraRows], updatedAt: Date.now() - 60000, staleReasons } : null
      case 'getBalances':
        balanceReads.push(params)
        if (holdNextRefresh) {
          holdNextRefresh = false
          return new Promise(resolve => { finishPreviousRefresh = resolve })
        }
        if (readError) throw readError
        return [{ ...row, syncState: staleReply ? 'stale' : 'confirmed', updatedAt: staleReply ? row.updatedAt : Date.now() }, ...extraRows]
      case 'getAppSettings': return { disabledNetworks: CHAINS.filter(c => !enabledChains.includes(c.id)).map(c => c.id), passphraseIntroShown: true, zcashPrivacyEnabled: false, moneroEnabled: false, hiveEnabled: false, privateModeEnabled: privateMode }
      case 'getPendingSwaps':
        if (holdNextSwaps) {
          holdNextSwaps = false
          return new Promise(resolve => { finishPreviousSwaps = resolve })
        }
        return privateMode ? [swap] : []
      case 'getCustomChains': return []
      case 'getMarketData': return { data: [65000] }
      case 'getTokenVisibilityMap': return {}
      default: return {}
    }
  },
  onRpcMessage: (name: string, listener: (value: unknown) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name)!.add(listener)
    return () => listeners.get(name)!.delete(listener)
  },
}))
const btcAccounts = { accounts: [], selectedXpub: null }
const evmAddresses = { addresses: [], selectedIndex: 0 }
mock.module('../../src/mainview/hooks/useBtcAccounts', () => ({ useBtcAccounts: () => ({ btcAccounts, selectXpub() {} }) }))
mock.module('../../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => ({ evmAddresses, selectIndex() {} }) }))
mock.module('../../src/mainview/hooks/useVaultPortfolios', () => ({ useVaultPortfolios: () => ({ portfolios: [], loading: false, error: null, reload: async () => {}, setIncluded: async () => {} }) }))
mock.module('../../src/mainview/lib/iconPreload', () => ({ preloadIcons() {} }))
mock.module('../../src/mainview/lib/iconColor', () => ({ useIconColor: () => '#eeeeee', extractDominantColor: async () => null }))
mock.module('../../src/mainview/lib/sounds', () => ({ playChaChing() {}, playSent() {}, playAttention() {}, playBark() {} }))
const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { Dashboard } = await import('../../src/mainview/components/Dashboard')
const { FiatProvider } = await import('../../src/mainview/lib/fiat-context')
const { dispatchVaultCommand, getLatestBalances } = await import('../../src/mainview/lib/commandBus')
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }) }
const mount = async () => {
  container = document.createElement('div'); document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(<ChakraProvider value={defaultSystem}><FiatProvider><Dashboard firmwareVersion="7.17.0" /></FiatProvider></ChakraProvider>) })
  await settle()
}
const unmount = async () => { await act(async () => root.unmount()); container.remove() }
const refresh = async () => {
  await act(async () => { window.dispatchEvent(new Event('keepkey-refresh-balances')) })
  await settle()
}
const text = () => container.textContent || ''
const outage = () => text().includes('Balance server unavailable')
const balance = () => text().includes('0.25') && text().includes('16,250')
const refreshing = () => !!container.querySelector('[aria-label="Refreshing balance"]') || text().includes('Refreshing...')
const age = () => Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Refresh Balances'))?.textContent
const push = async (payload: unknown) => {
  await act(async () => { for (const listener of listeners.get('pioneer-error') || []) listener(payload) })
}
const walletPush = async (name: string, payload: unknown) => {
  await act(async () => { for (const listener of listeners.get(name) || []) listener(payload) })
}
const releaseCache = async (cachedRow = row) => {
  await act(async () => { finishCache?.({ balances: [cachedRow], updatedAt: Date.now() - 60000 }) })
  await settle()
}

const result: Record<string, unknown> = {}
const notice = () => !!container.querySelector('[data-balance-error-notice]')
const refreshDue = () => container.querySelector('[data-balance-refresh-due]')?.getAttribute('data-balance-refresh-due') === 'true'
const fault = { severity: 'warning', degradedChains: ['BTC'], degradedChainIds: ['bitcoin'], staleChains: [], staleChainIds: [], checkedChainIds: ['bitcoin'], unresolvedFaultCount: 0, unresolvedErrorCount: 0, fullSnapshot: true }
try {
  readError = null
  await mount()
  result.freshCache = { refreshes: calls.filter(method => method === 'getBalances').length, notice: notice(), pulse: refreshDue() }
  await push({ severity: 'warning', staleChains: ['BTC'], staleChainIds: ['bitcoin'], staleMinutes: 0, checkedChainIds: ['bitcoin'], fullSnapshot: true, unresolvedFaultCount: 1, unresolvedErrorCount: 0 })
  result.ordinaryStaleQuiet = !notice() && !text().includes('Some balances last synced')
  clockOffset = 6 * 60_000
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  result.focusQuiet = calls.filter(method => method === 'getBalances').length === 0
  await push(fault)
  result.failedChainQuiet = !notice() && !text().includes('could not be refreshed')
  await push({ severity: 'warning', degradedChains: ['unmapped-network'], degradedChainIds: [], staleChains: [], staleChainIds: [], checkedChainIds: [], unresolvedFaultCount: 1, unresolvedErrorCount: 1 })
  result.unmappedFailureQuiet = !notice()
  await push({ severity: 'none', checkedChainIds: ['bitcoin'] })
  await push({ severity: 'none', checkedChainIds: ['bitcoin'], fullSnapshot: true })
  await push(fault)
  await walletPush('balance-updated', { ...row, syncState: 'confirmed', updatedAt: Date.now() })
  await walletPush('balance-stale', { chainId: 'bitcoin' })
  result.transactionIsQuietGlobally = !notice()
  await act(async () => window.dispatchEvent(new Event('focus')))
  await settle()
  result.transactionCanRefresh = calls.filter(method => method === 'getBalances').length === 1
  await push(fault)
  readError = new Error(busy)
  await walletPush('wallet-data-purged', { reason: 'public-fixture-wallet-switch' })
  await settle()
  result.purgeReset = { notice: notice(), retainedBalance: balance(), pulse: refreshDue() }
  await unmount()
  const beforeMissing = balanceReads.length
  staleReasons = ['missing_chains:ethereum']
  enabledChains = ['bitcoin', 'ethereum']
  clockOffset = 0
  readError = null
  await mount()
  result.missingStructureQuiet = balanceReads.length === beforeMissing && !notice() && !refreshDue()
  await unmount()
  enabledChains = ['bitcoin']
  staleReasons = ['tx_after_cache:ethereum']
  await mount()
  result.transactionAfterCacheRefreshes = balanceReads.length === beforeMissing + 1 && (balanceReads.at(-1) as any)?.refreshReason === 'automatic'
  await unmount()
  staleReasons = []
  pendingCache = true
  await mount()
  result.pendingCacheRefreshes = balanceReads.length === beforeMissing + 2 && (balanceReads.at(-1) as any)?.refreshReason === 'automatic'
  await unmount()
  pendingCache = false
  clockOffset = 2 * 86_400_000
  readError = null
  staleReply = true
  await mount()
  result.oldCache = { pulse: refreshDue(), notice: notice(), duplicateCta: text().includes('Press to refresh balances') }
  result.oldCacheAutomatic = (balanceReads.at(-1) as any)?.refreshReason === 'automatic'
  staleReply = false
  await refresh()
  result.manualRefreshWorks = calls.filter(method => method === 'getBalances').length > 0 && !refreshDue()
  result.manualRefreshShowsAge = container.querySelector('[data-balance-refresh-due]')?.textContent?.includes('just now') ?? false
  await unmount()
  // Delay the previous device's read until the new one is connected but still busy.
  clockOffset = 0
  holdNextSwaps = true
  await mount()
  holdNextRefresh = true
  await refresh()
  if (!finishPreviousRefresh) throw new Error('Expected a pending refresh from the first wallet')
  const beforeSwitch = balanceReads.length
  readError = new Error(busy)
  await walletPush('wallet-data-purged', { reason: 'device-swap' })
  await act(async () => finishPreviousRefresh!([{ ...row, updatedAt: Date.now() }]))
  await act(async () => finishPreviousSwaps!([swap]))
  await settle()
  result.delayedRefresh = { newReads: balanceReads.length - beforeSwitch, oldBalance: balance() || getLatestBalances().has('bitcoin') }
  result.staleSwap = text().includes(swap.fromSymbol)
  await unmount()
  readError = null
  // A purge caused by the current bulk read occurs before address derivation.
  // It must not start a second paid refresh or discard that read's rows.
  await mount()
  holdNextRefresh = true
  await refresh()
  const beforeReconcile = balanceReads.length
  await walletPush('wallet-data-purged', { reason: 'getBalances' })
  await act(async () => finishPreviousRefresh!([{ ...row, updatedAt: Date.now() }]))
  await settle()
  result.selfReconcile = { newReads: balanceReads.length - beforeReconcile, hasBalance: balance() }
  await unmount()
  privateMode = true
  await mount()
  result.privateSwap = { visible: text().includes(swap.fromSymbol), amount: text().includes(swap.fromAmount) }
  await unmount()
  privateMode = false
  // Drilled Zcash view: a degraded '0' row is unknown, never "$0.00 / No ZEC balance yet".
  enabledChains = ['bitcoin', 'zcash']
  extraRows = [{ chainId: 'zcash', symbol: 'ZEC', balance: '0', balanceUsd: 0, address: '', tokens: [], syncState: 'degraded', updatedAt: Date.now() }]
  await mount()
  await act(async () => { dispatchVaultCommand({ type: 'open-chain', chainId: 'zcash' }) })
  await settle()
  result.drilledZcashDegraded = { zero: text().includes('No Zcash balance yet'), unknown: text().includes('Balance unavailable') }
  await unmount()
  const token = { caip: 'eip155:1/erc20:0x' + '45'.repeat(20), symbol: 'FIX', name: 'Fixture', balance: '1', balanceUsd: 10, decimals: 18 }
  enabledChains = ['bitcoin', 'ethereum']
  extraRows = [{ ...row, chainId: 'ethereum', symbol: 'ETH', address: '0x' + '25'.repeat(20), tokens: [token] }]
  await mount()
  await act(async () => { dispatchVaultCommand({ type: 'open-token', chainId: 'ethereum', tokenCaip: token.caip }) })
  await settle()
  if (container.querySelector('[data-balance-refresh-due]')) throw new Error('Expected an open asset')
  await walletPush('wallet-data-purged', { reason: 'seed-changed' })
  await settle()
  result.returnedToOverview = !!container.querySelector('[data-balance-refresh-due]')
} finally {
  await unmount()
}
console.log('DASHBOARD_BALANCE_UI_RESULT ' + JSON.stringify(result))

