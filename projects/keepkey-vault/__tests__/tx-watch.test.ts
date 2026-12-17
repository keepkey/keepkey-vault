/**
 * Pending-tx watcher: a broadcast is followed through the indexer until it
 * reaches its confirmation target, the balance resync fires exactly once when
 * it lands in a block, and nothing keeps polling after it settles.
 */
import { describe, test, expect } from 'bun:test'
import { createTxWatch, MAX_WATCH_MS, RESCAN_DELAYS_MS, UNSEEN_GIVE_UP_MS } from '../src/bun/tx-watch'
import { CHAIN_RETRY_DELAYS_MS, createChainBackoff } from '../src/bun/chain-backoff'
import type { RecentActivity } from '../src/shared/types'

const row = (txid: string, confirmations?: number): RecentActivity => ({
  id: txid, txid, chain: 'BTC', chainId: 'bitcoin', type: 'send', source: 'scan', status: 'broadcast', createdAt: 0, confirmations,
})

type Timer = { fn: () => void; due: number; cleared?: boolean }

function harness(scanChain: (chainId: string) => Promise<RecentActivity[]>) {
  let clock = 0
  const timers: Timer[] = []
  const confirmed: string[] = []
  const logs: string[] = []
  const forced: boolean[] = []
  const w = createTxWatch({
    scanChain: (chainId, _txids, options) => { forced.push(options?.forceRefresh ?? true); return scanChain(chainId) },
    backoff: createChainBackoff({ jitter: 0 }), // exact delays
    log: message => logs.push(message),
    onConfirmed: (chainId, txid) => confirmed.push(`${chainId}:${txid}`),
    requiredConfs: () => 6,
    setTimer: (fn, ms) => { const t: Timer = { fn, due: clock + ms }; timers.push(t); return t },
    clearTimer: (t) => { (t as Timer).cleared = true },
    now: () => clock,
  })
  const flush = () => new Promise(r => setTimeout(r, 0))
  /** Fire the earliest live timer and let its scan settle; returns its delay, or null when idle. */
  async function tick(): Promise<number | null> {
    const next = timers.filter(t => !t.cleared).sort((a, b) => a.due - b.due)[0]
    if (!next) return null
    next.cleared = true
    const delay = next.due - clock
    clock = Math.max(clock, next.due) // a test may have advanced past it
    next.fn()
    await flush()
    return delay
  }
  return { w, tick, flush, confirmed, logs, forced, advance: (ms: number) => { clock += ms } }
}

function scripted(results: Array<RecentActivity[] | Error>) {
  return async () => {
    const r = results.shift()
    if (r instanceof Error) throw r
    return r ?? []
  }
}

describe('tx-watch', () => {
  test('follows a broadcast unseen → mempool → block → target, then stops', async () => {
    const h = harness(scripted([[], [row('a', 0)], [row('a', 1)], [row('a', 6)]]))
    h.w.watch('bitcoin', 'a')
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0]) // unseen
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[1]) // mempool, 0 confs
    expect(h.confirmed).toEqual([])
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[2]) // in a block
    expect(h.confirmed).toEqual(['bitcoin:a'])
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[3]) // reached target
    expect(h.confirmed).toEqual(['bitcoin:a']) // balance resync fired once, not per confirmation
    expect(h.w.size()).toBe(0)
    expect(await h.tick()).toBeNull() // no more polling
  })

  test('history without confirmation data counts as final on first sighting', async () => {
    const h = harness(scripted([[row('b', undefined)]]))
    h.w.watch('bitcoin', 'b')
    await h.tick()
    expect(h.confirmed).toEqual(['bitcoin:b'])
    expect(h.w.size()).toBe(0)
    expect(await h.tick()).toBeNull()
  })

  test('gives up on a tx that never shows up in history', async () => {
    const h = harness(scripted([]))
    h.w.watch('bitcoin', 'c')
    await h.tick()
    expect(h.w.size()).toBe(1)
    h.advance(UNSEEN_GIVE_UP_MS)
    await h.tick()
    expect(h.w.size()).toBe(0)
    expect(await h.tick()).toBeNull()
  })

  test('a failed scan backs off and retries', async () => {
    const h = harness(scripted([new Error('pioneer down'), [row('d', 6)]]))
    h.w.watch('bitcoin', 'd')
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0])
    expect(h.w.size()).toBe(1)
    expect(await h.tick()).toBe(CHAIN_RETRY_DELAYS_MS[0]) // first failure: the backoff's first delay
    expect(h.confirmed).toEqual(['bitcoin:d'])
    expect(h.w.size()).toBe(0)
  })

  test('clear() discards a scan still in flight and schedules nothing', async () => {
    let release!: (rows: RecentActivity[]) => void
    const h = harness(() => new Promise(r => { release = r }))
    h.w.watch('bitcoin', 'e')
    const firing = h.tick()
    h.w.clear() // disconnect / wallet switch mid-scan
    release([row('e', 1)])
    await firing
    await h.flush()
    expect(h.confirmed).toEqual([])
    expect(h.w.size()).toBe(0)
    expect(await h.tick()).toBeNull()
  })

  test('a tx watched while a pre-clear() scan still holds the chain is not stranded', async () => {
    const pending: Array<(rows: RecentActivity[]) => void> = []
    const h = harness(() => new Promise(r => { pending.push(r) }))
    h.w.watch('bitcoin', 'old')
    const stale = h.tick()        // S1 in flight
    h.w.clear()                   // unplug / passphrase switch
    h.w.watch('bitcoin', 'new')   // new session sends on the same chain
    await h.tick()                // its timer fires while S1 still runs → folded into a rerun
    pending[0]([])                // S1 finally resolves
    await stale
    await h.flush()
    expect(await h.tick()).toBe(0) // rerun scheduled immediately instead of lost
    pending[1]([row('new', 6)])
    await h.flush()
    expect(h.confirmed).toEqual(['bitcoin:new'])
    expect(h.w.size()).toBe(0)
  })

  test('a new tx pulls a slow queued rescan forward', async () => {
    const h = harness(scripted([]))
    h.w.watch('bitcoin', 'f')
    await h.tick() // unseen → next scan queued at +15s
    h.w.watch('bitcoin', 'g')
    expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0])
  })

  // KEEPKEY-207: a chain whose rescan keeps failing backs off instead of being asked again every minute.
  describe('backoff after a failed rescan', () => {
    const down = (n: number) => Array.from({ length: n }, () => new Error('History response is incomplete or stale'))

    test('consecutive failures wait longer each time, up to the cap, and log once', async () => {
      const h = harness(scripted(down(7)))
      h.w.watch('bitcoin', 'a')
      expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0])
      const waits: number[] = []
      for (let i = 0; i < 6; i++) waits.push((await h.tick())!)
      expect(waits).toEqual([5_000, 15_000, 30_000, 60_000, 120_000, 120_000])
      expect(h.logs).toHaveLength(1)
      expect(h.logs[0]).toContain('bitcoin rescan failed')
      expect(h.w.size()).toBe(1) // failures never settle or drop the tx
    })

    test('poke() and a new watch() do not cut a backing-off chain short', async () => {
      const h = harness(scripted(down(4)))
      h.w.watch('bitcoin', 'a')
      for (let i = 0; i < 4; i++) await h.tick() // 4 failures: next retry in 60 s
      h.w.poke('bitcoin')
      h.w.watch('bitcoin', 'b')
      expect(await h.tick()).toBe(CHAIN_RETRY_DELAYS_MS[3])
    })

    test('no forced cache bypass while backing off; a forced probe success brings back the normal pace', async () => {
      const h = harness(scripted([...down(3), [], [], [row('a', 6)]]))
      h.w.watch('bitcoin', 'a')
      for (let i = 0; i < 3; i++) await h.tick()
      expect(await h.tick()).toBe(CHAIN_RETRY_DELAYS_MS[2]) // 4th scan succeeds after 30 s, from cache
      expect(h.forced).toEqual([true, false, false, false])
      expect(h.logs.some(line => line.includes('recovered'))).toBe(false) // a cached read proves nothing
      expect(await h.tick()).toBe(CHAIN_RETRY_DELAYS_MS[2]) // still backing off: the forced probe waits too
      expect(h.forced.at(-1)).toBe(true)
      expect(h.logs.at(-1)).toContain('bitcoin rescan recovered after 3 failure(s)')
      expect(await h.tick()).toBe(RESCAN_DELAYS_MS[2]) // healthy again: the normal ladder, forced
      expect(h.forced.at(-1)).toBe(true)
      expect(h.confirmed).toEqual(['bitcoin:a'])
      expect(h.w.size()).toBe(0)
    })

    test('cached successes do not reset the backoff while forced reads keep failing', async () => {
      let providerBack = false
      const h = harness(async () => {
        if (h.forced.at(-1) && !providerBack) throw new Error('TRON history failed (429)')
        return []
      })
      h.w.watch('bitcoin', 'a')
      const waits: number[] = []
      for (let i = 0; i < 11; i++) waits.push((await h.tick())!)
      // forced fail / cached ok alternate, and the delay still grows to the cap instead of cycling at 5-15 s
      expect(waits).toEqual([5_000, 5_000, 15_000, 15_000, 30_000, 30_000, 60_000, 60_000, 60_000, 120_000, 120_000])
      expect(h.forced).toEqual([true, false, true, false, true, false, true, false, true, false, true])
      expect(h.logs).toHaveLength(1) // one warning for the whole sequence, no "recovered" in between
      expect(h.w.size()).toBe(1)
      providerBack = true
      await h.tick() // cached
      await h.tick() // forced probe succeeds
      expect(h.forced.at(-1)).toBe(true)
      expect(h.logs.at(-1)).toContain('bitcoin rescan recovered after 6 failure(s)')
    })

    test('poke() on a chain with no watched tx keeps backing off', async () => {
      const h = harness(async () => { throw new Error('TRON history failed (429)') })
      const waits: number[] = []
      for (let i = 0; i < 4; i++) {
        h.w.poke('bitcoin')
        waits.push((await h.tick())!)
        expect(await h.tick()).toBeNull() // no watch: a failed poke schedules no retry of its own
      }
      expect(waits).toEqual([RESCAN_DELAYS_MS[0], ...CHAIN_RETRY_DELAYS_MS.slice(0, 3)])
      expect(h.forced).toEqual([true, false, false, false]) // only the first push bypassed the cache
      expect(h.logs).toHaveLength(1)
    })

    test('an outage does not use up the time to see an unseen tx', async () => {
      const h = harness(scripted([...down(1), []]))
      h.w.watch('bitcoin', 'a')
      await h.tick()                  // fails at 5 s
      h.advance(UNSEEN_GIVE_UP_MS)    // provider down for 15 min
      await h.tick()                  // first good scan, from cache: settles no give-up
      expect(h.w.size()).toBe(1)
      await h.tick()                  // forced probe: recovered, not seen yet, but the outage did not count
      expect(h.forced.at(-1)).toBe(true)
      expect(h.w.size()).toBe(1)
      h.advance(UNSEEN_GIVE_UP_MS)    // 15 min of healthy scans without seeing it
      await h.tick()
      expect(h.w.size()).toBe(0)
    })

    test('a tx watched mid-outage is credited only for the outage it lived through', async () => {
      const h = harness(scripted([down(1)[0], [row('a', 0)], [row('a', 0)]]))
      h.w.watch('bitcoin', 'a')          // seen early: only the 3 h limit applies to it
      await h.tick()                     // fails at 5 s
      h.advance(10 * 60_000)             // 10 min outage before the next tx
      h.w.watch('bitcoin', 'b')          // never shows up
      await h.tick()                     // cached ok
      await h.tick()                     // forced probe ok: recovered
      expect(h.logs.at(-1)).toContain('recovered')
      expect(h.w.size()).toBe(2)
      h.advance(UNSEEN_GIVE_UP_MS + 1_000) // 15 min of healthy scans after the outage b lived through
      await h.tick()
      expect(h.w.size()).toBe(1)         // b gave up; it was not also credited the 10 min of outage before it existed
    })

    test('a chain that never recovers stops being watched after the 3 h hard stop', async () => {
      const h = harness(async () => { throw new Error('TRON history failed (429)') })
      h.w.watch('bitcoin', 'a')
      await h.tick()
      h.advance(MAX_WATCH_MS)
      await h.tick()
      expect(h.w.size()).toBe(0)
      expect(await h.tick()).toBeNull()
    })

    test('after the hard stop ends the last watch, a later tx on that chain starts fresh', async () => {
      let failing = true
      const h = harness(async () => { if (failing) throw new Error('TRON history failed (429)'); return [] })
      h.w.watch('bitcoin', 'old')
      for (let i = 0; i < 5; i++) await h.tick() // backing off at the longest delay
      h.advance(MAX_WATCH_MS)
      await h.tick()                             // hard stop: the chain has no watch left
      expect(h.w.size()).toBe(0)
      h.advance(60 * 60_000)                     // an hour later the provider is back and a new tx is sent
      failing = false
      h.w.watch('bitcoin', 'new')
      expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0]) // not the 120 s backoff
      expect(h.forced.at(-1)).toBe(true)
      expect(h.logs.some(line => line.includes('recovered'))).toBe(false) // no outage added to the new tx's clock
      h.advance(UNSEEN_GIVE_UP_MS)
      await h.tick()
      expect(h.w.size()).toBe(0) // gives up after its own 15 min, not 15 min plus the old outage
    })

    test('clear() forgets the backoff: the next session starts at the normal pace', async () => {
      const h = harness(scripted([...down(4), []]))
      h.w.watch('bitcoin', 'a')
      for (let i = 0; i < 4; i++) await h.tick()
      h.w.clear()
      h.w.watch('bitcoin', 'b')
      expect(await h.tick()).toBe(RESCAN_DELAYS_MS[0])
      expect(h.forced.at(-1)).toBe(true)
    })
  })
})

test('a push before the activity log picks up the original sender and clears it on disconnect', async () => {
  const txid = '0x' + '24'.repeat(32)
  const original = '0x' + '1c'.repeat(20)
  const senders: Array<string | undefined> = []
  let tick = () => {}
  const watcher = createTxWatch({
    scanChain: async (_chain, _ids, options) => { senders.push(options?.senders?.get(txid)); return [] },
    setTimer: fn => { tick = fn; return fn }, clearTimer: () => {},
    requiredConfs: () => 1, onConfirmed: () => {},
  })
  watcher.watch('base', txid)
  watcher.watch('base', txid, original)
  watcher.watch('base', txid, '0x' + '2c'.repeat(20))
  tick()
  await Promise.resolve()
  watcher.clear()
  watcher.watch('base', txid)
  tick()
  await Promise.resolve()
  watcher.clear()
  expect(senders).toEqual([original, undefined])
})
