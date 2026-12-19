/** Offline historical ZEC → ETH review. Intentionally no input phase. */
import { createRequire } from 'node:module'
import { nearOrderFixture } from '../../../keepkey-vault/__tests__/fixtures/near-swap-order-fixture'
import { verifyNearSwapOrder } from '../../../keepkey-vault/src/bun/near-swap-order'
import { encodeNearSwapOrder, NEAR_SWAP_ORDER } from '../../../keepkey-vault/src/bun/near-swap-order-wire'
import { NEAR_SWAP_ORDER_CAPABILITY } from '../../../keepkey-vault/src/shared/near-swap-order'
import { ZCASH_NU8_BRANCH_ID, ZCASH_V6_VERSION_GROUP_ID } from '../../../keepkey-vault/src/shared/zcash-nu7'

export const fromVault = createRequire(new URL('../../../keepkey-vault/package.json', import.meta.url))
const { Features, ButtonRequest, Failure } = fromVault('@keepkey/device-protocol/lib/messages_pb')
const { ButtonRequestType, FailureType } = fromVault('@keepkey/device-protocol/lib/types_pb')
const { ZcashSignPCZT, ZcashTransparentOutput, ZcashTransparentAck } =
  fromVault('@keepkey/device-protocol/lib/messages-zcash_pb')

const GET_FEATURES = 55, FEATURES = 17, SUCCESS = 2, FAILURE = 3, CANCEL = 20
const BUTTON = 26, BUTTON_ACK = 27, ZEC_START = 1300, ZEC_OUTPUT = 1310, ZEC_ACK = 1311
export type Reply = { type: number, data: Uint8Array }
export type Exchange = (type: number, data?: Uint8Array) => Promise<Reply>
export const unlockHelp = 'Unlock in Desktop, quit Desktop fully and retry. Never enter secrets in this test.'

export function historicalReview() {
  const { terms, status, expected, now } = nearOrderFixture('zec-eth')
  // Validate at capture time, in this offline test only. No live quote or wallet paths.
  const proof = verifyNearSwapOrder(status, expected, undefined, now)
  if (proof.proofHash !== '74c184b8652f4da33efbcf0a34165283ec4ee08a83c2eac34a0045a8af1f4e29')
    throw new Error('Historical order changed')
  const address = Buffer.from(fromVault('bs58check').decode(terms.depositAddress))
  if (address.length !== 22 || address.readUInt16BE() !== 0x1cb8) throw new Error('Expected Zcash t1 address')
  const header = new ZcashSignPCZT()
  header.setAccount(0)
  header.setNActions(0)
  header.setNTransparentInputs(1) // A required input that this test never provides.
  header.setNTransparentOutputs(1)
  header.setTotalAmount(Number(terms.amount))
  header.setFee(10000)
  header.setBranchId(ZCASH_NU8_BRANCH_ID)
  header.setTxVersion(6)
  header.setVersionGroupId(ZCASH_V6_VERSION_GROUP_ID)
  header.setLockTime(0)
  header.setExpiryHeight(0)
  // Fixed v6 NU8 header and empty Orchard bundle. There is no valid input digest.
  header.setHeaderDigest(Buffer.from('4bae10a8ba851b0e5ae5e7e8519955432427a1068ad1358af210de4b328e8790', 'hex'))
  header.setOrchardDigest(Buffer.from('a3367d2fdea2910159fc5026e9bf1fccd3e28ce5e6de46bfb71587230eea9515', 'hex'))
  header.setOrchardFlags(0)
  header.setOrchardValueBalance(0)
  header.setOrchardAnchor(Buffer.alloc(32))
  header.setTransparentDigest(Buffer.alloc(32))
  const output = new ZcashTransparentOutput()
  output.setIndex(0)
  output.setAmount(Number(terms.amount))
  output.setScriptPubkey(Buffer.from('76a914' + address.toString('hex', 2) + '88ac', 'hex'))
  return {
    order: encodeNearSwapOrder(proof), header: header.serializeBinary(), output: output.serializeBinary(),
    deposit: terms.depositAddress, amount: terms.amountInFormatted, minimum: proof.minimum,
    recipient: terms.recipient, refund: terms.refundTo,
  }
}

function expectType(reply: Reply, type: number, stage: string) {
  if (reply.type === 18 || reply.type === 41) throw new Error(unlockHelp)
  if (reply.type === FAILURE) {
    const failure = Failure.deserializeBinary(reply.data)
    const reason = failure.getMessage() === 'Unknown consensus branch' ? 'Firmware lacks Zcash NU8 support'
      : failure.getCode() === FailureType.FAILURE_ACTIONCANCELLED ? 'Review cancelled'
      : 'Device failure ' + failure.getCode()
    throw new Error(stage + ' — ' + reason)
  }
  if (reply.type !== type) throw new Error(stage + ' — unexpected response ' + reply.type)
}

export async function preview(exchange: Exchange, log: (message: string) => void = console.log) {
  const sample = historicalReview()
  const info = await exchange(GET_FEATURES)
  expectType(info, FEATURES, 'GetFeatures')
  const features = Features.deserializeBinary(info.data).toObject()
  log(`KeepKey ${features.majorVersion}.${features.minorVersion}.${features.patchVersion}`)
  if (features.bootloaderMode || !features.initialized) throw new Error('Use an initialized KeepKey in normal mode.')
  if (!features.capabilitiesList.includes(NEAR_SWAP_ORDER_CAPABILITY))
    throw new Error('Firmware does not advertise NearSwapOrder (38). Stopped before any Zcash prompt.')
  if ((features.pinProtection && !features.pinCached) || (features.passphraseProtection && !features.passphraseCached))
    throw new Error(unlockHelp)

  // ButtonAck only enables the physical button. Never acknowledge the subsequent Zcash Output.
  async function pages(type: number, data: Uint8Array, expected: number, stage: string) {
    log(stage)
    let reply = await exchange(type, data)
    let count = 0
    while (reply.type === BUTTON) {
      if (++count > 8) throw new Error('Unexpected number of review pages')
      const code = ButtonRequest.deserializeBinary(reply.data).getCode()
      if (code !== ButtonRequestType.BUTTONREQUEST_OTHER && code !== expected)
        throw new Error('Unexpected button request ' + code)
      reply = await exchange(BUTTON_ACK)
    }
    expectType(reply, type === NEAR_SWAP_ORDER ? SUCCESS : ZEC_ACK, stage)
    if (count === 0) throw new Error('Missing device review for ' + stage)
    return reply
  }

  try {
    await pages(NEAR_SWAP_ORDER, sample.order, ButtonRequestType.BUTTONREQUEST_CONFIRMOUTPUT,
      'Advance past the public payout and refund with the KeepKey button. The deposit check comes next.')
    const reply = await pages(ZEC_START, sample.header, ButtonRequestType.BUTTONREQUEST_SIGNTX,
      'Advance through Zcash Transparent. Check the next screen before pressing.')
    const ack = ZcashTransparentAck.deserializeBinary(reply.data)
    if (!ack.hasNextOutputIndex() || ack.getNextOutputIndex() !== 0 || ack.hasNextInputIndex())
      throw new Error('Device did not request the expected output')
    const screen = await exchange(ZEC_OUTPUT, sample.output)
    expectType(screen, BUTTON, 'Deposit review')
    if (ButtonRequest.deserializeBinary(screen.data).getCode() !== ButtonRequestType.BUTTONREQUEST_CONFIRMOUTPUT)
      throw new Error('Unexpected deposit prompt')
    // On this fixed fixture the verified deposit is followed by the ordinary
    // output. A plain send would ask for an input instead. Never acknowledge
    // that second screen and never supply an input, regardless of the reply.
    log(`Look for NEAR 1CLICK · Verified deposit · ${sample.amount} ZEC
${sample.deposit}
If all details match, press the KeepKey button once to finish.
If you only see Zcash Output or any detail differs, press Ctrl+C in Terminal.`)
    const next = await exchange(BUTTON_ACK)
    if (next.type === ZEC_ACK) throw new Error('Only one output screen appeared. NEAR deposit review missing.')
    expectType(next, BUTTON, 'Expected the ordinary Zcash output after the NEAR deposit')
    if (ButtonRequest.deserializeBinary(next.data).getCode() !== ButtonRequestType.BUTTONREQUEST_CONFIRMOUTPUT)
      throw new Error('Unexpected screen after deposit review')
  } finally {
    const stopped = await exchange(CANCEL)
    if (stopped.type !== FAILURE || Failure.deserializeBinary(stopped.data).getCode() !== FailureType.FAILURE_ACTIONCANCELLED)
      throw new Error('KeepKey did not confirm cancellation. Check the device before retrying.')
    log('KeepKey confirmed cancellation. No input sent or transaction signed.')
  }
}
