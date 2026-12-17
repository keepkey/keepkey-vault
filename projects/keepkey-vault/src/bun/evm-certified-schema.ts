import { createHash } from 'node:crypto'
import { utils as ethersUtils } from 'ethers'

import { secp256k1 } from '@noble/curves/secp256k1'
import {
  CLEARSIGN_SCOPE_ETHEREUM,
  delegateFingerprint,
  deviceClearSignRoot,
  inspectAlphaCertificate,
  type AlphaCertificateBody,
} from './clearsign-alpha-ceremony'
import { UR_V4_ROUTERS } from './uniswap-ur'
import { REVIEWED_EVM_TOKENS, REVIEWED_SWAP_TOKENS } from '../shared/reviewed-evm-tokens'
import { evmNativeValue } from '../shared/evmFeePreview'
import type { CalldataDecodedInfo } from '../shared/types'
import signedFlatEvmEntries from './certified-evm-flat-entries.json'

export const CERTIFIED_METADATA_VERSION = 0x03
export const CERTIFIED_METADATA_KEY_ID = 0x80

export const EVM_ARG_ADDRESS = 1
export const EVM_ARG_AMOUNT = 2
export const EVM_ARG_BYTES = 3
export const EVM_ARG_TOKEN_AMOUNT = 5
/** v0x02/v0x05: 20 expected bytes follow the format byte. The schema applies
 * only when that calldata word is 12 zero bytes + exactly this address. */
export const EVM_ARG_ADDRESS_PINNED = 6
export const EVM_DECODER_PORTALS_NATIVE_ORDER_V1 = 1
export const EVM_DECODER_ACROSS_ARBITRUM_WETH_TO_ETHEREUM_V1 = 2

export interface EvmSchemaArg {
  name: string
  format: number
  decimals?: number
  symbol?: string
  /** v0x05: ROLE_* (1-5) on amounts, 0 otherwise. */
  role?: number
  /** EVM_ARG_ADDRESS_PINNED only: the one address this word may hold. */
  pinned?: string
}

/** v0x05 roles, numbered as Solana KKSOLSC1 v3. */
export const ROLE_SPEND_MAX = 1
export const ROLE_RECEIVE_MIN = 2
export const ROLE_SPEND_EXACT = 3
export const ROLE_RECEIVE_EXACT = 4
export const ROLE_CAP = 5
/** EVM only (firmware METADATA_ROLE_ALLOWANCE): an allowance another party may draw on. */
export const ROLE_ALLOWANCE = 6

/** Human-readable review (SRS-7.16 §3.7): firmware fills every value. */
export interface EvmIntent {
  title: string
  /** `{n}` = arg n, `{v}` = msg.value; <=96 chars. */
  template: string
  /** ROLE_SPEND_EXACT / ROLE_SPEND_MAX when msg.value moves; else 0. */
  valueRole: number
}

export interface EvmSchemaSpec {
  chainId: number
  contract: string
  selector: string
  method: string
  args: EvmSchemaArg[]
  /** Fixed v2 schemas account for every byte exactly. */
  expectedCalldataLength?: number
  /** v4 schemas select a reviewed firmware decoder for dynamic calldata. */
  decoder?: number
  minimumCalldataLength?: number
  maximumCalldataLength?: number
  displayFields?: string[]
  protocol?: string
  maintainedBy?: string
  action?: string
  provenance?: Record<string, string>
  intent?: EvmIntent
  /** An upgradeable proxy's audited deployment (contract + implementation).
   * The signed description is attached only while the live deployment still
   * matches it (clearsign-review deploymentMismatch). */
  deployment?: Array<{ role: string; address: string; codeHash: string }>
}

/** Relay Depository: one CREATE2 address on every chain (checked on chain
 * 2026-10-05; see shared/relayDeposit.ts). */
export const RELAY_DEPOSITORY_ADDRESS = '0x4cd00e387622c35bddb9b4c962c136462338bc31'
export const RELAY_DEPOSIT_NATIVE_SELECTOR = '0x49290c1c'
export const RELAY_DEPOSIT_ERC20_SELECTOR = '0xe8017952'
const RELAY_PROVENANCE = {
  protocol: 'https://docs.relay.link/references/protocol/contracts/evm-depository',
  deployment: 'https://basescan.org/address/0x4cD00E387622C35bDDB9b4c962C136462338BC31',
}
const RELAY_TEMPLATE_TAIL = 'through Relay for {0}; delivery is by Relay'

function relayNativeEntries(chainIds: number[]): Record<string, EvmSchemaSpec> {
  return Object.fromEntries(chainIds.map((chainId): [string, EvmSchemaSpec] => [`${chainId}:${RELAY_DEPOSITORY_ADDRESS}:${RELAY_DEPOSIT_NATIVE_SELECTOR}`, {
    chainId,
    contract: RELAY_DEPOSITORY_ADDRESS,
    selector: RELAY_DEPOSIT_NATIVE_SELECTOR,
    method: 'depositNative',
    args: [
      { name: 'depositor', format: EVM_ARG_ADDRESS },
      { name: 'orderId', format: EVM_ARG_BYTES },
    ],
    expectedCalldataLength: 68,
    protocol: 'Relay',
    maintainedBy: 'Relay',
    action: 'Deposit the native coin for a Relay cross-chain order',
    provenance: RELAY_PROVENANCE,
    intent: { title: 'Relay', template: `Bridge {v} ${RELAY_TEMPLATE_TAIL}`, valueRole: ROLE_SPEND_EXACT },
  }]))
}

/**
 * Relay depositErc20(depositor, token, amount, orderId) of a reviewed token:
 * one entry per (chain, token), selected by the calldata's token word, which
 * the entry pins (format 6) so the symbol and decimals on the amount are that
 * token's. The device applies it only to exactly 132 bytes whose token word
 * is that address; anything else stays on the blind path.
 */
export function findRelayErc20DepositSchema(
  chainId: number,
  contract: string,
  selector: string,
  calldataLength: number,
  token?: string,
): EvmSchemaSpec | undefined {
  if (contract.toLowerCase() !== RELAY_DEPOSITORY_ADDRESS || selector !== RELAY_DEPOSIT_ERC20_SELECTOR || calldataLength !== 132 || !token) return undefined
  const address = token.toLowerCase()
  const identity = REVIEWED_EVM_TOKENS[`${chainId}:${address}`]
  if (!identity) return undefined
  return {
    chainId,
    contract: RELAY_DEPOSITORY_ADDRESS,
    selector: RELAY_DEPOSIT_ERC20_SELECTOR,
    method: 'depositErc20',
    args: [
      { name: 'depositor', format: EVM_ARG_ADDRESS },
      { name: 'token', format: EVM_ARG_ADDRESS_PINNED, pinned: address },
      { name: 'amount', format: EVM_ARG_TOKEN_AMOUNT, symbol: identity.symbol, decimals: identity.decimals, role: ROLE_SPEND_EXACT },
      { name: 'orderId', format: EVM_ARG_BYTES },
    ],
    expectedCalldataLength: 132,
    protocol: 'Relay',
    maintainedBy: 'Relay',
    action: `Deposit ${identity.symbol} for a Relay cross-chain order`,
    provenance: RELAY_PROVENANCE,
    intent: { title: 'Relay', template: `Bridge {2} ${RELAY_TEMPLATE_TAIL}`, valueRole: 0 },
  }
}

/** Every reviewed-token depositErc20 entry (the worker's catalog listing). */
export function relayErc20DepositEntries(): EvmSchemaSpec[] {
  return Object.keys(REVIEWED_EVM_TOKENS).map((key) => {
    const [chainId, token] = key.split(':')
    return findRelayErc20DepositSchema(Number(chainId), RELAY_DEPOSITORY_ADDRESS, RELAY_DEPOSIT_ERC20_SELECTOR, 132, token)!
  })
}

/** OpolisPay v3 on Ethereum (github.com/opolis/crypto-payroll-contracts
 * README "Mainnetv3"; Sourcify exact match). payPayroll(token, amount,
 * payrollId) pulls `amount` of a whitelisted token from the caller into the
 * contract. Its whole whitelist (supportedTokens), with symbol() and
 * decimals() as read on chain 2026-10-29; Ethereum has no REVIEWED_EVM_TOKENS. */
export const OPOLIS_PAY_ADDRESS = '0x22a8fe0109b5457ae5c9e916838e807dd8b0a5b6'
export const OPOLIS_PAY_PAYROLL_SELECTOR = '0x02d5f05f'
export const OPOLIS_MEMBER_STAKE_SELECTOR = '0xae12f971'
export const OPOLIS_SOURCE = 'https://github.com/Opolis/crypto-payroll-contracts/blob/main/contracts/OpolisPay.sol'
const OPOLIS_PAY_TOKENS: Record<string, { symbol: string; decimals: number }> = {
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { symbol: 'USDC', decimals: 6 },
  '0x6b175474e89094c44da98b954eedeac495271d0f': { symbol: 'DAI', decimals: 18 },
  '0xdac17f958d2ee523a2206206994597c13d831ec7': { symbol: 'USDT', decimals: 6 },
}

/** One entry per token, selected and pinned by the token word, like Relay
 * depositErc20. The payroll id is shown as its 32 calldata bytes. */
export function findOpolisPayrollSchema(
  chainId: number,
  contract: string,
  selector: string,
  calldataLength: number,
  token?: string,
): EvmSchemaSpec | undefined {
  if (chainId !== 1 || contract.toLowerCase() !== OPOLIS_PAY_ADDRESS || selector !== OPOLIS_PAY_PAYROLL_SELECTOR || calldataLength !== 100 || !token) return undefined
  const address = token.toLowerCase()
  const identity = Object.prototype.hasOwnProperty.call(OPOLIS_PAY_TOKENS, address) && OPOLIS_PAY_TOKENS[address]
  if (!identity) return undefined
  return {
    chainId: 1,
    contract: OPOLIS_PAY_ADDRESS,
    selector: OPOLIS_PAY_PAYROLL_SELECTOR,
    method: 'payPayroll',
    args: [
      { name: 'token', format: EVM_ARG_ADDRESS_PINNED, pinned: address },
      { name: 'amount', format: EVM_ARG_TOKEN_AMOUNT, symbol: identity.symbol, decimals: identity.decimals, role: ROLE_SPEND_EXACT },
      { name: 'payrollId', format: EVM_ARG_BYTES },
    ],
    expectedCalldataLength: 100,
    protocol: 'Opolis',
    maintainedBy: 'Opolis',
    action: `Pay an Opolis payroll invoice in ${identity.symbol}`,
    provenance: {
      protocol: 'https://github.com/opolis/crypto-payroll-contracts',
      verifiedContract: 'https://repo.sourcify.dev/contracts/full_match/1/0x22a8fe0109b5457aE5C9E916838e807dd8B0A5B6/',
    },
    intent: { title: 'Opolis Payroll', template: 'Pay {1} to the Opolis payroll contract', valueRole: 0 },
  }
}

export function opolisPayrollEntries(): EvmSchemaSpec[] {
  return Object.keys(OPOLIS_PAY_TOKENS).map((token) => findOpolisPayrollSchema(1, OPOLIS_PAY_ADDRESS, OPOLIS_PAY_PAYROLL_SELECTOR, 100, token)!)
}

/** ERC-20 staking uses the same argument types as payroll, but the third
 * word names a member. Native staking has different value semantics and is
 * deliberately outside these token-bound descriptions. */
export function findOpolisStakeSchema(chainId: number, contract: string, selector: string,
  calldataLength: number, token?: string): EvmSchemaSpec | undefined {
  if (selector !== OPOLIS_MEMBER_STAKE_SELECTOR) return undefined
  const profile = findOpolisPayrollSchema(chainId, contract, OPOLIS_PAY_PAYROLL_SELECTOR, calldataLength, token)
  if (!profile) return undefined
  return {
    ...profile, selector, method: 'memberStake',
    args: [profile.args[0], profile.args[1], { name: 'memberId', format: EVM_ARG_BYTES }],
    action: `Stake ${profile.args[1].symbol} for an Opolis member`,
    intent: { title: 'Opolis Staking', template: 'Stake {1} for an Opolis member', valueRole: 0 },
  }
}

export function findOpolisApprovalSchema(chainId: number, contract: string, selector: string,
  calldataLength: number, spender?: string): EvmSchemaSpec | undefined {
  if (chainId !== 1 || selector !== ERC20_APPROVE || calldataLength !== 68 ||
    spender?.toLowerCase() !== OPOLIS_PAY_ADDRESS) return undefined
  const address = contract.toLowerCase()
  const token = Object.prototype.hasOwnProperty.call(OPOLIS_PAY_TOKENS, address) && OPOLIS_PAY_TOKENS[address]
  if (!token) return undefined
  return {
    chainId, contract: address, selector, expectedCalldataLength: 68, method: 'approve',
    args: [
      { name: 'Spender', format: EVM_ARG_ADDRESS_PINNED, pinned: OPOLIS_PAY_ADDRESS },
      { name: 'Allowance', format: EVM_ARG_TOKEN_AMOUNT, symbol: token.symbol, decimals: token.decimals, role: ROLE_ALLOWANCE },
    ],
    protocol: 'Opolis', maintainedBy: 'Opolis',
    action: `Approve an Opolis Pay allowance in ${token.symbol}`,
    provenance: { protocol: OPOLIS_SOURCE, spender: OPOLIS_PAY_ADDRESS },
    intent: { title: 'Opolis Approval', template: 'Allow Opolis Pay to spend up to {1}', valueRole: 0 },
  }
}

export function opolisEntries(): EvmSchemaSpec[] {
  const tokens = Object.keys(OPOLIS_PAY_TOKENS)
  return [...opolisPayrollEntries(),
    ...tokens.map(t => findOpolisStakeSchema(1, OPOLIS_PAY_ADDRESS, OPOLIS_MEMBER_STAKE_SELECTOR, 100, t)!),
    ...tokens.map(t => findOpolisApprovalSchema(1, t, ERC20_APPROVE, 68, OPOLIS_PAY_ADDRESS)!)]
}

/** True for this contract's two token methods, or an approval to it.
 * Check the entire call before attaching any token-bound description. */
export function isOpolisTarget(chainId: number | undefined, to: string | undefined, data: string | undefined) {
  const bytes = data?.toLowerCase().replace(/^0x/, '') ?? ''
  if (chainId !== 1) return false
  if (to?.toLowerCase() === OPOLIS_PAY_ADDRESS) {
    return [OPOLIS_PAY_PAYROLL_SELECTOR, OPOLIS_MEMBER_STAKE_SELECTOR].includes('0x' + bytes.slice(0, 8))
  }
  return '0x' + bytes.slice(0, 8) === ERC20_APPROVE && '0x' + bytes.slice(32, 72) === OPOLIS_PAY_ADDRESS
}

export function describeOpolisCall(chainId: number | undefined, to: string | undefined, data: string | undefined,
  value?: unknown): CalldataDecodedInfo | undefined {
  if (!isOpolisTarget(chainId, to, data) || !to || !data || !/^(?:0x0*|0+)$/.test(String(value ?? '0').toLowerCase())) return
  const spec = findCertifiedEvmSchemaSpec(chainId, to, data)
  if (spec?.protocol !== 'Opolis') return
  const bytes = data.replace(/^0x/i, '')
  const amount = BigInt('0x' + bytes.slice(72, 136))
  const approval = spec.method === 'approve'
  const word = spec.args[1]
  const display = (approval && amount === MAX_UINT256 ? 'UNLIMITED' :
    ethersUtils.formatUnits(amount, word.decimals).replace(/\.0$/, '')) + ' ' + word.symbol
  const fields: CalldataDecodedInfo['fields'] = [
    { name: 'Summary', type: 'string', value: spec.intent!.template.replace('{1}', display), format: 'raw' },
    { name: approval ? 'Spender' : 'Token', type: 'address', format: 'address', value: ethersUtils.getAddress(spec.args[0].pinned!) },
    { name: approval ? 'Allowance' : 'Amount', type: 'uint256', format: 'amount', value: display },
  ]
  if (!approval) fields.push({ name: spec.method === 'memberStake' ? 'Member ID' : 'Payroll ID',
    type: 'uint256', format: 'raw', value: BigInt('0x' + bytes.slice(136)).toString() })
  return { source: 'local', dappName: 'Opolis', contractName: approval ? word.symbol! : 'Opolis Pay',
    method: spec.method, selector: spec.selector, fields }
}

/** Venice Staking (sVVV) on Base: ERC-1967 proxy named by
 * docs.venice.ai ("Venice Staking Smart Contract"), implementation StakingV2
 * 0xe37a7920dbc11253ac6d031c29f592f71b348dca (Sourcify exact match). */
const VENICE_STAKING = '0x321b7ff75154472b18edb199033ff4d116f340ff'
const VENICE_PROVENANCE = {
  protocol: 'https://docs.venice.ai/llms-full.txt',
  implementation: 'https://repo.sourcify.dev/contracts/full_match/8453/0xe37A7920dbc11253ac6d031C29f592f71B348DCA/',
}

/** Of the seven batch 10-A contracts only Arbitrum WETH is a proxy: an EIP-1967
 * TransparentUpgradeableProxy whose implementation is aeWETH (Sourcify match).
 * The others have no EIP-1967 implementation or beacon (clearsign-coverage-20261209
 * chain-raw.json). Code hashes from that rig's onchain-evidence.json, re-measured
 * 2026-12-10 with snapshotEvmIdentities. */
const PINNED_FLAT_DEPLOYMENTS: Record<string, NonNullable<EvmSchemaSpec['deployment']>> = {
  '42161:0x82af49447d8a07e3bd95bd0d56f35241523fbab1': [
    { role: 'contract', address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1',
      codeHash: '0x2d240bb4510ed1acfeaba905eb4bcc4524d63c8ae66e48fcccac55ea714db7a7' },
    { role: 'implementation', address: '0x8b194beae1d3e0788a1a35173978001acdfba668',
      codeHash: '0x0d1c20f9ed551efe8f402bc9aa1a9b5058f925ec615284c5b4a7a4623c3b2dcd' },
  ],
}

/**
 * Flat 0x05 entries already signed by the issuer, read from their signed bytes
 * (certified-evm-flat-entries.json, entry_hex copied verbatim from the batch),
 * so the method, labels and template are exactly what the worker serves.
 * Batch 10-A: deposit() and withdraw(uint256) on the wrapped native token of
 * chains 10, 56, 137, 8453, 42161 (an upgradeable proxy, pinned above) and
 * 43114, and withdraw(uint256) on Ethereum WETH, whose deposit() is an ERC-7730
 * program (batch 4), not a flat entry.
 */
function signedFlatEntries(): Record<string, EvmSchemaSpec> {
  return Object.fromEntries(signedFlatEvmEntries.entries.map(({ entry_hex: hex }): [string, EvmSchemaSpec] => {
    const body = Buffer.from(hex, 'hex')
    const schema = readEvmSchemaBody(Uint8Array.from(body))
    if (!schema?.intent) throw new Error(`signed flat entry ${hex.slice(0, 58)} is not a 0x05 schema`)
    const spec: EvmSchemaSpec = {
      chainId: body.readUInt32BE(1),
      contract: `0x${body.subarray(5, 25).toString('hex')}`,
      selector: `0x${body.subarray(25, 29).toString('hex')}`,
      ...schema,
      expectedCalldataLength: 4 + 32 * schema.args.length,
      protocol: 'Wrapped native token',
      maintainedBy: 'KeepKey',
      action: schema.intent.title,
      provenance: { protocol: 'https://github.com/gnosis/canonical-weth' },
    }
    const deployment = PINNED_FLAT_DEPLOYMENTS[`${spec.chainId}:${spec.contract}`]
    if (deployment) spec.deployment = deployment
    return [`${spec.chainId}:${spec.contract}:${spec.selector}`, spec]
  }))
}

/**
 * The catalog id for a spec, shared by the worker and Vault. An approve
 * pinned to Permit2 ends ':permit2'; a Relay depositErc20 ends with its
 * pinned token address; anything else is chain:contract:selector.
 */
export function evmEntryId(spec: Pick<EvmSchemaSpec, 'chainId' | 'contract' | 'selector' | 'args'>): string {
  const pinned = spec.args.find((arg) => arg.format === EVM_ARG_ADDRESS_PINNED)?.pinned?.toLowerCase()
  const suffix = !pinned ? '' : pinned === PERMIT2_ADDRESS ? ':permit2' : `:${pinned}`
  return `eip155:${spec.chainId}:${spec.contract}:${spec.selector}${suffix}`
}

export const CERTIFIED_EVM_CATALOG: Record<string, EvmSchemaSpec> = {
  // Signed in the 2026-10-16 ceremony as a 0x02 body (no intent, no roles)
  // for any spender; the device gets exactly those bytes, so this entry
  // serializes to them and answers before the reviewed-token approve.
  // Signed in the 2026-10-16 ceremony as a 0x02 body (no intent).
  '1:0x4cd00e387622c35bddb9b4c962c136462338bc31:0x49290c1c': {
    chainId: 1,
    contract: '0x4cd00e387622c35bddb9b4c962c136462338bc31',
    selector: '0x49290c1c',
    method: 'bridgeDeposit',
    args: [
      { name: 'depositor', format: EVM_ARG_ADDRESS },
      { name: 'orderId', format: EVM_ARG_BYTES },
    ],
    expectedCalldataLength: 68,
  },
  // Relay Depository depositNative on Base and Arbitrum: the same contract
  // as the Ethereum entry above (whose method name, bridgeDeposit, predates
  // the ABI name and stays as signed), with an intent.
  ...relayNativeEntries([8453, 42161]),
  // claimAndStake(): stakes the caller's pending VVV rewards (needs a VVV
  // approval to the staking contract).
  [`8453:${VENICE_STAKING}:0xcb1a4fc0`]: {
    chainId: 8453,
    contract: VENICE_STAKING,
    selector: '0xcb1a4fc0',
    method: 'claimAndStake',
    args: [],
    expectedCalldataLength: 4,
    protocol: 'Venice',
    maintainedBy: 'Venice',
    action: 'Claim pending VVV staking rewards and stake them',
    provenance: VENICE_PROVENANCE,
    intent: { title: 'Venice Staking', template: 'Claim your pending VVV staking rewards and stake them', valueRole: 0 },
  },
  // initiateUnstake(amount): burns `amount` sVVV, pays pending rewards, and
  // starts the cooldown after which the VVV can be withdrawn.
  [`8453:${VENICE_STAKING}:0xae5ac921`]: {
    chainId: 8453,
    contract: VENICE_STAKING,
    selector: '0xae5ac921',
    method: 'initiateUnstake',
    args: [{ name: 'amount', format: EVM_ARG_TOKEN_AMOUNT, symbol: 'sVVV', decimals: 18, role: ROLE_SPEND_EXACT }],
    expectedCalldataLength: 36,
    protocol: 'Venice',
    maintainedBy: 'Venice',
    action: 'Start unstaking sVVV; the VVV can be withdrawn after the cooldown',
    provenance: VENICE_PROVENANCE,
    intent: { title: 'Venice Staking', template: 'Start unstaking {0}; pending VVV rewards are paid; withdraw the VVV after the cooldown', valueRole: 0 },
  },
  '1:0xbf5a7f3629fb325e2a8453d595ab103465f75e62:0xa2e42c65': {
    chainId: 1,
    contract: '0xbf5A7F3629fB325E2a8453D595AB103465F75E62',
    selector: '0xa2e42c65',
    method: 'Portals swap',
    args: [],
    decoder: EVM_DECODER_PORTALS_NATIVE_ORDER_V1,
    minimumCalldataLength: 452,
    maximumCalldataLength: 16_388,
    displayFields: ['Output token', 'Minimum output', 'Recipient', 'Native input amount'],
    protocol: 'Portals',
    maintainedBy: 'Portals',
    action: 'Swap native ETH through the Portals router',
    provenance: {
      protocol: 'https://docs.portals.fi/',
      verifiedContract: 'https://eth.blockscout.com/address/0xbf5A7F3629fB325E2a8453D595AB103465F75E62?tab=contract',
    },
  },
  '42161:0xe35e9842fceaca96570b734083f4a58e8f7c5f2a:0x7b939232': {
    chainId: 42161,
    contract: '0xe35e9842fceaCA96570B734083f4a58e8F7C5f2A',
    selector: '0x7b939232',
    method: 'Across bridge',
    args: [],
    decoder: EVM_DECODER_ACROSS_ARBITRUM_WETH_TO_ETHEREUM_V1,
    minimumCalldataLength: 420,
    maximumCalldataLength: 1024,
    displayFields: ['Recipient', 'Input', 'Output token', 'Minimum output', 'Destination chain', 'Exclusive relayer'],
    protocol: 'Across',
    maintainedBy: 'Across Protocol',
    action: 'Bridge native Arbitrum WETH to Ethereum WETH',
    provenance: {
      protocol: 'https://docs.across.to/reference/selected-contract-functions',
      deployment: 'https://github.com/across-protocol/contracts/blob/master/deployments/legacy-addresses.json',
      implementation: 'https://repo.sourcify.dev/contracts/full_match/42161/0xCfcDa84333431BCC9155F2368B8362f0D1dff8C9/',
    },
  },
  ...signedFlatEntries(),
}

// Reviewed ERC-20 deployments: shared with the webview's risk bar.
export { REVIEWED_EVM_TOKENS }

/** Uniswap Permit2: one CREATE2 address on every chain
 * (https://github.com/Uniswap/permit2). The approve spender in Uniswap's
 * swap flow; Universal Router then pulls tokens through it per signed permit. */
export const PERMIT2_ADDRESS = '0x000000000022d473030f116ddee9f6b43ac78ba3'
export const PERMIT2_PROVENANCE = 'https://github.com/Uniswap/permit2'

export const ERC20_APPROVE = '0x095ea7b3'
export const ERC20_TRANSFER = '0xa9059cbb'

/** Owner rule: WHO / WHAT / WHY / LIMIT. No digits outside placeholders, so
 * "Permit2" cannot be named in a template; the pinned address names it.
 * Permit2 is Uniswap's, but 1inch, 0x, CoW, Odos and others pull through it
 * too, so the words say it is shared rather than "the Uniswap" contract.
 * Changing this text changes the signed entry: a new signature (worker
 * deploy now, the offline ceremony under D-018) and a new screen review. */
export const PERMIT2_APPROVE_INTENT = {
  title: 'Shared approval',
  template: "Let Uniswap's shared approval contract, used by many apps, spend up to {1} for trades you sign",
}
export const GENERIC_APPROVE_INTENT = {
  title: 'Token approval',
  template: 'Allow {0} to spend up to {1}; only approve apps you trust',
}
export const TRANSFER_TEMPLATE = 'Send {1} to {0}'

/**
 * approve / transfer of a reviewed token: the fixed 68-byte ERC-20 shapes.
 * `spender` (approve only) selects the entry: Permit2 gets the pinned Uniswap
 * description, anything else (or absent) the generic one. It must be the
 * spender word of the calldata being signed: a pinned schema whose address
 * differs is refused by the device, not downgraded.
 */
export function findReviewedTokenSchema(
  chainId: number,
  contract: string,
  selector: string,
  calldataLength: number,
  spender?: string,
): EvmSchemaSpec | undefined {
  const address = contract.toLowerCase()
  const token = REVIEWED_EVM_TOKENS[`${chainId}:${address}`]
  if (!token || calldataLength !== 68) return undefined
  const common = { chainId, contract: address, selector, expectedCalldataLength: 68, protocol: 'ERC-20', maintainedBy: 'KeepKey' }
  const amount = (name: string, role: number): EvmSchemaArg =>
    ({ name, format: EVM_ARG_TOKEN_AMOUNT, symbol: token.symbol, decimals: token.decimals, role })
  if (selector === ERC20_APPROVE) {
    if (spender?.toLowerCase() === PERMIT2_ADDRESS) {
      return {
        ...common,
        method: 'approve',
        args: [
          { name: 'Spender', format: EVM_ARG_ADDRESS_PINNED, pinned: PERMIT2_ADDRESS },
          amount('Allowance', ROLE_ALLOWANCE),
        ],
        action: `Approve ${token.symbol} for Permit2 (Uniswap's shared approval contract)`,
        intent: { ...PERMIT2_APPROVE_INTENT, valueRole: 0 },
      }
    }
    return {
      ...common,
      method: 'approve',
      args: [{ name: 'Spender', format: EVM_ARG_ADDRESS }, amount('Allowance', ROLE_ALLOWANCE)],
      action: `Approve ${token.symbol} spending`,
      intent: { ...GENERIC_APPROVE_INTENT, valueRole: 0 },
    }
  }
  if (selector === ERC20_TRANSFER) {
    return {
      ...common,
      method: 'transfer',
      args: [{ name: 'Recipient', format: EVM_ARG_ADDRESS }, amount('Amount', ROLE_SPEND_EXACT)],
      action: `Send ${token.symbol}`,
      intent: { title: 'Token transfer', template: TRANSFER_TEMPLATE, valueRole: 0 },
    }
  }
  return undefined
}

export const EVM_NAME_RECORD_VERSION = 0x06

/** A vouched name for one address on one chain (firmware METADATA_VERSION_NAME).
 * The device shows it only beside that exact address; it describes nothing. */
export interface EvmNameRecord {
  chainId: number
  address: string
  name: string
  source: string
}

/** Uniswap Universal Router deployments, verbatim from Uniswap's own repo:
 * https://github.com/Uniswap/universal-router/tree/a9c574f6caf1d6f1b51facd3fe32dec7c4df392c/deploy-addresses
 * These are the Permit2 spenders in Uniswap's swap flow. */
export const UNIVERSAL_ROUTER_PROVENANCE =
  'https://github.com/Uniswap/universal-router/tree/a9c574f6caf1d6f1b51facd3fe32dec7c4df392c/deploy-addresses'
export const CERTIFIED_EVM_NAMES: EvmNameRecord[] = [
  { chainId: 1, address: OPOLIS_PAY_ADDRESS, name: 'Opolis Pay', source: OPOLIS_SOURCE },
  { chainId: 1, address: '0xef1c6e67703c7bd7107eed8303fbe6ec2554bf6b', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV1' },
  { chainId: 1, address: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV1_2_V2Support' },
  { chainId: 1, address: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2' },
  { chainId: 1, address: '0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2_1_1' },
  { chainId: 1, address: '0x23617e59a5925b2a4bf75d73ff6711cd0b29de85', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2_1_2' },
  { chainId: 42161, address: '0x4c60051384bd2d3c01bfc845cf5f4b44bcbe9de5', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV1' },
  { chainId: 42161, address: '0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV1_2_NoV2Support' },
  { chainId: 42161, address: '0x5e325eda8064b456f4781070c0738d849c824258', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV1_2_V2Support' },
  { chainId: 42161, address: '0xa51afafe0263b40edaef0df8781ea9aa03e381a3', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV2' },
  { chainId: 42161, address: '0x8b844f885672f333bc0042cb669255f93a4c1e6b', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV2_1_1' },
  { chainId: 42161, address: '0x2d01411773c8c24805306e89a41f7855c3c4fe65', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV2_1_2' },
  { chainId: 56, address: '0x5dc88340e1c5c6366864ee415d6034cadd1a9897', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV1' },
  { chainId: 56, address: '0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV1_2_NoV2Support' },
  { chainId: 56, address: '0x4dae2f939acf50408e13d58534ff8c2776d45265', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV1_2_V2Support' },
  { chainId: 56, address: '0x1906c1d672b88cd1b9ac7593301ca990f94eae07', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV2' },
  { chainId: 56, address: '0x8b844f885672f333bc0042cb669255f93a4c1e6b', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV2_1_1' },
  { chainId: 56, address: '0xdc264714f68d84cf29bc605589405e78bdbe7c9f', name: 'Uniswap Universal Router', source: 'bsc.json UniversalRouterV2_1_2' },
  { chainId: 8453, address: '0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV1_2_NoV2Support' },
  { chainId: 8453, address: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV1_2_V2Support' },
  { chainId: 8453, address: '0x6ff5693b99212da76ad316178a184ab56d299b43', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV2' },
  { chainId: 8453, address: '0xfdf682f51fe81aa4898f0ae2163d8a55c127fbc7', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV2_1_1' },
  { chainId: 8453, address: '0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV2_1_2' },
  { chainId: 10, address: '0xb555edf5dcf85f42ceef1f3630a52a108e55a654', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV1' },
  { chainId: 10, address: '0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV1_2_NoV2Support' },
  { chainId: 10, address: '0xcb1355ff08ab38bbce60111f1bb2b784be25d7e8', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV1_2_V2Support' },
  { chainId: 10, address: '0x851116d9223fabed8e56c0e6b8ad0c31d98b3507', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV2' },
  { chainId: 10, address: '0x8b844f885672f333bc0042cb669255f93a4c1e6b', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV2_1_1' },
  { chainId: 10, address: '0xc09255d86db563cbc11c2fcf4a0c512e160111b4', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV2_1_2' },
  { chainId: 137, address: '0x4c60051384bd2d3c01bfc845cf5f4b44bcbe9de5', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV1' },
  { chainId: 137, address: '0x643770e279d5d0733f21d6dc03a8efbabf3255b4', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV1_2_NoV2Support' },
  { chainId: 137, address: '0xec7be89e9d109e7e3fec59c222cf297125fefda2', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV1_2_V2Support' },
  { chainId: 137, address: '0x1095692a6237d83c6a72f3f5efedb9a670c49223', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV2' },
  { chainId: 137, address: '0x8b844f885672f333bc0042cb669255f93a4c1e6b', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV2_1_1' },
  { chainId: 137, address: '0xdc264714f68d84cf29bc605589405e78bdbe7c9f', name: 'Uniswap Universal Router', source: 'polygon.json UniversalRouterV2_1_2' },
]

export function findEvmNameRecord(chainId: number | undefined, address: string | undefined): EvmNameRecord | undefined {
  if (!chainId || !address) return undefined
  const a = address.toLowerCase()
  return CERTIFIED_EVM_NAMES.find((r) => r.chainId === chainId && r.address === a)
}

export function buildEvmNameBody(record: EvmNameRecord): Buffer {
  const name = ascii(record.name, 24, 'name')
  return Buffer.concat([
    u8(EVM_NAME_RECORD_VERSION),
    be32(record.chainId),
    hexBytes(record.address, 20, 'address'),
    u8(name.length),
    name,
    u8(1), be32(0), u8(CERTIFIED_METADATA_KEY_ID),
  ])
}

function ascii(value: string, max: number, label: string): Buffer {
  const bytes = Buffer.from(String(value || ''), 'ascii')
  if (bytes.length < 1 || bytes.length > max || bytes.toString('ascii') !== value) {
    throw new Error(`${label} must be 1-${max} printable ASCII characters`)
  }
  for (const byte of bytes) {
    if (byte < 0x20 || byte > 0x7e || byte === 0x25) {
      throw new Error(`${label} contains a character the device will not render`)
    }
  }
  return bytes
}

function hexBytes(value: string, length: number, label: string): Buffer {
  const clean = String(value || '').replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length !== length * 2) {
    throw new Error(`${label} must be exactly ${length} bytes of hex`)
  }
  return Buffer.from(clean, 'hex')
}

function u8(value: number): Buffer {
  return Buffer.from([value & 0xff])
}

function be16(value: number): Buffer {
  const out = Buffer.alloc(2)
  out.writeUInt16BE(value)
  return out
}

function be32(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(value)
  return out
}

export function findCertifiedEvmSchemaSpec(
  chainId: number | undefined,
  contract: string | undefined,
  data: string | undefined,
): EvmSchemaSpec | undefined {
  if (!chainId || !contract || !data) return undefined
  const calldata = data.replace(/^0x/i, '').toLowerCase()
  if (!/^[0-9a-f]+$/.test(calldata) || calldata.length < 8 || calldata.length % 2 !== 0) return undefined
  const selector = `0x${calldata.slice(0, 8)}`
  // approve: the spender word picks pinned vs generic; a dirty word pins nothing.
  const word = calldata.slice(8, 72)
  if (chainId === 1 && contract.toLowerCase() === OPOLIS_PAY_ADDRESS &&
      (selector === OPOLIS_PAY_PAYROLL_SELECTOR || selector === OPOLIS_MEMBER_STAKE_SELECTOR) &&
      (calldata.length !== 200 || /^0{64}$/.test(calldata.slice(72, 136)) || /^0{64}$/.test(calldata.slice(136)))) return undefined
  const spender = selector === ERC20_APPROVE && /^0{24}[0-9a-f]{40}$/.test(word) ? `0x${word.slice(24)}` : undefined
  return findCertifiedEvmSchemaByShape(chainId, contract, selector, calldata.length / 2, spender, selectingToken(selector, calldata))
}

/** The token word (a clean address) that selects a per-token entry: Relay
 * depositErc20's second word, the first word of both OpolisPay token calls. */
export function selectingToken(selector: string, calldataHex: string): string | undefined {
  const index = { [RELAY_DEPOSIT_ERC20_SELECTOR]: 1, [OPOLIS_PAY_PAYROLL_SELECTOR]: 0,
    [OPOLIS_MEMBER_STAKE_SELECTOR]: 0 }[selector.toLowerCase()]
  if (index === undefined) return undefined
  const start = 8 + 64 * index
  const word = calldataHex.replace(/^0x/i, '').toLowerCase().slice(start, start + 64)
  return /^0{24}[0-9a-f]{40}$/.test(word) ? `0x${word.slice(24)}` : undefined
}

/** Match without sending transaction arguments to a remote schema service
 * (only an approve's spender or a per-token entry's token address, which
 * select the description). */
export function findCertifiedEvmSchemaByShape(
  chainId: number | undefined,
  contract: string | undefined,
  selector: string | undefined,
  calldataLength: number | undefined,
  spender?: string,
  token?: string,
): EvmSchemaSpec | undefined {
  if (!chainId || !contract || !selector || !Number.isInteger(calldataLength)) return undefined
  const normalizedSelector = selector.toLowerCase()
  if (!/^0x[0-9a-f]{8}$/.test(normalizedSelector)) return undefined
  const spec = CERTIFIED_EVM_CATALOG[`${chainId}:${contract.toLowerCase()}:${normalizedSelector}`]
  if (!spec) {
    return findOpolisApprovalSchema(chainId, contract, normalizedSelector, calldataLength!, spender)
      ?? findReviewedTokenSchema(chainId, contract, normalizedSelector, calldataLength!, spender)
      ?? findRelayErc20DepositSchema(chainId, contract, normalizedSelector, calldataLength!, token)
      ?? findOpolisPayrollSchema(chainId, contract, normalizedSelector, calldataLength!, token)
      ?? findOpolisStakeSchema(chainId, contract, normalizedSelector, calldataLength!, token)
  }
  if (spec.expectedCalldataLength !== undefined) {
    if (calldataLength !== spec.expectedCalldataLength) return undefined
  } else {
    if (!spec.decoder || spec.minimumCalldataLength === undefined || spec.maximumCalldataLength === undefined) return undefined
    if (calldataLength < spec.minimumCalldataLength || calldataLength > spec.maximumCalldataLength) return undefined
    if (spec.decoder === EVM_DECODER_PORTALS_NATIVE_ORDER_V1 && (calldataLength - 4) % 32 !== 0) return undefined
  }
  return spec
}

/** Serialize a device-decoded v2 or v4 schema. `keyId` is the trailer's
 * signer: the certified delegate by default, a runtime slot (0-3) for Studio. */
export function buildEvmSchemaBody(spec: EvmSchemaSpec, keyId: number = CERTIFIED_METADATA_KEY_ID): Buffer {
  if (!Number.isInteger(spec.chainId) || spec.chainId <= 0 || spec.chainId > 0xffffffff) {
    throw new Error('schema chainId must be a nonzero uint32')
  }
  const method = ascii(spec.method, 64, 'method')
  if (spec.decoder !== undefined) {
    if (![EVM_DECODER_PORTALS_NATIVE_ORDER_V1,
      EVM_DECODER_ACROSS_ARBITRUM_WETH_TO_ETHEREUM_V1].includes(spec.decoder) || spec.args.length !== 0) {
      throw new Error('unsupported EVM dynamic decoder')
    }
    if (spec.minimumCalldataLength === undefined || spec.maximumCalldataLength === undefined) {
      throw new Error('dynamic schema requires calldata bounds')
    }
    return Buffer.concat([
      u8(0x04),
      be32(spec.chainId),
      hexBytes(spec.contract, 20, 'contract'),
      hexBytes(spec.selector, 4, 'selector'),
      be16(method.length),
      method,
      u8(spec.decoder),
      u8(1), be32(0), u8(keyId),
    ])
  }
  const intent = spec.intent
  if (intent) validateEvmIntent(spec, intent)
  if (spec.expectedCalldataLength !== 4 + 32 * spec.args.length) {
    throw new Error('schema argument widths do not account for the complete calldata')
  }
  const parts: Buffer[] = [
    u8(intent ? 0x05 : 0x02),
    be32(spec.chainId),
    hexBytes(spec.contract, 20, 'contract'),
    hexBytes(spec.selector, 4, 'selector'),
    be16(method.length),
    method,
    u8(spec.args.length),
  ]
  for (const arg of spec.args) {
    const name = ascii(arg.name, 32, 'argument name')
    if (![EVM_ARG_ADDRESS, EVM_ARG_AMOUNT, EVM_ARG_BYTES, EVM_ARG_TOKEN_AMOUNT, EVM_ARG_ADDRESS_PINNED].includes(arg.format)) {
      throw new Error(`unsupported EVM schema format ${arg.format}`)
    }
    if ((arg.pinned !== undefined) !== (arg.format === EVM_ARG_ADDRESS_PINNED)) {
      throw new Error(`argument ${arg.name}: a pinned address belongs only on format ${EVM_ARG_ADDRESS_PINNED}`)
    }
    parts.push(u8(name.length), name, u8(arg.format))
    if (arg.format === EVM_ARG_ADDRESS_PINNED) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(arg.pinned!)) throw new Error(`argument ${arg.name}: pinned address must be 20 bytes of 0x hex`)
      parts.push(hexBytes(arg.pinned!, 20, 'pinned address'))
    }
    if (arg.format === EVM_ARG_TOKEN_AMOUNT) {
      const symbol = ascii(arg.symbol || '', 10, 'token symbol')
      if (!Number.isInteger(arg.decimals) || arg.decimals! < 0 || arg.decimals! > 36) {
        throw new Error('token decimals must be 0-36')
      }
      parts.push(u8(arg.decimals!), u8(symbol.length), symbol)
    }
    if (intent) parts.push(u8(arg.role ?? 0))
  }
  if (intent) {
    const title = ascii(intent.title, 20, 'intent title')
    const template = ascii(intent.template, 96, 'intent template')
    parts.push(u8(intent.valueRole), u8(title.length), title, u8(template.length), template)
  }
  parts.push(u8(1), be32(0), u8(keyId))
  return Buffer.concat(parts)
}

const isAmount = (format: number) => format === EVM_ARG_AMOUNT || format === EVM_ARG_TOKEN_AMOUNT

/** Mirrors firmware signed_metadata_intent_valid(): certify only what it accepts. */
export function validateEvmIntent(spec: EvmSchemaSpec, intent: EvmIntent): void {
  if (![0, ROLE_SPEND_MAX, ROLE_SPEND_EXACT].includes(intent.valueRole)) throw new Error('value role must be 0, spend-max or spend-exact')
  spec.args.forEach((arg, i) => {
    const role = arg.role ?? 0
    if (isAmount(arg.format) ? role < ROLE_SPEND_MAX || role > ROLE_ALLOWANCE : role !== 0) {
      throw new Error(`argument ${i} (${arg.name}) has an invalid role ${role}`)
    }
  })
  const used = new Set<number>()
  let value = false
  let width = 0
  const literal = intent.template.replace(/\{(v|\d)\}/g, (_, p) => {
    if (p === 'v') {
      value = true
      width += 90
      return ''
    }
    const i = Number(p)
    const arg = spec.args[i]
    if (!arg || ![EVM_ARG_ADDRESS, EVM_ARG_ADDRESS_PINNED, EVM_ARG_AMOUNT, EVM_ARG_TOKEN_AMOUNT].includes(arg.format)) {
      throw new Error(`template placeholder {${p}} is out of range or not displayable in a sentence`)
    }
    used.add(i)
    width += isAmount(arg.format) ? 90 : 13
    return ''
  })
  if (/[{}]/.test(literal)) throw new Error('template has a stray brace')
  // Firmware refuses digits outside placeholders: numbers come only from signed bytes.
  if (/[0-9]/.test(literal)) throw new Error('template states a number of its own; values must come from placeholders')
  width += literal.length
  if (width > 280) throw new Error(`template can expand to ${width} chars; firmware limit is 280`)
  spec.args.forEach((arg, i) => {
    if (isAmount(arg.format) && !used.has(i)) throw new Error(`template must state amount ${arg.name}`)
  })
  if (value !== (intent.valueRole !== 0)) throw new Error('{v} must appear exactly when the value has a role')
}

/** One device screen as signed_metadata_build_intent_review() emits it. */
export interface ExpectedScreen {
  title: string
  body: string
  /** The same screen when the amount is 2^256-1. */
  unlimited?: string
  /** Set when this text is not pinned exactly by firmware source. */
  approximate?: string
}

export const EXAMPLE_ADDRESS = '0x909ef6b32dfdc12ca86aa710b54c991af3c5f82e'
const EXAMPLE_WHOLE_UNITS = 25n
const ROLE_TEXT: Record<number, string> = {
  [ROLE_SPEND_MAX]: 'You spend at most',
  [ROLE_RECEIVE_MIN]: 'You receive at least',
  [ROLE_SPEND_EXACT]: 'You spend',
  [ROLE_RECEIVE_EXACT]: 'You receive',
  [ROLE_CAP]: 'Each use at most',
  [ROLE_ALLOWANCE]: 'Can spend up to',
}

/**
 * The certified (KeepKey-tier) v0x05 review, screen by screen: summary,
 * Limits, Contract, details, who. Example values: addresses are
 * EXAMPLE_ADDRESS unless pinned, token amounts are 25 whole units, {v} is
 * the firmware doc's 0.007988 ETH. Undefined for schemas without an intent.
 */
export function expectedEvmScreens(spec: EvmSchemaSpec, alias: string, fingerprint: string): ExpectedScreen[] | undefined {
  const intent = spec.intent
  if (!intent) return undefined
  const checksum = (a: string) => ethersUtils.getAddress(a)
  const text = (arg: EvmSchemaArg, shorten: boolean, unlimited: boolean): string => {
    if (arg.format === EVM_ARG_ADDRESS || arg.format === EVM_ARG_ADDRESS_PINNED) {
      const full = checksum(arg.pinned ?? EXAMPLE_ADDRESS)
      return shorten ? `${full.slice(0, 6)}...${full.slice(-4)}` : full
    }
    if (arg.format === EVM_ARG_TOKEN_AMOUNT) return unlimited ? `UNLIMITED ${arg.symbol}` : `${EXAMPLE_WHOLE_UNITS} ${arg.symbol}`
    if (arg.format === EVM_ARG_AMOUNT) return unlimited ? 'UNLIMITED' : `${EXAMPLE_WHOLE_UNITS * 10n ** 18n} wei`
    return '<32 bytes as hex, 16 per screen: 1/2, 2/2>'
  }
  const VALUE = '0.007988 ETH'
  const VALUE_NOTE = 'msg.value uses the chain native-amount formatter (ethereumFormatAmount)'
  const fill = (unlimited: boolean) =>
    intent.template.replace(/\{(v|\d)\}/g, (_, p) => (p === 'v' ? VALUE : text(spec.args[Number(p)], true, unlimited)))
  const capped = spec.args.some((arg) => (arg.role === ROLE_CAP || arg.role === ROLE_ALLOWANCE) && arg.format === EVM_ARG_TOKEN_AMOUNT)
  const screens: ExpectedScreen[] = [{
    title: intent.title,
    body: fill(false),
    ...(capped ? { unlimited: fill(true) } : {}),
    ...(intent.template.includes('{v}') ? { approximate: VALUE_NOTE } : {}),
  }]
  if (intent.valueRole) screens.push({ title: 'Limits', body: `${ROLE_TEXT[intent.valueRole]}\n${VALUE}`, approximate: VALUE_NOTE })
  for (const arg of spec.args) {
    if (!arg.role) continue
    screens.push({
      title: 'Limits',
      body: `${ROLE_TEXT[arg.role]}\n${text(arg, false, false)}`,
      ...((arg.role === ROLE_CAP || arg.role === ROLE_ALLOWANCE) && arg.format === EVM_ARG_TOKEN_AMOUNT ? { unlimited: `${ROLE_TEXT[arg.role]}\n${text(arg, false, true)}` } : {}),
    })
  }
  screens.push({ title: 'Contract', body: `${spec.method}\n${checksum(spec.contract)}` })
  spec.args.forEach((arg, i) => {
    if (arg.role) return
    const address = arg.format === EVM_ARG_ADDRESS || arg.format === EVM_ARG_ADDRESS_PINNED
    if (!address && arg.format !== EVM_ARG_BYTES && intent.template.includes(`{${i}}`)) return
    screens.push({
      title: arg.name,
      body: text(arg, false, false),
      ...(arg.format === EVM_ARG_ADDRESS_PINNED
        ? { approximate: 'assumes firmware shows a pinned address like format 1 (full EIP-55); the format-6 renderer is not merged yet' }
        : arg.format === EVM_ARG_BYTES ? { approximate: 'paged hex of the decoded word' } : {}),
    })
  })
  screens.push({
    title: 'KeepKey ClearSign',
    body: `Described by ${alias} ${fingerprint}\ncertified by KeepKey`,
    approximate: "the alias and fingerprint come from the chain's certificate",
  })
  return screens
}

/** Backwards-compatible name retained for existing v2 callers/tests. */
export const buildEvmV2SchemaBody = buildEvmSchemaBody

/** Rehearsals pass `rootPublicKey`; Desktop leaves it to the production root. */
export function buildCertifiedEvmEnvelope(
  spec: EvmSchemaSpec,
  certificateHex: string,
  delegatePrivateKeyHex: string,
  rootPublicKey?: string,
): { signedPayload: string; keyId: number; fingerprint: string; alias: string } {
  const certificate = hexBytes(certificateHex, 139, 'certificate')
  const certificateInfo = inspectAlphaCertificate(certificate.toString('hex'), undefined, rootPublicKey)
  // The device accepts a description only on its certificate's chain.
  if (certificateInfo.chainId !== spec.chainId) {
    throw new Error(`certificate is scoped to ${certificateInfo.chainId}, not chain ${spec.chainId}`)
  }
  const signingKey = delegateSigningKey(delegatePrivateKeyHex, certificateInfo)

  const body = buildEvmSchemaBody(spec)
  return signCertifiedEvmBody(body, certificate, certificateInfo, signingKey)
}

/** A certified name record; the certificate must be scoped to its chain. */
export function buildCertifiedEvmNameEnvelope(
  record: EvmNameRecord,
  certificateHex: string,
  delegatePrivateKeyHex: string,
  rootPublicKey?: string,
): { signedPayload: string; keyId: number; fingerprint: string; alias: string } {
  const certificate = hexBytes(certificateHex, 139, 'certificate')
  const certificateInfo = inspectAlphaCertificate(certificate.toString('hex'), undefined, rootPublicKey)
  if (certificateInfo.chainId !== record.chainId) {
    throw new Error(`certificate is scoped to ${certificateInfo.chainId}, not chain ${record.chainId}`)
  }
  const signingKey = delegateSigningKey(delegatePrivateKeyHex, certificateInfo)
  return signCertifiedEvmBody(buildEvmNameBody(record), certificate, certificateInfo, signingKey)
}

// ── v0x07: certified Uniswap Universal Router decoder ────────────────────────

export const EVM_DECODER_VERSION = 0x07
/** Firmware METADATA_DECODER_UNISWAP_UR. */
export const EVM_DECODER_UNISWAP_UR = 1
export const UR_SELECTORS = ['0x3593564c', '0x24856bc3'] as const // execute(bytes,bytes[],uint256), execute(bytes,bytes[])
export const UR_METHOD = 'execute'
export const UR_TITLE = 'Uniswap'
export const UR_MAX_TOKENS = 4

/**
 * Universal Routers whose execute() the device decodes (firmware uniswap_ur.c).
 * Addresses verbatim from Uniswap's deploy-addresses at the pinned commit in
 * UNIVERSAL_ROUTER_PROVENANCE (re-fetched 2026-10-03: unchanged on main).
 * Only the generations the firmware vectors and command layout were checked
 * against: UR 1.2 (V2 support), UR 2.0 and UR 2.1.2. UR 2.1.2 is the router
 * the Uniswap app sends to; its vectors are real Base calls. V4_SWAP (0x10) is
 * decoded only for UR 2.1.2 on Base (UR_V4_ROUTERS: its V4Router layout was
 * checked against the verified source); elsewhere a V4 route is refused.
 *
 * Added 2026-10-29, each checked against those generations:
 * - UR v1 and UR 2.1.1 on Ethereum, by verified source (eth.blockscout.com).
 *   2.1.1's contracts/ are identical to 2.1.2's; only its v4-periphery
 *   differs, and V4 stays refused there. v1 uses the same command ids, input
 *   tuples and recipient constants as 1.2 for every command the device
 *   decodes, and decodes with abi.decode, which is stricter.
 * - The first UR 1.2 deployments on Base and Optimism and UR 2.0 on
 *   Optimism, by runtime code: byte-identical to a reviewed deployment of
 *   the same generation except constructor immutables. They were later
 *   dropped from Uniswap's list, so the source names the commit that listed
 *   them (bae062f1 for Base, 3e16080e for Optimism).
 * Only chains whose native coin is ETH: the device calls msg.value and an
 * unwrapped output "ETH" on every chain (7.16 signed_metadata.c
 * ur_amount_text), so a BSC or Polygon router would show BNB or POL as ETH.
 */
export const REVIEWED_UNIVERSAL_ROUTERS: EvmNameRecord[] = [
  { chainId: 8453, address: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV1_2_V2Support' },
  { chainId: 8453, address: '0x6ff5693b99212da76ad316178a184ab56d299b43', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV2' },
  { chainId: 8453, address: '0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV2_1_2' },
  { chainId: 1, address: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV1_2_V2Support' },
  { chainId: 1, address: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2' },
  { chainId: 1, address: '0x23617e59a5925b2a4bf75d73ff6711cd0b29de85', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2_1_2' },
  { chainId: 42161, address: '0x5e325eda8064b456f4781070c0738d849c824258', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV1_2_V2Support' },
  { chainId: 42161, address: '0xa51afafe0263b40edaef0df8781ea9aa03e381a3', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV2' },
  { chainId: 42161, address: '0x2d01411773c8c24805306e89a41f7855c3c4fe65', name: 'Uniswap Universal Router', source: 'arbitrum.json UniversalRouterV2_1_2' },
  { chainId: 1, address: '0xef1c6e67703c7bd7107eed8303fbe6ec2554bf6b', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV1' },
  { chainId: 1, address: '0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca', name: 'Uniswap Universal Router', source: 'mainnet.json UniversalRouterV2_1_1' },
  { chainId: 8453, address: '0x198ef79f1f515f02dfe9e3115ed9fc07183f02fc', name: 'Uniswap Universal Router', source: 'base.json UniversalRouterV1_2 at bae062f100ada72597880e877d40ce467a8b4aa3' },
  { chainId: 10, address: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV1_2 at 3e16080e480311a9011ae295b84fd9117bffcf41' },
  { chainId: 10, address: '0x851116d9223fabed8e56c0e6b8ad0c31d98b3507', name: 'Uniswap Universal Router', source: 'optimism.json UniversalRouterV2' },
]

/** True when the device decodes V4_SWAP for this router (firmware V4_ROUTERS). */
export function urV4Router(chainId: number | undefined, router: string | undefined): boolean {
  return chainId === 8453 && (UR_V4_ROUTERS as readonly string[]).includes(String(router).toLowerCase())
}

export function findReviewedUniversalRouter(chainId: number | undefined, router: string | undefined): EvmNameRecord | undefined {
  if (!chainId || !router) return undefined
  const a = router.toLowerCase()
  return REVIEWED_UNIVERSAL_ROUTERS.find((r) => r.chainId === chainId && r.address === a)
}

export interface EvmDecoderToken { address: string; symbol: string; decimals: number }

/** A token a swap entry may name: REVIEWED_EVM_TOKENS, then the swap-only
 * REVIEWED_SWAP_TOKENS, by exact chain:address only, never by symbol. */
export function reviewedSwapToken(chainId: number, address: string): { symbol: string; decimals: number } | undefined {
  const key = `${chainId}:${String(address).toLowerCase()}`
  return REVIEWED_EVM_TOKENS[key] ?? REVIEWED_SWAP_TOKENS[key]
}

/** Token identities for a swap entry (reviewedSwapToken). Undefined if any is
 * unreviewed, repeated, or the count is outside 1..4. */
export function reviewedSwapTokens(chainId: number, addresses: string[]): EvmDecoderToken[] | undefined {
  if (!Array.isArray(addresses) || addresses.length < 1 || addresses.length > UR_MAX_TOKENS) return undefined
  const seen = new Set<string>()
  const out: EvmDecoderToken[] = []
  for (const raw of addresses) {
    const address = String(raw).toLowerCase()
    const token = reviewedSwapToken(chainId, address)
    if (!token || seen.has(address)) return undefined
    seen.add(address)
    out.push({ address, ...token })
  }
  return out
}

/** Serialize the 0x07 body (trailer up to key_id; the signature is appended). */
export function buildEvmDecoderBody(chainId: number, router: string, selector: string, tokens: EvmDecoderToken[]): Buffer {
  if (!Number.isInteger(chainId) || chainId <= 0 || chainId > 0xffffffff) throw new Error('decoder chainId must be a nonzero uint32')
  if (!findReviewedUniversalRouter(chainId, router)) throw new Error('router is not a reviewed Universal Router on this chain')
  if (!(UR_SELECTORS as readonly string[]).includes(String(selector).toLowerCase())) throw new Error('selector is not a Universal Router execute()')
  if (tokens.length < 1 || tokens.length > UR_MAX_TOKENS) throw new Error(`decoder entry needs 1-${UR_MAX_TOKENS} tokens`)
  const method = ascii(UR_METHOD, 64, 'method')
  const title = ascii(UR_TITLE, 20, 'title')
  const parts: Buffer[] = [
    u8(EVM_DECODER_VERSION),
    be32(chainId),
    hexBytes(router, 20, 'router'),
    hexBytes(selector, 4, 'selector'),
    be16(method.length), method,
    u8(EVM_DECODER_UNISWAP_UR),
    u8(title.length), title,
    u8(tokens.length),
  ]
  for (const token of tokens) {
    if (!/^[A-Za-z0-9]{1,10}$/.test(token.symbol)) throw new Error(`token symbol ${token.symbol} must be 1-10 of [A-Za-z0-9]`)
    if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 36) throw new Error('token decimals must be 0-36')
    parts.push(hexBytes(token.address, 20, 'token address'), u8(token.decimals), u8(token.symbol.length), Buffer.from(token.symbol, 'ascii'))
  }
  parts.push(u8(1), be32(0), u8(CERTIFIED_METADATA_KEY_ID))
  return Buffer.concat(parts)
}

/** A certified 0x07 swap entry; the certificate must be scoped to `chainId`. */
export function buildCertifiedEvmDecoderEnvelope(
  chainId: number,
  router: string,
  selector: string,
  tokens: EvmDecoderToken[],
  certificateHex: string,
  delegatePrivateKeyHex: string,
  rootPublicKey?: string,
): { signedPayload: string; keyId: number; fingerprint: string; alias: string } {
  const body = buildEvmDecoderBody(chainId, router, selector, tokens)
  const certificate = hexBytes(certificateHex, 139, 'certificate')
  const certificateInfo = inspectAlphaCertificate(certificate.toString('hex'), undefined, rootPublicKey)
  if (certificateInfo.chainId !== chainId) {
    throw new Error(`certificate is scoped to ${certificateInfo.chainId}, not chain ${chainId}`)
  }
  const signingKey = delegateSigningKey(delegatePrivateKeyHex, certificateInfo)
  return signCertifiedEvmBody(body, certificate, certificateInfo, signingKey)
}

/**
 * The device review for a swap entry (signed_metadata_build_ur_review), with
 * placeholders: {in}/{out} are "<amount> <SYM>" ("ETH" when wrapped from
 * msg.value / unwrapped), read by the device from the calldata.
 */
export function expectedUniswapScreens(chainId: number, router: string, alias: string, fingerprint: string): Array<ExpectedScreen & { exactOut?: string; numbered?: string; when?: string }> {
  const v4 = urV4Router(chainId, router)
  return [
    { title: UR_TITLE, body: 'Swap {in} for at least {out}', exactOut: 'Swap at most {in} for {out}' },
    { title: 'Limits', body: 'You spend\n{in}', exactOut: 'You spend at most\n{in}' },
    { title: 'Limits', body: 'You receive at least\n{out}', exactOut: 'You receive\n{out}' },
    { title: 'Recipient', body: 'Output goes to\n{recipient, full EIP-55}', when: 'the output goes anywhere but the sender' },
    {
      title: 'Allowance',
      body: 'This router may spend up to {amount} until YYYY-MM-DD UTC',
      unlimited: 'This router may spend up to UNLIMITED {SYM} until YYYY-MM-DD UTC',
      when: 'the call carries a Permit2 permit (spender must be this router)',
    },
    {
      title: 'Fee',
      body: 'x.xx% of the output to\n{fee recipient, full EIP-55}',
      when: v4 ? "the call pays a portion of the output (PAY_PORTION, or a V4 swap's TAKE_PORTION); at most one" : 'the call pays a portion of the output (PAY_PORTION); at most one',
    },
    // V4 pools are decoded only through this router (firmware V4_ROUTERS).
    ...(v4 ? [{
      title: 'Pool hook',
      body: 'The swap runs this hook contract\n{hook, full EIP-55}',
      numbered: 'Pool hook {i}/{n}',
      when: 'the swap runs through a Uniswap v4 pool with a hook contract: one screen per distinct hook, at most 3 (hookData must be empty)',
    }] : []),
    { title: 'Contract', body: `${UR_METHOD}\n${ethersUtils.getAddress(router)}` },
    {
      title: 'KeepKey ClearSign',
      body: `Described by ${alias} ${fingerprint}\ncertified by KeepKey`,
      approximate: `the alias and fingerprint come from the chain's certificate (chain ${chainId})`,
    },
  ]
}

/** The delegate key for this certificate: it must be the key the certificate names. */
function delegateSigningKey(
  delegatePrivateKeyHex: string,
  certificateInfo: AlphaCertificateBody,
): InstanceType<typeof ethersUtils.SigningKey> {
  const privateKey = hexBytes(delegatePrivateKeyHex, 32, 'delegate private key')
  const signingKey = new ethersUtils.SigningKey(`0x${privateKey.toString('hex')}`)
  const publicKey = ethersUtils.computePublicKey(signingKey.publicKey, true).slice(2).toLowerCase()
  if (publicKey !== certificateInfo.delegatePublicKey) {
    throw new Error(`delegate private key does not match the certificate's delegate ${delegateFingerprint(certificateInfo.delegatePublicKey)}`)
  }
  return signingKey
}

function signCertifiedEvmBody(
  body: Buffer,
  certificate: Buffer,
  certificateInfo: AlphaCertificateBody,
  signingKey: InstanceType<typeof ethersUtils.SigningKey>,
): { signedPayload: string; keyId: number; fingerprint: string; alias: string } {
  const digest = createHash('sha256').update(body).digest('hex')
  const signature = signingKey.signDigest(`0x${digest}`)
  const compact = Buffer.concat([
    hexBytes(signature.r, 32, 'signature r'),
    hexBytes(signature.s, 32, 'signature s'),
    u8(27 + (signature.recoveryParam ?? 0)),
  ])
  const inner = Buffer.concat([body, compact])
  const envelope = Buffer.concat([u8(CERTIFIED_METADATA_VERSION), certificate, inner])
  return {
    signedPayload: `0x${envelope.toString('hex')}`,
    keyId: CERTIFIED_METADATA_KEY_ID,
    fingerprint: delegateFingerprint(certificateInfo.delegatePublicKey),
    alias: certificateInfo.alias,
  }
}

/** A certified 0x02 / 0x05 schema body, read the way the device reads it
 *  (the inverse of buildEvmSchemaBody); undefined for any other body. */
export function readEvmSchemaBody(body: Uint8Array): Pick<EvmSchemaSpec, 'method' | 'args' | 'intent'> | undefined {
  const b = Buffer.from(body)
  const version = b[0]
  if (version !== 0x02 && version !== 0x05) return undefined
  try {
    // version | chain id(4) | contract(20) | selector(4) | method length(2) | method | args
    let at = 31
    const text = (length: number) => { const t = b.subarray(at, at + length).toString('ascii'); at += length; return t }
    const method = text(b.readUInt16BE(29))
    const args: EvmSchemaArg[] = []
    for (let i = 0, count = b[at++]; i < count; i++) {
      const arg: EvmSchemaArg = { name: text(b[at++]), format: b[at++] }
      if (arg.format === EVM_ARG_ADDRESS_PINNED) { arg.pinned = `0x${b.subarray(at, at + 20).toString('hex')}`; at += 20 }
      if (arg.format === EVM_ARG_TOKEN_AMOUNT) { arg.decimals = b[at++]; arg.symbol = text(b[at++]) }
      if (version === 0x05) arg.role = b[at++]
      args.push(arg)
    }
    if (version === 0x02) return { method, args }
    const valueRole = b[at++]
    const title = text(b[at++])
    const template = text(b[at++])
    return at > b.length ? undefined : { method, args, intent: { title, template, valueRole } }
  } catch {
    return undefined
  }
}

const MAX_UINT256 = (1n << 256n) - 1n

/**
 * The card's reading of a call from the certified schema Desktop attaches:
 * the device's summary sentence (0x05) and each argument, decoded from the
 * calldata the way the schema tells the device to. Undefined when the payload
 * is not a certified 0x02/0x05 schema that accounts for this calldata.
 */
export function describeCertifiedEvmCall(
  signedPayload: string,
  call: { to: string; data: string; value?: unknown; chainId?: number },
): CalldataDecodedInfo | undefined {
  const payload = Buffer.from(signedPayload.replace(/^0x/i, ''), 'hex')
  if (payload[0] !== CERTIFIED_METADATA_VERSION || payload.length < 1 + 139 + 65) return undefined
  const schema = readEvmSchemaBody(Uint8Array.from(payload.subarray(140, payload.length - 65)))
  const calldata = call.data.replace(/^0x/i, '').toLowerCase()
  if (!schema || calldata.length !== 8 + 64 * schema.args.length) return undefined
  const values = schema.args.map((arg, i) => {
    const word = calldata.slice(8 + 64 * i, 8 + 64 * (i + 1))
    const n = BigInt(`0x${word}`)
    if (arg.format === EVM_ARG_ADDRESS || arg.format === EVM_ARG_ADDRESS_PINNED) {
      return { type: 'address', format: 'address' as const, value: ethersUtils.getAddress(`0x${word.slice(24)}`) }
    }
    if (arg.format === EVM_ARG_TOKEN_AMOUNT) {
      return { type: 'uint256', format: 'amount' as const,
        value: n === MAX_UINT256 ? `UNLIMITED ${arg.symbol}` : `${ethersUtils.formatUnits(n, arg.decimals).replace(/\.0$/, '')} ${arg.symbol}` }
    }
    if (arg.format === EVM_ARG_AMOUNT) return { type: 'uint256', format: 'amount' as const, value: n === MAX_UINT256 ? 'UNLIMITED' : `${n} wei` }
    return { type: 'bytes32', format: 'hex' as const, value: `0x${word}` }
  })
  const summary = schema.intent?.template.replace(/\{(v|\d)\}/g, (_, p) =>
    p === 'v' ? (evmNativeValue(call.value ?? '0x0', call.chainId) ?? String(call.value)) : values[Number(p)]?.value ?? '')
  return {
    dappName: schema.intent?.title || 'Unknown',
    contractName: call.to,
    method: schema.method,
    selector: `0x${calldata.slice(0, 8)}`,
    fields: [
      ...(summary ? [{ name: 'Summary', type: 'string', value: summary, format: 'raw' as const }] : []),
      ...schema.args.map((arg, i) => ({ name: arg.name, ...values[i] })),
    ],
    source: 'local',
  }
}

/**
 * Whether a certified (0x03) envelope verifies the way 7.16 verifies it
 * (signed_metadata.c process_certified): a certificate from the root the
 * device trusts, scoped to the body's chain, and the delegate's signature over
 * sha256(body). Desktop never attaches, or shows as clear-signed, an envelope
 * that fails this: the device would refuse it.
 */
export function certifiedEvmEnvelopeVerifies(signedPayload: unknown, rootPublicKey: string | undefined = deviceClearSignRoot()): boolean {
  if (!rootPublicKey || typeof signedPayload !== 'string') return false
  try {
    const payload = Buffer.from(signedPayload.replace(/^0x/i, ''), 'hex')
    // 0x03 | certificate(139) | body: version, chain id(4), ... | r,s,v(65)
    if (payload[0] !== CERTIFIED_METADATA_VERSION || payload.length < 1 + 139 + 5 + 65) return false
    const certificate = inspectAlphaCertificate(payload.subarray(1, 140).toString('hex'), undefined, rootPublicKey)
    const body = payload.subarray(140, payload.length - 65)
    if (body.readUInt32BE(1) !== certificate.chainId) return false
    const signature = Uint8Array.from(payload.subarray(payload.length - 65, payload.length - 1))
    const digest = Uint8Array.from(createHash('sha256').update(Uint8Array.from(body)).digest())
    return secp256k1.verify(signature, digest, Uint8Array.from(Buffer.from(certificate.delegatePublicKey, 'hex')), { prehash: false, lowS: false })
  } catch {
    return false
  }
}

export function isCertifiedEvmMetadata(metadata: unknown): boolean {
  const candidate = metadata as { signedPayload?: unknown; keyId?: unknown } | null
  if (!candidate || candidate.keyId !== CERTIFIED_METADATA_KEY_ID) return false
  const payload = candidate.signedPayload
  if (payload instanceof Uint8Array) return payload.length > 140 && payload[0] === CERTIFIED_METADATA_VERSION
  if (typeof payload !== 'string') return false
  const clean = payload.replace(/^0x/i, '')
  return clean.length > 280 && clean.slice(0, 2).toLowerCase() === '03' && /^[0-9a-fA-F]+$/.test(clean)
}
