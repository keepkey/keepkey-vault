/**
 * Swap service — Pioneer API integration for cross-chain swaps.
 *
 * ALL swap data flows through Pioneer (api.keepkey.info):
 *   - Available assets: Pioneer GetAvailableAssets
 *   - Quotes: Pioneer Quote (aggregates THORChain, ShapeShift, ChainFlip, etc.)
 *   - Execution: builds, signs (on device), and broadcasts swap txs
 *
 * Fail fast if Pioneer is down. NEAR plain-deposit quotes additionally verify
 * the registered deposit and refund record directly with 1Click.
 */
import { confirmsUnverifiedTx } from '../shared/unverified-tx'
import { CHAINS, btcTaprootSupported, supportedBtcScriptTypes, btcAccountPath, evmAddressPath } from '../shared/chains'
import { matchesSwapReceiveAddress, swapReceiveRequest } from '../shared/swap-receive'
import type { ChainDef } from '../shared/chains'
import type { SwapAsset, SwapQuote, SwapQuoteParams, ExecuteSwapParams, SwapResult, RuntimeProviderNamed, SolanaNonceInfo, SolanaNonceSetupResult } from '../shared/types'
import { SOLANA_BLIND_SIGNING_REQUIRED, SOLANA_NONCE_SETUP_REQUIRED, evmAdvancedModeRequiredMessage } from '../shared/types'
import { SOLANA_SIGN_SECONDS } from '../shared/solana-sign-window'
import { toDeviceError, deviceErrorMessage } from '../shared/device-error'
import { resolveEvmSchema } from './evm-schema-registry'
import { resolveErc7730ForCall, signWithErc7730Fallback } from './erc7730-resolver'
import { trustRuntimeSigner, type RuntimeEvmSigner } from './evm-runtime-metadata'
import { nameRuntimeProvider, resolveProviderTxMetadata } from './clearsign-providers'
import { evmCallRequiresAdvancedMode } from './evm-signing-policy'
import { selectSwapRoute, isRelaySolverDeposit } from './swap-route-selection'
import { resolveSwapEvmSchema } from './swap-evm-review'
import { supportsOneClick, oneClickDirection, ONE_CLICK_USDT } from '../shared/near-oneclick'
import { bindOneClickQuote, quoteOneClick, requireOneClick, oneClickExpectation } from './near-oneclick'
import { oneClickRoute, previewOneClickPayment, signOneClickSwap } from './near-oneclick-sign'
import { assertPrebuiltSwapExecution, assertSwapExecutionService } from './swap-preflight'
import { nearNetwork } from '../shared/near-deposit'
import { bindNearEthOrder, nearEthPlan } from './near-eth-swap'
import { nearUtxoPayout } from './near-swap-order'
import { NEAR_SWAP_ORDER_CAPABILITY, supportsNearEthOrder } from '../shared/near-swap-order'
import { bindNearZcashOrder, nearZcashPlan } from './near-zcash-swap'
import type { NearZcashReviewPhase } from './swap-quote-lease'
import { assertNearEthDeposit, assertNearIntentsPlainDeposit } from './near-intents-deposit'
import { deviceOperationContext } from './device-operation'
import { bufferedSwapGasLimit } from '../shared/swap-gas'
import bs58 from 'bs58'
import { SOLANA_V1_PREFIX } from './solana-tx'
import { planSolanaSwapReview, type SolanaSwapReview } from './solana-two-step-swap'
import { signSolanaTwoStep, verifySolanaLifetime } from './solana-two-step'
import { withFreshBlockhash } from './solana-effects'
import { validateSolanaV1SigningRequest } from './solana-signing'
import { requiresSolanaBlindSigningConsent, solanaFirmwareCannotSign } from './solana-consent'
import { certifiedSolanaProofApplies, findCertifiedSolanaProof } from './solana-certified-registry'
import { hasCompleteCertifiedSolanaEnvelope, supportsCertifiedClearSign, supportsSolanaV1 } from './solana-certified-policy'
import { getPioneer, getPioneerApiBase } from './pioneer'
import { DEFAULT_PIONEER_API_BASE } from '../shared/pioneer-server'
import { explainTronHalt } from './swap-provider-reasons'
import { planNonceRewrite, getNonceStatus, buildNonceSetupTx, holdNonceUntilUsed, type NonceRpc, type NonceHoldDeps } from './solana-nonce'
import { DEFAULT_SOLANA_RPC_ENDPOINT, type AltAccountFetcher } from './solana-alt'
import { pioneerSupportsRelaySolverDeposit } from '../shared/swap-server-capabilities'
import { isNearIntentsPlainDepositSource, isNearIntentsRoute, isPlainSwapDeposit } from '../shared/swap-deposit-routing'
import { encodeDepositWithExpiry, encodeApprove, parseUnits, toHex, readPioneerBalance } from './txbuilder/evm'
import { getEvmGasPrice, getEvmFeeData, getEvmNonce, getEvmBalance, getErc20Allowance, getErc20Balance, getErc20Decimals, broadcastEvmTx, EvmSignerVerificationError, EvmBroadcastMismatchError, waitForApprovalReceipt, estimateGas, isPioneerEvmSource } from './evm-rpc'
import * as txb from './txbuilder'
import { normalizeBchAddress } from './txbuilder'
import { deriveUtxoKeys } from './audit-utxo'
import { utxoAccountScriptPaths } from './chain-scan'
import { assertXrpMemoSupported } from './xrp-memo'
import { chainAtPath } from '../shared/chain-accounts'
import type { XpubInfo } from './txbuilder/utxo'
import { isBurnAddress, sameAddress, validateAddress } from '../shared/address-validation'
import { thorMemoDestination } from '../shared/swap-risk'
import { assetSymbol } from './swap-fees'
// Re-export pure parsing functions (used by tests + this module)
// assetToCaip is exported for backwards-compat (legacy code that hydrates old
// history rows without CAIP). The swap quote/execute path no longer uses it —
// vault is CAIP-native end-to-end.
export { parseAssetsResponse, parseQuoteResponse, assetToCaip } from './swap-parsing'
import {
  assertRelayOrderRecipient,
  assertSwapMemoFitsSource,
  parseQuoteResponse,
  parseAssetsResponse,
  parseSwapQuoteError,
  isNativeDepositCaip,
} from './swap-parsing'

const TAG = '[swap]'

/** The allowance could not be read; the swap is refused rather than read as 0. */
class Erc20AllowanceUnreadable extends Error {}
function allowanceUnreadable(spender: string, tokenContract: string, cause: unknown): Erc20AllowanceUnreadable {
  const reason = cause instanceof Error ? cause.message : String(cause)
  return new Erc20AllowanceUnreadable(
    `Could not read the ${tokenContract} allowance for ${spender} (${reason}). ` +
    `Refusing to build the swap: an approve against an unknown allowance can revert. Try again.`,
  )
}

/** Calldata of the approve transactions a swap needs, in signing order. Tokens
 * like mainnet USDT revert approve(x) while a nonzero allowance stands, so a
 * leftover allowance below the amount is reset to 0 first (Audit v9 B8). */
function erc20ApproveCalls(spender: string, current: bigint, needed: bigint): string[] {
  if (current >= needed) return []
  const approve = encodeApprove(spender, needed)
  return current > 0n ? [encodeApprove(spender, 0n), approve] : [approve]
}
/** The device refused the swap's ERC-7730 definition with AdvancedMode on.
 *  SwapDialog shows it on the review step, whose preview is rebuilt. Must not
 *  contain "AdvancedMode" (that routes to the opt-in panel). */
export const ERC7730_SWAP_REREVIEW = 'Your KeepKey could not show this swap from its ClearSign description, so nothing was signed. '
  + 'Review the swap again: it now has to be blind-signed.'

/**
 * After the device refused a swap's ERC-7730 definition. The swap card said the
 * device shows the call, and without the definition it signs blind, so it is
 * never signed under that card: AdvancedMode off goes to the opt-in panel
 * (assertEvmSignable); on, back to review, where the rebuilt preview has no
 * definition (refused this session) and reads as the blind call.
 */
export function stopSwapAfterErc7730Refusal(assertEvmSignable: (tx: any) => void): (plain: any) => never {
  return (plain) => {
    assertEvmSignable(plain)
    throw new Error(ERC7730_SWAP_REREVIEW)
  }
}

// CAIP-2 of Bitcoin mainnet (genesis-hash-keyed, canonical, immutable).
// Used to gate BTC-only behavior — the cached btc-account-manager and the
// per-scriptType lazy derive only apply to BTC. Comparing against this
// constant is durable across renames of `ChainDef.id`; matches the same
// constant defined in sweep-engine.ts and rest-sweep.ts.
const BTC_NETWORK_ID = 'bip122:000000000019d6689c085ae165831e93'
const isBitcoin = (c: ChainDef) => c.networkId === BTC_NETWORK_ID

// isNativeDepositCaip lives in swap-parsing.ts (single source of truth — the
// quote parser and this build path MUST agree on what's a MsgDeposit, or one
// throws "missing inbound address" while the other would have built fine).

// CAIP namespace parser is shared with the picker so a future namespace
// addition (Solana SPL, etc.) only needs editing in one place.
import { parseCaip } from '../shared/swap-discovery'
import { relayFallbackTip, relaySignedFees } from './relay-fees'
import { pioneerGasQuoteWei, swapGasFallbackWei, swapGasFloorWei, swapGasMinimumWei, swapGasPriceWei } from './swap-gas-floor'
import {
  DEFAULT_SLIPPAGE_BPS,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  normalizeSlippageBps,
} from '../shared/slippage'

/** True for ERC-20 / BEP-20 / TRC-20 token sources. */
function isTokenCaip(caip: string): boolean {
  return parseCaip(caip).isToken
}

/** Extract the contract/token address from a CAIP-19, or null for native
 *  assets. Returns the raw form (CAIP preserves source case — EVM lowercase,
 *  Tron base58 case-sensitive). Caller is responsible for case normalization. */
function extractContractFromCaip(caip: string): string | null {
  return parseCaip(caip).contractAddress ?? null
}

/** Debug log — gated behind SWAP_DEBUG=1 (env) or localStorage `swap.debug=1`.
 *  Used in place of console.log for high-volume per-swap chatter. console.warn /
 *  console.error are deliberately *not* gated — those still ship in prod. */
const SWAP_DEBUG = ((): boolean => {
  try {
    if (typeof process !== 'undefined' && process.env?.SWAP_DEBUG === '1') return true
    if (typeof localStorage !== 'undefined' && localStorage.getItem('swap.debug') === '1') return true
  } catch { /* noop */ }
  return false
})()
const swapLog = (...args: any[]): void => { if (SWAP_DEBUG) console.log(...args) }

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

/** Format a bigint wei value as a human-readable string (avoids Number() precision loss for large values) */
function formatWei(wei: bigint, decimals = 18): string {
  const whole = wei / 10n ** BigInt(decimals)
  const frac = wei % 10n ** BigInt(decimals)
  const fracStr = frac.toString().padStart(decimals, '0').slice(0, 6).replace(/0+$/, '')
  return fracStr ? `${whole}.${fracStr}` : `${whole}`
}

/** Chain-aware gas limits for depositWithExpiry — L2s need more for L1 data posting */
const DEPOSIT_GAS_LIMITS: Record<string, bigint> = {
  ethereum: 120000n,
  polygon: 120000n,
  avalanche: 120000n,
  bsc: 120000n,
  base: 200000n,
  arbitrum: 300000n,  // Arbitrum gas units != mainnet gas units
  optimism: 200000n,
}

// Router/inbound-address validation belongs in pioneer-router (which runs
// each integration's own checks before returning a quote). The vault trusts
// the router string Pioneer hands back. Kept here as a comment so future
// readers don't reintroduce a redundant check on the client side.

// ── Pool/Asset fetching via Pioneer ─────────────────────────────────

let assetCache: SwapAsset[] = []
let assetCacheTime = 0
let pendingAssets: Promise<SwapAsset[]> | undefined
const ASSET_CACHE_TTL = 5 * 60_000 // 5 minutes

/** Invalidate the asset cache (e.g., after Pioneer reconnects) */
export function clearSwapCache(): void {
  assetCache = []
  assetCacheTime = 0
  pendingAssets = undefined
}

/** Search Pioneer's full asset discovery database (not just swap-pool tokens).
 *  Uses the SearchAssets swagger operation (/discovery/search).
 *  Returns SwapAsset[] so the frontend can show them with assessAvailability. */
export async function searchDiscoveryAssets(query: string): Promise<SwapAsset[]> {
  const pioneer = await getPioneer()
  let resp: any
  try {
    resp = await pioneer.SearchAssets({ q: query, limit: 30 })
  } catch (e: any) {
    console.warn(`[swap] SearchAssets failed: ${e.message}`)
    return []
  }
  const results: any[] = resp?.data ?? []
  const assets: SwapAsset[] = []
  for (const item of results) {
    const caip: string = item.assetId
    if (!caip) continue
    const chainCaip2: string = item.chainId
    if (!chainCaip2) continue
    const chain = CHAINS.find(c => c.networkId === chainCaip2)
    if (!chain) continue
    const slashIdx = caip.indexOf('/')
    const tokenPart = slashIdx >= 0 ? caip.slice(slashIdx + 1) : ''
    const contractAddress = tokenPart.startsWith('erc20:') ? tokenPart.slice(6)
      : tokenPart.startsWith('token:') ? tokenPart.slice(6)
      : tokenPart.startsWith('bep20:') ? tokenPart.slice(6)
      : undefined
    assets.push({
      asset: `${chain.id.toUpperCase()}.${item.symbol}`,
      chainId: chain.id,
      symbol: item.symbol,
      name: item.name,
      chainFamily: chain.chainFamily,
      decimals: typeof item.precision === 'number' ? item.precision : chain.decimals,
      caip,
      contractAddress,
      icon: item.icon,
    })
  }
  return assets
}

/** The asset page and swap picker often open together. Share their read, but
 * let an explicit Retry start a new one if Pioneer is still failing over. */
export async function getSwapAssets(retry = false): Promise<SwapAsset[]> {
  if (assetCache.length > 0 && Date.now() - assetCacheTime < ASSET_CACHE_TTL) {
    return assetCache
  }
  if (pendingAssets && !retry) return pendingAssets

  const request = fetchSwapAssets()
  pendingAssets = request
  try {
    const assets = await request
    // A late response must not replace a retry or repopulate a cleared cache.
    if (pendingAssets === request) {
      assetCache = assets
      assetCacheTime = Date.now()
    }
    return assets
  } finally {
    if (pendingAssets === request) pendingAssets = undefined
  }
}

async function fetchSwapAssets(): Promise<SwapAsset[]> {
  const pioneer = await getPioneer()
  swapLog(`${TAG} Fetching available swap assets from Pioneer...`)

  const resp = await pioneer.GetAvailableAssets()
  const assets = parseAssetsResponse(resp)

  // Ensure RUNE is always included (may not be in pools list)
  if (!assets.find(a => a.asset === 'THOR.RUNE')) {
    const thorDef = CHAINS.find(c => c.id === 'thorchain')
    if (thorDef) {
      assets.unshift({
        asset: 'THOR.RUNE',
        chainId: 'thorchain',
        symbol: 'RUNE',
        name: 'THORChain',
        chainFamily: 'cosmos',
        decimals: 8,
        caip: thorDef.caip,
      })
    }
  }

  // Pioneer's /swap/available-assets historically omitted TRON entirely
  // even though /quote happily quotes TRON.TRX and TRON.USDT-TR7N... via
  // THORChain (both pools verified Available against thornode). Pioneer PR
  // #37 fixed this for both, but if a future deploy re-includes only one
  // (different whitelist policy, drift, etc.) the all-or-nothing shim
  // below would silently drop the other. Check each asset independently
  // so partial pioneer coverage doesn't regress us. Same posture as the
  // THOR.RUNE entry above.
  const tronDef = CHAINS.find(c => c.id === 'tron')
  if (tronDef) {
    if (!assets.find(a => a.asset === 'TRON.TRX')) {
      assets.push({
        asset: 'TRON.TRX',
        chainId: 'tron',
        symbol: 'TRX',
        name: 'Tron',
        chainFamily: 'tron',
        decimals: 6,
        caip: tronDef.caip,
      })
    }
    if (!assets.find(a => a.asset === 'TRON.USDT-TR7NHQJEKQXGTCI8Q8ZY4PL8OTSZGJLJ6T')) {
      assets.push({
        asset: 'TRON.USDT-TR7NHQJEKQXGTCI8Q8ZY4PL8OTSZGJLJ6T',
        chainId: 'tron',
        symbol: 'USDT',
        name: 'Tether (TRON)',
        chainFamily: 'tron',
        decimals: 6,
        contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
        caip: 'tron:0x2b6653dc/token:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      })
    }
  }

  // THORChain bank tokens TCY and RUJI have live THORChain pools (THOR.TCY,
  // THOR.RUJI verified against thornode) but aren't always in Pioneer's
  // available-assets list. Same defensive shim as RUNE/TRON above — keyed by
  // their `/denom:` caip so the quote path routes them via THORChain.
  //
  // contractAddress = the bank denom: SwapDialog keys token-vs-native balance on
  // contractAddress (matched against the portfolio token's contractAddress,
  // which getBalances sets to the denom). WITHOUT it these fall through to the
  // native RUNE balance, so max/validation/price would quote against RUNE.
  const thorBankDef = CHAINS.find(c => c.id === 'thorchain')
  if (thorBankDef) {
    if (!assets.find(a => a.asset === 'THOR.TCY')) {
      assets.push({
        asset: 'THOR.TCY', chainId: 'thorchain', symbol: 'TCY', name: 'TCY',
        chainFamily: 'cosmos', decimals: 8, contractAddress: 'tcy',
        caip: 'cosmos:thorchain-mainnet-v1/denom:tcy',
      })
    }
    if (!assets.find(a => a.asset === 'THOR.RUJI')) {
      assets.push({
        asset: 'THOR.RUJI', chainId: 'thorchain', symbol: 'RUJI', name: 'Rujira',
        chainFamily: 'cosmos', decimals: 8, contractAddress: 'x/ruji',
        caip: 'cosmos:thorchain-mainnet-v1/denom:x/ruji',
      })
    }
  }

  swapLog(`${TAG} Loaded ${assets.length} swap assets from Pioneer`)
  return assets
}

// ── Quote fetching via Pioneer ──────────────────────────────────────

function assertNotBurnRecipient(address: string | undefined): void {
  if (address && isBurnAddress(address)) {
    throw new Error(`Swap recipient ${address.trim()} is a burn address: funds sent there can never be recovered. Enter a different recipient.`)
  }
}

/** The recipient must be an address of the destination network (audit v4 V3):
 *  a mistyped EIP-55 checksum or a .eth name never reaches Pioneer or the signer.
 *  Chains sharing a networkId (zcash/zcash-shielded) accept either format. */
function assertRecipientFormat(address: string | undefined, toCaip: string | undefined): void {
  const networkId = toCaip?.split('/')[0]
  if (!address || !networkId) return
  const chains: ChainDef[] = CHAINS.filter(c => c.networkId === networkId)
  if (!chains.length && networkId.startsWith('eip155:')) chains.push({ chainFamily: 'evm' } as ChainDef)
  if (!chains.length || chains.some(c => validateAddress(address, c).valid)) return
  throw new Error(`Swap recipient ${address.trim()} is not a valid address for this network (${validateAddress(address, chains[0]).error}). Copy it again from the source.`)
}

type TrackedUtxoPaths = (chain: ChainDef) => ReturnType<typeof utxoAccountScriptPaths>

// The app can request a payout account, but only the current wallet's
// own tracked paths can authorize a nonzero Litecoin account.
function trackedLitecoinAccounts(chain: ChainDef, accountIndex: number, getPaths?: TrackedUtxoPaths) {
  if (chain.id !== 'litecoin' || accountIndex === 0) return
  return getPaths?.(chain).map(({ path }) => path[2] - 0x80000000)
}

/** Fetch a swap quote from Pioneer (aggregated across DEXes) */
export async function getSwapQuote(params: SwapQuoteParams, device: {
  firmwareVersion?: string; capabilities?: readonly number[]
  getTrackedUtxoPaths?: TrackedUtxoPaths
} = {}): Promise<SwapQuote> {
  if (!params.amount || parseFloat(params.amount) <= 0) {
    throw new Error('Amount must be greater than 0')
  }

  // Slippage policy: 0 is rejected (no protection = funds at risk on any
  // volatile pair). Anything outside [10, 5000] bps is clamped to that range.
  // Default to 100 bps (1%) when caller omits the field.
  if (params.slippageBps === 0) {
    throw new Error(
      `Slippage of 0 is not allowed — choose a tolerance between ` +
      `${MIN_SLIPPAGE_BPS / 100}% and ${MAX_SLIPPAGE_BPS / 100}%`,
    )
  }
  const slippageBps = params.slippageBps == null
    ? DEFAULT_SLIPPAGE_BPS
    : normalizeSlippageBps(params.slippageBps)
  // Funds paid to a zero/burn address are gone (audit v4 H1). The dialog
  // refuses these too; this is the boundary REST and RPC callers share.
  assertNotBurnRecipient(params.toAddress)
  assertRecipientFormat(params.toAddress, params.toCaip)
  if (params.receiveAccount) {
    const chain = CHAINS.find(c => c.caip === params.toCaip)
    if (!chain || !matchesSwapReceiveAddress(chain, params.receiveAccount, params.toAddress,
        trackedLitecoinAccounts(chain, params.receiveAccount.accountIndex, device.getTrackedUtxoPaths))) {
      throw new Error('The receive address does not match the selected address type.')
    }
  }
  if (params.preferNearOneClick) return quoteOneClick(params, device.capabilities, slippageBps)

  const pioneer = await getPioneer()

  // Pioneer Quote takes CAIP directly — no THORChain-asset round-trip needed.
  // The legacy `fromAsset` / `toAsset` strings are still carried for tracking
  // + display, but vault no longer parses them to derive identity.
  const sellCaip = params.fromCaip
  const buyCaip = params.toCaip
  const slippage = slippageBps / 100 // Pioneer uses % not bps

  // Normalize BCH CashAddr: strip "bitcoincash:" prefix — THORChain uses short form
  const normalizeBchAddr = (addr: string) =>
    addr.startsWith('bitcoincash:') ? addr.slice('bitcoincash:'.length) : addr
  const senderAddress = normalizeBchAddr(params.fromAddress)
  const recipientAddress = normalizeBchAddr(params.toAddress)

  swapLog(`${TAG} Fetching quote: ${params.fromCaip} → ${params.toCaip} (${params.amount})`)
  swapLog(`${TAG} CAIP: ${sellCaip} → ${buyCaip}`)
  swapLog(`${TAG} sender=${senderAddress}, recipient=${recipientAddress}`)

  let quoteResp: any
  try {
    quoteResp = await pioneer.Quote({
      sellAsset: sellCaip,
      sellAmount: params.amount, // Pioneer expects DECIMAL format (human-readable)
      buyAsset: buyCaip,
      recipientAddress,
      senderAddress,
      slippage,
      ...(sellCaip.startsWith('eip155:') && supportsCertifiedClearSign(device.firmwareVersion) && pioneerSupportsRelaySolverDeposit(pioneer)
        ? { relayExecutionMode: 'solver-deposit' } : {}),
    })
  } catch (e: any) {
    // Pioneer-client (swagger-client) throws Error with message="Internal
    // Server Error" but the real diagnostic from THORNode (e.g. "amount less
    // than min swap amount (recommended_min_amount_in: …)") is in
    // e.response.body.message. Surface the inner message so the RPC layer +
    // frontend can render something useful instead of "Internal Server Error".
    const inner = parseSwapQuoteError(e)
    if (inner) {
      const message = getPioneerApiBase() === DEFAULT_PIONEER_API_BASE ? await explainTronHalt(inner, params, slippageBps) : inner
      const err = new Error(message)
      ;(err as any).cause = e
      throw err
    }
    throw e
  }

  // Log raw response structure for debugging quote parsing issues
  const qDebug = quoteResp?.data?.data || quoteResp?.data || quoteResp
  const firstQuote = Array.isArray(qDebug) ? qDebug[0] : qDebug
  swapLog(`${TAG} Raw quote response keys: ${firstQuote ? Object.keys(firstQuote).join(', ') : 'EMPTY'}`)

  // Pass the validated/clamped slippageBps so parseQuoteResponse's fallback
  // calc lines up with what was actually requested upstream.
  let result = parseQuoteResponse(quoteResp, { ...params, slippageBps })
  if (sellCaip.startsWith('ripple:')) assertXrpMemoSupported(result.memo, device.firmwareVersion)
  if (sellCaip.startsWith('eip155:') && device.firmwareVersion) {
    const entries = Array.isArray(qDebug) ? qDebug : [qDebug]
    const candidates = entries.flatMap(entry => {
      try { return [parseQuoteResponse(entry, { ...params, slippageBps })] }
      catch { return [] } // original parser above preserves an all-routes failure
    })
    result = await selectSwapRoute(candidates, async candidate => {
      const tx = candidate.relayTx
      if (!tx) return false // memo routes use their existing build/review flow
      const chainId = Number(sellCaip.split('/')[0].split(':')[1])
      if (tx.chainId != null && tx.chainId !== chainId) return false
      // Ignore upstream review claims. Resolve the same certificate/definition
      // and policy used by transaction preview and the final signer.
      const schema = await resolveSwapEvmSchema(chainId, tx.to, tx.data,
        supportsCertifiedClearSign(device.firmwareVersion), device.firmwareVersion, tx.value)
      const metadata = schema ? { signedPayload: schema.signedPayload, keyId: schema.keyId } : undefined
      const erc7730 = metadata ? undefined : await resolveErc7730ForCall({
        chainId, to: tx.to, data: tx.data, value: tx.value,
        firmwareVersion: device.firmwareVersion, capabilities: device.capabilities,
      })
      const reviewable = !evmCallRequiresAdvancedMode(tx.to, tx.data, chainId, false,
        metadata, erc7730, device.firmwareVersion, tx.value, device.capabilities)
      return reviewable && (isRelaySolverDeposit(candidate) || tx.data.length <= 2 || tx.data.startsWith('0xa9059cbb'))
        ? 'source-deposit' as const : reviewable
    })
  }
  if (isRelaySolverDeposit(result)) result.executionMode = 'relay-solver-deposit'
  if (result.relayOrder) result.relayOrderRecipient = assertRelayOrderRecipient(result, recipientAddress,
    CHAINS.find(chain => chain.networkId === buyCaip.split('/')[0]))
  // Surface the underlying protocol when the integration is an aggregator
  // (e.g. ShapeShift → Relay/Thorchain/0x). Falls back to integration name.
  const route = result.swapper && result.swapper.toLowerCase() !== (result.integration || '').toLowerCase()
    ? `${result.swapper} via ${result.integration}`
    : (result.integration || 'unknown')
  swapLog(`${TAG} Quote: ${result.expectedOutput} (${route}), memo=${result.memo || 'NONE'}, router=${result.router || 'NONE'}, expiry=${result.expiry}`)

  // A simple THORChain memo encodes the payout floor in the same
  // units as expectedOutput. Outbound and affiliate fees are already
  // deducted from that output, so comparing them to tolerance counts twice.
  const feeBps = Number(result.fees?.totalBps) || 0
  if (result.minimumOutputSource === 'memo' && Number(result.minimumOutput) > 0) {
    const expected = Number(result.expectedOutput)
    const minimum = Number(result.minimumOutput)
    if (!Number.isFinite(expected) || expected < minimum) {
      throw new Error('Expected payout after fees is below the transaction minimum. Refresh the quote or increase the amount.')
    }
    if (minimum + 1e-8 < expected * (1 - slippageBps / 10000)) {
      // A new quote brings the same limit, so name the setting that does help. Rounded up: that setting must pass.
      const quoted = (Math.ceil((1 - minimum / expected) * 10000 - 1e-3) / 100).toFixed(2)
      throw new Error(`This route only quotes with ${quoted}% slippage, more than the ${(slippageBps / 100).toFixed(2)}% you allow. To use it, set the slippage to ${quoted}%.`)
    }
  } else if (feeBps >= slippageBps) {
    throw new Error(
      // Names the pair and route: after switching the output, the new pair's
      // refusal must not read as the old one still on screen (V14).
      `Swap amount too low: quoted fees for ${assetSymbol(params.fromCaip) ?? params.fromCaip} → ${assetSymbol(params.toCaip) ?? params.toCaip} ` +
      `via ${result.swapper || result.integration} (${(feeBps / 100).toFixed(2)}%) meet or exceed the ` +
      `slippage allowance (${(slippageBps / 100).toFixed(2)}%). KeepKey Desktop cannot verify the minimum payout. Try a larger amount.`
    )
  }
  // 2. Route-declared minimum sell amount — enforced for ALL integrations
  //    (previously only the NEAR Intents block checked it, so THORChain
  //    routes sailed past their recommended_min_amount_in).
  if (result.minAmountIn && parseFloat(params.amount) < parseFloat(result.minAmountIn)) {
    throw new Error(
      `Amount below this route's minimum (~${result.minAmountIn}). ` +
      `Smaller deposits are systematically refunded after fees.`
    )
  }

  // NEAR Intents: solver-network minimum amount check for ALL source chains.
  // Solvers must front the destination-chain gas and wait for source confirmations;
  // amounts below their profitability floor are systematically refunded.
  //
  // Two guards:
  //   A) BTC→EVM: explicit minAmountIn field from the quote.
  //   B) EVM→* deposit-channel: relay.value >> requested amount means the provider
  //      returned its minimum (not the user's amount). Detect and throw early so the
  //      user sees "too small" at quote time instead of "insufficient balance" at build.
  if (isNearIntentsRoute(result)) {
    // The order is for an exact amount. A full coin balance leaves nothing for the network fee.
    if (params.isMax && !params.fromCaip.startsWith('bip122:') && !parseCaip(params.fromCaip).isToken) {
      throw new Error('NEAR Intents needs an exact amount. Enter less than the balance, so that the network fee can be paid.')
    }
    // Bind the selected order in place. Never create a second order or
    // downgrade a failed verification to a plain deposit.
    if (supportsOneClick(params.fromCaip, params.toCaip, device.capabilities)) {
      await bindOneClickQuote(params, result, slippageBps)
    } else if (supportsNearEthOrder(params.fromCaip, params.toCaip, device.capabilities)) {
      await bindNearEthOrder(params, result, slippageBps)
    }
    if (isNearIntentsPlainDepositSource(params.fromCaip)) {
      // ── Refund-address safety validation (two independent layers) ──────────────
      // A confirmed fund loss occurred when 1Click was given keepkey.near as the
      // refundTo address instead of the user's BTC address (commit 4d748b82).
      // We now verify the refundTo from both Pioneer's response AND directly from
      // the 1Click API before the user ever sees the Confirm button. Every plain
      // deposit source (BTC family, Solana, XRP, TRON) gets these checks.

      // bip122 (BTC/ZEC/DOGE), solana, ripple and tron addresses are
      // case-sensitive base58 — never lowercase them. EVM is not in this branch.
      const senderAddr = params.fromAddress?.trim()
      // BCH cashaddr can appear with or without the "bitcoincash:" prefix — Pioneer/1Click
      // strips it, so normalize both sides before comparing (same pattern as lines ~234, ~505).
      const stripBchPrefix = (a: string | undefined) =>
        a?.startsWith('bitcoincash:') ? a.slice('bitcoincash:'.length) : a
      const senderAddrNorm = stripBchPrefix(senderAddr)
      const depositAddr = result.inboundAddress || result.nearIntentsDepositAddress
      // Without both, a layer below would be skipped rather than failed.
      if (!senderAddrNorm || !depositAddr) {
        throw new Error(
          'NEAR Intents: quote has no ' + (senderAddrNorm ? 'deposit' : 'sender') + ' address — ' +
          'cannot verify refund safety. Do not proceed.'
        )
      }
      const recipientAddr = recipientAddress.trim()
      if (!recipientAddr) {
        throw new Error('NEAR Intents: quote has no recipient address — cannot verify payout safety. Do not proceed.')
      }

      // Layer 1: Pioneer's parsed refundTo must exist and match senderAddress.
      const pioneerRefundTo = result.nearIntentsRefundTo?.trim()
      if (!pioneerRefundTo) {
        throw new Error(
          'NEAR Intents quote is missing refundTo — cannot verify refund safety. ' +
          'Do not proceed: if the swap fails, funds may go to an uncontrolled address.'
        )
      }
      if (stripBchPrefix(pioneerRefundTo) !== senderAddrNorm) {
        throw new Error(
          `NEAR Intents refundTo mismatch — Pioneer registered "${result.nearIntentsRefundTo}" ` +
          `as refund address but your wallet address is "${params.fromAddress}". ` +
          `Do not proceed: a refund would not return to your wallet.`
        )
      }
      swapLog(`${TAG} NEAR Intents Layer 1 OK: refundTo=${result.nearIntentsRefundTo} matches senderAddress`)

      // Layer 2: Independently verify refundTo by calling 1Click directly.
      // This does not trust Pioneer — it reads the intent that NEAR Intents
      // actually created. A 404 means the deposit address wasn't registered with
      // 1Click (different fund-loss path) — also blocked. A non-empty depositMemo
      // means the deposit needs a memo/destination tag, which a plain transfer
      // never sends (an XRP deposit without its tag is not credited) — blocked.
      const zecOrder = nearNetwork(params.fromCaip.split('/')[0]) === 'zec' &&
        device.capabilities?.includes(NEAR_SWAP_ORDER_CAPABILITY)
      const { signedMinimumOutput, ...identity } = await assertNearIntentsPlainDeposit({
        fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount,
        expectedOutput: result.expectedOutput, minimumOutput: result.minimumOutput,
        depositAddress: depositAddr, from: senderAddrNorm, recipient: recipientAddr,
      }, zecOrder ? status => bindNearZcashOrder(params, result, status, slippageBps) : undefined)
      result.nearDepositIdentity = identity
      if (signedMinimumOutput) {
        result.minimumOutput = signedMinimumOutput
        if (result.nearIntentsTracking) result.nearIntentsTracking.minimumAmountOut = signedMinimumOutput
      }
      if (zecOrder) requireOneClick(result.nearOrderReview && result.nearDepositIdentity.verdict === 'verified',
        'Could not verify the signed Zcash order')
      swapLog(`${TAG} NEAR Intents: 1Click recipient and refund match, deposit signature ${result.nearDepositIdentity.verdict}`)
      // ─────────────────────────────────────────────────────────────────────────
    }

    if (params.fromCaip.startsWith('bip122:') || params.fromCaip.startsWith('solana:')) {
      const source = nearNetwork(params.fromCaip)
      if (result.minAmountIn && parseFloat(params.amount) < parseFloat(result.minAmountIn)) {
        throw new Error(`Amount too small for NEAR Intents — minimum ${result.minAmountIn} ${source?.toUpperCase() ?? 'source units'} required.`)
      }
      const nowSec = Math.floor(Date.now() / 1000)
      const minutesUntilExpiry = result.expiry ? (result.expiry - nowSec) / 60 : 0
      if (source === 'btc' && result.expiry && minutesUntilExpiry < 60) {
        console.warn(
          `${TAG} NEAR Intents BTC quote expires in ${minutesUntilExpiry.toFixed(0)} min — ` +
          `BTC requires 2 confirmations (20-40 min). If BTC doesn't confirm in time, swap will be refunded.`
        )
      }
    }

    // EVM/non-BTC deposit-channel: detect when relay.value >> requested amount.
    // NEAR Intents returns its solver minimum when the user's amount is too small.
    // relay.value is in native-chain base units (wei for ETH).
    if (result.relayTx?.isDepositChannel && result.relayTx?.value && !parseCaip(params.fromCaip).isToken) {
      const ns = params.fromCaip.split('/')[0]
      const srcDecimals = ns.startsWith('eip155:') ? 18 : ns.startsWith('solana:') ? 9 : 6
      const requestedBaseUnits = params.amount ? parseUnits(params.amount, srcDecimals) : 0n
      if (requestedBaseUnits > 0n) {
        const quotedBaseUnits = BigInt(result.relayTx.value)
        // If quoted deposit is >20% above requested, Pioneer returned the provider's
        // minimum (not the user's amount). Throw before build so the error lands at
        // quote time, not "insufficient balance" at sign time.
        if (quotedBaseUnits > requestedBaseUnits * 12n / 10n) {
          const minHuman = formatWei(quotedBaseUnits, srcDecimals)
          throw new Error(
            `Amount too small for NEAR Intents — minimum deposit on this route is ~${minHuman}. ` +
            `Increase the swap amount or choose a different route.`
          )
        }
      }
    }
  }

  return result
}

// ── Swap execution ──────────────────────────────────────────────────

/** Wallet methods used during swap execution (subset of hdwallet interface) */
export interface SwapWallet {
  getPublicKeys(params: any[]): Promise<Array<{ xpub: string } | null> | null>
  ethSignTx(params: any): Promise<any>
  [method: string]: (...args: any[]) => Promise<any>  // dynamic address/sign methods
}

/** Dependencies injected by the caller (index.ts) to avoid circular imports */
/** Substage of executeSwap. The frontend's coarse phase ('approving' /
 *  'signing' / 'broadcasting') stays the same; this finer-grained value is a
 *  separate UI signal so the "Approving token… 1/2" label can become
 *  "Broadcasting approval…" / "Sign swap on device" etc. as the flow
 *  progresses. Without this, ERC-20 swaps display "Approving token… 1/2"
 *  for the entire executeSwap including the swap signing step (retro #1). */
export type SwapSubStage =
  | 'approve-signing'         // device prompting for ERC-20 approve
  | 'approve-broadcasting'    // approve tx going to mempool
  | 'approve-waiting-receipt' // waiting for approve to confirm
  | 'swap-signing'            // device prompting for the swap itself
  | 'swap-signing-nonce'      // same, and the bytes carry a durable nonce: the swap cannot expire during review
  | 'swap-broadcasting'       // swap tx going to mempool

/** The EVM transaction the device is about to sign, as the UI needs it to
 *  draw the KeepKey's own screens (shared/eth-device-screens). No key
 *  material; clearSign says a ClearSign description goes with it (the device
 *  then shows that description's screens instead). */
export interface SwapSigningTx {
  chainId: number; to?: string; value?: string; data?: string
  gasLimit?: string; gasPrice?: string; maxFeePerGas?: string; clearSign: boolean
}
export function swapSigningTx(tx: any, oneClick = false): SwapSigningTx | undefined {
  if (!tx || typeof tx !== 'object' || tx.gasLimit == null || tx.chainId == null) return undefined
  const str = (v: unknown) => v == null ? undefined : String(v)
  return {
    chainId: Number(tx.chainId), to: str(tx.to), value: str(tx.value), data: str(tx.data),
    gasLimit: str(tx.gasLimit), gasPrice: str(tx.gasPrice), maxFeePerGas: str(tx.maxFeePerGas),
    clearSign: oneClick || !!tx.txMetadata || !!tx.erc7730,
  }
}

export interface SwapContext {
  wallet: SwapWallet
  getAllChains: () => ChainDef[]
  getEvmRpcSource: (chain: ChainDef) => string | undefined
  getBtcXpub: () => { xpub: string; scriptType: string; accountPath?: number[] } | undefined  // selected BTC xpub + account metadata
  getAllBtcXpubs: () => XpubInfo[]  // all funded BTC xpubs
  getTrackedUtxoPaths?: TrackedUtxoPaths
  /** Wrap signing ops for emulator (shows confirm UI). Pass-through on real device. */
  wrapSign: (fn: () => Promise<any>, details: { operation: string; chain?: string; to?: string; value?: string; memo?: string }) => Promise<any>
  /** Push a finer-grained substage label to the UI. Required (use NOOP_PUSH_SUBSTAGE
   *  for REST/headless callers) so a future entry point can't silently regress
   *  the UI to a coarse phase by forgetting to wire it up. */
  pushSubStage: (stage: SwapSubStage, tx?: SwapSigningTx) => void
  /** Whether the device's AdvancedMode (blind-signing) policy is enabled.
   *  Returns undefined when unknown (no cached features / policy not reported).
   *  Used to gate Solana swaps, which can only blind-sign. */
  isAdvancedModeEnabled?: () => boolean | undefined
  getFirmwareVersion?: () => string | undefined
  /** Features.capabilities of the connected device (the ERC-7730 gate). */
  getDeviceCapabilities?: () => number[] | undefined
  /** Recheck the live wallet, quote lease and active operation after asynchronous 1Click checks. */
  checkOneClickSession?: (phase?: NearZcashReviewPhase) => void
  nearPayoutEthAccount?: string | null
  nearPayoutZecAccount?: string | null
  /** User's configured Solana RPC, for the host-side outflow check. */
  getSolanaRpcEndpoint?: () => string | undefined
  solanaSwapReview?: SolanaSwapReview
  /** Test seams for the Solana durable nonce (RPC, lookup-table fetcher, clock). Production leaves this unset. */
  solanaNonceDeps?: { rpc?: NonceRpc; altFetcher?: AltAccountFetcher; hold?: NonceHoldDeps }
  /** Durable ClearSign evidence sink owned by Vault (no-op for callers that do not persist). */
  onClearSignEvent?: (event: {
    outcome: 'signed' | 'blocked'
    chain: string
    format: string
    label: string
    payload: string
    keyId?: number
    sentToDevice: boolean
    request?: Record<string, unknown>
    error?: string
  }) => void
  /** Common Vault protection boundary for every EVM/Solana swap signature. */
  protectSign?: (input: {
    chainFamily: ChainDef['chainFamily']
    chainId?: string
    from: string
    tx: any
    kind: 'approval' | 'swap'
  }, sign: () => Promise<any>) => Promise<any>
}

/** Sentinel no-op for SwapContext.pushSubStage in REST/headless paths. */
export const NOOP_PUSH_SUBSTAGE = (_stage: SwapSubStage): void => { /* intentional no-op */ }

/** Execute a swap: build tx, sign on device, broadcast */
export async function executeSwap(params: ExecuteSwapParams, ctx: SwapContext): Promise<SwapResult> {
  // One nonce = one in-flight tx: a durable-nonce rewrite holds the nonce's
  // lock until this swap is broadcast or has failed.
  const hold: NonceHold = {}
  let ok = false
  try {
    const result = await executeSwapInner(params, ctx, hold)
    ok = true
    return result
  } finally {
    // Nothing signed: the tx never existed outside this process, free the nonce
    // now. Signed (broadcast or not): it stays valid until the nonce is used,
    // so keep the lock until the on-chain value changes or the cap passes.
    if (hold.release) {
      if ((ok || hold.signed) && hold.address && hold.nonceValue && hold.owner && hold.endpoint) {
        void holdNonceUntilUsed({ address: hold.address, owner: hold.owner, endpoint: hold.endpoint,
          usedNonceValue: hold.nonceValue, release: hold.release }, ctx.solanaNonceDeps && { rpc: ctx.solanaNonceDeps.rpc, ...ctx.solanaNonceDeps.hold })
      } else hold.release()
    }
  }
}

/** The durable-nonce lock a swap holds, and what is needed to know when the nonce is used. */
interface NonceHold {
  release?: () => void
  address?: string
  nonceValue?: string
  owner?: string
  endpoint?: string
  /** The device returned a signature: the signed tx may exist beyond this process. */
  signed?: boolean
}

/** Keep swap funding on the same account set as the dashboard. The device
 * supplies every key again, including both script types on the 44' branch.
 * Never send change to the first array item, which is the legacy account. */
export async function litecoinSwapFunding(
  chain: ChainDef, wallet: Pick<SwapWallet, 'getPublicKeys'>,
  paths = utxoAccountScriptPaths(chain, 0),
) {
  const keys = await deriveUtxoKeys(chain, paths, async requests => await wallet.getPublicKeys(requests) ?? [])
  const allXpubs = keys.map((key, i) => ({
    xpub: key.sourcePubkey, accountPath: paths[i].path, scriptType: paths[i].scriptType,
  }))
  const primary = allXpubs.find(key => key.scriptType === chain.scriptType
    && key.accountPath.every((part, i) => part === chain.defaultPath[i]))
  if (!primary) throw new Error('Missing Litecoin change account')
  return { xpub: primary.xpub, accountPath: primary.accountPath, scriptTypeOverride: primary.scriptType, allXpubs }
}

/** Preview and signing must select inputs and change from the same sources. */
async function swapUtxoFunding(fromChain: ChainDef, ctx: SwapContext) {
  const { wallet, getBtcXpub, getAllBtcXpubs } = ctx
  if (fromChain.id === 'litecoin') {
    return litecoinSwapFunding(fromChain, wallet, ctx.getTrackedUtxoPaths?.(fromChain))
  }
  let xpub: string | undefined
  let scriptTypeOverride: string | undefined
  let accountPath: number[] | undefined
  let allXpubs: XpubInfo[] | undefined

  if (isBitcoin(fromChain)) {
    // BTC: aggregate UTXOs from every device-supported account type.
    try {
      allXpubs = getAllBtcXpubs()
      if (allXpubs.length > 0) {
        swapLog(`${TAG} BTC multi-xpub: ${allXpubs.length} funded xpubs`)
        // Primary xpub for change address = selected, or first funded
        const btcInfo = getBtcXpub()
        xpub = btcInfo?.xpub || allXpubs[0].xpub
        scriptTypeOverride = btcInfo?.scriptType || allXpubs[0].scriptType
        accountPath = btcInfo?.accountPath || allXpubs[0].accountPath
      }
    } catch { /* BTC account manager not ready */ }
    if (!xpub) {
      // Fallback: single selected xpub
      try {
        const btcInfo = getBtcXpub()
        if (btcInfo) { xpub = btcInfo.xpub; scriptTypeOverride = btcInfo.scriptType; accountPath = btcInfo.accountPath }
      } catch {}
    }
    if (!xpub) {
      // Lazy-init: btcAccountManager hasn't been hydrated (user opened swap
      // without visiting BTC dashboard first). Derive every supported account
      // type; P2TR is included only when firmware advertises the capability.
      // Without this we'd fall through to the chain.scriptType fallback below
      // which is `p2pkh` (Legacy) and miss every modern wallet.
      const btcScriptTypes = await supportedBtcScriptTypes(wallet)
      const paths = btcScriptTypes.map(st => ({
        addressNList: btcAccountPath(st.purpose, 0),
        coin: 'Bitcoin',
        scriptType: st.scriptType,
        curve: 'secp256k1',
      }))
      const results = await wallet.getPublicKeys(paths)
      const derived: XpubInfo[] = []
      for (let i = 0; i < btcScriptTypes.length; i++) {
        const xp = results?.[i]?.xpub
        if (xp) derived.push({ xpub: xp, scriptType: btcScriptTypes[i].scriptType, accountPath: paths[i].addressNList })
      }
      if (derived.length > 0) {
        const native = derived.find(d => d.scriptType === 'p2wpkh') || derived[0]
        xpub = native.xpub
        scriptTypeOverride = native.scriptType
        accountPath = native.accountPath
        allXpubs = derived
        swapLog(`${TAG} BTC lazy-derive: ${derived.length} scriptTypes from device (primary=${native.scriptType})`)
      }
    }
  }
  if (!xpub) {
    try {
      const result = await wallet.getPublicKeys([{
        addressNList: fromChain.defaultPath.slice(0, 3),
        coin: fromChain.coin,
        scriptType: fromChain.scriptType,
        curve: 'secp256k1',
      }])
      xpub = result?.[0]?.xpub
    } catch (e: any) {
      throw new Error(`Failed to get xpub for ${fromChain.coin}: ${e.message}`)
    }
  }
  return { xpub, allXpubs, scriptTypeOverride, accountPath }
}

async function executeSwapInner(params: ExecuteSwapParams, ctx: SwapContext, hold: NonceHold): Promise<SwapResult> {
  const { wallet, getAllChains, getEvmRpcSource, wrapSign, pushSubStage, onClearSignEvent } = ctx
  const operation = deviceOperationContext.getStore()
  const stage = (s: SwapSubStage, tx?: SwapSigningTx) => {
    // A device can return a signature after Cancel. Check the owning request
    // before every approval and deposit, outside the best-effort UI update.
    operation?.assertCurrent()
    operation?.setBroadcasting?.(s.endsWith('-broadcasting') || s === 'approve-waiting-receipt')
    try { pushSubStage(s, tx) } catch { /* never block on push */ }
  }

  // Resolve source chain
  const allChains = getAllChains()
  const source = allChains.find(c => c.id === params.fromChainId)
  if (!source) throw new Error(`Unknown source chain: ${params.fromChainId}`)
  const fromChain = chainAtPath(source, params.fromPath)
  if (fromChain.chainFamily === 'solana' && params.relayTx?.serializedTx) {
    validateSolanaV1SigningRequest(Buffer.from(params.relayTx.serializedTx, 'base64'))
  }

  // CAIP-driven: '/erc20:' / '/bep20:' namespaces are tokens; '/slip44:' is native.
  const isErc20Source = isTokenCaip(params.fromCaip) && fromChain.chainFamily === 'evm'

  // 1. Get sender address (use override if provided, otherwise derive from path)
  let fromAddress = params.fromAddressOverride
  // Set only when the device derived it from the signing path. A quote's
  // override is not proof of which key signs.
  let derivedFromAddress: string | undefined
  // With an account path the address is always read again: the quote's payer must be the key that signs.
  // XRP too: the KeepKey writes its own address into the payment and does not compare it.
  if (!fromAddress || params.fromPath || fromChain.id === 'ripple') {
    const fromPath = fromChain.chainFamily === 'evm' && params.fromEvmAddressIndex != null
      ? evmAddressPath(params.fromEvmAddressIndex)
      : fromChain.defaultPath
    const addrParams: any = {
      addressNList: fromPath,
      showDisplay: false,
      coin: fromChain.chainFamily === 'evm' ? 'Ethereum' : fromChain.coin,
    }
    if (fromChain.scriptType) addrParams.scriptType = fromChain.scriptType
    if (params.fromPath && fromChain.chainFamily === 'ton') addrParams.bounceable = false // as the account list shows it
    const addrMethod = fromChain.id === 'ripple' ? 'rippleGetAddress' : fromChain.rpcMethod
    const addrResult = await wallet[addrMethod](addrParams)
    derivedFromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
    if (fromAddress && fromAddress !== derivedFromAddress) throw new Error('This quote belongs to another account. Get a new quote.')
    fromAddress = derivedFromAddress
  }
  if (!fromAddress) throw new Error('Could not derive sender address')
  const protectSign = (tx: any, kind: 'approval' | 'swap', sign: () => Promise<any>) =>
    ctx.protectSign?.({ chainFamily: fromChain.chainFamily, chainId: fromChain.chainId, from: fromAddress!, tx, kind }, sign) ?? sign()

  // An EVM call the firmware cannot decode, with no certified entry, needs
  // AdvancedMode. Check it BEFORE the device sees it: otherwise the device
  // renders "Blocked", replies ActionCancelled, and hdwallet's transport
  // (transport.ts) builds a bare `new core.ActionCancelled()` that DISCARDS the
  // firmware's reason ("Blind signing disabled by policy"). The user would see
  // a generic "Action cancelled", indistinguishable from pressing Cancel.
  // Applies to the swap and to the ERC-20 approve before it.
  const assertEvmSignable = (tx: any) => {
    if (confirmsUnverifiedTx(ctx.getDeviceCapabilities?.())) return
    if (!evmCallRequiresAdvancedMode(tx?.to, tx?.data, Number(tx?.chainId), ctx.isAdvancedModeEnabled?.(),
      tx?.txMetadata, tx?.erc7730, ctx.getFirmwareVersion?.(), tx?.value, ctx.getDeviceCapabilities?.())) return
    // Always logged: this host prediction is the only trace of why a swap stopped.
    console.warn(`${TAG} EVM blind-sign gate: chainId=${tx.chainId} to=${tx.to} selector=${String(tx.data).slice(0, 10)} bytes=${(String(tx.data).length - 2) / 2} fw=${ctx.getFirmwareVersion?.() ?? '?'} — AdvancedMode is off`)
    // Message content is load-bearing: SwapDialog routes on /AdvancedMode/i to
    // the opt-in panel instead of a dead error. See evmAdvancedModeRequiredMessage.
    throw new Error(evmAdvancedModeRequiredMessage(fromChain.coin))
  }

  // 1b. Derive destination address for validation
  const toChain = allChains.find(c => c.id === params.toChainId)
  if (!toChain) throw new Error(`Unknown destination chain: ${params.toChainId}`)

  let toAddress = params.toAddressOverride
  // An explicit KeepKey payout must still belong to this wallet. Re-derive
  // before any approval or order review. Never turn a mismatch into a custom
  // recipient or a transfer to the chain's default account.
  let verifiedPayout
  if (params.receiveAccount) {
    const account = params.receiveAccount
    const tracked = trackedLitecoinAccounts(toChain, account.accountIndex, ctx.getTrackedUtxoPaths)
    if (!toAddress || params.toCaip !== toChain.caip || !matchesSwapReceiveAddress(toChain, account, toAddress, tracked) ||
        (account.scriptType === 'p2tr' && !await btcTaprootSupported(wallet))) {
      throw new Error('Invalid KeepKey receive account. Review a new swap quote.')
    }
    const receive = swapReceiveRequest(toChain, account, tracked)
    const result = await wallet.btcGetAddress(receive)
    if ((typeof result === 'string' ? result : result?.address) !== toAddress) {
      throw new Error('The KeepKey receive address changed. Review a new swap quote.')
    }
    if (params.nearOrderReview) verifiedPayout = nearUtxoPayout(receive)
  } else if (!toAddress) {
    const toAddrParams: any = {
      addressNList: toChain.defaultPath,
      showDisplay: false,
      coin: toChain.chainFamily === 'evm' ? 'Ethereum' : toChain.coin,
    }
    if (toChain.scriptType) toAddrParams.scriptType = toChain.scriptType
    const toAddrMethod = toChain.id === 'ripple' ? 'rippleGetAddress' : toChain.rpcMethod
    const toAddrResult = await wallet[toAddrMethod](toAddrParams)
    toAddress = typeof toAddrResult === 'string' ? toAddrResult : toAddrResult?.address
  }
  if (!toAddress) throw new Error('Could not derive destination address')
  assertNotBurnRecipient(toAddress)

  // REST/RPC execution can be called without first fetching a quote, and a
  // registered channel can expire or receive a deposit after quote time.
  // Check the actual source chain as well as the caller's CAIP so a mismatched
  // chain ID cannot move a plain transfer around this boundary.
  if (isNearIntentsRoute(params) && isNearIntentsPlainDepositSource(fromChain.caip)) {
    if (params.fromCaip.split('/')[0] !== fromChain.networkId
      || params.toCaip.split('/')[0] !== toChain.networkId) {
      throw new Error('NEAR Intents: swap assets do not match the execution chains. Get a new quote.')
    }
    if (params.relayTx || params.memo) {
      throw new Error('NEAR Intents: this source requires a plain deposit without a prebuilt transaction or memo. Get a new quote.')
    }
    const identity = await assertNearIntentsPlainDeposit({
      fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount,
      expectedOutput: params.expectedOutput, minimumOutput: params.minimumOutput,
      depositAddress: params.inboundAddress, from: fromAddress, recipient: toAddress,
    })
    // A registered order can still lack a verifiable deposit signature.
    // Never treat an earlier UI check as authority to build or sign.
    if (identity.verdict !== 'verified') {
      throw new Error('NEAR Intents: could not verify the 1Click signature for this deposit address and network. Do not send funds. Get a new quote.')
    }
  }

  assertRecipientFormat(toAddress, toChain.networkId)
  const oneClick = oneClickRoute(params, ctx.getDeviceCapabilities?.())
  const nearEth = nearEthPlan(params, fromAddress, toAddress, ctx, verifiedPayout)
  const nearZcash = nearEth ? undefined : nearZcashPlan(params, fromAddress, toAddress, ctx, verifiedPayout)
  const nearOrder = nearEth ?? nearZcash
  const checkOneClickSession = () => {
    requireOneClick(ctx.checkOneClickSession && oneClickRoute(params, ctx.getDeviceCapabilities?.()),
      '1Click review is no longer available')
    ctx.checkOneClickSession()
  }
  if (oneClick) {
    const expected = oneClickExpectation(params, fromAddress)
    const token = oneClickDirection(params.fromCaip, params.toCaip) === 'usdt'
    requireOneClick(fromChain.networkId === 'eip155:1' && toChain.networkId === 'eip155:1' &&
      expected.recipient.toLowerCase() === fromAddress.toLowerCase() &&
      params.relayTx!.to.toLowerCase() === (token ? ONE_CLICK_USDT : expected.deposit!.toLowerCase()) &&
      params.oneClickReview!.expiresAt > Date.now(), 'Invalid or expired 1Click deposit')
  }

  // SAFETY: Reject memos containing extended pubkeys — these are never valid destinations
  // and indicate the quote was fetched with an unresolved xpub address.
  // Covers: xpub/ypub/zpub (BTC), dgub (DOGE), Ltub/Mtub (LTC), drkp/drks (DASH), tpub (testnet)
  if (params.memo && /(xpub|ypub|zpub|dgub|Ltub|Mtub|drkp|drks|tpub|upub|vpub)[a-zA-Z0-9]{20,}/.test(params.memo)) {
    throw new Error('Swap memo contains an extended pubkey instead of a destination address — aborting to protect funds')
  }

  // A swap memo must pay the recipient (any source family, EVM included): the
  // protocol pays whoever the memo names. sameAddress drops BCH's cashaddr prefix.
  const memoDestination = params.memo ? thorMemoDestination(params.memo) : undefined
  if (memoDestination !== undefined && !sameAddress(memoDestination, toAddress, toChain)) {
    throw new Error(`This swap's memo pays out to ${memoDestination}, which is not the recipient ${toAddress}. Do not proceed — get a new quote.`)
  }

  // 2. Validate required fields
  // Calldata-based integrations (relay, shapeshiftSwap, …) ship the full
  // tx in `relayTx` — no memo or inbound address needed. Anything else is
  // memo+vault-routed (THORChain/Maya).
  const hasPrebuiltTx = !!params.relayTx
  // Native THORChain/Maya deposits (RUNE, CACAO) use MsgDeposit — no inbound vault needed
  const isNativeDeposit = isNativeDepositCaip(params.fromCaip)
  const isMemolessTransfer = isPlainSwapDeposit(params)
  if (!params.inboundAddress && !isNativeDeposit && !hasPrebuiltTx) throw new Error('Missing inbound vault address from quote')
  if (!params.memo && !hasPrebuiltTx && !isMemolessTransfer) throw new Error('Missing swap memo from quote')
  assertSwapMemoFitsSource(params.memo, params.fromCaip)

  swapLog(`${TAG} Executing: ${params.fromCaip} → ${params.toCaip}, amount=${params.amount}`)
  if (hasPrebuiltTx) {
    swapLog(`${TAG} ${params.integration} — using pre-built tx (to=${params.relayTx!.to}, chainId=${params.relayTx!.chainId})`)
  } else {
    swapLog(`${TAG} Chain family: ${fromChain.chainFamily}, vault: ${params.inboundAddress || 'MsgDeposit'}, router: ${params.router || 'none'}`)
  }
  if (isErc20Source) swapLog(`${TAG} ERC-20 source detected: ${params.fromCaip}`)

  // 3. Get Pioneer for tx building
  const pioneer = await getPioneer()

  let unsignedTx: any
  let approvalTxid: string | undefined
  let fromAmountBaseUnits: string | undefined
  let solanaNonce: SolanaNonceInfo | undefined

  // ── Calldata integrations (relay, shapeshiftSwap, …): sign prebuilt tx ──
  if (hasPrebuiltTx) {
    // Relay Solana bridge: serializedTx is already a fully-assembled Solana wire tx.
    // Skip the EVM-only buildRelaySwapTx and feed it straight to the Solana signer.
    if (fromChain.chainFamily === 'solana' && params.relayTx?.serializedTx) {
      swapLog(`${TAG} Relay Solana prebuilt tx — bypassing EVM relay builder`)
      const built = await buildRelaySolanaSwapTx(params, fromChain.defaultPath, ctx.getFirmwareVersion?.(), {
        owner: fromAddress!,
        endpoint: ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT,
        mode: params.solanaNonceMode,
        rpc: ctx.solanaNonceDeps?.rpc,
        altFetcher: ctx.solanaNonceDeps?.altFetcher,
      }, { signerAddress: derivedFromAddress, freshBlockhashEndpoint: ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT })
      unsignedTx = built.unsignedTx
      solanaNonce = built.nonce
      if (built.release && built.nonceHold) {
        hold.release = built.release
        Object.assign(hold, built.nonceHold, { owner: fromAddress, endpoint: ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT })
      }
    } else if (fromChain.chainFamily === 'tron') {
      // Tron has no nonces — buildRelaySwapTx is EVM-only. Route through TronGrid txbuilder.
      swapLog(`${TAG} Relay Tron prebuilt tx — bypassing EVM relay builder`)
      const knownAssets = await getSwapAssets()
      const fromAssetMeta = knownAssets.find(a => a.caip === params.fromCaip)
      const buildResult = await txb.buildTx(pioneer, fromChain, {
        chainId: fromChain.id,
        to: params.relayTx!.to || params.inboundAddress,
        amount: params.amount, memo: params.memo || '', feeLevel: params.feeLevel, isMax: params.isMax,
        isSwapDeposit: true, fromAddress,
        caip: fromAssetMeta?.caip ?? params.fromCaip, tokenDecimals: fromAssetMeta?.decimals ?? params.tokenDecimals,
      })
      unsignedTx = buildResult.unsignedTx
    } else if (fromChain.chainFamily === 'evm') {
      const certifiedSupported = supportsCertifiedClearSign(ctx.getFirmwareVersion?.())
      // Certified and RAM-signer metadata are complementary. On 7.16+, try the
      // certified catalog first, then the ClearSign provider the user added
      // as a transaction-bound fallback under AdvancedMode.
      // Only from the provider the swap preview card named, when there was one.
      const runtimeGate = { firmwareVersion: ctx.getFirmwareVersion?.(), advancedMode: ctx.isAdvancedModeEnabled?.() === true, capabilities: ctx.getDeviceCapabilities?.(), named: params.runtimeProvider }
      const result = await buildRelaySwapTx(params, fromChain, fromAddress, getEvmRpcSource, isErc20Source, /* previewMode */ false, certifiedSupported, runtimeGate)
      if (oneClick || nearEth) requireOneClick(!result.runtimeSigner && !result.approveTx && !('resetApproveTx' in result && result.resetApproveTx),
        'A 1Click deposit cannot request an approval or signer')
      if (isNearIntentsRoute(params) && result.approveTx) throw new Error('NEAR Intents: this payment asks for a token approval instead of paying the deposit address. Get a new quote.')
      unsignedTx = result.unsignedTx
      fromAmountBaseUnits = result.fromAmountBaseUnits

      if (String(unsignedTx.data || '').length >= 10) {
        assertSwapExecutionService(getEvmRpcSource(fromChain), pioneer)
      }

      // Firmware 7.15 recognizes only keys explicitly trusted into a RAM slot.
      // This is never silent: LoadClearsignSigner displays alias + fingerprint
      // and "NOT verified by KeepKey" for mandatory device approval. A refused
      // trust screen means no description, not a failed swap.
      if (result.runtimeSigner) {
        const signer = result.runtimeSigner
        swapLog(`${TAG} requesting 7.15 runtime signer trust: ${signer.alias} (${signer.deviceFingerprint})`)
        const trusted = await trustRuntimeSigner(signer, () => wrapSign(
          () => wallet.loadClearsignSigner({ keyId: signer.keyId, pubkey: Uint8Array.from(Buffer.from(signer.publicKeyHex, 'hex')), alias: signer.alias }),
          { operation: 'loadClearsignSigner', chain: fromChain.coin },
        ), TAG)
        if (!trusted) delete unsignedTx.txMetadata
      }

      // ERC-20 relay txs may need an approval to the router (THORChain Router,
      // 0x exchange proxy, etc.) — without it the router's transferFrom call
      // reverts on-chain. Same pattern as buildEvmSwapTx but driven from here.
      // A leftover allowance is reset with approve(0) first (Audit v9 B8).
      for (const approveTx of [result.resetApproveTx, result.approveTx]) {
        if (!approveTx) continue
        swapLog(`${TAG} Relay ERC-20 approval required: prompting device for ${approveTx === result.resetApproveTx ? 'allowance reset' : 'approveTx'}`)
        assertEvmSignable(approveTx)
        stage('approve-signing', swapSigningTx(approveTx))
        const signedApprove = await wrapSign(
          // Each device attempt is judged by the tx it sends: a retry without a
          // refused description is never recorded as shown with it.
          () => signWithErc7730Fallback(approveTx, (tx: any) => protectSign(tx, 'approval', () => wallet.ethSignTx(tx)), undefined, TAG, undefined, ctx.getDeviceCapabilities?.()),
          { operation: 'erc20Approve', chain: fromChain.coin, to: approveTx.to, value: approveTx === result.approveTx ? params.amount : '0' },
        )
        swapLog(`${TAG} Device signed approveTx`)
        let approveHex: string = typeof signedApprove === 'string'
          ? signedApprove
          : (signedApprove?.serializedTx || signedApprove?.serialized || '')
        if (!approveHex) throw new Error('Failed to extract serialized approve tx (relay path)')
        if (!approveHex.startsWith('0x')) approveHex = '0x' + approveHex
        const rpcUrl = getEvmRpcSource(fromChain) || fromChain.networkId
        stage('approve-broadcasting')
        approvalTxid = await broadcastEvmTx(rpcUrl, approveHex, fromAddress)
        swapLog(`${TAG} Relay-path approve broadcast: ${approvalTxid}`)
        stage('approve-waiting-receipt')
        await waitForApprovalReceipt(rpcUrl, approvalTxid, fromAddress)
      }
    } else {
      throw new Error(`Unsupported prebuilt swap transaction for ${fromChain.coin}`)
    }

  // ── EVM chains: MUST use router contract depositWithExpiry() ──
  } else if (fromChain.chainFamily === 'evm') {
    const result = await buildEvmSwapTx(params, fromChain, fromAddress, pioneer, getEvmRpcSource, isErc20Source, wallet, /* previewMode */ false, stage, wrapSign, ctx.protectSign, supportsCertifiedClearSign(ctx.getFirmwareVersion?.()), assertEvmSignable, ctx.getFirmwareVersion?.(), ctx.getDeviceCapabilities?.())
    unsignedTx = result.unsignedTx
    approvalTxid = result.approvalTxid

  // ── UTXO chains: send to vault, memo in OP_RETURN ──
  } else if (fromChain.chainFamily === 'utxo') {
    const { xpub, allXpubs, scriptTypeOverride, accountPath } = await swapUtxoFunding(fromChain, ctx)
    const buildResult = await txb.buildTx(pioneer, fromChain, {
      chainId: fromChain.id,
      to: params.inboundAddress,
      amount: params.amount,
      memo: params.memo,
      feeLevel: params.feeLevel,
      isMax: params.isMax,
      isSwapDeposit: true,
      fromAddress,
      xpub,
      allXpubs,
      scriptTypeOverride,
      accountPath,
    })
    unsignedTx = buildResult.unsignedTx

    // NEAR Intents fail-fast: verify the deposit VOUT matches the quoted amount
    // before the device is ever asked to sign. params.amount is the amount 1Click
    // committed to receive; if the built tx delivers less, that's PARTIAL_DEPOSIT.
    // No network call needed — we already know both numbers locally.
    const isNearDeposit = isNearIntentsRoute(params)
    if (isNearDeposit && params.inboundAddress) {
      // The UTXO builder emits { address, amount: String(sat) }; reading `.value`
      // here made this guard dead (Audit v10 V10-1).
      const outputs = unsignedTx.outputs as Array<{ address?: string; amount?: string }> | undefined
      // Normalize BCH addresses for comparison: buildUtxoTx may have converted
      // the legacy inboundAddress to cashaddr, so compare normalized forms.
      const normInbound = fromChain.id === 'bitcoincash'
        ? normalizeBchAddress(params.inboundAddress)
        : params.inboundAddress
      const depositOut = outputs?.find(o => o.address === normInbound)
      const depositSat = depositOut?.amount ? BigInt(depositOut.amount) : 0n
      if (depositSat <= 0n) {
        throw new Error(
          `NEAR Intents: deposit output to ${params.inboundAddress} not found in built tx — aborting to prevent fund loss`
        )
      }
      const quotedSat = parseUnits(params.amount, fromChain.decimals)
      if (depositSat < quotedSat) {
        const shortfall = quotedSat - depositSat
        throw new Error(
          `NEAR Intents: deposit shortfall — tx delivers ${depositSat} sat but ` +
          `quote expects ${quotedSat} sat (short by ${shortfall} sat). ` +
          (params.isMax
            ? `MAX leaves no room for the network fee, and NEAR Intents refunds a short deposit. Enter a smaller amount and get a new quote.`
            : `Refresh the quote and try again.`)
        )
      }
      swapLog(`[swap] NEAR Intents deposit verified: ${depositSat} sat (quote expects ${quotedSat} sat)`)
    }

    // An exact-amount memo deposit must carry the quoted amount: a short one
    // misses the memo's limit and is refunded (Audit v9 V9-3). Only MAX may
    // size the deposit from what is left after fees. A NEAR Intents deposit has
    // no memo but is bound to its quoted amount the same way (Audit v10 V10-1).
    if (!params.isMax && (params.memo || isNearDeposit) && params.inboundAddress) {
      const inbound = fromChain.id === 'bitcoincash' ? normalizeBchAddress(params.inboundAddress) : params.inboundAddress
      const deposit = (unsignedTx.outputs as Array<{ address?: string; amount?: string }> | undefined)?.find(o => o.address === inbound)
      const quoted = parseUnits(params.amount, fromChain.decimals)
      if (!deposit?.amount || BigInt(deposit.amount) !== quoted) {
        throw new Error(
          `Swap deposit is ${deposit?.amount ?? 'missing'} base units but the quote expects ${quoted}. ` +
          `Refusing to sign a deposit the swap would refund. Get a new quote and try again.`,
        )
      }
    }

  // ── All other chains (Cosmos, XRP, Solana, Tron, TON): send to vault with memo ──
  } else {
    // Resolve the canonical CAIP for the source asset and pull token decimals
    // from the cached SwapAsset list. Without this, buildTx's TRC-20 detection
    // (which keys off `params.caip` matching `tron:.../token:T...`) never
    // triggers for a USDT-on-TRON source — buildTx falls through to the native
    // TRX `createtransaction` path and would send `params.amount` as TRX to the
    // THORChain inbound address instead of as a USDT.transfer() call. Same
    // pattern would matter for any future SPL/non-EVM token sends.
    const knownAssets = await getSwapAssets()
    // CAIP-keyed lookup. Synthesized assets (picker selections Pioneer didn't
    // pre-list, e.g. SPL USDT — Pioneer's available-assets carries no SPL
    // tokens at all) won't be in knownAssets; fall back to the decimals the
    // picker asset carried. The SPL builder hard-throws when both are missing
    // rather than guessing — wrong decimals scale the send by 10^n.
    const fromAssetMeta = knownAssets.find(a => a.caip === params.fromCaip)
    const sourceCaip = fromAssetMeta?.caip ?? params.fromCaip
    const tokenDecimals = fromAssetMeta?.decimals ?? params.tokenDecimals

    const buildResult = await txb.buildTx(pioneer, fromChain, {
      chainId: fromChain.id,
      // MsgDeposit (RUNE/CACAO native swaps) ignores `to` — use sender as fallback
      to: params.inboundAddress || fromAddress,
      amount: params.amount,
      memo: params.memo,
      feeLevel: params.feeLevel,
      isMax: params.isMax && !isNearIntentsRoute(params), // a NEAR order is for exactly params.amount
      isSwapDeposit: true, // C1 fix: explicit flag for MsgDeposit (not inferred from memo)
      fromAddress,
      caip: sourceCaip,
      tokenDecimals,
      // MsgDeposit coins asset: THOR.RUNE for native, THOR.TCY/THOR.RUJI for
      // bank tokens. Without this the builder defaults to THOR.RUNE and the
      // network would try to take RUNE for a TCY/RUJI swap.
      depositAsset: fromAssetMeta?.asset,
    })
    unsignedTx = buildResult.unsignedTx
  }

  // Prebuilt Relay Solana payloads currently use a custom program plus
  // lookup-table accounts. Without a transaction-bound ClearSign descriptor the
  // device must classify that exact route as opaque. Ask for explicit one-shot
  // consent before the hardware prompt, but do not block other Solana or v0
  // transactions that firmware can natively ClearSign.
  const relaySolanaTx = fromChain.chainFamily === 'solana' ? params.relayTx?.serializedTx : undefined
  const firmwareVersion = relaySolanaTx ? ctx.getFirmwareVersion?.() : undefined
  const needsOpaqueSolanaFallback = Boolean(relaySolanaTx) &&
    // Both self-contained and LUT-backed certified messages bypass the host
    // opaque gate; firmware still authenticates every certificate/signature.
    !hasCompleteCertifiedSolanaEnvelope(unsignedTx) &&
    (!supportsSolanaV1(firmwareVersion) ||
      requiresSolanaBlindSigningConsent(undefined, false, firmwareVersion, relaySolanaTx))
  const buildSolanaBlindSignRequirement = async (): Promise<Error> => {
    // The device can't verify this transaction, so check it here instead:
    // simulate against an independent RPC and report what actually leaves the
    // wallet. This catches a quote server that built a transaction differing
    // from the quote the user approved. It is NOT device verification — a
    // compromised host could fake it — so the UI must say "checked on this
    // computer", never "verified". Best-effort: a failed check reports
    // unknown and still requires explicit consent.
    let outflow: string | undefined
    try {
      const { checkSolanaOutflow } = await import('./solana-outflow')
      const { DEFAULT_SOLANA_RPC_ENDPOINT, createRpcAltFetcher } = await import('./solana-alt')
      const endpoint = ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT
      // For a token-source swap the SOL balance barely moves — the tokens are
      // what leave. Watch the source mint's accounts or the report is
      // misleadingly reassuring.
      const sourceMint = params.fromCaip?.includes('/token:')
        ? params.fromCaip.split('/token:')[1]
        : undefined
      const r = await checkSolanaOutflow(unsignedTx.rawTx, fromAddress, sourceMint, endpoint)

      // Name WHY the device can't clear-sign this. Firmware has three
      // independent triggers (unknown program / lookup-table accounts /
      // unchecked SPL Transfer with no mint) and the generic "confirm this
      // transaction" prompt hides which one fired — so decode host-side and
      // say it out loud. Diagnostic only; never a security claim.
      let reason: string | undefined
      let decoded: string[] | undefined
      try {
        const { buildSolanaDecodedInfo } = await import('./solana-clearsign')
        const d = await buildSolanaDecodedInfo(unsignedTx.rawTx, createRpcAltFetcher(endpoint))
        const unknownPrograms = d.instructions
          .filter(i => i.status === 'unknown-program')
          .map(i => i.programName || i.programId)
        const parts: string[] = []
        if (unknownPrograms.length) parts.push(`unrecognized program(s): ${[...new Set(unknownPrograms)].join(', ')}`)
        if (d.altPubkeys.length) parts.push(`${d.altPubkeys.length} lookup table(s)`)
        const uncheckedTransfer = d.instructions.some(
          i => /token/i.test(i.programName || '') && /^transfer$/i.test(i.instructionName || ''))
        if (uncheckedTransfer) parts.push('SPL Transfer without a mint (unchecked)')
        reason = parts.join('; ') || undefined

        // Programs in the registry decode fully — show the user what each
        // instruction actually does, which is the "amount and destination"
        // the device itself can't reach for these routes.
        decoded = d.instructions
          .filter(i => i.status === 'known')
          .map(i => {
            const amt = i.args.find(a => a.name === 'amount')?.value
            // Match the destination label EXACTLY. A loose /to\b/ also matches
            // "refundTo" — which is the sender's own address — and .find()
            // returns it first, so the panel showed you sending to yourself.
            const dest = i.accounts.find(a => /^(vault|destination|recipient)$/i.test(a.label || ''))?.pubkey
            return [
              `${i.programName}: ${i.instructionName}`,
              amt ? `amount ${amt}` : null,
              dest ? `→ ${dest.slice(0, 6)}…${dest.slice(-4)}` : null,
            ].filter(Boolean).join(' · ')
          })
        if (!decoded.length) decoded = undefined

        swapLog(`${TAG} opaque Solana tx — ${reason || 'reason undetermined'}; instructions: ` +
          d.instructions.map(i => `${i.programName || i.programId}/${i.instructionName || i.status}`).join(', '))
      } catch (e: any) {
        swapLog(`${TAG} opaque-reason decode failed: ${e?.message}`)
      }

      // Decimals + symbol so the panel shows "100 USDT", not raw base units.
      // (This branch sits outside the builder block that resolves asset meta,
      // so look it up here rather than reaching for an out-of-scope binding.)
      const srcMeta = (await getSwapAssets()).find(a => a.caip === params.fromCaip)
      const srcDecimals = srcMeta?.decimals ?? params.tokenDecimals
      outflow = JSON.stringify({
        solAfter: r.solLamportsAfter?.toString(),
        tokensAfter: r.tokensAfter.map(t => ({
          mint: t.mint,
          amount: t.amountAfter.toString(),
          decimals: srcDecimals,
          symbol: srcMeta?.symbol,
        })),
        spending: params.amount,
        spendingSymbol: srcMeta?.symbol,
        // This panel has one SOL figure and no room for a footnote, so a
        // post-state the simulation did not establish is reported as no answer
        // rather than rendered — the alternative is "NaN SOL" and a drain
        // warning that cannot fire.
        unavailable: r.unavailable ?? (r.solLamportsAfter === undefined ? r.note : undefined),
        reason,
        decoded,
      })
    } catch (e: any) {
      swapLog(`${TAG} outflow check failed: ${e?.message}`)
    }
    return new Error(outflow
      ? `${SOLANA_BLIND_SIGNING_REQUIRED} ${outflow}`
      : SOLANA_BLIND_SIGNING_REQUIRED)
  }
  if (
    needsOpaqueSolanaFallback &&
    !confirmsUnverifiedTx(ctx.getDeviceCapabilities?.()) &&
    ctx.isAdvancedModeEnabled?.() !== true &&
    params.allowSolanaBlindSigning !== true
  ) {
    throw await buildSolanaBlindSignRequirement()
  }

  // Same shape as the Solana gate above, for EVM contract calls the firmware
  // cannot decode (relay/aggregator routes are the common case — they are not
  // in the device's pinned allowlist). A 7.16 root-certified envelope is the
  // one alternative to AdvancedMode; runtime/self-service metadata is
  // annotation-only and remains gated.
  if (fromChain.chainFamily === 'evm') {
    // Quotes are not execution proofs. Validate the final gas/value/calldata
    // after approvals, before prompting the device, even in Advanced Mode.
    if (params.relayTx && String(unsignedTx.data || '').length >= 10) {
      await assertPrebuiltSwapExecution(getEvmRpcSource(fromChain), {
        chainId: Number(unsignedTx.chainId), from: fromAddress!, to: unsignedTx.to,
        data: unsignedTx.data, value: unsignedTx.value, gas: unsignedTx.gasLimit,
        gasPrice: unsignedTx.gasPrice, maxFeePerGas: unsignedTx.maxFeePerGas,
        maxPriorityFeePerGas: unsignedTx.maxPriorityFeePerGas,
      })
    }
    if (!oneClick && !nearEth && isNearIntentsRoute(params)) {
      // Vault-only routes still verify the final deposit independently of the UI.
      await assertNearEthDeposit(unsignedTx, fromAddress, toAddress, params)
    }
    assertEvmSignable(unsignedTx)
  }

  // 4. Sign on device (user confirms tx details on hardware wallet)
  console.info(`${TAG} policy passed; signing ${fromChain.chainFamily} via ${nearEth ? 'NearSwapOrder + EthereumSignTx' : nearZcash ? 'NearSwapOrder + ZcashSignPCZT' : oneClick ? 'EthereumSignNearDeposit' : fromChain.signMethod} (advancedMode=${ctx.isAdvancedModeEnabled?.() ?? 'unknown'}, metadataKey=${unsignedTx?.txMetadata?.keyId ?? 'none'})`)
  stage(solanaNonce?.active ? 'swap-signing-nonce' : 'swap-signing', fromChain.chainFamily === 'evm' ? swapSigningTx(unsignedTx, oneClick || !!nearEth) : undefined)
  let signedTx: any
  const clearSignMaterial = nearOrder
    ? { payload: nearOrder.proofHash, format: 'NEAR_1CLICK_PROOF_SHA256', keyId: undefined,
        label: nearEth ? 'NEAR 1Click · Ethereum deposit' : 'NEAR 1Click · Zcash deposit' }
    : oneClick
    ? { payload: params.oneClickReview!.proofHash, format: 'NEAR_1CLICK_PROOF_SHA256', keyId: undefined,
        label: 'NEAR 1Click · Ethereum deposit' }
    : unsignedTx?.schema?.payload
    ? {
        payload: String(unsignedTx.schema.payload),
        format: 'KKSOLSC1_BASE64',
        keyId: unsignedTx.schema.signerKeyId,
        label: `ClearSign ${fromChain.coin} swap`,
      }
    : unsignedTx?.txMetadata?.signedPayload
      ? {
          payload: unsignedTx.txMetadata.signedPayload instanceof Uint8Array
            ? Buffer.from(unsignedTx.txMetadata.signedPayload).toString('hex')
            : String(unsignedTx.txMetadata.signedPayload),
          format: 'EVM_TX_METADATA',
          keyId: unsignedTx.txMetadata.keyId,
          label: `ClearSign ${fromChain.coin} swap`,
        }
      : undefined
  const clearSignRequest = clearSignMaterial ? {
    fromCaip: params.fromCaip,
    toCaip: params.toCaip,
    integration: params.integration,
    swapper: params.swapper,
  } : undefined
  let clearSignSentToDevice = false
  // What the device signed: without its description after a refusal of it.
  let signedUnsignedTx: any = unsignedTx
  const review = fromChain.chainFamily === 'solana'
    ? planSolanaSwapReview(ctx.solanaSwapReview, params, unsignedTx, fromAddress, firmwareVersion, !!solanaNonce?.active)
    : undefined
  const signOnDevice = (tx: any) => wrapSign(
    () => {
      clearSignSentToDevice = !oneClick && !nearOrder
      signedUnsignedTx = tx
      return protectSign(tx, 'swap', () => {
        if (oneClick) return signOneClickSwap((wallet as any).transport, tx, params, fromAddress!,
          checkOneClickSession, () => { clearSignSentToDevice = true })
        if (nearEth) return nearEth.sign(wallet, tx, () => { clearSignSentToDevice = true })
        if (nearZcash) {
          const payment = nearZcash.payment(parseUnits(params.amount, 8), () => { clearSignSentToDevice = true })
          return import('./txbuilder/zcash-transparent').then(({ signZcashTransparentTx }) =>
            signZcashTransparentTx(wallet, tx, { nearOrder: payment }))
        }
        if (!review) return txb.signTx(wallet, fromChain, tx)
        return signSolanaTwoStep({
          wallet, unsignedTx: tx, owner: fromAddress!, endpoint: review.endpoint,
          checkSession: review.checkSession, refreshEvidence: review.refreshEvidence,
          reviewFinal: async finalTx => {
            if (!review.matches(finalTx)) throw new Error('The refreshed Solana deposit changed during review')
            signedUnsignedTx = finalTx
          },
        })
      })
    },
    { operation: 'swap', chain: fromChain.coin, to: params.inboundAddress, value: params.amount, memo: params.memo },
  )
  try {
    try {
      signedTx = review || oneClick || nearOrder ? await signOnDevice(unsignedTx) : await signWithErc7730Fallback(unsignedTx, signOnDevice, stopSwapAfterErc7730Refusal(assertEvmSignable), TAG, undefined, ctx.getDeviceCapabilities?.())
    } catch (e: any) {
      if (review || oneClick || nearOrder) throw e // A dedicated signing refusal is terminal.
      // The device refused the SCHEMA, not the transaction. Firmware validates
      // schema material BEFORE it draws any confirm screen (fsm_msg_solana.h),
      // so this failure cost the user nothing and they saw nothing. The schema
      // was only ever an enhancement — better screens — and must never be the
      // reason a swap cannot proceed.
      if (unsignedTx?.schema && /Invalid Solana instruction schema/i.test(deviceErrorMessage(e))) {
        // Do NOT silently re-sign without the schema. Dropping it means this
        // transaction gets blind-signed, and the opaque-consent panel exists to
        // show the user what it actually moves (host-side outflow simulation)
        // before that happens. Skipping straight past it would trade a gate for
        // a silent downgrade, which is worse.
        //
        // Ask instead.
        swapLog(`${TAG} device refused the clear-sign schema — checking outflow before requesting blind-sign consent`)
        throw await buildSolanaBlindSignRequirement()
      } else {
        throw e
      }
    }
    if (clearSignMaterial && (oneClick || nearOrder || signedUnsignedTx?.schema || signedUnsignedTx?.txMetadata)) onClearSignEvent?.({
      outcome: 'signed', chain: fromChain.coin, ...clearSignMaterial,
      keyId: Number.isInteger(clearSignMaterial.keyId) ? clearSignMaterial.keyId : undefined,
      sentToDevice: clearSignSentToDevice, request: clearSignRequest,
    })
  } catch (e: any) {
    // hdwallet throws the decoded protobuf Failure object, not an Error — log
    // and rethrow the unwrapped reason so it survives the RPC boundary.
    const reason = deviceErrorMessage(e)
    if (clearSignMaterial) onClearSignEvent?.({
      outcome: 'blocked', chain: fromChain.coin, ...clearSignMaterial,
      keyId: Number.isInteger(clearSignMaterial.keyId) ? clearSignMaterial.keyId : undefined,
      sentToDevice: clearSignSentToDevice, request: clearSignRequest,
      error: reason,
    })
    console.error(`${TAG} SIGN FAILED: ${reason}`)
    console.error(`${TAG}   chain=${fromChain.id}, method=${oneClick ? 'EthereumSignNearDeposit' : fromChain.signMethod}`)
    if (e instanceof Error && e.stack) console.error(`${TAG}   stack: ${e.stack.split('\n').slice(0, 5).join('\n')}`)
    throw toDeviceError(e)
  }
  hold.signed = true
  operation?.assertCurrent()
  swapLog(`${TAG} Sign complete, serialized=${!!signedTx?.serialized || !!signedTx?.serializedTx}`)

  // 5. Broadcast — built-in EVM chains use Pioneer; custom chains use the
  // explicitly configured node. Both verify the recovered signer first.
  if (oneClick) checkOneClickSession()
  // An order can be funded or expire while the user reviews the device.
  if (nearOrder) await nearOrder.refresh()
  let txid: string
  const swapRpcUrl = fromChain.chainFamily === 'evm' ? (getEvmRpcSource(fromChain) || fromChain.networkId) : undefined
  if (swapRpcUrl && fromChain.chainFamily === 'evm') {
    // Extract serialized tx hex from signed result
    const serializedHex: string | undefined = typeof signedTx === 'string' ? signedTx
      : signedTx?.serializedTx || signedTx?.serialized
    if (!serializedHex) {
      throw new Error(`Cannot extract serialized tx from signed result: ${JSON.stringify(signedTx).slice(0, 200)}`)
    }
    stage('swap-broadcasting')
    try {
      txid = await broadcastEvmTx(swapRpcUrl, serializedHex, fromAddress)
      swapLog(`${TAG} Broadcast via ${isPioneerEvmSource(swapRpcUrl) ? 'Pioneer' : 'custom RPC'}: ${txid}`)
    } catch (directErr: any) {
      // A signer-verification failure is a local safety decision, not an RPC
      // availability problem. Never route the rejected bytes around the guard
      // through Pioneer.
      if (directErr instanceof EvmSignerVerificationError || directErr instanceof EvmBroadcastMismatchError) throw directErr
      // The built-in path already called Pioneer. Preserve its error rather
      // than submitting the same transaction to the same service a second time.
      if (isPioneerEvmSource(swapRpcUrl)) throw directErr

      // The pre-sign balance check in buildRelaySwapTx already verified
      // value + gas <= native balance against this same RPC URL. So a node
      // "insufficient funds" here is NOT a real gas shortage — it's a stale
      // view from the load-balanced endpoint (the balance read and the
      // broadcast can hit different backends) or an in-flight pending tx.
      // Do NOT relabel it as "add ETH for gas" (that misleads the user) and
      // do NOT swallow the original message — log it and fall through to
      // Pioneer, which may reach a better-synced node.
      console.warn(`${TAG} Direct RPC broadcast failed (${directErr.message}), falling back to Pioneer...`)
      operation?.assertCurrent()
      try {
        const result = await txb.broadcastTx(pioneer, fromChain, signedTx)
        const { ethers } = await import('ethers')
        const hash = ethers.utils.keccak256(serializedHex.startsWith('0x') ? serializedHex : '0x' + serializedHex)
        if (result.txid?.toLowerCase() !== hash) throw new EvmBroadcastMismatchError(hash)
        txid = hash
      } catch (pioneerErr: any) {
        console.error(`${TAG} BROADCAST FAILED (both direct RPC and Pioneer):`)
        console.error(`${TAG}   Direct: ${directErr.message}`)
        console.error(`${TAG}   Pioneer: ${pioneerErr.message}`)
        throw pioneerErr
      }
    }
  } else {
    if (review) {
      review.checkSession()
      await verifySolanaLifetime(review.endpoint, signedTx.lifetime)
      review.checkSession()
    } else {
      ctx.solanaSwapReview?.checkRestSession?.()
    }
    stage('swap-broadcasting')
    try {
      const result = await txb.broadcastTx(pioneer, fromChain, signedTx)
      if (review && result.txid !== bs58.encode(signedTx.signature)) {
        throw new Error('Solana provider returned an unexpected transaction ID')
      }
      txid = result.txid
    } catch (e: any) {
      console.error(`${TAG} BROADCAST FAILED: ${e.message}`)
      console.error(`${TAG}   signedTx keys: ${signedTx ? Object.keys(signedTx).join(', ') : 'null'}`)
      if (review) throw new Error('Solana submission could not be confirmed. Check transaction history before starting another swap.')
      // A Solana transaction is only valid for ~30 s after its blockhash was fetched (as signing starts). Resending the same
      // signed bytes can never succeed, and the network refused it before anything moved.
      if (fromChain.chainFamily === 'solana' && /blockhash not found/i.test(e.message || ''))
        throw new Error(`The Solana transaction expired before it was sent (a transaction is only valid for about ${SOLANA_SIGN_SECONDS} seconds after signing starts). Nothing was sent and no funds moved. Get a new quote and confirm it faster.`)
      throw e
    }
  }

  swapLog(`${TAG} Broadcast success: ${txid}`)

  return {
    txid,
    fromCaip: params.fromCaip,
    toCaip: params.toCaip,
    fromAmount: params.amount,
    expectedOutput: params.expectedOutput,
    ...(approvalTxid ? { approvalTxid } : {}),
    ...(fromAmountBaseUnits ? { fromAmountBaseUnits } : {}),
    ...(solanaNonce ? { solanaNonce } : {}),
    fromAddress,
    toAddress,
  }
}

// ── Relay swap tx building (pre-built calldata from bridge protocol) ──


/** The certified ClearSign proof for this Relay Solana tx, or undefined when
 *  the route is not certified (consented blind sign, old firmware, no match,
 *  or an envelope the device would not apply). */
async function resolveRelayCertifiedProof(
  params: ExecuteSwapParams,
  rawTx: string,
  firmwareVersion: string | undefined,
  signerAddress?: string,
): Promise<{ certifiedProof: Awaited<ReturnType<typeof findCertifiedSolanaProof>>; reviewedNatively: boolean }> {
  // A KeepKey-certified schema lets the device decode this instruction —
  // program, amount, destination — instead of showing a blind-sign prompt.
  // The root certificate authorizes firmware to trust the resolved LUT
  // accounts directly, so it needs no AdvancedMode and works even when the
  // message still carries lookup tables. Never blocks the fallback: a
  // service outage or a route outside the reviewed catalog just drops
  // through to the opaque-consent path below.
  let certifiedProof: Awaited<ReturnType<typeof findCertifiedSolanaProof>>
  let reviewedNatively = false
  const rc15 = supportsSolanaV1(firmwareVersion)
  if (rc15) {
    const refusal = solanaFirmwareCannotSign(rawTx, firmwareVersion)
    if (refusal?.reason) throw new Error(refusal.reason)
  }
  if (params.allowSolanaBlindSigning === true) {
    // The user consented to signing this one blind, usually because the
    // device refused the certified proof. Sending the proof again would be
    // refused again and ask for consent again, in a loop.
    console.info(`${TAG} Solana blind signing consented; no certified proof attached`)
  } else if (rc15 &&
    !requiresSolanaBlindSigningConsent(undefined, false, firmwareVersion, rawTx)) {
    console.info(`${TAG} Solana transaction is reviewed natively`)
    reviewedNatively = true
  } else if (supportsCertifiedClearSign(firmwareVersion) &&
    (Buffer.from(rawTx, 'base64')[0] !== SOLANA_V1_PREFIX || supportsSolanaV1(firmwareVersion))) {
    const catalogKey = isTokenCaip(params.fromCaip) ? 'relayDepositToken' : 'relayDepositNative'
    try {
      certifiedProof = await findCertifiedSolanaProof(rawTx, catalogKey)
    } catch (err: any) {
      console.warn(`${TAG} certified Solana ClearSign proof unavailable: ${err?.message || err}`)
    }
    // The service matches a catalogKey request without the firmware's
    // companion rule. An envelope the device would not apply is a hard
    // failure there, so it is dropped and the consent path below runs.
    if (certifiedProof && !certifiedSolanaProofApplies(rawTx, catalogKey, certifiedProof, { firmwareVersion, signerAddress })) {
      console.info(`${TAG} certified Solana ClearSign proof dropped: the device would not apply ${catalogKey} to this transaction; using the existing consent flow`)
      certifiedProof = undefined
    }
  } else {
    console.info(`${TAG} certified Solana ClearSign unsupported by firmware ${firmwareVersion || 'unknown'}; using the existing consent flow`)
  }
  return { certifiedProof, reviewedNatively }
}

/** The Relay Solana prebuilt transaction as the device signs it. Exported for tests. */
export async function buildRelaySolanaUnsignedTx(
  params: ExecuteSwapParams,
  addressNList: number[],
  firmwareVersion: string | undefined,
  signerAddress?: string,
  /** Set when signing for real: the blockhash is refreshed from this endpoint so it is newest when the device starts. */
  freshBlockhashEndpoint?: string,
): Promise<any> {
  return (await buildRelaySolanaSwapTx(params, addressNList, firmwareVersion, undefined, { signerAddress, freshBlockhashEndpoint })).unsignedTx
}

export interface SolanaNonceContext {
  /** The wallet's Solana address (the single signer). */
  owner: string
  endpoint: string
  mode?: 'auto' | 'off'
  rpc?: NonceRpc
  altFetcher?: AltAccountFetcher
  /** Preview only: report what execution would do without holding the nonce lock. */
  preview?: boolean
}

/**
 * Same as {@link buildRelaySolanaUnsignedTx}, plus the durable-nonce decision.
 * With `nonceCtx`, an opaque (NOT certified) tx is rewritten to
 * AdvanceNonce + original instructions BEFORE anything reads the bytes
 * (simulation, decode, consent, signing), so all of them see the final tx.
 * `release` frees the one-in-flight nonce lock; call it after broadcast.
 *
 * When `signing.freshBlockhashEndpoint` is set, the blockhash is refreshed
 * FIRST, before the certified lookup (the LUT proof binds the whole message,
 * blockhash included) and before simulation, decode, consent and signing.
 * A nonce rewrite then replaces that blockhash with the nonce value, which
 * is never refreshed afterwards (that would break it). Only opaque txs get
 * a nonce: not certified routes, not txs the firmware reviews natively.
 *
 * Throws SOLANA_NONCE_SETUP_REQUIRED (before anything is signed) when the wallet has no nonce account yet and mode is
 * not 'off'.
 */
export async function buildRelaySolanaSwapTx(
  params: ExecuteSwapParams,
  addressNList: number[],
  firmwareVersion: string | undefined,
  nonceCtx?: SolanaNonceContext,
  signing: { signerAddress?: string; freshBlockhashEndpoint?: string } = {},
): Promise<{ unsignedTx: any; nonce?: SolanaNonceInfo; release?: () => void; nonceHold?: { address: string; nonceValue: string }; setupRequired?: { address: string; rentLamports: string; feeLamports: string } }> {
  const quotedTx = String(params.relayTx?.serializedTx || '')
  // Refresh BEFORE the certified lookup, always. The LUT proof signs
  // sha256(message bytes), recentBlockhash included, and firmware recomputes
  // it over the bytes it signs: a refresh after the lookup breaks the proof.
  // A durable-nonce rewrite below replaces this blockhash with the nonce
  // value, and a provider tx that already uses a nonce is never refreshed.
  const rawTx = signing.freshBlockhashEndpoint ? await withFreshBlockhash(quotedTx, signing.freshBlockhashEndpoint) : quotedTx
  const { certifiedProof, reviewedNatively } = await resolveRelayCertifiedProof(params, rawTx, firmwareVersion, signing.signerAddress)
  if (certifiedProof) {
    console.info(`${TAG} certified Solana ClearSign proof attached (${certifiedProof.lutProof?.accounts.length || 0} LUT accounts)`)
  }

  if (params.relayTx?.solanaSwapMetadata && !certifiedProof) {
    // The old host model called protobuf fields 5-7 "swap metadata".
    // Firmware 7.16 defines those fields as a repeated LUT account list,
    // its signature, and signer id. Sending the obsolete envelope would
    // be ignored as a malformed LUT list and must never count as verified
    // ClearSign coverage or suppress the explicit blind-sign consent.
    swapLog(`${TAG} obsolete Solana swap metadata withheld: 7.16 requires a LUT account attestation`)
  }
  // DURABLE NONCE is for opaque swaps only. A certified route never gets
  // AdvanceNonce (only the fresh blockhash above): firmware 7.17 RC18 schema_applies rejects
  // an AdvanceNonce companion instruction, so a rewritten certified tx would
  // lose clear-signing. Firmware follow-up (RC19+): accept AdvanceNonce with
  // authority == signer as an inert companion; see
  // docs/handoffs/solana-durable-nonce-20261209/README.md.
  // A tx the firmware reviews natively is not opaque either: it keeps its
  // bytes, so the device review and the host checks see the same tx.
  let finalRawTx = rawTx
  let nonce: SolanaNonceInfo | undefined
  let release: (() => void) | undefined
  let nonceHold: { address: string; nonceValue: string } | undefined
  let setupRequired: { address: string; rentLamports: string; feeLamports: string } | undefined
  if (nonceCtx && !certifiedProof && !reviewedNatively) {
    const plan = await planNonceRewrite(rawTx, nonceCtx.owner, nonceCtx.endpoint, nonceCtx.mode, nonceCtx.rpc, nonceCtx.altFetcher)
    if (plan.kind === 'rewritten') {
      finalRawTx = plan.rawTx
      nonce = { active: true }
      if (nonceCtx.preview) plan.release()
      else { release = plan.release; nonceHold = { address: plan.address, nonceValue: plan.nonceValue } }
      console.info(`${TAG} durable nonce ${plan.address} applied to opaque Solana swap`)
    } else if (plan.kind === 'setup-required') {
      setupRequired = { address: plan.address, rentLamports: plan.rentLamports.toString(), feeLamports: plan.feeLamports.toString() }
      nonce = { active: false, setupRequired: true, reason: 'One-time durable nonce setup is needed first' }
      if (!nonceCtx.preview) {
        throw new Error(`${SOLANA_NONCE_SETUP_REQUIRED} ${JSON.stringify(setupRequired)}`)
      }
    } else {
      nonce = { active: false, reason: plan.reason }
      console.info(`${TAG} ${plan.reason}`)
    }
  }
  return {
    unsignedTx: {
      addressNList,
      rawTx: finalRawTx,
      allowBlindSigning: params.allowSolanaBlindSigning === true,
      ...(certifiedProof
        ? { ...(certifiedProof.lutProof ? { lutProof: certifiedProof.lutProof } : {}), schema: certifiedProof.schema, certificate: certifiedProof.certificate }
        : {}),
    },
    ...(nonce ? { nonce } : {}),
    ...(release ? { release, nonceHold } : {}),
    ...(setupRequired ? { setupRequired } : {}),
  }
}

// ── One-time durable-nonce account setup ──

/**
 * Create the wallet's nonce account (CreateAccountWithSeed + Initialize).
 * Firmware does not parse CreateAccountWithSeed, so this is a blind sign: the
 * caller (UI) must have shown the rent and got explicit consent. Idempotent:
 * an existing valid account returns without signing anything.
 */
export async function setupSolanaNonce(ctx: SwapContext, consentedRentLamports: string, rpc: NonceRpc | undefined = ctx.solanaNonceDeps?.rpc, fromPath?: number[]): Promise<SolanaNonceSetupResult> {
  if (!/^[0-9]{1,15}$/.test(String(consentedRentLamports))) throw new Error('Nonce setup needs the deposit the user agreed to')
  const solana = ctx.getAllChains().find(c => c.chainFamily === 'solana')
  if (!solana) throw new Error('Solana is not available on this wallet')
  const chain = chainAtPath(solana, fromPath)
  const derived = await ctx.wallet.solanaGetAddress({ addressNList: chain.defaultPath, showDisplay: false })
  const owner: string | undefined = typeof derived === 'string' ? derived : derived?.address
  if (!owner) throw new Error('Could not derive the Solana address')
  const endpoint = ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT

  const before = await getNonceStatus(owner, endpoint, rpc)
  if (before.status === 'ready') return { address: before.address }
  if (before.status === 'invalid') throw new Error(`Cannot set up the nonce account: ${before.reason}`)
  if (before.status === 'unavailable') throw new Error(`Cannot set up the nonce account: ${before.reason}`)

  const setup = await buildNonceSetupTx(owner, endpoint, rpc, BigInt(consentedRentLamports))
  if (setup.sufficient === undefined) throw new Error(setup.unavailable)
  if (!setup.sufficient) {
    throw new Error(`Not enough SOL for the one-time setup: needs ${setup.needed} lamports, wallet has ${setup.have}`)
  }
  const signed = await ctx.wrapSign(
    () => txb.signTx(ctx.wallet, chain, { addressNList: chain.defaultPath, rawTx: setup.txBase64, allowBlindSigning: true }),
    { operation: 'solana-nonce-setup', chain: chain.coin },
  )
  const pioneer = await getPioneer()
  const { txid } = await txb.broadcastTx(pioneer, chain, signed)

  // Never report ready on a guess: the account must read back valid.
  const after = await waitForNonceReady(owner, endpoint, rpc)
  if (after.status !== 'ready') {
    throw new Error(`Nonce setup was sent (${txid}) but the account is not ready yet. Check again in a moment.`)
  }
  return { address: after.address, txid, rentLamports: setup.rentLamports.toString() }
}

async function waitForNonceReady(owner: string, endpoint: string, rpc?: NonceRpc) {
  let last = await getNonceStatus(owner, endpoint, rpc)
  for (let i = 0; i < 20 && last.status !== 'ready'; i++) {
    await new Promise(r => setTimeout(r, rpc ? 0 : 1500))
    last = await getNonceStatus(owner, endpoint, rpc)
  }
  return last
}


/** Build the unsigned swap tx(s) without signing or broadcasting. Used by
 *  the UI to surface the exact hdwallet payload on the Confirm Quote screen
 *  so the user can audit before clicking Confirm. For ERC-20 sources that
 *  need approval, returns BOTH the approve tx and the projected deposit tx
 *  (with nonce assumed to advance after approval), and the approve(0) reset
 *  that precedes them when a smaller allowance is left over. */
export async function previewSwapBuild(
  params: ExecuteSwapParams,
  ctx: SwapContext,
): Promise<{ resetApproveTx?: any; approveTx?: any; unsignedTx: any; solanaNonce?: SolanaNonceInfo; runtimeProvider?: RuntimeProviderNamed; nearDepositIdentity?: SwapQuote['nearDepositIdentity']; allowance?: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string }; balance?: { current: string; required: string; sufficient: boolean; tokenContract?: string } }> {
  const { wallet, getAllChains, getEvmRpcSource } = ctx

  const allChains = getAllChains()
  const source = allChains.find(c => c.id === params.fromChainId)
  if (!source) throw new Error(`Unknown source chain: ${params.fromChainId}`)
  const fromChain = chainAtPath(source, params.fromPath)
  if (fromChain.chainFamily === 'solana' && params.relayTx?.serializedTx) {
    validateSolanaV1SigningRequest(Buffer.from(params.relayTx.serializedTx, 'base64'))
  }
  const toChain = allChains.find(c => c.id === params.toChainId)
  if (!toChain) throw new Error(`Unknown destination chain: ${params.toChainId}`)

  const isErc20Source = isTokenCaip(params.fromCaip) && fromChain.chainFamily === 'evm'

  let fromAddress = params.fromAddressOverride
  if (!fromAddress) {
    const fromPath = fromChain.chainFamily === 'evm' && params.fromEvmAddressIndex != null
      ? evmAddressPath(params.fromEvmAddressIndex)
      : fromChain.defaultPath
    const addrParams: any = {
      addressNList: fromPath,
      showDisplay: false,
      coin: fromChain.chainFamily === 'evm' ? 'Ethereum' : fromChain.coin,
    }
    if (fromChain.scriptType) addrParams.scriptType = fromChain.scriptType
    const addrMethod = fromChain.id === 'ripple' ? 'rippleGetAddress' : fromChain.rpcMethod
    const addrResult = await wallet[addrMethod](addrParams)
    fromAddress = typeof addrResult === 'string' ? addrResult : addrResult?.address
  }
  if (!fromAddress) throw new Error('Could not derive sender address')

  const oneClick = oneClickRoute(params, ctx.getDeviceCapabilities?.())
  const nearEth = nearEthPlan(params, fromAddress, params.toAddressOverride, ctx)
  if (oneClick) requireOneClick(fromChain.networkId === 'eip155:1' && toChain.networkId === 'eip155:1',
    '1Click requires Ethereum mainnet')
  const hasPrebuiltTx = !!params.relayTx
  const isNativeDeposit = isNativeDepositCaip(params.fromCaip)
  const isMemolessTransfer = isPlainSwapDeposit(params)
  if (!params.inboundAddress && !isNativeDeposit && !hasPrebuiltTx) throw new Error('Missing inbound vault address from quote')
  if (!params.memo && !hasPrebuiltTx && !isMemolessTransfer) throw new Error('Missing swap memo from quote')
  assertSwapMemoFitsSource(params.memo, params.fromCaip)

  const pioneer = await getPioneer()

  if (hasPrebuiltTx) {
    if (fromChain.chainFamily === 'solana' && params.relayTx?.serializedTx) {
      // Show the bytes the device would be sent: the nonce rewrite (opaque
      // routes only) happens here too, without holding the nonce lock.
      const built = await buildRelaySolanaSwapTx(params, fromChain.defaultPath, ctx.getFirmwareVersion?.(), {
        owner: fromAddress,
        endpoint: ctx.getSolanaRpcEndpoint?.() || DEFAULT_SOLANA_RPC_ENDPOINT,
        mode: params.solanaNonceMode,
        preview: true,
        rpc: ctx.solanaNonceDeps?.rpc,
        altFetcher: ctx.solanaNonceDeps?.altFetcher,
      })
      return {
        unsignedTx: { addressNList: fromChain.defaultPath, rawTx: built.unsignedTx.rawTx },
        ...(built.nonce ? { solanaNonce: built.nonce } : {}),
      }
    }
    if (fromChain.chainFamily === 'tron') {
      // Tron has no nonces — buildRelaySwapTx is EVM-only. Route through TronGrid txbuilder.
      const knownAssets = await getSwapAssets()
      const fromAssetMeta = knownAssets.find(a => a.caip === params.fromCaip)
      const buildResult = await txb.buildTx(pioneer, fromChain, {
        chainId: fromChain.id,
        to: params.relayTx!.to || params.inboundAddress,
        amount: params.amount, memo: params.memo || '', feeLevel: params.feeLevel, isMax: params.isMax,
        isSwapDeposit: true, fromAddress,
        caip: fromAssetMeta?.caip ?? params.fromCaip, tokenDecimals: fromAssetMeta?.decimals ?? params.tokenDecimals,
      })
      return { unsignedTx: buildResult.unsignedTx }
    }
    if (fromChain.chainFamily !== 'evm') throw new Error(`Unsupported prebuilt swap transaction for ${fromChain.coin}`)
    const certifiedSupported = supportsCertifiedClearSign(ctx.getFirmwareVersion?.())
    const runtimeGate = { firmwareVersion: ctx.getFirmwareVersion?.(), advancedMode: ctx.isAdvancedModeEnabled?.() === true, capabilities: ctx.getDeviceCapabilities?.() }
    const result = await buildRelaySwapTx(params, fromChain, fromAddress, getEvmRpcSource, isErc20Source, /* previewMode */ true, certifiedSupported, runtimeGate)
    return {
      unsignedTx: result.unsignedTx, resetApproveTx: result.resetApproveTx, approveTx: result.approveTx, allowance: result.allowance, balance: result.balance,
      runtimeProvider: result.runtimeProvider,
      ...(nearEth ? { nearDepositIdentity: await nearEth.preview(result.unsignedTx) } : {}),
      ...(oneClick ? { nearDepositIdentity: await previewOneClickPayment(result.unsignedTx, params, fromAddress) } : {}),
    }
  }
  if (fromChain.chainFamily === 'evm') {
    const result = await buildEvmSwapTx(params, fromChain, fromAddress, pioneer, getEvmRpcSource, isErc20Source, wallet, /* previewMode */ true, undefined, undefined, undefined, supportsCertifiedClearSign(ctx.getFirmwareVersion?.()), undefined, ctx.getFirmwareVersion?.())
    return { unsignedTx: result.unsignedTx, resetApproveTx: result.resetApproveTx, approveTx: result.approveTx, allowance: result.allowance, balance: result.balance }
  }
  if (fromChain.chainFamily === 'utxo') {
    const { xpub, allXpubs, scriptTypeOverride, accountPath } = await swapUtxoFunding(fromChain, ctx)
    const buildResult = await txb.buildTx(pioneer, fromChain, {
      chainId: fromChain.id, to: params.inboundAddress, amount: params.amount, memo: params.memo,
      feeLevel: params.feeLevel, isMax: params.isMax, isSwapDeposit: true, fromAddress, xpub, allXpubs, scriptTypeOverride, accountPath,
    })
    return { unsignedTx: buildResult.unsignedTx }
  }
  // cosmos / xrp / solana / tron / ton
  const knownAssets = await getSwapAssets()
  const fromAssetMeta = knownAssets.find(a => a.caip === params.fromCaip)
  const buildResult = await txb.buildTx(pioneer, fromChain, {
    chainId: fromChain.id,
    to: params.inboundAddress || fromAddress,
    amount: params.amount, memo: params.memo, feeLevel: params.feeLevel, isMax: params.isMax && !isNearIntentsRoute(params),
    isSwapDeposit: true, fromAddress,
    // Prefer Pioneer's canonical CAIP (correct case for TRON tokens) but fall
    // back to the picker-supplied CAIP for synthesized selections. Same for
    // decimals: synthesized token sources (e.g. SPL USDT, absent from
    // Pioneer's available-assets) carry them in params.tokenDecimals.
    caip: fromAssetMeta?.caip ?? params.fromCaip, tokenDecimals: fromAssetMeta?.decimals ?? params.tokenDecimals,
    // Match the execute path: THOR.TCY/THOR.RUJI deposit asset, not the
    // hardcoded THOR.RUNE default, so the preview shows the right coin.
    depositAsset: fromAssetMeta?.asset,
  })
  return { unsignedTx: buildResult.unsignedTx }
}

async function buildRelaySwapTx(
  params: ExecuteSwapParams,
  fromChain: ChainDef,
  fromAddress: string,
  getEvmRpcSource: (chain: ChainDef) => string | undefined,
  isErc20Source = false,
  previewMode = false,
  certifiedMetadataSupported = false,
  runtimeGate: { firmwareVersion?: string; advancedMode: boolean; named?: RuntimeProviderNamed | null; capabilities?: readonly number[] } = { advancedMode: false },
): Promise<{ unsignedTx: any; runtimeSigner?: RuntimeEvmSigner; runtimeProvider?: RuntimeProviderNamed; resetApproveTx?: any; approveTx?: any; fromAmountBaseUnits?: string; allowance?: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string }; balance?: { current: string; required: string; sufficient: boolean; tokenContract?: string } }> {
  const relay = params.relayTx!
  const signedDeposit = !!(params.oneClickReview || params.nearOrderReview)
  const evmSigningPath = params.fromEvmAddressIndex != null
    ? evmAddressPath(params.fromEvmAddressIndex)
    : fromChain.defaultPath
  console.log(`${TAG} buildRelaySwapTx: relay.value=${relay.value} relay.gasLimit=${relay.gasLimit} relay.maxFeePerGas=${relay.maxFeePerGas} relay.maxPriorityFeePerGas=${relay.maxPriorityFeePerGas}`)

  // Guard: when the quote ships a chainId, it MUST match the locally-resolved
  // source chain to prevent signing a tx for chain A with a nonce from chain
  // B (real risk for cross-chain bridges like Relay). Single-chain
  // aggregators (e.g. shapeshiftSwap on ETH → ETH) omit chainId because
  // it's implicit; in that case we trust the source chain.
  const expectedChainId = parseInt(fromChain.chainId || '0', 10)
  if (relay.chainId != null && relay.chainId !== expectedChainId) {
    throw new Error(
      `Quote chainId mismatch: quote says ${relay.chainId} but source chain ${fromChain.id} is ${expectedChainId}. ` +
      `Aborting — stale or mismatched quote.`
    )
  }

  const chainId = expectedChainId
  const rpcUrl = getEvmRpcSource(fromChain)

  // Fetch nonce (relay tx doesn't include it)
  let nonce: number | undefined
  if (rpcUrl) {
    try { nonce = await getEvmNonce(rpcUrl, fromAddress) } catch (e: any) {
      console.warn(`${TAG} Failed to fetch nonce via EVM service for relay tx: ${e.message}`)
      if (isPioneerEvmSource(rpcUrl)) throw e
    }
  }
  if (nonce === undefined) {
    const pioneer = await getPioneer()
    try {
      const nd = await pioneer.GetNonceByNetwork({ networkId: fromChain.networkId, address: fromAddress })
      nonce = nd?.data?.nonce
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch nonce via Pioneer for relay tx: ${e.message}`)
    }
  }
  if (nonce === undefined || nonce === null) {
    throw new Error(`Failed to fetch nonce for ${fromAddress} on ${fromChain.id} — cannot build relay tx`)
  }

  // Use gas params from relay quote, with sane fallbacks.
  // Mirror the normal EVM path: try quote fields → RPC → Pioneer → chain-specific floor.
  //
  // Relay gas limit: use quote-provided value, then chain-specific fallback.
  // 300000 is correct only for Arbitrum (different gas accounting). L2s like
  // Base/Optimism use mainnet-equivalent gas units; 300000 overestimates by 3-6x
  // and causes the pre-sign balance check to fail on tight balances.
  const RELAY_GAS_LIMIT_FALLBACK: Record<string, string> = {
    arbitrum: '300000',
    base: '100000',
    optimism: '100000',
    polygon: '150000',
    avalanche: '150000',
    bsc: '150000',
    ethereum: '150000',
  }
  const gasLimit = bufferedSwapGasLimit(relay.gasLimit || RELAY_GAS_LIMIT_FALLBACK[fromChain.id] || '150000', relay.data)
  console.log(`${TAG} relay gasLimit: provided=${relay.gasLimit} resolved=${gasLimit} chain=${fromChain.id}`)
  const floorGasPrice = swapGasFloorWei(fromChain.id)
  // Firmware EIP-1559 signing is broken for chainId >= 256: the firmware hashes
  // only the LSB of chainId instead of the full big-endian RLP encoding, so the
  // signature recovers to a wrong address on Base (8453), Arbitrum (42161), and
  // Avalanche (43114). Chains with chainId <= 255 (ETH=1, OP=10, BSC=56, Polygon=137)
  // happen to be correct. Force legacy gasPrice for affected chains until the
  // firmware bug is fixed in ethereum.c (hash_rlp_number vs hash_rlp_field).
  const eip1559Ok = chainId < 256

  let gasPrice: string | undefined
  let maxFeePerGas: string | undefined
  let maxPriorityFeePerGas: string | undefined

  if (relay.maxFeePerGas && eip1559Ok) {
    // EIP-1559 tx — start from Relay's quote, but cross-check against our own
    // locally-computed buffer (nextBaseFee * 3 + 1.5 gwei priority floor). Relay
    // can ship a maxFeePerGas that was current at quote time but stale by
    // broadcast; if local says higher, we use local so the tx isn't stranded
    // when base fee spikes between quote and signing.
    const relayMaxFee = BigInt(relay.maxFeePerGas)
    const relayPrio = relay.maxPriorityFeePerGas
      ? BigInt(relay.maxPriorityFeePerGas)
      : relayFallbackTip(fromChain.id) // 1.5 gwei; 30 gwei on Polygon, which refuses lower tips
    let chosenMaxFee = relayMaxFee
    let chosenPrio = relayPrio
    if (rpcUrl) {
      const liveFee = await getEvmFeeData(rpcUrl).catch(() => null)
      if (liveFee) {
        if (liveFee.maxFeePerGas > chosenMaxFee) {
          swapLog(`${TAG} Relay tx: bumping maxFeePerGas ${chosenMaxFee} → ${liveFee.maxFeePerGas} (local 3x buffer beats Relay quote)`)
          chosenMaxFee = liveFee.maxFeePerGas
        }
        if (liveFee.maxPriorityFeePerGas > chosenPrio) chosenPrio = liveFee.maxPriorityFeePerGas
      }
    }
    if (chosenPrio > chosenMaxFee) {
      swapLog(`${TAG} Relay tx: bumping maxFeePerGas ${chosenMaxFee} → ${chosenPrio} to cover maxPriorityFeePerGas`)
      chosenMaxFee = chosenPrio
    }
    maxFeePerGas = toHex(chosenMaxFee)
    maxPriorityFeePerGas = toHex(chosenPrio)
  } else if (rpcUrl) {
    // Quote shipped only legacy gasPrice (or nothing) — prefer EIP-1559 from RPC
    // since legacy gasPrice on EIP-1559 chains often comes back below base fee.
    // Skip EIP-1559 for chainId >= 256 (firmware signing bug, see eip1559Ok above).
    const feeData = eip1559Ok ? await getEvmFeeData(rpcUrl) : null
    if (feeData) {
      // Floor maxFeePerGas at 2x chain min (so we still beat base on quiet chains)
      const floor1559 = floorGasPrice * 2n
      maxFeePerGas = toHex(feeData.maxFeePerGas > floor1559 ? feeData.maxFeePerGas : floor1559)
      maxPriorityFeePerGas = toHex(feeData.maxPriorityFeePerGas)
      swapLog(`${TAG} Relay tx: using EIP-1559 from RPC (maxFee=${feeData.maxFeePerGas}, prio=${feeData.maxPriorityFeePerGas})`)
    } else {
      // Chain doesn't support eth_feeHistory — fall back to legacy gasPrice with floor
      gasPrice = toHex(swapGasPriceWei(fromChain.id, await getEvmGasPrice(rpcUrl).catch(() => null)))
    }
  }

  if (!maxFeePerGas && !gasPrice) {
    // No RPC available — last-resort Pioneer + floor
    try {
      const pioneer = await getPioneer()
      const gp = await pioneer.GetGasPriceByNetwork({ networkId: fromChain.networkId })
      gasPrice = toHex(swapGasPriceWei(fromChain.id, pioneerGasQuoteWei(gp?.data)))
    } catch (e: any) {
      console.warn(`${TAG} Pioneer gas price failed for relay tx, using the ${fromChain.id} fallback: ${e.message}`)
      gasPrice = toHex(swapGasFallbackWei(fromChain.id))
    }
  }

  const relayValue = BigInt(relay.value)
  const relayGasLimit = BigInt(gasLimit)
  const relayFeePerGas = maxFeePerGas || gasPrice
  if (!relayFeePerGas) {
    throw new Error(`Unable to determine gas fee for Relay transaction on ${fromChain.id} — refusing to sign. Try refreshing the quote.`)
  }
  // EIP-1559 nodes require the sender to cover gasLimit * maxFeePerGas + value before
  // broadcasting. The balance check and the fee cap placed in the signed tx MUST agree,
  // otherwise a tight balance passes the check but the broadcast rejects.
  //
  // Strategy: take the relay's own quoted maxFeePerGas as the signed cap. The live bump
  // computed above is discarded — the relay quote already reflects current network conditions
  // at quote time, and on L2s (Base, Optimism) the 3× live-buffer produces wildly over-
  // estimated caps that block valid swaps on tight balances. If the relay's cap proves
  // insufficient for inclusion, the tx will be mined anyway at priority-fee level once
  // the base fee drops — or the user can refresh the quote to get a fresh cap.
  // No quoted fee → fall back to live (gasPrice path). No quoted tip → the tip
  // chosen above (chosenPrio, or the RPC's), capped at the signed maxFeePerGas.
  const { signedFeePerGas, signedPrioFeePerGas } = relaySignedFees({
    quotedMaxFeePerGas: eip1559Ok ? relay.maxFeePerGas : undefined,
    quotedPriorityFeePerGas: relay.maxPriorityFeePerGas,
    liveFeePerGas: BigInt(relayFeePerGas),
    chosenPriorityFeePerGas: maxPriorityFeePerGas ? BigInt(maxPriorityFeePerGas) : undefined,
  })
  const relayGasReserve = relayGasLimit * signedFeePerGas
  // ── ERC-20 allowance check & approve generation ────────────────────
  // Relay-aggregator txs (e.g. shapeshiftSwap calling THORChain Router) pull
  // ERC-20 tokens via transferFrom — the user MUST have approved relay.to as
  // the spender. Without this check the swap silently reverts on-chain.
  let pendingResetApproveTx: any | undefined
  let pendingApproveTx: any | undefined
  let allowanceInfo: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string } | undefined
  let balanceInfo: { current: string; required: string; sufficient: boolean; tokenContract?: string } | undefined

  if (isErc20Source) {
    const tokenContract = (extractContractFromCaip(params.fromCaip) || '').toLowerCase()
    // NEAR Intents ERC-20: relay.to IS the token contract (direct transfer to solver).
    // No approval needed, but balance must still be checked.
    const isDirectTransfer = relay.to.toLowerCase() === tokenContract
    // A spender route with no allowance read sends no approve and the swap
    // reverts on chain, burning gas: refuse instead (Audit v10 V10-12).
    if (!isDirectTransfer && !rpcUrl) throw allowanceUnreadable(relay.to, tokenContract, `no EVM service for ${fromChain.id}`)
    if (rpcUrl && tokenContract && tokenContract.startsWith('0x')) {
      try {
        const tokenDecimals = await getErc20Decimals(rpcUrl, tokenContract).catch((e) => {
          if (!isDirectTransfer) throw allowanceUnreadable(relay.to, tokenContract, `token decimals unreadable: ${e?.message ?? e}`)
          return undefined
        })
        if (tokenDecimals !== undefined) {
          const amountBaseUnits = parseUnits(params.amount, tokenDecimals)

          // Always check balance — direct transfers revert on-chain if insufficient.
          const currentBalance = await getErc20Balance(rpcUrl, tokenContract, fromAddress).catch(() => null)
          if (currentBalance !== null) {
            const balSufficient = currentBalance >= amountBaseUnits
            balanceInfo = {
              current: currentBalance.toString(),
              required: amountBaseUnits.toString(),
              sufficient: balSufficient,
              tokenContract,
            }
            swapLog(`${TAG} Relay tx balance check: current=${currentBalance}, required=${amountBaseUnits}, sufficient=${balSufficient}`)
            if (!balSufficient && !previewMode) {
              throw new Error(`Insufficient ${tokenContract} balance: have ${currentBalance.toString()} units, need ${amountBaseUnits.toString()} units. The swap would revert on-chain — refusing to sign.`)
            }
          }

          // Approval only needed when routing through a spender contract.
          if (!isDirectTransfer) {
            // An unread allowance refuses the swap (rethrown below): approving
            // against a guessed 0 reverts on USDT-style tokens (Audit v9 B8).
            const currentAllowance = await getErc20Allowance(rpcUrl, tokenContract, fromAddress, relay.to)
              .catch((e) => { throw allowanceUnreadable(relay.to, tokenContract, e) })
            const sufficient = currentAllowance >= amountBaseUnits
            allowanceInfo = {
              current: currentAllowance.toString(),
              required: amountBaseUnits.toString(),
              sufficient,
              spender: relay.to,
              tokenContract,
            }
            swapLog(`${TAG} Relay tx allowance check: current=${currentAllowance}, required=${amountBaseUnits}, sufficient=${sufficient}`)
            // A leftover allowance is reset to 0 first: approve(0) at nonce,
            // approve(amount) at nonce+1, the swap after them.
            const approveCalls = erc20ApproveCalls(relay.to, currentAllowance, amountBaseUnits)
            for (const [step, approveData] of approveCalls.entries()) {
              const approveGasLimit = 80000n
              const approveTx: any = {
                chainId,
                addressNList: evmSigningPath,
                nonce: toHex(BigInt(nonce)),
                gasLimit: toHex(approveGasLimit),
                to: tokenContract,
                value: '0x0',
                data: approveData,
              }
              if (maxFeePerGas) {
                approveTx.maxFeePerGas = toHex(signedFeePerGas)
                approveTx.maxPriorityFeePerGas = toHex(signedPrioFeePerGas)
              } else if (gasPrice) {
                approveTx.gasPrice = gasPrice
              }
              if (step === approveCalls.length - 1) pendingApproveTx = approveTx
              else pendingResetApproveTx = approveTx
              nonce += 1
            }
          }
        }
      } catch (e: any) {
        // Too little token balance means the swap reverts on chain: refuse.
        if (e instanceof Erc20AllowanceUnreadable || String(e?.message).startsWith('Insufficient ')) throw e
        console.warn(`${TAG} Relay ERC-20 check failed (non-fatal): ${e?.message}`)
      }
    }
  }

  // ERC-20 relay swaps run every approve tx before the swap: a leftover
  // allowance needs approve(0) and approve(amount). Reserve gas for each, like
  // the THORChain router path (Audit v10 V10-4).
  const approveCount = [pendingResetApproveTx, pendingApproveTx].filter(Boolean).length
  const approveGasReserve = isErc20Source && !signedDeposit ? 80000n * BigInt(Math.max(1, approveCount)) * signedFeePerGas : 0n
  console.log(`${TAG} relay fee: quoted=${relay.maxFeePerGas} liveBumped=${relayFeePerGas} signedCap=${signedFeePerGas}`)
  let nativeBalance: bigint | undefined
  if (rpcUrl) {
    try {
      nativeBalance = await getEvmBalance(rpcUrl, fromAddress)
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch native balance via EVM service for relay tx: ${e.message}`)
      if (isPioneerEvmSource(rpcUrl)) throw e
    }
  }
  if (nativeBalance === undefined) {
    try {
      const pioneer = await getPioneer()
      const bd = await pioneer.GetBalanceAddressByNetwork({ networkId: fromChain.networkId, address: fromAddress })
      nativeBalance = parseUnits(readPioneerBalance(bd, fromAddress), fromChain.decimals)
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch native balance via Pioneer for relay tx: ${e.message}`)
    }
  }
  if (nativeBalance === undefined) {
    throw new Error(`Unable to verify ${fromChain.symbol} balance for Relay transaction — refusing to sign. Try refreshing the quote.`)
  }
  // sendMax trim for deposit-channel swaps (Chainflip). NEAR Intents refunds a short deposit, so it is never trimmed:
  // For these the deposited value is fully under our control. Trim to fit when:
  //   (a) isMax=true — frontend sent full balance, no gas reserve subtracted yet
  //   (b) isMax=false + wouldExceed — balance changed since the quote was fetched
  // Calldata relay txs (standard Relay routes) are NOT trimmed here — the relay.data
  // encodes the route and the value must match what was quoted. A large mismatch means
  // the quote was fetched from a different address; fail loudly so the user re-quotes.
  let effectiveRelayValue = relayValue
  if (!signedDeposit && !isNearIntentsRoute(params) && relay.isDepositChannel && !isErc20Source && nativeBalance > relayGasReserve) {
    const wouldExceed = relayValue + relayGasReserve > nativeBalance
    if (params.isMax || wouldExceed) {
      effectiveRelayValue = nativeBalance - relayGasReserve
      console.log(`${TAG} deposit channel value trim (isMax=${params.isMax}, stale=${wouldExceed && !params.isMax}): ${formatWei(relayValue, fromChain.decimals)} → ${formatWei(effectiveRelayValue, fromChain.decimals)} ${fromChain.symbol} (live bal: ${formatWei(nativeBalance, fromChain.decimals)}, gas: ${formatWei(relayGasReserve, fromChain.decimals)})`)
    }
  }
  const effectiveRelayRequired = effectiveRelayValue + relayGasReserve + approveGasReserve
  console.log(`${TAG} relay gas check: value=${formatWei(effectiveRelayValue, fromChain.decimals)} gasReserve=${formatWei(relayGasReserve, fromChain.decimals)} required=${formatWei(effectiveRelayRequired, fromChain.decimals)} balance=${formatWei(nativeBalance, fromChain.decimals)} ${fromChain.symbol}`)
  if (nativeBalance < effectiveRelayRequired) {
    const haveStr = formatWei(nativeBalance, fromChain.decimals)
    const needStr = formatWei(effectiveRelayRequired, fromChain.decimals)
    const valStr = formatWei(effectiveRelayValue, fromChain.decimals)
    const gasStr = formatWei(relayGasReserve, fromChain.decimals)
    // Large mismatch (value > 2× balance) almost always means a stale quote from
    // a different address — tell the user explicitly rather than suggesting MAX.
    if (!relay.isDepositChannel && relayValue > nativeBalance * 2n) {
      throw new Error(
        `Quote was built for a different address (quoted ${formatWei(relayValue, fromChain.decimals)} ${fromChain.symbol} but signing address only has ${haveStr}). ` +
        `Select the correct address in the "From address" selector and re-quote.`
      )
    }
    if (params.isMax && !isErc20Source) {
      throw new Error(
        `Relay quote is stale: updated gas fees require ${needStr} ${fromChain.symbol} ` +
        `but the wallet has ${haveStr}. Refresh the quote so the max send amount can reserve gas before signing.`
      )
    }
    throw new Error(
      `Insufficient ${fromChain.symbol} for Relay transaction: need ${needStr} ` +
      `(${valStr} value + ${gasStr} gas), have ${haveStr}. ` +
      `If you used MAX, your balance may have changed — go back and re-enter MAX with your current balance.`
    )
  }

  // Build ethSignTx params for hdwallet
  const unsignedTx: any = {
    addressNList: evmSigningPath,
    chainId,
    nonce: toHex(BigInt(nonce)),
    gasLimit: toHex(BigInt(gasLimit)),
    to: relay.to,
    value: toHex(effectiveRelayValue),
    data: relay.data,
  }

  // A quote's ERC-7730 catalog is never sent: Desktop sends only the
  // ClearSign service definition it fetches and checks itself.
  if (relay.erc7730) console.warn(`${TAG} quote ERC-7730 catalog ignored; only ClearSign service definitions are sent`)

  // Older firmware uses the ordinary signing/Advanced Mode path, without a
  // metadata preflight that its firmware may not implement.
  // Certified envelopes require supported firmware; a device rejection on
  // that path still fails closed and never silently drops the certificate.
  // Quote preview must resolve the same certified schema as execution. The
  // approval UI is built from this preview; attaching only during execution
  // makes a verified call look blind and asks the user for Advanced Mode
  // before the live signer ever runs. resolveEvmSchema sends only the reviewed
  // shape (chain, contract, selector, byte length), never calldata arguments.
  const selector = String(relay.data || '').slice(0, 10).toLowerCase()
  const calldataLength = String(relay.data || '').replace(/^0x/i, '').length / 2
  console.info(`${TAG} ClearSign lookup (${previewMode ? 'preview' : 'execute'}): chain=${chainId} selector=${selector} bytes=${calldataLength} certifiedSupported=${certifiedMetadataSupported}`)
  const evmSchema = signedDeposit ? undefined : await resolveSwapEvmSchema(chainId, relay.to, relay.data, certifiedMetadataSupported, runtimeGate.firmwareVersion, unsignedTx.value)
  if (evmSchema) {
    unsignedTx.txMetadata = { signedPayload: evmSchema.signedPayload, keyId: evmSchema.keyId }
    console.info(`${TAG} clear-sign schema attached: ${evmSchema.method} (keyId=${evmSchema.keyId}, source=${evmSchema.source || 'local-test'})`)
  } else {
    console.info(`${TAG} ClearSign lookup complete: no metadata; device policy still applies`)
  }
  // No kind-1 description: a ClearSign service ERC-7730 definition, resolved
  // the same way for the preview card and the signature. Never on the approve
  // below (7.16 refuses approvals with a definition).
  if (!signedDeposit && !unsignedTx.txMetadata) {
    const erc7730 = await resolveErc7730ForCall({
      chainId, to: relay.to, data: relay.data, value: unsignedTx.value,
      firmwareVersion: runtimeGate.firmwareVersion, capabilities: runtimeGate.capabilities,
    })
    if (erc7730) {
      unsignedTx.erc7730 = erc7730
      console.info(`${TAG} ERC-7730 definition attached: ${erc7730.primaryDefinitionId.slice(0, 18)}…`)
    }
  }
  // The approve that precedes an ERC-20 deposit is signed with ethSignTx too:
  // give it the same certified lookup (a reviewed token's approve entry), or
  // the device treats it as an unknown token's approve and gates it on
  // AdvancedMode. A failed lookup leaves the device's ordinary policy.
  for (const approveTx of [pendingResetApproveTx, pendingApproveTx]) {
    if (!approveTx) continue
    try {
      const approveSchema = await resolveEvmSchema(chainId, approveTx.to, approveTx.data, certifiedMetadataSupported, runtimeGate.firmwareVersion, approveTx.value)
      if (approveSchema) {
        approveTx.txMetadata = { signedPayload: approveSchema.signedPayload, keyId: approveSchema.keyId }
        console.info(`${TAG} clear-sign schema attached to approve: ${approveSchema.method} (keyId=${approveSchema.keyId}, source=${approveSchema.source || 'local-test'})`)
      }
    } catch (e: any) {
      console.warn(`${TAG} approve ClearSign lookup failed (${e?.message || e}); device policy still applies`)
    }
  }

  // EIP-1559 fields — use signedFeePerGas (relay's quoted cap) so the signed tx
  // matches the balance check above. Using the live-bumped cap here while checking
  // against the quoted cap would allow a tx that the account cannot cover.
  // Skip EIP-1559 for chainId >= 256 (firmware signing bug, see eip1559Ok above).
  if (relay.maxFeePerGas && eip1559Ok) {
    unsignedTx.maxFeePerGas = toHex(signedFeePerGas)
    unsignedTx.maxPriorityFeePerGas = toHex(signedPrioFeePerGas)
  } else if (gasPrice) {
    unsignedTx.gasPrice = gasPrice
  } else if (maxFeePerGas) {
    // No relay-quoted fee — fall back to live-bumped (consistent with signedFeePerGas fallback above)
    unsignedTx.maxFeePerGas = maxFeePerGas
    unsignedTx.maxPriorityFeePerGas = maxPriorityFeePerGas || toHex(1_000_000n)
  }

  // Runtime metadata is transaction-bound, so resolve it only after every
  // signed field (including the final fee model and any adjusted nonce/value)
  // has been placed on the transaction. The preview only names the provider
  // (its /signer); the transaction is sent to it after the user confirms.
  let runtimeSigner: RuntimeEvmSigner | undefined
  const runtimeProvider = previewMode && !signedDeposit ? await nameRuntimeProvider(unsignedTx, runtimeGate) : undefined
  const runtime = previewMode || signedDeposit ? undefined : await resolveProviderTxMetadata(unsignedTx, runtimeGate, undefined, { named: runtimeGate.named })
  if (runtime) {
    unsignedTx.txMetadata = runtime.txMetadata
    runtimeSigner = runtime.signer
    console.info(`${TAG} ClearSign provider ${runtime.provider.name} described the swap (slot=${runtime.txMetadata.keyId}, ${runtime.signer.deviceFingerprint})`)
  }

  // Sanity guard — ERC-20 sources ALWAYS need calldata (transferFrom or
  // approveAndDeposit). An empty data field on an ERC-20 relay tx means we'd
  // broadcast a plain 0-value transfer with no swap instruction.
  //
  // Historical incidents:
  //   - USDT→BTC (Maya, txid 0x8426ca…) — ERC-20 source, dust transfer to non-vault EOA
  //
  // Cross-chain native-asset swaps via deposit-channel protocols
  // (Chainflip) legitimately use `data = '0x'` — the swap
  // destination was registered off-chain when the quote/channel was created.
  // These are flagged `relay.isDepositChannel = true` by parseQuoteResponse
  // so we can distinguish them from truly malformed quotes.
  const dataIsEmpty = !relay.data || relay.data === '0x' || relay.data === '0x0' || relay.data.length < 10
  if (dataIsEmpty && isErc20Source) {
    throw new Error(
      `Refusing to sign: source is ERC-20 but relayTx has empty calldata. ` +
      `Broadcasting would send a plain transfer to ${relay.to} — no token transfer encoded. ` +
      `Pioneer returned a malformed quote — try a different route or pair.`
    )
  }
  if (dataIsEmpty && !relay.isDepositChannel) {
    const isCrossChain = params.fromChainId !== params.toChainId
    if (isCrossChain) {
      throw new Error(
        `Refusing to sign: cross-chain swap (${params.fromChainId} → ${params.toChainId}) ` +
        `but relayTx has empty calldata and is not a recognized deposit-channel protocol. ` +
        `Broadcasting would send a plain transfer to ${relay.to} with value=${relay.value} ` +
        `instead of executing the swap. Pioneer returned a malformed quote — try a different route or pair.`
      )
    }
  }

  swapLog(`${TAG} Relay tx built: nonce=${nonce}, gasLimit=${gasLimit}, chainId=${chainId}, to=${relay.to}, value=${relay.value}`)

  // Compute base units for the sell amount — needed by the swap tracker so
  // registerWithPioneer can send an integer amountBaseUnits to Pioneer's API.
  // Non-direct path: balanceInfo.required already has it (set above).
  // Direct transfer (NEAR Intents ERC-20): decode transfer(address,uint256) calldata.
  let fromAmountBaseUnits: string | undefined = balanceInfo?.required
  if (!fromAmountBaseUnits && isErc20Source) {
    const data = relay.data || ''
    // transfer(address,uint256): 0xa9059cbb + 32-byte addr + 32-byte amount = 138 hex chars
    if (data.length === 138 && data.toLowerCase().startsWith('0xa9059cbb')) {
      try { fromAmountBaseUnits = BigInt('0x' + data.slice(74)).toString() } catch {}
    }
  }

  return { unsignedTx, runtimeSigner, runtimeProvider, resetApproveTx: pendingResetApproveTx, approveTx: pendingApproveTx, allowance: allowanceInfo, balance: balanceInfo, fromAmountBaseUnits }
}

// ── EVM swap tx building (extracted for readability) ────────────────

async function buildEvmSwapTx(
  params: ExecuteSwapParams,
  fromChain: ChainDef,
  fromAddress: string,
  pioneer: any,
  getEvmRpcSource: (chain: ChainDef) => string | undefined,
  isErc20Source: boolean,
  wallet: any,
  previewMode = false,
  stage: (s: SwapSubStage, tx?: SwapSigningTx) => void = () => {},
  wrapSign: SwapContext['wrapSign'] = (fn) => fn(),
  protect?: SwapContext['protectSign'],
  certifiedMetadataSupported = false,
  assertSignable: (tx: any) => void = () => {},
  firmwareVersion?: string,
  capabilities?: readonly number[],
): Promise<{ unsignedTx: any; approvalTxid?: string; resetApproveTx?: any; approveTx?: any; allowance?: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string }; balance?: { current: string; required: string; sufficient: boolean; tokenContract?: string } }> {
  // Some protocols (e.g. Mayachain) only return `inboundAddress` and use it as the
  // router for EVM deposits. Accept either; throw only if both are missing.
  const routerAddress = params.router || params.inboundAddress
  if (!routerAddress) throw new Error('EVM swaps require a router/inboundAddress from the quote')

  const evmSigningPath = params.fromEvmAddressIndex != null
    ? evmAddressPath(params.fromEvmAddressIndex)
    : fromChain.defaultPath

  // Use expiry from quote if available, otherwise 1 hour from now
  if (params.expiry != null && (!Number.isSafeInteger(params.expiry) || params.expiry <= Math.floor(Date.now() / 1000))) {
    throw new Error('Swap quote has expired or has an invalid deadline. Get a new quote.')
  }
  const expiry = params.expiry ?? Math.floor(Date.now() / 1000) + 3600
  const chainId = parseInt(fromChain.chainId || '1', 10)
  const rpcUrl = getEvmRpcSource(fromChain)

  // Fetch gas price (preferring EIP-1559), nonce, native balance.
  // EIP-1559 path: maxFeePerGas + maxPriorityFeePerGas, used on chains that support eth_feeHistory.
  // Legacy path: gasPrice, used as fallback. Both paths enforce a chain-specific floor.
  //
  // Firmware EIP-1559 signing bug: chainId >= 256 hashes only the LSB of chainId.
  // Force legacy gasPrice for Base (8453), Arbitrum (42161), Avalanche (43114), etc.
  // See buildRelaySwapTx comment and ethereum.c for details.
  const eip1559Ok = chainId < 256

  // Floor over a live quote, conservative fallback without one (swap-gas-floor.ts).
  let quoteWei: bigint | null = null
  let maxFeePerGas: bigint | undefined
  let maxPriorityFeePerGas: bigint | undefined

  if (rpcUrl) {
    const feeData = eip1559Ok ? await getEvmFeeData(rpcUrl) : null
    if (feeData) {
      const floor1559 = swapGasFloorWei(fromChain.id) * 2n
      maxFeePerGas = feeData.maxFeePerGas > floor1559 ? feeData.maxFeePerGas : floor1559
      maxPriorityFeePerGas = feeData.maxPriorityFeePerGas
      swapLog(`${TAG} Using EIP-1559 (maxFee=${maxFeePerGas}, prio=${maxPriorityFeePerGas}) for ${fromChain.id}`)
    } else {
      try { quoteWei = await getEvmGasPrice(rpcUrl) } catch (e: any) {
        console.warn(`${TAG} Failed to fetch gas price via RPC, using the ${fromChain.id} fallback: ${e.message}`)
      }
    }
  } else {
    try {
      const gp = await pioneer.GetGasPriceByNetwork({ networkId: fromChain.networkId })
      quoteWei = pioneerGasQuoteWei(gp?.data)
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch gas price via Pioneer, using the ${fromChain.id} fallback: ${e.message}`)
    }
  }

  // Legacy path: the quote raised to the chain floor, or the fallback without a quote.
  let gasPrice: bigint = swapGasPriceWei(fromChain.id, quoteWei)
  if (!maxFeePerGas && quoteWei != null && gasPrice !== quoteWei) {
    swapLog(`${TAG} Gas price ${quoteWei} below floor — using ${gasPrice}`)
  }

  // Apply user fee level (1-9: 1-2 = slow, 8-9 = fast). Scales whichever fee field is in use.
  const feeLevelMul = (n: bigint): bigint => {
    if (params.feeLevel != null && params.feeLevel <= 2) return n * 80n / 100n
    if (params.feeLevel != null && params.feeLevel >= 8) return n * 150n / 100n
    return n
  }
  if (maxFeePerGas) {
    maxFeePerGas = feeLevelMul(maxFeePerGas)
    maxPriorityFeePerGas = feeLevelMul(maxPriorityFeePerGas!)
  } else {
    gasPrice = feeLevelMul(gasPrice)
    // The slow level must not sign under what the network accepts.
    const minimum = swapGasMinimumWei(fromChain.id, quoteWei)
    if (gasPrice < minimum) gasPrice = minimum
  }

  let nonce: number | undefined
  if (rpcUrl) {
    try { nonce = await getEvmNonce(rpcUrl, fromAddress) } catch (e: any) {
      console.warn(`${TAG} Failed to fetch nonce via RPC: ${e.message}`)
      if (isPioneerEvmSource(rpcUrl)) throw e
    }
  }
  if (nonce === undefined) {
    try {
      const nd = await pioneer.GetNonceByNetwork({ networkId: fromChain.networkId, address: fromAddress })
      nonce = nd?.data?.nonce
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch nonce via Pioneer: ${e.message}`)
    }
  }
  if (nonce === undefined || nonce === null) {
    throw new Error(`Failed to fetch nonce for ${fromAddress} on ${fromChain.id} — cannot safely build swap transaction`)
  }

  // A failed balance fetch is NOT a zero balance. Try RPC, then Pioneer, then
  // give up loudly — defaulting to 0n produced "Insufficient ETH: need 1.65,
  // have 0" on funded accounts whenever the public RPC hiccuped. Same posture
  // as buildRelaySwapTx.
  let nativeBalance: bigint | undefined
  if (rpcUrl) {
    try { nativeBalance = await getEvmBalance(rpcUrl, fromAddress) } catch (e: any) {
      console.warn(`${TAG} Failed to fetch native balance via RPC: ${e.message}`)
      if (isPioneerEvmSource(rpcUrl)) throw e
    }
  }
  if (nativeBalance === undefined) {
    try {
      const bd = await pioneer.GetBalanceAddressByNetwork({ networkId: fromChain.networkId, address: fromAddress })
      nativeBalance = parseUnits(readPioneerBalance(bd, fromAddress), fromChain.decimals)
    } catch (e: any) {
      console.warn(`${TAG} Failed to fetch balance via Pioneer: ${e.message}`)
    }
  }
  if (nativeBalance === undefined) {
    throw new Error(`Unable to verify ${fromChain.symbol} balance for ${fromAddress} — refusing to build the swap. Check your connection and try again.`)
  }

  let approvalTxid: string | undefined

  if (isErc20Source) {
    // ── ERC-20 source swap: approve + depositWithExpiry ──

    // a) Token contract comes from the CAIP-19. CAIP is canonical — no
    //    separate contract param. Lowercased for internal Map keys (eth_call
    //    accepts either case).
    const tokenContract = (extractContractFromCaip(params.fromCaip) || '').toLowerCase()
    if (!tokenContract || !tokenContract.startsWith('0x')) {
      throw new Error(`Cannot extract token contract from CAIP: ${params.fromCaip}`)
    }

    // b) Get token decimals (direct RPC first, then Pioneer fallback)
    //    CRITICAL: Never silently default to 18 — wrong decimals cause catastrophic fund loss
    //    (e.g. USDC has 6 decimals; using 18 would send 10^12x the intended amount)
    let tokenDecimals: number | undefined
    if (rpcUrl) {
      try {
        tokenDecimals = await getErc20Decimals(rpcUrl, tokenContract)
        swapLog(`${TAG} Token decimals (EVM service): ${tokenDecimals}`)
      } catch (e: any) {
        console.warn(`${TAG} Direct RPC decimals failed: ${e.message}, trying Pioneer...`)
        try {
          const decimalsResp = await pioneer.GetTokenDecimals({ networkId: fromChain.networkId, contractAddress: tokenContract })
          const d = Number(decimalsResp?.data?.decimals)
          if (!isNaN(d) && d >= 0 && d <= 36) tokenDecimals = d
        } catch { console.warn(`${TAG} Pioneer decimals also failed`) }
      }
    } else {
      try {
        const decimalsResp = await pioneer.GetTokenDecimals({ networkId: fromChain.networkId, contractAddress: tokenContract })
        const d = Number(decimalsResp?.data?.decimals)
        if (!isNaN(d) && d >= 0 && d <= 36) tokenDecimals = d
      } catch { console.warn(`${TAG} Pioneer decimals failed`) }
    }
    if (tokenDecimals === undefined) {
      throw new Error(
        `Cannot determine token decimals for ${tokenContract} on ${fromChain.id}. ` +
        `Refusing to proceed — wrong decimals cause catastrophic fund loss.`
      )
    }

    // c) Parse amount using TOKEN decimals (not chain's native 18)
    const amountBaseUnits = parseUnits(params.amount, tokenDecimals)
    swapLog(`${TAG} ERC-20 amount: ${amountBaseUnits} base units (${tokenDecimals} decimals)`)

    const approveGasLimit = 80000n
    const depositGasLimit = 200000n

    // d) Check allowance + balance (parallel). An unread allowance refuses the
    //    swap: approving against a guessed 0 reverts on USDT-style tokens.
    if (!rpcUrl) throw allowanceUnreadable(routerAddress, tokenContract, `no EVM service for ${fromChain.id}`)
    let currentAllowanceWei: bigint
    let currentTokenBalance: bigint | null
    try {
      ;[currentAllowanceWei, currentTokenBalance] = await Promise.all([
        getErc20Allowance(rpcUrl, tokenContract, fromAddress, routerAddress),
        getErc20Balance(rpcUrl, tokenContract, fromAddress).catch(() => null),
      ])
    } catch (e) {
      throw allowanceUnreadable(routerAddress, tokenContract, e)
    }
    const approveCalls = erc20ApproveCalls(routerAddress, currentAllowanceWei, amountBaseUnits)
    const needsApproval = approveCalls.length > 0
    swapLog(`${TAG} Current allowance: ${currentAllowanceWei}, needed: ${amountBaseUnits}, approve txs: ${approveCalls.length}`)
    if (currentTokenBalance !== null) swapLog(`${TAG} Token balance: ${currentTokenBalance}, needed: ${amountBaseUnits}, sufficient: ${currentTokenBalance >= amountBaseUnits}`)

    // Native balance covers gas for every approve + the deposit.
    // For balance reservation: use the worst-case fee field (maxFeePerGas if EIP-1559)
    const effectiveFeePerGas = maxFeePerGas ?? gasPrice
    const totalGas = effectiveFeePerGas * (approveGasLimit * BigInt(Math.max(1, approveCalls.length)) + depositGasLimit)
    if (nativeBalance < totalGas) {
      throw new Error(
        `Insufficient ${fromChain.symbol} for gas: need ~${formatWei(totalGas)}, ` +
        `have ${formatWei(nativeBalance)}`
      )
    }
    const allowanceInfo = {
      current: currentAllowanceWei.toString(),
      required: amountBaseUnits.toString(),
      sufficient: !needsApproval,
      spender: routerAddress,
      tokenContract,
    }
    const balanceInfo = currentTokenBalance !== null ? {
      current: currentTokenBalance.toString(),
      required: amountBaseUnits.toString(),
      sufficient: currentTokenBalance >= amountBaseUnits,
      tokenContract,
    } : undefined
    if (balanceInfo && !balanceInfo.sufficient && !previewMode) {
      throw new Error(`Insufficient ${tokenContract} balance: have ${currentTokenBalance!.toString()} units, need ${amountBaseUnits.toString()} units. The swap would revert on-chain — refusing to sign.`)
    }

    // e) If allowance insufficient, sign + broadcast the approve tx(s): a reset
    //    to 0 first when a smaller allowance is left over (Audit v9 B8).
    //    H2 fix: approve exact amount (not MaxUint256) — safer for hardware wallet users
    let pendingResetApproveTx: any | undefined
    let pendingApproveTx: any | undefined
    for (const [step, approveData] of approveCalls.entries()) {
      const approveTx: any = {
        chainId,
        addressNList: evmSigningPath,
        nonce: toHex(nonce),
        gasLimit: toHex(approveGasLimit),
        to: tokenContract,  // approve is called on the token contract
        value: '0x0',       // no ETH value
        data: approveData,
      }
      if (maxFeePerGas) {
        approveTx.maxFeePerGas = toHex(maxFeePerGas)
        approveTx.maxPriorityFeePerGas = toHex(maxPriorityFeePerGas!)
      } else {
        approveTx.gasPrice = toHex(gasPrice)
      }
      // Same certified lookup as the Relay-path approve: a reviewed token's
      // approve has a certified entry for any spender (the generic "Token
      // approval" one, which shows the router address in full). An unreviewed
      // token has none and the device keeps its ordinary policy (blind review,
      // AdvancedMode), which the in-app card reports from the same verdict.
      try {
        const approveSchema = await resolveEvmSchema(chainId, approveTx.to, approveTx.data, certifiedMetadataSupported, firmwareVersion, approveTx.value)
        if (approveSchema) {
          approveTx.txMetadata = { signedPayload: approveSchema.signedPayload, keyId: approveSchema.keyId }
          swapLog(`${TAG} clear-sign schema attached to approve: ${approveSchema.method} (keyId=${approveSchema.keyId}, source=${approveSchema.source || 'local-test'})`)
        }
      } catch (e: any) {
        console.warn(`${TAG} approve ClearSign lookup failed (${e?.message || e}); device policy still applies`)
      }
      if (step === approveCalls.length - 1) pendingApproveTx = approveTx
      else pendingResetApproveTx = approveTx

      // Preview mode: caller wants the unsigned txs without signing — project
      // the deposit nonce as if approval succeeded and skip device sign/broadcast.
      if (previewMode) {
        nonce += 1
      } else {
      swapLog(`${TAG} Signing ERC-20 approve tx: token=${tokenContract}, spender=${routerAddress}, data=${approveData}`)
      assertSignable(approveTx)
      stage('approve-signing', swapSigningTx(approveTx))
      const signedApprove = await wrapSign(
        () => {
          // Each device attempt is judged by the tx it sends: a retry without a
          // refused description is never recorded as shown with it.
          const signApproval = (tx: any) => protect
            ? protect({ chainFamily: 'evm', chainId: fromChain.chainId, from: fromAddress, tx, kind: 'approval' }, () => wallet.ethSignTx(tx))
            : wallet.ethSignTx(tx)
          return signWithErc7730Fallback(approveTx, signApproval, undefined, TAG, undefined, capabilities)
        },
        { operation: 'erc20Approve', chain: fromChain.coin, to: tokenContract, value: approveTx === pendingApproveTx ? params.amount : '0' },
      )

      // Extract serialized tx
      let approveHex: string
      if (typeof signedApprove === 'string') {
        approveHex = signedApprove
      } else if (signedApprove?.serializedTx) {
        approveHex = signedApprove.serializedTx
      } else if (signedApprove?.serialized) {
        approveHex = signedApprove.serialized
      } else {
        throw new Error('Failed to extract serialized approve tx')
      }
      if (!approveHex.startsWith('0x')) approveHex = '0x' + approveHex

      // Broadcast approve tx (rpcUrl is required above to read the allowance)
      stage('approve-broadcasting')
      approvalTxid = await broadcastEvmTx(rpcUrl, approveHex, fromAddress)
      swapLog(`${TAG} Approve tx broadcast (EVM service): ${approvalTxid}`)

      // Wait for approval receipt before building deposit — prevents nonce gap if approval reverts.
      // 180s tolerates busy mainnet (some hours: pending pool 30-60s, then mining).
      swapLog(`${TAG} Waiting for approval receipt (up to 180s)...`)
      stage('approve-waiting-receipt')
      const receipt = await waitForApprovalReceipt(rpcUrl, approvalTxid, fromAddress)
      swapLog(`${TAG} Approval confirmed on-chain (gas used: ${receipt.gasUsed})`)

      nonce += 1
      } // end !previewMode
    }

    // f) Build depositWithExpiry with token contract as asset, value = 0x0
    const depositData = encodeDepositWithExpiry(
      params.inboundAddress, // vault address
      tokenContract,         // ERC-20 token contract (NOT zero address)
      amountBaseUnits,
      params.memo,
      expiry,
    )

    // Dynamic gas estimation with static fallback
    let erc20DepositGas = depositGasLimit
    if (rpcUrl) {
      erc20DepositGas = await estimateGas(rpcUrl, {
        to: routerAddress, from: fromAddress, data: depositData, value: '0x0',
      }, depositGasLimit)
      swapLog(`${TAG} Estimated deposit gas: ${erc20DepositGas} (fallback: ${depositGasLimit})`)
    }

    const unsignedTx: any = {
      chainId,
      addressNList: evmSigningPath,
      nonce: toHex(nonce),
      gasLimit: toHex(erc20DepositGas),
      to: routerAddress,     // ROUTER contract, NOT vault
      value: '0x0',          // no ETH value for ERC-20 swaps
      data: depositData,
    }
    if (maxFeePerGas) {
      unsignedTx.maxFeePerGas = toHex(maxFeePerGas)
      unsignedTx.maxPriorityFeePerGas = toHex(maxPriorityFeePerGas!)
    } else {
      unsignedTx.gasPrice = toHex(gasPrice)
    }

    swapLog(`${TAG} ERC-20 router call: to=${routerAddress}, vault=${params.inboundAddress}, token=${tokenContract}, amount=${amountBaseUnits}`)
    return { unsignedTx, approvalTxid, resetApproveTx: pendingResetApproveTx, approveTx: pendingApproveTx, allowance: allowanceInfo, balance: balanceInfo }

  } else {
    // ── Native asset swap: asset = 0x0, value = amountWei ──
    let amountWei = parseUnits(params.amount, fromChain.decimals)
    const staticGasLimit = DEPOSIT_GAS_LIMITS[fromChain.id] || 120000n

    // Dynamic gas estimation with static fallback (use static for initial estimate)
    let gasLimit = staticGasLimit

    // Reservation uses worst-case fee per gas (maxFeePerGas if EIP-1559, else gasPrice)
    const reservedGasPrice = maxFeePerGas ?? gasPrice
    const gasFee = reservedGasPrice * gasLimit

    // sendMax: deduct gas from send amount so the entire balance is used
    if (params.isMax && nativeBalance > gasFee) {
      amountWei = nativeBalance - gasFee
      swapLog(`${TAG} sendMax: adjusted amount to ${formatWei(amountWei)} ${fromChain.symbol} (balance ${formatWei(nativeBalance)} - gas ${formatWei(gasFee)})`)
    }

    const data = encodeDepositWithExpiry(
      params.inboundAddress, // vault address
      ZERO_ADDRESS,          // native asset (not ERC-20)
      amountWei,
      params.memo,
      expiry,
    )

    // Refine gas estimate now that we have the calldata
    if (rpcUrl) {
      try {
        gasLimit = await estimateGas(rpcUrl, {
          to: routerAddress, from: fromAddress, data, value: toHex(amountWei),
        }, staticGasLimit)
        swapLog(`${TAG} Estimated native deposit gas: ${gasLimit} (fallback: ${staticGasLimit})`)
      } catch (e: any) {
        console.warn(`${TAG} Gas estimation failed, using static fallback ${staticGasLimit}: ${e.message}`)
        gasLimit = staticGasLimit
      }
    }

    const finalGasFee = reservedGasPrice * gasLimit

    // L2 chains (OP Stack): reserve extra for L1 data posting fee, which is separate from
    // gasPrice * gasLimit. Without this, sendMax overspends by the L1 fee and gets rejected.
    const L2_DATA_FEE_CHAINS = ['base', 'optimism', 'arbitrum']
    const l1DataFeeBuffer = L2_DATA_FEE_CHAINS.includes(fromChain.id) ? BigInt(5e13) : 0n // 0.00005 ETH
    const totalGasReserve = finalGasFee + l1DataFeeBuffer

    // Re-adjust for sendMax with refined gas estimate + L1 data fee buffer
    if (params.isMax && nativeBalance > totalGasReserve) {
      amountWei = nativeBalance - totalGasReserve
      if (l1DataFeeBuffer > 0n) swapLog(`${TAG} sendMax includes L1 data fee buffer: ${formatWei(l1DataFeeBuffer)}`)
    }

    if (nativeBalance < amountWei + totalGasReserve) {
      throw new Error(
        `Insufficient ${fromChain.symbol}: need ${formatWei(amountWei + totalGasReserve)}, ` +
        `have ${formatWei(nativeBalance)}`
      )
    }

    // Rebuild calldata with final amount
    const finalData = encodeDepositWithExpiry(
      params.inboundAddress,
      ZERO_ADDRESS,
      amountWei,
      params.memo,
      expiry,
    )

    const unsignedTx: any = {
      chainId,
      addressNList: evmSigningPath,
      nonce: toHex(nonce),
      gasLimit: toHex(gasLimit),
      to: routerAddress,         // ROUTER contract, NOT vault
      value: toHex(amountWei),   // ETH value sent with the call
      data: finalData,           // depositWithExpiry encoded call
    }
    if (maxFeePerGas) {
      unsignedTx.maxFeePerGas = toHex(maxFeePerGas)
      unsignedTx.maxPriorityFeePerGas = toHex(maxPriorityFeePerGas!)
    } else {
      unsignedTx.gasPrice = toHex(gasPrice)
    }

    swapLog(`${TAG} EVM native router call: to=${routerAddress}, vault=${params.inboundAddress}, value=${formatWei(amountWei)} ${fromChain.symbol}${params.isMax ? ' (sendMax)' : ''}`)
    return { unsignedTx }
  }
}
