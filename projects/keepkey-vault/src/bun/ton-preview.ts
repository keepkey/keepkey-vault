import type { SigningRequestInfo } from '../shared/types'
import { computeTonBodyHash, parseTonAddress, tonAddressBounceable, type TonBuildResult } from './txbuilder/ton'

/** The /ton/sign-transaction fields this computer can check against raw_tx. */
export interface TonSignFields {
  raw_tx: string
  to_address?: string
  amount?: string
  seqno?: number
  expire_at?: number
  bounce?: boolean
  memo?: string
  workchain?: number
}

/** A v4R2 transfer whose body-cell hash is exactly raw_tx. */
export interface TonVerifiedTransfer {
  toAddress: string
  amountNano: string
  seqno: number
  expireAt: number
  bounce: boolean
  memo?: string
  workchain: number
}

export type TonTransferCheck =
  | { kind: 'blind' }
  | { kind: 'verified'; transfer: TonVerifiedTransfer }
  | { kind: 'mismatch'; reason: string }

const UINT64_MAX = (1n << 64n) - 1n

/** The bytes hdwallet's tonSignTx sends for a raw_tx string: hex when every
 *  character is hex, base64 otherwise. */
export function tonRawTxBytes(rawTx: string): Buffer {
  return /^[0-9a-fA-F]+$/.test(rawTx) ? Buffer.from(rawTx, 'hex') : Buffer.from(rawTx, 'base64')
}

/**
 * raw_tx is the 32-byte hash of a v4R2 signing body. The device signs it
 * blind, so the app's to_address/amount say nothing by themselves. With
 * seqno and expire_at too, this computer rebuilds the body the way
 * /ton/build-transfer does and compares hashes: equal means the signature
 * authorizes exactly that one transfer; different means the app lied.
 */
export function checkTonTransfer(body: TonSignFields): TonTransferCheck {
  const { to_address: to, amount, seqno, expire_at: expireAt } = body
  if (to === undefined || amount === undefined || seqno === undefined || expireAt === undefined) return { kind: 'blind' }
  const hash = tonRawTxBytes(body.raw_tx)
  if (hash.length !== 32) return { kind: 'blind' }
  if (!/^\d+$/.test(amount) || BigInt(amount) > UINT64_MAX) return { kind: 'mismatch', reason: 'amount must be a whole number of nanoTON' }
  let dest: { workchain: number; hash: Buffer }
  try { dest = parseTonAddress(to) } catch (e: any) { return { kind: 'mismatch', reason: `to_address: ${e.message}` } }
  if (body.workchain !== undefined && body.workchain !== dest.workchain) return { kind: 'mismatch', reason: 'workchain does not match to_address' }
  const bounce = body.bounce ?? tonAddressBounceable(to)
  const memo = body.memo || undefined
  let recomputed: string
  try {
    recomputed = computeTonBodyHash({
      seqno, expireAt,
      _internal: { destWorkchain: dest.workchain, destHash: dest.hash.toString('hex'), amountNano: amount, bounce, memo },
    } as TonBuildResult)
  } catch (e: any) {
    return { kind: 'mismatch', reason: e.message }
  }
  if (recomputed !== hash.toString('hex')) return { kind: 'mismatch', reason: 'to_address, amount, seqno, expire_at, bounce and memo do not hash to raw_tx' }
  return { kind: 'verified', transfer: { toAddress: to, amountNano: BigInt(amount).toString(), seqno, expireAt, bounce, memo, workchain: dest.workchain } }
}

function tonAmount(nano: string): string {
  const n = BigInt(nano)
  const fraction = (n % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '')
  return `${n / 1_000_000_000n}${fraction ? `.${fraction}` : ''} TON`
}

/** The /ton/sign-transaction approval card. Only a verified transfer shows a
 *  recipient and amount. Every released firmware signs TON behind
 *  AdvancedMode ("TON Blind Sign", fsm_msg_ton.h), verified or not. */
export function applyTonSigningPreview(info: SigningRequestInfo, check: TonTransferCheck): void {
  info.chain = 'ton'
  info.requiresAdvancedMode = true
  if (check.kind === 'verified') {
    info.to = check.transfer.toAddress
    info.value = tonAmount(check.transfer.amountNano)
    info.tonMemo = check.transfer.memo
  } else {
    info.needsBlindSigning = true
  }
}
