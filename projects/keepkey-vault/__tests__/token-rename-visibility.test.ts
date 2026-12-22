// The asset page's rename pencil is for tokens the providers can't name (a mint
// shown as "2kma6V"), and for one the user already named so it can be cleared —
// never for a well-known token like USDT.
import { describe, expect, test } from 'bun:test'
import { displayTokenSymbol, canRenameToken, genericTokenInfo } from '../src/shared/token-identity'

const MINT = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg'
const USDT = 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7'

describe('rename pencil', () => {
  test('hidden on a token the provider named', () => {
    expect(canRenameToken({ caip: USDT, symbol: 'USDT', name: 'Tether USD' })).toBe(false)
    expect(canRenameToken({ caip: 'eip155:56/bep20:0x55d398326f99059ff775485246999027b3197955', symbol: 'USDT', name: 'Binance-Peg BSC-USD' })).toBe(false)
  })

  test('shown on a token with no provider name or symbol', () => {
    expect(canRenameToken({ caip: MINT, symbol: '2kma6V', name: 'Solana token' })).toBe(true)
    expect(canRenameToken({ caip: MINT, symbol: '2kma6V', name: '2kma6V' })).toBe(true)
    expect(canRenameToken({ caip: USDT, symbol: '???', name: 'Unknown Token' })).toBe(true)
    expect(canRenameToken({ caip: USDT, symbol: '', name: '' })).toBe(true)
  })

  test('shown on a token the user already named, so the name can be cleared', () => {
    expect(canRenameToken({ caip: MINT, symbol: 'DQS', name: 'DQS token', customName: true })).toBe(true)
    expect(canRenameToken({ caip: MINT, symbol: 'DQS', name: 'DQS token' }, 'DQS')).toBe(true)
  })

  test('the backend uses the same rule for "generic" token info', () => {
    expect(genericTokenInfo({ caip: MINT, symbol: '2kma6V', name: 'x' })).toBe(true)
    expect(genericTokenInfo({ caip: USDT, symbol: 'USDT', name: 'Tether USD' })).toBe(false)
  })
})

test('clearing an override immediately restores the provider symbol', () => {
  const token = { name: 'USD Coin', symbol: 'My USD', providerSymbol: 'USDC', customName: true }
  expect(displayTokenSymbol(token, '')).toBe('USDC')
  expect(canRenameToken(token, '')).toBe(false)
})
