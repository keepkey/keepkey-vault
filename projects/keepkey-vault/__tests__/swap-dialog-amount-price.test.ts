import { expect, test } from 'bun:test'

test('SwapDialog: a USD draft follows the price while editing, never under review (KEEPKEY-294)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/swap-dialog-amount-price.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 90_000,
  })
  const stdout = run.stdout.toString()
  if (run.exitCode !== 0) throw new Error(run.stderr.toString() || stdout)
  const marker = 'SWAP_AMOUNT_PRICE_RESULT '
  const line = stdout.split(/\r?\n/).find(row => row.startsWith(marker))
  if (!line) throw new Error(`No fixture result\n${stdout}`)
  expect(JSON.parse(line.slice(marker.length))).toEqual({
    usdFollowsPrice: { first: '0.075', requoted: '0.0375', amount: '0.0375', field: '150' },
    activeUsdFollowsPrice: { requoted: '0.0375', amount: '0.0375', field: '150' },
    samePriceNoRequote: true,
    reviewFrozen: { phase: 'review', amount: '0.0375', requoted: false },
    cryptoFixed: { amount: '0.05', requoted: false },
    cryptoAfterPriceGap: { mode: 'fiat', field: '1000.00', amount: '0.5' },
    oneUnitOver: true,
    noSigningDeviceOrNetwork: true,
  })
}, 95_000)
