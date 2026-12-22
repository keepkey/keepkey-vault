import type { z } from 'zod'
import type { EthSignTransactionRequest } from './schemas'
import type { EngineController } from './engine-controller'
import { HttpError } from './auth'
import { getEvmGasPrice } from './evm-rpc'
import { evmQuantity } from './evm-signing-preview'

type RequestBody = z.infer<typeof EthSignTransactionRequest>

function quantity(label: string, ...aliases: (number | string | undefined)[]): string | undefined {
  let result: string | undefined
  for (const raw of aliases) {
    if (raw === undefined) continue
    const str = String(raw)
    if (!/^(?:0x[\da-fA-F]*|\d+)$/.test(str)) throw new HttpError(400, `Invalid ${label}`)
    const hex = str.startsWith('0x')
    const digits = (hex ? str.slice(2) : str).replace(/^0+/, '') || '0'
    if (digits.length > (hex ? 64 : 78)) throw new HttpError(400, `Invalid ${label}`)
    const value = BigInt(hex ? `0x${digits}` : digits)
    if (value >= (1n << 256n)) throw new HttpError(400, `Invalid ${label}`)
    const normalized = `0x${value.toString(16)}`
    if (result !== undefined && normalized !== result) throw new HttpError(400, `Conflicting ${label} values`)
    result = normalized
  }
  return result
}

/** Resolve the transaction once, before any card, simulation, or device signature. */
export async function prepareRestEvmTransaction(
  body: RequestBody,
  wallet: NonNullable<EngineController['wallet']>,
  findPath: (from: string) => Promise<number[]>,
) {
  const chainId = Number(quantity('chainId', body.chainId, body.chain_id) ?? 1)
  if (chainId < 1 || chainId > 0xffffffff) throw new HttpError(400, 'Invalid chainId')
  const gasLimit = quantity('gas limit', body.gasLimit, body.gas, body.gas_limit) ?? '0x5208'
  const value = quantity('value', body.value) ?? '0x0'
  const nonce = quantity('nonce', body.nonce) ?? '0x0'
  let gasPrice = quantity('gas price', body.gasPrice, body.gas_price)
  const maxFeePerGas = quantity('maximum fee', body.maxFeePerGas, body.max_fee_per_gas)
  const priority = quantity('priority fee', body.maxPriorityFeePerGas, body.max_priority_fee_per_gas)
  if (maxFeePerGas !== undefined && gasPrice !== undefined) throw new HttpError(400, 'Specify legacy or EIP-1559 fees')
  if (priority !== undefined && (maxFeePerGas === undefined || BigInt(priority) > BigInt(maxFeePerGas))) {
    throw new HttpError(400, 'Priority fee requires a sufficient maximum fee')
  }

  if (body.from !== undefined && !/^0x[\da-fA-F]{40}$/.test(body.from)) throw new HttpError(400, 'Invalid sender')
  if (body.addressNList && body.address_n_list && JSON.stringify(body.addressNList) !== JSON.stringify(body.address_n_list)) {
    throw new HttpError(400, 'Conflicting signer paths')
  }
  const path = body.addressNList ?? body.address_n_list ?? await findPath(body.from!)
  if (!path?.length) throw new HttpError(400, 'Missing signer path')
  const addressNList = Object.freeze([...path])
  const derived: string | { address?: string } | null = await wallet.ethGetAddress({ addressNList: [...addressNList], showDisplay: false })
  const from = typeof derived === 'string' ? derived : derived?.address
  if (!from || !/^0x[\da-fA-F]{40}$/.test(from)) throw new HttpError(502, 'Unable to derive the EVM signing address')
  if (body.from && body.from.toLowerCase() !== from.toLowerCase()) throw new HttpError(400, 'Sender does not match the signing path')

  if (gasPrice === undefined && maxFeePerGas === undefined) {
    const wei = await getEvmGasPrice(`eip155:${chainId}`).catch(() => undefined)
    if (!wei || wei <= 0n) throw new HttpError(502, `The request has no fee and the gas price for chain ${chainId} is unavailable. Nothing was signed; try again.`)
    gasPrice = quantity('gas price', wei.toString())
  }
  const fees = maxFeePerGas === undefined ? { gasPrice } : { maxFeePerGas, maxPriorityFeePerGas: priority ?? '0x0' }
  const tx = Object.freeze({ addressNList, from, chainId, gasLimit, nonce, value, to: body.to, data: body.data ?? '0x', ...fees })
  const preview = Object.freeze({ ...tx, ...(body.txMetadata && { txMetadata: Object.freeze({ ...body.txMetadata }) }) })
  return { wallet, tx, preview }
}

/** hdwallet sends these integers as RLP bytes. Older firmware requires an empty byte string for zero. */
export function restEvmHardwareMessage(tx: Awaited<ReturnType<typeof prepareRestEvmTransaction>>['tx']) {
  const { from, addressNList, gasLimit, gasPrice, maxFeePerGas, maxPriorityFeePerGas, ...fields } = tx
  return {
    ...fields, addressNList: [...addressNList], gasLimit: evmQuantity(gasLimit),
    ...(gasPrice !== undefined
      ? { gasPrice: evmQuantity(gasPrice) }
      : { maxFeePerGas: evmQuantity(maxFeePerGas), maxPriorityFeePerGas: evmQuantity(maxPriorityFeePerGas) }),
  }
}
