// A swap from an added account (shared/chain-accounts.ts) is built and signed with that account's path and address.
import { expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { parseAccountPath } from '../src/shared/chain-accounts'
import type { ExecuteSwapParams, SwapAsset, SwapQuote, SwapQuoteParams } from '../src/shared/types'
import { createSwapQuoteLeases } from '../src/bun/swap-quote-lease'
import { assessSwapRisk } from '../src/shared/swap-risk'

const RECIPIENT = '0x1111111111111111111111111111111111111111'
const ONE = parseAccountPath("m/44'/931'/1'/0/0")
const thor = CHAINS.find(c => c.id === 'thorchain')!
const addressOf = (path: number[]) => `thor1-${path.join('/')}`
const builds: any[] = [], derived: number[][] = []
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => ({ GetAvailableAssets: async () => ({ data: [] }) }), getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-path-account-swap-test' } }))
mock.module('../src/bun/txbuilder', () => ({
  normalizeBchAddress: (address: string) => address,
  buildTx: async (_pioneer: any, chain: any, params: any) => { builds.push({ path: chain.defaultPath, from: params.fromAddress }); throw new Error('fixture builder reached') },
}))
const { executeSwap, previewSwapBuild } = await import('../src/bun/swap')

const params = (extra: Partial<ExecuteSwapParams>) => ({
  fromChainId: 'thorchain', toChainId: 'ethereum', fromCaip: thor.caip, toCaip: 'eip155:1/slip44:60',
  amount: '10', memo: `=:ETH.ETH:${RECIPIENT}`, inboundAddress: '', expectedOutput: '0.01', integration: 'thorchain', swapper: 'THORChain',
  toAddressOverride: RECIPIENT, ...extra,
}) as ExecuteSwapParams
const ctx = {
  wallet: { thorchainGetAddress: async ({ addressNList }: any) => { derived.push(addressNList); return { address: addressOf(addressNList) } } },
  getAllChains: () => CHAINS, getEvmRpcSource: () => undefined, getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
  wrapSign: (sign: any) => sign(), pushSubStage: () => {}, getFirmwareVersion: () => '7.14.2',
} as any
const reset = () => { builds.length = 0; derived.length = 0 }

test('the added account builds and signs the swap, and the preview shows the same', async () => {
  reset()
  const swap = params({ fromPath: ONE, fromAddressOverride: addressOf(ONE) })
  await expect(executeSwap(swap, ctx)).rejects.toThrow('fixture builder reached')
  await expect(previewSwapBuild(swap, ctx)).rejects.toThrow('fixture builder reached')
  expect(builds).toEqual([{ path: ONE, from: addressOf(ONE) }, { path: ONE, from: addressOf(ONE) }])
})

test('a quote made for another account is refused before anything is built', async () => {
  reset()
  await expect(executeSwap(params({ fromPath: ONE, fromAddressOverride: addressOf(thor.defaultPath) }), ctx)).rejects.toThrow('This quote belongs to another account')
  expect(builds).toEqual([])
})

test('the coin\'s own account swaps as before', async () => {
  reset()
  await expect(executeSwap(params({ fromAddressOverride: addressOf(thor.defaultPath) }), ctx)).rejects.toThrow('fixture builder reached')
  expect(builds).toEqual([{ path: thor.defaultPath, from: addressOf(thor.defaultPath) }])
  expect(derived).toEqual([])
})

test('a path for a coin without such accounts, or an unreadable one, is refused', async () => {
  reset()
  await expect(executeSwap({ ...params({ fromPath: ONE }), fromChainId: 'ethereum' }, ctx)).rejects.toThrow('does not take an account path')
  await expect(executeSwap(params({ fromPath: [1.5, -1] }), ctx)).rejects.toThrow('An account path has')
  expect(builds).toEqual([])
})

test('the quote keeps its account: it cannot be changed, dropped or added when the swap runs', () => {
  const from = { chainId: 'thorchain', decimals: 8 } as SwapAsset, to = { chainId: 'ethereum', decimals: 18 } as SwapAsset
  const quote: SwapQuote = { inboundAddress: '', memo: '', expectedOutput: '6', minimumOutput: '5.9', fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 60, slippageBps: 100, integration: 'thorchain', swapper: 'THORChain' }
  const risk = assessSwapRisk({ inputAmount: 10, expectedAmount: 6, minimumAmount: 5.9, fromPriceUsd: 1, toPriceUsd: 1.6, sameAssetUnits: false })
  const claim = (quoted: number[] | undefined, asked: number[] | undefined) => {
    const leases = createSwapQuoteLeases()
    const request: SwapQuoteParams = { fromCaip: thor.caip, toCaip: 'eip155:1/slip44:60', amount: '10', fromAddress: 'sender', toAddress: RECIPIENT, fromPath: quoted }
    const issued = leases.issue(request, quote, from, to, 1, risk)
    return leases.claim({ ...params({ fromPath: asked }), quoteId: issued.quoteId, memo: '', expectedOutput: '6' }, 1)
  }
  expect(claim(ONE, ONE).params.fromPath).toEqual(ONE)
  expect(claim(undefined, undefined).params.fromPath).toBeUndefined()
  for (const [quoted, asked] of [[ONE, undefined], [undefined, ONE], [ONE, thor.defaultPath]]) {
    expect(() => claim(quoted, asked)).toThrow('Swap quote mismatch: source account path')
  }
})
