/**
 * Run node-usb's real WebUSB wrapper against in-memory native endpoints.
 * Never load the native binding or enumerate the host's USB bus.
 */
import { expect, mock, test } from 'bun:test'
import { forceReleaseWebUsb, isUnreleasable, webUsbSession } from '../src/bun/webusb-recovery'
import type { UsbTransferStats } from '../src/bun/webusb-session'

mock.module('usb/dist/usb', () => ({
  LIBUSB_ENDPOINT_IN: 0x80, LIBUSB_ENDPOINT_OUT: 0,
  LIBUSB_TRANSFER_STALL: 4, LIBUSB_TRANSFER_OVERFLOW: 6,
}))
const { WebUSBDevice } = await import('usb/dist/webusb/webusb-device')

function fixture() {
  const events: string[] = []
  const pending = new Map<number, (error?: Error, size?: number) => void>()
  const mode = { cancel: 'true', failSubmit: false }
  const iface = {
    endpoint(address: number) {
      return {
        timeout: 0,
        makeTransfer(timeout: number, callback: (err: Error | undefined, bytes: Buffer, actual: number) => void) {
          expect(timeout).toBe(0)
          return {
            submit(bytes: Buffer) {
              if (mode.failSubmit) throw Error('submit failure')
              events.push('submit ' + address)
              if (address === 0x81) bytes.set([4, 5, 6])
              else expect([...bytes]).toEqual([1, 2, 3])
              pending.set(address, (error, size) => {
                events.push('callback ' + address)
                pending.delete(address)
                callback(error, bytes, size ?? bytes.length)
              })
            },
            cancel() {
              events.push('cancel ' + address)
              if (mode.cancel === 'throw') throw Error('already completing')
              return mode.cancel === 'true'
            },
          }
        },
      }
    },
  }
  const device = {
    interfaces: [iface] as typeof iface[] | null,
    open() { events.push('open'); this.interfaces = [iface] },
    setAutoDetachKernelDriver() {},
    close() { events.push('close'); this.interfaces = null },
  }
  const wrap = () => Object.assign(Object.create(WebUSBDevice.prototype), { device }) as import('usb/dist/webusb/webusb-device').WebUSBDevice
  return { raw: wrap(), wrap, pending, events, mode }
}

test('transfer diagnostics identify partial replies, keep no data and reset on the next request', async () => {
  const { raw, pending } = fixture()
  const stats: UsbTransferStats = { reportsIn: 0, reportsOut: 0 }
  const session = webUsbSession(raw, stats)
  const send = async () => {
    const write = session.transferOut(1, new Uint8Array([1, 2, 3]).buffer)
    pending.get(1)!()
    await write
  }
  await send()
  const first = session.transferIn(1, 64)
  expect(stats).toEqual({ phase: 'first-in', reportsOut: 1, reportsIn: 0, status: 'pending' })
  pending.get(129)!()
  await first
  const continuation = session.transferIn(1, 64)
  expect(stats).toEqual({ phase: 'continuation-in', reportsOut: 1, reportsIn: 1, status: 'pending' })
  pending.get(129)!(Object.assign(Error('private details'), { errno: 4 }))
  await continuation
  expect(stats).toEqual({ phase: 'continuation-in', reportsOut: 1, reportsIn: 1, status: 4 })
  await send()
  expect(stats).toEqual({ phase: 'out', reportsOut: 1, reportsIn: 0, status: 'complete' })
  await session.close()
})

test('uses actual node-usb conversions and preserves response lengths, stall and babble', async () => {
  const { raw, pending, events } = fixture()
  const session = webUsbSession(raw)
  const read = session.transferIn(1, 64)
  pending.get(129)!(undefined, 3)
  const result = await read
  expect(result.status).toBe('ok')
  expect([...new Uint8Array(result.data!.buffer)]).toEqual([4, 5, 6])
  const written = session.transferOut(1, new Uint8Array([1, 2, 3]).buffer)
  pending.get(1)!(undefined, 2)
  expect(await written).toEqual({ status: 'ok', bytesWritten: 2 })
  for (const [errno, status] of [[4, 'stall'], [6, 'babble']] as const) {
    const failed = session.transferIn(1, 64)
    pending.get(129)!(Object.assign(Error(status), { errno }))
    expect((await failed).status).toBe(status)
  }
  await session.close()
  expect(events.filter(e => e.startsWith('cancel'))).toHaveLength(0)
  expect(events[events.length - 1]).toBe('close')
})

for (const result of ['true', 'false', 'throw']) {
  test('cancel ' + result + ' still waits for both completions before releasing the device', async () => {
    const { raw, wrap, pending, events, mode } = fixture()
    mode.cancel = result
    const old = webUsbSession(raw)
    const transfers = Promise.allSettled([
      old.transferIn(1, 64), old.transferOut(1, new Uint8Array([1, 2, 3]).buffer),
    ])
    const closing = old.close()
    const join = forceReleaseWebUsb(wrap())
    const second = old.close()
    expect(events).toEqual(['submit 129', 'submit 1', 'cancel 129', 'cancel 1'])
    expect(() => webUsbSession(raw)).toThrow()
    await expect(old.transferIn(1, 64)).rejects.toThrow(/session has ended/)
    pending.get(129)!()
    await Bun.sleep(1)
    expect(raw.opened).toBe(true)
    pending.get(1)!(Error('cancelled'))
    expect((await transfers).map(t => t.status)).toEqual(['rejected', 'rejected'])
    expect(await join).toBe(true)
    await Promise.all([closing, second])
    expect(events.slice(4)).toEqual(['callback 129', 'callback 1', 'close'])
    const replacement = webUsbSession(wrap())
    await replacement.open()
    await old.close()
    await expect(old.open()).rejects.toThrow(/session has ended/)
    await expect(old.claimInterface(0)).rejects.toThrow(/session has ended/)
    await expect(old.transferIn(1, 64)).rejects.toThrow(/session has ended/)
    expect(replacement.opened).toBe(true)
    await replacement.close()
  })
}

// A busy Mac: cancelling used up the three seconds, closing got 1 ms, and the app asked for a replug.
test('a slow cancellation still leaves time to close the device', async () => {
  const { raw, pending, events } = fixture()
  const session = webUsbSession(raw)
  const read = session.transferIn(1, 64).catch(() => {})
  const close = raw.close.bind(raw)
  raw.close = async () => { await Bun.sleep(40); await close() }
  setTimeout(() => pending.get(129)!(Error('cancelled')), 90)
  expect(await forceReleaseWebUsb(raw, 100, 5)).toBe(true)
  await read
  expect(events).toEqual(['submit 129', 'cancel 129', 'callback 129', 'close'])
  expect(isUnreleasable(raw)).toBe(false)
})

test('missing completion quarantines the native handle, even through a new wrapper', async () => {
  const { raw, wrap, pending, events } = fixture()
  const old = webUsbSession(raw)
  const read = old.transferIn(1, 64).catch(() => {})
  expect(await forceReleaseWebUsb(raw, 20)).toBe(false)
  expect(isUnreleasable(wrap())).toBe(true)
  pending.get(129)!()
  await read
  await old.close()
  expect(await forceReleaseWebUsb(wrap())).toBe(false)
  expect(() => webUsbSession(raw)).toThrow()
  expect(events).toEqual(['submit 129', 'cancel 129', 'callback 129'])
  expect(isUnreleasable(fixture().raw)).toBe(false)
})

test('failed submission needs no cancellation or callback', async () => {
  const { raw, events, mode } = fixture()
  mode.failSubmit = true
  const session = webUsbSession(raw)
  await expect(session.transferIn(1, 64)).rejects.toThrow(/submit failure/)
  await session.close()
  expect(events).toEqual(['close'])
})

test('do not close or reset while an interface claim is still pending', async () => {
  const { raw, events } = fixture()
  let complete!: () => void
  raw.claimInterface = () => new Promise(resolve => { complete = resolve })
  const session = webUsbSession(raw)
  const claim = session.claimInterface(0)
  const closing = session.close()
  await Bun.sleep(1)
  expect(events).toEqual([])
  complete()
  await Promise.all([claim, closing])
  expect(events).toEqual(['close'])
})
