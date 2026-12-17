import { expect, test } from 'bun:test'

// CAIP price plan V3: indicative rows read "≈ $X", unpriced rows "No price",
// and review rows are listed outside the total (synthetic rows only).
test('token rows show their price state, and only priced value is counted', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/token-price-state-ui.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    // The native amount shows its own value (20); the chain total — 280 from the server
    // minus the 250 review row: native 20 + USDC 10 — shows beside it, labelled "Total".
    assetPage: { headerUsd: [20, 30], indicative: true, noPrice: true, review: true, listedCount: true, indicativeHide: true },
    dashboardList: { header: true, indicative: true, noPrice: true, review: true },
  })
}, 65000)
