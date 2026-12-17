import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import type { PendingSolanaSend, SolanaPendingStore } from './solana-submission'

/** Store only an unresolved signature and its validity evidence. No signed
 * payloads, endpoint credentials, addresses or passphrase wallets go to disk. */
export function createSolanaPendingStore(database: () => Database | null): SolanaPendingStore {
  const key = (scope: string) => 'solana_pending_' + createHash('sha256').update(scope).digest('hex')
  function db() {
    const sqlite = database()
    if (!sqlite) throw new Error('Cannot check pending Solana transfers while the local database is unavailable')
    return sqlite
  }
  return {
    read(scope) {
      const saved = db().query('SELECT value FROM settings WHERE key = ?').get(key(scope)) as { value: string } | null
      if (!saved) return
      const row = JSON.parse(saved.value) as PendingSolanaSend
      if (!row || typeof row.signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.signature)
        || typeof row.blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.blockhash)
        || !Number.isSafeInteger(row.validSlot) || row.validSlot! < 0) {
        throw new Error('Pending Solana transfer needs verification')
      }
      return row
    },
    write(scope, row) {
      if (!row) db().run('DELETE FROM settings WHERE key = ?', [key(scope)])
      else db().run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key(scope), JSON.stringify(row)])
    },
  }
}
