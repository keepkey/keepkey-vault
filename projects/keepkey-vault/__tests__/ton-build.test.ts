/**
 * Pure-function tests for TON build/verify flow.
 *
 * These run under `bun test` without a device or a live TonCenter —
 * they cover the tamper-detection path in /ton/finalize-transfer so the
 * regression from the PR review (REST-layer accepts mutated _internal
 * and silently signs over a different body) stays locked down.
 */
import { describe, test, expect } from 'bun:test'
import { Address, Cell, loadMessage, loadMessageRelaxed } from '@ton/core'
import { assembleTonSignedBoc, buildTonTransfer, computeTonBodyHash, tonAddressBounceable, tonSendAmountNano } from '../src/bun/txbuilder/ton'

// Raw "workchain:hex" addresses skip CRC16 validation (user-friendly base64
// addresses embed a checksum and would break if drifted). All we need here
// is a 32-byte hash per endpoint; the cell math doesn't care what bytes.
const FROM_ADDR = '0:1111111111111111111111111111111111111111111111111111111111111111'
const SAFE_TO   = '0:2222222222222222222222222222222222222222222222222222222222222222'

describe('TON build → bodyHash round-trip', () => {
  test('refuses to construct a zero-value transfer', () => {
    expect(() => buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '0',
      seqno: 7,
      expireAt: 1_700_000_000,
    })).toThrow(/greater than zero/)
  })

  test('computeTonBodyHash matches build.bodyHash for a clean build', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })

    const recomputed = computeTonBodyHash(build)
    expect(recomputed).toBe(build.bodyHash)
  })

  test('computeTonBodyHash changes when _internal.amountNano is mutated', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const originalHash = build.bodyHash

    // Simulate a malicious client mutating _internal post-signing
    const tampered = { ...build, _internal: { ...build._internal, amountNano: '9999999999' } }
    const recomputed = computeTonBodyHash(tampered)
    expect(recomputed).not.toBe(originalHash)
  })

  test('computeTonBodyHash changes when _internal.destHash is mutated', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const originalHash = build.bodyHash

    // Flip a single byte in the destination hash
    const bytes = Buffer.from(build._internal.destHash, 'hex')
    bytes[0] ^= 0x01
    const tampered = { ...build, _internal: { ...build._internal, destHash: bytes.toString('hex') } }
    const recomputed = computeTonBodyHash(tampered)
    expect(recomputed).not.toBe(originalHash)
  })

  test('computeTonBodyHash changes when seqno is mutated', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const tampered = { ...build, seqno: 8 }
    expect(computeTonBodyHash(tampered)).not.toBe(build.bodyHash)
  })

  test('computeTonBodyHash changes when memo is added', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const tampered = { ...build, _internal: { ...build._internal, memo: 'stealth-memo' } }
    expect(computeTonBodyHash(tampered)).not.toBe(build.bodyHash)
  })

  test('computeTonBodyHash throws on missing _internal', () => {
    expect(() => computeTonBodyHash({ bodyHash: 'aa' } as any)).toThrow(/_internal/)
  })

  test('computeTonBodyHash throws on malformed destHash hex', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const bad = { ...build, _internal: { ...build._internal, destHash: 'not-hex' } }
    expect(() => computeTonBodyHash(bad)).toThrow(/destHash/)
  })

  test('computeTonBodyHash throws on non-integer seqno', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const bad = { ...build, seqno: 'abc' as any }
    expect(() => computeTonBodyHash(bad)).toThrow(/seqno/)
  })

  test('computeTonBodyHash throws on empty amountNano', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
    })
    const bad = { ...build, _internal: { ...build._internal, amountNano: '' } }
    expect(() => computeTonBodyHash(bad)).toThrow(/amountNano/)
  })

  test('final BOC independently decodes to the requested non-zero transfer', () => {
    const build = buildTonTransfer({
      fromAddress: FROM_ADDR,
      to: SAFE_TO,
      amountNano: '1000000000',
      seqno: 7,
      expireAt: 1_700_000_000,
      bounce: false,
    })
    const assembled = assembleTonSignedBoc(build, Buffer.alloc(64, 0x42))
    const root = Cell.fromBase64(assembled.boc)
    const external = loadMessage(root.beginParse())
    const body = external.body.beginParse()
    body.skip(512 + 32 + 32 + 32 + 8 + 8)
    const transfer = loadMessageRelaxed(body.loadRef().beginParse())

    expect(transfer.info.type).toBe('internal')
    if (transfer.info.type !== 'internal') throw new Error('expected internal message')
    expect(transfer.info.value.coins).toBe(1_000_000_000n)
    expect(transfer.info.dest.equals(Address.parseRaw(SAFE_TO))).toBe(true)
    expect(transfer.info.bounce).toBe(false)
  })
})

describe('TON amount vs balance (audit v8 A4/B6)', () => {
  test('MAX sends the balance less the fee reserve, more reserved when deploying', () => {
    expect(tonSendAmountNano('0', true, '5000000000', false)).toBe('4990000000')
    expect(tonSendAmountNano('0', true, '5000000000', true)).toBe('4980000000')
    expect(() => tonSendAmountNano('0', true, '10000000', false)).toThrow(/gas fees/)
  })
  test('an overspend is refused before building, never left to burn a fee', () => {
    expect(tonSendAmountNano('4.99', false, '5000000000', false)).toBe('4990000000')
    expect(() => tonSendAmountNano('4.991', false, '5000000000', false)).toThrow(/Insufficient funds/)
    expect(() => tonSendAmountNano('4.99', false, '5000000000', true)).toThrow(/Insufficient funds/)
  })
})

describe('TON bounce flag from the address tag (Audit v9 V9-1)', () => {
  const dest = Address.parseRaw(SAFE_TO)
  const cases = [
    { addr: dest.toString({ bounceable: true }), bounce: true },
    { addr: dest.toString({ bounceable: false }), bounce: false },
    { addr: dest.toString({ bounceable: true, testOnly: true }), bounce: true },
    { addr: dest.toString({ bounceable: false, testOnly: true }), bounce: false },
  ]

  test('EQ/kQ are bounceable, UQ/0Q are not', () => {
    for (const { addr, bounce } of cases) expect([addr, tonAddressBounceable(addr)]).toEqual([addr, bounce])
  })

  test('buildTonTransfer without bounce follows the address tag', () => {
    for (const { addr, bounce } of cases) {
      const build = buildTonTransfer({ fromAddress: FROM_ADDR, to: addr, amountNano: '1000000000', seqno: 1, expireAt: 1_700_000_000 })
      expect([addr, build._internal.bounce]).toEqual([addr, bounce])
      const transfer = loadMessageRelaxed((() => {
        const body = Cell.fromBase64(assembleTonSignedBoc(build, Buffer.alloc(64, 0x42)).boc)
        const external = loadMessage(body.beginParse()).body.beginParse()
        external.skip(512 + 32 + 32 + 32 + 8 + 8)
        return external.loadRef().beginParse()
      })())
      if (transfer.info.type !== 'internal') throw new Error('expected internal message')
      expect(transfer.info.bounce).toBe(bounce)
    }
  })
})
