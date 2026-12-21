import { useEffect, useMemo, useState } from 'react'
import { isAccountIndex } from '../../shared/bip32-account'
import { CHAINS } from '../../shared/chains'
import { matchesSwapReceiveAddress, swapReceiveRequest, swapReceiveTypes } from '../../shared/swap-receive'
import type { BtcAccount, BtcScriptType } from '../../shared/types'
import { rpcRequest } from '../lib/rpc'
import { useBtcAccounts } from './useBtcAccounts'

const DEFAULT_LTC_ACCOUNTS = [0]

function bitcoinTypes(account?: BtcAccount) {
  return swapReceiveTypes('bitcoin', account?.xpubs.some(x => x.scriptType === 'p2tr'))
    .filter(type => account?.xpubs.some(x => x.scriptType === type.scriptType))
}

/** Keep both payout choices local to this swap. Neither should change the
 * account selected for Receive or for spending on the asset page. */
export function useSwapReceive(chainId: string | undefined, cached: string, session: string, hidden = false) {
  const chain = CHAINS.find(c => c.id === chainId)
  const bitcoin = chainId === 'bitcoin'
  const litecoin = chainId === 'litecoin'
  const selectable = bitcoin || litecoin
  const btc = useBtcAccounts(bitcoin, session)
  const active = btc.btcAccounts.selectedXpub
  const scope = useMemo(() => ({ chainId, session, hidden }), [chainId, session, hidden])
  type Choice = { scope: typeof scope; accountIndex: number | 'adding' | 'failed'; scriptType?: BtcScriptType }
  const [choice, setChoice] = useState<Choice>()
  const selected = choice?.scope === scope ? choice : undefined
  const [retry, setRetry] = useState(0)
  const [listRetry, setListRetry] = useState(0)
  const [ltcList, setLtcList] = useState<{ scope: typeof scope; accounts?: number[] }>()
  useEffect(() => {
    if (!litecoin || hidden) return
    let current = true
    rpcRequest<{ accounts: number[] }>('getUtxoAccounts', { chainId: 'litecoin' }, 15_000, () => current)
      .then(result => {
        if (!current) return
        const accounts = result.accounts.filter(isAccountIndex)
        setLtcList({ scope, accounts: accounts.includes(0) ? accounts : undefined })
      })
      .catch(() => { if (current) setLtcList({ scope }) })
    return () => { current = false }
  }, [litecoin, hidden, scope, listRetry])
  const ltc = ltcList?.scope === scope ? ltcList : undefined
  const accounts = bitcoin ? btc.btcAccounts.accounts.map(a => a.accountIndex).filter(isAccountIndex)
    : litecoin ? ltc?.accounts ?? DEFAULT_LTC_ACCOUNTS : []
  const requested = selected?.accountIndex ?? active?.accountIndex ?? 0
  const adding = requested === 'adding'
  const accountIndex = isAccountIndex(requested) && accounts.includes(requested) ? requested : undefined
  const account = btc.btcAccounts.accounts.find(a => a.accountIndex === accountIndex)
  const types = bitcoin ? bitcoinTypes(account) : swapReceiveTypes(chainId)
  const wanted = selected?.scriptType ?? active?.scriptType ?? chain?.scriptType
  const type = types.find(option => option.scriptType === wanted)
  const scriptType = type?.scriptType
  const receiveAccount = useMemo(() => scriptType && accountIndex !== undefined
    ? { scriptType, accountIndex } : undefined, [scriptType, accountIndex])
  const trackedLitecoin = litecoin && accountIndex !== 0 ? ltc?.accounts : undefined
  const accountsIncomplete = bitcoin ? btc.btcAccounts.restoreIncomplete : !!ltc && !ltc.accounts

  // Keep the current format where supported. In particular, do not request
  // Taproot on an account that only has the three standard Bitcoin xpubs.
  const choiceFor = (index: number, btcAccount?: BtcAccount): Choice => {
    const options = bitcoin ? bitcoinTypes(btcAccount) : types
    const next = options.find(t => t.scriptType === wanted) ?? options.find(t => t.scriptType === 'p2wpkh') ?? options[0]
    return { scope, accountIndex: index, scriptType: next?.scriptType }
  }
  const nextLtc = litecoin && ltc?.accounts ? Math.max(...ltc.accounts) + 1 : undefined
  const canAdd = !adding && (bitcoin
    ? !!accounts.length && !btc.loading && !btc.btcAccounts.restoreIncomplete
    : isAccountIndex(nextLtc))
  const addAccount = async () => {
    if (!canAdd) return
    // Remove the old destination immediately, even if the device pushes an
    // updated account list before the add RPC resolves.
    const pending: Choice = { scope, accountIndex: 'adding', scriptType }
    setChoice(pending)
    let result: Choice = { scope, accountIndex: 'failed', scriptType }
    if (bitcoin) {
      const updated = await btc.addAccount()
      const added = updated?.accounts.filter(a => isAccountIndex(a.accountIndex) && !accounts.includes(a.accountIndex))
      if (added?.length === 1) result = choiceFor(added[0].accountIndex, added[0])
    } else if (isAccountIndex(nextLtc)) {
      try {
        const saved = await rpcRequest<{ saved: number; account: number }>('addUtxoAccount',
          { chainId: 'litecoin', level: nextLtc }, 60_000)
        if (saved.account === nextLtc && saved.saved > 0) {
          setLtcList(prev => prev?.scope === scope ? { scope, accounts: [...accounts, nextLtc] } : prev)
          result = choiceFor(nextLtc)
        }
      } catch { /* Leave the destination blank until the user chooses again. */ }
    }
    setChoice(prev => prev === pending ? result : prev)
  }

  // A balance row can carry a legacy address, a different account, or an
  // extended key. Always request the selected BTC/LTC path from the device.
  const fallback = selectable ? '' : cached
  const target = useMemo(() => {
    if (!chain || chain.chainFamily === 'evm' || fallback || (selectable && !receiveAccount)) return
    const params = receiveAccount ? swapReceiveRequest(chain, receiveAccount, trackedLitecoin) : {
      addressNList: chain.defaultPath, showDisplay: false, coin: chain.coin,
      ...(chain.scriptType ? { scriptType: chain.scriptType } : {}),
    }
    return { chain, params, receiveAccount, trackedLitecoin }
  }, [chain, fallback, selectable, receiveAccount, trackedLitecoin, retry, session])
  const [reply, setReply] = useState<{ target: typeof target; address: string }>()
  useEffect(() => {
    if (!target) return
    let current = true
    rpcRequest<string | { address?: string }>(target.chain.rpcMethod, target.params, 60_000, () => current)
      .then(result => {
        if (!current) return
        const address = typeof result === 'string' ? result : result?.address || ''
        const valid = !target.receiveAccount || matchesSwapReceiveAddress(target.chain, target.receiveAccount, address, target.trackedLitecoin)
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
    accounts, accountIndex, adding, addAccount, canAdd, addFailed: requested === 'failed',
    accountsIncomplete,
    path: receiveAccount && target?.params.addressNList,
    pending: adding || (!!target && !resolved) || btc.loading,
    failed: (!!resolved && !resolved.address) || (selectable && !adding && !btc.loading && !receiveAccount),
    select: (scriptType: BtcScriptType) => {
      if (accountIndex !== undefined) setChoice({ scope, accountIndex, scriptType })
    },
    selectAccount: (index: number) => {
      if (accounts.includes(index)) setChoice(choiceFor(index, btc.btcAccounts.accounts.find(a => a.accountIndex === index)))
    },
    retry: () => {
      if (bitcoin && (!type || accountsIncomplete)) void btc.refresh()
      if (litecoin && (accountIndex === undefined || accountsIncomplete)) setListRetry(n => n + 1)
      setRetry(n => n + 1)
    },
  }
}
