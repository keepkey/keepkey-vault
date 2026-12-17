#!/usr/bin/env bun
/** Offline, foreground review process. SQLite is read-only. History is
 * denied on the first prompt. Full reviews use compiled public fixtures.
 * No device discovery, profile initialization or API client is started. */
import '../../src/bun/polyfills'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { ALPHA_REVISION, ALPHA_SHA256 } from '../../src/bun/alpha-emulator'
import { AlphaReview } from '../../tests/emulator/alpha-review'
import { CHANNELS, readHistory, type Channel } from './history'
import { reviewRows } from './requests'
import { reviewPublicFixtures } from './fixtures'
import type { AlphaReport } from '../../src/shared/alpha-review'

const pipe = process.argv.includes('--vault')
const line = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n')
const progress = (phase: string, done: number, total: number) => {
  if (pipe) line({ state: 'running', phase, done, total })
}

async function main(): Promise<AlphaReport> {
  const scope = process.argv.find(a => a.startsWith('--profile='))?.slice(10) || 'fixtures'
  if (!(scope === 'fixtures' || scope === 'all' || CHANNELS.includes(scope as Channel))) throw new Error('Invalid scope')
  const base = process.env.KK_REVIEW_DATA_ROOT || join(homedir(), 'Library', 'Application Support', 'com.keepkey.vault')
  const alpha = new AlphaReview()
  const report: AlphaReport = { version: 1, revision: ALPHA_REVISION, digest: ALPHA_SHA256,
    created: Date.now(), profiles: [], fixtures: [] }
  try {
    progress('Starting the disposable alpha emulator', 0, 1)
    await alpha.start()
    report.fixtures = await reviewPublicFixtures(alpha, (done, total) => progress('Checking public fixtures', done, total))
    if (scope !== 'fixtures') {
      for (const channel of CHANNELS) {
        if (scope !== 'all' && scope !== channel) continue
        const history = readHistory(base, channel)
        if (!history) continue
        const phase = 'Reviewing ' + channel + ' requests'
        progress(phase, 0, history.rows.length)
        report.profiles.push(await reviewRows(alpha, history, (done, total) => progress(phase, done, total)))
      }
      if (!report.profiles.length) throw new Error('Missing database')
    }
    return report
  } finally { alpha.shutdown() }
}

if (import.meta.main) {
  // Library diagnostics can include transaction arguments. No free-form log
  // or exception may leave this process. Only the fixed report schema does.
  for (const method of ['log', 'debug', 'info', 'warn', 'error', 'trace'] as const) console[method] = () => {}
  globalThis.fetch = (async () => { throw new Error('Offline review') }) as typeof fetch
  const parent = process.ppid
  const watch = pipe ? setInterval(() => { if (process.ppid !== parent) process.exit(1) }, 2000) : undefined
  try {
    const report = await main()
    line(pipe ? { state: 'complete', report } : report)
  } catch {
    if (pipe) line({ state: 'failed' })
    else process.stderr.write('Alpha review failed. Check the pinned library, fixture suite and read-only profile access.\n')
    process.exitCode = 1
  } finally { clearInterval(watch) }
}
