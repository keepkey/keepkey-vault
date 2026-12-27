// Firmware before 7.15 ignores two fields without an error: the memo of an XRP payment and the coin of a
// THORChain transfer (it signs RUNE). An app that asks for them is refused before the approval card opens.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-old-firmware-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { startRestApi } = await import('../src/bun/rest-api')
beforeAll(() => { db.initDb() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

async function post(path: string, body: unknown, firmwareVersion: string) {
  let cards = 0
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: false, isLocked: false, wallet: { thorchainGetAddress: async () => 'thor1x' },
    getDeviceState: () => ({ state: 'ready', firmwareVersion, deviceId: 'old-firmware' }), getCachedFeaturesSnapshot: () => undefined,
  })
  const auth: any = { requireAuth: () => ({ name: 'test', url: 'https://wallet.example.invalid' }), extractBearerToken: () => 'test', validate: () => true, getAccount: () => undefined, saveAccount: () => {} }
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test', onSigningDismissed: () => {},
    onSigningRequest: async () => { cards++; return { approved: false } },
  } as any, '127.0.0.1')
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' } })
    return { status: res.status, error: (await res.json() as any).error as string, cards }
  } finally { server.stop(true) }
}
const xrp = (memo: string) => ({ addressNList: [], sequence: '3', lastLedgerSequence: '9', payment: { amount: '25000000', destination: 'rNRPkUnjCMcz4MeSoKiJJ9vkcSnzHfaEzU' },
  tx: { type: 'auth/StdTx', value: { fee: { amount: [{ amount: '1000', denom: 'drop' }], gas: '28000' }, memo, msg: [], signatures: null } } })
const thor = (denom: string, key: 'msgs' | 'msg' = 'msgs') => ({ signerAddress: 'thor1x', signDoc: { account_number: '1', chain_id: 'thorchain-1', sequence: '3', memo: '',
  fee: { amount: [], gas: '500000000' }, [key]: [{ type: 'thorchain/MsgSend', value: { from_address: 'thor1x', to_address: 'thor1y', amount: [{ denom, amount: '100000000' }] } }] } })
const refused = { status: 501, cards: 0 }, asked = { status: 403, cards: 1 }

test('an XRP memo needs 7.15; payments without one are unchanged', async () => {
  const swap = xrp('=:ETH.ETH:0x73d0385F4d8E00C5e6504C6030F47BF6212736A8:1:keep:30')
  const old = await post('/xrp/sign-transaction', swap, '7.14.2')
  expect(old).toMatchObject(refused)
  expect(old.error).toContain('firmware 7.14.2 cannot sign the memo')
  expect(await post('/xrp/sign-transaction', swap, '7.17.0')).toMatchObject(asked)
  expect(await post('/xrp/sign-transaction', xrp(' '), '7.14.2')).toMatchObject(asked)
})
test('a THORChain transfer of another coin than RUNE needs 7.15', async () => {
  // Both endpoints sign the message they are given.
  for (const [end, key] of [['transfer', 'msgs'], ['transfer', 'msg'], ['deposit', 'msgs']] as const) {
    const old = await post('/thorchain/sign-amino-' + end, thor('tcy', key), '7.14.2')
    expect(old).toMatchObject(refused)
    expect(old.error).toContain('firmware 7.14.2 can only sign RUNE')
  }
  expect(await post('/thorchain/sign-amino-transfer', thor('tcy'), '7.17.0')).toMatchObject(asked)
  expect(await post('/thorchain/sign-amino-transfer', thor('rune'), '7.14.2')).toMatchObject(asked)
  // A deposit of TCY names it in `asset`, which 7.14.2 signs correctly.
  const deposit = { ...thor('rune'), signDoc: { ...thor('rune').signDoc, msgs: [{ type: 'thorchain/MsgDeposit', value: { memo: '=:ETH.ETH', signer: 'thor1x', coins: [{ asset: 'THOR.TCY', amount: '1' }] } }] } }
  expect(await post('/thorchain/sign-amino-deposit', deposit, '7.14.2')).toMatchObject(asked)
})
