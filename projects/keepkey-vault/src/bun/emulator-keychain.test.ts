import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A stand-in for macOS `security` on a PATH of its own. The real Keychain is never asked.
const SECURITY = `#!/bin/sh
case "$1" in
  find-generic-password) [ -n "$FAIL" ] && exit "$FAIL"; [ -n "$SLOW" ] && exec sleep 20; [ -f "$KEYFILE" ] || exit 44; cat "$KEYFILE";;
  add-generic-password) shift; while [ $# -gt 0 ]; do case "$1" in -w) k="$2"; shift;; -U) u=1;; esac; shift; done
    if [ "$DENY_WRITE" = 1 ]; then echo "refused write $k" >&2; exit 51; fi
    [ -f "$KEYFILE" ] && [ -z "$u" ] && exit 45; printf %s "$k" > "$KEYFILE";;
esac`

test.if(process.platform === 'darwin')('a Keychain that fails or is slow never costs the key of the saved wallets', () => {
  const home = mkdtempSync(join(tmpdir(), 'kk-key-')), KEYFILE = join(home, 'key')
  try {
    writeFileSync(join(home, 'security'), SECURITY); chmodSync(join(home, 'security'), 0o755)
    const run = (env: Record<string, string> = {}) =>
      Bun.spawnSync([process.execPath, '-e', `const k = await import(${JSON.stringify(join(import.meta.dir, 'emulator-keychain.ts'))})
        let key = ''; try { key = k.getOrCreateKey().toString('hex') } catch (error) { console.error(error.message) }
        console.log(JSON.stringify({ key, paired: k.hasKeychainKey() }))`],
      { env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, KEYFILE, ...env } })
    const ask = (env?: Record<string, string>) => JSON.parse(run(env).stdout.toString().trim().split('\n').at(-1)!)
    const denied = run({ DENY_WRITE: '1' })
    expect(denied.exitCode).toBe(0)
    // Check a boolean first so a regression can't print the generated key in the test log.
    const output = denied.stdout.toString() + denied.stderr.toString()
    expect(/[0-9a-f]{64}|add-generic-password|refused write/i.test(output)).toBe(false)
    expect(output).toContain('Cannot store the new emulator key in the macOS Keychain')
    expect(JSON.parse(denied.stdout.toString().trim().split('\n').at(-1)!)).toEqual({ key: '', paired: false })
    expect(existsSync(KEYFILE)).toBe(false)
    const first = ask()
    expect(first.key).toMatch(/^[0-9a-f]{64}$/)
    expect(ask()).toEqual({ key: first.key, paired: true })
    for (const broken of [{ FAIL: '36' }, { FAIL: '51' }, { SLOW: '1' }] as Record<string, string>[]) {
      expect(ask(broken)).toEqual({ key: '', paired: true })
      expect(readFileSync(KEYFILE, 'utf8')).toBe(first.key)
    }
    expect(ask()).toEqual({ key: first.key, paired: true })
    writeFileSync(KEYFILE, 'abcd') // damaged: say so, never replace it
    expect(ask().key).toBe('')
    expect(readFileSync(KEYFILE, 'utf8')).toBe('abcd')
    rmSync(KEYFILE); expect(ask({ FAIL: '36' }).key).toBe(''); expect(existsSync(KEYFILE)).toBe(false)
  } finally { rmSync(home, { recursive: true, force: true }) }
}, 60_000)
