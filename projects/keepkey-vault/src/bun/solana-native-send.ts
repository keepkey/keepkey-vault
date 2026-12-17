import bs58 from 'bs58'
import type { BuildTxParams } from '../shared/types'
import { MEMO_V2_PROGRAM, SYSTEM_PROGRAM } from './solana-firmware-review'
import { parseSolanaMessage, parseSolanaTx, serializeSolanaMessage, SOLANA_MAX_TX_BYTES, SOLANA_V1_PREFIX, solanaMessageSlice } from './solana-tx'
import type { SolanaLifetime } from './solana-two-step'
import { solanaTransferLamportsForAmount } from './txbuilder/solana'

/** Pioneer supplies the bytes. Only an exact System transfer (plus the user's
 * optional memo) qualifies for Desktop to replace the blockhash after review.
 * For MAX, amount is the balance shown to the user, before the signature fee. */
export function matchesNativeSolanaTransfer(
  unsignedTx: any, owner: string, to: string, amount: string, isMax: boolean, memo?: string,
): boolean {
  try {
    if (typeof unsignedTx?.rawTx !== 'string' || unsignedTx.rawTx.length > 4 * Math.ceil(SOLANA_MAX_TX_BYTES / 3) ||
      Object.keys(unsignedTx).some(key => key !== 'rawTx' && key !== 'addressNList')) return false
    if (typeof amount !== 'string' || !/^\d+(?:\.\d{1,9}0*)?$/.test(amount) ||
      (memo !== undefined && typeof memo !== 'string')) return false
    const lamports = solanaTransferLamportsForAmount(amount, isMax)
    if (lamports <= 0n) return false
    const wire = Buffer.from(unsignedTx.rawTx, 'base64')
    if (wire.length > SOLANA_MAX_TX_BYTES || wire.toString('base64') !== unsignedTx.rawTx ||
      wire[0] !== 1 || wire.subarray(1, 65).some(byte => byte !== 0)) return false
    const raw = Uint8Array.from(wire)
    const bytes = solanaMessageSlice(raw, parseSolanaTx(raw))
    const message = parseSolanaMessage(bytes, true)
    const { header, instructions } = message
    const keys = message.staticAccounts.map(key => bs58.encode(key))
    if (message.version === 'v1' || message.altEntries.length || header.numRequiredSignatures !== 1 ||
      header.numReadonlySignedAccounts !== 0 || header.numReadonlyUnsignedAccounts !== (memo ? 2 : 1) ||
      keys.length !== (memo ? 4 : 3) || new Set(keys).size !== keys.length ||
      keys[0] !== owner || keys[1] !== to || instructions.length !== (memo ? 2 : 1) ||
      !Buffer.from(bytes).equals(serializeSolanaMessage(message))) return false

    const transfer = instructions.find(ix => keys[ix.programIdIndex] === SYSTEM_PROGRAM)
    if (!transfer || transfer.programIdIndex < 2 || transfer.accountIndices.length !== 2 ||
      transfer.accountIndices[0] !== 0 || transfer.accountIndices[1] !== 1) return false
    const data = Buffer.from(transfer.data)
    if (data.length !== 12 || data.readUInt32LE() !== 2 || data.readBigUInt64LE(4) !== lamports) return false
    if (!memo) return true
    const note = instructions.find(ix => keys[ix.programIdIndex] === MEMO_V2_PROGRAM)
    return !!note && note.programIdIndex >= 2 &&
      (note.accountIndices.length === 0 || (note.accountIndices.length === 1 && note.accountIndices[0] === 0)) &&
      Buffer.from(note.data).equals(new TextEncoder().encode(memo))
  } catch { return false }
}

type SendSession = { owner: string; endpoint: string; checkSession: () => void }
type Review = SendSession & { unsignedTx: { rawTx: string; addressNList: number[] }; to: string }
type Signed = SendSession & { serializedTx: string; lifetime: SolanaLifetime; to: string }
const expired = () => new Error('The Solana send changed or expired. Check your activity before starting a new transfer.')

/** The webview carries an opaque reference between build, sign and broadcast.
 * Issued only on the in-app build path. Never accept a caller's choice of
 * blockhash, lifetime, sender or path when resuming a reviewed send. */
export class NativeSolanaSends {
  private readonly reviews = new Map<string, Review>()
  private readonly signed = new Map<string, Signed>()

  private keep<T>(entries: Map<string, T>, entry: T): string {
    if (entries.size >= 8) entries.delete(entries.keys().next().value!)
    const id = crypto.randomUUID()
    entries.set(id, entry)
    setTimeout(() => entries.delete(id), 5 * 60_000).unref()
    return id
  }

  issue(params: BuildTxParams, tx: any, session: SendSession) {
    if (params.chainId !== 'solana' || params.caip || params.isSwapDeposit ||
      params.tokenBalance != null || params.tokenDecimals != null) return tx
    // v1 has a different signature layout and stays on its existing route.
    if (typeof tx?.rawTx === 'string' && Buffer.from(tx.rawTx, 'base64')[0] === SOLANA_V1_PREFIX) return tx
    session.checkSession()
    const amount = params.isMax ? params.nativeBalance : params.amount
    if (!amount || !Array.isArray(tx?.addressNList) || !tx.addressNList.length ||
      !matchesNativeSolanaTransfer(tx, session.owner, params.to, amount, !!params.isMax, params.memo)) {
      throw new Error('The Solana transaction does not match the transfer. Check the amount, balance and recipient, then rebuild.')
    }
    const unsignedTx = { rawTx: tx.rawTx, addressNList: [...tx.addressNList] }
    const solanaReviewId = this.keep(this.reviews, { ...session, unsignedTx, to: params.to })
    return { ...tx, solanaReviewId }
  }

  claim(tx: any): Review | undefined {
    if (tx.solanaReviewId === undefined) {
      if ([...this.reviews.values()].some(entry => entry.unsignedTx.rawTx === tx.rawTx)) throw expired()
      return undefined
    }
    const entry = this.reviews.get(tx.solanaReviewId)
    this.reviews.delete(tx.solanaReviewId)
    if (!entry || tx.rawTx !== entry.unsignedTx.rawTx || !Array.isArray(tx.addressNList) ||
      tx.addressNList.length !== entry.unsignedTx.addressNList.length ||
      entry.unsignedTx.addressNList.some((n, i) => n !== tx.addressNList[i]) ||
      Object.keys(tx).some(k => k !== 'rawTx' && k !== 'addressNList' && k !== 'solanaReviewId')) throw expired()
    entry.checkSession()
    return entry
  }

  complete(review: Review, result: { signature: Uint8Array; serializedTx: string; lifetime: SolanaLifetime }) {
    review.checkSession()
    const { serializedTx, signature, lifetime } = result
    const { owner, to, endpoint, checkSession } = review
    const solanaSendId = this.keep(this.signed, { owner, to, endpoint, checkSession, serializedTx, lifetime })
    return { signature, serializedTx, solanaSendId }
  }

  async beforeBroadcast(
    params: { chainId: string; signedTx: any; fromAddress?: string; to?: string },
    verify: (endpoint: string, lifetime: SolanaLifetime) => Promise<void>,
  ) {
    const { solanaSendId, serializedTx } = params.signedTx
    if (solanaSendId === undefined) {
      if ([...this.signed.values()].some(entry => entry.serializedTx === serializedTx)) throw expired()
      return
    }
    const entry = this.signed.get(solanaSendId)
    if (!entry || params.chainId !== 'solana' || serializedTx !== entry.serializedTx ||
      params.to?.trim() !== entry.to || (params.fromAddress !== undefined && params.fromAddress !== entry.owner)) throw expired()
    entry.checkSession()
    await verify(entry.endpoint, entry.lifetime)
    entry.checkSession()
    if (!this.signed.delete(solanaSendId)) throw expired()
  }
}
