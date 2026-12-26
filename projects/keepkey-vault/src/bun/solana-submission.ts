import bs58 from 'bs58'
import { SOLANA_SIGN_SECONDS } from '../shared/solana-sign-window'
import { parseSolanaMessage, parseSolanaTx, solanaMessageSlice, startsWithAdvanceNonce } from './solana-tx'

export type SolanaSignatureStatus =
  | { state: 'unknown'; slot?: number }
  | { state: 'processing' }
  | { state: 'landed'; failed: boolean; err?: unknown }

export function solanaTxSignature(serializedBase64: string): string | null {
  try {
    const bytes = new Uint8Array(Buffer.from(serializedBase64, 'base64'))
    const { sigStart } = parseSolanaTx(bytes)
    const signature = bytes.subarray(sigStart, sigStart + 64)
    return signature.length === 64 && signature.some(b => b !== 0) ? bs58.encode(signature) : null
  } catch { return null }
}

/** Only the Desktop send path. Sponsored swaps have a separate signing flow. */
export function solanaSendIdentity(serialized: string, expectedOwner?: string) {
  const bytes = new Uint8Array(Buffer.from(serialized, 'base64'))
  const wire = parseSolanaTx(bytes)
  const parsed = parseSolanaMessage(solanaMessageSlice(bytes, wire), true)
  if (wire.sigCount !== 1 || parsed.header.numRequiredSignatures !== 1 || !parsed.staticAccounts.length) {
    throw new Error('Expected a signed single-account Solana transfer')
  }
  if (startsWithAdvanceNonce(parsed)) throw new Error('Durable nonce transactions require the dedicated Solana signing flow')
  const owner = bs58.encode(parsed.staticAccounts[0])
  if (expectedOwner && owner !== expectedOwner) throw new Error('Signed Solana transfer has a different sender')
  return { owner, blockhash: bs58.encode(parsed.recentBlockhash) }
}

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
  const values = body?.result?.value
  if (!Array.isArray(values) || values.length !== 1) throw new Error('Solana RPC returned no signature status')
  const status = values[0]
  const slot = body?.result?.context?.slot
  if (status === null) return Number.isSafeInteger(slot) && slot >= 0 ? { state: 'unknown', slot } : { state: 'unknown' }
  if (!status || !Object.prototype.hasOwnProperty.call(status, 'err') ||
      !['processed', 'confirmed', 'finalized'].includes(status.confirmationStatus) ||
      (status.err !== null && typeof status.err !== 'string' && typeof status.err !== 'object')) {
    throw new Error('Incomplete Solana signature status')
  }
  if (status.confirmationStatus === 'processed') return { state: 'processing' }
  return { state: 'landed', failed: status.err !== null, err: status.err ?? undefined }
}

export class SolanaSubmissionUnknownError extends Error {
  constructor(readonly signature: string) {
    super(`Broadcast result unknown. The signed transfer ${signature} may still go through. Do not sign again. Check its status before continuing.`)
  }
}
const landedFailed = (signature: string, err: unknown) =>
  new Error(`Transaction ${signature} failed on chain: ${JSON.stringify(err)}. The fee may have been charged.`)

export type SolanaSendScope = { chainId: string; from?: string; wallet?: string; private?: boolean }
export type PendingSolanaSend = { signature: string; blockhash?: string; validSlot?: number }
export type SolanaPendingStore = {
  read: (key: string) => PendingSolanaSend | undefined
  write: (key: string, entry?: PendingSolanaSend) => void
}

/** A prior positive confirmation anchors the blockhash. Never use local elapsed time
 * to infer expiry. Recheck history at or beyond the finalized invalidation slot. */
export function createSolanaSubmissions(deps: {
  readStatus: (signature: string) => Promise<SolanaSignatureStatus>
  checkBlockhash?: (hash: string, validSlot?: number) => Promise<{ slot: number; valid: boolean }>
  store?: SolanaPendingStore
  sleep?: (ms: number) => Promise<void>
  settleChecks?: number
  settleDelayMs?: number
}) {
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const pending = new Map<string, PendingSolanaSend>()
  const submitting = new Set<string>()
  const scope = (m: SolanaSendScope) => JSON.stringify([!!m.private, m.wallet, m.chainId, m.from])
  const status = (signature: string) => deps.readStatus(signature).catch(() => null)
  function read(meta: SolanaSendScope) {
    const key = scope(meta)
    const row = pending.get(key) ?? (meta.private ? undefined : deps.store?.read(key))
    if (row) pending.set(key, row)
    return row
  }
  function save(meta: SolanaSendScope, row?: PendingSolanaSend) {
    const key = scope(meta)
    if (!meta.private) deps.store?.write(key, row)
    if (row) pending.set(key, row)
    else pending.delete(key)
  }

  async function reconcile(meta: SolanaSendScope, row: PendingSolanaSend) {
    const state = await status(row.signature)
    if (state?.state === 'landed') return state
    if (state?.state === 'unknown' && row.blockhash && deps.checkBlockhash) {
      const check = await deps.checkBlockhash(row.blockhash, row.validSlot).catch(() => null)
      if (check && Number.isSafeInteger(check.slot) && check.slot >= 0) {
        if (check.valid && row.validSlot === undefined && read(meta) === row) {
          save(meta, { ...row, validSlot: check.slot })
        } else if (check.valid === false && row.validSlot !== undefined && check.slot > row.validSlot) {
          const final = await status(row.signature)
          if (final?.state === 'landed') return final
          if (final?.state === 'unknown' && final.slot !== undefined && final.slot >= check.slot) return { state: 'expired' as const }
        }
      }
    }
    if (!state) throw new Error(`Could not check whether your previous transfer (${row.signature}) went through. Check its status before continuing.`)
    throw new SolanaSubmissionUnknownError(row.signature)
  }

  return {
    pending: () => [...pending.values()],
    async submit(signature: string, meta: SolanaSendScope & { blockhash?: string }, send: () => Promise<{ txid: string }>,
      prepare?: () => Promise<void>): Promise<{ txid: string; alreadySettled?: boolean }> {
      const key = scope(meta)
      const previous = read(meta)
      if (submitting.has(key)) throw new Error('A previous Solana transfer is still being submitted')
      submitting.add(key)
      try {
        if (previous) {
          const state = await reconcile(meta, previous)
          save(meta)
          if (state.state === 'expired') throw new Error('Previous Solana transfer expired. Rebuild and review the transfer.')
          if (state.failed) throw landedFailed(previous.signature, state.err)
          if (previous.signature !== signature) throw new Error('Your previous transfer went through. Refresh before sending again.')
          return { txid: signature, alreadySettled: true }
        }
        const [before, block] = await Promise.all([
          status(signature),
          meta.blockhash ? deps.checkBlockhash?.(meta.blockhash).catch(() => null) : undefined,
        ])
        if (before?.state === 'landed') {
          if (before.failed) throw landedFailed(signature, before.err)
          return { txid: signature, alreadySettled: true }
        }
        const validSlot = block?.valid && Number.isSafeInteger(block.slot) && block.slot >= 0 ? block.slot : undefined
        if (meta.blockhash && block?.valid === false) {
          throw new Error(`This Solana transfer expired before it was sent: it stays valid for only about ${SOLANA_SIGN_SECONDS} seconds after signing starts. Nothing was sent. Start the transfer again and confirm it on your KeepKey without a long pause.`)
        }
        if (meta.blockhash && deps.checkBlockhash && validSlot === undefined) {
          throw new Error('Could not verify the signed Solana blockhash. No transfer was submitted.')
        }
        await prepare?.()
        // Reserve the sender atomically before starting the broadcast. A failed
        // durable write prevents the network call. Never store signed bytes.
        save(meta, { signature, blockhash: meta.blockhash, validSlot })
        if (before?.state === 'processing') throw new SolanaSubmissionUnknownError(signature)
        let result: { txid: string }
        try {
          result = await send()
          if (result.txid !== signature) throw new Error('Unexpected Solana signature from broadcast')
        } catch {
          for (let i = 0; i < (deps.settleChecks ?? 3); i++) {
            await sleep(deps.settleDelayMs ?? 1500)
            const after = await status(signature)
            if (after?.state === 'landed') {
              save(meta)
              if (after.failed) throw landedFailed(signature, after.err)
              return { txid: signature }
            }
          }
          throw new SolanaSubmissionUnknownError(signature)
        }
        save(meta)
        return result
      } finally { submitting.delete(key) }
    },
    async beforeBuild(meta: SolanaSendScope): Promise<void> {
      const key = scope(meta)
      if (submitting.has(key)) throw new Error('A previous Solana transfer is still being submitted')
      const row = read(meta)
      if (!row) return
      const state = await reconcile(meta, row)
      if (read(meta) !== row || submitting.has(key)) throw new Error('Solana submission changed. Check its status again.')
      save(meta)
      if (state.state === 'landed' && !state.failed) {
        throw new Error(`Your previous transfer ${row.signature} went through. Refresh the balance before sending again.`)
      }
    },
  }
}
