import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import type { ExecuteSwapParams } from '../src/shared/types'

// Audit v9 V9-3: a DOGE THORChain deposit whose change could not pay the
// 1-DOGE minimum fee was cut by the fee, so the router got less than the memo
// quoted and refunded. Real executeSwap and UTXO builder; signing stops at the
// device boundary. No device or network is used.
const XPUB = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
const VAULT = 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L'
const RECIPIENT = '0x1111111111111111111111111111111111111111'
const utxo = (value: number, vout: number) => ({
  txid: 'c00b24b617db136acba4d831e31727319e6917123934f9f8b5253c7f0e89a5b6', vout, value: String(value),
  confirmations: 12, address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', path: "m/44'/3'/0'/0/0", hex: '00',
})
let utxos: any[] = []
const pioneer = {
  ListUnspent: async () => ({ data: utxos }),
  GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 1, fast: 1 } }),
  GetPubkeyInfo: async () => ({ data: [] }),
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-swap-utxo-deposit-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-swap-utxo-deposit-test' } }))
const { executeSwap } = await import('../src/bun/swap')

const originalFetch = globalThis.fetch
beforeEach(() => { globalThis.fetch = (async () => { throw new Error('No network request expected') }) as typeof fetch })
afterEach(() => { globalThis.fetch = originalFetch })

const dogeCaip = CHAINS.find(c => c.id === 'dogecoin')!.caip
const params: ExecuteSwapParams = {
  fromChainId: 'dogecoin', toChainId: 'ethereum', fromCaip: dogeCaip, toCaip: 'eip155:1/slip44:60',
  amount: '100', expectedOutput: '0.01', inboundAddress: VAULT, memo: `=:ETH.ETH:${RECIPIENT}:1`,
  integration: 'thorchain', swapper: 'THORChain',
  fromAddressOverride: 'DSender', toAddressOverride: RECIPIENT,
}

const run = async () => {
  const signed: any[] = []
  const ctx: any = {
    wallet: {
      getPublicKeys: async () => [{ xpub: XPUB }],
      btcSignTx: async (tx: any) => { signed.push(tx); throw new Error('TEST_STOP_BEFORE_DEVICE') },
    },
    getAllChains: () => CHAINS, getEvmRpcSource: () => undefined, getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
    pushSubStage: () => {}, wrapSign: async (sign: () => Promise<any>) => sign(),
  }
  const error = await executeSwap(params, ctx).then(() => undefined, (e: Error) => e)
  return { signed, message: error?.message }
}

test('a THORChain DOGE deposit reaches the device at exactly the quoted amount', async () => {
  // 100.5 DOGE leaves ~0.5 DOGE change: not enough for the 1-DOGE fee floor.
  utxos = [utxo(10_050_000_000, 0), utxo(500_000_000, 1)]
  const { signed, message } = await run()
  expect(message).toBe('TEST_STOP_BEFORE_DEVICE')
  expect(signed).toHaveLength(1)
  expect(signed[0].outputs.find((o: any) => o.address === VAULT)?.amount).toBe('10000000000')
})

test('a wallet that cannot pay the deposit and the 1-DOGE fee is refused before signing', async () => {
  utxos = [utxo(10_050_000_000, 0)]
  const { signed, message } = await run()
  expect(message).toMatch(/minimum 1 DOGE/)
  expect(signed).toHaveLength(0)
})
