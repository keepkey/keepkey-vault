import { hex } from '@scure/base'
import { RawTx } from '@scure/btc-signer'
import { BTCArray, RawInput } from '@scure/btc-signer/script'
import { CHAINS } from '../../shared/chains'
import { ZCASH_V6_VERSION_GROUP_ID } from '../../shared/zcash-nu7'
import { balanceErrorMessage } from '../../shared/send-balance-errors'
import { UNSEEN_GIVE_UP_MS } from '../tx-watch'

type Outpoint = { txid: string; vout: number }
type Hold = { txid?: string; expires: number }
const UNKNOWN_MS = 3 * 60_000
const key = (network: string, input: Outpoint) => network + ':' + String(input.txid).toLowerCase() + ':' + input.vout

/** Inspect the final bytes. Drafts, reviews and discarded signatures never reserve coins. */
function inputsOf(raw: string, zcash: boolean): Outpoint[] {
  try {
    const bytes = hex.decode(raw.replace(/^0x/i, ''))
    // Vault's transparent Zcash sender writes the same input vector after its
    // 20-byte v6 header. Other UTXO networks use standard Bitcoin serialization.
    if (zcash) {
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      if (header.getUint32(0, true) !== 0x80000006 || header.getUint32(4, true) !== ZCASH_V6_VERSION_GROUP_ID) return []
    }
    const inputs = zcash
      ? BTCArray(RawInput).decode(bytes.subarray(20), { allowUnreadBytes: true })
      : RawTx.decode(bytes).inputs
    return inputs.map(input => ({ txid: hex.encode(input.txid), vout: input.index }))
  } catch {
    // A relay can carry formats the local builder does not produce. The node
    // remains the authority for them. Never turn its success into a retry.
    return []
  }
}

export function isBroadcastTimeout(error: any): boolean {
  if (/^Broadcast rejected:/i.test(error?.message)) return false
  return [error, error?.cause].some(e => e && (
    [408, 504].includes(e.status ?? e.response?.status) ||
    /timeout|timed[ _-]?out/i.test([e.name, e.code, e.message ?? e].join(' '))
  ))
}

/** Process-local by design. Only outpoints, their spending txid and a deadline
 * are retained. A lagging ListUnspent must not undo a successful submission. */
export function createPendingUtxos(now = Date.now) {
  const held = new Map<string, Hold>()
  function prune() {
    const time = now()
    for (const [id, hold] of held) if (hold.expires <= time) held.delete(id)
  }
  function available<T extends Outpoint>(network: string, coins: T[]): T[] {
    prune()
    return held.size ? coins.filter(input => !held.has(key(network, input))) : coins
  }
  function assertAvailable(network: string, inputs: Outpoint[]) {
    if (!held.size || !Array.isArray(inputs) || available(network, inputs).length === inputs.length) return
    const chain = CHAINS.find(c => c.networkId === network)
    if (chain) throw new Error(balanceErrorMessage('noConfirmedUtxos', { coin: chain.coin, symbol: chain.symbol }))
  }
  function observe(network: string, rows: { txid?: string; confirmations?: number }[]) {
    if (!held.size) return
    prune()
    const seen = new Map<string, number>()
    for (const row of rows) {
      if (!row.txid || row.confirmations == null) continue
      const txid = row.txid.toLowerCase()
      seen.set(txid, Math.max(seen.get(txid) ?? -1, row.confirmations))
    }
    for (const [id, hold] of held) {
      if (!hold.txid || !id.startsWith(network + ':')) continue
      const confirmations = seen.get(hold.txid)
      if (confirmations != null && confirmations > 0) held.delete(id)
      else if (confirmations === 0) hold.expires = now() + UNSEEN_GIVE_UP_MS
    }
  }
  async function submit<T extends { txid?: string }>(
    network: string, raw: string, broadcast: () => Promise<T>, { allowReplacement = false }: { allowReplacement?: boolean } = {},
  ): Promise<T> {
    const chain = CHAINS.find(c => c.networkId === network && c.chainFamily === 'utxo')
    if (!chain) return broadcast()
    const inputs = inputsOf(raw, chain.id === 'zcash')
    if (!inputs.length) return broadcast()
    prune()
    if (!allowReplacement) assertAvailable(network, inputs)
    const keys = inputs.map(input => key(network, input))
    const hold: Hold = { expires: now() + UNKNOWN_MS }
    // Close the gap between two concurrent sends. A manual relay/replacement
    // must not overwrite the previous accepted spend unless it too succeeds.
    for (const id of keys) if (!held.has(id)) held.set(id, hold)
    function release() {
      for (const id of keys) if (held.get(id) === hold) held.delete(id)
    }
    try {
      const result = await broadcast()
      if (typeof result.txid === 'string' && result.txid) {
        hold.txid = result.txid.toLowerCase()
        hold.expires = now() + UNSEEN_GIVE_UP_MS
        for (const id of keys) held.set(id, hold)
      } else release()
      return result
    } catch (error) {
      if (isBroadcastTimeout(error)) hold.expires = now() + UNKNOWN_MS
      else release()
      throw error
    }
  }
  return { available, assertAvailable, observe, submit }
}

export const pendingUtxos = createPendingUtxos()
