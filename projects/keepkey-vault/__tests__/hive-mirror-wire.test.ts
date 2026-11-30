// The Hive mirror must show what the KeepKey parses from the bytes Desktop
// sends it, not the caller's JSON. For each request: serialize it exactly as
// /hive/sign-operations does, decode the op bytes back (the firmware's field
// order, hive.c), and require the mirror built from those wire values to be
// the mirror shown for the raw request.
import { describe, expect, test } from 'bun:test'
import { serializeHiveOpsTx, type HiveOpTuple } from '../src/bun/txbuilder/hive-ops'
import { hiveDeviceMirror } from '../src/shared/hive-device-screens'

class Reader {
  private o = 0
  constructor(private b: Buffer) {}
  varint() { let n = 0, s = 0, x: number; do { x = this.b[this.o++]!; n += (x & 0x7f) * 2 ** s; s += 7 } while (x & 0x80); return n }
  str() { const n = this.varint(); const v = this.b.subarray(this.o, this.o + n).toString('utf8'); this.o += n; return v }
  u8() { return this.b[this.o++]! }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v }
  i16() { const v = this.b.readInt16LE(this.o); this.o += 2; return v }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v }
  bool() { return this.u8() === 1 }
  skip(n: number) { this.o += n }
  asset() {
    const amount = this.b.readBigInt64LE(this.o); const prec = this.b[this.o + 8]!
    const symbol = this.b.subarray(this.o + 9, this.o + 16).toString('ascii').replace(/\0+$/, ''); this.o += 16
    const d = 10n ** BigInt(prec)
    return `${amount / d}.${(amount % d).toString().padStart(prec, '0')} ${symbol}`
  }
  get done() { return this.o === this.b.length }
}

/** The operations as the firmware reads them from the serialized tx. */
function wireOps(ops: HiveOpTuple[]): HiveOpTuple[] {
  const r = new Reader(serializeHiveOpsTx({ refBlockNum: 1, refBlockPrefix: 2, expirationUnix: 1_800_000_000, operations: ops }).serializedTx)
  r.skip(10)
  const n = r.varint()
  const out: HiveOpTuple[] = []
  for (let i = 0; i < n; i++) {
    const id = r.varint()
    switch (id) {
      case 0: out.push(['vote', { voter: r.str(), author: r.str(), permlink: r.str(), weight: r.i16() }]); break
      case 1: out.push(['comment', { parent_author: r.str(), parent_permlink: r.str(), author: r.str(), permlink: r.str(), title: r.str(), body: r.str(), json_metadata: r.str() }]); break
      case 3: out.push(['transfer_to_vesting', { from: r.str(), to: r.str(), amount: r.asset() }]); break
      case 4: out.push(['withdraw_vesting', { account: r.str(), vesting_shares: r.asset() }]); break
      case 5: out.push(['limit_order_create', { owner: r.str(), orderid: r.u32(), amount_to_sell: r.asset(), min_to_receive: r.asset(), fill_or_kill: r.bool(), expiration: r.u32() }]); break
      case 6: out.push(['limit_order_cancel', { owner: r.str(), orderid: r.u32() }]); break
      case 8: out.push(['convert', { owner: r.str(), requestid: r.u32(), amount: r.asset() }]); break
      case 18: {
        const required_auths = Array.from({ length: r.varint() }, () => r.str())
        const required_posting_auths = Array.from({ length: r.varint() }, () => r.str())
        out.push(['custom_json', { required_auths, required_posting_auths, id: r.str(), json: r.str() }]); break
      }
      case 19: {
        const v: Record<string, any> = { author: r.str(), permlink: r.str(), max_accepted_payout: r.asset(), percent_hbd: r.u16(), allow_votes: r.bool(), allow_curation_rewards: r.bool() }
        v.extensions = Array.from({ length: r.varint() }, () => [r.varint(), { beneficiaries: Array.from({ length: r.varint() }, () => ({ account: r.str(), weight: r.u16() })) }])
        out.push(['comment_options', v]); break
      }
      case 32: out.push(['transfer_to_savings', { from: r.str(), to: r.str(), amount: r.asset(), memo: r.str() }]); break
      case 33: out.push(['transfer_from_savings', { from: r.str(), request_id: r.u32(), to: r.str(), amount: r.asset(), memo: r.str() }]); break
      case 39: out.push(['claim_reward_balance', { account: r.str(), reward_hive: r.asset(), reward_hbd: r.asset(), reward_vests: r.asset() }]); break
      case 40: out.push(['delegate_vesting_shares', { delegator: r.str(), delegatee: r.str(), vesting_shares: r.asset() }]); break
      case 43: { const account = r.str(); r.skip(4); out.push(['account_update2', { account, json_metadata: r.str(), posting_json_metadata: r.str() }]); r.varint(); break }
      default: throw new Error(`decoder: op ${id}`)
    }
  }
  expect(r.varint()).toBe(0) // extensions
  expect(r.done).toBe(true)
  return out
}

const CASES: Record<string, HiveOpTuple[]> = {
  'vote': [['vote', { voter: 'vladtest', author: 'skatehive', permlink: 'week-47', weight: 5000 }]],
  'comment, json_metadata as an object': [['comment', { parent_author: '', parent_permlink: 'hive-173115', author: 'vladtest', permlink: 'my-line', title: 'My line', body: 'Kickflip.', json_metadata: { tags: ['skate'], app: 'skatehive/1.0' } }]],
  'comment, optional fields omitted': [['comment', { parent_permlink: 'hive-173115', author: 'vladtest', permlink: 'my-line', body: 'Kickflip.' }]],
  'comment_options with the legacy percent_steem_dollars': [
    ['comment', { parent_author: '', parent_permlink: 'hive-173115', author: 'vladtest', permlink: 'my-line', title: 'T', body: 'B', json_metadata: '' }],
    ['comment_options', { author: 'vladtest', permlink: 'my-line', max_accepted_payout: '1000000.000 HBD', percent_steem_dollars: 5000, allow_votes: true, allow_curation_rewards: false, extensions: [[0, { beneficiaries: [{ account: 'skatehive', weight: 500 }] }]] }],
  ],
  'custom_json, json as an object': [['custom_json', { required_auths: [], required_posting_auths: ['vladtest'], id: 'follow', json: ['follow', { follower: 'vladtest', following: 'skatehive', what: ['blog'] }] }]],
  'custom_json, json omitted': [['custom_json', { required_auths: [], required_posting_auths: ['vladtest'], id: 'ping' }]],
  'account_update2, metadata as objects': [['account_update2', { account: 'sopadevs', posting_json_metadata: { profile: { name: 'sopadevs', version: 2 } } }]],
  'limit_order_create, zone-less ISO expiration': [['limit_order_create', { owner: 'vladtest', orderid: 7, amount_to_sell: '1.000 HIVE', min_to_receive: '0.250 HBD', fill_or_kill: false, expiration: '2026-12-01T00:00:00' }]],
  'limit_order_create, numeric-string expiration': [['limit_order_create', { owner: 'vladtest', orderid: 7, amount_to_sell: '1.000 HIVE', min_to_receive: '0.250 HBD', fill_or_kill: true, expiration: '1764547200' }]],
  'limit_order_create, expiration with an offset': [['limit_order_create', { owner: 'vladtest', orderid: 7, amount_to_sell: '1.000 HBD', min_to_receive: '3.000 HIVE', fill_or_kill: false, expiration: '2026-12-01T02:00:00+02:00' }]],
  'savings, memo omitted': [['transfer_to_savings', { from: 'vladtest', to: 'vladtest', amount: '5.000 HBD' }]],
  'savings withdraw': [['transfer_from_savings', { from: 'vladtest', request_id: 3, to: 'skatehive', amount: '5.000 HIVE', memo: 'rent' }]],
  'claim rewards': [['claim_reward_balance', { account: 'vladtest', reward_hive: '0.001 HIVE', reward_hbd: '0.000 HBD', reward_vests: '12.345678 VESTS' }]],
  'power up, power down, delegate': [
    ['transfer_to_vesting', { from: 'vladtest', to: '', amount: '1.000 HIVE' }],
    ['withdraw_vesting', { account: 'vladtest', vesting_shares: '0.000000 VESTS' }],
    ['delegate_vesting_shares', { delegator: 'vladtest', delegatee: 'skatehive', vesting_shares: '10.000000 VESTS' }],
  ],
  'convert, cancel order': [['convert', { owner: 'vladtest', requestid: 9, amount: '1.000 HBD' }], ['limit_order_cancel', { owner: 'vladtest', orderid: 7 }]],
}

describe('Hive mirror = the serialized values the KeepKey parses', () => {
  for (const [name, operations] of Object.entries(CASES)) {
    test(name, () => {
      const shown = hiveDeviceMirror('/hive/sign-operations', { operations })
      const onDevice = hiveDeviceMirror('/hive/sign-operations', { operations: wireOps(operations) })
      expect(onDevice?.exact).toBe(true)
      expect(shown).toEqual(onDevice)
    })
  }

  test('auths out of order: the firmware refuses them (hive.c), so the mirror never claims screens for them', () => {
    const m = hiveDeviceMirror('/hive/sign-operations', { operations: [['custom_json', { required_auths: [], required_posting_auths: ['zed', 'abe'], id: 'x', json: '{}' }]] })!
    expect(m.exact).toBe(false)
    expect(m.screens.some(s => s.title === 'Custom JSON Auth')).toBe(false)
  })
})
