// Run in isolation. Exercise the real catalog cache and SwapDialog without
// using a wallet, a signing device or a remote server.
import { beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { JSDOM } from 'jsdom'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

const reads: ReturnType<typeof deferred<unknown>>[] = []
const response = (asset: string) => ({ data: { assets: [{ asset }] } })
const pioneer = {
  GetAvailableAssets() {
    const read = deferred<unknown>()
    reads.push(read)
    return read.promise
  },
}
mock.module('../src/bun/pioneer', () => ({
  getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture',
}))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/tmp/vault-swap-assets-test' } }))
const { getSwapAssets, clearSwapCache } = await import('../src/bun/swap')
beforeEach(() => { clearSwapCache(); reads.length = 0 })

test('concurrent catalog reads share a request and an old success cannot overwrite Retry', async () => {
  const first = getSwapAssets()
  const other = getSwapAssets()
  await Promise.resolve()
  expect(reads).toHaveLength(1)
  const retry = getSwapAssets(true)
  await Promise.resolve()
  expect(reads).toHaveLength(2)
  reads[1].resolve(response('ETH.ETH'))
  const fresh = await retry
  expect(fresh.some(a => a.asset === 'ETH.ETH')).toBe(true)
  reads[0].resolve(response('BTC.BTC'))
  expect(await first).toBe(await other)
  expect(await getSwapAssets()).toBe(fresh)
  expect(reads).toHaveLength(2)
})

test('clearing the cache retires the old read and failures release the next attempt', async () => {
  const old = getSwapAssets()
  clearSwapCache()
  const next = getSwapAssets()
  await Promise.resolve()
  reads[0].resolve(response('BTC.BTC'))
  await old
  const joined = getSwapAssets()
  await Promise.resolve()
  expect(reads).toHaveLength(2)
  reads[1].reject(new Error('Request timed out'))
  expect((await Promise.allSettled([next, joined])).map(result => result.status)).toEqual(['rejected', 'rejected'])
  const recovered = getSwapAssets()
  await Promise.resolve()
  reads[2].resolve(response('ETH.ETH'))
  expect((await recovered).some(a => a.asset === 'ETH.ETH')).toBe(true)
})

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const network = mock(async () => { throw new Error('Unexpected network access') })
;(globalThis as any).fetch = network
const calls: Array<{ retry: boolean; timeout: number }> = []
const evm = { evmAddresses: { addresses: [], selectedIndex: 0 }, selectIndex() {} }
mock.module('../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => evm }))
mock.module('../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => ({ firmwareVersion: '7.17.0' }) }))
mock.module('../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: any, timeout: number) => {
    if (method === 'getSwapAssets') {
      calls.push({ retry: !!params?.retry, timeout })
      return getSwapAssets(params?.retry)
    }
    if (method === 'getSwapHealth') return { fetchedAt: Date.now(), integrations: [] }
    if (method === 'getCustomTokens' || method === 'getBalances') return []
    return null
  },
  rpcFire() {},
  onRpcMessage: () => () => {},
}))
const discovery = await import('../src/shared/swap-discovery')
// Accelerate just the slow notice. Keep the actual RPC budget under test.
mock.module('../src/shared/swap-discovery', () => ({ ...discovery, SWAP_ASSET_SLOW_MS: 20 }))
const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../src/mainview/i18n')
const { SwapDialog } = await import('../src/mainview/components/SwapDialog')

async function withDialog(run: (ui: {
  host: HTMLDivElement
  show: (open: boolean) => Promise<void>
  retry: () => HTMLButtonElement | undefined
  ready: () => boolean
}) => Promise<void>) {
  calls.length = 0
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const show = (open: boolean) => act(async () => {
    root.render(<ChakraProvider value={defaultSystem}><SwapDialog open={open} onClose={() => {}} /></ChakraProvider>)
  })
  const retry = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry')
  const ready = () => !!host.querySelector('[data-swap-form]')
  try {
    await show(true)
    await run({ host, show, retry, ready })
    expect(network).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}

test('a slow catalog can recover in place from a single request', () => withDialog(async ({ host, retry, ready }) => {
  expect(calls[0].timeout).toBeGreaterThan(60_000)
  await act(async () => { await Bun.sleep(40) })
  expect(host.textContent).toContain('taking longer')
  expect(retry()).toBeDefined()
  await act(async () => reads[0].resolve(response('ETH.ETH')))
  expect(ready()).toBe(true)
  expect(calls).toHaveLength(1)
}))

test('Retry starts a new read and ignores a late failure', () => withDialog(async ({ retry, ready }) => {
  await act(async () => { await Bun.sleep(40) })
  await act(async () => retry()!.click())
  expect(calls[1].retry).toBe(true)
  await act(async () => reads[1].resolve(response('ETH.ETH')))
  await act(async () => reads[0].reject(new Error('RPC request timed out: getSwapAssets')))
  expect(ready()).toBe(true)
  expect(retry()).toBeUndefined()
}))

test('a failed read shows a localized error and closing retires its retry', () => withDialog(async ({ host, show, retry, ready }) => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  try {
    await act(async () => reads[0].reject(new Error('RPC request timed out: getSwapAssets')))
    expect(host.textContent).toContain('Swap assets are unavailable')
    expect(host.textContent).not.toContain('RPC request')
    await act(async () => retry()!.click())
    await show(false)
    clearSwapCache()
    await show(true)
    expect(calls[2].retry).toBe(false)
    await act(async () => reads[1].resolve(response('BTC.BTC')))
    expect(ready()).toBe(false)
    await act(async () => reads[2].resolve(response('ETH.ETH')))
    expect(ready()).toBe(true)
    expect(log).toHaveBeenCalledTimes(1)
  } finally {
    log.mockRestore()
  }
}))

test('offline mode is distinguished from a server outage', () => withDialog(async ({ host }) => {
  const log = spyOn(console, 'error').mockImplementation(() => {})
  try {
    await act(async () => reads[0].reject(new Error('OFFLINE: network is disabled')))
    expect(host.textContent).toContain('Offline mode on')
    expect(host.textContent).not.toContain('Swap assets are unavailable')
  } finally {
    log.mockRestore()
  }
}))
