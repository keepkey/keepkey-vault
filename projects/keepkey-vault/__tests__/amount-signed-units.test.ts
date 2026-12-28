// KEEPKEY-294: the amount the form hands to buildTx lands unchanged, in base units, in the
// unsigned transaction the device signs, and amount + fee stays within the balance.
// Real builders with fake RPC replies; no device, network or signing.
//
// MAX is already covered by the real builders elsewhere in make test-unit:
//   ETH and Base/Optimism (L1 data fee):  evm-max-send.test.ts "native max subtracts…", "%s preserves a sub-gwei quote…"
//   ERC-20 6 and 18 decimals:             evm-max-send.test.ts "reads GetTokenBalance…", "ERC-20 max reserves one display quantum…"
//   ATOM (amount + fee < balance):        cosmos-max-send.test.ts "cosmos ATOM MsgSend MAX…"
//   SOL (fee reserved, live balance):     solana-transfer-fee.test.ts "regular native SOL max send…"
// This file adds the typed and USD-converted amounts for every family, and BTC MAX.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildEvmTx } from '../src/bun/txbuilder/evm'
import { buildCosmosTx } from '../src/bun/txbuilder/cosmos'
import { buildUtxoTx } from '../src/bun/txbuilder/utxo'
import { buildTx } from '../src/bun/txbuilder'
import { CHAINS } from '../src/shared/chains'
import { decimalToBaseUnits } from '../src/shared/max-send'
import { usdToCryptoAmount } from '../src/shared/locale'

const chain = (id: string) => CHAINS.find(c => c.id === id)!
const units = (amount: string, decimals: number) => decimalToBaseUnits(amount, decimals)!
const from = '0x000000000000000000000000000000000000bEEF'
const to = '0x000000000000000000000000000000000000dEaD'
const token = '0x000000000000000000000000000000000000c0fe'

let originalFetch: typeof fetch
beforeEach(() => { originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error('offline') }) as typeof fetch })
afterEach(() => { globalThis.fetch = originalFetch })

describe('EVM: value or transfer amount equals the entered amount', () => {
  const pioneer = (balance: string, tokenBalance = '1000') => ({
    // Base, Optimism and Arbitrum also read the live base fee: 0.003 gwei, well under every quote here.
    EvmReadRpc: async (body?: any) => ({ data: { success: true, data: body?.method === 'eth_getCode' ? '0x' : `0x${(3_000_000).toString(16).padStart(64, '0')}` } }),
    GetGasPriceByNetwork: async () => ({ data: '1' }),
    GetNonceByNetwork: async () => ({ data: { nonce: 7 } }),
    GetBalanceAddressByNetwork: async () => ({ data: { balance } }),
    GetTokenBalance: async () => ({ data: tokenBalance }),
  })
  // Typed, USD-converted ($100 at $2000) and one wei; ETH mainnet and Base.
  for (const id of ['ethereum', 'base']) for (const amount of ['0.123456789012345678', usdToCryptoAmount('100', 2000, 18), '0.000000000000000001']) {
    test(`${id} native ${amount}`, async () => {
      const balance = '1.5'
      const tx = await buildEvmTx(pioneer(balance), chain(id), { to, amount, fromAddress: from })
      expect(BigInt(tx.value)).toBe(units(amount, 18))
      expect(BigInt(tx.value) + BigInt(tx.gasLimit) * BigInt(tx.gasPrice) <= units(balance, 18)).toBe(true)
    })
  }
  for (const [decimals, amount, balance] of [[6, '12.345678', '250.5'], [6, usdToCryptoAmount('10', 0.9997, 6), '250.5'],
    [18, '1.000000000000000001', '1.000000000000000001'], [18, '0.000000000000000001', '1']] as const) {
    test(`ERC-20 ${decimals} decimals ${amount}`, async () => {
      const tx = await buildEvmTx(pioneer('1', balance), chain('ethereum'), { to, amount, fromAddress: from, caip: `eip155:1/erc20:${token}`, tokenDecimals: decimals })
      const encoded = BigInt('0x' + String(tx.data).slice(-64))
      expect(encoded).toBe(units(amount, decimals))
      expect(encoded <= units(balance, decimals)).toBe(true)
      expect(BigInt(tx.value)).toBe(0n)
    })
  }
  test('one wei over the token balance is refused, not signed', async () => {
    await expect(buildEvmTx(pioneer('1', '1'), chain('ethereum'), { to, amount: '1.000000000000000001', fromAddress: from, caip: `eip155:1/erc20:${token}`, tokenDecimals: 18 }))
      .rejects.toThrow()
  })
})

describe('Cosmos: MsgSend amount equals the entered amount, amount + fee within balance', () => {
  const atom = chain('cosmos')
  const address = 'cosmos1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
  const pioneer = (balance: string) => {
    const [whole, fraction = ''] = balance.split('.')
    globalThis.fetch = (async () => Response.json({ balances: [{ denom: 'uatom', amount: whole + fraction.padEnd(6, '0') }] })) as typeof fetch
    return { GetAccountInfo: async () => ({ data: { account: { account_number: '123', sequence: '4' } } }), GetPortfolioBalances: async () => ({ data: { balances: [{ balance }] } }) }
  }
  for (const amount of ['1.234567', usdToCryptoAmount('5', 8.5, 6), '0.000001']) {
    test(`ATOM ${amount}`, async () => {
      const result = await buildCosmosTx(pioneer('12'), atom, { to: address, amount, fromAddress: address })
      const sent = BigInt((result.tx.msg[0] as any).value.amount[0].amount)
      expect(sent).toBe(units(amount, 6))
      expect(sent + BigInt(result.tx.fee.amount[0].amount) <= units('12', 6)).toBe(true)
    })
  }
})

describe('Solana: lamports requested equal the entered amount', () => {
  // Pioneer serializes native SOL transfers (BuildSolanaTransfer); the lamports it is asked
  // for are the last amount Vault controls. The signed bytes come from that reply.
  for (const amount of ['1.123456789', usdToCryptoAmount('25', 150.25, 9), '0.000000001']) {
    test(`SOL ${amount}`, async () => {
      let requested: any
      const pioneer = { BuildSolanaTransfer: async (params: any) => { requested = params; return { data: { serialized: 'solana-transfer' } } } }
      const solanaAddress = '11111111111111111111111111111111'
      const result = await buildTx(pioneer, chain('solana'), { chainId: 'solana', to: solanaAddress, amount, fromAddress: solanaAddress })
      expect(BigInt(requested.amount)).toBe(units(amount, 9))
      expect(units(result.sentAmount!, 9)).toBe(units(amount, 9))
    })
  }
})

describe('Bitcoin: recipient output equals the entered amount; inputs = outputs + fee', () => {
  const BITCOIN = { id: 'bitcoin', coin: 'Bitcoin', symbol: 'BTC', networkId: 'bip122:000000000019d6689c085ae165831e93', decimals: 8, scriptType: 'p2wpkh' } as any
  const xpub = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
  const recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
  const BALANCE = 50_000_000 // 0.5 BTC in one coin
  const pioneer = {
    ListUnspent: async () => ({ data: [{ txid: 'c00b24b617db136acba4d831e31727319e6917123934f9f8b5253c7f0e89a5b6', vout: 0, value: String(BALANCE),
      confirmations: 12, address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', path: "m/84'/0'/0'/0/0", hex: '00' }] }),
    GetFeeRateByNetwork: async () => ({ data: { slow: 5, average: 5, fast: 5 } }),
    GetPubkeyInfo: async () => ({ data: [] }),
  }
  const build = (amount: string, isMax = false) => buildUtxoTx(pioneer, BITCOIN, {
    to: recipient, amount, isMax, xpub, accountPath: [0x80000000 + 84, 0x80000000, 0x80000000], scriptTypeOverride: 'p2wpkh',
  })
  const balanced = (tx: any) => {
    const inputs = tx.inputs.reduce((sum: bigint, i: any) => sum + BigInt(i.amount), 0n)
    const outputs = tx.outputs.reduce((sum: bigint, o: any) => sum + BigInt(o.amount), 0n)
    expect(inputs).toBe(BigInt(BALANCE))
    expect(outputs + units(tx.fee, 8)).toBe(inputs)
    expect(units(tx.fee, 8) > 0n).toBe(true)
  }
  for (const amount of ['0.12345678', usdToCryptoAmount('12.34', 97345.12, 8), '0.00001']) {
    test(`BTC ${amount}`, async () => {
      const tx: any = await build(amount)
      expect(tx.outputs.find((o: any) => o.addressType === 'spend' && o.address === recipient).amount).toBe(String(units(amount, 8)))
      balanced(tx)
    })
  }
  test('BTC MAX sends the balance minus the fee, with no change', async () => {
    const tx: any = await build('0', true)
    expect(tx.outputs).toHaveLength(1)
    balanced(tx)
  })
})
