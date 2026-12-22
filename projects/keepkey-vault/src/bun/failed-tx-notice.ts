/** KEEPKEY-233: a tx the chain rejected after broadcast is announced to the UI
 *  once, as a notice, instead of only turning Failed in Activity. The tx watch
 *  can read the same failure on every rescan, so each chain+txid is sent once
 *  per app run. */
export type FailedTxNotice = { chainId: string; txid: string }

export function createFailedTxNotifier(send: (notice: FailedTxNotice) => void) {
  const sent = new Set<string>()
  return {
    report(chainId: string, txids: Iterable<string>): void {
      for (const txid of txids) {
        const key = `${chainId}:${txid}`
        if (sent.has(key)) continue
        sent.add(key)
        try { send({ chainId, txid }) } catch { /* webview not ready */ }
      }
    },
  }
}
