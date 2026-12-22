import { expect, test } from 'bun:test'
import { createSwapQuoteLeases } from '../src/bun/swap-quote-lease'
import { assessSwapRisk } from '../src/shared/swap-risk'
import type { ExecuteSwapParams, SwapAsset, SwapQuote, SwapQuoteParams } from '../src/shared/types'
import { parseQuoteResponse } from '../src/bun/swap-parsing'

const from = { chainId: 'ethereum', decimals: 18 } as SwapAsset
const to = { chainId: 'ripple', decimals: 6 } as SwapAsset
const request: SwapQuoteParams = { fromCaip: 'eip155:1/slip44:60', toCaip: 'ripple:0/slip44:144', amount: '0.003', fromAddress: 'sender', toAddress: 'recipient' }
const quote: SwapQuote = { inboundAddress: 'deposit', memo: '', expectedOutput: '6', minimumOutput: '5.9',
  fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 60, slippageBps: 100, integration: 'nearIntents', swapper: 'NEAR Intents' }
function setup(overrides: Partial<SwapQuote> = {}, riskOverrides = {}, requestOverrides: Partial<SwapQuoteParams> = {}) {
  let time = 1_000_000, serial = 0
  const leases = createSwapQuoteLeases(() => time, () => `fixture-${++serial}`)
  const params = { ...request, ...requestOverrides }
  const risk = assessSwapRisk({ inputAmount: 0.003, expectedAmount: 6, minimumAmount: 5.9,
    fromPriceUsd: 2000, toPriceUsd: 1, sameAssetUnits: false, ...riskOverrides })
  const issued = leases.issue(params, { ...quote, ...overrides }, from, to, 7, risk)
  const execution: ExecuteSwapParams = { quoteId: issued.quoteId, fromChainId: from.chainId, toChainId: to.chainId,
    fromCaip: params.fromCaip, toCaip: params.toCaip, amount: params.amount, memo: issued.memo, inboundAddress: issued.inboundAddress,
    expectedOutput: issued.expectedOutput, integration: issued.integration, swapper: issued.swapper, router: issued.router,
    relayTx: issued.relayTx, expiry: issued.expiry, isMax: params.isMax, fromEvmAddressIndex: params.fromEvmAddressIndex }
  return { leases, issued, execution, tick: (ms: number) => { time += ms }, risk }
}

test('rechecking a NEAR deposit reads only the original unspent order in this wallet session', () => {
  const fromCaip = 'bip122:12a765e31ffd4059bada1e25190f6e98/slip44:2'
  const { leases, issued, execution, tick } = setup({}, {}, { fromCaip })
  const id = issued.quoteId!
  issued.inboundAddress = 'changed-in-ui'
  const expected = { fromCaip, toCaip: request.toCaip, amount: request.amount, expectedOutput: quote.expectedOutput,
    minimumOutput: quote.minimumOutput, depositAddress: 'deposit', from: 'sender', recipient: 'recipient' }
  expect(leases.nearDepositForRecheck(id, 7)).toEqual(expected)
  expect(() => leases.nearDepositForRecheck('unknown', 7)).toThrow()
  expect(() => leases.nearDepositForRecheck(id, 8)).toThrow()
  const held = leases.claim(execution, 7)
  expect(() => leases.nearDepositForRecheck(id, 7)).toThrow()
  held.finish(false)
  expect(leases.nearDepositForRecheck(id, 7)).toEqual(expected)
  tick(issued.risk!.quoteMaxAgeMs)
  expect(() => leases.nearDepositForRecheck(id, 7)).toThrow()
  const other = setup({ swapper: 'Chainflip', integration: 'chainflip' }, {}, { fromCaip })
  expect(() => other.leases.nearDepositForRecheck(other.issued.quoteId!, 7)).toThrow()
  const used = setup({}, {}, { fromCaip })
  used.leases.claim(used.execution, 7).finish(true)
  expect(() => used.leases.nearDepositForRecheck(used.issued.quoteId!, 7)).toThrow()
})

test('unquoted execution and forged IDs cannot reach execution', () => {
  const { leases, execution } = setup()
  for (const quoteId of [undefined, 'provider-id']) expect(() => leases.claim({ ...execution, quoteId }, 7)).toThrow(/quoteId/)
})
for (const [key, value] of Object.entries({ fromCaip: 'eip155:10/slip44:60', toCaip: 'eip155:1/slip44:60',
  fromChainId: 'polygon', toChainId: 'tron', amount: '1', memo: 'changed', inboundAddress: 'attacker',
  expectedOutput: '999', router: 'attacker', expiry: 9999999, integration: 'relay', swapper: 'Relay',
  relayTx: { to: 'attacker', data: '0x' }, isMax: true, feeLevel: 1, fromAddressOverride: 'attacker',
  toAddressOverride: 'attacker', receiveAccount: { accountIndex: 0, scriptType: 'p2wpkh' }, tokenDecimals: 6, fromEvmAddressIndex: 1 })) {
  test(`tampered ${key} is rejected before device access`, () => {
    const { leases, execution } = setup()
    expect(() => leases.claim({ ...execution, [key]: value }, 7)).toThrow(/mismatch/)
    leases.claim(execution, 7).finish(false) // a rejected attempt never poisons the valid quote
  })
}
test('the quoted receive script and account cannot be changed or stripped during execution', () => {
  const { leases, risk } = setup()
  const receiveAccount = { accountIndex: 2, scriptType: 'p2wpkh' as const }
  const params = { ...request, toCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', receiveAccount }
  const btc = { chainId: 'bitcoin', decimals: 8 } as SwapAsset
  const issued = leases.issue(params, quote, from, btc, 7, risk)
  const execution = { ...issued, quoteId: issued.quoteId, amount: params.amount, fromCaip: params.fromCaip,
    toCaip: params.toCaip, fromChainId: from.chainId, toChainId: btc.chainId }
  for (const changed of [{ ...receiveAccount, accountIndex: 0 }, { ...receiveAccount, scriptType: 'p2pkh' as const }]) {
    expect(() => leases.claim({ ...execution, receiveAccount: changed }, 7)).toThrow(/receive account/)
  }
  receiveAccount.accountIndex = 0
  const claim = leases.claim(execution, 7)
  expect(claim.params.receiveAccount).toEqual({ accountIndex: 2, scriptType: 'p2wpkh' })
  claim.finish(false)
})
test('quote data is immutable and relay bytes are compared independent of object property order', () => {
  const { leases, execution, issued } = setup({ relayTx: { to: 'router', data: '0x1234', value: '1', chainId: 1 } as any })
  issued.inboundAddress = 'mutated'
  issued.relayTx!.data = '0xdead'
  execution.relayTx = { chainId: 1, value: '1', data: '0x1234', to: 'router' } as any
  const claim = leases.claim(execution, 7)
  expect(claim.quote.inboundAddress).toBe('deposit')
  expect(claim.params.relayTx?.data).toBe('0x1234')
  claim.finish(false)
})
test('claim serializes different quotes as well as duplicate requests', () => {
  const a = setup()
  const other = a.leases.issue(request, quote, from, to, 7, a.risk)
  const claim = a.leases.claim(a.execution, 7)
  expect(() => a.leases.claim(a.execution, 7)).toThrow(/in progress/)
  expect(() => a.leases.claim({ ...a.execution, quoteId: other.quoteId }, 7)).toThrow(/in progress/)
  claim.finish(false)
  a.leases.claim(a.execution, 7).finish(false)
})
test('a signature attempt consumes the quote even after a lost response or cancellation', () => {
  const { leases, execution } = setup()
  const claim = leases.claim(execution, 7)
  claim.beforeSign(7)
  claim.finish(false)
  expect(() => leases.claim(execution, 7)).toThrow(/already used/)
})
test('successful execution consumes quote even if the caller never reported a sign callback', () => {
  const { leases, execution } = setup()
  leases.claim(execution, 7).finish(true)
  expect(() => leases.claim(execution, 7)).toThrow(/already used/)
})
test('expiry and session are checked at claim AND immediately before a signature', () => {
  for (const expired of [true, false]) {
    const { leases, execution, tick } = setup()
    const claim = leases.claim(execution, 7)
    if (expired) tick(60_000)
    expect(() => claim.beforeSign(expired ? 7 : 8)).toThrow(expired ? /expired/ : /session changed/)
    claim.finish(false)
    expect(() => leases.claim(execution, expired ? 7 : 8)).toThrow(expired ? /expired/ : /session changed/)
  }
})
test('an approval carries no rate: it signs on an aged quote, the swap after it does not', () => {
  const { leases, execution, tick } = setup()
  const claim = leases.claim(execution, 7)
  tick(60_000)
  // wrapSign operations and protectSign kinds of the approval path (relay and router).
  for (const step of ['loadClearsignSigner', 'erc20Approve', 'approval']) claim.beforeSign(7, step)
  expect(() => claim.beforeSign(7, 'swap')).toThrow(/^The approval was sent, but the swap quote expired/)
  expect(() => claim.beforeSign(7)).toThrow(/quote expired/)
  expect(() => claim.beforeSign(7, 'someFutureStep')).toThrow(/quote expired/) // unknown steps stay quote-bound
  claim.finish(false)
})
test('a rate-free step still needs the same session and consumes the quote', () => {
  const { leases, execution } = setup()
  const claim = leases.claim(execution, 7)
  expect(() => claim.beforeSign(8, 'erc20Approve')).toThrow(/session changed/)
  claim.beforeSign(7, 'erc20Approve')
  claim.finish(false)
  expect(() => leases.claim(execution, 7)).toThrow(/already used/)
})
test('without an approval the expired swap keeps its plain message', () => {
  const { leases, execution, tick } = setup()
  const claim = leases.claim(execution, 7)
  claim.beforeSign(7, 'loadClearsignSigner') // signer trust is not an approval
  tick(60_000)
  expect(() => claim.beforeSign(7, 'swap')).toThrow(/^Swap quote has expired\. Review a new quote before signing\.$/)
  claim.finish(false)
})
test('provider expiry may shorten but never extend Vault age limits', () => {
  const { leases, execution, tick, issued } = setup({ expiry: 1010 })
  expect(issued.quoteExpiresAt).toBe(1_010_000)
  tick(10_000)
  expect(() => leases.claim(execution, 7)).toThrow(/expired/)
})
test('a provider without a deadline uses Vault freshness, while a past deadline fails closed', () => {
  const parsed = parseQuoteResponse({ data: [{ integration: 'thorchain', quote: { buyAmount: '6', amountOutMin: '5.9', raw: { expiry: 0, inbound_address: '0xdeposit', memo: '=:XRP.XRP:recipient' } } }] }, request)
  expect(parsed.expiry).toBeUndefined()
  const { issued } = setup(parsed)
  expect(issued.quoteExpiresAt).toBe(1_060_000)
  expect(() => setup({ expiry: 999 })).toThrow(/expired/)
})
test('large trades above the cost limit cannot be acknowledged through', () => {
  const { leases, execution } = setup({}, { inputAmount: 1, fromPriceUsd: 2000, expectedAmount: 1800, minimumAmount: 1700 })
  expect(() => leases.claim({ ...execution, riskAcknowledged: true }, 7)).toThrow(/5% cost limit/)
})
test('unknown prices require acknowledgment of this exact quote and age out after 30 seconds', () => {
  const { leases, execution, tick } = setup({}, { fromPriceUsd: 0 })
  expect(() => leases.claim(execution, 7)).toThrow(/acknowledge/)
  leases.claim({ ...execution, riskAcknowledged: true }, 7).finish(false)
  tick(30_000)
  expect(() => leases.claim({ ...execution, riskAcknowledged: true }, 7)).toThrow(/expired/)
})
test('MAX sends the exact fee-reserved quote amount, never recalculates a partial deposit', () => {
  const { leases, execution } = setup({ netFromAmount: '0.0029' }, {}, { isMax: true })
  const claim = leases.claim(execution, 7)
  expect(claim.params.amount).toBe('0.0029')
  expect(claim.params.isMax).toBe(false)
  expect(claim.params.fromAddressOverride).toBe('sender')
  expect(claim.params.toAddressOverride).toBe('recipient')
  claim.finish(false)
})

test('a tolerance above 5% needs an explicit slippage acknowledgment, from the dialog and REST alike (V1)', () => {
  // A $6 trade is the "small" tier: no cost acknowledgment is required, yet 50% slippage still is.
  const high = setup({}, {}, { slippageBps: 5000 })
  expect(high.risk.requiresAcknowledgment).toBe(false)
  expect(() => high.leases.claim(high.execution, 7)).toThrow(/slippage/i)
  high.leases.claim({ ...high.execution, slippageAcknowledged: true }, 7).finish(false)
  // The provider's own quoted slippage counts too.
  const quoted = setup({ slippageBps: 900 })
  expect(() => quoted.leases.claim(quoted.execution, 7)).toThrow(/slippage/i)
  // Exactly 5% and below need nothing extra.
  const edge = setup({}, {}, { slippageBps: 500 })
  edge.leases.claim(edge.execution, 7).finish(false)
})

function pinnedZcash() {
  let time = 1_000_000
  const leases = createSwapQuoteLeases(() => time)
  const params = { ...request, fromCaip: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133', toCaip: 'eip155:1/slip44:60' }
  const risk = setup().risk
  const issued = leases.issue(params, { ...quote, expiry: 1100,
    nearOrderReview: { proofHash: 'ab'.repeat(32), expiresAt: time + 150_000, minimum: '5.9', amountOut: '6', slippageBps: 100 },
  }, { chainId: 'zcash', decimals: 8 } as SwapAsset, from, 7, risk)
  const input = { ...issued, ...params, fromChainId: 'zcash', toChainId: 'ethereum' } as ExecuteSwapParams
  return { leases, input, tick: (ms: number) => { time += ms } }
}

test('only one active NEAR Zcash review can continue on the same session', () => {
  const { leases, input, tick } = pinnedZcash()
  const lease = leases.claim(input, 7)
  lease.beforeSign(7)
  expect(() => lease.beforeSign(7, 'swap', 'continue')).toThrow(/not started/)
  lease.beforeSign(7, 'swap', 'start')
  expect(() => lease.beforeSign(7, 'swap', 'start')).toThrow(/already started/)
  expect(() => lease.beforeSign(7, 'approval', 'continue')).toThrow(/verified NEAR/)
  expect(() => lease.beforeSign(8, 'swap', 'continue')).toThrow(/session changed/)
  tick(60_000)
  expect(() => lease.beforeSign(7)).toThrow(/expired/)
  lease.beforeSign(7, 'swap', 'continue')
  lease.finish(false)
  expect(() => lease.beforeSign(7, 'swap', 'continue')).toThrow(/no longer active/)
})

test('an attempted NEAR order consumes its quote even on cancellation', () => {
  const { leases, input } = pinnedZcash()
  const lease = leases.claim(input, 7)
  lease.beforeSign(7, 'swap', 'start')
  lease.finish(false)
  expect(() => leases.claim(input, 7)).toThrow(/already used/)
})

test('the caller cannot grant a regular quote the NEAR continuation window', () => {
  const { leases, execution } = setup()
  const claim = leases.claim({ ...execution, nearOrderReview: pinnedZcash().input.nearOrderReview }, 7)
  expect(claim.params.nearOrderReview).toBeUndefined()
  expect(() => claim.beforeSign(7, 'swap', 'start')).toThrow(/verified NEAR/)
  expect(() => claim.beforeSign(7, 'swap', 'continue')).toThrow(/verified NEAR/)
})

test('a finished claim cannot release or use a later claim of the same unattempted quote', () => {
  const { leases, input } = pinnedZcash()
  const old = leases.claim(input, 7)
  old.finish(false)
  const current = leases.claim(input, 7)
  old.finish(true)
  expect(() => old.beforeSign(7, 'swap', 'start')).toThrow(/no longer active/)
  expect(() => leases.claim(input, 7)).toThrow(/in progress/)
  current.beforeSign(7, 'swap', 'start')
  current.beforeSign(7, 'swap', 'continue')
})
