import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { type EthereumSignTx, EthereumTxRequest } from '@keepkey/device-protocol/lib/messages-ethereum_pb'
import { BinaryReader } from 'google-protobuf'
import { ethers } from 'ethers'
import { CHAINS } from '../src/shared/chains'
import { utxoAccountScriptPaths } from '../src/bun/chain-scan'
import { createSwapQuoteLeases, type NearZcashReviewPhase } from '../src/bun/swap-quote-lease'
import { nearOrderFixture } from './fixtures/near-swap-order-fixture'

// The same public, unfunded allallall emulator fixture as python-keepkey.
// Real quote parser, lease, HDWallet ETH signing, order wire and signer recovery.
// No device, RPC or live broadcast. Pioneer and every fetch are local fixtures.
const fixtureWords = Array(12).fill('all').join(' ')
const emulator = ethers.Wallet.fromMnemonic(fixtureWords)
const otherAccount = ethers.Wallet.fromMnemonic(fixtureWords, "m/44'/60'/0'/0/1")
function route({ terms, expected }: ReturnType<typeof nearOrderFixture>, minimum: string) {
  const { deposit, from } = expected
  return { integration: 'nearIntents', quote: {
    swapper: 'NEAR Intents', buyAmount: terms.amountOutFormatted, amountOutMin: minimum,
    txs: [{ txParams: { to: deposit, recipientAddress: deposit, senderAddress: from, chainId: 1, data: '0x',
      value: ethers.utils.hexlify(BigInt(terms.amountIn)), gasLimit: '21000',
      maxFeePerGas: '3000000000', maxPriorityFeePerGas: '1000000000' } }],
  } }
}

let selected: ReturnType<typeof route>
let balance: string
const events: string[] = []
const pioneer = {
  Quote: async () => ({ data: [selected] }),
  GetGasPriceByNetwork: async () => ({ data: { average: 2 } }),
  GetNonceByNetwork: async () => ({ data: { nonce: 2_000_000_000 } }),
  GetBalanceAddressByNetwork: async () => ({ data: { nativeBalance: balance } }),
  Broadcast: async ({ serialized }: { serialized: string }) => {
    events.push('broadcast')
    return { data: { txid: ethers.utils.keccak256(serialized) } }
  },
}
const paths = { userData: '/tmp/kk-near-eth-swap-routing-unused' }
mock.module('electrobun/main', () => ({ Utils: { paths } }))
mock.module('electrobun/main/utils', () => ({ paths }))
mock.module('../src/bun/pioneer', () => ({
  getPioneer: async () => pioneer, getPioneerApiBase: () => 'https://fixture.invalid', getQueryKey: () => 'fixture',
}))
const { executeSwap, getSwapQuote, previewSwapBuild } = await import('../src/bun/swap')
const originalFetch = globalThis.fetch, originalNow = Date.now

for (const id of ['eth-zec-fee', 'eth-ltc'] as const) describe(id, () => {
  const fixture = nearOrderFixture(id)
  const { terms, now, expected, signature } = fixture
  const { fromCaip, toCaip, from, recipient, deposit, amount, slippageBps } = expected
  const request = { fromCaip, toCaip, amount, fromAddress: from, toAddress: recipient, slippageBps }
  const capabilities = [38, 39]
  const path = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
  const ltc = id === 'eth-ltc'
  const toChainId = ltc ? 'litecoin' : 'zcash'
  const minimum = ltc ? '0.34767962' : '0.02125917'
  const payoutPath = (account: number) => ltc ? [0x80000054, 0x80000002, 0x80000000 + account, 0, 0] : [0x8000002c, 0x80000085, 0x80000000, 0, 0]
  let status: ReturnType<typeof nearOrderFixture>['status']
  let clock: number, session: number
  let signingAccount: ethers.Wallet
  let afterOrder: () => void, afterPayment: () => void
  beforeEach(() => {
    events.length = 0
    selected = route(fixture, minimum)
    signingAccount = emulator
    status = nearOrderFixture(id).status
    balance = '1'
    session = 1
    clock = now
    afterOrder = afterPayment = () => {}
    Date.now = () => clock
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/v1/evm/schema')) return new Response(null, { status: 404 })
      if (String(url).toLowerCase() !== ('https://1click.chaindefuser.com/v0/status?depositAddress=' + deposit).toLowerCase() ||
          (init?.method ?? 'GET') !== 'GET') throw Error('Unexpected fixture request')
      events.push('status')
      return Response.json(status)
    }) as typeof fetch
  })
  afterEach(() => { Date.now = originalNow; globalThis.fetch = originalFetch })

  // Build the mock device reply from the actual wire fields, without changing
  // the production SDK, the Ethereum transaction parser or the sender check.
  function signFixture(tx: EthereumSignTx) {
    expect(tx.getAddressNList()).toEqual(path)
    expect(tx.getChainId()).toBe(1)
    expect(ethers.utils.hexlify(tx.getTo_asU8())).toBe(deposit.toLowerCase())
    expect(ethers.BigNumber.from(tx.getValue_asU8()).toString()).toBe(terms.amountIn)
    expect(tx.getDataInitialChunk_asU8()).toHaveLength(0)
    const unsigned = {
      chainId: 1, nonce: ethers.BigNumber.from(tx.getNonce_asU8()).toNumber(), gasLimit: tx.getGasLimit_asU8(),
      to: deposit, value: tx.getValue_asU8(), data: '0x',
      ...(tx.hasMaxFeePerGas()
        ? { type: 2, maxFeePerGas: tx.getMaxFeePerGas_asU8(), maxPriorityFeePerGas: tx.getMaxPriorityFeePerGas_asU8() }
        : { gasPrice: tx.getGasPrice_asU8() }),
    }
    const digest = ethers.utils.keccak256(ethers.utils.serializeTransaction(unsigned))
    const { r, s, recoveryParam } = signingAccount._signingKey().signDigest(digest)
    const reply = new EthereumTxRequest()
    reply.setSignatureR(ethers.utils.arrayify(r))
    reply.setSignatureS(ethers.utils.arrayify(s))
    reply.setSignatureV(tx.hasMaxFeePerGas() ? recoveryParam : recoveryParam + 37)
    reply.setHash(ethers.utils.arrayify(digest))
    afterPayment()
    return { message_enum: 59, proto: reply }
  }

  function verifyOrder(bytes: Uint8Array, ownedPayout: boolean, account: number) {
    const reader = new BinaryReader(bytes)
    const fields = new Map<number, unknown>()
    while (reader.nextField()) {
      const field = reader.getFieldNumber()
      if (field === 2 || field === 3) fields.set(field, Buffer.from(reader.readBytes()))
      else if (field === 4 || field === 6) fields.set(field, reader.readPackedUint32())
      else fields.set(field, reader.readUint32())
    }
    expect(fields.get(1)).toBe(1)
    expect(fields.get(2)).toEqual(Buffer.from(signature, 'hex'))
    expect(fields.get(3)).toEqual(Buffer.from(JSON.stringify(terms, Object.keys(terms).sort())))
    expect(fields.get(4)).toEqual(ownedPayout ? payoutPath(account) : undefined)
    expect(fields.get(5)).toBe(ownedPayout ? (ltc ? 3 : 0) : undefined)
    expect(fields.get(6)).toEqual(path)
  }

  const quoteFor = (caps = capabilities) => getSwapQuote(request, { firmwareVersion: '7.17.0', capabilities: caps })
  async function setup(ownedPayout = false, accountIndex = 0) {
    const receiveAccount = ltc && ownedPayout ? { scriptType: 'p2wpkh' as const, accountIndex } : undefined
    const getTrackedUtxoPaths = (chain: typeof CHAINS[number]) => utxoAccountScriptPaths(chain, accountIndex)
    const selection = { ...request, receiveAccount }
    const quote = await getSwapQuote(selection, { firmwareVersion: '7.17.0', capabilities, getTrackedUtxoPaths })
    expect(quote.nearOrderReview).toMatchObject({ minimum, amountOut: terms.amountOutFormatted, slippageBps })
    expect(quote.nearDepositIdentity?.verdict).toBe('verified')
    expect(quote.oneClickReview).toBeUndefined()
    expect(JSON.stringify(quote)).not.toContain('managerSignature')
    const leases = createSwapQuoteLeases(() => clock)
    const issued = leases.issue(selection, quote, { chainId: 'ethereum', decimals: 18 } as any,
      { chainId: toChainId } as any, session, { quoteMaxAgeMs: 60_000 } as any)
    const lease = leases.claim({ ...issued, fromChainId: 'ethereum', toChainId, fromCaip, toCaip,
      amount, slippageAcknowledged: true, nearOrderReview: undefined }, session)
    expect(lease.params.receiveAccount).toEqual(receiveAccount)
    expect(lease.params.nearOrderReview).toEqual(quote.nearOrderReview)
    const evidence: unknown[] = [], prompts: unknown[] = []
    const transport = {
      lockDuring: async (run: () => Promise<any>) => run(),
      async call(type: number, msg: any) {
        events.push(String(type))
        if (type === 1714) {
          verifyOrder(msg.serializeBinary(), ownedPayout, accountIndex)
          afterOrder()
          return { message_enum: 2 }
        }
        if (type === 58) return signFixture(msg)
        throw Error('Unexpected wire message ' + type)
      },
    }
    const context: any = {
      wallet: { transport,
        btcGetAddress: async (query: unknown) => {
          expect(ltc && ownedPayout).toBe(true)
          expect(query).toEqual({ addressNList: payoutPath(accountIndex), coin: 'Litecoin', scriptType: 'p2wpkh', showDisplay: false })
          return { address: recipient }
        },
        ethSignTx: async () => { events.push('plain'); throw Error('No fallback allowed') } },
      getAllChains: () => CHAINS, getEvmRpcSource: () => 'eip155:1', getTrackedUtxoPaths,
      getDeviceCapabilities: () => capabilities, getFirmwareVersion: () => '7.17.0',
      nearPayoutZecAccount: !ltc && ownedPayout ? recipient : undefined,
      checkOneClickSession: (phase?: NearZcashReviewPhase) => lease.beforeSign(session, 'swap', phase),
      wrapSign: async (sign: () => Promise<any>) => { lease.beforeSign(session); return sign() },
      onClearSignEvent: (event: unknown) => evidence.push(event),
      pushSubStage: (stage: string, tx: unknown) => { if (stage === 'swap-signing') prompts.push(tx) },
    }
    return { params: lease.params, context, evidence, prompts }
  }

  test('authenticates the order first and broadcasts only after a final status check', async () => {
    expect(emulator.address).toBe(from)
    const { params, context, evidence, prompts } = await setup(true)
    afterOrder = () => { clock += 65_000 }
    const result = await executeSwap(params, context)
    expect(result.txid).toMatch(/^0x[0-9a-f]{64}$/)
    expect(events.filter(e => e !== 'status')).toEqual(['1714', '58', 'broadcast'])
    expect(events.slice(-4)).toEqual(['1714', '58', 'status', 'broadcast'])
    expect(events.filter(e => e === 'status').length).toBeGreaterThanOrEqual(3)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ chainId: 1, to: deposit, clearSign: true })
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toMatchObject({ outcome: 'signed', sentToDevice: true,
      format: 'NEAR_1CLICK_PROOF_SHA256', payload: params.nearOrderReview!.proofHash })
  })

  test('NEAR via ShapeShift also pins the signed 1Click order', async () => {
    selected.integration = 'shapeshiftSwap'
    expect((await quoteFor()).nearOrderReview?.minimum).toBe(minimum)
  })

  for (const [chainId, data] of [[undefined, '0x'], ['1', ''], ['0x1', undefined], [1, '']] as const) {
    test(`native ETH deposit normalizes Pioneer chainId ${chainId} and data "${data}" before preview and signing`, async () => {
      // Pioneer's direct EVM deposit can omit the redundant chain ID or calldata.
      Object.assign(selected.quote.txs[0].txParams, { chainId, data, value: terms.amountIn })
      const { params, context } = await setup()
      expect(params.relayTx).toMatchObject({ chainId: 1, data: '0x', to: deposit, isDepositChannel: true })
      const preview = await previewSwapBuild(params, context)
      expect(preview.unsignedTx).toMatchObject({ chainId: 1, data: '0x', to: deposit })
      await executeSwap(params, context)
      expect(events.filter(e => e !== 'status')).toEqual(['1714', '58', 'broadcast'])
    })
  }

  test('preview checks the current order against the exact ETH payment without using the device', async () => {
    const { params, context } = await setup()
    const preview = await previewSwapBuild(params, context)
    expect(preview.nearDepositIdentity).toEqual({ network: 'eip155:1', address: deposit, verdict: 'verified' })
    expect(preview.unsignedTx).toMatchObject({ to: deposit, data: '0x', chainId: 1 })
    expect(BigInt(preview.unsignedTx.value)).toBe(BigInt(terms.amountIn))
    expect(BigInt(preview.unsignedTx.gasLimit)).toBe(21_000n)
    expect(preview.approveTx).toBeUndefined()
    expect(preview.runtimeProvider).toBeUndefined()
    status.status = 'PROCESSING'
    await expect(previewSwapBuild(params, context)).rejects.toThrow(/pending|activity/i)
    expect(events).toEqual(['status', 'status', 'status'])
  })

  test('older devices stay on Vault-only verification and a non-NEAR router stays independent', async () => {
    for (const caps of [[], [37], [38], [39]]) {
      const q = await quoteFor(caps)
      expect(q.nearOrderReview).toBeUndefined()
      expect(q.oneClickReview).toBeUndefined()
    }
    selected.integration = 'shapeshiftSwap'
    selected.quote.swapper = 'Chainflip'
    const other = await quoteFor()
    expect(other.swapper).toBe('Chainflip')
    expect(other.nearOrderReview).toBeUndefined()
    expect(events).toEqual([])
  })

  test('altered manager terms cannot downgrade to a plain ETH quote', async () => {
    status.quoteResponse.quote.amountOut = '1'
    await expect(quoteFor()).rejects.toThrow()
    expect(events).toEqual(['status'])
  })

  for (const [name, mutation] of Object.entries({
    'one wei more': { value: String(BigInt(terms.amountIn) + 1n) },
    'nonempty calldata': { data: '0x12345678' },
    'wrong chain': { chainId: 8453 },
    'wrong chain in hex': { chainId: '0x89' },
    'wrong destination': { to: from },
  })) test('refuses a changed 1Click payment at quote time — ' + name, async () => {
    Object.assign(selected.quote.txs[0].txParams, mutation)
    await expect(quoteFor()).rejects.toThrow()
  })

  test('loss of capabilities or the pinned order blocks execution', async () => {
    const { params, context } = await setup()
    await expect(executeSwap(params, { ...context, getDeviceCapabilities: () => [38] })).rejects.toThrow()
    await expect(executeSwap({ ...params, nearOrderReview: undefined }, context)).rejects.toThrow()
    expect(events.filter(e => e !== 'status')).toEqual([])
  })

  test('payment substitution and a changed order hash fail before the device prompt', async () => {
    const { params, context } = await setup()
    const relayTx = { ...params.relayTx!, value: String(BigInt(terms.amountIn) - 1n) }
    await expect(executeSwap({ ...params, relayTx }, context)).rejects.toThrow(/payment|amount/i)
    const nearOrderReview = { ...params.nearOrderReview!, proofHash: '00'.repeat(32) }
    await expect(executeSwap({ ...params, nearOrderReview }, context)).rejects.toThrow(/order changed/i)
    expect(events.filter(e => e !== 'status')).toEqual([])
  })

  test('a mutation of the final ETH tx after a valid preview cannot reach 1714', async () => {
    const { params, context } = await setup()
    const preview = await previewSwapBuild(params, context)
    expect(preview.nearDepositIdentity?.verdict).toBe('verified')
    context.protectSign = ({ tx }: { tx: { value: string } }, sign: () => Promise<unknown>) => {
      expect(tx.value).toBe(preview.unsignedTx.value)
      tx.value = ethers.utils.hexlify(BigInt(tx.value) - 1n)
      return sign()
    }
    await expect(executeSwap(params, context)).rejects.toThrow(/payment|amount/i)
    expect(events.filter(e => e !== 'status')).toEqual([])
  })

  test('an insufficient balance cannot trim the exact signed ETH amount to fit gas', async () => {
    const { params, context } = await setup()
    balance = amount
    await expect(executeSwap(params, context)).rejects.toThrow(/balance|insufficient|gas/i)
    expect(events.filter(e => e !== 'status')).toEqual([])
  })

  test('cancelling the order stops before Ethereum signing without fallback', async () => {
    const { params, context } = await setup()
    afterOrder = () => { throw Error('Order cancelled') }
    await expect(executeSwap(params, context)).rejects.toThrow(/cancelled/i)
    expect(events.filter(e => e !== 'status')).toEqual(['1714'])
  })

  test('changing the wallet during order review blocks the ETH transfer', async () => {
    const { params, context } = await setup()
    afterOrder = () => { session++ }
    await expect(executeSwap(params, context)).rejects.toThrow(/session changed/i)
    expect(events.filter(e => e !== 'status')).toEqual(['1714'])
  })

  test('activity during review prevents sending the signed transaction', async () => {
    const { params, context } = await setup()
    afterPayment = () => { status.status = 'PROCESSING' }
    await expect(executeSwap(params, context)).rejects.toThrow(/activity|pending/i)
    expect(events.filter(e => e !== 'status')).toEqual(['1714', '58'])
  })

  test('a signature from a different ETH account never reaches the broadcaster', async () => {
    const { params, context, evidence } = await setup()
    signingAccount = otherAccount
    await expect(executeSwap(params, context)).rejects.toThrow()
    expect(events.filter(e => e !== 'status')).toEqual(['1714', '58'])
    expect(evidence[0]).toMatchObject({ outcome: 'blocked', sentToDevice: true })
  })

  test('expiration after the ETH signature cancels broadcast even for an active review', async () => {
    const { params, context } = await setup()
    afterPayment = () => { clock = params.nearOrderReview!.expiresAt }
    await expect(executeSwap(params, context)).rejects.toThrow(/expired/i)
    expect(events.filter(e => e !== 'status')).toEqual(['1714', '58'])
  })

  if (ltc) {
    test('the tracked Litecoin account reaches address verification and the device order', async () => {
      const { params, context } = await setup(true, 2)
      await executeSwap(params, context)
      expect(events.filter(e => e !== 'status')).toEqual(['1714', '58', 'broadcast'])
    })

    test('untracked Litecoin accounts cannot be quoted or reused after the wallet loses the account', async () => {
      const receiveAccount = { accountIndex: 2, scriptType: 'p2wpkh' as const }
      const getTrackedUtxoPaths = (chain: typeof CHAINS[number]) => utxoAccountScriptPaths(chain, 1)
      await expect(getSwapQuote({ ...request, receiveAccount }, { capabilities, getTrackedUtxoPaths })).rejects.toThrow(/address type/)
      expect(events).toEqual([])
      const { params, context } = await setup(true, 2)
      await expect(executeSwap(params, { ...context, getTrackedUtxoPaths })).rejects.toThrow(/receive account/i)
      expect(events.filter(e => e !== 'status')).toEqual([])
    })

    test('a wallet returning another LTC address stops before any signing request', async () => {
      const { params, context } = await setup(true)
      context.wallet.btcGetAddress = async () => ({ address: 'another' })
      await expect(executeSwap(params, context)).rejects.toThrow(/receive address changed/i)
      expect(events.filter(e => e !== 'status')).toEqual([])
    })

    test('a different script cannot reuse the native SegWit payout', async () => {
      await expect(getSwapQuote({ ...request, receiveAccount: { accountIndex: 0, scriptType: 'p2pkh' } },
        { capabilities })).rejects.toThrow(/address type/)
      expect(events).toEqual([])
    })
  }
})
