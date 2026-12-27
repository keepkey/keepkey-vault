#!/usr/bin/env bun
/** Verify the real packaged worker can locate its bundled tools, without wallets or network. */
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { createMoneroSidecarManager } from '../src/bun/monero-sidecar'
import { compactWorkerLaunch } from '../src/bun/monero-compact'
import { buildCompactWorker } from '../scripts/compact-monero-worker'
import { moneroBundleLayout } from '../scripts/monero-release-assets'

const argument = process.argv.find(value => value.startsWith('--app-dir='))?.slice(10)
if (!argument) throw new Error('Pass --app-dir=/path/to/app/resources/app')
const app = resolve(argument)
const { worker, bun } = moneroBundleLayout(app, `${process.platform}-${process.arch}`)
const compact = process.argv.includes('--compact')
if (!compact && !existsSync(worker)) throw new Error('Packaged Monero worker is missing')
const env = { ...process.env }
delete env.MONERO_TOOLS_DIR
delete env.MONERO_CLI_BIN
const launch = compact ? compactWorkerLaunch(app, bun, buildCompactWorker().sha256) : { cmd: [worker], env }
let child: ReturnType<typeof Bun.spawn> | null = null
const manager = createMoneroSidecarManager({ spawn: () => {
  const process = Bun.spawn({ ...launch, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  child = process
  return process
} })
try {
  await manager.start()
  const status = manager.status()
  if (status.state !== 'ready' || status.configured || status.binaryVersion !== '0.18.5.4') throw new Error('Packaged sidecar did not report an unconfigured ready state')
  if (compact && !status.sendReady) throw new Error('Compact worker did not verify its packaged decoder')
  console.log(JSON.stringify({ packagedSidecarReady: true, toolsOverrideUsed: false, compact, walletConfigured: false, version: status.binaryVersion }))
} finally {
  manager.stop()
  if (child) await (child as ReturnType<typeof Bun.spawn>).exited
}
