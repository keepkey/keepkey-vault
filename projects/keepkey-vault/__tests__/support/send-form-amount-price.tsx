// KEEPKEY-294: a USD draft follows the price while it is being edited; the amount the
// field shows and the amount sent to buildTx never diverge. No device, network or signing.
import { chainById, mount, unmount, render, setRecipient, setInput, click, lastBuild, complete, calls, query, text } from './send-form-fixture'
const out: Record<string, unknown> = {}
const eth = chainById('ethereum')
const ethAt = (price: number, balance = '1') =>
  ({ chainId: 'ethereum', balance, balanceUsd: Number(balance) * price, nativeBalanceUsd: Number(balance) * price, address: 'x', syncState: 'confirmed' })
const field = () => query('input[aria-label^="amount ("]') as HTMLInputElement
const shown = () => ({ unit: field().getAttribute('aria-label')!.slice('amount ('.length, -1), value: field().value })
const build = async () => { const before = calls.length; await click('buildTransaction'); return calls.length > before ? lastBuild()!.params.amount : null }
const start = async (balance = ethAt(2000)) => {
  await mount({ chain: eth, address: '0x' + '11'.repeat(20), balance })
  await setRecipient('0x' + '33'.repeat(20))
}

// A) USD typed at $2000, the price moves to $4000 while editing: $100 is now 0.025 ETH.
await start()
await click('USD'); await setInput('0.00', '100')
await render({ balance: ethAt(4000) })
out.usdFollowsPrice = { shown: shown(), built: await build() }
await unmount()

// A2) Selecting the active unit again should leave the typed draft unchanged.
await start()
await click('USD'); await setInput('0.00', '100')
await click('USD')
await render({ balance: ethAt(4000) })
out.activeUsdFollowsPrice = { shown: shown(), built: await build() }
await unmount()

// B) USD selected, the price disappears (field falls back to ETH), 5 ETH is typed, the price returns.
await start()
await click('USD')
await render({ balance: ethAt(0) })
await setInput('amountPlaceholder', '5')
await render({ balance: ethAt(2000) })
out.cryptoAfterPriceGap = { shown: shown(), built: await build() }
await unmount()

// A transaction already built and under review never changes when the price moves.
await start()
await click('USD'); await setInput('0.00', '100')
const reviewed = await build()
await complete(lastBuild()!, { fee: '0.0001', unsignedTx: { value: '0x' + (50_000_000_000_000_000n).toString(16) } })
const buildsBefore = calls.length
await render({ balance: ethAt(4000) })
out.reviewUnchanged = { reviewed, stillInReview: !!query('[data-send-review-amount]'), rebuilt: calls.length !== buildsBefore }
await unmount()

// Crypto entry, a fraction and MAX never move with the price.
await start()
await setInput('amountPlaceholder', '0.05')
await render({ balance: ethAt(4000) })
out.cryptoFixed = await build()
await unmount()
await start()
await click('USD'); await click('25%')
await render({ balance: ethAt(4000) })
out.fractionFixed = { shown: shown(), built: await build() }
await unmount()
await start()
await click('max')
await render({ balance: ethAt(4000) })
await click('buildTransaction')
out.maxFixed = { isMax: lastBuild()!.params.isMax, amount: lastBuild()!.params.amount }
await unmount()

// Over-balance by one base unit is caught on a non-EVM 18-decimal-safe comparison.
await mount({ chain: chainById('solana'), address: 'So11111111111111111111111111111111111111112',
  balance: { chainId: 'solana', balance: '100000000', balanceUsd: 0, nativeBalanceUsd: 0, address: 'x', syncState: 'confirmed' } })
await setInput('amountPlaceholder', '100000000.000000001')
out.oneLamportOver = text().includes('exceedsBalance')
await unmount()

console.log(JSON.stringify(out))
