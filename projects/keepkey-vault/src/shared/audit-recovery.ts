import type { AuditChainFinding, AuditDerivedAddress, BtcAccountSet, ChainBalance } from './types'
import { isPathElement } from './bip32-account'
import { decimalToBaseUnits } from './max-send'

/** Link an ordinary Bitcoin receive/change path to an account Audit already
 * checked. Never create an account range from a user-entered index. This
 * selects a whole account to track, not proof about an individual UTXO. */
export function bitcoinAuditParent(found: AuditDerivedAddress, accounts: AuditDerivedAddress[]) {
  const path = found.addressNList
  if (found.level != null || !found.hasBalance || found.balanceError || !found.scriptType
    || !path || path.length !== 5 || !path.every(isPathElement)) return
  const H = 0x80000000
  const [purpose, coin, account, change, index] = path
  // Only replace the unusual-path action inside the initial lookahead.
  if (purpose < H || coin !== H || account < H || change > 1 || index >= 20) return
  const branch = `m/${purpose - H}'/0'/${account - H}'`
  const sats = decimalToBaseUnits(found.native, 8)
  if (sats == null || sats <= 0n || found.pathStr !== `${branch}/${change}/${index}`) return
  return accounts.find(row => row.level === account - H && row.hasBalance && !row.balanceError
    && row.xpubs?.some(x => x.pathStr === branch && x.scriptType === found.scriptType
      && !!x.xpub && (decimalToBaseUnits(x.balance ?? '', 8) ?? 0n) >= sats))
}

/** Both the Dashboard row and the Bitcoin manager publish canonical BTC
 * decimals. Check the wallet total as well as the scanned account's branches.
 * Another account may hold funds, so the scan alone is only a lower bound. */
export function bitcoinAuditMatchesPortfolio(scan: AuditDerivedAddress, row: ChainBalance, set: BtcAccountSet) {
  if (row.chainId !== 'bitcoin' || row.syncState !== 'confirmed' || row.txPending || set.restoreIncomplete
    || scan.level == null || !scan.hasBalance || scan.balanceError || !scan.xpubs?.length
    || row.balance !== set.totalBalance) return false
  const total = decimalToBaseUnits(row.balance, 8)
  const found = decimalToBaseUnits(scan.native, 8)
  if (total == null || found == null || found <= 0n || total < found) return false
  const account = set.accounts.find(a => a.accountIndex === scan.level)
  return account?.xpubs.length === scan.xpubs.length && scan.xpubs.every(x =>
    !!x.xpub && x.balance != null && account.xpubs.some(current =>
      current.scriptType === x.scriptType && current.xpub === x.xpub && current.balance === x.balance))
}

/** Address-level scans do not carry `level`: it describes a whole-account
 * scan. Resolve supported Litecoin address paths separately so a receive
 * index is never mistaken for an account number or an unsupported scheme. */
export function auditTrackLevel(
  chain: Pick<AuditChainFinding, 'chainId' | 'family'>,
  found: Pick<AuditDerivedAddress, 'level' | 'addressNList' | 'scriptType'>,
  isHidden: boolean,
): number | null {
  const canTrack = chain.chainId === 'bitcoin' || chain.family === 'evm'
    || (chain.family === 'utxo' && !isHidden)
  if (!canTrack) return null
  if (found.level != null) return found.level
  if (chain.chainId !== 'litecoin' || chain.family !== 'utxo' || isHidden) return null

  const path = found.addressNList
  const H = 0x80000000
  if (!path || path.length !== 5 || path.some(n => !Number.isInteger(n) || n < 0 || n > 0xffffffff)) return null
  const [purpose, coin, account, change, index] = path
  if (coin !== H + 2 || account < H || (change !== 0 && change !== 1) || index >= H) return null
  const supported = (purpose === H + 44 && (found.scriptType === 'p2pkh' || found.scriptType === 'p2wpkh'))
    || (purpose === H + 49 && found.scriptType === 'p2sh-p2wpkh')
    || (purpose === H + 84 && found.scriptType === 'p2wpkh')
  return supported ? account - H : null
}
