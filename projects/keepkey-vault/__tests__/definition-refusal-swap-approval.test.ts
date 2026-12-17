/**
 * Swap ERC-20 approvals carry the certified approve description of a reviewed
 * token. When the device refuses it (Failure_Other "Certified description
 * invalid or not for this tx") and the approve is signed once more without
 * it, each attempt is protected (SwapContext.protectSign, which records the
 * ClearSign observation) with the tx that attempt sent, never the original
 * one with the refused description. Both approval paths: the THORChain router
 * (buildEvmSwapTx) and Relay (executeSwapInner).
 *
 * Real swap builders; Pioneer, the ClearSign service and the device are
 * fixtures (USDC approve schema: a production response captured 2026-10-30).
 * No network, no device.
 */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { ethers } from 'ethers'
import { CHAINS } from '../src/shared/chains'
import type { ExecuteSwapParams } from '../src/shared/types'
import schemaResponse from './fixtures/approve-spender-name/schema-usdc-approve-chain1.json'

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const ROUTER = '0xd37bbe5744d730a1d98d8dc97c42f0ca46ad7146'
const VAULT = '0x1111111111111111111111111111111111111111'
const RELAY_SPENDER = '0x000000000000000000000000000000000000c0fe'
const BTC_RECIPIENT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
const FLAT = 'Certified description invalid or not for this tx'
// A throwaway key that signs fixture transactions only; nothing is broadcast.
const signer = new ethers.Wallet('0x' + '11'.repeat(32))

const pioneer: Record<string, unknown> = {
  GetGasPriceByNetwork: async () => ({ data: { average: 20 } }),
  GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
  GetBalanceAddressByNetwork: async () => ({ data: { nativeBalance: '1' } }),
  GetTokenDecimals: async () => ({ data: { decimals: 6 } }),
  GetTokenBalance: async () => ({ data: { data: '100' } }),
  GetTokenAllowance: async () => ({ data: { data: { allowance: '0' } } }),
  EvmReadRpc: async () => ({ data: { data: '0x' } }),
  Broadcast: async ({ serialized }: { serialized: string }) => ({ data: { txid: ethers.utils.keccak256(serialized) } }),
  LookupTx: async ({ txid }: { txid: string }) => ({ data: { data: { receipt: { transactionHash: txid, from: signer.address, status: 1, gasUsed: 46000, blockNumber: 1 } } } }),
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-swap-approval-refusal-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-swap-approval-refusal-test' } }))
const { executeSwap } = await import('../src/bun/swap')

const originalFetch = globalThis.fetch
beforeEach(() => {
  // The ClearSign service: the certified USDC approve entry, nothing else.
  globalThis.fetch = (async (url: any, init: any) => {
    const path = new URL(String(url)).pathname
    const body = init?.body ? JSON.parse(init.body) : {}
    if (path === '/v1/evm/schema' && body.chainId === 1 && body.contract === USDC) return Response.json(schemaResponse)
    return Response.json({ classification: 'OPAQUE', code: 'NOT_IN_SIGNED_CATALOG' }, { status: 422 })
  }) as unknown as typeof fetch
})
afterEach(() => { globalThis.fetch = originalFetch })

const usdc = `eip155:1/erc20:${USDC}`
const relayParams: ExecuteSwapParams = {
  fromChainId: 'ethereum', toChainId: 'ethereum', fromCaip: usdc, toCaip: 'eip155:1/slip44:60',
  amount: '10', expectedOutput: '0.004', inboundAddress: '', memo: '', integration: 'relay', swapper: 'Relay',
  fromAddressOverride: signer.address, toAddressOverride: signer.address,
  relayTx: { to: RELAY_SPENDER, data: '0x12345678' + '0'.repeat(64), value: '0', chainId: 1,
    gasLimit: '200000', maxFeePerGas: '30000000000', maxPriorityFeePerGas: '1000000000' },
}
const thorParams: ExecuteSwapParams = {
  fromChainId: 'ethereum', toChainId: 'bitcoin', fromCaip: usdc, toCaip: CHAINS.find(c => c.id === 'bitcoin')!.caip,
  amount: '10', expectedOutput: '0.0001', inboundAddress: VAULT, router: ROUTER, memo: `=:BTC.BTC:${BTC_RECIPIENT}`,
  integration: 'thorchain', swapper: 'THORChain', expiry: Math.floor(Date.now() / 1000) + 600,
  fromAddressOverride: signer.address, toAddressOverride: BTC_RECIPIENT,
}

const isApprove = (tx: any) => String(tx?.data).startsWith('0x095ea7b3')

/** A device that refuses any certified description and stops at the swap
 *  itself; every protected signature is recorded with the tx it judged. */
function run(params: ExecuteSwapParams) {
  const sent: any[] = []
  const judged: Array<{ kind: string; tx: any }> = []
  const ctx = {
    wallet: {
      ethSignTx: async (tx: any) => {
        sent.push(structuredClone(tx))
        if (tx.txMetadata) throw { message_type: 'FAILURE', message_enum: 3, message: { code: 9, message: FLAT }, from_wallet: true }
        if (!isApprove(tx)) throw new Error('TEST_STOP_AT_SWAP')
        return { serializedTx: await signer.signTransaction({ chainId: tx.chainId, nonce: Number(tx.nonce), gasLimit: tx.gasLimit, to: tx.to, value: tx.value, data: tx.data, type: 2, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }) }
      },
    },
    protectSign: async (input: { tx: any; kind: string }, sign: () => Promise<any>) => {
      judged.push({ kind: input.kind, tx: structuredClone(input.tx) })
      return sign()
    },
    getFirmwareVersion: () => '7.16.0', getDeviceCapabilities: () => [1, 4, 33],
    getAllChains: () => CHAINS, getEvmRpcSource: () => 'eip155:1', getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
    isAdvancedModeEnabled: () => false, pushSubStage: () => {}, wrapSign: async (sign: () => Promise<any>) => sign(),
  } as any
  return executeSwap(params, ctx).then(() => undefined, (e: Error) => e).then((error) => ({ error, sent, judged }))
}

for (const [route, params] of [['THORChain router', thorParams], ['Relay', relayParams]] as const) {
  test(`${route}: a refused approve description is retried bare, and each attempt is protected with the tx it sent`, async () => {
    const { error, sent, judged } = await run(params)
    expect(error?.message).toBe('TEST_STOP_AT_SWAP')
    const approvals = sent.filter(isApprove)
    // Attached, refused, then the same approve once more with no description.
    expect(approvals.map((tx) => Boolean(tx.txMetadata))).toEqual([true, false])
    const { txMetadata: _refused, ...bare } = approvals[0]
    expect(approvals[1]).toEqual(bare)
    // The observation for the signature that went through never names the
    // refused description: one protected attempt per device attempt.
    const approvalJudged = judged.filter((j) => j.kind === 'approval').map((j) => j.tx)
    expect(approvalJudged.map((tx) => Boolean(tx.txMetadata))).toEqual([true, false])
    expect(approvalJudged[1]).toEqual(approvals[1])
  }, 30_000)
}
