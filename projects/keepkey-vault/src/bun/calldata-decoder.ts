/**
 * Calldata decoder — decodes EVM transaction calldata into human-readable fields
 * for the signing approval UI. Fully vendored/local — no network round-trip.
 *
 * Two tiers:
 * 1. Local decoders for common contracts (ERC-20, Uniswap, THORChain, 0x, …)
 * 2. Unknown — selector only
 *
 * (Pioneer's remote /descriptors/decode + /descriptors/sign are gone — the
 *  per-tx online signer was removed by design, and both endpoints now 404.
 *  Firmware clear-signing is driven off the vendored `firmwareClearSigns`
 *  allowlist below, which mirrors the device's own `ethereum_contractHandled`.)
 */
import { confirmsUnverifiedTx } from '../shared/unverified-tx'
import type { CalldataDecodedInfo, CalldataDecodedField } from '../shared/types'
import { thorDepositFields } from './thor-swap-preview'
import { acrossDepositView, decodeAcrossDepositV3 } from '../shared/acrossDeposit'
import { RELAY_DEPOSITORY, decodeRelayDeposit, isZeroAddress } from '../shared/relayDeposit'
import { decodeSwapCall } from './swap-decoders'
import { evmNativeValue } from '../shared/evmFeePreview'
import { REVIEWED_EVM_TOKENS } from './evm-certified-schema'
import firmwareTokenTable from './firmware-token-table.json'
import firmwareTokenTable716 from './firmware-token-table-716.json'
import firmwareTokenTable717 from './firmware-token-table-717.json'
import { versionCompare } from '../shared/firmware-versions'

// ── Helpers ──────────────────────────────────────────────────────────────

/** Base units → decimal string at full precision, trailing zeros removed. */
function tokenUnits(raw: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals)
  const frac = (raw % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${raw / scale}${frac ? `.${frac}` : ''}`
}

function formatAddress(raw: string): string {
  if (!raw || raw === '0x') return ''
  const hex = raw.replace(/^0x/, '')
  const addr = hex.length > 40 ? hex.slice(-40) : hex
  return '0x' + addr
}

/** A unix-seconds deadline as this computer's local time plus how far off it
 *  is ("16:45, in 20 min"); a date is added when it is not within 12 h. Not a
 *  plausible timestamp: returned as the bare number. */
export function formatDeadline(epoch: string, nowMs = Date.now()): string {
  const secs = Number(epoch)
  if (!(secs > 1e9 && secs < 1e11)) return epoch
  const when = new Date(secs * 1000)
  const deltaMin = Math.round((secs * 1000 - nowMs) / 60_000)
  const abs = Math.abs(deltaMin)
  const span = abs < 60 ? `${abs} min` : abs < 1440 ? `${Math.floor(abs / 60)} h ${abs % 60} min` : `${Math.floor(abs / 1440)} d`
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`
  const day = abs > 720 ? `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ` : ''
  return `${day}${time}, ${deltaMin >= 0 ? `in ${span}` : `EXPIRED ${span} ago`}`
}

function formatUint256(raw: string): string {
  if (!raw || raw === '0x') return '0'
  try {
    const bn = BigInt(raw.startsWith('0x') ? raw : '0x' + raw)
    return bn.toString()
  } catch {
    return raw
  }
}

// ── Local ERC-20 decoder (offline fallback) ──────────────────────────────

interface LocalDecoder {
  selector: string
  method: string
  decode: (data: string, chainId?: number) => CalldataDecodedField[] | null
}

// THORChain/Maya router deposit head layout: vault (word0), asset (word1) and
// amount (word2) sit at identical offsets for both deposit(...,memo) and
// depositWithExpiry(...,memo,expiry), so one decoder serves both selectors.
// The firmware (thortx.c) clear-signs BOTH — so the Vault must recognize both,
// otherwise the plain deposit() path decodes as source:'none', the signing
// overlay flags needsBlindSigning and forces AdvancedMode ON, which turns OFF
// the device's own blind-sign gate and defeats the router-pin fix (PR #261).
const decodeUnverifiedRouterDeposit = (data: string, chainId?: number) => thorDepositFields(data, chainId, 'Unverified')

const LOCAL_DECODERS: LocalDecoder[] = [
  // ERC-20 transfer(address,uint256)
  {
    selector: '0xa9059cbb',
    method: 'transfer',
    decode: (data) => {
      const to = formatAddress('0x' + data.slice(10, 74))
      const amount = formatUint256('0x' + data.slice(74, 138))
      return [
        { name: 'Recipient', type: 'address', value: to, format: 'address' },
        { name: 'Amount', type: 'uint256', value: amount, format: 'amount' },
      ]
    },
  },
  // ERC-20 approve(address,uint256)
  {
    selector: '0x095ea7b3',
    method: 'approve',
    decode: (data) => {
      const spender = formatAddress('0x' + data.slice(10, 74))
      const amount = formatUint256('0x' + data.slice(74, 138))
      const isMaxApproval = amount === '115792089237316195423570985008687907853269984665640564039457584007913129639935'
      return [
        { name: 'Spender', type: 'address', value: spender, format: 'address' },
        { name: 'Amount', type: 'uint256', value: isMaxApproval ? 'Unlimited' : amount, format: 'amount' },
      ]
    },
  },
  // ERC-20 transferFrom(address,address,uint256)
  {
    selector: '0x23b872dd',
    method: 'transferFrom',
    decode: (data) => {
      const from = formatAddress('0x' + data.slice(10, 74))
      const to = formatAddress('0x' + data.slice(74, 138))
      const amount = formatUint256('0x' + data.slice(138, 202))
      return [
        { name: 'From', type: 'address', value: from, format: 'address' },
        { name: 'To', type: 'address', value: to, format: 'address' },
        { name: 'Amount', type: 'uint256', value: amount, format: 'amount' },
      ]
    },
  },
  // ── Common DeFi selectors (decode what we can without ABI) ──
  // Uniswap V2/V3 swapExactTokensForTokens(uint256,uint256,address[],address,uint256)
  {
    selector: '0x38ed1739',
    method: 'swapExactTokensForTokens',
    decode: (data) => {
      const amountIn = formatUint256('0x' + data.slice(10, 74))
      const amountOutMin = formatUint256('0x' + data.slice(74, 138))
      const to = formatAddress('0x' + data.slice(202, 266))
      return [
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
        { name: 'Recipient', type: 'address', value: to, format: 'address' },
      ]
    },
  },
  // Uniswap V2 swapExactETHForTokens(uint256,address[],address,uint256)
  {
    selector: '0x7ff36ab5',
    method: 'swapExactETHForTokens',
    decode: (data) => {
      const amountOutMin = formatUint256('0x' + data.slice(10, 74))
      const to = formatAddress('0x' + data.slice(138, 202))
      return [
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
        { name: 'Recipient', type: 'address', value: to, format: 'address' },
      ]
    },
  },
  // Uniswap V2 swapExactTokensForETH(uint256,uint256,address[],address,uint256)
  {
    selector: '0x18cbafe5',
    method: 'swapExactTokensForETH',
    decode: (data) => {
      const amountIn = formatUint256('0x' + data.slice(10, 74))
      const amountOutMin = formatUint256('0x' + data.slice(74, 138))
      const to = formatAddress('0x' + data.slice(202, 266))
      return [
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
        { name: 'Recipient', type: 'address', value: to, format: 'address' },
      ]
    },
  },
  // WETH deposit() — wrapping ETH
  {
    selector: '0xd0e30db0',
    method: 'deposit (Wrap ETH)',
    decode: () => [{ name: 'Action', type: 'string', value: 'Wrap ETH to WETH', format: 'raw' }],
  },
  // WETH withdraw(uint256) — unwrapping WETH
  {
    selector: '0x2e1a7d4d',
    method: 'withdraw (Unwrap WETH)',
    decode: (data) => {
      const amount = formatUint256('0x' + data.slice(10, 74))
      return [{ name: 'Amount', type: 'uint256', value: amount, format: 'amount' }]
    },
  },
  // ERC-721 safeTransferFrom(address,address,uint256)
  {
    selector: '0x42842e0e',
    method: 'safeTransferFrom (NFT)',
    decode: (data) => {
      const from = formatAddress('0x' + data.slice(10, 74))
      const to = formatAddress('0x' + data.slice(74, 138))
      const tokenId = formatUint256('0x' + data.slice(138, 202))
      return [
        { name: 'From', type: 'address', value: from, format: 'address' },
        { name: 'To', type: 'address', value: to, format: 'address' },
        { name: 'Token ID', type: 'uint256', value: tokenId, format: 'raw' },
      ]
    },
  },
  // ERC-721 setApprovalForAll(address,bool)
  {
    selector: '0xa22cb465',
    method: 'setApprovalForAll (NFT)',
    decode: (data) => {
      const operator = formatAddress('0x' + data.slice(10, 74))
      const approved = BigInt('0x' + data.slice(74, 138)) !== 0n
      return [
        { name: 'Operator', type: 'address', value: operator, format: 'address' },
        { name: 'Approved', type: 'bool', value: String(approved), format: 'raw' },
      ]
    },
  },
  // ── Uniswap Universal Router ──
  // execute(bytes commands, bytes[] inputs, uint256 deadline)
  {
    selector: '0x3593564c',
    method: 'Swap (Universal Router)',
    decode: (data) => {
      // Head: word 0 = offset of commands, word 1 = offset of inputs, word 2 =
      // deadline. (Reading word 1 showed the inputs offset, 0xa0 = "160".)
      if (data.length < 202) return null
      const deadline = formatUint256('0x' + data.slice(138, 202))
      return [
        { name: 'Protocol', type: 'string', value: 'Uniswap Universal Router', format: 'raw' },
        { name: 'Deadline', type: 'uint256', value: formatDeadline(deadline), format: 'raw' },
      ]
    },
  },
  // execute(bytes commands, bytes[] inputs): no deadline. The device decodes
  // both selectors; the swap rows need this card to attach to.
  {
    selector: '0x24856bc3',
    method: 'Swap (Universal Router)',
    decode: () => [{ name: 'Protocol', type: 'string', value: 'Uniswap Universal Router', format: 'raw' }],
  },
  // Uniswap V3 SwapRouter02 multicall(uint256 deadline, bytes[] data)
  {
    selector: '0x5ae401dc',
    method: 'Multicall (Uniswap V3)',
    decode: (data) => {
      const deadline = formatUint256('0x' + data.slice(10, 74))
      return [
        { name: 'Protocol', type: 'string', value: 'Uniswap V3 Router', format: 'raw' },
        { name: 'Deadline', type: 'uint256', value: formatDeadline(deadline), format: 'raw' },
      ]
    },
  },
  // Uniswap V3 SwapRouter02 multicall(bytes[] data) — no deadline variant
  {
    selector: '0xac9650d8',
    method: 'Multicall (Uniswap V3)',
    decode: () => [
      { name: 'Protocol', type: 'string', value: 'Uniswap V3 Router', format: 'raw' },
    ],
  },
  // Uniswap V3 SwapRouter02 exactInputSingle
  {
    selector: '0x04e45aaf',
    method: 'Exact Input Single (Uniswap V3)',
    decode: (data) => {
      const tokenIn = formatAddress('0x' + data.slice(10, 74))
      const tokenOut = formatAddress('0x' + data.slice(74, 138))
      const recipient = formatAddress('0x' + data.slice(202, 266))
      const amountIn = formatUint256('0x' + data.slice(266, 330))
      const amountOutMin = formatUint256('0x' + data.slice(330, 394))
      return [
        { name: 'Token In', type: 'address', value: tokenIn, format: 'address' },
        { name: 'Token Out', type: 'address', value: tokenOut, format: 'address' },
        { name: 'Recipient', type: 'address', value: recipient, format: 'address' },
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
      ]
    },
  },
  // Uniswap V3 SwapRouter exactInputSingle (original router)
  {
    selector: '0x414bf389',
    method: 'Exact Input Single (Uniswap V3)',
    decode: (data) => {
      const tokenIn = formatAddress('0x' + data.slice(10, 74))
      const tokenOut = formatAddress('0x' + data.slice(74, 138))
      const recipient = formatAddress('0x' + data.slice(202, 266))
      const deadline = formatUint256('0x' + data.slice(266, 330))
      const amountIn = formatUint256('0x' + data.slice(330, 394))
      const amountOutMin = formatUint256('0x' + data.slice(394, 458))
      const deadlineDate = formatDeadline(deadline)
      return [
        { name: 'Token In', type: 'address', value: tokenIn, format: 'address' },
        { name: 'Token Out', type: 'address', value: tokenOut, format: 'address' },
        { name: 'Recipient', type: 'address', value: recipient, format: 'address' },
        { name: 'Deadline', type: 'uint256', value: deadlineDate, format: 'raw' },
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
      ]
    },
  },
  // Uniswap V3 SwapRouter exactInput(ExactInputParams)
  {
    selector: '0xc04b8d59',
    method: 'Exact Input (Uniswap V3)',
    decode: (data) => {
      const recipient = formatAddress('0x' + data.slice(74, 138))
      const amountIn = formatUint256('0x' + data.slice(202, 266))
      const amountOutMin = formatUint256('0x' + data.slice(266, 330))
      return [
        { name: 'Recipient', type: 'address', value: recipient, format: 'address' },
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
      ]
    },
  },
  // ── 1inch Aggregation Router ──
  // swap(address executor, SwapDescription desc, bytes permit, bytes data)
  {
    selector: '0x12aa3caf',
    method: 'Swap (1inch)',
    decode: (data) => {
      // executor is first param, then desc struct starts at offset
      const executor = formatAddress('0x' + data.slice(10, 74))
      return [
        { name: 'Protocol', type: 'string', value: '1inch Aggregation Router', format: 'raw' },
        { name: 'Executor', type: 'address', value: executor, format: 'address' },
      ]
    },
  },
  // 1inch unoswapTo(address,address,uint256,uint256,uint256[])
  {
    selector: '0xe449022e',
    method: 'Swap (1inch)',
    decode: (data) => {
      const amountIn = formatUint256('0x' + data.slice(10, 74))
      const amountOutMin = formatUint256('0x' + data.slice(74, 138))
      return [
        { name: 'Protocol', type: 'string', value: '1inch Router', format: 'raw' },
        { name: 'Amount In', type: 'uint256', value: amountIn, format: 'amount' },
        { name: 'Min Amount Out', type: 'uint256', value: amountOutMin, format: 'amount' },
      ]
    },
  },
  // ── 0x Exchange Proxy / Uniswap (firmware clear-signs these) ──
  // The firmware (zxswap.c / zxliquidtx.c) natively clear-signs these to their
  // pinned routers, so decode them — otherwise they read as source:'none' and
  // the signing overlay over-gates into blind-signing (forcing AdvancedMode ON,
  // which disables the device's own gate). The device stays authoritative: it
  // re-checks the array offset / LP recipient and rejects spoofed variants
  // regardless of what we display here.
  // sellToUniswap(address[] tokens, uint256 sellAmount, uint256 minBuyAmount, bool isSushi)
  {
    selector: '0xd9627aa4',
    method: 'Sell to Uniswap (0x)',
    decode: (data) => {
      const sellAmount = formatUint256('0x' + data.slice(74, 138))
      const minBuyAmount = formatUint256('0x' + data.slice(138, 202))
      return [
        { name: 'Protocol', type: 'string', value: '0x Exchange Proxy', format: 'raw' },
        { name: 'Sell Amount', type: 'uint256', value: sellAmount, format: 'amount' },
        { name: 'Min Buy Amount', type: 'uint256', value: minBuyAmount, format: 'amount' },
      ]
    },
  },
  // addLiquidityETH(address token, uint amountTokenDesired, uint amountTokenMin, uint amountETHMin, address to, uint deadline)
  {
    selector: '0xf305d719',
    method: 'Add Liquidity (Uniswap)',
    decode: (data) => {
      const token = formatAddress('0x' + data.slice(10, 74))
      const recipient = formatAddress('0x' + data.slice(266, 330))
      return [
        { name: 'Protocol', type: 'string', value: 'Uniswap V2 Router', format: 'raw' },
        { name: 'Token', type: 'address', value: token, format: 'address' },
        { name: 'LP Recipient', type: 'address', value: recipient, format: 'address' },
      ]
    },
  },
  // ── THORChain Router ──
  // deposit(vault, asset, amount, memo) [0x1fece7b4] and
  // depositWithExpiry(vault, asset, amount, memo, expiry) [0x44bc937b].
  // Firmware clear-signs both; recognize both so the plain deposit() path is
  // not over-gated into blind-signing. (keepkey-firmware thortx.h selectors.)
  { selector: '0x1fece7b4', method: 'Deposit (router identity unavailable)', decode: decodeUnverifiedRouterDeposit },
  { selector: '0x44bc937b', method: 'Deposit (router identity unavailable)', decode: decodeUnverifiedRouterDeposit },
]

/**
 * Synchronous, OFFLINE calldata decode — runs ONLY the local registry above
 * (no Pioneer/network). For contexts that must not block on I/O, like the
 * emulator confirm dialog. Returns the method name + decoded fields, or null if
 * the selector isn't known locally. Never throws.
 */
export function decodeCalldataLocal(
  data: string,
): { method: string; selector: string; fields: CalldataDecodedField[] } | null {
  if (!data || data.length < 10) return null
  const selector = data.slice(0, 10).toLowerCase()
  for (const d of LOCAL_DECODERS) {
    if (d.selector === selector) {
      try {
        const fields = d.decode(data)
        return fields ? { method: d.method, selector, fields } : null
      } catch {
        return null
      }
    }
  }
  return null
}

// ── Firmware clear-sign allowlist (mirrors device ethereum_contractHandled) ──
//
// rc3 firmware clear-signs a contract call WITHOUT AdvancedMode and WITHOUT any
// signed-metadata blob ONLY for the pinned (chain, selector, to) entries below,
// plus a standard 68-byte ERC-20 transfer/approve of a token in its built-in
// table (firmware-token-table*.json). Anything else the device blind-signs
// (hard "Blocked" unless AdvancedMode is on). The signing overlay MUST gate off
// THIS — not off "did our decoder recognize the calldata" — otherwise it either
// under-warns (Uniswap/1inch/relay look verified but the device blind-signs) or
// over-forces global AdvancedMode on txs the device would clear-sign natively
// (the drain vector PR #261/#303 closed). Addresses copied from firmware
// lib/firmware/ethereum_contracts/*.{c,h} on origin/develop (the rc3 line).
const ADDR = {
  ZX_EXCHANGE_PROXY: '0xdef1c0ded9bec7f1a1670819833240f027b25eff', // 0x sellToUniswap
  UNISWAP_V2_ROUTER: '0x7a250d5630b4cf539739df2c5dacb4c659f2488d', // 0x liquid add/remove + approve-to-router
  SALARY_PROXY:      '0xbd6a40bb904aea5a49c59050b5395f7484a4203d', // saproxy withdrawFromSalary
  THOR_ROUTER:       '0xd37bbe5744d730a1d98d8dc97c42f0ca46ad7146', // Ethereum
  THOR_ROUTER_AVAX:  '0x00dc6100103bc402d490aee3f9a5560cbd91f1d4', // Avalanche C-Chain
  THOR_ROUTER_BSC:   '0xb30ec53f98ff5947ede720d32ac2da7e52a5f56b', // BNB Smart Chain
  MAYA_ROUTER:       '0xd89dce570de35a6f42d3bca7dba50a6d89bfc2a2',
  MAYA_ROUTER_V4:    '0xe3985e6b61b814f7cdb188766562ba71b446b46d', // current MAYANode ETH inbound router
  MAYA_ROUTER_ARB:   '0x700e97ef07219440487840dc472e7120a7ff11f4', // Arbitrum One
}

// THORChain's Router lives at a DIFFERENT address on each EVM chain, so the
// clear-sign pin is (address, chainId) together — mirrors thor_router_for_chain
// in firmware ethereum_contracts/thortx.c, which knows chains 1 and 43114 ONLY.
// Keep this in lockstep with that switch; a chain listed here but not there (or
// vice versa) makes the overlay mispredict clear-signability. Missing chainId is
// not a trusted mainnet pin.
const THOR_ROUTER_BY_CHAIN: Record<number, string> = {
  1:     ADDR.THOR_ROUTER,
  43114: ADDR.THOR_ROUTER_AVAX,
}
// Firmware 7.15.0 replaced that switch with a (chainId, address) pin table
// (thor_router_pins) and added BSC and Base. Released 7.16.0 (4f94a63b6) has
// the same table.
const THOR_ROUTER_PINS_MIN_FW = '7.15.0'
const THOR_ROUTER_BY_CHAIN_715: Record<number, string> = {
  ...THOR_ROUTER_BY_CHAIN,
  56:   ADDR.THOR_ROUTER_BSC,
  8453: ADDR.THOR_ROUTER_AVAX, // Base: same address as Avalanche's
}
// Maya pins from 7.15: Ethereum v4 + Arbitrum (maya_router_pins). Older or
// unknown firmware keeps the legacy mainnet pin.
const MAYA_ROUTER_BY_CHAIN_715: Record<number, string> = { 1: ADDR.MAYA_ROUTER_V4, 42161: ADDR.MAYA_ROUTER_ARB }
const MAYA_ROUTER_BY_CHAIN_LEGACY: Record<number, string> = { 1: ADDR.MAYA_ROUTER }

// 7.14.x pins no router: thor_isThorchainTx takes either deposit selector to
// ANY address on any chain (release/7.14.2 4002ef183). The device would show
// a deposit to an attacker's contract as a THORChain swap with a raw "Routing
// through <hex>" line, so Desktop keeps the gate for anything that is not a
// router it knows; for those it mirrors when thor_confirmThorTx refuses.
const THOR_UNPINNED_LINE = '7.14'
const knownDepositRouter = (dest: string, chainId: number | undefined) => chainId != null && [
  THOR_ROUTER_BY_CHAIN_715[chainId], MAYA_ROUTER_BY_CHAIN_715[chainId], MAYA_ROUTER_BY_CHAIN_LEGACY[chainId],
].includes(dest)

/** thorchain_parseConfirmMemo (7.14.2) returns CONFIRMED, or the EVM path
 *  cancels with no raw fallback. Mirrors its checks for the swap and add
 *  operations; anything else (withdraw included) is predicted refused. */
export function thor714MemoConfirms(memo: string): boolean {
  if (memo.length === 0 || memo.length > 256 || !/^[\x21-\x7e]+$/.test(memo)) return false
  if (/(^[:.])|([:.]$)|([:.][:.])/.test(memo)) return false // empty component
  const fields = memo.split(':')
  // Exactly one '.', inside the chain.asset field.
  if ((memo.match(/\./g) || []).length !== 1 || fields.length < 2 || !fields[1].includes('.')) return false
  return ['SWAP', 's', '=', 'ADD', 'a', '+'].includes(fields[0])
}

function thor714Confirms(data: string, chainId: number | undefined, selector: string): boolean {
  const fields = thorDepositFields(data, chainId)
  const memo = fields?.find((f) => f.name === 'Memo (exact)')?.value
  if (memo == null || !thor714MemoConfirms(memo)) return false
  // depositWithExpiry: the device reads the expiry as a uint64.
  if (selector === '0x44bc937b' && !/^0{48}$/.test(data.slice(10 + 4 * 64, 10 + 4 * 64 + 48))) return false
  // An unknown token's amount is printed raw into a 41-byte buffer with a
  // " unformatted" suffix: wider than 28 digits and the device refuses.
  const native = /^0{64}$/.test(data.slice(10 + 64, 10 + 128))
  return native || BigInt(`0x${data.slice(10 + 128, 10 + 192)}`) < 10n ** 28n
}
/** A deposit to a router Desktop knows that 7.14.x refuses outright: the
 *  device takes every deposit selector (thor_isThorchainTx), and when
 *  thor_confirmThorTx refuses the memo it cancels, AdvancedMode or not.
 *  7.15+ signs it only for a router it pins (not the legacy Maya router). */
export function thor714Refuses(to: string | undefined, data: string | undefined, chainId: number | undefined, firmwareVersion: string | undefined): boolean {
  if (!to || !data || data.length < 10 || (data.length - 2) / 2 > FIRMWARE_INITIAL_CHUNK_BYTES) return false
  const selector = data.slice(0, 10).toLowerCase()
  return firmwareVersion?.split('.').slice(0, 2).join('.') === THOR_UNPINNED_LINE && THOR_MAYA_DEPOSIT.has(selector)
    && knownDepositRouter(to.toLowerCase(), chainId) && !thor714Confirms(data, chainId, selector)
}

// Display-only: THORChain's Base and BSC routers decode for the overlay on
// every firmware; whether it is native is decided by the tables above. Each is
// the router thornode publishes for that chain (GET /thorchain/inbound_addresses)
// and has code on chain (eth_getCode, 2026-10-29).
const THOR_ROUTER_DECODE_BY_CHAIN: Record<number, string> = {
  ...THOR_ROUTER_BY_CHAIN,
  56: ADDR.THOR_ROUTER_BSC,
  8453: ADDR.THOR_ROUTER_AVAX,
}

// 0x Exchange Proxy chains — mirrors zx_isExchangeProxyChain in firmware
// ethereum_contracts.c (Optimism deliberately absent: different proxy there).
const ZX_EXCHANGE_PROXY_CHAINS = new Set([1, 56, 137, 8453, 42161, 43114])

// selector → the ONE (contract, chains) the firmware pins that selector to.
const FIRMWARE_PINNED: Record<string, { to: string; chains: Set<number> }> = {
  '0xd9627aa4': { to: ADDR.ZX_EXCHANGE_PROXY, chains: ZX_EXCHANGE_PROXY_CHAINS }, // sellToUniswap (0x)
  '0xf305d719': { to: ADDR.UNISWAP_V2_ROUTER, chains: new Set([1]) },             // addLiquidityETH
  '0x02751cec': { to: ADDR.UNISWAP_V2_ROUTER, chains: new Set([1]) },             // removeLiquidityETH
  '0xfea7c53f': { to: ADDR.SALARY_PROXY, chains: new Set([1]) },                  // withdrawFromSalary
}
// THOR/Maya share both deposit selectors — accept either router for either.
const THOR_MAYA_DEPOSIT = new Set(['0x1fece7b4', '0x44bc937b'])

/** ERC-20 transfer/approve the firmware renders natively (standard 68-byte). */
const ERC20_NATIVE = new Set(['0xa9059cbb', '0x095ea7b3'])

/** (chainId:address) of every token in the firmware's built-in table —
 *  generated from the firmware build (scripts/gen-firmware-token-table.ts).
 *  7.15.x: the `fill` profile, 418 entries on several chains. Older known
 *  versions keep using it, as before. */
const FIRMWARE_TOKENS: ReadonlySet<string> = new Set((firmwareTokenTable as { tokens: string[] }).tokens)
/** 7.16.0 builds with `--profile priority-only` (D-014): 153 mainnet entries,
 *  a subset of the above. Everything else is AdvancedMode or a certified schema. */
const FIRMWARE_TOKENS_716: ReadonlySet<string> = new Set((firmwareTokenTable716 as { tokens: string[] }).tokens)
const PRIORITY_ONLY_TOKENS_MIN_FW = '7.16.0'
/** 7.17 (fork alpha 7d6743275) builds both lists with `--profile priority-only`:
 *  50 mainnet entries, a subset of the 7.16 table (no WETH, WBTC, UNI, ...). */
const FIRMWARE_TOKENS_717: ReadonlySet<string> = new Set((firmwareTokenTable717 as { tokens: string[] }).tokens)
const PRIORITY_ONLY_BOTH_LISTS_MIN_FW = '7.17.0'

/** Firmware ethereum_contractHandled only claims calldata that fits the first
 *  1024-byte chunk (data_total == data_initial_chunk.size). */
const FIRMWARE_INITIAL_CHUNK_BYTES = 1024

/** True iff (chainId, token) is in this firmware's built-in token table.
 *  Unknown version = the smallest (7.17) table: over-warning is recoverable,
 *  predicting a clear-sign the device refuses is a dead "Blocked". */
export function firmwareKnowsToken(chainId: number | undefined, token: string | undefined, firmwareVersion?: string): boolean {
  const table = !firmwareVersion || versionCompare(firmwareVersion, PRIORITY_ONLY_BOTH_LISTS_MIN_FW) >= 0 ? FIRMWARE_TOKENS_717
    : versionCompare(firmwareVersion, PRIORITY_ONLY_TOKENS_MIN_FW) >= 0 ? FIRMWARE_TOKENS_716 : FIRMWARE_TOKENS
  return chainId != null && !!token && table.has(`${chainId}:${token.toLowerCase()}`)
}

/** ethereum_valueIsZero: no value is zero; a value Desktop cannot read is not. */
function valueIsZero(value: unknown): boolean {
  return value == null || /^(0x)?0*$/i.test(String(value).trim())
}

/** ABI head word `i` after the selector, 64 hex chars. */
const abiWord = (data: string, i: number) => data.slice(10 + i * 64, 10 + (i + 1) * 64)
const cleanAddressWord = (w: string) => /^0{24}[0-9a-f]{40}$/.test(w)
/** tokenByChainAddress also resolves 0xeeee…ee, but only on Ethereum mainnet. */
const ETH_SENTINEL = `0x${'e'.repeat(40)}`
const firmwareResolvesToken = (chainId: number, token: string, firmwareVersion?: string) =>
  (chainId === 1 && token === ETH_SENTINEL) || firmwareKnowsToken(chainId, token, firmwareVersion)

/** zx_isZxSwap claims sellToUniswap only when zxswap_resolveBothTokens can
 *  name every token: canonical 0x80 offset, 2 or 3 tokens, clean words, and
 *  each token in this chain's table. Base, Arbitrum and Avalanche have none. */
function zxSellToUniswapShown(data: string, chainId: number, firmwareVersion?: string): boolean {
  if (abiWord(data, 0) !== '80'.padStart(64, '0') || !/^0{63}[01]$/.test(abiWord(data, 3))) return false
  const count = /^0{63}[23]$/.test(abiWord(data, 4)) ? Number(abiWord(data, 4).slice(-1)) : 0
  if (count === 0 || (data.length - 2) / 2 < 4 + (5 + count) * 32) return false
  for (let i = 0; i < count; i++) {
    const w = abiWord(data, 5 + i)
    if (!cleanAddressWord(w) || !firmwareResolvesToken(chainId, `0x${w.slice(24)}`, firmwareVersion)) return false
  }
  return true
}

/** liquidity_shape_is_clear_signable: exactly 196 bytes, clean token and
 *  recipient words, a u64 deadline, a token in the table, and no value on
 *  removeLiquidityETH. */
function uniV2LiquidityShown(selector: string, data: string, value: unknown, firmwareVersion?: string): boolean {
  if ((data.length - 2) / 2 !== 4 + 6 * 32) return false
  const token = abiWord(data, 0)
  if (!cleanAddressWord(token) || !cleanAddressWord(abiWord(data, 4)) || !/^0{48}/.test(abiWord(data, 5))) return false
  if (!firmwareResolvesToken(1, `0x${token.slice(24)}`, firmwareVersion)) return false
  return selector !== '0x02751cec' || valueIsZero(value)
}

/**
 * True iff the device clear-signs this tx natively (no AdvancedMode, no
 * signed blob). Mirrors firmware `ethereum_contractHandled` + the standard
 * ERC-20 transfer/approve path in ethereum.c. Contract-address AND chain
 * pinning matter: the same selector to a DIFFERENT address, or the same
 * address on a chain the firmware does not list, is NOT clear-signed.
 * `value` is the tx's native value: the ERC-20 screens need it to be zero.
 */
/** The token and NFT calls capability-33 firmware states in full for any
 *  contract (ethereum.c: unknown-token review and ethereumFormatTokenCallReview):
 *  exact ABI length and clean address words. */
const STANDARD_TOKEN_CALL = /^0x(?:(?:a9059cbb|095ea7b3|39509351|a457c2d7)0{24}[0-9a-f]{40}[0-9a-f]{64}|a22cb4650{24}[0-9a-f]{40}0{63}[01]|(?:23b872dd|42842e0e)(?:0{24}[0-9a-f]{40}){2}[0-9a-f]{64})$/i

export function firmwareClearSigns(to?: string, data?: string, chainId?: number, firmwareVersion?: string, value?: unknown, capabilities?: readonly number[]): boolean {
  if (!to || !data || data.length < 10) return false
  if (confirmsUnverifiedTx(capabilities) && valueIsZero(value) && STANDARD_TOKEN_CALL.test(data)) return true
  const selector = data.slice(0, 10).toLowerCase()
  const dest = to.toLowerCase()

  // Standard ERC-20 transfer/approve: 4-byte selector + 2 32-byte words = 68B,
  // and only for a token the firmware's table knows ON THIS CHAIN — anything
  // else is UnknownToken, which the device gates on AdvancedMode. With value
  // attached the firmware does not treat it as a token call at all.
  if (ERC20_NATIVE.has(selector) && (data.length - 2) === 136) {
    return valueIsZero(value) && firmwareKnowsToken(chainId, dest, firmwareVersion)
  }

  if ((data.length - 2) / 2 > FIRMWARE_INITIAL_CHUNK_BYTES) return false

  if (THOR_MAYA_DEPOSIT.has(selector)) {
    // The firmware binds both protocols' router pins to an explicit chainId.
    // Unknown version = the older, smaller list: over-warning is recoverable,
    // predicting a clear-sign the device refuses is a dead "Blocked".
    const line = firmwareVersion?.split('.').slice(0, 2).join('.')
    if (line === THOR_UNPINNED_LINE) return knownDepositRouter(dest, chainId) && thor714Confirms(data, chainId, selector)
    const pinTable = !!firmwareVersion && versionCompare(firmwareVersion, THOR_ROUTER_PINS_MIN_FW) >= 0
    const thorRouters = pinTable ? THOR_ROUTER_BY_CHAIN_715 : THOR_ROUTER_BY_CHAIN
    const mayaRouters = pinTable ? MAYA_ROUTER_BY_CHAIN_715 : MAYA_ROUTER_BY_CHAIN_LEGACY
    return chainId != null && (dest === thorRouters[chainId] || dest === mayaRouters[chainId])
  }
  const pinned = FIRMWARE_PINNED[selector]
  if (pinned == null || dest !== pinned.to || chainId == null || !pinned.chains.has(chainId)) return false
  // The 0x and liquidity decoders refuse what they cannot name. The 7.15
  // checks apply to every version: stricter only over-warns.
  if (selector === '0xd9627aa4') return zxSellToUniswapShown(data.toLowerCase(), chainId, firmwareVersion)
  if (selector === '0xf305d719' || selector === '0x02751cec') {
    return uniV2LiquidityShown(selector, data.toLowerCase(), value, firmwareVersion)
  }
  return true
  // ponytail: MakerDAO (address+param gated, rare) and the 0x approve-to-LP-pair
  // path intentionally omitted → those over-warn as blind. Add if a flow shows up.
}

// ── Main decode function ─────────────────────────────────────────────────

export async function decodeCalldata(
  contractAddress: string,
  data: string,
  _chainId?: number,
  /** The transaction's native value, so a payable call can state its amount. */
  value?: unknown,
): Promise<CalldataDecodedInfo | null> {
  // Skip if no calldata or just a bare transfer (no data)
  if (!data || data === '0x' || data.length < 10) return null

  const selector = data.slice(0, 10).toLowerCase()

  // Deposit selectors are shared by THORChain and Mayachain. Protocol identity
  // comes from the destination router, never from the selector or memo text.
  if (THOR_MAYA_DEPOSIT.has(selector)) {
    const dest = contractAddress.toLowerCase()
    const thor = _chainId != null && THOR_ROUTER_DECODE_BY_CHAIN[_chainId] === dest
    const maya = (_chainId === 1 && (dest === ADDR.MAYA_ROUTER || dest === ADDR.MAYA_ROUTER_V4))
      || (_chainId === 42161 && dest === ADDR.MAYA_ROUTER_ARB) // mayanode's ARB router (GET /mayachain/inbound_addresses)
    const protocol = thor ? 'THORChain' : maya ? 'Mayachain' : null
    const fields = protocol ? thorDepositFields(data, _chainId, protocol) : null
    if (protocol && fields) return {
      dappName: protocol, contractName: contractAddress,
      method: `Deposit (${protocol})`, selector, fields, source: 'local',
    }
    return { dappName: 'Unknown', contractName: contractAddress,
      method: `Unknown (${selector})`, selector, fields: [], source: 'none' }
  }

  // Across SpokePool depositV3: only to a pinned pool on this chain, only a
  // canonical encoding. Display only — the device still blind-signs it.
  const across = decodeAcrossDepositV3(contractAddress, data, _chainId)
  if (across) {
    const v = acrossDepositView(across)
    const fields: CalldataDecodedField[] = [
      { name: 'Action', type: 'string', value: `Across bridge deposit: ${across.pool.chain} → ${v.destination}`, format: 'raw' },
      { name: 'You send', type: 'uint256', value: `${v.sent} on ${across.pool.chain}`, format: 'amount' },
      { name: 'Recipient gets', type: 'uint256', value: `${v.received} on ${v.destination}`, format: 'amount' },
      { name: 'Recipient', type: 'address', value: across.recipient, format: 'address' },
      { name: 'Refund to (depositor)', type: 'address', value: across.depositor, format: 'address' },
      ...(v.fee ? [{ name: 'Bridge fee', type: 'uint256', value: v.fee, format: 'amount' as const }] : []),
      { name: 'Fill deadline', type: 'uint32', value: v.fillDeadline, format: 'raw' },
      { name: 'Exclusive relayer', type: 'address', value: v.exclusiveRelayer, format: 'raw' },
      { name: 'Message to recipient', type: 'bytes', value: across.message === '0x' ? 'None' : `${(across.message.length - 2) / 2} bytes: ${across.message}`, format: 'hex' },
      ...(v.integratorTag ? [{ name: 'Trailing bytes', type: 'bytes', value: v.integratorTag, format: 'hex' as const }] : []),
      { name: 'SpokePool', type: 'address', value: `${across.pool.address} (Across, ${across.pool.chain})`, format: 'raw' },
    ]
    return {
      dappName: 'Across', contractName: 'Across SpokePool', method: 'Bridge deposit (depositV3)',
      selector, functionType: 'bridge', fields, source: 'local',
    }
  }

  // Relay Depository deposit (in-app Relay swaps/bridges): only at the
  // depository on a checked chain, only the exact ABI width. Display only:
  // whether the device clear-signs it is decided by firmwareClearSigns and
  // the certified catalog, never by this decode.
  const relay = decodeRelayDeposit(contractAddress, data, _chainId)
  if (relay) {
    const token = relay.token ? REVIEWED_EVM_TOKENS[`${relay.chainId}:${relay.token}`] : undefined
    const sent = relay.kind === 'native'
      ? (value === undefined ? null : evmNativeValue(value, relay.chainId)) ?? 'the native coin sent with this call (msg.value)'
      : token ? `${tokenUnits(relay.amount!, token.decimals)} ${token.symbol}` : `${relay.amount} base units of token ${relay.token}`
    const fields: CalldataDecodedField[] = [
      { name: 'Action', type: 'string', value: `Relay deposit on ${relay.chain}: ${sent}`, format: 'raw' },
      { name: 'You send', type: 'uint256', value: sent, format: 'amount' },
      ...(relay.token ? [{ name: 'Token', type: 'address', value: `${relay.token}${token ? ` (${token.symbol})` : ''}`, format: 'address' as const }] : []),
      { name: 'Credited to (depositor)', type: 'address', value: isZeroAddress(relay.depositor) ? 'the signing account (address(0))' : relay.depositor, format: 'address' },
      { name: 'Relay order id', type: 'bytes32', value: relay.id, format: 'hex' },
      { name: 'Destination', type: 'string', value: "Set by Relay's off-chain order (your quote); not in this call", format: 'raw' },
      { name: 'Depository', type: 'address', value: `${RELAY_DEPOSITORY} (Relay Depository, ${relay.chain})`, format: 'raw' },
      ...(relay.token && !token ? [{ name: 'Token warning', type: 'string', value: `Token ${relay.token} is not on KeepKey's reviewed list`, format: 'raw' as const }] : []),
    ]
    return {
      dappName: 'Relay', contractName: 'Relay Depository',
      method: relay.kind === 'native' ? 'Relay deposit (depositNative)' : 'Relay deposit (depositErc20)',
      selector, functionType: 'bridge', fields, source: 'local',
    }
  }

  // 0x Settler, CoW EthFlow and Relay Router swaps (swap-decoders): pinned
  // contracts only, every step decoded, else null. Display only, like Relay above.
  const swap = decodeSwapCall(contractAddress, data, _chainId, value)
  if (swap) return swap

  // Tier 1: Local decoders (offline, instant)
  for (const decoder of LOCAL_DECODERS) {
    if (selector === decoder.selector && data.length >= 10) {
      // Derive dApp name from method — DeFi protocols get their own name
      const method = decoder.method
      let dappName = 'ERC-20'
      if (method.includes('Uniswap') || method.includes('Universal Router')) dappName = 'Uniswap'
      else if (method.includes('1inch')) dappName = '1inch'
      else if (method.includes('THORChain')) dappName = 'THORChain'
      else if (method.includes('Wrap') || method.includes('Unwrap')) dappName = 'WETH'
      else if (method.includes('NFT')) dappName = 'NFT'

      const fields = decoder.decode(data, _chainId)
      if (!fields) break
      return {
        dappName,
        contractName: contractAddress,
        method: decoder.method,
        selector,
        fields,
        source: 'local',
      }
    }
  }

  // Tier 2: Unknown — return selector only
  return {
    dappName: 'Unknown',
    contractName: contractAddress,
    method: `Unknown (${selector})`,
    selector,
    fields: [],
    source: 'none',
  }
}
