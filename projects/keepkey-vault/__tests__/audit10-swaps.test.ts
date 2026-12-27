import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { ethers } from 'ethers'
import { CHAINS } from '../src/shared/chains'
import type { ExecuteSwapParams } from '../src/shared/types'

// Audit v10 swap findings. Real executeSwap, swap builders and quote parser;
// Pioneer, NEAR Intents and the device are fixtures. No network is used.
const XPUB = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
const DOGE_DEPOSIT = 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L'
const EVM_RECIPIENT = '0x1111111111111111111111111111111111111111'
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const RELAY_SPENDER = '0x000000000000000000000000000000000000c0fe'
const BTC_CAIP = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
// A throwaway key that signs fixture transactions only; nothing is broadcast.
const signer = new ethers.Wallet('0x' + '22'.repeat(32))

let utxos: any[] = []
let nativeBalance = '1'
let decimals: () => Promise<any>
const broadcasts: string[] = []
const pioneer: Record<string, unknown> = {
  ListUnspent: async () => ({ data: utxos }),
  GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 1, fast: 1 } }),
  GetPubkeyInfo: async () => ({ data: [] }),
  GetAvailableAssets: async () => ({ data: [] }),
  GetGasPriceByNetwork: async () => ({ data: { average: 20 } }),
  GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
  GetBalanceAddressByNetwork: async () => ({ data: { nativeBalance } }),
  GetTokenDecimals: () => decimals(),
  GetTokenBalance: async () => ({ data: { data: '100' } }),
  GetTokenAllowance: async () => ({ data: { data: { allowance: '5000000' } } }), // 5 USDT left over
  EvmReadRpc: async () => ({ data: { data: '0x' } }),
  Broadcast: async ({ serialized }: { serialized: string }) => {
    broadcasts.push(serialized)
    return { data: { txid: ethers.utils.keccak256(serialized) } }
  },
  LookupTx: async ({ txid }: { txid: string }) => ({ data: { data: { receipt: { transactionHash: txid, from: signer.address, status: 1, gasUsed: 46000, blockNumber: 1 } } } }),
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
// V10-1 exercises the amount check on a verified synthetic Dogecoin order.
// Invalid and missing signatures are covered separately in near-refund-safety.
mock.module('../src/bun/one-click-signature', () => ({
  signedOneClickDeposit: (response: any) => response?.quote?.depositAddress === DOGE_DEPOSIT
    ? { address: DOGE_DEPOSIT, originAsset: 'nep141:doge.omft.near' } : undefined,
  signedOneClickProof: () => { throw new Error('Unexpected device order proof') },
}))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-audit10-swaps-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-audit10-swaps-test' } }))
const { executeSwap } = await import('../src/bun/swap')
const { parseQuoteResponse } = await import('../src/bun/swap-parsing')

const originalFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (async () => { throw new Error('No network request expected') }) as typeof fetch
  nativeBalance = '1'
  decimals = async () => ({ data: { decimals: 6 } })
  broadcasts.length = 0
})
afterEach(() => { globalThis.fetch = originalFetch })

const evmContext = (signed: any[], stopAt: number) => ({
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

// Relay USDT → ETH. Swap gas: 240000 (200000 buffered) × 30 gwei = 0.0072 ETH; each approve 80000 × 30 gwei = 0.0024 ETH.
const relayUsdt: ExecuteSwapParams = {
  fromChainId: 'ethereum', toChainId: 'ethereum', fromCaip: `eip155:1/erc20:${USDT}`, toCaip: 'eip155:1/slip44:60',
  amount: '10', expectedOutput: '0.004', inboundAddress: '', memo: '', integration: 'relay', swapper: 'Relay',
  fromAddressOverride: signer.address, toAddressOverride: signer.address,
  relayTx: { to: RELAY_SPENDER, data: '0x12345678' + '0'.repeat(64), value: '0', chainId: 1,
    gasLimit: '200000', maxFeePerGas: '30000000000', maxPriorityFeePerGas: '1000000000' },
}

test('V10-1: a NEAR Intents UTXO deposit short of the quoted amount is refused before signing', async () => {
  // 105 DOGE quoted, but a MAX build delivers 105 DOGE minus the 1-DOGE fee floor.
  utxos = [{ txid: 'c00b24b617db136acba4d831e31727319e6917123934f9f8b5253c7f0e89a5b6', vout: 0, value: '10500000000',
    confirmations: 12, address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', path: "m/44'/3'/0'/0/0", hex: '00' }]
  globalThis.fetch = (async (input: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (url.origin !== 'https://1click.chaindefuser.com') throw new Error(`unexpected fetch ${url}`)
    return Response.json({ status: 'PENDING_DEPOSIT', quoteResponse: {
      quoteRequest: { refundTo: 'DSender', refundType: 'ORIGIN_CHAIN', recipient: EVM_RECIPIENT, recipientType: 'DESTINATION_CHAIN',
        depositType: 'ORIGIN_CHAIN', deadline: new Date(Date.now() + 3_600_000).toISOString(),
        originAsset: 'nep141:doge.omft.near', destinationAsset: 'nep141:eth.omft.near' },
      quote: { depositAddress: DOGE_DEPOSIT, amountIn: '10500000000', amountInFormatted: '105.0',
        amountOut: '10000000000000000', amountOutFormatted: '0.01', minAmountOut: '9900000000000000' },
    } })
  }) as typeof fetch
  const signed: any[] = []
  const ctx: any = {
    wallet: { getPublicKeys: async () => [{ xpub: XPUB }], btcSignTx: async (tx: any) => { signed.push(tx); throw new Error('TEST_STOP_BEFORE_DEVICE') } },
    getAllChains: () => CHAINS, getEvmRpcSource: () => undefined, getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
    pushSubStage: () => {}, wrapSign: async (sign: () => Promise<any>) => sign(),
  }
  const params: ExecuteSwapParams = {
    fromChainId: 'dogecoin', toChainId: 'ethereum', fromCaip: CHAINS.find(c => c.id === 'dogecoin')!.caip, toCaip: 'eip155:1/slip44:60',
    amount: '105', isMax: true, expectedOutput: '0.01', minimumOutput: '0.0099', inboundAddress: DOGE_DEPOSIT, memo: '',
    integration: 'nearIntents', swapper: 'NEAR Intents', fromAddressOverride: 'DSender', toAddressOverride: EVM_RECIPIENT,
  }
  await expect(executeSwap(params, ctx)).rejects.toThrow(/NEAR Intents: deposit shortfall/)
  expect(signed).toHaveLength(0)
})

test('V10-2: a Relay route from a source Desktop cannot bind (Bitcoin, TRON) is refused; another route is chosen', () => {
  const requestId = '0x' + 'ab'.repeat(32)
  const relay = (txParams: Record<string, unknown>) => ({ integration: 'relay', quote: {
    source: 'relay', swapper: 'Relay', buyAmount: '0.05', amountOutMin: '0.049', relayRequestId: requestId,
    txs: [{ txParams }],
    raw: { requestId, details: { recipient: EVM_RECIPIENT }, steps: [{ id: 'deposit', requestId, items: [{ data: { psbt: '70736274ff' } }] }] },
  } })
  const thorchain = { integration: 'thorchain', quote: { buyAmount: '0.04',
    raw: { inbound_address: 'bc1qvaultaddress' }, txs: [{ txParams: { memo: `=:ETH.ETH:${EVM_RECIPIENT}:4000000`, vaultAddress: 'bc1qvaultaddress' } }] } }
  const btc = { fromCaip: BTC_CAIP, toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
  const btcRelay = relay({ to: 'bc1qrelaysolverdepositaddress', memo: requestId })
  expect(() => parseQuoteResponse([btcRelay], btc)).toThrow(/cannot check a Relay deposit from bip122/)
  expect(parseQuoteResponse([btcRelay, thorchain], btc).integration).toBe('thorchain')

  const tron = { fromCaip: CHAINS.find(c => c.id === 'tron')!.caip, toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
  const tronRelay = relay({ to: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax', data: '0x12345678' + '0'.repeat(64), value: '0' })
  expect(() => parseQuoteResponse([tronRelay], tron)).toThrow(/cannot check a Relay deposit from tron/)
})

test('V10-4: Relay reserves gas for both approvals and signs nothing when only one fits', async () => {
  // Covers the swap and one approve (0.0096 ETH) but not approve(0) + approve(amount) + swap (0.012 ETH).
  nativeBalance = '0.011'
  const signed: any[] = []
  await expect(executeSwap(relayUsdt, evmContext(signed, 3))).rejects.toThrow(/Insufficient ETH for Relay transaction/)
  expect(signed).toHaveLength(0)
  expect(broadcasts).toHaveLength(0)
})

test('V10-12: Relay refuses an ERC-20 swap whose token decimals cannot be read instead of skipping the approve', async () => {
  decimals = async () => { throw new Error('decimals service down') }
  const signed: any[] = []
  await expect(executeSwap(relayUsdt, evmContext(signed, 1))).rejects.toThrow(/allowance/i)
  expect(signed).toHaveLength(0)
})

test('Relay refuses an ERC-20 swap when the token balance is below the amount, instead of signing a revert', async () => {
  pioneer.GetTokenBalance = async () => ({ data: { data: '1' } }) // 1 USDT, swap needs 10
  const signed: any[] = []
  try {
    await expect(executeSwap(relayUsdt, evmContext(signed, 1))).rejects.toThrow(/Insufficient/)
    expect(signed).toHaveLength(0)
  } finally { pioneer.GetTokenBalance = async () => ({ data: { data: '100' } }) }
})

test('a NEAR token payment that asks for an approval is refused before anything is signed', async () => {
  const signed: any[] = []
  await expect(executeSwap({ ...relayUsdt, integration: 'nearIntents', swapper: 'NEAR Intents' }, evmContext(signed, 1))).rejects.toThrow(/NEAR Intents.*approval/)
  expect(signed).toHaveLength(0)
  expect(broadcasts).toHaveLength(0)
})

test('an XRP swap quoted for another account is refused: the KeepKey signs with the first one', async () => {
  const signed: any[] = []
  const wallet = { rippleGetAddress: async () => 'rFirstAccount', rippleSignTx: async (tx: any) => { signed.push(tx); throw new Error('TEST_STOP_BEFORE_DEVICE') } }
  await expect(executeSwap({ fromChainId: 'ripple', toChainId: 'ethereum', fromCaip: CHAINS.find(c => c.id === 'ripple')!.caip, toCaip: 'eip155:1/slip44:60',
    amount: '25', expectedOutput: '0.01', minimumOutput: '0.0099', inboundAddress: 'rVault', memo: `=:ETH.ETH:${EVM_RECIPIENT}:990000`, integration: 'thorchain', swapper: 'THORChain',
    fromAddressOverride: 'rSecondAccount', toAddressOverride: EVM_RECIPIENT }, { ...evmContext([], 1), wallet } as any)).rejects.toThrow('This quote belongs to another account')
  expect(signed).toHaveLength(0)
})
