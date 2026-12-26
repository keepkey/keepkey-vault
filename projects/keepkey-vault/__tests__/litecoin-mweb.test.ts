import { expect, test } from 'bun:test'
import { RawTx } from '@scure/btc-signer'
import { sha256x2 } from '@scure/btc-signer/utils'
import { hex } from '@scure/base'
import { prepareLitecoinSwapInputs } from '../src/bun/txbuilder/litecoin-swap-inputs'
import { signUtxoTx } from '../src/bun/txbuilder/zcash-transparent'

// Real payout out of Litecoin's private side (MWEB), block 3236773: flag 8, one extra byte before the lock time.
const TXID = 'b8f5ad0411556dc84065c5e72ea201ac3ec72851278b6d44db1a5334747578ab'
const RAW =
  '0200000000080433b1d93ea0f0e5a3b1c63c6df70fd2013f28da83c7c0ae1b7228fd038bb168e60000000000ffffffff60f20055b7bd921a809a40acab7d7374857815c23d70181e55b1bc60f6725f2f'
  + '0000000000ffffffff20319a1e995a7e088ded9c39c0774ef3f5c950bbae17fd11f0483a42e7520cb50000000000ffffffff25345ad1567972eff4d35ca0c7063d662a2b2a486e1757d28402dfcd6bc6'
  + '58db0000000000ffffffff0fc5faf92b9c2c00002258201d23eb373b73780a8001423d3e64876ecea182b24444b41af7b8e82eee99c6676549050700000000160014307a261251f8c8bafc4e59861c8f'
  + 'f4fc6c9be977c5802b100000000016001466ab10214f9b7fb80c473e84845de8d5ff8e8a58523f101500000000160014620d06c93ba6c666bfc8e3a0cb8259998c8082be37519906000000001600142d'
  + '14f9ef19a8248fb17285fbdbf9159f8874025fe1af250e000000001600148db51a8b9fdca1b393004c65ef49bc716077d2351f558411000000001600144e94af641771703bf01fabdfca18a644cfc7d8'
  + '8ff6d3301200000000160014d16794f7a41ce1e64cff40e259dccdf8d07a591d6e605c14000000001600146022abe7d0f347aa9645af4d83790439345b9862e1d40a0e0000000016001496295365032a'
  + '677a1e9466797a3fce6e3227e2596ecf289400000000160014dfadb2ad610293bf8367cccc0e3e45e1a97ecf6de520d409000000001600145355192b68e2cffa5f304d72357f559d9160f99f2b768411'
  + '000000001600143cd9ca5730a9e8d06ec81d25a0cdfd7d80a01a00dec801070000000016001407e25f72a6609907dbff4ec4280381823c75597df4f29e060000000016001417cd72b2210868315fe025'
  + '7a721918289ca97caa0000000000'
const input = (vout: number, amount: string) => ({ txid: TXID, vout, amount, scriptType: 'p2wpkh', hex: RAW, addressNList: [vout] })
/** The transaction ID as an ordinary Bitcoin parser sees it; the untouched bytes above make it throw. */
const readable = (raw: string) => hex.encode(sha256x2(RawTx.encode({ ...RawTx.decode(hex.decode(raw)), segwitFlag: false, witnesses: undefined })).reverse())

test('a payout out of MWEB reaches the KeepKey library in a form it can read', async () => {
  expect(() => readable(RAW)).toThrow()
  let sent: any
  const wallet = { btcSignTx: async (tx: any) => { sent = tx } }
  await signUtxoTx(wallet, { coin: 'Litecoin', inputs: [input(1, '117786981'), { ...input(2, '271286469'), hex: undefined }], outputs: [] })
  expect(readable(sent.inputs[0].hex)).toBe(TXID)
  expect(sent.inputs[0]).toMatchObject({ txid: TXID, vout: 1, addressNList: [1] })
  expect(sent.inputs[1].hex).toBeUndefined()
  // Other coins keep their bytes: only Litecoin has this flag.
  await signUtxoTx(wallet, { coin: 'Dogecoin', inputs: [input(1, '1')], outputs: [] })
  expect(sent.inputs[0].hex).toBe(RAW)
})

test('swaps accept it too, and still check every coin against it', async () => {
  const inputs = [input(1, '117786981'), input(2, '271286469')]
  await prepareLitecoinSwapInputs({}, 'ltc', inputs)
  expect(inputs.map(i => readable(i.hex))).toEqual([TXID, TXID])
  await expect(prepareLitecoinSwapInputs({}, 'ltc', [input(1, '117786981'), input(2, '1')])).rejects.toThrow('amount mismatch')
})

test('an ordinary Litecoin transaction keeps its bytes', async () => {
  const plain = '0200000001' + '11'.repeat(32) + '0000000000ffffffff01e80300000000000016' + '0014' + '22'.repeat(20) + '00000000'
  let sent: any
  await signUtxoTx({ btcSignTx: async (tx: any) => { sent = tx } }, { coin: 'Litecoin', inputs: [{ ...input(0, '1000'), hex: plain }], outputs: [] })
  expect(sent.inputs[0].hex).toBe(plain)
})
