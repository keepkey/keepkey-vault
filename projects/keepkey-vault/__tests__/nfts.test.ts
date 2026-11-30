// KEEPKEY-215: NFTs are DB-first and opt-in. A scan replaces scanned cards but
// never drops one the user added by hand; ids are validated per network.
import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { addManualNft, gatewayImage, gatewayScan, initNftTables, nftKey, parseNftId, readImage, readNfts, removeManualNft, saveImage, saveScan, type NftCard } from '../src/bun/nfts'

const SOL = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const OWNER = 'DkDLGUTBX5DFgzK2wFmT2gXE8Pcpomq52URHLkad3MWU'
const MINT_A = '65RFrsJuGyRCsxysRXr12fPDMiTrMLcEWsCLaRDtsZKK', MINT_B = 'EqzTLr5qphVNK3n8yAsapqewyyTpD6f2EJnCR6sVKJPR'
const card = (id: string, extra: Partial<NftCard> = {}): NftCard => ({ networkId: SOL, owner: OWNER, id, standard: 'token-2022', amount: '1', ...extra })
const fresh = () => { const db = new Database(':memory:'); initNftTables(db); return db }

describe('NFT store', () => {
  test('a scan replaces scanned cards, keeps hand-added ones and fills them in', () => {
    const db = fresh()
    expect(readNfts(db, 'd', SOL, OWNER)).toEqual({ items: [], scannedAt: null })
    addManualNft(db, 'd', card(MINT_B, { name: 'My sword', manualImageUrl: 'https://example.org/s.png' }))
    saveScan(db, 'd', SOL, OWNER, [card(MINT_A, { name: 'Meteora Position NFT' })], 1000)
    saveScan(db, 'd', SOL, OWNER, [card(MINT_B, { name: 'Quest Sword', imageId: 'a'.repeat(64) })], 2000)
    const { items, scannedAt } = readNfts(db, 'd', SOL, OWNER)
    expect(scannedAt).toBe(2000)
    // MINT_A left the wallet; MINT_B keeps the user's name and link and gains the scanned image.
    expect(items.map(i => [i.id, i.name, i.manual, i.imageId, i.manualImageUrl])).toEqual([[MINT_B, 'Quest Sword', true, 'a'.repeat(64), 'https://example.org/s.png']])
    saveScan(db, 'd', SOL, OWNER, [], 3000)
    expect(readNfts(db, 'd', SOL, OWNER).items.map(i => i.id)).toEqual([MINT_B])
    removeManualNft(db, 'd', SOL, OWNER, MINT_B)
    expect(readNfts(db, 'd', SOL, OWNER).items).toEqual([])
  })

  test('another device or owner never sees these cards; images are kept once fetched', () => {
    const db = fresh()
    saveScan(db, 'd', SOL, OWNER, [card(MINT_A)])
    expect(readNfts(db, 'other', SOL, OWNER).items).toEqual([])
    saveImage(db, 'b'.repeat(64), 'image/png', new Uint8Array([1, 2, 3]))
    expect(readImage(db, 'b'.repeat(64))).toMatchObject({ type: 'image/png' })
    expect(readImage(db, 'c'.repeat(64))).toBeNull()
  })

  test('hand-entered ids are checked per network', () => {
    expect(parseNftId(SOL, ` ${MINT_A} `)).toEqual({ id: MINT_A })
    expect(() => parseNftId(SOL, '0xabc')).toThrow('mint address')
    expect(parseNftId('eip155:1', '0xABC0000000000000000000000000000000000001 # 42')).toEqual({ id: '0xabc0000000000000000000000000000000000001:42', contract: '0xabc0000000000000000000000000000000000001', tokenId: '42' })
    expect(() => parseNftId('eip155:1', '0xabc:1')).toThrow('contract address and token id')
    expect(() => parseNftId('cosmos:cosmoshub-4', 'x')).toThrow('not supported')
    expect(nftKey(SOL, MINT_A)).toBe(`${SOL}/nft:${MINT_A}`.toLowerCase())
  })
})

describe('NFT gateway calls', () => {
  test('scan posts the address with the query key; errors carry the gateway message', async () => {
    const seen: any[] = []
    const ok = (async (url: string, init: any) => { seen.push([url, init.headers.Authorization, JSON.parse(init.body)]); return Response.json({ items: [card(MINT_A)] }) }) as unknown as typeof fetch
    expect((await gatewayScan('https://api.keepkey.info/', 'qk', SOL, OWNER, false, ok)).map(i => i.id)).toEqual([MINT_A])
    expect(seen).toEqual([['https://api.keepkey.info/api/v1/nfts/scan', 'qk', { networkId: SOL, address: OWNER, force: false }]])
    const bad = (async () => Response.json({ error: { message: 'Invalid Solana address' } }, { status: 400 })) as unknown as typeof fetch
    await expect(gatewayScan('https://x', 'qk', SOL, 'nope', false, bad)).rejects.toThrow('Invalid Solana address')
  })

  test('images: only image types, only well-formed ids', async () => {
    const png = (async () => new Response(new Uint8Array([9]), { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch
    expect((await gatewayImage('https://x', 'qk', 'a'.repeat(64), png)).type).toBe('image/png')
    const svg = (async () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })) as unknown as typeof fetch
    await expect(gatewayImage('https://x', 'qk', 'a'.repeat(64), svg)).rejects.toThrow('unavailable')
    await expect(gatewayImage('https://x', 'qk', '../etc', png)).rejects.toThrow('Unknown image')
  })
})
