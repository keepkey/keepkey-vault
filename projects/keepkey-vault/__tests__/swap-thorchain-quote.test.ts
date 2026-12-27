import { expect, mock, test } from 'bun:test'

// Real answers of the quote server on 26 Dec 2026: THORChain with its fixed 3 % minimum, and NEAR Intents.
const ETH = '0x73d0385F4d8E00C5e6504C6030F47BF6212736A8'
const XRP_CAIP = 'ripple:4109c6f2045fc7eff4cde8f9905d19c2/slip44:144', BTC_CAIP = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
let near = false
const pioneer = {
  GetAvailableAssets: async () => ({ data: [] }),
  Quote: async (params: any) => {
    const xrp = params.sellAsset === XRP_CAIP, to = near ? 'r4ZJ3WhSp38McWK1Mf6ociajpPRby1mYLZ' : xrp ? 'rNRPkUnjCMcz4MeSoKiJJ9vkcSnzHfaEzU' : 'bc1q62jdkwdwxhuxrtdz85e2gftc50fshnf3u7ze8w'
    const memo = near ? undefined : `=:ETH.ETH:${ETH}:12050496:keep:30`
    return [{ integration: near ? 'nearIntents' : 'thorchain', quote: {
      source: near ? 'near-intents' : 'thorchain', ...(near ? { swapper: 'NEAR Intents' } : {}),
      amountOut: '0.12423192', amountOutMin: near ? '0.12298960' : '0.12050496', buyAmount: '0.12423192', memo, inbound_address: to,
      txs: [{ type: near ? 'transfer' : 'deposit', chain: params.sellAsset.split('/')[0],
        txParams: { to, recipientAddress: to, senderAddress: params.senderAddress, amount: params.sellAmount, token: params.sellAsset, memo } }],
    } }]
  },
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-swap-thorchain-quote-test' } }))
// NEAR's own record of the order, which Desktop checks before it shows the deposit address.
globalThis.fetch = (async (url: any) => {
  if (!near || !String(url).includes('r4ZJ3WhSp38McWK1Mf6ociajpPRby1mYLZ')) throw new Error(`unexpected request ${url}`)
  return Response.json({ status: 'PENDING_DEPOSIT', quoteResponse: {
    quoteRequest: { depositType: 'ORIGIN_CHAIN', refundTo: 'rNaqKtKrMSwpwZSzRckPf7S96DkimjkF4H', refundType: 'ORIGIN_CHAIN',
      recipient: ETH, recipientType: 'DESTINATION_CHAIN', deadline: new Date(Date.now() + 3_600_000).toISOString() },
    quote: { depositAddress: 'r4ZJ3WhSp38McWK1Mf6ociajpPRby1mYLZ' } } })
}) as unknown as typeof fetch
const { getSwapQuote } = await import('../src/bun/swap')
const sell = (fromCaip: string, slippageBps: number, firmwareVersion = '7.14.2') => getSwapQuote({
  fromCaip, toCaip: 'eip155:1/slip44:60', amount: fromCaip === XRP_CAIP ? '120' : '0.004', slippageBps, toAddress: ETH,
  fromAddress: fromCaip === XRP_CAIP ? 'rNaqKtKrMSwpwZSzRckPf7S96DkimjkF4H' : 'bc1qannfxke2tfd4l7vhepehpvt05y83v3qsf6nfkk',
} as any, { firmwareVersion })

test('XRP is not quoted through THORChain on firmware that drops the memo', async () => {
  near = false
  await expect(sell(XRP_CAIP, 300)).rejects.toThrow('firmware 7.14.2 cannot sign the memo')
  await expect(sell(XRP_CAIP, 100)).rejects.toThrow('firmware 7.14.2 cannot sign the memo') // the real reason, not the tolerance
  expect((await sell(XRP_CAIP, 300, '7.17.0')).memo).toStartWith('=:ETH.ETH:')
})
test('XRP through NEAR needs no memo and stays available', async () => {
  near = true
  const quote = await sell(XRP_CAIP, 100)
  expect(quote.memo).toBeFalsy()
  expect(quote.inboundAddress).toBe('r4ZJ3WhSp38McWK1Mf6ociajpPRby1mYLZ')
})
test('a route that only offers 3 % says how to use it', async () => {
  near = false
  await expect(sell(BTC_CAIP, 100)).rejects.toThrow('To use it, set the slippage to 3.00%')
  expect((await sell(BTC_CAIP, 300)).minimumOutput).toBe('0.12050496')
})
