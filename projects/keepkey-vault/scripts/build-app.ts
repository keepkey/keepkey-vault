#!/usr/bin/env bun
import { resolve } from 'node:path'

// Windows Setup takes an unpacked Electrobun "dev" tree, even for production.
// Select the product target once, before compiling either half of the app.
const target = process.argv[2]
if (!['dev', 'stable', 'canary', 'windows-release'].includes(target)) {
  throw new Error('Expected dev, stable, canary or windows-release')
}
const env = { ...process.env, KEEPKEY_BUILD_TARGET: target }
const run = (...args: string[]) => {
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd: resolve(import.meta.dir, '..'), env, stdout: 'inherit', stderr: 'inherit',
  })
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
}
run('scripts/bundle-backend.ts')
run('run', 'vite', 'build')
run('scripts/collect-externals.ts')
if (target === 'stable' || target === 'canary') run('scripts/build-signed.ts', target)
else run('scripts/build-electrobun.ts', 'dev')
