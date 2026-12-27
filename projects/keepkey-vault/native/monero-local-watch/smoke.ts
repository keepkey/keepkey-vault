#!/usr/bin/env bun
/** Run only against a disposable offline fakechain. The optional reference
 * comparison runs the existing Vault wallet RPC and reviewed decoder separately. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { verifiedMonerod } from '../../src/bun/monero-node'
import { verifiedWalletRpc, verifiedHostAdapter, hostAdapterEnvironment } from '../../monero-cli/src/tools'
import { atomic, parseExactJson, unsigned, validateOutputs } from '../../monero-cli/src/protocol'
import { createMoneroSidecarManager } from '../../src/bun/monero-sidecar'
import { compactWorkerLaunch } from '../../src/bun/monero-compact'
import { buildCompactWorker } from '../../scripts/compact-monero-worker'

const [binary, option, ...other] = process.argv.slice(2)
assert(binary && (!option || option === '--compare') && !other.length, 'Usage: bun smoke.ts <watch> [--compare]')
const compare = option === '--compare'
const watch = resolve(binary)
const cli = resolve(import.meta.dir, '../../monero-cli')
const fixture = readFileSync(join(cli, 'fixtures/host-adapter/base-request.json'))
assert.equal(createHash('sha256').update(new Uint8Array(fixture)).digest('hex'), 'db324fe397101bd4979ee60d9040d3386229145305fa1a9ea7891f5db6e64263')
const { address, view_key: viewKey } = JSON.parse(fixture.toString())
process.env.MONERO_TOOLS_DIR = join(cli, 'vendor', process.platform + '-' + process.arch)
const monerod = await verifiedMonerod()
function reserve() {
  return Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
}
const rpc = reserve(), p2p = reserve()
const port = rpc.port, p2pPort = p2p.port
rpc.stop(true); p2p.stop(true)
const origin = 'http://127.0.0.1:' + port
const root = mkdtempSync(join(tmpdir(), 'vault-watch-lab-')), cwd = join(root, 'watch')
const previous = process.cwd()
mkdirSync(cwd, { mode: 0o700 })
const env = { ...hostAdapterEnvironment(), HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd }
const open = { cmd: 'open', port, address, viewKey, restoreHeight: 0 }
const line = (data: unknown) => JSON.stringify(data) + '\n'
const refused = '{"error":"local watch refused"}'
const report = (result: string) => console.log('[local-watch]', result)

function trial(input: string, ok = true) {
  const run = Bun.spawnSync([watch], { cwd, env, stdin: Buffer.from(input), stdout: 'pipe', stderr: 'pipe',
    timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 })
  const output = run.stdout.toString().trim()
  assert(!output.includes(viewKey))
  assert.equal(run.stderr.length, 0)
  assert.equal(run.exitCode, ok ? 0 : 1, 'Unexpected worker exit after ' + output.split('\n').length + ' replies')
  if (!ok) assert.equal(output.split('\n').at(-1), refused)
  return output.split('\n').map(parseExactJson)
}

async function daemon(method: string, params = {}) {
  const response = await fetch(origin + '/json_rpc', { method: 'POST', redirect: 'error', proxy: '',
    body: JSON.stringify({ jsonrpc: '2.0', id: 'lab', method, params }), headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(8000) })
  assert(response.ok)
  const value = await response.json() as any
  assert(!value.error && value.result?.status === 'OK')
  return value.result
}

async function reference() {
  const wallet = await verifiedWalletRpc()
  const adapter = await verifiedHostAdapter(wallet)
  assert(adapter)
  const app = join(root, 'reference'), tools = join(app, 'monero-tools')
  mkdirSync(tools, { recursive: true })
  for (const file of [wallet, adapter, join(dirname(wallet), 'monero-tools.json')]) copyFileSync(file, join(tools, basename(file)))
  const worker = buildCompactWorker()
  writeFileSync(join(app, 'monero-cli.js'), worker.bytes)
  const launch = compactWorkerLaunch(app, process.execPath, worker.sha256)
  // Explicit test-only option for this child. No packaged environment override.
  const child = Bun.spawn({ ...launch, env: { ...launch.env, KEEPKEY_MONERO_LOCAL_REGTEST: '1' },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  const service = createMoneroSidecarManager({ spawn: () => child })
  try {
    await service.configureWatch({ walletId: 'lab', network: 'mainnet', address, viewKey, restoreHeight: 0, daemonUrl: origin })
    for (let attempt = 0; attempt < 60; attempt++) {
      const status = await service.refresh()
      if (status.monitorReady) return { amount: status.balanceAtomic, outputs: await service.exportOutputs() }
      await Bun.sleep(250)
    }
    throw new Error('Reference wallet scan timed out')
  } finally { service.stop(); await child.exited }
}

async function continuousScan(initial: ReturnType<typeof validateOutputs>) {
  const child = Bun.spawn([watch], { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  const reader = child.stdout.getReader()
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000)
  async function call(input: unknown) {
    child.stdin.write(line(input))
    await child.stdin.flush()
    let output = ''
    while (!output.endsWith('\n')) {
      const packet = await reader.read()
      assert(!packet.done)
      output += Buffer.from(packet.value).toString('ascii')
      assert(output.length <= 65537)
    }
    assert(!output.includes(viewKey))
    const value = parseExactJson(output)
    assert(!value.error)
    return value
  }
  async function snapshot(height: number) {
    const status = await call({ cmd: 'refresh' })
    assert.equal(unsigned(status.walletHeight), height)
    assert.equal(unsigned(status.daemonHeight), height)
    const outputs = validateOutputs(await call({ cmd: 'outputs' }))
    const sum = outputs.reduce((n, item) => n + BigInt(item.amountAtomic), 0n)
    assert.equal(status.observedAtomic, sum.toString())
    return outputs
  }
  try {
    assert.deepEqual(await call(open), { watchOnly: true, canSend: false })
    assert.deepEqual(await snapshot(4), initial)
    await daemon('generateblocks', { amount_of_blocks: 1, wallet_address: address })
    const appended = await snapshot(5)
    assert.deepEqual(appended.slice(0, 3), initial)
    assert.equal(appended.length, 4)

    // Replace the tip with two blocks paying an unrelated public address
    // from Core's tests/functional_tests/blockchain.py. The old output must disappear.
    const popped = await fetch(origin + '/pop_blocks', { method: 'POST', redirect: 'error', proxy: '',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nblocks: 1 }), signal: AbortSignal.timeout(8000) })
    assert(popped.ok && (await popped.json() as any).status === 'OK')
    await daemon('generateblocks', { amount_of_blocks: 2,
      wallet_address: '42ey1afDFnn4886T7196doS9GPMzexD9gXpsZJDwVjeRVdFCSoHnv7KPbBeGpzJBzHRCAs9UxqeoyFQMYbqSWYTfJJQAWDm' })
    assert.deepEqual(await snapshot(6), initial)
    child.stdin.write(line({ cmd: 'quit' }))
    await child.stdin.end()
    assert.equal(await child.exited, 0)
    report('same session observed an added payment and removed it after a two-block reorganization')
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill('SIGKILL')
    await child.exited
    reader.releaseLock()
  }
}

async function exercise() {
  for (const bad of [
    line({ ...open, viewKey: '00'.repeat(32) }), line({ ...open, spendKey: 'forbidden' }),
    line({ ...open, address: 'wrong' }), line({ ...open, port: 0 }), line({ ...open, restoreHeight: 99999 }),
    line({ ...open, daemonUrl: 'https://example.invalid' }), line({ cmd: 'outputs' }),
    '{"cmd":"quit","cmd":"open"}\n', '{"cmd":"quit"}\0bad\n', '{', ' '.repeat(1025) + '\n',
  ]) trial(bad, false)
  report('invalid identity, extra fields, invalid chain settings and malformed input refused')

  const commands = line(open) + line({ cmd: 'refresh' }) + line({ cmd: 'outputs' }) + line({ cmd: 'quit' })
  const [started, empty, first] = trial(commands)
  assert.deepEqual(started, { watchOnly: true, canSend: false })
  assert.equal(empty.observedAtomic, '0')
  assert.equal(validateOutputs(first).length, 0)
  for (const cmd of ['open', 'create_transfer', 'relay_tx', 'query_key']) trial(line(open) + line({ cmd }), false)
  report('empty scan passed, reconfiguration, signing, relay and key queries refused')

  const info = await daemon('get_info')
  assert(info.offline && info.nettype === 'fakechain' && info.height === 1)
  const generated = await daemon('generateblocks', { amount_of_blocks: 3, wallet_address: address })
  assert.equal(generated.blocks.length, 3)
  const [, status, exported] = trial(commands)
  assert.equal(unsigned(status.walletHeight), 4)
  assert.equal(unsigned(status.daemonHeight), 4)
  assert.equal(status.canSend, false)
  const outputs = validateOutputs(exported)
  assert.equal(outputs.length, 3)
  const amount = outputs.reduce((a, item) => a + BigInt(item.amountAtomic), 0n).toString()
  assert(BigInt(amount) > 0n)
  assert.equal(atomic(status.observedAtomic), amount)
  const later = line({ ...open, restoreHeight: 2 }) + line({ cmd: 'refresh' }) + line({ cmd: 'outputs' })
  const [, restored, subset] = trial(later)
  assert.equal(unsigned(restored.walletHeight), 4)
  assert.deepEqual(validateOutputs(subset), outputs.slice(1).map((row, transferIndex) => ({ ...row, transferIndex })))
  report('restore height 2 returned only the last two payments in transfer order')
  assert.deepEqual(readdirSync(cwd), [])
  report('three confirmed outputs, exact atomic sum, no wallet or log files, ' + statSync(watch).size + ' executable bytes')
  if (compare) {
    const control = await reference()
    assert.equal(amount, control.amount)
    assert.deepEqual(outputs, control.outputs)
    report('amount and all output fields match the compact worker using wallet RPC plus the reviewed host adapter')
  }
  await continuousScan(outputs)
  assert.deepEqual(readdirSync(cwd), [])
}

let node: ReturnType<typeof Bun.spawn> | undefined
try {
  process.chdir(root)
  node = Bun.spawn([monerod, '--regtest', '--offline', '--non-interactive', '--fixed-difficulty', '1',
    '--no-zmq', '--no-igd', '--disable-dns-checkpoints', '--check-updates', 'disabled', '--data-dir', root,
    '--rpc-ssl', 'disabled', '--rpc-bind-ip', '127.0.0.1', '--rpc-bind-port', String(port),
    '--p2p-bind-ip', '127.0.0.1', '--p2p-bind-port', String(p2pPort), '--log-file', join(root, 'daemon.log')],
    { cwd: root, env: { ...env, HOME: root }, stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
  for (let n = 0; n < 100 && node.exitCode === null; n++) {
    if (await daemon('get_info').catch(() => null)) break
    await Bun.sleep(100)
  }
  assert.equal(node.exitCode, null, 'Offline daemon failed to start')
  const info = await daemon('get_info')
  assert(info.nettype === 'fakechain' && info.offline && info.height === 1)
  await exercise()
} finally {
  if (node && node.exitCode === null) {
    const owned = node
    owned.kill('SIGTERM')
    const timer = setTimeout(() => owned.kill('SIGKILL'), 5000)
    await owned.exited
    clearTimeout(timer)
  }
  process.chdir(previous)
  rmSync(root, { force: true, recursive: true })
}
