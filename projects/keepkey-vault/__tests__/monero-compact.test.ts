import { afterEach, expect, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildCompactWorker } from '../scripts/compact-monero-worker'
import { compactWorkerLaunch } from '../src/bun/monero-compact'
import { MONERO_TOOLS_UNAVAILABLE } from '../src/shared/monero-sidecar-error'

const project = join(import.meta.dir, '..')
const roots: string[] = []
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { force: true, recursive: true }) })

async function assemble() {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'compact monero ')))
  roots.push(app)
  const tools = join(app, 'monero-tools'), script = join(app, 'monero-cli.js')
  mkdirSync(tools)
  const { bytes, sha256 } = buildCompactWorker()
  writeFileSync(script, bytes, { mode: 0o644 })
  // Bundle the actual manager as it would run from Resources/app/bun.
  const backend = await Bun.build({
    target: 'bun', entrypoints: [join(project, 'src/bun/monero-sidecar.ts')],
    outdir: join(app, 'bun'), naming: 'index.js',
    define: { __KEEPKEY_COMPACT_WORKER_SHA256__: JSON.stringify(sha256) },
  })
  if (!backend.success) throw new Error(backend.logs.join('\n'))
  const api: typeof import('../src/bun/monero-sidecar') = await import(pathToFileURL(backend.outputs[0].path).href)
  return { app, tools, script, sha256, api }
}

test('one deterministic worker, packaged Bun, isolated paths and no developer fallback', async () => {
  const { app, tools, script, sha256, api } = await assemble()
  const again = buildCompactWorker()
  expect(again.sha256).toBe(sha256)
  const other = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', '-e',
    `import {buildCompactWorker} from ${JSON.stringify(pathToFileURL(join(project,'scripts/compact-monero-worker.ts')).href)}; console.log(buildCompactWorker().sha256)`],
    { cwd: app, stderr: 'inherit', stdout: 'pipe' })
  expect(other.exitCode).toBe(0)
  expect(other.stdout.toString().trim()).toBe(sha256)
  expect(again.bytes.length).toBeLessThan(128 * 1024)
  const launch = compactWorkerLaunch(app, process.execPath, sha256)
  expect(launch.env.MONERO_TOOLS_DIR).toBe(tools)
  expect(Object.keys(launch.env).every(k => ['MONERO_TOOLS_DIR', 'SystemRoot', 'TEMP', 'TMP'].includes(k))).toBe(true)
  expect(launch.cwd).toBe(app)
  expect(launch.cmd).toEqual([process.execPath, process.platform === 'win32' ? '--config=NUL' : '--config=/dev/null',
    '--no-env-file', '--no-install', script])
  expect(api.workerCommand()).toEqual(launch.cmd)
  const version = Bun.spawnSync({ ...launch, cmd: [...launch.cmd, '--version'], timeout: 15000 })
  expect(version.exitCode).toBe(0)
  expect(JSON.parse(version.stdout.toString()).moneroVersion).toBe('0.18.5.4')
  const manager = api.createMoneroSidecarManager()
  try { await expect(manager.start()).rejects.toThrow(MONERO_TOOLS_UNAVAILABLE) }
  finally { manager.stop() }
  writeFileSync(script, 'changed')
  expect(api.isMoneroSidecarAvailable()).toBe(false)
  expect(() => api.workerCommand()).toThrow('verification failed')
  rmSync(script)
  expect(api.isMoneroSidecarAvailable()).toBe(false)
}, 25000)

const platform = process.platform + '-' + process.arch, vendor = join(project, 'monero-cli/vendor', platform)
const ext = process.platform === 'win32' ? '.exe' : ''
const inputs = ['monero-wallet-rpc' + ext, 'monero-host-adapter' + ext, 'monero-tools.json']
test.skipIf(!inputs.every(name => existsSync(join(vendor, name))))('the staged worker verifies local tools before accepting wallet data', async () => {
  const { tools, api } = await assemble()
  for (const name of inputs) copyFileSync(join(vendor, name), join(tools, name))
  const manager = api.createMoneroSidecarManager()
  try {
    await manager.start()
    expect(manager.status()).toMatchObject({ configured: false, sendReady: true, state: 'ready' })
    expect(api.hasMoneroSigningTools()).toBe(true)
  } finally { manager.stop() }
}, 25000)
