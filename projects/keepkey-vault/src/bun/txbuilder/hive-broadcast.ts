/** Hive transaction IDs come from the signed bytes. Never resend after a lost gateway reply. */
import { MAGI_GATEWAY } from '../swap/magi-gateway'
import { createHash } from 'node:crypto'
import { hiveTimeIso, HIVE_MAINNET_CHAIN_ID, type HiveOpTuple, type HiveTxHeader } from './hive-ops'

export interface SignedHiveTx {
	ref_block_num: number
	ref_block_prefix: number
	expiration: string
	operations: HiveOpTuple[]
	extensions: []
	signatures: string[]
}

function bytesToHex(b: Uint8Array): string {
	let out = ''
	for (const x of b) out += x.toString(16).padStart(2, '0')
	return out
}

function toHex(sig: Uint8Array | Buffer | string): string {
	const hex = typeof sig === 'string' ? sig.replace(/^0x/, '') : bytesToHex(sig as Uint8Array)
	// Compact recoverable secp256k1 signature: 65 bytes.
	if (!/^[0-9a-f]{130}$/i.test(hex)) throw new Error('Hive: malformed signature from device')
	return hex.toLowerCase()
}

/** The JSON transaction a node accepts, rebuilt from the signed header. */
export function assembleSignedHiveTx(params: {
	header: Pick<HiveTxHeader, 'refBlockNum' | 'refBlockPrefix' | 'expirationUnix'>
	operations: HiveOpTuple[]
	signature: Uint8Array | Buffer | string
}): SignedHiveTx {
	return {
		ref_block_num: params.header.refBlockNum,
		ref_block_prefix: params.header.refBlockPrefix,
		// From the SIGNED expirationUnix, never a separately fetched ISO string:
		// a different expiration is a different transaction.
		expiration: hiveTimeIso(params.header.expirationUnix),
		operations: params.operations,
		extensions: [],
		signatures: [toHex(params.signature)],
	}
}

/** Hive transaction id: sha256(serialized tx, no signatures)[0:20], hex.
 *  Accepts the device's bytes with or without the 32-byte chain-id prefix. */
export function hiveTxId(serializedTx: Uint8Array | Buffer, chainId: string = HIVE_MAINNET_CHAIN_ID): string {
	let bytes = new Uint8Array(serializedTx)
	if (bytes.length > 32 && bytesToHex(bytes.subarray(0, 32)) === chainId.toLowerCase()) bytes = bytes.subarray(32)
	return createHash('sha256').update(bytes).digest('hex').slice(0, 40)
}

export class HiveSubmissionUnknown extends Error {
  constructor(readonly txid: string) {
    super('Hive submission was not confirmed. Check transaction ' + txid + ' before trying again.')
  }
}

export async function broadcastSignedHiveTx(tx: SignedHiveTx, txid: string, opts: {
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
} = {}): Promise<{ txid: string }> {
  if (!/^[a-f0-9]{40}$/.test(txid) || tx.signatures?.length !== 1) throw new Error('Invalid signed Hive transaction')
  const { signatures, ...unsigned } = tx
  const body = JSON.stringify({ ...unsigned, signature: signatures[0] })
  try {
    const response = await (opts.fetchImpl ?? fetch)(MAGI_GATEWAY + '/hive/broadcast-ops', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body, signal: AbortSignal.timeout(20_000),
    })
    const result = await response.json() as any
    if (response.ok && result?.success === true && result.txid?.toLowerCase() === txid) return { txid }
    if (result?.success === false && /\bduplicate transaction\b/i.test(String(result.error ?? '')) &&
        (!result.txid || result.txid.toLowerCase() === txid)) return { txid }
  } catch { /* A lost reply does not prove rejection. Preserve the signed ID. */ }
  throw new HiveSubmissionUnknown(txid)
}
