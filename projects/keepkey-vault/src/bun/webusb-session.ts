/**
 * A node-usb WebUSBDevice is cached across pairings. Give each hdwallet
 * delegate a short-lived view of it, including the temporary resync delegate.
 * No changes to the shared device, endpoint prototypes or hdwallet package.
 */
import type { Transfer } from 'usb'

type Pending = Pick<Transfer, 'submit' | 'cancel'>
type Endpoint = {
  timeout: number
  makeTransfer(timeout: number, callback: (error: Error | undefined, buffer: Buffer, actual: number) => void): Pending
}
type NodeDevice = {
  getEndpoint(address: number): Endpoint
  open(): Promise<void>
  selectConfiguration(index: number): Promise<void>
  claimInterface(index: number): Promise<void>
  clearHalt(direction: string, endpoint: number): Promise<void>
}

/** Different WebUSB wrappers can refer to one native Device. */
export function usbHandle(device: object): object {
  const raw = (device as { device?: object }).device
  return raw && typeof raw === 'object' ? raw : device
}

/** Per-session counters, reset on the next request. Never retain report contents. */
export interface UsbTransferStats {
  phase?: 'out' | 'first-in' | 'continuation-in'
  reportsIn: number
  reportsOut: number
  status?: number | 'pending' | 'complete' | 'failed'
}

export function createSession<T extends object>(device: T, close: () => Promise<void>, stats?: UsbTransferStats) {
  // node-usb 2.17 calls this.getEndpoint(...).transferAsync() for both IN
  // and OUT. Keep its WebUSB error, halt, length and DataView conversions.
  // Only this integration point uses a TS-private node-usb method.
  const raw = device as unknown as NodeDevice
  const transfers = new Set<Pending>()
  const jobs = new Set<Promise<unknown>>()
  let retired = false
  const check = () => {
    if (retired) throw new Error('USB session has ended')
  }

  // Include interface operations. Releasing a device while a claim or
  // clearHalt is still pending is unsafe even if the data pipe is idle.
  function track<R>(start: () => Promise<R>): Promise<R> {
    if (retired) return Promise.reject(new Error('USB session has ended'))
    const job = start()
    jobs.add(job)
    return job.finally(() => jobs.delete(job))
  }

  function transfer(endpoint: Endpoint, data: number | Buffer) {
    return track(() => new Promise<Buffer | number>((resolve, reject) => {
      const input = typeof data === 'number'
      const buffer = input ? Buffer.alloc(data) : data
      if (stats) {
        if (!input && stats.phase !== 'out') stats.reportsIn = stats.reportsOut = 0
        stats.phase = input ? (stats.reportsIn ? 'continuation-in' : 'first-in') : 'out'
        stats.status = 'pending'
      }
      // Preserve the driver's deadline. Human confirmation may take minutes.
      const tx = endpoint.makeTransfer(endpoint.timeout, (error, bytes, actual) => {
        transfers.delete(tx)
        if (retired) return reject(new Error('USB session has ended'))
        if (stats) {
          const code = (error as NodeJS.ErrnoException | undefined)?.errno
          stats.status = error ? (typeof code === 'number' ? code : 'failed') : 'complete'
          if (!error) {
            if (input) stats.reportsIn++
            else stats.reportsOut++
          }
        }
        if (error) return reject(error)
        resolve(input ? bytes.subarray(0, actual) : actual)
      })
      transfers.add(tx)
      try { tx.submit(buffer) }
      catch (error) {
        transfers.delete(tx)
        if (stats) stats.status = 'failed'
        reject(error)
      }
    }))
  }

  const view: T = Object.assign(Object.create(device), {
    open: () => track(() => raw.open()),
    selectConfiguration: (index: number) => track(() => raw.selectConfiguration(index)),
    claimInterface: (index: number) => track(() => raw.claimInterface(index)),
    clearHalt: (direction: string, endpoint: number) => track(() => raw.clearHalt(direction, endpoint)),
    close,
    getEndpoint(address: number) {
      check()
      const endpoint = raw.getEndpoint(address)
      return { transferAsync: (arg: number | Buffer) => transfer(endpoint, arg) }
    },
  })

  async function drain() {
    retired = true
    // cancel() only requests cancellation. Even a false return may mean a
    // completion is queued. Wait for the actual callbacks before closing.
    const done = Promise.allSettled([...jobs])
    for (const tx of transfers) {
      try { tx.cancel() } catch { /* completion or drain deadline decides */ }
    }
    await done
  }

  return { view, drain }
}
