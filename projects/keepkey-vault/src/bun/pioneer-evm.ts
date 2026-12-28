/** Adapt Pioneer's EVM endpoints to the quantities consumed by the signer.
 * Node selection and failover belong to Pioneer. This module has no node URLs
 * and never falls back to a public RPC when Pioneer reports an error.
 */
import { utils } from 'ethers'
import { PIONEER_UNSUPPORTED } from '../shared/transaction-effects'

export function evmSourceForChain(
  chain: { id: string; chainFamily: string; networkId: string },
  customRpcUrl?: string,
): string | undefined {
  if (chain.chainFamily !== 'evm') return undefined
  if (chain.id.startsWith('evm-custom-')) return customRpcUrl
  return chain.networkId
}

function dataOf(response: any, operation: string): any {
  const data = response?.data
  if (data == null || data.success === false) {
    throw new Error(`Pioneer ${operation} failed: ${data?.message || data?.error || 'missing response data'}`)
  }
  return data
}

function quantity(value: any, field: string): string {
  const raw = value?.hex ?? value
  if (
    (typeof raw !== 'string' && typeof raw !== 'number') ||
    (typeof raw === 'number' && !Number.isSafeInteger(raw)) ||
    !/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(String(raw))
  ) throw new Error(`Pioneer returned an invalid ${field}`)
  return `0x${BigInt(raw).toString(16)}`
}

function units(value: any, decimals: number, field: string): string {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error(`Pioneer returned an invalid ${field}`)
  }
  return quantity(utils.parseUnits(value, decimals).toString(), field)
}

export async function pioneerTokenMetadata(pioneer: any, networkId: string, contractAddress: string) {
  const result = dataOf(await pioneer.LookupTokenMetadata({ networkId, contractAddress }), 'LookupTokenMetadata')
  const meta = result.data
  if (!meta?.symbol || !Number.isInteger(meta.decimals) || meta.decimals < 0 || meta.decimals > 255) {
    throw new Error('Pioneer returned invalid token metadata')
  }
  return { symbol: String(meta.symbol), name: String(meta.name || meta.symbol), decimals: meta.decimals as number }
}

/** Pioneer's read-only RPC passthrough (POST /evm/rpc), on Pioneer's nodes. */
async function readRpc(pioneer: any, networkId: string, method: string, params: any[]): Promise<any> {
  if (typeof pioneer.EvmReadRpc !== 'function') throw new Error(`${PIONEER_UNSUPPORTED} ${method} (server has no EvmReadRpc)`)
  return dataOf(await pioneer.EvmReadRpc({ networkId, method, params }), 'EvmReadRpc').data
}

/** PUSH1 0 CALLDATALOAD SLOAD PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN */
const SLOT_READER = '0x6000355460005260206000f3'

/** BASEFEE PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN */
const BASE_FEE_READER = '0x4860005260206000f3'
// Made-up accounts: the user's address is never part of this read.
const BASE_FEE_READER_ADDRESS = '0x00000000000000000000000000000000ba5efee1'
const BASE_FEE_CALLER_ADDRESS = '0x00000000000000000000000000000000ba5efee2'
// 1000 gwei. geth answers 0 for BASEFEE when the call carries no gas price, and
// refuses the call when the price is under the base fee.
const BASE_FEE_PROBE_PRICE = 1_000_000_000_000n

/** The latest block's base fee in wei. EvmReadRpc refuses eth_feeHistory,
 * eth_gasPrice and eth_getBlockByNumber, so this runs the BASEFEE opcode in an
 * eth_call with a state override. Throws unless the answer is a usable fee.
 */
export async function pioneerBaseFee(pioneer: any, networkId: string): Promise<bigint> {
  const word = await readRpc(pioneer, networkId, 'eth_call', [
    { from: BASE_FEE_CALLER_ADDRESS, to: BASE_FEE_READER_ADDRESS, gas: '0x186a0', gasPrice: `0x${BASE_FEE_PROBE_PRICE.toString(16)}` },
    'latest',
    {
      [BASE_FEE_READER_ADDRESS]: { code: BASE_FEE_READER },
      [BASE_FEE_CALLER_ADDRESS]: { balance: '0x3635c9adc5dea00000' }, // 1000 ETH
    },
  ])
  if (typeof word !== 'string' || !/^0x[0-9a-f]{64}$/i.test(word)) throw new Error('Pioneer returned an invalid base fee word')
  const baseFee = BigInt(word)
  // A real node cannot answer above the probe price, so that is not a base fee either.
  if (baseFee === 0n || baseFee > BASE_FEE_PROBE_PRICE) throw new Error('Pioneer returned an invalid base fee')
  return baseFee
}

/** Only operations exposed by Pioneer's API are admitted. Unsupported methods
 * fail explicitly; quote/gas-limit fallback policy remains with the caller.
 */
export async function pioneerEvmRpc(pioneer: any, networkId: string, method: string, params: any[]): Promise<any> {
  if (!/^eip155:[1-9]\d*$/.test(networkId)) throw new Error(`Invalid EVM network: ${networkId}`)
  switch (method) {
    case 'eth_chainId':
      return quantity(networkId.slice(7), 'chainId')
    case 'eth_getTransactionCount': {
      // Pioneer uses the pending count, including transactions in the mempool.
      const data = dataOf(await pioneer.GetNonceByNetwork({ networkId, address: params[0] }), 'GetNonceByNetwork')
      return quantity(data.nonce, 'nonce')
    }
    case 'eth_getBalance': {
      const data = dataOf(await pioneer.GetBalanceAddressByNetwork({ networkId, address: params[0] }), 'GetBalanceAddressByNetwork')
      return units(String(data.nativeBalance ?? data.balance ?? ''), 18, 'native balance')
    }
    case 'eth_gasPrice': {
      const data = dataOf(await pioneer.GetGasPriceByNetwork({ networkId }), 'GetGasPriceByNetwork')
      // Pioneer reports gas prices in gwei, including fractional numeric values.
      const gwei = Number(data.average ?? data.fast ?? data)
      if (!Number.isFinite(gwei) || gwei <= 0) throw new Error('Pioneer returned an invalid gas price')
      return quantity(Math.ceil(gwei * 1e9), 'gas price')
    }
    case 'eth_getTransactionReceipt': {
      const data = dataOf(await pioneer.LookupTx({ networkId, txid: params[0] }), 'LookupTx')
      if (!data.data || !Object.prototype.hasOwnProperty.call(data.data, 'receipt')) throw new Error('Pioneer returned no receipt field')
      const receipt = data.data.receipt
      if (receipt === null) return null
      const status = quantity(receipt?.status, 'receipt status')
      if (status !== '0x0' && status !== '0x1') throw new Error('Pioneer returned an invalid receipt status')
      return {
        status,
        // Preserve the provider's evidence. Never fill these from the lookup request.
        transactionHash: receipt.transactionHash,
        from: receipt.from,
        gasUsed: quantity(receipt.gasUsed, 'receipt gasUsed'),
        blockNumber: quantity(receipt.blockNumber, 'receipt blockNumber'),
      }
    }
    case 'eth_sendRawTransaction': {
      const serialized = String(params[0]).startsWith('0x') ? params[0] : `0x${params[0]}`
      const data = dataOf(await pioneer.Broadcast({ networkId, serialized }), 'Broadcast')
      const txid = typeof data === 'string' ? data : data.txid ?? data.tx_hash ?? data.hash
      if (typeof txid !== 'string' || !/^0x[0-9a-f]{64}$/i.test(txid)) throw new Error('Pioneer Broadcast returned no valid transaction hash')
      return txid
    }
    case 'eth_call': {
      const { to: contractAddress, data, input } = params[0] ?? {}
      const calldata = input ?? data
      if (typeof calldata !== 'string' || !/^0x[0-9a-f]+$/i.test(calldata)) throw new Error('Invalid EVM call data')
      const selector = calldata.slice(0, 10).toLowerCase()
      const addressAt = (offset: number) => `0x${calldata.slice(offset + 24, offset + 64)}`
      let result: string
      if (selector === '0x313ce567' && calldata.length === 10) {
        const data = dataOf(await pioneer.GetTokenDecimals({ networkId, contractAddress }), 'GetTokenDecimals')
        result = quantity(data.decimals, 'token decimals')
        if (BigInt(result) > 255n) throw new Error('Pioneer returned invalid token decimals')
      } else if (selector === '0x70a08231' && calldata.length === 74) {
        const [balanceResponse, decimalsResponse] = await Promise.all([
          pioneer.GetTokenBalance({ networkId, address: addressAt(10), contractAddress }),
          pioneer.GetTokenDecimals({ networkId, contractAddress }),
        ])
        const balance = dataOf(balanceResponse, 'GetTokenBalance').data
        const decimals = Number(quantity(dataOf(decimalsResponse, 'GetTokenDecimals').decimals, 'token decimals'))
        if (decimals > 255) throw new Error('Pioneer returned invalid token decimals')
        // Token balance is human-readable; allowance below is already base units.
        result = units(balance, decimals, 'token balance')
      } else if (selector === '0xdd62ed3e' && calldata.length === 138) {
        const data = dataOf(await pioneer.GetTokenAllowance({
          networkId, contractAddress, ownerAddress: addressAt(10), spenderAddress: addressAt(74),
        }), 'GetTokenAllowance')
        result = quantity(data.data?.allowance, 'token allowance')
      } else {
        return readRpc(pioneer, networkId, method, params)
      }
      return `0x${result.slice(2).padStart(64, '0')}`
    }
    case 'eth_getStorageAt': {
      // Pioneer's EvmReadRpc refuses eth_getStorageAt, so read the slot with an
      // eth_call that swaps the contract's code for SLOAD(calldata[0:32]): the
      // storage stays the contract's own. A node that ignores the override runs
      // the real code instead, which reverts or returns no word, and that read fails.
      const [address, slot, block = 'latest'] = params
      if (typeof address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(address)) throw new Error('Invalid storage address')
      if (typeof slot !== 'string' || !/^0x[0-9a-f]{64}$/i.test(slot)) throw new Error('Invalid storage slot')
      const word = await readRpc(pioneer, networkId, 'eth_call',
        [{ to: address, data: slot }, block, { [address]: { code: SLOT_READER } }])
      if (typeof word !== 'string' || !/^0x[0-9a-f]{64}$/i.test(word)) throw new Error('Pioneer returned an invalid storage word')
      return word
    }
    case 'eth_getCode':
    case 'eth_blockNumber':
    case 'eth_simulateV1':
    case 'eth_estimateGas':
    case 'eth_feeHistory':
    case 'debug_traceCall':
      return readRpc(pioneer, networkId, method, params)
    default:
      throw new Error(`${PIONEER_UNSUPPORTED} ${method}; no direct-node fallback is allowed`)
  }
}
