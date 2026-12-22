// Run separately. Uses the actual builder and relay with a deliberately stale
// ListUnspent response. No signing keys, device or live provider.
import { expect, mock, test } from 'bun:test'
import { hex } from '@scure/base'
import { RawTx } from '@scure/btc-signer'
import { CHAINS } from '../src/shared/chains'
import { ZCASH_V6_VERSION_GROUP_ID } from '../src/shared/zcash-nu7'
import { createPendingUtxos, pendingUtxos } from '../src/bun/txbuilder/pending-utxos'
import { UNSEEN_GIVE_UP_MS } from '../src/bun/tx-watch'

const paths = { userData: process.cwd() }
mock.module('electrobun/main', () => ({ Utils: { paths } }))
mock.module('electrobun/main/utils', () => ({ paths }))
mock.module('../src/bun/pioneer', () => ({
  getPioneerApiBase: () => 'https://fixture.invalid',
  getPioneer: async () => { throw Error('offline') },
  getQueryKey: () => 'fixture',
}))
const { buildUtxoTx, estimateUtxoFee } = await import('../src/bun/txbuilder/utxo')
const { broadcastTx, signTx } = await import('../src/bun/txbuilder/index')
const { broadcastBtcTx } = await import('../src/bun/btc-backend')
const ltc = CHAINS.find(c => c.id === 'litecoin')!
const btc = CHAINS.find(c => c.id === 'bitcoin')!
const zec = CHAINS.find(c => c.id === 'zcash')!
const network = ltc.networkId
const h = 0x80000000
const params = {
  xpub: 'fixture-ltc', accountPath: [h + 84, h + 2, h], scriptTypeOverride: 'p2wpkh',
  to: 'ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9', amount: '0.10',
}
const coin = (n: number, vout = 0) => ({
  // Non-palindromic bytes catch a wrong wire/display txid byte order.
  txid: 'ae'.repeat(31) + n.toString(16).padStart(2, '0'), vout, value: '100000000',
  path: "m/84'/2'/0'/0/" + n, confirmations: 12, scriptType: 'p2wpkh',
})
type Coin = ReturnType<typeof coin>
const accepted = 'ab'.repeat(32)
const success = async () => ({ txid: accepted })
const provider = (coins: Coin[]) => ({
  ListUnspent: async () => ({ data: coins.map(u => ({ ...u })) }),
  GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 3 } }),
  GetPubkeyInfo: async () => ({ data: { tokens: [] } }),
  Broadcast: mock(async () => ({ data: { success: true, txid: accepted } })),
})
function serialize(coins: Coin[], witness = true) {
  return hex.encode(RawTx.encode({
    version: 2, lockTime: 0, segwitFlag: witness,
    inputs: coins.map(c => ({
      txid: hex.decode(c.txid), index: c.vout, finalScriptSig: new Uint8Array(), sequence: 0xffffffff,
    })),
    outputs: [{ amount: 10000000n, script: hex.decode('0014' + '22'.repeat(20)) }],
    witnesses: witness ? coins.map(() => [Uint8Array.of(1)]) : undefined,
  }))
}

test('KEEPKEY-308 | repeated LTC sends, swap deposits and MAX skip a stale spent output until confirmation', async () => {
  const spent = coin(1, 3), sibling = coin(1, 4)
  const coins = [spent]
  const api = provider(coins)
  const first = await buildUtxoTx(api, ltc, params)
  expect(first.inputs.map(i => i.vout)).toEqual([3])
  const build = (isSwapDeposit: boolean) => buildUtxoTx(api, ltc, { ...params, isSwapDeposit })
  const max = () => estimateUtxoFee(api, ltc, { ...params, isMax: true })
  // A mere preview/build must reserve nothing.
  expect((await build(true)).inputs[0].txid).toBe(spent.txid)
  const sent = await broadcastTx(api, ltc, { serializedTx: serialize([spent]) })
  expect(sent).toEqual({ txid: accepted })
  try {
    await expect(build(false)).rejects.toThrow(/still be confirming/)
    await expect(build(true)).rejects.toThrow(/still be confirming/)
    expect(await max()).toBeNull()
    const btcSignTx = mock(async () => ({}))
    await expect(signTx({ btcSignTx }, ltc, first)).rejects.toThrow(/still be confirming/)
    expect(btcSignTx).not.toHaveBeenCalled()
    coins.push(sibling)
    for (const swap of [false, true]) expect((await build(swap)).inputs.map(i => i.vout)).toEqual([4])
    const net = await max()
    expect(net!.netSat + net!.feeSat).toBe(100000000)
    const other = { ...coin(2), path: "m/84'/2'/1'/0/0" }
    const multi = { ...api, ListUnspent: async ({ xpub }: any) => ({ data: [xpub === 'other' ? other : spent] }) }
    const tx = await buildUtxoTx(multi, ltc, {
      ...params, isMax: true, allXpubs: [
        { xpub: 'fixture-ltc', accountPath: params.accountPath, scriptType: 'p2wpkh' },
        { xpub: 'other', accountPath: [h + 84, h + 2, h + 1], scriptType: 'p2wpkh' },
      ],
    })
    expect(tx.inputs.map(i => i.txid)).toEqual([other.txid])
    expect(api.Broadcast).toHaveBeenCalledTimes(1)
  } finally {
    pendingUtxos.observe(network, [{ txid: accepted.toUpperCase(), confirmations: 1 }])
  }
  coins.pop()
  expect((await build(false)).inputs[0].vout).toBe(spent.vout)
})

test('an explicit Pioneer rejection, including one carrying a txid, releases every input', async () => {
  const coins = [coin(3), coin(4)]
  const api = provider(coins)
  const raw = serialize(coins, false)
  const reject = { ...api, Broadcast: async () => ({ data: { success: false, txid: accepted, error: 'rejected' } }) }
  await expect(broadcastTx(reject, ltc, { serializedTx: raw })).rejects.toThrow(/rejected/)
  expect((await buildUtxoTx(api, ltc, { ...params, isMax: true })).inputs).toHaveLength(2)
})

test('concurrent requests cannot race the provider, and an explicit rejection releases its reservation', async () => {
  const pending = createPendingUtxos()
  const coins = [coin(5)]
  let fail!: (err: Error) => void
  const result = pending.submit(network, serialize(coins), () =>
    new Promise<{ txid: string }>((_, reject) => { fail = reject }))
  expect(pending.available(network, coins)).toHaveLength(0)
  const relay = mock(success)
  await expect(pending.submit(network, serialize(coins), relay)).rejects.toThrow(/confirming/)
  expect(relay).not.toHaveBeenCalled()
  fail(new Error('Broadcast rejected: transaction invalid'))
  await expect(result).rejects.toThrow(/invalid/)
  expect(pending.available(network, coins)).toEqual(coins)
})

test('a timeout temporarily holds coins, an explicit rejection does not, and restarting starts clean', async () => {
  let now = 0
  const pending = createPendingUtxos(() => now)
  const coins = [coin(6)]
  const relay = (error: unknown) => pending.submit(network, serialize(coins), async () => { throw error })
  for (const err of [new Error('request timed out'), { code: 'ETIMEDOUT' }, { response: { status: 504 } }]) {
    await expect(relay(err)).rejects.toBe(err)
    now += 120_000
    expect(pending.available(network, coins)).toEqual([])
    expect(createPendingUtxos().available(network, coins)).toEqual(coins)
    now += 61_000
    expect(pending.available(network, coins)).toEqual(coins)
  }
  await expect(relay(new Error('Broadcast rejected: script timeout'))).rejects.toThrow(/rejected/)
  expect(pending.available(network, coins)).toEqual(coins)
})

test('a visible unconfirmed send keeps its holds, a disappeared transaction eventually releases them', async () => {
  let now = 0
  const pending = createPendingUtxos(() => now)
  const coins = [coin(7), coin(8, 251)]
  await pending.submit(network, serialize(coins), success)
  expect(createPendingUtxos().available(network, coins)).toEqual(coins)
  expect(pending.available(btc.networkId, coins)).toEqual(coins)
  const upper = coins.map(c => ({ ...c, txid: c.txid.toUpperCase() }))
  pending.observe(btc.networkId, [{ txid: accepted, confirmations: 3 }])
  pending.observe(network, [{ txid: 'cd'.repeat(32), confirmations: 1 }])
  now += UNSEEN_GIVE_UP_MS - 100
  pending.observe(network, [{ txid: accepted, confirmations: 0 }])
  now += 500
  pending.observe(network, [])
  expect(pending.available(network, upper)).toHaveLength(0)
  now += UNSEEN_GIVE_UP_MS
  expect(pending.available(network, upper)).toEqual(upper)
})

test('a rejected replacement cannot release an older pending spend, an accepted one owns the hold', async () => {
  const coins = [coin(9)]
  const pending = createPendingUtxos()
  const raw = serialize(coins)
  await pending.submit(network, raw, success)
  await expect(pending.submit(network, raw, async () => { throw Error('rejected') }, { allowReplacement: true })).rejects.toThrow()
  expect(pending.available(network, coins)).toEqual([])
  const replacement = '11'.repeat(32)
  await pending.submit(network, raw, async () => ({ txid: replacement }), { allowReplacement: true })
  pending.observe(network, [{ txid: accepted, confirmations: 1 }])
  expect(pending.available(network, coins)).toEqual([])
  pending.observe(network, [{ txid: replacement, confirmations: 1 }])
  expect(pending.available(network, coins)).toEqual(coins)
})

test('manual BTC relay marks only its own network and a strict node cannot reselect the spent coin', async () => {
  const coins = [coin(10)]
  const raw = serialize(coins, false)
  const api = provider(coins)
  expect(await broadcastBtcTx(api, btc.networkId, raw)).toBe(accepted)
  try {
    const listUnspent = mock(async () => coins)
    await expect(buildUtxoTx(api, btc, {
      ...params, to: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', accountPath: [h+84,h,h],
      strictBackend: { listUnspent } as any,
    })).rejects.toThrow(/confirming/)
    expect(listUnspent).toHaveBeenCalledTimes(1)
    expect(pendingUtxos.available(network, coins)).toEqual(coins)
  } finally {
    pendingUtxos.observe(btc.networkId, [{ txid: accepted, confirmations: 1 }])
  }
})

test('transparent Zcash v6 outpoints follow the 20-byte header', async () => {
  const coins = [coin(11), coin(12)]
  const header = Buffer.alloc(20)
  header.writeUInt32LE(0x80000006)
  header.writeUInt32LE(ZCASH_V6_VERSION_GROUP_ID, 4)
  const raw = header.toString('hex') + serialize(coins, false).slice(8, -8) + '000000'
  const pending = createPendingUtxos()
  await pending.submit(zec.networkId, raw, success)
  expect(pending.available(zec.networkId, coins)).toEqual([])
  expect(pending.available(network, coins)).toEqual(coins)
})

test('a 504 response with a JSON body is still ambiguous and blocks the next device request', async () => {
  const coins = [coin(13)]
  const api = provider(coins)
  const failed = { ...api, Broadcast: async () => {
    throw { response: { status: 504, body: { message: 'gateway unavailable' } } }
  } }
  await expect(broadcastTx(failed, ltc, { serializedTx: serialize(coins) })).rejects.toThrow(/timed out/)
  await expect(buildUtxoTx(api, ltc, params)).rejects.toThrow(/confirming/)
  expect(api.Broadcast).not.toHaveBeenCalled()
})

test('all ordinary UTXO networks scope their spent outputs independently', async () => {
  const coins = [coin(14, 1)]
  const pending = createPendingUtxos()
  const networks = CHAINS.filter(c => c.chainFamily === 'utxo' && c.id !== 'zcash')
  expect(networks.length).toBeGreaterThanOrEqual(6)
  for (const chain of networks) {
    const raw = serialize(coins, chain.id === 'bitcoin' || chain.id === 'litecoin')
    await pending.submit(chain.networkId, raw, success)
    expect(pending.available(chain.networkId, coins)).toEqual([])
  }
  for (const chain of networks) {
    pending.observe(chain.networkId, [{ txid: accepted, confirmations: 1 }, { txid: accepted, confirmations: 0 }])
    expect(pending.available(chain.networkId, coins)).toEqual(coins)
  }
})

test('foreign relay formats and unacknowledged sends leave no local hold', async () => {
  const pending = createPendingUtxos()
  const coins = [coin(15)]
  const relay = mock(success)
  await expect(pending.submit(network, 'deadbeef', relay)).resolves.toEqual({ txid: accepted })
  expect(relay).toHaveBeenCalledTimes(1)
  await pending.submit(network, serialize(coins), async () => ({ txid: undefined }))
  expect(pending.available(network, coins)).toEqual(coins)
})
