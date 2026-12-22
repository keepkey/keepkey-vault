import { describe, expect, test } from 'bun:test'
import { marketPriceUsd, nativePriceFromBalance } from '../src/shared/market-price'

describe('marketPriceUsd', () => {
  test('reads the current Pioneer numeric-array response', () => {
    expect(marketPriceUsd({ data: [76096.6], success: true })).toBe(76096.6)
    expect(marketPriceUsd({ data: { data: [76096.6], success: true } })).toBe(76096.6)
  })

  test('keeps compatibility with object-shaped responses', () => {
    expect(marketPriceUsd({ data: [{ priceUsd: 70000 }] })).toBe(70000)
    expect(marketPriceUsd([{ price: '71000.25' }])).toBe(71000.25)
  })

  test('fails closed for invalid or non-positive quotes', () => {
    expect(marketPriceUsd({ data: [] })).toBe(0)
    expect(marketPriceUsd({ data: ['not-a-price'] })).toBe(0)
    expect(marketPriceUsd({ data: [-1] })).toBe(0)
  })
})

test('quote lookup accepts the requested asset only and rejects non-numeric data', () => {
  expect(marketPriceUsd({ data: { ETH: { priceUsd: 1500 }, TOKEN: { priceUsd: 2 } } }, 'TOKEN')).toBe(2)
  expect(marketPriceUsd({ ETH: { priceUsd: 1500 } }, 'TOKEN')).toBe(0)
  expect(marketPriceUsd([{ caip: 'ETH', priceUsd: 1500 }], 'TOKEN')).toBe(0)
  expect(marketPriceUsd({ priceUsd: true })).toBe(0)
})

test('native price never uses an aggregate with tokens or DeFi balances', () => {
  const row = { chainId: 'ethereum', symbol: 'ETH', address: '', balance: '2', balanceUsd: 7000 }
  expect(nativePriceFromBalance(row)).toBe(3500)
  const withTokens = { ...row, tokens: [{ balanceUsd: 3000 } as any] }
  expect(nativePriceFromBalance(withTokens)).toBe(0)
  expect(nativePriceFromBalance({ ...withTokens, nativeBalanceUsd: 4000 })).toBe(2000)
  expect(nativePriceFromBalance({ ...row, defiPositions: [{} as any] })).toBe(0)
  expect(nativePriceFromBalance({ ...row, fiatValueState: 'unavailable' })).toBe(0)
  expect(nativePriceFromBalance({ ...row, balance: '0' })).toBe(0)
})
