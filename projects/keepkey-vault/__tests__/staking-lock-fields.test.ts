import { expect, test } from 'bun:test'

test('StakingPanel: fields lock during a build, the review shows what was built, a closed session ignores its build (KEEPKEY-306)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/staking-lock-fields.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  const A = 'cosmosvaloper1sjllsnramtg3ewxqwwrwjxfgc4n4ef9u2lcnj0'
  const stale = { sign: false, error: false, building: false }
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    delegate: {
      locked: { validator: true, examples: true, memo: true, amount: true },
      built: { validator: A, amount: '1', memo: 'first memo' },
      review: { amount: '1 ATOM', validator: A, memo: 'first memo', sign: true },
    },
    delegateStale_resolve: { ...stale, validator: '' },
    delegateStale_reject: { ...stale, validator: '' },
    undelegate: {
      locked: { delegation: true, memo: true, amount: true },
      built: { validator: 'cosmosvaloper1first', amount: '1', memo: 'unstake memo' },
      review: { amount: '1 ATOM', validator: 'cosmosvaloper1first', memo: 'unstake memo', sign: true },
    },
    // The delegation list reloads under the open review and the built delegation is gone.
    undelegateAfterReload: { amount: '1 ATOM', validator: 'cosmosvaloper1first', memo: 'unstake memo', sign: true },
    undelegateStale_resolve: { ...stale, selected: '' },
    undelegateStale_reject: { ...stale, selected: '' },
    unexpected: [],
  })
}, 35000)
