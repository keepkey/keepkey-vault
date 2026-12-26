import { afterEach, expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { parseQuoteResponse } from '../src/bun/swap-parsing'
import type { ExecuteSwapParams } from '../src/shared/types'
import { fakeTronGrid } from './fixtures/fake-trongrid'
import { decodeTronTransfer } from '../src/bun/tron-preview'
import spl from './fixtures/solana/spl-token-transfers.json'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

// Isolated suite: exercise real preview/execution and native transfer builders,
// while stopping at the signing boundary. No device or network is contacted.
const builds: Array<{ kind: string; params: any }> = []
const pioneer = {
  GetAvailableAssets: async () => ({ data: [] }),
  BuildSolanaTransfer: async (params: any) => { builds.push({ kind: 'sol', params }); return { data: { serialized: 'fixture-native-sol' } } },
  BuildSolanaTransferToken: async (params: any) => { builds.push({ kind: 'spl', params }); return { data: { serialized: spl.usdtClassicTransfer.rawTxBase64 } } },
  GetAccountInfo: async (params: any) => { builds.push({ kind: 'xrp', params }); return { data: { Sequence: 42, ledger_index_current: 100, Balance: '100000000', OwnerCount: 0 } } },
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-near-build-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-near-build-test' } }))
// These synthetic orders exercise the transfer builders after verification.
// near-deposit-identity tests the production verifier, and near-refund-safety
// checks the unsigned/invalid orders are rejected before any builder runs.
let verifiedFixture: { address: string; originAsset: string } | undefined
mock.module('../src/bun/one-click-signature', () => ({
  signedOneClickDeposit: (response: any) => response?.quote?.depositAddress === verifiedFixture?.address ? verifiedFixture : undefined,
  signedOneClickProof: () => { throw new Error('Unexpected device order proof') },
}))
const { previewSwapBuild, executeSwap } = await import('../src/bun/swap')

test('an expired EVM router deadline is refused instead of silently extended', async () => {
  let signs = 0
  const ctx: any = { wallet: {}, getAllChains: () => CHAINS, getEvmRpcSource: () => { throw new Error('No network request expected') },
    pushSubStage: () => {}, wrapSign: async () => { signs++; throw new Error('No device request expected') } }
  const params: ExecuteSwapParams = { fromChainId: 'ethereum', toChainId: 'ripple', fromCaip: 'eip155:1/slip44:60',
    toCaip: CHAINS.find(c => c.id === 'ripple')!.caip, amount: '0.003', memo: '=:XRP.XRP:rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    inboundAddress: '0xVault', router: '0xRouter', expectedOutput: '6', expiry: Math.floor(Date.now() / 1000) - 1,
    fromAddressOverride: '0xSender', toAddressOverride: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh' }
  await expect(executeSwap(params, ctx)).rejects.toThrow(/expired/)
  expect(signs).toBe(0)
})

const sources = [
  { chain: 'solana', caip: CHAINS.find(chain => chain.id === 'solana')!.caip, amount: '0.25', kind: 'sol', asset: 'nep141:sol.omft.near', base: '250000000', deposit: 'ALUVVWPJb2XY1AXzh3mxAnGVGxgwbLvYZKufs5hk1kzK' },
  { chain: 'solana', caip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', amount: '12.345678', decimals: 6, kind: 'spl', asset: 'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near', base: '12345678', deposit: 'ALUVVWPJb2XY1AXzh3mxAnGVGxgwbLvYZKufs5hk1kzK' },
  { chain: 'ripple', caip: CHAINS.find(chain => chain.id === 'ripple')!.caip, amount: '10.123456', kind: 'xrp', asset: 'nep141:xrp.omft.near', base: '10123456', deposit: 'rDepositFixture' },
  { chain: 'tron', caip: CHAINS.find(chain => chain.id === 'tron')!.caip, amount: '10.123456', kind: 'trx', asset: 'nep141:tron.omft.near', base: '10123456', deposit: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax', sender: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax' },
  { chain: 'tron', caip: 'tron:0x2b6653dc/token:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amount: '12.345678', decimals: 6, kind: 'trc20', asset: 'nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near', base: '12345678', deposit: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax', sender: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax' },
]

for (const source of sources) test(`NEAR ${source.kind} plain deposit reaches its own transfer builder in preview and execution`, async () => {
  const network = source.chain === 'solana' ? 'sol' : source.chain === 'ripple' ? 'xrp' : 'tron'
  verifiedFixture = { address: source.deposit, originAsset: `nep141:${network}.omft.near` }
  const quote = parseQuoteResponse({ data: [{ integration: 'nearIntents', quote: {
    swapper: 'NEAR Intents', buyAmount: '0.01', amountOutMin: '0.0099', meta: { depositAddress: source.deposit },
    txs: [{ txParams: { to: source.deposit, recipientAddress: source.deposit, senderAddress: 'source-wallet', amount: source.amount } }],
  } }] }, { fromCaip: source.caip, toCaip: 'eip155:1/slip44:60' })
  expect(quote.relayTx).toBeUndefined()
  const params: ExecuteSwapParams = { fromCaip: source.caip, toCaip: 'eip155:1/slip44:60', fromChainId: source.chain, toChainId: 'ethereum',
    amount: source.amount, expectedOutput: quote.expectedOutput, inboundAddress: quote.inboundAddress, memo: quote.memo,
    integration: quote.integration, swapper: quote.swapper, relayTx: quote.relayTx, tokenDecimals: source.decimals,
    minimumOutput: quote.minimumOutput,
    fromAddressOverride: source.sender || 'source-wallet', toAddressOverride: '0x1111111111111111111111111111111111111111',
  }
  let signingBoundary = false
  const ctx: any = { wallet: { rippleGetAddress: async () => params.fromAddressOverride }, getAllChains: () => CHAINS, getEvmRpcSource: () => { throw new Error('EVM builder must never run') },
    getBtcXpub: () => undefined, getAllBtcXpubs: () => [], getFirmwareVersion: () => '7.16.0', isAdvancedModeEnabled: () => false,
    pushSubStage: () => {}, wrapSign: async () => { signingBoundary = true; throw new Error('TEST_STOP_BEFORE_DEVICE') },
  }
  builds.length = 0
  const grid = fakeTronGrid()
  let statusReads = 0, mintReads = 0
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (source.chain === 'ripple' && ['s1.ripple.com', 's2.ripple.com'].includes(url.hostname)) {
      return Response.json({ result: { state: { validated_ledger: { reserve_base: 1000000, reserve_inc: 200000 } } } })
    }
    if (url.origin === 'https://1click.chaindefuser.com' && url.pathname === '/v0/status') {
      expect(url.searchParams.get('depositAddress')).toBe(source.deposit)
      statusReads++
      return Response.json({ status: 'PENDING_DEPOSIT', quoteResponse: {
        quoteRequest: { refundTo: params.fromAddressOverride, refundType: 'ORIGIN_CHAIN',
          recipient: params.toAddressOverride, recipientType: 'DESTINATION_CHAIN', depositType: 'ORIGIN_CHAIN',
          originAsset: source.asset, destinationAsset: 'nep141:eth.omft.near',
          deadline: new Date(Date.now() + 3_600_000).toISOString() },
        quote: { depositAddress: source.deposit, amountIn: source.base, amountInFormatted: source.amount,
          amountOut: '10000000000000000', amountOutFormatted: '0.01', minAmountOut: '9900000000000000' },
      } })
    }
    if (source.chain === 'tron') return grid.handler(input, init)
    // The SPL build is checked against the mint's token program on mainnet RPC.
    const rpc = url.origin === 'https://api.mainnet-beta.solana.com' && init?.body ? JSON.parse(String(init.body)) : undefined
    if (source.kind === 'spl' && rpc?.method === 'getAccountInfo' && rpc.params?.[0] === 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB') {
      mintReads++
      return Response.json(spl.mintAccountInfo.Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB)
    }
    throw new Error(`unexpected fixture fetch: ${url.pathname}`)
  }) as typeof fetch
  const preview = await previewSwapBuild(params, ctx)
  if (source.kind === 'xrp') {
    expect(preview.unsignedTx.payment).toMatchObject({ amount: source.base, destination: source.deposit })
    expect(preview.unsignedTx.sequence).toBe('42')
  } else if (source.chain === 'tron') {
    const transfer = decodeTronTransfer(preview.unsignedTx.rawTx)
    expect(transfer.kind).toBe(source.kind === 'trc20' ? 'TRC-20 transfer' : 'TRX transfer')
    expect(transfer.units).toBe(BigInt(source.base))
    expect(transfer.to).toBe(source.deposit)
  } else {
    expect(builds[0]).toMatchObject({ kind: source.kind, params: { to: source.deposit, amount: source.base } })
    expect(preview.unsignedTx.rawTx).toBe(source.kind === 'spl' ? spl.usdtClassicTransfer.rawTxBase64 : 'fixture-native-sol')
  }
  await expect(executeSwap(params, ctx)).rejects.toThrow('TEST_STOP_BEFORE_DEVICE')
  expect(statusReads).toBe(1)
  expect(mintReads).toBe(source.kind === 'spl' ? 2 : 0)
  expect(signingBoundary).toBe(true)
  if (source.chain === 'tron') expect(grid.requests[source.kind === 'trc20' ? 'triggersmartcontract' : 'createtransaction']).toHaveLength(2)
  else expect(builds).toHaveLength(2)
})

test('unsupported non-EVM prebuilt transactions stop before the EVM builder or device', async () => {
  const params: ExecuteSwapParams = { fromCaip: CHAINS.find(chain => chain.id === 'ripple')!.caip, toCaip: 'eip155:1/slip44:60',
    fromChainId: 'ripple', toChainId: 'ethereum', amount: '10', expectedOutput: '0.01', inboundAddress: '', memo: '',
    fromAddressOverride: 'source-wallet', toAddressOverride: '0x1111111111111111111111111111111111111111', relayTx: { to: 'rDeposit', data: '0x12345678', value: '0', chainId: 0 },
  }
  const ctx: any = { wallet: { rippleGetAddress: async () => 'source-wallet' }, getAllChains: () => CHAINS, getEvmRpcSource: () => { throw new Error('EVM builder must never run') }, pushSubStage: () => {}, wrapSign: async () => { throw new Error('Device must never run') } }
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow('Unsupported prebuilt swap transaction for Ripple')
  await expect(executeSwap(params, ctx)).rejects.toThrow('Unsupported prebuilt swap transaction for Ripple')
})
