import { expect, test } from 'bun:test'
import { opolisIssuerReview, verifyOpolisBatch } from '../scripts/alpha-review/opolis-catalog'
import { OPOLIS_PAY_ADDRESS } from '../src/bun/evm-certified-schema'
import { testCertifiedEnvelope } from './support/clearsign-test-root'

test('Opolis issuance keeps existing payroll envelopes separate from exact new pins', () => {
  const review = opolisIssuerReview()
  expect(review.reference).toHaveLength(3)
  expect(review.reference.every(r => r.method === 'payPayroll' && 'productionEnvelope' in r)).toBe(true)
  expect(new Set(review.proposed.map(r => r.digest_hex)).size).toBe(7)
  for (const row of review.proposed) {
    expect(row.scope).toBe(1)
    expect('productionEnvelope' in row).toBe(false)
    if ('name' in row) {
      expect(row.version).toBe(6)
      expect(row.request.address).toBe(OPOLIS_PAY_ADDRESS)
      continue
    }
    expect(row.version).toBe(5)
    expect(row.request).toMatchObject(row.method === 'approve'
      ? { selector: '0x095ea7b3', calldataLength: 68, spender: OPOLIS_PAY_ADDRESS }
      : { selector: '0xae12f971', calldataLength: 100, contract: OPOLIS_PAY_ADDRESS })
  }
})

test('Opolis return check refuses incomplete, wrong-scope and test-root batches', () => {
  const { proposed } = opolisIssuerReview()
  const entries = proposed.map(row => ({ ...row, certified_payload_hex: testCertifiedEnvelope(row.entry_hex).replace(/^0x/, '') }))
  expect(() => verifyOpolisBatch({ entries: [] })).toThrow(/seven/)
  expect(() => verifyOpolisBatch({ entries: entries.map(row => ({ ...row, scope: 8453 })) })).toThrow(/Unexpected/)
  expect(() => verifyOpolisBatch({ entries })).toThrow(/production certificate/)
})
