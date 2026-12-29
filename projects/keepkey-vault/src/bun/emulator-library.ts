import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, unlinkSync, renameSync } from 'fs'
import { homedir } from 'os'
import { alphaEmulatorBuild, ALPHA_LABEL, ALPHA_SHA256 } from './alpha-emulator'
import { join, resolve } from 'path'
import { dlopen, FFIType } from 'bun:ffi'
import { secp256k1 } from '@noble/curves/secp256k1'
import { validateFlashName } from './emulator-keychain'
import { MONERO_FEATURE } from '../shared/flags'
import { bundledMoneroEmulatorBuilds, isMoneroEmulatorEnabled, moneroEmulatorManifestFor, REVIEWED_MONERO_SIGNING_SHA256 } from './monero-emulator'
import { emulatorBuildTitle } from '../shared/emulatorWallets'
export { setMoneroEmulatorEnabled } from './monero-emulator'

type SupportedPlatform = 'darwin' | 'win32' | 'linux'

/** A build ID is its content hash, not a user-supplied version string. */
export function emulatorBuildId(hash: string): string {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid emulator build hash')
  return hash
}

export function emulatorBuildDir(home = homedir()): string {
  return join(home, '.keepkey', 'emulator', 'builds')
}

export function emulatorBuildPath(id: string, platform: SupportedPlatform = process.platform as SupportedPlatform, home = homedir()): string {
  return join(emulatorBuildDir(home), `${emulatorBuildId(id)}-${emulatorLibFilename(platform)}`)
}

export function emulatorBuildFlashName(id: string): string {
  return `build-${emulatorBuildId(id).slice(0, 16)}`
}

/** Firmware selection and saved wallet selection are independent. Only the
 * public flash name is persisted here; wallet contents stay in encrypted flash. */
export function selectedEmulatorWallet(home = homedir()): string | null {
  let name: string
  try { name = readFileSync(join(home, '.keepkey', 'emulator', 'selected-wallet'), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try { return validateFlashName(name) }
  catch { throw new Error('Saved emulator wallet selection is invalid. Select an existing wallet.') }
}

function requireSavedEmulatorWallet(name: string, home: string): string {
  const valid = validateFlashName(name)
  if (!existsSync(join(home, '.keepkey', 'emulator', `${valid}.enc`))) {
    throw new Error(`Saved emulator wallet "${valid}" is missing. Select an existing wallet.`)
  }
  return valid
}

export function selectEmulatorWallet(name: string, home = homedir()): void {
  const valid = requireSavedEmulatorWallet(name, home)
  const dir = join(home, '.keepkey', 'emulator')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temporary = join(dir, `selected-wallet.tmp-${process.pid}`)
  writeFileSync(temporary, `${valid}\n`, { mode: 0o600 })
  renameSync(temporary, join(dir, 'selected-wallet'))
}

export function clearSelectedEmulatorWallet(home = homedir()): void {
  const path = join(home, '.keepkey', 'emulator', 'selected-wallet')
  if (existsSync(path)) unlinkSync(path)
}

/** An explicit/running/saved wallet must exist: never silently replace a lost
 * selection with a blank wallet. Legacy defaults apply only on first use. */
export function resolveEmulatorWalletName(options: {
  explicit?: string
  running?: string | null
  buildId?: string | null
  home?: string
} = {}): string {
  const home = options.home ?? homedir()
  if (options.explicit !== undefined) return requireSavedEmulatorWallet(options.explicit, home)
  if (options.running) return requireSavedEmulatorWallet(options.running, home)
  const selected = selectedEmulatorWallet(home)
  if (selected) return requireSavedEmulatorWallet(selected, home)
  return options.buildId ? emulatorBuildFlashName(options.buildId) : 'default'
}

export function selectedEmulatorBuild(home = homedir()): string | null {
  try {
    const id = readFileSync(join(emulatorBuildDir(home), 'selected'), 'utf8').trim()
    return emulatorBuildId(id)
  } catch { return null }
}

export function selectEmulatorBuild(id: string, home = homedir()): void {
  emulatorBuildId(id)
  mkdirSync(emulatorBuildDir(home), { recursive: true, mode: 0o700 })
  writeFileSync(join(emulatorBuildDir(home), 'selected'), `${id}\n`, { mode: 0o600 })
}

export function clearSelectedEmulatorBuild(home = homedir()): void {
  const path = join(emulatorBuildDir(home), 'selected')
  if (existsSync(path)) unlinkSync(path)
}

export function recordEmulatorBuildVersion(id: string, version: string, home = homedir()): void {
  emulatorBuildId(id)
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid emulator firmware version')
  writeFileSync(join(emulatorBuildDir(home), `${id}.version`), `${version}\n`, { mode: 0o600 })
}

export function listEmulatorBuilds(platform: SupportedPlatform = process.platform as SupportedPlatform, home = homedir(), options: {
  importDir?: string; cwd?: string; arch?: string; moneroEnabled?: boolean
} = {}): Array<{ id: string; path: string; selected: boolean; version?: string; label?: string; research?: boolean; monero?: boolean; signingEnabled?: boolean }> {
  const dir = emulatorBuildDir(home)
  const suffix = `-${emulatorLibFilename(platform)}`
  const selected = selectedEmulatorBuild(home)
  const alpha = alphaEmulatorBuild(options.importDir ?? import.meta.dir, platform, options.arch ?? process.arch, selected)
  const research = bundledMoneroEmulatorBuilds({ importDir: options.importDir ?? import.meta.dir,
    cwd: options.cwd, platform, arch: options.arch, enabled: options.moneroEnabled, selectedId: selected })
  const installed = (existsSync(dir) ? readdirSync(dir) : []).filter(name => name.endsWith(suffix) && /^[a-f0-9]{64}-/.test(name)).map(name => {
    const id = name.slice(0, 64)
    let version: string | undefined
    try { version = readFileSync(join(dir, `${id}.version`), 'utf8').trim() } catch {}
    return { id, path: join(dir, name), selected: id === selected, version }
  })
  return [...installed.filter(build => !research.some(item => item.id === build.id) && build.id !== alpha?.id),
    ...research, ...(alpha ? [alpha] : [])]
    .sort((a, b) => a.id.localeCompare(b.id))
}

export function emulatorLibFilename(platform: SupportedPlatform = process.platform as SupportedPlatform): string {
  if (platform === 'win32') return 'libkkemu.dll'
  if (platform === 'linux') return 'libkkemu.so'
  return 'libkkemu.dylib'
}

export function userEmulatorLibPath(
  platform: SupportedPlatform = process.platform as SupportedPlatform,
  home = homedir(),
): string {
  return join(home, '.keepkey', 'emulator', emulatorLibFilename(platform))
}

/** Candidate locations for Resources/app/emulator and source-tree staging. */
export function bundledEmulatorCandidates(
  importDir: string,
  cwd: string,
  platform: SupportedPlatform = process.platform as SupportedPlatform,
): string[] {
  const filename = emulatorLibFilename(platform)
  const candidates: string[] = []
  for (let depth = 0; depth <= 12; depth++) {
    const parents = Array(depth).fill('..')
    candidates.push(resolve(importDir, ...parents, 'emulator', filename))
    candidates.push(resolve(importDir, ...parents, 'emulator-bundle', filename))
  }
  candidates.push(resolve(cwd, 'emulator-bundle', filename))
  candidates.push(resolve(cwd, 'projects', 'keepkey-vault', 'emulator-bundle', filename))
  return [...new Set(candidates)]
}

/** The firmware the next start loads, or why it can't, naming it. */
export interface SelectedEmulatorLibrary {
  /** The selected build, or null for the user-installed or bundled library. */
  id: string | null
  version?: string
  label?: string
  research?: boolean
  path: string | null
  /** Set exactly when path is null: what is missing and what to do. */
  problem: string | null
}

/** The bundled library is the default. Legacy installs support runs without a bundle.
 *  A selected build that is not available is reported, never replaced by another. */
export function selectedEmulatorLibrary(options: {
  importDir: string
  cwd?: string
  home?: string
  platform?: SupportedPlatform
  exists?: (path: string) => boolean
  moneroEnabled?: boolean
  arch?: string
}): SelectedEmulatorLibrary {
  const platform = options.platform ?? process.platform as SupportedPlatform
  const exists = options.exists ?? existsSync
  const home = options.home ?? homedir()
  const selected = selectedEmulatorBuild(home)
  if (!selected) {
    const bundled = bundledEmulatorCandidates(options.importDir, options.cwd ?? process.cwd(), platform).find(exists)
    if (bundled) return { id: null, path: bundled, problem: null }
    const override = userEmulatorLibPath(platform, home)
    if (exists(override)) return { id: null, path: override, problem: null }
    const how = platform === 'win32' ? 'make build-emulator-windows' : 'make build-emulator'
    return { id: null, path: null, problem: `Bundled emulator missing. Drop a ${emulatorLibFilename(platform)} onto the window or run: ${how}` }
  }
  if (selected === ALPHA_SHA256) {
    const alpha = alphaEmulatorBuild(options.importDir, platform, options.arch ?? process.arch, selected)
    if (alpha) return { id: selected, version: alpha.version, label: alpha.label, path: alpha.path, problem: null }
    // A separately installed identical library is still checked at load.
    if (!exists(emulatorBuildPath(selected, platform, home))) {
      return { id: selected, label: ALPHA_LABEL, path: null,
        problem: `The selected alpha emulator (${ALPHA_LABEL}) is missing or failed verification. Select another build.` }
    }
  }
  const research = bundledMoneroEmulatorBuilds({ importDir: options.importDir,
    cwd: options.cwd, platform, arch: options.arch, enabled: options.moneroEnabled, selectedId: selected }).find(build => build.id === selected)
  if (research) return { id: selected, version: research.version, label: research.label, research: true, path: research.path, problem: null }
  const manifest = moneroEmulatorManifestFor(selected, { importDir: options.importDir, cwd: options.cwd })
    ?? (REVIEWED_MONERO_SIGNING_SHA256.has(selected) ? { version: undefined, label: 'Monero signing (research)' } : null)
  if (manifest) {
    if (!MONERO_FEATURE) return { id: selected, path: null, problem: 'This research firmware is unavailable in this release. Pick another firmware.' }
    const named = { id: selected, version: manifest.version, label: manifest.label, research: true }
    const title = emulatorBuildTitle(named)
    const problem = !(options.moneroEnabled ?? isMoneroEmulatorEnabled())
      ? `The selected emulator firmware "${title}" needs Monero. Turn Monero on in Settings, or pick another firmware.`
      : `The selected emulator firmware "${title}" is missing from this app or failed its integrity check. Pick another firmware, or stage it with: make monero-emulator`
    return { ...named, path: null, problem }
  }
  let version: string | undefined
  try { version = readFileSync(join(emulatorBuildDir(home), `${selected}.version`), 'utf8').trim() || undefined } catch {}
  const path = emulatorBuildPath(selected, platform, home)
  if (exists(path)) return { id: selected, version, path, problem: null }
  return { id: selected, version, path: null,
    problem: `The selected emulator firmware "${emulatorBuildTitle({ id: selected, version })}" is missing: ${path} is not there. Pick another firmware, or drop its library onto the window again.` }
}

export function resolveEmulatorLibPath(options: Parameters<typeof selectedEmulatorLibrary>[0]): string | null {
  return selectedEmulatorLibrary(options).path
}

/**
 * The ClearSign TEST root the emulator was started with, or undefined. A debug
 * libkkemu reads KK_CLEARSIGN_TEST_ROOT with getenv in kkemu_init, so only the
 * launch environment counts: Bun's process.env assignments never reach getenv.
 * Read it once, at startup. A QA setting for the stock 7.16 emulator; it never
 * applies to a real device.
 *
 * Only a value the firmware takes (clearsign_root.c): exactly 66 hex
 * characters with no whitespace, 02/03, a point on secp256k1. It ignores
 * anything else and keeps its compiled-in root. The test root REPLACES that
 * root, so the production service's certificates are refused: certified
 * descriptions must come from a CLEARSIGN_SERVICE_URL that signs under it.
 */
export function emulatorClearSignTestRoot(env: Record<string, string | undefined>, productionServiceUrl: string): string | undefined {
  const key = env.KK_CLEARSIGN_TEST_ROOT
  if (!key) return undefined
  let onCurve = /^0[23][0-9a-fA-F]{64}$/.test(key)
  if (onCurve) try { secp256k1.ProjectivePoint.fromHex(key) } catch { onCurve = false }
  if (!onCurve) {
    console.warn('[clearsign] KK_CLEARSIGN_TEST_ROOT is not a key the emulator reads (66 hex, compressed, on secp256k1); ignored')
    return undefined
  }
  const service = String(env.CLEARSIGN_SERVICE_URL || '').trim().replace(/\/+$/, '')
  if (!service || service === productionServiceUrl.replace(/\/+$/, '')) {
    console.warn('[clearsign] KK_CLEARSIGN_TEST_ROOT needs a CLEARSIGN_SERVICE_URL that signs under it (not the production service); ignored')
    return undefined
  }
  return key.toLowerCase()
}

/**
 * Whether this emulator library reads KK_CLEARSIGN_TEST_ROOT at all: only a
 * DEBUG_LINK multi-coin build exports the loader kkemu_init calls
 * (clearsign_root_load_test_root_from_env). The bundled and installed
 * libraries do not, and keep trusting only their compiled-in root.
 */
export function libraryReadsClearSignTestRoot(path: string): boolean {
  try {
    dlopen(path, { clearsign_root_load_test_root_from_env: { args: [], returns: FFIType.bool } }).close()
    return true
  } catch {
    return false
  }
}
