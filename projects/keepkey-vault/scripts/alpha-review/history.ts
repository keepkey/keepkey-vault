import { Database } from 'bun:sqlite'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { buildEvmSchemaBody, buildEvmNameBody, certifiedEvmEnvelopeVerifies, findEvmNameRecord,
  OPOLIS_PAY_ADDRESS, opolisEntries, type EvmSchemaSpec } from '../../src/bun/evm-certified-schema'
import { PRODUCTION_ROOT_PUBLIC_KEY } from '../../src/bun/clearsign-alpha-ceremony'

export const CHANNELS = ['dev', 'stable', 'canary'] as const
export type Channel = typeof CHANNELS[number]
export type Tally = Record<string, number>
export function add(tally: Tally, label: string, count = 1) {
  tally[label] = (tally[label] ?? 0) + count
}
export type Summary = import('../../src/shared/alpha-review').ProfileReview

export const families = new Map([
  ['/eth/sign-transaction', 'Ethereum transaction'], ['/eth/sign', 'Ethereum message'],
  ['/eth/sign-typed-data', 'Ethereum typed data'], ['/solana/sign-transaction', 'Solana transaction'],
  ['/solana/sign-message', 'Solana message'], ['/cosmos/sign-amino', 'Cosmos Amino'],
  ['/osmosis/sign-amino', 'Osmosis Amino'], ['/osmosis/sign-amino-delegate', 'Osmosis delegation'],
  ['/osmosis/sign-amino-undelegate', 'Osmosis undelegation'],
])

export type HistoryRow = { route: string; body: string | null; oversized: number }

/** Index only verified public schema bodies. Callers can only obtain a byte-
 * for-byte match for an independently constructed description. No account,
 * signature returned by the wallet, response body or personal name is read. */
export class DescriptionCache {
  private byBody = new Map<string, string>()
  load(payload: unknown) {
    if (typeof payload !== 'string' || !/^(?:0x)?(?:[0-9a-fA-F]{2}){205,4096}$/.test(payload) ||
        !certifiedEvmEnvelopeVerifies(payload, PRODUCTION_ROOT_PUBLIC_KEY)) return false
    const hex = payload.replace(/^0x/, '').toLowerCase()
    this.byBody.set(hex.slice(280, -130), '0x' + hex)
    return true
  }
  forSpec(spec: EvmSchemaSpec) {
    if (spec.deployment) return // An offline run cannot measure a live proxy.
    return this.byBody.get(buildEvmSchemaBody(spec).toString('hex'))
  }
  forName(chainId: number, spender: string) {
    const record = findEvmNameRecord(chainId, spender)
    return record && this.byBody.get(buildEvmNameBody(record).toString('hex'))
  }
  opolis() {
    const result: Tally = {}
    for (const spec of opolisEntries()) if (this.forSpec(spec)) add(result, spec.method + ' ' + spec.args[1].symbol)
    if (this.forName(1, OPOLIS_PAY_ADDRESS)) add(result, 'Opolis Pay name')
    return result
  }
}

const evidenceTables = ['api_log', 'clearsign_observations', 'clearsign_audit_jobs', 'clearsign_events',
  'clearsign_identity_transitions', 'clearsign_promotion_bundles', 'clearsign_promotion_reviews',
  'clearsign_verified_artifacts', 'signed_tx_review', 'swap_history', 'addressbook_tx'] as const
const sources = ['certified', 'erc7730', 'native', 'none', 'runtime', 'promoted']
const providers = ['NEAR Intents', 'THORChain', 'MayaChain', 'Relay', 'Jupiter', 'Chainflip', 'Uniswap']
const kinds = ['evm-call', 'evm-typed-data', 'message', 'solana-transaction', 'transaction']

/** Hold the read transaction only long enough to take one consistent snapshot.
 * Open existing Vault files only. Never use Vault's write-capable DB bootstrap,
 * migrate a schema, read settings, or replay an API response. */
export function readHistory(base: string, channel: Channel) {
  if (!CHANNELS.includes(channel)) throw new Error('Unsupported profile')
  const path = join(base, channel, 'vault.db')
  if (!existsSync(path)) return
  if (!lstatSync(path).isFile() || !lstatSync(join(base, channel)).isDirectory()) throw new Error('Expected a local Vault database')
  const db = new Database(path, { readonly: true, strict: true })
  const summary: Summary = { channel, evidence: {}, historicalSources: {}, recordedChecks: {}, swapProviders: {},
    cachedDescriptions: {}, requests: 0, outcomes: {}, fixtureProbes: {}, groups: [] }
  const descriptionsHere = new DescriptionCache()
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 3000; BEGIN')
    const tableNames = new Set((db.query("SELECT name FROM sqlite_schema WHERE type='table'").all() as any[]).map(r => r.name))
    const columns = (table: typeof evidenceTables[number], ...keys: string[]) => {
      if (!tableNames.has(table)) return false
      const fields = new Set((db.query('PRAGMA table_info(' + table + ')').all() as any[]).map(r => r.name))
      return keys.every(k => fields.has(k))
    }
    for (const name of evidenceTables) if (tableNames.has(name)) {
      summary.evidence[name] = (db.query('SELECT COUNT(*) AS n FROM ' + name).get() as { n: number }).n
    }
    if (columns('clearsign_observations', 'definition_source', 'request_kind')) {
      for (const r of db.query('SELECT request_kind, definition_source, COUNT(*) n FROM clearsign_observations GROUP BY 1,2').all() as any[]) {
        const key = (kinds.includes(r.request_kind) ? r.request_kind : 'other') + ' · ' +
          (sources.includes(r.definition_source) ? r.definition_source : 'other')
        add(summary.historicalSources, key, r.n)
      }
    }
    // Independent counts of earlier Vault verdicts and activity. No labels,
    // request text, transaction IDs, signing paths or customer details leave SQLite.
    const counts = (table: typeof evidenceTables[number], column: string, prefix: string, labels: string[]) => {
      if (!columns(table, column)) return
      const key = column === 'review_json'
        ? "CASE WHEN json_valid(review_json) THEN json_extract(review_json,'$.signedHow') END" : column
      const query = 'SELECT CASE WHEN ' + key + ' IN (' + labels.map(() => '?').join(',') +
        ") THEN " + key + " ELSE 'other' END AS label, COUNT(*) n FROM " + table + ' GROUP BY 1'
      for (const row of db.query(query).all(...labels) as { label: string; n: number }[]) {
        add(summary.recordedChecks, prefix + ' · ' + row.label, row.n)
      }
    }
    counts('signed_tx_review', 'review_json', 'Saved EVM review', ['native','certified','erc7730','provider','blind'])
    counts('clearsign_observations', 'protection_level', 'Prior protection', ['P0','P1','P2','P3','P4','P5'])
    counts('clearsign_observations', 'outcome', 'Prior result', ['failed','pending','rejected','signed','timed-out','policy-blocked'])
    counts('clearsign_events', 'outcome', 'Proof event', ['signed','blocked','rejected','failed'])
    counts('clearsign_audit_jobs', 'status', 'Audit job', ['pending','covered','auditing','failed','evidence-ready'])
    counts('api_log', 'activity_type', 'Activity', ['contract','receive','send','shield','sign','swap','unshield','broadcast'])
    if (columns('swap_history', 'swapper')) {
      for (const r of db.query('SELECT swapper, COUNT(*) n FROM swap_history GROUP BY 1').all() as any[]) {
        add(summary.swapProviders, providers.find(p => p.toLowerCase() === String(r.swapper).toLowerCase()) ?? 'Other', r.n)
      }
    }
    if (columns('clearsign_events', 'payload', 'format')) {
      for (const row of db.query("SELECT DISTINCT CASE WHEN length(payload)<=8194 THEN payload END AS payload FROM clearsign_events WHERE format='EVM_TX_METADATA'").all() as {payload: string}[]) {
        if (descriptionsHere.load(row.payload)) {
          add(summary.cachedDescriptions, 'Production signature verified')
        } else add(summary.cachedDescriptions, 'Excluded · invalid or different root')
      }
    }
    if (tableNames.has('api_log') && !columns('api_log', 'route')) throw new Error('Unsupported Vault API log format')
    const body = columns('api_log', 'request_body') ? 'request_body' : 'NULL'
    // Keep a count for unsupported or new signing routes, but never retrieve
    // their bodies. Query parameters are neither review material nor labels.
    const route = "lower(substr(route, 1, instr(route || '?', '?') - 1))"
    const activity = columns('api_log', 'activity_type') ? "activity_type = 'sign' OR" : ''
    const known = Array.from(families.keys())
    const rows = tableNames.has('api_log') ? db.query(`WITH requests AS (
      SELECT CASE WHEN ${route} IN (${known.map(() => '?').join(',')}) THEN ${route} END AS recognized,
        ${body} AS payload FROM api_log WHERE ${activity} lower(route) LIKE '%/sign%'
        OR lower(route) LIKE '%/personal_sign%' OR lower(route) LIKE '%/eth_sign%'
      )
      SELECT coalesce(recognized, 'other') AS route,
      CASE WHEN recognized IS NOT NULL AND length(CAST(payload AS BLOB)) <= 1048576 THEN payload END AS body,
      coalesce(recognized IS NOT NULL AND length(CAST(payload AS BLOB)) > 1048576,0) AS oversized
      FROM requests`).all(...known) as HistoryRow[] : []
    summary.requests = rows.length
    return { summary, rows, descriptions: descriptionsHere }
  } finally { db.close() }
}
