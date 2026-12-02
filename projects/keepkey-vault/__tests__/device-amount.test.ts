import { describe, expect, test } from 'bun:test'
import { deviceAmountText } from '../src/shared/device-amount'

const btc = { chainFamily: 'utxo', decimals: 8, isToken: false, symbol: 'BTC' }
const eth = { chainFamily: 'evm', decimals: 18, isToken: false, symbol: 'ETH', chainId: '1' }
const base = { ...eth, chainId: '8453' }

describe('the amount as the KeepKey prints it (firmware 378cf30)', () => {
  test('Zcash: zcash_format_amount (PCZT, 7.17), all 8 decimals, never trimmed, " ZEC"', () => {
    const zec = { chainFamily: 'utxo', chain: 'zcash', decimals: 8, isToken: false, symbol: 'ZEC' }
    expect(deviceAmountText('0.0005', zec)).toBe('0.00050000 ZEC')
    expect(deviceAmountText('1', zec)).toBe('1.00000000 ZEC')
    expect(deviceAmountText('12.3456789', zec)).toBe('12.34567890 ZEC')
    expect(deviceAmountText('0.00000001', zec)).toBe('0.00000001 ZEC')
    // Not coin_amnt_to_str, which every other UTXO chain uses.
    expect(deviceAmountText('0.0005', { ...btc, chain: 'bitcoin' })).toBe('0.0005 BTC')
  })
  test('UTXO: coin_amnt_to_str, 8 decimals, trailing zeros dropped, ".0" when whole', () => {
    expect(deviceAmountText('0.12345678', btc)).toBe('0.12345678 BTC')
    expect(deviceAmountText('0.00050000', btc)).toBe('0.0005 BTC')
    expect(deviceAmountText('1', btc)).toBe('1.0 BTC')
    expect(deviceAmountText('90071992.54740993', btc)).toBe('90071992.54740993 BTC')
  })
  test('EVM native: ethereumFormatAmount, all 18 decimals, no rounding; Wei below 1 gwei', () => {
    expect(deviceAmountText('0.119948700000000001', eth)).toBe('0.119948700000000001 ETH')
    expect(deviceAmountText('1.5', eth)).toBe('1.5 ETH')
    expect(deviceAmountText('0.000000000999999999', eth)).toBe('999999999 Wei')
  })
  test('no claim where the device prints something else or the format is not known', () => {
    // ethereumFormatAmount: Base has no suffix, Optimism prints " OP", Polygon " MATIC".
    expect(deviceAmountText('0.1199487', base)).toBeNull()
    expect(deviceAmountText('0.1199487', { ...eth, chainId: '10' })).toBeNull()
    expect(deviceAmountText('1', { ...eth, symbol: 'POL', chainId: '137' })).toBeNull()
    // Below 1 gwei every chain prints Wei; a zero value prints "message".
    expect(deviceAmountText('0.000000000999999999', base)).toBe('999999999 Wei')
    expect(deviceAmountText('0', eth)).toBeNull()
    // Longer than the firmware's 32-byte amount buffer.
    expect(deviceAmountText('123456789.123456789012345678', eth)).toBeNull()
    expect(deviceAmountText('27.495919', { chainFamily: 'evm', decimals: 6, isToken: true, symbol: 'USDC', chainId: '1' })).toBeNull()
    expect(deviceAmountText('1.245000000', { chainFamily: 'ton', decimals: 9, isToken: false, symbol: 'TON' })).toBeNull()
    expect(deviceAmountText('abc', btc)).toBeNull()
  })
  test('AVAX never claims the device text: 7.14.3 prints it without a unit', () => {
    expect(deviceAmountText('0.5', { chainFamily: 'evm', decimals: 18, isToken: false, symbol: 'AVAX', chainId: '43114' })).toBeNull()
  })
})
