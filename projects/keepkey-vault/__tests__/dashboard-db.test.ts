import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-dashboard-'))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const tile = (id: string, position: number, config: any, dashboardId = 'main') => ({ id, dashboardId, position, w: 2, h: 1, label: '', notes: '', links: [], config })

test('tiles are stored once for every wallet, ordered, replaced by id and deleted', () => {
  db.saveDashboardTile(tile('b', 1, { kind: 'keepkey', deviceId: 'd1' }))
  db.saveDashboardTile(tile('a', 0, { kind: 'token', caip: 'eip155:1/erc20:0xabc' }))
  expect(db.listDashboardTiles().map(t => t.id)).toEqual(['a', 'b'])
  db.saveDashboardTile({ ...tile('a', 2, { kind: 'token', caip: 'eip155:1/erc20:0xabc' }), label: 'Gold', links: [{ title: 'Trade', url: 'https://jup.ag', kind: 'trade' }] })
  expect(db.listDashboardTiles().map(t => [t.id, t.label])).toEqual([['b', ''], ['a', 'Gold']])
  db.deleteDashboardTile('b')
  expect(db.listDashboardTiles().map(t => t.id)).toEqual(['a'])
})

test('a damaged row is skipped instead of reaching the UI or an agent', () => {
  db.getDb()!.run("INSERT INTO dashboard_tiles (id, dashboard_id, position, w, h, label, notes, links, config, updated_at) VALUES ('bad', 'main', 9, 1, 1, '', '', '[{\"title\":\"x\",\"url\":\"javascript:alert(1)\",\"kind\":\"link\"}]', '{\"kind\":\"token\",\"caip\":\"c\"}', 0)")
  expect(db.listDashboardTiles().some(t => t.id === 'bad')).toBe(false)
})

test('dashboards: Main exists, tiles stay on their own dashboard, deleting one removes only its tiles, the last cannot go', () => {
  expect(db.listDashboards().map(d => d.id)).toEqual(['main'])
  db.createDashboard('side', 'Side')
  db.saveDashboardTile(tile('s1', 0, { kind: 'token', caip: 'c' }, 'side'))
  expect(db.listDashboardTiles().filter(t => t.dashboardId === 'side').map(t => t.id)).toEqual(['s1'])
  expect(() => db.saveDashboardTile(tile('x', 0, { kind: 'token', caip: 'c' }, 'nope'))).toThrow('no longer exists')
  db.renameDashboard('side', 'Trading')
  expect(db.listDashboards().find(d => d.id === 'side')?.name).toBe('Trading')
  db.deleteDashboard('side')
  expect(db.listDashboardTiles().some(t => t.id === 's1')).toBe(false)
  expect(db.listDashboardTiles().some(t => t.id === 'a')).toBe(true)
  expect(() => db.deleteDashboard('main')).toThrow('at least one')
})

test('reorder sets every position on one dashboard in one call, and refuses a stale or partial list', () => {
  db.createDashboard('order', 'Order')
  for (const [i, id] of ['o1', 'o2', 'o3'].entries()) db.saveDashboardTile(tile(id, i, { kind: 'token', caip: 'c' }, 'order'))
  const ids = () => db.listDashboardTiles().filter(t => t.dashboardId === 'order').map(t => t.id)
  db.reorderDashboardTiles('order', ['o3', 'o1', 'o2'])
  expect(ids()).toEqual(['o3', 'o1', 'o2'])
  expect(() => db.reorderDashboardTiles('order', ['o1', 'o2'])).toThrow('changed')
  expect(() => db.reorderDashboardTiles('order', ['o1', 'o1', 'o2'])).toThrow('changed')
  expect(() => db.reorderDashboardTiles('order', ['o1', 'o2', 'a'])).toThrow('changed')
  expect(ids()).toEqual(['o3', 'o1', 'o2'])
  expect(db.listDashboardTiles().find(t => t.id === 'a')?.dashboardId).toBe('main')
})
