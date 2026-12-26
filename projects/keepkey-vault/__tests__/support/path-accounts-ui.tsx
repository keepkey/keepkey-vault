// The actual asset page and swap dialog with several accounts of one coin (shared/chain-accounts.ts). Synthetic RPC
// replies; no network, signing or device.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).fetch = async () => { throw new Error('Network access is forbidden in this fixture') }

const { CHAINS } = await import('../../src/shared/chains')
const { chainAtPath, hasPathAccounts, parseAccountPath } = await import('../../src/shared/chain-accounts')
const thor = CHAINS.find(c => c.id === 'thorchain')!
const OWN = "m/44'/931'/0'/0/0", ONE = "m/44'/931'/1'/0/0", TWO = "m/44'/931'/2'/0/0", ODD = "m/44'/931'/0'/0/7"
const part = (path: string, address: string, balance: string) => ({ path, address, balance, balanceUsd: Number(balance), xpub: '', scriptType: '' })
const row = (breakdown = [part(OWN, 'thor1own', '2'), part(ONE, 'thor1one', '30')]) => ({
  chainId: 'thorchain', symbol: 'RUNE', address: 'thor1own', balance: '32', balanceUsd: 32, nativeBalanceUsd: 32, tokens: [], breakdown,
  syncState: 'confirmed' as const, updatedAt: Date.now() })
let saved = [OWN, ONE]
const savedAccounts = () => saved.map(path => path === OWN ? { path } : { path, address: path === ONE ? 'thor1one' : `saved ${path}` })
let refuse = ''
const calls: Array<[string, any]> = []
const listeners = new Map<string, Set<(value: any) => void>>()
const swapAssets = [
  { asset: 'THOR.RUNE', chainId: 'thorchain', symbol: 'RUNE', name: 'THORChain', chainFamily: 'cosmos', decimals: 8, caip: thor.caip },
  { asset: 'ETH.ETH', chainId: 'ethereum', symbol: 'ETH', name: 'Ethereum', chainFamily: 'evm', decimals: 18, caip: 'eip155:1/slip44:60' },
]
let quotes = 0
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: any) => {
    calls.push([method, params])
    switch (method) {
      case 'getAppSettings': return { zcashPrivacyEnabled: false, moneroEnabled: false, btcMultisigEnabled: false }
      case 'getSwappableChainIds': return []
      case 'getTokenVisibilityMap': return {}
      case 'getActivityScanState': return { running: false }
      case 'getChainAccounts': return { accounts: params.chainId === 'thorchain' ? savedAccounts() : [] }
      case 'addChainAccount': {
        if (refuse) throw new Error(refuse)
        const path = params.path ?? TWO
        saved = [...new Set([...saved, path])]
        return { accounts: savedAccounts(), path }
      }
      case 'removeChainAccount': saved = saved.filter(path => path !== params.path); return { accounts: savedAccounts() }
      case 'getBalance': return row()
      case 'getSwapAssets': return swapAssets
      case 'getCachedBalances': return { balances: [row()], updatedAt: Date.now() }
      case 'getCustomTokens': case 'getStakingPositions': return []
      case 'getSwapHealth': return { fetchedAt: Date.now(), integrations: [] }
      case 'getSwapQuote': return { quoteId: `synthetic-${++quotes}`, expectedOutput: '0.01', minimumOutput: '0.0099', inboundAddress: '', memo: '=:ETH.ETH:0x1', fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 60, slippageBps: 100, integration: 'thorchain', swapper: 'THORChain', fromAsset: swapAssets[0].caip, toAsset: swapAssets[1].caip }
      case 'previewSwapBuild': throw new Error('No build preview in this fixture')
      case 'executeSwap': case 'getBalances': throw new Error(`Unexpected RPC: ${method}`)
      default: return {}
    }
  },
  rpcFire() {},
  onRpcMessage: (name: string, callback: (value: any) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name)!.add(callback)
    return () => listeners.get(name)!.delete(callback)
  },
}))
mock.module('../../src/mainview/hooks/useBtcMultisigEnabled', () => ({ useBtcMultisigEnabled: () => false }))
mock.module('../../src/mainview/hooks/useRecentActivity', () => ({ useRecentActivity: () => ({ activities: [], loading: false }) }))
const evm = { evmAddresses: { addresses: [{ addressIndex: 0, address: '0x1111111111111111111111111111111111111111' }], selectedIndex: 0, totalBalanceUsd: 0 }, initialLoaded: true, refresh: async () => {}, selectIndex() {} }
mock.module('../../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => evm }))
mock.module('../../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => ({ firmwareVersion: '7.14.2' }) }))
let receive: any = null, send: any = null
mock.module('../../src/mainview/components/ReceiveView', () => ({ ReceiveView: (props: any) => { receive = props; return <div data-receive="" /> } }))
mock.module('../../src/mainview/components/SendForm', () => ({ SendForm: (props: any) => { send = props; return <div data-send="" /> } }))
mock.module('../../src/mainview/components/NameRegistrationPanel', () => ({ NameRegistrationPanel: () => <div /> }))
mock.module('../../src/mainview/components/AnimatedUsd', () => ({ AnimatedUsd: ({ value }: any) => <span>{value}</span> }))

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { AssetPage } = await import('../../src/mainview/components/AssetPage')
const { SwapDialog } = await import('../../src/mainview/components/SwapDialog')
const { requestPath } = await import('../../src/shared/chain-accounts')

let container: HTMLDivElement, root: ReturnType<typeof createRoot>
const settle = async (ms = 20) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
const mount = async (node: any) => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  await act(async () => root.render(<ChakraProvider value={defaultSystem}>{node}</ChakraProvider>)); await settle()
}
const unmount = async () => { await act(async () => root.unmount()); container.remove(); receive = send = null }
const click = async (node: Element | null | undefined, label: string) => {
  if (!node) throw new Error(`Missing ${label}: ${container.textContent}`)
  await act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }); await settle()
}
const picker = () => container.querySelector('[data-path-accounts]')
const openPicker = () => click(picker()?.querySelector('button'), 'account picker')
const items = () => [...container.querySelectorAll('[role=menuitemradio]')].map(node => node.textContent)
const pick = async (path: string) => { await openPicker(); await click([...container.querySelectorAll('[role=menuitemradio]')].find(node => node.textContent!.includes(path)), path) }
const menuButton = (text: string) => [...picker()!.querySelectorAll('button')].find(node => node.textContent === text)
const pill = (text: string) => [...container.querySelectorAll('button')].find(node => node.textContent === text)
const count = (method: string) => calls.filter(([name]) => name === method).length
const last = (method: string) => calls.filter(([name]) => name === method).at(-1)?.[1]
const header = () => /—|[\d.,]+(?= ?RUNE)/.exec(container.textContent!.replace(/#\d/g, ''))?.[0]
const page = (extra: any = {}) => <AssetPage chain={thor} balance={row()} onBack={() => {}} firmwareVersion="7.14.2" {...extra} />
const pathOf = (props: any) => props?.chain && (requestPath(props.chain) ? 'added' : 'own')
const out: any = {}

// The page opens on the coin's own account and shows that account, not the sum.
await mount(page())
out.own = { picker: picker()?.textContent, address: receive.address, balance: container.textContent!.includes('32') ? 'sum' : 'account' }
await openPicker()
out.items = items()
await click(document.body, 'nothing'); await unmount()

// Account #1: its address, path and amount for receiving and for sending.
await mount(page())
await pick(ONE)
out.one = { address: receive.address, path: receive.currentPath, label: picker()?.textContent }
await click(pill('Send'), 'Send')
out.sendOne = { address: send.address, balance: send.balance.balance, path: send.chain.defaultPath, request: pathOf(send) }
send = null
await pick(OWN)
out.sendOwn = { stillOnSend: !!send, address: send?.address, balance: send?.balance.balance, request: pathOf(send) }

// The next account: asked from the KeepKey, selected, unknown until read.
const reads = count('getBalance'), derived = count('thorchainGetAddress')
await openPicker(); await click(menuButton('Add account'), 'Add account')
out.added = { asked: last('addChainAccount'), label: picker()?.textContent, address: send?.address, balance: send?.balance ?? null, read: count('getBalance') - reads, derived: count('thorchainGetAddress') - derived }

// A custom path from the receive tab becomes an account too.
await click(pill('Receive'), 'Receive')
await act(async () => { receive.onDerive(parseAccountPath(ODD)) }); await settle()
out.custom = { asked: last('addChainAccount').path, label: picker()?.textContent, path: receive.currentPath, addsAccount: receive.pathAddsAccount }

// Refused by the KeepKey: said, and the page stays where it was.
refuse = 'Action cancelled'
await openPicker(); await click(menuButton('Add account'), 'Add account')
out.refused = { alert: picker()?.querySelector('[role=alert]')?.textContent, label: picker()?.textContent?.includes(ODD) }
refuse = ''

// Removing asks twice and falls back to the coin's own account.
await openPicker()
const cross = () => container.querySelector(`[aria-label="Remove Custom path ${ODD}"]`)
await click(cross(), 'remove'); out.removeAsks = count('removeChainAccount')
await click([...picker()!.querySelectorAll('button')].find(node => node.textContent === 'Remove'), 'confirm remove')
out.removed = { asked: last('removeChainAccount').path, address: receive.address, ownHasRemove: !!container.querySelector(`[aria-label*="${OWN}"]`) }

// Another wallet: its own list, never the old selection.
await pick(ONE)
saved = [OWN]
await act(async () => { for (const callback of listeners.get('wallet-data-purged') ?? []) callback({ reason: 'device-swap' }) }); await settle()
out.otherWallet = { address: receive.address, label: picker()?.textContent }
await unmount(); saved = [OWN, ONE]

// Without a KeepKey the saved accounts are shown, and none can be added.
await mount(page({ watchOnly: true, watchOnlyDeviceId: 'device' }))
await openPicker()
out.watchOnly = { items: items().length, add: !!menuButton('Add account'), custom: !!menuButton('Custom path') }
await click([...container.querySelectorAll('[role=menuitemradio]')][1], 'account 1')
out.watchOnlyOne = receive.address
await unmount()

// A token opened from the Dashboard opens the account that holds it.
const tcy = { symbol: 'TCY', name: 'TCY', balance: '7', balanceUsd: 1, priceUsd: 0.1, caip: 'cosmos:thorchain-1/slip44:tcy', type: 'token' }
const withToken = row([part(OWN, 'thor1own', '2'), { ...part(ONE, 'thor1one', '30'), tokens: [tcy] } as any])
await mount(page({ balance: { ...withToken, tokens: [tcy] }, initialToken: tcy }))
out.token = receive.address
await unmount()

// Every coin with one address per path has the picker.
out.coins = {}
for (const coin of CHAINS.filter(hasPathAccounts)) {
  await mount(<AssetPage chain={coin} balance={{ chainId: coin.id, symbol: coin.symbol, address: 'address', balance: '1', balanceUsd: 1, tokens: [] } as any} onBack={() => {}} firmwareVersion="7.14.2" />)
  out.coins[coin.id] = !!picker()
  await unmount()
}

// Swap from account #1: its amount, its address and its path travel together; the choice can be changed in the dialog.
const until = async (condition: () => boolean, label: string) => {
  for (const start = Date.now(); !condition();) { if (Date.now() - start > 6000) throw new Error(`Timed out: ${label}: ${container.textContent}`); await settle(25) }
}
await mount(<SwapDialog open chain={chainAtPath(thor, parseAccountPath(ONE))} address="thor1one" balance={{ ...row(), address: 'thor1one', balance: '30', breakdown: undefined }} onClose={() => {}} />)
await until(() => count('getSwapQuote') > 0, 'the first quote')
const quoted = () => { const q = last('getSwapQuote'); return { from: q.fromAddress, path: q.fromPath ?? null, within: Number(q.amount) } }
out.swapOne = quoted()
const select = () => container.querySelector<HTMLSelectElement>('[data-swap-source-account]')!
out.swapChoices = [...select().options].map(option => option.textContent)
const before = count('getSwapQuote')
await act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!.call(select(), OWN)
  select().dispatchEvent(new window.Event('change', { bubbles: true }))
})
await until(() => count('getSwapQuote') > before || /exceed|insufficient|not enough/i.test(container.textContent!), 'a quote for the other account')
out.swapOwn = { ...quoted(), selected: select().value, over: /insufficient/i.test(container.textContent!) }
await unmount()
console.log('PATH_ACCOUNTS_RESULT ' + JSON.stringify(out))
process.exit(0)
