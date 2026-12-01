// Audit v9 L8-3: the review row's recipient wrapped wherever the width ran out,
// leaving a character or two alone on the last line. It shows the full address
// in fixed 4-character groups that never break inside, so a line wraps only
// between groups. Copying it still gives the address without spaces.
import { expect } from 'bun:test'
import { chainById, mount, unmount, setRecipient, setInput, click, lastBuild, complete, query } from './send-form-fixture'

const RECIPIENT = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
await mount({ chain: chainById('bitcoin'), address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  balance: { chainId: 'bitcoin', balance: '1', balanceUsd: 100, nativeBalanceUsd: 100, address: 'x', syncState: 'confirmed' } })
await setRecipient(RECIPIENT)
await setInput('amountPlaceholder', '0.1')
await click('buildTransaction')
expect(lastBuild()).toBeTruthy()
await complete(lastBuild()!, { fee: '0.00001', unsignedTx: { outputs: [] } })
const row = query('[data-send-review-recipient]')
const groups = [...(row?.querySelectorAll('[data-address-group]') ?? [])] as HTMLElement[]
const out = {
  full: row?.textContent === RECIPIENT,
  grouped: groups.map(g => g.textContent).join('') === RECIPIENT && groups.slice(0, -1).every(g => g.textContent!.length === 4),
  noBreakInside: groups.length > 0 && groups.every(g => g.style.whiteSpace === 'nowrap'),
  breaksBetween: groups.length > 1 && row!.querySelectorAll('wbr').length === groups.length - 1,
}
await unmount()
console.log(JSON.stringify(out))
