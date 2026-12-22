import * as nodeFs from 'fs'
import * as path from 'path'

const APP_ID = 'com.keepkey.vault'
const LOG_NAME = 'vault-backend.log'
// The log carries wallet identifiers, so on POSIX only the owner may read it.
const DIR_MODE = 0o700
const FILE_MODE = 0o600

type Env = Record<string, string | undefined>
export type LogFs = Pick<typeof nodeFs,
  'mkdirSync' | 'chmodSync' | 'openSync' | 'closeSync' | 'existsSync' | 'statSync' | 'lstatSync' |
  'renameSync' | 'copyFileSync' | 'unlinkSync' | 'rmdirSync'>

export interface LogPaths { dir: string; file: string }

/** Where vault-backend.log lives on each platform. */
export function resolveLogPaths(platform: NodeJS.Platform, env: Env, home: string): LogPaths {
  let dir: string
  if (platform === 'win32') {
    // Unchanged from earlier releases (plain '/' join, as before).
    dir = env.LOCALAPPDATA + '/' + APP_ID
  } else if (platform === 'linux') {
    // XDG Base Directory: relative values are invalid and must be ignored.
    const xdg = env.XDG_STATE_HOME
    const stateHome = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'state')
    dir = path.join(stateHome, APP_ID)
  } else {
    dir = home + '/Library/Application Support/' + APP_ID
  }
  return { dir, file: dir + '/' + LOG_NAME }
}

/** Where Linux builds wrote the log before it moved to the XDG state dir. */
export function legacyLinuxLogDir(home: string): string {
  return path.join(home, 'Library', 'Application Support', APP_ID)
}

const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? String(err)
type Warn = (what: string, err: unknown) => void
const attemptWith = (warn: Warn) => (what: string, fn: () => void) => {
  try { fn() } catch (err) { warn(what, err) }
}

/**
 * Create the log dir and file with owner-only modes (POSIX), and on Linux move
 * the log out of the old macOS-style path. Runs before the logger exists, so
 * filesystem failures are returned as warnings for the caller to log instead of
 * stopping boot; the logger then keeps working (or dropping lines) as before.
 */
export function prepareLogFile(
  platform: NodeJS.Platform,
  env: Env,
  home: string,
  fs: LogFs = nodeFs,
): LogPaths & { warnings: string[] } {
  const paths = resolveLogPaths(platform, env, home)
  const warnings: string[] = []
  const warn: Warn = (what, err) => { warnings.push(`${what}: ${errCode(err)}`) }
  const attempt = attemptWith(warn)

  if (platform === 'win32') {
    attempt('create log dir', () => fs.mkdirSync(paths.dir, { recursive: true }))
    return { ...paths, warnings }
  }

  attempt('create log dir', () => fs.mkdirSync(paths.dir, { recursive: true, mode: DIR_MODE }))
  // mkdir's mode does not touch a dir that already exists.
  attempt('restrict log dir', () => fs.chmodSync(paths.dir, DIR_MODE))

  if (platform === 'linux') migrateLegacyLinuxLog(paths.file, home, fs, warn)

  attempt('create log file', () => fs.closeSync(fs.openSync(paths.file, 'a', FILE_MODE)))
  attempt('restrict log file', () => fs.chmodSync(paths.file, FILE_MODE))
  return { ...paths, warnings }
}

function migrateLegacyLinuxLog(
  target: string,
  home: string,
  fs: LogFs,
  warn: Warn,
): void {
  const attempt = attemptWith(warn)
  const legacyDir = legacyLinuxLogDir(home)
  const legacyFile = path.join(legacyDir, LOG_NAME)

  if (path.resolve(target) === path.resolve(legacyFile)) return
  let isFile = false
  try { isFile = fs.lstatSync(legacyFile).isFile() } catch {} // absent: nothing to migrate
  if (isFile) {
    if (fs.existsSync(target)) {
      attempt('remove old log', () => {
        // XDG_STATE_HOME can also point to a symlink of the old location.
        const from = fs.statSync(legacyFile)
        const to = fs.statSync(target)
        if (from.dev !== to.dev || from.ino !== to.ino) fs.unlinkSync(legacyFile)
      })
    } else {
      attempt('move old log', () => {
        try {
          fs.renameSync(legacyFile, target)
        } catch (err) {
          if (errCode(err) !== 'EXDEV') throw err
          // Different filesystem: copy (never over an existing file), then drop the old one.
          fs.copyFileSync(legacyFile, target, nodeFs.constants.COPYFILE_EXCL)
          fs.chmodSync(target, FILE_MODE)
          fs.unlinkSync(legacyFile)
        }
      })
    }
  }

  // Tidy the macOS-style folders innermost first, only when empty: rmdir never
  // removes contents. Stop at the first one that is missing or still in use.
  for (const dir of [legacyDir, path.dirname(legacyDir), path.dirname(path.dirname(legacyDir))]) {
    try {
      fs.rmdirSync(dir)
    } catch (err) {
      const code = errCode(err)
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
        warn(`remove old folder ${dir}`, err)
      }
      return
    }
  }
}
