import { createHash } from 'node:crypto'
import { readFile, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { MONERO_VERSION, parseExactJson, PublicError } from './protocol'
import { verifiedHostAdapterIn } from './host-adapter'
import windowsTools from '../windows-tools.json'

let versionProbe: ReturnType<typeof Bun.spawn> | null = null
export function stopToolVersionProbe(): void {
  if (versionProbe && versionProbe.exitCode === null) versionProbe.kill('SIGKILL')
  versionProbe = null
}

export const ARCHIVE_HASHES: Record<string, string> = {
  'darwin-arm64': 'd457de7c8a1ad42e3232fdea6d9f9003be9652143fb8f719c1fc906aa6b4917b',
  'darwin-x64': '9fefa7f5f7ae60fbd8d0ad18842b76c56ed161eca4ffb4f8b5f4800e5033b146',
  'linux-arm64': 'd20d71e6522b41eb8e549c3425f7f4622c9c9a448fc7147525393fd0a6b59703',
  'linux-x64': 'ba2928962c101b609434bf8c1b43ad59ebe96c5525977284ca599d8bf0f02d10',
  'win32-x64': windowsTools.archiveSha256,
}

/** On Windows the two upstream binaries are deliberately byte-identical to
 * the signed archive's contents. Bind the extracted bytes independently of
 * the metadata beside them. macOS signing can legitimately change hashes. */
export function acceptsToolDigest(platform: string, field: 'walletRpcSha256' | 'daemonSha256', digest: unknown): boolean {
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return false
  return !platform.startsWith('win32-') ||
    (platform === windowsTools.platform && windowsTools.version === MONERO_VERSION && digest === windowsTools[field])
}

/** Runtime verifies the binary extracted by the signed-release preparation step. */
export async function verifiedWalletRpc(): Promise<string> {
  const platform = `${process.platform}-${process.arch}`, archiveHash = ARCHIVE_HASHES[platform]
  if (!archiveHash) throw new Error('This platform has no pinned official Monero wallet RPC')
  const name = process.platform === 'win32' ? 'monero-wallet-rpc.exe' : 'monero-wallet-rpc'
  const candidates = process.env.MONERO_TOOLS_DIR ? [resolve(process.env.MONERO_TOOLS_DIR)] : [
    join(dirname(process.execPath), 'monero-tools'), dirname(process.execPath), resolve(dirname(process.execPath), '../vendor', platform), resolve(import.meta.dir, '../vendor', platform),
    resolve(import.meta.dir, '../../..'), resolve(import.meta.dir, '../../../..'),
  ]
  for (const directory of candidates) {
    try {
      const info = JSON.parse(await readFile(join(directory, 'monero-tools.json'), 'utf8'))
      if (info.version !== MONERO_VERSION || info.platform !== platform || info.archiveSha256 !== archiveHash ||
          info.signerFingerprint !== '81AC591FE9C4B65C5806AFC3F0AF4D462A0BDF92' ||
          !acceptsToolDigest(platform, 'walletRpcSha256', info.walletRpcSha256)) continue
      const binary = join(directory, name), file = await lstat(binary)
      if (!file.isFile() || file.isSymbolicLink() || file.size > 256 * 1024 * 1024 ||
          (process.platform !== 'win32' && (file.mode & 0o022))) continue
      if (createHash('sha256').update(new Uint8Array(await readFile(binary))).digest('hex') !== info.walletRpcSha256) continue
      const child = Bun.spawn([binary, '--version'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
      versionProbe = child
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10000)
      let output: string, exit: number
      try { output = await new Response(child.stdout).text(); exit = await child.exited }
      finally { clearTimeout(timeout); if (versionProbe === child) versionProbe = null }
      if (exit === 0 && output.includes(`v${MONERO_VERSION}-release`)) return binary
    } catch { /* Try only known bundle locations; no runtime downloads. */ }
  }
  throw new Error('Verified Monero wallet RPC is unavailable; prepare the pinned host tools during the build')
}

/** Read-only wallet-export decoder beside the verified RPC; never a grant of firmware signing support. */
export async function verifiedHostAdapter(walletRpc: string): Promise<string | null> {
  return verifiedHostAdapterIn(dirname(walletRpc))
}

/** No inherited variables reach the decoder. Windows is the one exception: without SystemRoot,
 * Winsock and CRT start-up in a process can fail, so pass that path and nothing else. */
export function hostAdapterEnvironment(platform: string = process.platform, systemRoot = process.env.SystemRoot): Record<string, string> {
  return platform === 'win32' && systemRoot && /^[A-Za-z]:\\[^"<>|?*]{0,200}$/.test(systemRoot) ? { SystemRoot: systemRoot } : {}
}

/** One JSON request on stdin, one bounded JSON reply on stdout. Credentials never reach argv; stderr is discarded. */
export async function runHostAdapter(binary: string, request: Record<string, string>): Promise<any> {
  const child = Bun.spawn([binary], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', env: hostAdapterEnvironment() })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60000)
  try {
    child.stdin.write(JSON.stringify(request)); await child.stdin.end()
    const reader = child.stdout.getReader(), chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read(); if (done) break
      size += value.length
      if (size > 4 * 1024 * 1024) { child.kill('SIGKILL'); throw new Error('Monero adapter reply exceeds its bound') }
      chunks.push(value)
    }
    const exit = await child.exited
    const reply = parseExactJson(Buffer.concat(chunks).toString('utf8'))
    if (exit !== 0 || reply?.status !== 'pass') throw new Error('The Monero adapter refused the wallet data')
    return reply
  } catch (error) {
    // Return the failing stage without forwarding native diagnostics or wallet
    // data. Keep it allowlisted through both IPC and the public wallet bridge.
    if (request.op === 'plan') throw new PublicError('The Monero transaction decoder refused the unsigned transaction')
    throw error
  } finally { clearTimeout(timeout); request.view_key = '' }
}
