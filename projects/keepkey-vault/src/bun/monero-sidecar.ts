/** Managed, watch-only Monero CLI worker. Private IPC payloads are never logged. */
import { MONERO_SIDECAR_RUNTIME_ERRORS, MONERO_SIDECAR_START_FAILED, MONERO_SIDECAR_UNAVAILABLE, MONERO_TOOLS_UNAVAILABLE } from '../shared/monero-sidecar-error'
import { lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { verifiedHostAdapterIn } from '../../monero-cli/src/host-adapter'
import { compactWorkerLaunch, compactWorkerSha } from './monero-compact'
import { MAX_IPC_LINE, MONERO_VERSION, PUBLIC_ERRORS, SIDECAR_VERSION, validateConfiguration, validateKeyImageImport, validateKeyImageResult,
  validateOutputs, validateRelayRequest, validateTransferDraft, validateTransferRequest, validateTxLookup, validateTxLookupRequest, validateWalletStatus,
  type MoneroOutputRecord, type MoneroTxLookup, type MoneroSidecarStatus, type MoneroTransferDraft, type MoneroWalletStatus, type MoneroWatchConfiguration } from '../../monero-cli/src/protocol'

export type { MoneroOutputRecord, MoneroPlan, MoneroSidecarStatus, MoneroTxLookup, MoneroTransferDraft, MoneroWalletStatus } from '../../monero-cli/src/protocol'
export type ConfigureMoneroWatch = Omit<MoneroWatchConfiguration, 'viewKey'> & { viewKey: string | Uint8Array }

interface WorkerProcess {
  stdin: { write(value: string): unknown; flush?(): unknown }
  stdout: ReadableStream<Uint8Array>
  stderr: ReadableStream<Uint8Array>
  exited: Promise<number>
  kill(signal?: any): unknown
}
interface Pending {
  resolve(value: any): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}
interface Runtime {
  proc: WorkerProcess
  pending: Map<number, Pending>
  readyResolve(): void
  readyReject(error: Error): void
  startupTimer: ReturnType<typeof setTimeout>
  stopped: boolean
  receivedReady: boolean
}

function workerLaunch(): { cmd: string[]; env?: Record<string, string>; cwd?: string } {
  if (compactWorkerSha !== undefined) return compactWorkerLaunch(resolve(import.meta.dir, '..'), process.execPath, compactWorkerSha)
  return { cmd: standaloneWorkerCommand() }
}

export function workerCommand(): string[] {
  return workerLaunch().cmd
}

function standaloneWorkerCommand(): string[] {
  const safe = (path: string) => {
    try {
      const info = lstatSync(path)
      return info.isFile() && !info.isSymbolicLink() && (process.platform === 'win32' || !(info.mode & 0o022))
    } catch { return false }
  }
  const name = process.platform === 'win32' ? 'monero-cli.exe' : 'monero-cli'
  if (process.env.MONERO_CLI_BIN) {
    const path = resolve(process.env.MONERO_CLI_BIN)
    if (!safe(path)) throw new Error('The configured Monero sidecar is unavailable')
    return [path]
  }
  // Only paths next to the app or its source tree; never the launch directory, which
  // anyone can choose (MONERO_CLI_BIN is the explicit override).
  for (const path of [join(resolve(import.meta.dir, '..'), name), join(dirname(process.execPath), name),
    resolve(import.meta.dir, '../../monero-cli/dist', name)]) {
    if (safe(path)) return [path]
  }
  const source = resolve(import.meta.dir, '../../monero-cli/src/main.ts')
  if (safe(source)) return [process.execPath, source]
  throw new Error(MONERO_SIDECAR_UNAVAILABLE)
}

/** Capability check only; does not spawn a process or request wallet keys. */
export function isMoneroSidecarAvailable(): boolean {
  try { workerCommand(); return true } catch { return false }
}

/** Device-free readiness: a verified decoder must exist before advertising receive/send.
 * The worker independently verifies wallet RPC and its version before any device key export. */
export function hasMoneroSigningTools(): boolean {
  if (!isMoneroSidecarAvailable()) return false
  if (compactWorkerSha !== undefined) return !!verifiedHostAdapterIn(resolve(import.meta.dir, '../monero-tools'))
  const platform = `${process.platform}-${process.arch}`
  const roots = process.env.MONERO_TOOLS_DIR ? [resolve(process.env.MONERO_TOOLS_DIR)] : [
    resolve(import.meta.dir, '../monero-tools'), join(dirname(process.execPath), 'monero-tools'),
    resolve(import.meta.dir, '../../monero-cli/vendor', platform), resolve(process.cwd(), 'monero-cli/vendor', platform),
  ]
  return roots.some(root => !!verifiedHostAdapterIn(root))
}

export function createMoneroSidecarManager(options: {
  spawn?: () => WorkerProcess
  startupTimeoutMs?: number
  requestTimeoutMs?: number
} = {}) {
  let runtime: Runtime | null = null
  let initializing: Promise<void> | null = null
  let nextId = 1
  let walletAddress: string | null = null
  let status: MoneroSidecarStatus = { state: 'stopped', configured: false, version: SIDECAR_VERSION, binaryVersion: MONERO_VERSION }

  const fail = (current: Runtime, message: string) => {
    if (!current.stopped) console.warn('[monero] Sidecar failed:', message)
    clearTimeout(current.startupTimer)
    current.readyReject(new Error(message))
    for (const pending of current.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(message)) }
    current.pending.clear()
    if (runtime === current) {
      runtime = null
      walletAddress = null
      status = { ...status, state: 'error', configured: false, error: message }
    }
    if (!current.stopped) {
      current.stopped = true
      try { current.proc.stdin.write('{"cmd":"quit"}\n'); current.proc.stdin.flush?.() } catch {}
      const force = setTimeout(() => { try { current.proc.kill('SIGKILL') } catch {} }, 5000)
      void current.proc.exited.finally(() => clearTimeout(force))
    }
  }

  const consume = async (current: Runtime) => {
    const reader = current.proc.stdout.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index: number
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
          if (Buffer.byteLength(line) > MAX_IPC_LINE) throw new Error('bound')
          if (!line.trim()) continue
          const response = JSON.parse(line)
          if (!current.receivedReady && response?.ready === false && response.ok === false &&
              response._req_id === undefined && response.error === MONERO_TOOLS_UNAVAILABLE) {
            fail(current, MONERO_TOOLS_UNAVAILABLE)
            return
          }
          if (response?.ready === true && response._req_id === undefined && response.ok === true) {
            if (current.receivedReady || response.version !== SIDECAR_VERSION || response.binaryVersion !== MONERO_VERSION || runtime !== current || current.stopped) throw new Error('version')
            current.receivedReady = true
            clearTimeout(current.startupTimer)
            status = { state: 'ready', configured: false, version: response.version, binaryVersion: response.binaryVersion, sendReady: response.sendReady === true }
            current.readyResolve()
          } else if (Number.isSafeInteger(response?._req_id) && current.pending.has(response._req_id)) {
            const pending = current.pending.get(response._req_id)!
            current.pending.delete(response._req_id); clearTimeout(pending.timer)
            if (response.ok === true) pending.resolve(response.result)
            // Only the worker's fixed public diagnostics pass through; anything else stays generic.
            else pending.reject(new Error((PUBLIC_ERRORS as readonly string[]).includes(response.error) ? response.error : 'The watch-only Monero operation could not complete'))
          } else throw new Error('unexpected')
        }
        if (Buffer.byteLength(buffer) > MAX_IPC_LINE) throw new Error('bound')
      }
      if (!current.stopped) fail(current, MONERO_SIDECAR_RUNTIME_ERRORS.stopped)
    } catch { if (!current.stopped) fail(current, MONERO_SIDECAR_RUNTIME_ERRORS.invalidData) }
    finally { reader.releaseLock() }
  }

  async function start(): Promise<void> {
    if (runtime && status.state === 'ready') return
    if (initializing) return initializing
    const operation = (async () => {
      status = { ...status, state: 'starting', configured: false, error: undefined }
      let proc: WorkerProcess
      try {
        proc = options.spawn ? options.spawn() : Bun.spawn({ ...workerLaunch(), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }) as unknown as WorkerProcess
      } catch (error) {
        // The cause stays in the log. Only "not found" says monero-cli is missing; a binary that exists but could not
        // start (unsafe MONERO_CLI_BIN, spawn error) gets the generic message. The settings drawer translates both.
        const message = error instanceof Error ? error.message : String(error)
        console.warn('[monero] Sidecar could not start:', message)
        status = { ...status, state: 'error', error: message === MONERO_SIDECAR_UNAVAILABLE ? MONERO_SIDECAR_UNAVAILABLE : MONERO_SIDECAR_START_FAILED }
        throw new Error(status.error)
      }
      let resolveReady!: () => void, rejectReady!: (error: Error) => void
      const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
      const current: Runtime = { proc, pending: new Map(), readyResolve: resolveReady, readyReject: rejectReady,
        startupTimer: undefined as any, stopped: false, receivedReady: false }
      runtime = current
      current.startupTimer = setTimeout(() => fail(current, MONERO_SIDECAR_RUNTIME_ERRORS.notReady), options.startupTimeoutMs ?? 20000)
      void consume(current)
      // Drain diagnostics without retaining or forwarding private child output.
      void (async () => {
        const reader = proc.stderr.getReader()
        try { while (!(await reader.read()).done) { /* intentionally discarded */ } } catch {}
        finally { reader.releaseLock() }
      })()
      void proc.exited.then(() => { if (!current.stopped) fail(current, MONERO_SIDECAR_RUNTIME_ERRORS.exited) })
      await ready
    })()
    initializing = operation
    try { await operation } finally { if (initializing === operation) initializing = null }
  }

  function stop(): void {
    const current = runtime; runtime = null; initializing = null; walletAddress = null
    status = { state: 'stopped', configured: false, version: SIDECAR_VERSION, binaryVersion: MONERO_VERSION }
    if (!current) return
    current.stopped = true; clearTimeout(current.startupTimer)
    current.readyReject(new Error(MONERO_SIDECAR_RUNTIME_ERRORS.wasStopped))
    for (const pending of current.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(MONERO_SIDECAR_RUNTIME_ERRORS.wasStopped)) }
    current.pending.clear()
    try { current.proc.stdin.write('{"cmd":"quit"}\n'); current.proc.stdin.flush?.() } catch {}
    const force = setTimeout(() => { try { current.proc.kill('SIGKILL') } catch {} }, 5000)
    void current.proc.exited.finally(() => clearTimeout(force))
  }

  async function request(cmd: string, params?: unknown, timeoutMs = options.requestTimeoutMs ?? 45000): Promise<any> {
    const current = runtime
    if (!current || current.stopped || status.state !== 'ready') throw new Error('The Monero sidecar is not ready')
    if (current.pending.size >= 32) throw new Error('Too many pending Monero operations')
    const id = nextId++, message = JSON.stringify({ cmd, _req_id: id, ...(params === undefined ? {} : { params }) }) + '\n'
    if (Buffer.byteLength(message) > MAX_IPC_LINE) throw new Error('Monero request exceeds its bound')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { fail(current, 'The Monero operation timed out') }, timeoutMs)
      current.pending.set(id, { resolve, reject, timer })
      try { current.proc.stdin.write(message); current.proc.stdin.flush?.() }
      catch { clearTimeout(timer); current.pending.delete(id); reject(new Error('Cannot communicate with the Monero sidecar')) }
    })
  }

  return {
    start, stop,
    status: (): MoneroSidecarStatus => ({ ...status }),
    async configureWatch(input: ConfigureMoneroWatch): Promise<MoneroWalletStatus> {
      const config = validateConfiguration({ ...input, viewKey: typeof input.viewKey === 'string' ? input.viewKey : Buffer.from(input.viewKey).toString('hex') })
      await start()
      const current = runtime
      try {
        const result = validateWalletStatus(await request('configure_watch', config, 180000))
        if (!current || runtime !== current || current.stopped || result.address !== config.address || result.network !== config.network || result.canSend !== false) {
          throw new Error('The Monero sidecar changed during wallet configuration')
        }
        status = { ...status, configured: true }
        walletAddress = result.address
        return result
      } finally { config.viewKey = '' }
    },
    async getWalletStatus(): Promise<MoneroWalletStatus> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      const result = validateWalletStatus(await request('get_status'))
      if (result.address !== walletAddress) throw new Error('The Monero watch wallet identity changed')
      return result
    },
    async refresh(): Promise<MoneroWalletStatus> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      const result = validateWalletStatus(await request('refresh'))
      if (result.address !== walletAddress) throw new Error('The Monero watch wallet identity changed')
      return result
    },
    signingToolsReady: (): boolean => status.state === 'ready' && status.sendReady === true,
    sendReady: (): boolean => status.state === 'ready' && status.configured && status.sendReady === true,
    async exportOutputs(): Promise<MoneroOutputRecord[]> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      return validateOutputs(await request('export_outputs', undefined, 120000))
    },
    async importKeyImages(input: { offset: number; signedKeyImages: Array<{ keyImage: string; signature: string }> }) {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      return validateKeyImageResult(await request('import_key_images', validateKeyImageImport(input), 180000))
    },
    async createTransfer(input: { address: string; amountAtomic: string; priority: number }): Promise<MoneroTransferDraft> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      return validateTransferDraft(await request('create_transfer', validateTransferRequest(input), 180000))
    },
    async lookupTransaction(input: { txid: string; keyImages: string[] }): Promise<MoneroTxLookup> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      return validateTxLookup(await request('lookup_tx', validateTxLookupRequest(input), 90000))
    },
    async relay(input: { txHex: string }): Promise<{ relayed: true }> {
      if (!walletAddress || !status.configured) throw new Error('Connect a Monero watch wallet first')
      const result = await request('relay_tx', validateRelayRequest(input), 90000)
      if (result?.relayed !== true) throw new Error('The Monero transaction was not relayed')
      return { relayed: true }
    },
  }
}

const manager = createMoneroSidecarManager()
export const startMoneroSidecar = manager.start
export const stopMoneroSidecar = manager.stop
export const getMoneroSidecarStatus = manager.status
export const configureMoneroWatch = manager.configureWatch
export const getMoneroWalletStatus = manager.getWalletStatus
export const refreshMoneroWatch = manager.refresh
export const isMoneroSendReady = manager.sendReady
export const isMoneroSignerWorkerReady = manager.signingToolsReady
export const exportMoneroOutputs = manager.exportOutputs
export const importMoneroKeyImages = manager.importKeyImages
export const createMoneroTransfer = manager.createTransfer
export const relayMoneroTransaction = manager.relay
export const lookupMoneroTransaction = manager.lookupTransaction
