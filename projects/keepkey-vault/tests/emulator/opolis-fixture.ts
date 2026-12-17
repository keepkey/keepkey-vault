import { utils } from 'ethers'
import type { EvmSchemaSpec } from '../../src/bun/evm-certified-schema'
import type { AlphaReview, ReviewScreen } from './alpha-review'

export function opolisExample(spec: EvmSchemaSpec, signedPayload?: string, amount = '25') {
  const approval = spec.method === 'approve'
  const word = utils.parseUnits(amount, spec.args[1].decimals).toHexString().slice(2).padStart(64, '0')
  const data = spec.selector + spec.args[0].pinned!.slice(2).padStart(64, '0') + word +
    (approval ? '' : '2a'.padStart(64, '0'))
  return {
    chainId: 1, addressNList: [0x8000002c, 0x8000003c, 0x80000000, 0, 0], nonce: '0x7fffffff',
    gasPrice: '0x3b9aca00', gasLimit: '0x030d40', to: spec.contract, data, value: '0x',
    ...(signedPayload ? { txMetadata: { keyId: 128, signedPayload } } : {}),
  }
}

/** Synthetic only. Advance expected review pages and decline the final fee.
 * Stop at the first warning or any screen outside this flow. */
export async function reviewOpolisFixture(alpha: AlphaReview, spec: EvmSchemaSpec, payload?: string) {
  const screens: ReviewScreen[] = []
  const canAdvance = [spec.intent!.title, 'Limits', 'Contract', 'token', 'payrollId', 'memberId', 'Spender',
    'KeepKey ClearSign', 'Approve', 'Send']
  let declined = false
  try {
    await alpha.run(() => (alpha.wallet as any).ethSignTx(opolisExample(spec, payload)), screens,
      (frame, i) => i < 9 && canAdvance.includes(frame.title))
  } catch (e: any) {
    declined = e?.type === 'ActionCancelled' || /cancel/i.test(String(e?.message?.message ?? e?.message))
  }
  if (!declined || !screens.length) throw new Error('Missing Opolis review or cancellation')
  return screens
}
