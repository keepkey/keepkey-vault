import { expect, test } from 'bun:test'
import { savedCustomCaips, withLocalTokens } from '../src/shared/local-tokens'

const GOLD = '0x2218b3908b2f33b75241397a26fb27383cd8b35c'
const saved = savedCustomCaips([{ networkId: 'eip155:8453', contractAddress: GOLD }])
const gold = (balance: string, extra = {}) => ({ caip: `eip155:8453/erc20:${GOLD}`, symbol: 'GOLD', name: 'Gold', balance, balanceUsd: 1, priceUsd: 1, ...extra }) as any
const usdc = { caip: 'eip155:8453/erc20:0xaa', symbol: 'USDC', name: 'USDC', balance: '5', balanceUsd: 5, priceUsd: 1 } as any

test('a saved token the gateway returns is stamped local with the confirmation time', () => {
  const out = withLocalTokens(undefined, [gold('1.5'), usdc], saved, 1000)
  expect(out.find(t => t.symbol === 'GOLD')).toMatchObject({ local: true, localUpdatedAt: 1000, balance: '1.5' })
  expect(out.find(t => t.symbol === 'USDC').local).toBeUndefined()
})

test('a saved token the gateway omits keeps its last stored balance and its old stamp', () => {
  const previous = withLocalTokens(undefined, [gold('1.5')], saved, 1000)
  const out = withLocalTokens(previous, [usdc], saved, 2000)
  expect(out.find(t => t.symbol === 'GOLD')).toMatchObject({ balance: '1.5', localUpdatedAt: 1000 })
})

test('a removed custom token is not carried over, and nothing is invented', () => {
  const previous = withLocalTokens(undefined, [gold('1.5')], saved, 1000)
  expect(withLocalTokens(previous, [usdc], new Set(), 2000).map(t => t.symbol)).toEqual(['USDC'])
  expect(withLocalTokens(undefined, [usdc], saved, 2000).map(t => t.symbol)).toEqual(['USDC'])
})
