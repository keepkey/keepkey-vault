import { describe, it, expect } from 'bun:test'
import { detectSpamToken, categorizeTokens } from './spamFilter'

// The canonical issuer contracts. If the discovery catalog loses one of these,
// the vault brands a real stablecoin "SCAM" in the user's token list — which is
// exactly how USDT-on-Gnosis got flagged.
const CANONICAL: Array<[string, string]> = [
	['USDT eth',    'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7'],
	['USDT op',     'eip155:10/erc20:0x94b008aa00579c1307b0ef2c499ad98a8ce58e58'],
	['USDT polygon','eip155:137/erc20:0xc2132d05d31c914a87c6611c10748aeb04b58e8f'],
	['USDT arb',    'eip155:42161/erc20:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9'],
	['USDT avax',   'eip155:43114/erc20:0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7'],
	['USDT base',   'eip155:8453/erc20:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2'],
	['USDT bsc',    'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'],
	['USDT gnosis', 'eip155:100/erc20:0x4ecaba5870353805a9f068101a40e0f32ed605c6'],
	['USDC eth',    'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'],
	['USDC op',     'eip155:10/erc20:0x0b2c639c533813f4aa9d7837caf62653d097ff85'],
	['USDC polygon','eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359'],
	['USDC arb',    'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831'],
	['USDC avax',   'eip155:43114/erc20:0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e'],
	['USDC base',   'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
	['USDC bsc',    'eip155:56/erc20:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'],
	['USDC gnosis', 'eip155:100/erc20:0xddafbb505ad214d7b80b1f830fccc89b60fb7a83'],
]

describe('detectSpamToken', () => {
	for (const [label, caip] of CANONICAL) {
		it(`does not flag ${label}`, () => {
			expect(detectSpamToken({ caip } as any).isSpam).toBe(false)
		})
	}

	it('flags an unknown contract', () => {
		expect(detectSpamToken({ caip: 'eip155:100/erc20:0xdeadbeef00000000000000000000000000000000' } as any).isSpam).toBe(true)
	})

	// Regression: the catalog used to carry this BSC contract as symbol "USDT" while
	// the contract itself declares "USD.T" / "TENTER USD.T" and is unlisted on
	// CoinGecko — i.e. we were whitelisting a Tether lookalike. Removed in
	// pioneer-discovery 10.3.2. If a catalog regeneration reintroduces it, fail here.
	it('flags the TENTER USD.T impersonator on BSC', () => {
		expect(detectSpamToken({ caip: 'eip155:56/bep20:0x5e0a1d876557cf43c66c08c8a247bc4954eca8bd' } as any).isSpam).toBe(true)
	})

	// The genuine BSC USDT must survive that removal.
	it('does not flag real BSC USDT', () => {
		expect(detectSpamToken({ caip: 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955' } as any).isSpam).toBe(false)
	})
})

describe('categorizeTokens', () => {
	const unpriced = { caip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg', balance: '2099804', balanceUsd: 0 } as any
	it('shows a token marked safe even when it has no price', () => {
		const { clean, spam, zeroValue } = categorizeTokens([unpriced], new Map([[unpriced.caip.toLowerCase(), 'visible' as const]]))
		expect([clean.length, spam.length, zeroValue.length]).toEqual([1, 0, 0])
	})
	it('an illiquid token with an indicative value is listed, and its value stays out of the total', () => {
		const gold = { caip: 'eip155:8453/erc20:0x2218b3908b2f33b75241397a26fb27383cd8b35c', balance: '4199617', balanceUsd: 0, illiquid: true, indicativeValueUsd: 10_000_000 } as any
		const { clean, zeroValue } = categorizeTokens([gold], new Map([[gold.caip, 'visible' as const]]))
		expect(clean).toHaveLength(1)
		expect(clean.reduce((sum, t) => sum + (t.balanceUsd || 0), 0)).toBe(0)
		expect(categorizeTokens([{ ...gold, illiquid: false }]).zeroValue.length + categorizeTokens([{ ...gold, illiquid: false }]).spam.length).toBe(1)
		expect(zeroValue).toHaveLength(0)
	})
	it('still files an unmarked unpriced token away', () => {
		const { clean } = categorizeTokens([unpriced])
		expect(clean).toHaveLength(0)
	})
})

// CAIP price plan V2: buckets driven by the gateway's price state (synthetic rows).
describe('categorizeTokens with price state', () => {
	const NOT_LISTED = 'eip155:8453/erc20:0x1111111111111111111111111111111111111111'
	const USDC = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
	const DQS = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg'
	const bucketOf = (t: any, overrides?: Map<string, 'visible' | 'hidden'>) => {
		const b = categorizeTokens([t], overrides) as Record<string, unknown[]>
		return Object.keys(b).filter(k => b[k].length > 0)
	}

	it('shows HBD as unpriced, by its exact CAIP only', () => {
		const hbd = { caip: 'hive:beeab0de/token:HBD', balance: '6.789', balanceUsd: 0, priceState: 'unpriced', priceSource: 'none' } as any
		expect(detectSpamToken(hbd).isSpam).toBe(false)
		expect(bucketOf(hbd)).toEqual(['unpriced'])
		expect(detectSpamToken({ ...hbd, caip: 'hive:beeab0de/token:hbd' }).isSpam).toBe(true)
		expect(detectSpamToken({ ...hbd, caip: 'hive:beeab0de/token:HBDX' }).isSpam).toBe(true)
	})

	it('a user-hidden HBD stays hidden', () => {
		const hbd = { caip: 'hive:beeab0de/token:HBD', balance: '1', balanceUsd: 0, priceState: 'unpriced' } as any
		expect(bucketOf(hbd, new Map([['hive:beeab0de/token:hbd', 'hidden' as const]]))).toEqual(['spam'])
	})

	it('legacy rows (no priceState) bucket exactly as before', () => {
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 1 })).toEqual(['clean'])
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0 })).toEqual(['zeroValue'])
		expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 50 })).toEqual(['spam'])
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0, illiquid: true, indicativeValueUsd: 5 })).toEqual(['clean'])
	})

	it('a Pioneer-fallback row buckets as legacy, whatever its source label', () => {
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 1, priceSource: 'pioneer-legacy' })).toEqual(['clean'])
		expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 50, priceSource: 'pioneer-legacy' })).toEqual(['spam'])
	})

	it('a pool-priced token outside discovery goes to review, outside totals', () => {
		const pool = { caip: NOT_LISTED, balance: '100', balanceUsd: 250, priceState: 'priced', priceSource: 'jupiter' } as any
		const r = detectSpamToken(pool)
		expect([r.isSpam, r.level]).toEqual([true, 'possible'])
		const { clean, review } = categorizeTokens([pool])
		expect(review).toHaveLength(1)
		expect(clean.reduce((s, t) => s + t.balanceUsd, 0)).toBe(0)
		// A priced row with no source is not trusted either.
		expect(bucketOf({ ...pool, priceSource: undefined })).toEqual(['review'])
	})

	it('an exact-contract listing outside discovery is clean', () => {
		// The gateway's own names (sources.ts mappingSource, token-price.ts).
		for (const priceSource of ['coingecko-mapping', 'coingecko-token-price']) {
			expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 3, priceState: 'priced', priceSource })).toEqual(['clean'])
		}
		// A name the gateway never sends is not trusted.
		expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 3, priceState: 'priced', priceSource: 'mapping' })).toEqual(['review'])
	})

	it('an indicative token is shown but stays suspect when not in discovery', () => {
		const dqs = { caip: DQS, balance: '2099804', balanceUsd: 0, priceState: 'indicative', illiquid: true, indicativeValueUsd: 2_200_000 } as any
		expect(bucketOf(dqs)).toEqual(['indicative'])
		expect(detectSpamToken(dqs).level).toBe('possible')
		expect(bucketOf({ ...dqs, caip: USDC })).toEqual(['indicative'])
	})

	it('unpriced, failed and priced-at-0 rows in discovery land apart', () => {
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0, priceState: 'unpriced' })).toEqual(['unpriced'])
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0, priceState: 'failed' })).toEqual(['unpriced'])
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0.99, priceState: 'failed' })).toEqual(['clean'])
		expect(bucketOf({ caip: USDC, balance: '1', balanceUsd: 0, priceState: 'priced', priceSource: 'coingecko-mapping' })).toEqual(['zeroValue'])
	})

	it('unpriced and failed tokens outside discovery stay spam', () => {
		expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 0, priceState: 'unpriced' })).toEqual(['spam'])
		expect(bucketOf({ caip: NOT_LISTED, balance: '1', balanceUsd: 4, priceState: 'failed' })).toEqual(['spam'])
	})
})
