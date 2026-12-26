// Firmware before 7.15 signs an XRP payment without its memo and reports no error. A swap deposit
// would reach the vault with no instructions, so Desktop must refuse, before or after signing.
import { describe, expect, test } from 'bun:test'
import { installXrpMemoGuard } from '../src/bun/xrp-memo'

const memo = '=:ETH.ETH:0x73d0385F4d8E00C5e6504C6030F47BF6212736A8:15062789:keep:30'
const payment = (text = ' ') => ({ tx: { value: { memo: text } }, payment: { amount: '1000000', destination: 'rVault' } })
function keepkey(firmware: string | undefined, writesMemo: boolean) {
  const asked: any[] = []
  const wallet = { rippleSignTx: async (tx: any) => {
    asked.push(tx)
    const bytes = Buffer.concat([Buffer.from('12000022', 'hex'), Buffer.from(writesMemo ? tx.tx.value.memo : '')])
    return { value: { signatures: [{ serializedTx: bytes.toString('base64') }] } }
  } }
  installXrpMemoGuard(wallet, () => firmware)
  installXrpMemoGuard(wallet, () => firmware) // every reconnect runs it again
  return { wallet, asked }
}

describe('XRP payments with a memo', () => {
  test('7.14.2 is never asked to sign one', async () => {
    const { wallet, asked } = keepkey('7.14.2', false)
    await expect(wallet.rippleSignTx(payment(memo))).rejects.toThrow('firmware 7.14.2 cannot sign the memo')
    expect(asked).toHaveLength(0)
  })
  test('a signature without the memo is thrown away, whatever the firmware says it is', async () => {
    for (const firmware of [undefined, '7.17.0']) {
      const { wallet, asked } = keepkey(firmware, false)
      await expect(wallet.rippleSignTx(payment(memo))).rejects.toThrow('left out the memo')
      expect(asked).toHaveLength(1)
    }
  })
  test('firmware that writes the memo signs as before', async () => {
    const { wallet, asked } = keepkey('7.15.0', true)
    expect((await wallet.rippleSignTx(payment(memo)) as any).value.signatures).toHaveLength(1)
    expect(asked).toHaveLength(1)
  })
  test('ordinary payments are untouched on 7.14.2', async () => {
    for (const text of [' ', '', undefined]) {
      const { wallet, asked } = keepkey('7.14.2', false)
      await wallet.rippleSignTx(payment(text as string))
      expect(asked).toHaveLength(1)
    }
  })
})
