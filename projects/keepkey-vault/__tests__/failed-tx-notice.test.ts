/** KEEPKEY-233: a tx that failed on chain reaches the UI as a notice, once. */
import { expect, test } from 'bun:test'
import { createFailedTxNotifier, type FailedTxNotice } from '../src/bun/failed-tx-notice'

test('each failed tx is sent to the UI once, even when every rescan reads it again', () => {
  const sent: FailedTxNotice[] = []
  const notifier = createFailedTxNotifier(notice => sent.push(notice))
  notifier.report('cosmos', new Map([['AA', 'failed on chain']]).keys())
  notifier.report('cosmos', ['AA'])
  notifier.report('cosmos', ['AA', 'BB'])
  notifier.report('osmosis', ['AA'])
  expect(sent).toEqual([
    { chainId: 'cosmos', txid: 'AA' },
    { chainId: 'cosmos', txid: 'BB' },
    { chainId: 'osmosis', txid: 'AA' },
  ])
})

test('a webview that is not ready does not break the tx watch', () => {
  const notifier = createFailedTxNotifier(() => { throw new Error('no webview') })
  expect(() => notifier.report('tron', ['X'])).not.toThrow()
})

test('wiring: both tx-watch result paths report failures, and the UI turns tx-failed into the failed notice', async () => {
  const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url).pathname).text()
  const bun = await read('src/bun/index.ts')
  expect(bun).toContain("createFailedTxNotifier(notice => rpc.send['tx-failed'](notice))")
  // Cosmos/XRP/Tron/Solana (readFailedAccountTxs) and EVM (receipt status 0).
  expect(bun).toContain('failedTxNotices.report(chainId,failed.keys())')
  expect(bun).toContain("failedTxNotices.report(chainId,rows.filter(row=>row.status==='failed'&&row.txid).map(row=>row.txid!))")
  const app = await read('src/mainview/App.tsx')
  expect(app).toMatch(/onRpcMessage\("tx-failed"[\s\S]{0,300}setIncomingTx\(\{ chainName: def\?\.coin, failed: true \}\)/)
})
