/** Saved accounts of the coins in shared/chain-accounts.ts, and what a balance answer says about each of them. */
import type { ChainBalance, TokenBalance } from '../shared/types'
import type { ChainDef } from '../shared/chains'
import { keepLastKnownTokens } from '../shared/balance-display-state'
import { accountBalance, hasPathAccounts, sortAccountPaths } from '../shared/chain-accounts'
import { baseUnitsToDecimalString, decimalToBaseUnits } from '../shared/max-send'
import { retainHeldSplTokens } from '../shared/solana-retain'
import { anyTrackedAccount, getTrackedAccounts, removeTrackedAccount, saveTrackedAccount } from './db'
import { portfolioNativeMatch } from './watch-only-portfolio'
import { pathToBip32 } from './chain-scan'

/** The wallet on the connected KeepKey. `seed` is its first Ethereum address, null while it is not known. */
export interface AccountOwner { seed: string | null; deviceId: string; hidden: boolean }
export type AccountRow = NonNullable<ChainBalance['breakdown']>[number]
export interface AddedAccount { path: string; address: string }

const UNKNOWN_WALLET = 'The wallet is not known yet. Unlock the KeepKey and try again.'
// PRIVACY: accounts added to a hidden wallet are never written to disk. They end with its session.
const hiddenAccounts = new Map<string, AddedAccount[]>()
const hiddenKey = (owner: AccountOwner, chainId: string) => `${owner.seed}|${chainId}`
export function clearHiddenAccounts(): void { hiddenAccounts.clear() }

/** The accounts added to a coin, with the address the KeepKey gave for each. Reading balances and history uses these
 *  addresses: asking the KeepKey again needs a button press each time for some paths ("Non-standard Solana derivation path").
 *  Throws while the wallet is not known: "not known yet" must not be read as "none", or a total loses an account. */
export function addedAccounts(chain: ChainDef, owner: AccountOwner): AddedAccount[] {
  if (!hasPathAccounts(chain)) return []
  if (!owner.seed) {
    if (owner.hidden ? hiddenAccounts.size : anyTrackedAccount(chain.id)) throw new Error(UNKNOWN_WALLET)
    return []
  }
  const added = owner.hidden ? hiddenAccounts.get(hiddenKey(owner, chain.id)) ?? [] : getTrackedAccounts(owner.seed, chain.id)
  return sortAccountPaths(chain, added.map(account => account.path)).map(path => added.find(account => account.path === path)!)
}

/** Every account of a coin, its own first. */
export function chainAccounts(chain: ChainDef, owner: AccountOwner): Array<{ path: string; address?: string }> {
  return [{ path: pathToBip32(chain.defaultPath) }, ...addedAccounts(chain, owner)]
}

export function addAccount(chain: ChainDef, owner: AccountOwner, { path, address }: AddedAccount): void {
  if (!owner.seed) throw new Error(UNKNOWN_WALLET)
  if (chainAccounts(chain, owner).some(account => account.path === path)) return
  if (!owner.hidden) return saveTrackedAccount(owner.seed, owner.deviceId, chain.id, path, address)
  const key = hiddenKey(owner, chain.id)
  hiddenAccounts.set(key, [...hiddenAccounts.get(key) ?? [], { path, address }])
}

export function removeAccount(chain: ChainDef, owner: AccountOwner, path: string): void {
  if (!owner.seed) throw new Error(UNKNOWN_WALLET)
  if (!owner.hidden) return removeTrackedAccount(owner.seed, chain.id, path)
  const key = hiddenKey(owner, chain.id)
  hiddenAccounts.set(key, (hiddenAccounts.get(key) ?? []).filter(account => account.path !== path))
}

// 18 decimals cover every coin here; the answer may write a small amount as 1e-8.
const units = (balance: unknown) => decimalToBaseUnits(String(balance), 18) ?? decimalToBaseUnits(Number(balance).toFixed(18), 18)

/**
 * The row of a coin with several accounts: their sum, and one `breakdown` line per account with its own tokens.
 * Null when the answer leaves an account out or is unreadable: a missing account is not an empty one.
 * Tokens the answer left out are kept, or looked up on chain, per account (as for a coin with one account);
 * `verified` is false when such a look-up failed.
 */
export async function sumAccounts(input: {
  chain: ChainDef
  /** The coin's own address first. */
  accounts: ReadonlyArray<{ path: string; address: string }>
  natives: any[]
  tokensOf: (address: string) => TokenBalance[] | undefined
  mergeTokens: (tokens: TokenBalance[]) => TokenBalance[]
  previous?: ChainBalance
  tokensIncomplete?: boolean
  readHeldToken?: (address: string, mint: string) => Promise<{ amount: string; decimals: number }>
}): Promise<{ row: Pick<ChainBalance, 'address' | 'balance' | 'balanceUsd' | 'tokens' | 'breakdown'> & { nativeBalanceUsd: number }; verified: boolean } | null> {
  const { chain, accounts, natives, previous } = input
  const own = pathToBip32(chain.defaultPath)
  const breakdown: AccountRow[] = []
  let total = 0n, nativeBalanceUsd = 0, verified = true
  const unused = new Set(natives)
  for (const { path, address } of accounts) {
    const native = portfolioNativeMatch([...unused], { caip: chain.caip, pubkey: address })
    unused.delete(native)
    const balanceUsd = Number(native?.valueUsd ?? 0)
    if (native?.balance == null || !String(native.balance).trim() || !(Number(native.balance) >= 0) || !Number.isFinite(balanceUsd)) return null
    const amount = units(native.balance)
    if (amount === null) return null
    const before = accountBalance(previous, path, own)
    let tokens = input.tokensOf(address)
    if (input.tokensIncomplete) tokens = keepLastKnownTokens({ chainId: chain.id, address, tokens, balanceUsd: 0 }, before).tokens
    if (input.readHeldToken) {
      const held = await retainHeldSplTokens(before?.tokens, tokens, mint => input.readHeldToken!(address, mint))
      tokens = held.tokens
      if (held.unverified.length) verified = false
    }
    total += amount
    nativeBalanceUsd += balanceUsd
    breakdown.push({ path, address, xpub: '', scriptType: '', balance: baseUnitsToDecimalString(amount, 18), balanceUsd, ...(tokens?.length ? { tokens } : {}) })
  }
  const all = input.mergeTokens(breakdown.flatMap(row => row.tokens ?? []))
  return { verified, row: {
    address: accounts[0].address, balance: baseUnitsToDecimalString(total, 18), nativeBalanceUsd,
    balanceUsd: nativeBalanceUsd + all.reduce((sum, token) => sum + (token.balanceUsd || 0), 0),
    tokens: all.length ? all : undefined, breakdown,
  } }
}
