import { expect, test } from 'bun:test'

test('PSBT accounts, delegation, undelegation and Safe proposals use the correct balance and USD rate', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/amount-panels.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
  })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(run.stdout.toString()).toContain('Amount panels passed')
}, 35_000)
