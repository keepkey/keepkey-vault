import type { EvmAddressChainBalance } from './types'
import { normalizeAssetCaip } from './balance-reconciliation'

/** Reads are stamped when they start. A slow bulk refresh must not overwrite
 * a newer post-transaction response for the same owner and chain. */
export function shouldApplyOwnerBalanceSnapshot(
  existing: { updatedAt?: number } | undefined,
  incoming: { updatedAt?: number },
): boolean {
  if (existing?.updatedAt === undefined || !Number.isFinite(existing.updatedAt)) return true
  return incoming.updatedAt !== undefined && Number.isFinite(incoming.updatedAt)
    && incoming.updatedAt >= existing.updatedAt
}

export class OwnerBalanceWatermarks {
  private readonly reads = new Map<string, number>()
  private readonly ownerReads = new Map<string, number>()
  beginRead(owner: string, chainId: string | undefined, readStartedAt?: number): void {
    if (readStartedAt === undefined || !Number.isFinite(readStartedAt)) return
    const lower = owner.toLowerCase()
    const map = chainId === undefined ? this.ownerReads : this.reads
    const key = chainId === undefined ? lower : `${lower}:${chainId}`
    map.set(key, Math.max(map.get(key) ?? readStartedAt, readStartedAt))
  }
  accept(owner: string, chainId: string, incoming: { updatedAt?: number }): boolean {
    const key = `${owner.toLowerCase()}:${chainId}`
    const chainRead = this.reads.get(key), ownerRead = this.ownerReads.get(owner.toLowerCase())
    const previous = chainRead === undefined ? ownerRead : ownerRead === undefined ? chainRead : Math.max(chainRead, ownerRead)
    if (!shouldApplyOwnerBalanceSnapshot(previous === undefined ? undefined : { updatedAt: previous }, incoming)) return false
    if (incoming.updatedAt !== undefined && Number.isFinite(incoming.updatedAt)) this.reads.set(key, incoming.updatedAt)
    return true
  }
  clear(): void { this.reads.clear(); this.ownerReads.clear() }
}

/** A delayed refresh must preserve data already obtained by a newer read. */
export function resetOwnerChainBalances(
  balances: Record<string, EvmAddressChainBalance> | undefined,
  chainId?: string,
  readStartedAt?: number,
): Record<string, EvmAddressChainBalance> {
  return Object.fromEntries(Object.entries(balances || {}).filter(([id, balance]) =>
    (chainId !== undefined && id !== chainId)
    || (readStartedAt !== undefined && balance.updatedAt !== undefined && balance.updatedAt > readStartedAt)))
}

const amount = (value: string | undefined) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * A single-chain read the provider did not confirm (stale or degraded, e.g. an
 * expired Zerion snapshot) must not make an owner row lose what it already
 * knew (KEEPKEY-278): its native can come back missing or 0 and its token list
 * short. Keep the previous native unless the chain itself answered
 * (`onChainNative`, an eth_getBalance read) or the provider sent a positive
 * figure, and keep every previous token the read left out. A confirmed read is
 * returned as is, so a token that is really gone does go.
 */
export function mergeUnconfirmedOwnerBalance(
  previous: EvmAddressChainBalance | undefined,
  incoming: EvmAddressChainBalance,
  onChainNative?: string,
): EvmAddressChainBalance {
  if (incoming.syncState === 'confirmed') return incoming
  const incomingNative = amount(incoming.balance), previousNative = amount(previous?.balance)
  const price = incomingNative > 0 && incoming.nativeBalanceUsd > 0 ? incoming.nativeBalanceUsd / incomingNative
    : previousNative > 0 && (previous?.nativeBalanceUsd ?? 0) > 0 ? previous!.nativeBalanceUsd / previousNative : 0
  let balance = incoming.balance, nativeBalanceUsd = incoming.nativeBalanceUsd
  if (onChainNative !== undefined && Number.isFinite(Number(onChainNative))) {
    balance = onChainNative
    nativeBalanceUsd = amount(onChainNative) * price
  } else if (incomingNative <= 0 && previousNative > 0) {
    balance = previous!.balance
    nativeBalanceUsd = previous!.nativeBalanceUsd
  }
  const rows = new Map<string, NonNullable<EvmAddressChainBalance['tokens']>[number]>()
  for (const token of [...(incoming.tokens ?? []), ...(previous?.tokens ?? [])]) {
    const key = normalizeAssetCaip(token.caip)
    if (!rows.has(key)) rows.set(key, token)
  }
  const tokens = [...rows.values()]
  const defiPositions = incoming.defiPositions?.length ? incoming.defiPositions : previous?.defiPositions
  const balanceUsd = nativeBalanceUsd
    + tokens.reduce((sum, token) => sum + (token.balanceUsd || 0), 0)
    + (defiPositions ?? []).reduce((sum, position) => sum + (position.balanceUsd || 0), 0)
  return {
    ...incoming,
    balance,
    nativeBalanceUsd,
    balanceUsd,
    tokens: tokens.length ? tokens : undefined,
    defiPositions: defiPositions?.length ? defiPositions : undefined,
    confirmedAssetCaips: [],
  }
}
