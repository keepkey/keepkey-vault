#!/usr/bin/env node
// The HDWallet install on every platform. Building the Git dependency inside Yarn
// makes pbjs download its CLI packages without a lock, and Windows protoc cannot run
// the TypeScript plugin there. Give Yarn Classic the prebuilt Git package via its
// offline mirror while keeping the real manifest and frozen lockfile. Third-party
// lifecycle scripts stay off. HDWallet's own postinstall applies its patches.
import { execFileSync, execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { verifyHDWalletProtocol } from './preflight-protocol.mjs'

function bindings(directory) {
  return readdirSync(join(directory, 'lib'), { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.'))
    .map(entry => {
      if (!entry.isFile()) throw new Error('Unexpected entry in device-protocol/lib: ' + entry.name)
      return 'lib/' + entry.name
    }).sort()
}

export function installWindowsHDWallet(root, sha, { offline = false } = {}) {
  verifyHDWalletProtocol(root, sha)
  const source = join(root, 'modules/device-protocol')
  const hdwallet = join(root, 'modules/hdwallet')
  const files = bindings(source)
  const expected = ['lib/proto.json']
  for (const proto of readdirSync(source).filter(name => name.endsWith('.proto'))) {
    const prefix = 'lib/' + proto.slice(0, -6) + '_pb'
    expected.push(prefix + '.js', prefix + '.d.ts')
  }
  if (!isDeepStrictEqual(files, expected.sort())) throw new Error('Incomplete or stale device-protocol/lib. Stage a fresh build from the pinned source.')
  const messages = readFileSync(join(source, 'lib/messages_pb.js'), 'utf8')
  if (!messages.includes('CAPABILITY_UNVERIFIED_TX_CONFIRM: 33,') ||
      !/\bCAPABILITY_NEAR_SWAP_MATCHED: 39\b/.test(messages) ||
      !messages.includes('MESSAGETYPE_NEARSWAPORDER: 1714,')) {
    throw new Error('The staged device-protocol bindings lack the RC22 capabilities or message IDs.')
  }
  if (!messages.includes('CAPABILITY_DIGIDOLLAR_ADDRESS: 40,') ||
      !/\bCAPABILITY_DIGIDOLLAR_TRANSFER: 41\b/.test(messages) ||
      !messages.includes('proto.GetAddress.prototype.hasDigidollar = function()')) {
    throw new Error('The staged device-protocol bindings lack the pinned DigiDollar capabilities or GetAddress accessor.')
  }

  // Git dependencies in Yarn 1 use <repository basename>-<commit> in the
  // mirror. Use a private cache so a previous build cannot supply stale files.
  const mirror = mkdtempSync(join(tmpdir(), 'kk-dp-'))
  try {
    // Without COPYFILE_DISABLE, macOS tar adds a ._ file next to every file.
    const archive = execFileSync('tar', ['-cf', '-', 'package.json', ...files],
      { cwd: source, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, COPYFILE_DISABLE: '1' } })
    writeFileSync(join(mirror, 'device-protocol.git-' + sha), archive)
    const options = {
      cwd: hdwallet, stdio: 'inherit',
      env: { ...process.env, YARN_YARN_OFFLINE_MIRROR: mirror, YARN_CACHE_FOLDER: join(mirror, 'cache') },
    }
    execSync('yarn install --frozen-lockfile --non-interactive --force --ignore-scripts' + (offline ? ' --offline' : ''), options)
    if (JSON.parse(readFileSync(join(hdwallet, 'package.json'), 'utf8')).scripts?.postinstall) execSync('yarn run postinstall', options)
    // Resolve from the consumer. A stale nested package can shadow a correct
    // hoisted copy even if the install succeeded.
    const require = createRequire(join(hdwallet, 'packages/hdwallet-keepkey/package.json'))
    const installed = dirname(require.resolve('@keepkey/device-protocol/package.json'))
    if (!isDeepStrictEqual(bindings(installed), files)) throw new Error('Unexpected HDWallet device-protocol binding set')
    for (const file of ['package.json', ...files]) {
      if (!readFileSync(join(source, file)).equals(readFileSync(join(installed, file)))) {
        throw new Error('HDWallet device-protocol file differs from the staged copy: ' + file)
      }
    }
    console.log('Verified HDWallet protocol ' + sha + ' against ' + files.length + ' staged bindings')
  } finally {
    rmSync(mirror, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const sha = git('rev-parse', 'HEAD:modules/device-protocol')
  if (git('-C', 'modules/device-protocol', 'rev-parse', 'HEAD') !== sha) {
    throw new Error('The device-protocol checkout differs from the Vault gitlink')
  }
  git('-C', 'modules/device-protocol', 'diff', '--quiet', 'HEAD', '--', 'package.json', '*.proto')
  installWindowsHDWallet(root, sha)
}
