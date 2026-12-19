import { expect, test } from 'bun:test'
import { fromVault, historicalReview, preview, type Exchange, type Reply } from './preview'
import { reviewWire } from './wire'

const { Features } = fromVault('@keepkey/device-protocol/lib/messages_pb')
const { ZcashSignPCZT, ZcashTransparentOutput } = fromVault('@keepkey/device-protocol/lib/messages-zcash_pb')

const response = (type: number, hex = '') => ({ type, data: Uint8Array.from(Buffer.from(hex, 'hex')) })
const cancelled = response(3, '0804')
const outputPrompt = response(26, '0803')
function features(capabilities = [38], locked = false): Reply {
  const f = new Features()
  f.setInitialized(true)
  f.setCapabilitiesList(capabilities)
  f.setPinProtection(true)
  f.setPinCached(!locked)
  return { type: 17, data: f.serializeBinary() }
}

// Replies captured from the 7.17 NU8 emulator, minus its device identity.
function script() {
  return [features(), outputPrompt, outputPrompt, response(2), response(26, '0808'),
    response(26, '0801'), response(1311, '0800'), outputPrompt, outputPrompt, cancelled]
}

function harness(replies = script()) {
  const sent: number[] = []
  const exchange: Exchange = async type => {
    sent.push(type)
    const next = replies.shift()
    if (!next) throw new Error('Unexpected USB request')
    return next
  }
  const run = () => preview(exchange, () => {})
  return { run, sent }
}

test('public signed order, incomplete NU8 header and matching single ZEC output', () => {
  const sample = historicalReview()
  expect(sample.order.length).toBe(926)
  const header = ZcashSignPCZT.deserializeBinary(sample.header)
  expect(header.getBranchId()).toBe(0x42e13092)
  expect(header.getNTransparentInputs()).toBe(1)
  expect(header.getNTransparentOutputs()).toBe(1)
  expect(header.getNActions()).toBe(0)
  expect(header.hasPcztData()).toBeFalse()
  expect(Buffer.from(header.getTransparentDigest_asU8())).toEqual(Buffer.alloc(32))
  const output = ZcashTransparentOutput.deserializeBinary(sample.output)
  expect(output.getAmount()).toBe(5_000_000)
  expect(Buffer.from(output.getScriptPubkey_asU8()).toString('hex')).toBe('76a914739406eb1ebc8820a47b8a2913becf43e33c9ac988ac')
})

test('enable the deposit button and immediately cancel on the ordinary Zcash output', async () => {
  const { run, sent } = harness()
  await run()
  expect(sent).toEqual([55, 1714, 27, 27, 1300, 27, 27, 1310, 27, 20])
})

test('a basic Zcash Output is not proof of ClearSign even with an identical button request', async () => {
  const { run, sent } = harness([...script().slice(0, 8), response(1311, '1000'), cancelled])
  await expect(run()).rejects.toThrow('NEAR deposit review missing')
  expect(sent.slice(-3)).toEqual([1310, 27, 20])
})

test('Ctrl+C during button review cancels using the outstanding reader', async () => {
  const stop = new AbortController()
  const sent: number[] = []
  const exchange = reviewWire({
    async writeChunk(chunk) { sent.push(new DataView(chunk.buffer, chunk.byteOffset).getUint16(3)) },
    async readChunk() {
      stop.abort()
      const packet = new Uint8Array(64)
      packet.set([63, 35, 35, 0, 3, 0, 0, 0, 2, 8, 4])
      return packet
    },
  }, stop.signal)
  expect(await exchange(27)).toEqual(cancelled)
  expect(sent).toEqual([27, 20])
  await expect(exchange(1310)).rejects.toThrow()
})

for (const [name, info] of [['v1 only', features([37])], ['locked', features([38], true)]] as const) {
  test(name + ' stops before an order', async () => {
    const { run, sent } = harness([info])
    await expect(run()).rejects.toThrow()
    expect(sent).toEqual([55])
  })
}

for (const [label, at, replacement] of [
  ['order rejection', 1, cancelled],
  ['no order prompts', 1, response(2)],
  ['unexpected PIN prompt', 1, response(18)],
  ['NU8 rejection', 4, response(3, '0803')],
  ['input requested first', 6, response(1311, '1000')],
  ['wrong output index', 6, response(1311, '0801')],
  ['no deposit prompt', 7, response(1311, '1000')],
  ['wrong button', 7, response(26, '0808')],
  ['cancel on deposit', 8, cancelled],
  ['unexpected next prompt', 8, response(26, '0808')],
  ['unconfirmed cancellation', 9, response(2)],
] as const) {
  test(label + ' fails without supplying an input', async () => {
    const { run, sent } = harness([...script().slice(0, at), replacement, cancelled])
    await expect(run()).rejects.toThrow()
    expect(sent.at(-1)).toBe(20)
    expect(sent).not.toContain(1306)
    if (at < 4) expect(sent).not.toContain(1300)
  })
}

test('USB write allowlist excludes inputs, shielded actions, signing completion and secret prompts', async () => {
  const exchange = reviewWire({
    async writeChunk() { throw new Error('unexpected write') },
    async readChunk() { throw new Error('unexpected read') },
  })
  for (const type of [1306, 1301, 19, 42, 0]) await expect(exchange(type)).rejects.toThrow('outside review')
})

test('USB packets preserve the full order on the main interface and reject invalid replies', async () => {
  const sent: Uint8Array[] = []
  const exchange = reviewWire({
    async writeChunk(chunk, debug) {
      expect(debug).toBeFalse()
      expect(chunk.length).toBe(64)
      expect(chunk[0]).toBe(63)
      sent.push(chunk.subarray(1))
    },
    async readChunk() { return new Uint8Array(64) },
  })
  const { order } = historicalReview()
  await expect(exchange(1714, order)).rejects.toThrow('Invalid KeepKey USB packet')
  const frame = Buffer.concat(sent)
  expect(frame.readUInt16BE(2)).toBe(1714)
  expect(frame.readUInt32BE(4)).toBe(order.length)
  expect(frame.subarray(8, 8 + order.length)).toEqual(Buffer.from(order))
})
