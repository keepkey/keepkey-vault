import { CHAINS, type ChainDef } from './chains'
import { ONE_CLICK_USDT } from './near-oneclick'

/** Wire 1714. This only describes the reviewed order. The manager proof stays in Bun. */
export const NEAR_SWAP_ORDER_CAPABILITY = 38
/** The payment signer checks the signed amount and replaces its ordinary output page. */
export const NEAR_SWAP_MATCHED_CAPABILITY = 39
/** A verified Zcash order expired during device review, before broadcast. */
export const NEAR_ZCASH_REVIEW_EXPIRED = 'NEAR_ZCASH_REVIEW_EXPIRED'
export interface NearSwapOrderReview {
  proofHash: string
  expiresAt: number
  minimum: string
  amountOut: string
  slippageBps: number
}

export interface NearSwapAsset {
  chain: ChainDef
  decimals: number
  ids: readonly string[]
  contract?: string
}

// Match exact mainnet CAIP-19 assets to the signed 1Click identifiers. An
// address or a symbol (notably ETH on multiple networks) cannot select a route.
const assets = new Map<string, NearSwapAsset>()
function native(id: string, ...ids: string[]) {
  const chain = CHAINS.find(c => c.id === id)
  if (chain) assets.set(chain.caip, { chain, decimals: chain.decimals, ids })
}
const omni = (network: number) => 'nep245:v2_1.omni.hot.tg:' + network + '_11111111111111111111'
native('zcash', 'nep141:zec.omft.near')
native('ethereum', 'nep141:eth.omft.near')
native('base', 'nep141:base.omft.near')
native('arbitrum', 'nep141:arb.omft.near')
native('optimism', omni(10))
native('avalanche', 'nep141:avax.omdep.near', omni(43114))
native('bsc', 'nep141:bnb.omdep.near', omni(56))
native('polygon', 'nep141:pol.omdep.near', omni(137))
native('gnosis', 'nep141:gnosis.omft.near')
native('monad', omni(143))
native('bitcoin', '1cs_v1:btc:native:coin', 'nep141:btc.omft.near')
native('bitcoincash', 'nep141:bch.omft.near')
native('litecoin', 'nep141:ltc.omft.near')
native('dash', 'nep141:dash.omft.near')
native('dogecoin', 'nep141:doge.omft.near')
native('solana', 'nep141:sol.omft.near')
native('tron', 'nep141:tron.omft.near')
native('ripple', 'nep141:xrp.omft.near')
native('ton', 'nep245:v2_1.omni.hot.tg:1117_')

function stablecoin(id: string, contract: string, ...ids: string[]) {
  const chain = CHAINS.find(c => c.id === id)
  if (!chain) return
  const caip = chain.networkId + (chain.chainFamily === 'evm' ? '/erc20:' : '/token:') + contract
  assets.set(caip, { chain, decimals: 6, ids, contract })
}
stablecoin('ethereum', ONE_CLICK_USDT, 'nep141:eth-' + ONE_CLICK_USDT + '.omft.near')
stablecoin('ethereum', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near')
stablecoin('base', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
  '1cs_v1:base:erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')
stablecoin('optimism', '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
  'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ')
stablecoin('solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near')
stablecoin('solana', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near')
stablecoin('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near')

export function nearSwapAsset(caip: string): NearSwapAsset | undefined {
  if (typeof caip !== 'string') return
  return assets.get(caip.startsWith('eip155:') ? caip.toLowerCase() : caip)
}

/** Callers must also require capability 38 and a direct, memo-free NEAR route. */
export function supportsNearSwapOrder(fromCaip: string, toCaip: string): boolean {
  const source = nearSwapAsset(fromCaip), destination = nearSwapAsset(toCaip)
  return !!source && !!destination && source !== destination &&
    (source.chain.id === 'zcash' || source.chain.id === 'ethereum')
}

/** Only direct native Ethereum mainnet deposits with tested matched payouts. */
export function nearEthOrderDestination(fromCaip: string, toCaip: string) {
  const source = nearSwapAsset(fromCaip)
  const target = nearSwapAsset(toCaip)
  if (source?.chain.id !== 'ethereum' || source.contract || target?.contract) return
  const id = target?.chain.id
  if (id === 'zcash' || id === 'litecoin') return id
}

/** Capability 38 alone still has the older output review. */
export function supportsNearEthOrder(fromCaip: string, toCaip: string, capabilities?: readonly number[]): boolean {
  return !!nearEthOrderDestination(fromCaip, toCaip) &&
    !!capabilities?.includes(NEAR_SWAP_ORDER_CAPABILITY) && capabilities.includes(NEAR_SWAP_MATCHED_CAPABILITY)
}
