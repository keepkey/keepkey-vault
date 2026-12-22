import { expect, test } from 'bun:test'

test('StakingPanel: a price change during a pending build leaves the reviewed amount as built (KEEPKEY-294)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/staking-amount-price.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    delegate: { built: '1.25', review: '1.25 ATOM' },
    undelegate: { built: '1.25', review: '1.25 ATOM' },
    unexpected: [],
  })
}, 35000)
