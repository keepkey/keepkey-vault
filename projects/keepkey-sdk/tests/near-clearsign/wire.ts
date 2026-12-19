import type { Exchange } from './preview'

// Use the main interface directly. The normal hdwallet call loop automatically
// sends ButtonAck, including on the very screen we want to stop and inspect.
export interface MainInterface {
  writeChunk(chunk: Uint8Array, debug: false): Promise<void>
  readChunk(debug: false): Promise<Uint8Array>
}

export function reviewWire(device: MainInterface, signal?: AbortSignal): Exchange {
  return async (type, data = new Uint8Array()) => {
    // GetFeatures, NearSwapOrder, ZcashSignPCZT, ZcashTransparentOutput,
    // ButtonAck and Cancel. Never ZcashTransparentInput (1306).
    if (![55, 1714, 1300, 1310, 27, 20].includes(type)) throw new Error('Message outside review protocol')
    if (type !== 20) signal?.throwIfAborted()
    const frame = Buffer.alloc(8 + data.length)
    frame.write('##')
    frame.writeUInt16BE(type, 2)
    frame.writeUInt32BE(data.length, 4)
    frame.set(data, 8)
    for (let offset = 0; offset < frame.length; offset += 63) {
      const chunk = new Uint8Array(64)
      chunk[0] = 0x3f
      chunk.set(frame.subarray(offset, offset + 63), 1)
      await device.writeChunk(chunk, false)
    }
    async function read() {
      const chunk = Buffer.from(await device.readChunk(false))
      if (chunk.length !== 64 || chunk[0] !== 0x3f) throw new Error('Invalid KeepKey USB packet')
      return chunk.subarray(1)
    }
    // While ButtonAck waits for the user, Cancel is a tiny message. The
    // outstanding read receives its reply. Do not create a second reader.
    let cancelling = false
    const cancel = () => {
      if (cancelling) return
      cancelling = true
      const report = new Uint8Array(64)
      report.set([0x3f, 0x23, 0x23, 0, 20])
      void device.writeChunk(report, false).catch(() => {})
    }
    const timer = type === 27 ? setTimeout(cancel, 180_000) : undefined
    if (type === 27) {
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
    }
    const head = await read().finally(() => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    })
    const length = head.readUInt32BE(4)
    if (head.readUInt16BE(0) !== 0x2323 || length > 65536) throw new Error('Invalid KeepKey response')
    const body = new Uint8Array(length)
    body.set(head.subarray(8, 8 + length))
    for (let offset = 55; offset < length; offset += 63) body.set((await read()).subarray(0, length - offset), offset)
    return { type: head.readUInt16BE(2), data: body }
  }
}
