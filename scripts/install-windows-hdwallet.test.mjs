import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installWindowsHDWallet } from './install-windows-hdwallet.mjs'

const sha = 'a'.repeat(40)
const spec = 'https://github.com/keepkey/device-protocol.git#' + sha
const rc22 = 'MESSAGETYPE_NEARSWAPORDER: 1714, CAPABILITY_UNVERIFIED_TX_CONFIRM: 33, CAPABILITY_NEAR_SWAP_MATCHED: 39'
const messages = rc22 + ', CAPABILITY_DIGIDOLLAR_ADDRESS: 40, CAPABILITY_DIGIDOLLAR_TRANSFER: 41\r\n' +
  'proto.GetAddress.prototype.hasDigidollar = function() {}'
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data) + '\r\n')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'windows hdwallet '))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const hd = join(root, 'modules/hdwallet')
  const protocol = join(root, 'modules/device-protocol')
  const manifest = join(hd, 'packages/hdwallet-keepkey/package.json')
  const lock = join(hd, 'yarn.lock')
  mkdirSync(join(hd, 'packages/hdwallet-keepkey'), { recursive: true })
  mkdirSync(join(protocol, 'lib'), { recursive: true })
  writeJson(join(hd, 'package.json'), { private: true, workspaces: ['packages/*'] })
  writeJson(manifest, { name: '@keepkey/hdwallet-keepkey', version: '1.0.0', dependencies: { '@keepkey/device-protocol': spec } })
  writeFileSync(lock, [
    '# yarn lockfile v1', '', `"@keepkey/device-protocol@${spec}":`, '  version "7.14.1"', `  resolved "${spec}"`, '',
  ].join('\r\n'))
  writeJson(join(protocol, 'package.json'), {
    name: '@keepkey/device-protocol', version: '7.14.1', scripts: { prepare: 'node missing-protoc-plugin.cjs' },
  })
  writeFileSync(join(protocol, 'messages.proto'), '')
  writeFileSync(join(protocol, 'lib/messages_pb.js'), messages)
  writeFileSync(join(protocol, 'lib/messages_pb.d.ts'), 'export {}')
  writeJson(join(protocol, 'lib/proto.json'), {})
  const install = () => installWindowsHDWallet(root, sha, { offline: true })
  return { hd, protocol, manifest, lock, install }
}

test('a frozen Git install uses the staged protocol offline without modifying the pin', t => {
  const { hd, manifest, lock, install } = fixture(t)
  const before = [manifest, lock].map(file => readFileSync(file))
  install()
  const actual = join(hd, 'node_modules/@keepkey/device-protocol/lib/messages_pb.js')
  assert.equal(readFileSync(actual, 'utf8'), messages)
  // Simulate stale files on a repeat build of the same commit.
  writeFileSync(actual, 'stale')
  install()
  assert.equal(readFileSync(actual, 'utf8'), messages)
  assert.deepEqual([manifest, lock].map(file => readFileSync(file)), before)
})

test('missing or stale prebuilt bindings stop installation', t => {
  const { protocol, install } = fixture(t)
  writeFileSync(join(protocol, 'lib/messages_pb.js'), 'CAPABILITY_SOLANA_CERTIFIED_LUT_20: 33,')
  assert.throws(install, /RC22/)
  for (const stale of [
    rc22,
    messages.replace(': 40,', ': 42,'),
    messages.replace(': 41', ': 410'),
    messages.replace('hasDigidollar', 'hasOther'),
  ]) {
    writeFileSync(join(protocol, 'lib/messages_pb.js'), stale)
    assert.throws(install, /DigiDollar/)
  }
  rmSync(join(protocol, 'lib/messages_pb.d.ts'))
  assert.throws(install, /Incomplete or stale/)
})

test('postinstall still runs and changes to any installed binding are rejected', t => {
  const { hd, install } = fixture(t)
  writeJson(join(hd, 'package.json'), {
    private: true, workspaces: ['packages/*'], scripts: { postinstall: 'node change.cjs' },
  })
  writeFileSync(join(hd, 'change.cjs'), "require('fs').writeFileSync('node_modules/@keepkey/device-protocol/lib/proto.json', 'stale')")
  assert.throws(install, /differs from the staged copy: lib\/proto\.json/)
})
