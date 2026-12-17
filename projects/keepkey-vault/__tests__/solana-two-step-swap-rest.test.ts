/** Run separately. Exercise the REST handler and real quote lease in memory.
 * There is no listener, wallet, RPC, signing or broadcast in this fixture. */
import { afterAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSwapQuoteLeases } from '../src/bun/swap-quote-lease'
import { assessSwapRisk } from '../src/shared/swap-risk'
import type { ExecuteSwapParams, SigningRequestInfo, SwapAsset, SwapQuote } from '../src/shared/types'

const dir = mkdtempSync(join(tmpdir(), 'vault-solana-swap-rest-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: class {} }))
mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), { getDeviceList: () => [] }) }))
mock.module('node-hid', () => ({ devices: () => [], HID: class {} }))
const originalFetch = globalThis.fetch
globalThis.fetch = (() => { throw Error('No network in this test') }) as unknown as typeof fetch
const db = await import('../src/bun/db')
const { AuthStore } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')
db.initDb()
afterAll(() => {
  globalThis.fetch = originalFetch
  db.closeDb()
  rmSync(dir, { recursive: true, force: true })
})

const path = '/api/v2/swap/execute-solana-two-step'
type Scenario = 'approved' | 'old' | 'unauthorized' | 'empty' | 'rejected' | 'missing callback' | 'forged' |
  'ethereum' | 'devnet' | 'no capability' | 'emulator' | 'no method' | 'no epoch' | 'expired' |
  'reconnect' | 'transport' | 'wallet' | 'epoch' | 'capability lost' | 'cancelled' | 'during review' | 'refusal'
async function run(scenario: Scenario) {
  let now = 1_000_000, epoch = 7
  const leases = createSwapQuoteLeases(() => now)
  const fromChainId = scenario === 'ethereum' ? 'ethereum' : 'solana'
  const fromCaip = scenario === 'ethereum' ? 'eip155:1/slip44:60' : scenario === 'devnet'
    ? 'solana:devnet/slip44:501' : 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501'
  const input = { fromCaip, toCaip: 'eip155:1/slip44:60', amount: '0.1', fromAddress: 'sender', toAddress: 'payout' }
  const quote: SwapQuote = { expectedOutput: '0.003', minimumOutput: '0.00298', memo: '', inboundAddress: 'deposit',
    fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 60, slippageBps: 100 }
  const risk = assessSwapRisk({ inputAmount: 0.1, expectedAmount: 0.003, minimumAmount: 0.00298,
    fromPriceUsd: 90, toPriceUsd: 3000, sameAssetUnits: false })
  const issued = leases.issue(input, quote, { chainId: fromChainId, decimals: 9 } as SwapAsset,
    { chainId: 'ethereum', decimals: 18 } as SwapAsset, epoch, risk)
  const body = { ...quote, quoteId: issued.quoteId, fromChainId, toChainId: 'ethereum',
    fromCaip, toCaip: input.toCaip, amount: input.amount, allowSolanaTwoStep: true,
    ...(scenario === 'forged' ? { inboundAddress: 'changed' } : {}) }
  const calls: string[] = [], cards: SigningRequestInfo[] = []
  const controller = new AbortController()
  const state = { state: 'ready', firmwareVersion: '7.17.0', activeTransport: 'hid', deviceId: 'fixture',
    capabilities: scenario === 'no capability' ? [33] : [33, 36] }
  const wallet = { transport: {}, solanaSignTxTwoStep: scenario === 'no method' ? undefined : () => { throw Error('Unexpected wallet access') } }
  const engine: any = Object.assign(new EventEmitter(), {
    wallet, isEmulator: scenario === 'emulator', isPassphraseWallet: false, getDeviceState: () => state,
    getCachedFeaturesSnapshot: () => undefined, acquireDeviceOperation: async () => {
      calls.push('lease')
      if (scenario === 'reconnect') wallet.transport = {}
      return () => { calls.push('release') }
    },
  })
  const auth = new AuthStore()
  const token = auth.pair({ name: 'fixture', url: 'https://fixture.invalid', imageUrl: '' })
  const callbacks: any = {
    onApiLog() {}, getSessionEpoch: scenario === 'no epoch' ? undefined : () => epoch,
    validateSwapExecutionHeadless: (p: ExecuteSwapParams) => {
      const lease = leases.claim(p, epoch)
      lease.finish(false)
      return lease.params
    },
    onSigningRequest: scenario === 'missing callback' ? undefined : async (card: SigningRequestInfo) => {
      calls.push('approval')
      cards.push(card)
      if (scenario === 'expired') now += 60_000
      if (scenario === 'transport') state.activeTransport = 'webusb'
      if (scenario === 'wallet') engine.wallet = { ...wallet }
      if (scenario === 'epoch') epoch++
      if (scenario === 'capability lost') state.capabilities = [33]
      if (scenario === 'cancelled') controller.abort()
      return { approved: scenario !== 'rejected' }
    },
    executeSwapHeadless: async () => { calls.push('old'); return { txid: 'old' } },
    executeSolanaSwapHeadless: async (p: ExecuteSwapParams, checkSession: () => void) => {
      const lease = leases.claim(p, epoch)
      let success = false
      try {
        expect(p.solanaNonceMode).toBe('off')
        checkSession()
        lease.beforeSign(epoch)
        calls.push('review')
        if (scenario === 'refusal') throw Error('Device refused review')
        if (scenario === 'during review') wallet.transport = {}
        checkSession()
        success = true
        return { txid: 'reviewed' }
      } finally { lease.finish(success) }
    },
  }
  const server = { hostname: '127.0.0.1', port: 0, timeout() {}, requestIP: () => ({ address: '127.0.0.1' }), stop() {} }
  let route!: (req: Request, server: unknown) => Promise<Response>
  const serve = Bun.serve
  Bun.serve = ((config: any) => { route = config.fetch; return server }) as unknown as typeof Bun.serve
  try { startRestApi(engine, auth, 0, callbacks, '127.0.0.1') } finally { Bun.serve = serve }
  async function post() {
    const request = new Request('http://127.0.0.1' + (scenario === 'old' ? '/api/v2/swap/execute' : path), {
      method: 'POST', signal: controller.signal,
      headers: { Host: '127.0.0.1', 'Content-Type': 'application/json',
        ...(scenario === 'unauthorized' ? {} : { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify(scenario === 'empty' ? {} : body),
    })
    const response = await route(request, server)
    return { status: response.status, body: await response.json() as any }
  }
  return { ...await post(), calls, cards, post }
}

test('the approved route presents canonical terms, holds the device lease and consumes the quote once', async () => {
  const result = await run('approved')
  expect(result.status).toBe(200)
  expect(result.body.data.txid).toBe('reviewed')
  expect(result.cards[0]).toMatchObject({ method: path, chain: 'solana', from: 'sender', to: 'deposit',
    swapOutput: { asset: 'eip155:1/slip44:60', network: 'Ethereum', recipient: 'payout', expectedOutput: '0.003' } })
  expect((await result.post()).status).toBe(409)
  expect(result.calls).toEqual(['lease', 'approval', 'review', 'release'])
})
test('body flags on /execute cannot opt into the new route', async () => {
  const result = await run('old')
  expect(result.status).toBe(200)
  expect(result.calls).toEqual(['lease', 'approval', 'old', 'release'])
})
for (const [scenario, status] of [
  ['unauthorized', 401], ['empty', 400], ['forged', 409], ['ethereum', 400], ['devnet', 400],
  ['no method', 409], ['no capability', 409], ['emulator', 409], ['no epoch', 409], ['missing callback', 503],
] as const) test(scenario + ' cannot reach the device lease or approval', async () => {
  const result = await run(scenario)
  expect(result.status).toBe(status)
  expect(result.calls).toEqual([])
})
test('transport identity changed while acquiring the lease', async () => {
  const result = await run('reconnect')
  expect(result.status).toBe(409)
  expect(result.calls).toEqual(['lease', 'release'])
})
for (const [scenario, status] of [
  ['rejected', 403], ['cancelled', 499], ['epoch', 409], ['wallet', 409], ['capability lost', 409],
  ['transport', 409], ['expired', 502],
] as const) test(scenario + ' during approval cannot reach signing', async () => {
  const result = await run(scenario)
  expect(result.status).toBe(status)
  expect(result.calls).toEqual(['lease', 'approval', 'release'])
})
for (const [scenario, status] of [['refusal', 502], ['during review', 409]] as const) {
  test(scenario + ' is terminal, with no downgrade or replay', async () => {
    const result = await run(scenario)
    expect(result.status).toBe(status)
    expect((await result.post()).status).toBe(409)
    expect(result.calls).toEqual(['lease', 'approval', 'review', 'release'])
  })
}
