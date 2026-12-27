import { describe, expect, test } from 'bun:test'
import type { AssetEntry } from '../../shared/swap-discovery'
import { networksForAddress, searchTokens } from './tile-search'

const token = (symbol: string, name: string, chainId: string) => ({ symbol, name, chainId, caip: `${chainId}/erc20:0x${symbol}`, decimals: 6, isNative: false, availability: { status: 'unknown', providers: [] } }) as unknown as AssetEntry
const list = [token('aUSDC', 'Aave USDC', 'eip155:1'), token('USDCx', 'Wrapped', 'eip155:1'), token('USDC', 'USD Coin', 'eip155:1'), token('USDC', 'USD Coin', 'eip155:8453')]

describe('token search', () => {
  test('exact symbol, then prefix, then the rest', () => {
    expect(searchTokens(list, 'usdc').map(e => e.symbol)).toEqual(['USDC', 'USDC', 'USDCx', 'aUSDC'])
  })
  test('a network name narrows it, in any order', () => {
    for (const query of ['usdc base', 'Base USDC']) expect(searchTokens(list, query).map(e => e.chainId)).toEqual(['eip155:8453'])
    expect(searchTokens(list, 'usdc nowhere')).toEqual([])
  })
})

describe('pasted address', () => {
  const ids = (text: string) => networksForAddress(text).chains.map(c => c.id)
  test('names the networks it can be on', () => {
    expect(ids('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')).toEqual(['bitcoin'])
    expect(ids('0x71c4a09be2d5530fe1a7c2b66d0934fae58b1d20')).toContain('base')
    expect(ids('0x71c4a09be2d5530fe1a7c2b66d0934fae58b1d20')).not.toContain('bitcoin')
  })
  test('a typo is refused and said', () => {
    expect(networksForAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyx')).toEqual({ chains: [], mistyped: true })
  })
  test('a word or a name is not an address', () => {
    for (const text of ['', 'cannabis', 'my savings account at the bank']) expect(networksForAddress(text)).toEqual({ chains: [], mistyped: false })
  })
})
