import type { RecentActivity } from '../shared/types'

const HASH = /^0x[0-9a-f]{64}$/i
const ADDRESS = /^0x[0-9a-f]{40}$/i

export function matchesEvmReceipt(receipt: any, txid: string, expectedSender?: string): boolean {
  if (!receipt || !HASH.test(txid) || typeof receipt.transactionHash !== 'string' ||
      receipt.transactionHash.toLowerCase() !== txid.toLowerCase() ||
      !['0x0', '0x1', 0, 1].includes(receipt.status)) return false
  if (expectedSender === undefined) return true
  return ADDRESS.test(expectedSender) && typeof receipt.from === 'string' &&
    receipt.from.toLowerCase() === expectedSender.toLowerCase()
}

function blockNumber(value: unknown): bigint {
  if ((typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) &&
      (typeof value !== 'number' || !Number.isSafeInteger(value))) throw Error('Invalid EVM block')
  const block = BigInt(value)
  if (block < 0n || block > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid EVM block')
  return block
}

/** Use the sender saved with the signed request, even after an account switch. */
export async function readEvmConfirmationRows(
  chain: { id: string; symbol: string }, txids: string[], read: (method: string, params: any[]) => Promise<any>,
  senders?: ReadonlyMap<string, string>,
): Promise<RecentActivity[]> {
  const ids = [...new Set(txids)].filter(id => HASH.test(id)).slice(0, 50)
  if (!ids.length) return []
  const head = blockNumber(await read('eth_blockNumber', []))
  const rows: RecentActivity[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (next < ids.length) {
      const txid = ids[next++]
      const receipt = await read('eth_getTransactionReceipt', [txid])
      if (receipt === null) continue
      if (!receipt || receipt.blockNumber == null) throw Error('Invalid EVM receipt')
      // A provider can return a stale or mismatched row in a batch. Leave only that request pending.
      const from = senders?.get(txid)
      if (!matchesEvmReceipt(receipt, txid, from)) continue
      const block = blockNumber(receipt.blockNumber)
      if (block > head) continue
      const confirmations = Number(head - block + 1n)
      if (!Number.isSafeInteger(confirmations)) throw Error('Invalid EVM confirmation count')
      rows.push({
        id: `receipt-${chain.id}-${txid}`, txid, chain: chain.symbol, chainId: chain.id, type: 'send',
        source: 'scan', status: Number(receipt.status) === 0 ? 'failed' : 'broadcast',
        createdAt: Date.now(), confirmations, blockHeight: Number(block), ...(from ? { from } : {}),
      })
    }
  }))
  return rows
}
