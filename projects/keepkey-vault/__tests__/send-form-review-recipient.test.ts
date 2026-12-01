import { expect, test } from 'bun:test'

test('SendForm review shows the full recipient in 4-character groups that wrap only between groups (Audit v9 L8-3)', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/send-form-review-recipient.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
  })
  if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({ full: true, grouped: true, noBreakInside: true, breaksBetween: true })
}, 65000)
