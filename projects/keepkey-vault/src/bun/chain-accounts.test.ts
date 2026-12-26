// Accounts of THORChain, Maya, Cosmos, Osmosis, XRP, Solana, TRON and TON: which paths a wallet has, that they are kept,
// and what a balance answer says about each of them.
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHAINS, type ChainDef } from '../shared/chains'
import { accountBalance, accountNumber, chainAtPath, hasPathAccounts, nextAccountPath, parseAccountPath } from '../shared/chain-accounts'
import type { ChainBalance } from '../shared/types'
import { pathToString } from '../mainview/lib/bip44'

const dir = mkdtempSync(join(tmpdir(), 'vault-chain-accounts-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('./db')
const accounts = await import('./chain-accounts')
type AccountOwner = import('./chain-accounts').AccountOwner

const chain = (id: string) => CHAINS.find(c => c.id === id)!
const thor = chain('thorchain'), solana = chain('solana'), ton = chain('ton')
const owner = { seed: '0xAbC0000000000000000000000000000000000001', deviceId: 'device-1', hidden: false }
const pathsOf = (coin: ChainDef, who: AccountOwner) => accounts.chainAccounts(coin, who).map(account => account.path)
const add = (coin: ChainDef, who: AccountOwner, path: string) => accounts.addAccount(coin, who, { path, address: `address of ${path}` })

beforeAll(() => { db.initDb() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

describe('account paths', () => {
  test('the coins with one address per path, and no others', () => {
    expect(CHAINS.filter(hasPathAccounts).map(c => c.id).sort())
      .toEqual(['cosmos', 'mayachain', 'osmosis', 'ripple', 'solana', 'thorchain', 'ton', 'tron'])
  })

  test('account 1 is the third number, as in ShapeShift', () => {
    expect(nextAccountPath(thor, ["m/44'/931'/0'/0/0"])).toBe("m/44'/931'/1'/0/0")
    expect(nextAccountPath(solana, ["m/44'/501'/0'/0'"])).toBe("m/44'/501'/1'/0'")
    expect(nextAccountPath(ton, ["m/44'/607'/0'"])).toBe("m/44'/607'/1'")
    expect(nextAccountPath(thor, ["m/44'/931'/0'/0/0", "m/44'/931'/2'/0/0"])).toBe("m/44'/931'/1'/0/0")
    expect(accountNumber(thor, parseAccountPath("m/44'/931'/7'/0/0"))).toBe(7)
    expect(accountNumber(thor, parseAccountPath("m/44'/931'/7'/0/1"))).toBeNull()
    expect(accountNumber(thor, parseAccountPath("m/44'/118'/0'/0/0"))).toBeNull()
  })

  test('a coin at another path differs in nothing but the path; a bad path or coin is refused', () => {
    const one = chainAtPath(thor, parseAccountPath("m/44'/931'/1'/0/0"))
    expect(one).toEqual({ ...thor, defaultPath: [0x8000002C, 0x800003A3, 0x80000001, 0, 0] })
    expect(chainAtPath(thor)).toBe(thor)
    for (const bad of ['m', '', "m/44'", "m/44'/931'/x", "m/44'/2147483648'/0'", `m/${Array(11).fill('0').join('/')}`]) expect(() => parseAccountPath(bad)).toThrow()
    expect(() => chainAtPath(thor, [2 ** 32, 0, 0])).toThrow()
    expect(() => chainAtPath(chain('bitcoin'), [0, 0, 0])).toThrow()
    expect(() => chainAtPath(chain('ethereum'), [0, 0, 0])).toThrow()
  })
})

describe('saved accounts', () => {
  test('kept by wallet, sorted, not lost when the public key cache is cleared', () => {
    add(thor, owner, "m/44'/931'/0'/0/5")
    add(thor, owner, "m/44'/931'/2'/0/0")
    add(thor, owner, "m/44'/931'/1'/0/0")
    add(thor, owner, "m/44'/931'/1'/0/0")
    const all = ["m/44'/931'/0'/0/0", "m/44'/931'/1'/0/0", "m/44'/931'/2'/0/0", "m/44'/931'/0'/0/5"]
    expect(pathsOf(thor, owner)).toEqual(all)
    db.clearCachedPubkeys(owner.deviceId)
    expect(pathsOf(thor, { ...owner, seed: owner.seed.toLowerCase(), deviceId: 'replacement' })).toEqual(all)
    // The address comes with the account, so no refresh has to ask the KeepKey for it.
    expect(accounts.addedAccounts(thor, owner)).toEqual(all.slice(1).map(path => ({ path, address: `address of ${path}` })))
    expect(pathsOf(solana, owner)).toEqual(["m/44'/501'/0'/0'"])
    expect(pathsOf(thor, { ...owner, seed: '0xdef' })).toEqual(all.slice(0, 1))
    // Before the wallet is known: refused, never "no accounts". A coin nobody added an account to goes on as always.
    expect(() => pathsOf(thor, { ...owner, seed: null })).toThrow('not known yet')
    expect(pathsOf(solana, { ...owner, seed: null })).toEqual(["m/44'/501'/0'/0'"])
  })

  test('a removed account is gone, and its saved address too', () => {
    const address = "address of m/44'/931'/2'/0/0"
    db.saveCachedPubkey(owner.deviceId, 'thorchain', "m/44'/931'/2'/0/0", '', address, '')
    // "Verify on Device" saves the same address with the path as a list; another KeepKey with this wallet has it too.
    db.saveCachedPubkey(owner.deviceId, 'thorchain', '[2147483692,2147484579,2147483650,0,0]', '', address, '')
    db.saveCachedPubkey('replacement', 'thorchain', "m/44'/931'/2'/0/0", '', address, '')
    db.saveCachedPubkey(owner.deviceId, 'thorchain', 'thor1own', '', 'thor1own', '')
    accounts.removeAccount(thor, owner, "m/44'/931'/2'/0/0")
    expect(pathsOf(thor, owner)).not.toContain("m/44'/931'/2'/0/0")
    expect(db.getCachedPubkeys(owner.deviceId).map(key => key.address)).toEqual(['thor1own'])
    expect(db.getCachedPubkeys('replacement')).toEqual([])
  })

  test('a hidden wallet: nothing on disk, nothing from the standard wallet, gone with the session', () => {
    const hidden = { ...owner, hidden: true }
    expect(pathsOf(thor, hidden)).toHaveLength(1)
    add(thor, hidden, "m/44'/931'/9'/0/0")
    expect(pathsOf(thor, hidden)).toContain("m/44'/931'/9'/0/0")
    expect(pathsOf(thor, { ...hidden, seed: '0xother' })).toHaveLength(1)
    expect(() => pathsOf(thor, { ...hidden, seed: null })).toThrow('not known yet')
    expect(pathsOf(thor, owner)).not.toContain("m/44'/931'/9'/0/0")
    accounts.clearHiddenAccounts()
    expect(pathsOf(thor, hidden)).toHaveLength(1)
  })

  test('nothing is added without a known wallet; forgetting the KeepKey forgets its accounts', () => {
    expect(() => add(thor, { ...owner, seed: null }, "m/44'/931'/3'/0/0")).toThrow('Unlock the KeepKey')
    // The same wallet on a replacement KeepKey keeps them until that one is forgotten too.
    const count = pathsOf(thor, owner).length
    expect(count).toBeGreaterThan(1)
    for (const id of [owner.deviceId, 'replacement', 'other-wallet']) db.saveDeviceSnapshot(id, id, '7.14.2', '{}')
    db.setSetting('seed_eth_replacement', owner.seed)
    db.setSetting('seed_eth_other-wallet', '0xdef')
    db.deleteDeviceSnapshot(owner.deviceId)
    expect(pathsOf(thor, owner)).toHaveLength(count)
    db.deleteDeviceSnapshot('other-wallet')
    expect(pathsOf(thor, owner)).toHaveLength(count)
    db.deleteDeviceSnapshot('replacement')
    expect(pathsOf(thor, owner)).toHaveLength(1)
  })
})

describe('balances per account', () => {
  const list = [{ path: "m/44'/931'/0'/0/0", address: 'thor1zero' }, { path: "m/44'/931'/1'/0/0", address: 'thor1one' }]
  const native = (address: string, balance: unknown, valueUsd = 0) => ({ caip: thor.caip, networkId: thor.networkId, pubkey: address, address, balance, valueUsd })
  const token = { symbol: 'TCY', name: 'TCY', balance: '5', balanceUsd: 1, priceUsd: 0.2, caip: 'cosmos:thorchain-1/denom:tcy', networkId: thor.networkId, type: 'token' }
  const both = [native('thor1one', '0.2', 2), native('thor1zero', '0.1', 1)]
  const sum = (natives: any[], more: Partial<Parameters<typeof accounts.sumAccounts>[0]> = {}) => accounts.sumAccounts({
    chain: thor, accounts: list, natives, tokensOf: a => a === 'thor1one' ? [token] : undefined, mergeTokens: tokens => tokens, ...more })
  const own = pathToString(thor.defaultPath)

  test('each account gets its own amount and tokens; the sum is exact', async () => {
    const { row, verified } = (await sum(both))!
    expect(verified).toBe(true)
    expect(row).toMatchObject({ address: 'thor1zero', balance: '0.3', nativeBalanceUsd: 3, balanceUsd: 4, tokens: [token] })
    expect(row.breakdown!.map(r => [r.path, r.address, r.balance, r.balanceUsd, r.tokens?.length])).toEqual([
      ["m/44'/931'/0'/0/0", 'thor1zero', '0.1', 1, undefined], ["m/44'/931'/1'/0/0", 'thor1one', '0.2', 2, 1]])
    expect((await sum([native('thor1one', 1e-8), native('thor1zero', 0)]))!.row.breakdown!.map(r => r.balance)).toEqual(['0', '0.00000001'])
  })

  test('one amount in the answer belongs to one account', async () => {
    expect(await sum([{ ...native('thor1zero', '5'), address: 'thor1one' }])).toBeNull()
  })

  test('an account that is missing or unreadable is not an empty one', async () => {
    for (const bad of [[], [native('thor1one', null)], [native('thor1one', '')], [native('thor1one', 'NaN')], [native('thor1one', '-1')], [native('thor1one', '1', NaN)]])
      expect(await sum([native('thor1zero', '1'), ...bad])).toBeNull()
  })

  test('the page of one account shows that account, and unknown while it was not read', async () => {
    const coin = { chainId: 'thorchain', symbol: 'RUNE', ...(await sum(both))!.row } as ChainBalance
    expect(accountBalance(coin, "m/44'/931'/1'/0/0", own)).toMatchObject({ address: 'thor1one', balance: '0.2', nativeBalanceUsd: 2, balanceUsd: 3, tokens: [token] })
    expect(accountBalance(coin, own, own)).toMatchObject({ address: 'thor1zero', balance: '0.1', balanceUsd: 1, tokens: undefined })
    expect(accountBalance(coin, "m/44'/931'/2'/0/0", own)).toBeUndefined()
    const single = { ...coin, breakdown: [] }
    expect(accountBalance(single, own, own)).toBe(single)
    expect(accountBalance(single, "m/44'/931'/1'/0/0", own)).toBeUndefined()
  })

  test('a token the answer left out stays with the account that holds it', async () => {
    const previous = { chainId: 'thorchain', symbol: 'RUNE', ...(await sum(both))!.row } as ChainBalance
    const kept = (await sum(both, { tokensOf: () => undefined, tokensIncomplete: true, previous }))!
    expect(kept.row.breakdown!.map(r => r.tokens)).toEqual([undefined, [token]])
    expect(kept.row.balanceUsd).toBe(4)
    expect((await sum(both, { tokensOf: () => undefined, previous }))!.row.tokens).toBeUndefined()
  })

  test('Solana: a held token is looked up for its own account; a failed look-up is not confirmed', async () => {
    const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const usdc = { symbol: 'USDC', name: 'USDC', balance: '5', balanceUsd: 5, priceUsd: 1, caip: `${solana.networkId}/token:${mint}`, networkId: solana.networkId, type: 'token' }
    const sol = [{ path: "m/44'/501'/0'/0'", address: 'So0' }, { path: "m/44'/501'/1'/0'", address: 'So1' }]
    const natives = sol.map(a => ({ caip: solana.caip, networkId: solana.networkId, pubkey: a.address, address: a.address, balance: '1', valueUsd: 1 }))
    const previous = { chainId: 'solana', symbol: 'SOL', address: 'So0', balance: '2', balanceUsd: 7, breakdown: sol.map((a, i) => ({ ...a, xpub: '', scriptType: '', balance: '1', balanceUsd: 1, ...(i ? { tokens: [usdc] } : {}) })) } as ChainBalance
    const asked: string[] = []
    const read = (fail: boolean) => accounts.sumAccounts({ chain: solana, accounts: sol, natives, tokensOf: () => undefined, mergeTokens: tokens => tokens, previous,
      readHeldToken: async (address, id) => { asked.push(`${address} ${id}`); if (fail) throw new Error('offline'); return { amount: '4', decimals: 6 } } })
    const held = (await read(false))!
    expect(held).toMatchObject({ verified: true, row: { balance: '2', balanceUsd: 6 } })
    expect(held.row.breakdown!.map(r => r.tokens?.[0]?.balance)).toEqual([undefined, '4'])
    expect(asked).toEqual([`So1 ${mint}`])
    expect((await read(true))!.verified).toBe(false)
  })
})

test('with the KeepKey locked: the saved addresses of all accounts are asked, the own one first', async () => {
  const { watchOnlyPortfolioKeys } = await import('./watch-only-portfolio')
  const saved = [
    { chainId: 'thorchain', xpub: '', address: 'thor1one', path: "m/44'/931'/1'/0/0", scriptType: '' },
    { chainId: 'thorchain', xpub: '', address: 'thor1zero', path: 'thor1zero', scriptType: '' },
  ]
  const { pubkeys, incomplete } = watchOnlyPortfolioKeys([thor], [{ chainId: 'thorchain', symbol: 'RUNE', address: 'thor1zero', balance: '1', balanceUsd: 1 }], saved)
  expect(pubkeys.map(p => [p.pubkey, p.path])).toEqual([['thor1zero', ''], ['thor1one', "m/44'/931'/1'/0/0"]])
  // The same after "Verify on Device" on both pages, which saves each address once more with the path as a list.
  const verified = [
    { chainId: 'thorchain', xpub: '', address: 'thor1one', path: '[2147483692,2147484579,2147483649,0,0]', scriptType: '' },
    { chainId: 'thorchain', xpub: '', address: 'thor1zero', path: '[2147483692,2147484579,2147483648,0,0]', scriptType: '' }, ...saved]
  expect(watchOnlyPortfolioKeys([thor], [{ chainId: 'thorchain', symbol: 'RUNE', address: 'thor1zero', balance: '1', balanceUsd: 1 }], verified).pubkeys).toEqual(pubkeys)
  expect(incomplete.size).toBe(0)
})
