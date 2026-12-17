import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { ethers } from 'ethers'
import { CHAINS } from '../src/shared/chains'
import type { ExecuteSwapParams } from '../src/shared/types'

// Audit v9 B8: mainnet USDT's approve(x) reverts while a nonzero allowance
// stands. A leftover allowance below the swap amount must be reset to 0 first,
// on both the THORChain router path and the Relay path, and an unreadable
// allowance must refuse the swap instead of being read as 0.
// Real swap builders; Pioneer and the device are fixtures. No network is used.
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const ROUTER = '0xd37bbe5744d730a1d98d8dc97c42f0ca46ad7146'
const VAULT = '0x1111111111111111111111111111111111111111'
const RELAY_SPENDER = '0x000000000000000000000000000000000000c0fe'
const BTC_RECIPIENT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
// A throwaway key that signs fixture transactions only; nothing is broadcast.
const signer = new ethers.Wallet('0x' + '11'.repeat(32))

let allowance: () => Promise<any>
const broadcasts: string[] = []
const pioneer: Record<string, unknown> = {
  GetGasPriceByNetwork: async () => ({ data: { average: 20 } }),
  GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
  GetBalanceAddressByNetwork: async () => ({ data: { nativeBalance: '1' } }),
  GetTokenDecimals: async () => ({ data: { decimals: 6 } }),
  GetTokenBalance: async () => ({ data: { data: '100' } }),
  GetTokenAllowance: () => allowance(),
  EvmReadRpc: async () => ({ data: { data: '0x' } }),
  Broadcast: async ({ serialized }: { serialized: string }) => {
    broadcasts.push(serialized)
    return { data: { txid: ethers.utils.keccak256(serialized) } }
  },
  LookupTx: async ({ txid }: { txid: string }) => ({ data: { data: { receipt: { transactionHash: txid, from: signer.address, status: 1, gasUsed: 46000, blockNumber: 1 } } } }),
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-swap-allowance-reset-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-swap-allowance-reset-test' } }))
const { executeSwap, previewSwapBuild } = await import('../src/bun/swap')
const { encodeApprove } = await import('../src/bun/txbuilder/evm')

const originalFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (async () => { throw new Error('No network request expected') }) as typeof fetch
  allowance = async () => ({ data: { data: { allowance: '5000000' } } }) // 5 USDT left over
  broadcasts.length = 0
})
afterEach(() => { globalThis.fetch = originalFetch })

const usdt = `eip155:1/erc20:${USDT}`
const relayParams: ExecuteSwapParams = {
  fromChainId: 'ethereum', toChainId: 'ethereum', fromCaip: usdt, toCaip: 'eip155:1/slip44:60',
  amount: '10', expectedOutput: '0.004', inboundAddress: '', memo: '', integration: 'relay', swapper: 'Relay',
  fromAddressOverride: signer.address, toAddressOverride: signer.address,
  relayTx: { to: RELAY_SPENDER, data: '0x12345678' + '0'.repeat(64), value: '0', chainId: 1,
    gasLimit: '200000', maxFeePerGas: '30000000000', maxPriorityFeePerGas: '1000000000' },
}
const thorParams: ExecuteSwapParams = {
  fromChainId: 'ethereum', toChainId: 'bitcoin', fromCaip: usdt, toCaip: CHAINS.find(c => c.id === 'bitcoin')!.caip,
  amount: '10', expectedOutput: '0.0001', inboundAddress: VAULT, router: ROUTER, memo: `=:BTC.BTC:${BTC_RECIPIENT}`,
  integration: 'thorchain', swapper: 'THORChain', expiry: Math.floor(Date.now() / 1000) + 600,
  fromAddressOverride: signer.address, toAddressOverride: BTC_RECIPIENT,
}

const context = (signed: any[], stopAt: number) => ({
  wallet: {
    ethSignTx: async (tx: any) => {
      signed.push(tx)
      if (signed.length === stopAt) throw new Error('TEST_STOP_BEFORE_DEVICE')
      const fee = tx.maxFeePerGas
        ? { type: 2, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }
        : { gasPrice: tx.gasPrice }
      return { serializedTx: await signer.signTransaction({ chainId: tx.chainId, nonce: Number(tx.nonce), gasLimit: tx.gasLimit, to: tx.to, value: tx.value, data: tx.data, ...fee }) }
    },
  },
  getAllChains: () => CHAINS, getEvmRpcSource: () => 'eip155:1', getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
  isAdvancedModeEnabled: () => true, pushSubStage: () => {}, wrapSign: async (sign: () => Promise<any>) => sign(),
}) as any

const approveOf = (spender: string, amount: bigint) => encodeApprove(spender, amount)
const nonceOf = (tx: any) => Number(tx.nonce)

for (const [route, params, spender] of [['THORChain router', thorParams, ROUTER], ['Relay', relayParams, RELAY_SPENDER]] as const) {
  test(`${route}: the preview resets a leftover allowance to 0 before approving the amount`, async () => {
    const preview: any = await previewSwapBuild(params, context([], 0))
    expect(preview.resetApproveTx?.data).toBe(approveOf(spender, 0n))
    expect(preview.resetApproveTx?.to).toBe(USDT)
    expect(preview.approveTx?.data).toBe(approveOf(spender, 10_000_000n))
    expect([preview.resetApproveTx, preview.approveTx, preview.unsignedTx].map(nonceOf)).toEqual([7, 8, 9])
  })

  test(`${route}: signs approve(0), then approve(amount), then the swap, in nonce order`, async () => {
    const signed: any[] = []
    const error = await executeSwap(params, context(signed, 3)).then(() => undefined, (e: Error) => e)
    expect(error?.message).toBe('TEST_STOP_BEFORE_DEVICE')
    expect(signed.map(tx => tx.data.slice(0, 10) === '0x095ea7b3' ? tx.data : 'swap')).toEqual([approveOf(spender, 0n), approveOf(spender, 10_000_000n), 'swap'])
    expect(signed.map(nonceOf)).toEqual([7, 8, 9])
    expect(broadcasts).toHaveLength(2)
  })

  test(`${route}: no allowance left means a single approve`, async () => {
    allowance = async () => ({ data: { data: { allowance: '0' } } })
    const preview: any = await previewSwapBuild(params, context([], 0))
    expect(preview.resetApproveTx).toBeUndefined()
    expect(preview.approveTx?.data).toBe(approveOf(spender, 10_000_000n))
    expect([preview.approveTx, preview.unsignedTx].map(nonceOf)).toEqual([7, 8])
  })

  test(`${route}: an unreadable allowance refuses the swap instead of reading as 0`, async () => {
    allowance = async () => { throw new Error('allowance service down') }
    await expect(previewSwapBuild(params, context([], 0))).rejects.toThrow(/allowance/i)
    const signed: any[] = []
    await expect(executeSwap(params, context(signed, 1))).rejects.toThrow(/allowance/i)
    expect(signed).toHaveLength(0)
  })
}
