/**
 * WebUSB half-open recovery tests.
 *
 * Reproduces the pairing retry loop: a WebUSB device whose close() throws
 * "Can't close device with a pending request" stays `opened`, so every retry
 * hit hdwallet's "cannot connect an already-connected connection". The fix
 * (forceReleaseWebUsb) resets the device to abort the pending transfer, then
 * closes it.
 *
 * Run: bun test __tests__/webusb-recovery.test.ts
 */
import { describe, test, expect } from 'bun:test'
import { forceReleaseWebUsb, isUnreleasable } from '../src/bun/webusb-recovery'

/** Fake node-usb WebUSBDevice: close() fails while a transfer is pending; reset() aborts it. */
class FakeDevice {
  opened = true
  pendingTransfer: boolean
  closeCalls = 0
  resetCalls = 0
  constructor(pendingTransfer: boolean) { this.pendingTransfer = pendingTransfer }
  async open() { this.opened = true }
  async close() {
    this.closeCalls++
    if (this.pendingTransfer) throw new Error("close error: Error: Can't close device with a pending request")
    this.opened = false
  }
  async reset() {
    this.resetCalls++
    // Aborted transfer's callback lands asynchronously, like libusb's completion queue.
    setTimeout(() => { this.pendingTransfer = false }, 5)
  }
}

/** Same contract as hdwallet-keepkey-nodewebusb TransportDelegate.connect(). */
async function pair(dev: FakeDevice) {
  if (dev.opened) throw new Error('cannot connect an already-connected connection')
  await dev.open()
  return { paired: true }
}

describe('forceReleaseWebUsb', () => {
  test('old behaviour: swallowed close leaves device open, retries loop on already-connected', async () => {
    const dev = new FakeDevice(true)
    for (let i = 0; i < 3; i++) {
      await expect(pair(dev)).rejects.toThrow('already-connected')
      try { await dev.close() } catch (_) {}
    }
    expect(dev.opened).toBe(true)
  })

  test('pending transfer: resets, closes, and the retry pairs', async () => {
    const dev = new FakeDevice(true)
    await expect(pair(dev)).rejects.toThrow('already-connected')

    expect(await forceReleaseWebUsb(dev, 1000, 5)).toBe(true)
    expect(dev.opened).toBe(false)
    expect(dev.resetCalls).toBe(1)

    expect(await pair(dev)).toEqual({ paired: true })
  })

  test('close that succeeds does not reset', async () => {
    const dev = new FakeDevice(false)
    expect(await forceReleaseWebUsb(dev)).toBe(true)
    expect(dev.resetCalls).toBe(0)
    expect(dev.closeCalls).toBe(1)
  })

  test('already-closed device is a no-op', async () => {
    const dev = new FakeDevice(false)
    dev.opened = false
    expect(await forceReleaseWebUsb(dev)).toBe(true)
    expect(dev.closeCalls).toBe(0)
  })

  test('never throws and is bounded when the device cannot be released', async () => {
    const dev = new FakeDevice(true)
    dev.reset = async () => { throw new Error('LIBUSB_ERROR_NOT_FOUND') }
    const t0 = Date.now()
    expect(await forceReleaseWebUsb(dev, 100, 10)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  test('a device that could not be released is never touched again', async () => {
    // Second close() on such a handle segfaulted Bun on the next pairing retry.
    const dev = new FakeDevice(true)
    dev.reset = async () => { throw new Error('WebUSB reset timed out after 2999ms') }
    expect(await forceReleaseWebUsb(dev, 100, 10)).toBe(false)
    expect(isUnreleasable(dev)).toBe(true)

    const closes = dev.closeCalls
    expect(await forceReleaseWebUsb(dev, 100, 10)).toBe(false)
    expect(dev.closeCalls).toBe(closes)

    // A replug yields a new device object, which pairs normally.
    expect(isUnreleasable(new FakeDevice(true))).toBe(false)
  })

  test('a hanging close is bounded and never overlaps a reset', async () => {
    let resets = 0
    const dev = {
      opened: true,
      close: () => new Promise<void>(() => {}),
      reset: async () => { resets++ },
    }
    const t0 = Date.now()
    expect(await forceReleaseWebUsb(dev, 100, 10)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(resets).toBe(0)
    expect(isUnreleasable(dev)).toBe(true)
  })

  test('a hanging reset is quarantined before another close', async () => {
    const dev = new FakeDevice(true)
    dev.reset = () => new Promise<void>(() => {})
    expect(await forceReleaseWebUsb(dev, 20)).toBe(false)
    expect(await forceReleaseWebUsb(dev, 20)).toBe(false)
    expect(dev.closeCalls).toBe(1)
  })
})
