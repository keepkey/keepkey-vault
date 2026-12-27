import { expect, test } from 'bun:test'
import { addressChains, buildAddressPortfolio, createAddressPortfolioReader } from './address-portfolio'

const chain = (id: string, n: number, family = 'evm', extra = {}) => ({ id, caip: `eip155:${n}/slip44:60`, networkId: `eip155:${n}`, symbol: 'ETH', coin: id, chainFamily: family, ...extra })
const eth = chain('ethereum', 1), base = chain('base', 8453)
const btc = { ...chain('bitcoin', 0, 'utxo'), caip: 'bip122:x/slip44:0', networkId: 'bip122:x' }
const USDC = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const isToken = (e: any) => !e.caip.includes('slip44')
const parse = (e: any) => ({ symbol: e.symbol, name: e.symbol, caip: e.caip, balance: String(e.balance), balanceUsd: e.valueUsd, priceUsd: 1, priceState: e.priceState }) as any
const build = (snapshots: any[], chains = [eth, base]) => buildAddressPortfolio(chains as any, snapshots, parse, isToken, new Map(), 7)

test('the multichain tile reads every built-in EVM network; any other tile only its own', () => {
  const all = [btc, eth, base, chain('evm-custom-5', 5), chain('old', 9, 'evm', { hidden: true })] as any
  expect(addressChains('eip155:*', all).map(c => c.id)).toEqual(['ethereum', 'base'])
  expect(addressChains('eip155:8453', all).map(c => c.id)).toEqual(['base'])
  expect(addressChains('bip122:x', all).map(c => c.id)).toEqual(['bitcoin'])
  expect(addressChains('eip155:777', all)).toEqual([])
})

test('coins, trusted tokens and DeFi add up, largest first; spam, zero, repeats and other networks do not count', () => {
  const out = build([{ failed: false, entries: [
    { caip: eth.caip, balance: '0.5', valueUsd: 1000 }, { caip: eth.caip, balance: '0.5', valueUsd: 1000 }, { caip: base.caip, balance: '0', valueUsd: 0 },
    { caip: USDC, symbol: 'USDC', balance: 1500, valueUsd: 1500, priceState: 'priced' }, { caip: USDC.toUpperCase().replace('EIP155', 'eip155').replace('ERC20:0X', 'erc20:0x'), symbol: 'USDC', balance: 1500, valueUsd: 1500, priceState: 'priced' },
    { caip: 'eip155:1/erc20:0x' + '9'.repeat(40), symbol: 'FREE', balance: 1, valueUsd: 9e9 }, { caip: 'eip155:777/slip44:60', balance: 4, valueUsd: 4 },
  ], defi: [{ displayName: 'Pool', protocol: 'Aave', networkId: 'eip155:8453', balanceUsd: 20 }, { displayName: 'Thin', networkId: 'eip155:1', balanceUsd: 900, illiquid: true }] }])
  expect(out.holdings.map(h => [h.symbol, h.usd])).toEqual([['USDC', 1500], ['ETH', 1000], ['Pool', 20]])
  expect(out).toMatchObject({ usd: 2520, count: 3, incomplete: false, asOf: 7 })
})

test('a network that did not answer marks the total incomplete', () => {
  expect(build([{ failed: true, entries: [], defi: [] }]).incomplete).toBe(true)
})

test('reads are shared, kept five minutes, and an empty failure never replaces a good result', async () => {
  let at = 0, reads = 0, next: any = { usd: 5, holdings: [{}], count: 1, incomplete: false, asOf: 0 }
  const get = createAddressPortfolioReader(async () => { reads++; return { ...next, asOf: at } }, () => at)
  await Promise.all([get('eip155:1', '0xAB'), get('eip155:1', '0xab')])
  expect(reads).toBe(1)
  at = 299_000; await get('eip155:1', '0xAB'); expect(reads).toBe(1)
  await get('eip155:1', '0xAB', true); expect(reads).toBe(2)
  next = { usd: 0, holdings: [], count: 0, incomplete: true }
  expect((await get('eip155:1', '0xAB', true)).usd).toBe(5)
})
