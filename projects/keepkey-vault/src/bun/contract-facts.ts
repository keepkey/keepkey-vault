import type { SigningRequestInfo } from '../shared/types'
import { getCachedBalances, getPriorEvmCalls } from './db'
import { approvalSummary } from '../shared/approval-summary'
import { getErc20Decimals, getTokenMetadata } from './evm-rpc'
import { getEvmSimulationEndpoint } from './evm-simulation-config'
import { addThorDepositFacts } from './thor-vaults'

/** A self-reported name as plain text: no quotes, control, bidi or zero-width
 *  characters, so it cannot pose as a Desktop sentence. */
export const plain = (s: unknown) => String(s ?? '').replace(/["'`\u2018\u2019\u201C\u201D\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 32)

/** Read decimals() for the unreviewed tokens the card would otherwise show in
 *  smallest units, through this chain's usual read path. Never throws, and
 *  nothing is guessed: without an answer the card keeps the raw number. */
export async function addTokenDecimals(info: SigningRequestInfo, read = getErc20Decimals): Promise<void> {
  try {
    const units = approvalSummary(info)?.facts?.flatMap((f) => (f.units?.amount ? [f.units] : [])) ?? []
    const found: Record<string, number> = {}
    await Promise.all([...new Map(units.map((u) => [u.token.toLowerCase(), u.chainId]))].slice(0, 4).map(async ([token, chainId]) => {
      if (!/^0x[0-9a-f]{40}$/.test(token) || !Number.isSafeInteger(chainId) || chainId <= 0) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const decimals = await Promise.race([
          read(getEvmSimulationEndpoint(chainId), token),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 3000) }),
        ])
        if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 36) found[token] = decimals
      } catch { /* no answer: say nothing */ } finally { clearTimeout(timer) }
    }))
    if (Object.keys(found).length) info.tokenDecimals = { ...info.tokenDecimals, ...found }
  } catch { /* the card stands without it */ }
}

/** The same for the unreviewed tokens a Safe batch names, with the symbol each gives itself. */
export async function addCallTokens(info: SigningRequestInfo, read = getTokenMetadata): Promise<void> {
  try {
    const chainId = Number(info.chainId)
    const tokens = [...new Set(approvalSummary(info)?.calls?.flatMap((c) => c.tokens ?? []))].slice(0, 6)
    if (!tokens.length || !Number.isSafeInteger(chainId) || chainId <= 0) return
    await Promise.all(tokens.map(async (token) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const meta = await Promise.race([read(getEvmSimulationEndpoint(chainId), token),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 3000) })])
        const symbol = plain(meta.symbol)
        if (!symbol || !Number.isInteger(meta.decimals) || meta.decimals < 0 || meta.decimals > 36) return
        info.tokenDecimals = { ...info.tokenDecimals, [token]: meta.decimals }
        info.tokenSymbols = { ...info.tokenSymbols, [token]: symbol }
      } catch { /* no answer: the call stays unread */ } finally { clearTimeout(timer) }
    }))
  } catch { /* the card stands without it */ }
}

/** What this computer knows about the contract a blind EVM call goes to, for
 *  the approval card only (never for the caller): `account`'s earlier on-chain
 *  transactions to it, and the token name it reports. `account` is the
 *  address known to be the signing key, or undefined when that is unchecked.
 *  Never throws. `deviceId` is left out for a passphrase wallet, like the
 *  balance cache. */
export async function addContractFacts(info: SigningRequestInfo, deviceId: string | undefined, account: string | undefined): Promise<void> {
  // A THORChain/Maya deposit the device shows still pays a vault it cannot check.
  await Promise.all([addThorDepositFacts(info, deviceId), addTokenDecimals(info), addCallTokens(info)])
  const chainId = Number(info.chainId)
  const to = String(info.to || '').toLowerCase()
  if (info.method !== '/eth/sign-transaction' || !info.needsBlindSigning || !Number.isSafeInteger(chainId) || chainId <= 0 || !/^0x[0-9a-f]{40}$/.test(to)) return
  if (account) info.priorUse = getPriorEvmCalls(account, to, chainId) ?? undefined
  try {
    // The portfolio already holds the name of a token this wallet owns.
    const caip = `eip155:${chainId}/erc20:${to}`
    const cached = deviceId ? getCachedBalances(deviceId)?.balances.flatMap((b) => b.tokens ?? []).find((t) => t.caip?.toLowerCase() === caip) : undefined
    const meta = cached ?? await Promise.race([
      getTokenMetadata(getEvmSimulationEndpoint(chainId), to),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ])
    const symbol = plain(meta.symbol)
    if (symbol) info.contractName = { name: plain(meta.name) || symbol, symbol }
  } catch { /* not a token, or no answer in time: say nothing */ }
}
