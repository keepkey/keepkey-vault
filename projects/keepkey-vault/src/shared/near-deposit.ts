import { base58, hex } from '@scure/base'
import { normalizeChainCaip2 } from './swap-support-matrix'

/** Only address provenance. Never use this result as permission to sign. */
export type NearDepositIdentity = {
  address: string
  network: string
  verdict: 'verified' | 'not-found' | 'mismatch' | 'unverified'
}

// 1Click source networks supported by Vault's NEAR Intents integration.
// A single 0x address may occur on more than one network.
const networks = new Map([
  ['eip155:1', 'eth'], ['eip155:42161', 'arb'], ['eip155:8453', 'base'],
  ['eip155:10', 'op'], ['eip155:43114', 'avax'], ['eip155:56', 'bsc'],
  ['eip155:137', 'pol'], ['eip155:100', 'gnosis'],
  ['bip122:000000000019d6689c085ae165831e93', 'btc'],
  ['bip122:000000000000000000651ef99cb9fcbe', 'bch'],
  ['bip122:00040fe8ec8471911baa1db1266ea15d', 'zec'],
  ['bip122:12a765e31ffd4059bada1e25190f6e98', 'ltc'],
  ['bip122:00000000001a91e3dace36e2be3bf030', 'doge'],
  ['bip122:000007d91d1254d60e2dd1ae58038307', 'dash'],
  ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'sol'],
  ['ripple:4109c6f2045fc7eff4cde8f9905d19c2', 'xrp'],
  ['tron:0x2b6653dc', 'tron'],
])

/** 1Click renamed native Bitcoin and everything on BNB Chain, Polygon and
 * Avalanche. It signs the new ID but still accepts and echoes the old one
 * (github.com/defuse-protocol/one-click-sdk-typescript/issues/25). */
export function oneClickAssetId(id: unknown): unknown {
  if (id === 'nep141:btc.omft.near') return '1cs_v1:btc:native:coin'
  const old = /^nep245:v2_1\.omni\.hot\.tg:(56|137|43114)_([1-9A-HJ-NP-Za-km-z]{20,28})$/.exec(String(id))
  if (!old) return id
  // The old ID holds the contract in base58; twenty zero bytes are the coin itself.
  const contract = hex.encode(base58.decode(old[2]))
  return `nep141:${old[1] === '56' ? 'bnb' : old[1] === '137' ? 'pol' : 'avax'}${/^0+$/.test(contract) ? '' : '-0x' + contract}.omdep.near`
}

export function nearNetwork(caip: string): string | undefined {
  return networks.get(normalizeChainCaip2(caip.split('/')[0]))
}

export function sameNearDeposit(network: string, a: string, b: string): boolean {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false
  if (network.startsWith('eip155:')) {
    return /^0x[0-9a-fA-F]{40}$/.test(a) && /^0x[0-9a-fA-F]{40}$/.test(b) && a.toLowerCase() === b.toLowerCase()
  }
  if (nearNetwork(network) === 'bch') return a.replace(/^bitcoincash:/, '') === b.replace(/^bitcoincash:/, '')
  return a === b
}
