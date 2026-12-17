import { expect, test } from 'bun:test'

test('AmountField: a USD draft follows the price while editing, never while disabled (KEEPKEY-294)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/amount-field-price.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    usdFollowsPrice: { unit: 'USD', field: '100', amount: '0.001' },
    disabledFrozen: '0.001',
    resumed: '0.0005',
    cryptoFixed: { field: '0.002', amount: '0.002' },
    fractionFixed: { field: '25000.00', amount: '0.25' },
    cryptoAfterPriceGap: { unit: 'USD', field: '25000.00', amount: '0.5' },
  })
}, 35000)
