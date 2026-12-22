import { classifyUtxoOutput } from './utxoOutput'
import { CHAINS } from './chains'
import { pathToString } from '../mainview/lib/bip44'

/** English UI text with {{placeholders}}; the UI shows uiText(text, values). */
export interface UiMessage { text: string; values?: Record<string, string | number> }

export const UNREADABLE_MEMO = 'OP_RETURN data is present but cannot be shown as readable text. Review the raw payload and device.'

/** Review only fields actually present in the UTXO signing request. A swap
 * memo describes claimed intent; it does not authenticate the vault/router. */
export interface UtxoPreview {
  coin: string
  /** `unverified`: marked as change, but with no KeepKey derivation path. */
  sends: { address: string; amount: string; unverified?: boolean }[]
  change: string[]
  fee?: string
  /** All OP_RETURN outputs, in order. Output numbers include payments and change. */
  memos: { output: number; text?: string }[]
  /** Only a unique, readable memo can supply a single set of swap terms. */
  memo?: string
  swap?: { asset: string; destination: string; minimum: string; affiliate?: string }
  warnings: UiMessage[]
}

function sats(value: unknown): bigint | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const raw = String(value)
  return /^\d+$/.test(raw) ? BigInt(raw) : undefined
}
function display(value: bigint, unit?: string): string {
  if (!unit) return `${value} base units`
  return `${value / 100000000n}.${(value % 100000000n).toString().padStart(8, '0')} ${unit}`
}
function memoText(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const bytes = atob(value)
    if (!/^[\x20-\x7e]+$/.test(bytes)) return undefined
    return bytes
  } catch { return undefined }
}
function minimum(raw: string, asset: string): string {
  if (!/^\d+$/.test(raw)) return `${raw} (${asset}, raw memo units)`
  const units = BigInt(raw)
  return `${units / 100000000n}.${(units % 100000000n).toString().padStart(8, '0')} ${asset}`
}

/** A valid change output carries the KeepKey's derivation path. */
export function isVerifiedChange(output: any): boolean {
  return !!output && classifyUtxoOutput(output).kind === 'change'
}
function claimsChange(output: any): boolean {
  return !!(output?.isChange || output?.addressType === 'change')
}

export function utxoPreview(payload: unknown): UtxoPreview | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const tx = payload as Record<string, any>
  if (!Array.isArray(tx.inputs) || !Array.isArray(tx.outputs)) return undefined
  if (tx.coin != null && typeof tx.coin !== 'string') return undefined
  const coin = tx.coin || 'Bitcoin'
  const unit = CHAINS.find(chain => chain.chainFamily === 'utxo' && chain.coin === coin)?.symbol
  const sends: UtxoPreview['sends'] = []
  const change: string[] = []
  let totalOut = 0n
  let amountsComplete = true
  const memos: UtxoPreview['memos'] = []
  let unverifiedChange = 0
  for (const [index, output] of tx.outputs.entries()) {
    const amount = sats(output?.amount)
    if (amount === undefined) amountsComplete = false
    else totalOut += amount
    const classification = classifyUtxoOutput(output ?? {}).kind
    if (classification === 'memo') {
      memos.push({ output: index + 1, text: memoText(output.opReturnData) })
    } else if (classification === 'change') {
      change.push(amount === undefined ? `Unknown ${unit || coin} amount` : display(amount,unit))
    } else {
      const unverified = claimsChange(output)
      if (unverified) unverifiedChange++
      const address = classification === 'transfer' ? pathToString(output.addressNList) : output?.address
      sends.push({ address: typeof address === 'string' ? address : 'Address not supplied',
        amount: amount === undefined ? `Unknown ${unit || coin} amount` : display(amount,unit), ...(unverified ? { unverified } : {}) })
    }
  }
  const inputs = tx.inputs.map((input: any) => sats(input?.amount))
  const fee = amountsComplete && inputs.every((value: bigint | undefined) => value !== undefined)
    ? inputs.reduce((sum: bigint, value: bigint | undefined) => sum + value!, 0n) - totalOut : undefined
  const memo = memos.length === 1 ? memos[0].text : undefined
  const preview: UtxoPreview = { coin, sends, change, memos,
    fee: fee !== undefined && fee >= 0n ? display(fee,unit) : undefined, memo, warnings: [] }
  if (memo) {
    const parts = memo.split(':')
    const match = /^(?:=|SWAP)$/.test(parts[0]) && /^([A-Z0-9]+)\.([A-Z0-9]+)(?:-.+)?$/.exec(parts[1] || '')
    if (match && parts[2] && parts[3]) {
      preview.swap = { asset: parts[1], destination: parts[2], minimum: minimum(parts[3], match[2]),
        affiliate: parts[5] && /^\d+$/.test(parts[5]) ? `${(Number(parts[5]) / 100).toFixed(2)}%` : undefined }
      preview.warnings.push({ text: 'Swap terms come from the signed memo. The {{unit}} vault address and output outcome are not independently verified here.', values: { unit: unit || coin } })
    }
  }
  if (memos.some(m => !m.text)) preview.warnings.push({ text: UNREADABLE_MEMO })
  if (unverifiedChange === 1) preview.warnings.push({ text: 'An output is marked as change without a KeepKey path, so it is listed as a send (unverified). Check the address before you sign.' })
  else if (unverifiedChange) preview.warnings.push({ text: '{{n}} outputs are marked as change without a KeepKey path, so they are listed as a send (unverified). Check the address before you sign.', values: { n: unverifiedChange } })
  return preview
}
