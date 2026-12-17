import { inFlightShielded, type ExpectedShielded } from './zcash-pending'

export type ZcashPrivacyPage = 'send' | 'shield' | 'receive' | 'history'
export type ZcashPool = 'transparent' | 'shielded'

export interface ZcashScanProgress {
  percent: number
  scannedHeight: number
  tipHeight: number
  blocksPerSec: number
  etaSeconds: number
}

export interface ZcashShieldedBalance {
  confirmed: number
  pending: number
  in_flight?: number
  synced_to?: number | null
  notes_unspent?: number
  spendable_confirmed?: number
  spendable_notes_count?: number
  min_confirmations?: number
  max_send?: number
  max_deshield?: number
}

/** Wallet-scoped display cache. Unlike the sidecar response, confirmed here
 * excludes maturing notes. Never use this snapshot to build a transaction. */
export interface ZcashBalanceMemory {
  confirmed: number
  pending: number
  expected: ExpectedShielded | null
  syncedTo?: number
}

export function cachedShieldedAmounts(memory: ZcashBalanceMemory | null, now: number) {
  if (!memory) return null
  const { confirmed, pending } = memory
  const flight = inFlightShielded(memory.expected, confirmed + pending, now)
  if (![confirmed, pending, flight.pending, confirmed + pending + flight.pending]
    .every(n => Number.isSafeInteger(n) && n >= 0)) return null
  return { available: confirmed, pending: pending + flight.pending }
}

/** A new/unscanned DB can report zero. Wait for a real scan height before
 * replacing the last snapshot, including after an interrupted full rescan. */
export function reconcileShieldedBalance(live: ZcashShieldedBalance, previous: ZcashBalanceMemory | null, now: number) {
  const height = live.synced_to
  if (height == null || !Number.isSafeInteger(height) || height < (previous?.syncedTo ?? 1)) return null
  const amounts = zcashShieldedAmounts(live)
  if (!amounts) return null
  const flight = inFlightShielded(previous?.expected, live.confirmed, now)
  const memory: ZcashBalanceMemory = {
    confirmed: amounts.available, pending: live.confirmed - amounts.available,
    expected: flight.expected, syncedTo: height,
  }
  return { memory, balance: { ...live, in_flight: flight.pending } }
}

/** Pending notes are a subset of confirmed; in-flight value is not scanned yet. */
export function zcashShieldedAmounts(balance: ZcashShieldedBalance | null) {
  if (!balance) return null
  const { confirmed, pending, in_flight = 0 } = balance
  if (![confirmed, pending, in_flight].every(n => Number.isSafeInteger(n) && n >= 0) || pending > confirmed) return null
  if (balance.spendable_confirmed != null && (!Number.isSafeInteger(balance.spendable_confirmed) || balance.spendable_confirmed < 0 || balance.spendable_confirmed > confirmed)) return null
  return {
    available: balance.spendable_confirmed ?? confirmed - pending,
    pending: pending + in_flight,
    total: confirmed + in_flight,
  }
}

export function zcashScanStatus(state: { height: number | null; balanceKnown: boolean; scanRequired: boolean; scanning: boolean; error?: string | null }) {
  if (state.scanning) return 'scanning'
  if (state.error) return 'failed'
  if (state.height == null) return 'not-scanned'
  if (state.scanRequired || !state.balanceKnown) return 'needs-scan'
  return 'last-scanned'
}

export type ZcashSendRoute = 'shielded' | 'unshield' | 'tex'
/** The sidecar's shielded-only builder cannot pay a transparent recipient. */
export function zcashPrivateSendRoute(recipient: string, memo?: string): ZcashSendRoute {
  const address = recipient.trim()
  const route = address.startsWith('tex1') ? 'tex'
    : address.startsWith('t1') || address.startsWith('t3') ? 'unshield'
    : address.startsWith('u1') ? 'shielded' : null
  if (!route) throw new Error('Use a shielded unified address (u1…), transparent address (t1…/t3…), or TEX address (tex1…).')
  if (route !== 'shielded' && memo?.trim()) throw new Error('Transparent recipients cannot receive an encrypted memo. Remove the memo before sending.')
  return route
}

export function sendZcashByRoute<T>(recipient: string, memo: string | undefined, handlers: Record<ZcashSendRoute, () => Promise<T>>): Promise<T> {
  return handlers[zcashPrivateSendRoute(recipient, memo)]()
}
