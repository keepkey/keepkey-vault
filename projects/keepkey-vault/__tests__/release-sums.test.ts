// scripts/release-sums.sh rebuilds a release's checksum files from the bytes it
// serves. These tests run it against a fake `gh` that serves a release from a
// temp directory, so nothing reaches GitHub.
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SCRIPT = resolve(import.meta.dir, '../../../scripts/release-sums.sh')

// Serves `assets/` as the release and records uploads in `uploaded/` and deletes in `deleted.log`.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
R="$FAKE_RELEASE"
case "$1 \${2:-}" in
  "api repos/"*)
    case "$*" in
      *'.draft'*) cat "$R/draft" ;;
      *'.assets[]'*) cat "$R/digests" ;;
      *) echo "fake gh: unexpected api call: $*" >&2; exit 2 ;;
    esac ;;
  "release download")
    shift 2; pattern= dir=
    while [ $# -gt 0 ]; do case $1 in --pattern) pattern=$2; shift 2 ;; --dir) dir=$2; shift 2 ;; *) shift ;; esac; done
    mkdir -p "$dir"; cp "$R/assets/$pattern" "$dir/$pattern"
    if [ -n "\${FAKE_GH_PUBLISH:-}" ]; then echo false > "$R/draft"; fi ;;
  "release upload")
    [ -n "\${FAKE_GH_FAIL_UPLOAD:-}" ] && { echo "fake gh: upload failed" >&2; exit 1; }
    shift 2; mkdir -p "$R/uploaded"
    for a in "$@"; do [ -f "$a" ] && cp "$a" "$R/uploaded/"; done; true ;;
  "release delete-asset")
    echo "$4" >> "$R/deleted.log" ;;
  *) echo "fake gh: unexpected call: $*" >&2; exit 2 ;;
esac
`

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function release(files: Record<string, string>, opts: { draft?: boolean, digestOverride?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-sums-'))
  dirs.push(root)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), FAKE_GH)
  chmodSync(join(bin, 'gh'), 0o755)
  const rel = join(root, 'release')
  mkdirSync(join(rel, 'assets'), { recursive: true })
  const digests: string[] = []
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(rel, 'assets', name), body)
    digests.push(`${opts.digestOverride?.[name] ?? sha(body)}  ${name}`)
  }
  writeFileSync(join(rel, 'digests'), digests.join('\n') + '\n')
  writeFileSync(join(rel, 'draft'), (opts.draft ?? true) ? 'true\n' : 'false\n')
  const run = (env: Record<string, string> = {}) => Bun.spawnSync(['bash', SCRIPT, 'v9.9.9', 'example/repo'], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_RELEASE: rel, ...env },
    stdout: 'pipe', stderr: 'pipe',
  })
  const uploaded = (name: string) => readFileSync(join(rel, 'uploaded', name), 'utf8')
  const has = (name: string) => existsSync(join(rel, 'uploaded', name))
  const deleted = () => existsSync(join(rel, 'deleted.log')) ? readFileSync(join(rel, 'deleted.log'), 'utf8').trim().split('\n') : []
  return { run, uploaded, has, deleted }
}

const BINARIES = {
  'KeepKey-Vault-9.9.9-arm64.dmg': 'mac arm',
  'KeepKey-Vault-9.9.9-x86_64.dmg': 'mac intel',
  'stable-macos-arm64-keepkey-vault.app.tar.zst': 'mac arm update',
  'stable-macos-arm64-update.json': '{}',
  'stable-macos-arm64-update-v2.json': '{}',
  'KeepKey-Vault-x86_64.AppImage': 'linux appimage rebuilt',
  'keepkey-vault_9.9.9_amd64.deb': 'linux deb rebuilt',
  'linux-x64-keepkey-vault-Setup.tar.gz': 'linux setup rebuilt',
  'stable-linux-x64-keepkey-vault.tar.zst': 'linux update rebuilt',
  'KeepKey-Vault-9.9.9-win-x64-setup.exe': 'windows',
  'stable-linux-x64-update.json': '{}',
}
const line = (name: keyof typeof BINARIES) => `${sha(BINARIES[name])}  ${name}`

describe('release-sums.sh rebuilds every checksum file from the release bytes (KEEPKEY-265)', () => {
  test('an unsigned Intel build input cannot become a release checksum', () => {
    const r = release({
      'stable-macos-x64-keepkey-vault.app.tar.zst': 'raw Intel input',
      'KeepKey-Vault-9.9.9-arm64.dmg': 'other architecture',
      'KeepKey-Vault-9.9.8-x86_64.dmg': 'other version',
      'SHA256SUMS-macos.txt': 'old',
    })
    for (const env of [{}, { DRY_RUN: '1' }, { ACCEPT_CHANGED: 'macos' }]) {
      const result = r.run(env)
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout.toString()).toContain('KeepKey-Vault-9.9.9-x86_64.dmg')
    }
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])
  })

  test('an Intel-only Mac upload requires both update manifests', () => {
    const files = {
      'stable-macos-x64-keepkey-vault.app.tar.zst': 'Intel update',
      'KeepKey-Vault-9.9.9-x86_64.dmg': 'Intel DMG',
      'stable-macos-x64-update.json': '{}',
    }
    const partial = release(files)
    const result = partial.run()
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout.toString()).toContain('stable-macos-x64-update-v2.json')
    expect(partial.has('SHA256SUMS.txt')).toBe(false)
    const ready = release({ ...files, 'stable-macos-x64-update-v2.json': '{}' })
    expect(ready.run().exitCode).toBe(0)
    expect(ready.uploaded('SHA256SUMS-macos.txt').trim().split('\n')).toHaveLength(2)
  })

  test('publishing the draft during verification stops checksum uploads and deletes', () => {
    const r = release({ ...BINARIES, 'SHA256SUMS-linux-arm64.txt': 'old' })
    const result = r.run({ FAKE_GH_PUBLISH: '1' })
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout.toString()).toContain('no longer a draft')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])
  })

  test('a stale per-platform file is rebuilt and an orphaned one is deleted', () => {
    const r = release({
      ...BINARIES,
      // Written before the Linux build was redone: every hash is from older bytes.
      'SHA256SUMS-linux-x64.txt': `${sha('old appimage')}  KeepKey-Vault-x86_64.AppImage\n`,
      // As build-windows-production.ps1 writes it: BOM and CRLF.
      'SHA256SUMS-windows.txt': `\uFEFF${sha('windows')}  KeepKey-Vault-9.9.9-win-x64-setup.exe\r\n`,
      'SHA256SUMS-linux-arm64.txt': `${sha('gone')}  KeepKey-Vault-arm64.AppImage\n`,
    })
    // The Linux file lists older bytes: refused until the rebuild is acknowledged.
    const refused = r.run()
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stdout.toString()).toContain('ACCEPT_CHANGED="linux-x64" make release-sums VERSION=9.9.9')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])

    // Accepting another platform is not enough.
    expect(r.run({ ACCEPT_CHANGED: 'windows' }).exitCode).not.toBe(0)
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    const out = r.run({ ACCEPT_CHANGED: 'linux-x64' })
    expect(out.exitCode).toBe(0)

    expect(r.uploaded('SHA256SUMS-linux-x64.txt').trim().split('\n').sort()).toEqual([
      line('KeepKey-Vault-x86_64.AppImage'), line('keepkey-vault_9.9.9_amd64.deb'),
      line('linux-x64-keepkey-vault-Setup.tar.gz'), line('stable-linux-x64-keepkey-vault.tar.zst'),
    ].sort())
    expect(r.uploaded('SHA256SUMS-macos.txt').trim().split('\n').sort()).toEqual([
      line('KeepKey-Vault-9.9.9-arm64.dmg'), line('KeepKey-Vault-9.9.9-x86_64.dmg'),
      line('stable-macos-arm64-keepkey-vault.app.tar.zst'),
    ].sort())
    expect(r.uploaded('SHA256SUMS-windows.txt')).toBe(`${line('KeepKey-Vault-9.9.9-win-x64-setup.exe')}\n`)
    // The combined file lists every shippable file once; update manifests are metadata.
    const combined = r.uploaded('SHA256SUMS.txt').trim().split('\n')
    expect(combined).toHaveLength(8)
    expect(combined.some(l => l.endsWith('update.json'))).toBe(false)

    expect(r.deleted()).toEqual(['SHA256SUMS-linux-arm64.txt'])
    // The replaced lines are named; the BOM-only difference in the Windows file is not a change.
    const text = out.stdout.toString()
    expect(text).toContain(`CHANGED SHA256SUMS-linux-x64.txt: KeepKey-Vault-x86_64.AppImage now hashes to ${sha(BINARIES['KeepKey-Vault-x86_64.AppImage'])} (was ${sha('old appimage')})`)
    expect(text).not.toContain('CHANGED SHA256SUMS-windows.txt')
  })

  test('a file that is no longer listed is reported but does not stop the run', () => {
    const r = release({ ...BINARIES, 'SHA256SUMS-macos.txt': `${sha('x')}  KeepKey-Vault-9.9.9-old.dmg\n` })
    const out = r.run()
    expect(out.exitCode).toBe(0)
    expect(out.stdout.toString()).toContain('DROPPED SHA256SUMS-macos.txt: KeepKey-Vault-9.9.9-old.dmg is no longer listed')
    expect(r.has('SHA256SUMS-macos.txt')).toBe(true)
  })

  test('the Windows record from the signing machine is kept honest: a swapped installer stops the run', () => {
    // Same BOM/CRLF file the Windows build writes, for the bytes that machine signed.
    const record = { 'SHA256SUMS-windows.txt': `\uFEFF${sha('windows')}  KeepKey-Vault-9.9.9-win-x64-setup.exe\r\n` }
    const same = release({ ...BINARIES, ...record })
    const ok = same.run()
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout.toString()).not.toContain('SHA256SUMS-windows.txt:')

    const swapped = release({ ...BINARIES, 'KeepKey-Vault-9.9.9-win-x64-setup.exe': 'other bytes', ...record })
    const out = swapped.run()
    expect(out.exitCode).not.toBe(0)
    expect(out.stdout.toString()).toContain(`CHANGED SHA256SUMS-windows.txt: KeepKey-Vault-9.9.9-win-x64-setup.exe now hashes to ${sha('other bytes')} (was ${sha('windows')})`)
    expect(swapped.has('SHA256SUMS.txt')).toBe(false)
    expect(swapped.has('SHA256SUMS-windows.txt')).toBe(false)
  })

  test('a shippable file two platforms claim stops the run', () => {
    const r = release({ ...BINARIES, 'stable-macos-x64-tool.exe': 'ambiguous' })
    const out = r.run()
    expect(out.exitCode).not.toBe(0)
    expect(out.stdout.toString()).toContain('stable-macos-x64-tool.exe matches 2 platform checksum files')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
  })

  test('a failed upload deletes nothing', () => {
    const r = release({ ...BINARIES, 'SHA256SUMS-linux-arm64.txt': 'x' })
    expect(r.run({ FAKE_GH_FAIL_UPLOAD: '1' }).exitCode).not.toBe(0)
    expect(r.deleted()).toEqual([])
  })

  test('a platform with no files gets no checksum file, and its old one is deleted', () => {
    const { 'KeepKey-Vault-9.9.9-win-x64-setup.exe': _, ...noWindows } = BINARIES
    const r = release({ ...noWindows, 'SHA256SUMS-windows.txt': `${sha('windows')}  KeepKey-Vault-9.9.9-win-x64-setup.exe\n` })
    expect(r.run().exitCode).toBe(0)
    expect(r.has('SHA256SUMS-windows.txt')).toBe(false)
    expect(r.deleted()).toEqual(['SHA256SUMS-windows.txt'])
  })

  test('a shippable file no platform claims stops the run before anything is uploaded', () => {
    const r = release({ ...BINARIES, 'KeepKey-Vault-arm64.AppImage': 'linux arm' })
    const out = r.run()
    expect(out.exitCode).not.toBe(0)
    expect(out.stdout.toString()).toContain('KeepKey-Vault-arm64.AppImage matches 0 platform checksum files')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])
  })

  test('bytes that differ from GitHub\'s digest stop the run before anything is uploaded or deleted', () => {
    const r = release({ ...BINARIES, 'SHA256SUMS-linux-arm64.txt': 'x' }, { digestOverride: { 'keepkey-vault_9.9.9_amd64.deb': sha('other') } })
    const out = r.run()
    expect(out.exitCode).not.toBe(0)
    expect(out.stdout.toString()).toContain('MISMATCH: keepkey-vault_9.9.9_amd64.deb')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])
  })

  test('DRY_RUN prints every file and the deletes, and changes nothing', () => {
    const r = release({ ...BINARIES, 'SHA256SUMS-linux-arm64.txt': 'x' })
    const out = r.run({ DRY_RUN: '1' })
    expect(out.exitCode).toBe(0)
    const text = out.stdout.toString()
    for (const f of ['SHA256SUMS.txt', 'SHA256SUMS-macos.txt', 'SHA256SUMS-linux-x64.txt', 'SHA256SUMS-windows.txt']) expect(text).toContain(`== ${f}`)
    expect(text).toContain('== would delete SHA256SUMS-linux-arm64.txt')
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    expect(r.deleted()).toEqual([])
  })

  test('a published release is refused unless ALLOW_PUBLISHED is set', () => {
    const r = release(BINARIES, { draft: false })
    expect(r.run().exitCode).not.toBe(0)
    expect(r.has('SHA256SUMS.txt')).toBe(false)
    // No per-platform file exists yet: nothing to delete must not stop the run.
    expect(r.run({ ALLOW_PUBLISHED: '1' }).exitCode).toBe(0)
    expect(r.has('SHA256SUMS-linux-x64.txt')).toBe(true)
  })
})

test.each(['', '1234', 'z'.repeat(64)])('missing or malformed digest %s stops all uploads and deletions', (digest) => {
  const rel = release({
    'Vault.dmg': 'mac',
    'Vault.exe': 'win',
    'SHA256SUMS-windows.txt': sha('win') + '  Vault.exe\n',
  }, { digestOverride: { 'Vault.exe': digest } })
  const result = rel.run()
  expect({ success: result.exitCode === 0, uploaded: rel.has('SHA256SUMS.txt'), deleted: rel.deleted() })
    .toEqual({ success: false, uploaded: false, deleted: [] })
})
