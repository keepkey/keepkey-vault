import { validateAddress } from './address-validation'
import { hardenedAccount, isAccountIndex } from './bip32-account'
import { btcScriptTypes, LTC_SCRIPT_TYPES, type ChainDef } from './chains'
import type { SwapReceiveAccount } from './types'

/** Only offer paths scanned by the wallet. Bitcoin Taproot additionally
 * requires a supported account on the current device. */
export function swapReceiveTypes(chainId?: string, taproot = false) {
  if (chainId === 'litecoin') return LTC_SCRIPT_TYPES
  if (chainId !== 'bitcoin') return []
  return btcScriptTypes(taproot).map(({ scriptType, purpose, label, addressPrefix }) =>
    ({ scriptType, purpose, label, prefix: addressPrefix }))
}

// Account zero is always scanned. Additional Litecoin accounts must be
// tracked by this wallet, including when checking the path again at signing.
function supportedAccount(chain: ChainDef, accountIndex: number, trackedLitecoin?: readonly number[]) {
  return isAccountIndex(accountIndex) &&
    (chain.id !== 'litecoin' || accountIndex === 0 || trackedLitecoin?.includes(accountIndex) === true)
}

/** Build the path from the selected type, never from a caller-supplied path
 * or the balance row (which can belong to a different account or script). */
export function swapReceiveRequest(chain: ChainDef, account: SwapReceiveAccount, trackedLitecoin?: readonly number[]) {
  const { scriptType, accountIndex } = account
  const type = swapReceiveTypes(chain.id, true).find(t => t.scriptType === scriptType)
  if (!type || !supportedAccount(chain, accountIndex, trackedLitecoin)) throw new Error('Unsupported swap receive account')
  return {
    coin: chain.coin, scriptType, showDisplay: false,
    addressNList: [type.purpose + 0x80000000, chain.defaultPath[1], hardenedAccount(accountIndex), 0, 0],
  }
}

/** Network checksum alone also accepts other script types on the same chain. */
export function matchesSwapReceiveAddress(chain: ChainDef, account: SwapReceiveAccount, address: string, trackedLitecoin?: readonly number[]) {
  if (!supportedAccount(chain, account.accountIndex, trackedLitecoin)) return false
  const type = swapReceiveTypes(chain.id, true).find(t => t.scriptType === account.scriptType)
  if (!type || !address.startsWith(type.prefix) || !validateAddress(address, chain).valid) return false
  if (type.scriptType === 'p2wpkh') return address.startsWith(type.prefix + 'q') && address.length === type.prefix.length + 39
  if (type.scriptType === 'p2tr') return address.length === 62
  return true
}
