import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { checkReleaseMonero } from '../scripts/check-release-monero'
import { previousMoneroFiles } from '../scripts/test-windows-monero-upgrade'

const project = resolve(import.meta.dir, '..')
const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'vault-xmr-'))
  temporary.push(root)
  return root
}
function put(root: string, name: string, text: string) {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
function compiledSettings(target: string, serve = false) {
  const run = Bun.spawnSync([process.execPath, '-e',
    "import { buildDefines, includeMonero } from './scripts/build-flags'; console.log(JSON.stringify([includeMonero,buildDefines(" + serve + ")]))",
  ], { cwd: project, env: { ...process.env, KEEPKEY_BUILD_TARGET: target }, stdout: 'pipe', stderr: 'pipe' })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  return JSON.parse(run.stdout.toString()) as [boolean, Record<string, string>]
}

test('only an explicit development target includes tools, and Vite serve keeps development UI support', () => {
  for (const target of ['stable', 'canary', 'windows-release', 'unknown', '']) {
    expect(compiledSettings(target)).toEqual([false, { __KEEPKEY_MONERO_DEV__: 'false' }])
  }
  expect(compiledSettings('dev')).toEqual([true, { __KEEPKEY_MONERO_DEV__: 'true' }])
  expect(compiledSettings('', true)).toEqual([false, { __KEEPKEY_MONERO_DEV__: 'true' }])
})

for (const target of ['stable', 'dev']) {
  test(target + ' compiles matching chain, signing guide and firmware preview visibility', async () => {
    const root = directory()
    const shared = (file: string) => JSON.stringify(join(project, 'src/shared', file))
    const entry = put(root, 'probe.ts', [
      'import { MONERO_FEATURE } from ' + shared('flags'),
      'import { CHAINS } from ' + shared('chains'),
      'import { SIGNING_REVIEW_FAMILIES } from ' + shared('signing-review-examples'),
      'import { getVersionInfo, firmwareSupportsMonero } from ' + shared('firmware-versions'),
      'import { setMoneroEmulatorEnabled, isMoneroEmulatorEnabled } from ' + shared('../bun/monero-emulator'),
      'setMoneroEmulatorEnabled(true)',
      'const preview = JSON.stringify(getVersionInfo("7.17.0"))',
      'console.log(JSON.stringify({enabled: MONERO_FEATURE, emulator: isMoneroEmulatorEnabled(), xmr: CHAINS.some(c => c.id === "monero"),',
      'guide: SIGNING_REVIEW_FAMILIES.includes("Monero"), preview: /monero|xmr/i.test(preview),',
      'supported: firmwareSupportsMonero("7.17.0"), bitcoin: CHAINS.some(c => c.id === "bitcoin"), zcash: preview.includes("Zcash")}))',
    ].join('\n'))
    const [, define] = compiledSettings(target)
    const build = await Bun.build({ entrypoints: [entry], outdir: root, target: 'bun', define })
    if (!build.success) throw new Error(build.logs.join('\n'))
    // A developer environment or an existing profile cannot change the compiled flag.
    const run = Bun.spawnSync([process.execPath, build.outputs[0].path], {
      env: { ...process.env, NODE_ENV: 'test', KEEPKEY_BUILD_TARGET: 'dev', KEEPKEY_INCLUDE_MONERO_EMULATOR: '1' },
      stdout: 'pipe', stderr: 'pipe',
    })
    if (run.exitCode !== 0) throw new Error(run.stderr.toString())
    const dev = target === 'dev'
    expect(JSON.parse(run.stdout.toString())).toEqual({
      enabled: dev, emulator: dev, xmr: dev, guide: dev, preview: dev, supported: dev, bitcoin: true, zcash: true,
    })
  })
}

test('release gate checks both compiled scripts and rejects leftover tools on every platform', () => {
  const root = directory()
  const backend = 'Resources/app/bun/index.js'
  const ui = 'Resources/app/views/mainview/assets/index.js'
  put(root, backend, 'var MONERO_FEATURE = true;')
  put(root, ui, 'setMoneroEnabled')
  expect(() => checkReleaseMonero(root)).toThrow('backend')
  put(root, backend, 'var MONERO_FEATURE = false;')
  expect(() => checkReleaseMonero(root)).toThrow('UI')
  put(root, ui, 'public')
  put(root, 'Resources/app/zcash-cli', 'unrelated')
  put(root, 'Resources/app/emulator/libkkemu.dylib', 'certified')
  checkReleaseMonero(root)
  for (const name of [
    ...previousMoneroFiles.map(file => 'Resources/app/' + file),
    'Resources/app/monero-cli', 'bin/MONERO-WALLET-RPC.EXE', 'lib/monerod',
    'libs/libmonero_core_verify.so', 'Resources/libmonero_core_verify.dylib',
    'Resources/app/emulator/libkkemu-monero-signing.dylib', 'Resources/app/monero-emulator/manifest.json',
  ]) {
    const stale = put(root, name, 'stale')
    expect(() => checkReleaseMonero(root)).toThrow('Unexpected Monero')
    rmSync(stale)
    if (name.startsWith('Resources/app/monero-') && name.split('/').length === 4) rmdirSync(dirname(stale))
    checkReleaseMonero(root)
  }
})

test('Windows Setup deletes only the nine old application files and their empty directories', () => {
  const source = readFileSync(resolve(project, '../../scripts/installer.iss'), 'utf8')
  const lines = source.split('[InstallDelete]')[1].split('[Files]')[0].split(/\r?\n/).filter(l => l.trim() && !l.startsWith(';'))
  const prefix = '{app}\\Resources\\app\\'
  const files = previousMoneroFiles.map(file => 'Type: files; Name: "' + prefix + file.replaceAll('/', '\\') + '"')
  const dirs = ['monero-tools', 'monero-device'].map(name => 'Type: dirifempty; Name: "' + prefix + name + '"')
  expect(lines.sort()).toEqual([...files, ...dirs].sort())
})
