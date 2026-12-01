// Audit v9 V9-12: forgetting a device removes its NFT cards, scan times and the
// images only it referenced; another device's NFTs stay.
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-forget-nfts-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('./db')
const { initNftTables, readImage, readNfts, saveImage, saveScan } = await import('./nfts')

const SOL = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const OWNER = 'DkDLGUTBX5DFgzK2wFmT2gXE8Pcpomq52URHLkad3MWU'
const card = (id: string, imageId: string) => ({ networkId: SOL, owner: OWNER, id, standard: 'token-2022', amount: '1', imageId })
const MINE = 'a'.repeat(64), SHARED = 'b'.repeat(64), THEIRS = 'c'.repeat(64)

beforeAll(() => { db.initDb() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

describe('forget device', () => {
  test('works before the NFT tables exist (they are created on first use)', () => {
    const warn = console.warn, warnings: unknown[] = []
    console.warn = (...args: unknown[]) => { warnings.push(args) }
    try { db.deleteDeviceSnapshot('never-scanned') } finally { console.warn = warn }
    expect(db.getDb()!.query("SELECT name FROM sqlite_master WHERE name = 'nfts'").get()).toBeNull()
    expect(warnings).toEqual([])
  })

  test('removes its NFTs and scan times, keeps another device\'s', () => {
    const sql = db.getDb()!
    initNftTables(sql)
    saveScan(sql, 'forget-me', SOL, OWNER, [card('65RFrsJuGyRCsxysRXr12fPDMiTrMLcEWsCLaRDtsZKK', MINE), card('EqzTLr5qphVNK3n8yAsapqewyyTpD6f2EJnCR6sVKJPR', SHARED)], 1000)
    saveScan(sql, 'keep-me', SOL, OWNER, [card('EqzTLr5qphVNK3n8yAsapqewyyTpD6f2EJnCR6sVKJPR', SHARED), card('4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', THEIRS)], 1000)
    for (const id of [MINE, SHARED, THEIRS]) saveImage(sql, id, 'image/png', new Uint8Array([1]))

    db.deleteDeviceSnapshot('forget-me')

    expect(readNfts(sql, 'forget-me', SOL, OWNER)).toEqual({ items: [], scannedAt: null })
    expect(readNfts(sql, 'keep-me', SOL, OWNER).items).toHaveLength(2)
    expect(readImage(sql, MINE)).toBeNull()
    expect(readImage(sql, SHARED)).not.toBeNull()
    expect(readImage(sql, THEIRS)).not.toBeNull()
  })
})
