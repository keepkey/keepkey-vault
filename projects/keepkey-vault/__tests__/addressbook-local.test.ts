import { expect, test } from 'bun:test'

test('Address Book and picker distinguish empty, failed and filtered reads and scope drafts to the active device', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/addressbook-local.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(run.stdout.toString()).toContain('BOOK_LOCAL_OK')
}, 35000)
