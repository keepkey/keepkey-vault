import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import pkg from '../package.json'
import { ALPHA_FILE, assertAlphaEmulator } from '../src/bun/alpha-emulator'

const project = join(import.meta.dir, '..')

// A fresh launcher and backend can still silently fall back to an old user
// library if the copy step drops the emulator. Same-version builds can differ
// in whether they draw the PIN matrix. Snapshot the selected bytes before Hutch.
export function devEmulatorCheck(env = process.env, platform = process.platform) {
  const filename = platform === 'darwin' ? 'libkkemu.dylib' : platform === 'win32' ? 'libkkemu.dll' : null
  if (!filename) return
  const alpha = env.KEEPKEY_INCLUDE_ALPHA_EMULATOR === '1'
  if (alpha) {
    if (platform !== 'darwin' || process.arch !== 'arm64') throw new Error('The 1Click emulator requires macOS arm64')
    assertAlphaEmulator(join(project, 'emulator-bundle', 'alpha', ALPHA_FILE))
  }
  const source = resolve(project, env.KEEPKEY_EMULATOR_SOURCE || join('emulator-bundle', filename))
  const staged = env.KEEPKEY_EMULATOR_SOURCE || existsSync(source) ? readFileSync(source) : null
  return (resources: string) => {
    if (alpha) {
      assertAlphaEmulator(join(resources, 'app', 'emulator', 'alpha', ALPHA_FILE))
      const worker = join(resources, 'app', 'emulator', 'alpha', 'runner.js')
      if (!readFileSync(worker).equals(readFileSync(join(project, '_build', '_alpha-review', 'runner.js')))) {
        throw new Error('Alpha review worker differs from the staged bundle')
      }
    }
    const target = join(resources, 'app', 'emulator', filename)
    const file = lstatSync(target, { throwIfNoEntry: false })
    if (!staged && !file) return // Emulator-free local development.
    if (!staged) throw new Error(`Unexpected unstaged emulator in dev app: ${target}`)
    if (!file?.isFile() || !file.size) throw new Error(`Missing bundled emulator in dev app: ${target}`)
    if (!staged.equals(readFileSync(target))) throw new Error(`Bundled emulator differs from ${source}: ${target}`)
  }
}

export function buildElectrobun(channel: string, env = process.env) {
  const development = channel === 'dev' && env.KEEPKEY_BUILD_TARGET !== 'windows-release'
  if (!development && env.KEEPKEY_INCLUDE_ALPHA_EMULATOR === '1') {
    throw new Error('The 1Click alpha emulator is only available in dev packages')
  }
  if (!['dev', 'canary', 'stable'].includes(channel)) {
    throw new Error(`Unknown Electrobun build channel: ${channel}`)
  }
  // Local dev only, opt-in: allow development without a staged emulator.
  const skipEmulatorGate = development && env.KEEPKEY_DEV_SKIP_EMULATOR_GATE === '1'
  const emulator = skipEmulatorGate ? { exitCode: 0 } : Bun.spawnSync(['node', join(project, '../../scripts/verify-certified-emulator.mjs')], {
    cwd: project, env, stdout: 'inherit', stderr: 'inherit',
  })
  if (emulator.exitCode !== 0) throw new Error('Stage the pinned emulator before packaging Vault: make stage-pinned-emulator')

  const os = process.platform === 'darwin' ? 'macos'
    : process.platform === 'win32' ? 'win' : process.platform
  const arch = os === 'win' ? 'x64' : process.arch
  const name = channel === 'stable' ? pkg.name : `${pkg.name}-${channel}`
  const prefix = `${channel}-${os}-${arch}`
  const bundleName = os === 'macos' ? `${name}.app` : name
  const bundle = join(project, '_build', prefix, bundleName)
  const app = os === 'macos' ? join(bundle, 'Contents') : bundle
  const resources = join(app, 'Resources')
  // Electrobun replaces the release app directory with a compressed archive.
  // 2.x clients read -update-v2.json first; it pins the archive's tar bytes.
  const outputs = channel === 'dev' ? [join(resources, 'version.json')] : [
    join(project, 'artifacts', `${prefix}-update.json`),
    join(project, 'artifacts', `${prefix}-${bundleName}.tar.zst`),
    join(project, 'artifacts', `${prefix}-update-v2.json`),
  ]
  const before = outputs.map(path => statSync(path, { bigint: true, throwIfNoEntry: false }))
  if (env.KEEPKEY_INCLUDE_ALPHA_EMULATOR === '1') {
    const result = Bun.spawnSync([process.execPath, 'build', 'scripts/alpha-review/runner.ts', '--target=bun',
      '--external', 'google-protobuf', '--external', 'node-hid', '--external', 'usb',
      '--outfile', '_build/_alpha-review/runner.js'], { cwd: project, env, stdout: 'inherit', stderr: 'inherit' })
    if (result.exitCode !== 0) throw new Error('Alpha review worker build failed')
  }
  const checkEmulator = channel === 'dev' ? devEmulatorCheck(env) : undefined

  const build = Bun.spawnSync(['hutch', 'electrobun', 'build', `--env=${channel}`], {
    cwd: project, env, stdout: 'inherit', stderr: 'inherit',
  })
  if (build.exitCode !== 0) process.exit(build.exitCode ?? 1)

  for (const [index, path] of outputs.entries()) {
    const after = statSync(path, { bigint: true, throwIfNoEntry: false })
    const previous = before[index]
    if (!after?.isFile() || after.size === 0n ||
      (previous && previous.ino === after.ino && previous.mtimeNs === after.mtimeNs && previous.ctimeNs === after.ctimeNs)) {
      throw new Error(`Electrobun did not write a fresh build output: ${path}`)
    }
  }
  const versionPath = outputs[0]
  const metadata = JSON.parse(readFileSync(versionPath, 'utf8'))
  const expectedIdentity = channel === 'dev'
    ? metadata.channel === channel && metadata.identifier === 'com.keepkey.vault'
    : metadata.platform === os && metadata.arch === arch && typeof metadata.hash === 'string' && metadata.hash.length > 0
  if (metadata.version !== pkg.version || !expectedIdentity) {
    throw new Error(`Electrobun built unexpected bundle metadata at ${versionPath}. Expected KeepKey Vault ${pkg.version} (${channel}).`)
  }
  if (channel === 'dev') {
    const launcher = os === 'macos' ? 'MacOS/launcher' : os === 'win' ? 'bin/launcher.exe' : 'bin/launcher'
    for (const path of [join(app, launcher), join(resources, 'app', 'bun', 'index.js')]) {
      const file = statSync(path, { throwIfNoEntry: false })
      if (!file?.isFile() || file.size === 0) throw new Error(`Electrobun build is missing ${path}`)
    }
    checkEmulator?.(resources)
  }
  console.log(`[build] Verified fresh KeepKey Vault ${pkg.version} (${channel}) at ${versionPath}`)
}

if (import.meta.main) buildElectrobun(process.argv[2] || 'dev')
