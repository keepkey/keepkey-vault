#!/usr/bin/env node
// Vault builds consume the reviewed ZIP by ID and digest. Only an explicit
// emulator update can select new libraries or write the checked-in manifest.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const LIBRARIES = ['libkkemu.dylib', 'libkkemu.dll']
const sha256 = data => createHash('sha256').update(data).digest('hex')

export function downloadCertifiedEmulator(repository, artifact, run = execFileSync) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      !Number.isSafeInteger(artifact.id) || artifact.id <= 0 || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest)) {
    throw new Error('Invalid certified emulator artifact pin')
  }
  const archive = run('gh', ['api', `repos/${repository}/actions/artifacts/${artifact.id}/zip`], { maxBuffer: 64 * 1024 * 1024 })
  if (`sha256:${sha256(archive)}` !== artifact.digest) throw new Error('Certified artifact ZIP digest mismatch')
  const temporary = mkdtempSync(join(tmpdir(), 'keepkey-emulator-'))
  try {
    const zip = join(temporary, 'artifact.zip'); writeFileSync(zip, archive)
    const python = process.platform === 'win32' ? 'python' : 'python3'
    execFileSync(python, ['-c', `import zipfile,pathlib,sys
root=pathlib.Path(sys.argv[2])
names={'libkkemu.dylib','libkkemu.dll','source-receipt.json'}
with zipfile.ZipFile(sys.argv[1]) as z:
 entries=z.infolist()
 if len(entries)!=3 or {i.filename for i in entries}!=names: raise SystemExit('Unexpected certified artifact members')
 for i in entries:
  if i.file_size>32*1024*1024: raise SystemExit('Certified artifact member exceeds size bound')
  (root/i.filename).write_bytes(z.read(i))
`, zip, temporary], { stdio: 'inherit' })
    const receipt = JSON.parse(readFileSync(join(temporary, 'source-receipt.json'), 'utf8'))
    const files = Object.fromEntries(LIBRARIES.map(name => [name, readFileSync(join(temporary, name))]))
    return { receipt, files }
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}

export function stageLibraries(bundle, files) {
  mkdirSync(bundle, { recursive: true })
  for (const name of LIBRARIES) {
    const pending = join(bundle, `${name}.new-${process.pid}`)
    writeFileSync(pending, files[name]); renameSync(pending, join(bundle, name))
  }
}

export function verifyPinnedLibraries(manifest, receipt, files) {
  if (manifest.clearSignRoot !== 'production' || receipt.qualification?.clearSignRoot !== manifest.clearSignRoot ||
      receipt.version !== manifest.version || receipt.qualification?.pinTests !== 'passed') {
    throw new Error('Emulator receipt does not match Vault bundle requirements')
  }
  for (const name of LIBRARIES) {
    const digest = sha256(files[name])
    if (digest !== manifest.files[name]?.sha256 || digest !== receipt.files[name]?.sha256) {
      throw new Error(`${name} does not match the pinned emulator`)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundle = resolve(dirname(fileURLToPath(import.meta.url)), '../projects/keepkey-vault/emulator-bundle')
  const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'))
  const { repository, artifactId, artifactDigest } = manifest.source
  const { receipt, files } = downloadCertifiedEmulator(repository, { id: artifactId, digest: artifactDigest })
  verifyPinnedLibraries(manifest, receipt, files)
  stageLibraries(bundle, files)
  execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'verify-certified-emulator.mjs')], { stdio: 'inherit' })
}
