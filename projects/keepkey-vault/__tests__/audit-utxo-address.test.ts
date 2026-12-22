// KEEPKEY-277: a funded address found by Audit counts as tracked only when the
// provider's address list for its account key includes it. Synthetic data only.
import { describe, expect, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { pathToBip32, utxoAccountScriptPaths } from '../src/bun/chain-scan'
import { accountKeyCoversAddress, assertAuditFind, auditAddressCovered, auditUtxoAccount, deriveUtxoKeys, verifiedBitcoinAddressBalance } from '../src/bun/audit-utxo'

const H = 0x80000000
const ltc = CHAINS.find(c => c.id === 'litecoin')!

describe('Bitcoin Audit on the second Native SegWit account', () => {
  const btc = CHAINS.find(c => c.id === 'bitcoin')!
  const address = 'synthetic-receive-1'
  const row = { caip: btc.caip, pubkey: address, balance: '0' }
  const check = (entries: unknown[], meta = {}) => verifiedBitcoinAddressBalance(btc, address, { entries, meta })

  test('the second receive address belongs to the account 1 branch, even when every other branch is empty', async () => {
    const paths = utxoAccountScriptPaths(btc, 1, true)
    const receive = [H + 84, H, H + 1, 0, 1]
    const branch = paths.find(p => p.scriptType === 'p2wpkh')!
    expect([...branch.path, 0, 1]).toEqual(receive)
    expect(pathToBip32(receive)).toBe("m/84'/0'/1'/0/1")
    const account = await auditUtxoAccount(btc, 1, paths,
      async requests => requests.map(p => ({ xpub: 'fixture-' + p.scriptType })),
      async owners => ({ entries: owners.map(owner => ({ ...owner, balance: owner.pubkey === 'fixture-p2wpkh' ? '1e-8' : '0' })) }))
    expect(account).toMatchObject({ level: 1, native: '0.00000001', hasBalance: true, balanceError: false })
    expect(check([{ ...row, balance: '1e-8' }])).toEqual({ native: account.native, hasBalance: true })
  })

  test('only an explicit zero from the queried owner is empty', () => {
    expect(check([row])).toEqual({ native: '0', hasBalance: false })
    expect(check([{ ...row, pubkey: undefined, address }])).toEqual({ native: '0', hasBalance: false })
    expect(check([row, row])).toEqual({ native: '0', hasBalance: false })
    expect(check([])).toBeNull()
    expect(check([{ ...row, pubkey: 'other', address }])).toBeNull()
    expect(check([{ ...row, caip: ltc.caip }])).toBeNull()
    expect(check([{ ...row, type: 'token' }])).toBeNull()
    expect(check([row, { ...row, balance: '0.00001' }])).toBeNull()
    for (const balance of [undefined, null, '', '-1', '0.000000001', '0oops']) {
      expect(check([{ ...row, balance }])).toBeNull()
    }
  })

  test('a stale, degraded or failed response never confirms an address balance', () => {
    for (const balance of ['0', '0.01']) {
      const entry = { ...row, balance }
      for (const meta of [{ degraded: true }, { failures: [{ caip: btc.caip }] }, { staleChains: [{ caip: btc.caip }] }]) {
        expect(check([entry], meta)).toBeNull()
      }
      for (const flag of [{ isStale: true }, { verified: false }, { degraded: true }, { syncState: 'stale' }]) {
        expect(check([{ ...entry, ...flag }])).toBeNull()
      }
    }
  })
})

async function keysFor(account: number) {
  return deriveUtxoKeys(ltc, utxoAccountScriptPaths(ltc, account),
    async requests => requests.map((_, i) => ({ xpub: `synthetic-xpub-${account}-${i}` })))
}
const path = (purpose: number, account: number, change: number, index: number) => [H + purpose, H + 2, H + account, change, index]
const token = (p: number[], transfers = 1, name = 'synthetic-address') => ({ path: pathToBip32(p), transfers, name })

describe('Litecoin Audit finds and the portfolio key that must count them', () => {
  const cases: Array<[string, number, string, number, number, number]> = [
    ['legacy receive', 44, 'p2pkh', 0, 0, 7],
    ['nested SegWit change', 49, 'p2sh-p2wpkh', 0, 1, 3],
    ['native SegWit receive', 84, 'p2wpkh', 0, 0, 12],
    ['historical native SegWit on 44', 44, 'p2wpkh', 0, 0, 2],
    ['account 1 native SegWit change', 84, 'p2wpkh', 1, 1, 5],
  ]
  for (const [name, purpose, scriptType, account, change, index] of cases) {
    test(`${name}: counted when its key lists the address, not otherwise`, async () => {
      const keys = await keysFor(account)
      const find = { addressNList: path(purpose, account, change, index), scriptType }
      const asked: string[] = []
      const lookup = (tokens: unknown[]) => async (key: string) => { asked.push(key); return { tokens, usedTokens: tokens.length } }
      expect(await auditAddressCovered(keys, find, lookup([token(find.addressNList)]))).toBe(true)
      const owner = keys.find(k => k.path === pathToBip32(find.addressNList.slice(0, 3)) && k.scriptType === scriptType)!
      expect(asked).toEqual([owner.pubkey])
      // Same branch, other addresses funded: the branch total looks fine but this one is not listed.
      expect(await auditAddressCovered(keys, find, lookup([token(path(purpose, account, change, 0))]))).toBe(false)
    })
  }

  test('a find past the gap limit is not counted, even when the branch holds other coins', async () => {
    const keys = await keysFor(0)
    const find = { addressNList: path(84, 0, 0, 45), scriptType: 'p2wpkh' }
    const tokens = Array.from({ length: 21 }, (_, i) => token(path(84, 0, 0, i), i === 0 ? 3 : 0))
    expect(await auditAddressCovered(keys, find, async () => ({ tokens, usedTokens: 1 }))).toBe(false)
  })

  test('the 44 path is checked against the matching script, never the other one', async () => {
    const keys = await keysFor(0)
    const legacy = { addressNList: path(44, 0, 0, 1), scriptType: 'p2pkh' }
    const segwit = { addressNList: path(44, 0, 0, 1), scriptType: 'p2wpkh' }
    const listed = new Map<string, ReturnType<typeof token>[]>(keys.map(k => [k.pubkey, k.scriptType === 'p2wpkh' && k.path === "m/44'/2'/0'" ? [token(segwit.addressNList)] : []]))
    expect(await auditAddressCovered(keys, segwit, async key => ({ tokens: listed.get(key), usedTokens: listed.get(key)?.length }))).toBe(true)
    expect(await auditAddressCovered(keys, legacy, async key => ({ tokens: listed.get(key), usedTokens: listed.get(key)?.length }))).toBe(false)
  })

  test('a find from another account or an unknown script has no key to count it', async () => {
    const keys = await keysFor(0)
    const always = async () => ({ tokens: [token(path(84, 1, 0, 0))] })
    expect(await auditAddressCovered(keys, { addressNList: path(84, 1, 0, 0), scriptType: 'p2wpkh' }, always)).toBe(false)
    expect(await auditAddressCovered(keys, { addressNList: path(86, 0, 0, 0), scriptType: 'p2tr' }, always)).toBe(false)
    expect(await auditAddressCovered(keys, { addressNList: path(84, 0, 0, 0).slice(0, 4), scriptType: 'p2wpkh' }, always)).toBe(false)
  })

  test('a nested SegWit find whose token uses the other P2SH spelling is still covered', async () => {
    const keys = await keysFor(0)
    // Audit found the M... spelling (an older UI also sent it); the provider lists the same script as 3....
    const find = assertAuditFind({ addressNList: path(49, 0, 0, 2), scriptType: 'p2sh-p2wpkh', address: 'synthetic-M-spelling' })
    expect(find).not.toHaveProperty('address')
    const tokens = [{ path: pathToBip32(find.addressNList), transfers: 1, name: 'synthetic-3-spelling', address: 'synthetic-3-spelling' }]
    expect(await auditAddressCovered(keys, find, async () => ({ tokens, usedTokens: 1 }))).toBe(true)
  })

  test('a failed or malformed lookup is unknown, never a yes', async () => {
    const keys = await keysFor(0)
    const find = { addressNList: path(84, 0, 0, 0), scriptType: 'p2wpkh' }
    expect(await auditAddressCovered(keys, find, async () => { throw new Error('provider down') })).toBeNull()
    expect(await auditAddressCovered(keys, find, async () => undefined)).toBeNull()
    const other = token(path(84, 0, 0, 1))
    const lookup = (tokens: unknown[], usedTokens: number, totalPages = 1) =>
      auditAddressCovered(keys, find, async () => ({ tokens, usedTokens, totalPages }))
    expect(await auditAddressCovered(keys, find, async () => ({ tokens: [], txs: 0, usedTokens: 2 }))).toBeNull()
    expect(await lookup([other], 2)).toBeNull()
    expect(await lookup([other, other], 2)).toBeNull()
    expect(await lookup([other], 1, 2)).toBeNull()
    expect(await lookup([token(find.addressNList)], 2, 2)).toBe(true)
    expect(await auditAddressCovered(keys, find, async () => ({ tokens: [] }))).toBeNull()
  })
})

describe('accountKeyCoversAddress', () => {
  const p = "m/84'/2'/0'/0/3"
  test('needs the exact path with at least one transfer', () => {
    expect(accountKeyCoversAddress([{ path: p, transfers: 2 }], p)).toBe(true)
    expect(accountKeyCoversAddress([{ path: "m/84h/2h/0h/0/3", transfers: '1' }], p)).toBe(true)
    expect(accountKeyCoversAddress([{ path: p, transfers: 0 }], p)).toBe(false)
    expect(accountKeyCoversAddress([{ path: "m/84'/2'/0'/0/30", transfers: 1 }], p)).toBe(false)
    expect(accountKeyCoversAddress([{ path: "m/84'/2'/0'/1/3", transfers: 1 }], p)).toBe(false)
    expect(accountKeyCoversAddress([null, 'x', { transfers: 1 }], p)).toBe(false)
    expect(accountKeyCoversAddress(undefined, p)).toBe(false)
  })
  test('the path decides, not how the token spells the address', () => {
    // Litecoin P2SH has two spellings (3... and M...), and a token's name can differ from its address field.
    expect(accountKeyCoversAddress([{ path: p, transfers: 1, name: 'synthetic-other-spelling' }], p)).toBe(true)
    expect(accountKeyCoversAddress([{ path: p, transfers: 1, address: 'synthetic-a', name: 'synthetic-b' }], p)).toBe(true)
  })
})

describe('assertAuditFind: the find from the UI is checked before use', () => {
  test('accepts 5 integer path levels and a known script type', () => {
    for (const scriptType of ['p2pkh', 'p2sh-p2wpkh', 'p2wpkh']) {
      expect(assertAuditFind({ addressNList: path(84, 0, 0, 3), scriptType })).toEqual({ addressNList: path(84, 0, 0, 3), scriptType })
    }
    expect(assertAuditFind({ addressNList: [0xffffffff, 0, 0, 0, 0], scriptType: 'p2wpkh' }).addressNList[0]).toBe(0xffffffff)
  })
  test('rejects anything else', () => {
    const bad: unknown[] = [
      null, 'x', [],
      { addressNList: path(84, 0, 0, 3).slice(0, 4), scriptType: 'p2wpkh' },
      { addressNList: [...path(84, 0, 0, 3), 0], scriptType: 'p2wpkh' },
      { addressNList: [H + 84, H + 2, H, 0, 1.5], scriptType: 'p2wpkh' },
      { addressNList: [H + 84, H + 2, H, 0, -1], scriptType: 'p2wpkh' },
      { addressNList: [H + 84, H + 2, H, 0, 0x100000000], scriptType: 'p2wpkh' },
      { addressNList: [H + 84, H + 2, H, 0, '1'], scriptType: 'p2wpkh' },
      { addressNList: [H + 84, H + 2, H, 0, NaN], scriptType: 'p2wpkh' },
      { addressNList: 'm/84', scriptType: 'p2wpkh' },
      { addressNList: path(86, 0, 0, 0), scriptType: 'p2tr' },
      { addressNList: path(84, 0, 0, 0), scriptType: 'P2WPKH' },
      { addressNList: path(84, 0, 0, 0) },
    ]
    for (const find of bad) expect(() => assertAuditFind(find)).toThrow('Invalid address to check')
  })
})
