import bs58 from 'bs58'
import { AlphaReview, type ReviewScreen } from '../../tests/emulator/alpha-review'
import { reviewOpolisFixture } from '../../tests/emulator/opolis-fixture'
import { signOneClickWire } from '../../src/bun/near-oneclick-sign'
import { oneClickFixture, sides } from '../../__tests__/fixtures/near-oneclick'
import { fixtures } from '../../__tests__/fixtures/solana/jupiterz.json'
import { checkJupiterZRequest, readJupiterZOrder, verifySolanaSignature } from '../../src/shared/solana-jupiterz'
import { opolisEntries, OPOLIS_PAY_ADDRESS } from '../../src/bun/evm-certified-schema'
import payroll from '../../__tests__/fixtures/alpha-opolis-payroll.json'
import { DescriptionCache } from './history'

import type { PublicReview as FixtureResult } from '../../src/shared/alpha-review'

/** Only these checked-in test vectors are eligible for full captures, never an
 * input read from a Vault profile. Captures include no transaction signatures. */
export async function reviewPublicFixtures(alpha: AlphaReview, progress?: (done: number, total: number) => void) {
  const total = sides.length * 2 + fixtures.length + opolisEntries().length
  const results: FixtureResult[] = []
  const record = (id: string, trust: string, outcome: string, frames: ReviewScreen[]) => {
    results.push({ id, trust, outcome, screens: frames.map(s => ({ ...s, pixels: Buffer.from(s.pixels).toString('base64') })) })
    progress?.(results.length, total)
  }
  const wallet = alpha.wallet as any
  for (const side of sides) for (const legacy of [false, true]) {
    const { id, expected, order, tx } = oneClickFixture(side, legacy)
    const frames: ReviewScreen[] = []
    const result = await alpha.run(() => signOneClickWire(wallet.transport, tx, order), frames,
      (s, i) => s.sha256 === expected.frames[i])
    if (frames.length !== 4 || result.deviceSignedHash !== '0x' + expected.digest) throw new Error('1Click fixture mismatch')
    record('1Click · ' + id, 'Pinned 1Click manager', 'Matched four reference screens and recovered signer', frames)
  }
  for (const fixture of fixtures) {
    const wire = Uint8Array.from(Buffer.from(fixture.request.raw_tx, 'base64'))
    const order = readJupiterZOrder(wire)
    const addressNList = fixture.request.address_n
    const owner = await wallet.solanaGetAddress({ addressNList, showDisplay: false })
    if (!order || order.messageSha256 !== fixture.messageSha256) throw new Error('Invalid JupiterZ fixture')
    checkJupiterZRequest(wire, order, owner, addressNList, false)
    const message = wire.subarray(129)
    const frames: ReviewScreen[] = []
    const result: any = await alpha.run(() => wallet.solanaSignTx({ addressNList, rawTx: message }), frames,
      (s, i) => i === 0 ? s.title === 'SOLANA: JUPITERZ TO ME (5 BPS)' &&
        s.body.includes('Pay ' + order.pay + ', get ' + order.receive) && s.body.includes('Maker pays 15000') :
        i === 1 && /^EXPIRES /.test(s.title) && s.body.replace(/\s/g, '').includes(order.maker))
    const sig = typeof result.signature === 'string' ? Uint8Array.from(Buffer.from(result.signature, 'base64')) : result.signature
    if (frames.length !== 2 || !verifySolanaSignature(sig, message, bs58.decode(owner))) throw new Error('Incorrect JupiterZ signature')
    const complete = Uint8Array.from(wire)
    complete.set(sig, 65)
    if (Buffer.from(complete).toString('base64') !== fixture.expected.serializedTx) throw new Error('JupiterZ maker or message changed')
    record('JupiterZ · ' + fixture.direction + (order.makerSigned ? ' · signed maker' : ' · empty maker'),
      'Native decoder', 'Two screens · slot 1 signature verified · slot 0 preserved', frames)
  }
  const descriptions = new DescriptionCache()
  for (const entry of payroll) {
    if (!descriptions.load(entry.payload)) throw new Error('Invalid payroll certificate')
  }
  for (const spec of opolisEntries()) {
    const payload = spec.method === 'approve' ? descriptions.forName(1, OPOLIS_PAY_ADDRESS) : descriptions.forSpec(spec)
    if (spec.method === 'payPayroll' && !payload) throw new Error('Payroll catalog differs from production')
    const frames = await reviewOpolisFixture(alpha, spec, payload)
    const token = spec.args[1].symbol
    const id = 'Opolis · ' + spec.method + ' · ' + token
    if (payload) {
      if (frames[0].title !== spec.intent!.title || !frames[1].body.includes('25 ' + token) ||
          !frames[2].body.toLowerCase().includes(OPOLIS_PAY_ADDRESS) ||
          !frames.some(s => s.title === 'KeepKey ClearSign') || frames.at(-1)?.title !== 'Transaction') {
        throw new Error('Incomplete certified Opolis review')
      }
      record(id, 'Production certificate', 'Certified review · final fee declined', frames)
    } else if (spec.method === 'approve') {
      if (frames[0].title !== 'Approve' || !frames[0].body.includes('25 ' + token) ||
          !frames[0].body.toLowerCase().includes(OPOLIS_PAY_ADDRESS) || frames.at(-1)?.title !== 'Transaction') {
        throw new Error('Unexpected Opolis approval review')
      }
      record(id, 'Native approval', 'Amount and address shown · spender name pending', frames)
    } else {
      if (!frames.some(s => /not verified|unverified/i.test(s.title))) throw new Error('Unexpected approval of an unsigned staking description')
      record(id, 'No production certificate', 'Unverified warning · declined', frames)
    }
  }
  return results
}
