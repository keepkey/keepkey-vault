/**
 * BtcBackend — the single seam for Bitcoin blockchain data.
 *
 * Pioneer's entire BTC surface is four ops: list UTXOs, fee rate, broadcast,
 * raw-tx-hex. Route them through this interface and both self-host (own node)
 * and offline (device-only) become "just another backend" instead of a rewrite.
 *
 * ISOLATION RULE: implementations live in sibling files and must NOT import
 * `../pioneer` — the ONLY exception is `pioneer.ts` (the default adapter).
 * Keeping node clients Pioneer-free is the whole point of this module.
 */

export type BtcBackendKind = 'pioneer' | 'core' | 'electrum' | 'blockbook' | 'esplora' | 'device-only'

/** Normalized UTXO — satoshi-integer value, optional raw prev-tx hex for legacy inputs. */
export interface BtcUtxo {
  txid: string
  vout: number
  value: number       // satoshis (integer)
  hex?: string        // raw prev-tx hex — needed to sign non-segwit (p2pkh) inputs
  scriptType?: string
  path?: string       // full BIP32 path, e.g. m/84'/0'/0'/0/18 — drives addressNList for signing
  address?: string    // owning address (address→path fallback when path absent)
}

/** Fee rates in sat/vByte. */
export interface BtcFeeRates {
  slow: number
  average: number
  fast: number
}

export interface BtcAddressIndices {
  receiveIndex: number
  changeIndex: number
  /** False means the returned zeroes are conservative defaults, not proof that
   * address 0 is unused. The UI must surface this before an address is copied. */
  discoveryAvailable: boolean
  source: BtcBackendKind
  warning?: string
}

export interface BtcHistoryTx {
  txid: string
  timestamp?: number
  confirmations?: number
  blockHeight?: number
  /** Net wallet movement in satoshis, expressed as a positive display amount. */
  value?: string
  fee?: string
  direction: 'sent' | 'received'
  from?: string[]
  to?: string[]
  /** The full transaction (vin/vout), and the queried xpub's used addresses (address -> path).
   *  `value` counts only this xpub; History combines every xpub's addresses (KEEPKEY-276). */
  detail?: unknown
  ownAddresses?: ReadonlyMap<string, string>
}

export interface BtcAccountInfo {
  balance: string
  totalReceived: string
  totalSent: string
  txs: number
  tokens: Array<{ name: string; path?: string; transfers?: number }>
}

export interface BtcBackend {
  readonly kind: BtcBackendKind
  /** history=false → e.g. a pruned Core node via scantxoutset (balance+UTXO only). */
  readonly capabilities: { history: boolean; push: boolean }

  /** UTXOs for an xpub (gap scan) or a single address. scriptType is mandatory
   * in practice for P2TR because BIP86 uses the same xpub version as BIP44. */
  listUnspent(q: { network: string; xpub?: string; address?: string; scriptType?: string }): Promise<BtcUtxo[]>
  feeRate(network: string): Promise<BtcFeeRates>
  broadcast(q: { network: string; rawTxHex: string }): Promise<{ txid: string }>
  rawTxHex(q: { network: string; txid: string }): Promise<string | undefined>
  /** Decoded tx in Blockbook shape (vin/vout with addresses + sat values) for reports. */
  txDetail?(q: { network: string; txid: string }): Promise<any>

  /** Full account history when the backend indexes addresses (e.g. Blockbook).
   * Bitcoin Core's UTXO-set scan deliberately cannot implement this. */
  transactionHistory?(q: { network: string; xpub: string; scriptType?: string }): Promise<BtcHistoryTx[]>
  accountInfo?(q: { network: string; xpub: string; scriptType?: string }): Promise<BtcAccountInfo>

  /** Next-unused receive/change indexes require address history, not just the
   * current UTXO set. Core's scantxoutset backend deliberately omits this. */
  addressIndices?(q: { network: string; xpub: string; scriptType?: string }): Promise<BtcAddressIndices>

  /** Tip height for a "Test connection" health check. Optional — only self-host needs it. */
  tipHeight?(): Promise<number>
}

/** Blockbook's canonical BIP86 account identifier. A bare xpub cannot carry
 * P2TR intent because BIP86 intentionally kept the BIP32 `xpub` version bytes. */
export function utxoDiscoveryKey(xpub: string, scriptType?: string): string {
  if (scriptType !== 'p2tr' || xpub.startsWith('tr(')) return xpub
  return `tr(${xpub})`
}

export function unwrapUtxoDiscoveryKey(key: string): string {
  const match = /^tr\((.+)\)$/.exec(key)
  return match?.[1] || key
}
