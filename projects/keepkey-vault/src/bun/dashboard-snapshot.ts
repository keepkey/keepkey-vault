import type { DashboardTile } from '../shared/dashboard-tiles'
import type { ChainBalance } from '../shared/types'

export type TileValue =
  | { state: 'cached'; usd: number; asOf: number }
  /** Nothing is known for this tile yet. Never a made-up number. */
  | { state: 'unavailable' }
export type DashboardEntry = DashboardTile & { value: TileValue }

/** What the dashboard shows, and what agents read over REST. A KeepKey's total comes from its last known balances. */
export function dashboardSnapshot(tiles: DashboardTile[], cachedBalances: (deviceId: string) => { balances: ChainBalance[]; updatedAt: number } | null): DashboardEntry[] {
  return tiles.map(tile => {
    if (tile.config.kind === 'keepkey') {
      const cached = cachedBalances(tile.config.deviceId)
      if (cached) return { ...tile, value: { state: 'cached' as const, usd: cached.balances.reduce((sum, row) => sum + (Number.isFinite(row.balanceUsd) ? row.balanceUsd : 0), 0), asOf: cached.updatedAt } }
    }
    return { ...tile, value: { state: 'unavailable' as const } }
  })
}
