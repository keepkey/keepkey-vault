/** Offline recovery tests. No USB driver or hardware is involved. */
import { expect, test } from 'bun:test'
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import {
  connectForResync, disconnectAfterResync, drainKeepKeyReplies,
  resyncKeepKey, ResyncError, type RawDelegate,
} from '../src/bun/device-timeout'

const T = Messages.MessageType
const silent = () => new Promise<never>(() => {})
const report = (type: number, length = 0) => {
  const bytes = new Uint8Array(64)
  bytes.set([0x3f, 0x23, 0x23, type >> 8, type & 255, 0, 0, 0, length])
  return bytes
}
function fixture(...incoming: Uint8Array[]) {
  const sent: number[] = []
  let closed = false
  const delegate: RawDelegate = {
    async readChunk() { return incoming.shift() ?? silent() },
    async writeChunk(buf) { sent.push((buf[3] << 8) | buf[4]) },
    async disconnect() { closed = true },
  }
  return { delegate, sent, incoming, get closed() { return closed } }
}

async function failure(action: Promise<unknown>): Promise<ResyncError> {
  const error = await action.catch(e => e)
  expect(error).toBeInstanceOf(ResyncError)
  return error as ResyncError
}

for (const [stage, reportsIn, reportsOut] of [
  ['ping-out', 0, 0], ['first-in', 0, 1], ['continuation-in', 1, 1], ['cancel-out', 1, 1],
] as const) {
  test(`recovery deadline identifies ${stage} and counts only completed transfers`, async () => {
    const device = fixture()
    if (stage === 'ping-out') device.delegate.writeChunk = silent
    if (stage === 'continuation-in') device.incoming.push(report(T.MESSAGETYPE_FEATURES, 80))
    if (stage === 'cancel-out') {
      device.incoming.push(report(T.MESSAGETYPE_BUTTONREQUEST))
      device.delegate.writeChunk = async buf => { if (buf[4] === T.MESSAGETYPE_CANCEL) return silent() }
    }
    const error = await failure(resyncKeepKey(device.delegate, { timeoutMs: 25 }))
    expect(error.message).toBe('KeepKey did not answer within 25ms while reconnecting')
    expect(error).toMatchObject({ stage, reportsIn, reportsOut, timedOut: true })
    expect(error.elapsedMs).toBeGreaterThan(0)
    expect(device.closed).toBe(true)
  })
}

test('a late first report cannot launch a continuation read after timeout', async () => {
  const { delegate } = fixture()
  let complete!: (bytes: Uint8Array) => void
  let reads = 0
  delegate.readChunk = () => {
    reads++
    return new Promise(resolve => { complete = resolve })
  }
  await failure(resyncKeepKey(delegate, { timeoutMs: 25 }))
  complete(report(T.MESSAGETYPE_FEATURES, 80))
  await Bun.sleep(1)
  expect(reads).toBe(1)
})

test('slow unsolicited replies cannot renew the handshake deadline', async () => {
  const device = fixture()
  device.delegate.readChunk = async () => {
    await Bun.sleep(30)
    return report(T.MESSAGETYPE_FAILURE)
  }
  const error = await failure(resyncKeepKey(device.delegate, { timeoutMs: 100, maxReplies: 8 }))
  expect(error).toMatchObject({ stage: 'first-in', timedOut: true, reportsOut: 1 })
  expect(error.reportsIn).toBeLessThan(8)
  expect(device.closed).toBe(true)
})

test('idle handshake drains stale status frames and requires the new nonce echo', async () => {
  const device = fixture(report(T.MESSAGETYPE_FEATURES, 160), new Uint8Array(64), new Uint8Array(64), report(T.MESSAGETYPE_SUCCESS))
  device.incoming[1][0] = device.incoming[2][0] = 0x3f
  device.delegate.writeChunk = async buf => {
    const nonce = Messages.Ping.deserializeBinary(buf.subarray(9, 9 + buf[8])).getMessage()!
    const success = new Messages.Success()
    success.setMessage(nonce)
    const body = success.serializeBinary()
    const echo = report(T.MESSAGETYPE_SUCCESS, body.length)
    echo.set(body, 9)
    device.incoming.push(echo)
  }
  expect(await resyncKeepKey(device.delegate, { cancelPrompts: false })).toBe(2)
  expect(device.incoming).toEqual([])
})

test('claim and disconnect stalls have their own deadlines', async () => {
  expect(await failure(connectForResync({ connect: silent }, 25))).toMatchObject({ stage: 'connect', timedOut: true })
  expect(await failure(disconnectAfterResync({ disconnect: silent }, 25))).toMatchObject({ stage: 'disconnect', timedOut: true })
})

test('sanitized recovery diagnostics retain native USB status only', async () => {
  const { delegate } = fixture()
  delegate.readChunk = async () => { throw Object.assign(new Error('LIBUSB_ERROR_PIPE on secret-id'), { code: 'secret-text' }) }
  const error = await failure(resyncKeepKey(delegate))
  expect(error).toMatchObject({ stage: 'first-in', code: 'LIBUSB_ERROR_PIPE', reportsOut: 1, timedOut: false })
  expect(error.message + JSON.stringify(error)).not.toContain('secret')
})

test('passive drain consumes orphan continuation reports and awaits cancellation before yielding ownership', async () => {
  const device = fixture()
  let reads = 0, cancelled = false
  let cancel!: (reason: Error) => void
  device.delegate.readChunk = async () => {
    if (++reads <= 2) return Uint8Array.of(0x3f, 1, 2, 3)
    return new Promise<Uint8Array>((_, reject) => { cancel = reject })
  }
  device.delegate.disconnect = async () => {
    await Bun.sleep(5)
    cancel(new Error('cancelled by close'))
    cancelled = true
  }
  expect(await drainKeepKeyReplies(device.delegate, { timeoutMs: 25 })).toEqual({ reportsIn: 2, limitReached: false, prompt: false })
  expect(cancelled).toBe(true)
  expect(device.sent).toEqual([])
})

test('a continuous stream stops at the passive report limit', async () => {
  const device = fixture()
  device.delegate.readChunk = async () => report(T.MESSAGETYPE_FEATURES)
  expect(await drainKeepKeyReplies(device.delegate, { maxReports: 3 })).toEqual({ reportsIn: 3, limitReached: true, prompt: false })
  expect(device.sent).toEqual([])
  expect(device.closed).toBe(true)
})

test('a passive drain propagates read and release failures', async () => {
  const device = fixture()
  device.delegate.readChunk = async () => { throw new Error('LIBUSB_TRANSFER_NO_DEVICE') }
  expect(await failure(drainKeepKeyReplies(device.delegate))).toMatchObject({ stage: 'drain-in', code: 'LIBUSB_TRANSFER_NO_DEVICE' })
  expect(device.closed).toBe(true)
  const second = fixture(report(T.MESSAGETYPE_FEATURES))
  second.delegate.disconnect = async () => { throw new Error('close failed') }
  expect(await failure(drainKeepKeyReplies(second.delegate, { maxReports: 1 }))).toMatchObject({ stage: 'disconnect' })
})

test('passive drain and idle handshake stop at prompts and unexpected workflows without sending Cancel', async () => {
  for (const type of [T.MESSAGETYPE_BUTTONREQUEST, T.MESSAGETYPE_PINMATRIXREQUEST, T.MESSAGETYPE_PASSPHRASEREQUEST,
    T.MESSAGETYPE_CHARACTERREQUEST, T.MESSAGETYPE_WORDREQUEST, T.MESSAGETYPE_TXREQUEST, T.MESSAGETYPE_ENTROPYREQUEST]) {
    const device = fixture(report(type), report(T.MESSAGETYPE_FEATURES))
    expect(await drainKeepKeyReplies(device.delegate)).toMatchObject({ reportsIn: 1, prompt: true })
    expect(device.sent).toEqual([])
    expect(device.incoming).toHaveLength(1)
    expect(device.closed).toBe(true)
    const late = fixture(report(type))
    expect(await failure(resyncKeepKey(late.delegate, { cancelPrompts: false }))).toMatchObject({ prompt: true })
    expect(late.sent).toEqual([T.MESSAGETYPE_PING])
    expect(late.closed).toBe(true)
  }
})

test('a prompt arriving in place of a missing continuation also stops idle recovery', async () => {
  const device = fixture(report(T.MESSAGETYPE_FEATURES, 80), report(T.MESSAGETYPE_BUTTONREQUEST))
  expect(await failure(resyncKeepKey(device.delegate, { cancelPrompts: false }))).toMatchObject({
    prompt: true, stage: 'continuation-in', reportsIn: 2,
  })
  expect(device.sent).toEqual([T.MESSAGETYPE_PING])
  expect(device.closed).toBe(true)
})

test('expired button review cancels once, drains stale reports and still requires the fresh echo', async () => {
  const device = fixture(report(T.MESSAGETYPE_BUTTONREQUEST), report(T.MESSAGETYPE_FAILURE))
  device.delegate.writeChunk = async bytes => {
    device.sent.push(bytes[4])
    if (bytes[4] !== T.MESSAGETYPE_PING) return
    const reply = new Messages.Success()
    reply.setMessage(Messages.Ping.deserializeBinary(bytes.subarray(9, 9 + bytes[8])).getMessage()!)
    const body = reply.serializeBinary()
    const echo = report(T.MESSAGETYPE_SUCCESS, body.length)
    echo.set(body, 9)
    device.incoming.push(echo)
  }
  expect(await resyncKeepKey(device.delegate, { cancelExpiredButton: true })).toBe(2)
  expect(device.sent).toEqual([T.MESSAGETYPE_CANCEL, T.MESSAGETYPE_PING])
  expect(device.incoming).toEqual([])
})

test('idle recovery can never send a cancellation, even if passed a stale button flag', async () => {
  const device = fixture(report(T.MESSAGETYPE_BUTTONREQUEST))
  expect(await failure(resyncKeepKey(device.delegate, { cancelExpiredButton: true, cancelPrompts: false }))).toMatchObject({ prompt: true })
  expect(device.sent).toEqual([T.MESSAGETYPE_PING])
})
