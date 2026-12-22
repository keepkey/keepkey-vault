import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fixtures from './fixtures/thorchain/native-deposits.json'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-amino-deposit-compat-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { AuthStore } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')

const API_KEY = 'amino-deposit-compat'
const SHAPESHIFT_ORIGIN = 'https://app.shapeshift.com'
const ADDRESS_PATH = [0x8000002c, 0x800003a3, 0x80000000, 0, 0]
const SIGNED = { signature: 'test-signature', serialized: 'c2lnbmVk' }

beforeAll(() => {
  db.initDb()
  db.storePairing(API_KEY, {
    name: 'ShapeShift', url: SHAPESHIFT_ORIGIN, origin: SHAPESHIFT_ORIGIN, imageUrl: '',
    addedOn: Date.now(), lastUsedOn: Date.now(),
  })
})
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

for (const { method, body } of fixtures.deposits) {
  const legacyRoute = method.replace('deposit', 'desposit')
  const isThorchain = method.startsWith('/thorchain/')
  const memo = isThorchain ? `=:THOR.TCY:${body.signerAddress}:100000` : body.signDoc.memo
  const deposit = body.signDoc.msgs[0]
  // The published SDK supplies an empty fee amount and gas "0" for this request.
  const signDoc = {
    ...body.signDoc,
    account_number: '17',
    sequence: '2',
    fee: { gas: '0', amount: [] },
    memo,
    msgs: [{ ...deposit, value: { ...deposit.value, memo } }],
  }
  const request = { signerAddress: body.signerAddress, signDoc }

  test(`${legacyRoute} has the same authorization, approval and signing as ${method}`, async () => {
    const calls: string[] = []
    let approved = false
    const sign = async (input: unknown) => {
      calls.push('sign')
      expect(input).toMatchObject({ addressNList: ADDRESS_PATH, tx: { memo, msg: signDoc.msgs } })
      return { signatures: [SIGNED.signature], serialized: SIGNED.serialized }
    }
    const engine = Object.assign(new EventEmitter(), {
      isEmulator: false, isPassphraseWallet: false,
      getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.17.0', deviceId: 'amino-deposit-compat' }),
      getCachedFeaturesSnapshot: () => undefined,
      wallet: { [isThorchain ? 'thorchainSignTx' : 'mayachainSignTx']: sign },
    })
    const auth = new AuthStore()
    auth.saveAccount(request.signerAddress, ADDRESS_PATH)
    const server = startRestApi(engine as any, auth, 0, {
      onApiLog: db.insertApiLog, onPairRequest: () => {}, getVersion: () => 'test',
      onSigningRequest: async (info) => {
        calls.push(info.method)
        expect(info.rawRequestBody).toEqual(request)
        return { approved }
      },
      onSigningDismissed: () => {},
    }, '127.0.0.1')
    const post = (path: string, bearer = true, payload: unknown = request) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Origin: SHAPESHIFT_ORIGIN,
          ...(bearer ? { Authorization: `Bearer ${API_KEY}` } : {}),
        },
        body: JSON.stringify(payload),
      })
    try {
      expect((await post(legacyRoute, false)).status).toBe(401)
      expect((await post(legacyRoute, true, {})).status).toBe(400)
      expect(calls).toEqual([])

      expect((await post(legacyRoute)).status).toBe(403)
      expect(calls).toEqual([method])

      approved = true
      for (const route of [legacyRoute, method]) {
        const response = await post(route)
        expect(response.status).toBe(200)
        expect(response.headers.get('access-control-allow-origin')).toBe(SHAPESHIFT_ORIGIN)
        expect(await response.json()).toMatchObject(SIGNED)
        expect(db.findApiLogs({ route, activityType: 'sign' })).toMatchObject([{
          method: 'POST', route, appName: 'ShapeShift', status: 200,
        }])
      }
      expect(calls).toEqual([method, method, 'sign', method, 'sign'])
    } finally { server.stop(true) }
  })
}
