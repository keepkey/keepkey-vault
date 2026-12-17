/**
 * BtcAccountManager — manages multi-account BTC xpub lifecycle.
 *
 * Each "account" contains the 3 established xpubs, plus BIP86 when the
 * connected firmware explicitly advertises Taproot support.
 * The user can add accounts (0, 1, 2, …) and select which xpub to use for receive/send.
 */
import { EventEmitter } from 'events'
import { supportedBtcScriptTypes, btcAccountPath } from '../shared/chains'
import { masterFingerprintFromDepth1Xpub } from './btc-psbt/codec'
import type { BtcScriptType, BtcXpub, BtcAccount, BtcAccountSet } from '../shared/types'

/** The account xpubs saved for this device, and whether the wallet session that
 *  read them is still the live one. Null when nothing may be restored (passphrase). */
export type SavedBtcAccounts = { xpubs: ReadonlySet<string>; isCurrent: () => boolean }

/** Reads the device's saved Bitcoin xpubs (cached_pubkeys keeps the xpub in `path`, with
 *  no account index). A passphrase wallet never reads the cache: it holds only the
 *  standard wallet's keys. `session` identifies the wallet session; any change in it
 *  makes the derived accounts stale. */
export function cachedBtcAccountSource(deps: {
  deviceId: () => string | null | undefined
  isPassphraseWallet: () => boolean
  session: () => readonly unknown[]
  readCache: (deviceId: string) => Array<{ chainId: string; xpub: string }>
}): () => SavedBtcAccounts | null {
  return () => {
    const deviceId = deps.deviceId()
    if (deps.isPassphraseWallet() || !deviceId) return null
    const session = deps.session()
    return {
      xpubs: new Set(deps.readCache(deviceId).filter(row => row.chainId === 'bitcoin' && row.xpub).map(row => row.xpub)),
      isCurrent: () => {
        const now = deps.session()
        return !deps.isPassphraseWallet() && deps.deviceId() === deviceId
          && now.length === session.length && now.every((part, i) => part === session[i])
      },
    }
  }
}

/** Save every loaded account's xpubs as soon as an account is added, so it comes back
 *  after a restart even if no balance answer arrived first. The caller saves without
 *  `force`, which never overwrites a known balance, and never for a passphrase wallet. */
export function saveBtcAccountXpubs(mgr: BtcAccountManager, save: (xpub: string, scriptType: BtcScriptType) => void): void {
  for (const x of mgr.getAllXpubMeta()) save(x.xpub, x.scriptType)
}

function readMasterFingerprint(depth1: string | undefined): string | null {
  try {
    return depth1 ? Buffer.from(masterFingerprintFromDepth1Xpub(depth1)).toString('hex') : null
  } catch (e: any) {
    console.warn(`[btc-accounts] Master fingerprint unreadable: ${e?.message || String(e)}`)
    return null
  }
}

export class BtcAccountManager extends EventEmitter {
  private accounts: BtcAccount[] = []
  private selectedXpub: { accountIndex: number; scriptType: BtcScriptType } = { accountIndex: 0, scriptType: 'p2wpkh' }
  private initPromise: Promise<BtcAccountSet> | null = null
  /** Set after getBalances calls updateXpubBalance — prevents getBtcAccounts from stomping live data with stale DB rows. */
  pioneerFetched = false
  /** BIP32 master fingerprint (8 hex) read with account 0; null = unknown. */
  masterFingerprint: string | null = null
  private savedAccounts: (() => SavedBtcAccounts | null) | null = null
  /** Bumped by reset(): any initialize or addAccount started before it is discarded. */
  private generation = 0
  private queue: Promise<unknown> = Promise.resolve()
  /** A saved account failed to derive; balances and sends may miss it until retrySavedAccounts succeeds. */
  restoreIncomplete = false

  /** Where initialize finds the accounts added in an earlier session. */
  setSavedAccountSource(source: () => SavedBtcAccounts | null): void {
    this.savedAccounts = source
  }

  /** Initialize account 0 plus the saved accounts of this seed, published together:
   *  isInitialized stays false until all of them are ready, so a consumer that does
   *  "if (!isInitialized) await initialize()" joins this call instead of reading
   *  account 0 alone. A reset() during the call discards it: callers get an error,
   *  never accounts from the earlier session. */
  async initialize(wallet: any): Promise<BtcAccountSet> {
    if (this.initPromise) return this.initPromise
    const generation = this.generation
    const run = this.serial(() => this._doInitialize(wallet, generation))
    this.initPromise = run
    try {
      return await run
    } finally {
      // A discarded run must not clear the promise of a newer one.
      if (this.initPromise === run) this.initPromise = null
    }
  }

  private async _doInitialize(wallet: any, generation: number): Promise<BtcAccountSet> {
    this.assertGeneration(generation)
    this.accounts = []
    this.selectedXpub = { accountIndex: 0, scriptType: 'p2wpkh' }
    this.masterFingerprint = null
    this.restoreIncomplete = false
    const first = await this.deriveAccount(wallet, 0)
    this.assertGeneration(generation)
    const list = [first.account]
    const incomplete = await this.restoreSavedAccounts(wallet, list)
    this.assertGeneration(generation)
    this.accounts = list
    this.masterFingerprint = readMasterFingerprint(first.depth1)
    this.restoreIncomplete = incomplete
    const set = this.toAccountSet()
    this.emit('change', set)
    return set
  }

  /** Add the next account (N+1). Runs after any initialize in progress, so the index
   *  counts the restored accounts too: with account 1 saved, the next one is 2. */
  async addAccount(wallet: any): Promise<BtcAccountSet> {
    const generation = this.generation
    return this.serial(async () => {
      this.assertGeneration(generation)
      const nextIndex = this.accounts.length
      const { account, depth1 } = await this.deriveAccount(wallet, nextIndex)
      this.assertGeneration(generation)
      if (!this.accounts.some(a => a.accountIndex === nextIndex)) this.accounts.push(account)
      if (nextIndex === 0) this.masterFingerprint = readMasterFingerprint(depth1)
      const set = this.toAccountSet()
      this.emit('change', set)
      return set
    })
  }

  /** A saved account could not be derived in the last initialize (device busy or a
   *  transient error). Try again; called on each balance refresh while it is pending. */
  async retrySavedAccounts(wallet: any): Promise<void> {
    if (!this.restoreIncomplete || this.initPromise) return
    const generation = this.generation
    await this.serial(async () => {
      this.assertGeneration(generation)
      if (!this.restoreIncomplete || !this.accounts.length) return
      const list = [...this.accounts]
      const incomplete = await this.restoreSavedAccounts(wallet, list)
      this.assertGeneration(generation)
      const added = list.length !== this.accounts.length
      this.accounts = list
      this.restoreIncomplete = incomplete
      if (added || !incomplete) this.emit('change', this.toAccountSet())
    })
  }

  /** Bring back accounts 1, 2, … added in an earlier session, into `list`. Accounts are
   *  added in order (addAccount uses accounts.length), so derive them in order and stop
   *  when every saved xpub is matched, or at the first account none of whose xpubs was
   *  saved: a different seed matches nothing and restores nothing. A session change also
   *  stops here. Returns true when a derive failed, so the restore is still incomplete;
   *  nothing saved is ever removed. No prompt on the device: every path asks showDisplay false. */
  private async restoreSavedAccounts(wallet: any, list: BtcAccount[]): Promise<boolean> {
    const saved = this.savedAccounts?.()
    if (!saved || !saved.isCurrent()) return false
    const unmatched = new Set(saved.xpubs)
    for (const account of list) for (const xp of account.xpubs) unmatched.delete(xp.xpub)
    // Loaded accounts are a contiguous prefix. Their keys have already been
    // removed from unmatched, so resume at the first missing account on retry.
    for (let index = list.length; unmatched.size > 0; index++) {
      let account: BtcAccount
      try {
        account = (await this.deriveAccount(wallet, index)).account
      } catch (e: any) {
        console.warn(`[btc-accounts] Saved account ${index} could not be derived; will retry on the next refresh: ${e?.message || String(e)}`)
        return true
      }
      if (!saved.isCurrent()) return false
      if (!account.xpubs.some(x => unmatched.has(x.xpub))) return false
      for (const xp of account.xpubs) unmatched.delete(xp.xpub)
      list.push(account)
    }
    return false
  }

  /** One manager operation at a time; reset() starts a fresh queue. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation) throw new Error('Bitcoin accounts were reset; discarding a result from the earlier session')
  }

  /** Fetch the three established xpubs first, then optional capabilities.
   *
   *  Taproot is deliberately isolated from the required batch. A parent-repo
   *  submodule rollback once paired Vault's P2TR discovery with an older
   *  hdwallet translator: the adapter claimed P2TR support, then threw while
   *  encoding it. Because all four paths shared one getPublicKeys call, that
   *  optional failure erased the historical three accounts and the selector
   *  rendered as an unexplained blank. Required account types fail loudly;
   *  optional account types degrade without taking Bitcoin offline. */
  private async deriveAccount(wallet: any, accountIndex: number): Promise<{ account: BtcAccount; depth1?: string }> {
    const supportedScriptTypes = await supportedBtcScriptTypes(wallet)
    const requiredScriptTypes = supportedScriptTypes.filter(st => st.scriptType !== 'p2tr')
    const optionalScriptTypes = supportedScriptTypes.filter(st => st.scriptType === 'p2tr')
    const requiredPaths = requiredScriptTypes.map(st => ({
      addressNList: btcAccountPath(st.purpose, accountIndex),
      coin: 'Bitcoin',
      scriptType: st.scriptType,
      curve: 'secp256k1',
      showDisplay: false,
    }))

    // Account 0 also asks for m/84': a depth-1 key's parent fingerprint is the master
    // fingerprint (PSBT key origins, Electrum root_fingerprint). No prompt, and the
    // firmware has no path policy, so it succeeds wherever the p2wpkh account does.
    const fingerprintPath = accountIndex === 0
      ? [{ addressNList: [84 + 0x80000000], coin: 'Bitcoin', scriptType: 'p2wpkh', curve: 'secp256k1', showDisplay: false }]
      : []
    const requiredResults = await wallet.getPublicKeys([...requiredPaths, ...fingerprintPath])
    const missingRequired = requiredScriptTypes
      .filter((_, i) => !requiredResults?.[i]?.xpub)
      .map(st => st.scriptType)
    if (missingRequired.length > 0) {
      throw new Error(
        `Bitcoin account ${accountIndex} xpub derivation incomplete; missing required script types: ${missingRequired.join(', ')}`,
      )
    }

    const derived: Array<{ config: (typeof supportedScriptTypes)[number]; result: any }> =
      requiredScriptTypes.map((config, i) => ({ config, result: requiredResults[i] }))

    for (const config of optionalScriptTypes) {
      const path = {
        addressNList: btcAccountPath(config.purpose, accountIndex),
        coin: 'Bitcoin',
        scriptType: config.scriptType,
        curve: 'secp256k1',
        showDisplay: false,
      }
      try {
        const optionalResults = await wallet.getPublicKeys([path])
        if (!optionalResults?.[0]?.xpub) {
          console.warn(`[btc-accounts] Optional ${config.scriptType} xpub was not returned for account ${accountIndex}; continuing with required Bitcoin account types`)
          continue
        }
        derived.push({ config, result: optionalResults[0] })
      } catch (e: any) {
        console.warn(`[btc-accounts] Optional ${config.scriptType} xpub derivation failed for account ${accountIndex}; continuing with required Bitcoin account types: ${e?.message || String(e)}`)
      }
    }

    const xpubs: BtcXpub[] = derived.map(({ config: st, result }) => ({
      scriptType: st.scriptType,
      purpose: st.purpose,
      path: btcAccountPath(st.purpose, accountIndex),
      xpub: result.xpub,
      xpubPrefix: st.xpubPrefix,
      balance: '0',
      balanceUsd: 0,
    }))

    return {
      account: { accountIndex, xpubs, totalBalanceUsd: 0 },
      depth1: fingerprintPath.length ? requiredResults?.[requiredPaths.length]?.xpub : undefined,
    }
  }

  /** Every balance refresh retries an interrupted restore before taking its snapshot. */
  async refreshForBalance(wallet: any): Promise<void> {
    if (!this.isInitialized) await this.initialize(wallet)
    else await this.retrySavedAccounts(wallet)
  }

  /** Pair coverage with exactly the keys requested. A later successful retry
   *  cannot turn an earlier, partial request into a confirmed whole-wallet total. */
  balanceInventory(caip: string) {
    return { entries: this.getAllPubkeyEntries(caip), complete: this.isInitialized && !this.restoreIncomplete }
  }

  /** Swap MAX is wallet-wide. A manually selected account can still be used on its own. */
  assertReadyForMax(): void {
    if (!this.isInitialized || this.restoreIncomplete) {
      throw new Error('Some Bitcoin accounts have not loaded. Refresh Bitcoin before using MAX.')
    }
  }

  /** Return all pubkey entries for Pioneer balance lookup (all xpubs across all accounts). */
  getAllPubkeyEntries(btcCaip: string): Array<{ caip: string; pubkey: string; scriptType: BtcScriptType }> {
    const entries: Array<{ caip: string; pubkey: string; scriptType: BtcScriptType }> = []
    for (const account of this.accounts) {
      for (const xp of account.xpubs) {
        if (xp.xpub) entries.push({ caip: btcCaip, pubkey: xp.xpub, scriptType: xp.scriptType })
      }
    }
    return entries
  }

  /** Mark that Pioneer has responded at least once — blocks stale DB re-hydration in getBtcAccounts. */
  markPioneerFetched(): void {
    this.pioneerFetched = true
  }

  /** Update a specific xpub's balance after Pioneer response. */
  updateXpubBalance(xpubStr: string, balance: string, balanceUsd: number): void {
    for (const account of this.accounts) {
      for (const xp of account.xpubs) {
        if (xp.xpub === xpubStr) {
          xp.balance = balance
          xp.balanceUsd = balanceUsd
          break
        }
      }
      // Recalculate account total
      account.totalBalanceUsd = account.xpubs.reduce((sum, x) => sum + x.balanceUsd, 0)
    }
  }

  /** Get the currently selected BtcXpub object. */
  getSelectedXpub(): BtcXpub | undefined {
    const account = this.accounts.find(a => a.accountIndex === this.selectedXpub.accountIndex)
    return account?.xpubs.find(x => x.scriptType === this.selectedXpub.scriptType)
  }

  /** Every xpub, for UTXO aggregation in sends/swaps.
   *
   *  This used to filter on `parseFloat(xp.balance) > 0` and was named
   *  getFundedXpubs. `xp.balance` is the CACHED balance, and a cached zero is
   *  not proof of an empty account — it is also what a chain whose balance
   *  fetch failed looks like. Filtering here dropped that account before the
   *  builder could see it, so buildUtxoTx's every-lookup-succeeded check
   *  (`unreachableXpubs`) stayed at zero and a MAX swept a subset of the
   *  wallet while believing it had swept all of it. Same bypass shape as the
   *  frontend `tokenBalance: '0'` one, a layer further upstream.
   *
   *  The cost of dropping the filter is one ListUnspent per genuinely empty
   *  xpub, which returns [] and adds nothing. The builder decides what is
   *  spendable; this method's job is only to say what exists. */
  getSpendableXpubs(): Array<{ xpub: string; scriptType: string; accountPath: number[] }> {
    const result: Array<{ xpub: string; scriptType: string; accountPath: number[] }> = []
    for (const account of this.accounts) {
      for (const xp of account.xpubs) {
        if (xp.xpub) {
          result.push({ xpub: xp.xpub, scriptType: xp.scriptType, accountPath: xp.path })
        }
      }
    }
    const funded = this.accounts.flatMap(a => a.xpubs).filter(x => x.xpub && parseFloat(x.balance) > 0)
    console.log(`[btc-accounts] getSpendableXpubs: ${result.length} xpubs (${funded.length} with a cached non-zero balance) — ${result.length ? this.accounts.flatMap(a => a.xpubs).filter(x => x.xpub).map(x => `${x.scriptType}=${x.balance}`).join(', ') : 'none'}`)
    return result
  }

  /** All xpubs across all accounts with derivation metadata — used to seed
   *  own-wallet Address Book entries (R2). Unlike getSpendableXpubs() this
   *  carries accountIndex, which the book needs for labelling. */
  getAllXpubMeta(): Array<{ xpub: string; scriptType: BtcScriptType; accountIndex: number; path: number[] }> {
    const out: Array<{ xpub: string; scriptType: BtcScriptType; accountIndex: number; path: number[] }> = []
    for (const account of this.accounts) {
      for (const xp of account.xpubs) {
        if (xp.xpub) out.push({ xpub: xp.xpub, scriptType: xp.scriptType, accountIndex: account.accountIndex, path: xp.path })
      }
    }
    return out
  }

  /** Change the selected xpub. */
  setSelectedXpub(accountIndex: number, scriptType: BtcScriptType): void {
    this.selectedXpub = { accountIndex, scriptType }
    const set = this.toAccountSet()
    this.emit('change', set)
  }

  /** Reset on device disconnect. */
  reset(): void {
    this.generation++
    // A stale derive may still be waiting on the device; new work must not queue behind it.
    this.queue = Promise.resolve()
    this.restoreIncomplete = false
    this.accounts = []
    this.selectedXpub = { accountIndex: 0, scriptType: 'p2wpkh' }
    this.initPromise = null
    this.pioneerFetched = false
    this.masterFingerprint = null
  }

  /** Whether accounts have been initialized. */
  get isInitialized(): boolean {
    return this.accounts.length > 0
  }

  /** Build the full BtcAccountSet snapshot. */
  toAccountSet(): BtcAccountSet {
    const totalBalanceUsd = this.accounts.reduce((sum, a) => sum + a.totalBalanceUsd, 0)
    // Sum all xpub balances (as strings) into a total BTC balance
    let totalSats = 0
    for (const account of this.accounts) {
      for (const xp of account.xpubs) {
        totalSats += parseFloat(xp.balance) || 0
      }
    }
    return {
      accounts: this.accounts,
      ...(this.restoreIncomplete ? { restoreIncomplete: true } : {}),
      totalBalanceUsd,
      totalBalance: totalSats > 0 ? totalSats.toFixed(8).replace(/0+$/, '').replace(/\.$/, '') : '0',
      selectedXpub: { ...this.selectedXpub },
    }
  }
}
