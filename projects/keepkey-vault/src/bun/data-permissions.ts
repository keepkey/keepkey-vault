/**
 * Vault's data folder holds vault.db, which caches xpubs, addresses and
 * balances: only the user who runs Vault may read it. mkdirSync's mode only
 * applies to a folder it creates, so folders and files left by older versions
 * (755 / 644) are tightened on every start as well.
 *
 * POSIX only: on Windows chmod just flips the read-only attribute, and the
 * per-user profile folder's ACL already keeps other accounts out.
 */
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const DB_FILES = ['vault.db', 'vault.db-wal', 'vault.db-shm'] as const

/**
 * Create the data folder if needed and make it and its parent 700.
 * Electrobun's userData is <appData>/<identifier>/<channel>: the parent is
 * Vault's own app folder (on macOS it also holds vault-backend.log).
 */
export function ensurePrivateDataDir(dir: string, platform: NodeJS.Platform = process.platform) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (platform === 'win32') return
  restrict(dirname(dir), 0o700)
  restrict(dir, 0o700)
}

/** Make vault.db and its WAL/SHM journals 600. Call after WAL mode is on, so the journals exist. */
export function restrictDbFiles(dir: string, platform: NodeJS.Platform = process.platform) {
  if (platform === 'win32') return
  for (const name of DB_FILES) restrict(join(dir, name), 0o600)
}

// A file that is not there yet is fine; anything else (another owner, a
// read-only mount) is reported but must not stop Vault from opening its cache.
function restrict(path: string, mode: number) {
  try { chmodSync(path, mode) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[db] could not restrict permissions of ${path}:`, (e as Error).message)
  }
}
