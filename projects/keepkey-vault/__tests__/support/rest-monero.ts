/** Drive the real REST router for the /monero/ routes with no listener, device,
 *  sidecar, or network. The Monero wallet is a counting stand-in. */
import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = mkdtempSync(join(tmpdir(), 'rest-monero-'))
mock.module('electrobun/main/utils', () => ({ paths: { userData: profile } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: profile } } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: class {} }))
mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), { getDeviceList: () => [] }) }))
mock.module('node-hid', () => ({ devices: () => [], HID: class {} }))
process.dlopen = (() => { throw new Error('Native addons are forbidden in this fixture') }) as typeof process.dlopen
globalThis.fetch = (() => { throw new Error('Network requests are forbidden in this fixture') }) as typeof fetch

const Utils = await import('electrobun/main/utils')
if (Utils.paths.userData !== profile) throw new Error('The REST fixture must use only its disposable profile')
const db = await import('../../src/bun/db')
const { AuthStore } = await import('../../src/bun/auth')
const { startRestApi, MONERO_NOT_IN_BUILD } = await import('../../src/bun/rest-api')
const { MoneroError } = await import('../../src/bun/monero-wire')
db.initDb()

// Public-format synthetic addresses (not anyone's wallet).
const RECIPIENT = '4' + 'A'.repeat(94)
const SUBADDRESS = '8' + 'B'.repeat(94)
const REVIEW = { prepareId: 'cd'.repeat(16), max: false, recipient: RECIPIENT, amountAtomic: '1500000000000', feeAtomic: '30000000',
  changeAtomic: '2000000000', totalAtomic: '1500030000000', inputCount: 2,
  outputs: [{ role: 'recipient', address: RECIPIENT, amountAtomic: '1500000000000' }, { role: 'change', address: SUBADDRESS, amountAtomic: '2000000000' }] }

type Options = { monero?: false | { unavailable?: string; prepareFails?: string }; approve?: boolean; authenticated?: boolean; prepareFirst?: boolean }
async function run(name: string, steps: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }>, options: Options = {}) {
  const counts = { acquisitions: 0, approvals: 0, status: 0, addresses: 0, prepares: 0, sends: 0 }
  const shown: any[] = []
  const order: string[] = []
  const monero = options.monero === false ? undefined : {
    unavailable: () => options.monero ? options.monero.unavailable : undefined,
    getStatus: async () => { counts.status++; return { available: true, network: 'mainnet', address: SUBADDRESS, balanceAtomic: '5', unlockedBalanceAtomic: '5' } as any },
    getAddress: async (params: { minor: number }) => { counts.addresses++; return { address: params.minor ? SUBADDRESS : RECIPIENT, minor: params.minor } },
    prepareSend: async () => {
      counts.prepares++
      if (options.monero && options.monero.prepareFails) throw new MoneroError(options.monero.prepareFails)
      return structuredClone(REVIEW) as any
    },
    send: async (params: { prepareId: string }) => { counts.sends++; order.push('send'); if (params.prepareId !== REVIEW.prepareId) throw new Error('wrong prepareId'); return { txid: 'ef'.repeat(32) } },
  }
  const engine: any = Object.assign(new EventEmitter(), {
    wallet: {}, isEmulator: false, isPassphraseWallet: false,
    isSyncing: false, wipeInProgress: false, wipeOnReconnect: false, currentSeedEthAddress: '0x' + '01'.repeat(20),
    getDeviceState: () => ({ state: 'ready', deviceId: name, firmwareVersion: '7.17.0', capabilities: [] }),
    acquireDeviceOperation: async () => { counts.acquisitions++; return () => {} },
  })
  Object.defineProperty(engine, 'isLocked', { get: () => false })
  const auth = new AuthStore()
  const apiKey = auth.pair({ name, url: 'https://synthetic.invalid', imageUrl: '' })
  let route: ((req: Request, server: any) => Response | Promise<Response>) | undefined
  const fakeServer = { hostname: '127.0.0.1', port: 0, timeout() {}, requestIP: () => ({ address: '127.0.0.1' }), stop() {}, upgrade() { throw new Error('No websocket fixture') } }
  const serve = Bun.serve
  let server: ReturnType<typeof startRestApi>
  Bun.serve = ((configuration: any) => { if (route) throw new Error('Unexpected listener'); route = configuration.fetch; return fakeServer }) as typeof Bun.serve
  try {
    server = startRestApi(engine, auth, 0, {
      onApiLog() {}, getSessionEpoch: () => 0,
      onSigningRequest: async (info: any) => { counts.approvals++; order.push('approval'); shown.push({ chain: info.chain, to: info.to, value: info.value, data: info.data }); return { approved: options.approve === true } },
      onSigningDismissed() {},
      ...(monero ? { monero } : {}),
    } as any, '127.0.0.1')
  } finally { Bun.serve = serve }
  const responses: Array<{ status: number; data: any }> = []
  try {
    for (const step of steps) {
      const input = new Request('http://127.0.0.1:1646' + step.path, {
        method: step.method,
        headers: { Host: '127.0.0.1:1646', 'Content-Type': 'application/json', ...(options.authenticated === false ? {} : { Authorization: `Bearer ${apiKey}` }) },
        ...(step.method === 'POST' ? { body: JSON.stringify(step.body ?? {}) } : {}),
      })
      const response = await route!(input, fakeServer)
      responses.push({ status: response.status, data: JSON.parse(await response.text()) })
    }
    return { responses, last: responses.at(-1)!, counts, shown, order }
  } finally { server!.stop() }
}

const prepare = { method: 'POST' as const, path: '/monero/prepare-send', body: { address: RECIPIENT, amountAtomic: '1500000000000' } }
const send = { method: 'POST' as const, path: '/monero/send', body: { prepareId: REVIEW.prepareId } }
const ROUTES = {
  status: { method: 'GET' as const, path: '/monero/status' },
  address: { method: 'POST' as const, path: '/monero/address', body: { minor: 0 } },
  'prepare-send': prepare,
  send,
}

try {
  const results: Record<string, unknown> = {}
  for (const [route, step] of Object.entries(ROUTES)) {
    results[`not-in-build/${route}`] = await run(`not-in-build-${route}`, [step], { monero: false, approve: true })
    results[`turned-off/${route}`] = await run(`turned-off-${route}`, [step], { monero: { unavailable: 'Monero is turned off in KeepKey Desktop Settings' }, approve: true })
    results[`unauthenticated/${route}`] = await run(`unauthenticated-${route}`, [step], { authenticated: false, approve: true })
  }
  results.status = await run('status', [ROUTES.status])
  results.address = await run('address', [{ method: 'POST', path: '/monero/address', body: { minor: 3, showDisplay: false } }])
  results['address-bad-minor'] = await run('address-bad-minor', [{ method: 'POST', path: '/monero/address', body: { minor: -1 } }])
  results.prepare = await run('prepare', [prepare])
  results['prepare-both-amount-and-max'] = await run('prepare-both', [{ ...prepare, body: { address: RECIPIENT, amountAtomic: '1', max: true } }])
  results['prepare-wallet-refuses'] = await run('prepare-refuses', [prepare], { monero: { prepareFails: 'Enter a valid Monero mainnet address' } })
  results.approved = await run('approved', [prepare, send], { approve: true })
  results.denied = await run('denied', [prepare, send], { approve: false })
  results['send-unprepared'] = await run('send-unprepared', [send], { approve: true })
  results['send-twice'] = await run('send-twice', [prepare, send, send], { approve: true })
  results['send-empty-probe'] = await run('send-empty-probe', [prepare, { method: 'POST', path: '/monero/send', body: {} }], { approve: true })
  console.log(JSON.stringify({ results, notInBuild: MONERO_NOT_IN_BUILD }))
} finally { db.closeDb(); rmSync(profile, { recursive: true, force: true }) }
process.exit(0)
