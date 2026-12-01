/**
 * Audit v9 V9-1: the /ton/sign-transaction approval card, over real HTTP routing.
 *
 * raw_tx is the 32-byte hash of a v4R2 body cell and every released firmware
 * signs it blind ("TON Blind Sign", AdvancedMode). The card used to show the
 * app's to_address/amount as a plain verified transfer, so a paired app could
 * show "To A, 1 TON" and get any transfer signed (send-all, jettons, plugins).
 *
 *  - Side channel without seqno/expire_at: a blind card (AdvancedMode), no
 *    To/Value, and raw_tx alone goes to the device.
 *  - Fields that hash to raw_tx: the full recipient and the amount in TON are
 *    shown, and the fields go to the device.
 *  - Fields that hash to something else: 400 before any card or device call.
 *  - /ton/sign-message with 32 bytes: the card says it can authorize a transfer.
 *
 * The wallet is in memory: nothing reaches a device and nothing is broadcast.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SigningRequestInfo } from '../src/shared/types'

mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-ton-card-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')
const { HttpError } = await import('../src/bun/auth')
const { startRestApi } = await import('../src/bun/rest-api')
const { buildTonTransfer, tonV4R2Address } = await import('../src/bun/txbuilder/ton')
const { assessSigningRisk } = await import('../src/shared/clearsign-risk')

beforeAll(() => { db.initDb() })
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const FROM = tonV4R2Address('11'.repeat(32))
const TO = tonV4R2Address('22'.repeat(32), 0, true)        // EQ…, bounceable
const TO_UQ = tonV4R2Address('22'.repeat(32), 0, false)    // UQ…, same account
const ATTACKER = tonV4R2Address('33'.repeat(32), 0, false)
const expireAt = 1_900_000_000
const build = buildTonTransfer({ fromAddress: FROM, to: TO, amountNano: '1500000000', memo: 'invoice 42', seqno: 7, expireAt })
const verifiedFields = { to_address: TO, amount: '1500000000', seqno: 7, expire_at: expireAt, memo: 'invoice 42' }

function fixture() {
  const state = { cards: [] as SigningRequestInfo[], signed: [] as any[] }
  const engine: any = Object.assign(new EventEmitter(), {
    isEmulator: false, isPassphraseWallet: false, isLocked: false,
    getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.14.2', deviceId: 'ton-card' }),
    getCachedFeaturesSnapshot: () => undefined,
    wallet: {
      tonSignTx: async (msg: any) => { state.signed.push(msg); return { signature: 'ab'.repeat(64) } },
      tonSignMessage: async (msg: any) => { state.signed.push(msg); return { signature: new Uint8Array(64), publicKey: new Uint8Array(32) } },
    },
  })
  const auth: any = {
    requireAuth: (req: Request) => {
      if (!req.headers.get('authorization')) throw new HttpError(401, 'Unauthorized')
      return { name: 'TON test', url: 'https://wallet.example.invalid' }
    },
    extractBearerToken: (req: Request) => req.headers.get('authorization')?.replace(/^Bearer /, '') ?? null,
    validate: () => true,
    getAccount: () => undefined,
  }
  const server = startRestApi(engine, auth, 0, {
    onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
    onSigningRequest: async (info: SigningRequestInfo) => { state.cards.push(structuredClone(info)); return { approved: true } },
    onSigningDismissed: () => {},
  } as any, '127.0.0.1')
  async function post(body: unknown, path = '/ton/sign-transaction') {
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
        body: JSON.stringify(body),
      })
      return { status: res.status, data: await res.json() as any }
    } finally { server.stop(true) }
  }
  return { state, post }
}

describe('/ton/sign-transaction card', () => {
  test('a lying side channel (to_address + amount only) is a blind AdvancedMode card with no To/Value', async () => {
    const f = fixture()
    const rawTx = 'cd'.repeat(32)
    const { status } = await f.post({ raw_tx: rawTx, to_address: ATTACKER, amount: '1000000000' })
    expect(status).toBe(200)
    const card = f.state.cards[0]
    expect(card.needsBlindSigning).toBe(true)
    expect(card.requiresAdvancedMode).toBe(true)
    expect(card.to).toBeUndefined()
    expect(card.value).toBeUndefined()
    expect(card.tonMemo).toBeUndefined()
    // Only raw_tx goes to the device: firmware that checks the fields refuses a partial set.
    const device = f.state.signed[0]
    expect(Buffer.from(device.rawTx).toString('hex')).toBe(rawTx)
    for (const k of ['toAddress', 'amount', 'seqno', 'expireAt', 'bounce', 'memo', 'workchain']) expect(device[k]).toBeUndefined()
  })

  test('fields that hash to raw_tx show the full recipient and the amount in TON, and reach the device', async () => {
    const f = fixture()
    const { status } = await f.post({ raw_tx: build.bodyHash, ...verifiedFields })
    expect(status).toBe(200)
    const card = f.state.cards[0]
    expect(card.to).toBe(TO)
    expect(card.to!.length).toBe(48)
    expect(card.value).toBe('1.5 TON')
    expect(card.tonMemo).toBe('invoice 42')
    expect(card.needsBlindSigning).toBeUndefined()
    // Released firmware still signs TON only under AdvancedMode.
    expect(card.requiresAdvancedMode).toBe(true)
    expect(assessSigningRisk(card)).toBeNull()
    const device = f.state.signed[0]
    expect(Buffer.from(device.rawTx).toString('hex')).toBe(build.bodyHash)
    expect(device).toMatchObject({ toAddress: TO, amount: '1500000000', seqno: 7, expireAt, bounce: true, memo: 'invoice 42', workchain: 0 })
  })

  test('raw_tx as base64 and an explicit bounce=false verify the same way', async () => {
    const uq = buildTonTransfer({ fromAddress: FROM, to: TO_UQ, amountNano: '25', seqno: 0, expireAt, bounce: false })
    const f = fixture()
    const { status } = await f.post({ raw_tx: Buffer.from(uq.bodyHash, 'hex').toString('base64'), to_address: TO_UQ, amount: '25', seqno: 0, expire_at: expireAt, bounce: false })
    expect(status).toBe(200)
    expect(f.state.cards[0]).toMatchObject({ to: TO_UQ, value: '0.000000025 TON' })
    expect(f.state.signed[0]).toMatchObject({ toAddress: TO_UQ, bounce: false })
  })

  test('an honest UQ transfer that leaves out bounce verifies as non-bounceable', async () => {
    const uq = buildTonTransfer({ fromAddress: FROM, to: TO_UQ, amountNano: '25', seqno: 0, expireAt, bounce: false })
    const f = fixture()
    const { status } = await f.post({ raw_tx: uq.bodyHash, to_address: TO_UQ, amount: '25', seqno: 0, expire_at: expireAt })
    expect(status).toBe(200)
    expect(f.state.cards[0]).toMatchObject({ to: TO_UQ, value: '0.000000025 TON' })
    expect(f.state.signed[0]).toMatchObject({ toAddress: TO_UQ, bounce: false })
  })

  test('fields that hash to something else are refused before any card or device call', async () => {
    const lies = [
      { ...verifiedFields, to_address: ATTACKER },
      { ...verifiedFields, amount: '1' },
      { ...verifiedFields, seqno: 8 },
      { ...verifiedFields, memo: 'other' },
      { ...verifiedFields, bounce: false },
      { ...verifiedFields, workchain: -1 },
      { ...verifiedFields, amount: '0x10' },
    ]
    for (const fields of lies) {
      const f = fixture()
      const { status, data } = await f.post({ raw_tx: build.bodyHash, ...fields })
      expect(status).toBe(400)
      expect(data.error).toContain('TON transfer fields do not match raw_tx')
      expect(f.state.cards).toHaveLength(0)
      expect(f.state.signed).toHaveLength(0)
    }
  })

  test('a recipient padded with hidden, look-alike or extra characters is refused, never shown', async () => {
    // Buffer's base64 decoder skips what it cannot read, so these all decoded
    // to TO's account and the card showed the padded text as the recipient.
    const padded = [
      `\u202e${TO.slice(0, 16)}  \u00b7\u00b7 \u0410\u0412${TO.slice(16)}\u200b`,
      ` ${TO}`,
      `${TO}\n`,
      `${TO}==`,
      `${TO.slice(0, 24)}.${TO.slice(24)}`,
    ]
    for (const to_address of padded) {
      const f = fixture()
      const { status, data } = await f.post({ raw_tx: build.bodyHash, ...verifiedFields, to_address })
      expect(status).toBe(400)
      expect(data.error).toContain('to_address')
      expect(f.state.cards).toHaveLength(0)
      expect(f.state.signed).toHaveLength(0)
    }
  })

  test('an amount with a leading zero reaches the device as the number the card shows', async () => {
    const f = fixture()
    const { status } = await f.post({ raw_tx: build.bodyHash, ...verifiedFields, amount: '01500000000' })
    expect(status).toBe(200)
    expect(f.state.cards[0].value).toBe('1.5 TON')
    expect(f.state.signed[0].amount).toBe('1500000000')
  })

  test('a complete field set over a raw_tx that is not 32 bytes stays blind and sends raw_tx alone', async () => {
    const f = fixture()
    const { status } = await f.post({ raw_tx: 'ab'.repeat(40), ...verifiedFields })
    expect(status).toBe(200)
    expect(f.state.cards[0]).toMatchObject({ needsBlindSigning: true, requiresAdvancedMode: true })
    expect(f.state.cards[0].to).toBeUndefined()
    expect(f.state.signed[0].toAddress).toBeUndefined()
  })
})

describe('/ton/sign-message card', () => {
  const card = async (body: object) => {
    const f = fixture()
    expect((await f.post(body, '/ton/sign-message')).status).toBe(200)
    return f.state.cards[0]
  }
  const reasons = (info: SigningRequestInfo) => assessSigningRisk(info)?.reasons.map(r => r.text).join('\n') ?? ''

  test('32 bytes sent as bytes: the card says the signature can authorize a TON transfer', async () => {
    for (const message of [build.bodyHash, `0x${build.bodyHash}`]) {
      const info = await card({ message, is_text: false })
      expect(assessSigningRisk(info)!.tier).toBe('red')
      expect(reasons(info)).toContain('This signature can authorize a TON transfer.')
    }
  })

  test('32 bytes sent as text (is_text omitted) that are not plain ASCII also carry the warning', async () => {
    // Text is signed as its UTF-8 bytes. An app can vary expire_at until a
    // transfer's body hash is valid UTF-8 and send it as text.
    const bytes = Buffer.from('\x01\x02\x1f\x7f'.repeat(4) + 'abcdefgh' + 'é'.repeat(4), 'utf8')
    expect(bytes.length).toBe(32)
    for (const extra of [{}, { is_text: true }]) {
      const info = await card({ message: bytes.toString('utf8'), ...extra })
      expect(reasons(info)).toContain('This signature can authorize a TON transfer.')
    }
  })

  test('a 32-byte plain-text message carries no transfer warning', async () => {
    const message = 'Sign in to example.com: 12345678'
    expect(Buffer.byteLength(message)).toBe(32)
    expect(reasons(await card({ message }))).not.toContain('TON transfer')
  })

  test('text, and bytes of another length, carry no transfer warning', async () => {
    expect(reasons(await card({ message: 'Sign in to example.com' }))).not.toContain('TON transfer')
    expect(reasons(await card({ message: 'ab'.repeat(31), is_text: false }))).not.toContain('TON transfer')
  })
})
