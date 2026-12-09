import { expect, test } from 'bun:test'
import { dashboardSnapshot } from '../src/bun/dashboard-snapshot'

const t = (id: string, config: any) => ({ id, position: 0, w: 1, h: 1, label: '', notes: '', links: [], config })

test('a KeepKey tile totals its last known balances; other tiles say unavailable instead of guessing', () => {
  const out = dashboardSnapshot(
    [t('k', { kind: 'keepkey', deviceId: 'd1' }), t('k2', { kind: 'keepkey', deviceId: 'gone' }), t('tok', { kind: 'token', caip: 'c' })],
    id => id === 'd1' ? { updatedAt: 5, balances: [{ balanceUsd: 10.5 }, { balanceUsd: 4 }, { balanceUsd: NaN }] as any } : null)
  expect(out.map(e => e.value)).toEqual([{ state: 'cached', usd: 14.5, asOf: 5 }, { state: 'unavailable' }, { state: 'unavailable' }])
})
