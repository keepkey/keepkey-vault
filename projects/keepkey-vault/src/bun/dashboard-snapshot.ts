import type { DashboardTile } from '../shared/dashboard-tiles'
import type { ChainBalance } from '../shared/types'

export type TileValue =
  | { state: 'cached'; usd: number; asOf: number }
  /** Nothing is known for this tile yet. Never a made-up number. */
  | { state: 'unavailable' }
/** `name` is the tile's own name (the KeepKey's or vault's label); `label` stays the user's header. */
export type DashboardEntry = DashboardTile & { value: TileValue; name?: string }

/** What the dashboard shows, and what agents read over REST. A KeepKey's total comes from its last known balances. */
export function dashboardSnapshot(tiles: DashboardTile[], cachedBalances: (deviceId: string) => { balances: ChainBalance[]; updatedAt: number } | null, nameOf: (tile: DashboardTile) => string | undefined = () => undefined): DashboardEntry[] {
  return tiles.map(tile => {
    const name = nameOf(tile)
    if (tile.config.kind === 'keepkey') {
      const cached = cachedBalances(tile.config.deviceId)
      if (cached) return { ...tile, ...(name ? { name } : {}), value: { state: 'cached' as const, usd: cached.balances.reduce((sum, row) => sum + (Number.isFinite(row.balanceUsd) ? row.balanceUsd : 0), 0), asOf: cached.updatedAt } }
    }
    return { ...tile, ...(name ? { name } : {}), value: { state: 'unavailable' as const } }
  })
}

export interface DashboardGroup { id: string; name: string; tiles: DashboardEntry[] }
/** Every dashboard with its tiles, as the app and agents read them. */
export function dashboardsSnapshot(dashboards: Array<{ id: string; name: string }>, tiles: DashboardTile[], cachedBalances: Parameters<typeof dashboardSnapshot>[1], nameOf?: Parameters<typeof dashboardSnapshot>[2]): DashboardGroup[] {
  const entries = dashboardSnapshot(tiles, cachedBalances, nameOf)
  return dashboards.map(d => ({ id: d.id, name: d.name, tiles: entries.filter(t => t.dashboardId === d.id) }))
}
