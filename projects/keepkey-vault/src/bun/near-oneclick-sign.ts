import { utils } from 'ethers'
import { BinaryWriter } from 'google-protobuf'
import { EthereumSignTx, type EthereumTxRequest } from '@keepkey/device-protocol/lib/messages-ethereum_pb'
import { ONE_CLICK_CAPABILITY, oneClickDirection } from '../shared/near-oneclick'
import type { ExecuteSwapParams } from '../shared/types'
import { readNearDeposit } from './near-deposit-identity'
import {
  address, oneClickExpectation, oneClickPayment, requireOneClick, verifyOneClickStatus,
  type OneClickOrder,
} from './near-oneclick'

export const SIGN_NEAR_DEPOSIT = 1713
const SIGNER = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
const UINT64 = 0xffff_ffff_ffff_ffffn
interface OneClickTransport {
  call(id: number, message: { serializeBinary(): Uint8Array; toObject(): object },
    options: { msgTimeout: number }): Promise<{ message_enum: number; proto: EthereumTxRequest }>
}

function uint(value: unknown) {
  requireOneClick(typeof value === 'string' && /^(?:0x[\da-fA-F]{1,16}|\d{1,20})$/.test(value) &&
    BigInt(value) <= UINT64, 'Invalid Ethereum quantity')
  return BigInt(value)
}
const be = (n: bigint) => utils.stripZeros(utils.arrayify(utils.hexlify(n)))

/** Capability is a wire promise. A version string alone never selects 1713. */
export function oneClickRoute(params: ExecuteSwapParams, capabilities?: readonly number[]) {
  const near = params.integration === 'nearIntents' || params.swapper === 'NEAR Intents'
  const supported = capabilities?.includes(ONE_CLICK_CAPABILITY) && oneClickDirection(params.fromCaip, params.toCaip)
  if (!params.oneClickReview && !(near && supported)) return false
  requireOneClick(supported && params.oneClickReview && near && params.relayTx?.isDepositChannel &&
    !params.runtimeProvider && !params.memo && !params.router && !params.fromEvmAddressIndex,
    'This swap requires a device and a signed quote supporting 1Click')
  return true
}

/** Build the single canonical protobuf from a validated order. No metadata,
 * allowance, address substitutions or continuation chunks are permitted. */
export function encodeOneClick(tx: any, order: OneClickOrder) {
  const payment = oneClickPayment(order)
  requireOneClick(tx?.chainId === 1 && Array.isArray(tx.addressNList) && tx.addressNList.length === SIGNER.length &&
    SIGNER.every((n, i) => tx.addressNList[i] === n) && !tx.toAddressNList && !tx.txMetadata &&
    !tx.erc7730 && !tx.accessList && !tx.tokenShortcut && !tx.addressType && !tx.txType,
    'Unsupported payment path or metadata')
  const value = uint(tx.value), gas = uint(tx.gasLimit), nonce = uint(tx.nonce)
  requireOneClick(address(tx.to) === payment.to && tx.data?.toLowerCase() === payment.data && value === BigInt(payment.value),
    'Payment differs from the signed deposit')
  requireOneClick(nonce <= BigInt(Number.MAX_SAFE_INTEGER) &&
    (order.assets.token ? gas >= 45_000n && gas <= 200_000n : gas === 21_000n), 'Invalid nonce or gas limit')
  const legacy = tx.gasPrice !== undefined
  const price = uint(legacy ? tx.gasPrice : tx.maxFeePerGas)
  const tip = legacy ? 0n : uint(tx.maxPriorityFeePerGas)
  const type = legacy ? 0 : 2
  requireOneClick((!legacy || (tx.maxFeePerGas === undefined && tx.maxPriorityFeePerGas === undefined)) &&
    (tx.type === undefined || tx.type === type) && price > 0n && tip <= price &&
    gas * price <= 10_000_000_000_000_000n && value + gas * price <= UINT64, 'Unsupported or excessive fees')

  const nested = new EthereumSignTx()
  nested.setNonce(be(nonce))
  nested.setGasLimit(be(gas))
  nested.setTo(utils.arrayify(payment.to))
  nested.setValue(be(value))
  if (order.assets.token) {
    nested.setDataInitialChunk(utils.arrayify(payment.data))
    nested.setDataLength(68)
  }
  nested.setChainId(1)
  nested.setType(type)
  if (legacy) nested.setGasPrice(be(price))
  else {
    nested.setMaxFeePerGas(be(price))
    nested.setMaxPriorityFeePerGas(be(tip))
  }
  // The pinned JS protocol predates EthereumSignNearDeposit. Both messages
  // require ascending field order and exactly one packed address_n field.
  const writer = new BinaryWriter()
  writer.writeUint32(1, 1)
  writer.writePackedUint32(2, SIGNER)
  writer.writeBytes(3, order.proof.managerSignature)
  writer.writeBytes(4, order.proof.projection)
  writer.writeBytes(5, nested.serializeBinary())
  const bytes = writer.getResultBuffer()
  // ethers v5 accepts BigNumberish at runtime but declares nonce as a number.
  // Its number conversion rejects 2^53-1, which is valid on the wire.
  const unsigned = { type, chainId: 1, nonce: utils.hexlify(nonce) as unknown as number, gasLimit: gas, to: payment.to, value,
    data: payment.data, ...(legacy ? { gasPrice: price } : { maxFeePerGas: price, maxPriorityFeePerGas: tip }) }
  const digest = utils.keccak256(utils.serializeTransaction(unsigned))
  return { bytes, unsigned, digest }
}

export async function signOneClickWire(transport: OneClickTransport, tx: any, order: OneClickOrder, sent?: () => void) {
  requireOneClick(typeof transport?.call === 'function', 'KeepKey transport unavailable')
  const { bytes, unsigned, digest } = encodeOneClick(tx, order)
  sent?.()
  const result = await transport.call(SIGN_NEAR_DEPOSIT, {
    serializeBinary: () => bytes, toObject: () => ({ version: 1 }),
  }, { msgTimeout: 65_000 })
  const response = result?.proto
  requireOneClick(result?.message_enum === 59 && response && !response.hasDataLength() &&
    response.hasSignatureV() && response.hasHash() && utils.hexlify(response.getHash_asU8()) === digest,
    'Unexpected device reply or transaction hash')
  const v = response.getSignatureV()!
  const parity = unsigned.type === 2 ? v : v - 37
  const r = utils.hexlify(response.getSignatureR_asU8()), s = utils.hexlify(response.getSignatureS_asU8())
  requireOneClick((parity === 0 || parity === 1) && r.length === 66 && s.length === 66, 'Invalid signature format')
  const signature = { r, s, v: parity + 27 }
  requireOneClick(address(utils.recoverAddress(digest, signature)) === order.owner, 'Signature belongs to a different account')
  const serialized = utils.serializeTransaction(unsigned, signature)
  const parsed = utils.parseTransaction(serialized)
  requireOneClick(parsed.chainId === 1 && parsed.nonce === Number(unsigned.nonce) && parsed.v === v &&
    parsed.r === r && parsed.s === s && (parsed.nonce === Number.MAX_SAFE_INTEGER || address(parsed.from) === order.owner),
    'Signed payment failed verification')
  return { serialized, v, r, s, deviceSignedHash: digest }
}

/** Fetch a fresh record for preview, again before dispatch and after the hold.
 * Status is privacy-sensitive. Only the checked address identity leaves Bun. */
async function pendingOrder(params: ExecuteSwapParams, from: string) {
  const expected = oneClickExpectation(params, from)
  requireOneClick(Date.now() < params.oneClickReview!.expiresAt, 'Quote expired')
  const { status, identity } = await readNearDeposit(expected.deposit!, expected.fromCaip)
  const order = verifyOneClickStatus(status, expected, params.oneClickReview!)
  requireOneClick(identity.verdict === 'verified', 'Deposit identity could not be verified')
  return { order, identity }
}

export async function previewOneClickPayment(tx: any, params: ExecuteSwapParams, from: string) {
  const { order, identity } = await pendingOrder(params, from)
  encodeOneClick(tx, order)
  return identity
}

export async function signOneClickSwap(transport: OneClickTransport, tx: any, params: ExecuteSwapParams,
  from: string, checkSession: () => void, sent: () => void) {
  const started = performance.now()
  const check = () => {
    checkSession()
    requireOneClick(performance.now() - started < 60_000 && Date.now() < params.oneClickReview!.expiresAt, 'Review expired')
  }
  const { order } = await pendingOrder(params, from)
  check()
  const signed = await signOneClickWire(transport, tx, order, sent)
  // The device or wallet may have changed while awaiting either the button
  // or the final unused-order check. No submitted transaction can be recalled.
  check()
  await pendingOrder(params, from)
  check()
  return signed
}
