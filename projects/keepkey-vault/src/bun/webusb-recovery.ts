/**
 * A timed-out wallet request can leave a native transfer outstanding. Cancel
 * and drain that connection's transfers before releasing its USB interface.
 * Keep the legacy reset fallback only for untracked, already-open handles.
 */
import { createSession, usbHandle, type UsbTransferStats } from './webusb-session'

export interface ReleasableWebUsbDevice {
  readonly opened: boolean
  close(): Promise<void>
  reset(): Promise<void>
}

const errMsg = (err: any) => err?.message || String(err)

class Deadline extends Error {}

function bounded<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  p.catch(() => {})
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Deadline(`${label} timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer!))
}

// Devices whose release failed. A reset that timed out can still be running
// in libusb, and calling close() on that handle again segfaulted Bun (null
// pointer) on the next pairing retry. Such a device is never touched again;
// node-usb hands out a new object after a replug.
const unreleasable = new WeakSet<object>()

/** True when an earlier release of this device failed: only a replug recovers it. */
export function isUnreleasable(dev: object): boolean {
  return unreleasable.has(usbHandle(dev))
}

const owners = new WeakMap<object, { drain(): Promise<void> }>()
const releasing = new WeakMap<object, Promise<boolean>>()

/** One view per pairing or resync. A late disconnect from a retired
 * hdwallet transport must never close its successor on the same device. */
export function webUsbSession<T extends ReleasableWebUsbDevice>(dev: T, stats?: UsbTransferStats): T {
  const key = usbHandle(dev)
  if (unreleasable.has(key) || releasing.has(key) || owners.has(key)) {
    throw new Error('WebUSB device is not available for a new session')
  }
  // Only the Node WebUSB adapter exposes the native endpoint API.
  if (!('getEndpoint' in dev)) return dev
  const owner = createSession(dev, async () => {
    if (owners.get(key) !== owner) return
    if (!await forceReleaseWebUsb(dev)) throw new Error('WebUSB session could not be released')
  }, stats)
  owners.set(key, owner)
  return owner.view
}

/** hdwallet, the retry timer and the engine may all try to close at once.
 * They must wait for the same release, even if opened changes meanwhile. */
export function forceReleaseWebUsb(
  dev: ReleasableWebUsbDevice,
  timeoutMs = 3000,
  retryDelayMs = 100,
): Promise<boolean> {
  const key = usbHandle(dev)
  const inProgress = releasing.get(key)
  if (inProgress) return inProgress
  if (unreleasable.has(key)) return Promise.resolve(false)
  const owner = owners.get(key)
  const release = releaseDevice(dev, owner, timeoutMs, retryDelayMs)
    .catch(err => {
      console.warn('[Engine] WebUSB release failed:', errMsg(err))
      return false
    })
    .then(ok => {
      if (!ok) unreleasable.add(key)
      owners.delete(key)
      releasing.delete(key)
      return ok
    })
  releasing.set(key, release)
  return release
}

async function releaseDevice(
  dev: ReleasableWebUsbDevice,
  owner: { drain(): Promise<void> } | undefined,
  timeoutMs: number,
  retryDelayMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  // On a busy computer cancelling alone can use up the time. Every step still gets a moment of its own: with the 1 ms
  // that was left, closing could not succeed and the user had to replug.
  const remaining = () => Math.max(Math.min(timeoutMs, 1000), deadline - Date.now())
  // A timeout does not stop a native operation. Never overlap a hung
  // cancellation, close or reset with a second operation on the same handle.
  if (owner) await bounded(owner.drain(), remaining(), 'WebUSB cancellation')
  if (!dev.opened) return true

  try {
    await bounded(dev.close(), remaining(), 'WebUSB close')
  } catch (err) {
    if (err instanceof Deadline || owner) throw err
    console.warn('[Engine] WebUSB close failed:', errMsg(err))
  }
  if (!dev.opened) return true
  if (owner || Date.now() >= deadline) return false

  console.warn('[Engine] Untracked WebUSB device still open — trying a reset')
  await bounded(dev.reset(), remaining(), 'WebUSB reset')

  while (dev.opened && Date.now() < deadline) {
    try {
      await bounded(dev.close(), remaining(), 'WebUSB close')
    } catch (err) {
      if (err instanceof Deadline) throw err
    }
    if (dev.opened) await new Promise(r => setTimeout(r, Math.min(retryDelayMs, remaining())))
  }
  return !dev.opened
}
