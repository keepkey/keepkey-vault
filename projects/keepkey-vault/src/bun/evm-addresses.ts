/**
 * EvmAddressManager — manages multi-index EVM address lifecycle.
 *
 * All EVM chains share the same key at a given index (m/44'/60'/0'/0/{index}),
 * so one ethGetAddress call per index covers ETH, Arbitrum, Polygon, etc.
 *
 * Pattern mirrors BtcAccountManager: EventEmitter, init coalescing, settings persistence.
 */
import { EventEmitter } from 'events'
import { getSetting, setSetting, saveEvmOwnerBalance, loadEvmOwnerBalances, getCustomTokens, saveLocalTokenBalance, cachedChainRowsForAddress } from './db'
import { withLocalTokens, savedCustomCaips } from '../shared/local-tokens'
import { normalizeAssetCaip } from '../shared/balance-reconciliation'
import { evmAddressPath } from '../shared/chains'
import { isAccountIndex } from '../shared/bip32-account'
import { OwnerBalanceWatermarks, resetOwnerChainBalances } from '../shared/evm-owner-balance'
import { paidProviderRefreshOptions, type ProviderRefreshReason } from '../shared/provider-refresh'
import type { EvmTrackedAddress, EvmAddressSet, EvmAddressChainBalance } from '../shared/types'

// Moved to shared/chains.ts (pure, test-importable) — re-exported so existing
// importers (index.ts, walletconnect.ts) keep working unchanged.
export { evmAddressPath }

const SETTINGS_KEY = 'evm_tracked_indices'
// Bump when the derivation scheme changes so persisted indices > 0 (which were
// derived under the old path) are dropped and re-discovered.
const SETTINGS_VERSION_KEY = 'evm_tracked_indices_version'
const SETTINGS_VERSION = 2

export class EvmAddressManager extends EventEmitter {
  private addresses: EvmTrackedAddress[] = []
  private readonly balanceWatermarks = new OwnerBalanceWatermarks()
  private selectedIndex: number = 0
  private initPromise: Promise<EvmAddressSet> | null = null

  /**
   * Optional gate: when set, persistIndices() is a no-op if this returns false,
   * and _doInitialize ignores stored indices (uses default [0]).
   * Prevents passphrase-wallet sessions from reading/writing hidden-wallet
   * address indices to/from disk.
   */
  canPersist: (() => boolean) | null = null

  /** Initialize with persisted indices. Concurrent calls coalesce. */
  async initialize(wallet: any): Promise<EvmAddressSet> {
    if (this.initPromise) return this.initPromise
    this.initPromise = this._doInitialize(wallet)
    try {
      return await this.initPromise
    } finally {
      this.initPromise = null
    }
  }

  private async _doInitialize(wallet: any): Promise<EvmAddressSet> {
    this.addresses = []
    this.balanceWatermarks.clear()

    // Load persisted indices (default to [0]).
    // PRIVACY: When canPersist gate returns false (passphrase wallet), ignore
    // stored indices — they belong to the standard wallet and would leak which
    // indices it tracks into the hidden wallet's address list.
    let indices: number[] = [0]
    if (!this.canPersist || this.canPersist()) {
      // Drop persisted indices > 0 when the derivation scheme version
      // has changed — they refer to addresses that no longer exist under the
      // new path. Index 0 is identical across both schemes.
      const storedVersion = parseInt(getSetting(SETTINGS_VERSION_KEY) || '1', 10)
      if (storedVersion < SETTINGS_VERSION) {
        setSetting(SETTINGS_KEY, JSON.stringify([0]))
        setSetting(SETTINGS_VERSION_KEY, String(SETTINGS_VERSION))
      }
      const stored = getSetting(SETTINGS_KEY)
      try {
        indices = stored ? JSON.parse(stored) : [0]
        if (!Array.isArray(indices) || indices.length === 0) indices = [0]
      } catch {
        indices = [0]
      }
      // An index from 2^31 up cannot be derived (audit v6 H8): drop it instead of failing every EVM address.
      const valid = indices.filter(isAccountIndex)
      if (valid.length !== indices.length) {
        console.warn(`[evm-addresses] Dropped ${indices.length - valid.length} saved address index(es) outside 0 to 2^31 - 1`)
        indices = valid.length ? valid : [0]
        setSetting(SETTINGS_KEY, JSON.stringify(indices))
      }
    }

    // Derive each index
    for (const idx of indices) {
      await this.deriveIndex(wallet, idx)
    }

    // Ensure selectedIndex is valid
    if (!this.addresses.some(a => a.addressIndex === this.selectedIndex)) {
      this.selectedIndex = this.addresses[0]?.addressIndex ?? 0
    }

    const set = this.toAddressSet()
    this.emit('change', set)
    return set
  }

  /** Add a new address index. If index is omitted, uses max+1. */
  async addIndex(wallet: any, index?: number): Promise<EvmAddressSet> {
    const nextIndex = index ?? (this.addresses.length > 0
      ? Math.max(...this.addresses.map(a => a.addressIndex)) + 1
      : 0)

    // Don't add duplicates
    if (this.addresses.some(a => a.addressIndex === nextIndex)) {
      return this.toAddressSet()
    }

    await this.deriveIndex(wallet, nextIndex)
    this.persistIndices()
    const set = this.toAddressSet()
    this.emit('change', set)
    return set
  }

  /** Remove a tracked index (cannot remove index 0). */
  removeIndex(index: number): EvmAddressSet {
    if (index === 0) return this.toAddressSet() // always keep index 0
    this.addresses = this.addresses.filter(a => a.addressIndex !== index)
    if (this.selectedIndex === index) {
      this.selectedIndex = 0
    }
    this.persistIndices()
    const set = this.toAddressSet()
    this.emit('change', set)
    return set
  }

  /** Change the active index for send/receive. */
  setSelectedIndex(index: number): void {
    if (!this.addresses.some(a => a.addressIndex === index)) return
    this.selectedIndex = index
    const set = this.toAddressSet()
    this.emit('change', set)
  }

  /** Get the currently selected EvmTrackedAddress. */
  getSelectedAddress(): EvmTrackedAddress | undefined {
    return this.addresses.find(a => a.addressIndex === this.selectedIndex)
  }

  /** Get the tracked address at a specific BIP44 account index (undefined if
   *  not tracked). Index 0 is the seed-identity address — same path as the
   *  engine's checkSeedIdentity — used by the seed-staleness guard. */
  getAddressByIndex(index: number): EvmTrackedAddress | undefined {
    return this.addresses.find(a => a.addressIndex === index)
  }

  /**
   * Return all pubkey entries for Pioneer balance lookup.
   * Returns N addresses × M chains entries.
   */
  getAllPubkeyEntries(evmChains: Array<{ caip: string; id: string; symbol: string; networkId: string }>): Array<{
    caip: string; pubkey: string; chainId: string; symbol: string; networkId: string; addressIndex: number
  }> {
    const entries: Array<{ caip: string; pubkey: string; chainId: string; symbol: string; networkId: string; addressIndex: number }> = []
    for (const addr of this.addresses) {
      for (const chain of evmChains) {
        entries.push({
          caip: chain.caip,
          pubkey: addr.address,
          chainId: chain.id,
          symbol: chain.symbol,
          networkId: chain.networkId,
          addressIndex: addr.addressIndex,
        })
      }
    }
    return entries
  }

  /** Update balance for a specific address after Pioneer response. */
  updateAddressBalance(address: string, usd: number): void {
    const lower = address.toLowerCase()
    for (const a of this.addresses) {
      if (a.address.toLowerCase() === lower) {
        a.balanceUsd += usd
        break
      }
    }
  }

  /** Store the selected chain's balance for a specific EVM address. */
  /** The owner's current row for one chain (in memory), if any. */
  getAddressChainBalance(address: string, chainId: string): EvmAddressChainBalance | undefined {
    const lower = address.toLowerCase()
    return this.addresses.find(a => a.address.toLowerCase() === lower)?.chainBalances?.[chainId]
  }

  setAddressChainBalance(address: string, chainId: string, balance: EvmAddressChainBalance): void {
    const lower = address.toLowerCase()
    for (const a of this.addresses) {
      if (a.address.toLowerCase() === lower) {
        if (!this.balanceWatermarks.accept(address, chainId, balance)) return
        // Saved custom tokens are local: stamp what the gateway returned, keep what it left out.
        const saved = savedCustomCaips(getCustomTokens())
        if (saved.size) {
          const previous = a.chainBalances?.[chainId]?.tokens
          // A degraded row can include a prior value carried forward by the merge.
          // Only an observed token may advance the custom-token cache timestamp.
          const confirmedAt = balance.syncState === 'confirmed' ? balance.updatedAt ?? Date.now() : undefined
          if (confirmedAt !== undefined && (!this.canPersist || this.canPersist())) {
            for (const token of balance.tokens ?? []) {
              if (saved.has(normalizeAssetCaip(token.caip))) saveLocalTokenBalance(address, chainId, token, confirmedAt)
            }
          }
          balance = { ...balance, tokens: withLocalTokens(previous, balance.tokens, saved, confirmedAt) }
        }
        a.chainBalances = {
          ...(a.chainBalances || {}),
          [chainId]: balance,
        }
        this.recalculateBalanceUsd(a)
        // Only a confirmed read becomes the stored figure: a stale one may carry
        // a provider's expired snapshot (KEEPKEY-278), and it is shown, not kept.
        if (balance.syncState === 'confirmed' && balance.updatedAt && (!this.canPersist || this.canPersist())) saveEvmOwnerBalance(address, chainId, balance, balance.updatedAt)
        break
      }
    }
  }

  /** A tx touched this chain: every owner's figure now predates it (audit v4 H3). */
  markChainStale(chainId: string): void {
    for (const a of this.addresses) {
      const cb = a.chainBalances?.[chainId]
      if (cb && cb.syncState !== 'degraded') a.chainBalances = { ...a.chainBalances, [chainId]: { ...cb, syncState: 'stale', confirmedAssetCaips: [] } }
    }
  }

  /** Reset all address balances to 0 (call before portfolio refresh). */
  resetBalances(chainId?: string, readStartedAt?: number): void {
    for (const a of this.addresses) {
      this.balanceWatermarks.beginRead(a.address, chainId, readStartedAt)
      a.chainBalances = resetOwnerChainBalances(a.chainBalances, chainId, readStartedAt)
      // A refresh that then fails must not leave the page with no number: fall back to the stored figure.
      if (!this.canPersist || this.canPersist()) {
        for (const { chainId: id, balance } of loadEvmOwnerBalances(a.address)) {
          if ((chainId === undefined || id === chainId) && !a.chainBalances[id] && balance?.updatedAt) a.chainBalances[id] = { ...balance, syncState: 'stale', confirmedAssetCaips: [] }
        }
      }
      this.recalculateBalanceUsd(a)
    }
  }

  /**
   * Auto-discover balance-bearing addresses by scanning indices 0–maxIndex.
   * Derives each address, checks Pioneer for non-zero balance, and auto-adds any with funds.
   * Guarded to run once per session — it used to re-derive + re-scan every
   * untracked index (device round-trips + forced Pioneer reads) on EVERY
   * getBalances call, including soft page loads.
   */
  private discoveryDone = false
  async autoDiscover(
    wallet: any,
    pioneer: any,
    evmChains: Array<{ caip: string; id: string; symbol: string; networkId: string }>,
    maxIndex = 9,
    refreshReason: ProviderRefreshReason = 'automatic',
  ): Promise<{ discovered: number[] }> {
    if (this.discoveryDone) return { discovered: [] }
    const discovered: number[] = []
    const existingIndices = new Set(this.addresses.map(a => a.addressIndex))
    let attempted = 0, succeeded = 0

    for (let idx = 0; idx <= maxIndex; idx++) {
      if (existingIndices.has(idx)) continue
      attempted++

      // Derive address without persisting yet
      const path = evmAddressPath(idx)
      let address: string
      try {
        const result = await wallet.ethGetAddress({ addressNList: path, showDisplay: false, coin: 'Ethereum' })
        address = typeof result === 'string' ? result : result?.address
        if (!address) continue
      } catch { continue }

      // Background discovery must not turn an unknown key into paid provider
      // work. Only the initiating wallet-open/manual action can authorize it.
      const pubkeys = evmChains.map(c => ({ caip: c.caip, pubkey: address }))
      try {
        const resp = await pioneer.GetPortfolioBalances({ pubkeys, ...paidProviderRefreshOptions(refreshReason) })
        succeeded++
        const balances = resp?.data?.balances || resp?.data || []
        const hasBalance = (Array.isArray(balances) ? balances : []).some(
          (b: any) => parseFloat(String(b?.balance ?? '0')) > 0 || Number(b?.valueUsd ?? 0) > 0,
        )
        if (hasBalance) {
          // Add this index permanently
          this.addresses.push({ addressIndex: idx, address, balanceUsd: 0, chainBalances: {} })
          this.addresses.sort((a, b) => a.addressIndex - b.addressIndex)
          discovered.push(idx)
        }
      } catch { continue }
    }

    // Latch only when the scan actually ran: if EVERY probe errored (Pioneer
    // outage at cold start, device unplug mid-scan — both swallowed above),
    // leave the session's discovery shot available for the next getBalances.
    if (attempted === 0 || succeeded > 0) this.discoveryDone = true

    if (discovered.length > 0) {
      this.persistIndices()
      const set = this.toAddressSet()
      this.emit('change', set)
    }

    return { discovered }
  }

  /** Reset session state on disconnect. Persisted indices are NOT cleared. */
  reset(): void {
    this.addresses = []
    this.balanceWatermarks.clear()
    this.selectedIndex = 0
    this.initPromise = null
    this.discoveryDone = false
  }

  get isInitialized(): boolean {
    return this.addresses.length > 0
  }

  toAddressSet(): EvmAddressSet {
    return {
      addresses: this.addresses.map(a => ({ ...a })),
      selectedIndex: this.selectedIndex,
      totalBalanceUsd: this.addresses.reduce((sum, a) => sum + a.balanceUsd, 0),
    }
  }

  // ── Private helpers ─────────────────────────────────────────────

  private async deriveIndex(wallet: any, index: number): Promise<void> {
    if (this.addresses.some(a => a.addressIndex === index)) return

    const path = evmAddressPath(index)
    const result = await wallet.ethGetAddress({
      addressNList: path,
      showDisplay: false,
      coin: 'Ethereum',
    })
    const address = typeof result === 'string' ? result : result?.address
    if (!address) throw new Error(`ethGetAddress returned empty for index ${index}`)

    // Re-check after await
    if (this.addresses.some(a => a.addressIndex === index)) return

    // Last stored figures, marked stale: shown with their own timestamp until a live read confirms them. Passphrase
    // wallets never read or write this (same gate as the saved indices).
    const chainBalances: Record<string, EvmAddressChainBalance> = {}
    if (!this.canPersist || this.canPersist()) {
      for (const { chainId, balance } of loadEvmOwnerBalances(address)) {
        if (balance?.updatedAt) chainBalances[chainId] = { ...balance, syncState: 'stale', confirmedAssetCaips: [] }
      }
      // Nothing stored for this owner yet: seed from the chain-level cached row for this address.
      for (const { chainId, row } of cachedChainRowsForAddress(address)) {
        if (!chainBalances[chainId] && row.updatedAt) chainBalances[chainId] = { ...row, syncState: 'stale', confirmedAssetCaips: [] }
      }
    }
    const entry: EvmTrackedAddress = { addressIndex: index, address, balanceUsd: 0, chainBalances }
    this.recalculateBalanceUsd(entry)
    this.addresses.push(entry)
    // Keep sorted by index
    this.addresses.sort((a, b) => a.addressIndex - b.addressIndex)
  }

  private recalculateBalanceUsd(address: EvmTrackedAddress): void {
    address.balanceUsd = Object.values(address.chainBalances || {}).reduce(
      (sum, b) => sum + (Number(b.balanceUsd) || 0),
      0,
    )
  }

  private persistIndices(): void {
    // PRIVACY: If a gate is set and returns false (passphrase wallet session),
    // skip writing indices to disk — they belong to the hidden wallet.
    if (this.canPersist && !this.canPersist()) return
    const indices = this.addresses.map(a => a.addressIndex)
    setSetting(SETTINGS_KEY, JSON.stringify(indices))
  }
}
