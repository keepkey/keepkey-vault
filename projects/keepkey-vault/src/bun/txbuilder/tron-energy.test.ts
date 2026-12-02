import { expect, test } from 'bun:test'
import { assertTronFeeAffordable, tronTrc20BurnSun, tronTxBandwidthBytes } from './tron-energy'

const FEE_LIMIT = 100_000_000
// Free bandwidth covers the tx; no staked energy.
const base = { feeLimitSun: FEE_LIMIT, txBytes: 345, bytePriceSun: 1000, resources: { freeNetLimit: 600 } }

test('a TRC-20 send whose energy burn exceeds the TRX balance is refused (audit v8 B7)', () => {
  // 130k energy at 100 sun, +20% for dynamic-energy drift = 15.6 TRX burn.
  const burn = tronTrc20BurnSun({ ...base, estimate: { used: 130_000, priceSun: 100 } })
  expect(burn).toBe(15_600_000n)
  expect(() => assertTronFeeAffordable(burn, 5_000_000n)).toThrow(/Insufficient TRX for gas/)
  assertTronFeeAffordable(burn, 15_600_000n)
  // Staked energy covers part of it: 156k - 100k = 56k left to burn = 5.6 TRX.
  const staked = tronTrc20BurnSun({ ...base, estimate: { used: 130_000, priceSun: 100 }, resources: { ...base.resources, EnergyLimit: 150_000, EnergyUsed: 50_000 } })
  expect(staked).toBe(5_600_000n)
})

test('a balance that covers only the bare estimate is refused: the margin covers penalty drift (Audit v9 B7)', () => {
  const burn = tronTrc20BurnSun({ ...base, estimate: { used: 130_000, priceSun: 100 } })
  expect(() => assertTronFeeAffordable(burn, 13_000_000n)).toThrow(/Insufficient TRX for gas/)
})

test('no energy estimate fails closed: the whole fee_limit must be affordable (Audit v9 B7)', () => {
  const burn = tronTrc20BurnSun({ ...base, estimate: undefined })
  expect(burn).toBe(BigInt(FEE_LIMIT))
  expect(() => assertTronFeeAffordable(burn, 20_000_000n)).toThrow(/need ~100 TRX/)
  assertTronFeeAffordable(burn, 100_000_000n)
})

test('bandwidth is burned in TRX when neither staked nor free bandwidth covers the tx (Audit v9 B7)', () => {
  const estimate = { used: 130_000, priceSun: 100 }
  // Free bandwidth used up: 345 bytes x 1000 sun = 0.345 TRX on top of the energy burn.
  expect(tronTrc20BurnSun({ ...base, estimate, resources: { freeNetLimit: 600, freeNetUsed: 400 } })).toBe(15_600_000n + 345_000n)
  // Staked bandwidth covers it.
  expect(tronTrc20BurnSun({ ...base, estimate, resources: { NetLimit: 1000, NetUsed: 0 } })).toBe(15_600_000n)
  // Staked and free are not added together: each must cover the whole tx on its own.
  expect(tronTrc20BurnSun({ ...base, estimate, resources: { NetLimit: 200, freeNetLimit: 200 } })).toBe(15_600_000n + 345_000n)
  // A brand-new account has no bandwidth at all.
  expect(tronTrc20BurnSun({ ...base, estimate, resources: {} })).toBe(15_600_000n + 345_000n)
})

test('an unknown bandwidth price is refused only when bandwidth must be bought (Audit v9 B7)', () => {
  const estimate = { used: 130_000, priceSun: 100 }
  expect(() => tronTrc20BurnSun({ ...base, estimate, bytePriceSun: NaN, resources: {} })).toThrow(/bandwidth/)
  expect(tronTrc20BurnSun({ ...base, estimate, bytePriceSun: NaN })).toBe(15_600_000n)
})

test('the energy burn never counts above fee_limit: the chain stops there', () => {
  expect(tronTrc20BurnSun({ ...base, estimate: { used: 2_000_000, priceSun: 100 } })).toBe(BigInt(FEE_LIMIT))
})

test('bandwidth bytes count the signature and the result slot on top of raw_data', () => {
  expect(tronTxBandwidthBytes('00'.repeat(211))).toBe(345)
})
