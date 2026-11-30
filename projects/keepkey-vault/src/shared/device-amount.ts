import { decimalToBaseUnits } from './max-send'

/** bn_format(..., trailing=false): every decimal the amount has, no trailing zeros. */
function bnFormat(units: bigint, decimals: number): string {
  if (decimals <= 0) return units.toString()
  const scale = 10n ** BigInt(decimals)
  const frac = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return frac ? `${units / scale}.${frac}` : `${units / scale}`
}

/** coin_amnt_to_str() (coins.c @ 378cf30): 8 decimals, least significant zeros
 *  dropped, and a bare ".0" for a whole amount ("1.0 BTC"). */
function coinAmountToStr(sats: bigint): string {
  const whole = sats / 100_000_000n, fraction = sats % 100_000_000n
  return fraction > 0n ? `${whole}.${fraction.toString().padStart(8, '0').replace(/0+$/, '')}` : `${whole}.0`
}

// ethereumFormatAmount's native suffix by EIP-155 chain id (ethereum.c @ 378cf30),
// listed only where it is the symbol Desktop shows. Others print something else:
// Optimism " OP", Polygon " MATIC", Base and Arbitrum no suffix at all.
const EVM_NATIVE_SUFFIX: Record<string, string> = { '1': 'ETH', '56': 'BNB', '100': 'xDAI', '43114': 'AVAX' }
// ethereumFormatAmount writes into a 32-byte buffer.
const EVM_AMOUNT_MAX_CHARS = 31

export interface DeviceAmountInput {
  chainFamily: string
  /** Decimals of what is sent: the chain's, or the token's. */
  decimals: number
  isToken: boolean
  symbol: string
  /** EIP-155 chain id (EVM): the firmware picks the native suffix from it. */
  chainId?: string
}

/**
 * The amount as the KeepKey (firmware 378cf30) prints it on its confirm screen,
 * so the review can be compared with the screen character by character.
 * - UTXO: coin_amnt_to_str.
 * - EVM native: ethereumFormatAmount; below 1 gwei in Wei, else every decimal
 *   without trailing zeros, on the chains whose suffix is the shown symbol.
 * Returns null whenever the device's text is not known for this send (tokens,
 * other chain families, other EVM chains, unparseable amounts): the caller then
 * shows the exact amount without claiming it is what the KeepKey prints.
 */
export function deviceAmountText(amount: string, input: DeviceAmountInput): string | null {
  if (input.isToken) return null
  const units = decimalToBaseUnits(amount, input.decimals)
  if (units === null) return null
  if (input.chainFamily === 'utxo' && input.decimals === 8) return `${coinAmountToStr(units)} ${input.symbol}`
  if (input.chainFamily !== 'evm' || input.decimals !== 18 || units === 0n) return null
  if (units < 1_000_000_000n) return `${units} Wei`
  if (EVM_NATIVE_SUFFIX[input.chainId ?? ''] !== input.symbol) return null
  const text = `${bnFormat(units, 18)} ${input.symbol}`
  return text.length <= EVM_AMOUNT_MAX_CHARS ? text : null
}
