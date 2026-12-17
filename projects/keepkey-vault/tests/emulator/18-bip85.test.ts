import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DYLIB_PATH } from './harness'

test('BIP-85 requires manual clicks on private pages and survives Cancel and close', () => {
  const home = mkdtempSync(join(tmpdir(), 'vault-bip85-'))
  try {
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'bip85-window.ts')], {
      env: { ...process.env, HOME: home, KK_EMU_DYLIB: DYLIB_PATH },
      stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
    })
    if (child.exitCode !== 0) throw new Error(child.stderr.toString().slice(-1500))
    const line = child.stdout.toString().split('\n').find(s => s.startsWith('BIP85_TEST '))
    expect(line).toBeDefined()
    const result = JSON.parse(line!.slice('BIP85_TEST '.length))
    expect(result.stopped).toEqual([1, 2, 2])
    expect(result.counts).toHaveLength(3)
    expect(result.counts.every((n: number) => n > 1)).toBe(true)
    expect(result.tape).toBe(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 65_000)
