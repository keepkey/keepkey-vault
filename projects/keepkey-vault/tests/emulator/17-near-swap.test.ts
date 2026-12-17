import { expect, spyOn, test } from 'bun:test'
import { utils } from 'ethers'
import { AlphaReview, type ReviewScreen } from './alpha-review'
import { oneClickFixture, sides } from '../../__tests__/fixtures/near-oneclick'
import { CHAINS } from '../../src/shared/chains'
import { createSwapQuoteLeases } from '../../src/bun/swap-quote-lease'
import { executeSwap, getSwapQuote, previewSwapBuild, type SwapContext } from '../../src/bun/swap'
import * as pioneer from '../../src/bun/pioneer'
import type { ExecuteSwapParams, SwapAsset } from '../../src/shared/types'
import type { SwapRisk } from '../../src/shared/swap-risk'

// Only the historical public test owner and an isolated, SHA-pinned emulator.
// All HTTP is stubbed, including the last step, which parses the returned bytes.
test('direct 1Click quote, lease, preview, review and local settlement stub in both directions', async () => {
  const alpha = new AlphaReview()
  const provider = spyOn(pioneer, 'getPioneer').mockResolvedValue({})
  const originalFetch = globalThis.fetch
  const realNow = Date.now
  let clock = realNow()
  const rpc = 'https://offline.invalid'
  const unexpected: string[] = []
  try {
    globalThis.fetch = (async () => { throw new Error('Offline fixture only') }) as typeof fetch
    const { capabilitiesList } = await alpha.start()
    for (const side of sides) {
      const { reply, spec, status, order, now } = oneClickFixture(side)
      const { fromCaip, toCaip, from, amount, slippageBps } = spec
      const request = { fromCaip, toCaip, amount, fromAddress: from, toAddress: from, slippageBps, preferNearOneClick: true }
      const posted: string[] = []
      const screens: ReviewScreen[] = []
      const events: any[] = []
      let reads = 0
      let quoteRequests = 0
      let stages = 0
      let pending = true
      let afterRead = () => {}
      let current = true
      globalThis.fetch = (async (url: string, options: RequestInit) => {
        if (url === 'https://1click.chaindefuser.com/v0/quote') {
          quoteRequests++
          const body = JSON.parse(String(options.body))
          expect(body).toMatchObject({ deadline: reply.quoteRequest.deadline, amount: reply.quote.amountIn,
            originAsset: reply.quoteRequest.originAsset, destinationAsset: reply.quoteRequest.destinationAsset,
            recipient: from, refundTo: from, dry: false, swapType: 'EXACT_INPUT' })
          clock = now
          return Response.json(reply)
        }
        if (url === 'https://1click.chaindefuser.com/v0/status?depositAddress=' + order.deposit) {
          reads++
          afterRead()
          return Response.json(pending ? status : { ...status, status: 'SUCCESS' })
        }
        if (url === rpc) {
          const { method, params } = JSON.parse(String(options.body))
          const result = (value: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result: value })
          if (method === 'eth_getTransactionCount') return result('0x0')
          if (method === 'eth_getBalance') {
            // Enough for exactly the token transfer, without an unrelated approval.
            return result(side === 'usdt' ? utils.hexlify(96_000n * 6_000_000_000n) : '0xde0b6b3a7640000')
          }
          if (method === 'eth_feeHistory') return result({ baseFeePerGas: ['0x1dcd6500'] })
          if (method === 'eth_call') {
            const data = params[0].data ?? params[0].input
            if (data === '0x313ce567') return result('0x06')
            if (data.startsWith('0x70a08231')) return result('0x5f5e100')
            if (data.startsWith('0xa9059cbb')) return result('0x')
          }
          if (method === 'eth_sendRawTransaction') {
            posted.push(params[0])
            return result(utils.keccak256(params[0]))
          }
          unexpected.push(method)
        } else unexpected.push('unrecognized destination')
        throw new Error('Offline fixture only')
      }) as typeof fetch
      clock = Date.parse(reply.quoteRequest.deadline) - 900_000
      Date.now = () => clock
      await expect(getSwapQuote(request, { capabilities: [] })).rejects.toThrow()
      expect(quoteRequests).toBe(0)
      const quote = await getSwapQuote(request, { capabilities: capabilitiesList })
      expect(quoteRequests).toBe(1)
      expect(quote.nearDepositIdentity?.verdict).toBe('verified')
      expect(quote.oneClickReview).toEqual(order.review)
      const leases = createSwapQuoteLeases(() => clock)
      const asset = (decimals: number) => ({ chainId: 'ethereum', decimals } as SwapAsset)
      const q = leases.issue(request, quote, asset(order.assets.inDecimals), asset(order.assets.outDecimals), 1,
        { quoteMaxAgeMs: 60_000 } as SwapRisk)
      const input: ExecuteSwapParams = { ...q, fromCaip, toCaip, amount, fromChainId: 'ethereum', toChainId: 'ethereum',
        fromAddressOverride: from, toAddressOverride: from, slippageAcknowledged: true }
      expect(() => leases.claim({ ...input, toAddressOverride: order.deposit }, 1)).toThrow()
      const lease = leases.claim(input, 1)
      const ctx: SwapContext = {
        wallet: alpha.wallet, getAllChains: () => CHAINS, getBtcXpub: () => undefined, getAllBtcXpubs: () => [],
        getEvmRpcSource: () => rpc, getDeviceCapabilities: () => capabilitiesList,
        getFirmwareVersion: () => '7.17.0', isAdvancedModeEnabled: () => false,
        wrapSign: (fn, step) => { lease.beforeSign(1, step.operation); return fn() },
        protectSign: (details, fn) => { expect(details.kind).toBe('swap'); lease.beforeSign(1, details.kind); return fn() },
        pushSubStage(stage, tx) {
          if (stage === 'swap-signing' && tx?.clearSign) stages++
        },
        checkOneClickSession: () => lease.beforeSign(current ? 1 : 2, 'swap'),
        onClearSignEvent: event => events.push(event),
      }
      const preview = await previewSwapBuild(lease.params, ctx)
      expect(preview.nearDepositIdentity?.verdict).toBe('verified')
      const altered = { ...lease.params, relayTx: { ...lease.params.relayTx!, value: '1' } }
      await expect(previewSwapBuild(altered, ctx)).rejects.toThrow()
      expect(preview.approveTx).toBeUndefined()
      expect(preview.runtimeProvider).toBeUndefined()
      expect(preview.unsignedTx.data).toBe(quote.relayTx!.data)
      const result = await alpha.run(() => executeSwap(lease.params, ctx), screens, (_s, i) => i < 4)
      lease.finish(true)
      expect(screens.length).toBe(4)
      expect(events.length).toBe(1)
      expect(events[0]).toMatchObject({ outcome: 'signed', sentToDevice: true, payload: order.review.proofHash })
      expect(stages).toBe(1)
      expect(posted.length).toBe(1)
      expect(result.txid).toBe(utils.keccak256(posted[0]))
      const tx = utils.parseTransaction(posted[0])
      expect(tx.from?.toLowerCase()).toBe(from.toLowerCase())
      expect(tx.to?.toLowerCase()).toBe(quote.relayTx!.to)
      expect(tx.value.toString()).toBe(quote.relayTx!.value)
      expect(tx.data).toBe(quote.relayTx!.data)
      expect(reads).toBeGreaterThanOrEqual(4)
      expect(() => leases.claim(input, 1)).toThrow(/already used/)
      // Exercise the signing layer directly after the lease replay check.
      // A changed session while awaiting status cannot reach the device.
      afterRead = () => { current = false }
      const changed: ReviewScreen[] = []
      await expect(alpha.run(() => executeSwap(lease.params, ctx), changed)).rejects.toThrow(/session changed/)
      expect(changed).toHaveLength(0)
      expect(posted).toHaveLength(1)
      current = true
      afterRead = () => {}
      pending = false
      await expect(previewSwapBuild(lease.params, ctx)).rejects.toThrow()
      const denied: ReviewScreen[] = []
      await expect(alpha.run(() => executeSwap(lease.params, ctx), denied)).rejects.toThrow()
      expect(denied).toHaveLength(0)
      expect(posted).toHaveLength(1)
      pending = true
      let finalRead = 0
      afterRead = () => {
        if (++finalRead === 2) {
          if (side === 'eth') current = false
          else clock = order.review.expiresAt
        }
      }
      const stopped: ReviewScreen[] = []
      await expect(alpha.run(() => executeSwap(lease.params, ctx), stopped, (_s, i) => i < 4))
        .rejects.toThrow(side === 'eth' ? /session changed/ : /expired/)
      expect(stopped).toHaveLength(4)
      expect(posted).toHaveLength(1)
      expect(events.at(-1)).toMatchObject({ outcome: 'blocked', sentToDevice: true })
    }
    expect(unexpected).toEqual([])
  } finally {
    Date.now = realNow
    globalThis.fetch = originalFetch
    provider.mockRestore()
    alpha.shutdown()
  }
}, 50_000)
