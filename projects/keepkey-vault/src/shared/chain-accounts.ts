/**
 * Accounts of coins where one derivation path is one address: THORChain, Maya, Cosmos, Osmosis, XRP, Solana, TRON, TON.
 *
 * Such an account is nothing but another path, so account N of a coin is handled as that coin with another `defaultPath`:
 * address, balance, sending, swaps and the asset page then need no second way of doing things. Bitcoin-type coins, EVM
 * networks, Hive, Monero and shielded Zcash keep their own accounts.
 */
import { hardenedAccount, isPathElement, parseBip32PathStrict } from './bip32-account'
import { CHAINS, type ChainDef } from './chains'
import type { ChainBalance } from './types'
import { pathToString } from '../mainview/lib/bip44'

const PATH_ACCOUNT_FAMILIES: ReadonlySet<ChainDef['chainFamily']> = new Set(['cosmos', 'xrp', 'solana', 'tron', 'ton'] as const)
const HARDENED = 0x80000000

export function hasPathAccounts(chain: Pick<ChainDef, 'chainFamily'>): boolean {
  return PATH_ACCOUNT_FAMILIES.has(chain.chainFamily)
}

function assertAccountPath(path: number[]): void {
  if (path.length < 2 || path.length > 10 || !path.every(isPathElement)) throw new Error('An account path has 2 to 10 numbers, like m/44\'/931\'/1\'/0/0')
}

/** Throws instead of guessing: the path shown must be the path the KeepKey uses. */
export function parseAccountPath(text: string): number[] {
  const path = parseBip32PathStrict(text)
  assertAccountPath(path)
  return path
}

/** The coin as seen from another account. Without a path: the coin itself. */
export function chainAtPath(chain: ChainDef, path?: number[]): ChainDef {
  if (!path) return chain
  if (!hasPathAccounts(chain)) throw new Error(`${chain.coin} does not take an account path`)
  assertAccountPath(path)
  return { ...chain, defaultPath: [...path] }
}

function numberedPath(chain: Pick<ChainDef, 'defaultPath'>, account: number): number[] {
  const path = [...chain.defaultPath]
  path[2] = hardenedAccount(account)
  return path
}

/** 0 for the coin's own path, N for the same path with account N, null for a custom path. */
export function accountNumber(chain: Pick<ChainDef, 'defaultPath'>, path: number[]): number | null {
  const account = path[2] - HARDENED
  return account >= 0 && pathToString(numberedPath(chain, account)) === pathToString(path) ? account : null
}

/** The lowest account that is not in the list yet. */
export function nextAccountPath(chain: Pick<ChainDef, 'defaultPath'>, known: readonly string[]): string {
  for (let account = 0; ; account++) {
    const text = pathToString(numberedPath(chain, account))
    if (!known.includes(text)) return text
  }
}

/** Numbered accounts first, then custom paths in the order they were added. */
export function sortAccountPaths(chain: Pick<ChainDef, 'defaultPath'>, paths: readonly string[]): string[] {
  const rank = (text: string) => accountNumber(chain, parseAccountPath(text)) ?? Infinity
  return [...paths].sort((a, b) => { const x = rank(a), y = rank(b); return x === y ? 0 : x < y ? -1 : 1 })
}

/** The coin's row narrowed to one account. Undefined while that account has not been read: unknown, never zero. */
export function accountBalance(coin: ChainBalance | undefined, path: string, ownPath: string): ChainBalance | undefined {
  const rows = coin?.breakdown?.filter(row => row.address)
  if (!coin || !rows?.length) return path === ownPath ? coin : undefined
  const row = rows.find(item => item.path === path)
  if (!row) return undefined
  const defiPositions = coin.defiPositions?.filter(position => position.pubkey === row.address)
  const others = [...(row.tokens || []), ...(defiPositions || [])].reduce((sum, item) => sum + (item.balanceUsd || 0), 0)
  return {
    ...coin, address: row.address!, balance: row.balance, nativeBalanceUsd: row.balanceUsd, balanceUsd: row.balanceUsd + others,
    tokens: row.tokens, defiPositions: defiPositions?.length ? defiPositions : undefined, breakdown: undefined,
  }
}

const coinOf = (chain: ChainDef) => hasPathAccounts(chain) ? CHAINS.find(coin => coin.id === chain.id) : undefined

/** What a request from the page of `chain` carries: the account's path, or nothing for the coin's own account. */
export function requestPath(chain: ChainDef): number[] | undefined {
  const coin = coinOf(chain)
  return coin && pathToString(coin.defaultPath) !== pathToString(chain.defaultPath) ? chain.defaultPath : undefined
}

/** The coin's row as `chain` sees it: `chain` is the coin, or the coin at another account (chainAtPath). */
export function rowAt(chain: ChainDef, row: ChainBalance | undefined): ChainBalance | undefined {
  const coin = coinOf(chain)
  return coin ? accountBalance(row, pathToString(chain.defaultPath), pathToString(coin.defaultPath)) : row
}
