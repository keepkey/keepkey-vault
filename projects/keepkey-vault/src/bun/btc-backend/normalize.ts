/**
 * Pure Pioneer-response normalizers — no imports, no side effects, so they're
 * unit-testable without dragging in the electrobun/pioneer module chain.
 */
import type { BtcUtxo, BtcFeeRates } from './types'

/** Pioneer historically returns application failures as successful HTTP
 * responses. Never let a money-path adapter reinterpret one as empty data. */
export function assertPioneerSuccess(resp: any, operation: string): any {
  for (const layer of [resp, resp?.data, resp?.data?.data]) {
    if (layer && typeof layer === 'object' && layer.success === false) {
      const reason = typeof layer.error === 'string' ? layer.error : 'Pioneer reported failure'
      throw new Error(`${operation} failed: ${reason}`)
    }
  }
  return resp
}

/** Pioneer ListUnspent double-wraps (Swagger + Axios). Peel to the array. */
export function unwrapUtxos(resp: any): any[] {
  const utxos = Array.isArray(resp) ? resp
    : Array.isArray(resp?.data) ? resp.data
    : Array.isArray(resp?.data?.data) ? resp.data.data
    : Array.isArray(resp?.utxos) ? resp.utxos
    : undefined
  if (!utxos) throw new Error('ListUnspent failed: malformed Pioneer response')
  return utxos
}

export function normalizeUtxo(u: any): BtcUtxo {
  const value = Number(u?.value)
  if (typeof u?.txid !== 'string' || u.txid.length === 0) {
    throw new Error('ListUnspent failed: UTXO omitted txid')
  }
  if (!Number.isSafeInteger(u?.vout) || u.vout < 0) {
    throw new Error(`ListUnspent failed: invalid vout for ${u.txid}`)
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`ListUnspent failed: invalid satoshi value for ${u.txid}:${u.vout}`)
  }
  return {
    txid: u.txid,
    vout: u.vout,
    value,
    hex: u.tx?.hex || u.hex || undefined,
    scriptType: u.scriptType || undefined,
    path: u.path || undefined,
    address: u.address || u.addr || undefined,
  }
}

/** Pioneer fee response → sat/vByte. Auto-detects legacy sat/kB responses
 * (values >500) until Pioneer exposes an explicit unit field. */
export function normalizeFeeRates(resp: any): BtcFeeRates {
  const d = resp?.data || resp || {}
  const fast = d.fastest ?? d.fast
  const vals = [d.slow, d.average, fast].filter(
    (v: any): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
  )
  if (vals.length === 0) throw new Error('GetFeeRate failed: Pioneer returned no valid fee rates')
  const perKb = vals.some((v) => v > 500)
  const fallback = vals[0]
  const conv = (v: number | undefined) =>
    Math.max(1, Math.ceil((typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback) / (perKb ? 1000 : 1)))
  return {
    slow: conv(d.slow ?? d.average),
    average: conv(d.average ?? fast),
    fast: conv(fast ?? d.average),
  }
}

export function extractTxid(resp: any): string | undefined {
  const d = resp?.data || resp
  return d?.txid || d?.tx_hash || d?.hash || undefined
}

/** Axios adds one data layer and LookupUtxoTx adds another. */
export function extractRawTxHex(resp: any): string | undefined {
  const candidates = [
    resp?.data?.data?.hex,
    resp?.data?.hex,
    resp?.data?.tx?.hex,
    resp?.hex,
    resp?.tx?.hex,
  ]
  return candidates.find((value): value is string => typeof value === 'string' && value.length > 0)
}

const SATS_PER_BTC = 100_000_000n
const MAX_SATS = 21_000_000n * SATS_PER_BTC

/** One value read as whole satoshis: a digit string, or an integer JSON number. */
function readSats(value: unknown): bigint | null {
  if (typeof value === 'string') return /^(0|[1-9][0-9]{0,15})$/.test(value) ? checked(BigInt(value)) : null
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? checked(BigInt(value)) : null
  return null
}

/**
 * One value read as BTC, converted to satoshis exactly from its decimal text (no float math).
 * A string must be an exact amount (at most 8 decimals). A JSON number is a double, so its
 * shortest text is used and rounded to the nearest satoshi when it is within float noise of
 * one (0.1 + 0.2 = 0.30000000000000004 is 30,000,000 sats); anything farther is not read.
 */
function readBtc(value: unknown): bigint | null {
  const text = typeof value === 'string' ? value.trim()
    : typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value)
    : null
  if (text === null) return null
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text)
  if (!match) return null
  const fraction = match[2] || ''
  // No real amount needs a long mantissa or a large exponent: bound the BigInt work on a bad answer.
  const exponent = Number(match[3] || 0)
  if (Math.abs(exponent) > 30 || match[1].length + fraction.length > 40) return null
  const digits = BigInt(match[1] + fraction)
  // value = digits * 10^(exponent - fraction.length) BTC = digits * 10^(8 + exponent - fraction.length) sats
  const shift = 8 + exponent - fraction.length
  if (shift >= 0) return checked(digits * 10n ** BigInt(shift))
  const unit = 10n ** BigInt(-shift)
  const whole = digits / unit
  const rest = digits % unit
  if (rest === 0n) return checked(whole)
  if (typeof value === 'string') return null
  // Within 1/10,000 of a satoshi: float noise, not a sub-satoshi amount.
  if (rest * 10_000n <= unit) return checked(whole)
  if ((unit - rest) * 10_000n <= unit) return checked(whole + 1n)
  return null
}

function checked(sats: bigint): bigint | null {
  return sats >= 0n && sats <= MAX_SATS ? sats : null
}

/**
 * A Pioneer LookupUtxoTx transaction with every input and output value as a satoshi string,
 * or null when that cannot be proven. The server's unit is not fixed: without an API key it
 * sends inputs as sats strings, with one as BTC numbers (1 can be 1 BTC or 1 sat), while
 * outputs, `fees` and `valueIn` stay sats. So every reading (inputs and outputs, each in sats
 * or BTC) is tried, and the one kept is the only one where Σinputs = valueIn and
 * Σinputs − Σoutputs = fees. No reading, or two giving different sats, is not proven (readings
 * that give the same sats, such as outputs of 0, count as one). The answer is not
 * mutated; the copy carries `fees` and `valueIn` as sats strings.
 */
export function normalizeUtxoLookupTx(tx: any): any | null {
  if (!tx || typeof tx !== 'object' || !Array.isArray(tx.vin) || !Array.isArray(tx.vout) || !tx.vin.length || !tx.vout.length) return null
  const valueIn = readSats(tx.valueIn)
  const fees = readSats(tx.fees)
  if (valueIn === null || fees === null) return null
  const readAll = (rows: any[], read: (value: unknown) => bigint | null) => {
    const values: bigint[] = []
    for (const row of rows) {
      const sats = read(row?.value)
      if (sats === null) return null
      values.push(sats)
    }
    return values
  }
  const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n)
  const closing: Array<{ vin: bigint[]; vout: bigint[] }> = []
  for (const readIn of [readSats, readBtc]) {
    const vin = readAll(tx.vin, readIn)
    if (!vin || sum(vin) !== valueIn) continue
    for (const readOut of [readSats, readBtc]) {
      const vout = readAll(tx.vout, readOut)
      if (!vout || sum(vin) - sum(vout) !== fees) continue
      // 0 is 0 in sats and in BTC: readings that give the same sats are one reading, not two.
      const same = (a: bigint[], b: bigint[]) => a.length === b.length && a.every((value, i) => value === b[i])
      if (!closing.some(other => same(other.vin, vin) && same(other.vout, vout))) closing.push({ vin, vout })
    }
  }
  if (closing.length !== 1) return null
  const [reading] = closing
  return {
    ...tx,
    vin: tx.vin.map((row: any, i: number) => ({ ...row, value: reading.vin[i].toString() })),
    vout: tx.vout.map((row: any, i: number) => ({ ...row, value: reading.vout[i].toString() })),
    fees: fees.toString(),
    valueIn: valueIn.toString(),
  }
}
