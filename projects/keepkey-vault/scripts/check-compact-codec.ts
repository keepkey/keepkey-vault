#!/usr/bin/env bun
/** Verify the JS dependency tree in the final short-path stage with its packaged Bun. */
import { existsSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function checkCompactCodec(app: string, bun: string) {
  const frontend = join(app, 'node_modules/@keepkey/proto-tx-builder/osmosis-frontend')
  if (existsSync(join(frontend, 'public')) ||
      !lstatSync(join(frontend, 'src/proto/generated/codecimpl.js'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Compact staging must keep the Osmosis codec and omit the website')
  }
  const code = `
    const { cosmos } = require('./node_modules/@keepkey/proto-tx-builder/dist/proto/index.js')
    const Coin = cosmos.base.v1beta1.Coin
    const item = Coin.create({ denom: 'uosmo', amount: '18446744073709551615' })
    const decoded = Coin.decode(Coin.encode(item).finish())
    if (decoded.denom !== item.denom || decoded.amount !== item.amount) throw new Error('Coin mismatch')
    console.log('ok')
  `
  const windows = process.platform === 'win32'
  const result = Bun.spawnSync([bun, windows ? '--config=NUL' : '--config=/dev/null', '--no-env-file', '--no-install', '-e', code], {
    cwd: app, env: windows && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
    stdout: 'pipe', stderr: 'ignore', timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 4096,
  })
  if (result.exitCode !== 0 || result.stdout.toString().trim() !== 'ok') {
    throw new Error('The packaged transaction builder failed the Osmosis coin round trip')
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Pass the staged Resources/app directory')
  const app = resolve(process.argv[2])
  checkCompactCodec(app, join(app, '../../bin/bun.exe'))
}
