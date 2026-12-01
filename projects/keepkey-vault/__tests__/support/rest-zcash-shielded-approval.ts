/** Drive the real REST router for the Zcash shielded send/shield/deshield routes
 *  with no listener, device, sidecar, or network (Audit v9 V9-2). */
import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = mkdtempSync(join(tmpdir(), 'rest-zcash-shielded-approval-'))
mock.module('electrobun/main/utils', () => ({ paths: { userData: profile } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: profile } } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: class {} }))
mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), { getDeviceList: () => [] }) }))
mock.module('node-hid', () => ({ devices: () => [], HID: class {} }))
process.dlopen = (() => { throw new Error('Native addons are forbidden in this fixture') }) as typeof process.dlopen
globalThis.fetch = (() => { throw new Error('Network requests are forbidden in this fixture') }) as typeof fetch

// Every step past the approval gate is counted, never run for real.
const handler = { fvk: 0, sends: 0, shields: 0, deshields: 0 }
const TXID = 'ab'.repeat(32)
const shieldedModule = '../../src/bun/txbuilder/zcash-shielded'
const realShielded = await import(shieldedModule)
mock.module(shieldedModule, () => ({ ...realShielded,
  ensureFvkLoaded: async () => { handler.fvk++ },
  sendShielded: async () => { handler.sends++; return { txid: TXID, txids: [TXID] } },
}))
const shieldModule = '../../src/bun/txbuilder/zcash-shield'
const realShield = await import(shieldModule)
mock.module(shieldModule, () => ({ ...realShield,
  shieldZec: async () => { handler.shields++; return { txid: TXID, txids: [TXID] } },
}))
const deshieldModule = '../../src/bun/txbuilder/zcash-deshield'
const realDeshield = await import(deshieldModule)
mock.module(deshieldModule, () => ({ ...realDeshield,
  deshieldZec: async () => { handler.deshields++; return { txid: TXID, txids: [TXID] } },
}))

const Utils = await import('electrobun/main/utils')
if (Utils.paths.userData !== profile) throw new Error('The REST fixture must use only its disposable profile')
const db = await import('../../src/bun/db')
const { AuthStore } = await import('../../src/bun/auth')
const { startRestApi } = await import('../../src/bun/rest-api')
db.initDb()

type Options = { approve?: boolean; authenticated?: boolean; privacy?: boolean; firmwareVersion?: string }
async function request(path: string, body: unknown, options: Options = {}) {
  db.setSetting('zcash_privacy_enabled', options.privacy === false ? '0' : '1')
  for (const key of Object.keys(handler) as (keyof typeof handler)[]) handler[key] = 0
  const counts = { approvals: 0, preSendGates: 0 }
  let shown: any
  const logs: any[] = []
  const engine: any = Object.assign(new EventEmitter(), {
    wallet: {}, isEmulator: false, isPassphraseWallet: false,
    isSyncing: false, wipeInProgress: false, wipeOnReconnect: false,
    getDeviceState: () => ({ state: 'ready', deviceId: 'zcash-fixture', firmwareVersion: options.firmwareVersion ?? '7.17.0', capabilities: [] }),
    acquireDeviceOperation: async () => () => {},
  })
  Object.defineProperty(engine, 'isLocked', { get: () => false })
  const auth = new AuthStore()
  const apiKey = auth.pair({ name: 'zcash-fixture', url: 'https://synthetic.invalid', imageUrl: '' })
  let route: ((req: Request, server: any) => Response | Promise<Response>) | undefined
  const fakeServer = { hostname: '127.0.0.1', port: 0, timeout() {}, requestIP: () => ({ address: '127.0.0.1' }), stop() {}, upgrade() { throw new Error('No websocket fixture') } }
  const serve = Bun.serve
  let server: ReturnType<typeof startRestApi>
  Bun.serve = ((configuration: any) => { if (route) throw new Error('Unexpected listener'); route = configuration.fetch; return fakeServer }) as typeof Bun.serve
  try {
    server = startRestApi(engine, auth, 0, {
      onApiLog: (entry: any) => { logs.push(entry) }, getSessionEpoch: () => 0,
      onSigningRequest: async (info: any) => { counts.approvals++; shown = info; return { approved: options.approve === true } },
      onSigningDismissed() {},
      zcashPreSendGate: async () => { counts.preSendGates++ },
      getPioneer: async () => ({}),
    } as any, '127.0.0.1')
  } finally { Bun.serve = serve }
  try {
    const input = new Request('http://127.0.0.1:1646' + path, {
      method: 'POST', headers: { Host: '127.0.0.1:1646', 'Content-Type': 'application/json', ...(options.authenticated === false ? {} : { Authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify(body),
    })
    const response = await route!(input, fakeServer)
    const activity = logs.filter(entry => entry.activityType).map(({ chain, activityType, txid, responseBody }) => ({ chain, activityType, txid, value: responseBody?.value, to: responseBody?.to }))
    return { status: response.status, data: JSON.parse(await response.text()), counts, handler: { ...handler }, activity,
      shown: shown && { chain: shown.chain, from: shown.from, to: shown.to, value: shown.value, data: shown.data } }
  } finally { server!.stop() }
}

const UA = 'u1' + 'q'.repeat(210)
const TADDR = 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU'
try {
  const results: Record<string, unknown> = {}
  results['send-rejected'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1_000_000, memo: 'thanks for lunch' })
  results['send-no-memo'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1 })
  results['deshield-rejected'] = await request('/api/zcash/shielded/deshield', { recipient: TADDR, amount: 150_000_000 })
  results['shield-rejected'] = await request('/api/zcash/shielded/shield', { amount: 12_345 })
  results['send-approved'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1_000_000 }, { approve: true })
  results['shield-approved'] = await request('/api/zcash/shielded/shield', { amount: 12_345 }, { approve: true })
  results['deshield-approved'] = await request('/api/zcash/shielded/deshield', { recipient: TADDR, amount: 150_000_000 }, { approve: true })
  results['send-empty-probe'] = await request('/api/zcash/shielded/send', {})
  results['shield-empty-probe'] = await request('/api/zcash/shielded/shield', {})
  results['send-unauthenticated'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1 }, { authenticated: false })
  results['send-privacy-disabled'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1 }, { privacy: false })
  results['send-old-firmware'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 1 }, { firmwareVersion: '7.16.0' })
  results['send-fractional-amount'] = await request('/api/zcash/shielded/send', { recipient: UA, amount: 0.5 })
  results['deshield-no-recipient'] = await request('/api/zcash/shielded/deshield', { amount: 5 })
  results['shield-other-account'] = await request('/api/zcash/shielded/shield', { amount: 5, account: 1 })
  console.log(JSON.stringify(results))
} finally { db.closeDb(); rmSync(profile, { recursive: true, force: true }) }
process.exit(0)
