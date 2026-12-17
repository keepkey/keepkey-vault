import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DescriptionCache, readHistory } from '../scripts/alpha-review/history'
import { reviewRows } from '../scripts/alpha-review/requests'
import { solanaProbeMessages } from '../scripts/alpha-review/solana'
import { ALPHA_FILE, ALPHA_SHA256, alphaEmulatorBuild, assertAlphaEmulator } from '../src/bun/alpha-emulator'
import { listEmulatorBuilds, selectEmulatorBuild, selectedEmulatorLibrary } from '../src/bun/emulator-library'
import { createAlphaReviewController } from '../src/bun/alpha-review-controller'
import { opolisEntries, OPOLIS_PAY_ADDRESS } from '../src/bun/evm-certified-schema'
import { fixtures } from './fixtures/solana/jupiterz.json'
import payroll from './fixtures/alpha-opolis-payroll.json'

const temporary: string[] = []
function sandbox() {
  const base = mkdtempSync(join(tmpdir(), 'kk-history-test-'))
  temporary.push(base)
  mkdirSync(join(base, 'dev'))
  return base
}
afterEach(() => {
  for (const base of temporary.splice(0)) rmSync(base, { recursive: true, force: true })
})
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const lib = join(import.meta.dir, '..', 'emulator-bundle', 'alpha', ALPHA_FILE)

test('read-only history is bounded, counts malformed rows and never reports stored free text', async () => {
  const base = sandbox()
  const path = join(base, 'dev', 'vault.db')
  const db = new Database(path)
  db.exec(`
    CREATE TABLE api_log(route TEXT, activity_type TEXT, request_body TEXT, response_body TEXT);
    INSERT INTO api_log VALUES
      ('/eth/sign?do-not-return','sign','{}','do-not-return'),
      ('/wallet/new-method','sign','do-not-return',NULL),
      ('/foreign/sign-command',NULL,'do-not-return',NULL),
      ('/eth/sign-typed-data','sign',NULL,'do-not-return'),
      ('/eth/sign-transaction','sign',zeroblob(1048577),NULL),
      ('/auth/pair',NULL,'do-not-return',NULL),
      ('broadcastTx','broadcast',NULL,'do-not-return');
    CREATE TABLE clearsign_observations(request_kind TEXT,definition_source TEXT,protection_level TEXT,outcome TEXT);
    INSERT INTO clearsign_observations VALUES ('not-an-allowed-kind','do-not-return','P1','failed');
    CREATE TABLE signed_tx_review(review_json TEXT);
    INSERT INTO signed_tx_review VALUES ('{"signedHow":"certified","contract":"do-not-return"}'),('do-not-return');
    CREATE TABLE swap_history(swapper TEXT);
    INSERT INTO swap_history VALUES ('do-not-return'),('NEAR Intents');
    CREATE TABLE clearsign_events(format TEXT,payload TEXT);
    INSERT INTO clearsign_events VALUES ('EVM_TX_METADATA','do-not-return');
  `)
  db.close()
  const before = sha(path)
  const history = readHistory(base, 'dev')!
  expect(history.summary.requests).toBe(5)
  expect(history.rows.filter(r => r.body !== null).map(r => r.body)).toEqual(['{}'])
  expect(JSON.stringify(history)).not.toContain('do-not-return')
  expect(history.summary.evidence.api_log).toBe(7)
  expect(history.summary.recordedChecks['Saved EVM review · certified']).toBe(1)
  expect(history.summary.recordedChecks['Saved EVM review · other']).toBe(1)
  expect(history.summary.recordedChecks['Activity · broadcast']).toBe(1)
  expect(history.summary.swapProviders).toEqual({ 'NEAR Intents': 1, Other: 1 })
  const result = await reviewRows({} as any, history)
  expect(result.outcomes).toEqual({ 'Unsupported route': 2, 'No request saved': 1,
    'Oversized request': 1, 'Invalid or incomplete request': 1 })
  expect(JSON.stringify(result)).not.toContain('do-not-return')
  expect(history.rows).toHaveLength(0)
  expect(sha(path)).toBe(before)
})

test('absent and old profiles do not create databases or follow symlinks', () => {
  const base = sandbox()
  expect(readHistory(base, 'stable')).toBeUndefined()
  expect(existsSync(join(base, 'stable'))).toBe(false)
  expect(() => readHistory(base, '../dev' as any)).toThrow()
  const path = join(base, 'dev', 'vault.db')
  const db = new Database(path)
  db.exec("CREATE TABLE api_log(route TEXT); INSERT INTO api_log VALUES ('/eth/sign')")
  db.close()
  expect(readHistory(base, 'dev')!.rows[0].body).toBeNull()
  mkdirSync(join(base, 'stable'))
  symlinkSync(path, join(base, 'stable', 'vault.db'))
  expect(() => readHistory(base, 'stable')).toThrow()
  symlinkSync(join(base, 'dev'), join(base, 'canary'))
  expect(() => readHistory(base, 'canary')).toThrow()
})

test('production descriptions match exact approved bodies only', () => {
  const cache = new DescriptionCache()
  for (const { payload } of payroll) {
    expect(cache.load(payload)).toBe(true)
    expect(cache.load(payload.slice(0, -4) + (payload.endsWith('0000') ? 'ffff' : '0000'))).toBe(false)
  }
  for (const spec of opolisEntries()) expect(Boolean(cache.forSpec(spec))).toBe(spec.method === 'payPayroll')
  expect(cache.forName(1, OPOLIS_PAY_ADDRESS)).toBeUndefined()
  expect(cache.load('00'.repeat(4097))).toBe(false)
})

test('JupiterZ probes use a disposable taker without changing original signatures or messages', () => {
  const key = new Uint8Array(32).fill(47)
  for (const fixture of fixtures) {
    const wire = Uint8Array.from(Buffer.from(fixture.request.raw_tx, 'base64'))
    const before = Uint8Array.from(wire)
    const { probes, order } = solanaProbeMessages(wire, key)
    expect(order).toBeDefined()
    expect(probes).toHaveLength(1)
    expect(probes[0].length).toBe(wire.length - 129)
    expect(probes[0]).not.toEqual(before.slice(129))
    expect(wire).toEqual(before)
  }
})

test.skipIf(!existsSync(lib))('only the exact opt-in build is selectable and a corrupt selection never falls back', () => {
  const home = sandbox()
  const dir = join(home, 'app', 'emulator', 'alpha')
  const importDir = join(home, 'app', 'bun')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, ALPHA_FILE)
  copyFileSync(lib, dest)
  const options = { importDir, platform: 'darwin' as const, arch: 'arm64', home }
  expect(alphaEmulatorBuild(importDir, 'darwin', 'x64', null)).toBeUndefined()
  expect(alphaEmulatorBuild(importDir, 'linux', 'arm64', null)).toBeUndefined()
  expect(alphaEmulatorBuild(importDir, 'darwin', 'arm64', null)?.selected).toBe(false)
  selectEmulatorBuild(ALPHA_SHA256, home)
  expect(listEmulatorBuilds('darwin', home, options).filter(b => b.selected).map(b => b.id)).toEqual([ALPHA_SHA256])
  expect(selectedEmulatorLibrary(options).path).toBe(dest)
  writeFileSync(dest, 'wrong digest')
  expect(() => assertAlphaEmulator(dest)).toThrow()
  expect(listEmulatorBuilds('darwin', home, options).some(b => b.id === ALPHA_SHA256)).toBe(false)
  expect(selectedEmulatorLibrary(options).path).toBeNull()
})

test.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64' || !existsSync(lib))(
  'an inactive or hidden session cannot start history and changing epoch cancels the current run', async () => {
    const home = sandbox()
    const dir = join(home, 'app', 'emulator', 'alpha')
    mkdirSync(dir, { recursive: true })
    copyFileSync(lib, join(dir, ALPHA_FILE))
    writeFileSync(join(dir, 'runner.js'), 'setTimeout(() => process.exit(1), 10000)')
    const review = createAlphaReviewController(join(home, 'app', 'bun'))
    const context = { epoch: 1, hidden: false, historyAllowed: true, profile: join(home, 'dev') }
    const start = { action: 'start', scope: 'current' } as const
    try {
      expect(review(start, { ...context, hidden: true }).state).toBe('unavailable')
      expect(() => review(start, { ...context, profile: '/other' })).toThrow()
      expect(() => review(start, { ...context, historyAllowed: false })).toThrow()
      expect(() => review({ ...start, scope: '../dev' as any }, context)).toThrow()
      expect(review(start, context).state).toBe('running')
      expect(review({ action: 'status' }, { ...context, epoch: 2 }).state).toBe('idle')
      expect(review(start, context).state).toBe('running')
      expect(review({ action: 'cancel' }, context).state).toBe('cancelled')
      await Bun.sleep(100)
      expect(review({ action: 'status' }, context).state).toBe('idle')
    } finally { review.clear() }
  })
