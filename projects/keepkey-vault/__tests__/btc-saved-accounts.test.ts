/**
 * KEEPKEY-276: a Bitcoin account added in one session comes back after a restart.
 *
 * "Restart" here is a new BtcAccountManager over the same database. The wallets
 * derive real keys from public BIP-39 test mnemonics (never real funds); no
 * device, network, signing or broadcast. Txids and addresses are synthetic.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from 'bip39'
import type { BtcAccountManager } from '../src/bun/btc-accounts'
import { formatPath, toSlip132 } from '../src/bun/btc-psbt/codec'

const dir = mkdtempSync(join(tmpdir(), 'vault-btc-saved-accounts-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const accounts: any = await import('../src/bun/btc-accounts')
const { buildUtxoTx } = await import('../src/bun/txbuilder/utxo')
const { CHAINS } = await import('../src/shared/chains')
const { utxoDiscoveryKey } = await import('../src/bun/btc-backend/types')
db.initDb()
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const H = 0x80000000
const SEED_A = HDKey.fromMasterSeed(new Uint8Array(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')))
const SEED_B = HDKey.fromMasterSeed(new Uint8Array(mnemonicToSeedSync('legal winner thank year wave sausage worth useful legal winner thank yellow')))
const BITCOIN = CHAINS.find((chain: any) => chain.id === 'bitcoin')!

type WalletOpts = { taproot?: boolean; failAccount?: number; onDerive?: (account: number) => void | Promise<void> }
/** Answers like the firmware: SLIP-132 version by script type. */
function testWallet(master: HDKey, opts: WalletOpts = {}) {
  const requests: any[] = []
  return {
    requests,
    btcSupportsScriptType: async (_coin: string, scriptType: string) => scriptType === 'p2tr' ? !!opts.taproot : true,
    getPublicKeys: async (paths: any[]) => {
      requests.push(...paths)
      const account = paths[0].addressNList.length === 3 ? paths[0].addressNList[2] - H : 0
      await opts.onDerive?.(account)
      if (opts.failAccount === account) throw new Error('device busy')
      return paths.map((p) => {
        const xpub = master.derive(formatPath(p.addressNList)).publicExtendedKey
        return { xpub: p.scriptType === 'p2pkh' || p.scriptType === 'p2tr' ? xpub : toSlip132(xpub, p.scriptType) }
      })
    },
  }
}

let deviceCounter = 0
let deviceId = ''
beforeEach(() => { deviceId = `fixture-device-${++deviceCounter}` })

/** How getBalances persists Bitcoin xpubs: the xpub is the row's `path`, no account index. */
function saveAccounts(mgr: any, balances: Record<string, [string, number]> = {}) {
  for (const x of mgr.getAllXpubMeta()) {
    const [balance, usd] = balances[x.xpub] || ['0', 0]
    db.saveCachedPubkey(deviceId, 'bitcoin', x.xpub, x.xpub, '', x.scriptType, balance, usd, true)
  }
}

function restartedManager(opts: { passphrase?: () => boolean; session?: () => unknown[]; readCache?: (id: string) => any[] } = {}) {
  const mgr = new accounts.BtcAccountManager()
  // Optional so the restart assertions, not a missing export, fail on the old code.
  mgr.setSavedAccountSource?.(accounts.cachedBtcAccountSource?.({
    deviceId: () => deviceId,
    isPassphraseWallet: opts.passphrase || (() => false),
    session: opts.session || (() => ['session-1']),
    readCache: opts.readCache || db.getCachedPubkeys,
  }))
  return mgr
}

async function twoAccountSession(wallet: any) {
  const mgr = new accounts.BtcAccountManager()
  await mgr.initialize(wallet)
  await mgr.addAccount(wallet)
  saveAccounts(mgr)
  return mgr
}

const indices = (mgr: any) => mgr.toAccountSet().accounts.map((a: any) => a.accountIndex)
const cachedCount = () => db.getCachedPubkeys(deviceId).filter((p: any) => p.chainId === 'bitcoin').length

describe('restart with a saved account 1', () => {
  test('account 1 comes back with the same xpubs; selection stays on account 0; no prompt on the device', async () => {
    const before = await twoAccountSession(testWallet(SEED_A))
    const wallet = testWallet(SEED_A)
    const mgr = restartedManager()
    await mgr.initialize(wallet)
    expect(indices(mgr)).toEqual([0, 1])
    expect(mgr.getAllXpubMeta()).toEqual(before.getAllXpubMeta())
    expect(mgr.toAccountSet().selectedXpub).toEqual({ accountIndex: 0, scriptType: 'p2wpkh' })
    expect(mgr.getSelectedXpub().path).toEqual([84 + H, H, H])
    expect(wallet.requests.every((p: any) => p.showDisplay === false)).toBe(true)
    // Every saved xpub matched: account 2 is never derived.
    expect(wallet.requests.some((p: any) => p.addressNList.length === 3 && p.addressNList[2] === H + 2)).toBe(false)
  })

  test('accounts 1 and 2 both come back, in order', async () => {
    const wallet = testWallet(SEED_A)
    const first = await twoAccountSession(wallet)
    await first.addAccount(wallet)
    saveAccounts(first)
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A))
    expect(indices(mgr)).toEqual([0, 1, 2])
  })

  test('a different seed on the same device restores nothing and keeps the saved rows', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const saved = cachedCount()
    const wallet = testWallet(SEED_B)
    const mgr = restartedManager()
    await mgr.initialize(wallet)
    expect(indices(mgr)).toEqual([0])
    expect(cachedCount()).toBe(saved)
    // One look at account 1 proves it is not this seed's; nothing beyond it.
    expect(wallet.requests.some((p: any) => p.addressNList[2] === H + 2)).toBe(false)
  })

  test('a passphrase wallet never reads the cache', async () => {
    await twoAccountSession(testWallet(SEED_A))
    let reads = 0
    const mgr = restartedManager({ passphrase: () => true, readCache: (id) => { reads++; return db.getCachedPubkeys(id) } })
    await mgr.initialize(testWallet(SEED_A))
    expect(indices(mgr)).toEqual([0])
    expect(reads).toBe(0)
  })

  test('a failed derive of account 1 leaves account 0 working and the saved account in place', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const saved = cachedCount()
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A, { failAccount: 1 }))
    expect(indices(mgr)).toEqual([0])
    expect(mgr.getSelectedXpub()?.xpub).toBeTruthy()
    expect(cachedCount()).toBe(saved)
    // The next session restores it.
    const next = restartedManager()
    await next.initialize(testWallet(SEED_A))
    expect(indices(next)).toEqual([0, 1])
  })

  test('a session change during the derive discards the result', async () => {
    await twoAccountSession(testWallet(SEED_A))
    let session = 'session-1'
    const mgr = restartedManager({ session: () => [session] })
    await mgr.initialize(testWallet(SEED_A, { onDerive: (account) => { if (account === 1) session = 'session-2' } }))
    expect(indices(mgr)).toEqual([0])
  })

  test('simultaneous initialize calls do not duplicate an account', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    const wallet = testWallet(SEED_A)
    await Promise.all([mgr.initialize(wallet), mgr.initialize(wallet), mgr.initialize(wallet)])
    expect(indices(mgr)).toEqual([0, 1])
  })

  test('addAccount during the restore waits for it and adds the next account (2), never a second 1', async () => {
    // The user asked for one more account than they have; with account 1 restored that is account 2.
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const init = mgr.initialize(testWallet(SEED_A, { onDerive: (account) => account === 1 ? gate : undefined }))
    await tick()
    const add = mgr.addAccount(testWallet(SEED_A))
    release()
    await init
    await add
    expect(indices(mgr)).toEqual([0, 1, 2])
  })

  test('saved on Taproot firmware, restarted on firmware without it: account 1 still comes back', async () => {
    await twoAccountSession(testWallet(SEED_A, { taproot: true }))
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A))
    expect(indices(mgr)).toEqual([0, 1])
    expect(mgr.getAllXpubMeta().some((x: any) => x.scriptType === 'p2tr')).toBe(false)
  })

  test('saved without Taproot, restarted with it: account 1 comes back with its Taproot key', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A, { taproot: true }))
    expect(indices(mgr)).toEqual([0, 1])
    expect(mgr.getAllXpubMeta().filter((x: any) => x.accountIndex === 1).map((x: any) => x.scriptType)).toContain('p2tr')
  })
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
function gated(master: HDKey, account: number, onHold?: () => void) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let held!: () => void
  const reached = new Promise<void>((resolve) => { held = resolve })
  const wallet = testWallet(master, { onDerive: (index) => { if (index !== account) return; onHold?.(); held(); return gate } })
  return { wallet, release, reached }
}
const hex = (fingerprint: number) => fingerprint.toString(16).padStart(8, '0')

describe('no partial account list, and reset discards older work', () => {
  test('while account 1 is restored, isInitialized is false and no partial xpub list is handed out', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    const { wallet, release, reached } = gated(SEED_A, 1)
    const init = mgr.initialize(wallet)
    await reached
    expect(mgr.isInitialized).toBe(false)
    expect(mgr.getSpendableXpubs()).toEqual([])
    // Two consumers doing "if (!isInitialized) await initialize()" both get the full list.
    const consumer = async () => { if (!mgr.isInitialized) await mgr.initialize(testWallet(SEED_A)); return mgr.getSpendableXpubs().map((x: any) => x.accountPath[2] - H) }
    const both = Promise.all([consumer(), consumer()])
    release()
    await init
    for (const seen of await both) expect([...new Set(seen)]).toEqual([0, 1])
  })

  test('reset during the restore leaves an empty manager; the waiting caller gets an error, not old accounts', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    const { wallet, release, reached } = gated(SEED_A, 1)
    const init = mgr.initialize(wallet).then(() => 'resolved', (e: Error) => e.message)
    await reached
    mgr.reset()
    release()
    expect(await init).toContain('reset')
    expect(mgr.isInitialized).toBe(false)
    expect(mgr.toAccountSet().accounts).toEqual([])
    expect(mgr.masterFingerprint).toBeNull()
  })

  test('reset, then another seed: only that seed\'s account 0, with its fingerprint', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    const changes: number[][] = []
    mgr.on('change', (set: any) => changes.push(set.accounts.map((a: any) => a.accountIndex)))
    const { wallet, release, reached } = gated(SEED_A, 1)
    const stale = mgr.initialize(wallet).catch(() => 'discarded')
    await reached
    mgr.reset()
    const fresh = mgr.initialize(testWallet(SEED_B))
    await fresh
    release()
    expect(await stale).toBe('discarded')
    await tick()
    expect(indices(mgr)).toEqual([0])
    expect(mgr.masterFingerprint).toBe(hex(SEED_B.fingerprint))
    const seedB0 = SEED_B.derive("m/84'/0'/0'").publicExtendedKey
    expect(mgr.getSelectedXpub().xpub).toBe(toSlip132(seedB0, 'p2wpkh'))
    // The discarded run never announced its accounts.
    expect(changes).toEqual([[0]])
  })

  test('an addAccount started before a reset is discarded', async () => {
    const wallet = testWallet(SEED_A)
    const mgr = restartedManager()
    await mgr.initialize(wallet)
    const { wallet: slow, release, reached } = gated(SEED_A, 1)
    const add = mgr.addAccount(slow).catch((e: Error) => e.message)
    await reached
    mgr.reset()
    await mgr.initialize(testWallet(SEED_B))
    release()
    expect(await add).toContain('reset')
    expect(indices(mgr)).toEqual([0])
  })

  test('retry restores account 2 after a transient failure with account 1 already loaded', async () => {
    const wallet = testWallet(SEED_A)
    const first = await twoAccountSession(wallet)
    await first.addAccount(wallet)
    saveAccounts(first)
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A, { failAccount: 2 }))
    expect(indices(mgr)).toEqual([0, 1])
    expect(mgr.restoreIncomplete).toBe(true)
    const retried: number[] = []
    await mgr.retrySavedAccounts(testWallet(SEED_A, { onDerive: i => { retried.push(i) } }))
    expect({ indices: indices(mgr), incomplete: mgr.restoreIncomplete, retried }).toEqual({
      indices: [0, 1, 2], incomplete: false, retried: [2],
    })
    expect(mgr.getAllXpubMeta()).toEqual(first.getAllXpubMeta())
  })

  test('partial restore cannot confirm zero, overwrite a verified total or authorize wallet MAX', async () => {
    const { confirmedPortfolioNativeMatches } = await import('../src/bun/watch-only-portfolio')
    const { mergeTrustedBalanceSnapshot } = await import('../src/shared/balance-reconciliation')
    const wallet = testWallet(SEED_A)
    const first = await twoAccountSession(wallet)
    await first.addAccount(wallet)
    const funded = first.getAllXpubMeta().find((x: any) => x.accountIndex === 2 && x.scriptType === 'p2wpkh')
    saveAccounts(first, { [funded.xpub]: ['0.01', 1000] })

    const mgr = restartedManager()
    expect(() => mgr.assertReadyForMax()).toThrow('Refresh Bitcoin')
    await mgr.refreshForBalance(testWallet(SEED_A, { failAccount: 2 }))
    const partial = mgr.balanceInventory(BITCOIN.caip)
    expect(partial.complete).toBe(false)
    expect(mgr.toAccountSet().restoreIncomplete).toBe(true)
    expect(mgr.getSelectedXpub()?.xpub).toBeTruthy()
    expect(() => mgr.assertReadyForMax()).toThrow('Refresh Bitcoin')

    const aggregate = (inventory: ReturnType<BtcAccountManager['balanceInventory']>) => {
      const keys = inventory.entries.map(entry => ({
        ...entry, pubkey: utxoDiscoveryKey(entry.pubkey, entry.scriptType), sourcePubkey: entry.pubkey,
        chainId: 'bitcoin', symbol: 'BTC', networkId: BITCOIN.networkId, path: '',
      }))
      const rows = keys.map(k => ({
        caip: k.caip, pubkey: k.pubkey, balance: k.sourcePubkey === funded.xpub ? '0.01' : '0',
        valueUsd: k.sourcePubkey === funded.xpub ? 1000 : 0,
      }))
      return confirmedPortfolioNativeMatches(keys, rows, new Set(), inventory.complete)
    }
    expect(aggregate(partial).aggregate).toBeNull()
    // The retry finishes before the response to the first request arrives.
    await mgr.refreshForBalance(wallet)
    expect(mgr.toAccountSet().restoreIncomplete).toBeFalsy()
    expect(() => mgr.assertReadyForMax()).not.toThrow()
    const complete = aggregate(mgr.balanceInventory(BITCOIN.caip))
    expect(complete.confirmed).toBe(true)
    expect(complete.aggregate?.balance).toBe('0.01')
    const late = aggregate(partial)
    expect(late.confirmed).toBe(false)
    expect(late.aggregate).toBeNull()
    expect(late.matches.size).toBe(0)
    const prior = { chainId: 'bitcoin', symbol: 'BTC', balance: '0.01', balanceUsd: 1000, address: '', syncState: 'confirmed' as const }
    const incoming = { ...prior, balance: '0', balanceUsd: 0, syncState: late.confirmed ? 'confirmed' as const : 'degraded' as const }
    expect(mergeTrustedBalanceSnapshot(prior, incoming, false)?.balance).toBe('0.01')
  })

  test('a saved account that failed to derive is retried on the next refresh', async () => {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A, { failAccount: 1 }))
    expect(indices(mgr)).toEqual([0])
    expect(mgr.restoreIncomplete).toBe(true)
    await mgr.retrySavedAccounts(testWallet(SEED_A))
    expect(indices(mgr)).toEqual([0, 1])
    expect(mgr.restoreIncomplete).toBe(false)
  })
})

describe('addBtcAccount saves the new account at once', () => {
  // What addBtcAccount runs (index.ts): no force, so a known balance is never overwritten.
  const saveLikeAddBtcAccount = (mgr: any) => accounts.saveBtcAccountXpubs?.(mgr, (xpub: string, scriptType: string) =>
    db.saveCachedPubkey(deviceId, 'bitcoin', xpub, xpub, '', scriptType))

  test('account 1 added, no balance answer before the app closes: it is back after the restart', async () => {
    const wallet = testWallet(SEED_A)
    const first = new accounts.BtcAccountManager()
    await first.initialize(wallet)
    await first.addAccount(wallet)
    saveLikeAddBtcAccount(first)
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A))
    expect(indices(mgr)).toEqual([0, 1])
  })

  test('saving again keeps a balance the server already confirmed', async () => {
    const wallet = testWallet(SEED_A)
    const first = new accounts.BtcAccountManager()
    await first.initialize(wallet)
    const acct0 = first.getSelectedXpub()
    db.saveCachedPubkey(deviceId, 'bitcoin', acct0.xpub, acct0.xpub, '', 'p2wpkh', '0.01', 1000, true)
    await first.addAccount(wallet)
    saveLikeAddBtcAccount(first)
    const row = db.getCachedPubkeys(deviceId).find((p: any) => p.xpub === acct0.xpub)
    expect(row).toMatchObject({ balance: '0.01', balanceUsd: 1000 })
  })
})

describe('Receive and balance after restart', () => {
  test('account 1 shows its saved balance before the first server answer, not 0', async () => {
    const first = new accounts.BtcAccountManager()
    const wallet = testWallet(SEED_A)
    await first.initialize(wallet)
    await first.addAccount(wallet)
    const acct1 = first.getAllXpubMeta().find((x: any) => x.accountIndex === 1 && x.scriptType === 'p2wpkh')
    saveAccounts(first, { [acct1.xpub]: ['0.0042', 420] })

    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A))
    // Same hydration getBtcAccounts runs before pioneerFetched (index.ts).
    for (const pk of db.getCachedPubkeys(deviceId).filter((p: any) => p.chainId === 'bitcoin' && p.xpub)) {
      if (pk.balance !== '0' || pk.balanceUsd > 0) mgr.updateXpubBalance(pk.xpub, pk.balance, pk.balanceUsd)
    }
    const set = mgr.toAccountSet()
    const restored = set.accounts.find((a: any) => a.accountIndex === 1)
    expect(restored.xpubs.find((x: any) => x.scriptType === 'p2wpkh').balance).toBe('0.0042')
    expect(set.totalBalance).toBe('0.0042')
    // Receive can pick account 1 again.
    mgr.setSelectedXpub(1, 'p2wpkh')
    expect(mgr.getSelectedXpub().xpub).toBe(acct1.xpub)
  })
})

describe('Send after restart', () => {
  const TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' // BIP-173 test vector
  async function restoredSendInputs() {
    await twoAccountSession(testWallet(SEED_A))
    const mgr = restartedManager()
    await mgr.initialize(testWallet(SEED_A))
    const meta = mgr.getAllXpubMeta()
    const funded = new Map<string, { value: string; txid: string }>([
      [utxoDiscoveryKey(meta.find((x: any) => x.accountIndex === 0 && x.scriptType === 'p2wpkh').xpub, 'p2wpkh'), { value: '300000', txid: 'a0'.repeat(32) }],
      [utxoDiscoveryKey(meta.find((x: any) => x.accountIndex === 1 && x.scriptType === 'p2wpkh').xpub, 'p2wpkh'), { value: '200000', txid: 'a1'.repeat(32) }],
    ])
    const pioneer = {
      ListUnspent: async ({ xpub }: any) => {
        const utxo = funded.get(xpub)
        // Blockbook-style account-0 path: the builder rewrites it to the UTXO's own account.
        return { data: utxo ? [{ txid: utxo.txid, vout: 0, value: utxo.value, confirmations: 6, address: TO, path: "m/84'/0'/0'/0/3", hex: '00' }] : [] }
      },
      GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 5 } }),
      GetPubkeyInfo: async () => ({ data: [] }),
    }
    const selected = mgr.getSelectedXpub()
    const build = (extra: Record<string, unknown>) => buildUtxoTx(pioneer, BITCOIN, {
      to: TO, xpub: selected.xpub, allXpubs: mgr.getSpendableXpubs(), scriptTypeOverride: selected.scriptType, accountPath: selected.path, ...extra,
    } as any)
    return { build }
  }

  test('MAX spends account 1 too, each input on its own account path', async () => {
    const { build } = await restoredSendInputs()
    const tx: any = await build({ amount: '0', isMax: true })
    const paths = tx.inputs.map((input: any) => input.addressNList).sort((a: number[], b: number[]) => a[2] - b[2])
    expect(paths).toEqual([[84 + H, H, H, 0, 3], [84 + H, H, H + 1, 0, 3]])
    expect(tx.outputs.every((o: any) => !o.addressNList)).toBe(true)
  })

  test('change goes to the selected account (0), inputs keep their own account path', async () => {
    const { build } = await restoredSendInputs()
    const tx: any = await build({ amount: '0.004' })
    expect(tx.inputs.map((input: any) => input.addressNList[2]).sort()).toEqual([H, H + 1])
    const change = tx.outputs.find((o: any) => o.addressNList)
    expect(change.addressNList.slice(0, 4)).toEqual([84 + H, H, H, 1])
  })
})
