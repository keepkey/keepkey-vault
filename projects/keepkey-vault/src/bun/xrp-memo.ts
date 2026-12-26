import { versionCompare } from '../shared/firmware-versions'

/** Older firmware does not know the memo of an XRP payment: it signs without it and reports no error.
 *  A swap deposit would then reach the vault with no instructions. */
export const XRP_MEMO_MIN_FIRMWARE = '7.15.0'
const guarded = new WeakSet<object>()
const text = (memo: unknown) => String(memo ?? '').trim()

export function assertXrpMemoSupported(memo: unknown, firmware: string | undefined) {
  // Unknown firmware goes on: the signed bytes are checked below.
  if (!text(memo) || !firmware || versionCompare(firmware, XRP_MEMO_MIN_FIRMWARE) >= 0) return
  throw new Error(`KeepKey firmware ${firmware} cannot sign the memo this XRP payment needs. Nothing was signed or sent.`)
}

/** Covers every signer of XRP at once: sends, swaps and apps. */
export function installXrpMemoGuard(wallet: any, firmware: () => string | undefined) {
  if (typeof wallet?.rippleSignTx !== 'function' || guarded.has(wallet)) return
  guarded.add(wallet)
  const sign = wallet.rippleSignTx.bind(wallet)
  wallet.rippleSignTx = async (request: any) => {
    const memo = text(request?.tx?.value?.memo)
    assertXrpMemoSupported(memo, firmware())
    const signed = await sign(request)
    if (memo && !Buffer.from(signed?.value?.signatures?.[0]?.serializedTx ?? '', 'base64').includes(memo)) {
      throw new Error('The KeepKey left out the memo this XRP payment needs. The signature was discarded and nothing was sent.')
    }
    return signed
  }
}
