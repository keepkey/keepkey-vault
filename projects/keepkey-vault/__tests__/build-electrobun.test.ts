import { expect, test } from 'bun:test'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { devEmulatorCheck } from '../scripts/build-electrobun'
import { assertOsmosisCodec, packageExternal } from '../scripts/external-package-filter'

test('file dependencies include runtime code without Git history, local settings or build logs', () => {
  const root = mkdtempSync(join(tmpdir(), 'keepkey-package-copy-'))
  try {
    const source = join(root, 'source'), output = join(root, 'output')
    const excluded = ['.git/config', 'nested/.git', '.turbo/build.log', 'nested/.env.test', '.npmrc']
    const included = ['dist/index.js', 'nested/.envloader.js', 'lib/tool.node']
    for (const path of [...included, ...excluded]) {
      mkdirSync(dirname(join(source, path)), { recursive: true })
      writeFileSync(join(source, path), 'fixture')
    }
    cpSync(source, output, { recursive: true, dereference: true, filter: packageExternal })
    for (const path of excluded) expect(existsSync(join(output, path))).toBe(false)
    for (const path of included) expect(existsSync(join(output, path))).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the transaction builder ships its Osmosis codec without the website', () => {
  const root = mkdtempSync(join(tmpdir(), 'keepkey-proto-copy-'))
  try {
    const source = join(root, 'source')
    const output = join(root, 'node_modules')
    const dep = '@keepkey/proto-tx-builder/osmosis-frontend'
    const codec = join(dep, 'src/proto/generated/codecimpl.js')
    const image = join(dep, 'public/assets/background.png')
    const other = 'another-dependency/public/index.js'
    for (const file of [codec, image, other]) {
      mkdirSync(dirname(join(source, file)), { recursive: true })
      writeFileSync(join(source, file), 'fixture')
    }
    expect(() => assertOsmosisCodec(output)).toThrow('Missing Osmosis')
    cpSync(source, output, { recursive: true, dereference: true, filter: packageExternal })
    expect(() => assertOsmosisCodec(output)).not.toThrow()
    expect(existsSync(join(output, image))).toBe(false)
    expect(existsSync(join(output, other))).toBe(true)
    writeFileSync(join(output, codec), '')
    expect(() => assertOsmosisCodec(output)).toThrow('Missing Osmosis')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const platform of ['darwin', 'win32'] as const) {
  test(`checks the packaged ${platform} emulator against the selected copy before launch`, () => {
    const root = mkdtempSync(join(tmpdir(), 'keepkey-emulator-copy-'))
    try {
      const filename = platform === 'darwin' ? 'libkkemu.dylib' : 'libkkemu.dll'
      const source = join(root, filename)
      const target = join(root, 'app', 'emulator', filename)
      const env = { ...process.env, KEEPKEY_EMULATOR_SOURCE: source }
      expect(() => devEmulatorCheck(env, platform)).toThrow()
      writeFileSync(source, 'selected emulator')
      const verify = devEmulatorCheck(env, platform)!
      expect(() => verify(root)).toThrow('Missing bundled emulator')
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(source, target)
      verify(root)
      // Neither a stale same-length copy nor replacing the source during
      // packaging should satisfy the check.
      writeFileSync(target, 'outdated emulator')
      copyFileSync(target, source)
      expect(() => verify(root)).toThrow('Bundled emulator differs')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test.skipIf(process.platform === 'win32')('requires fresh app or release outputs with the expected version', () => {
  const repository = mkdtempSync(join(tmpdir(), 'keepkey-build-test-'))
  const root = join(repository, 'projects/keepkey-vault')
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true })
    mkdirSync(join(repository, 'scripts'))
    writeFileSync(join(repository, 'scripts/verify-certified-emulator.mjs'), `if (process.env.KEEPKEY_BUILD_FIXTURE === 'stale-emulator') throw new Error('invalid pinned emulator')`)
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'keepkey-vault', version: '1.6.11' }))
    copyFileSync(join(import.meta.dir, '../scripts/build-electrobun.ts'), join(root, 'scripts/build-electrobun.ts'))
    mkdirSync(join(root, 'src/bun'), { recursive: true })
    copyFileSync(join(import.meta.dir, '../src/bun/alpha-emulator.ts'), join(root, 'src/bun/alpha-emulator.ts'))
    writeFileSync(join(root, 'bin/hutch'), `#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const os = process.platform === 'darwin' ? 'macos' : process.platform
const channel = process.argv[4].split('=')[1]
const prefix = channel + '-' + os + '-' + process.arch
const mode = process.env.KEEPKEY_BUILD_FIXTURE
const write = (path, contents) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents) }
if (mode === 'noop') process.exit(0)
const version = mode === 'wrong-version' ? '1.4.11' : '1.6.11'
if (channel === 'dev') {
  const app = join('_build', prefix, os === 'macos' ? 'keepkey-vault-dev.app/Contents' : 'keepkey-vault-dev')
  write(join(app, 'Resources/version.json'), JSON.stringify({ version, channel, identifier: 'com.keepkey.vault' }))
  write(join(app, 'Resources/app/bun/index.js'), 'fixture backend')
  if (mode === 'with-emulator') write(join(app, 'Resources/app/emulator/libkkemu.dylib'), 'fixture emulator')
  write(join(app, os === 'macos' ? 'MacOS/launcher' : 'bin/launcher'), 'fixture launcher')
} else {
  write(join('artifacts', prefix + '-update.json'), JSON.stringify({ version, hash: 'test', platform: os, arch: process.arch }))
  if (mode !== 'missing-v2') write(join('artifacts', prefix + '-update-v2.json'), JSON.stringify({ version, hash: 'test', platform: os, arch: process.arch }))
  if (mode !== 'missing-archive') {
    write(join('artifacts', prefix + '-keepkey-vault' + (os === 'macos' ? '.app' : '') + '.tar.zst'), 'fixture archive')
  }
}
`, { mode: 0o755 })
    const run = (channel: string, mode: string) => Bun.spawnSync(
      [process.execPath, join(root, 'scripts/build-electrobun.ts'), channel],
      { cwd: root, env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:${process.env.PATH || ''}`,
        KEEPKEY_BUILD_FIXTURE: mode,
        KEEPKEY_EMULATOR_SOURCE: '',
        KEEPKEY_DEV_SKIP_EMULATOR_GATE: '',
      } },
    )
    expect(run('dev', 'valid').exitCode).toBe(0)
    const staleEmulator = run('dev', 'stale-emulator')
    expect(staleEmulator.exitCode).not.toBe(0)
    expect(staleEmulator.stderr.toString()).toContain('Stage the pinned emulator before packaging Vault')
    const stale = run('dev', 'noop')
    expect(stale.exitCode).not.toBe(0)
    expect(stale.stderr.toString()).toContain('did not write a fresh build output')
    const wrong = run('dev', 'wrong-version')
    expect(wrong.exitCode).not.toBe(0)
    expect(wrong.stderr.toString()).toContain('unexpected bundle metadata')
    expect(run('stable', 'valid').exitCode).toBe(0)
    const incomplete = run('stable', 'missing-archive')
    expect(incomplete.exitCode).not.toBe(0)
    expect(incomplete.stderr.toString()).toContain('.tar.zst')
    const noV2 = run('stable', 'missing-v2')
    expect(noV2.exitCode).not.toBe(0)
    expect(noV2.stderr.toString()).toContain('-update-v2.json')
    if (process.platform === 'darwin') {
      mkdirSync(join(root, 'emulator-bundle'))
      writeFileSync(join(root, 'emulator-bundle/libkkemu.dylib'), 'fixture emulator')
      const missing = run('dev', 'valid')
      expect(missing.exitCode).not.toBe(0)
      expect(missing.stderr.toString()).toContain('Missing bundled emulator')
      expect(run('dev', 'with-emulator').exitCode).toBe(0)
    }
  } finally {
    rmSync(repository, { recursive: true, force: true })
  }
})
