import type { ChainDef } from '../shared/chains'
import type { ChainBalance } from '../shared/types'
import { utxoDiscoveryKey } from './btc-backend/types'
import { pathToBip32, utxoAccountScriptPaths } from './chain-scan'
import { baseUnitsToDecimalString } from '../shared/max-send'
import { isAccountIndex } from '../shared/bip32-account'
import { hasPathAccounts } from '../shared/chain-accounts'
import type { BtcBackend } from './btc-backend/types'

export interface SavedPublicKey {
  chainId: string; xpub: string; address: string; path: string; scriptType: string
}
export interface PortfolioKey {
  caip: string; pubkey: string; sourcePubkey?: string; chainId: string; symbol: string
  networkId: string; path: string; scriptType: string
}

/** Optional fiat pricing must never decide whether an own-node UTXO refresh
 * succeeds. Fetch all accounts atomically: a failed account cannot zero another. */
export async function watchOnlyNodeBalances(backend: BtcBackend, keys: PortfolioKey[], quote: () => Promise<number>, cachedPrice = 0) {
  const validPrice = (value: number) => Number.isFinite(value * 21_000_000) && value > 0
  const [price, accounts] = await Promise.all([
    Promise.resolve().then(quote).then(value => {
      if (!validPrice(value)) throw new Error('No valid fiat quote')
      return { value, state: undefined as ChainBalance['fiatValueState'] }
    }).catch(() => ({ value: validPrice(cachedPrice) ? cachedPrice : 0, state: validPrice(cachedPrice) ? 'stale' as const : 'unavailable' as const })),
    (async () => {
      const accounts: Array<{ p: PortfolioKey; sats: bigint }> = []
      // Core permits one scantxoutset scan at a time.
      for (const p of keys) {
        const utxos = await backend.listUnspent({ network: p.networkId, xpub: p.sourcePubkey || p.pubkey, scriptType: p.scriptType })
        let sats = 0n
        for (const u of utxos) {
          if (!Number.isSafeInteger(u.value) || u.value < 0) throw new Error('Node returned an invalid UTXO amount')
          sats += BigInt(u.value)
        }
        if (sats > 2_100_000_000_000_000n) throw new Error('Node returned an invalid total balance')
        accounts.push({ p, sats })
      }
      return accounts
    })(),
  ])
  return {
    fiatValueState: price.state,
    entries: accounts.map(({ p, sats }) => ({
      caip: p.caip, pubkey: p.pubkey, networkId: p.networkId,
      balance: `${sats / 100_000_000n}.${(sats % 100_000_000n).toString().padStart(8, '0')}`,
      valueUsd: Number(sats) / 1e8 * price.value,
    })),
  }
}

/** Public-key inventory, never a receive address in place of an account xpub. */
export function watchOnlyPortfolioKeys(chains: ChainDef[], balances: ChainBalance[], saved: SavedPublicKey[]) {
  const pubkeys: PortfolioKey[] = []
  const incomplete = new Set<string>()
  for (const chain of chains) {
    if (!chain.caip || chain.chainFamily === 'zcash-shielded') continue
    const balance = balances.find(b => b.chainId === chain.id)
    const rows = saved.filter(p => p.chainId === chain.id)
    if (chain.chainFamily === 'utxo') {
      for (const b of balance?.breakdown || []) {
        if (b.xpub && !rows.some(p => p.xpub && p.path === b.path && p.scriptType === b.scriptType)) rows.push({ ...b, chainId: chain.id, address: '' })
      }
      // Legacy installs only saved extra accounts. Do not overwrite the old
      // aggregate until reconnect has filled every account-0 script/path.
      if (chain.id !== 'bitcoin' && (balance || rows.length)) {
        // Skip an account that cannot be derived (2^31 and up) instead of failing every chain (audit v6 H8).
        const accounts = new Set([0, ...rows.map(p => Number(/\/(\d+)'$/.exec(p.path)?.[1] || 0)).filter(isAccountIndex)])
        for (const account of accounts) {
          if (utxoAccountScriptPaths(chain, account).some(sp => !rows.some(p => p.xpub && p.path === pathToBip32(sp.path) && p.scriptType === sp.scriptType))) incomplete.add(chain.id)
        }
      }
      if (balance && !rows.some(p => p.xpub)) incomplete.add(chain.id)
      for (const p of rows.filter(p => p.xpub)) pubkeys.push({
        caip: chain.caip, pubkey: utxoDiscoveryKey(p.xpub, p.scriptType || chain.scriptType), sourcePubkey: p.xpub,
        chainId: chain.id, symbol: chain.symbol, networkId: chain.networkId, path: p.path, scriptType: p.scriptType,
      })
    } else {
      // `path` only for an account added to the coin (chain-accounts.ts); the coin's own address comes first. "Verify on
      // Device" saves the address of an added account once more, without that path: the account's own row counts.
      const added = hasPathAccounts(chain) ? rows.filter(p => p.path.startsWith('m/')) : []
      const others = rows.filter(p => !added.some(account => account.address === p.address))
      for (const p of [...others.map(p => ({ ...p, path: '' })), { address: balance?.address, path: '' }, ...added]) {
        if (p.address) pubkeys.push({ caip: chain.caip, pubkey: p.address, chainId: chain.id, symbol: chain.symbol, networkId: chain.networkId, path: p.path, scriptType: '' })
      }
    }
  }
  const seen = new Map<string, PortfolioKey>()
  return { incomplete, pubkeys: pubkeys.filter(p => {
    const key = `${p.chainId}:${p.caip.startsWith('eip155:') ? p.pubkey.toLowerCase() : p.pubkey}`
    const previous = seen.get(key)
    if (previous) {
      // A repeated cache row is harmless. Two distinct branches attributed
      // to one owner cannot verify the required set after deduplication.
      if (p.sourcePubkey && (previous.path !== p.path || previous.scriptType !== p.scriptType)) incomplete.add(p.chainId)
      return false
    }
    seen.set(key, p)
    return true
  }) }
}

/** Match BOTH network and owner; only EVM addresses are case insensitive. */
export function portfolioNativeMatch(entries: any[], key: Pick<PortfolioKey, 'caip' | 'pubkey' | 'sourcePubkey'>) {
  const normalize = (s: unknown) => typeof s === 'string' ? (key.caip.startsWith('eip155:') ? s.toLowerCase() : s) : ''
  const owners = [key.pubkey, key.sourcePubkey].filter(Boolean).map(normalize)
  return entries.find(d => {
    const network = String(d.caip || '').split('/')[0].toLowerCase() || String(d.networkId || '').toLowerCase()
    return network === key.caip.split('/')[0].toLowerCase()
      && (owners.includes(normalize(d.pubkey)) || owners.includes(normalize(d.address)))
  })
}

/** Pioneer sometimes serializes one satoshi as 1e-8. Shift the decimal point
 * exactly, rejecting sub-unit precision rather than rounding or truncating. */
function utxoUnits(value: unknown): bigint | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  if (text.length > 80) return null
  const parts = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)
  if (!parts || (!parts[1] && !parts[2])) return null
  const fraction = parts[2] || ''
  const shift = 8 + Number(parts[3] || 0) - fraction.length
  if (Math.abs(shift) > 80) return null
  const digits = BigInt(parts[1] + fraction)
  const factor = 10n ** BigInt(Math.abs(shift))
  if (shift >= 0) return digits * factor
  return digits % factor === 0n ? digits / factor : null
}

function utxoNativeOwner(row: any, key: PortfolioKey) {
  if (!row) return false
  const [network, asset, extra] = String(row?.caip || row?.networkId || '').toLowerCase().split('/')
  if (network !== key.caip.split('/')[0].toLowerCase() || extra !== undefined
    || (row.networkId && String(row.networkId).toLowerCase() !== network)
    || row.type === 'token' || row.isNative === false || row.contract
    || (asset && asset !== key.caip.split('/')[1]?.toLowerCase() && !asset.startsWith('native:'))) return false
  // A receive address is not a second owner. Only fall back when no pubkey was supplied.
  const owner = row.pubkey || row.address
  return !!owner && (owner === key.pubkey || owner === key.sourcePubkey)
}

/** A shared chunk can contain several networks. Apply a scoped provider
 * fault to that network only. Unattributed failures affect the whole chunk. */
export function utxoNetworkFault(caip: string, meta?: {
  degraded?: boolean
  failures?: { caip: string }[]
  staleChains?: { caip: string }[]
} | null) {
  const network = caip.split('/')[0].toLowerCase()
  const faults = [...(meta?.failures || []), ...(meta?.staleChains || [])]
  if (!faults.length) return !!meta?.degraded
  return faults.some(fault => {
    const id = String(fault?.caip || '').split('/')[0].toLowerCase()
    return !id.includes(':') || id === network
  })
}

/** One UTXO network at a time. An omitted, conflicting or untrusted owner
 * invalidates the entire account/chain, including otherwise positive totals.
 * All requested keys can succeed even when account discovery itself was partial. */
export function confirmedPortfolioNativeMatches(pubkeys: PortfolioKey[], entries: any[], failed: ReadonlySet<string>, inventoryComplete = true) {
  const matches = new Map<string, any>()
  if (!inventoryComplete) return { matches, confirmed: false, aggregate: null }
  const usedRows = new Set<unknown>()
  const breakdown: NonNullable<ChainBalance['breakdown']> = []
  let total = 0n, usd = 0, address = ''
  for (const key of pubkeys) {
    if (!key.pubkey || failed.has(`${key.caip}:${key.pubkey}`)) continue
    const rows = entries.filter(row => utxoNativeOwner(row, key))
    const units = utxoUnits(rows[0]?.balance)
    const valueUsd = Number(rows[0]?.valueUsd ?? 0)
    if (units === null || !Number.isFinite(valueUsd) || valueUsd < 0
      || rows.some(row => usedRows.has(row) || utxoUnits(row.balance) !== units || Number(row.valueUsd ?? 0) !== valueUsd
        || row.degraded === true || row.verified === false || row.isStale === true
        || row.syncState === 'degraded' || row.syncState === 'stale')) continue
    for (const row of rows) usedRows.add(row)
    const balance = baseUnitsToDecimalString(units, 8)
    matches.set(key.pubkey, { ...rows[0], balance })
    breakdown.push({ xpub: key.sourcePubkey || key.pubkey, path: key.path, scriptType: key.scriptType, balance, balanceUsd: valueUsd })
    total += units
    usd += valueUsd
    address ||= rows[0].address || ''
  }
  const confirmed = pubkeys.length > 0 && matches.size === pubkeys.length && Number.isFinite(usd)
  const aggregate = confirmed ? { balance: baseUnitsToDecimalString(total, 8), usd, address, breakdown } : null
  return { matches, confirmed, aggregate }
}

export function watchOnlyNativeBalances(pubkeys: PortfolioKey[], entries: any[], failed: Set<string>) {
  const totals = new Map<string, ChainBalance>()
  const utxoChains = new Set(pubkeys.filter(p => p.sourcePubkey).map(p => p.chainId))
  for (const chainId of utxoChains) {
    const keys = pubkeys.filter(p => p.chainId === chainId)
    const { aggregate } = confirmedPortfolioNativeMatches(keys, entries, new Set())
    if (!aggregate || failed.has(chainId)) { failed.add(chainId); continue }
    totals.set(chainId, { chainId, symbol: keys[0].symbol, balance: aggregate.balance,
      balanceUsd: aggregate.usd, nativeBalanceUsd: aggregate.usd, address: aggregate.address || keys[0].pubkey,
      breakdown: aggregate.breakdown })
  }
  for (const p of pubkeys) {
    if (utxoChains.has(p.chainId)) continue
    const match = portfolioNativeMatch(entries, p)
    const amount = Number(match?.balance), usd = Number(match?.valueUsd ?? 0)
    if (!match || match.balance == null || String(match.balance).trim() === '' || !Number.isFinite(amount) || amount < 0 || !Number.isFinite(usd)) { failed.add(p.chainId); continue }
    const row: ChainBalance = totals.get(p.chainId) || { chainId: p.chainId, symbol: p.symbol, balance: '0', balanceUsd: 0, nativeBalanceUsd: 0, address: match.address || p.pubkey }
    row.balance = String(Number(row.balance) + amount)
    row.balanceUsd += usd
    row.nativeBalanceUsd = row.balanceUsd
    totals.set(p.chainId, row)
  }
  return [...totals.values()]
}

/** Re-derive tracked accounts too: old path-only rows may have lost a script. */
export function trackedUtxoScriptPaths(chain: ChainDef, saved: SavedPublicKey[], includeDgbTaproot = false) {
  const accounts = new Set([0])
  for (const p of saved.filter(p => p.chainId === chain.id)) {
    const match = /^m\/\d+'\/\d+'\/(\d+)'$/.exec(p.path)
    if (match && isAccountIndex(Number(match[1]))) accounts.add(Number(match[1]))
  }
  return [...accounts].sort((a, b) => a - b).flatMap(account => utxoAccountScriptPaths(chain, account, false, includeDgbTaproot))
}
