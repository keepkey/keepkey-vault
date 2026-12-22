import { expect, test } from 'bun:test'
import { amountExceeds, decimalToBaseUnits, fractionOfMax, l1DataFeeBufferWei, nativeMaxSpendableAmount, tokenMaxSpendableAmount } from '../src/shared/max-send'
import { usdToCryptoAmount } from '../src/shared/locale'

// KEEPKEY-294: shown == built == reviewed, in base units, and never over the balance,
// for ETH 18, ERC-20 6 and 18, BTC 8, SOL 9, ATOM 6 and Base (L1 fee); crypto, USD,
// 25%, 50%, MAX and one base unit; price normal, absent and changing.
test('SendForm amount matrix: shown, built and reviewed amounts agree in base units', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/send-form-amount-matrix.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 240_000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({ rows: 126, failures: [] })
}, 245_000)

test('amounts compare exactly in base units, not as floats', () => {
  expect(amountExceeds('1.000000000000000001', '1')).toBe(true)
  expect(amountExceeds('1000000000.00000001', '1000000000')).toBe(true)
  expect(amountExceeds('1.000000000000000000', '1')).toBe(false)
  expect(amountExceeds('0.5', '1e-7')).toBe(true)
  expect(amountExceeds('0.0000001', '1e-7')).toBe(false)
  expect(amountExceeds('0.00000011', '1e-7')).toBe(true)
})

test('rounding never spends more than the balance or more USD than typed', () => {
  for (const [balance, decimals] of [['1.5', 18], ['250.5', 6], ['1.000000000000000001', 18], ['0.5', 8], ['3', 9], ['12', 6], ['0.00000003', 8]] as const) {
    const total = decimalToBaseUnits(balance, decimals)!
    for (const percent of [25, 50] as const) {
      const part = fractionOfMax(balance, decimals, percent)
      if (part !== null) expect(decimalToBaseUnits(part, decimals)! <= total * BigInt(percent) / 100n).toBe(true)
    }
    // A native MAX keeps the fee (or reserve) back.
    const max = nativeMaxSpendableAmount(balance, decimals, '0.00000001')
    expect(decimalToBaseUnits(max, decimals)! + decimalToBaseUnits('0.00000001', decimals)! <= total || max === '0').toBe(true)
    expect(decimalToBaseUnits(tokenMaxSpendableAmount(balance, decimals), decimals)! <= total).toBe(true)
  }
  // Base and Optimism hold the L1 data fee back on a native MAX; mainnet does not.
  expect(l1DataFeeBufferWei('base') > 0n && l1DataFeeBufferWei('optimism') > 0n && l1DataFeeBufferWei('ethereum') === 0n).toBe(true)
  for (const [usd, price, decimals] of [['100', 2000, 18], ['12.34', 97345.12, 8], ['10', 0.9997, 6], ['25', 150.25, 9], ['0.01', 97345.12, 8]] as const) {
    const native = usdToCryptoAmount(usd, price, decimals)
    expect(Number(native) * price <= Number(usd) + 1e-9).toBe(true)
  }
  // Below one base unit converts to zero, never up to one unit.
  expect(usdToCryptoAmount('0.000000001', 97345.12, 8)).toBe('0')
})
