#!/usr/bin/env node
// The upstream release branch remains canonical until firmware is upstreamed.
// Require an immutable snapshot of its live head in both dependency graphs.
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const upstream = 'https://github.com/keepkey/device-protocol'
const branch = 'up/release-protocol'
const manifest = 'packages/hdwallet-keepkey/package.json'
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

// Windows stages a prebuilt copy of these bindings before Yarn can run. Check
// the same committed dependency and lockfile format on both build paths.
export function verifyHDWalletProtocol(root, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected the full device-protocol commit SHA')
  const spec = `${upstream}.git#${sha}`
  const hdwallet = join(root, 'modules/hdwallet')
  if (readJson(join(hdwallet, manifest)).dependencies?.['@keepkey/device-protocol'] !== spec) {
    throw new Error(`HDWallet must pin @keepkey/device-protocol to ${spec}`)
  }

  // Yarn v1 writes one unindented selector per entry. Reject extra selectors
  // and check the resolved source inside this entry, never in another stanza.
  const lock = readFileSync(join(hdwallet, 'yarn.lock'), 'utf8')
  const entries = lock.split(/\r?\n(?=\S)/)
    .filter(entry => /^(?!#).*@(?:keepkey|bithighlander)\/device-protocol@/.test(entry))
  const lines = entries[0]?.split(/\r?\n/) ?? []
  const { version } = readJson(join(root, 'modules/device-protocol/package.json'))
  const versions = lines.filter(line => /^\s+version\b/.test(line))
  const sources = lines.filter(line => /^\s+resolved\b/.test(line))
  if (entries.length !== 1 || lines[0] !== `"@keepkey/device-protocol@${spec}":` ||
      sources.length !== 1 || sources[0] !== `  resolved "${spec}"` ||
      !version || versions.length !== 1 || versions[0] !== `  version "${version}"`) {
    throw new Error(`HDWallet yarn.lock must resolve only ${spec} (version ${version})`)
  }
}

function preflight() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  const setting = key => git('config', '--file', '.gitmodules', '--get-all', `submodule.modules/device-protocol.${key}`)
  if (setting('url') !== upstream || setting('branch') !== branch) {
    throw new Error(`.gitmodules must point device-protocol to ${upstream} on ${branch}`)
  }
  const ref = `refs/heads/${branch}`
  const advertised = git('ls-remote', '--exit-code', '--refs', upstream, ref)
  const sha = advertised.split('\t')[0]
  if (!/^[a-f0-9]{40}$/.test(sha) || advertised !== `${sha}\t${ref}`) {
    throw new Error(`Cannot verify the head of ${upstream} ${branch}`)
  }
  if (git('ls-tree', 'HEAD', 'modules/device-protocol') !== `160000 commit ${sha}\tmodules/device-protocol` ||
      git('-C', 'modules/device-protocol', 'rev-parse', 'HEAD') !== sha) {
    throw new Error(`Vault's device-protocol gitlink and checkout must match ${branch} HEAD ${sha}`)
  }
  verifyHDWalletProtocol(process.cwd(), sha)
  git('diff', '--quiet', 'HEAD', '--', '.gitmodules')
  git('-C', 'modules/hdwallet', 'diff', '--quiet', 'HEAD', '--', manifest, 'yarn.lock')
  console.log(`   ✅ Vault and HDWallet pin ${branch} HEAD ${sha}`)
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    preflight()
  } catch (error) {
    console.error(`   ❌ modules/device-protocol: ${error.message}`)
    process.exitCode = 1
  }
}
