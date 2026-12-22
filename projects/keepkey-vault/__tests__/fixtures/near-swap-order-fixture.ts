import { base58 } from '@scure/base'
import { ONE_CLICK_TOKENS } from '../../src/shared/near-oneclick'
import samples from './near-swap-order.json'

export const ZEC = 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
export const LTC = 'bip122:12a765e31ffd4059bada1e25190f6e98/slip44:2'
export const ETH = ONE_CLICK_TOKENS.eth
export const BASE = 'eip155:8453/slip44:60'

// Public python-keepkey near-swap-orders.json samples, with paths removed.
// Rebuild only the unsigned envelope as scripts/near_1click/test_host.py does.
export function nearOrderFixture(id: keyof typeof samples = 'zec-eth') {
  const { signature, terms } = samples[id]
  const { timestamp, ...quote } = terms as Record<string, any>
  const now = Date.parse(timestamp) + 1_000
  const quoteRequest: Record<string, any> = { depositMode: 'SIMPLE', confidentiality: 'public', appFees: [],
    deadline: new Date(now + 899_000).toISOString(), virtualChainRecipient: null, virtualChainRefundRecipient: null }
  for (const key of ['dry', 'swapType', 'slippageTolerance', 'originAsset', 'depositType', 'destinationAsset',
    'amount', 'refundTo', 'refundType', 'recipient', 'recipientType', 'referral']) {
    if (key in quote) { quoteRequest[key] = quote[key]; delete quote[key] }
  }
  const reply = { timestamp, quote, quoteRequest, signature: 'ed25519:' + base58.encode(Uint8Array.from(Buffer.from(signature, 'hex'))) }
  const status = { status: 'PENDING_DEPOSIT', quoteResponse: reply, swapDetails: { depositedAmount: null,
    originChainTxHashes: [], nearTxHashes: [], destinationChainTxHashes: [], intentHashes: [] } }
  const expected = { fromCaip: id === 'zec-eth' ? ZEC : ETH, toCaip: id === 'zec-eth' ? ETH : id === 'eth-base' ? BASE : id === 'eth-ltc' ? LTC : ZEC,
    from: terms.refundTo, recipient: terms.recipient, deposit: terms.depositAddress, amount: terms.amountInFormatted,
    expectedOutput: terms.amountOutFormatted, slippageBps: terms.slippageTolerance }
  return { signature, terms, now, reply, status, expected }
}
