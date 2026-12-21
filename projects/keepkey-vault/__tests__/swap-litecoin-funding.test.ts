import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { hex } from '@scure/base'
import { RawTx, Transaction } from '@scure/btc-signer'
import { CHAINS } from '../src/shared/chains'
import type { ExecuteSwapParams } from '../src/shared/types'
import { trackedUtxoScriptPaths } from '../src/bun/watch-only-portfolio'
import { deviceOperationContext } from '../src/bun/device-operation'
import { createSwapQuoteLeases } from '../src/bun/swap-quote-lease'
import { assertNearIntentsPlainDeposit } from '../src/bun/near-intents-deposit'
import btcPayout from './fixtures/near-ltc-btc-deposit.json'

// Real preview, coin selection and execute up to the mocked signing boundary.
// The account path alone cannot identify the script of old Litecoin receipts.
const ltc = CHAINS.find(chain => chain.id === 'litecoin')!
const H = 0x80000000
const vault = 'ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9'
const receipt = 'ltc1qqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrspz4sk'
const recipient = '0x1111111111111111111111111111111111111111'
const params: ExecuteSwapParams = {
  fromChainId: ltc.id, fromCaip: ltc.caip, toChainId: 'ethereum', toCaip: 'eip155:1/slip44:60',
  amount: '2.28', expectedOutput: '0.03', inboundAddress: vault, memo: `=:ETH.ETH:${recipient}:1`,
  integration: 'thorchain', swapper: 'THORChain', fromAddressOverride: 'sender', toAddressOverride: recipient,
}
const key = ({ scriptType, addressNList: path }: any) => `${path[2] - H}/${path[0] - H}/${scriptType}`
const native = '0/84/p2wpkh', legacy = '0/44/p2pkh', nested = '0/49/p2sh-p2wpkh', oldNative = '0/44/p2wpkh'
function coin(id: number, value: number, purpose: number, script = 'p2wpkh') {
  const keyHash = '11'.repeat(20)
  const spk = script === 'p2pkh' ? '76a914' + keyHash + '88ac'
    : script === 'p2sh-p2wpkh' ? 'a914' + keyHash + '87' : '0014' + keyHash
  const bytes = RawTx.encode({
    version: 2, lockTime: 0, segwitFlag: true, witnesses: [[Uint8Array.of(1)]],
    inputs: [{ txid: new Uint8Array(32).fill(id), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xffffffff }],
    outputs: [{ amount: BigInt(value), script: hex.decode(spk) }],
  })
  return {
    txid: Transaction.fromRaw(bytes).id, vout: 0, value: String(value), confirmations: 10,
    path: `m/${purpose}'/2'/0'/0/${id}`, hex: hex.encode(bytes),
  }
}
type Coin = ReturnType<typeof coin> & { address?: string }
let amounts: Record<string, Coin[]>
let failed: string | undefined
let lookups: string[]
let history: string[]
const pioneer = {
  Quote: async () => ({ data: [{ integration: 'nearIntents', quote: {
    swapper: 'NEAR Intents', buyAmount: btcPayout.quote.amountOutFormatted, amountOutMin: '0.0002135331',
    meta: { depositAddress: btcPayout.quote.depositAddress, recipient: btcPayout.quoteRequest.recipient },
    txs: [{ txParams: { to: btcPayout.quote.depositAddress, recipientAddress: btcPayout.quote.depositAddress,
      senderAddress: btcPayout.quoteRequest.refundTo, amount: '0.25' } }],
  } }] }),
  ListUnspent: async ({ network, xpub }: any) => {
    if (network !== ltc.networkId) throw Error('Wrong network')
    lookups.push(xpub)
    if (failed === xpub) throw Error('offline')
    return { data: (amounts[xpub] || []).map(row => ({ ...row })) }
  },
  GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 3 } }),
  GetPubkeyInfo: async ({ xpub }: any) => {
    history.push(xpub)
    return { data: { tokens: xpub === native
      ? [{ name: 'used-change', path: "m/84'/2'/0'/1/4", transfers: 1 }]
      : xpub === oldNative ? [{ name: receipt, path: "m/44'/2'/0'/0/7", transfers: 1 }] : [] } }
  },
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture' }))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: '/private/tmp/vault-swap-ltc-test' } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: '/private/tmp/vault-swap-ltc-test' } }))
const { getSwapQuote, previewSwapBuild, executeSwap, litecoinSwapFunding } = await import('../src/bun/swap')
const { estimateUtxoFee } = await import('../src/bun/txbuilder/utxo')
const originalFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (async () => { throw Error('No network request expected') }) as typeof fetch
  amounts = { [native]: [coin(1, 6_000_000, 84)] }
  failed = undefined
  lookups = []
  history = []
})
afterEach(() => { globalThis.fetch = originalFetch })

function scenario() {
  const signed: any[] = []
  const ctx = {
    wallet: {
      getPublicKeys: async (requests: any[]) => requests.map(request => {
        expect(request.coin).toBe('Litecoin')
        expect(request.addressNList[1]).toBe(H + 2)
        return { xpub: key(request) }
      }),
      btcSignTx: async (tx: any) => { signed.push(tx); throw Error('STOP_BEFORE_DEVICE') },
      ethSignTx: async () => { throw Error('Unexpected EVM signing') },
    },
    getAllChains: () => CHAINS, getEvmRpcSource: () => undefined,
    getBtcXpub: () => { throw Error('Not BTC') }, getAllBtcXpubs: () => { throw Error('Not BTC') },
    pushSubStage: () => {}, wrapSign: (sign: () => Promise<any>) => sign(),
  }
  return { ctx, signed }
}

test('a real 1Click signature binds the LTC payment to the BTC account through recheck and execution', async () => {
  const clock = Date.now
  const btc = CHAINS.find(c => c.id === 'bitcoin')!
  const { ctx, signed } = scenario()
  const request = { fromCaip: ltc.caip, toCaip: btc.caip, amount: '0.25', slippageBps: 100,
    fromAddress: btcPayout.quoteRequest.refundTo, toAddress: btcPayout.quoteRequest.recipient,
    receiveAccount: { accountIndex: 1, scriptType: 'p2wpkh' as const } }
  const record = structuredClone(btcPayout)
  globalThis.fetch = (async url => {
    expect(String(url)).toBe('https://1click.chaindefuser.com/v0/status?depositAddress=' + btcPayout.quote.depositAddress)
    return Response.json({ status: 'PENDING_DEPOSIT', quoteResponse: record })
  }) as typeof fetch
  const wallet = { ...ctx.wallet, btcGetAddress: async (req: any) => {
    expect(req).toEqual({ addressNList: [H + 84, H, H + 1, 0, 0], coin: 'Bitcoin', scriptType: 'p2wpkh', showDisplay: false })
    return request.toAddress
  } }
  amounts[legacy] = [coin(2, 30_000_000, 44, 'p2pkh')]
  try {
    Date.now = () => Date.parse(record.timestamp) + 1_000
    const quote = await getSwapQuote(request)
    expect(quote.nearDepositIdentity).toEqual({ address: record.quote.depositAddress, network: ltc.networkId, verdict: 'verified' })
    expect(quote.minimumOutput).toBe('0.00021353')
    expect(quote.nearIntentsTracking?.minimumAmountOut).toBe(quote.minimumOutput)
    const leases = createSwapQuoteLeases()
    const issued = leases.issue(request, quote, { chainId: ltc.id, decimals: ltc.decimals } as any,
      { chainId: btc.id, decimals: btc.decimals } as any, 7, { quoteMaxAgeMs: 60_000 } as any)
    expect((await assertNearIntentsPlainDeposit(leases.nearDepositForRecheck(issued.quoteId!, 7))).verdict).toBe('verified')
    const claim = leases.claim({ ...issued, ...request, fromChainId: ltc.id, toChainId: btc.id, minimumOutput: '0' }, 7)
    expect(claim.params.minimumOutput).toBe('0.00021353')
    const { unsignedTx } = await previewSwapBuild(claim.params, { ...ctx, wallet })
    expect(unsignedTx.outputs[0]).toMatchObject({ address: record.quote.depositAddress, amount: '25000000' })
    record.signature = 'ed25519:' + '2'.repeat(88)
    await expect(executeSwap(claim.params, { ...ctx, wallet })).rejects.toThrow(/signature/)
    expect(signed).toHaveLength(0)
    record.signature = btcPayout.signature
    await expect(executeSwap(claim.params, { ...ctx, wallet })).rejects.toThrow('STOP_BEFORE_DEVICE')
    expect(signed).toHaveLength(1)
    expect(signed[0].outputs[0]).toMatchObject({ address: record.quote.depositAddress, amount: '25000000' })
  } finally { Date.now = clock }
})

test('LTC preview and signing preparation use all four branches and the same native change account', async () => {
  amounts[legacy] = [coin(2, 75_000_000, 44, 'p2pkh')]
  amounts[nested] = [coin(3, 75_000_000, 49, 'p2sh-p2wpkh')]
  amounts[oldNative] = [coin(4, 75_000_000, 44)]
  const { ctx, signed } = scenario()
  const { unsignedTx } = await previewSwapBuild(params, ctx)
  expect(lookups.sort()).toEqual([legacy, nested, native, oldNative].sort())
  expect(history).toEqual([native])
  expect(signed).toHaveLength(0)
  expect(unsignedTx.inputs).toHaveLength(4)
  for (const [id, purpose, type] of [[1, 84, 'p2wpkh'], [2, 44, 'p2pkh'], [3, 49, 'p2sh-p2wpkh'], [4, 44, 'p2wpkh']] as const) {
    expect(unsignedTx.inputs.find((i: any) => i.addressNList[4] === id)).toMatchObject({
      scriptType: type, addressNList: [H + purpose, H + 2, H, 0, id],
    })
  }
  expect(unsignedTx.outputs.find((o: any) => o.address === vault)?.amount).toBe('228000000')
  expect(unsignedTx.outputs.find((o: any) => o.isChange)).toMatchObject({
    scriptType: 'p2wpkh', addressNList: [H + 84, H + 2, H, 1, 5],
  })
  lookups = []
  await expect(executeSwap(params, ctx)).rejects.toThrow('STOP_BEFORE_DEVICE')
  expect(lookups.sort()).toEqual([legacy, nested, native, oldNative].sort())
  expect(signed).toEqual([unsignedTx])
})

test('a late Litecoin signature after Desktop cancellation never reaches broadcast', async () => {
  const { ctx } = scenario()
  let cancelled = false
  const stages: string[] = []
  const operation = { assertCurrent: () => { if (cancelled) throw Error('KeepKey request cancelled') } }
  const request = deviceOperationContext.run(operation, () => executeSwap({ ...params, amount: '0.03' }, {
    ...ctx, pushSubStage: stage => stages.push(stage),
    wallet: { ...ctx.wallet, btcSignTx: async () => {
      cancelled = true
      return { serializedTx: '00' }
    } },
  }))
  await expect(request).rejects.toThrow('KeepKey request cancelled')
  expect(stages).toContain('swap-signing')
  expect(stages).not.toContain('swap-broadcasting')
})

test('a real shortfall is still reported and never reaches signing', async () => {
  const { ctx, signed } = scenario()
  for (const build of [previewSwapBuild, executeSwap]) {
    await expect(build(params, ctx)).rejects.toThrow('Insufficient funds: have 0.06, need 2.28 LTC')
  }
  expect(signed).toHaveLength(0)
})

test('an unavailable branch is distinguished from an empty one, including for MAX', async () => {
  failed = oldNative
  const { ctx } = scenario()
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/Cannot verify your Litecoin balance/)
  await expect(previewSwapBuild({ ...params, isMax: true }, ctx)).rejects.toThrow(/Cannot send max/)
})

test('MAX fee estimation includes tracked accounts and uses the real script sizes', async () => {
  const { ctx } = scenario()
  const tracked = trackedUtxoScriptPaths(ltc, [
    { chainId: ltc.id, scriptType: 'p2pkh', xpub: 'stale', address: '', path: "m/44'/2'/3'" },
  ])
  const account = '3/44/p2wpkh'
  amounts[account] = [coin(5, 230_000_000, 44)]
  const funding = await litecoinSwapFunding(ltc, ctx.wallet, tracked)
  expect(funding.allXpubs).toHaveLength(8)
  expect(funding.xpub).toBe(native)
  const max = { ...params, isMax: true, amount: '2.36' }
  const estimate = await estimateUtxoFee(pioneer, ltc, { ...funding, ...max, to: vault })
  expect(estimate?.feeSat).toBeGreaterThan(0)
  expect(estimate!.netSat + estimate!.feeSat).toBe(236_000_000)
  expect(lookups).toHaveLength(8)
  expect(lookups).not.toContain('stale')
  const { unsignedTx } = await previewSwapBuild(max, { ...ctx, getTrackedUtxoPaths: () => tracked })
  expect(unsignedTx.inputs).toContainEqual(expect.objectContaining({
    addressNList: [H + 44, H + 2, H + 3, 0, 5], scriptType: 'p2wpkh',
  }))
  expect(unsignedTx.outputs.find((o: any) => o.address === vault)?.amount).toBe(String(estimate!.netSat))
  failed = account
  expect(await estimateUtxoFee(pioneer, ltc, { ...funding, ...max, to: vault })).toBeNull()
})

test('an incomplete or duplicate batch of keys stops before coin selection', async () => {
  const { ctx } = scenario()
  ctx.wallet.getPublicKeys = async () => []
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/Incomplete account keys/)
  ctx.wallet.getPublicKeys = async requests => requests.map(() => ({ xpub: native }))
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/Ambiguous account keys/)
  expect(lookups).toHaveLength(0)
})

test('duplicate outpoints cannot make a short wallet appear funded', async () => {
  const { ctx, signed } = scenario()
  amounts[native] = [coin(6, 150_000_000, 84)]
  amounts[nested] = [coin(6, 150_000_000, 49)]
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/duplicate/i)
  await expect(executeSwap(params, ctx)).rejects.toThrow(/duplicate/i)
  expect(signed).toHaveLength(0)
  const funding = await litecoinSwapFunding(ltc, ctx.wallet)
  expect(await estimateUtxoFee(pioneer, ltc, { ...funding, amount: params.amount, to: vault, isMax: true })).toBeNull()
})

test('the historical SegWit script survives address-based path enrichment', async () => {
  const { ctx } = scenario()
  amounts[oldNative] = [{ ...coin(7, 240_000_000, 44), address: receipt, path: '' }]
  const { unsignedTx } = await previewSwapBuild(params, ctx)
  expect(unsignedTx.inputs[0]).toMatchObject({ scriptType: 'p2wpkh', addressNList: [H + 44, H + 2, H, 0, 7] })
})

test('a missing legacy parent is fetched once per build and checked before signing', async () => {
  const { ctx } = scenario()
  const input = coin(8, 250_000_000, 44, 'p2pkh')
  amounts[legacy] = [{ ...input, hex: '' }]
  const lookup = mock(async () => ({ data: { data: { hex: input.hex } } }))
  const withLookup = Object.assign(pioneer, { LookupUtxoTx: lookup })
  try {
    const { unsignedTx } = await previewSwapBuild(params, ctx)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith({ networkId: ltc.networkId, txid: input.txid })
    expect(unsignedTx.inputs[0].hex).toBe(input.hex)
  } finally {
    Reflect.deleteProperty(withLookup, 'LookupUtxoTx')
  }
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/Missing previous Litecoin/)
})

test('wrong parent, value, output or script is rejected before signing', async () => {
  const { ctx, signed } = scenario()
  const valid = coin(8, 250_000_000, 44, 'p2pkh')
  for (const bad of [
    { ...valid, txid: 'ef'.repeat(32) }, { ...valid, value: '249000000' },
    { ...valid, vout: 1 }, coin(8, 250_000_000, 44, 'p2wpkh'),
  ]) {
    amounts[legacy] = [bad]
    await expect(executeSwap(params, ctx)).rejects.toThrow(/Previous Litecoin/)
  }
  expect(signed).toHaveLength(0)
})

test('missing input derivations never fall back to the first child for a Litecoin swap', async () => {
  const { ctx } = scenario()
  amounts[oldNative] = [{ ...coin(7, 240_000_000, 44), path: '' }]
  await expect(previewSwapBuild(params, ctx)).rejects.toThrow(/derivation path/)
})
