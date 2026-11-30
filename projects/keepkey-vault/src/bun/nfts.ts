/**
 * NFTs (KEEPKEY-215). Opt-in and DB-first:
 *  - Nothing is fetched until the user presses "Scan for NFTs" (scanNfts).
 *  - Every read (getNfts) comes from the local DB; images too, once fetched.
 *  - Data and images come only from the KeepKey gateway (/api/v1/nfts/*),
 *    which caches holdings 24 h and metadata/images 30 days.
 *  - A user can add an NFT by hand (mint, or contract:tokenId); a scan never
 *    removes it and fills in what it finds.
 * Hide / mark safe / rename reuse the token tables with the key nftKey().
 */
import type { Database } from 'bun:sqlite'
import type { NftCard } from '../shared/nfts'
export { nftKey, type NftCard } from '../shared/nfts'

const SOLANA_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const EVM_NFT = /^0x[0-9a-fA-F]{40}:\d{1,78}$/

/** Validates a hand-entered NFT id for a network and returns it normalized. */
export function parseNftId(networkId: string, raw: string): { id: string; contract?: string; tokenId?: string } {
	const value = raw.trim()
	if (networkId.startsWith('solana:')) {
		if (!SOLANA_MINT.test(value)) throw new Error('Enter the NFT mint address')
		return { id: value }
	}
	if (networkId.startsWith('eip155:')) {
		const [contract, tokenId] = value.replace(/\s+/g, '').replace(/[#/]/, ':').split(':')
		const id = `${contract?.toLowerCase()}:${tokenId}`
		if (!EVM_NFT.test(id)) throw new Error('Enter the contract address and token id, as 0x…:123')
		return { id, contract: contract.toLowerCase(), tokenId }
	}
	throw new Error('NFTs are not supported on this network')
}

export function initNftTables(db: Database): void {
	db.exec(`CREATE TABLE IF NOT EXISTS nfts (
		device_id TEXT NOT NULL, network_id TEXT NOT NULL, owner TEXT NOT NULL, id TEXT NOT NULL,
		card_json TEXT NOT NULL, manual INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
		PRIMARY KEY (device_id, network_id, owner, id))`)
	db.exec(`CREATE TABLE IF NOT EXISTS nft_scans (
		device_id TEXT NOT NULL, network_id TEXT NOT NULL, owner TEXT NOT NULL, scanned_at INTEGER NOT NULL,
		PRIMARY KEY (device_id, network_id, owner))`)
	db.exec(`CREATE TABLE IF NOT EXISTS nft_images (image_id TEXT PRIMARY KEY, type TEXT NOT NULL, bytes BLOB NOT NULL, fetched_at INTEGER NOT NULL)`)
}

export function readNfts(db: Database, deviceId: string, networkId: string, owner: string): { items: NftCard[]; scannedAt: number | null } {
	const rows = db.query('SELECT card_json FROM nfts WHERE device_id = ? AND network_id = ? AND owner = ?').all(deviceId, networkId, owner) as Array<{ card_json: string }>
	const scan = db.query('SELECT scanned_at FROM nft_scans WHERE device_id = ? AND network_id = ? AND owner = ?').get(deviceId, networkId, owner) as { scanned_at: number } | null
	const items = rows.flatMap(r => { try { return [JSON.parse(r.card_json) as NftCard] } catch { return [] } })
	return { items, scannedAt: scan?.scanned_at ?? null }
}

/** Replaces the scanned NFTs; hand-added ones stay, taking any details the scan found. */
export function saveScan(db: Database, deviceId: string, networkId: string, owner: string, scanned: NftCard[], at = Date.now()): void {
	const manual = new Map(readNfts(db, deviceId, networkId, owner).items.filter(i => i.manual).map(i => [i.id, i]))
	db.transaction(() => {
		db.run('DELETE FROM nfts WHERE device_id = ? AND network_id = ? AND owner = ? AND manual = 0', [deviceId, networkId, owner])
		for (const card of scanned) {
			const mine = manual.get(card.id)
			const merged: NftCard = mine ? { ...card, manual: true, name: card.name || mine.name, manualImageUrl: mine.manualImageUrl } : card
			db.run('INSERT OR REPLACE INTO nfts (device_id, network_id, owner, id, card_json, manual, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				[deviceId, networkId, owner, card.id, JSON.stringify(merged), mine ? 1 : 0, at])
		}
		db.run('INSERT OR REPLACE INTO nft_scans (device_id, network_id, owner, scanned_at) VALUES (?, ?, ?, ?)', [deviceId, networkId, owner, at])
	})()
}

export function addManualNft(db: Database, deviceId: string, card: NftCard): void {
	db.run('INSERT OR REPLACE INTO nfts (device_id, network_id, owner, id, card_json, manual, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
		[deviceId, card.networkId, card.owner, card.id, JSON.stringify({ ...card, manual: true }), Date.now()])
}

/** Removes a hand-added NFT (scanned ones are hidden instead). */
export function removeManualNft(db: Database, deviceId: string, networkId: string, owner: string, id: string): void {
	db.run('DELETE FROM nfts WHERE device_id = ? AND network_id = ? AND owner = ? AND id = ? AND manual = 1', [deviceId, networkId, owner, id])
}

export function readImage(db: Database, imageId: string): { type: string; bytes: Uint8Array } | null {
	return db.query('SELECT type, bytes FROM nft_images WHERE image_id = ?').get(imageId) as { type: string; bytes: Uint8Array } | null
}

export function saveImage(db: Database, imageId: string, type: string, bytes: Uint8Array): void {
	db.run('INSERT OR REPLACE INTO nft_images (image_id, type, bytes, fetched_at) VALUES (?, ?, ?, ?)', [imageId, type, bytes, Date.now()])
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

/** Gateway calls. The scan is the only one that reaches a provider, and only on the user's press. */
export async function gatewayScan(base: string, queryKey: string, networkId: string, address: string, force: boolean, fetchImpl: typeof fetch = fetch): Promise<NftCard[]> {
	const response = await fetchImpl(`${base.replace(/\/$/, '')}/api/v1/nfts/scan`, {
		method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: queryKey },
		body: JSON.stringify({ networkId, address, force }), signal: AbortSignal.timeout(90_000),
	})
	const body = await response.json().catch(() => null) as any
	if (!response.ok) throw new Error(body?.error?.message || `NFT scan failed (${response.status})`)
	return (Array.isArray(body?.items) ? body.items : []) as NftCard[]
}

export async function gatewayImage(base: string, queryKey: string, imageId: string, fetchImpl: typeof fetch = fetch): Promise<{ type: string; bytes: Uint8Array }> {
	if (!/^[0-9a-f]{64}$/.test(imageId)) throw new Error('Unknown image')
	const response = await fetchImpl(`${base.replace(/\/$/, '')}/api/v1/nfts/image/${imageId}`, { headers: { Authorization: queryKey }, signal: AbortSignal.timeout(30_000) })
	const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
	if (!response.ok || !IMAGE_TYPES.has(type)) throw new Error(`NFT image unavailable (${response.status})`)
	return { type, bytes: new Uint8Array(await response.arrayBuffer()) }
}
