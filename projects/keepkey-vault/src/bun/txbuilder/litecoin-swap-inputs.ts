import { hex } from '@scure/base'
import { RawTx } from '@scure/btc-signer'
import { RawOldTx } from '@scure/btc-signer/script'
import { concatBytes, sha256x2 } from '@scure/btc-signer/utils'
import { assertPioneerSuccess, extractRawTxHex } from '../btc-backend/normalize'

interface Input {
  txid: string
  vout: number
  amount: string
  scriptType: string
  hex: string
}

/** A payout out of Litecoin's private side (MWEB) has flag 8 and extra bytes before the lock time. Neither our parser
 * nor hdwallet's reads that. The transaction ID covers neither them nor the witnesses, so leave all of it out. */
export function withoutMweb(raw: string): string {
  if (!/^[0-9a-f]{8}00[0-9a-f][89a-f]/i.test(raw)) return raw
  const tx = hex.decode(raw.toLowerCase())
  const plain = RawOldTx.decode(concatBytes(tx.subarray(0, 4), tx.subarray(6)), { allowUnreadBytes: true })
  return hex.encode(RawOldTx.encode({ ...plain, lockTime: new DataView(tx.buffer, tx.byteOffset).getUint32(tx.length - 4, true) }))
}

/** Legacy inputs and multi-input witness transactions require the parent
 * bytes on KeepKey. Check the exact outpoints at preview and again at build
 * so an incomplete provider response never reaches a device prompt. */
export async function prepareLitecoinSwapInputs(pioneer: any, networkId: string, inputs: Input[]) {
  if (inputs.length === 1 && inputs[0].scriptType !== 'p2pkh') return
  const supplied = new Map(inputs.filter(i => i.hex).map(i => [i.txid, i.hex]))
  const decoded = new Map<string, ReturnType<typeof RawTx.decode>>()
  for (const input of inputs) {
    const { txid, vout } = input
    if (!/^[a-f0-9]{64}$/i.test(txid) || !Number.isSafeInteger(vout) || vout < 0) {
      throw new Error('Invalid Litecoin input reference. Refresh your balance and try again.')
    }
    let raw = supplied.get(txid)
    if (!raw) {
      const lookup = pioneer.LookupUtxoTx || pioneer.UtxoLookup
      if (typeof lookup === 'function') {
        const result = await lookup.call(pioneer, { networkId, txid })
        raw = extractRawTxHex(assertPioneerSuccess(result, 'LookupUtxoTx'))
      }
      if (!raw) throw new Error('Missing previous Litecoin transaction. Refresh your balance and try again.')
      supplied.set(txid, raw)
    }
    let parent = decoded.get(txid)
    if (!parent) {
      try {
        raw = withoutMweb(raw)
        supplied.set(txid, raw)
        parent = RawTx.decode(hex.decode(raw))
      } catch {
        throw new Error('Unable to read the previous Litecoin transaction.')
      }
      // The txid excludes witness data.
      const bytes = RawTx.encode({ ...parent, segwitFlag: false, witnesses: undefined })
      if (hex.encode(sha256x2(bytes).reverse()) !== txid.toLowerCase()) {
        throw new Error('Previous Litecoin transaction ID mismatch.')
      }
      decoded.set(txid, parent)
    }
    const output = parent.outputs[vout]
    if (!output || output.amount.toString() !== input.amount) {
      throw new Error('Previous Litecoin transaction output or amount mismatch.')
    }
    const script = hex.encode(output.script)
    const matches = input.scriptType === 'p2pkh' ? /^76a914[0-9a-f]{40}88ac$/.test(script)
      : input.scriptType === 'p2sh-p2wpkh' ? /^a914[0-9a-f]{40}87$/.test(script)
      : input.scriptType === 'p2wpkh' && /^0014[0-9a-f]{40}$/.test(script)
    if (!matches) throw new Error('Previous Litecoin output does not match its account script type.')
    input.hex = raw
  }
}
