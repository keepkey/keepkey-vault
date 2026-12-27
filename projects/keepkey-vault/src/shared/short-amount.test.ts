import { expect, test } from 'bun:test'
import { splitAmounts } from './short-amount'

test('long decimals are cut, never rounded, and keep the exact number', () => {
  expect(splitAmounts('Swap 0.003707354469954572 MDM for at least 0.252073 USDC')).toEqual([
    'Swap ', { short: '0.0037073', exact: '0.003707354469954572' }, ' MDM for at least 0.252073 USDC'])
  expect(splitAmounts('9.999999999999 ETH')).toEqual([{ short: '9.99999', exact: '9.999999999999' }, ' ETH'])
})
test('short numbers, versions and dust stay whole', () => {
  for (const text of ['250 USDC', '1.2 ETH', 'Safe 1.4.1', '0.000000000000000001 ETH', '0x71c4a09b']) expect(splitAmounts(text)).toEqual(text.startsWith('0.0') ? ['0.000000000000000001', ' ETH'] : [text])
})
