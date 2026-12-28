/**
 * SQLite balance cache using bun:sqlite (built-in, zero deps).
 *
 * All functions are defensive — if the DB is null or throws, they return
 * null / no-op and log a warning. The app never crashes from cache failure.
 */
import { parseDashboardTile, DEFAULT_DASHBOARD, MAX_DASHBOARDS, MAX_TILES, type DashboardTile } from '../shared/dashboard-tiles'
import { Database } from 'bun:sqlite'
import { migratePublicKeyCache } from './public-key-cache-migration'
import { DEFAULT_PIONEER_API_BASE, resolvePioneerApiBase } from '../shared/pioneer-server'
import { CHAINS } from '../shared/chains'
import { genericTokenInfo } from '../shared/token-identity'
import { withNativeTxFee, withNativeTxFeeDisplay } from './txbuilder/cosmos'
// The utils entry, not the package index: the index creates native windows on import,
// which throws anywhere outside a running app (unit tests import this module).
import * as Utils from 'electrobun/main/utils'
import { join, dirname } from 'node:path'
import { unlinkSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { DB_FILES, ensurePrivateDataDir, restrictDbFiles } from './data-permissions'
import { createHash, randomUUID } from 'crypto'
import type { ChainBalance, TokenBalance, CustomToken, CustomChain, PairedAppInfo, ApiLogEntry, ReportMeta, ReportData, SwapHistoryRecord, SwapHistoryFilter, SwapTrackingStatus, SwapHistoryStats, Bip85SeedMeta, PioneerServer, AddressBookEntry, AddressBookTx, AddressBookFilter, AddressBookKind, ClearSignEvent, ClearSignObservation, ClearSignObservationDraft, ClearSignObservationOutcome, ClearSignProtectionLevel, ClearSignEventSource, ClearSignCoverageSummary, ClearSignAuditJob, ClearSignPromotionBundle, ClearSignPromotionReview, ClearSignPromotionRecord } from '../shared/types'
import { authenticatedClearSignLevel, clearSignExposurePriority, expandClearSignAuditDrafts } from './clearsign-observation'
import { summarizeClearSignObservations } from './clearsign-observation'
import { clearSignPromotionBundleHash, verifyClearSignPromotionReview } from './clearsign-promotion'
import type { SignedTxReview } from '../shared/tx-clearsign'
import type { VerifiedClearSignArtifact } from './clearsign-artifact-import'
import { configureClearSignArtifactSnapshots } from './clearsign-artifact-resolver'
import { configureClearSignProviders, ensureClearSignProviderTable, listClearSignProviders } from './clearsign-providers'
import { oldestBalanceUpdatedAt } from '../shared/balance-cache-policy'
import { mergeTrustedBalanceSnapshot, normalizeAssetCaip } from '../shared/balance-reconciliation'
import { withLocalTokens, savedCustomCaips } from '../shared/local-tokens'
import { isEnsName, type ResolvedEnsContact } from '../shared/ens'

const SCHEMA_VERSION = '10'

let db: Database | null = null

export function getDb(): Database | null { return db }

/** Bounded raw legacy rows for transient in-process ClearSign replay only. */
export function getLegacyClearSignRows(from: number, to: number): Array<{
  id: number; timestamp: number; route: string; status: number; requestBody?: string
}> {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) throw new Error('invalid replay time range')
  if (to - from > 31 * 24 * 60 * 60 * 1000) throw new Error('legacy replay range exceeds 31 days')
  if (!db) throw new Error('KeepKey Desktop database is unavailable')
  return db.query(
    `SELECT id, timestamp, route, status, request_body AS requestBody
       FROM api_log
      WHERE timestamp >= ? AND timestamp < ?
        AND route IN ('/eth/sign-transaction', '/solana/sign-transaction')
      ORDER BY timestamp ASC LIMIT 10000`,
  ).all(from, to) as Array<{ id: number; timestamp: number; route: string; status: number; requestBody?: string }>
}

// ── Lifecycle ──────────────────────────────────────────────────────────

export function initDb() {
  tokenInfoCache = null
  // Strip BOM from version.json — PowerShell 5's -Encoding UTF8 writes a BOM (EF BB BF)
  // that breaks JSON.parse() in Electrobun's getVersionInfo(), preventing Utils.paths.userData
  // from resolving. Without this fix, SQLite never initializes on Windows.
  try {
    const versionJsonPath = join(dirname(process.argv0), '..', 'Resources', 'version.json')
    if (existsSync(versionJsonPath)) {
      const raw = readFileSync(versionJsonPath, 'utf-8')
      if (raw.charCodeAt(0) === 0xFEFF) {
        writeFileSync(versionJsonPath, raw.slice(1), 'utf-8')
        console.log('[db] Stripped BOM from version.json')
      }
    }
  } catch {}
  try {
    const dir = Utils.paths.userData
    ensurePrivateDataDir(dir)
    const dbPath = join(dir, 'vault.db')
    db = new Database(dbPath)
    db.exec('PRAGMA journal_mode = WAL')
    restrictDbFiles(dir)
    db.exec('PRAGMA synchronous = NORMAL')

    // Schema versioning — bump SCHEMA_VERSION to nuke stale schema
    db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)
    const row = db.query('SELECT value FROM meta WHERE key = ?').get('schema_version') as { value: string } | null
    if (row?.value !== SCHEMA_VERSION) {
      db.exec('DROP TABLE IF EXISTS balances')
      db.exec('DROP TABLE IF EXISTS pioneer_cache')
      db.run(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`, ['schema_version', SCHEMA_VERSION])
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS balances (
        device_id   TEXT NOT NULL,
        chain_id    TEXT NOT NULL,
        symbol      TEXT NOT NULL,
        balance     TEXT NOT NULL DEFAULT '0',
        balance_usd REAL NOT NULL DEFAULT 0,
        address     TEXT NOT NULL DEFAULT '',
        tokens_json TEXT,
        defi_positions_json TEXT,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (device_id, chain_id)
      )
    `)
    db.exec(`CREATE TABLE IF NOT EXISTS pin_history (
      device_id TEXT PRIMARY KEY, count INTEGER NOT NULL, last_wrong_pin_at INTEGER NOT NULL
    )`)
    migratePublicKeyCache(db, 'balances')
    // Custom-token balances are local data: one row per owner, chain and contract, written whenever the gateway
    // returns the token, read by the token list whatever the gateway says later.
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_token_balances (
        owner      TEXT NOT NULL,
        chain_id   TEXT NOT NULL,
        contract   TEXT NOT NULL,
        token_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner, chain_id, contract)
      )
    `)
    // One row per EVM owner address and chain: the page shows the last stored figure for every tracked address.
    db.exec(`
      CREATE TABLE IF NOT EXISTS evm_owner_balances (
        address    TEXT NOT NULL,
        chain_id   TEXT NOT NULL,
        balance_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (address, chain_id)
      )
    `)
    // Set when the chain broadcasts or settles a swap after this row was cached;
    // cleared only by a confirmed write (audit v4 H3).
    try { db.exec('ALTER TABLE balances ADD COLUMN tokens_incomplete INTEGER NOT NULL DEFAULT 0') } catch { /* already exists */ }
    try { db.exec('ALTER TABLE balances ADD COLUMN tx_after INTEGER') } catch { /* already exists */ }

    // Migration: add defi_positions_json for existing installs that
    // predate the GetPortfolioBalances includeDefi merge.
    try {
      db.exec(`ALTER TABLE balances ADD COLUMN defi_positions_json TEXT`)
    } catch { /* column already exists */ }

    db.exec(`
      CREATE TABLE IF NOT EXISTS pioneer_cache (
        cache_key  TEXT PRIMARY KEY,
        data       TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS custom_tokens (
        chain_id         TEXT NOT NULL,
        contract_address TEXT NOT NULL,
        symbol           TEXT NOT NULL,
        name             TEXT NOT NULL,
        decimals         INTEGER NOT NULL DEFAULT 18,
        network_id       TEXT NOT NULL,
        icon_url         TEXT,
        PRIMARY KEY (chain_id, contract_address)
      )
    `)
    // Migration for existing DBs created before icon_url. SQLite throws on
    // duplicate-column ADD; swallow that and propagate any other failure.
    try {
      db.exec(`ALTER TABLE custom_tokens ADD COLUMN icon_url TEXT`)
    } catch (e: any) {
      if (!String(e?.message || e).match(/duplicate column/i)) throw e
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS custom_chains (
        chain_id               INTEGER PRIMARY KEY,
        name                   TEXT NOT NULL,
        symbol                 TEXT NOT NULL,
        rpc_url                TEXT NOT NULL,
        explorer_url           TEXT,
        explorer_address_link  TEXT,
        explorer_tx_link       TEXT
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS paired_apps (
        api_key   TEXT PRIMARY KEY,
        name      TEXT NOT NULL,
        url       TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        added_on  INTEGER NOT NULL
      )
    `)

    // A removed pairing leaves a tombstone so a later 401 can say why. Only the
    // key's sha256 is stored, never the key.
    db.exec(`
      CREATE TABLE IF NOT EXISTS revoked_pairings (
        key_hash   TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        reason     TEXT NOT NULL,
        revoked_on INTEGER NOT NULL
      )
    `)

    // MCP OAuth sign-in (oauth.ts): registered public clients, and one refresh
    // token per client, stored as a sha256 only.
    db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id     TEXT PRIMARY KEY,
        client_name   TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_on    INTEGER NOT NULL
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        client_id  TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        issued_on  INTEGER NOT NULL
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS token_visibility (
        caip       TEXT PRIMARY KEY,
        status     TEXT NOT NULL CHECK(status IN ('visible', 'hidden')),
        updated_at INTEGER NOT NULL
      )
    `)

    // Real name, symbol, decimals and icon of tokens the user marked safe, kept from the last gateway answer that had them.
    db.exec(`
      CREATE TABLE IF NOT EXISTS token_meta (
        caip       TEXT PRIMARY KEY,
        symbol     TEXT NOT NULL,
        name       TEXT NOT NULL,
        decimals   INTEGER,
        icon       TEXT,
        updated_at INTEGER NOT NULL
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS token_names (
        caip       TEXT PRIMARY KEY,
        symbol     TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)

    // Dashboard tiles are shared by every wallet: no device or wallet scope on purpose.
    db.exec(`
      CREATE TABLE IF NOT EXISTS dashboard_tiles (
        id         TEXT PRIMARY KEY,
        position   INTEGER NOT NULL,
        w          INTEGER NOT NULL,
        h          INTEGER NOT NULL,
        label      TEXT NOT NULL DEFAULT '',
        notes      TEXT NOT NULL DEFAULT '',
        links      TEXT NOT NULL DEFAULT '[]',
        config     TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)

    // Several dashboards (tabs). Existing tiles belong to the default one.
    db.exec(`CREATE TABLE IF NOT EXISTS dashboards (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, updated_at INTEGER NOT NULL)`)
    if (!(db.query('PRAGMA table_info(dashboard_tiles)').all() as Array<{ name: string }>).some(c => c.name === 'dashboard_id')) {
      db.exec(`ALTER TABLE dashboard_tiles ADD COLUMN dashboard_id TEXT NOT NULL DEFAULT '${DEFAULT_DASHBOARD}'`)
    }
    db.run('INSERT OR IGNORE INTO dashboards (id, name, position, updated_at) VALUES (?, ?, 0, ?)', [DEFAULT_DASHBOARD, 'Main', Date.now()])

    db.exec(`
      CREATE TABLE IF NOT EXISTS api_log (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id     TEXT,
        wallet_id     TEXT,
        method        TEXT NOT NULL,
        route         TEXT NOT NULL,
        timestamp     INTEGER NOT NULL,
        duration_ms   INTEGER NOT NULL DEFAULT 0,
        status        INTEGER NOT NULL,
        app_name      TEXT NOT NULL DEFAULT 'public',
        image_url     TEXT,
        request_body  TEXT,
        response_body TEXT
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_api_log_ts ON api_log(timestamp DESC)`)

    db.exec(`
      CREATE TABLE IF NOT EXISTS device_snapshot (
        device_id     TEXT PRIMARY KEY,
        label         TEXT NOT NULL DEFAULT '',
        firmware_ver  TEXT NOT NULL DEFAULT '',
        features_json TEXT NOT NULL,
        updated_at    INTEGER NOT NULL
      )
    `)
    // BIP32 master fingerprint (8 hex), standard (non-hidden) wallets only
    try { db.exec(`ALTER TABLE device_snapshot ADD COLUMN master_fp TEXT`) } catch { /* already exists */ }

    db.exec(`
      CREATE TABLE IF NOT EXISTS cached_pubkeys (
        device_id   TEXT NOT NULL,
        chain_id    TEXT NOT NULL,
        path        TEXT NOT NULL DEFAULT '',
        xpub        TEXT NOT NULL DEFAULT '',
        address     TEXT NOT NULL DEFAULT '',
        script_type TEXT NOT NULL DEFAULT '',
        balance     TEXT NOT NULL DEFAULT '0',
        balance_usd REAL NOT NULL DEFAULT 0,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (device_id, chain_id, path)
      )
    `)
    // Migration: add balance columns if missing (existing installs)
    try {
      db.exec(`ALTER TABLE cached_pubkeys ADD COLUMN balance TEXT NOT NULL DEFAULT '0'`)
    } catch { /* column already exists */ }
    try {
      db.exec(`ALTER TABLE cached_pubkeys ADD COLUMN balance_usd REAL NOT NULL DEFAULT 0`)
    } catch { /* column already exists */ }

    migratePublicKeyCache(db, 'pubkeys')

    // Accounts the user added to a coin (chain-accounts.ts). Kept by wallet seed (its first Ethereum address), not in
    // cached_pubkeys: that cache is cleared whenever the wallet changes, and a replacement KeepKey has another device id.
    db.exec(`
      CREATE TABLE IF NOT EXISTS tracked_accounts (
        seed      TEXT NOT NULL,
        chain_id  TEXT NOT NULL,
        path      TEXT NOT NULL,
        address   TEXT NOT NULL,
        device_id TEXT NOT NULL,
        added_at  INTEGER NOT NULL,
        PRIMARY KEY (seed, chain_id, path)
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS reports (
        id          TEXT PRIMARY KEY,
        device_id   TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        chain       TEXT NOT NULL DEFAULT 'all',
        lod         INTEGER NOT NULL DEFAULT 0,
        total_usd   REAL NOT NULL DEFAULT 0,
        status      TEXT NOT NULL DEFAULT 'complete',
        error       TEXT,
        data_json   TEXT NOT NULL
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at DESC)`)

    db.exec(`
      CREATE TABLE IF NOT EXISTS swap_history (
        id                  TEXT PRIMARY KEY,
        device_id           TEXT,
        wallet_id           TEXT,
        txid                TEXT NOT NULL,
        from_asset          TEXT NOT NULL,
        to_asset            TEXT NOT NULL,
        from_symbol         TEXT NOT NULL,
        to_symbol           TEXT NOT NULL,
        from_chain_id       TEXT NOT NULL,
        to_chain_id         TEXT NOT NULL,
        from_caip           TEXT,
        to_caip             TEXT,
        from_amount         TEXT NOT NULL,
        quoted_output       TEXT NOT NULL,
        minimum_output      TEXT NOT NULL DEFAULT '0',
        received_output     TEXT,
        slippage_bps        INTEGER NOT NULL DEFAULT 300,
        fee_bps             INTEGER NOT NULL DEFAULT 0,
        fee_outbound        TEXT NOT NULL DEFAULT '0',
        integration         TEXT NOT NULL DEFAULT 'thorchain',
        swapper             TEXT,
        memo                TEXT NOT NULL DEFAULT '',
        inbound_address     TEXT NOT NULL DEFAULT '',
        router              TEXT,
        status              TEXT NOT NULL DEFAULT 'pending',
        outbound_txid       TEXT,
        error               TEXT,
        created_at          INTEGER NOT NULL,
        updated_at          INTEGER NOT NULL,
        completed_at        INTEGER,
        estimated_time_secs INTEGER NOT NULL DEFAULT 0,
        actual_time_secs    INTEGER,
        approval_txid       TEXT
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_created ON swap_history(created_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_status ON swap_history(status)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_txid ON swap_history(txid)`)

    db.exec(`
      CREATE TABLE IF NOT EXISTS bip85_seeds (
        wallet_fingerprint TEXT NOT NULL,
        word_count         INTEGER NOT NULL,
        derivation_index   INTEGER NOT NULL,
        derivation_path    TEXT NOT NULL,
        label              TEXT NOT NULL DEFAULT '',
        created_at         INTEGER NOT NULL,
        PRIMARY KEY (wallet_fingerprint, word_count, derivation_index)
      )
    `)

    db.exec(`
      CREATE TABLE IF NOT EXISTS pioneer_servers (
        url        TEXT PRIMARY KEY,
        label      TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `)

    // Seed default Pioneer server if table is empty
    const serverCount = db.query('SELECT COUNT(*) as c FROM pioneer_servers').get() as { c: number } | null
    if (!serverCount || serverCount.c === 0) {
      db.run(
        'INSERT INTO pioneer_servers (url, label, is_default, created_at) VALUES (?, ?, 1, ?)',
        [DEFAULT_PIONEER_API_BASE, 'KeepKey Official', Date.now()]
      )
    }

    // Older builds could save a selected URL without adding it to the picker.
    // Preserve that selection and make it visible as a normal saved option.
    const selectedPioneer = resolvePioneerApiBase(getSetting('pioneer_api_base'))
    const official = selectedPioneer === DEFAULT_PIONEER_API_BASE
    db.run('INSERT OR IGNORE INTO pioneer_servers (url, label, is_default, created_at) VALUES (?, ?, ?, ?)',
      [selectedPioneer, official ? 'KeepKey Official' : new URL(selectedPioneer).host, official ? 1 : 0, Date.now()])

    // User-added ClearSign description providers (third-party, per-session trust).
    ensureClearSignProviderTable(db)

    // Per-emulator-wallet metadata (keyed by flash name, stable across re-imports).
    // Kept separate from device_snapshot so ephemeral emu identities never
    // contaminate the registered-device list and snapshots stay privacy-safe.
    db.exec(`
      CREATE TABLE IF NOT EXISTS emulator_wallet (
        name             TEXT PRIMARY KEY,
        label            TEXT NOT NULL DEFAULT '',
        device_id        TEXT NOT NULL DEFAULT '',
        firmware_version TEXT NOT NULL DEFAULT '',
        channel          TEXT NOT NULL DEFAULT '',
        updated_at       INTEGER NOT NULL
      )
    `)

    // Migrations: add columns to existing tables (safe to re-run)
    for (const col of ['explorer_address_link TEXT', 'explorer_tx_link TEXT']) {
      try { db.exec(`ALTER TABLE custom_chains ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    // Activity tracking columns on api_log (sign/broadcast ops)
    for (const col of ['txid TEXT', 'chain TEXT', 'activity_type TEXT', 'device_id TEXT', 'wallet_id TEXT', 'dismissed INTEGER']) {
      try { db.exec(`ALTER TABLE api_log ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN device_id TEXT`) } catch { /* already exists */ }
    // Pairing identity (stable per-install id) + sliding-TTL recency
    for (const col of ['client_id TEXT', 'last_used_on INTEGER', 'origin TEXT']) {
      try { db.exec(`ALTER TABLE paired_apps ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN wallet_id TEXT`) } catch { /* already exists */ }
    // Underlying protocol when integration is an aggregator (e.g. Relay, 0x via ShapeShift)
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN swapper TEXT`) } catch { /* already exists */ }
    // CAIPs for both sides — needed so the SwapDialog resume path can render
    // asset logos without a Pioneer round-trip.
    for (const col of ['from_caip TEXT', 'to_caip TEXT']) {
      try { db.exec(`ALTER TABLE swap_history ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    // Relay's bytes32 request id — drives the "Relay Track" external link.
    // Filled at trackSwap time via on-chain calldata, or lazily backfilled
    // by refreshSwap via api.relay.link for legacy rows.
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN relay_request_id TEXT`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN tracking_context TEXT`) } catch { /* already exists */ }
    // Outbound chain truth from Maya midgard classifier — refunds outbound on
    // source chain, not destination. Without this column, history+activity
    // panels still resolve explorer URLs against toChainId and a refunded
    // ETH→ZEC opens a Zcash explorer for an ETH refund tx.
    for (const col of ['outbound_chain_id TEXT', 'refund_reason TEXT']) {
      try { db.exec(`ALTER TABLE swap_history ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN near_tx_hash TEXT`) } catch { /* already exists */ }
    // Settlement legs (THOR/Maya): without them a completed swap reads back as unverified after a restart.
    try { db.exec(`ALTER TABLE swap_history ADD COLUMN payouts_json TEXT`) } catch { /* already exists */ }
    // Inbound (input tx) on-chain location + timing from Pioneer's swap record
    // (blockchainTxData + confirmedAt + structured error). All best-effort; the
    // UI renders each conditionally. gas_used/effective_gas_price are EVM-only
    // (stored only when the input chain is eip155:* so UTXO vbytes never leak
    // in as "gas"). See HANDOFF-VAULT-SWAP-INPUT-BLOCK.
    for (const col of [
      'inbound_block_number INTEGER',
      'inbound_block_hash TEXT',
      'inbound_gas_used TEXT',
      'inbound_effective_gas_price TEXT',
      'inbound_confirmed_at INTEGER',
      'error_actionable TEXT',
      'error_elapsed_minutes INTEGER',
    ]) {
      try { db.exec(`ALTER TABLE swap_history ADD COLUMN ${col}`) } catch { /* already exists */ }
    }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_api_log_activity ON api_log(activity_type)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_api_log_device_ts ON api_log(device_id, timestamp DESC)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_api_log_wallet_ts ON api_log(wallet_id, timestamp DESC)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_device_created ON swap_history(device_id, created_at DESC)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_device_txid ON swap_history(device_id, txid)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_wallet_created ON swap_history(wallet_id, created_at DESC)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_swap_history_wallet_txid ON swap_history(wallet_id, txid)`) } catch { /* already exists */ }

    // ── Address Book (additive — NEVER add to the SCHEMA_VERSION DROP block at
    //    db.ts:47-48; these hold irreplaceable user labels). Identity per row is
    //    (wallet_id, network_id, address). `kind` separates auto-seeded own-wallet
    //    rows (R2) from external recipients auto-created on send (R4). ──
    db.exec(`
      CREATE TABLE IF NOT EXISTS addressbook (
        id              TEXT PRIMARY KEY,
        wallet_id       TEXT NOT NULL,
        device_id       TEXT NOT NULL,
        kind            TEXT NOT NULL DEFAULT 'external' CHECK(kind IN ('own','external')),
        network_id      TEXT NOT NULL,
        chain_id        TEXT NOT NULL,
        address         TEXT NOT NULL,
        label           TEXT,
        derivation_path TEXT,
        script_type     TEXT,
        address_index   INTEGER,
        first_seen_txid TEXT,
        note            TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      )
    `)
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_addressbook_dedupe ON addressbook(wallet_id, network_id, address)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_addressbook_wallet_net ON addressbook(wallet_id, network_id)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_addressbook_device ON addressbook(device_id)`)
    // `saved_at` (R4 opt-in): null for external rows merely auto-recorded on send
    // (history-only, hidden from the book); set when the user explicitly saves the
    // contact. Backfill existing intentional rows — labeled, or manually added
    // (manual adds never carry a first_seen_txid) — so they aren't hidden.
    try { db.exec(`ALTER TABLE addressbook ADD COLUMN saved_at INTEGER`) } catch { /* already exists */ }
    // `cosigner`: the user marked this address as a Safe co-owner candidate. A note, not a verification.
    try { db.exec(`ALTER TABLE addressbook ADD COLUMN cosigner INTEGER NOT NULL DEFAULT 0`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE addressbook ADD COLUMN ens_name TEXT`) } catch { /* already exists */ }
    try {
      db.exec(`UPDATE addressbook SET saved_at = COALESCE(saved_at, updated_at)
               WHERE kind = 'external' AND saved_at IS NULL
                 AND (label IS NOT NULL OR first_seen_txid IS NULL)`)
    } catch { /* best effort */ }

    db.exec(`
      CREATE TABLE IF NOT EXISTS addressbook_tx (
        id           TEXT PRIMARY KEY,
        entry_id     TEXT NOT NULL,
        wallet_id    TEXT NOT NULL,
        device_id    TEXT NOT NULL,
        txid         TEXT NOT NULL,
        from_address TEXT,
        caip         TEXT NOT NULL,
        symbol       TEXT,
        amount       TEXT,
        broadcast_at INTEGER NOT NULL
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_addressbook_tx_entry ON addressbook_tx(entry_id, broadcast_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_addressbook_tx_device ON addressbook_tx(device_id)`)

    // ── ClearSign Studio evidence (local-only, additive) ────────────────
    // Keep this independent from api_log: ClearSign evidence must survive
    // generic audit-log pruning and stores only the descriptor/attestation,
    // never a seed, private key, or full raw transaction.
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_events (
        id               TEXT PRIMARY KEY,
        created_at       INTEGER NOT NULL,
        device_id        TEXT,
        firmware_version TEXT,
        kind             TEXT NOT NULL,
        outcome          TEXT NOT NULL,
        source           TEXT NOT NULL,
        chain            TEXT,
        format           TEXT,
        label            TEXT,
        payload          TEXT,
        signature        TEXT,
        public_key       TEXT,
        fingerprint      TEXT,
        key_id           INTEGER,
        sent_to_device   INTEGER NOT NULL DEFAULT 0,
        request_json     TEXT,
        error            TEXT
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_events_created ON clearsign_events(created_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_events_device ON clearsign_events(device_id, created_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_events_outcome ON clearsign_events(outcome, created_at DESC)`)

    // Coverage denominator. Unlike clearsign_events this records EVERY
    // supported signing attempt, including unknown and rejected requests. Its
    // shape_json is produced by clearsign-observation.ts and contains no raw
    // calldata arguments, user account addresses, transaction, or signature.
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_observations (
        id                TEXT PRIMARY KEY,
        created_at        INTEGER NOT NULL,
        finalized_at      INTEGER,
        device_id         TEXT,
        source            TEXT NOT NULL,
        chain             TEXT NOT NULL,
        request_kind      TEXT NOT NULL,
        shape_key         TEXT NOT NULL,
        shape_json        TEXT NOT NULL,
        protection_level  TEXT NOT NULL,
        definition_source TEXT NOT NULL,
        simulation_status TEXT NOT NULL DEFAULT 'not-requested',
        definition_resolution TEXT NOT NULL DEFAULT 'not-checked',
        exposure_class TEXT NOT NULL DEFAULT 'not-evaluated',
        component_count INTEGER NOT NULL DEFAULT 1,
        authenticated_component_count INTEGER NOT NULL DEFAULT 0,
        outcome           TEXT NOT NULL,
        error_class       TEXT
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_observations_created ON clearsign_observations(created_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_observations_shape ON clearsign_observations(shape_key, created_at DESC)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_observations_level ON clearsign_observations(protection_level, created_at DESC)`)
    try { db.exec(`ALTER TABLE clearsign_observations ADD COLUMN simulation_status TEXT NOT NULL DEFAULT 'not-requested'`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE clearsign_observations ADD COLUMN definition_resolution TEXT NOT NULL DEFAULT 'not-checked'`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE clearsign_observations ADD COLUMN exposure_class TEXT NOT NULL DEFAULT 'not-evaluated'`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE clearsign_observations ADD COLUMN component_count INTEGER NOT NULL DEFAULT 1`) } catch { /* already exists */ }
    try { db.exec(`ALTER TABLE clearsign_observations ADD COLUMN authenticated_component_count INTEGER NOT NULL DEFAULT 0`) } catch { /* already exists */ }
    // What the approval card showed for each signed EVM transaction (signed-tx-review.ts).
    db.exec(`
      CREATE TABLE IF NOT EXISTS signed_tx_review (
        network_id  TEXT NOT NULL,
        txid        TEXT NOT NULL,
        device_id   TEXT NOT NULL,
        wallet_id   TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        review_json TEXT NOT NULL,
        PRIMARY KEY (network_id, txid)
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_audit_jobs (
        shape_key             TEXT PRIMARY KEY,
        chain                 TEXT NOT NULL,
        shape_json            TEXT NOT NULL,
        first_seen_at         INTEGER NOT NULL,
        last_seen_at          INTEGER NOT NULL,
        request_count         INTEGER NOT NULL,
        status                TEXT NOT NULL,
        last_protection_level TEXT NOT NULL
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_audit_jobs_priority ON clearsign_audit_jobs(status, request_count DESC, last_seen_at DESC)`)
    for (const column of [
      `attempts INTEGER NOT NULL DEFAULT 0`,
      `audit_started_at INTEGER`,
      `audit_completed_at INTEGER`,
      `evidence_json TEXT`,
      `last_error_class TEXT`,
      `max_exposure_class TEXT NOT NULL DEFAULT 'not-evaluated'`,
      `max_exposure_rank INTEGER NOT NULL DEFAULT 5`,
    ]) {
      try { db.exec(`ALTER TABLE clearsign_audit_jobs ADD COLUMN ${column}`) } catch { /* already exists */ }
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_identity_transitions (
        id TEXT PRIMARY KEY, shape_key TEXT NOT NULL, changed_at INTEGER NOT NULL,
        before_identity_hash TEXT NOT NULL, after_identity_hash TEXT NOT NULL,
        UNIQUE(shape_key, before_identity_hash, after_identity_hash)
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_identity_transitions_changed ON clearsign_identity_transitions(changed_at DESC)`)
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_promotion_bundles (
        bundle_hash TEXT PRIMARY KEY, shape_key TEXT NOT NULL, bundle_json TEXT NOT NULL,
        created_at INTEGER NOT NULL, revoked_at INTEGER, revocation_reason TEXT
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_promotion_shape ON clearsign_promotion_bundles(shape_key, created_at DESC)`)
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_promotion_reviews (
        bundle_hash TEXT NOT NULL, reviewer_public_key TEXT NOT NULL, role TEXT NOT NULL,
        review_json TEXT NOT NULL, reviewed_at INTEGER NOT NULL,
        PRIMARY KEY (bundle_hash, reviewer_public_key, role),
        FOREIGN KEY (bundle_hash) REFERENCES clearsign_promotion_bundles(bundle_hash)
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS clearsign_verified_artifacts (
        bundle_hash TEXT PRIMARY KEY, shape_key TEXT NOT NULL, chain TEXT NOT NULL,
        artifact_json TEXT NOT NULL, imported_at INTEGER NOT NULL,
        revoked_at INTEGER, revocation_reason TEXT,
        FOREIGN KEY (bundle_hash) REFERENCES clearsign_promotion_bundles(bundle_hash)
      )
    `)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_clearsign_artifact_shape ON clearsign_verified_artifacts(shape_key, imported_at DESC)`)

    // ── Double-entry accounting ledger (additive — never dropped on version bump) ──
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_accounts (
        id         TEXT NOT NULL,
        device_id  TEXT NOT NULL,
        type       TEXT NOT NULL,
        asset      TEXT NOT NULL,
        chain_id   TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (id, device_id)
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS journal_entries (
        id          TEXT PRIMARY KEY,
        device_id   TEXT NOT NULL,
        description TEXT NOT NULL,
        entry_type  TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS postings (
        id               TEXT PRIMARY KEY,
        journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
        account_id       TEXT NOT NULL,
        amount           REAL NOT NULL,
        asset            TEXT NOT NULL,
        created_at       INTEGER NOT NULL
      )
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_checkpoints (
        id          TEXT PRIMARY KEY,
        device_id   TEXT NOT NULL,
        name        TEXT NOT NULL,
        snapshot    TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      )
    `)
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_postings_account ON postings(account_id, asset)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_postings_journal ON postings(journal_entry_id)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_journal_entries_device ON journal_entries(device_id, created_at DESC)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_journal_entries_type ON journal_entries(device_id, entry_type)`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_ledger_checkpoints_device ON ledger_checkpoints(device_id, created_at DESC)`) } catch { /* already exists */ }
    // Migrations — additive only, never drop
    try { db.exec(`ALTER TABLE journal_entries ADD COLUMN txid TEXT`) } catch { /* already exists */ }
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_journal_entries_txid ON journal_entries(txid)`) } catch { /* already exists */ }
    // v10: rebuild ledger_accounts with composite PK (id, device_id) to fix per-device isolation.
    // The old table had id as sole PK, so the first device owned every account name forever.
    // Safe to drop: ledger data is fully re-derivable via POST /api/v1/ledger/replay.
    try {
      const hasBadPk = db.query(`SELECT COUNT(*) AS c FROM pragma_table_info('ledger_accounts') WHERE pk=1 AND name='id'`).get() as { c: number } | null
      if (hasBadPk?.c) {
        db.exec(`DROP TABLE IF EXISTS ledger_accounts_old`)
        db.exec(`ALTER TABLE ledger_accounts RENAME TO ledger_accounts_old`)
        db.exec(`CREATE TABLE ledger_accounts (
          id         TEXT NOT NULL,
          device_id  TEXT NOT NULL,
          type       TEXT NOT NULL,
          asset      TEXT NOT NULL,
          chain_id   TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (id, device_id)
        )`)
        db.exec(`INSERT INTO ledger_accounts SELECT id, device_id, type, asset, chain_id, created_at FROM ledger_accounts_old`)
        db.exec(`DROP TABLE ledger_accounts_old`)
        // Dependent postings are unaffected — account_id is still TEXT, no FK constraint to drop.
        console.log('[db] Migrated ledger_accounts to composite PK (id, device_id)')
      }
    } catch (e) { console.warn('[db] ledger_accounts v10 migration skipped:', e) }

    console.log(`[db] SQLite cache ready at ${dbPath}`)
  } catch (e: any) {
    console.warn('[db] Failed to init SQLite cache:', e.message)
    db = null
  }
}

export function closeDb() {
  try {
    db?.close()
  } catch { /* ignore */ }
  db = null
}

/** Delete the entire database file and re-initialize a fresh one.
 *  This is a full factory reset of all local app data including Zcash sidecar. */
export function factoryResetDb() {
  const dir = Utils.paths.userData
  // Close the current connection
  closeDb()
  // Remove vault DB file + WAL/SHM journals
  for (const name of DB_FILES) {
    const f = join(dir, name)
    try { if (existsSync(f)) unlinkSync(f) } catch { /* ignore */ }
  }
  console.log('[db] Factory reset — vault database deleted')

  // Remove Zcash sidecar wallet DB (~/.keepkey/zcash_wallet.db)
  const home = process.env.HOME || process.env.USERPROFILE || ''
  if (home) {
    const zcashDbPath = join(home, '.keepkey', 'zcash_wallet.db')
    for (const suffix of ['', '-wal', '-shm']) {
      const f = zcashDbPath + suffix
      try { if (existsSync(f)) unlinkSync(f) } catch { /* ignore */ }
    }
    console.log('[db] Factory reset — zcash sidecar database deleted')
  }

  // Re-create a fresh vault database
  initDb()
  console.log('[db] Factory reset — fresh database initialized')
}

// Local observations only. Older firmware exposes no stored failure count.
export function readPinHistory(deviceId: string): { count: number; lastWrongPinAt: number } | undefined {
  if (!db) return
  try {
    const row = db.query('SELECT count, last_wrong_pin_at AS lastWrongPinAt FROM pin_history WHERE device_id = ?').get(deviceId)
    return row as { count: number; lastWrongPinAt: number } | null ?? undefined
  } catch (err) {
    console.warn('[db] Reading PIN history failed:', err)
    return undefined
  }
}

export function recordWrongPin(deviceId: string, at: number) {
  try {
    db?.run(`INSERT INTO pin_history(device_id, count, last_wrong_pin_at) VALUES (?, 1, ?)
      ON CONFLICT(device_id) DO UPDATE SET count = count + 1, last_wrong_pin_at = excluded.last_wrong_pin_at`, [deviceId, at])
  } catch (err) { console.warn('[db] Recording PIN failure failed:', err) }
}

export function clearPinHistory(deviceId: string) {
  try { db?.run('DELETE FROM pin_history WHERE device_id = ?', [deviceId]) }
  catch (err) { console.warn('[db] Clearing PIN history failed:', err) }
}

// ── Balance Cache ──────────────────────────────────────────────────────

export function getCachedBalances(deviceId: string): { balances: ChainBalance[]; updatedAt: number } | null {
  try {
    if (!db) return null
    const names = getAllTokenNames()
    const rows = db.query(
      'SELECT chain_id, symbol, balance, balance_usd, address, tokens_json, defi_positions_json, breakdown_json, updated_at, tx_after, tokens_incomplete FROM balances WHERE device_id = ?'
    ).all(deviceId) as Array<{ tokens_incomplete: number; chain_id: string; symbol: string; balance: string; balance_usd: number; address: string; tokens_json: string | null; defi_positions_json: string | null; breakdown_json: string | null; updated_at: number; tx_after: number | null }>
    if (!rows || rows.length === 0) return null
    const balances = rows.map(r => {
      const entry: ChainBalance = {
        chainId: r.chain_id,
        symbol: r.symbol,
        balance: r.balance,
        balanceUsd: r.balance_usd,
        address: r.address,
        updatedAt: r.updated_at,
      }
      // A broadcast after this row: the figure predates it, so never "synced".
      if (r.tx_after != null) {
        entry.syncState = 'stale'
        entry.txPending = true
      } else if (!(r.updated_at > 0)) entry.syncState = 'degraded'
      if (r.tokens_incomplete) entry.tokensIncomplete = true
      if (r.tokens_json) {
        try { entry.tokens = (JSON.parse(r.tokens_json) as TokenBalance[]).map(t => withTokenName(t, names)) } catch { entry.tokensIncomplete = true }
      }
      if (r.defi_positions_json) {
        try { entry.defiPositions = JSON.parse(r.defi_positions_json) } catch { /* corrupt JSON, skip defi */ }
      }
      if (r.breakdown_json) {
        try { const rows = JSON.parse(r.breakdown_json); if (Array.isArray(rows)) entry.breakdown = rows } catch { /* corrupt JSON */ }
      }
      // Native = balanceUsd − tokens − defi. We can't reconstruct it perfectly
      // because the live path doesn't separately persist nativeBalanceUsd, but
      // this matches how the live ChainBalance is constructed.
      const tokenUsdTotal = entry.tokens?.reduce((sum, t) => sum + (t.balanceUsd || 0), 0) || 0
      const defiUsdTotal = entry.defiPositions?.reduce((sum, p) => sum + (p.balanceUsd || 0), 0) || 0
      entry.nativeBalanceUsd = r.balance_usd - tokenUsdTotal - defiUsdTotal
      return entry
    })
    return { balances, updatedAt: oldestBalanceUpdatedAt(balances) }
  } catch (e: any) {
    console.warn('[db] getCachedBalances failed:', e.message)
    return null
  }
}

/** A confirmed read clears a chain's tx mark only if it started this long after
 *  the tx: a read right after a broadcast (THORChain includes it a block later)
 *  can still return the pre-tx balance as "confirmed" (audit v4 H3). */
export const TX_SETTLE_MS = 15_000
const TX_AFTER_CLEAR = `tx_after = CASE WHEN tx_after IS NOT NULL AND ? < tx_after + ${TX_SETTLE_MS} THEN tx_after ELSE NULL END`

// Receipt time is not an observation. Cached/failed responses must not make an
// existing snapshot younger; a confirmed source timestamp also bounds the read
// used to clear a transaction mark.
function balanceObservedAt(balance: ChainBalance, confirmed: boolean, readStartedAt: number): number {
  if (!confirmed) return 0
  const source = balance.updatedAt
  if (source === 0) return 0 // Explicitly unknown source age, including cache-only responses.
  if (typeof source === 'number' && Number.isFinite(source) && source > 0) {
    return Math.min(source, readStartedAt)
  }
  return readStartedAt
}

// confirmedChainIds: chains where Pioneer returned a real response (even if balance=0).
// Confirmed entries write unconditionally — a genuine zero overwrites a stale non-zero.
// Unconfirmed entries (Pioneer failed/timed out for that chunk) keep the existing cached value.
/** A read that is not a confirmed observation cannot replace a stored chain row, but the gateway reads saved custom
 *  tokens straight from the chain. Merge just those tokens into the stored row, so a token the user added is not
 *  forgotten at the next restart. */
function keepSavedCustomTokens(deviceId: string, incoming: ChainBalance): void {
  if (!db || !incoming.tokens?.length) return
  const saved = new Set(getCustomTokens().map(t => normalizeAssetCaip(`${t.networkId}/erc20:${t.contractAddress}`)))
  const mine = incoming.tokens.map(t => normalizeAssetCaip(t.caip)).filter(caip => saved.has(caip))
  if (!mine.length) return
  const row = db.query('SELECT symbol, balance, balance_usd, address, tokens_json, updated_at FROM balances WHERE device_id = ? AND chain_id = ?').get(deviceId, incoming.chainId) as any
  if (!row) return
  let tokens: TokenBalance[] = []
  try { tokens = row.tokens_json ? JSON.parse(row.tokens_json) : [] } catch { return }
  const existing: ChainBalance = { chainId: incoming.chainId, symbol: row.symbol, balance: row.balance, balanceUsd: row.balance_usd, address: row.address, tokens, updatedAt: row.updated_at }
  const merged = mergeTrustedBalanceSnapshot(existing, { ...incoming, confirmedAssetCaips: mine }, false)
  if (!merged || merged === existing) return
  db.run('UPDATE balances SET tokens_json = ?, balance_usd = ? WHERE device_id = ? AND chain_id = ?', [JSON.stringify(merged.tokens ?? []), merged.balanceUsd, deviceId, incoming.chainId])
}

export function setCachedBalances(deviceId: string, balances: ChainBalance[], confirmedChainIds?: Set<string>, readStartedAt = Date.now()) {
  try {
    if (!db) return
    // A failed read cannot replace any part of an existing trusted snapshot.
    const stmtGuarded = db.prepare(
      `INSERT INTO balances (device_id, chain_id, symbol, balance, balance_usd, address, tokens_json, defi_positions_json, breakdown_json, tokens_incomplete, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id, chain_id) DO NOTHING`
    )
    // Forced upsert: Pioneer confirmed this chain — always write, even if balance=0.
    const stmtForced = db.prepare(
      `INSERT INTO balances (device_id, chain_id, symbol, balance, balance_usd, address, tokens_json, defi_positions_json, breakdown_json, tokens_incomplete, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id, chain_id) DO UPDATE SET
         symbol      = excluded.symbol,
         address     = CASE WHEN excluded.address != '' THEN excluded.address ELSE address END,
         balance     = excluded.balance,
         balance_usd = excluded.balance_usd,
         tokens_json = excluded.tokens_json,
         tokens_incomplete = excluded.tokens_incomplete,
         defi_positions_json = excluded.defi_positions_json,
         breakdown_json = COALESCE(excluded.breakdown_json, breakdown_json),
         updated_at  = excluded.updated_at,
         ${TX_AFTER_CLEAR}
       WHERE excluded.updated_at >= balances.updated_at`
    )
    const tx = db.transaction(() => {
      for (let b of balances) {
        const stored = db!.query('SELECT tokens_json FROM balances WHERE device_id = ? AND chain_id = ?').get(deviceId, b.chainId) as { tokens_json: string | null } | null
        let previousTokens: TokenBalance[] = []
        try { previousTokens = stored?.tokens_json ? JSON.parse(stored.tokens_json) : [] } catch { /* corrupt, start clean */ }
        const savedTokens = savedCustomCaips(getCustomTokens())
        if (savedTokens.size) b = { ...b, tokens: withLocalTokens(previousTokens, b.tokens, savedTokens, b.updatedAt ?? readStartedAt) }
        const tokensJson = b.tokens && b.tokens.length > 0 ? JSON.stringify(b.tokens) : null
        const defiJson = b.defiPositions && b.defiPositions.length > 0 ? JSON.stringify(b.defiPositions) : null
        const confirmed = confirmedChainIds?.has(b.chainId) === true
        const observedAt = balanceObservedAt(b, confirmed, readStartedAt)
        const args = [deviceId, b.chainId, b.symbol, b.balance, b.balanceUsd, b.address, tokensJson, defiJson, b.breakdown ? JSON.stringify(b.breakdown) : null, b.tokensIncomplete ? 1 : 0, observedAt] as const
        if (confirmed) {
          stmtForced.run(...args, observedAt)
        } else {
          stmtGuarded.run(...args)
          keepSavedCustomTokens(deviceId, b)
        }
      }
    })
    tx()
  } catch (e: any) {
    console.warn('[db] setCachedBalances failed:', e.message)
  }
}

/** Update a single chain's cached balance.
 *  Pass force=true when Pioneer confirmed the value — allows genuine zeros to overwrite stale data.
 *  Returns true when the row still predates a tx (see TX_SETTLE_MS). */
export function updateCachedBalance(deviceId: string, balance: ChainBalance, force?: boolean, readStartedAt = Date.now()): boolean {
  try {
    if (!db) return false
    const tokensJson = balance.tokens && balance.tokens.length > 0 ? JSON.stringify(balance.tokens) : null
    const defiJson = balance.defiPositions && balance.defiPositions.length > 0 ? JSON.stringify(balance.defiPositions) : null
    const observedAt = balanceObservedAt(balance, force === true, readStartedAt)
    if (force) {
      db.run(
        `INSERT INTO balances (device_id, chain_id, symbol, balance, balance_usd, address, tokens_json, defi_positions_json, breakdown_json, tokens_incomplete, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, chain_id) DO UPDATE SET
           symbol      = excluded.symbol,
           address     = CASE WHEN excluded.address != '' THEN excluded.address ELSE address END,
           balance     = excluded.balance,
           balance_usd = excluded.balance_usd,
           tokens_json = excluded.tokens_json,
           tokens_incomplete = excluded.tokens_incomplete,
           defi_positions_json = excluded.defi_positions_json,
           breakdown_json = COALESCE(excluded.breakdown_json, breakdown_json),
           updated_at  = excluded.updated_at,
           ${TX_AFTER_CLEAR}
         WHERE excluded.updated_at >= balances.updated_at`,
        [deviceId, balance.chainId, balance.symbol, balance.balance, balance.balanceUsd, balance.address, tokensJson, defiJson, balance.breakdown ? JSON.stringify(balance.breakdown) : null, balance.tokensIncomplete ? 1 : 0, observedAt, observedAt]
      )
    } else {
      db.run(
        `INSERT INTO balances (device_id, chain_id, symbol, balance, balance_usd, address, tokens_json, defi_positions_json, breakdown_json, tokens_incomplete, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, chain_id) DO NOTHING`,
        [deviceId, balance.chainId, balance.symbol, balance.balance, balance.balanceUsd, balance.address, tokensJson, defiJson, balance.breakdown ? JSON.stringify(balance.breakdown) : null, balance.tokensIncomplete ? 1 : 0, observedAt]
      )
    }
    const marked = db.query('SELECT tx_after FROM balances WHERE device_id = ? AND chain_id = ?').get(deviceId, balance.chainId) as { tx_after: number | null } | null
    return marked?.tx_after != null
  } catch (e: any) {
    console.warn('[db] updateCachedBalance failed:', e.message)
    return false
  }
}

/** A broadcast or swap settlement touched this chain: its cached row now predates it. */
export function markBalanceTx(deviceId: string, chainId: string, at = Date.now()) {
  try {
    if (!db) return
    db.run('UPDATE balances SET tx_after = ? WHERE device_id = ? AND chain_id = ?', [at, deviceId, chainId])
  } catch (e: any) {
    console.warn('[db] markBalanceTx failed:', e.message)
  }
}

export function clearBalances(deviceId?: string) {
  try {
    if (!db) return
    if (deviceId) {
      db.run('DELETE FROM balances WHERE device_id = ?', [deviceId])
    } else {
      db.run('DELETE FROM balances')
    }
  } catch (e: any) {
    console.warn('[db] clearBalances failed:', e.message)
  }
}

/** Remove one chain's cached balance for a device. Used when a chain becomes
 *  underivable on the current firmware (unknown-message) so a stale row cached
 *  under earlier firmware can't keep showing in the dashboard. */
export function deleteCachedChainBalance(deviceId: string, chainId: string) {
  try {
    if (!db) return
    db.run('DELETE FROM balances WHERE device_id = ? AND chain_id = ?', [deviceId, chainId])
  } catch (e: any) {
    console.warn('[db] deleteCachedChainBalance failed:', e.message)
  }
}

/** Purge every non-Bitcoin cached balance and public key for a device. Used when the device
 *  runs bitcoin-only firmware — its seed is locked to BTC and it can't derive
 *  any other chain, so multi-chain state cached from a prior firmware is both
 *  misleading and an avoidable disclosure surface. Returns rows removed. */
export function clearNonBitcoinBalances(deviceId: string): number {
  try {
    if (!db) return 0
    const balances = db.run("DELETE FROM balances WHERE device_id = ? AND chain_id != 'bitcoin'", [deviceId]).changes
    const pubkeys = db.run("DELETE FROM cached_pubkeys WHERE device_id = ? AND chain_id != 'bitcoin'", [deviceId]).changes
    return balances + pubkeys
  } catch (e: any) {
    console.warn('[db] clearNonBitcoinBalances failed:', e.message)
    return 0
  }
}

// ── Custom Tokens ────────────────────────────────────────────────────

export function getCustomTokens(): CustomToken[] {
  try {
    if (!db) return []
    const rows = db.query('SELECT chain_id, contract_address, symbol, name, decimals, network_id, icon_url FROM custom_tokens').all() as Array<{
      chain_id: string; contract_address: string; symbol: string; name: string; decimals: number; network_id: string; icon_url: string | null
    }>
    return rows.map(r => ({
      chainId: r.chain_id,
      contractAddress: r.contract_address,
      symbol: r.symbol,
      name: r.name,
      decimals: r.decimals,
      networkId: r.network_id,
      iconUrl: r.icon_url || undefined,
    }))
  } catch (e: any) {
    console.warn('[db] getCustomTokens failed:', e.message)
    return []
  }
}

export function addCustomToken(token: CustomToken) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO custom_tokens (chain_id, contract_address, symbol, name, decimals, network_id, icon_url) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [token.chainId, token.contractAddress, token.symbol, token.name, token.decimals, token.networkId, token.iconUrl ?? null]
    )
  } catch (e: any) {
    console.warn('[db] addCustomToken failed:', e.message)
  }
}

export function removeCustomToken(chainId: string, contractAddress: string) {
  try {
    if (!db) return
    db.run('DELETE FROM custom_tokens WHERE chain_id = ? AND contract_address = ?', [chainId, contractAddress])
  } catch (e: any) {
    console.warn('[db] removeCustomToken failed:', e.message)
  }
}

export function setCustomTokenIcon(chainId: string, contractAddress: string, iconUrl: string): boolean {
  try {
    if (!db) return false
    const res = db.run('UPDATE custom_tokens SET icon_url = ? WHERE chain_id = ? AND contract_address = ?', [iconUrl, chainId, contractAddress])
    // bun:sqlite returns { changes } on .run(); guard for 0 changes (token row missing)
    return Boolean((res as any)?.changes)
  } catch (e: any) {
    console.warn('[db] setCustomTokenIcon failed:', e.message)
    return false
  }
}

// ── Custom Chains ────────────────────────────────────────────────────

export function getCustomChains(): CustomChain[] {
  try {
    if (!db) return []
    const rows = db.query('SELECT chain_id, name, symbol, rpc_url, explorer_url, explorer_address_link, explorer_tx_link FROM custom_chains').all() as Array<{
      chain_id: number; name: string; symbol: string; rpc_url: string; explorer_url: string | null; explorer_address_link: string | null; explorer_tx_link: string | null
    }>
    return rows.map(r => ({ chainId: r.chain_id, name: r.name, symbol: r.symbol, rpcUrl: r.rpc_url, explorerUrl: r.explorer_url || undefined, explorerAddressLink: r.explorer_address_link || undefined, explorerTxLink: r.explorer_tx_link || undefined }))
  } catch (e: any) {
    console.warn('[db] getCustomChains failed:', e.message)
    return []
  }
}

export function addCustomChainDb(chain: CustomChain) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO custom_chains (chain_id, name, symbol, rpc_url, explorer_url, explorer_address_link, explorer_tx_link) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [chain.chainId, chain.name, chain.symbol, chain.rpcUrl, chain.explorerUrl || null, chain.explorerAddressLink || null, chain.explorerTxLink || null]
    )
  } catch (e: any) {
    console.warn('[db] addCustomChain failed:', e.message)
  }
}

export function removeCustomChainDb(chainId: number) {
  try {
    if (!db) return
    db.run('DELETE FROM custom_chains WHERE chain_id = ?', [chainId])
  } catch (e: any) {
    console.warn('[db] removeCustomChain failed:', e.message)
  }
}

// ── App Settings (key-value) ────────────────────────────────────────

/** Last stored per-address EVM balance. Callers pass only a real observation (never a degraded placeholder). */
export function saveEvmOwnerBalance(address: string, chainId: string, balance: unknown, updatedAt: number): void {
  try { db?.query('INSERT INTO evm_owner_balances (address, chain_id, balance_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(address, chain_id) DO UPDATE SET balance_json = excluded.balance_json, updated_at = excluded.updated_at WHERE excluded.updated_at >= updated_at').run(address.toLowerCase(), chainId, JSON.stringify(balance), updatedAt) } catch (e) { console.warn('[db] saveEvmOwnerBalance failed:', e) }
}
export function loadEvmOwnerBalances(address: string): Array<{ chainId: string; balance: any }> {
  try {
    const rows = db?.query('SELECT chain_id, balance_json FROM evm_owner_balances WHERE address = ?').all(address.toLowerCase()) as Array<{ chain_id: string; balance_json: string }> | undefined
    return (rows ?? []).flatMap(r => { try { const balance = JSON.parse(r.balance_json)
      if (Array.isArray(balance.tokens)) balance.tokens = balance.tokens.map((t: TokenBalance) => withTokenName(t))
      return [{ chainId: r.chain_id, balance }] } catch { return [] } })
  } catch { return [] }
}

export function saveLocalTokenBalance(owner: string, chainId: string, token: TokenBalance, updatedAt: number): void {
  const contract = (token.contractAddress || token.caip.split('erc20:')[1] || '').toLowerCase()
  if (!contract) return
  try { db?.query('INSERT INTO local_token_balances (owner, chain_id, contract, token_json, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner, chain_id, contract) DO UPDATE SET token_json = excluded.token_json, updated_at = excluded.updated_at WHERE excluded.updated_at >= updated_at').run(owner.toLowerCase(), chainId, contract, JSON.stringify({ ...token, local: true, localUpdatedAt: updatedAt }), updatedAt) } catch (e) { console.warn('[db] saveLocalTokenBalance failed:', e) }
}
/** Stored local balances for saved custom tokens only: removing a custom token removes it from the list. */
export function loadLocalTokenBalances(owner: string, chainId: string): TokenBalance[] {
  try {
    const saved = new Set(getCustomTokens().filter(t => t.chainId === chainId).map(t => t.contractAddress.toLowerCase()))
    const rows = db?.query('SELECT contract, token_json FROM local_token_balances WHERE owner = ? AND chain_id = ?').all(owner.toLowerCase(), chainId) as Array<{ contract: string; token_json: string }> | undefined
    return (rows ?? []).filter(r => saved.has(r.contract)).flatMap(r => { try { return [withTokenName(JSON.parse(r.token_json) as TokenBalance)] } catch { return [] } })
  } catch { return [] }
}
/** The chain-level cached row for an address, as a stale per-owner entry (seed for owners with nothing stored). */
export function cachedChainRowsForAddress(address: string): Array<{ chainId: string; row: any }> {
  try {
    const rows = db?.query('SELECT chain_id, symbol, balance, balance_usd, tokens_json, updated_at FROM balances WHERE lower(address) = ? ORDER BY updated_at DESC').all(address.toLowerCase()) as any[] | undefined
    const seen = new Set<string>()
    return (rows ?? []).filter(r => !seen.has(r.chain_id) && seen.add(r.chain_id)).flatMap(r => {
      let tokens: TokenBalance[] = []
      try { tokens = r.tokens_json ? (JSON.parse(r.tokens_json) as TokenBalance[]).map(t => withTokenName(t)) : [] } catch { /* skip tokens */ }
      const tokenUsd = tokens.reduce((sum, t) => sum + (t.balanceUsd || 0), 0)
      return [{ chainId: r.chain_id as string, row: { chainId: r.chain_id, symbol: r.symbol, balance: r.balance, balanceUsd: r.balance_usd, nativeBalanceUsd: Math.max(0, r.balance_usd - tokenUsd), tokens, updatedAt: r.updated_at } }]
    })
  } catch { return [] }
}

export function getSetting(key: string): string | null {
  try {
    if (!db) return null
    const row = db.query('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | null
    return row?.value ?? null
  } catch (e: any) {
    console.warn('[db] getSetting failed:', e.message)
    return null
  }
}

export function setSetting(key: string, value: string) {
  try {
    if (!db) return
    db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value])
  } catch (e: any) {
    console.warn('[db] setSetting failed:', e.message)
  }
}

// ── Pioneer Servers ──────────────────────────────────────────────────

export function getPioneerServers(): PioneerServer[] {
  try {
    if (!db) return []
    const rows = db.query('SELECT url, label, is_default FROM pioneer_servers ORDER BY is_default DESC, created_at ASC').all() as Array<{
      url: string; label: string; is_default: number
    }>
    return rows.map(r => ({ url: r.url, label: r.label, isDefault: r.is_default === 1 }))
  } catch (e: any) {
    console.warn('[db] getPioneerServers failed:', e.message)
    return []
  }
}

export function addPioneerServerDb(url: string, label: string) {
  try {
    if (!db) return
    db.run(
      'INSERT OR REPLACE INTO pioneer_servers (url, label, is_default, created_at) VALUES (?, ?, 0, ?)',
      [url, label, Date.now()]
    )
  } catch (e: any) {
    console.warn('[db] addPioneerServer failed:', e.message)
  }
}

export function removePioneerServerDb(url: string) {
  try {
    if (!db) return
    // Prevent removing the default server
    const row = db.query('SELECT is_default FROM pioneer_servers WHERE url = ?').get(url) as { is_default: number } | null
    if (row?.is_default === 1) throw new Error('Cannot remove the default server')
    db.run('DELETE FROM pioneer_servers WHERE url = ?', [url])
  } catch (e: any) {
    console.warn('[db] removePioneerServer failed:', e.message)
    throw e
  }
}

// ── ClearSign Providers ──────────────────────────────────────────────

configureClearSignProviders(() => {
  try {
    return db ? listClearSignProviders(db) : []
  } catch (e: any) {
    console.warn('[db] listClearSignProviders failed:', e.message)
    return []
  }
})

// ── Token Visibility (spam filter user overrides) ─────────────────────

export type TokenVisibilityStatus = 'visible' | 'hidden'

export interface TokenVisibilityRow {
  caip: string
  status: TokenVisibilityStatus
  updatedAt: number
}

/** Get visibility status for a single token */
export function getTokenVisibility(caip: string): TokenVisibilityStatus | null {
  try {
    if (!db) return null
    const row = db.query('SELECT status FROM token_visibility WHERE caip = ?').get(caip.toLowerCase()) as { status: string } | null
    return (row?.status as TokenVisibilityStatus) ?? null
  } catch (e: any) {
    console.warn('[db] getTokenVisibility failed:', e.message)
    return null
  }
}

/** Get all user overrides as a Map<caip, status> */
export function getAllTokenVisibility(): Map<string, TokenVisibilityStatus> {
  const map = new Map<string, TokenVisibilityStatus>()
  try {
    if (!db) return map
    const rows = db.query('SELECT caip, status FROM token_visibility').all() as Array<{ caip: string; status: string }>
    for (const r of rows) map.set(r.caip, r.status as TokenVisibilityStatus)
  } catch (e: any) {
    console.warn('[db] getAllTokenVisibility failed:', e.message)
  }
  return map
}

/** Set visibility override for a token (upsert) */
export function setTokenVisibility(caip: string, status: TokenVisibilityStatus) {
  try {
    if (!db) return
    db.run(
      'INSERT OR REPLACE INTO token_visibility (caip, status, updated_at) VALUES (?, ?, ?)',
      [caip.toLowerCase(), status, Date.now()]
    )
    tokenInfoCache = null
  } catch (e: any) {
    console.warn('[db] setTokenVisibility failed:', e.message)
  }
}

/** Remove a user override (revert to auto-detection) */
export function removeTokenVisibility(caip: string) {
  try {
    if (!db) return
    db.run('DELETE FROM token_visibility WHERE caip = ?', [caip.toLowerCase()])
    tokenInfoCache = null
  } catch (e: any) {
    console.warn('[db] removeTokenVisibility failed:', e.message)
  }
}

// ── Token names the user typed (e.g. an unlisted token shown as its mint) ──

export function getAllTokenNames(): Map<string, string> {
  const map = new Map<string, string>()
  try {
    if (!db) return map
    for (const r of db.query('SELECT caip, symbol FROM token_names').all() as Array<{ caip: string; symbol: string }>) map.set(r.caip, r.symbol)
  } catch (e: any) {
    console.warn('[db] getAllTokenNames failed:', e.message)
  }
  return map
}

// ── Dashboard tiles (shared across wallets) ─────────────────────────
export function listDashboards(): Array<{ id: string; name: string; position: number }> {
  try { return db ? db.query('SELECT id, name, position FROM dashboards ORDER BY position, id').all() as any[] : [] } catch { return [] }
}

export function createDashboard(id: string, name: string): void {
  if (!db) throw new Error('Database not ready')
  const all = listDashboards()
  if (all.length >= MAX_DASHBOARDS) throw new Error(`At most ${MAX_DASHBOARDS} dashboards`)
  db.run('INSERT INTO dashboards (id, name, position, updated_at) VALUES (?, ?, ?, ?)', [id, name, all.length, Date.now()])
}

export function renameDashboard(id: string, name: string): void {
  if (!db) throw new Error('Database not ready')
  db.run('UPDATE dashboards SET name = ?, updated_at = ? WHERE id = ?', [name, Date.now(), id])
}

/** Removes a dashboard and its tiles. The last dashboard cannot be removed. */
export function deleteDashboard(id: string): void {
  if (!db) throw new Error('Database not ready')
  if (listDashboards().length <= 1) throw new Error('Keep at least one dashboard')
  db.run('DELETE FROM dashboard_tiles WHERE dashboard_id = ?', [id])
  db.run('DELETE FROM dashboards WHERE id = ?', [id])
}

export function listDashboardTiles(): DashboardTile[] {
  try {
    if (!db) return []
    const tiles: DashboardTile[] = []
    for (const r of db.query('SELECT * FROM dashboard_tiles ORDER BY position, id').all() as any[]) {
      // Rows are re-validated on the way out: a damaged row is skipped, never shown or sent to an agent.
      const parsed = parseDashboardTile({ id: r.id, dashboardId: r.dashboard_id, position: r.position, w: r.w, h: r.h, label: r.label, notes: r.notes, links: JSON.parse(r.links), config: JSON.parse(r.config) })
      if (parsed.ok) tiles.push(parsed.tile)
    }
    return tiles
  } catch (e: any) {
    console.warn('[db] listDashboardTiles failed:', e.message)
    return []
  }
}

/** Creates or replaces one tile; the caller has already validated it with parseDashboardTile. */
export function saveDashboardTile(tile: DashboardTile): void {
  if (!db) throw new Error('Database not ready')
  if (!db.query('SELECT 1 FROM dashboards WHERE id = ?').get(tile.dashboardId)) throw new Error('That dashboard no longer exists')
  const exists = db.query('SELECT 1 FROM dashboard_tiles WHERE id = ?').get(tile.id)
  if (!exists && (db.query('SELECT COUNT(*) AS n FROM dashboard_tiles WHERE dashboard_id = ?').get(tile.dashboardId) as { n: number }).n >= MAX_TILES) throw new Error(`At most ${MAX_TILES} tiles per dashboard`)
  db.run('INSERT OR REPLACE INTO dashboard_tiles (id, dashboard_id, position, w, h, label, notes, links, config, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [tile.id, tile.dashboardId, tile.position, tile.w, tile.h, tile.label, tile.notes, JSON.stringify(tile.links), JSON.stringify(tile.config), Date.now()])
}

export function deleteDashboardTile(id: string): void {
  if (!db) throw new Error('Database not ready')
  db.run('DELETE FROM dashboard_tiles WHERE id = ?', [id])
}

/** Sets every tile's position on one dashboard in one write. `ids` must list exactly that dashboard's tiles. */
export function reorderDashboardTiles(dashboardId: string, ids: string[]): void {
  if (!db) throw new Error('Database not ready')
  const current = (db.query('SELECT id FROM dashboard_tiles WHERE dashboard_id = ?').all(dashboardId) as Array<{ id: string }>).map(r => r.id)
  if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every(id => current.includes(id))) throw new Error('The dashboard changed; reload and try again')
  const now = Date.now()
  db.transaction(() => { ids.forEach((id, position) => db!.run('UPDATE dashboard_tiles SET position = ?, updated_at = ? WHERE id = ? AND dashboard_id = ?', [position, now, id, dashboardId])) })()
}

/** The saved label of a KeepKey, for naming its dashboard tile. */
export function savedDeviceLabel(deviceId: string): string | undefined {
  try { return getAllDeviceSnapshots().find(d => d.deviceId === deviceId)?.label || undefined } catch { return undefined }
}

/** Empty symbol removes the user's name. */
export function setTokenName(caip: string, symbol: string) {
  try {
    if (!db) return
    if (symbol) db.run('INSERT OR REPLACE INTO token_names (caip, symbol, updated_at) VALUES (?, ?, ?)', [caip.toLowerCase(), symbol, Date.now()])
    else db.run('DELETE FROM token_names WHERE caip = ?', [caip.toLowerCase()])
  } catch (e: any) {
    console.warn('[db] setTokenName failed:', e.message)
  }
}

// ── Real token info kept for tokens the user marked safe ──────────────
// An unlisted token starts as SCAM with whatever the gateway says (often just the first letters of the mint). Once the user
// marks it safe, the gateway's real name/symbol/decimals/icon are saved here whenever they arrive, and filled back in when a
// later answer is generic or the gateway drops the token. Additive: only 'visible' tokens, nothing the gateway sent is replaced
// by something worse.
type TokenInfo = { symbol: string; name: string; decimals?: number; icon?: string }
let tokenInfoCache: { visible: Set<string>; meta: Map<string, TokenInfo> } | null = null
function tokenInfo() {
  if (tokenInfoCache) return tokenInfoCache
  const cache = { visible: new Set<string>(), meta: new Map<string, TokenInfo>() }
  try {
    if (!db) return cache // not cached: the database is not open yet
    for (const r of db.query("SELECT caip FROM token_visibility WHERE status = 'visible'").all() as Array<{ caip: string }>) cache.visible.add(r.caip)
    for (const r of db.query('SELECT caip, symbol, name, decimals, icon FROM token_meta').all() as Array<{ caip: string; symbol: string; name: string; decimals: number | null; icon: string | null }>) {
      cache.meta.set(r.caip, { symbol: r.symbol, name: r.name, ...(r.decimals != null ? { decimals: r.decimals } : {}), ...(r.icon ? { icon: r.icon } : {}) })
    }
  } catch (e: any) { console.warn('[db] token info load failed:', e.message); return cache }
  return tokenInfoCache = cache
}
function applySavedTokenInfo<T extends { caip?: string; symbol: string; name: string; decimals?: number; icon?: string }>(token: T, userNamed: boolean): T {
  const key = token.caip?.toLowerCase()
  if (!key) return token
  const cache = tokenInfo()
  if (!cache.visible.has(key)) return token
  const saved = cache.meta.get(key)
  if (!genericTokenInfo(token)) {
    if (userNamed) return token
    const next: TokenInfo = { symbol: token.symbol, name: token.name, decimals: token.decimals ?? saved?.decimals, icon: token.icon || saved?.icon }
    if (!saved || saved.symbol !== next.symbol || saved.name !== next.name || saved.decimals !== next.decimals || saved.icon !== next.icon) {
      try {
        db?.run('INSERT OR REPLACE INTO token_meta (caip, symbol, name, decimals, icon, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [key, next.symbol, next.name, next.decimals ?? null, next.icon ?? null, Date.now()])
        cache.meta.set(key, { symbol: next.symbol, name: next.name, ...(next.decimals != null ? { decimals: next.decimals } : {}), ...(next.icon ? { icon: next.icon } : {}) })
      } catch (e: any) { console.warn('[db] token_meta save failed:', e.message) }
    }
    return next.icon && !token.icon ? { ...token, icon: next.icon } : token
  }
  if (!saved || userNamed) return token
  return { ...token, symbol: saved.symbol, name: saved.name, decimals: token.decimals ?? saved.decimals, icon: token.icon || saved.icon }
}

/** The user's name for a token replaces the provider's symbol; a token the user marked safe keeps its real name and icon. */
export function withTokenName<T extends { caip?: string; symbol: string; name: string; decimals?: number; icon?: string; customName?: boolean; providerSymbol?: string }>(
  token: T, names: Map<string, string> = getAllTokenNames(),
): T & { customName?: boolean; providerSymbol?: string } {
  const symbol = token.caip ? names.get(token.caip.toLowerCase()) : undefined
  // Cached rows may already have been decorated. Restore the provider symbol
  // before applying the current override, including when it has been removed.
  const base = token.customName
    ? { ...token, symbol: token.providerSymbol || token.caip?.split(':').pop()?.slice(0, 6) || '???' }
    : token
  if (base !== token) {
    delete base.customName
    delete base.providerSymbol
  }
  const provider = applySavedTokenInfo(base, false)
  return symbol ? { ...provider, providerSymbol: provider.symbol, symbol, customName: true } : provider
}

/** Get all tokens with a given status */
export function getTokensByVisibility(status: TokenVisibilityStatus): TokenVisibilityRow[] {
  try {
    if (!db) return []
    const rows = db.query('SELECT caip, status, updated_at FROM token_visibility WHERE status = ?').all(status) as Array<{
      caip: string; status: string; updated_at: number
    }>
    return rows.map(r => ({ caip: r.caip, status: r.status as TokenVisibilityStatus, updatedAt: r.updated_at }))
  } catch (e: any) {
    console.warn('[db] getTokensByVisibility failed:', e.message)
    return []
  }
}

// ── Paired Apps ──────────────────────────────────────────────────────

export function getStoredPairings(): PairedAppInfo[] {
  try {
    if (!db) return []
    const rows = db.query('SELECT api_key, name, url, image_url, added_on, client_id, last_used_on, origin FROM paired_apps').all() as Array<{
      api_key: string; name: string; url: string; image_url: string; added_on: number; client_id: string | null; last_used_on: number | null; origin: string | null
    }>
    return rows.map(r => ({
      apiKey: r.api_key, name: r.name, url: r.url, imageUrl: r.image_url, addedOn: r.added_on,
      clientId: r.client_id ?? undefined, lastUsedOn: r.last_used_on ?? undefined, origin: r.origin ?? undefined,
    }))
  } catch (e: any) {
    console.warn('[db] getStoredPairings failed:', e.message)
    return []
  }
}

export function storePairing(apiKey: string, info: { name: string; url: string; imageUrl: string; addedOn: number; clientId?: string; lastUsedOn?: number; origin?: string }) {
  try {
    if (!db) return
    db.run(
      'INSERT OR REPLACE INTO paired_apps (api_key, name, url, image_url, added_on, client_id, last_used_on, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [apiKey, info.name, info.url || '', info.imageUrl || '', info.addedOn, info.clientId ?? null, info.lastUsedOn ?? info.addedOn, info.origin ?? null]
    )
  } catch (e: any) {
    console.warn('[db] storePairing failed:', e.message)
  }
}

/** Lightweight recency write-back — used by the sliding-TTL refresh on the auth
 *  hot path, so it must not rewrite the whole row. No-op if the row is gone. */
export function touchPairing(apiKey: string, lastUsedOn: number) {
  try {
    if (!db) return
    db.run('UPDATE paired_apps SET last_used_on = ? WHERE api_key = ?', [lastUsedOn, apiKey])
  } catch (e: any) {
    console.warn('[db] touchPairing failed:', e.message)
  }
}

export function removePairing(apiKey: string) {
  try {
    if (!db) return
    db.run('DELETE FROM paired_apps WHERE api_key = ?', [apiKey])
  } catch (e: any) {
    console.warn('[db] removePairing failed:', e.message)
  }
}

export function storeRevokedPairing(keyHash: string, name: string, reason: string, revokedOn: number) {
  try {
    if (!db) return
    db.run('INSERT OR REPLACE INTO revoked_pairings (key_hash, name, reason, revoked_on) VALUES (?, ?, ?, ?)', [keyHash, name, reason, revokedOn])
  } catch (e: any) {
    console.warn('[db] storeRevokedPairing failed:', e.message)
  }
}

export function getRevokedPairing(keyHash: string): { name: string; reason: string; revokedOn: number } | null {
  try {
    if (!db) return null
    const row = db.query('SELECT name, reason, revoked_on FROM revoked_pairings WHERE key_hash = ?').get(keyHash) as { name: string; reason: string; revoked_on: number } | null
    return row ? { name: row.name, reason: row.reason, revokedOn: row.revoked_on } : null
  } catch (e: any) {
    console.warn('[db] getRevokedPairing failed:', e.message)
    return null
  }
}

// ── MCP OAuth clients and refresh tokens ─────────────────────────────

export function storeOAuthClient(clientId: string, clientName: string, redirectUris: string[], createdOn: number) {
  try {
    if (!db) return
    db.run('INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_on) VALUES (?, ?, ?, ?)', [clientId, clientName, JSON.stringify(redirectUris), createdOn])
  } catch (e: any) {
    console.warn('[db] storeOAuthClient failed:', e.message)
  }
}

export function getOAuthClient(clientId: string): { clientId: string; clientName: string; redirectUris: string[] } | null {
  try {
    if (!db) return null
    const row = db.query('SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?').get(clientId) as { client_id: string; client_name: string; redirect_uris: string } | null
    return row ? { clientId: row.client_id, clientName: row.client_name, redirectUris: JSON.parse(row.redirect_uris) } : null
  } catch (e: any) {
    console.warn('[db] getOAuthClient failed:', e.message)
    return null
  }
}

/** The client's one live refresh token (replaces any earlier one). */
export function storeOAuthRefreshToken(clientId: string, tokenHash: string, issuedOn: number) {
  try {
    if (!db) return
    db.run('INSERT OR REPLACE INTO oauth_refresh_tokens (client_id, token_hash, issued_on) VALUES (?, ?, ?)', [clientId, tokenHash, issuedOn])
  } catch (e: any) {
    console.warn('[db] storeOAuthRefreshToken failed:', e.message)
  }
}

export function getOAuthRefreshToken(tokenHash: string): { clientId: string } | null {
  try {
    if (!db) return null
    const row = db.query('SELECT client_id FROM oauth_refresh_tokens WHERE token_hash = ?').get(tokenHash) as { client_id: string } | null
    return row ? { clientId: row.client_id } : null
  } catch (e: any) {
    console.warn('[db] getOAuthRefreshToken failed:', e.message)
    return null
  }
}

export function deleteOAuthRefreshToken(clientId: string) {
  try {
    if (!db) return
    db.run('DELETE FROM oauth_refresh_tokens WHERE client_id = ?', [clientId])
  } catch (e: any) {
    console.warn('[db] deleteOAuthRefreshToken failed:', e.message)
  }
}

export function clearPairings() {
  try {
    if (!db) return
    db.run('DELETE FROM paired_apps')
  } catch (e: any) {
    console.warn('[db] clearPairings failed:', e.message)
  }
}

// ── ClearSign Studio evidence ─────────────────────────────────────────

export type NewClearSignEvent = Omit<ClearSignEvent, 'id' | 'createdAt'> & {
  id?: string
  createdAt?: number
}

/** Persist one local ClearSign result and return the exact stored shape. */
export function insertClearSignEvent(input: NewClearSignEvent): ClearSignEvent {
  const entry: ClearSignEvent = {
    ...input,
    id: input.id || randomUUID(),
    createdAt: input.createdAt || Date.now(),
  }
  try {
    if (!db) return entry
    db.run(
      `INSERT INTO clearsign_events (
        id, created_at, device_id, firmware_version, kind, outcome, source,
        chain, format, label, payload, signature, public_key, fingerprint,
        key_id, sent_to_device, request_json, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.id,
        entry.createdAt,
        entry.deviceId || null,
        entry.firmwareVersion || null,
        entry.kind,
        entry.outcome,
        entry.source,
        entry.chain || null,
        entry.format || null,
        entry.label || null,
        entry.payload || null,
        entry.signature || null,
        entry.publicKey || null,
        entry.fingerprint || null,
        entry.keyId ?? null,
        entry.sentToDevice ? 1 : 0,
        entry.request ? JSON.stringify(entry.request) : null,
        entry.error || null,
      ],
    )
  } catch (e: any) {
    console.warn('[db] insertClearSignEvent failed:', e.message)
  }
  return entry
}

export function getClearSignEvents(filter: {
  limit?: number
  deviceId?: string
  outcome?: ClearSignEvent['outcome']
} = {}): ClearSignEvent[] {
  try {
    if (!db) return []
    const clauses: string[] = []
    const values: Array<string | number> = []
    if (filter.deviceId) {
      clauses.push('device_id = ?')
      values.push(filter.deviceId)
    }
    if (filter.outcome) {
      clauses.push('outcome = ?')
      values.push(filter.outcome)
    }
    const limit = Math.max(1, Math.min(1000, Math.floor(filter.limit || 250)))
    values.push(limit)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = db.query(
      `SELECT id, created_at, device_id, firmware_version, kind, outcome, source,
              chain, format, label, payload, signature, public_key, fingerprint,
              key_id, sent_to_device, request_json, error
         FROM clearsign_events ${where}
        ORDER BY created_at DESC LIMIT ?`,
    ).all(...values) as Array<Record<string, any>>
    return rows.map((row) => {
      let request: Record<string, unknown> | undefined
      if (row.request_json) {
        try { request = JSON.parse(row.request_json) } catch { /* corrupt row: omit request */ }
      }
      return {
        id: row.id,
        createdAt: row.created_at,
        deviceId: row.device_id || undefined,
        firmwareVersion: row.firmware_version || undefined,
        kind: row.kind,
        outcome: row.outcome,
        source: row.source,
        chain: row.chain || undefined,
        format: row.format || undefined,
        label: row.label || undefined,
        payload: row.payload || undefined,
        signature: row.signature || undefined,
        publicKey: row.public_key || undefined,
        fingerprint: row.fingerprint || undefined,
        keyId: row.key_id ?? undefined,
        sentToDevice: row.sent_to_device === 1,
        request,
        error: row.error || undefined,
      } as ClearSignEvent
    })
  } catch (e: any) {
    console.warn('[db] getClearSignEvents failed:', e.message)
    return []
  }
}

function upsertClearSignAuditDemand(draft: ClearSignObservationDraft, seenAt: number): void {
  if (!db || draft.protectionLevel === 'P4' || draft.protectionLevel === 'P5') return
  db.run(
    `INSERT INTO clearsign_audit_jobs (
      shape_key, chain, shape_json, first_seen_at, last_seen_at,
      request_count, status, last_protection_level, max_exposure_class, max_exposure_rank
    ) VALUES (?, ?, ?, ?, ?, 1, 'pending', ?, ?, ?)
    ON CONFLICT(shape_key) DO UPDATE SET
      last_seen_at = excluded.last_seen_at,
      request_count = clearsign_audit_jobs.request_count + 1,
      status = CASE
        WHEN clearsign_audit_jobs.status IN ('auditing', 'identity-changed') THEN clearsign_audit_jobs.status
        WHEN clearsign_audit_jobs.status IN ('covered', 'evidence-ready')
          AND clearsign_audit_jobs.audit_completed_at >= excluded.last_seen_at - 300000
          THEN clearsign_audit_jobs.status
        ELSE 'pending'
      END,
      max_exposure_class = CASE WHEN excluded.max_exposure_rank > clearsign_audit_jobs.max_exposure_rank
        THEN excluded.max_exposure_class ELSE clearsign_audit_jobs.max_exposure_class END,
      max_exposure_rank = MAX(excluded.max_exposure_rank, clearsign_audit_jobs.max_exposure_rank),
      last_protection_level = excluded.last_protection_level`,
    [draft.shapeKey, draft.chain, JSON.stringify(draft.shape), seenAt, seenAt, draft.protectionLevel,
      draft.exposureClass, clearSignExposurePriority(draft.exposureClass)],
  )
}

/** Queue a user-requested report for auditing without counting it as a signing attempt. */
export function enqueueClearSignAuditDemand(draft: ClearSignObservationDraft): void {
  try {
    const seenAt = Date.now()
    for (const auditDraft of expandClearSignAuditDrafts(draft)) upsertClearSignAuditDemand(auditDraft, seenAt)
  }
  catch (e: any) { console.warn('[db] enqueueClearSignAuditDemand failed:', e.message) }
}

export function saveSignedTxReview(networkId: string, txid: string, deviceId: string, walletId: string, review: SignedTxReview) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO signed_tx_review (network_id, txid, device_id, wallet_id, created_at, review_json) VALUES (?, ?, ?, ?, ?, ?)`,
      [networkId, txid.toLowerCase(), deviceId, walletId, review.signedAt, JSON.stringify(review)],
    )
  } catch (e: any) { console.warn('[db] saveSignedTxReview failed:', e.message) }
}

export function getSignedTxReview(networkId: string, txid: string, deviceId: string, walletId: string): SignedTxReview | null {
  try {
    const row = db?.query(
      `SELECT review_json FROM signed_tx_review WHERE network_id = ? AND txid = ? AND device_id = ? AND wallet_id = ?`,
    ).get(networkId, txid.toLowerCase(), deviceId, walletId) as { review_json: string } | null
    return row ? JSON.parse(row.review_json) : null
  } catch (e: any) { console.warn('[db] getSignedTxReview failed:', e.message); return null }
}

/** Start one coverage observation before the user approval prompt. */
export function insertClearSignObservation(
  draft: ClearSignObservationDraft,
  context: { deviceId?: string; source: ClearSignEventSource },
): ClearSignObservation {
  const componentCount = draft.chain === 'Solana' && Array.isArray(draft.shape.components)
    ? Math.max(1, draft.shape.components.length) : 1
  const entry: ClearSignObservation & { componentCount: number; authenticatedComponentCount: number } = {
    ...draft,
    ...context,
    id: randomUUID(),
    createdAt: Date.now(),
    outcome: 'pending',
    componentCount,
    // The device decodes a native request whole, every component included.
    authenticatedComponentCount: draft.definitionSource === 'native' && draft.protectionLevel === 'P4' ? componentCount : 0,
  }
  try {
    if (!db) return entry
    db.run(
      `INSERT INTO clearsign_observations (
        id, created_at, device_id, source, chain, request_kind, shape_key,
        shape_json, protection_level, definition_source, simulation_status, definition_resolution, exposure_class,
        component_count, authenticated_component_count, outcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [entry.id, entry.createdAt, entry.deviceId || null, entry.source, entry.chain,
        entry.requestKind, entry.shapeKey, JSON.stringify(entry.shape),
        entry.protectionLevel, entry.definitionSource, entry.simulationStatus, entry.definitionResolution, entry.exposureClass,
        entry.componentCount, entry.authenticatedComponentCount, entry.outcome],
    )
    for (const auditDraft of expandClearSignAuditDrafts(entry)) upsertClearSignAuditDemand(auditDraft, entry.createdAt)
  } catch (e: any) {
    console.warn('[db] insertClearSignObservation failed:', e.message)
  }
  return entry
}

/** Finalize an observation without retaining the device or HTTP error text. */
export function finalizeClearSignObservation(
  id: string,
  outcome: Exclude<ClearSignObservationOutcome, 'pending'>,
  errorClass?: string,
): void {
  try {
    if (!db) return
    db.run(
      `UPDATE clearsign_observations
          SET finalized_at = ?, outcome = ?, error_class = ?
        WHERE id = ? AND outcome = 'pending'`,
      [Date.now(), outcome, errorClass || null, id],
    )
  } catch (e: any) {
    console.warn('[db] finalizeClearSignObservation failed:', e.message)
  }
}

/** The device refused the observation's description (an ERC-7730 definition
 *  or kind-1 metadata) and the call is signed without it: no description any
 *  more, at the host level given. */
export function refuseClearSignObservationDefinition(id: string, protectionLevel?: ClearSignProtectionLevel): void {
  try {
    if (!db) return
    db.run(
      `UPDATE clearsign_observations
          SET definition_source = 'none', protection_level = COALESCE(?, protection_level)
        WHERE id = ? AND outcome = 'pending' AND definition_source IN ('erc7730', 'certified', 'runtime')`,
      [protectionLevel ?? null, id],
    )
  } catch (e: any) {
    console.warn('[db] refuseClearSignObservationDefinition failed:', e.message)
  }
}

/** Record device acceptance. Runtime/self-service metadata remains P2 because
 * device acceptance proves byte binding, not an authenticated publisher. */
export function authenticateClearSignObservation(
  id: string,
  definitionSource: Exclude<ClearSignObservation['definitionSource'], 'none' | 'native'>,
  authenticatedComponentCount = 1,
  codeIdentityBound = false,
  promotionBundleHash?: string,
): void {
  try {
    if (!db) return
    const authenticated = definitionSource === 'certified' || definitionSource === 'erc7730'
    const protectionLevel = authenticatedClearSignLevel(definitionSource, codeIdentityBound)
    db.run(
      `UPDATE clearsign_observations
          SET protection_level = ?, definition_source = ?,
              authenticated_component_count = MIN(component_count, MAX(authenticated_component_count, ?))
        WHERE id = ? AND outcome = 'pending'
          AND NOT (definition_source = 'native' AND ? = 0)`,
      // A runtime blob beside a call the device decodes itself annotates it:
      // the native level stands.
      [protectionLevel, definitionSource, authenticated ? Math.max(0, Math.floor(authenticatedComponentCount)) : 0, id, authenticated ? 1 : 0],
    )
    if (authenticated) {
      const bundleHash = promotionBundleHash?.replace(/^0x/i, '').toLowerCase()
      if (bundleHash && /^[0-9a-f]{64}$/.test(bundleHash)) {
        db.run(
          `UPDATE clearsign_audit_jobs SET status = 'covered', last_protection_level = ?
            WHERE shape_key = (SELECT shape_key FROM clearsign_promotion_bundles WHERE bundle_hash = ?)`,
          [codeIdentityBound ? 'P5' : 'P4', bundleHash],
        )
      } else {
        db.run(
          `UPDATE clearsign_audit_jobs SET status = 'covered', last_protection_level = ?
            WHERE shape_key = (SELECT shape_key FROM clearsign_observations WHERE id = ?)`,
          [codeIdentityBound ? 'P5' : 'P4', id],
        )
      }
    }
  } catch (e: any) {
    console.warn('[db] authenticateClearSignObservation failed:', e.message)
  }
}

export function getClearSignCoverageSummary(limit = 10_000): ClearSignCoverageSummary {
  const empty = summarizeClearSignObservations([])
  try {
    if (!db) return empty
    const rows = db.query(
      `SELECT id, created_at, finalized_at, device_id, source, chain,
              request_kind, shape_key, shape_json, protection_level,
              definition_source, simulation_status, definition_resolution, exposure_class,
              component_count, authenticated_component_count, outcome, error_class
         FROM clearsign_observations
        ORDER BY created_at DESC LIMIT ?`,
    ).all(Math.max(1, Math.min(50_000, Math.floor(limit)))) as Array<Record<string, any>>
    const observations = rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      finalizedAt: row.finalized_at || undefined,
      deviceId: row.device_id || undefined,
      source: row.source,
      chain: row.chain,
      requestKind: row.request_kind,
      shapeKey: row.shape_key,
      shape: JSON.parse(row.shape_json),
      protectionLevel: row.protection_level,
      definitionSource: row.definition_source,
      simulationStatus: row.simulation_status || 'not-requested',
      definitionResolution: row.definition_resolution || 'not-checked',
      exposureClass: row.exposure_class || 'not-evaluated',
      componentCount: Number(row.component_count) || 1,
      authenticatedComponentCount: Number(row.authenticated_component_count) || 0,
      outcome: row.outcome,
      errorClass: row.error_class || undefined,
    })) as ClearSignObservation[]
    const summary = summarizeClearSignObservations(observations)
    const auditRows = db.query(`SELECT status, COUNT(*) AS count FROM clearsign_audit_jobs GROUP BY status`).all() as Array<{ status: string; count: number }>
    for (const row of auditRows) {
      const count = Number(row.count) || 0
      if (row.status === 'pending') summary.auditQueue.pending = count
      else if (row.status === 'auditing') summary.auditQueue.auditing = count
      else if (row.status === 'evidence-ready') summary.auditQueue.evidenceReady = count
      else if (row.status === 'covered') summary.auditQueue.covered = count
      else if (row.status === 'failed') summary.auditQueue.failed = count
      else if (row.status === 'identity-changed') summary.auditQueue.identityChanged = count
    }
    const transitionCount = db.query(`SELECT COUNT(*) AS count FROM clearsign_identity_transitions`).get() as { count: number } | null
    summary.auditQueue.historicalIdentityChanges = Number(transitionCount?.count) || 0
    const componentStatuses = new Map((db.query(
      `SELECT shape_key, status FROM clearsign_audit_jobs WHERE shape_key IN (${summary.topComponents.map(() => '?').join(',') || "''"})`,
    ).all(...summary.topComponents.map(component => component.componentKey)) as Array<{ shape_key: string; status: ClearSignCoverageSummary['topComponents'][number]['auditStatus'] }>)
      .map(row => [row.shape_key, row.status]))
    for (const component of summary.topComponents) component.auditStatus = componentStatuses.get(component.componentKey)
    return summary
  } catch (e: any) {
    console.warn('[db] getClearSignCoverageSummary failed:', e.message)
    return empty
  }
}

export function getClearSignAuditJobs(limit = 100): ClearSignAuditJob[] {
  try {
    if (!db) return []
    const rows = db.query(
      `SELECT shape_key, chain, shape_json, first_seen_at, last_seen_at,
              request_count, status, last_protection_level, attempts,
              audit_started_at, audit_completed_at, evidence_json, last_error_class, max_exposure_class
         FROM clearsign_audit_jobs
        ORDER BY CASE status
          WHEN 'identity-changed' THEN 0 WHEN 'pending' THEN 1 WHEN 'auditing' THEN 2
          WHEN 'failed' THEN 3 WHEN 'evidence-ready' THEN 4 ELSE 5 END,
                 max_exposure_rank DESC, request_count DESC, last_seen_at DESC
        LIMIT ?`,
    ).all(Math.max(1, Math.min(1000, Math.floor(limit)))) as Array<Record<string, any>>
    return rows.map((row) => ({
      shapeKey: row.shape_key,
      chain: row.chain,
      shape: JSON.parse(row.shape_json),
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      requestCount: row.request_count,
      status: row.status,
      lastProtectionLevel: row.last_protection_level,
      maxExposureClass: row.max_exposure_class || 'not-evaluated',
      attempts: row.attempts || 0,
      auditStartedAt: row.audit_started_at || undefined,
      auditCompletedAt: row.audit_completed_at || undefined,
      evidence: row.evidence_json ? JSON.parse(row.evidence_json) : undefined,
      errorClass: row.last_error_class || undefined,
    })) as ClearSignAuditJob[]
  } catch (e: any) {
    console.warn('[db] getClearSignAuditJobs failed:', e.message)
    return []
  }
}

export function getClearSignAuditJob(shapeKey: string): ClearSignAuditJob | undefined {
  try {
    if (!db) return undefined
    const row = db.query(
      `SELECT shape_key, chain, shape_json, first_seen_at, last_seen_at,
              request_count, status, last_protection_level, attempts,
              audit_started_at, audit_completed_at, evidence_json, last_error_class, max_exposure_class
         FROM clearsign_audit_jobs WHERE shape_key = ?`,
    ).get(shapeKey) as Record<string, any> | null
    if (!row) return undefined
    return {
      shapeKey: row.shape_key, chain: row.chain, shape: JSON.parse(row.shape_json),
      firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at,
      requestCount: row.request_count, status: row.status,
      lastProtectionLevel: row.last_protection_level, attempts: row.attempts || 0,
      maxExposureClass: row.max_exposure_class || 'not-evaluated',
      auditStartedAt: row.audit_started_at || undefined,
      auditCompletedAt: row.audit_completed_at || undefined,
      evidence: row.evidence_json ? JSON.parse(row.evidence_json) : undefined,
      errorClass: row.last_error_class || undefined,
    } as ClearSignAuditJob
  } catch (e: any) {
    console.warn('[db] getClearSignAuditJob failed:', e.message)
    return undefined
  }
}

/** Atomically-ish claim a local job. Vault has one Bun process; status prevents duplicate network work. */
export function claimClearSignAuditJob(shapeKey: string): boolean {
  try {
    if (!db) return false
    const row = db.query(`SELECT status FROM clearsign_audit_jobs WHERE shape_key = ?`).get(shapeKey) as { status: string } | null
    if (!row || !['pending', 'failed'].includes(row.status)) return false
    db.run(
      `UPDATE clearsign_audit_jobs
          SET status = 'auditing', audit_started_at = ?, audit_completed_at = NULL,
              attempts = attempts + 1, last_error_class = NULL
        WHERE shape_key = ? AND status IN ('pending', 'failed')`,
      [Date.now(), shapeKey],
    )
    return true
  } catch (e: any) {
    console.warn('[db] claimClearSignAuditJob failed:', e.message)
    return false
  }
}

export function completeClearSignAuditJob(shapeKey: string, evidence: NonNullable<ClearSignAuditJob['evidence']>): void {
  try {
    if (!db) return
    const previous = db.query(`SELECT evidence_json FROM clearsign_audit_jobs WHERE shape_key = ?`).get(shapeKey) as { evidence_json?: string } | null
    let identityChanged = false
    let beforeIdentityHash: string | undefined
    const identity = (value: NonNullable<ClearSignAuditJob['evidence']>) => JSON.stringify(
      value.identities.map(({ address, role, codeHash, owner, executable, deployedSlot, upgradeAuthority }) =>
        ({ address, role, codeHash, owner, executable, deployedSlot, upgradeAuthority })),
    )
    const afterIdentityHash = createHash('sha256').update(identity(evidence)).digest('hex')
    if (previous?.evidence_json) {
      try {
        const before = JSON.parse(previous.evidence_json) as NonNullable<ClearSignAuditJob['evidence']>
        beforeIdentityHash = createHash('sha256').update(identity(before)).digest('hex')
        identityChanged = beforeIdentityHash !== afterIdentityHash
      } catch { identityChanged = true }
    }
    const completedAt = Date.now()
    db.transaction(() => {
      if (identityChanged) db!.run(
        `INSERT OR IGNORE INTO clearsign_identity_transitions
          (id, shape_key, changed_at, before_identity_hash, after_identity_hash) VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), shapeKey, completedAt, beforeIdentityHash || 'unparseable', afterIdentityHash],
      )
      db!.run(
        `UPDATE clearsign_audit_jobs SET status = ?, audit_completed_at = ?,
                evidence_json = ?, last_error_class = NULL WHERE shape_key = ?`,
        [identityChanged ? 'identity-changed' : 'evidence-ready', completedAt, JSON.stringify(evidence), shapeKey],
      )
    })()
  } catch (e: any) { console.warn('[db] completeClearSignAuditJob failed:', e.message) }
}

export function failClearSignAuditJob(shapeKey: string, errorClass: string): void {
  try {
    if (!db) return
    db.run(
      `UPDATE clearsign_audit_jobs SET status = 'failed', audit_completed_at = ?,
              last_error_class = ? WHERE shape_key = ?`,
      [Date.now(), errorClass, shapeKey],
    )
  } catch (e: any) { console.warn('[db] failClearSignAuditJob failed:', e.message) }
}

export function saveClearSignPromotionBundle(bundle: ClearSignPromotionBundle): ClearSignPromotionRecord {
  const bundleHash = clearSignPromotionBundleHash(bundle)
  if (!db) return { bundleHash, shapeKey: bundle.shapeKey, bundle, reviews: [] }
  db.run(
    `INSERT INTO clearsign_promotion_bundles (bundle_hash, shape_key, bundle_json, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(bundle_hash) DO UPDATE SET bundle_json = excluded.bundle_json`,
    [bundleHash, bundle.shapeKey, JSON.stringify(bundle), Date.now()],
  )
  return getClearSignPromotion(bundleHash)!
}

export function addClearSignPromotionReview(review: ClearSignPromotionReview): ClearSignPromotionRecord {
  const record = getClearSignPromotion(review.bundleHash)
  if (!record) throw new Error('PROMOTION_BUNDLE_NOT_FOUND')
  if (record.revokedAt) throw new Error('PROMOTION_BUNDLE_REVOKED')
  if (!verifyClearSignPromotionReview(record.bundle, review)) throw new Error('INVALID_PROMOTION_REVIEW_SIGNATURE')
  const publicKey = review.reviewerPublicKey.replace(/^0x/, '').toLowerCase()
  db!.run(
    `INSERT INTO clearsign_promotion_reviews (bundle_hash, reviewer_public_key, role, review_json, reviewed_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(bundle_hash, reviewer_public_key, role) DO UPDATE SET
       review_json = excluded.review_json, reviewed_at = excluded.reviewed_at`,
    [record.bundleHash, publicKey, review.role, JSON.stringify({ ...review, reviewerPublicKey: publicKey }), review.reviewedAt],
  )
  return getClearSignPromotion(record.bundleHash)!
}

export function revokeClearSignPromotion(bundleHash: string, reason: string): ClearSignPromotionRecord {
  if (!db) throw new Error('DATABASE_UNAVAILABLE')
  const cleanReason = reason.trim().slice(0, 240)
  if (!cleanReason) throw new Error('REVOCATION_REASON_REQUIRED')
  db.run(`UPDATE clearsign_promotion_bundles SET revoked_at = ?, revocation_reason = ? WHERE bundle_hash = ?`, [Date.now(), cleanReason, bundleHash.replace(/^0x/, '').toLowerCase()])
  const record = getClearSignPromotion(bundleHash)
  if (!record) throw new Error('PROMOTION_BUNDLE_NOT_FOUND')
  return record
}

export function getClearSignPromotion(bundleHash: string): ClearSignPromotionRecord | undefined {
  if (!db) return undefined
  const hash = bundleHash.replace(/^0x/, '').toLowerCase()
  const row = db.query(`SELECT bundle_hash, shape_key, bundle_json, revoked_at, revocation_reason FROM clearsign_promotion_bundles WHERE bundle_hash = ?`).get(hash) as Record<string, any> | null
  if (!row) return undefined
  const reviewRows = db.query(`SELECT review_json FROM clearsign_promotion_reviews WHERE bundle_hash = ? ORDER BY reviewed_at ASC`).all(hash) as Array<{ review_json: string }>
  return {
    bundleHash: row.bundle_hash, shapeKey: row.shape_key,
    bundle: JSON.parse(row.bundle_json), reviews: reviewRows.map((entry) => JSON.parse(entry.review_json)),
    revokedAt: row.revoked_at || undefined, revocationReason: row.revocation_reason || undefined,
  }
}

export function getClearSignAuditEvidence(shapeKey: string): NonNullable<ClearSignAuditJob['evidence']> | undefined {
  if (!db) return undefined
  const row = db.query(`SELECT evidence_json FROM clearsign_audit_jobs WHERE shape_key = ?`).get(shapeKey) as { evidence_json?: string } | null
  return row?.evidence_json ? JSON.parse(row.evidence_json) : undefined
}

export function saveVerifiedClearSignArtifact(artifact: VerifiedClearSignArtifact): VerifiedClearSignArtifact {
  if (!db) throw new Error('DATABASE_UNAVAILABLE')
  db.run(
    `INSERT INTO clearsign_verified_artifacts (bundle_hash, shape_key, chain, artifact_json, imported_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(bundle_hash) DO UPDATE SET artifact_json = excluded.artifact_json,
       imported_at = excluded.imported_at, revoked_at = NULL, revocation_reason = NULL`,
    [artifact.bundleHash, artifact.shapeKey, artifact.chain, JSON.stringify(artifact), artifact.importedAt],
  )
  return artifact
}

export function getVerifiedClearSignArtifacts(options: { shapeKey?: string; includeInactive?: boolean } = {}): Array<VerifiedClearSignArtifact & { revokedAt?: number; revocationReason?: string }> {
  if (!db) return []
  const rows = options.shapeKey
    ? db.query(`SELECT artifact_json, revoked_at, revocation_reason FROM clearsign_verified_artifacts WHERE shape_key = ? ORDER BY imported_at DESC`).all(options.shapeKey)
    : db.query(`SELECT artifact_json, revoked_at, revocation_reason FROM clearsign_verified_artifacts ORDER BY imported_at DESC`).all()
  return (rows as Array<Record<string, any>>).map(row => ({
    ...JSON.parse(row.artifact_json), revokedAt: row.revoked_at || undefined, revocationReason: row.revocation_reason || undefined,
  })).filter(artifact => options.includeInactive || (!artifact.revokedAt && artifact.expiresAt > Date.now()))
}

export function revokeVerifiedClearSignArtifact(bundleHash: string, reason: string): void {
  if (!db) throw new Error('DATABASE_UNAVAILABLE')
  const cleanReason = reason.trim().slice(0, 240)
  if (!cleanReason) throw new Error('REVOCATION_REASON_REQUIRED')
  const result = db.run(
    `UPDATE clearsign_verified_artifacts SET revoked_at = ?, revocation_reason = ? WHERE bundle_hash = ?`,
    [Date.now(), cleanReason, bundleHash.replace(/^0x/, '').toLowerCase()],
  )
  if (!result.changes) throw new Error('VERIFIED_ARTIFACT_NOT_FOUND')
}

configureClearSignArtifactSnapshots(() => getVerifiedClearSignArtifacts({ includeInactive: true }).map(artifact => ({
  artifact, job: getClearSignAuditJob(artifact.shapeKey),
})))

// ── API Audit Log ──────────────────────────────────────────────────────

const MAX_API_LOG_ROWS = 5000
const REDACTED_API_LOG_KEYS = new Set(['apiKey'])

function parseApiLogJson(raw: string | null): any {
  if (!raw) return undefined
  try {
    return redactApiLogValue(JSON.parse(raw))
  } catch {
    return undefined
  }
}

function redactApiLogValue(value: any, depth = 0): any {
  if (!value || typeof value !== 'object' || depth > 8) return value
  if (Array.isArray(value)) return value.map(v => redactApiLogValue(v, depth + 1))
  const out: any = {}
  for (const [key, child] of Object.entries(value)) {
    if (REDACTED_API_LOG_KEYS.has(key)) {
      out[key] = '[trimmed]'
    } else {
      out[key] = redactApiLogValue(child, depth + 1)
    }
  }
  return out
}

/** Insert an API log entry and prune old rows beyond MAX_API_LOG_ROWS */
export function insertApiLog(entry: ApiLogEntry) {
  try {
    if (!db) return
    db.run(
      `INSERT INTO api_log (device_id, wallet_id, method, route, timestamp, duration_ms, status, app_name, image_url, request_body, response_body, txid, chain, activity_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.deviceId || null,
        entry.walletId || null,
        entry.method,
        entry.route,
        entry.timestamp,
        entry.durationMs,
        entry.status,
        entry.appName,
        entry.imageUrl || null,
        entry.requestBody ? JSON.stringify(entry.requestBody) : null,
        entry.responseBody ? JSON.stringify(entry.responseBody) : null,
        entry.txid || null,
        entry.chain || null,
        entry.activityType || null,
      ]
    )
    // Periodic prune (every ~100 inserts). Keep rebuilt chain-history rows AND
    // every activity row (sends, REST broadcasts, swaps, signs) — the activity
    // list shows the wallet's full history; cap only generic API audit noise
    // (/docs, balance, address polling).
    if (Math.random() < 0.01) {
      db.run(
        `DELETE FROM api_log
          WHERE method <> 'SCAN' AND activity_type IS NULL
            AND id NOT IN (
              SELECT id FROM api_log
              WHERE method <> 'SCAN' AND activity_type IS NULL
              ORDER BY timestamp DESC
              LIMIT ?
            )`,
        [MAX_API_LOG_ROWS],
      )
    }
  } catch (e: any) {
    console.warn('[db] insertApiLog failed:', e.message)
  }
}

/** Get recent API log entries (newest first) */
export function getApiLogs(limit = 200, offset = 0, deviceId?: string, walletId?: string): ApiLogEntry[] {
  try {
    if (!db) return []
    const whereSql = walletId ? 'WHERE wallet_id = ?' : deviceId ? 'WHERE device_id = ?' : ''
    const scopeArgs = walletId ? [walletId] : deviceId ? [deviceId] : []
    const args = [...scopeArgs, limit, offset]
    const rows = db.query(
      `SELECT id, device_id, wallet_id, method, route, timestamp, duration_ms, status, app_name, image_url, request_body, response_body FROM api_log ${whereSql} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
    ).all(...args) as Array<{
      id: number; device_id: string | null; wallet_id: string | null; method: string; route: string; timestamp: number; duration_ms: number;
      status: number; app_name: string; image_url: string | null;
      request_body: string | null; response_body: string | null
    }>
    return rows.map(r => ({
      id: r.id,
      deviceId: r.device_id || undefined,
      walletId: r.wallet_id || undefined,
      method: r.method,
      route: r.route,
      timestamp: r.timestamp,
      durationMs: r.duration_ms,
      status: r.status,
      appName: r.app_name,
      imageUrl: r.image_url || undefined,
      requestBody: parseApiLogJson(r.request_body),
      responseBody: parseApiLogJson(r.response_body),
    }))
  } catch (e: any) {
    console.warn('[db] getApiLogs failed:', e.message)
    return []
  }
}

/** Clear all API logs */
export function clearApiLogs(deviceId?: string, walletId?: string) {
  try {
    if (!db) return
    if (walletId) db.run('DELETE FROM api_log WHERE wallet_id = ?', [walletId])
    else if (deviceId) db.run('DELETE FROM api_log WHERE device_id = ?', [deviceId])
    else db.run('DELETE FROM api_log')
    if (walletId) db.run('DELETE FROM signed_tx_review WHERE wallet_id = ?', [walletId])
    else if (deviceId) db.run('DELETE FROM signed_tx_review WHERE device_id = ?', [deviceId])
    else db.run('DELETE FROM signed_tx_review')
  } catch (e: any) {
    console.warn('[db] clearApiLogs failed:', e.message)
  }
}

export interface ApiLogFilter {
  deviceId?: string
  walletId?: string
  route?: string
  activityType?: string
  txid?: string
  chain?: string
  since?: number
  until?: number
  limit?: number
  offset?: number
}

/** Filtered query over api_log (newest first). Returns full request/response bodies. */
export function findApiLogs(filter: ApiLogFilter = {}): ApiLogEntry[] {
  try {
    if (!db) return []
    const where: string[] = []
    const args: any[] = []
    if (filter.walletId)     { where.push('wallet_id = ?');     args.push(filter.walletId) }
    if (filter.deviceId)     { where.push('device_id = ?');     args.push(filter.deviceId) }
    if (filter.route)        { where.push('route = ?');         args.push(filter.route) }
    if (filter.activityType) { where.push('activity_type = ?'); args.push(filter.activityType) }
    if (filter.txid)         { where.push('txid = ?');          args.push(filter.txid) }
    if (filter.chain)        { where.push('chain = ?');         args.push(filter.chain) }
    if (filter.since)        { where.push('timestamp >= ?');    args.push(filter.since) }
    if (filter.until)        { where.push('timestamp <= ?');    args.push(filter.until) }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500)
    const offset = Math.max(filter.offset ?? 0, 0)
    const rows = db.query(
      `SELECT id, method, route, timestamp, duration_ms, status, app_name, image_url,
              request_body, response_body, txid, chain, activity_type, device_id, wallet_id
       FROM api_log ${whereSql}
       ORDER BY timestamp DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset) as Array<any>
    return rows.map(r => ({
      id: r.id,
      deviceId: r.device_id || undefined,
      walletId: r.wallet_id || undefined,
      method: r.method,
      route: r.route,
      timestamp: r.timestamp,
      durationMs: r.duration_ms,
      status: r.status,
      appName: r.app_name,
      imageUrl: r.image_url || undefined,
      requestBody: parseApiLogJson(r.request_body),
      responseBody: parseApiLogJson(r.response_body),
      txid: r.txid || undefined,
      chain: r.chain || undefined,
      activityType: r.activity_type || undefined,
    }))
  } catch (e: any) {
    console.warn('[db] findApiLogs failed:', e.message)
    return []
  }
}

/** Single api_log entry by id with full bodies. */
export function getApiLogById(id: number, deviceId?: string, walletId?: string): ApiLogEntry | null {
  try {
    if (!db) return null
    const whereSql = walletId ? 'id = ? AND wallet_id = ?' : deviceId ? 'id = ? AND device_id = ?' : 'id = ?'
    const args = walletId ? [id, walletId] : deviceId ? [id, deviceId] : [id]
    const r: any = db.query(
      `SELECT id, method, route, timestamp, duration_ms, status, app_name, image_url,
              request_body, response_body, txid, chain, activity_type, device_id, wallet_id
       FROM api_log WHERE ${whereSql} LIMIT 1`
    ).get(...args)
    if (!r) return null
    return {
      id: r.id,
      deviceId: r.device_id || undefined,
      walletId: r.wallet_id || undefined,
      method: r.method,
      route: r.route,
      timestamp: r.timestamp,
      durationMs: r.duration_ms,
      status: r.status,
      appName: r.app_name,
      imageUrl: r.image_url || undefined,
      requestBody: parseApiLogJson(r.request_body),
      responseBody: parseApiLogJson(r.response_body),
      txid: r.txid || undefined,
      chain: r.chain || undefined,
      activityType: r.activity_type || undefined,
    }
  } catch (e: any) {
    console.warn('[db] getApiLogById failed:', e.message)
    return null
  }
}


// ── Recent Activity (unified from api_log + swap_history) ─────────────

import type { RecentActivity, ActivityType, ActivitySource } from '../shared/types'

/** Check if a rebuilt scan row already exists in api_log. */
export function apiLogScanTxidExists(txid: string, deviceId?: string, walletId?: string): boolean {
  try {
    if (!db) return false
    const row = walletId
      ? db.query("SELECT 1 FROM api_log WHERE txid = ? AND wallet_id = ? AND method = 'SCAN' LIMIT 1").get(txid, walletId)
      : deviceId
      ? db.query("SELECT 1 FROM api_log WHERE txid = ? AND device_id = ? AND method = 'SCAN' LIMIT 1").get(txid, deviceId)
      : db.query("SELECT 1 FROM api_log WHERE txid = ? AND method = 'SCAN' LIMIT 1").get(txid)
    return !!row
  } catch { return false }
}

/** The stored metadata of a scan row, or null. */
export function getApiLogScanMeta(txid: string, deviceId?: string, walletId?: string): Record<string, any> | null {
  try {
    if (!db) return null
    const row = (walletId
      ? db.query("SELECT response_body FROM api_log WHERE txid = ? AND wallet_id = ? AND method = 'SCAN' LIMIT 1").get(txid, walletId)
      : deviceId
      ? db.query("SELECT response_body FROM api_log WHERE txid = ? AND device_id = ? AND method = 'SCAN' LIMIT 1").get(txid, deviceId)
      : db.query("SELECT response_body FROM api_log WHERE txid = ? AND method = 'SCAN' LIMIT 1").get(txid)) as { response_body?: string } | null
    const meta = row?.response_body ? JSON.parse(row.response_body) : null
    return meta && typeof meta === 'object' ? meta : null
  } catch { return null }
}

/** A Bitcoin scan row's amount is shown only once it was computed from the wallet's own side
 *  (KEEPKEY-276); a row stored before that carries a provider total until the next rescan. */
export function scanRowAmount(meta: any, route: string | null): string | undefined {
  const bitcoin = meta?.chainId === 'bitcoin' || (!meta?.chainId && route === 'history/bitcoin')
  if (bitcoin && !meta?.btcFlow) return undefined
  return meta?.value ?? undefined
}

/** A partial (stale or degraded) history row merged into the stored one (KEEPKEY-207). The stored row wins: a
 *  degraded provider may hold an older version of the same txid, so the partial answer only fills fields the stored
 *  row lacks and can only raise confirmations / block height. Value, addresses, fee, direction and receive proofs are
 *  never replaced. A fresh scan does not use this, so it can still correct a row (e.g. after a reorg). */
export function mergePartialTxMeta(stored: Record<string, any> | null, meta: Record<string, any>): Record<string, any> {
  if (!stored) return meta
  const merged: Record<string, any> = { ...stored }
  for (const [key, value] of Object.entries(meta)) if ((merged[key] === undefined || merged[key] === null) && value !== undefined) merged[key] = value
  for (const key of ['confirmations', 'blockHeight'] as const) {
    const before = Number(stored[key]), after = Number(meta[key])
    if (Number.isFinite(after) && (!Number.isFinite(before) || after > before)) merged[key] = meta[key]
  }
  return merged
}

/** Update metadata for an existing rebuilt scan row. `noRegress`: the row comes from partial history,
 *  so merge it into the stored row with mergePartialTxMeta (the stored row wins) instead of replacing it. */
export function updateApiLogTxMeta(
  txid: string,
  meta: Record<string, any>,
  deviceId?: string,
  walletId?: string,
  activity?: { activityType?: string; chain?: string; route?: string; timestamp?: number },
  options?: {
    noRegress?: boolean
    /** Under noRegress, these keys still come from `meta` (removed when absent there), and the activity
     *  type is still set: values proven apart from the partial history answer (KEEPKEY-276). */
    replace?: { keys: string[]; activityType?: string }
  },
) {
  try {
    if (!db) return
    if (options?.noRegress) {
      const where = walletId ? 'wallet_id = ?' : deviceId ? 'device_id = ?' : '1 = 1'
      const row = db.query(`SELECT response_body FROM api_log WHERE txid = ? AND ${where} AND method = 'SCAN' LIMIT 1`)
        .get(...(walletId ? [txid, walletId] : deviceId ? [txid, deviceId] : [txid])) as { response_body?: string } | null
      let stored: Record<string, any> | null = null
      try { stored = row?.response_body ? JSON.parse(row.response_body) : null } catch { stored = null }
      const fresh = meta
      meta = mergePartialTxMeta(stored && typeof stored === 'object' ? stored : null, meta)
      for (const key of options.replace?.keys || []) {
        if (fresh[key] === undefined) delete meta[key]
        else meta[key] = fresh[key]
      }
      // A partial answer must not move the row in time or change what it is (activity_type stays with meta.direction).
      activity = activity ? { chain: activity.chain, route: activity.route, activityType: options.replace?.activityType } : activity
    }
    // A failure read from the chain is final: a history rescan keeps it.
    const setSql: string[] = [`response_body = CASE WHEN json_valid(response_body) AND json_extract(response_body, '$.status') = 'failed'
      THEN json_set(?, '$.status', 'failed') ELSE ? END`]
    const args: any[] = [JSON.stringify(meta), JSON.stringify(meta)]
    if (activity?.activityType) { setSql.push('activity_type = ?'); args.push(activity.activityType) }
    if (activity?.chain) { setSql.push('chain = ?'); args.push(activity.chain) }
    if (activity?.route) { setSql.push('route = ?'); args.push(activity.route) }
    if (activity?.timestamp) { setSql.push('timestamp = ?'); args.push(activity.timestamp) }

    if (walletId) db.run(`UPDATE api_log SET ${setSql.join(', ')} WHERE txid = ? AND wallet_id = ? AND method = 'SCAN'`, [...args, txid, walletId])
    else if (deviceId) db.run(`UPDATE api_log SET ${setSql.join(', ')} WHERE txid = ? AND device_id = ? AND method = 'SCAN'`, [...args, txid, deviceId])
    else db.run(`UPDATE api_log SET ${setSql.join(', ')} WHERE txid = ? AND method = 'SCAN'`, [...args, txid])
  } catch (e: any) {
    console.warn('[db] updateApiLogTxMeta failed:', e.message)
  }
}

/** The chain reported this tx as failed (included, execution rejected): every
 *  activity row of the tx in this wallet reads Failed from now on. */
export function markApiLogTxFailed(txid: string, chain: string, deviceId: string, walletId: string) {
  try {
    if (!db) return
    db.run(`UPDATE api_log SET response_body = json_set(CASE WHEN json_valid(response_body) THEN response_body ELSE '{}' END, '$.status', 'failed')
      WHERE txid = ? AND device_id = ? AND wallet_id = ? AND chain = ?`, [txid, deviceId, walletId, chain])
  } catch (e: any) {
    console.warn('[db] markApiLogTxFailed failed:', e.message)
  }
}

/** Earlier on-chain transactions from `from` to contract `to` on `chainId`,
 *  as Pioneer's history found them (SCAN rows). A signature alone is not
 *  counted: a site can ask for one and never broadcast it. Pioneer's history
 *  can miss transactions, so `count` is a lower bound. */
export function getPriorEvmCalls(from: string, to: string, chainId: number): { count: number; since: number } | null {
  try {
    if (!db) return null
    const f = from.toLowerCase(), t = to.toLowerCase()
    const rows = db.query(
      `SELECT timestamp, txid, response_body FROM api_log
       WHERE method = 'SCAN' AND activity_type = 'send' AND lower(response_body) LIKE ?`
    ).all(`%${t}%`) as Array<{ timestamp: number; txid: string | null; response_body: string | null }>
    const sent = new Set<string>()
    let since = Infinity
    for (const r of rows) {
      try {
        const b = JSON.parse(r.response_body || '{}')
        if (String(b.to).toLowerCase() !== t || String(b.from).toLowerCase() !== f || b.networkId !== `eip155:${chainId}`) continue
        sent.add(r.txid || String(r.timestamp))
        since = Math.min(since, r.timestamp)
      } catch { /* not JSON: not a match */ }
    }
    return sent.size > 0 ? { count: sent.size, since } : null
  } catch (e: any) {
    console.warn('[db] getPriorEvmCalls failed:', e.message)
    return null
  }
}

const VALID_ACTIVITY_TYPES = new Set(['send', 'receive', 'swap', 'sign', 'message', 'approve', 'broadcast', 'shield', 'unshield', 'contract'])

/** Query api_log entries that have activity_type set + swap_history, merged by timestamp */
// Collapse two api_log rows describing the SAME on-chain txid into one record
// (e.g. an in-app RPC 'broadcast' row + the Pioneer SCAN row). The primary row
// OWNS the amount/source pairing — these must stay together because scan amounts
// are base units while app/api amounts are human, and crossing them breaks
// display formatting. We prefer an explicit app/api send as primary (clean human
// amount + recipient) and overlay only the on-chain truth the primary can't know
// (confirmations / block height / counterparty) from the scan row.
export function mergeTxRows(a: RecentActivity, b: RecentActivity): RecentActivity {
  // Either row knowing the tx failed on chain makes the merged record failed.
  if (a.status === 'failed' || b.status === 'failed') {
    const sent = (row: RecentActivity): RecentActivity => row.status === 'failed' ? { ...row, status: 'broadcast' } : row
    return { ...mergeTxRows(sent(a), sent(b)), status: 'failed' }
  }
  // A bare signature is superseded by any record of the broadcast itself.
  if (isUnsentSignature(a) !== isUnsentSignature(b)) {
    const [sent, signed] = isUnsentSignature(a) ? [b, a] : [a, b]
    return { ...sent, appName: sent.appName ?? signed.appName }
  }
  const primary = a.source !== 'scan' ? a : b.source !== 'scan' ? b : a
  const secondary = primary === a ? b : a
  // A REST broadcast logs no amount (the client sends only the raw tx). Then the
  // scan row owns amount/fee — together WITH its source, since scan values are
  // base units — while the logged row keeps its identity, send type and app.
  if (primary.source !== 'scan' && primary.amount == null && secondary.source === 'scan') {
    return { ...secondary, id: primary.id, type: primary.type, appName: primary.appName, createdAt: primary.createdAt }
  }
  return {
    ...primary,
    tokenTransfers: primary.tokenTransfers ?? secondary.tokenTransfers,
    confirmations: primary.confirmations ?? secondary.confirmations,
    blockHeight: primary.blockHeight || secondary.blockHeight || undefined,
    from: primary.from ?? secondary.from,
    to: primary.to ?? secondary.to,
  }
}

const isUnsentSignature = (a: RecentActivity) => a.status === 'signed' || a.status === 'not_sent'
// Routes whose signature is a transaction to broadcast (not a message or typed data).
const TX_SIGN_ROUTE = /\/sign-(transaction|transfer|operations|amino[\w-]*)$/
// Only a signed tx logged under its txid can be matched to its broadcast; one
// without (REST utxo/cosmos/solana … today) is never claimed "not sent".
const canBeNotSent = (route: string, txid: string | null) => !!txid && TX_SIGN_ROUTE.test(route)
/** A signed tx Desktop has not seen broadcast after this long is shown as "Not sent". */
export const SIGNED_TX_EXPIRY_MS = 24 * 60 * 60 * 1000

/** Hide an unsent signature from activity (audit H15). The api_log row stays
 *  for the audit log; only sign-only rows of this wallet can be discarded. */
export function dismissActivity(id: string, deviceId?: string, walletId?: string): boolean {
  try {
    if (!db || (!deviceId && !walletId)) return false
    const scope = walletId ? 'wallet_id = ?' : 'device_id = ?'
    const row = db.query(`SELECT txid, route FROM api_log WHERE id = ? AND ${scope} AND method <> 'SCAN' AND activity_type = 'sign'`)
      .get(Number(id), walletId || deviceId!) as { txid: string | null; route: string } | null
    if (!row || !canBeNotSent(row.route, row.txid)) return false
    // Signed, then broadcast: the broadcast is real activity, not a stale signature.
    if (row.txid && db.query(`SELECT 1 FROM api_log WHERE txid = ? AND ${scope} AND (method = 'SCAN' OR activity_type <> 'sign') LIMIT 1`)
      .get(row.txid, walletId || deviceId!)) return false
    db.run('UPDATE api_log SET dismissed = 1 WHERE id = ?', [Number(id)])
    return true
  } catch (e: any) {
    console.warn('[db] dismissActivity failed:', e.message)
    return false
  }
}

/** Fee for a SCAN row (base units). THOR/Maya rows stored before the history
 *  fix (audit v4 H10) kept the auth fee '0' until a rescan rewrote them, and a
 *  send outside the window Pioneer returns is never rescanned. Apply the same
 *  rule normalizeMeta writes (audit v6 R6). Rows without meta.chainId fall back
 *  to the scan route (`history/<chainId>`), as the chain filter above does. */
function scanRowFee(meta: any, activityType: string, route: string | null): string | undefined {
  // Legacy receive rows lack fee ownership. A new scan can confirm that
  // the wallet paid for an otherwise incoming event, such as a withdrawal.
  if (activityType === 'receive' && meta?.walletPaidFee !== true) return undefined
  const chainId = meta?.chainId ?? route?.match(/^history\/(.+)$/)?.[1]
  const chain = chainId ? CHAINS.find(c => c.id === chainId) : undefined
  return withNativeTxFee(meta?.fee ?? undefined, activityType, chain)
}

/** Fee for a send Vault logged itself (RPC broadcastTx, display units). Its
 *  fee wins over the scan row's in mergeTxRows, so a THOR/Maya send made before
 *  the native fee was charged in displayFee still read "fee: 0 RUNE". */
function appRowFee(meta: any, activityType: string): string | undefined {
  const fee = meta?.fee ?? undefined
  if (activityType !== 'broadcast' || !meta?.chainId) return fee
  return withNativeTxFeeDisplay(fee, CHAINS.find(c => c.id === meta.chainId))
}

export function getRecentActivityFromLog(limit?: number, chainFilter?: string, deviceId?: string, walletId?: string): RecentActivity[] {
  try {
    if (!db) return []

    // Build query with optional chain filter
    let logSql = `SELECT id, device_id, wallet_id, txid, chain, activity_type, app_name, timestamp, route, method, response_body
       FROM api_log WHERE activity_type IS NOT NULL AND dismissed IS NOT 1`
    const logParams: any[] = []
    if (walletId) {
      logSql += ` AND wallet_id = ?`
      logParams.push(walletId)
    }
    if (deviceId) {
      logSql += ` AND device_id = ?`
      logParams.push(deviceId)
    }
    if (chainFilter) {
      logSql += ` AND (chain = ? OR route = ? OR response_body LIKE ?)`
      logParams.push(chainFilter, `history/${chainFilter}`, `%"chainId":"${chainFilter}"%`)
    }
    // No limit = every row (the activity list shows the full history). With a
    // limit, over-fetch: an in-app send and the Pioneer scan of the same tx are
    // two rows merged below, so fetching only `limit` rows would let duplicates
    // shrink the deduped result and hide older unique rows. 3x covers the worst
    // realistic per-txid row count with headroom.
    logSql += ` ORDER BY timestamp DESC`
    if (limit) {
      logSql += ` LIMIT ?`
      logParams.push(limit * 3)
    }

    const logRows = db.query(logSql).all(...logParams) as Array<{
      id: number; device_id: string | null; wallet_id: string | null; txid: string | null; chain: string | null; activity_type: string;
      app_name: string; timestamp: number; route: string; method: string; response_body: string | null
    }>

    const rawLogActivities: RecentActivity[] = logRows.map(r => {
      // Parse tx metadata from response_body (stored by scan)
      let meta: any = null
      if (r.response_body) { try { meta = JSON.parse(r.response_body) } catch {} }
      const isScan = r.method === 'SCAN'
      return {
        id: String(r.id),
        deviceId: r.device_id || undefined,
        walletId: r.wallet_id || undefined,
        txid: r.txid || undefined,
        chain: meta?.chainSymbol || r.chain || '?',
        chainId: meta?.chainId ?? undefined,
        type: (VALID_ACTIVITY_TYPES.has(r.activity_type) ? (r.activity_type === 'broadcast' ? 'send' : r.activity_type) : 'sign') as ActivityType,
        source: isScan ? 'scan' : (r.method === 'RPC' ? 'app' : 'api') as ActivitySource,
        appName: r.method === 'RPC' ? undefined : (isScan ? undefined : r.app_name),
        status: meta?.status === 'failed' ? 'failed' : isScan ? 'broadcast' : (['broadcast', 'swap', 'shield', 'unshield'].includes(r.activity_type) ? 'broadcast'
          : canBeNotSent(r.route, r.txid) && Date.now() - r.timestamp > SIGNED_TX_EXPIRY_MS ? 'not_sent' : 'signed'),
        createdAt: r.timestamp,
        confirmations: meta?.confirmations ?? undefined,
        blockHeight: meta?.blockHeight ?? undefined,
        amount: isScan ? scanRowAmount(meta, r.route) : meta?.value ?? undefined,
        fee: isScan ? scanRowFee(meta, r.activity_type, r.route) : appRowFee(meta, r.activity_type),
        to: meta?.to ?? undefined,
        from: meta?.from ?? undefined,
        asset: meta?.asset ?? undefined,
        // KEEPKEY-305: a token row's amount is in the token's decimals, never the chain's.
        assetCaip: typeof meta?.assetCaip === 'string' ? meta.assetCaip :
          r.method === 'RPC' && r.route === 'broadcastTx' && typeof meta?.caip === 'string' ? meta.caip : undefined,
        assetDecimals: Number.isInteger(meta?.assetDecimals) ? meta.assetDecimals : undefined,
        tokenTransfers: Array.isArray(meta?.tokenTransfers) ? meta.tokenTransfers : undefined,
        txKind: typeof meta?.txKind === 'string' ? meta.txKind : undefined,
        nativeReceiveVerified: isScan && r.activity_type === 'receive' && meta?.nativeReceiveVerified === true,
      }
    })

    // Swap history entries (dedupe by txid against logActivities)
    let swapSql = `SELECT id, device_id, wallet_id, txid, from_symbol, to_symbol, from_chain_id, to_chain_id,
       from_caip, to_caip, from_amount, quoted_output, received_output, status, created_at
       FROM swap_history`
    const swapParams: any[] = []
    const swapWhere: string[] = []
    if (walletId) {
      swapWhere.push(`wallet_id = ?`)
      swapParams.push(walletId)
    }
    if (deviceId) {
      swapWhere.push(`device_id = ?`)
      swapParams.push(deviceId)
    }
    if (chainFilter) {
      // Match swap by either source or destination chain (e.g. ETH->BTC visible under both ETH and BTC)
      swapWhere.push(`(from_symbol = ? OR to_symbol = ? OR from_chain_id = ? OR to_chain_id = ?)`)
      swapParams.push(chainFilter, chainFilter, chainFilter, chainFilter)
    }
    if (swapWhere.length) swapSql += ` WHERE ${swapWhere.join(' AND ')}`
    swapSql += ` ORDER BY created_at DESC`
    if (limit) {
      swapSql += ` LIMIT ?`
      swapParams.push(limit)
    }

    const swapRows = db.query(swapSql).all(...swapParams) as Array<{
      id: string; device_id: string | null; wallet_id: string | null; txid: string; from_symbol: string; to_symbol: string;
      from_chain_id: string; to_chain_id: string;
      from_caip: string | null; to_caip: string | null;
      from_amount: string; quoted_output: string; received_output: string | null;
      status: string; created_at: number
    }>

    const swapLogTxids = new Set(rawLogActivities.filter(a => a.type === 'swap' && a.txid).map(a => a.txid))
    const swapRowTxids = new Set(swapRows.filter(r => r.txid).map(r => r.txid))
    const allSwapTxids = new Set([...swapLogTxids, ...swapRowTxids])
    // A swap_history row carries the live lifecycle (status, output amount), so
    // it wins over the bare api_log 'swap' row, which is kept only when no
    // history row exists (hidden sessions never persist one).
    const filteredLog = rawLogActivities.filter(a => !(a.txid && allSwapTxids.has(a.txid) && (a.type !== 'swap' || swapRowTxids.has(a.txid))))
    // Dedupe by txid: an in-app send and the Pioneer scan of the same tx each
    // produce a row — merge them into one complete record instead of two.
    const byTxid = new Map<string, RecentActivity>()
    const noTxid: RecentActivity[] = []
    const txidOrder: string[] = []
    for (const a of filteredLog) {
      if (!a.txid) { noTxid.push(a); continue }
      const existing = byTxid.get(a.txid)
      if (existing) byTxid.set(a.txid, mergeTxRows(existing, a))
      else { byTxid.set(a.txid, a); txidOrder.push(a.txid) }
    }
    const logActivities = [...noTxid, ...txidOrder.map(t => byTxid.get(t)!)]
    const swapActivities: RecentActivity[] = swapRows
      .map(r => ({
        id: r.id,
        deviceId: r.device_id || undefined,
        walletId: r.wallet_id || undefined,
        txid: r.txid,
        chain: r.from_symbol,
        chainId: r.from_chain_id,
        type: 'swap' as const,
        source: 'app' as const,
        amount: r.from_amount,
        asset: r.from_symbol,
        outAmount: r.received_output || r.quoted_output || undefined,
        outAsset: r.to_symbol,
        outChainId: r.to_chain_id,
        fromCaip: r.from_caip || undefined,
        toCaip: r.to_caip || undefined,
        status: r.status === 'completed' ? 'completed' as const : r.status === 'failed' ? 'failed' as const : r.status === 'refunded' ? 'refunded' as const : 'broadcast' as const,
        swapStatus: r.status as any,
        createdAt: r.created_at,
      }))

    const all = [...logActivities, ...swapActivities].sort((a, b) => b.createdAt - a.createdAt)
    return limit ? all.slice(0, limit) : all
  } catch (e: any) {
    console.warn('[db] getRecentActivityFromLog failed:', e.message)
    return []
  }
}

// ── Device Snapshot (watch-only cache) ──────────────────────────────

export function saveDeviceSnapshot(deviceId: string, label: string, firmwareVer: string, featuresJson: string) {
  try {
    if (!db) return
    db.run(
      // Upsert, not REPLACE: keeps master_fp, which is written separately.
      `INSERT INTO device_snapshot (device_id, label, firmware_ver, features_json, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET label = excluded.label, firmware_ver = excluded.firmware_ver, features_json = excluded.features_json, updated_at = excluded.updated_at`,
      [deviceId, label, firmwareVer, featuresJson, Date.now()]
    )
  } catch (e: any) {
    console.warn('[db] saveDeviceSnapshot failed:', e.message)
  }
}

/** Only updates an existing snapshot row, so it never registers a device by itself. */
export function setDeviceMasterFingerprint(deviceId: string, masterFp: string) {
  try {
    if (!db) return
    db.run('UPDATE device_snapshot SET master_fp = ? WHERE device_id = ?', [masterFp, deviceId])
  } catch (e: any) {
    console.warn('[db] setDeviceMasterFingerprint failed:', e.message)
  }
}

export function getLatestDeviceSnapshot(): { deviceId: string; label: string; firmwareVer: string; featuresJson: string; updatedAt: number } | null {
  try {
    if (!db) return null
    const row = db.query(
      // Imported watch-only wallets ('wo:') are not devices: "latest" stays the last KeepKey seen.
      "SELECT device_id, label, firmware_ver, features_json, updated_at FROM device_snapshot WHERE device_id NOT LIKE 'wo:%' ORDER BY updated_at DESC LIMIT 1"
    ).get() as { device_id: string; label: string; firmware_ver: string; features_json: string; updated_at: number } | null
    if (!row) return null
    return { deviceId: row.device_id, label: row.label, firmwareVer: row.firmware_ver, featuresJson: row.features_json, updatedAt: row.updated_at }
  } catch (e: any) {
    console.warn('[db] getLatestDeviceSnapshot failed:', e.message)
    return null
  }
}

export function getDeviceSnapshotById(deviceId: string): { deviceId: string; label: string; firmwareVer: string; featuresJson: string; updatedAt: number; masterFp: string | null } | null {
  try {
    if (!db) return null
    const row = db.query(
      'SELECT device_id, label, firmware_ver, features_json, updated_at, master_fp FROM device_snapshot WHERE device_id = ?'
    ).get(deviceId) as { device_id: string; label: string; firmware_ver: string; features_json: string; updated_at: number; master_fp: string | null } | null
    if (!row) return null
    return { deviceId: row.device_id, label: row.label, firmwareVer: row.firmware_ver, featuresJson: row.features_json, updatedAt: row.updated_at, masterFp: row.master_fp }
  } catch (e: any) {
    console.warn('[db] getDeviceSnapshotById failed:', e.message)
    return null
  }
}

/** Firmware-mode features last seen for the firmware build with this hash
 *  (base64, as the device reports it). The hash names the build, so any
 *  device's snapshot of it says the same version and variant. */
export function getSnapshotFeaturesByFirmwareHash(firmwareHash: string): any | null {
  try {
    if (!db || !firmwareHash) return null
    const rows = db.query('SELECT features_json FROM device_snapshot ORDER BY updated_at DESC').all() as Array<{ features_json: string }>
    for (const row of rows) {
      try {
        const features = JSON.parse(row.features_json)
        if (features?.firmwareHash === firmwareHash && !features.bootloaderMode) return features
      } catch { /* skip a corrupt row */ }
    }
    return null
  } catch (e: any) {
    console.warn('[db] getSnapshotFeaturesByFirmwareHash failed:', e.message)
    return null
  }
}

export function getAllDeviceSnapshots():Array<{ deviceId: string; label: string; firmwareVer: string; updatedAt: number; totalUsd: number | null; imported?: boolean; verified?: boolean }> {
  try {
    if (!db) return []
    const rows = db.query(`
      SELECT s.device_id, s.label, s.firmware_ver, s.updated_at,
             CASE WHEN COUNT(b.chain_id) = 0 THEN NULL ELSE SUM(b.balance_usd) END AS total_usd,
             json_extract(s.features_json, '$.watchOnlyImport') AS imported,
             json_extract(s.features_json, '$.deviceVerified') AS verified
      FROM device_snapshot s
      LEFT JOIN balances b ON b.device_id = s.device_id
      GROUP BY s.device_id
      ORDER BY s.updated_at DESC
    `).all() as Array<{ device_id: string; label: string; firmware_ver: string; updated_at: number; total_usd: number | null; imported: number | null; verified: number | null }>
    return rows.map(r => ({
      deviceId: r.device_id, label: r.label, firmwareVer: r.firmware_ver, updatedAt: r.updated_at, totalUsd: r.total_usd,
      ...(r.imported ? { imported: true, verified: !!r.verified } : {}),
    }))
  } catch (e: any) {
    console.warn('[db] getAllDeviceSnapshots failed:', e.message)
    return []
  }
}

export function deleteDeviceSnapshot(deviceId: string) {
  try {
    if (!db) return
    db.run('DELETE FROM device_snapshot WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM pin_history WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM cached_pubkeys WHERE device_id = ?', [deviceId])
    // Added accounts belong to the wallet: another KeepKey with the same one keeps them.
    db.run(`UPDATE tracked_accounts SET device_id = COALESCE((SELECT s.device_id FROM device_snapshot s
      JOIN settings t ON t.key = 'seed_eth_' || s.device_id AND lower(t.value) = tracked_accounts.seed LIMIT 1), device_id) WHERE device_id = ?`, [deviceId])
    db.run('DELETE FROM tracked_accounts WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM balances WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM reports WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM api_log WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM swap_history WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM addressbook WHERE device_id = ?', [deviceId])
    db.run('DELETE FROM addressbook_tx WHERE device_id = ?', [deviceId])
    if (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='vault_addressbook'").get()) db.run('DELETE FROM vault_addressbook WHERE device_id = ?', [deviceId])
    const safeSettingsPrefix = `safe_multisig_v1:${deviceId}:`
    db.run('DELETE FROM settings WHERE substr(key,1,?) = ?', [safeSettingsPrefix.length, safeSettingsPrefix])
    db.run('DELETE FROM signed_tx_review WHERE device_id = ?', [deviceId])
    // Ledger rows are keyed by device id or by a wallet id that starts with it ("<id>:...").
    const owned = `(device_id = ?1 OR substr(device_id, 1, length(?1) + 1) = ?1 || ':')`
    db.run(`DELETE FROM postings WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE ${owned})`, [deviceId])
    db.run(`DELETE FROM journal_entries WHERE ${owned}`, [deviceId])
    db.run(`DELETE FROM ledger_accounts WHERE ${owned}`, [deviceId])
    db.run(`DELETE FROM ledger_checkpoints WHERE ${owned}`, [deviceId])
    // NFT tables are created on first use (nfts.ts initNftTables). Images are shared by
    // id: drop only those no remaining NFT card points at.
    if (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='nfts'").get()) {
      db.run('DELETE FROM nfts WHERE device_id = ?', [deviceId])
      db.run('DELETE FROM nft_scans WHERE device_id = ?', [deviceId])
      db.run("DELETE FROM nft_images WHERE image_id NOT IN (SELECT json_extract(card_json, '$.imageId') FROM nfts WHERE json_extract(card_json, '$.imageId') IS NOT NULL)")
    }
  } catch (e: any) {
    console.warn('[db] deleteDeviceSnapshot failed:', e.message)
  }
}

/** Imported watch-only wallet (no device): synthetic snapshot + its Bitcoin key row, in one transaction. */
export function saveImportedWatchOnlyWallet(w: { id: string; label: string; featuresJson: string; masterFp: string | null; path: string; key: string; scriptType: string }) {
  if (!db) throw new Error('Database unavailable')
  const d = db
  d.transaction(() => {
    const existing = d.query('SELECT label FROM device_snapshot WHERE device_id = ?').get(w.id) as { label: string } | null
    if (existing) throw new Error(`This key is already imported as "${existing.label}"`)
    d.run('INSERT INTO device_snapshot (device_id, label, firmware_ver, features_json, updated_at, master_fp) VALUES (?, ?, ?, ?, ?, ?)',
      [w.id, w.label, '', w.featuresJson, Date.now(), w.masterFp])
    d.run(`INSERT INTO cached_pubkeys (device_id, chain_id, path, xpub, address, script_type, balance, balance_usd, updated_at) VALUES (?, 'bitcoin', ?, ?, '', ?, '0', 0, ?)`,
      [w.id, w.path, w.key, w.scriptType, Date.now()])
  })()
}

/** A connected KeepKey returned the imported account xpub at its path. masterFp null keeps the stored one. */
export function setImportedWalletVerified(deviceId: string, masterFp: string | null) {
  try {
    if (!db) return
    db.run(`UPDATE device_snapshot SET features_json = json_set(features_json, '$.deviceVerified', json('true')), master_fp = COALESCE(?, master_fp)
            WHERE device_id = ? AND json_extract(features_json, '$.watchOnlyImport')`, [masterFp, deviceId])
  } catch (e: any) {
    console.warn('[db] setImportedWalletVerified failed:', e.message)
  }
}

// ── Emulator Wallet Metadata ────────────────────────────────────────

export interface EmulatorWalletMeta {
  name: string
  label: string
  deviceId: string
  firmwareVersion: string
  channel: string
  updatedAt: number
  totalUsd: number
  /** First Ethereum account, from the address cache; '' until the wallet has connected. */
  ethAddress: string
}

export function saveEmulatorWalletMeta(name: string, label: string, deviceId: string, firmwareVersion: string, channel: string) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO emulator_wallet (name, label, device_id, firmware_version, channel, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [name, label, deviceId, firmwareVersion, channel, Date.now()]
    )
  } catch (e: any) {
    console.warn('[db] saveEmulatorWalletMeta failed:', e.message)
  }
}

export function getAllEmulatorWalletMeta(): EmulatorWalletMeta[] {
  try {
    if (!db) return []
    const rows = db.query(`
      SELECT w.name, w.label, w.device_id, w.firmware_version, w.channel, w.updated_at,
             COALESCE(SUM(b.balance_usd), 0) AS total_usd,
             COALESCE((SELECT p.address FROM cached_pubkeys p WHERE p.device_id = w.device_id
                       AND p.chain_id = 'ethereum' AND p.path = 'm/44''/60''/0''/0/0' LIMIT 1), '') AS eth_address
      FROM emulator_wallet w
      LEFT JOIN balances b ON b.device_id = w.device_id
      GROUP BY w.name
    `).all() as Array<{ name: string; label: string; device_id: string; firmware_version: string; channel: string; updated_at: number; total_usd: number; eth_address: string }>
    return rows.map(r => ({
      name: r.name,
      label: r.label,
      deviceId: r.device_id,
      firmwareVersion: r.firmware_version,
      channel: r.channel,
      updatedAt: r.updated_at,
      totalUsd: r.total_usd,
      ethAddress: r.eth_address,
    }))
  } catch (e: any) {
    console.warn('[db] getAllEmulatorWalletMeta failed:', e.message)
    return []
  }
}

export function deleteEmulatorWalletMeta(name: string) {
  try {
    if (!db) return
    db.run('DELETE FROM emulator_wallet WHERE name = ?', [name])
  } catch (e: any) {
    console.warn('[db] deleteEmulatorWalletMeta failed:', e.message)
  }
}

// ── Cached Pubkeys (watch-only address cache) ───────────────────────

export function saveCachedPubkey(deviceId: string, chainId: string, path: string, xpub: string, address: string, scriptType: string, balance?: string, balanceUsd?: number, force?: boolean) {
  try {
    if (!db) return
    if (force) {
      db.run(
        `INSERT INTO cached_pubkeys (device_id, chain_id, path, xpub, address, script_type, balance, balance_usd, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, chain_id, path, script_type) DO UPDATE SET
           xpub        = excluded.xpub,
           address     = CASE WHEN excluded.address != '' THEN excluded.address ELSE address END,
           script_type = excluded.script_type,
           balance     = excluded.balance,
           balance_usd = excluded.balance_usd,
           updated_at  = excluded.updated_at`,
        [deviceId, chainId, path || '', xpub || '', address || '', scriptType || '', balance || '0', balanceUsd ?? 0, Date.now()]
      )
    } else {
      db.run(
        `INSERT INTO cached_pubkeys (device_id, chain_id, path, xpub, address, script_type, balance, balance_usd, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, chain_id, path, script_type) DO UPDATE SET
           xpub        = excluded.xpub,
           address     = CASE WHEN excluded.address != '' THEN excluded.address ELSE address END,
           script_type = excluded.script_type,
           balance     = CASE WHEN CAST(excluded.balance_usd AS REAL) > 0 THEN excluded.balance     ELSE balance     END,
           balance_usd = CASE WHEN CAST(excluded.balance_usd AS REAL) > 0 THEN excluded.balance_usd ELSE balance_usd END,
           updated_at  = CASE WHEN CAST(excluded.balance_usd AS REAL) > 0 THEN excluded.updated_at  ELSE updated_at  END`,
        [deviceId, chainId, path || '', xpub || '', address || '', scriptType || '', balance || '0', balanceUsd ?? 0, Date.now()]
      )
    }
  } catch (e: any) {
    console.warn('[db] saveCachedPubkey failed:', e.message)
  }
}

export function getCachedPubkeys(deviceId: string): Array<{ chainId: string; path: string; xpub: string; address: string; scriptType: string; balance: string; balanceUsd: number }> {
  try {
    if (!db) return []
    const rows = db.query(
      'SELECT chain_id, path, xpub, address, script_type, balance, balance_usd FROM cached_pubkeys WHERE device_id = ?'
    ).all(deviceId) as Array<{ chain_id: string; path: string; xpub: string; address: string; script_type: string; balance: string; balance_usd: number }>
    return rows.map(r => ({ chainId: r.chain_id, path: r.path, xpub: r.xpub, address: r.address, scriptType: r.script_type, balance: r.balance || '0', balanceUsd: r.balance_usd || 0 }))
  } catch (e: any) {
    console.warn('[db] getCachedPubkeys failed:', e.message)
    return []
  }
}

/** The accounts the user added to a coin, oldest first. Never call it for a hidden wallet. */
export function getTrackedAccounts(seed: string, chainId: string): Array<{ path: string; address: string }> {
  if (!db) return []
  return db.query('SELECT path, address FROM tracked_accounts WHERE seed = ? AND chain_id = ? ORDER BY added_at, rowid')
    .all(seed.toLowerCase(), chainId) as Array<{ path: string; address: string }>
}

export function anyTrackedAccount(chainId: string): boolean {
  return !!db?.query('SELECT 1 FROM tracked_accounts WHERE chain_id = ? LIMIT 1').get(chainId)
}

/** Throws when it cannot be saved: an account must not look added and be gone after a restart. */
export function saveTrackedAccount(seed: string, deviceId: string, chainId: string, path: string, address: string): void {
  if (!db) throw new Error('The account could not be saved: the database is not open')
  db.run('INSERT INTO tracked_accounts (seed, chain_id, path, address, device_id, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(seed, chain_id, path) DO NOTHING',
    [seed.toLowerCase(), chainId, path, address, deviceId, Date.now()])
}

export function removeTrackedAccount(seed: string, chainId: string, path: string): void {
  if (!db) throw new Error('The account could not be removed: the database is not open')
  const account = [seed.toLowerCase(), chainId, path]
  // The saved address too, or a refresh with the KeepKey locked would go on counting it.
  db.run('DELETE FROM cached_pubkeys WHERE chain_id = ?2 AND address = (SELECT address FROM tracked_accounts WHERE seed = ?1 AND chain_id = ?2 AND path = ?3)', account)
  db.run('DELETE FROM tracked_accounts WHERE seed = ? AND chain_id = ? AND path = ?', account)
}

/** Clear all cached pubkeys for a device (e.g. when passphrase changes the seed). */
export function clearCachedPubkeys(deviceId: string) {
  try {
    if (!db) return
    db.run('DELETE FROM cached_pubkeys WHERE device_id = ?', [deviceId])
    // The master fingerprint belongs to the same seed; a wiped and re-seeded KeepKey keeps its device_id.
    db.run('UPDATE device_snapshot SET master_fp = NULL WHERE device_id = ?', [deviceId])
    console.log(`[db] Cleared cached pubkeys for device ${deviceId}`)
  } catch (e: any) {
    console.warn('[db] clearCachedPubkeys failed:', e.message)
  }
}

// ── Reports ──────────────────────────────────────────────────────────

const MAX_REPORTS = 50

export function saveReport(deviceId: string, id: string, chain: string, lod: number, totalUsd: number, status: string, dataJson: string, error?: string) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO reports (id, device_id, created_at, chain, lod, total_usd, status, error, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, deviceId, Date.now(), chain, lod, totalUsd, status, error || null, dataJson]
    )
    // Prune old reports beyond MAX_REPORTS per device
    try {
      db.run(
        `DELETE FROM reports WHERE device_id = ? AND id NOT IN (
          SELECT id FROM reports WHERE device_id = ? ORDER BY created_at DESC LIMIT ?
        )`,
        [deviceId, deviceId, MAX_REPORTS]
      )
    } catch { /* pruning is best-effort */ }
  } catch (e: any) {
    console.warn('[db] saveReport failed:', e.message)
  }
}

export function getReportsList(deviceId: string, limit = 20): ReportMeta[] {
  try {
    if (!db) return []
    const rows = db.query(
      'SELECT id, created_at, chain, lod, total_usd, status, error FROM reports WHERE device_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(deviceId, limit) as Array<{ id: string; created_at: number; chain: string; lod: number; total_usd: number; status: string; error: string | null }>
    return rows.map(r => ({
      id: r.id,
      createdAt: r.created_at,
      chain: r.chain,
      totalUsd: r.total_usd,
      status: r.status as ReportMeta['status'],
      error: r.error || undefined,
    }))
  } catch (e: any) {
    console.warn('[db] getReportsList failed:', e.message)
    return []
  }
}

export function getReportById(id: string, deviceId?: string): { meta: ReportMeta; data: ReportData } | null {
  try {
    if (!db) return null
    const query = deviceId
      ? 'SELECT id, created_at, chain, lod, total_usd, status, error, data_json FROM reports WHERE id = ? AND device_id = ?'
      : 'SELECT id, created_at, chain, lod, total_usd, status, error, data_json FROM reports WHERE id = ?'
    const params = deviceId ? [id, deviceId] : [id]
    const row = db.query(query).get(...params) as { id: string; created_at: number; chain: string; lod: number; total_usd: number; status: string; error: string | null; data_json: string } | null
    if (!row) return null
    const meta: ReportMeta = {
      id: row.id,
      createdAt: row.created_at,
      chain: row.chain,
      totalUsd: row.total_usd,
      status: row.status as ReportMeta['status'],
      error: row.error || undefined,
    }
    let data: ReportData
    try {
      data = JSON.parse(row.data_json)
    } catch {
      console.warn(`[db] Report ${id} has corrupted JSON data`)
      return { meta: { ...meta, status: 'error', error: 'Report data corrupted' }, data: { title: 'Corrupted Report', subtitle: '', generatedDate: '', sections: [] } }
    }
    return { meta, data }
  } catch (e: any) {
    console.warn('[db] getReportById failed:', e.message)
    return null
  }
}

export function deleteReport(id: string, deviceId?: string) {
  try {
    if (!db) return
    if (deviceId) {
      db.run('DELETE FROM reports WHERE id = ? AND device_id = ?', [id, deviceId])
    } else {
      db.run('DELETE FROM reports WHERE id = ?', [id])
    }
  } catch (e: any) {
    console.warn('[db] deleteReport failed:', e.message)
  }
}

export function reportExists(id: string): boolean {
  try {
    if (!db) return false
    const row = db.query('SELECT 1 FROM reports WHERE id = ?').get(id)
    return !!row
  } catch {
    return false
  }
}

// ── Swap History ──────────────────────────────────────────────────────

/** Insert a new swap history record (called when swap is first tracked) */
export function insertSwapHistory(record: SwapHistoryRecord) {
  try {
    if (!db) return
    db.run(
      `INSERT OR REPLACE INTO swap_history
        (id, device_id, wallet_id, txid, from_asset, to_asset, from_symbol, to_symbol, from_chain_id, to_chain_id,
         from_caip, to_caip, from_amount, quoted_output, minimum_output, received_output, slippage_bps, fee_bps,
         fee_outbound, integration, swapper, memo, inbound_address, router, status, outbound_txid,
         error, created_at, updated_at, completed_at, estimated_time_secs, actual_time_secs, approval_txid,
         relay_request_id, tracking_context)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id, record.deviceId || null, record.walletId || null, record.txid, record.fromAsset, record.toAsset,
        record.fromSymbol, record.toSymbol, record.fromChainId, record.toChainId,
        record.fromCaip || null, record.toCaip || null,
        record.fromAmount, record.quotedOutput, record.minimumOutput,
        record.receivedOutput || null,
        record.slippageBps, record.feeBps, record.feeOutbound,
        record.integration, record.swapper || null, record.memo, record.inboundAddress,
        record.router || null, record.status, record.outboundTxid || null,
        record.error || null, record.createdAt, record.updatedAt,
        record.completedAt || null, record.estimatedTimeSeconds,
        record.actualTimeSeconds || null, record.approvalTxid || null,
        record.relayRequestId || null,
        record.trackingContext ? JSON.stringify(record.trackingContext) : null,
      ]
    )
  } catch (e: any) {
    console.warn('[db] insertSwapHistory failed:', e.message)
  }
}

/** Update swap status and related fields (called on every status change).
 *
 *  Field semantics:
 *  - Truthy values UPDATE the column.
 *  - `null` values explicitly CLEAR the column (UPDATE … SET col = NULL).
 *  - `undefined` (or field absent) leaves the column unchanged.
 *  This three-state distinction matters for `swapper` — once the tracker has
 *  identified a swap as native-vault (mayachain/thorchain) it needs to wipe
 *  any stale "thorchain" value Pioneer wrote earlier; an undefined-skip
 *  pattern would silently fail and leave the badge mis-rendering.
 */
export function updateSwapHistoryStatus(
  txid: string,
  status: SwapTrackingStatus,
  extra?: {
    deviceId?: string
    walletId?: string
    outboundTxid?: string | null
    outboundChainId?: string | null
    refundReason?: string | null
    error?: string
    receivedOutput?: string
    swapper?: string | null
    completedAt?: number
    actualTimeSeconds?: number
    nearTxHash?: string
    inboundBlockNumber?: number
    inboundBlockHash?: string
    inboundGasUsed?: string
    inboundEffectiveGasPrice?: string
    inboundConfirmedAt?: number
    errorActionable?: string
    errorElapsedMinutes?: number
    payouts?: SwapHistoryRecord['payouts']
  }
) {
  try {
    if (!db) return
    const now = Date.now()
    const isFinal = status === 'completed' || status === 'failed' || status === 'refunded'

    // Build SET clauses and params together to prevent misalignment
    const setClauses: Array<{ col: string; value: any; sql?: string }> = [
      { col: 'status', value: status },
      { col: 'updated_at', value: now },
    ]

    // Three-state writers: truthy → set, null → clear, undefined → skip.
    const writeNullable = (col: string, val: string | null | undefined) => {
      if (val === undefined) return
      setClauses.push({ col, value: val ?? null })
    }
    writeNullable('outbound_txid', extra?.outboundTxid)
    writeNullable('outbound_chain_id', extra?.outboundChainId)
    writeNullable('refund_reason', extra?.refundReason)
    writeNullable('swapper', extra?.swapper)
    if (extra?.nearTxHash) setClauses.push({ col: 'near_tx_hash', value: extra.nearTxHash })
    if (extra?.error) setClauses.push({ col: 'error', value: extra.error })
    if (extra?.receivedOutput) setClauses.push({ col: 'received_output', value: extra.receivedOutput })
    if (extra?.payouts?.length) setClauses.push({ col: 'payouts_json', value: JSON.stringify(extra.payouts) })
    // Inbound block + timing + structured-error fields — only written when the
    // poll actually carries them (undefined → column unchanged), so a later
    // rescan that drops blockHash can't null out a value an earlier poll set.
    if (extra?.inboundBlockNumber !== undefined) setClauses.push({ col: 'inbound_block_number', value: extra.inboundBlockNumber })
    if (extra?.inboundBlockHash) setClauses.push({ col: 'inbound_block_hash', value: extra.inboundBlockHash })
    if (extra?.inboundGasUsed) setClauses.push({ col: 'inbound_gas_used', value: extra.inboundGasUsed })
    if (extra?.inboundEffectiveGasPrice) setClauses.push({ col: 'inbound_effective_gas_price', value: extra.inboundEffectiveGasPrice })
    if (extra?.inboundConfirmedAt !== undefined) setClauses.push({ col: 'inbound_confirmed_at', value: extra.inboundConfirmedAt })
    if (extra?.errorActionable) setClauses.push({ col: 'error_actionable', value: extra.errorActionable })
    if (extra?.errorElapsedMinutes !== undefined) setClauses.push({ col: 'error_elapsed_minutes', value: extra.errorElapsedMinutes })
    if (isFinal) {
      const completedAt = extra?.completedAt || now
      setClauses.push({ col: 'completed_at', value: completedAt })
      if (extra?.actualTimeSeconds !== undefined) {
        setClauses.push({ col: 'actual_time_secs', value: extra.actualTimeSeconds })
      } else if (status === 'completed' || status === 'refunded') {
        // Settlement paths (NEAR, Midgard, THORNode) finish a swap without a
        // duration; derive it from the row's own start, keeping one already
        // stored. A row that already has completed_at (stored before every path
        // kept a duration) uses it, not this later refresh: SET expressions read
        // the row as it was. Not for 'failed': a stale-pending timeout is not a duration.
        setClauses.push({ col: 'actual_time_secs', value: completedAt,
          sql: 'actual_time_secs = COALESCE(actual_time_secs, MAX(0, CAST(ROUND((COALESCE(completed_at, ?) - created_at) / 1000.0) AS INTEGER)))' })
      }
    }

    const where = extra?.walletId ? 'txid = ? AND wallet_id = ?' : extra?.deviceId ? 'txid = ? AND device_id = ?' : 'txid = ?'
    const params = extra?.walletId
      ? [...setClauses.map(c => c.value), txid, extra.walletId]
      : extra?.deviceId
        ? [...setClauses.map(c => c.value), txid, extra.deviceId]
        : [...setClauses.map(c => c.value), txid]
    const sql = `UPDATE swap_history SET ${setClauses.map(c => c.sql ?? `${c.col} = ?`).join(', ')} WHERE ${where}`

    db.run(sql, params)
  } catch (e: any) {
    console.warn('[db] updateSwapHistoryStatus failed:', e.message)
  }
}

/** Query swap history with optional filters */
export function getSwapHistory(filter?: SwapHistoryFilter): SwapHistoryRecord[] {
  try {
    if (!db) return []

    let sql = `SELECT * FROM swap_history WHERE 1=1`
    const params: any[] = []

    if (filter?.status && filter.status !== 'all') {
      sql += ` AND status = ?`
      params.push(filter.status)
    }
    if (filter?.deviceId) {
      sql += ` AND device_id = ?`
      params.push(filter.deviceId)
    }
    if (filter?.walletId) {
      sql += ` AND wallet_id = ?`
      params.push(filter.walletId)
    }
    if (filter?.fromDate) {
      sql += ` AND created_at >= ?`
      params.push(filter.fromDate)
    }
    if (filter?.toDate) {
      sql += ` AND created_at <= ?`
      params.push(filter.toDate)
    }
    if (filter?.asset) {
      sql += ` AND (from_symbol LIKE ? ESCAPE '\\' OR to_symbol LIKE ? ESCAPE '\\' OR from_asset LIKE ? ESCAPE '\\' OR to_asset LIKE ? ESCAPE '\\')`
      const escaped = filter.asset.replace(/[\\%_]/g, c => '\\' + c)
      const q = `%${escaped}%`
      params.push(q, q, q, q)
    }

    sql += ` ORDER BY created_at DESC`

    const limit = filter?.limit || 100
    const offset = filter?.offset || 0
    sql += ` LIMIT ? OFFSET ?`
    params.push(limit, offset)

    const rows = db.query(sql).all(...params) as any[]
    return rows.map(mapSwapRow)
  } catch (e: any) {
    console.warn('[db] getSwapHistory failed:', e.message)
    return []
  }
}

/** Get a single swap history record by txid */
export function getSwapHistoryByTxid(txid: string, deviceId?: string, walletId?: string): SwapHistoryRecord | null {
  try {
    if (!db) return null
    const row = walletId
      ? db.query('SELECT * FROM swap_history WHERE txid = ? AND wallet_id = ?').get(txid, walletId) as any
      : deviceId
      ? db.query('SELECT * FROM swap_history WHERE txid = ? AND device_id = ?').get(txid, deviceId) as any
      : db.query('SELECT * FROM swap_history WHERE txid = ?').get(txid) as any
    return row ? mapSwapRow(row) : null
  } catch (e: any) {
    console.warn('[db] getSwapHistoryByTxid failed:', e.message)
    return null
  }
}

/** Get aggregate stats for swap history */
export function getSwapHistoryStats(deviceId?: string, walletId?: string): SwapHistoryStats {
  try {
    if (!db) return { totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 }
    const whereSql = walletId ? 'WHERE wallet_id = ?' : deviceId ? 'WHERE device_id = ?' : ''
    const args = walletId ? [walletId] : deviceId ? [deviceId] : []
    const row = db.query(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END) as refunded,
        SUM(CASE WHEN status NOT IN ('completed', 'failed', 'refunded') THEN 1 ELSE 0 END) as pending
      FROM swap_history
      ${whereSql}
    `).get(...args) as any
    return {
      totalSwaps: row?.total || 0,
      completed: row?.completed || 0,
      failed: row?.failed || 0,
      refunded: row?.refunded || 0,
      pending: row?.pending || 0,
    }
  } catch (e: any) {
    console.warn('[db] getSwapHistoryStats failed:', e.message)
    return { totalSwaps: 0, completed: 0, failed: 0, refunded: 0, pending: 0 }
  }
}

/** A built-in chain's native coin reads as the chain's symbol; rows saved before
 *  V16 stored discovery's "BASE"/"ARB"/"OP" for L2 ETH. */
const nativeSymbol = (caip: string | null) => caip && /\/slip44:/.test(caip)
  ? CHAINS.find(c => c.caip.toLowerCase() === caip.toLowerCase())?.symbol : undefined

// A stored JSON column that cannot be read is dropped for that row only. Throwing here would make getSwapHistory return
// nothing, which empties the whole swap history and stops the tracker from resuming pending swaps (audit v6 H9).
// The history is polled, so each bad column is reported once per run, with a shortened txid like the tracker's logs.
const reportedSwapColumns = new Set<string>()
function warnSwapColumn(row: any, column: string, problem: string) {
  const key = `${row.txid}:${column}`
  if (reportedSwapColumns.has(key)) return
  reportedSwapColumns.add(key)
  console.warn(`[db] swap_history ${String(row.txid).slice(0, 10)}: ${problem} ${column}, ignored`)
}

function storedJson(row: any, column: string): unknown {
  const raw = row[column]
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    warnSwapColumn(row, column, 'unreadable')
    return undefined
  }
}

const isText = (value: unknown): value is string => typeof value === 'string'

/** Payouts as the UI and settlement check use them; entries without a txid, amount and asset are dropped. */
function storedPayouts(row: any): SwapHistoryRecord['payouts'] {
  const value = storedJson(row, 'payouts_json')
  if (value === undefined) return undefined
  const payouts = Array.isArray(value)
    ? value.filter(p => p && typeof p === 'object' && isText(p.txid) && isText(p.amount) && isText(p.asset) && (p.address === undefined || isText(p.address)))
    : []
  if (!Array.isArray(value) || payouts.length !== value.length) warnSwapColumn(row, 'payouts_json', 'malformed entries in')
  return payouts.length ? payouts : undefined
}

const isPlainObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Tracking context needs its two addresses, or it is treated as absent, like a legacy row. Optional fields of the wrong
 *  type are dropped, so a string "false" can never read as a Relay solver deposit. */
function storedTrackingContext(row: any): SwapHistoryRecord['trackingContext'] {
  const value = storedJson(row, 'tracking_context')
  if (value === undefined) return undefined
  if (!isPlainObject(value) || !isText(value.fromAddress) || !isText(value.toAddress)) {
    warnSwapColumn(row, 'tracking_context', 'malformed')
    return undefined
  }
  const context: NonNullable<SwapHistoryRecord['trackingContext']> = { fromAddress: value.fromAddress, toAddress: value.toAddress }
  let dropped = false
  for (const [key, valid] of [
    ['fromAmountBaseUnits', isText],
    ['relaySolverDeposit', (v: unknown) => typeof v === 'boolean'],
    ['nearIntents', isPlainObject],
  ] as const) {
    if (value[key] === undefined) continue
    if (valid(value[key])) (context as any)[key] = value[key]
    else dropped = true
  }
  if (dropped) warnSwapColumn(row, 'tracking_context', 'malformed fields in')
  return context
}

/** Stored duration, or for completed/refunded rows written before every settlement
 *  path stored one, the same value derived from the row's own timestamps. */
function swapDurationSeconds(r: any): number | undefined {
  if (r.actual_time_secs !== null && r.actual_time_secs !== undefined) return r.actual_time_secs
  if ((r.status === 'completed' || r.status === 'refunded') && r.completed_at && r.created_at) {
    return Math.max(0, Math.round((r.completed_at - r.created_at) / 1000))
  }
  return undefined
}

function mapSwapRow(r: any): SwapHistoryRecord {
  return {
    id: r.id,
    deviceId: r.device_id || undefined,
    walletId: r.wallet_id || undefined,
    txid: r.txid,
    fromAsset: r.from_asset,
    toAsset: r.to_asset,
    fromSymbol: nativeSymbol(r.from_caip) ?? r.from_symbol,
    toSymbol: nativeSymbol(r.to_caip) ?? r.to_symbol,
    fromChainId: r.from_chain_id,
    toChainId: r.to_chain_id,
    fromCaip: r.from_caip || undefined,
    toCaip: r.to_caip || undefined,
    fromAmount: r.from_amount,
    quotedOutput: r.quoted_output,
    minimumOutput: r.minimum_output,
    receivedOutput: r.received_output || undefined,
    slippageBps: r.slippage_bps,
    feeBps: r.fee_bps,
    feeOutbound: r.fee_outbound,
    integration: r.integration,
    swapper: r.swapper || undefined,
    memo: r.memo,
    inboundAddress: r.inbound_address,
    router: r.router || undefined,
    status: r.status as SwapTrackingStatus,
    outboundTxid: r.outbound_txid || undefined,
    error: r.error || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    completedAt: r.completed_at || undefined,
    estimatedTimeSeconds: r.estimated_time_secs,
    actualTimeSeconds: swapDurationSeconds(r),
    approvalTxid: r.approval_txid || undefined,
    relayRequestId: r.relay_request_id || undefined,
    trackingContext: storedTrackingContext(r),
    outboundChainId: r.outbound_chain_id || undefined,
    refundReason: r.refund_reason || undefined,
    nearTxHash: r.near_tx_hash || undefined,
    inboundBlockNumber: r.inbound_block_number ?? undefined,
    inboundBlockHash: r.inbound_block_hash || undefined,
    inboundGasUsed: r.inbound_gas_used || undefined,
    inboundEffectiveGasPrice: r.inbound_effective_gas_price || undefined,
    inboundConfirmedAt: r.inbound_confirmed_at ?? undefined,
    errorActionable: r.error_actionable || undefined,
    errorElapsedMinutes: r.error_elapsed_minutes ?? undefined,
    payouts: storedPayouts(r),
  }
}

/** Backfill the Relay request id on an existing row (called when refreshSwap
 *  resolves it lazily via api.relay.link for a legacy swap). */
export function setSwapRelayRequestId(txid: string, relayRequestId: string, deviceId?: string, walletId?: string) {
  try {
    if (!db) return
    if (walletId) db.run('UPDATE swap_history SET relay_request_id = ? WHERE txid = ? AND wallet_id = ?', [relayRequestId, txid, walletId])
    else if (deviceId) db.run('UPDATE swap_history SET relay_request_id = ? WHERE txid = ? AND device_id = ?', [relayRequestId, txid, deviceId])
    else db.run('UPDATE swap_history SET relay_request_id = ? WHERE txid = ?', [relayRequestId, txid])
  } catch (e: any) {
    console.warn('[db] setSwapRelayRequestId failed:', e.message)
  }
}

// ── Address Book ────────────────────────────────────────────────────
// Unified, top-level contact + own-wallet book. Identity = (wallet_id,
// network_id, address). All write paths normalize the address (EVM lowercased)
// so a checksummed paste and a lowercase paste never create duplicate rows.

/** Normalize an address for storage/dedupe. EVM is case-insensitive and must be
 *  lowercased; every other family is case-sensitive and stored verbatim. */
export function normalizeAddress(address: string, chainFamily: string): string {
  return chainFamily === 'evm' ? address.trim().toLowerCase() : address
}

function mapAddressBookRow(r: any): AddressBookEntry {
  return {
    id: r.id,
    walletId: r.wallet_id,
    deviceId: r.device_id,
    kind: r.kind as AddressBookKind,
    networkId: r.network_id,
    chainId: r.chain_id,
    address: r.address,
    label: r.label || undefined,
    ensName: r.ens_name || undefined,
    isEns: r.ens_name ? true : undefined,
    derivationPath: r.derivation_path || undefined,
    scriptType: r.script_type || undefined,
    addressIndex: r.address_index ?? undefined,
    firstSeenTxid: r.first_seen_txid || undefined,
    note: r.note || undefined,
    savedAt: r.saved_at ?? undefined,
    cosigner: r.cosigner ? true : undefined,
    lastUsedAt: r.last_used_at ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function mapAddressBookTxRow(r: any): AddressBookTx {
  return {
    id: r.id,
    entryId: r.entry_id,
    txid: r.txid,
    fromAddress: r.from_address || undefined,
    caip: r.caip,
    symbol: r.symbol || undefined,
    amount: r.amount || undefined,
    broadcastAt: r.broadcast_at,
  }
}

export interface OwnAddressSeed {
  address: string
  networkId: string
  chainId: string
  chainFamily: string
  symbol: string
  label: string
  derivationPath?: string
  scriptType?: string
  addressIndex?: number
  /** An older seeded default; an entry still carrying it gets the new label. */
  replacesLabel?: string
}

/** Idempotently mirror connected-wallet addresses as kind='own' entries (R2).
 *  INSERT OR IGNORE on the dedupe key, so a user-renamed own entry is never
 *  clobbered by a later re-sync. Returns the number of NEW rows inserted. */
export function syncOwnAddressBook(
  scope: { deviceId: string; walletId: string },
  seeds: OwnAddressSeed[],
): number {
  try {
    if (!db || seeds.length === 0) return 0
    const now = Date.now()
    const stmt = db.query(
      `INSERT OR IGNORE INTO addressbook
         (id, wallet_id, device_id, kind, network_id, chain_id, address, label,
          derivation_path, script_type, address_index, created_at, updated_at)
       VALUES (?, ?, ?, 'own', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const relabel = db.query(
      `UPDATE addressbook SET label = ?, script_type = COALESCE(script_type, ?)
       WHERE kind = 'own' AND wallet_id = ? AND network_id = ? AND address = ? AND label = ?`,
    )
    let inserted = 0
    const tx = db.transaction(() => {
      for (const s of seeds) {
        const addr = normalizeAddress(s.address, s.chainFamily)
        const res = stmt.run(
          crypto.randomUUID(), scope.walletId, scope.deviceId, s.networkId, s.chainId, addr,
          s.label, s.derivationPath ?? null, s.scriptType ?? null, s.addressIndex ?? null, now, now,
        )
        if ((res as any)?.changes) inserted++
        else if (s.replacesLabel) relabel.run(s.label, s.scriptType ?? null, scope.walletId, s.networkId, addr, s.replacesLabel)
      }
    })
    tx()
    return inserted
  } catch (e: any) {
    console.warn('[db] syncOwnAddressBook failed:', e.message)
    return 0
  }
}

/** Record a manual outbound (R3/R7): anchor the recipient entry + append a history
 *  row. Auto-created external rows are left with saved_at=null (history-only) — they
 *  do NOT enter the visible book until the user explicitly saves them (R4 opt-in).
 *  `unsaved` is true when the recipient is not yet a saved contact, driving the
 *  post-send "save this address?" dialog. */
export function recordOutbound(args: {
  walletId: string; deviceId: string
  toAddress: string; networkId: string; chainId: string; chainFamily: string
  fromAddress?: string | null; caip: string; symbol?: string | null; amount?: string | null; txid: string
}): { entryId: string; isNew: boolean; unsaved: boolean } | null {
  try {
    const database = db
    if (!database) return null
    const addr = normalizeAddress(args.toAddress, args.chainFamily)
    const from = args.fromAddress ? normalizeAddress(args.fromAddress, args.chainFamily) : null
    const now = Date.now()
    let entryId = ''
    let isNew = false
    let unsaved = true
    const tx = database.transaction(() => {
      const existing = database.query(
        'SELECT id, saved_at FROM addressbook WHERE wallet_id = ? AND network_id = ? AND address = ?',
      ).get(args.walletId, args.networkId, addr) as { id: string; saved_at: number | null } | null
      if (existing) {
        entryId = existing.id
        unsaved = existing.saved_at == null
        database.run('UPDATE addressbook SET updated_at = ? WHERE id = ?', [now, entryId])
      } else {
        entryId = crypto.randomUUID()
        isNew = true
        database.run(
          `INSERT INTO addressbook
             (id, wallet_id, device_id, kind, network_id, chain_id, address, first_seen_txid, created_at, updated_at)
           VALUES (?, ?, ?, 'external', ?, ?, ?, ?, ?, ?)`,
          [entryId, args.walletId, args.deviceId, args.networkId, args.chainId, addr, args.txid, now, now],
        )
      }
      database.run(
        `INSERT INTO addressbook_tx
           (id, entry_id, wallet_id, device_id, txid, from_address, caip, symbol, amount, broadcast_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), entryId, args.walletId, args.deviceId, args.txid, from, args.caip,
         args.symbol ?? null, args.amount ?? null, now],
      )
    })
    tx()
    return { entryId, isNew, unsaved }
  } catch (e: any) {
    console.warn('[db] recordOutbound failed:', e.message)
    return null
  }
}

/** Public directory reads can span devices. Background label lookups are
 *  best-effort. Interactive callers report failures so users can retry. */
export function getAddressBookList(filter: AddressBookFilter, { reportFailure = false } = {}): AddressBookEntry[] {
  if (!db) {
    if (reportFailure) throw new Error('Could not read the address book')
    return []
  }
  try {
    // The Address Book is wallet-agnostic: own + external are readable without a
    // wallet scope (omit walletId for a global, cross-wallet listing).
    // last_used_at: the latest send to this entry from KeepKey Desktop's Send page.
    let sql = 'SELECT a.*, (SELECT MAX(t.broadcast_at) FROM addressbook_tx t WHERE t.entry_id = a.id) AS last_used_at FROM addressbook a WHERE 1=1'
    const params: any[] = []
    if (filter.walletId) { sql += ' AND wallet_id = ?'; params.push(filter.walletId) }
    if (filter.networkId) { sql += ' AND network_id = ?'; params.push(filter.networkId) }
    if (filter.chainId)   { sql += ' AND chain_id = ?';   params.push(filter.chainId) }
    if (filter.kind)      { sql += ' AND kind = ?';       params.push(filter.kind) }
    if (filter.savedOnly) { sql += ' AND saved_at IS NOT NULL' }
    if (filter.search) {
      sql += ` AND (label LIKE ? ESCAPE '\\' OR address LIKE ? ESCAPE '\\' OR ens_name LIKE ? ESCAPE '\\')`
      const q = `%${filter.search.replace(/[\\%_]/g, c => '\\' + c)}%`
      params.push(q, q, q)
    }
    sql += ' ORDER BY updated_at DESC LIMIT ? OFFSET ?'
    params.push(filter.limit ?? 1000, filter.offset ?? 0)
    return (db.query(sql).all(...params) as any[]).map(mapAddressBookRow)
  } catch (e: any) {
    console.warn('[db] getAddressBookList failed:', e.message)
    if (reportFailure) throw new Error('Could not read the address book')
    return []
  }
}

/** Match a recipient against the book for instant form-fill detection (R5). EXACT
 *  networkId equality (never family/prefix — fund safety). Returns the best match:
 *  own wallets first, then explicitly-saved contacts. History-only recipients
 *  (saved_at NULL) do NOT count as "known". If two devices have the same
 *  address, prefer the sender's own row to avoid claiming a device transfer. */
export function matchAddressBook(networkId: string, address: string, chainFamily: string, senderDeviceId?: string): AddressBookEntry | null {
  try {
    if (!db) return null
    const addr = normalizeAddress(address, chainFamily)
    const row = db.query(
      `SELECT * FROM addressbook
        WHERE network_id = ? AND address = ? AND (kind = 'own' OR saved_at IS NOT NULL)
        ORDER BY (kind = 'own') DESC, (kind = 'own' AND device_id = ?) DESC, saved_at DESC LIMIT 1`,
    ).get(networkId, addr, senderDeviceId ?? null) as any
    return row ? mapAddressBookRow(row) : null
  } catch (e: any) {
    console.warn('[db] matchAddressBook failed:', e.message)
    return null
  }
}

/** Is `address` one of this device's own addresses on `networkId`? Undefined
 *  when this computer cannot tell: no own entries for that network yet, or a
 *  UTXO chain, whose own entries are account xpubs that do not list every address. */
export function isOwnAddress(deviceId: string, networkId: string, address: string, chainFamily: string): boolean | undefined {
  try {
    if (!db) return undefined
    const rows = db.query(
      `SELECT address FROM addressbook WHERE kind = 'own' AND device_id = ? AND network_id = ?`,
    ).all(deviceId, networkId) as Array<{ address: string }>
    if (rows.length === 0) return undefined
    if (rows.some((r) => r.address === normalizeAddress(address, chainFamily))) return true
    return chainFamily === 'utxo' ? undefined : false
  } catch (e: any) {
    console.warn('[db] isOwnAddress failed:', e.message)
    return undefined
  }
}

/** Patch a label/note. Pass walletId to scope by wallet; omit (null) to act on the
 *  entry globally (the book is wallet-agnostic). Returns true if a row changed. */
export function updateAddressBookEntry(
  id: string, walletId: string | null, patch: { label?: string; note?: string; cosigner?: boolean },
): boolean {
  try {
    if (!db) return false
    const sets: string[] = []
    const params: any[] = []
    if (patch.label !== undefined) { sets.push('label = ?'); params.push(patch.label || null) }
    if (patch.note !== undefined)  { sets.push('note = ?');  params.push(patch.note || null) }
    // Toggling the flag alone does not reorder the book (lists sort by updated_at).
    if (sets.length) { sets.push('updated_at = ?'); params.push(Date.now()) }
    if (patch.cosigner !== undefined) { sets.push('cosigner = ?'); params.push(patch.cosigner ? 1 : 0) }
    if (sets.length === 0) return false
    let where = 'id = ?'; params.push(id)
    if (walletId) { where += ' AND wallet_id = ?'; params.push(walletId) }
    const res = db.run(`UPDATE addressbook SET ${sets.join(', ')} WHERE ${where}`, params)
    // A Safe owner is one address on every EVM chain: keep the flag the same on all its rows.
    if (patch.cosigner !== undefined) setEvmCosigner(id, patch.cosigner)
    return Boolean((res as any)?.changes)
  } catch (e: any) {
    console.warn('[db] updateAddressBookEntry failed:', e.message)
    return false
  }
}

/** Delete an entry + its history. Pass walletId to scope by wallet; omit (null) for
 *  a global delete (wallet-agnostic book). */
export function deleteAddressBookEntry(id: string, walletId: string | null): void {
  try {
    if (!db) return
    if (walletId) {
      db.run('DELETE FROM addressbook_tx WHERE entry_id = ? AND wallet_id = ?', [id, walletId])
      db.run('DELETE FROM addressbook WHERE id = ? AND wallet_id = ?', [id, walletId])
    } else {
      db.run('DELETE FROM addressbook_tx WHERE entry_id = ?', [id])
      db.run('DELETE FROM addressbook WHERE id = ?', [id])
    }
  } catch (e: any) {
    console.warn('[db] deleteAddressBookEntry failed:', e.message)
  }
}

/** Per-recipient outbound history (R7), newest first. Pass walletId to scope by
 *  wallet; omit (null) for the entry's full history regardless of wallet. */
export function getAddressBookHistory(entryId: string, walletId: string | null, limit = 100): AddressBookTx[] {
  try {
    if (!db) return []
    const sql = walletId
      ? 'SELECT * FROM addressbook_tx WHERE entry_id = ? AND wallet_id = ? ORDER BY broadcast_at DESC LIMIT ?'
      : 'SELECT * FROM addressbook_tx WHERE entry_id = ? ORDER BY broadcast_at DESC LIMIT ?'
    const args = walletId ? [entryId, walletId, limit] : [entryId, limit]
    const rows = db.query(sql).all(...args) as any[]
    return rows.map(mapAddressBookTxRow)
  } catch (e: any) {
    console.warn('[db] getAddressBookHistory failed:', e.message)
    return []
  }
}

/** Manually add (or relabel) an external contact. Upserts on the dedupe key so a
 *  re-add just updates the label. Returns the resulting row. */
/** One address is one Safe owner on every EVM chain — within the wallet that marked it. */
function setEvmCosigner(id: string, on: boolean) {
  db!.run(`UPDATE addressbook SET cosigner = ? WHERE network_id LIKE 'eip155:%'
             AND (address, wallet_id) = (SELECT address, wallet_id FROM addressbook WHERE id = ? AND network_id LIKE 'eip155:%')`, [on ? 1 : 0, id])
}

/** A new EVM row takes the flag its address already has on this wallet's other networks. */
function evmCosigner(address: string, networkId: string, walletId: string): number {
  if (!networkId.startsWith('eip155:')) return 0
  const row = db!.query(`SELECT MAX(cosigner) AS c FROM addressbook WHERE address = ? AND wallet_id = ? AND network_id LIKE 'eip155:%'`).get(address, walletId) as { c: number | null } | null
  return row?.c ? 1 : 0
}

export function addExternalEntry(args: {
  walletId: string; deviceId: string; networkId: string; chainId: string; chainFamily: string; address: string; label?: string | null
  cosigner?: boolean
  ensName?: string
}): AddressBookEntry | null {
  try {
    if (!db) return null
    if (args.chainFamily === 'evm' && isEnsName(args.address)) throw new Error('Resolve ENS before saving an address')
    const addr = normalizeAddress(args.address, args.chainFamily)
    const now = Date.now()
    const cosigner = args.cosigner === undefined ? null : args.cosigner ? 1 : 0
    const existing = db.query('SELECT id, label, ens_name FROM addressbook WHERE wallet_id = ? AND network_id = ? AND address = ?')
      .get(args.walletId, args.networkId, addr) as { id: string; label: string | null; ens_name: string | null } | null
    let id: string
    if (existing) {
      id = existing.id
      // Explicit save — confirm the contact (preserve the original save date if any).
      // A plain re-save (no cosigner given) keeps an existing co-signer flag; marking a
      // co-signer without a name keeps the name already saved.
      // An ENS save never replaces a name the user gave the contact: the ENS
      // name is only the fallback label. A label equal to the stored ENS name
      // was that fallback, so a newer ENS name may replace it.
      const ownLabel = existing.label && existing.label !== existing.ens_name ? existing.label : null
      const label = args.ensName
        ? args.label || ownLabel || args.ensName
        : existing.ens_name && args.label === undefined
          ? existing.label || existing.ens_name
          : cosigner !== null && !args.label ? existing.label : (args.label ?? null)
      db.run('UPDATE addressbook SET label = ?, ens_name = COALESCE(?, ens_name), saved_at = COALESCE(saved_at, ?), cosigner = COALESCE(?, cosigner), updated_at = ? WHERE id = ?', [label, args.ensName ?? null, now, cosigner, now, id])
    } else {
      id = crypto.randomUUID()
      db.run(
        `INSERT INTO addressbook
           (id, wallet_id, device_id, kind, network_id, chain_id, address, label, ens_name, saved_at, cosigner, created_at, updated_at)
         VALUES (?, ?, ?, 'external', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, args.walletId, args.deviceId, args.networkId, args.chainId, addr, args.label || args.ensName || null, args.ensName ?? null, now, cosigner ?? evmCosigner(addr, args.networkId, args.walletId), now, now],
      )
    }
    if (cosigner !== null) setEvmCosigner(id, cosigner === 1)
    const row = db.query('SELECT * FROM addressbook WHERE id = ?').get(id) as any
    return row ? mapAddressBookRow(row) : null
  } catch (e: any) {
    console.warn('[db] addExternalEntry failed:', e.message)
    return null
  }
}

/** Resolve an old name-as-address row without losing its outbound history.
 * If its canonical address already exists in the same wallet, merge into it. */
export function resolveStoredEnsContact(entry: AddressBookEntry, resolved: ResolvedEnsContact): boolean {
  const database = db
  if (!database || !isEnsName(entry.address) || !entry.networkId.startsWith('eip155:')) return false
  const address = normalizeAddress(resolved.address, 'evm')
  if (!isEnsName(resolved.ensName) || !/^0x[0-9a-f]{40}$/.test(address) || /^0x0{40}$/.test(address)) throw new Error('Invalid resolved ENS address')
  return database.transaction(() => {
    const old = database.query("SELECT * FROM addressbook WHERE id = ? AND kind = 'external' AND address = ?")
      .get(entry.id, entry.address) as any
    if (!old) return false
    const target = database.query('SELECT * FROM addressbook WHERE wallet_id = ? AND network_id = ? AND address = ? AND id != ?')
      .get(old.wallet_id, old.network_id, address, old.id) as any
    if (target?.kind === 'own') throw new Error('ENS resolves to an own-wallet address')
    if (target) {
      const note = target.note && old.note && target.note !== old.note ? `${target.note}\n${old.note}` : target.note || old.note
      database.run('UPDATE addressbook_tx SET entry_id = ? WHERE entry_id = ?', [target.id, old.id])
      database.run(`UPDATE addressbook SET label = ?, ens_name = ?, cosigner = MAX(cosigner, ?),
        saved_at = COALESCE(saved_at, ?), created_at = MIN(created_at, ?),
        first_seen_txid = COALESCE(first_seen_txid, ?), note = ?, updated_at = ? WHERE id = ?`,
        [resolved.ensName, resolved.ensName, old.cosigner, old.saved_at, old.created_at, old.first_seen_txid, note ?? null, Date.now(), target.id])
      database.run('DELETE FROM addressbook WHERE id = ?', [old.id])
    } else {
      database.run('UPDATE addressbook SET address = ?, label = ?, ens_name = ?, updated_at = ? WHERE id = ?',
        [address, resolved.ensName, resolved.ensName, Date.now(), old.id])
    }
    return true
  })()
}

/** device_id -> label, from device_snapshot (the registered/watch-only device list).
 *  Used to attribute each own address to the device it belongs to. */
export function getDeviceLabelMap(): Record<string, string> {
  try {
    if (!db) return {}
    const rows = db.query('SELECT device_id, label FROM device_snapshot').all() as any[]
    const map: Record<string, string> = {}
    for (const r of rows) if (r.label) map[r.device_id] = r.label
    return map
  } catch (e: any) {
    console.warn('[db] getDeviceLabelMap failed:', e.message)
    return {}
  }
}

/** Per-device cached addresses (the watch-only balance cache) for seeding own
 *  entries across ALL of the user's devices — not just the connected one. One
 *  primary address per chain per device; addresses are already persisted. */
export function getBalancesForOwnSeed(): Array<{ deviceId: string; chainId: string; address: string }> {
  try {
    if (!db) return []
    const rows = db.query(
      // Imported watch-only wallets ('wo:') are never "own": no KeepKey proved those keys.
      "SELECT device_id, chain_id, address FROM balances WHERE address != '' AND device_id != '' AND device_id != 'unknown' AND device_id NOT LIKE 'wo:%'",
    ).all() as any[]
    return rows.map(r => ({ deviceId: r.device_id, chainId: r.chain_id, address: r.address }))
  } catch (e: any) {
    console.warn('[db] getBalancesForOwnSeed failed:', e.message)
    return []
  }
}

// ── BIP-85 Seed Metadata ────────────────────────────────────────────

export function getBip85Seeds(fingerprint: string): Bip85SeedMeta[] {
  try {
    if (!db) { console.warn('[db] getBip85Seeds — db is null'); return [] }
    if (!fingerprint) return []
    const sql = 'SELECT wallet_fingerprint, word_count, derivation_index, derivation_path, label, created_at FROM bip85_seeds WHERE wallet_fingerprint = ? ORDER BY created_at DESC'
    const rows = db.query(sql).all(fingerprint) as Array<{
      wallet_fingerprint: string; word_count: number; derivation_index: number;
      derivation_path: string; label: string; created_at: number
    }>
    return rows.map(r => ({
      walletFingerprint: r.wallet_fingerprint,
      wordCount: r.word_count as 12 | 18 | 24,
      index: r.derivation_index,
      derivationPath: r.derivation_path,
      label: r.label,
      createdAt: r.created_at,
    }))
  } catch (e: any) {
    console.error('[db] getBip85Seeds FAILED:', e.message)
    return []
  }
}

export function saveBip85Seed(meta: Bip85SeedMeta): boolean {
  try {
    if (!db) { console.error('[db] saveBip85Seed — db is null, cannot save'); return false }
    if (!meta.walletFingerprint) return false
    db.run(
      `INSERT OR REPLACE INTO bip85_seeds (wallet_fingerprint, word_count, derivation_index, derivation_path, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [meta.walletFingerprint, meta.wordCount, meta.index, meta.derivationPath, meta.label, meta.createdAt]
    )
    // Verify the write
    const check = db.query(
      'SELECT COUNT(*) as count FROM bip85_seeds WHERE wallet_fingerprint = ? AND word_count = ? AND derivation_index = ?'
    ).get(meta.walletFingerprint, meta.wordCount, meta.index) as { count: number } | null
    return (check?.count ?? 0) > 0
  } catch (e: any) {
    console.error('[db] saveBip85Seed FAILED:', e.message, e.stack)
    return false
  }
}


export function deleteBip85Seed(wordCount: number, index: number, fingerprint: string) {
  try {
    if (!db) return
    if (!fingerprint) return
    db.run(
      'DELETE FROM bip85_seeds WHERE wallet_fingerprint = ? AND word_count = ? AND derivation_index = ?',
      [fingerprint, wordCount, index]
    )
  } catch (e: any) {
    console.warn('[db] deleteBip85Seed failed:', e.message)
  }
}
