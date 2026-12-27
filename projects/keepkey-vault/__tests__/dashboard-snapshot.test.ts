import { expect, test } from 'bun:test'
import { dashboardSnapshot, dashboardsSnapshot, tokenHeld } from '../src/bun/dashboard-snapshot'

const t = (id: string, config: any, dashboardId = 'main') => ({ id, dashboardId, position: 0, w: 1, h: 1, label: '', notes: '', links: [], config })

test('a KeepKey tile totals its last known balances; other tiles say unavailable instead of guessing', () => {
  const out = dashboardSnapshot(
    [t('k', { kind: 'keepkey', deviceId: 'd1' }), t('k2', { kind: 'keepkey', deviceId: 'gone' }), t('tok', { kind: 'token', caip: 'c' })],
    id => id === 'd1' ? { updatedAt: 5, balances: [{ balanceUsd: 10.5 }, { balanceUsd: 4 }, { balanceUsd: NaN }] as any } : null)
  expect(out.map(e => e.value)).toEqual([{ state: 'cached', usd: 14.5, asOf: 5 }, { state: 'unavailable' }, { state: 'unavailable' }])
})

test('tiles are grouped under their own dashboard, empty dashboards included', () => {
  const out = dashboardsSnapshot([{ id: 'main', name: 'Main' }, { id: 'x', name: 'X' }, { id: 'e', name: 'Empty' }], [t('a', { kind: 'token', caip: 'c' }), t('b', { kind: 'token', caip: 'c' }, 'x')], () => null)
  expect(out.map(d => [d.id, d.tiles.map(e => e.id)])).toEqual([['main', ['a']], ['x', ['b']], ['e', []]])
})

test('a token tile adds up what every saved KeepKey holds, whatever the address case; nothing held is undefined', () => {
  const usdc = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
  const row = (tokens: any[]) => [{ chainId: 'ethereum', symbol: 'ETH', balance: '2', balanceUsd: 900, nativeBalanceUsd: 500, tokens }] as any
  const wallets = [row([{ caip: usdc.replace('0xa0b8', '0xA0B8'), symbol: 'USDC', balance: '10', balanceUsd: 10 }]), row([{ caip: usdc, symbol: 'USDC', balance: '5', balanceUsd: 5 }])]
  const caipOf = (id: string) => id === 'ethereum' ? 'eip155:1/slip44:60' : undefined
  expect(tokenHeld(usdc, wallets, caipOf)).toEqual({ symbol: 'USDC', amount: 15, usd: 15 })
  expect(tokenHeld('eip155:1/slip44:60', wallets, caipOf)).toEqual({ symbol: 'ETH', amount: 4, usd: 1000 })
  expect(tokenHeld('eip155:10/slip44:60', wallets, caipOf)).toBeUndefined()
})
