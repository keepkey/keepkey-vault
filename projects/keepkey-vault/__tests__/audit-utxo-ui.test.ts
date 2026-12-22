import { test } from 'bun:test'

test('Audit renders branch balances, verifies tracking from the summary and discovery, and redacts hidden wallets', () => {
  const run = Bun.spawnSync([process.execPath, import.meta.dir + '/support/audit-utxo-ui.tsx'], { timeout: 24000 })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString() || run.stdout.toString())
}, 26000)
