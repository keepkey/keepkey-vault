import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { hostAdapterEnvironment } from '../../monero-cli/src/tools'

// A build-time constant in the backend. Never switch profiles via a runtime
// environment variable, the current directory, or the presence of an extra file.
declare const __KEEPKEY_COMPACT_WORKER_SHA256__: string
export const compactWorkerSha = typeof __KEEPKEY_COMPACT_WORKER_SHA256__ === 'string'
  ? __KEEPKEY_COMPACT_WORKER_SHA256__ : undefined

export function compactWorkerLaunch(app: string, bun: string, expected: string) {
  const script = join(app, 'monero-cli.js')
  const info = lstatSync(script)
  if (!isAbsolute(app) || !isAbsolute(bun) || !info.isFile() || info.isSymbolicLink() ||
      info.size < 1 || info.size > 512 * 1024 || (process.platform !== 'win32' && (info.mode & 0o022)) ||
      createHash('sha256').update(new Uint8Array(readFileSync(script))).digest('hex') !== expected) {
    throw new Error('Compact Monero worker verification failed')
  }
  const windows = process.platform === 'win32'
  const env = hostAdapterEnvironment()
  env.MONERO_TOOLS_DIR = join(app, 'monero-tools')
  // The worker creates a private temporary watch wallet. Do not forward Bun
  // preload flags, user config, package paths, proxies or developer overrides.
  if (windows) {
    for (const key of ['TEMP', 'TMP']) {
      const value = process.env[key]
      if (value && isAbsolute(value)) env[key] = value
    }
  }
  const cmd = [bun, windows ? '--config=NUL' : '--config=/dev/null', '--no-env-file', '--no-install', script]
  return { cmd, env, cwd: app }
}
