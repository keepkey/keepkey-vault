/**
 * Solana SPL token (mint) metadata resolver.
 *
 * EVM custom tokens read name/symbol/decimals straight off the ERC-20 contract
 * via eth_call (see evm-rpc.ts `getTokenMetadata`). Solana has no equivalent
 * on-mint name/symbol — that lives in a separate Metaplex metadata account
 * whose PDA derivation needs ed25519 curve math we don't bundle. So we:
 *
 *   1. Validate the mint and read authoritative `decimals` from the chain via
 *      `getAccountInfo` (jsonParsed). This also rejects non-mint addresses, so
 *      a user can't add an arbitrary base58 string as a "token".
 *   2. Enrich human-facing name/symbol/icon from Jupiter's token index — the
 *      de-facto SPL registry. If Jupiter lists it, the aggregators (LiFi /
 *      ShapeShift) can route it, so this is also a soft swappability signal.
 *   3. Fall back to Token-2022 inline metadata, then to a truncated mint, so a
 *      brand-new token still resolves with correct decimals even if Jupiter
 *      hasn't indexed it yet.
 *
 * Pure transport (fetch only) — no DB/settings import — so the caller passes
 * the configured RPC endpoint.
 */

import { DEFAULT_SOLANA_RPC_ENDPOINT } from './solana-alt'

/** Base58 mint address: 32–44 chars, base58 alphabet (no 0, O, I, l), not 0x. */
export const SOLANA_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Token program owners that produce a `mint` account jsonParsed type. */
const SPL_TOKEN_PROGRAMS = new Set<string>([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',  // SPL Token
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',  // Token-2022
])

export interface SolanaTokenMeta {
  symbol: string
  name: string
  decimals: number
  iconUrl?: string
}

export interface SolanaTokenBalance {
  amount: string
  decimals: number
}

function formatTokenBaseUnits(value: bigint, decimals: number): string {
  if (decimals <= 0) return value.toString()
  const padded = value.toString().padStart(decimals + 1, '0')
  const whole = padded.slice(0, -decimals)
  const fraction = padded.slice(-decimals).replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}

/** Lamports per SOL. Native SOL is always 9 decimals — it is not a mint and
 *  has no on-chain decimals field to read. */
export const SOLANA_NATIVE_DECIMALS = 9

/**
 * Direct, indexer-independent NATIVE SOL balance lookup.
 *
 * The SPL version below only answers for a mint. A swap whose destination is
 * native SOL (`solana:<net>/slip44:501`) has no mint, so it had no direct
 * confirmation path at all and fell back entirely to Pioneer's portfolio
 * indexer — which lags a completed swap by seconds to minutes. The dashboard
 * kept showing the pre-swap balance across refreshes with nothing to say why.
 */
export async function getSolanaNativeBalance(
  owner: string,
  endpoint: string = DEFAULT_SOLANA_RPC_ENDPOINT,
  fetchImpl: typeof fetch = fetch,
): Promise<SolanaTokenBalance> {
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getBalance',
      params: [owner, { commitment: 'confirmed' }],
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Solana RPC balance lookup failed (${res.status})`)
  const body = await res.json() as { error?: { message?: string }; result?: { value?: number } }
  if (body.error) throw new Error(body.error.message || 'Solana RPC balance lookup failed')
  const lamports = body.result?.value
  // A funded-but-empty account legitimately reports 0. `undefined` means the
  // node did not answer the question — never report that as an empty wallet.
  if (typeof lamports !== 'number' || !Number.isSafeInteger(lamports) || lamports < 0) {
    throw new Error('Solana RPC returned no balance value')
  }
  return {
    amount: formatTokenBaseUnits(BigInt(lamports), SOLANA_NATIVE_DECIMALS),
    decimals: SOLANA_NATIVE_DECIMALS,
  }
}

/**
 * Direct, indexer-independent SPL balance lookup used after a swap completes.
 * An owner can have multiple token accounts for one mint, so sum raw base units
 * and only format after every account has been included.
 */
export async function getSolanaTokenBalance(
  owner: string,
  mint: string,
  endpoint: string = DEFAULT_SOLANA_RPC_ENDPOINT,
  fetchImpl: typeof fetch = fetch,
  spendFrom?: string,
): Promise<SolanaTokenBalance> {
  if (!SOLANA_MINT_RE.test(mint)) throw new Error(`Invalid Solana mint: ${mint}`)
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTokenAccountsByOwner',
      params: [owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Solana RPC balance lookup failed (${res.status})`)
  const body = await res.json() as {
    error?: { message?: string }
    result?: {
      value?: Array<{
        pubkey?: string
        account?: {
          data?: {
            parsed?: {
              info?: {
                owner?: string; mint?: string
                tokenAmount?: { amount?: string; decimals?: number }
              }
            }
          }
        }
      }>
    }
  }
  if (body.error) throw new Error(body.error.message || 'Solana RPC balance lookup failed')

  let total = 0n
  let decimals: number | undefined
  if (!Array.isArray(body.result?.value)) throw new Error('Solana RPC returned no token account list')
  const seen = new Set<string>()
  for (const entry of body.result.value) {
    const info = entry?.account?.data?.parsed?.info
    const tokenAmount = info?.tokenAmount
    if (entry?.pubkey) {
      if (seen.has(entry.pubkey)) throw new Error('Duplicate Solana token account')
      seen.add(entry.pubkey)
    }
    if (!info || info.owner !== owner || info.mint !== mint
        || typeof tokenAmount?.amount !== 'string' || !/^\d{1,20}$/.test(tokenAmount.amount)
        || BigInt(tokenAmount.amount) > 0xffffffffffffffffn
        || typeof tokenAmount.decimals !== 'number' || !Number.isInteger(tokenAmount.decimals)
        || tokenAmount.decimals < 0 || tokenAmount.decimals > 255) {
      throw new Error('Incomplete Solana token account response')
    }
    if (decimals !== undefined && decimals !== tokenAmount.decimals) {
      throw new Error(`Solana RPC returned inconsistent decimals for ${mint}`)
    }
    decimals = tokenAmount.decimals
    if (spendFrom && entry.pubkey !== spendFrom && BigInt(tokenAmount.amount) > 0n) {
      throw new Error('SPL balance includes a different token account. Send a specific amount instead of MAX.')
    }
    total += BigInt(tokenAmount.amount!)
  }

  // A wallet with no account for this mint legitimately returns [] and carries
  // no decimals. Resolve the mint so callers still receive an honest zero.
  if (decimals === undefined) {
    const meta = await getMintInfo(endpoint, mint, fetchImpl).catch(() => null)
    if (!meta) throw new Error(`Could not resolve decimals for Solana mint ${mint}`)
    decimals = meta.decimals
  }
  return { amount: formatTokenBaseUnits(total, decimals), decimals }
}

/** On-chain validation + decimals. Returns null when the address isn't a real
 *  SPL/Token-2022 mint. Surfaces Token-2022 inline metadata when present. */
export async function getMintInfo(endpoint: string, mint: string, fetchImpl: typeof fetch = fetch): Promise<{
  /** The token program that owns the mint: SPL Token or Token-2022. */
  owner: string
  decimals: number
  inlineName?: string
  inlineSymbol?: string
} | null> {
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getAccountInfo',
      params: [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }],
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) return null
  const body = await res.json() as {
    result?: { value?: { owner?: string; data?: { parsed?: { type?: string; info?: any } } } }
  }
  const value = body?.result?.value
  if (!value || !value.owner || !SPL_TOKEN_PROGRAMS.has(value.owner)) return null
  const parsed = value.data?.parsed
  if (!parsed || parsed.type !== 'mint') return null
  const decimals = parsed.info?.decimals
  if (typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null

  let inlineName: string | undefined
  let inlineSymbol: string | undefined
  const exts = parsed.info?.extensions
  if (Array.isArray(exts)) {
    const md = exts.find((x: any) => x?.extension === 'tokenMetadata')?.state
    if (md) { inlineName = md.name; inlineSymbol = md.symbol }
  }
  return { owner: value.owner, decimals, inlineName, inlineSymbol }
}

/** The token program (SPL Token or Token-2022) that owns a mint, or null when it is not a mint. */
export async function getSolanaMintProgram(mint: string, endpoint: string = DEFAULT_SOLANA_RPC_ENDPOINT): Promise<string | null> {
  return (await getMintInfo(endpoint, mint).catch(() => null))?.owner ?? null
}

/** Best-effort name/symbol/icon (+ decimals) from Jupiter's token search. */
async function getJupiterMeta(mint: string): Promise<{
  symbol?: string; name?: string; decimals?: number; icon?: string
} | null> {
  try {
    const res = await fetch(
      `https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`,
      { signal: AbortSignal.timeout(8000) },
    )
    if (!res.ok) return null
    const arr = await res.json() as Array<{
      id?: string; symbol?: string; name?: string; decimals?: number; icon?: string
    }>
    if (!Array.isArray(arr)) return null
    const hit = arr.find(a => a?.id === mint)
    if (!hit) return null
    return { symbol: hit.symbol, name: hit.name, decimals: hit.decimals, icon: hit.icon }
  } catch {
    return null
  }
}

/** Resolve an SPL mint to display metadata. Returns null when the address is
 *  not a valid mint (bad format or not a token account on-chain). */
export async function resolveSolanaMint(
  mint: string,
  endpoint: string = DEFAULT_SOLANA_RPC_ENDPOINT,
): Promise<SolanaTokenMeta | null> {
  const addr = (mint || '').trim()
  if (!SOLANA_MINT_RE.test(addr)) return null

  const onChain = await getMintInfo(endpoint, addr).catch(() => null)
  if (!onChain) return null  // not a real mint — refuse

  const jup = await getJupiterMeta(addr)
  const symbol = (jup?.symbol || onChain.inlineSymbol || `${addr.slice(0, 4)}…${addr.slice(-4)}`).trim()
  const name = (jup?.name || onChain.inlineName || 'SPL Token').trim()
  return {
    symbol: symbol || `${addr.slice(0, 4)}…${addr.slice(-4)}`,
    name: name || 'SPL Token',
    decimals: onChain.decimals,  // chain is authoritative over Jupiter
    iconUrl: jup?.icon,
  }
}
