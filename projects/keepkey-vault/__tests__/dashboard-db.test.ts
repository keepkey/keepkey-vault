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

const tile = (id: string, position: number, config: any) => ({ id, position, w: 2, h: 1, label: '', notes: '', links: [], config })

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
  db.getDb()!.run("INSERT INTO dashboard_tiles (id, position, w, h, label, notes, links, config, updated_at) VALUES ('bad', 9, 1, 1, '', '', '[{\"title\":\"x\",\"url\":\"javascript:alert(1)\",\"kind\":\"link\"}]', '{\"kind\":\"token\",\"caip\":\"c\"}', 0)")
  expect(db.listDashboardTiles().some(t => t.id === 'bad')).toBe(false)
})
