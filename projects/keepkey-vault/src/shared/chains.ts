import { Chain, ChainToNetworkId, ChainToCaip, BaseDecimal } from '@pioneer-platform/pioneer-caip'
import type { BtcScriptType, CustomChain } from './types'
import { versionCompare } from './firmware-versions'
import { MONERO_FEATURE } from './flags'
import { hardenedAccount } from './bip32-account'

export interface ChainDef {
  id: string
  chain: string           // Chain enum value: 'BTC', 'ETH', 'GAIA', etc.
  coin: string            // KeepKey hdwallet coin name
  symbol: string          // Display symbol: 'BTC', 'ATOM', 'RUNE'
  networkId: string       // CAIP-2 (derived from pioneer-caip)
  caip: string            // CAIP-19 (derived from pioneer-caip)
  decimals: number        // Base decimals (derived from pioneer-caip)
  chainFamily: 'utxo' | 'evm' | 'cosmos' | 'xrp' | 'solana' | 'zcash-shielded' | 'tron' | 'ton' | 'hive' | 'monero'
  color: string
  rpcMethod: string
  signMethod: string
  defaultPath: number[]
  scriptType?: string
  denom?: string
  chainId?: string
  explorerAddressUrl?: string  // e.g. "https://etherscan.io/address/{{address}}"
  explorerTxUrl?: string       // e.g. "https://etherscan.io/tx/{{txid}}"
  hidden?: boolean             // If true, hide from Dashboard grid (used for internal-only chains)
  minFirmware?: string         // Minimum firmware version required (e.g. '7.11.0')
}

// ── Bitcoin multi-account constants ─────────────────────────────────────
export const BTC_SCRIPT_TYPES: Array<{
  scriptType: BtcScriptType
  purpose: number
  xpubPrefix: 'xpub' | 'ypub' | 'zpub'
  label: string
  addressPrefix: string
}> = [
  { scriptType: 'p2pkh',       purpose: 44, xpubPrefix: 'xpub', label: 'Legacy',         addressPrefix: '1' },
  { scriptType: 'p2sh-p2wpkh', purpose: 49, xpubPrefix: 'ypub', label: 'SegWit',         addressPrefix: '3' },
  { scriptType: 'p2wpkh',      purpose: 84, xpubPrefix: 'zpub', label: 'Native SegWit',  addressPrefix: 'bc1' },
]

/** The same three standard accounts are available in Receive and Swap. */
export const LTC_SCRIPT_TYPES = [
  { scriptType: 'p2pkh', purpose: 44, label: 'Legacy', prefix: 'L' },
  { scriptType: 'p2sh-p2wpkh', purpose: 49, label: 'SegWit', prefix: 'M' },
  { scriptType: 'p2wpkh', purpose: 84, label: 'Native SegWit', prefix: 'ltc1' },
] satisfies Array<{ scriptType: BtcScriptType; purpose: number; label: string; prefix: string }>

/** BIP86 deliberately reuses ordinary xpub version bytes; script intent must
 * travel separately (Pioneer/Blockbook use a `tr(xpub...)` descriptor). Keep
 * this outside BTC_SCRIPT_TYPES so old firmware never receives a P2TR request
 * from legacy call sites that iterate the historical three-account set. */
export const BTC_TAPROOT_SCRIPT_TYPE = {
  scriptType: 'p2tr', purpose: 86, xpubPrefix: 'xpub', label: 'Taproot', addressPrefix: 'bc1p',
} as const

export type BtcScriptTypeConfig = (typeof BTC_SCRIPT_TYPES)[number]

const UTXO_SCRIPT_NAMES: Record<string, string> = { p2pkh: 'Legacy', 'p2sh-p2wpkh': 'SegWit', p2wpkh: 'Native SegWit', p2tr: 'Taproot' }

/** Address-book label for an own UTXO account key, named by script type like the
 *  BTC page. Zcash keys here are transparent (t1) addresses, not xpubs; the
 *  "My ... transparent address" default is translated at render time. */
export function ownUtxoLabel(symbol: string, chainId: string, scriptType?: string): string {
  if (chainId === 'zcash') return `My ${symbol} transparent address`
  const name = scriptType ? UTXO_SCRIPT_NAMES[scriptType] : undefined
  return name ? `${symbol} ${name}` : `${symbol} (xpub)`
}

export function btcScriptTypes(includeTaproot = false): BtcScriptTypeConfig[] {
  return includeTaproot ? [...BTC_SCRIPT_TYPES, BTC_TAPROOT_SCRIPT_TYPE] : [...BTC_SCRIPT_TYPES]
}

/** Firmware is the authority for whether Taproot may be exposed. The hdwallet
 * adapter first checks Bitcoin support and then requires Features.supportsTaproot
 * to be exactly true. Missing methods/old firmware fail closed. */
export async function btcTaprootSupported(wallet: any): Promise<boolean> {
  if (typeof wallet?.btcSupportsScriptType !== 'function') return false
  try {
    return await wallet.btcSupportsScriptType('Bitcoin', 'p2tr') === true
  } catch {
    return false
  }
}

export async function supportedBtcScriptTypes(wallet: any): Promise<BtcScriptTypeConfig[]> {
  return btcScriptTypes(await btcTaprootSupported(wallet))
}

export function btcScriptTypeConfig(scriptType: BtcScriptType): BtcScriptTypeConfig | undefined {
  return btcScriptTypes(true).find(entry => entry.scriptType === scriptType)
}

/** Build a BIP44/49/84/86 account-level path: m/purpose'/0'/accountIndex' */
export function btcAccountPath(purpose: number, accountIndex: number): number[] {
  return [purpose + 0x80000000, 0x80000000, hardenedAccount(accountIndex)]
}

/**
 * Build an EVM derivation path for a given BIP44 account index.
 *
 * Path: m/44'/60'/{index}'/0/0
 *
 * This matches MetaMask / ShapeShift / keepkey-client — each "account" is a
 * separate hardened branch at the third path component, so account 1's address
 * is independent of account 0. (Earlier versions varied the receive-address
 * index inside account 0; see SETTINGS_VERSION in src/bun/evm-addresses.ts.)
 *
 * INVARIANT: evmAddressPath(0) is the seed-identity path the engine derives in
 * checkSeedIdentity/deriveSeedIdentity — the seed-staleness guard depends on
 * the index-0 address equaling the device's identity address. Pinned by
 * __tests__/seed-reconcile.test.ts. Lives here (shared/, no I/O imports) so
 * tests can import it without dragging in ./db / electrobun side effects.
 */
export function evmAddressPath(index: number): number[] {
  return [0x8000002C, 0x8000003C, hardenedAccount(index, 'EVM address index'), 0, 0]
}

/** Zcash transparent receive path m/44'/133'/account'/0/0. */
export function zcashTransparentReceivePath(account: number): number[] {
  return [0x8000002C, 0x80000085, hardenedAccount(account), 0, 0]
}

// Hive uses SLIP-0048, not BIP-44: m/48'/13'/role'/account'/0' (all 5 hardened).
// Must match Ledger / Hive Keychain / firmware (hive.h HIVE_SLIP48_*), or derived
// keys are non-interoperable and unrecoverable in other tools.
const HIVE_ROLES = { owner: 0, active: 1, memo: 3, posting: 4 } as const
export function hiveRolePath(role: keyof typeof HIVE_ROLES, accountIndex = 0): number[] {
  return [0x80000030, 0x8000000D, 0x80000000 + HIVE_ROLES[role], hardenedAccount(accountIndex), 0x80000000]
}

// Minimal per-chain config — everything else derived from pioneer-caip
type ChainConfig = Omit<ChainDef, 'networkId' | 'caip' | 'decimals'>

const CONFIGS: ChainConfig[] = [
  {
    id: 'bitcoin', chain: Chain.Bitcoin, coin: 'Bitcoin', symbol: 'BTC',
    chainFamily: 'utxo', color: '#F7931A',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    // Native SegWit (BIP84) — matches btcAccountManager's default `p2wpkh`
    // selection. Was Legacy (m/44'/0'/0') which silently sent BTC swap deliveries
    // to a 1... address users didn't normally watch when btcAccountManager hadn't
    // been initialized (cold start before BTC dashboard). Native SegWit is the
    // de-facto modern default since 2017.
    defaultPath: [0x80000054, 0x80000000, 0x80000000, 0, 0], scriptType: 'p2wpkh',
    explorerTxUrl: 'https://mempool.space/tx/{{txid}}',
    explorerAddressUrl: 'https://mempool.space/address/{{address}}',
  },
  {
    id: 'ethereum', chain: Chain.Ethereum, coin: 'Ethereum', symbol: 'ETH',
    chainFamily: 'evm', color: '#627EEA',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '1',
    explorerTxUrl: 'https://etherscan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://etherscan.io/address/{{address}}',
  },
  {
    id: 'polygon', chain: Chain.Polygon, coin: 'Polygon', symbol: 'POL',
    chainFamily: 'evm', color: '#8247E5',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '137',
    explorerTxUrl: 'https://polygonscan.com/tx/{{txid}}',
    explorerAddressUrl: 'https://polygonscan.com/address/{{address}}',
  },
  {
    id: 'arbitrum', chain: Chain.Arbitrum, coin: 'Arbitrum', symbol: 'ETH',
    chainFamily: 'evm', color: '#28A0F0',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '42161',
    explorerTxUrl: 'https://arbiscan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://arbiscan.io/address/{{address}}',
  },
  {
    id: 'optimism', chain: Chain.Optimism, coin: 'Optimism', symbol: 'ETH',
    chainFamily: 'evm', color: '#FF0420',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '10',
    explorerTxUrl: 'https://optimistic.etherscan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://optimistic.etherscan.io/address/{{address}}',
  },
  {
    id: 'avalanche', chain: Chain.Avalanche, coin: 'Avalanche', symbol: 'AVAX',
    chainFamily: 'evm', color: '#E84142',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '43114',
    explorerTxUrl: 'https://snowtrace.io/tx/{{txid}}',
    explorerAddressUrl: 'https://snowtrace.io/address/{{address}}',
  },
  {
    id: 'bsc', chain: Chain.BinanceSmartChain, coin: 'BNB Smart Chain', symbol: 'BNB',
    chainFamily: 'evm', color: '#F0B90B',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '56',
    explorerTxUrl: 'https://bscscan.com/tx/{{txid}}',
    explorerAddressUrl: 'https://bscscan.com/address/{{address}}',
  },
  {
    id: 'base', chain: Chain.Base, coin: 'Base', symbol: 'ETH',
    chainFamily: 'evm', color: '#0052FF',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '8453',
    explorerTxUrl: 'https://basescan.org/tx/{{txid}}',
    explorerAddressUrl: 'https://basescan.org/address/{{address}}',
  },
  {
    id: 'gnosis', chain: 'GNO' as any, coin: 'Gnosis', symbol: 'xDAI',
    chainFamily: 'evm', color: '#04795B',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '100',
    explorerTxUrl: 'https://gnosisscan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://gnosisscan.io/address/{{address}}',
  },
  {
    id: 'robinhood', chain: 'RHD' as any, coin: 'Robinhood', symbol: 'ETH',
    chainFamily: 'evm', color: '#00C805',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '4663',
    explorerTxUrl: 'https://robinhoodchain.blockscout.com/tx/{{txid}}',
    explorerAddressUrl: 'https://robinhoodchain.blockscout.com/address/{{address}}',
  },
  {
    id: 'monad', chain: Chain.Monad, coin: 'Monad', symbol: 'MON',
    chainFamily: 'evm', color: '#1F70FF',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '143',
    explorerTxUrl: 'https://monadscan.com/tx/{{txid}}',
    explorerAddressUrl: 'https://monadscan.com/address/{{address}}',
  },
  {
    id: 'hyperliquid', chain: Chain.Hyperliquid, coin: 'Hyperliquid', symbol: 'HYPE',
    chainFamily: 'evm', color: '#00D084',
    rpcMethod: 'ethGetAddress', signMethod: 'ethSignTx',
    // HyperEVM mainnet: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], chainId: '999',
    explorerTxUrl: 'https://hyperevmscan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://hyperevmscan.io/address/{{address}}',
  },
  {
    id: 'cosmos', chain: Chain.Cosmos, coin: 'Cosmos', symbol: 'ATOM',
    chainFamily: 'cosmos', color: '#2E3148',
    rpcMethod: 'cosmosGetAddress', signMethod: 'cosmosSignTx',
    defaultPath: [0x8000002C, 0x80000076, 0x80000000, 0, 0],
    denom: 'uatom', chainId: 'cosmoshub-4',
    explorerTxUrl: 'https://www.mintscan.io/cosmos/tx/{{txid}}',
    explorerAddressUrl: 'https://www.mintscan.io/cosmos/address/{{address}}',
  },
  {
    id: 'thorchain', chain: Chain.THORChain, coin: 'THORChain', symbol: 'RUNE',
    chainFamily: 'cosmos', color: '#23DCC8',
    rpcMethod: 'thorchainGetAddress', signMethod: 'thorchainSignTx',
    defaultPath: [0x8000002C, 0x800003A3, 0x80000000, 0, 0],
    denom: 'rune', chainId: 'thorchain-1',
    explorerTxUrl: 'https://runescan.io/tx/{{txid}}',
    explorerAddressUrl: 'https://runescan.io/address/{{address}}',
  },
  {
    id: 'mayachain', chain: Chain.Mayachain, coin: 'Mayachain', symbol: 'CACAO',
    chainFamily: 'cosmos', color: '#3B82F6',
    rpcMethod: 'mayachainGetAddress', signMethod: 'mayachainSignTx',
    defaultPath: [0x8000002C, 0x800003A3, 0x80000000, 0, 0],
    denom: 'cacao', chainId: 'mayachain-mainnet-v1',
    explorerTxUrl: 'https://www.mayascan.org/tx/{{txid}}',
    explorerAddressUrl: 'https://www.mayascan.org/address/{{address}}',
  },
  {
    id: 'osmosis', chain: Chain.Osmosis, coin: 'Osmosis', symbol: 'OSMO',
    chainFamily: 'cosmos', color: '#750BBB',
    rpcMethod: 'osmosisGetAddress', signMethod: 'osmosisSignTx',
    defaultPath: [0x8000002C, 0x80000076, 0x80000000, 0, 0],
    denom: 'uosmo', chainId: 'osmosis-1',
    explorerTxUrl: 'https://www.mintscan.io/osmosis/tx/{{txid}}',
    explorerAddressUrl: 'https://www.mintscan.io/osmosis/address/{{address}}',
  },
  {
    id: 'litecoin', chain: Chain.Litecoin, coin: 'Litecoin', symbol: 'LTC',
    chainFamily: 'utxo', color: '#BFBBBB',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    // BIP84 native segwit. Pre-1.4.10 releases handed out p2wpkh addresses on
    // the 44' branch — that legacy branch stays queried in utxoAccountScriptPaths
    // so historical funds remain visible and spendable.
    defaultPath: [0x80000054, 0x80000002, 0x80000000, 0, 0], scriptType: 'p2wpkh',
    explorerTxUrl: 'https://blockchair.com/litecoin/transaction/{{txid}}',
    explorerAddressUrl: 'https://blockchair.com/litecoin/address/{{address}}',
  },
  {
    id: 'dogecoin', chain: Chain.Dogecoin, coin: 'Dogecoin', symbol: 'DOGE',
    chainFamily: 'utxo', color: '#C2A633',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    defaultPath: [0x8000002C, 0x80000003, 0x80000000, 0, 0], scriptType: 'p2pkh',
    explorerTxUrl: 'https://blockchair.com/dogecoin/transaction/{{txid}}',
    explorerAddressUrl: 'https://blockchair.com/dogecoin/address/{{address}}',
  },
  {
    id: 'bitcoincash', chain: Chain.BitcoinCash, coin: 'BitcoinCash', symbol: 'BCH',
    chainFamily: 'utxo', color: '#0AC18E',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    defaultPath: [0x8000002C, 0x80000091, 0x80000000, 0, 0], scriptType: 'p2pkh',
    explorerTxUrl: 'https://blockchair.com/bitcoin-cash/transaction/{{txid}}',
    explorerAddressUrl: 'https://blockchair.com/bitcoin-cash/address/{{address}}',
  },
  {
    id: 'dash', chain: Chain.Dash, coin: 'Dash', symbol: 'DASH',
    chainFamily: 'utxo', color: '#008CE7',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    defaultPath: [0x8000002C, 0x80000005, 0x80000000, 0, 0], scriptType: 'p2pkh',
    explorerTxUrl: 'https://blockchair.com/dash/transaction/{{txid}}',
    explorerAddressUrl: 'https://blockchair.com/dash/address/{{address}}',
  },
  {
    id: 'zcash', chain: Chain.Zcash, coin: 'Zcash', symbol: 'ZEC',
    chainFamily: 'utxo', color: '#ECB244',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    defaultPath: [0x8000002C, 0x80000085, 0x80000000, 0, 0], scriptType: 'p2pkh',
    explorerTxUrl: 'https://blockchair.com/zcash/transaction/{{txid}}',
    explorerAddressUrl: 'https://blockchair.com/zcash/address/{{address}}',
    // No minFirmware: the transparent balance shows on any firmware; sending is
    // gated separately (zcash-nu7: firmware >= 7.17.0).
  },
  {
    id: 'zcash-shielded', chain: Chain.Zcash, coin: 'Zcash', symbol: 'ZEC',
    chainFamily: 'zcash-shielded', color: '#ECB244',
    rpcMethod: 'zcashGetOrchardFvk', signMethod: 'zcashSignPczt',
    defaultPath: [0x80000020, 0x80000085, 0x80000000], // m/32'/133'/0' (ZIP-32 Orchard)
    hidden: true, // Shielded pool within Zcash's asset page, not a separate Dashboard card
    minFirmware: '7.17.0',
  },
  {
    id: 'digibyte', chain: Chain.Digibyte, coin: 'DigiByte', symbol: 'DGB',
    chainFamily: 'utxo', color: '#315BCA',
    rpcMethod: 'btcGetAddress', signMethod: 'btcSignTx',
    defaultPath: [0x8000002C, 0x80000014, 0x80000000, 0, 0], scriptType: 'p2pkh',
    explorerTxUrl: 'https://digiexplorer.info/tx/{{txid}}',
    explorerAddressUrl: 'https://digiexplorer.info/address/{{address}}',
  },
  {
    id: 'ripple', chain: Chain.Ripple, coin: 'Ripple', symbol: 'XRP',
    chainFamily: 'xrp', color: '#23292F',
    rpcMethod: 'xrpGetAddress', signMethod: 'xrpSignTx',
    defaultPath: [0x8000002C, 0x80000090, 0x80000000, 0, 0],
    explorerTxUrl: 'https://xrpscan.com/tx/{{txid}}',
    explorerAddressUrl: 'https://xrpscan.com/account/{{address}}',
  },
  {
    id: 'solana', chain: Chain.Solana, coin: 'Solana', symbol: 'SOL',
    chainFamily: 'solana', color: '#14F195',
    rpcMethod: 'solanaGetAddress', signMethod: 'solanaSignTx',
    defaultPath: [0x8000002C, 0x800001F5, 0x80000000, 0x80000000],
    explorerAddressUrl: 'https://solscan.io/account/{{address}}',
    explorerTxUrl: 'https://solscan.io/tx/{{txid}}',
    minFirmware: '7.14.0',
  },
  {
    id: 'tron', chain: 'TRX' as any, coin: 'Tron', symbol: 'TRX',
    chainFamily: 'tron', color: '#FF0013',
    rpcMethod: 'tronGetAddress', signMethod: 'tronSignTx',
    defaultPath: [0x8000002C, 0x800000C3, 0x80000000, 0, 0],
    explorerAddressUrl: 'https://tronscan.org/#/address/{{address}}',
    explorerTxUrl: 'https://tronscan.org/#/transaction/{{txid}}',
    minFirmware: '7.14.0',
  },
  {
    id: 'ton', chain: Chain.TON, coin: 'Ton', symbol: 'TON',
    chainFamily: 'ton', color: '#0088CC',
    rpcMethod: 'tonGetAddress', signMethod: 'tonSignTx',
    defaultPath: [0x8000002C, 0x8000025F, 0x80000000],
    explorerAddressUrl: 'https://tonscan.org/address/{{address}}',
    explorerTxUrl: 'https://tonscan.org/tx/{{txid}}',
    minFirmware: '7.14.0',
  },
  {
    id: 'hive', chain: 'HIVE' as any, coin: 'Hive', symbol: 'HIVE',
    chainFamily: 'hive', color: '#E31337',
    rpcMethod: 'hiveGetPublicKey', signMethod: 'hiveSignTx',
    // SLIP-0048 active-role key: m/48'/13'/1'/0'/0' (matches Ledger / Hive Keychain).
    // Was m/44'/1275'/0'/0/0 (v1, BIP-44) — non-interoperable; see hiveRolePath().
    defaultPath: [0x80000030, 0x8000000D, 0x80000001, 0x80000000, 0x80000000],
    // hiveblocks.com started returning 502 (Nov 2026); hivehub.dev uses the same /@account and /tx/<id> paths.
    explorerAddressUrl: 'https://hivehub.dev/@{{address}}',
    explorerTxUrl: 'https://hivehub.dev/tx/{{txid}}',
    minFirmware: '7.15.0',  // Hive handler ships in firmware 7.15.0 (alpha)
  },
  {
    // Monero (preview). Balances come from the local watch-only sidecar, not Pioneer, so
    // hidden keeps it out of every Pioneer/pubkey/swap loop; the Dashboard opts it in when the
    // Monero setting is on (moneroChainVisible). Receive/Send use the monero* RPCs.
    id: 'monero', chain: 'XMR' as any, coin: 'Monero', symbol: 'XMR',
    chainFamily: 'monero', color: '#FF6600',
    rpcMethod: 'moneroGetAddress', signMethod: 'moneroSend',
    defaultPath: [0x8000002C, 0x80000080, 0x80000000],
    explorerTxUrl: 'https://xmrchain.net/tx/{{txid}}',
    hidden: true,
  },
]

// Fallbacks for chains not fully covered by pioneer-caip
const CAIP_FALLBACKS: Record<string, string> = {
  GNO: 'eip155:100/slip44:60',
  RHD: 'eip155:4663/slip44:60',
  TRX: 'tron:27Lqcw/slip44:195',
  TON: 'ton:-239/slip44:607',
  HIVE: 'hive:beeab0de/slip44:1275',
  XMR: 'monero:418015bb9ae982a1975da7d79277c270/slip44:128',
}
const NETWORKID_FALLBACKS: Record<string, string> = {
  GNO: 'eip155:100',
  RHD: 'eip155:4663',
  TRX: 'tron:27Lqcw',
  TON: 'ton:-239',
  HIVE: 'hive:beeab0de',
  XMR: 'monero:418015bb9ae982a1975da7d79277c270',
}
const DECIMAL_FALLBACKS: Record<string, number> = {
  GNO: 18,
  RHD: 18,
  TRX: 6,
  TON: 9,
  HIVE: 3,
  XMR: 12,
}

// The pinned pioneer-caip package incorrectly identifies HYPE as chain 2868.
// Override its built-in identity, never alias that unrelated chain to HyperEVM.
const CHAIN_METADATA_OVERRIDES: Partial<Record<string, Pick<ChainDef, 'networkId' | 'caip' | 'decimals'>>> = {
  [Chain.Hyperliquid]: { networkId: 'eip155:999', caip: 'eip155:999/slip44:60', decimals: 18 },
}

/** Reject a known mislabeled provider/catalog entry, not unrelated custom
 * chains using 2868. These inputs are curated discovery metadata only. */
export function isStaleHyperliquidMetadata(networkId: string, symbol?: string, name?: string): boolean {
  const [network, asset] = networkId.split('/')
  return network === 'eip155:2868' && (!asset || asset.startsWith('slip44:'))
    && (symbol?.toUpperCase() === 'HYPE' || /hyperliquid|hyperevm/i.test(name || ''))
}

// Derive identifiers from pioneer-caip with reviewed identity corrections.
export const CHAINS: ChainDef[] = CONFIGS.filter(c => MONERO_FEATURE || c.chainFamily !== 'monero').map(c => ({
  ...c,
  networkId: ChainToNetworkId[c.chain as keyof typeof ChainToNetworkId] || NETWORKID_FALLBACKS[c.chain] || '',
  caip: ChainToCaip[c.chain as keyof typeof ChainToCaip] || CAIP_FALLBACKS[c.chain] || '',
  decimals: BaseDecimal[c.chain as keyof typeof BaseDecimal] ?? DECIMAL_FALLBACKS[c.chain] ?? 8,
  ...CHAIN_METADATA_OVERRIDES[c.chain],
}))

/** Display name + native symbol for an EVM chain id ("8453" or 8453), from
 *  CHAINS — the one table the signing overlay, fee preview and REST audit
 *  rows all read. Undefined for an id Vault has no built-in chain for. */
export function evmChainLabel(chainId: number | string | undefined): { name: string; symbol: string } | undefined {
  if (chainId === undefined || chainId === null || chainId === '') return undefined
  const c = CHAINS.find(c => c.chainFamily === 'evm' && c.chainId === String(chainId))
  return c ? { name: c.coin, symbol: c.symbol } : undefined
}

/** Resolve a chain from a real-time tx-push payload. Prefers `networkId`
 *  (CAIP-2, always present on SSE events); falls back to matching a CAIP-19
 *  string by its networkId prefix — token transfers carry a token caip like
 *  `<networkId>/erc20:0x…`, which never equals a chain's native `…/slip44:…`
 *  caip but does share its networkId prefix. Pass `chains` to include
 *  user-added custom chains alongside the built-ins. */
export function findChainByNetwork(
  networkId: string | undefined,
  caip: string | undefined,
  chains: ChainDef[] = CHAINS,
): ChainDef | undefined {
  if (networkId) {
    const byNet = chains.find(c => c.networkId === networkId)
    if (byNet) return byNet
  }
  if (caip) {
    return chains.find(c => caip === c.caip || caip.startsWith(`${c.networkId}/`))
  }
  return undefined
}

/** Reduce a CAIP-19 asset string (or an already-bare CAIP-2 networkId) to its
 *  CAIP-2 networkId — the Address Book's identity for a recipient:
 *    'eip155:1/erc20:0xdac17f…'        -> 'eip155:1'
 *    'eip155:1/slip44:60'              -> 'eip155:1'
 *    'bip122:000…93/slip44:0'          -> 'bip122:000…93'
 *    'eip155:1'                        -> 'eip155:1'
 *  Used by the Send picker (R5): an entry matches iff its networkId equals
 *  caipToNetworkId(activeCaip). Exact equality — eip155:1 must never surface on
 *  an eip155:137 send. */
export function caipToNetworkId(caip: string): string {
  const slash = caip.indexOf('/')
  return slash === -1 ? caip : caip.slice(0, slash)
}

/** Best-effort block-explorer URL for a block height, derived from the chain's
 *  tx-URL template. Only EVM and UTXO explorers follow a known, stable
 *  `…/block/{n}` convention (etherscan-family use `/block/`, Blockchair uses
 *  `/{coin}/block/`), so we restrict to those families and return null
 *  otherwise — the caller then renders the block number as plain text.
 *  Used to make the swap "Block #N" row clickable. */
export function getExplorerBlockUrl(chainId: string, blockNumber: number | string): string | null {
  const chain = CHAINS.find(c => c.id === chainId)
  if (!chain?.explorerTxUrl) return null
  if (chain.chainFamily !== 'evm' && chain.chainFamily !== 'utxo') return null
  // Swap the tx path segment (`/tx/` or `/transaction/`) + txid placeholder for
  // `/block/{n}`. Bail if the template doesn't match the expected shape.
  const blockUrl = chain.explorerTxUrl.replace(/\/(tx|transaction)\/\{\{txid\}\}.*$/, `/block/${blockNumber}`)
  return blockUrl !== chain.explorerTxUrl ? blockUrl : null
}

/** Get explorer TX URL for a chain ID + txid. Returns null if no explorer configured. */
export function getExplorerTxUrl(chainId: string, txid: string): string | null {
  // Shielded activity has a public Zcash transaction ID, but no separate explorer or address link.
  const id = chainId === 'zcash-shielded' ? 'zcash' : chainId
  const chain = CHAINS.find(c => c.id === id)
  if (!chain?.explorerTxUrl) return null
  // EVM explorers expect 0x prefix; all others (Mintscan, Runescan, Blockchair, etc.) do not
  let normalizedTxid = chain.chainFamily === 'evm'
    ? (txid.startsWith('0x') ? txid : '0x' + txid)
    : txid.replace(/^0x/i, '')
  // Tronscan URL routing is case-sensitive (`/transaction/EEB4...` 404s, `/eeb4...` works)
  // even though TRON txids are hex. THORChain emits txids uppercased, so we'd otherwise
  // hand the user a broken explorer link for any THORChain-routed swap landing on TRON.
  if (chain.chainFamily === 'tron') normalizedTxid = normalizedTxid.toLowerCase()
  return chain.explorerTxUrl.replace('{{txid}}', normalizedTxid)
}

/** Check if a chain is supported by the given firmware version. Chains without minFirmware are always supported. */
export function isChainSupported(chain: ChainDef, firmwareVersion?: string): boolean {
  if (!chain.minFirmware) return true
  if (!firmwareVersion) return false
  return versionCompare(firmwareVersion, chain.minFirmware) >= 0
}

/** Convert a user-added custom EVM chain into a ChainDef */
export function customChainToChainDef(c: CustomChain): ChainDef {
  return {
    id: `evm-custom-${c.chainId}`,
    chain: `CUSTOM_${c.chainId}`,
    coin: c.name,
    symbol: c.symbol,
    networkId: `eip155:${c.chainId}`,
    caip: `eip155:${c.chainId}/slip44:60`,
    decimals: 18,
    chainFamily: 'evm',
    color: '#888888',
    rpcMethod: 'ethGetAddress',
    signMethod: 'ethSignTx',
    defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0],
    chainId: String(c.chainId),
  }
}

/** Send intent, decided once from the asset the user picked: every native
 *  asset CAIP is `…/slip44:…`, so any other CAIP is a TOKEN send. The UI and
 *  every builder use this one rule — a token CAIP a builder can't resolve must
 *  throw, never fall through to a native transfer (TRON ticket, 2026-09). */
export function isTokenCaip(caip?: string): boolean {
  return !!caip && !/\/slip44:/i.test(caip)
}
