import { test, expect } from 'bun:test'
import { AlphaReview } from './alpha-review'
import { reviewOpolisFixture } from './opolis-fixture'
import { TEST_ROOT_PUBLIC_KEY, testCertifiedEnvelope } from '../../__tests__/support/clearsign-test-root'
import { buildEvmSchemaBody, buildEvmNameBody, findEvmNameRecord,
  OPOLIS_PAY_ADDRESS, opolisEntries } from '../../src/bun/evm-certified-schema'

test.skipIf(!process.env.KK_CLEARSIGN_TEST_ROOT)('TEST root only · Opolis v3 catalog and certified spender on the alpha OLED', async () => {
  const alpha = new AlphaReview()
  const evidence = []
  try {
    await alpha.start(TEST_ROOT_PUBLIC_KEY)
    for (const spec of opolisEntries()) {
      const id = spec.method + '-' + spec.args[1].symbol
      const approval = spec.method === 'approve'
      // Mainnet tokens already in the firmware use the 0x06 spender name.
      const body = approval ? buildEvmNameBody(findEvmNameRecord(1, OPOLIS_PAY_ADDRESS)!) : buildEvmSchemaBody(spec)
      const screens = await reviewOpolisFixture(alpha, spec, testCertifiedEnvelope(body.toString('hex')))
      console.info(id, screens.map(s => s.title).join(' / '))
      expect(screens.at(-1)?.title).toBe('Transaction')
      expect(screens.some(s => s.body.includes('25 ' + spec.args[1].symbol))).toBe(true)
      if (approval) {
        expect(screens.some(s => s.body.includes('Opolis Pay'))).toBe(true)
        expect(screens.some(s => s.body.toLowerCase().includes(OPOLIS_PAY_ADDRESS))).toBe(true)
      } else {
        expect(screens[0].title).toBe(spec.intent!.title)
        expect(screens[1].body).toBe('You spend\n25 ' + spec.args[1].symbol)
        expect(screens[2].body.toLowerCase()).toContain(OPOLIS_PAY_ADDRESS)
        expect(screens[3].body.toLowerCase()).toBe(spec.args[0].pinned!)
        expect(screens[4].title).toBe(spec.args[2].name)
        expect(screens[5].body.endsWith('2A')).toBe(true)
        expect(screens[6].title).toBe('KeepKey ClearSign')
      }
      evidence.push({ id, trust: 'TEST ROOT ONLY', outcome: 'Fee declined',
        screens: screens.map(s => ({ ...s, pixels: Buffer.from(s.pixels).toString('base64') })) })
    }
    if (process.env.KK_OPOLIS_TEST_REPORT) await Bun.write(process.env.KK_OPOLIS_TEST_REPORT, JSON.stringify(evidence))
  } finally { alpha.shutdown() }
}, 65_000)
