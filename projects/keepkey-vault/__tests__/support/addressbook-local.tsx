// Exercise the real Address Book and hook with a blocked device and independent local reads.
import { expect } from 'bun:test'
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const React = await import('react')
const { act } = React

const now = Date.now()
const external = (id: string, networkId: string, chainId: string, address: string, label: string) =>
  ({ id, walletId: 'w', deviceId: 'dev-1', kind: 'external', networkId, chainId, address, label, savedAt: now, createdAt: now, updatedAt: now })
const entries = [
  external('btc-friend', 'bip122:000000000019d6689c085ae165831e93', 'bitcoin', 'bc1qfriendfixture00000000000000000000000000', 'Friend BTC'),
  external('eth-friend', 'eip155:1', 'ethereum', '0x1111111111111111111111111111111111111111', 'Friend ETH'),
]

const listeners = new Map<string, Set<() => void>>()
let read: () => Promise<any[]> = async () => { throw new Error('Local directory unavailable') }
let balanceCalls = 0
const emit = (name: string) => listeners.get(name)?.forEach(fn => { fn() })
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string) => {
    if (method === 'listAddressBook') return read()
    if (method === 'getAppSettings') return {}
    if (method === 'getBalances') { balanceCalls++; return new Promise(() => {}) }
    throw new Error('Unexpected RPC ' + method)
  },
  onRpcMessage: (name: string, cb: () => void) => {
    const group = listeners.get(name) ?? new Set()
    listeners.set(name, group); group.add(cb)
    return () => group.delete(cb)
  },
}))
mock.module('../../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => ({ state: 'ready', isEmulator: true, deviceId: 'dev-1', firmwareVersion: '7.17.0' }) }))

const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
const i18n = (await import('../../src/mainview/i18n')).default
const { AddressBookView } = await import('../../src/mainview/components/AddressBookView')
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)

try {
  await act(async () => { await i18n.changeLanguage('en') })
  await act(async () => root.render(<ChakraProvider value={defaultSystem}><AddressBookView /></ChakraProvider>))
  expect(container.querySelector('[role=alert]')?.textContent).toContain('load the address book')
  expect(balanceCalls).toBe(0)
  read = async () => entries
  const retry = container.querySelector('[role=alert] button') as HTMLButtonElement
  await act(async () => retry.click())
  expect(container.textContent).toContain('Friend ETH')
  expect(container.querySelector('[role=alert]')).toBeNull()
  read = async () => { throw new Error('Stalled read') }
  await act(async () => emit('addressbook-changed'))
  expect(container.textContent).toContain('Friend ETH')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('Showing saved results')
  let finish!: (rows: any[]) => void
  read = () => new Promise(resolve => { finish = resolve })
  await act(async () => emit('addressbook-changed'))
  expect(container.textContent).toContain('Friend ETH')
  read = async () => []
  await act(async () => emit('wallet-data-purged'))
  await act(async () => finish(entries))
  expect(container.textContent).not.toContain('Friend ETH')
  expect(container.textContent).not.toContain('Loading your wallet addresses')
  expect(container.querySelector('[role=status]')).toBeNull()
  expect(balanceCalls).toBe(0)
  await act(async () => root.unmount())
  expect([...listeners.values()].every(g => g.size === 0)).toBe(true)
  console.log('BOOK_LOCAL_OK')
} finally { container.remove(); dom.window.close() }
