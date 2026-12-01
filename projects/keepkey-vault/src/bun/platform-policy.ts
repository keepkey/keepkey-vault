/** Small platform decisions, kept pure so they are testable without USB or the updater. */
import { join, resolve, sep } from 'node:path'

/**
 * Re-probe for the KeepKey after a probe that found nothing usable.
 * Windows: the WinUSB interface can bind after the attach event.
 * Linux: the KeepKey is on the bus but could not be opened yet, e.g. right after an
 * update restart while the previous Desktop is still letting go of it. Without this,
 * only a replug retried. A Linux start with no KeepKey on the bus does not poll.
 */
export function pollsForDevice(platform: string, keepKeyOnBus: boolean): boolean {
  return platform === 'win32' || (platform === 'linux' && keepKeyOnBus)
}

/**
 * The Electrobun updater can only replace an install it laid out itself, under
 * ~/.local/share/<identifier>/<channel>/app. An AppImage runs from a read-only mount
 * (APPIMAGE is set) and the .deb installs to /opt: those get the download page instead.
 */
export function linuxUpdaterManagesInstall(execPath: string, env: Record<string, string | undefined>, home: string, identifier = 'com.keepkey.vault'): boolean {
  if (env.APPIMAGE) return false
  const root = join(home, '.local', 'share', identifier) + sep
  return resolve(execPath).startsWith(root)
}

/** The command that opens a URL in the user's browser. */
export function openUrlCommand(platform: string, url: string): string[] {
  // rundll32 takes the URL as one argument; `cmd /c start` re-parses it and mangles `&`.
  if (platform === 'win32') return ['rundll32', 'url.dll,FileProtocolHandler', url]
  return platform === 'linux' ? ['xdg-open', url] : ['open', url]
}
