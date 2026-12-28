// Run alone. The fixture uses the real SendForm, a cold asset catalog and no network.
import { expect, mock, test } from 'bun:test'
mock.module('../src/mainview/lib/device-signing', () => ({ signOnDevice: async () => 'fixture', cancelDeviceSigning: () => {} }))
const { calls, chainById, click, complete, lastBuild, mount, openedUrls, setInput, setRecipient, unmount } = await import('./support/send-form-fixture')

test('the transparent ZEC receipt opens the configured explorer even before the asset catalog loads', async () => {
  const chain = chainById('zcash')
  const txid = '11'.repeat(32)
  await mount({ chain, address: 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU',
    balance: { chainId: 'zcash', balance: '1', balanceUsd: 30, nativeBalanceUsd: 30, address: 'x', syncState: 'confirmed' } })
  try {
    await setRecipient('t1KRqwQhktLV4BjbNLiuH6pb3AMoszZKcQB')
    await setInput('amountPlaceholder', '0.0005')
    await click('buildTransaction')
    await complete(lastBuild()!, { fee: '0.0001', unsignedTx: { coin: 'Zcash', outputs: [] } })
    await click('signOnDevice')
    await click('broadcastTransaction')
    const broadcast = calls.find(c => c.method === 'broadcastTx')!
    await complete(broadcast, { txid })
    expect(openedUrls).toEqual([])
    await click('viewInExplorer')
    expect(openedUrls).toEqual([chain.explorerTxUrl!.replace('{{txid}}', txid)])
  } finally {
    await unmount()
  }
})
