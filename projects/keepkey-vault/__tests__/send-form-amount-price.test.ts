import { expect, test } from 'bun:test'

test('SendForm: a USD draft follows the price while editing; shown and built amounts never diverge (KEEPKEY-294)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/send-form-amount-price.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    usdFollowsPrice: { shown: { unit: 'USD', value: '100' }, built: '0.025' },
    activeUsdFollowsPrice: { shown: { unit: 'USD', value: '100' }, built: '0.025' },
    cryptoAfterPriceGap: { shown: { unit: 'USD', value: '10000.00' }, built: '5' },
    reviewUnchanged: { reviewed: '0.05', stillInReview: true, rebuilt: false },
    cryptoFixed: '0.05',
    fractionFixed: { shown: { unit: 'USD', value: '1000.00' }, built: '0.25' },
    maxFixed: { isMax: true, amount: '0' },
    oneLamportOver: true,
  })
}, 65000)
