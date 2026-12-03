export const DEFAULT_PIONEER_API_BASE = 'https://api.keepkey.info'

/** Return a canonical base URL before saving, probing, or connecting. */
export function normalizePioneerServer(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('A valid API server URL is required') }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Remote Pioneer servers require HTTPS.')
  }
  if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('The API server URL must contain only a host and optional base path.')
  }
  return url.href.replace(/\/+$/, '')
}

/** Legacy profiles can contain a remote HTTP endpoint. Never contact it on startup. */
export function resolvePioneerApiBase(savedBase: string | null | undefined): string {
  if (!savedBase?.trim()) return DEFAULT_PIONEER_API_BASE
  try { return normalizePioneerServer(savedBase) } catch { return DEFAULT_PIONEER_API_BASE }
}

/** Saved server labels must never substitute for the actual connected URL. */
export function isActivePioneerServer(actualBase: string, serverUrl: string): boolean {
  try { return normalizePioneerServer(actualBase) === normalizePioneerServer(serverUrl) }
  catch { return false }
}
