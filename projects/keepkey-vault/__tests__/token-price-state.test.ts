// Gateway price state on token rows (CAIP price plan V1): parsed from the
// portfolio entry and persisted through tokens_json with no migration.
// Entries are synthetic, shaped like the gateway's G2 contract.
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tokenPriceFields } from '../src/shared/price-state'

const dir = mkdtempSync(join(tmpdir(), 'vault-price-state-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')

beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const DQS = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg'
const USDC = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

describe('tokenPriceFields', () => {
	test('a priced row keeps its value and carries state, source and liquidity', () => {
		expect(tokenPriceFields({ caip: USDC, valueUsd: 12.5, priceUsd: 1, priceState: 'priced', priceSource: 'coingecko-mapping', liquidityUsd: 1_000_000 }))
			.toEqual({ balanceUsd: 12.5, priceUsd: 1, priceState: 'priced', priceSource: 'coingecko-mapping', liquidityUsd: 1_000_000 })
	})

	test('an indicative row is never counted, even if the server sent a value', () => {
		const f = tokenPriceFields({ caip: DQS, valueUsd: 2_200_000, priceUsd: 1.05, priceState: 'indicative', priceSource: 'jupiter',
			priceReason: 'below-liquidity-floor', liquidityUsd: 585, illiquid: true, indicativePriceUsd: 1.05, indicativeValueUsd: 2_200_000 })
		expect(f).toMatchObject({ balanceUsd: 0, priceUsd: 0, priceState: 'indicative', priceReason: 'below-liquidity-floor',
			liquidityUsd: 585, illiquid: true, indicativePriceUsd: 1.05, indicativeValueUsd: 2_200_000 })
	})

	test('an indicative row without the illiquid flag still keeps its indicative value', () => {
		expect(tokenPriceFields({ priceState: 'indicative', indicativeValueUsd: 40 })).toMatchObject({ indicativeValueUsd: 40, balanceUsd: 0 })
		expect(tokenPriceFields({ priceState: 'indicative', indicativeValueUsd: 40 }).illiquid).toBeUndefined()
	})

	test('an unpriced row is 0 with its state; a failed row keeps the stale priced value', () => {
		expect(tokenPriceFields({ valueUsd: 9, priceUsd: 3, priceState: 'unpriced', priceReason: 'no-source' }))
			.toMatchObject({ balanceUsd: 0, priceUsd: 0, priceState: 'unpriced', priceReason: 'no-source' })
		expect(tokenPriceFields({ valueUsd: 9, priceUsd: 3, priceState: 'failed', priceReason: 'budget' }))
			.toMatchObject({ balanceUsd: 9, priceUsd: 3, priceState: 'failed' })
	})

	test('a row without a price state is legacy: value unchanged, source pioneer-legacy', () => {
		expect(tokenPriceFields({ valueUsd: '7.25', priceUsd: '0.5' })).toEqual({ balanceUsd: 7.25, priceUsd: 0.5, priceSource: 'pioneer-legacy' })
		// The existing thin-market shape still parses as before.
		expect(tokenPriceFields({ valueUsd: 0, illiquid: true, indicativePriceUsd: 2, indicativeValueUsd: 10 }))
			.toEqual({ balanceUsd: 0, priceUsd: 0, priceSource: 'pioneer-legacy', illiquid: true, indicativePriceUsd: 2, indicativeValueUsd: 10 })
	})

	test('an unknown state is legacy, and a server source cannot ride on it', () => {
		const f = tokenPriceFields({ valueUsd: 5, priceState: 'estimated', priceSource: 'coingecko-mapping' })
		expect(f.priceState).toBeUndefined()
		expect(f.priceSource).toBe('pioneer-legacy')
		expect(f.balanceUsd).toBe(5)
	})

	test('malformed optional numbers are dropped, never turned into 0 or kept negative', () => {
		const f = tokenPriceFields({ priceState: 'priced', liquidityUsd: 'abc', scaledUiMultiplier: -1, rawAmount: '12.5' })
		expect(f.liquidityUsd).toBeUndefined()
		expect(f.scaledUiMultiplier).toBeUndefined()
		expect(f.rawAmount).toBeUndefined()
		expect(tokenPriceFields({ priceState: 'priced', liquidityUsd: null }).liquidityUsd).toBeUndefined()
	})

	test('Token-2022 display fields pass through', () => {
		expect(tokenPriceFields({ priceState: 'priced', rawAmount: '1000000', scaledUiMultiplier: 1.0123 }))
			.toMatchObject({ rawAmount: '1000000', scaledUiMultiplier: 1.0123 })
	})
})

test('price state survives the tokens_json cache round trip', () => {
	const tokens = [
		{ symbol: 'DQS', name: 'DQS', balance: '2099804', caip: DQS, ...tokenPriceFields({ priceState: 'indicative', priceSource: 'jupiter', liquidityUsd: 585, illiquid: true, indicativePriceUsd: 1.05, indicativeValueUsd: 2_200_000 }) },
		{ symbol: 'HBD', name: 'Hive Dollar', balance: '6.789', caip: 'hive:beeab0de/token:HBD', ...tokenPriceFields({ priceState: 'unpriced', priceSource: 'none', priceReason: 'D6' }) },
		{ symbol: 'USDC', name: 'USD Coin', balance: '12.5', caip: USDC, ...tokenPriceFields({ valueUsd: 12.5, priceUsd: 1 }) },
	]
	db.setCachedBalances('device', [{ chainId: 'solana', symbol: 'SOL', balance: '1', balanceUsd: 200, address: 'owner', tokens } as any], undefined, Date.now())
	const back = db.getCachedBalances('device')!.balances[0].tokens!
	expect(back).toEqual(tokens.map(t => JSON.parse(JSON.stringify(t))))
	expect(back[0]).toMatchObject({ priceState: 'indicative', balanceUsd: 0, indicativeValueUsd: 2_200_000, liquidityUsd: 585 })
	expect(back[1]).toMatchObject({ priceState: 'unpriced', priceReason: 'D6' })
	expect(back[2]).toMatchObject({ priceSource: 'pioneer-legacy', balanceUsd: 12.5 })
})
