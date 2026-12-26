import { gatewayProviderMessage } from './swap-provider-reasons'
/**
 * Pure parsing functions for Pioneer swap API responses.
 *
 * Extracted from swap.ts to allow unit testing without side effects
 * (no Pioneer client, no DB, no server imports).
 */
import { CHAINS } from '../shared/chains'
import type { ChainDef } from '../shared/chains'
import { thorMemoMinimum } from '../shared/swap-risk'
import { parseCaip } from '../shared/swap-discovery'
import type { SwapAsset, SwapQuote, RelayTxParams, RelaySolanaDeposit } from '../shared/types'
import bs58 from 'bs58'
import { parseSolanaMessage, parseSolanaTx, solanaMessageSlice } from './solana-tx'
import { COIN_MAP_LONG } from '@pioneer-platform/pioneer-coins'
import { parseSwapFeeDisclosure } from './swap-fees'
import { isNearIntentsRoute, isPlainSwapDeposit, ZCASH_SWAP_MEMO_UNSUPPORTED } from '../shared/swap-deposit-routing'
import { extractRelayRequestId } from '../shared/relay-utils'
import { sameAddress } from '../shared/address-validation'
import { sameNearDeposit } from '../shared/near-deposit'
import { nativeSwapAssetDecimals } from '../shared/swap-amount'

const TAG = '[swap]'

/** Swagger versions expose quote error bodies as either objects or JSON text. */
export function parseSwapQuoteError(error: any): string | null {
  for (const candidate of [error?.response?.body, error?.responseError, error?.response?.text]) {
    let body = candidate
    if (typeof body === 'string') {
      if (!body.trim()) continue
      try { body = JSON.parse(body) } catch { return body }
    }
    const message = body?.error?.message || body?.message
    if (typeof message === 'string' && message.trim()) return gatewayProviderMessage(message, body?.error?.details ?? body?.details)
    if (typeof body === 'string' && body.trim()) return body
  }
  return null
}

/** THORChain accepts up to 250 bytes globally, but UTXO deposits encode the
 * memo in a single OP_RETURN output and the KeepKey signer supports 80 bytes.
 * Keep this source-aware so an otherwise valid quote cannot survive preview
 * and then fail only after the user confirms on-device. */
export const GLOBAL_SWAP_MEMO_MAX_BYTES = 250
export const UTXO_SWAP_MEMO_MAX_BYTES = 80

export function swapMemoLimitForSource(fromCaip: string): number {
  // Alpha Zcash's Nu7 PCZT signer rejects OP_RETURN outputs. Filter
  // these routes before highest-output selection; never strip their memo.
  if (fromCaip.split('/')[0] === 'bip122:00040fe8ec8471911baa1db1266ea15d') return 0
  return fromCaip.startsWith('bip122:')
    ? UTXO_SWAP_MEMO_MAX_BYTES
    : GLOBAL_SWAP_MEMO_MAX_BYTES
}

export function assertSwapMemoFitsSource(memo: string, fromCaip: string): void {
  if (!memo) return
  // The XRP builder trims it, so the memo checked would not be the memo signed.
  if (memo !== memo.trim()) throw new Error('The swap memo has spaces around it. Get a new quote.')
  const byteLength = Buffer.byteLength(memo, 'utf8')
  const limit = swapMemoLimitForSource(fromCaip)
  if (limit === 0) throw new Error(ZCASH_SWAP_MEMO_UNSUPPORTED)
  if (byteLength <= limit) return

  const source = fromCaip.startsWith('bip122:') ? 'UTXO source chain' : 'swap protocol'
  throw new Error(
    `Swap route memo is too long for this ${source} ` +
    `(${byteLength} bytes; maximum ${limit}). Refresh the quote or choose another route.`,
  )
}

function decodeStrictBase64(value: unknown, field: string, maxBytes: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Invalid Solana ClearSign metadata: missing ${field}`)
  }
  const normalized = value.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new Error(`Invalid Solana ClearSign metadata: ${field} is not base64`)
  }
  const bytes = Buffer.from(normalized, 'base64')
  if (bytes.length === 0 || bytes.length > maxBytes) {
    throw new Error(
      `Invalid Solana ClearSign metadata: ${field} must be 1..${maxBytes} bytes`,
    )
  }
  return normalized
}

/** Extract the provider-signed KKSOLSW1 envelope without manufacturing trust in
 * the Vault. Missing metadata means the device retains its opaque fallback;
 * partially supplied or malformed metadata rejects the quote to prevent a
 * silent ClearSign downgrade. */
function parseSolanaSwapMetadata(...candidates: unknown[]): RelayTxParams['solanaSwapMetadata'] {
  const candidate = candidates.find((value) => value != null)
  if (candidate == null) return undefined
  if (typeof candidate !== 'object') {
    throw new Error('Invalid Solana ClearSign metadata: expected an object')
  }
  const metadata = candidate as Record<string, unknown>
  const payload = decodeStrictBase64(
    metadata.payload ?? metadata.signedPayload ?? metadata.signed_payload,
    'payload',
    320,
  )
  const signature = decodeStrictBase64(
    metadata.signature,
    'signature',
    64,
  )
  if (Buffer.from(signature, 'base64').length !== 64) {
    throw new Error('Invalid Solana ClearSign metadata: signature must be 64 bytes')
  }
  const signerKeyId = Number(
    metadata.signerKeyId ?? metadata.signer_key_id ?? metadata.keyId ?? metadata.key_id,
  )
  if (!Number.isInteger(signerKeyId) || signerKeyId < 0 || signerKeyId > 3) {
    throw new Error('Invalid Solana ClearSign metadata: signerKeyId must be 0..3')
  }
  return { payload, signature, signerKeyId }
}

function parseErc7730Catalog(...candidates: unknown[]): RelayTxParams['erc7730'] {
  const candidate = candidates.find(value => value != null)
  if (candidate == null) return undefined
  if (typeof candidate !== 'object') throw new Error('Invalid ERC-7730 catalog: expected an object')
  const value = candidate as Record<string, any>
  const hex = (input: unknown, bytes: number, field: string): string => {
    if (typeof input !== 'string' || !new RegExp(`^(0x)?[0-9a-fA-F]{${bytes * 2}}$`).test(input)) {
      throw new Error(`Invalid ERC-7730 catalog: ${field} must be ${bytes} bytes of hex`)
    }
    return input
  }
  if (!Array.isArray(value.definitions) || value.definitions.length < 1 || value.definitions.length > 32) {
    throw new Error('Invalid ERC-7730 catalog: definitions must contain 1..32 entries')
  }
  const definitions = value.definitions.map((raw: any, index: number) => {
    if (!raw || typeof raw !== 'object') throw new Error(`Invalid ERC-7730 catalog: definition ${index}`)
    const kind = Number(raw.kind)
    const chainId = Number(raw.chainId ?? raw.chain_id)
    if (![1, 2, 3, 4].includes(kind) || !Number.isSafeInteger(chainId) || chainId < 0) {
      throw new Error(`Invalid ERC-7730 catalog: definition ${index} identity`)
    }
    const envelope = raw.envelope
    if (typeof envelope !== 'string' || !/^(0x)?(?:[0-9a-fA-F]{2})+$/.test(envelope) || envelope.length > 35_000) {
      throw new Error(`Invalid ERC-7730 catalog: definition ${index} envelope`)
    }
    return {
      definitionId: hex(raw.definitionId ?? raw.definition_id, 32, `definition ${index} id`),
      envelope,
      kind: kind as 1 | 2 | 3 | 4,
      chainId,
      contractAddress: raw.contractAddress || raw.contract_address
        ? hex(raw.contractAddress ?? raw.contract_address, 20, `definition ${index} contract`) : undefined,
      selectorOrTypeHash: raw.selectorOrTypeHash || raw.selector_or_type_hash
        ? hex(raw.selectorOrTypeHash ?? raw.selector_or_type_hash,
          String(raw.selectorOrTypeHash ?? raw.selector_or_type_hash).replace(/^0x/, '').length === 8 ? 4 : 32,
          `definition ${index} selector`) : undefined,
    }
  })
  return { primaryDefinitionId: hex(value.primaryDefinitionId ?? value.primary_definition_id, 32, 'primary id'), definitions }
}

// ── Asset mapping helpers ───────────────────────────────────────────

/** True for assets that swap via a THORChain/Maya MsgDeposit (no inbound vault
 *  address): native RUNE/CACAO, plus on-chain bank tokens (TCY, RUJI, secured
 *  assets) which carry a `/denom:` caip. Single source of truth — both the
 *  quote parser and the tx-build path must agree, or one throws while the other
 *  would have built fine. */
export function isNativeDepositCaip(fromCaip: string): boolean {
  if (fromCaip === 'cosmos:thorchain-mainnet-v1/slip44:931') return true
  if (fromCaip === 'cosmos:mayachain-mainnet-v1/slip44:931') return true
  return (fromCaip.startsWith('cosmos:thorchain-') || fromCaip.startsWith('cosmos:mayachain-'))
    && fromCaip.includes('/denom:')
}

/** Parse a THORChain asset string (e.g. "ETH.USDT-0xDAC...") into parts */
export function parseThorAsset(asset: string): { chain: string; symbol: string; contractAddress?: string } {
  const [chain, rest] = asset.split('.')
  if (!rest) return { chain, symbol: chain }
  const dashIdx = rest.indexOf('-')
  if (dashIdx === -1) return { chain, symbol: rest }
  return { chain, symbol: rest.slice(0, dashIdx), contractAddress: rest.slice(dashIdx + 1) }
}

/** Map THORChain chain prefixes to our vault chain IDs.
 *
 *  Source of truth: `@pioneer-platform/pioneer-coins` `COIN_MAP_LONG`. The
 *  overlay below covers two narrow gaps:
 *    1. BSC mismatch — pioneer-coins maps `BSC → 'binance'`, but vault's
 *       chains.ts uses `'bsc'` as the chain id; we override here.
 *    2. Long-form aliases (OPTIMISM, ARBITRUM, BASE, etc.) — ShapeShift
 *       swapper and ad-hoc paths sometimes emit the long chain name. Without
 *       these, parseThorAsset throws "Unsupported THORChain chain: OPTIMISM"
 *       on tokens like VELO routed via ShapeShift.
 *    3. TRON alias — THORChain memos use `TRON.TRX`, pioneer-coins only has
 *       the symbol form `TRX`. */
export const THOR_TO_CHAIN: Record<string, string> = {
  ...COIN_MAP_LONG,
  // Vault chain-id overrides (where vault and pioneer-coins disagree)
  BSC:  'bsc',
  BNB:  'bsc',
  // THORChain memo aliases not in pioneer-coins
  TRON: 'tron',
  // Long-form aliases — defensive against ShapeShift swapper output
  ETHEREUM:    'ethereum',
  AVALANCHE:   'avalanche',
  ARBITRUM:    'arbitrum',
  OPTIMISM:    'optimism',
  POLYGON:     'polygon',
  BITCOIN:     'bitcoin',
  LITECOIN:    'litecoin',
  DOGECOIN:    'dogecoin',
  BITCOINCASH: 'bitcoincash',
  COSMOS:      'cosmos',
  SOLANA:      'solana',
  RIPPLE:      'ripple',
}

// VAULT_CHAIN_TO_THOR lives in shared/swap-discovery.ts so both bun and
// frontend can use it without crossing the layer boundary. Re-exported here
// for callers that already import from this module.
export { VAULT_CHAIN_TO_THOR } from '../shared/swap-discovery'

// ── Quote parsing ───────────────────────────────────────────────────

/**
 * Parse a raw Pioneer Quote SDK response into our SwapQuote type.
 * Pure function — no network calls, no side effects.
 *
 * Supports two integration styles:
 *   1. THORChain/ChainFlip/etc. — memo-based: send to vault with routing memo
 *   2. Relay — pre-built tx: calldata encodes the swap, no memo needed
 */
export function parseQuoteResponse(
  quoteResp: any,
  params: { fromCaip: string; toCaip: string; slippageBps?: number },
): SwapQuote {
  // Pioneer SDK wraps responses: { data: { success, data: [...] } }
  const qOuter = quoteResp?.data || quoteResp
  const qInner = qOuter?.data || qOuter
  if (!qInner) throw new Error('Pioneer Quote returned empty response')

  // Pioneer returns quotes from multiple integrations. Validate every route,
  // then choose the largest quoted output for the same destination asset.
  // Trusting array order can quietly choose a shallow THORChain pool while a
  // better executable route is present later in the same response.
  const quotes: any[] = Array.isArray(qInner) ? qInner : [qInner]
  if (quotes.length === 0) throw new Error('No quotes available for this pair')

  let firstErr: Error | null = null
  const failures: string[] = []
  let selected: SwapQuote | null = null
  let selectedIndex = -1
  for (let i = 0; i < quotes.length; i++) {
    try {
      const parsed = parseSingleQuote(quotes[i], params)
      const output = Number(parsed.expectedOutput)
      if (Number.isFinite(output) && output > 0 && (!selected || output > Number(selected.expectedOutput))) {
        selected = parsed
        selectedIndex = i
      }
    } catch (e: any) {
      if (!firstErr) firstErr = e
      failures.push(`quotes[${i}]: ${e?.message}`)
    }
  }
  if (selected) {
    if (selectedIndex > 0) {
      console.warn(`${TAG} selected quotes[${selectedIndex}] (${selected.swapper || selected.integration}) with highest buildable output; ${failures.length} route(s) unbuildable`)
    }
    return selected
  }
  // None buildable — rethrow the head quote's error (most relevant; for a
  // NEAR-Intents-only response this preserves the exact "No supported routes"
  // message users and tests know).
  if (quotes.length > 1) console.error(`${TAG} all ${quotes.length} quotes unbuildable: ${failures.join(' | ')}`)
  throw firstErr || new Error('No quotes available for this pair')
}

/** Parse ONE Pioneer quote entry into SwapQuote. Throws when the quote is not
 *  buildable (zero/empty output, missing inbound address, EVM inbound for a
 *  UTXO source, source-chain memo overflow, or no memo/calldata/deposit
 *  instruction). */
function parseSingleQuote(
  best: any,
  params: { fromCaip: string; toCaip: string; slippageBps?: number },
): SwapQuote {
  const integration = best.integration || 'thorchain'
  const quote = best.quote || best
  // Pioneer wraps THORNode data in quote.raw and tx details in quote.txs[]
  const raw = quote.raw || {}
  const txParams = quote.txs?.[0]?.txParams || {}
  // Underlying protocol for aggregator integrations. ShapeShift surfaces this
  // as quote.swapper (and quote.meta.swapper) — e.g. "Relay", "Thorchain", "0x",
  // "Uniswap". Falls back to undefined for direct integrations (THORChain,
  // ChainFlip) where `integration` already names the protocol.
  const swapperRaw = quote.swapper || quote.meta?.swapper || raw.swapper
  const swapper = swapperRaw && typeof swapperRaw === 'string' && swapperRaw.toLowerCase() !== 'unknown'
    ? swapperRaw
    : undefined

  // Extract fields from Pioneer's normalized fields + raw THORNode data.
  // Snake_case fallbacks added because Pioneer's Quote response has drifted —
  // some integrations now return `expectedAmountOut` / `amount_out` / etc.
  const expectedOutput = quote.buyAmount
    ?? quote.amountOut
    ?? quote.expectedAmountOut
    ?? quote.expected_amount_out
    ?? quote.amount_out
    ?? raw.expected_amount_out
    ?? raw.expectedAmountOut
  if (expectedOutput == null || expectedOutput === '' || expectedOutput === 0 || expectedOutput === '0') {
    // Dump field shapes so we can see exactly what Pioneer returned. This is
    // the "expected output coming back 0" path users hit when a pool has no
    // liquidity or Pioneer drifts its schema; without this dump the bug is
    // invisible in production logs.
    console.error(`${TAG} expectedOutput is empty/zero — dumping response structure:`)
    console.error(`${TAG}   integration: ${integration}`)
    console.error(`${TAG}   best keys: ${Object.keys(best).join(', ')}`)
    console.error(`${TAG}   quote keys: ${Object.keys(quote).join(', ')}`)
    console.error(`${TAG}   raw keys: ${Object.keys(raw).join(', ')}`)
    console.error(`${TAG}   txParams keys: ${Object.keys(txParams).join(', ')}`)
    console.error(`${TAG}   first 2KB of best: ${JSON.stringify(best, null, 2).slice(0, 2000)}`)
    throw new Error(`No quote output for ${params.fromCaip} → ${params.toCaip} — pool may have no liquidity, or Pioneer schema has drifted (see backend logs for response shape)`)
  }
  // CACAO is scaled by Pioneer at its native 10 decimal places. An earlier
  // workaround (PR #192) divided CACAO outputs by 100 because Pioneer was then
  // normalising CACAO with RUNE's 8 decimals (10^(10-8)=100× too large). Pioneer
  // has since corrected this, so the /100 now makes ETH→CACAO outputs 100× too
  // small (e.g. $37 of ETH quoting 3.26 CACAO instead of ~326). Trust Pioneer's
  // value directly — no per-asset rescale.
  const expectedOutputStr = String(expectedOutput)

  // ── Pre-built calldata integrations (relay, shapeshiftSwap, …) ──
  // Any integration that hands us calldata gets the same treatment: we sign
  // the supplied tx as-is. The field stays named `relayTx` for backwards
  // compatibility with ExecuteSwapParams; conceptually it's "prebuilt tx".
  //
  // Two sub-cases:
  //  A) Real calldata (data.length ≥ 10): encodes the swap instruction (Relay, 0x, …)
  //  B) Deposit-channel (data = '0x' / empty): Chainflip uses a plain ETH transfer to a
  //     protocol-controlled address; the swap destination was registered off-chain when
  //     the quote/channel was created. `data` is empty intentionally — do NOT conflate
  //     with a malformed Relay quote.
  const rawData: string | undefined = txParams.data
  const hasRealCalldata = !!rawData && rawData !== '0x' && rawData !== '0x0' && rawData.length >= 10

  // Deposit-channel protocols send a plain native transfer (data = '0x') to a
  // protocol-controlled address. The BTC/etc. destination is registered off-chain.
  // Allowed list is narrow and explicit — unknown swappers with empty calldata
  // are rejected by buildRelaySwapTx's ERC-20 guard if applicable, and warned
  // by the pre-existing cross-chain guard.
  const fromIsUtxo = params.fromCaip.startsWith('bip122:')
  // Prebuilt deposit-channel transactions use this path for EVM sources. For
  // Bitcoin sources (Chainflip / NEAR Intents), txParams.to is a Bitcoin address
  // and the normal UTXO builder uses inboundAddress (isMemolessTransfer below).
  const near = isNearIntentsRoute({ swapper, integration })
  const fromEvm = params.fromCaip.startsWith('eip155:')
  const isDepositChannel = !hasRealCalldata && fromEvm && !!txParams.to && (swapper === 'Chainflip' || near)
  // Solana prebuilt tx: Relay SOL→EVM bridge ships serializedTx (base64 wire tx) instead
  // of EVM calldata. No `data` or `to` field — detected by serializedTx presence.
  const hasSolanaPrebuiltTx = !!txParams.serializedTx && params.fromCaip.startsWith('solana:')
  const hasPrebuiltTx = hasRealCalldata || isDepositChannel || hasSolanaPrebuiltTx
  let relayTx: RelayTxParams | undefined

  if (hasSolanaPrebuiltTx) {
    const solanaSwapMetadata = parseSolanaSwapMetadata(
      txParams.solanaSwapMetadata,
      txParams.solana_swap_metadata,
      txParams.clearSignMetadata,
      txParams.clearsign_metadata,
      quote.solanaSwapMetadata,
      quote.meta?.solanaSwapMetadata,
    )
    relayTx = {
      to: txParams.recipientAddress || '',
      data: '0x',
      value: '0',
      gasLimit: undefined,
      chainId: 0,
      serializedTx: txParams.serializedTx,
      solanaSwapMetadata,
    }
    console.log(`${TAG} ${integration} (${swapper}) — Solana prebuilt tx extracted (recipient=${txParams.recipientAddress})`)
  } else if (hasPrebuiltTx) {
    // Pioneer occasionally returns addresses with a duplicate '0x' prefix (e.g.
    // "0x0x833589..."). Strip all leading '0x' pairs and re-add exactly one.
    // Affects NEAR Intents ERC-20 routes where txParams.to is the token contract.
    const normalizeAddr = (addr: string | undefined): string | undefined =>
      addr ? addr.replace(/^(0x)+/i, '0x') : addr
    relayTx = {
      to: normalizeAddr(txParams.to) as string,
      data: rawData ?? '0x',
      value: String(txParams.value || '0'),
      // Leave gasLimit undefined when Pioneer omits it so buildRelaySwapTx
      // can apply its chain-aware fallback (300000 is only correct for Arbitrum).
      gasLimit: (txParams.gasLimit || txParams.gas) ? String(txParams.gasLimit || txParams.gas) : undefined,
      maxFeePerGas: txParams.maxFeePerGas ? String(txParams.maxFeePerGas) : undefined,
      maxPriorityFeePerGas: txParams.maxPriorityFeePerGas ? String(txParams.maxPriorityFeePerGas) : undefined,
      chainId: txParams.chainId,
      isDepositChannel: isDepositChannel || undefined,
      erc7730: parseErc7730Catalog(
        txParams.erc7730,
        txParams.erc7730Catalog,
        txParams.erc7730_catalog,
        quote.erc7730,
        quote.meta?.erc7730,
      ),
    }
    console.log(`${TAG} ${integration} (${swapper}) — prebuilt tx extracted (to=${relayTx.to}, depositChannel=${isDepositChannel})`)
  }

  // Memo lives in txParams (Pioneer constructs it), fallback to raw
  // Relay quotes don't use memos — the calldata IS the swap instruction
  const memo = txParams.memo || quote.memo || raw.memo || ''
  assertSwapMemoFitsSource(memo, params.fromCaip)
  // On NEAR EVM deposits recipientAddress is the deposit itself. Treating
  // it as a router rejects a valid 1Click payment. Preserve explicit routers
  // so the signed-order verifier still rejects routed transactions.
  const router = raw.router || quote.router || (near && fromEvm ? undefined : txParams.recipientAddress)
  // Vault/inbound address — check both snake_case and camelCase across all layers
  let inboundAddress = quote.inbound_address || quote.inboundAddress
    || raw.inbound_address || raw.inboundAddress
    || txParams.vaultAddress || txParams.vault_address
    || txParams.to
    || best.inbound_address || best.inboundAddress

  if (!inboundAddress && near) {
    inboundAddress = txParams.recipientAddress
      || (quote.meta as any)?.depositAddress
      || raw.quote?.depositAddress
  }

  // Last-resort fallback: for UTXO swaps, THORChain's "router" IS the vault address
  // (EVM router is a contract, but UTXO "router" is the inbound vault)
  if (!inboundAddress && router) {
    console.warn(`${TAG} No explicit inbound_address — falling back to router: ${router}`)
    inboundAddress = router
  }

  // Guard: UTXO sources must send to a chain-native address, not an EVM address.
  if (fromIsUtxo && inboundAddress && inboundAddress.startsWith('0x')) {
    console.error(`${TAG} Pioneer returned EVM address ${inboundAddress} as inbound address for a UTXO source. Dumping quote:`)
    console.error(`${TAG}   txParams keys: ${Object.keys(txParams).join(', ')}`)
    console.error(`${TAG}   txParams: ${JSON.stringify(txParams, null, 2).slice(0, 2000)}`)
    console.error(`${TAG}   best keys: ${Object.keys(best).join(', ')}`)
    throw new Error('Swap quote did not provide a valid deposit address for this chain. Try a different pair or refresh the quote.')
  }

  // Expiry for depositWithExpiry
  const expiry = raw.expiry || quote.expiry || undefined

  // Native THORChain/Maya swaps (RUNE, CACAO, and bank tokens TCY/RUJI/secured
  // assets) use MsgDeposit — no inbound vault needed.
  const isNativeDeposit = isNativeDepositCaip(params.fromCaip)

  if (!inboundAddress && !isNativeDeposit && !hasPrebuiltTx) {
    // Dump full response structure to help diagnose missing field
    console.error(`${TAG} MISSING inbound address — dumping response structure:`)
    console.error(`${TAG}   best keys: ${Object.keys(best).join(', ')}`)
    console.error(`${TAG}   quote keys: ${Object.keys(quote).join(', ')}`)
    console.error(`${TAG}   raw keys: ${Object.keys(raw).join(', ')}`)
    console.error(`${TAG}   txParams keys: ${Object.keys(txParams).join(', ')}`)
    console.error(`${TAG}   full best: ${JSON.stringify(best, null, 2).slice(0, 2000)}`)
    throw new Error('Quote response missing inbound address')
  }
  const isMemolessTransfer = isPlainSwapDeposit({ fromCaip: params.fromCaip, inboundAddress, memo, swapper, integration })
  if (!memo && !hasPrebuiltTx && !isNativeDeposit && !isMemolessTransfer) {
    console.error(`${TAG} MISSING memo + no prebuilt tx — dumping response structure:`)
    console.error(`${TAG}   integration: ${integration}, swapper: ${swapper ?? 'none'}`)
    console.error(`${TAG}   best keys: ${Object.keys(best).join(', ')}`)
    console.error(`${TAG}   quote keys: ${Object.keys(quote).join(', ')}`)
    console.error(`${TAG}   raw keys: ${Object.keys(raw).join(', ')}`)
    console.error(`${TAG}   txParams keys: ${Object.keys(txParams).join(', ')}`)
    console.error(`${TAG}   txParams.memo=${txParams.memo!}, quote.memo=${quote.memo!}, raw.memo=${raw.memo!}`)
    console.error(`${TAG}   rawData=${rawData!}, hasRealCalldata=${hasRealCalldata}, isDepositChannel=${isDepositChannel}`)
    console.error(`${TAG}   full best: ${JSON.stringify(best, null, 2).slice(0, 3000)}`)
    const swapperLabel = swapper || integration || 'unknown'
    throw new Error(`No supported routes for this pair — Pioneer returned only "${swapperLabel}" (unsupported). Try a different pair or refresh.`)
  }

  // Extract fees — relay uses a different fee structure
  const fees = raw.fees || quote.fees || {}
  let totalBps = fees.total_bps || fees.totalBps || 0
  let outboundFee = fees.outbound || fees.outboundFee || '0'
  let affiliateFee = fees.affiliate || fees.affiliateFee || '0'
  const feeDisclosure = parseSwapFeeDisclosure(raw, quote, { ...params, integration, swapper })
  const reportedSlippage = fees.slippage_bps ?? fees.slippageBps
  const quotedSlippageBps = reportedSlippage != null && reportedSlippage !== ''
    && Number.isFinite(Number(reportedSlippage)) && Number(reportedSlippage) >= 0
    ? Number(reportedSlippage) : undefined

  // Minimum output — Pioneer provides amountOutMin, fallback to slippage calc.
  const expectedNum = parseFloat(expectedOutputStr)
  const memoMinimum = /thor/i.test(`${integration} ${swapper ?? ''}`) ? thorMemoMinimum(memo) : undefined
  const minOut = memoMinimum ?? (quote.amountOutMin != null
    ? parseFloat(quote.amountOutMin)
    : expectedNum * (1 - (params.slippageBps ?? 100) / 10000))

  // Estimated time — prefer total_swap_seconds (full swap duration) over
  // inbound_confirmation_seconds (just the inbound leg, much shorter)
  const estimatedTime = raw.total_swap_seconds || quote.totalSwapSeconds
    || quote.estimatedTime || raw.inbound_confirmation_seconds || 600

  // A quoted floor is an exact settlement term, including for 18-decimal
  // destinations. Rounding it to eight places can increase the promised floor.
  const exactQuoteMinimum = quote.amountOutMin != null && /^\d+(?:\.\d+)?$/.test(String(quote.amountOutMin))
    ? String(quote.amountOutMin) : undefined
  const minOutStr = memoMinimum === undefined && exactQuoteMinimum !== undefined
    ? exactQuoteMinimum : minOut > 0 ? minOut.toFixed(8).replace(/\.?0+$/, '') : '0'

  // Minimum sell amount — solvers/protocols may refuse amounts below this floor
  // Check multiple field names across the response layers (Pioneer schema varies by swapper)
  const minAmountInRaw = quote.minAmountIn ?? best.minAmountIn ?? raw.min_amount_in ?? raw.minAmountIn
  let minAmountIn: string | undefined = minAmountInRaw != null ? String(minAmountInRaw) : undefined
  // THORChain-family routes publish recommended_min_amount_in — the floor
  // below which fixed outbound fees dominate and the chain refunds the swap
  // ("Emit asset less than price limit", minus another outbound fee). It is
  // ALWAYS 1e8 base units of the sell asset regardless of chain; only trusted
  // for THORChain routes — other swappers' units vary, so no generic fallback.
  if (!minAmountIn && /thor|maya/i.test(`${integration} ${swapper ?? ''}`)) {
    const rec = raw.recommended_min_amount_in ?? quote.recommended_min_amount_in ?? best.recommended_min_amount_in
    const recNum = rec != null ? Number(rec) : NaN
    if (Number.isFinite(recNum) && recNum > 0) {
      minAmountIn = (recNum / 1e8).toFixed(8).replace(/\.?0+$/, '')
    }
  }

  // For NEAR Intents ERC-20 routes, Pioneer embeds the 1Click deposit address in
  // txParams.recipientAddress (same as quote.meta.depositAddress). This is the
  // address funds are actually sent to — distinct from inboundAddress which may
  // resolve to the token contract for relay routes.
  const nearIntentsDepositAddress = near
    ? (txParams.recipientAddress || (quote.meta as any)?.depositAddress || undefined)
    : undefined

  // For NEAR Intents UTXO/Solana swaps, Pioneer sets refundTo = senderAddress and
  // includes it in txParams.senderAddress. Extracting it here lets swap.ts verify
  // the refund destination before the user signs (Layer 1 of the refund-safety check).
  const nearIntentsRefundTo = near
    ? (txParams.senderAddress as string | undefined) || quote.meta?.refundTo || undefined
    : undefined

  // Relay's /quote body (raw) names the order and its payout address. Only a
  // direct Relay quote carries that body; ShapeShift's Relay sub-route does not.
  const relayDeposits = Array.isArray(raw.steps) ? raw.steps
    .filter((step: any) => !['approve', 'approval'].includes(String(step.id).toLowerCase()))
    .flatMap((step: any) => Array.isArray(step.items) ? step.items : [])
    .map((item: any) => item?.data)
    .filter((data: any) => typeof data?.to === 'string' && typeof data?.data === 'string') : []
  // A Solana source ships instructions instead of calldata (Audit v9 V9-4).
  const relaySolanaDeposits = Array.isArray(raw.steps) ? raw.steps
    .filter((step: any) => !['approve', 'approval'].includes(String(step.id).toLowerCase()))
    .flatMap((step: any) => Array.isArray(step.items) ? step.items : [])
    .map((item: any) => item?.data)
    .filter((data: any) => Array.isArray(data?.instructions)) : []
  const isRelayOrder = /^relay$/i.test(String(integration ?? ''))
  // Desktop binds only an EVM or a Solana deposit to Relay's order. From any
  // other source (Bitcoin, TRON, …) nothing would compare the signed deposit's
  // address and amount with the order, so the route is refused (Audit v10 V10-2).
  if (isRelayOrder && !/^(eip155|solana):/.test(params.fromCaip)) {
    throw new Error(`Desktop cannot check a Relay deposit from ${params.fromCaip.split(':')[0]} against Relay's order, so this route is refused. Choose another route or source asset.`)
  }
  const relayOrder = isRelayOrder ? {
    requestId: typeof raw.requestId === 'string' ? raw.requestId : typeof quote.relayRequestId === 'string' ? quote.relayRequestId : undefined,
    recipient: typeof raw.details?.recipient === 'string' ? raw.details.recipient : undefined,
    // undefined is the legacy shape with no transaction body. A present but
    // ambiguous body must fail closed, even if its tracking id happens to match.
    // An EVM source signs Relay's calldata; a Solana source compiles Relay's instructions.
    ...(raw.steps === undefined ? {}
      : params.fromCaip.startsWith('eip155:') ? { deposit: relayDeposits.length === 1 ? {
        to: relayDeposits[0].to, data: relayDeposits[0].data,
        value: relayDeposits[0].value, chainId: relayDeposits[0].chainId,
      } : null }
      : { solanaDeposit: relaySolanaDeposits.length === 1 ? {
        instructions: relaySolanaDeposits[0].instructions,
        addressLookupTableAddresses: Array.isArray(relaySolanaDeposits[0].addressLookupTableAddresses)
          ? relaySolanaDeposits[0].addressLookupTableAddresses : [],
      } : null }),
  } : undefined

  const nearIntentsTracking = near ? {
    depositAddress: nearIntentsDepositAddress,
    refundTo: nearIntentsRefundTo,
    recipient: quote.meta?.recipient,
    originAsset: quote.meta?.originAsset,
    destinationAsset: quote.meta?.destinationAsset,
    sourceDecimals: quote.meta?.sourceDecimals,
    destinationDecimals: quote.meta?.destinationDecimals,
    minimumAmountOut: minOutStr,
  } : undefined

  return {
    expectedOutput: expectedOutputStr,
    minimumOutput: minOutStr,
    minimumOutputSource: memoMinimum !== undefined ? 'memo' : quote.amountOutMin != null ? 'quote' : 'estimate',
    requestedSlippageBps: params.slippageBps ?? 100,
    inboundAddress: inboundAddress || '',
    router,
    memo,
    expiry: expiry == null ? undefined : Number(expiry),
    fees: {
      affiliate: String(affiliateFee),
      outbound: String(outboundFee),
      totalBps: Number(totalBps),
      ...feeDisclosure,
    },
    estimatedTime: Number(estimatedTime),
    warning: raw.warning || quote.warning || undefined,
    // Preserve the conservative value used by existing warning guards, while
    // keeping a missing provider measurement distinct for the review display.
    slippageBps: quotedSlippageBps ?? (params.slippageBps ?? 100),
    quotedSlippageBps,
    integration,
    swapper,
    relayTx,
    ...(relayOrder ? { relayOrder } : {}),
    minAmountIn,
    nearIntentsDepositAddress,
    nearIntentsRefundTo,
    nearIntentsTracking,
  }
}

// ── Assets parsing ──────────────────────────────────────────────────

/**
 * Parse a raw Pioneer GetAvailableAssets response into SwapAsset[].
 * Pure function — no network calls, no side effects.
 */
export function parseAssetsResponse(resp: any): SwapAsset[] {
  const outer = resp?.data || resp
  const inner = outer?.data || outer
  if (!inner) throw new Error('Pioneer GetAvailableAssets returned empty response')

  const rawAssets: any[] = inner.assets || inner
  if (!Array.isArray(rawAssets)) {
    throw new Error('Pioneer GetAvailableAssets: unexpected response shape')
  }

  const assets: SwapAsset[] = []

  for (const raw of rawAssets) {
    const thorAsset = raw.asset || raw.thorAsset || raw.name
    if (!thorAsset) continue

    const parsed = parseThorAsset(thorAsset)
    const ourChainId = THOR_TO_CHAIN[parsed.chain]
    if (!ourChainId) continue

    const chainDef = CHAINS.find(c => c.id === ourChainId)
    if (!chainDef) continue

    const isToken = !!parsed.contractAddress

    // CAIP is required for tokens — pioneer-server's swap-config controller
    // ALWAYS emits it (verified live; the response is keyed on CAIP). If a
    // token entry arrives without one, that's a malformed Pioneer response;
    // dropping the asset is safer than falling back to the native chain CAIP,
    // which would silently quote / attach the wrong asset (e.g. ETH.USDT
    // routing as eip155:1/slip44:60 — native ETH).
    let caip: string
    if (isToken) {
      if (!raw.caip) {
        console.warn(`[swap] dropping token ${thorAsset} — pioneer-server response missing caip`)
        continue
      }
      caip = raw.caip
    } else {
      // Native: chainDef.caip is correct by definition (chain native = chain CAIP).
      caip = raw.caip || chainDef.caip
    }

    // A provider's old HYPE metadata must not override the configured mainnet
    // identity. In particular, chain 2868 is not an alternate name for 999.
    if (chainDef.id === 'hyperliquid' && (
      caip.split('/')[0] !== chainDef.networkId || (!isToken && caip !== chainDef.caip)
    )) continue

    assets.push({
      asset: thorAsset,
      chainId: ourChainId,
      symbol: raw.symbol || parsed.symbol,
      name: raw.name || (isToken ? `${parsed.symbol} (${chainDef.coin})` : chainDef.coin),
      chainFamily: chainDef.chainFamily,
      decimals: nativeSwapAssetDecimals({ chainId: ourChainId, caip }) ?? raw.decimals ?? chainDef.decimals,
      caip,
      contractAddress: parsed.contractAddress,
      icon: raw.icon || raw.image,
    })
  }

  return assets
}

/** Convert our chain CAIP + asset info into the CAIP format Pioneer Quote expects.
 *
 *  Prefer the canonical caip from the cached SwapAsset list (pioneer is the
 *  source of truth — it knows that TRON tokens use `/token:T...` with the
 *  case-sensitive base58 address, while EVM tokens use `/erc20:0x...`). The
 *  reconstruct path only fires when we don't have a cached asset (e.g. the
 *  legacy code path passing arbitrary thor-asset strings).
 *
 *  The bug this guards against: reconstructing always emitted `/erc20:` and
 *  preserved THORChain's uppercase form of the contract address. For TRON
 *  USDT, that produced `tron:.../erc20:TR7NHQJ...` instead of pioneer's
 *  canonical `tron:.../token:TR7NHqj...`, and pioneer-router rejected the
 *  quote with "No quotes available". */
export function assetToCaip(thorAsset: string, knownAssets?: SwapAsset[]): string {
  // Prefer the canonical caip pioneer gave us — it has the right namespace
  // (/token: vs /erc20:) and the right case for chains where it matters.
  const known = knownAssets?.find(a => a.asset === thorAsset)
  if (known?.caip) return known.caip

  const parsed = parseThorAsset(thorAsset)
  const ourChainId = THOR_TO_CHAIN[parsed.chain]
  if (!ourChainId) throw new Error(`Unsupported THORChain chain: ${parsed.chain}`)

  const chainDef = CHAINS.find(c => c.id === ourChainId)
  if (!chainDef) throw new Error(`No chain def for: ${ourChainId}`)

  if (parsed.contractAddress) {
    // Token namespace differs by chain family. Without a cached SwapAsset
    // we can only pick the right namespace heuristically — and for TRON we
    // can't recover the case-sensitive base58 address from THORChain's
    // uppercased form, so the result may still be invalid. Callers that
    // need TRON tokens should pass `knownAssets` so we hit the canonical
    // path above.
    const tokenNamespace = chainDef.chainFamily === 'tron' ? 'token' : 'erc20'
    return `${chainDef.networkId}/${tokenNamespace}:${parsed.contractAddress}`
  }

  // Native asset — use the chain's CAIP-19
  return chainDef.caip
}

// ── Swap deposit addresses on the report card ───────────────────────────────

type SwapReportLine = { code: string; message: string; severity: 'info' | 'warning' | 'danger' }
type SwapReportLines = { findings: SwapReportLine[]; limitations: SwapReportLine[] }

/**
 * The deposit address a swap's EVM transaction pays, read from the bytes to be
 * signed and never from a quote field. A coin source pays `to`. A token source
 * pays the transfer's recipient, and only when `to` is that token's own
 * contract and no coin moves; anything else is not a simple deposit.
 */
export function swapDepositAddressFromTx(tx: { to?: string; data?: string; value?: string } | undefined, fromCaip: string): string | undefined {
  if (typeof tx?.to !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(tx.to)) return undefined
  if (tx.data != null && typeof tx.data !== 'string') return undefined
  const data = String(tx.data || '0x').toLowerCase()
  const { isToken, contractAddress } = parseCaip(fromCaip)
  if (!isToken) return data === '0x' ? tx.to : undefined
  let movesCoin = true
  try { movesCoin = BigInt(tx.value || 0) !== 0n } catch { /* unreadable value: not a simple deposit */ }
  return !movesCoin && /^0xa9059cbb0{24}[0-9a-f]{104}$/.test(data) && contractAddress?.toLowerCase() === tx.to.toLowerCase()
    ? `0x${data.slice(34, 74)}` : undefined
}

/** Said of every swap that pays a provider's deposit address, whoever the provider is. */
export function swapDepositFindings(provider: string | undefined): SwapReportLines {
  return {
    findings: [{
      code: 'SWAP_PROVIDER',
      message: `Pioneer routes this swap through ${provider || 'a swap provider'}: the transfer pays a one-time deposit address.`,
      severity: 'info',
    }],
    limitations: [{
      code: 'DEPOSIT_ADDRESS_NOT_DEVICE_VERIFIED',
      message: 'Your KeepKey shows the deposit address but cannot tell who owns it. Compare the address on the device with the one above.',
      severity: 'warning',
    }],
  }
}

/** 1Click's "no such deposit address" answer. Any other 404 (a moved or
 *  retired endpoint) is not an answer about the address. */
export function nearIntentsSaysUnknownAddress(httpStatus: number, body: any, expected?: { address: string; network: string }): boolean {
  if (httpStatus !== 404 || typeof body?.message !== 'string') return false
  const match = /^Deposit address (\S+) not found$/.exec(body.message)
  return !!match && (!expected || sameNearDeposit(expected.network, match[1], expected.address))
}

/**
 * What NEAR Intents itself has on record for a deposit address (1Click
 * /v0/status?depositAddress=…), as report lines; `status` is undefined when it
 * could not be read and null when NEAR Intents does not know the address. The address reaches Desktop through Pioneer; this is the
 * second, independent source. Amounts and assets are not compared here.
 */
export function nearIntentsDepositFindings(
  status: any,
  expected: { depositAddress: string; from?: string; recipient?: string; now?: number },
): SwapReportLines {
  const bare = (a: string) => a.startsWith('bitcoincash:') ? a.slice('bitcoincash:'.length) : a
  const same = (a?: string, b?: string) => !!a && !!b
    && (a.startsWith('0x') && b.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : bare(a) === bare(b))
  const findings: SwapReportLine[] = []
  const limitations: SwapReportLine[] = []
  const danger = (code: string, message: string) => { findings.push({ code, message, severity: 'danger' }) }
  if (status === null) {
    danger('NEAR_INTENTS_UNKNOWN_ADDRESS', 'NEAR Intents does not know this deposit address. Do not sign.')
    return { findings, limitations }
  }
  const request = status?.quoteResponse?.quoteRequest
  const quote = status?.quoteResponse?.quote
  if (!request || !quote?.depositAddress) {
    limitations.push({
      code: 'NEAR_INTENTS_UNCONFIRMED',
      message: 'NEAR Intents could not be asked about this deposit address, so only Pioneer vouches for it.',
      severity: 'warning',
    })
    return { findings, limitations }
  }
  if (!same(quote.depositAddress, expected.depositAddress)) {
    danger('NEAR_INTENTS_ADDRESS_MISMATCH', `NEAR Intents answered for a different deposit address (${quote.depositAddress}). Do not sign.`)
    return { findings, limitations }
  }
  if (status.status !== 'PENDING_DEPOSIT') danger('NEAR_INTENTS_NOT_WAITING',
    `NEAR Intents reports this deposit address as ${String(status.status)}, not waiting for a deposit. Get a new quote.`)
  const party = (label: string, theirs: string | undefined, onChain: boolean, mine: string | undefined) => {
    if (!theirs) danger('NEAR_INTENTS_FIELD_MISSING', `NEAR Intents did not say where it ${label}.`)
    else if (!onChain) danger('NEAR_INTENTS_NOT_ON_CHAIN', `NEAR Intents ${label} ${theirs} inside NEAR Intents, not to an address on the chain. Do not sign.`)
    else if (!mine) findings.push({ code: 'NEAR_INTENTS_UNCOMPARED', message: `NEAR Intents has this deposit address down as: ${label} ${theirs}. Check that it is yours.`, severity: 'warning' })
    else if (!same(theirs, mine)) danger('NEAR_INTENTS_MISMATCH', `NEAR Intents ${label} ${theirs}, which is not your address ${mine}. Do not sign.`)
    else findings.push({ code: 'NEAR_INTENTS_CONFIRMED', message: `NEAR Intents confirms this deposit address ${label} ${theirs} (yours).`, severity: 'info' })
  }
  party('pays out to', request.recipient, request.recipientType === 'DESTINATION_CHAIN', expected.recipient)
  party('refunds to', request.refundTo, request.refundType === 'ORIGIN_CHAIN', expected.from)
  const deadline = Date.parse(request.deadline)
  // An unreadable deadline is not a deadline in the future.
  if (!(deadline > (expected.now ?? Date.now()))) danger('NEAR_INTENTS_QUOTE_EXPIRED',
    `This quote's deposit deadline (${String(request.deadline)}) has passed or cannot be read. Get a new quote.`)
  return { findings, limitations }
}

/**
 * Whether a Solana wire transaction compiles exactly Relay's deposit
 * instructions (Audit v9 V9-4): same programs, data and accounts, in order.
 * Pioneer compiles them with every account inline; its fallback for large
 * routes loads some from lookup tables, which only the tables Relay named
 * may supply. Anything unreadable does not match.
 */
export function relaySolanaTxMatchesDeposit(deposit: RelaySolanaDeposit | null | undefined, serializedTx: string | undefined, resolvedAccounts?: readonly string[]): boolean {
  if (!deposit || !Array.isArray(deposit.instructions) || deposit.instructions.length === 0 || !serializedTx) return false
  try {
    const wire = Uint8Array.from(Buffer.from(serializedTx, 'base64'))
    const message = parseSolanaMessage(solanaMessageSlice(wire, parseSolanaTx(wire)))
    const keys = message.staticAccounts.map(key => bs58.encode(key))
    const tables = new Set(deposit.addressLookupTableAddresses ?? [])
    if (!message.altEntries.every(entry => tables.has(bs58.encode(entry.accountKey)))) return false
    const loaded = message.altEntries.reduce((n, entry) => n + entry.writableIndices.length + entry.readonlyIndices.length, 0)
    // The quote-time check may only know the table IDs. At review, match
    // each actual loaded key from the device-verifiable LUT proof as well.
    if (resolvedAccounts) {
      if (resolvedAccounts.length !== loaded) return false
      for (const account of resolvedAccounts) {
        const key = Buffer.from(account, 'base64')
        if (key.length !== 32 || key.toString('base64') !== account) return false
        keys.push(bs58.encode(Uint8Array.from(key)))
      }
      // A compiler merges every use of a key, including the writable fee
      // payer. Compare effective privileges, even for repeated accounts.
      const privileges = new Map<string, { signer: boolean; writable: boolean }>()
      privileges.set(keys[0], { signer: true, writable: true })
      for (const ix of deposit.instructions) {
        if (!privileges.has(ix.programId)) privileges.set(ix.programId, { signer: false, writable: false })
        for (const key of ix.keys ?? (ix as any).accounts) {
          if (typeof key.isSigner !== 'boolean' || typeof key.isWritable !== 'boolean') return false
          const prior = privileges.get(key.pubkey)
          privileges.set(key.pubkey, { signer: !!prior?.signer || key.isSigner, writable: !!prior?.writable || key.isWritable })
        }
      }
      const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = message.header
      const count = message.staticAccounts.length
      const writableLoaded = message.altEntries.reduce((n, entry) => n + entry.writableIndices.length, 0)
      if (keys.length !== privileges.size || new Set(keys).size !== keys.length || keys.some((key, i) => {
        const want = privileges.get(key)
        const signer = i < numRequiredSignatures
        const writable = signer ? i < numRequiredSignatures - numReadonlySignedAccounts
          : i < count ? i < count - numReadonlyUnsignedAccounts : i < count + writableLoaded
        return !want || want.signer !== signer || want.writable !== writable
      })) return false
    }
    if (message.instructions.length !== deposit.instructions.length) return false
    return message.instructions.every((ix, i) => {
      const want = deposit.instructions[i]
      // Same encoding rule as Pioneer: hex when every character is hex, else base64.
      const wantData = typeof want?.data !== 'string' || want.data === '' ? Buffer.alloc(0)
        : /^[0-9a-fA-F]+$/.test(want.data) ? Buffer.from(want.data, 'hex') : Buffer.from(want.data, 'base64')
      const wantKeys: Array<{ pubkey: string }> = (want as any)?.keys ?? (want as any)?.accounts ?? []
      return keys[ix.programIdIndex] === want?.programId
        && Buffer.from(ix.data).toString('hex') === wantData.toString('hex')
        && ix.accountIndices.length === wantKeys.length
        && ix.accountIndices.every((index, j) => index < keys.length
          ? keys[index] === wantKeys[j]?.pubkey
          : !resolvedAccounts && index < keys.length + loaded)
    })
  } catch {
    return false
  }
}

/**
 * A Relay order must pay the recipient the user entered (audit v4 H1). Relay's
 * public API has no pre-deposit lookup of an order's recipient (requests/v2 is
 * empty until the deposit lands; v3 needs an API key), so the source is Relay's
 * own /quote body, bound to the exact source transaction. Returns the
 * order's recipient; throws when it differs, is missing, or names another order.
 */
export function assertRelayOrderRecipient(quote: SwapQuote, recipient: string, destinationChain?: Pick<ChainDef, 'id' | 'chainFamily'>): string {
  const order = quote.relayOrder
  const funded = extractRelayRequestId(quote.relayTx?.data)
  let matches = true
  if (order?.deposit !== undefined) {
    const deposit = order.deposit, tx = quote.relayTx
    try {
      matches = !!deposit && !!tx && sameAddress(deposit.to, tx.to, { id: 'evm', chainFamily: 'evm' })
        && typeof deposit.data === 'string' && deposit.data.toLowerCase() === tx.data.toLowerCase()
        && Number.isSafeInteger(Number(deposit.chainId)) && Number(deposit.chainId) === Number(tx.chainId)
        && typeof deposit.value === 'string' && /^(?:\d+|0x[0-9a-f]+)$/i.test(deposit.value)
        && BigInt(deposit.value) === BigInt(tx.value)
    } catch { matches = false }
  } else if (order?.solanaDeposit !== undefined) {
    matches = relaySolanaTxMatchesDeposit(order.solanaDeposit, quote.relayTx?.serializedTx)
  } else if (funded) {
    // Older quote bodies did use the same bytes32 for tracking and deposits.
    matches = funded === order?.requestId?.toLowerCase()
  }
  if (!matches) {
    throw new Error('This Relay quote describes a different Relay order than the deposit it asks you to sign. Do not proceed — get a new quote.')
  }
  const theirs = order?.recipient?.trim()
  if (!theirs) throw new Error('Relay did not say who this order pays out to, so Desktop cannot check the recipient. Do not proceed — get a new quote.')
  if (!sameAddress(theirs, recipient, destinationChain)) throw new Error(`Relay's order pays out to ${theirs}, which is not the recipient you entered (${recipient}). Do not proceed.`)
  return theirs
}
