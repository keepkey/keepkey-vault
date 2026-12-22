import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  beginZcashSend, endZcashSend, getScanState, isSidecarReady, onScanProgress,
  sendCommand, startSidecar, stopSidecar,
} from '../src/bun/zcash-sidecar'
import { getShieldedBalance, scanOrchardNotes } from '../src/bun/txbuilder/zcash-shielded'

// Exercise the real NDJSON readers and command lifecycle without a wallet,
// device, network, or a five-minute wall-clock delay in the test suite.
function worker(ready = true) {
  let out!: ReadableStreamDefaultController<Uint8Array>
  let err!: ReadableStreamDefaultController<Uint8Array>
  const encoder = new TextEncoder()
  const requests: { cmd: string; _req_id: number }[] = []
  const stdout = (s: string) => out.enqueue(encoder.encode(s))
  const stderr = (s: string) => err.enqueue(encoder.encode(s))
  const proc = {
    stdout: new ReadableStream<Uint8Array>({ start(c) { out = c } }),
    stderr: new ReadableStream<Uint8Array>({ start(c) { err = c } }),
    stdin: { write(s: string) { requests.push(JSON.parse(s)) }, flush() {} },
    kill() {},
  }
  if (ready) stdout('{"ok":true,"ready":true,"synced_to":100}\n')
  return {
    proc, requests, stdout, stderr,
    reply(index: number, data: object) {
      stdout(JSON.stringify({ ok: true, _req_id: requests[index]._req_id, ...data }) + '\n')
    },
    exit() { out.close(); err.close() },
  }
}

const original = { spawn: Bun.spawn, bin: process.env.ZCASH_CLI_BIN, setTimeout, clearTimeout }
let child: ReturnType<typeof worker>
let now = 0
type Timer = { at: number; refresh(): void; fire(): void }
const timers = new Set<Timer>()
async function advance(ms: number) {
  await Bun.sleep(0) // let both pipe readers consume any queued chunks
  now += ms
  for (const timer of [...timers]) {
    if (timer.at <= now && timers.delete(timer)) timer.fire()
  }
}

beforeEach(async () => {
  now = 0
  process.env.ZCASH_CLI_BIN = process.execPath
  Bun.spawn = (() => { child = worker(); return child.proc }) as any
  globalThis.setTimeout = ((fire: () => void, ms: number) => {
    const timer = { at: now + ms, refresh() { this.at = now + ms }, fire }
    timers.add(timer)
    return timer
  }) as any
  globalThis.clearTimeout = ((timer: Timer) => timers.delete(timer)) as any
  await startSidecar()
})

afterEach(() => {
  onScanProgress(null)
  stopSidecar()
  timers.clear()
  globalThis.setTimeout = original.setTimeout
  globalThis.clearTimeout = original.clearTimeout
  Bun.spawn = original.spawn
  if (original.bin === undefined) delete process.env.ZCASH_CLI_BIN
  else process.env.ZCASH_CLI_BIN = original.bin
})

describe('Zcash scan lifetime', () => {
  test('a silent helper startup times out and releases the next attempt', async () => {
    stopSidecar()
    Bun.spawn = (() => { child = worker(false); return child.proc }) as any
    const starting = startSidecar().catch(error => error)
    await advance(10_001)
    expect((await starting).message).toContain('did not start')
    expect(isSidecarReady()).toBe(false)
    expect(child.requests.at(-1)?.cmd).toBe('quit')
    Bun.spawn = (() => { child = worker(); return child.proc }) as any
    await startSidecar()
    expect(isSidecarReady()).toBe(true)
  })

  test('a stale balance reply cannot complete a subsequent refresh', async () => {
    const read = getShieldedBalance(10_000).catch(error => error)
    await advance(10_001)
    expect((await read).message).toContain('timed out')
    const retry = getShieldedBalance(10_000)
    child.reply(0, { confirmed: 0, pending: 0, synced_to: 100 })
    child.reply(1, { confirmed: 123, pending: 0, synced_to: 101 })
    expect((await retry).confirmed).toBe(123)
  })

  test('malformed success cannot replace the last completed scan height', async () => {
    const scan = scanOrchardNotes()
    child.reply(0, { synced_to: null, blocks_scanned: 0 })
    await expect(scan).rejects.toThrow('no valid block height')
    expect(getScanState()).toMatchObject({ syncedTo: 100, scanning: false })
  })

  test('only validated progress reaches the desktop log from older helpers', async () => {
    const logged: string[] = []
    const originalLog = console.log
    try {
      console.log = (...args) => { logged.push(args.join(' ')) }
      const scan = scanOrchardNotes()
      child.stderr('FVK saved to database (ak_hash=fake-key)\nFound Orchard note: 123456 ZAT\n')
      child.stderr('private-prefix Scan pro')
      child.stderr('gress: 50.0% (150/200) private-suffix\nScan progress: 120% (210/200)\n')
      child.stderr('Scan complete: balance: 8.76543210 ZEC\n')
      await advance(0)
      child.reply(0, { synced_to: 200 })
      await scan
      expect(logged).toEqual(['[zcash-sidecar] Scan progress: 50% (150/200)'])
    } finally { console.log = originalLog }
  })

  test('progress across five minutes keeps the scan alive with no UI subscriber', async () => {
    const scan = scanOrchardNotes()
    const other = sendCommand('ping').catch(error => error)
    await advance(280_000)
    child.stderr('[INFO zcash_cli::scanner] Scan pro')
    child.stderr('gress: 50.4% (3482940/3679875)\n')
    await advance(40_000)
    expect((await other).message).toContain("Sidecar command 'ping' timed out")
    expect(getScanState()).toMatchObject({
      scanning: true, scanProgress: { percent: 50.4, scannedHeight: 3482940, tipHeight: 3679875 },
    })
    child.stderr('Scan progress: 52.9% (3492940/3679875)\n')
    await advance(216_000)
    child.reply(0, { synced_to: 3679875, blocks_scanned: 396935 })
    expect((await scan).synced_to).toBe(3679875)
    expect(getScanState()).toMatchObject({ syncedTo: 3679875, scanning: false, scanProgress: null })
    expect(timers.size).toBe(0)
  })

  test('repeated, backwards and invalid heights do not keep a stalled scanner alive', async () => {
    const events: unknown[] = []
    onScanProgress(p => events.push(p.scannedHeight), e => events.push(e))
    const stalled = scanOrchardNotes().catch(error => error)
    await advance(200_000)
    child.stderr('Scan progress: 10.0% (200/2000)\n')
    await advance(200_000)
    child.stderr('Scan progress: 10.0% (200/2000)\nScan progress: 9.0% (180/2000)\nScan progress: 20.0% (3000/2000)\n')
    await advance(100_001)
    expect((await stalled).message).toContain('stopped making progress')
    expect(events).toEqual([200, { error: expect.stringContaining('stopped making progress') }])
    expect(isSidecarReady()).toBe(false)
    expect(child.requests.at(-1)?.cmd).toBe('quit')
    const old = child
    await startSidecar()
    const retry = scanOrchardNotes()
    old.stderr('Scan progress: 55.0% (1100/2000)\n')
    old.exit()
    await advance(0)
    expect(events).toHaveLength(2)
    expect(child.requests[0]).toEqual({ cmd: 'scan', _req_id: expect.any(Number) })
    child.reply(0, { synced_to: 2000, notes_found: 2 })
    await retry
    expect(events.at(-1)).toEqual({ syncedTo: 2000, notesFound: 2 })
  })

  test('a scan timeout never stops a worker holding an in-flight transaction', async () => {
    beginZcashSend()
    try {
      const failed = scanOrchardNotes().catch(error => error)
      await advance(300_001)
      expect((await failed).message).toContain('stopped making progress')
      expect(isSidecarReady()).toBe(true)
      expect(child.requests.map(r => r.cmd)).toEqual(['scan'])
    } finally { endZcashSend() }
  })

  test('a scan cannot be queued twice and 100% is not a successful response', async () => {
    const finished: unknown[] = []
    onScanProgress(null, result => finished.push(result))
    const scan = scanOrchardNotes(101)
    await expect(scanOrchardNotes(undefined, true)).rejects.toThrow('already running')
    expect(child.requests).toHaveLength(1)
    child.stderr('Scan progress: 100.0% (200/200)\n')
    await advance(0)
    expect(finished).toHaveLength(0)
    expect(getScanState()).toMatchObject({ syncedTo: 100, scanning: true })
    child.reply(0, { ok: false, error: 'wallet read failed' })
    await expect(scan).rejects.toThrow('wallet read failed')
    expect(finished).toEqual([{ error: 'wallet read failed' }])
    expect(getScanState()).toMatchObject({ syncedTo: 100, scanning: false, scanFailed: true })
    const caughtUp = scanOrchardNotes()
    expect(getScanState()).toMatchObject({ scanning: true, scanFailed: false })
    child.reply(1, { synced_to: 200, blocks_scanned: 0 })
    await caughtUp
    expect(finished.at(-1)).toEqual({ syncedTo: 200, notesFound: 0 })
    expect(getScanState()).toMatchObject({ syncedTo: 200, scanning: false, scanFailed: false })
  })

  test('a burst of valid replies over 64 KiB still delivers the scan and history', async () => {
    const scan = scanOrchardNotes()
    const reads = Array.from({ length: 20 }, () => sendCommand('get_transactions'))
    const burst = child.requests.map(({ _req_id }, i) => JSON.stringify(i === 0
      ? { ok: true, _req_id, synced_to: 200 }
      : { ok: true, _req_id, transactions: [{ memo: 'x'.repeat(4096) }] })).join('\n') + '\n'
    expect(burst.length).toBeGreaterThan(65_536)
    child.stdout(burst.slice(0, 10))
    child.stdout(burst.slice(10))
    await advance(0)
    expect(timers.size).toBe(0)
    expect((await scan).synced_to).toBe(200)
    expect(await Promise.all(reads)).toHaveLength(20)
  })
})
