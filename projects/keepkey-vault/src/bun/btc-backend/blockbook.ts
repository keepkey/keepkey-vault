/**
 * BlockbookBackend — self-host via a Trezor blockbook indexer (what Pioneer itself
 * speaks). Thin REST client over /api/v2. xpub-NATIVE: blockbook does the gap scan
 * and understands SLIP-132 (zpub/ypub) directly, so no descriptor/bs58check dance
 * like Core needs. Archival indexer → full history, balance, UTXO, fee, broadcast.
 *
 * Isolation: imports only types, never ../pioneer. Optional headers carry a
 * Cloudflare-Access service token for a gated public URL (e.g. btc-nodes.keepkey.info);
 * a tailnet/localhost blockbook needs none.
 */
import type { BtcBackend, BtcUtxo, BtcFeeRates, BtcHistoryTx } from './types'
import { utxoDiscoveryKey } from './types'
import { addressIndicesFromTokens, usedTokenListComplete } from './address-discovery'

export interface BlockbookConfig {
  url: string                          // base, no trailing slash — e.g. http://host:9130
  headers?: Record<string, string>     // optional CF-Access-Client-Id / -Secret
  timeoutMs?: number
}

const DEFAULT_TIMEOUT = 30_000

/** BIP32 purpose → scriptType, e.g. m/84'/… → p2wpkh. */
const PURPOSE_SCRIPT: Record<string, string> = { '44': 'p2pkh', '49': 'p2sh-p2wpkh', '84': 'p2wpkh', '86': 'p2tr' }
function scriptTypeFromPath(path?: string): string | undefined {
  const m = path?.match(/^m\/(\d+)'/)
  return m ? PURPOSE_SCRIPT[m[1]] : undefined
}

function base(cfg: BlockbookConfig): string {
  return cfg.url.replace(/\/+$/, '')
}

function addressesOf(row: any): string[] {
  return Array.isArray(row?.addresses) ? row.addresses.map(String).filter(Boolean) : []
}

function sumValues(rows: any[], predicate: (row: any) => boolean): number {
  return rows.reduce((sum, row) => sum + (predicate(row) ? (parseInt(row?.value, 10) || 0) : 0), 0)
}

/** Convert a Blockbook xpub transaction into the neutral history shape consumed
 * by Activity. `tokens` is Blockbook's complete list of addresses belonging to
 * the queried xpub, so input ownership can be determined without leaking data
 * to another service. */
export function normalizeBlockbookHistoryTx(tx: any, ownAddresses: Set<string>): BtcHistoryTx | null {
  const txid = String(tx?.txid || '').trim()
  if (!txid) return null
  const vin: unknown[] = Array.isArray(tx?.vin) ? tx.vin : []
  const vout: unknown[] = Array.isArray(tx?.vout) ? tx.vout : []
  const isOwn = (row: any) => row?.isOwn === true || addressesOf(row).some(address => ownAddresses.has(address))
  const ownIn = sumValues(vin, isOwn)
  const ownOut = sumValues(vout, isOwn)
  const sent = ownIn > ownOut
  const externalInputs = vin.filter(row => !isOwn(row)).flatMap(addressesOf)
  const ownInputs = vin.filter(isOwn).flatMap(addressesOf)
  const externalOutputs = vout.filter(row => !isOwn(row)).flatMap(addressesOf)
  const ownOutputs = vout.filter(isOwn).flatMap(addressesOf)
  return {
    txid,
    timestamp: Number(tx.blockTime) || undefined,
    confirmations: typeof tx.confirmations === 'number' ? tx.confirmations : undefined,
    blockHeight: Number(tx.blockHeight) || undefined,
    value: String(Math.abs(ownOut - ownIn)),
    fee: tx.fees != null ? String(tx.fees) : undefined,
    direction: sent ? 'sent' : 'received',
    from: sent ? ownInputs : externalInputs,
    to: sent ? externalOutputs : ownOutputs,
  }
}

async function bbFetch(cfg: BlockbookConfig, path: string, init?: RequestInit): Promise<any> {
  let res: Response
  try {
    res = await fetch(`${base(cfg)}${path}`, {
      ...init,
      headers: { ...(cfg.headers || {}), ...(init?.headers || {}) },
      signal: AbortSignal.timeout(cfg.timeoutMs ?? DEFAULT_TIMEOUT),
    })
  } catch (e: any) {
    throw new Error(`Blockbook unreachable at ${base(cfg)} — ${e?.name === 'TimeoutError' ? 'timed out' : (e?.message || 'network error')}`)
  }
  if (res.status === 401 || res.status === 403) throw new Error(`Blockbook rejected the request (HTTP ${res.status}) — check the URL or Cloudflare-Access token`)
  if (res.status === 404) throw new Error(
    `Blockbook 404 at ${base(cfg)}${path} — is this a Blockbook URL (usually port :9130)? ` +
    `A Bitcoin Core RPC port (:8332) has no /api/. Check the URL, or switch the node type to Bitcoin Core.`,
  )
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Blockbook HTTP ${res.status} on ${path}${body ? `: ${body.slice(0, 180)}` : ''}`)
  }
  const json = await res.json().catch(() => null)
  if (json?.error) throw new Error(`Blockbook error on ${path}: ${typeof json.error === 'string' ? json.error : (json.error.message || JSON.stringify(json.error))}`)
  return json
}

/** estimatefee returns { result: "<BTC/kB>" } → sat/vB (×1e5), floor 1. No estimate ("-1") → throw, never a guessed rate. */
export function estimatefeeToSatVb(r: any): number {
  const btcPerKb = typeof r?.result === 'string' || typeof r?.result === 'number' ? Number(r.result) : NaN
  if (!(Number.isFinite(btcPerKb) && btcPerKb > 0)) throw new Error(`Blockbook could not estimate a fee rate (estimatefee returned ${JSON.stringify(r?.result ?? null)})`)
  return Math.max(1, Math.ceil(btcPerKb * 1e5))
}

export function makeBlockbookBackend(cfg: BlockbookConfig): BtcBackend {
  return {
    kind: 'blockbook',
    capabilities: { history: true, push: true },

    async listUnspent({ xpub, address, scriptType }) {
      const key = xpub ? utxoDiscoveryKey(xpub, scriptType) : address
      if (!key) return []
      const raw = await bbFetch(cfg, `/api/v2/utxo/${encodeURIComponent(key)}`)
      const utxos = (Array.isArray(raw) ? raw : [])
        .map((u: any): BtcUtxo => ({
          txid: u.txid, vout: u.vout, value: parseInt(u.value, 10) || 0,
          path: u.path, address: u.address, scriptType: scriptTypeFromPath(u.path),
        }))
        .filter((u) => u.value > 0)
      // Blockbook's utxo endpoint omits the raw prev-tx; legacy (p2pkh) inputs need
      // it to sign. Segwit doesn't — so fetch hex only for the p2pkh ones.
      await Promise.all(utxos.map(async (u) => {
        if (u.scriptType === 'p2pkh' && !u.hex) {
          u.hex = await bbFetch(cfg, `/api/v2/tx-specific/${u.txid}`).then((t) => t?.hex).catch(() => undefined)
        }
      }))
      return utxos
    },

    async feeRate(): Promise<BtcFeeRates> {
      const [s, a, f] = await Promise.all([6, 3, 1].map((n) => bbFetch(cfg, `/api/v2/estimatefee/${n}`)))
      return { slow: estimatefeeToSatVb(s), average: estimatefeeToSatVb(a), fast: estimatefeeToSatVb(f) }
    },

    async broadcast({ rawTxHex }) {
      const res = await bbFetch(cfg, `/api/v2/sendtx/`, { method: 'POST', body: rawTxHex, headers: { 'content-type': 'text/plain' } })
      const txid = res?.result
      if (!txid) throw new Error(`Blockbook broadcast returned no txid: ${JSON.stringify(res).slice(0, 180)}`)
      return { txid }
    },

    async rawTxHex({ txid }) {
      try { return (await bbFetch(cfg, `/api/v2/tx-specific/${txid}`))?.hex } catch { return undefined }
    },

    async txDetail({ txid }) {
      return bbFetch(cfg, `/api/v2/tx/${encodeURIComponent(txid)}`)
    },

    async transactionHistory({ xpub, scriptType }) {
      const key = utxoDiscoveryKey(xpub, scriptType)
      const transactions: BtcHistoryTx[] = []
      // Shared by every row of this xpub; absent when an answer had no address list.
      const ownPaths = new Map<string, string>()
      let listed = true
      let page = 1
      let totalPages = 1
      do {
        const data = await bbFetch(
          cfg,
          `/api/v2/xpub/${encodeURIComponent(key)}?details=txs&tokens=used&page=${page}&pageSize=1000`,
        )
        if (!Array.isArray(data?.tokens)) listed = false
        const tokens = (Array.isArray(data?.tokens) ? data.tokens : [])
          .filter((token: any) => token?.type === 'XPUBAddress' || token?.standard === 'XPUBAddress')
          .filter((token: any) => String(token?.name || ''))
        // Same checks as the Pioneer list: a token without a path, or fewer used tokens than the
        // answer counts, means the list may be incomplete, so it proves nothing.
        if (tokens.some((token: any) => !String(token?.path || '').trim()) || !usedTokenListComplete(data, tokens)) listed = false
        for (const token of tokens) ownPaths.set(String(token.name), String(token?.path || ''))
        const ownAddresses = new Set<string>(tokens.map((token: any) => String(token.name)))
        for (const tx of Array.isArray(data?.transactions) ? data.transactions : []) {
          const normalized = normalizeBlockbookHistoryTx(tx, ownAddresses)
          if (normalized) transactions.push({ ...normalized, detail: tx })
        }
        totalPages = Math.max(1, Number(data?.totalPages) || 1)
        page++
      } while (page <= totalPages)
      if (listed) for (const tx of transactions) tx.ownAddresses = ownPaths
      return transactions
    },

    async accountInfo({ xpub, scriptType }) {
      const key = utxoDiscoveryKey(xpub, scriptType)
      const data = await bbFetch(
        cfg,
        `/api/v2/xpub/${encodeURIComponent(key)}?details=tokenBalances&tokens=used&pageSize=1`,
      )
      return {
        balance: String(data?.balance ?? '0'),
        totalReceived: String(data?.totalReceived ?? '0'),
        totalSent: String(data?.totalSent ?? '0'),
        txs: Number(data?.txs) || 0,
        tokens: (Array.isArray(data?.tokens) ? data.tokens : []).map((token: any) => ({
          name: String(token?.name || ''),
          path: token?.path ? String(token.path) : undefined,
          transfers: Number(token?.transfers) || 0,
        })).filter((token: any) => token.name),
      }
    },

    async addressIndices({ xpub, scriptType }) {
      const key = utxoDiscoveryKey(xpub, scriptType)
      const data = await bbFetch(
        cfg,
        `/api/v2/xpub/${encodeURIComponent(key)}?details=tokenBalances&tokens=used&pageSize=1`,
      )
      return addressIndicesFromTokens(data?.tokens || [], 'blockbook')
    },

    async tipHeight() {
      const s = await bbFetch(cfg, `/api/`)
      return s?.backend?.blocks ?? s?.blockbook?.bestHeight ?? 0
    },
  }
}

/** "Test connection" probe — reports chain/height + sync state for the config panel. */
export async function testBlockbookNode(cfg: BlockbookConfig): Promise<{
  ok: boolean; error?: string; chain?: string; blocks?: number; inSync?: boolean
}> {
  try {
    const s = await bbFetch({ ...cfg, timeoutMs: 10_000 }, `/api/`)
    return { ok: true, chain: s?.backend?.chain, blocks: s?.backend?.blocks ?? s?.blockbook?.bestHeight, inSync: s?.blockbook?.inSync }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'connection failed' }
  }
}
