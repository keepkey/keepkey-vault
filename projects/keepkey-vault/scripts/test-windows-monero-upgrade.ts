#!/usr/bin/env bun
/** Exercise the actual Inno installer on the disposable Windows CI host only.
 * The previous tools are inert text fixtures. No wallet or device is used. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { checkReleaseMonero } from './check-release-monero'
import pkg from '../package.json'

// These are the nine installation paths in the released 1.7.10 Windows setup.
export const previousMoneroFiles = [
  'monero-cli.exe',
  'monero-device/LICENSES.txt',
  'monero-device/monero_core_verify.dll',
  'monero-tools/HOST-ADAPTER-LICENSES.txt',
  'monero-tools/LICENSE',
  'monero-tools/monero-host-adapter.exe',
  'monero-tools/monero-tools.json',
  'monero-tools/monero-wallet-rpc.exe',
  'monero-tools/monerod.exe',
]

if (import.meta.main) {
  const { GITHUB_ACTIONS, RUNNER_ENVIRONMENT, RUNNER_TEMP } = process.env
  if (process.platform !== 'win32' || GITHUB_ACTIONS !== 'true' || RUNNER_ENVIRONMENT !== 'github-hosted' || !RUNNER_TEMP) {
    throw new Error('Run this installer test only on a GitHub-hosted Windows runner')
  }
  const installer = resolve(import.meta.dir, '../../../release-windows', `KeepKey-Vault-${pkg.version}-win-x64-setup.exe`)
  const root = mkdtempSync(join(RUNNER_TEMP, 'vault-upgrade-'))
  const app = join(root, 'Resources', 'app')
  const install = () => {
    const result = Bun.spawnSync([installer, '/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${root}`], {
      timeout: 300_000, stdout: 'inherit', stderr: 'inherit',
    })
    if (result.exitCode !== 0 || !existsSync(join(root, 'KeepKeyVault.exe'))) throw new Error(`Installer failed (${result.exitCode})`)
    checkReleaseMonero(root)
  }
  install()
  const unrelated = join(app, 'upgrade-control.txt')
  writeFileSync(unrelated, 'keep', { flag: 'wx' })
  for (const rpcMissing of [false, true]) {
    for (const name of previousMoneroFiles) {
      // Also cover a machine where Defender previously quarantined the RPC.
      if (rpcMissing && name === 'monero-tools/monero-wallet-rpc.exe') continue
      const file = join(app, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'inert 1.7.10 fixture', { flag: 'wx' })
    }
    install()
    if (readFileSync(unrelated, 'utf8') !== 'keep') throw new Error('Upgrade overwrote an unrelated file')
  }
  console.log('Fresh install and both upgrade cases passed (RPC present and already missing).')
}
