/**
 * Audit v9 V9-15: POST /eth/sign and the Cosmos-family amino routes find the
 * signing key the way /eth/sign-typed-data does: cached account first, then
 * the wallet's first five accounts. An address this wallet cannot derive is
 * refused before the approval card opens, never after the user approved.
 */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-signer-resolution-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { AuthStore } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')

beforeAll(() => { db.initDb() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const H = 0x80000000
// A synthetic wallet: account i of coin type c has the address `<prefix>-<c>-<i>`.
const derived = (prefix: string, addressNList: number[]) => `${prefix}-${addressNList[1] - H}-${addressNList[2] - H}`
const signDoc = { account_number: '1', chain_id: 'x', sequence: '0', msgs: [{ type: 'cosmos-sdk/MsgSend', value: {} }], fee: { amount: [{ denom: 'x', amount: '1' }], gas: '1' } }

async function post(path: string, body: unknown) {
  const state = { approvals: 0, signed: [] as number[][] }
  const getAddress = (prefix: string) => async ({ addressNList }: any) => derived(prefix, addressNList)
  const sign = async (msg: any) => { state.signed.push(msg.addressNList); return { signatures: ['sig'], serialized: 'tx' } }
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: true, isLocked: false,
    getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.17.0', deviceId: 'signer-resolution' }),
    getCachedFeaturesSnapshot: () => undefined,
    wallet: {
      ethGetAddress: async ({ addressNList }: any) => `0x${String(addressNList[2] - H).padStart(40, 'a')}`,
      ethSignMessage: async (msg: any) => { state.signed.push(msg.addressNList); return { address: '0x', signature: '0x01' } },
      cosmosGetAddress: getAddress('cosmos'), osmosisGetAddress: getAddress('osmo'),
      thorchainGetAddress: getAddress('thor'), mayachainGetAddress: getAddress('maya'),
      cosmosSignTx: sign, osmosisSignTx: sign, thorchainSignTx: sign, mayachainSignTx: sign,
    },
  })
  const auth = new AuthStore()
  const apiKey = auth.pair({ name: 'signer test', url: 'https://wallet.example.invalid', imageUrl: '' })
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
    onSigningRequest: async () => { state.approvals++; return { approved: true } },
    onSigningDismissed: () => {},
  } as any, '127.0.0.1')
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as any, ...state }
  } finally { server.stop(true) }
}

test('/eth/sign signs with an own address that was never cached', async () => {
  const r = await post('/eth/sign', { address: `0x${'2'.padStart(40, 'a')}`, message: '0x68656c6c6f' })
  expect(r.status).toBe(200)
  expect(r.approvals).toBe(1)
  expect(r.signed).toEqual([[H + 44, H + 60, H + 2, 0, 0]])
})

test('/eth/sign refuses an address this wallet cannot derive before the card opens', async () => {
  const r = await post('/eth/sign', { address: `0x${'9'.repeat(40)}`, message: '0x68656c6c6f' })
  expect(r.status).toBe(400)
  expect(r.data.error).toContain('Could not find addressNList')
  expect(r.approvals).toBe(0)
  expect(r.signed).toEqual([])
})

test.each([
  ['/cosmos/sign-amino', 'cosmos-118-3', [H + 44, H + 118, H + 3, 0, 0]],
  ['/osmosis/sign-amino-delegate', 'osmo-118-1', [H + 44, H + 118, H + 1, 0, 0]],
  ['/thorchain/sign-amino-transfer', 'thor-931-0', [H + 44, H + 931, H, 0, 0]],
  ['/mayachain/sign-amino-deposit', 'maya-931-4', [H + 44, H + 931, H + 4, 0, 0]],
])('%s signs with own uncached signer %s', async (path, signerAddress, addressNList) => {
  const r = await post(path, { signerAddress, signDoc })
  expect(r.status).toBe(200)
  expect(r.approvals).toBe(1)
  expect(r.signed).toEqual([addressNList])
})

test('a Cosmos signer this wallet cannot derive is refused before the card opens', async () => {
  const r = await post('/cosmos/sign-amino', { signerAddress: 'cosmos-118-7', signDoc })
  expect(r.status).toBe(400)
  expect(r.data.error).toContain('Could not find addressNList')
  expect(r.approvals).toBe(0)
  expect(r.signed).toEqual([])
})
