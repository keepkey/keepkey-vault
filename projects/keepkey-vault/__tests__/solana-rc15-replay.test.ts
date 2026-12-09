import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { buildSolanaDecodedInfo } from '../src/bun/solana-clearsign'
import {
  applySolanaSigningGates, requiresSolanaBlindSigningConsent, solanaFirmwareRequiresAdvancedMode,
} from '../src/bun/solana-consent'
import { reviewSolanaRc15, type SolanaRc15Review } from '../src/bun/solana-firmware-review'
import { parseSolanaMessage } from '../src/bun/solana-tx'
import type { SigningRequestInfo } from '../src/shared/types'

const firmwareVersion = '7.17.0'
const verdicts: Record<string, SolanaRc15Review> = { 0: 'malformed', 1: 'opaque', 2: 'verified' }
const rows = gunzipSync(readFileSync(new URL('./fixtures/solana/rc15-mainnet.tsv.gz', import.meta.url)))
  .toString('utf8').trimEnd().split('\n')

test('RC15 mainnet replay covers the whole capture', () => {
  expect(rows).toHaveLength(1085)
  expect(rows.filter(row => row.split('\t')[3] !== '-1')).toHaveLength(147)
})

for (const row of rows) {
  const [source, signature, plain, host, messageHex, lookupHex] = row.split('\t')
  test(`RC15 mainnet ${source} ${signature}`, async () => {
    const bytes = Buffer.from(messageHex, 'hex')
    const v1 = bytes[0] === 0x81
    const signatures = bytes[v1 || bytes[0] === 0x80 ? 1 : 0]
    // The capture contains the actual signed message. Unsigned signature
    // slots are the wire format Desktop receives when it is asked to sign.
    const slots = Buffer.alloc(signatures * 64)
    const raw = (v1 ? Buffer.concat([bytes, slots]) : Buffer.concat([Buffer.of(signatures), slots, bytes]))
      .toString('base64')

    const info: SigningRequestInfo = {
      id: signature, method: '/solana/sign-transaction', appName: 'Replay', chain: 'solana',
      solanaDecoded: await buildSolanaDecodedInfo(raw),
    }
    applySolanaSigningGates(info, raw, firmwareVersion)
    const outcome = info.firmwareCannotSign ? 'malformed'
      : info.requiresBlindSigningConsent || info.requiresAdvancedMode ? 'opaque' : 'verified'
    expect(outcome).toBe(verdicts[plain])
    expect(info.requiresAdvancedMode).toBe(plain === '1')
    expect(solanaFirmwareRequiresAdvancedMode(raw, firmwareVersion)).toBe(plain === '1')
    expect(requiresSolanaBlindSigningConsent(info.solanaDecoded, false, firmwareVersion, raw)).toBe(plain !== '2')

    if (lookupHex !== '-') {
      const lookupBytes = Buffer.from(lookupHex, 'hex')
      expect(lookupBytes.length % 32).toBe(0)
      expect(host).not.toBe('-1')
      const keys = Array.from({ length: lookupBytes.length / 32 }, (_, i) => lookupBytes.subarray(i * 32, (i + 1) * 32))
      const message = parseSolanaMessage(bytes)
      expect(reviewSolanaRc15(message, keys)).toBe(verdicts[host])
      // The RC15 harness rejects each of these host lists if it repeats the
      // static fee payer in the first lookup slot.
      expect(reviewSolanaRc15(message, [message.staticAccounts[0], ...keys.slice(1)])).toBe('malformed')
    } else {
      expect(host).toBe('-1')
    }
  })
}
