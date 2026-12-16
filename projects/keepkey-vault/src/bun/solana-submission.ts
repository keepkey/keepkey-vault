/**
 * KEEPKEY-279: a signed Solana transfer whose broadcast met a gateway error may
 * still have landed. Its id is its first signature, known before submission, so:
 *
 * - Before (re)submitting a signed transfer, ask the network whether that
 *   signature already landed: a retry then returns the existing txid instead of
 *   sending again.
 * - After a failed submission, check a few times; if it landed it is a success.
 *   Otherwise it is recorded as pending, and the error says the transfer may
 *   still land (never a plain "failed").
 * - While such a transfer is pending, building a NEW transfer from that chain
 *   checks it first, so re-signing cannot send the same funds twice. A pending
 *   entry is released only when the network says the signature is unknown and its
 *   blockhash can no longer be valid.
 */
import bs58 from 'bs58'

export type SolanaSignatureStatus = { state: 'unknown' } | { state: 'landed'; failed: boolean; err?: unknown }

/** The transaction's signature (its txid) from a base64 wire transaction; null if unsigned or malformed. */
export function solanaTxSignature(serializedBase64: string): string | null {
	let bytes: Buffer
	try { bytes = Buffer.from(serializedBase64, 'base64') } catch { return null }
	let count = 0, offset = 0
	for (let shift = 0; offset < 3; shift += 7) {
		const byte = bytes[offset++]
		if (byte === undefined) return null
		count |= (byte & 0x7f) << shift
		if (!(byte & 0x80)) break
	}
	if (count < 1 || bytes.length < offset + 64) return null
	const signature = bytes.subarray(offset, offset + 64)
	if (signature.every(byte => byte === 0)) return null
	return bs58.encode(Uint8Array.from(signature))
}

/** getSignatureStatuses with history: any status (processed or later) means it landed. Throws when the node does not answer. */
export async function readSolanaSignatureStatus(signature: string, endpoint: string, fetchImpl: typeof fetch = fetch): Promise<SolanaSignatureStatus> {
	const response = await fetchImpl(endpoint, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignatureStatuses', params: [[signature], { searchTransactionHistory: true }] }),
		signal: AbortSignal.timeout(6000),
	})
	if (!response.ok) throw new Error(`Solana signature status lookup failed (${response.status})`)
	const body = await response.json() as any
	if (body?.error) throw new Error(body.error.message || 'Solana signature status lookup failed')
	if (!Array.isArray(body?.result?.value)) throw new Error('Solana RPC returned no signature status')
	const status = body.result.value[0]
	if (!status) return { state: 'unknown' }
	return { state: 'landed', failed: status.err != null, err: status.err ?? undefined }
}

/** A blockhash is valid for ~150 blocks (about 60-90 s); past this a never-seen transfer cannot land. */
export const SOLANA_PENDING_WINDOW_MS = 150_000

export class SolanaSubmissionUnknownError extends Error {
	constructor(readonly signature: string, cause: string) {
		super(`Broadcast result unknown (${cause}). The signed transfer ${signature} may still go through. Do not sign it again: press Broadcast again (it checks the network first) or wait about 2 minutes.`)
	}
}

const landedFailed = (signature: string, err: unknown) =>
	new Error(`Transaction ${signature} failed on chain: ${JSON.stringify(err)}. The fee may have been charged.`)

type Meta = { chainId: string; from?: string }

export function createSolanaSubmissions(deps: {
	readStatus: (signature: string) => Promise<SolanaSignatureStatus>
	now?: () => number
	sleep?: (ms: number) => Promise<void>
	settleChecks?: number
	settleDelayMs?: number
}) {
	const now = deps.now ?? Date.now
	const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
	const pending = new Map<string, Meta & { submittedAt: number }>()
	const status = (signature: string) => deps.readStatus(signature).catch(() => null)

	return {
		pending: () => [...pending.entries()].map(([signature, meta]) => ({ signature, ...meta })),

		/** Submit a signed transfer once: settled already → its txid; failure → check settlement, else pending. */
		async submit(signature: string, meta: Meta, send: () => Promise<{ txid: string }>): Promise<{ txid: string; alreadySettled?: boolean }> {
			const before = await status(signature)
			if (before?.state === 'landed') {
				pending.delete(signature)
				if (before.failed) throw landedFailed(signature, before.err)
				return { txid: signature, alreadySettled: true }
			}
			try {
				const result = await send()
				pending.delete(signature)
				return result
			} catch (error: any) {
				for (let i = 0; i < (deps.settleChecks ?? 3); i++) {
					await sleep(deps.settleDelayMs ?? 1500)
					const after = await status(signature)
					if (after?.state === 'landed') {
						pending.delete(signature)
						if (after.failed) throw landedFailed(signature, after.err)
						return { txid: signature }
					}
				}
				pending.set(signature, { ...meta, submittedAt: pending.get(signature)?.submittedAt ?? now() })
				throw new SolanaSubmissionUnknownError(signature, String(error?.message || error || 'gateway error').slice(0, 300))
			}
		},

		/** Before building a new transfer: a pending one from the same chain/sender must be settled or expired first. */
		async beforeBuild(meta: Meta): Promise<void> {
			for (const [signature, entry] of pending) {
				if (entry.chainId !== meta.chainId || (entry.from && meta.from && entry.from !== meta.from)) continue
				const current = await status(signature)
				if (current?.state === 'landed') {
					pending.delete(signature)
					if (current.failed) continue
					throw new Error(`Your previous transfer ${signature} went through. Refresh the balance before sending again.`)
				}
				if (current?.state === 'unknown' && now() - entry.submittedAt > SOLANA_PENDING_WINDOW_MS) {
					pending.delete(signature) // never landed, and its blockhash has expired: it never will
					continue
				}
				throw new Error(current
					? `A previous transfer (${signature}) may still go through. Wait about 2 minutes, then try again.`
					: `Could not check whether your previous transfer (${signature}) went through. Check it in a block explorer or try again shortly.`)
			}
		},
	}
}
