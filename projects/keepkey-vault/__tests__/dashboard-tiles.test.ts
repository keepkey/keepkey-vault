import { describe, expect, test } from 'bun:test'
import { parseDashboardTile, safeUrl, MAX_LINKS } from '../src/shared/dashboard-tiles'

const base = { id: 't1', position: 0, w: 2, h: 1, config: { kind: 'token', caip: 'eip155:1/erc20:0xabc' } }

describe('dashboard tiles', () => {
  test('accepts each kind and fills defaults', () => {
    for (const config of [base.config, { kind: 'address', networkId: 'eip155:1', address: '0xabc' }, { kind: 'keepkey', deviceId: 'd1' }, { kind: 'vault', vaultId: 'v1' }]) {
      const r = parseDashboardTile({ ...base, config })
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.tile).toMatchObject({ label: '', notes: '', links: [], config })
    }
  })
  test('links are http(s) only, so a saved link is never a script or file', () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://x.y', 'not a url', '']) {
      expect(safeUrl(url)).toBeNull()
      expect(parseDashboardTile({ ...base, links: [{ title: 'x', url, kind: 'link' }] }).ok).toBe(false)
    }
    expect(safeUrl('https://dexscreener.com/solana/abc')).toBe('https://dexscreener.com/solana/abc')
    expect(parseDashboardTile({ ...base, links: [{ title: 'Trade', url: 'https://jup.ag', kind: 'trade' }] }).ok).toBe(true)
  })
  test('rejects bad sizes, ids, kinds, limits and unknown config', () => {
    const bad = (patch: any) => expect(parseDashboardTile({ ...base, ...patch }).ok).toBe(false)
    bad({ w: 0 }); bad({ h: 5 }); bad({ w: 1.5 }); bad({ id: 'a b' }); bad({ id: '' }); bad({ position: -1 })
    bad({ label: 'x'.repeat(61) }); bad({ notes: 'x'.repeat(2001) })
    bad({ links: Array.from({ length: MAX_LINKS + 1 }, () => ({ title: 'a', url: 'https://a.b', kind: 'link' })) })
    bad({ links: [{ title: 'a', url: 'https://a.b', kind: 'other' }] })
    bad({ config: { kind: 'wallet', id: 'x' } }); bad({ config: { kind: 'token' } }); bad({ config: undefined })
    expect(parseDashboardTile(null).ok).toBe(false)
  })
})

import { exportDashboard, parseDashboardImport } from '../src/shared/dashboard-tiles'
describe('sharing a dashboard', () => {
  const tile = (id: string, config: any) => ({ id, dashboardId: 'main', position: 0, w: 1, h: 1, label: 'L', notes: 'n', links: [{ title: 'T', url: 'https://jup.ag', kind: 'trade' as const }], config })
  const tiles = [tile('a', { kind: 'token', caip: 'c' }), tile('b', { kind: 'address', networkId: 'eip155:1', address: '0xabc' }), tile('c', { kind: 'keepkey', deviceId: 'SERIAL' })]
  test('a share leaves out accounts and devices unless asked, and carries no ids', () => {
    const shared = JSON.parse(exportDashboard(tiles as any, false))
    expect(shared.tiles).toHaveLength(1); expect(JSON.stringify(shared)).not.toContain('SERIAL'); expect(shared.tiles[0].id).toBeUndefined()
    expect(JSON.parse(exportDashboard(tiles as any, true)).tiles).toHaveLength(3)
  })
  test('an import gets new ids and drops anything that fails validation', () => {
    let n = 0
    const text = JSON.stringify({ format: 'keepkey-dashboard', version: 1, tiles: [
      { position: 0, w: 1, h: 1, config: { kind: 'token', caip: 'c' } },
      { position: 1, w: 1, h: 1, links: [{ title: 'x', url: 'javascript:alert(1)', kind: 'link' }], config: { kind: 'token', caip: 'c' } },
      { position: 2, w: 9, h: 1, config: { kind: 'token', caip: 'c' } },
    ] })
    const r = parseDashboardImport(text, () => `n${n++}`)
    expect(r.tiles.map(x => x.id)).toEqual(['n0']); expect(r.skipped).toHaveLength(2)
  })
  test('a whole-dashboard file names its dashboard, a tile file does not', () => {
    expect(JSON.parse(exportDashboard(tiles as any, false, 'Trading')).dashboard).toBe('Trading')
    expect(JSON.parse(exportDashboard([tiles[0]] as any, true)).dashboard).toBeUndefined()
    expect(parseDashboardImport(exportDashboard(tiles as any, false, 'Trading'), () => 'n').name).toBe('Trading')
    expect(parseDashboardImport(exportDashboard(tiles as any, false, 'x'.repeat(41)), () => 'n').name).toBeUndefined()
  })
  test('anything else is refused whole', () => {
    for (const bad of ['', 'nope', '{"format":"other","version":1,"tiles":[]}', '{"format":"keepkey-dashboard","version":2,"tiles":[]}']) expect(parseDashboardImport(bad, () => 'x').tiles).toEqual([])
  })
})

test('a KeepKey tile keeps a known colour and drops anything else', () => {
  const tile = (color?: unknown) => { const r = parseDashboardTile({ id: 'k', position: 0, w: 1, h: 1, config: { kind: 'keepkey', deviceId: 'd', color } }); return r.ok ? r.tile.config : r.error }
  expect(tile('blue')).toEqual({ kind: 'keepkey', deviceId: 'd', color: 'blue' })
  expect(tile('url(javascript:1)')).toEqual({ kind: 'keepkey', deviceId: 'd' })
  expect(tile()).toEqual({ kind: 'keepkey', deviceId: 'd' })
})
