export const TOKEN_MAX_DISPLAY_DECIMALS = 8

/**
 * OP-stack L2s charge an L1 data-posting fee on top of gasPrice × gasLimit.
 * A native max send keeps this much back so it is not rejected for the L1 fee.
 * Arbitrum folds its L1 cost into the gas limit, so it has no separate buffer.
 */
export const L1_DATA_FEE_CHAIN_IDS: readonly string[] = ['base', 'optimism']
export const L1_DATA_FEE_BUFFER_WEI = 50_000_000_000_000n // 0.00005 ETH

export function l1DataFeeBufferWei(chainId: string): bigint {
  return L1_DATA_FEE_CHAIN_IDS.includes(chainId) ? L1_DATA_FEE_BUFFER_WEI : 0n
}

// Fee reserve kept back on a TON send: ~0.01 TON, double when the first
// transfer also deploys the wallet. The TON builder (txbuilder/ton.ts) uses these.
export const TON_FEE_RESERVE_NANO = 10_000_000n
export const TON_DEPLOY_FEE_RESERVE_NANO = 20_000_000n
const MAX_SAFE_DECIMALS = 255

export function normalizeDecimals(decimals: unknown): number | null {
  const value = typeof decimals === 'number'
    ? decimals
    : typeof decimals === 'string' && decimals.trim() !== ''
      ? Number(decimals)
      : NaN
  if (!Number.isInteger(value) || value < 0 || value > MAX_SAFE_DECIMALS) return null
  return value
}

export function decimalToBaseUnits(amount: string, decimals: unknown): bigint | null {
  const precision = normalizeDecimals(decimals)
  if (precision === null) return null
  const normalized = String(amount || '').trim()
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null

  const [whole = '0', fraction = ''] = normalized.split('.')
  const scale = 10n ** BigInt(precision)
  const fractionalUnits = (fraction || '').slice(0, precision).padEnd(precision, '0')
  return BigInt(whole) * scale + BigInt(fractionalUnits || '0')
}

export function decimalToBaseUnitsStrict(amount: string, decimals: unknown): bigint {
  const units = decimalToBaseUnits(amount, decimals)
  if (units === null) throw new Error(`Invalid amount: ${amount}`)
  return units
}

export function baseUnitsToDecimalString(units: bigint, decimals: unknown): string {
  const precision = normalizeDecimals(decimals)
  if (precision === null || precision <= 0) return units.toString()
  const scale = 10n ** BigInt(precision)
  const whole = units / scale
  const fraction = units % scale
  if (fraction === 0n) return whole.toString()
  const frac = fraction.toString().padStart(precision, '0').replace(/0+$/, '')
  return `${whole.toString()}.${frac}`
}

/** Fractions use the spendable balance, rounded down to whole asset units.
 * A missing balance or a fraction below one unit can't populate an input. */
export function fractionOfMax(max: string | null | undefined, decimals: unknown, percent: 25 | 50): string | null {
  const units = max ? decimalToBaseUnits(max, decimals) : null
  if (units === null) return null
  const part = units * BigInt(percent) / 100n
  return part > 0n ? baseUnitsToDecimalString(part, decimals) : null
}

export function tokenMaxPrecisionReserveUnits(decimals: unknown): bigint {
  const precision = normalizeDecimals(decimals)
  if (precision === null) return 1n
  // Up to 8 decimals the display shows every unit: nothing to hide, reserve none.
  if (precision <= TOKEN_MAX_DISPLAY_DECIMALS) return 0n
  return 10n ** BigInt(precision - TOKEN_MAX_DISPLAY_DECIMALS)
}

export function tokenMaxSpendableBaseUnits(balance: string, decimals: unknown): bigint | null {
  const balanceUnits = decimalToBaseUnits(balance, decimals)
  if (balanceUnits === null) return null
  const reserveUnits = tokenMaxPrecisionReserveUnits(decimals)
  return balanceUnits > reserveUnits ? balanceUnits - reserveUnits : 0n
}

export function tokenMaxSpendableAmount(balance: string, decimals: unknown): string {
  const spendableUnits = tokenMaxSpendableBaseUnits(balance, decimals)
  if (spendableUnits === null) return balance
  return baseUnitsToDecimalString(spendableUnits, decimals)
}

export function nativeMaxSpendableAmount(balance: string, decimals: unknown, reserve: string | number): string {
  const balanceUnits = decimalToBaseUnits(balance, decimals)
  const reserveUnits = decimalToBaseUnits(String(reserve), decimals)
  if (balanceUnits === null || reserveUnits === null) return balance

  const spendableUnits = balanceUnits - reserveUnits
  if (spendableUnits <= 0n) return '0'
  return baseUnitsToDecimalString(spendableUnits, decimals)
}

const decimalParts = (value: string) => {
  const match = String(value).trim().match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i)
  if (!match || value.length > 512) return null
  const exponent = Number(match[3] ?? 0)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 512) return null
  const fraction = match[2] ?? ''
  return { units: BigInt(match[1] + fraction), scale: fraction.length - exponent }
}

/** amount > limit, compared exactly: a float rounds away the last units of an
 * 18-decimal amount (1.000000000000000001 > 1 must hold). Falls back to Number
 * only for values that are not plain decimals. */
export function amountExceeds(amount: string, limit: string): boolean {
  const a = decimalParts(amount), b = decimalParts(limit)
  if (!a || !b) return Number(amount) > Number(limit)
  const scale = Math.max(a.scale, b.scale)
  return a.units * 10n ** BigInt(scale - a.scale) > b.units * 10n ** BigInt(scale - b.scale)
}
