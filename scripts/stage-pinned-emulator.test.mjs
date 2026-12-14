import { readFileSync } from 'node:fs'
import { downloadCertifiedEmulator, verifyPinnedLibraries } from './stage-pinned-emulator.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
test('Vault builds fetch only the pinned ZIP and reject a digest mismatch before extraction', () => {
  const pin = { id: 42, digest: 'sha256:' + 'a'.repeat(64) }
  const calls = []
  assert.throws(() => downloadCertifiedEmulator('example/vault', pin, (cmd, args) => {
    calls.push([cmd, ...args])
    return Buffer.from('wrong ZIP')
  }), /ZIP digest mismatch/)
  assert.deepEqual(calls, [['gh', 'api', 'repos/example/vault/actions/artifacts/42/zip']])
  const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  assert.equal(workflow.match(/node scripts\/stage-pinned-emulator\.mjs/g)?.length, 2)
  for (const text of [workflow, ...['stage-pinned-emulator', 'verify-certified-emulator'].map(
    name => readFileSync(new URL(`./${name}.mjs`, import.meta.url), 'utf8'))]) {
    assert.doesNotMatch(text, /refresh-alpha-emulator|alpha-emulator-source|alphaHead|qualifiedAlpha/)
  }
})

test('Vault checks both pinned library hashes and the packaged emulator receipt', () => {
  const files = { 'libkkemu.dylib': Buffer.from('mac'), 'libkkemu.dll': Buffer.from('win') }
  const hashes = Object.fromEntries(Object.entries(files).map(([name, data]) =>
    [name, { sha256: createHash('sha256').update(data).digest('hex') }]))
  const m = { version: '7.17.0', clearSignRoot: 'production', files: hashes }
  const r = { version: m.version, files: hashes, qualification: { clearSignRoot: m.clearSignRoot, pinTests: 'passed' } }
  verifyPinnedLibraries(m, r, files)
  for (const name of Object.keys(files)) {
    assert.throws(() => verifyPinnedLibraries(m, r, { ...files, [name]: Buffer.from('wrong') }), /pinned emulator/)
    assert.throws(() => verifyPinnedLibraries(m, { ...r, files: { ...hashes, [name]: {} } }, files), /pinned emulator/)
  }
  assert.throws(() => verifyPinnedLibraries(m, { ...r, version: '0.0.1' }, files), /receipt/)
  assert.throws(() => verifyPinnedLibraries({ ...m, clearSignRoot: 'test' }, r, files), /receipt/)
})
