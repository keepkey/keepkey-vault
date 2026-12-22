import { test, expect } from 'bun:test'
import { AlphaReview, type ReviewScreen } from './alpha-review'
import { signOneClickWire } from '../../src/bun/near-oneclick-sign'
import { oneClickFixture, sides } from '../../__tests__/fixtures/near-oneclick'

test('Vault signs all four public 1Click vectors over hdwallet and matches all 16 OLED frames', async () => {
  const alpha = new AlphaReview()
  try {
    await alpha.start()
    for (const side of sides) for (const legacy of [false, true]) {
      const { order, tx, expected, id } = oneClickFixture(side, legacy)
      const screens: ReviewScreen[] = []
      const signed = await alpha.run(() => signOneClickWire(alpha.wallet.transport as any, tx, order),
        screens, (frame, index) => frame.sha256 === expected.frames[index])
      expect(screens.map(frame => frame.sha256)).toEqual(expected.frames)
      expect(signed.deviceSignedHash).toBe('0x' + expected.digest)
      console.info('[1Click]', id, 'verified', screens.length, 'OLED screens and signer')
    }
    for (let index = 0; index < 4; index++) {
      const { order, tx, expected } = oneClickFixture('eth')
      const screens: ReviewScreen[] = []
      await expect(alpha.run(() => signOneClickWire(alpha.wallet.transport as any, tx, order), screens,
        (frame, i) => i < index && frame.sha256 === expected.frames[i])).rejects.toBeDefined()
      expect(screens.map(frame => frame.sha256)).toEqual(expected.frames.slice(0, index + 1))
    }
  } finally { alpha.shutdown() }
}, 65_000)
