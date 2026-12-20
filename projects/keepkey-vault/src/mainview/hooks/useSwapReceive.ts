import { useEffect, useMemo, useState } from 'react'
import { isAccountIndex } from '../../shared/bip32-account'
import { CHAINS } from '../../shared/chains'
import { matchesSwapReceiveAddress, swapReceiveRequest, swapReceiveTypes } from '../../shared/swap-receive'
import type { BtcScriptType } from '../../shared/types'
import { rpcRequest } from '../lib/rpc'
import { useBtcAccounts } from './useBtcAccounts'

/** A swap can select another script without changing Receive or the account
 * used to spend BTC. Keep the active Bitcoin account and its supported types. */
export function useSwapReceive(chainId: string | undefined, cached: string, session: string) {
  const chain = CHAINS.find(c => c.id === chainId)
  const bitcoin = chainId === 'bitcoin'
  const selectable = bitcoin || chainId === 'litecoin'
  const btc = useBtcAccounts(bitcoin)
  const active = btc.btcAccounts.selectedXpub
  const accountIndex = bitcoin ? active?.accountIndex ?? 0 : 0
  const account = bitcoin && isAccountIndex(accountIndex)
    ? btc.btcAccounts.accounts.find(a => a.accountIndex === accountIndex) : undefined
  // A change of wallet, account or chain starts with that account's default.
  // Never issue a derivation for the previous choice during the transition.
  const scope = useMemo(() => ({ chainId, accountIndex, session }), [chainId, accountIndex, session])
  const [choice, setChoice] = useState<{ scope: typeof scope; scriptType: BtcScriptType }>()
  const [retry, setRetry] = useState(0)
  const types = swapReceiveTypes(chainId, account?.xpubs.some(x => x.scriptType === 'p2tr'))
    .filter(type => !bitcoin || account?.xpubs.some(x => x.scriptType === type.scriptType))
  const wanted = choice?.scope === scope ? choice.scriptType : active?.scriptType ?? chain?.scriptType
  const type = types.find(option => option.scriptType === wanted)
  const scriptType = type?.scriptType
  const receiveAccount = useMemo(() => scriptType ? { scriptType, accountIndex } : undefined, [scriptType, accountIndex])

  // A balance row can carry a legacy address, a different account, or an
  // extended key. Always request the selected BTC/LTC path from the device.
  const fallback = selectable ? '' : cached
  const target = useMemo(() => {
    if (!chain || chain.chainFamily === 'evm' || fallback || (selectable && !receiveAccount)) return
    const params = receiveAccount ? swapReceiveRequest(chain, receiveAccount) : {
      addressNList: chain.defaultPath, showDisplay: false, coin: chain.coin,
      ...(chain.scriptType ? { scriptType: chain.scriptType } : {}),
    }
    return { chain, params, receiveAccount }
  }, [chain, fallback, selectable, receiveAccount, retry, session])
  const [reply, setReply] = useState<{ target: typeof target; address: string }>()
  useEffect(() => {
    if (!target) return
    let current = true
    rpcRequest<string | { address?: string }>(target.chain.rpcMethod, target.params, 60_000, () => current)
      .then(result => {
        if (!current) return
        const address = typeof result === 'string' ? result : result?.address || ''
        const valid = !target.receiveAccount || matchesSwapReceiveAddress(target.chain, target.receiveAccount, address)
        setReply({ target, address: valid ? address : '' })
      })
      .catch(() => { if (current) setReply({ target, address: '' }) })
    return () => { current = false }
  }, [target])

  // Check the identity during render, before effect cleanup. Even a switch
  // back to the same script must wait for its own request.
  const resolved = target && reply?.target === target ? reply : undefined
  return {
    address: resolved?.address || fallback, receiveAccount, type, types,
    path: receiveAccount && target?.params.addressNList,
    pending: (!!target && !resolved) || btc.loading,
    failed: (!!resolved && !resolved.address) || (bitcoin && !btc.loading && !type),
    select: (scriptType: BtcScriptType) => setChoice({ scope, scriptType }),
    retry: () => { if (bitcoin && !type) void btc.refresh(); setRetry(n => n + 1) },
  }
}
