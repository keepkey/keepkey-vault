/** Opening a coin reads its balance again only when the last read is older than this. */
export const BALANCE_MAX_AGE_MS = 5 * 60 * 1000
const attempts = new Map<string, number>()

/** True at most once per window, so reopening a page while the server fails does not ask again each time. */
export function shouldReadOnOpen(chainId: string, updatedAt: number | undefined, now = Date.now()): boolean {
  if (!updatedAt || now - updatedAt <= BALANCE_MAX_AGE_MS) return false
  const last = attempts.get(chainId)
  if (last !== undefined && now - last <= BALANCE_MAX_AGE_MS) return false
  attempts.set(chainId, now)
  return true
}
