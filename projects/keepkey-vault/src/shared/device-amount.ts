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

/** zcash_format_amount() (fsm_msg_zcash.h, 7.17): always all 8 decimals, never
 *  trimmed, and always " ZEC" ("0.00050000 ZEC", "1.00000000 ZEC"). */
function zcashFormatAmount(zats: bigint): string {
  return `${zats / 100_000_000n}.${(zats % 100_000_000n).toString().padStart(8, '0')} ZEC`
}

// ethereumFormatAmount's native suffix by EIP-155 chain id (ethereum.c @ 378cf30),
// listed only where it is the symbol Desktop shows. Others print something else:
// Optimism " OP", Polygon " MATIC", Base and Arbitrum no suffix at all.
// No AVAX: its ' AVAX' suffix arrived in 7.15 (rc28); 7.14.3, still Latest, prints a bare number.
const EVM_NATIVE_SUFFIX: Record<string, string> = { '1': 'ETH', '56': 'BNB', '100': 'xDAI' }
// ethereumFormatAmount writes into a 32-byte buffer.
const EVM_AMOUNT_MAX_CHARS = 31

export interface DeviceAmountInput {
  chainFamily: string
  /** Desktop chain id ('bitcoin', 'zcash', ...): Zcash signs through its own
   *  PCZT flow, which prints amounts in another format. */
  chain?: string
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
 * - Zcash (PCZT, firmware 7.17+, the only way Desktop sends ZEC): zcash_format_amount.
 * - Other UTXO: coin_amnt_to_str.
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
  if (input.chain === 'zcash') return input.decimals === 8 ? zcashFormatAmount(units) : null
  if (input.chainFamily === 'utxo' && input.decimals === 8) return `${coinAmountToStr(units)} ${input.symbol}`
  if (input.chainFamily !== 'evm' || input.decimals !== 18 || units === 0n) return null
  if (units < 1_000_000_000n) return `${units} Wei`
  if (EVM_NATIVE_SUFFIX[input.chainId ?? ''] !== input.symbol) return null
  const text = `${bnFormat(units, 18)} ${input.symbol}`
  return text.length <= EVM_AMOUNT_MAX_CHARS ? text : null
}
