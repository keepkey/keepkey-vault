/**
 * KEEPKEY-276: the proof rules behind a Bitcoin history amount. Synthetic data only;
 * no device, network or DB.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import {
  exactUtxoTx, ownAddressesFromPubkeyInfo, pioneerBtcFlowSources, resolveBtcFlows, utxoTxFromLookup,
} from '../src/bun/btc-history-flow'
import { makeBlockbookBackend } from '../src/bun/btc-backend/blockbook'

const id = (n: number) => `${n}`.padStart(2, '0').repeat(32)
const token = (name: string, path: string, transfers = 1) => ({ type: 'XPUBAddress', name, path, transfers })
const row = (address: string, value: string | number) => ({ addresses: [address], value: String(value) })
const receive = (n: number) => ({ txid: id(n), vin: [row('fx-ext', 1_000)], vout: [row('fx-own', 900)], fees: '100', valueIn: '1000', value: '900' })
const OWN = new Map([['fx-own', "m/84'/0'/0'/0/0"]])

describe('address list of an xpub', () => {
  const ok = { data: { success: true, data: { usedTokens: 2, tokens: [token('fx-r0', "m/84'/0'/0'/0/0"), token('fx-c0', "m/84'/0'/0'/1/0"), token('fx-r1', "m/84'/0'/0'/0/1", 0)] } } }
  test('change and unused look-ahead addresses are all the wallet\'s', () => {
    expect([...ownAddressesFromPubkeyInfo(ok, "m/84'/0'/0'")!.keys()]).toEqual(['fx-r0', 'fx-c0', 'fx-r1'])
  })
  // The three shapes the real server returns (counts only; addresses are synthetic).
  const answer = (txs: number | undefined, used: number, total: number, usedTokens: number) => ({ data: { success: true, data: {
    ...(txs === undefined ? {} : { txs }), usedTokens,
    tokens: Array.from({ length: total }, (_, i) => token(`fx-${i}`, `m/44'/0'/0'/${i % 2}/${i}`, i < used ? 2 : 0)),
  } } })
  test('the real answers: a never-used xpub, a used one and a little-used account are all complete', () => {
    expect(ownAddressesFromPubkeyInfo(answer(0, 0, 42, 42), "m/44'/0'/0'")?.size).toBe(42)
    expect(ownAddressesFromPubkeyInfo(answer(290, 41, 103, 41), "m/44'/0'/0'")?.size).toBe(103)
    expect(ownAddressesFromPubkeyInfo(answer(4, 1, 42, 1), "m/44'/0'/0'")?.size).toBe(42)
  })
  test('no used address is complete only with txs 0 and the whole look-ahead listed', () => {
    expect(ownAddressesFromPubkeyInfo(answer(3, 0, 42, 42), "m/44'/0'/0'")).toBeNull()
    expect(ownAddressesFromPubkeyInfo(answer(undefined, 0, 42, 42), "m/44'/0'/0'")).toBeNull()
    expect(ownAddressesFromPubkeyInfo(answer(0, 0, 41, 42), "m/44'/0'/0'")).toBeNull()
    expect(ownAddressesFromPubkeyInfo(answer(290, 40, 103, 41), "m/44'/0'/0'")).toBeNull()
  })

  test('a list that may be cut short, or does not belong to the account, proves nothing', () => {
    const data = ok.data.data
    for (const bad of [
      { data: { success: true, data: { ...data, usedTokens: 3 } } },
      { data: { success: true, data: { ...data, totalPages: 2 } } },
      { data: { success: true, data: { ...data, tokens: [...data.tokens, token('fx-x', "m/84'/0'/1'/0/0")] } } },
      { data: { success: true, data: { ...data, tokens: [...data.tokens, { path: "m/84'/0'/0'/0/9", transfers: 1 }] } } },
      { data: { success: false, error: 'busy' } },
      { data: { success: true, data: {} } },
    ]) expect(ownAddressesFromPubkeyInfo(bad, "m/84'/0'/0'")).toBeNull()
  })
})

describe('transaction detail', () => {
  test('exact satoshis with a consistent fee only', () => {
    expect(exactUtxoTx(receive(1), id(1))).not.toBeNull()
    // The fee and valueIn are what the reading is checked against: without them nothing is proven.
    expect(exactUtxoTx({ ...receive(1), fees: undefined }, id(1))).toBeNull()
    expect(exactUtxoTx({ ...receive(1), valueIn: undefined }, id(1))).toBeNull()
    expect(exactUtxoTx({ ...receive(1), fees: '99' }, id(1))).toBeNull()
    expect(exactUtxoTx({ ...receive(1), vout: [row('fx-own', '0.000009')] }, id(1))?.vout[0].value).toBe('900')
    expect(exactUtxoTx({ ...receive(1), vout: [row('fx-own', '0.0000091')] }, id(1))).toBeNull()
    expect(exactUtxoTx({ ...receive(1), vin: [{ addresses: [], coinbase: '00' }] }, id(1))).toBeNull()
    expect(exactUtxoTx(receive(1), id(2))).toBeNull()
    expect(utxoTxFromLookup({ data: { success: true, data: receive(1) } }, id(1))).not.toBeNull()
    expect(utxoTxFromLookup({ data: { success: false, error: 'x' } }, id(1))).toBeNull()
  })

  test('Pioneer sources ask only Pioneer: the UTXO lookup and GetPubkeyInfo, with the networkId', async () => {
    const calls: any[] = []
    const pioneer = {
      LookupUtxoTx: async (q: any) => { calls.push(['lookup', q]); return { data: { success: true, data: receive(1) } } },
      GetPubkeyInfo: async (q: any) => { calls.push(['info', q]); return { data: { success: true, data: { tokens: [token('fx-own', "m/84'/0'/0'/0/0")] } } } },
    }
    const sources = pioneerBtcFlowSources(pioneer, 'bip122:test')
    expect(await sources.lookup(id(1))).not.toBeNull()
    expect(await sources.ownership([{ pubkey: 'k0', path: "m/84'/0'/0'" }])).toEqual(OWN)
    expect(calls).toEqual([['lookup', { networkId: 'bip122:test', txid: id(1) }], ['info', { network: 'bip122:test', xpub: 'k0' }]])
  })
})

describe('resolveBtcFlows', () => {
  const candidates = (count: number) => Array.from({ length: count }, (_, i) => ({ txid: id(i + 1), confirmed: true, serverProof: false }))

  test('lookups are capped per scan and run a few at a time; the rest wait for the next scan, without an amount', async () => {
    let active = 0, peak = 0
    const { resolutions, lookups, deferred } = await resolveBtcFlows({
      candidates: candidates(30), owners: 'k', accountsComplete: true, ownership: async () => OWN, maxLookups: 25, concurrency: 3,
      lookup: async (txid) => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 1)); active--; return { ...receive(1), txid } },
    })
    expect(lookups).toBe(25)
    expect(deferred).toBe(5)
    expect(peak).toBeLessThanOrEqual(3)
    expect([...resolutions.values()].filter(r => r.kind === 'flow')).toHaveLength(25)
    expect([...resolutions.values()].filter(r => r.kind === 'unknown')).toHaveLength(5)
    expect(resolutions.get(id(1))).toMatchObject({ kind: 'flow', value: '900', activityType: 'receive' })
  })

  test('accounts not all known, or an address list missing: nothing is looked up and nothing gets an amount', async () => {
    let looked = 0, asked = 0
    const lookup = async () => { looked++; return receive(1) }
    const incomplete = await resolveBtcFlows({ candidates: candidates(2), owners: 'k', accountsComplete: false, ownership: async () => { asked++; return OWN }, lookup })
    const unproven = await resolveBtcFlows({ candidates: candidates(2), owners: 'k', accountsComplete: true, ownership: async () => null, lookup })
    for (const r of [incomplete, unproven]) expect([...r.resolutions.values()].every(x => x.kind === 'unknown')).toBe(true)
    expect(looked).toBe(0)
    expect(asked).toBe(0)
  })

  test('a failed lookup leaves that one without an amount', async () => {
    const { resolutions } = await resolveBtcFlows({ candidates: candidates(1), owners: 'k', accountsComplete: true, ownership: async () => OWN, lookup: async () => { throw new Error('503') } })
    expect(resolutions.get(id(1))).toEqual({ kind: 'unknown' })
  })

  test('a provider-proven credit is trusted as is, with no lookup', async () => {
    const { resolutions, lookups } = await resolveBtcFlows({ candidates: [{ txid: id(1), confirmed: true, serverProof: true }], owners: 'k', accountsComplete: false, ownership: async () => null })
    expect(resolutions.get(id(1))).toEqual({ kind: 'server', marker: { source: 'server' } })
    expect(lookups).toBe(0)
  })

  test('a stored amount is reused only if computed after confirmation with the same xpubs', async () => {
    const stored = (marker: any) => () => ({ value: '900', direction: 'received', walletPaidFee: false, btcFlow: marker })
    const run = (marker: any) => resolveBtcFlows({ candidates: candidates(1), owners: 'k', accountsComplete: true, ownership: async () => OWN, lookup: async () => receive(1), stored: stored(marker) })
    expect((await run({ source: 'flow', owners: 'k', confirmed: true })).lookups).toBe(0)
    expect((await run({ source: 'flow', owners: 'other', confirmed: true })).lookups).toBe(1)
    expect((await run({ source: 'flow', owners: 'k', confirmed: false })).lookups).toBe(1)
  })
})

describe('Blockbook history', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })

  test('each row carries the full transaction and its xpub\'s address list, so History can combine every xpub', async () => {
    const t = { txid: id(1), vin: [row('fx-ext', 1_000)], vout: [row('fx-own', 900)], fees: '100', valueIn: '1000', value: '900', confirmations: 3, blockHeight: 10, blockTime: 1 }
    globalThis.fetch = (async () => new Response(JSON.stringify({ totalPages: 1, tokens: [{ ...token('fx-own', "m/84'/0'/0'/0/0"), standard: 'XPUBAddress' }], transactions: [t] }), { status: 200 })) as any
    const rows = await makeBlockbookBackend({ url: 'http://fixture.invalid' }).transactionHistory!({ network: 'bip122:test', xpub: 'k0', scriptType: 'p2wpkh' })
    expect(rows[0].detail).toEqual(t)
    expect(rows[0].ownAddresses).toEqual(OWN)
    expect(rows[0].value).toBe('900')

    const { resolutions } = await resolveBtcFlows({ candidates: [{ txid: id(1), confirmed: true, serverProof: false, detail: rows[0].detail }], owners: 'k', accountsComplete: true, ownership: async () => new Map(rows[0].ownAddresses!) })
    expect(resolutions.get(id(1))).toMatchObject({ kind: 'flow', value: '900', activityType: 'receive' })
  })

  test('an empty xpub has no rows, so its list is never needed; a failed answer fails the whole history, never part of it', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ txs: 0, totalPages: 1, transactions: [] }), { status: 200 })) as any
    expect(await makeBlockbookBackend({ url: 'http://fixture.invalid' }).transactionHistory!({ network: 'bip122:test', xpub: 'k0', scriptType: 'p2pkh' })).toEqual([])
    globalThis.fetch = (async () => new Response('busy', { status: 503 })) as any
    await expect(makeBlockbookBackend({ url: 'http://fixture.invalid' }).transactionHistory!({ network: 'bip122:test', xpub: 'k0', scriptType: 'p2pkh' })).rejects.toThrow('503')
  })

  test('an address list that may be incomplete carries no ownership, like the Pioneer one', async () => {
    const t = { txid: id(1), vin: [row('fx-ext', 1_000)], vout: [row('fx-own', 900)], fees: '100', valueIn: '1000', value: '900' }
    for (const page of [
      { totalPages: 1, usedTokens: 2, tokens: [{ ...token('fx-own', "m/84'/0'/0'/0/0"), standard: 'XPUBAddress' }], transactions: [t] },
      { totalPages: 1, tokens: [{ type: 'XPUBAddress', name: 'fx-own', transfers: 1 }], transactions: [t] },
    ]) {
      globalThis.fetch = (async () => new Response(JSON.stringify(page), { status: 200 })) as any
      const rows = await makeBlockbookBackend({ url: 'http://fixture.invalid' }).transactionHistory!({ network: 'bip122:test', xpub: 'k0', scriptType: 'p2wpkh' })
      expect(rows[0].ownAddresses).toBeUndefined()
    }
  })
})

describe('normalizeUtxoLookupTx: the one unit reading that adds up', () => {
  const { normalizeUtxoLookupTx } = require('../src/bun/btc-backend/normalize')
  const tx = (vin: any[], vout: any[], fees: string, valueIn: string) => ({ txid: 'fx', hash: 'fx-witness', vin: vin.map(value => ({ value })), vout: vout.map(value => ({ value })), fees, valueIn })
  const values = (t: any) => t && { vin: t.vin.map((r: any) => r.value), vout: t.vout.map((r: any) => r.value), fees: t.fees, valueIn: t.valueIn }

  test('without the key (sats strings) and with it (inputs as BTC numbers) give the same sats', () => {
    const plain = tx(['8521', '1000'], ['9000', '221'], '300', '9521')
    const keyed = tx([0.00008521, 0.00001], ['9000', '221'], '300', '9521')
    const expected = { vin: ['8521', '1000'], vout: ['9000', '221'], fees: '300', valueIn: '9521' }
    expect(values(normalizeUtxoLookupTx(plain))).toEqual(expected)
    expect(values(normalizeUtxoLookupTx(keyed))).toEqual(expected)
    expect(normalizeUtxoLookupTx(keyed).hash).toBe('fx-witness')
  })

  test('exact conversion without float error', () => {
    expect(values(normalizeUtxoLookupTx(tx([0.1 + 0.2], ['29999000'], '1000', '30000000')))?.vin).toEqual(['30000000'])
    expect(values(normalizeUtxoLookupTx(tx([8.521e-5], ['8000'], '521', '8521')))?.vin).toEqual(['8521'])
    expect(values(normalizeUtxoLookupTx(tx([1e-7], ['4'], '6', '10')))?.vin).toEqual(['10'])
    expect(values(normalizeUtxoLookupTx(tx([20999999.9769], ['2099999997680000'], '10000', '2099999997690000')))?.vin).toEqual(['2099999997690000'])
    // A sub-satoshi amount is not float noise: not read.
    expect(normalizeUtxoLookupTx(tx([0.000085215], ['8000'], '521', '8521'))).toBeNull()
    // A BTC string must be exact.
    expect(normalizeUtxoLookupTx(tx(['0.000085210000001'], ['8000'], '521', '8521'))).toBeNull()
  })

  test('number 1 is read as 1 BTC or 1 sat only by what adds up', () => {
    expect(values(normalizeUtxoLookupTx(tx([1], ['99999000'], '1000', '100000000')))?.vin).toEqual(['100000000'])
    expect(values(normalizeUtxoLookupTx(tx([1, 1000], ['900'], '101', '1001')))?.vin).toEqual(['1', '1000'])
  })

  test('no reading, or two, that adds up is not proven', () => {
    expect(normalizeUtxoLookupTx(tx([0.00008521], ['9000'], '300', '9521'))).toBeNull()
    expect(normalizeUtxoLookupTx(tx(['8521'], ['8000'], '521', '8520'))).toBeNull()
    expect(normalizeUtxoLookupTx(tx(['8521'], ['8000'], '0.00000521', '8521'))).toBeNull()
    expect(normalizeUtxoLookupTx({ ...tx(['8521'], ['8000'], '521', '8521'), valueIn: undefined })).toBeNull()
    expect(normalizeUtxoLookupTx(tx([-0.00008521], ['8000'], '521', '8521'))).toBeNull()
    // A huge exponent or mantissa is refused at once, not computed.
    const started = performance.now()
    expect(normalizeUtxoLookupTx(tx(['1e-2000000'], ['8000'], '521', '8521'))).toBeNull()
    expect(normalizeUtxoLookupTx(tx(['1' + '0'.repeat(100000)], ['8000'], '521', '8521'))).toBeNull()
    expect(performance.now() - started).toBeLessThan(20)
  })

  test('readings that give the same sats are one reading: every output 0 (all to the fee, e.g. OP_RETURN 0), or input 0', () => {
    const expected = { vin: ['8521'], vout: ['0'], fees: '8521', valueIn: '8521' }
    // Without the key: sats strings. With it: inputs as BTC numbers. Outputs '0' or 0 read the same in either unit.
    expect(values(normalizeUtxoLookupTx(tx(['8521'], ['0'], '8521', '8521')))).toEqual(expected)
    expect(values(normalizeUtxoLookupTx(tx([0.00008521], ['0'], '8521', '8521')))).toEqual(expected)
    expect(values(normalizeUtxoLookupTx(tx([0.00008521], [0], '8521', '8521')))).toEqual(expected)
    expect(values(normalizeUtxoLookupTx(tx([0.00008521], ['0', 0], '8521', '8521')))?.vout).toEqual(['0', '0'])
    // An input of 0 among others, with and without the key.
    expect(values(normalizeUtxoLookupTx(tx(['0', '8521'], ['8000'], '521', '8521')))?.vin).toEqual(['0', '8521'])
    expect(values(normalizeUtxoLookupTx(tx([0, 0.00008521], ['8000'], '521', '8521')))?.vin).toEqual(['0', '8521'])
    // Everything 0 is the same in both units too.
    expect(values(normalizeUtxoLookupTx(tx([0], [0], '0', '0')))).toEqual({ vin: ['0'], vout: ['0'], fees: '0', valueIn: '0' })
  })

  test('the answer is not mutated', () => {
    const keyed = tx([0.00008521], ['8000'], '521', '8521')
    const before = JSON.stringify(keyed)
    expect(normalizeUtxoLookupTx(keyed)).not.toBeNull()
    expect(JSON.stringify(keyed)).toBe(before)
  })

  test('the log line is counts and reasons only', () => {
    const { btcFlowMissingSummary } = require('../src/bun/btc-history-flow')
    expect(btcFlowMissingSummary({ xpubsNotProven: 0, lookupFailed: 2, valuesDoNotClose: 3, notInAddressList: 0 })).toBe('5 without amount (lookup failed: 2, values do not close: 3)')
    expect(btcFlowMissingSummary({ xpubsNotProven: 0, lookupFailed: 0, valuesDoNotClose: 0, notInAddressList: 0 })).toBeNull()
  })
})
