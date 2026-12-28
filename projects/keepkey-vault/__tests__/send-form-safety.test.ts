import { expect, test } from 'bun:test'

test('SendForm scopes Bitcoin contacts to the sender, skips swap checks, and guards fees, amounts and broadcasts', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/send-form-safety.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
    customGasQuote: true, tokenFeeWarning: true, recipientRisk: 5, maxReview: true, commaDecimal: true, doubleClickBroadcasts: 1,
  })
}, 35000)
