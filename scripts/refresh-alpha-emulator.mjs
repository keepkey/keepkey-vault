#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { downloadCertifiedEmulator, stageLibraries } from './stage-pinned-emulator.mjs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alphaHead, qualifiedAlpha, FIRMWARE_REPOSITORY } from './alpha-emulator-source.mjs'

export const REQUIRED_SYMBOLS = ['kkemu_init', 'kkemu_shutdown', 'kkemu_write', 'kkemu_read', 'kkemu_poll', 'kkemu_is_running', 'kkemu_pop_frame', 'kkemu_start', 'kkemu_stop', 'kkemu_lock', 'kkemu_unlock', 'kkemu_trylock']
const sha256 = data => createHash('sha256').update(data).digest('hex')
const LIBRARIES = ['libkkemu.dylib', 'libkkemu.dll']
export const newestArtifacts = artifacts => [...artifacts].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))

export function verifyAlphaReceipt(receipt, files, sha) {
  if (receipt.schema !== 1 || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(receipt.version) || receipt.source?.repository !== FIRMWARE_REPOSITORY ||
      receipt.source?.branch !== 'alpha' || receipt.source?.commit !== sha || !/^[a-f0-9]{40}$/.test(sha) ||
      !Number.isSafeInteger(receipt.source?.runId) || receipt.source.runId <= 0) throw new Error('Artifact does not bind the current fork alpha source')
  const q = receipt.qualification
  if (q?.macosArchitectures?.slice().sort().join(',') !== 'arm64,x86_64' || q.macosMinimum !== '13.0' ||
      q.windowsArchitecture !== 'x86_64' || q.pinTests !== 'passed' || q.clearSignRoot !== 'production' || q.reportedFirmwareVersion !== receipt.version) throw new Error('Incomplete alpha emulator qualification')
  for (const name of LIBRARIES) {
    const data = files[name], expected = receipt.files?.[name]
    if (!Buffer.isBuffer(data) || !expected || data.length !== expected.size || sha256(data) !== expected.sha256) throw new Error(`${name} does not match the certified source receipt`)
    if (!data.includes(Buffer.from('027c1fde75db6c36393e095e0dc5ab9a5bcf1ae9eb92b5d36e212a2bf7f8a6e321', 'hex')) ||
        data.includes(Buffer.from('02de9231b2094433235532fb1932e324a2c7304195e12e610c675cccbbd606dae7', 'hex'))) throw new Error(`${name} has the wrong compiled ClearSign root`)
  }
}

export function bundleManifest(receipt, artifact, run, repository) {
  return { version: receipt.version, clearSignRoot: receipt.qualification.clearSignRoot, source: { repository, runId: run.id, headSha: run.head_sha,
    artifactId: artifact.id, artifactName: artifact.name, artifactDigest: artifact.digest,
    firmwareRepository: receipt.source.repository, firmwareBranch: 'alpha', firmwareSha: receipt.source.commit,
    firmwareRunId: receipt.source.runId, firmwareRunUrl: receipt.source.runUrl,
    macArchive: '', macLibraryPath: 'libkkemu.dylib', windowsLibrary: 'libkkemu.dll' },
    files: { 'libkkemu.dylib': { sha256: receipt.files['libkkemu.dylib'].sha256, architectures: ['arm64', 'x86_64'] },
      'libkkemu.dll': { sha256: receipt.files['libkkemu.dll'].sha256, architecture: 'x86_64' } }, requiredSymbols: REQUIRED_SYMBOLS }
}

export function refreshAlphaEmulator(repository = 'BitHighlander/keepkey-vault') {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid artifact repository')
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const bundle = join(root, 'projects/keepkey-vault/emulator-bundle')
  const api = path => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }))
  const sha = alphaHead()
  qualifiedAlpha(sha)
  const name = `certified-emulator-alpha-${sha}`
  const workflow = api(`repos/${repository}/actions/workflows/build-certified-emulator.yml`)
  const candidates = api(`repos/${repository}/actions/artifacts?name=${name}&per_page=50`).artifacts
  let selected
  for (const artifact of newestArtifacts(candidates ?? [])) {
    if (artifact.expired || artifact.name !== name) continue
    const run = api(`repos/${repository}/actions/runs/${artifact.workflow_run.id}`)
    if (run.status === 'completed' && run.conclusion === 'success' && run.workflow_id === workflow.id && run.head_sha === artifact.workflow_run.head_sha) {
      selected = { artifact, run }; break
    }
  }
  if (!selected) throw new Error(`No qualified default emulator for fork alpha ${sha}. Run Build Certified Emulator Artifact on the current Vault branch first.`)
  const { artifact, run } = selected
  const { receipt, files } = downloadCertifiedEmulator(repository, artifact)
  verifyAlphaReceipt(receipt, files, sha)
  if (alphaHead() !== sha) throw new Error('Fork alpha moved during intake; refresh its new artifact')
  stageLibraries(bundle, files)
  const manifest = bundleManifest(receipt, artifact, run, repository)
  const pendingManifest = join(bundle, `manifest.json.new-${process.pid}`)
  writeFileSync(pendingManifest, JSON.stringify(manifest, null, 2) + '\n')
  renameSync(pendingManifest, join(bundle, 'manifest.json'))
  execFileSync(process.execPath, [join(root, 'scripts/verify-certified-emulator.mjs')], { stdio: 'inherit' })
  console.log(`Default bundled emulator: fork alpha ${sha}; certified artifact ${artifact.id} from run ${run.id}`)
  return manifest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  refreshAlphaEmulator(process.argv[2] || process.env.EMU_ARTIFACT_REPOSITORY || 'BitHighlander/keepkey-vault')
}
