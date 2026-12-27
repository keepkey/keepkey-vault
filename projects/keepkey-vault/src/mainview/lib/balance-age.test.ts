import { expect, test } from 'bun:test'
import { BALANCE_MAX_AGE_MS as MAX, shouldReadOnOpen } from './balance-age'

test('a recent or unknown read is kept; an old one is read again once per window', () => {
  const now = 10 * MAX
  expect(shouldReadOnOpen('a', undefined, now)).toBe(false)
  expect(shouldReadOnOpen('a', now - MAX, now)).toBe(false)
  expect(shouldReadOnOpen('a', now - MAX - 1, now)).toBe(true)
  expect(shouldReadOnOpen('a', now - MAX - 1, now + 1000)).toBe(false)
  expect(shouldReadOnOpen('b', now - MAX - 1, now + 1000)).toBe(true)
  expect(shouldReadOnOpen('a', now - MAX - 1, now + MAX + 1)).toBe(true)
})
