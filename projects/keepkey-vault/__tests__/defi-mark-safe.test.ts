// A DeFi position with no USD value (e.g. a Sablier vesting of an unpriced
// token) is filtered until the user marks it safe; then it is listed.
import { expect, test } from 'bun:test'
import { defiVisibilityKey, splitDefiPositions } from '../src/mainview/lib/defi-position'

const pos = (name: string, balanceUsd: number) => ({ protocol: 'sablier', displayName: 'Sablier', name, network: 'base', networkId: 'eip155:8453', pubkey: '0xabc', balanceUsd } as any)

test('a filtered position marked safe is listed; others stay filtered', () => {
  const vesting = pos('Sablier Vesting (#997)', 0), other = pos('Sablier Vesting (#998)', 0), pool = pos('Aerodrome GOLD/WETH Pool', 297.79)
  expect(splitDefiPositions([vesting, other, pool], {}).live).toEqual([pool])
  const { live, dust } = splitDefiPositions([vesting, other, pool], { [defiVisibilityKey(vesting)]: 'visible' })
  expect(live).toEqual([vesting, pool])
  expect(dust).toEqual([other])
  expect(defiVisibilityKey(vesting)).toBe('eip155:8453/defi:sablier:0xabc:sablier vesting (#997)')
})

test('an illiquid position with an indicative value is listed without being marked safe', () => {
  const vesting = { ...pos('Sablier Vesting (#997)', 0), illiquid: true, indicativeValueUsd: 1e7 }
  expect(splitDefiPositions([vesting], {}).live).toEqual([vesting])
})
