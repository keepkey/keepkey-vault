/** BIP44 derivation path utilities. */

export const HARDENED = 0x80000000
export const MAX_PATH_DEPTH = 10

export function pathToString(path: number[]): string {
  return "m/" + path.map(n => n >= HARDENED ? `${n - HARDENED}'` : `${n}`).join("/")
}
