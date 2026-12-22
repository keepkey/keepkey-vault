import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { prepareLogFile, resolveLogPaths, type LogFs } from '../src/bun/log-path'

// KEEPKEY-267: Linux logs go to the XDG state dir, owner-only, and leave the macOS-style path.
let home: string
let prevUmask: number
const mode = (p: string) => fs.statSync(p).mode & 0o777
const legacyDir = () => path.join(home, 'Library', 'Application Support', 'com.keepkey.vault')
const legacyFile = () => path.join(legacyDir(), 'vault-backend.log')
const xdgDir = () => path.join(home, '.local', 'state', 'com.keepkey.vault')
const xdgFile = () => path.join(xdgDir(), 'vault-backend.log')

beforeAll(() => { prevUmask = process.umask(0o022) })
afterAll(() => { process.umask(prevUmask) })
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-log-path-')) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

function writeLegacyLog(text: string) {
  fs.mkdirSync(legacyDir(), { recursive: true, mode: 0o775 })
  fs.writeFileSync(legacyFile(), text, { mode: 0o664 })
}

test('Linux uses XDG_STATE_HOME only when absolute, else ~/.local/state', () => {
  expect(resolveLogPaths('linux', {}, '/home/kk').file).toBe('/home/kk/.local/state/com.keepkey.vault/vault-backend.log')
  expect(resolveLogPaths('linux', { XDG_STATE_HOME: '/data/state' }, '/home/kk').file).toBe('/data/state/com.keepkey.vault/vault-backend.log')
  expect(resolveLogPaths('linux', { XDG_STATE_HOME: 'rel/state' }, '/home/kk').file).toBe('/home/kk/.local/state/com.keepkey.vault/vault-backend.log')
  expect(resolveLogPaths('linux', { XDG_STATE_HOME: '' }, '/home/kk').file).toBe('/home/kk/.local/state/com.keepkey.vault/vault-backend.log')
})

test('macOS and Windows paths are unchanged', () => {
  expect(resolveLogPaths('darwin', { HOME: '/Users/kk' }, '/Users/kk')).toEqual({
    dir: '/Users/kk/Library/Application Support/com.keepkey.vault',
    file: '/Users/kk/Library/Application Support/com.keepkey.vault/vault-backend.log',
  })
  expect(resolveLogPaths('win32', { LOCALAPPDATA: 'C:\\Users\\kk\\AppData\\Local' }, 'C:\\Users\\kk')).toEqual({
    dir: 'C:\\Users\\kk\\AppData\\Local/com.keepkey.vault',
    file: 'C:\\Users\\kk\\AppData\\Local/com.keepkey.vault/vault-backend.log',
  })
})

test('fresh Linux install: dir 700, file 600, nothing under ~/Library', () => {
  const out = prepareLogFile('linux', {}, home)
  expect(out.file).toBe(xdgFile())
  expect(out.warnings).toEqual([])
  expect(mode(xdgDir())).toBe(0o700)
  expect(mode(xdgFile())).toBe(0o600)
  expect(fs.existsSync(path.join(home, 'Library'))).toBe(false)
})

test('existing 775/664 log dir and file are tightened to 700/600 (Linux and macOS)', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    const { dir, file } = resolveLogPaths(platform, {}, home)
    fs.mkdirSync(dir, { recursive: true })
    fs.chmodSync(dir, 0o775)
    fs.writeFileSync(file, 'old\n')
    fs.chmodSync(file, 0o664)
    expect(prepareLogFile(platform, {}, home).warnings).toEqual([])
    expect(mode(dir)).toBe(0o700)
    expect(mode(file)).toBe(0o600)
    expect(fs.readFileSync(file, 'utf8')).toBe('old\n')
  }
})

test('Linux moves the old log to the XDG path and removes the empty folders', () => {
  writeLegacyLog('history\n')
  const out = prepareLogFile('linux', {}, home)
  expect(out.warnings).toEqual([])
  expect(fs.readFileSync(xdgFile(), 'utf8')).toBe('history\n')
  expect(mode(xdgFile())).toBe(0o600)
  expect(fs.existsSync(path.join(home, 'Library'))).toBe(false)
})

test('Linux deletes the old log when the XDG log already exists', () => {
  fs.mkdirSync(xdgDir(), { recursive: true })
  fs.writeFileSync(xdgFile(), 'current\n')
  writeLegacyLog('stale\n')
  prepareLogFile('linux', {}, home)
  expect(fs.readFileSync(xdgFile(), 'utf8')).toBe('current\n')
  expect(fs.existsSync(legacyFile())).toBe(false)
  expect(fs.existsSync(path.join(home, 'Library'))).toBe(false)
})

test('Linux leaves anything else under ~/Library untouched', () => {
  writeLegacyLog('history\n')
  const other = path.join(legacyDir(), 'other-file')
  const sibling = path.join(home, 'Library', 'Application Support', 'other-app', 'data')
  fs.writeFileSync(other, 'keep')
  fs.mkdirSync(path.dirname(sibling), { recursive: true })
  fs.writeFileSync(sibling, 'keep')
  prepareLogFile('linux', {}, home)
  expect(fs.existsSync(legacyFile())).toBe(false)
  expect(fs.readFileSync(other, 'utf8')).toBe('keep')
  expect(fs.readFileSync(sibling, 'utf8')).toBe('keep')
})

test('Linux copies then deletes the old log across filesystems (EXDEV)', () => {
  writeLegacyLog('history\n')
  const crossDevice: LogFs = {
    ...fs,
    renameSync: () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }) },
  }
  expect(prepareLogFile('linux', {}, home, crossDevice).warnings).toEqual([])
  expect(fs.readFileSync(xdgFile(), 'utf8')).toBe('history\n')
  expect(mode(xdgFile())).toBe(0o600)
  expect(fs.existsSync(path.join(home, 'Library'))).toBe(false)
})

test('Windows creates the dir without touching modes or legacy paths', () => {
  const calls: string[] = []
  const spy = new Proxy(fs as unknown as LogFs, {
    get: (target, key: string) => (...args: unknown[]) => {
      calls.push(key)
      if (key === 'mkdirSync') return undefined
      return (target as any)[key](...args)
    },
  })
  const out = prepareLogFile('win32', { LOCALAPPDATA: 'C:\\AppData' }, home, spy)
  expect(out.file).toBe('C:\\AppData/com.keepkey.vault/vault-backend.log')
  expect(calls).toEqual(['mkdirSync'])
})

test('macOS keeps its log where it is (no migration)', () => {
  writeLegacyLog('mac\n')
  const out = prepareLogFile('darwin', {}, home)
  expect(out.file).toBe(legacyFile())
  expect(fs.readFileSync(legacyFile(), 'utf8')).toBe('mac\n')
  expect(mode(legacyDir())).toBe(0o700)
  expect(mode(legacyFile())).toBe(0o600)
})

test('a chmod failure is reported, not thrown, and the log is still usable', () => {
  const noChmod: LogFs = { ...fs, chmodSync: () => { throw Object.assign(new Error('nope'), { code: 'EPERM' }) } }
  const out = prepareLogFile('linux', {}, home, noChmod)
  expect(out.warnings).toEqual(['restrict log dir: EPERM', 'restrict log file: EPERM'])
  fs.appendFileSync(out.file, 'line\n')
  expect(fs.readFileSync(out.file, 'utf8')).toBe('line\n')
})

test('overlapping old and new log paths preserve the current log', () => {
  writeLegacyLog('prior log\n')
  const state = path.join(home, 'Library', 'Application Support')
  const result = prepareLogFile('linux', { XDG_STATE_HOME: state }, home)
  expect(result.file).toBe(legacyFile())
  expect(fs.existsSync(result.file)).toBe(true)
  expect(fs.readFileSync(result.file, 'utf8')).toBe('prior log\n')
  expect(result.warnings).toEqual([])
})

test.skipIf(process.platform === 'win32')('an XDG alias of the same log keeps its contents', () => {
  writeLegacyLog('prior line')
  const alias = path.join(home, 'state-alias')
  fs.symlinkSync(path.join(home, 'Library', 'Application Support'), alias)
  const result = prepareLogFile('linux', { XDG_STATE_HOME: alias }, home)
  expect(fs.readFileSync(result.file, 'utf8')).toBe('prior line')
  expect(result.warnings).toEqual([])
})
