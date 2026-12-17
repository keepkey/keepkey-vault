// The real SendForm and signOnDevice, with JSON copies at both sides of the
// RPC boundary. No device calls, network access or transaction submission.
import { expect } from 'bun:test'
import { NativeSolanaSends } from '../../src/bun/solana-native-send'
import { calls, chainById, click, complete, lastBuild, mount, setInput, setRecipient, unmount } from './send-form-fixture'

const { owner, to, amount, tx } = JSON.parse(process.argv[2])
const copy = (value: unknown) => JSON.parse(JSON.stringify(value))
const sends = new NativeSolanaSends()
const session = { owner, endpoint: 'https://rpc.test.invalid', checkSession: () => {} }
await mount({ chain: chainById('solana'), address: owner,
  balance: { chainId: 'solana', balance: '2', balanceUsd: 10, address: owner, syncState: 'confirmed' } })
await setRecipient(to)
await setInput('amountPlaceholder', amount)
await click('buildTransaction')
const build = lastBuild()!
const unsignedTx = sends.issue(copy(build.params), tx, session)
await complete(build, copy({ unsignedTx, fee: '0.000005' }))

await click('signOnDevice')
const sign = calls.at(-1)!
expect(sign.method).toBe('solanaSignTx')
const review = sends.claim(copy(sign.params))!
expect(review.unsignedTx).toEqual(tx)
const lifetime = { blockhash: 'fixture', lastValidBlockHeight: 10, minContextSlot: 1 }
const signed = sends.complete(review, { serializedTx: 'refreshed-wire', signature: new Uint8Array(64), lifetime })
await complete(sign, copy(signed))

await click('broadcastTransaction')
const send = calls.at(-1)!
expect(send.method).toBe('broadcastTx')
expect(send.params.signedTx.solanaSendId).toBe(signed.solanaSendId)
let checked = false
await sends.beforeBroadcast(copy(send.params), async (_url, value) => { checked = value === lifetime })
expect(checked).toBe(true)
await complete(send, { txid: 'fixture' })
await unmount()
console.log('Solana send checked')
