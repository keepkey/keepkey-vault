/** Dashboard tiles: one grid shared by every wallet. Pure validation, no I/O. */

export type TileKind = 'token' | 'address' | 'keepkey' | 'vault'
/** The case colour a KeepKey is drawn in. None is the classic black and silver. */
export const KEEPKEY_COLORS = ['gold', 'orange', 'red', 'pink', 'purple', 'blue', 'green'] as const
export type KeepKeyColor = typeof KEEPKEY_COLORS[number]
/** An address tile on every EVM network at once. */
export const ALL_EVM = 'eip155:*'
export interface TileLink { title: string; url: string; kind: 'link' | 'trade' }
export type TileConfig =
  | { kind: 'token'; caip: string }
  | { kind: 'address'; networkId: string; address: string }
  | { kind: 'keepkey'; deviceId: string; color?: KeepKeyColor }
  | { kind: 'vault'; vaultId: string }
export interface DashboardTile {
  id: string
  /** Which dashboard the tile is on. */
  dashboardId: string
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

/** One thing an address holds. `defi` rows are positions: `symbol` is the position's name and there is no amount. */
export interface AddressHolding { caip?: string; symbol: string; name: string; networkId: string; amount?: string; usd: number; icon?: string; defi?: boolean }
/** What a watched address holds. `incomplete`: at least one network did not answer, so the total may be low. */
export interface AddressPortfolio { usd: number; holdings: AddressHolding[]; count: number; incomplete: boolean; asOf: number }

export const DEFAULT_DASHBOARD = 'main', MAX_DASHBOARDS = 20, MAX_NAME = 40, MAX_TILES = 100, MAX_LINKS = 20, MAX_SIZE = 4, MAX_LABEL = 60, MAX_NOTES = 2000, MAX_REF = 200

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

const idOk = (v: unknown): v is string => str(v, 64) && /^[A-Za-z0-9_-]+$/.test(v as string)
export function parseDashboardName(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= MAX_NAME && !/[\u0000-\u001f]/.test(v) ? v.trim() : null
}

export function parseDashboardTile(input: any): { ok: true; tile: DashboardTile } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error })
  if (!input || typeof input !== 'object') return fail('tile must be an object')
  if (!idOk(input.id)) return fail('id must be 1-64 letters, digits, - or _')
  const dashboardId = input.dashboardId ?? DEFAULT_DASHBOARD
  if (!idOk(dashboardId)) return fail('dashboardId must be 1-64 letters, digits, - or _')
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
  else if (c?.kind === 'keepkey' && str(c.deviceId, MAX_REF)) config = { kind: 'keepkey', deviceId: c.deviceId, ...(KEEPKEY_COLORS.includes(c.color) ? { color: c.color } : {}) }
  else if (c?.kind === 'vault' && str(c.vaultId, MAX_REF)) config = { kind: 'vault', vaultId: c.vaultId }
  else return fail('config must be token (caip), address (networkId, address), keepkey (deviceId) or vault (vaultId)')
  return { ok: true, tile: { id: input.id, dashboardId, position: input.position, w: input.w, h: input.h, label, notes, links, config } }
}

// ── Sharing ─────────────────────────────────────────────────────────
export const DASHBOARD_FORMAT = 'keepkey-dashboard'
/** Token tiles carry nothing private. Address, KeepKey and vault tiles name the sender's own accounts and devices. */
export const isPrivateTile = (tile: DashboardTile) => tile.config.kind !== 'token'

/** `name` marks a whole-dashboard file: importing it creates a dashboard of that name. A tile file has no name. */
export function exportDashboard(tiles: DashboardTile[], includePrivate: boolean, name?: string): string {
  const shared = tiles.filter(tile => includePrivate || !isPrivateTile(tile))
    .map(({ position, w, h, label, notes, links, config }) => ({ position, w, h, label, notes, links, config }))
  return JSON.stringify({ format: DASHBOARD_FORMAT, version: 1, ...(name ? { dashboard: name } : {}), tiles: shared }, null, 2)
}

/** Reads a shared dashboard. Everything is re-validated as if typed by hand; a bad tile is skipped, never trusted.
 *  Ids are always new, so an import can never overwrite a tile the user already has. */
export function parseDashboardImport(text: string, newId: () => string): { name?: string; tiles: DashboardTile[]; skipped: string[] } {
  let data: any
  try { data = JSON.parse(text) } catch { return { tiles: [], skipped: ['Not a dashboard file'] } }
  if (data?.format !== DASHBOARD_FORMAT || data?.version !== 1 || !Array.isArray(data.tiles)) return { tiles: [], skipped: ['Not a KeepKey dashboard file'] }
  const tiles: DashboardTile[] = [], skipped: string[] = []
  data.tiles.slice(0, MAX_TILES).forEach((raw: any, i: number) => {
    const parsed = parseDashboardTile({ ...raw, id: newId() })
    if (parsed.ok) tiles.push(parsed.tile)
    else skipped.push(`Tile ${i + 1}: ${parsed.error}`)
  })
  const name = data.dashboard === undefined ? undefined : parseDashboardName(data.dashboard) ?? undefined
  return { ...(name ? { name } : {}), tiles, skipped }
}
