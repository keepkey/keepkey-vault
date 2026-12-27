import { createHash } from 'node:crypto'
import { join } from 'node:path'

/** Generate a single module, with the protocol and review pins bundled in.
 * This must be reproducible at the post-build gate, before native code runs. */
export function buildCompactWorker() {
  const project = join(import.meta.dir, '..')
  // Bun emits source comments relative to the process cwd even with root set.
  // Build and verify from the same explicit cwd without changing the caller's.
  const config = process.platform === 'win32' ? '--config=NUL' : '--config=/dev/null'
  const result = Bun.spawnSync([process.execPath, config, '--no-env-file', '--no-install', 'build',
    'monero-cli/src/main.ts', '--target=bun', '--format=esm'], {
    cwd: project, stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', maxBuffer: 512 * 1024, timeout: 30000,
  })
  if (result.exitCode !== 0 || !result.stdout.length) throw new Error('Could not produce the compact Monero worker')
  const bytes = new Uint8Array(result.stdout)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}
