/** The actual REST router with in-memory clients, RPC responses and a
 * synthetic signing fixture. No listener, pairing store, USB or broadcast. */
import { afterEach, expect, mock, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import bs58 from 'bs58'

mock.module('electrobun/main/utils', () => ({ paths: {} }))
mock.module('electrobun/main', () => ({ Utils: { paths: {} } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: {} } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: class {} }))
mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), { getDeviceList: () => [] }) }))
mock.module('node-hid', () => ({ devices: () => [], HID: class {} }))

const originalFetch = globalThis.fetch
const dlopen = process.dlopen
async function loadRouter() {
  globalThis.fetch = (() => { throw new Error('No network in REST fixture') }) as unknown as typeof fetch
  process.dlopen = (() => { throw new Error('No native modules in REST fixture') }) as typeof process.dlopen
  try {
    return await import('../src/bun/rest-api')
  } finally {
    process.dlopen = dlopen
    globalThis.fetch = originalFetch
  }
}
const { startRestApi } = await loadRouter()
const { AuthStore } = await import('../src/bun/auth')
afterEach(() => { globalThis.fetch = originalFetch })

const SUPPORT = '/solana/two-step'
const PREPARE = SUPPORT + '/prepare'
const SIGN = '/solana/sign-transfer-two-step'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const payer = Uint8Array.from(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'))
const owner = bs58.encode(payer), recipient = bs58.encode(new Uint8Array(32).fill(8))
const message = (hash: number) => Buffer.concat([
  Uint8Array.of(1, 0, 1, 3), payer, bs58.decode(recipient), new Uint8Array(32), new Uint8Array(32).fill(hash),
  Uint8Array.of(1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
])
const fingerprint = (hash: number) => createHash('sha256').update(Uint8Array.from(message(hash))).digest('hex')
const transfer = {
  owner, recipient, lamports: '1', address_n: [0x8000002c, 0x800001f5, 0x80000000, 0x80000000],
  raw_tx: Buffer.concat([Uint8Array.of(1), new Uint8Array(64), Uint8Array.from(message(7))]).toString('base64'),
}
const lifetime = { blockhash: bs58.encode(new Uint8Array(32).fill(9)), lastValidBlockHeight: 250, minContextSlot: 101 }

function fixture(overlay = true) {
  const history: string[] = []
  const approvals: any[] = [], audit: any[] = [], rpc: string[] = []
  const state = { approved: true, epoch: 1, signer: owner, capabilities: [36], refresh: true, onApprove: () => {} }
  let slot = 100
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body))
    rpc.push(method)
    const result = (value: unknown) => Response.json({ result: value })
    switch (method) {
      case 'getGenesisHash': return result('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')
      case 'getFeeForMessage': return result({ context: { slot }, value: 5000 })
      case 'simulateTransaction':
        if (params[1].replaceRecentBlockhash !== false) throw new Error('Unexpected RPC blockhash substitution')
        return result({ context: { slot }, value: {
          err: null, preBalances: [20000, 0, 1], postBalances: [14999, 1, 1],
          preTokenBalances: [], postTokenBalances: [], innerInstructions: [], logs: [],
        } })
      case 'getLatestBlockhash':
        slot = lifetime.minContextSlot
        return result({ context: { slot }, value: lifetime })
      case 'getBlockHeight': return result(150)
      case 'isBlockhashValid': return result({ context: { slot }, value: true })
      default: throw new Error('Unexpected RPC method ' + method)
    }
  }) as unknown as typeof fetch

  const engine: any = Object.assign(new EventEmitter(), {
    isLocked: false, isPassphraseWallet: true, isEmulator: false, currentSeedEthAddress: 'synthetic',
    getDeviceState: () => ({ state: 'ready', activeTransport: 'hid', firmwareVersion: '7.18.0', deviceId: 'fixture', capabilities: state.capabilities }),
    getCachedFeaturesSnapshot: () => undefined,
    acquireDeviceOperation: async () => { history.push('acquire'); return () => { history.push('release') } },
    wallet: {
      transport: {},
      solanaGetAddress: async ({ addressNList }: any) => {
        history.push('derive')
        expect(addressNList).toEqual(transfer.address_n)
        return state.signer
      },
      solanaSignTx: async () => { history.push('unexpected legacy signing'); throw new Error('No fallback') },
      solanaSignTxTwoStep: async (initial: any, _genesis: Uint8Array, refresh: () => Promise<any>) => {
        history.push('start')
        expect(initial.rawTx).toBe(message(7).toString('base64'))
        if (!state.refresh) throw new Error('Synthetic device refusal')
        const next = await refresh()
        expect(next.rawTx).toBe(message(9).toString('base64'))
        history.push('finish')
        return { signature: Uint8Array.from(sign(null, Uint8Array.from(message(9)), privateKey)) }
      },
    },
  })
  // Exercise AuthStore's real bearer parsing and requirement, with no DB.
  const clients = new Map(['first', 'second'].map(name => [name, { info: { name } }]))
  const auth = Object.assign(Object.create(AuthStore.prototype), {
    validate: (name: string) => clients.get(name), rejectionReason: () => 'Unknown client',
  })
  const callbacks: any = {
    getSessionEpoch: () => state.epoch,
    onApiLog: (entry: unknown) => audit.push(entry),
    onSigningDismissed: () => { history.push('dismiss') },
    ...(overlay ? { onSigningRequest: async (info: any) => {
      history.push('approve')
      approvals.push(info)
      state.onApprove()
      return { approved: state.approved }
    } } : {}),
  }
  const server = { port: 0, hostname: '127.0.0.1', timeout() {}, stop() {}, requestIP: () => ({ address: '127.0.0.1' }) }
  const serve = Bun.serve
  let route!: (req: Request, server: unknown) => Promise<Response>
  Bun.serve = ((config: any) => { route = config.fetch; return server }) as unknown as typeof Bun.serve
  try { startRestApi(engine, auth, 0, callbacks, '127.0.0.1') } finally { Bun.serve = serve }
  async function request(path: string, body?: unknown, client = 'first') {
    const input = new Request('http://127.0.0.1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Host: '127.0.0.1', 'Content-Type': 'application/json', ...(client ? { Authorization: 'Bearer ' + client } : {}) },
      body: JSON.stringify(body),
    })
    const response = await route(input, server)
    return { status: response.status, data: await response.json() as any, cache: response.headers.get('cache-control') }
  }
  async function prepare() {
    const { status, data } = await request(PREPARE, transfer)
    expect(status).toBe(200)
    expect(data.clearSignReport.transactionFingerprint).toBe(fingerprint(7))
    expect(data.clearSignReport.simulation.fee).toEqual({ asset: 'SOL', amount: '5000' })
    expect(data.reviewId).toBeString()
    return { reviewId: data.reviewId }
  }
  return { request, prepare, state, history, approvals, audit, rpc, clients, engine }
}

test('all three routes authenticate before RPC, approval or device access', async () => {
  const f = fixture()
  for (const name of ['', 'invalid']) {
    expect((await f.request(SUPPORT, undefined, name)).status).toBe(401)
    expect((await f.request(PREPARE, transfer, name)).status).toBe(401)
    expect((await f.request(SIGN, { reviewId: 'missing' }, name)).status).toBe(401)
  }
  expect(f.history).toEqual([])
  expect(f.rpc).toEqual([])
})

test('discovery and preparation are read-only and reject altered payment terms', async () => {
  const f = fixture()
  const support = await f.request(SUPPORT)
  expect(support.cache).toBe('no-store')
  expect(support.data).toEqual({ version: 1, available: true, capability: 36, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' })
  for (const extra of [{ lamports: '2' }, { recipient: owner }, { refresh: true }, { raw_tx: 'AQ==' }]) {
    expect((await f.request(PREPARE, { ...transfer, ...extra })).status).toBe(400)
  }
  expect(f.rpc).toEqual([])
  await f.prepare()
  expect(f.history).toEqual([])
})

test('each review is paired-client scoped and signs exactly once after the native transfer preview', async () => {
  const f = fixture()
  const claim = await f.prepare()
  expect((await f.request(SIGN, {})).status).toBe(400)
  expect((await f.request(SIGN, { ...claim, raw_tx: transfer.raw_tx })).status).toBe(409)
  expect((await f.request(SIGN, claim, 'second')).status).toBe(409)
  expect(f.history).toEqual([])
  const { status, data } = await f.request(SIGN, claim)
  expect(status).toBe(200)
  expect(f.approvals).toHaveLength(1)
  expect(f.approvals[0]).toMatchObject({
    method: SIGN, chain: 'solana', from: owner, to: recipient, value: '1 lamports',
    clearSignReport: { transactionFingerprint: fingerprint(7) },
  })
  expect(f.approvals[0].solanaDecoded.instructions).toHaveLength(1)
  expect(f.history).toEqual(['acquire', 'derive', 'approve', 'derive', 'start', 'finish', 'dismiss', 'release'])
  expect(data.originalFingerprint).toBe(fingerprint(7))
  expect(data.clearSignReport.transactionFingerprint).toBe(fingerprint(9))
  expect(data.lifetime).toEqual(lifetime)
  expect(Buffer.from(data.serializedTx, 'base64').subarray(65)).toEqual(message(9))
  expect((await f.request(SIGN, claim)).status).toBe(409)
  expect(f.approvals).toHaveLength(1)
  expect(f.rpc).not.toContain('sendTransaction')
  const serializedLog = JSON.stringify(f.audit)
  for (const hidden of [claim.reviewId, transfer.raw_tx, data.serializedTx]) expect(serializedLog).not.toContain(hidden)
})

test.each(['overlay', 'locked', 'firmware', 'emulator', 'transport'])(
  'unavailable %s support cannot prepare a transfer', async missing => {
    const f = fixture(missing !== 'overlay')
    if (missing === 'locked') f.engine.isLocked = true
    if (missing === 'firmware') f.state.capabilities = [35]
    if (missing === 'emulator') f.engine.isEmulator = true
    if (missing === 'transport') delete f.engine.wallet.solanaSignTxTwoStep
    const discovery = (await f.request(SUPPORT)).data
    expect(discovery.available).toBe(false)
    expect(discovery.reason).toBe(missing === 'locked' ? 'locked' : missing === 'overlay' ? 'not-ready'
      : missing === 'transport' ? 'unavailable' : 'unsupported')
    expect((await f.request(PREPARE, transfer)).status).toBe(409)
    if (missing === 'overlay') expect((await f.request(SIGN, { reviewId: 'unused' })).status).toBe(503)
    expect(f.history).toEqual([])
    expect(f.rpc).toEqual([])
  },
)

test('a different derived signer stops the request before the card', async () => {
  const f = fixture()
  const claim = await f.prepare()
  f.state.signer = recipient
  expect((await f.request(SIGN, claim)).status).toBe(409)
  expect(f.history).toEqual(['acquire', 'derive', 'release'])
})

test.each(['decline', 'session', 'unpaired'])('an approval interrupted by %s cannot sign or replay', async reason => {
  const f = fixture()
  const claim = await f.prepare()
  f.state.onApprove = () => {
    if (reason === 'unpaired') f.clients.delete('first')
    if (reason === 'session') f.state.epoch++
  }
  f.state.approved = reason !== 'decline'
  expect((await f.request(SIGN, claim)).status).toBe(reason === 'unpaired' ? 401 : reason === 'session' ? 409 : 403)
  expect((await f.request(SIGN, claim)).status).toBe(reason === 'unpaired' ? 401 : 409)
  expect(f.history).toEqual(['acquire', 'derive', 'approve', 'dismiss', 'release'])
})

test('concurrent submissions consume one review and produce one approval', async () => {
  const f = fixture()
  const claim = await f.prepare()
  const replies = await Promise.all([f.request(SIGN, claim), f.request(SIGN, claim)])
  expect(replies.map(r => r.status).sort()).toEqual([200, 409])
  expect(f.approvals).toHaveLength(1)
  expect(f.history.filter(event => event === 'finish')).toHaveLength(1)
})

test('a refused review never falls back to the ordinary signer or returns signed bytes', async () => {
  const f = fixture()
  const claim = await f.prepare()
  f.state.refresh = false
  const result = await f.request(SIGN, claim)
  expect(result.status).toBeGreaterThanOrEqual(400)
  expect(result.data.serializedTx).toBeUndefined()
  expect((await f.request(SIGN, claim)).status).toBe(409)
  expect(f.history).toEqual(['acquire', 'derive', 'approve', 'derive', 'start', 'dismiss', 'release'])
})
