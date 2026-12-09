/** Dashboard tiles: one grid shared by every wallet. Pure validation, no I/O. */

export type TileKind = 'token' | 'address' | 'keepkey' | 'vault'
export interface TileLink { title: string; url: string; kind: 'link' | 'trade' }
export type TileConfig =
  | { kind: 'token'; caip: string }
  | { kind: 'address'; networkId: string; address: string }
  | { kind: 'keepkey'; deviceId: string }
  | { kind: 'vault'; vaultId: string }
export interface DashboardTile {
  id: string
  /** Order in the grid, lowest first. */
  position: number
  /** Size in grid cells. */
  w: number
  h: number
  /** The user's own header; the tile's own name (token, KeepKey, vault) is shown beside it. */
  label: string
  notes: string
  links: TileLink[]
  config: TileConfig
}

export const MAX_TILES = 100, MAX_LINKS = 20, MAX_SIZE = 4, MAX_LABEL = 60, MAX_NOTES = 2000, MAX_REF = 200

const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v)
const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

/** Links open in the user's browser: only http(s), so a saved link can never be a script or a local file. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch { return null }
}

export function parseDashboardTile(input: any): { ok: true; tile: DashboardTile } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error })
  if (!input || typeof input !== 'object') return fail('tile must be an object')
  if (!str(input.id, 64) || !/^[A-Za-z0-9_-]+$/.test(input.id)) return fail('id must be 1-64 letters, digits, - or _')
  if (!int(input.position, 0, 100000)) return fail('position must be a whole number')
  if (!int(input.w, 1, MAX_SIZE) || !int(input.h, 1, MAX_SIZE)) return fail(`w and h must be 1-${MAX_SIZE}`)
  const label = input.label ?? '', notes = input.notes ?? ''
  if (typeof label !== 'string' || label.length > MAX_LABEL) return fail(`label is at most ${MAX_LABEL} characters`)
  if (typeof notes !== 'string' || notes.length > MAX_NOTES) return fail(`notes are at most ${MAX_NOTES} characters`)
  const rawLinks = input.links ?? []
  if (!Array.isArray(rawLinks) || rawLinks.length > MAX_LINKS) return fail(`at most ${MAX_LINKS} links`)
  const links: TileLink[] = []
  for (const link of rawLinks) {
    const url = safeUrl(link?.url)
    if (!url) return fail('every link must be an http or https address')
    if (typeof link.title !== 'string' || link.title.length > MAX_LABEL) return fail(`link title is at most ${MAX_LABEL} characters`)
    if (link.kind !== 'link' && link.kind !== 'trade') return fail('link kind must be "link" or "trade"')
    links.push({ title: link.title, url, kind: link.kind })
  }
  const c = input.config
  let config: TileConfig
  if (c?.kind === 'token' && str(c.caip, MAX_REF)) config = { kind: 'token', caip: c.caip }
  else if (c?.kind === 'address' && str(c.networkId, MAX_REF) && str(c.address, MAX_REF)) config = { kind: 'address', networkId: c.networkId, address: c.address }
  else if (c?.kind === 'keepkey' && str(c.deviceId, MAX_REF)) config = { kind: 'keepkey', deviceId: c.deviceId }
  else if (c?.kind === 'vault' && str(c.vaultId, MAX_REF)) config = { kind: 'vault', vaultId: c.vaultId }
  else return fail('config must be token (caip), address (networkId, address), keepkey (deviceId) or vault (vaultId)')
  return { ok: true, tile: { id: input.id, position: input.position, w: input.w, h: input.h, label, notes, links, config } }
}
