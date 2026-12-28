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
let ensCalls = 0
const saved: any[] = []
let device = { state: 'ready' as const, isHiddenWallet: false, deviceId: 'dev-1', firmwareVersion: '7.17.0', firmwareVariant: 'KeepKey' }
const emit = (name: string) => listeners.get(name)?.forEach(fn => { fn() })
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: any) => {
    if (method === 'addAddressBook') { saved.push(params); return { ...entries[0], ...params } }
    if (method === 'matchAddress') return null
    if (method === 'resolveAddressBookEns') { ensCalls++; throw new Error('No ENS in Bitcoin-only mode') }
    if (method === 'listAddressBook') return read()
    if (method === 'getAddressBookHistory') return []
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

const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
const i18n = (await import('../../src/mainview/i18n')).default
const { AddressBookView } = await import('../../src/mainview/components/AddressBookView')
const { AddressBookPicker } = await import('../../src/mainview/components/AddressBookPicker')
const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)

const render = async () => {
  await act(async () => root.render(<ChakraProvider value={defaultSystem}><AddressBookView deviceState={device} /></ChakraProvider>))
}
const click = async (element?: Element | null) => {
  if (!element) throw new Error('Expected a clickable element')
  await act(async () => (element as HTMLElement).click())
}
const buttons = (root: Element, text: string) => Array.from(root.querySelectorAll('button')).filter(b => b.textContent?.trim() === text)
const type = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { setter.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
}
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')
try {
  await act(async () => { await i18n.changeLanguage('en') })
  await render()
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
  // A genuine empty state offers one next step without unused controls.
  expect(container.textContent).toContain('No saved recipients')
  expect(container.textContent).toContain('Save an address here')
  expect(container.textContent).toContain('open Receive')
  expect(container.textContent).not.toContain('Choose a KeepKey')
  expect(container.textContent).not.toMatch(/Vaults \(0\)|Enable ClearSign|Certify contacts/)
  expect(container.querySelector('input')).toBeNull()
  expect(buttons(container, 'Add Address')).toHaveLength(1)
  await click(buttons(container, 'Add Address')[0])
  const network = dialog()!.querySelector('button')!
  expect(network.textContent).toContain('Select a network')
  await click(network)
  await click([...dialog()!.querySelectorAll('button')].find(b => b.textContent?.includes('Ethereum')))
  const oldInput = dialog()!.querySelector('input')!
  await type(oldInput, 'old-key.eth')

  // Retire the old dialog before rendering a new device. A stale ENS action cannot win.
  device = { ...device, deviceId: 'dev-2', firmwareVariant: 'KeepKeyBTC' }
  await render()
  expect(dialog()).toBeNull()
  const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
  for (const variant of ['KeepKeyBTC', 'EmulatorBTC']) {
    device = { ...device, firmwareVariant: variant }
    await render()
    await click(buttons(container, 'Add Address')[0])
    const modal = dialog()!
    expect(modal.textContent).toContain('Bitcoin')
    expect(modal.textContent).not.toMatch(/Select a network|Ethereum|co-signer|ENS/)
    expect([...modal.querySelectorAll('button')].some(button => button.textContent?.includes('BTC'))).toBe(false)
    const field = modal.querySelector<HTMLInputElement>('input')!
    expect(field.placeholder).toContain('BTC')
    expect(field.value).toBe('')
    const save = buttons(modal, 'Add Address')[0]
    await type(field, entries[1].address)
    expect(save.disabled).toBe(true)
    await type(field, 'alice.eth')
    expect(save.disabled).toBe(true)
    await type(field, address)
    expect(save.disabled).toBe(false)
    await click(save)
    expect(saved.at(-1)).toMatchObject({ address, networkId: entries[0].networkId })
    expect(dialog()).toBeNull()
  }
  expect(ensCalls).toBe(0)
  expect(saved.length).toBe(2)
  read = async () => entries
  await act(async () => emit('addressbook-changed'))
  expect(container.textContent).toContain('Friend BTC')
  expect(container.textContent).not.toContain('Friend ETH')

  // Filtered-out, failed and genuinely empty lists are distinct. Returning to
  // the multi-chain device must bring back its contacts and network picker.
  await type(container.querySelector('input')!, 'nothing matches')
  expect(container.textContent).toContain('No addresses match')
  expect(container.querySelector('input')).not.toBeNull()
  device = { ...device, deviceId: 'dev-1', firmwareVariant: 'KeepKey' }
  await render()
  expect(container.textContent).toContain('Friend ETH')
  await click(buttons(container, 'Add Address')[0])
  expect(dialog()?.textContent).toContain('Select a network')
  await click(buttons(dialog()!, 'Cancel')[0])

  // Seeing your own device is useful, but it is not a saved recipient.
  const ownBtc = { ...entries[0], id: 'my-btc', address: 'xpub' + '1'.repeat(107), deviceLabel: 'Desk Key', kind: 'own', label: 'My BTC' }
  read = async () => [ownBtc]
  await act(async () => emit('addressbook-changed'))
  expect(container.textContent).toContain('open Receive')
  expect(container.textContent).toContain('No saved recipients')
  expect(container.querySelector('input')).toBeNull()
  await click(buttons(container, 'Desk Key')[0])
  expect(container.textContent).toContain('My BTC')
  expect(container.textContent).not.toContain('No saved recipients')
  expect(container.textContent).toContain('Extended Public Key')
  expect(container.textContent).not.toContain(ownBtc.address)
  expect(container.querySelector('[aria-label="Copy address"]')).toBeNull()
  await click(container.querySelector('button[aria-expanded=false]'))
  expect(container.textContent).toContain('open Receive')
  expect(container.textContent).toContain(ownBtc.address)
  expect(container.querySelector('[aria-label="Copy extended public key"]')).not.toBeNull()
  await type(container.querySelector('input')!, 'no result')
  await click(buttons(container, 'Saved recipients')[0])
  read = async () => [ownBtc, { ...entries[1], kind: 'own', deviceLabel: 'Desk Key', label: 'My ETH' }]
  await act(async () => emit('addressbook-changed'))
  expect(container.textContent).toContain('Choose a KeepKey above')
  await click(buttons(container, 'Desk Key')[0])
  expect(container.querySelector('input')!.value).toBe('')

  // The Send picker must distinguish failed reads, no sendable addresses,
  // and a search with no matches. An account xpub is never a payee.
  let closes = 0
  const selected: string[] = []
  const picker = async (networkId = entries[0].networkId) => {
    await act(async () => root.render(<ChakraProvider value={defaultSystem}>
      <AddressBookPicker networkId={networkId} chainFamily={networkId === entries[0].networkId ? 'utxo' : 'evm'}
        onSelect={e => selected.push(e.address)} onClose={() => { closes++ }} />
    </ChakraProvider>))
  }
  read = async () => { throw new Error('Directory read timed out') }
  await picker()
  expect(dialog()!.querySelector('[role=alert]')?.textContent).toContain('load the address book')
  expect(dialog()!.textContent).not.toContain('No addresses')
  read = async () => [ownBtc, entries[1]]
  await click(buttons(dialog()!, 'Retry')[0])
  expect(dialog()!.textContent).toContain('No addresses available for this network')
  expect(dialog()!.textContent).toContain('Enter an address manually')
  expect(dialog()!.textContent).not.toMatch(/xpub|Friend ETH|No addresses match/)
  expect(dialog()!.querySelector('input')).toBeNull()
  await click(dialog()!.querySelector('button[aria-label="Close"]'))
  expect(closes).toBe(1)
  read = async () => entries
  await act(async () => emit('addressbook-changed'))
  expect(dialog()!.textContent).toContain('Friend BTC')
  expect(dialog()!.textContent).not.toContain('Friend ETH')
  await type(dialog()!.querySelector('input')!, 'none')
  expect(dialog()!.textContent).toContain('No addresses match')
  expect(dialog()!.textContent).not.toContain('Enter an address manually')
  read = () => new Promise(resolve => { finish = resolve })
  await act(async () => emit('addressbook-changed'))
  read = async () => entries
  await picker(entries[1].networkId)
  await act(async () => finish([entries[0]]))
  expect(dialog()!.textContent).toContain('Friend ETH')
  expect(dialog()!.textContent).not.toContain('Friend BTC')
  expect(dialog()!.querySelector('input')!.value).toBe('')
  await click([...dialog()!.querySelectorAll('button')].find(b => b.textContent?.includes('Friend ETH')))
  expect(selected).toEqual([entries[1].address])
  await act(async () => { dialog()!.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(closes).toBe(2)
  await act(async () => root.unmount())
  expect([...listeners.values()].every(g => g.size === 0)).toBe(true)
  console.log('BOOK_LOCAL_OK')
} finally { container.remove(); dom.window.close() }
