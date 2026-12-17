import { afterAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tonSendAmountNano } from '../src/bun/txbuilder/ton'
import {
  baseUnitsToDecimalString,
  decimalToBaseUnits,
  fractionOfMax,
  L1_DATA_FEE_BUFFER_WEI,
  l1DataFeeBufferWei,
  nativeMaxSpendableAmount,
  normalizeDecimals,
  tokenMaxPrecisionReserveUnits,
  tokenMaxSpendableAmount,
  tokenMaxSpendableBaseUnits,
  TON_DEPLOY_FEE_RESERVE_NANO,
  TON_FEE_RESERVE_NANO,
} from '../src/shared/max-send'

describe('token max send precision reserve', () => {
  test('reserves one displayed 8-decimal quantum for 18-decimal tokens', () => {
    expect(tokenMaxPrecisionReserveUnits(18)).toBe(10_000_000_000n)
    expect(tokenMaxSpendableAmount('27.49591932', 18)).toBe('27.49591931')
    expect(tokenMaxSpendableBaseUnits('27.49591932', 18)).toBe(27_495_919_310_000_000_000n)
  })

  test('low-decimal tokens send the whole balance (audit v8 B9, KEEPKEY-92)', () => {
    expect(tokenMaxPrecisionReserveUnits(6)).toBe(0n)
    expect(tokenMaxPrecisionReserveUnits(8)).toBe(0n)
    expect(tokenMaxSpendableAmount('27.495919', 6)).toBe('27.495919')
    expect(tokenMaxSpendableAmount('27.49591932', 8)).toBe('27.49591932')
    expect(tokenMaxPrecisionReserveUnits(9)).toBe(10n)
  })

  test('does not reserve a whole zero-decimal token', () => {
    expect(tokenMaxPrecisionReserveUnits(0)).toBe(0n)
    expect(tokenMaxSpendableAmount('1', 0)).toBe('1')
  })

  test('floors decimal parsing to token precision', () => {
    expect(decimalToBaseUnits('1.123456789', 6)).toBe(1_123_456n)
  })

  test('accepts numeric-string token decimals from token metadata', () => {
    expect(normalizeDecimals('18')).toBe(18)
    expect(tokenMaxSpendableAmount('27.49591932', '18')).toBe('27.49591931')
  })

  test('does not run BigInt exponent math for invalid decimals', () => {
    expect(normalizeDecimals(undefined)).toBeNull()
    expect(decimalToBaseUnits('1.23', undefined)).toBeNull()
    expect(baseUnitsToDecimalString(123n, undefined)).toBe('123')
    expect(tokenMaxSpendableAmount('1.23', undefined)).toBe('1.23')
  })

  test('returns zero when the balance cannot cover the reserve', () => {
    expect(tokenMaxSpendableAmount('0.000000001', 18)).toBe('0')
  })
})

describe('native max send fee reserve', () => {
  test('subtracts reserve in base units without rounding SOL upward', () => {
    expect(nativeMaxSpendableAmount('0.100000006', 9, '0.000005')).toBe('0.099995006')
  })

  test('returns zero when native balance cannot cover reserve', () => {
    expect(nativeMaxSpendableAmount('0.000004999', 9, '0.000005')).toBe('0')
  })

  test('leaves native max unchanged when decimals are malformed', () => {
    expect(nativeMaxSpendableAmount('1.23', undefined, '0.01')).toBe('1.23')
  })
})

const dir = mkdtempSync(join(tmpdir(), 'vault-txbuilder-load-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('native max reserves (one source each)', () => {
  test('the txbuilder module loads (a SyntaxError there stops every chain)', async () => {
    mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
    const txbuilder = await import('../src/bun/txbuilder/index')
    expect(typeof txbuilder.buildTx).toBe('function')
  })

  test('the TON builder keeps exactly the reserve max-send.ts defines', () => {
    const balance = 5_000_000_000n
    expect(BigInt(tonSendAmountNano('0', true, String(balance), false))).toBe(balance - TON_FEE_RESERVE_NANO)
    expect(BigInt(tonSendAmountNano('0', true, String(balance), true))).toBe(balance - TON_DEPLOY_FEE_RESERVE_NANO)
  })

  test('L1 data fee buffer only on Base and Optimism, not Arbitrum', () => {
    expect(['base', 'optimism', 'arbitrum', 'ethereum', 'polygon'].map(l1DataFeeBufferWei))
      .toEqual([L1_DATA_FEE_BUFFER_WEI, L1_DATA_FEE_BUFFER_WEI, 0n, 0n, 0n])
  })
})

describe('percentage shortcuts', () => {
  test('use the same fee reserve as Max', () => {
    const max = nativeMaxSpendableAmount('0.042205', 18, '0.005')
    expect(fractionOfMax(max, 18, 25)).toBe('0.00930125')
    expect(fractionOfMax(max, 18, 50)).toBe('0.0186025')
  })

  test('round down to the asset unit without floating-point conversion', () => {
    expect(fractionOfMax('1.00000003', 8, 50)).toBe('0.50000001')
    expect(fractionOfMax('9007199254740993.000000000000000007', 18, 25)).toBe('2251799813685248.250000000000000001')
    expect(fractionOfMax('7', 0, 25)).toBe('1')
    expect(fractionOfMax('1', 0, 50)).toBeNull()
    expect(fractionOfMax('0.00000001', 8, 50)).toBeNull()
    expect(fractionOfMax('1', null, 25)).toBeNull()
    expect(fractionOfMax(null, 8, 25)).toBeNull()
    expect(fractionOfMax('-1', 8, 25)).toBeNull()
  })
})
