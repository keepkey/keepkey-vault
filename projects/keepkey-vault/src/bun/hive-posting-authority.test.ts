import { describe, expect, test } from 'bun:test'
import { HIVE_POSTING_AUTHORITY } from '../shared/flags'
import { HIVE_MAINNET_CHAIN_ID } from './txbuilder/hive-ops'
import { hiveTxId } from './txbuilder/hive-broadcast'
import { approvalSummary } from '../shared/approval-summary'
import { secp256k1 } from '@noble/curves/secp256k1'
import {
  CLIENT_CIPHER_FLAGS, CLIENT_CIPHER_MAX_BYTES, PostingAuthorityError, assertSignedMatchesPlan, parseClientCipherRequest,
  parseSignedAccountUpdate, planPostingAuthority, pubToStm, signedAccountUpdateJson, stmToPub,
} from './hive-posting-authority'
import type { HiveAccountAuthorities, HiveAuthority } from '../shared/hive-onboarding'

const key = (n: number) => pubToStm(secp256k1.getPublicKey(new Uint8Array(32).fill(n), true))
const DEVICE = { owner: key(1), active: key(2), posting: key(3), memo: key(4) }
const CLIENT = key(9)
const single = (k: string): HiveAuthority => ({ weight_threshold: 1, account_auths: [], key_auths: [[k, 1]] })
const chain = (over: Partial<HiveAccountAuthorities> = {}): HiveAccountAuthorities => ({
  name: 'sopadevs', owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(DEVICE.posting),
  memo_key: DEVICE.memo, json_metadata: '', posting_json_metadata: '', pending_claimed_accounts: 0, balance: '1.000 HIVE', ...over,
})
const refused = (fn: () => unknown, status: number, text: RegExp) => {
  try { fn() } catch (e) {
    expect(e).toBeInstanceOf(PostingAuthorityError)
    expect((e as PostingAuthorityError).status).toBe(status)
    expect((e as Error).message).toMatch(text)
    return e as PostingAuthorityError
  }
  throw new Error('expected a refusal')
}

describe('restricted cipher-key-value', () => {
  const ok = { key: 'keepkey-client:hive-posting:sopadevs', value: '00'.repeat(32), iv: '11'.repeat(16) }
  test('accepts the client namespace, fixed sizes', () => {
    const r = parseClientCipherRequest({ ...ok, decrypt: true })
    expect(r.key).toBe(ok.key)
    expect(r.value.length).toBe(32)
    expect(r.decrypt).toBe(true)
  })
  test('refuses any other key name (password bank, volume key, free-form)', () => {
    for (const k of ['KeepKey Password Bank locate private bank', 'keepkey-client:hive-posting:', 'keepkey-client:other:x', 'x']) {
      refused(() => parseClientCipherRequest({ ...ok, key: k }), 403, /namespace/)
    }
  })
  test('flags are fixed: encrypting a fresh wrapping key needs no button, unwrapping always does', () => {
    expect(CLIENT_CIPHER_FLAGS).toEqual({ askOnEncrypt: false, askOnDecrypt: true })
    expect(Object.isFrozen(CLIENT_CIPHER_FLAGS)).toBe(true)
  })
  test('refuses caller-set paths or ask flags', () => {
    refused(() => parseClientCipherRequest({ ...ok, address_n_list: [1] }), 400, /fixed by the vault/)
    refused(() => parseClientCipherRequest({ ...ok, ask_on_decrypt: false }), 400, /fixed by the vault/)
  })
  test('refuses odd sizes and oversize payloads', () => {
    refused(() => parseClientCipherRequest({ ...ok, value: '00'.repeat(15) }), 400, /multiple of 16/)
    refused(() => parseClientCipherRequest({ ...ok, value: '00'.repeat(CLIENT_CIPHER_MAX_BYTES + 16) }), 400, /multiple of 16/)
    refused(() => parseClientCipherRequest({ ...ok, iv: '00'.repeat(8) }), 400, /16 bytes/)
  })
})

describe('HiveSignAccountUpdate locks', () => {
  test('dedicates posting when owner/active/memo are exactly this KeepKey', () => {
    const plan = planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true })
    expect(plan.after).toEqual(single(CLIENT))
    expect(plan.before).toEqual(single(DEVICE.posting))
    expect(plan.droppedApps).toEqual([])
  })
  test('refuses if owner, active or memo differ on chain — never lock the account', () => {
    refused(() => planPostingAuthority({ chain: chain({ owner: single(key(7)) }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 409, /owner/)
    refused(() => planPostingAuthority({ chain: chain({ active: single(key(7)) }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 409, /active/)
    refused(() => planPostingAuthority({ chain: chain({ memo_key: key(7) }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 409, /memo/)
  })
  test('refuses a multisig or shared owner/active even if this KeepKey is among the keys', () => {
    const shared: HiveAuthority = { weight_threshold: 1, account_auths: [], key_auths: [[DEVICE.active, 1], [key(7), 1]] }
    refused(() => planPostingAuthority({ chain: chain({ active: shared }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 409, /active/)
    const withApp: HiveAuthority = { weight_threshold: 1, account_auths: [['someapp', 1]], key_auths: [[DEVICE.owner, 1]] }
    refused(() => planPostingAuthority({ chain: chain({ owner: withApp }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 409, /owner/)
  })
  test('the unsigned plan lists all apps for desktop confirmation', () => {
    const posting: HiveAuthority = { weight_threshold: 1, account_auths: [['ecency.app', 1], ['peakd.app', 1]], key_auths: [[DEVICE.posting, 1]] }
    expect(planPostingAuthority({ chain: chain({ posting }), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }).droppedApps).toEqual(['ecency.app', 'peakd.app'])
  })
  test('revoke only hands posting back to the KeepKey posting key', () => {
    const plan = planPostingAuthority({ chain: chain({ posting: single(CLIENT) }), device: DEVICE, postingKey: DEVICE.posting, change: 'revoke' })
    expect(plan.after).toEqual(single(DEVICE.posting))
    refused(() => planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: CLIENT, change: 'revoke' }), 400, /back to this KeepKey/)
  })
  test('refuses a missing account, a bad key, or reusing a KeepKey key as the browser key', () => {
    refused(() => planPostingAuthority({ chain: null, device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 404, /not found/)
    refused(() => planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: 'STMbad', change: 'dedicate', firmwareAcceptsExternalPosting: true }), 400, /public key/)
    refused(() => planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: DEVICE.active, change: 'dedicate', firmwareAcceptsExternalPosting: true }), 400, /separate key/)
  })
})

// Encoder for test fixtures only (the vault never builds op 10 itself — the device does).
const enc = {
  u16: (n: number) => [n & 0xff, n >> 8],
  u32: (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff],
  str: (s: string) => { const b = [...new TextEncoder().encode(s)]; return [b.length, ...b] },
  auth: (a: HiveAuthority) => [...enc.u32(a.weight_threshold), a.account_auths.length, ...a.account_auths.flatMap(([n, w]) => [...enc.str(n), ...enc.u16(w)]),
    a.key_auths.length, ...a.key_auths.flatMap(([k, w]) => [...stmToPub(k), ...enc.u16(w)])],
}
const accountUpdateTx = (o: { account: string; owner: HiveAuthority; active: HiveAuthority; posting: HiveAuthority; memo: string }, trailing: number[] = []) =>
  Uint8Array.from([...enc.u16(4660), ...enc.u32(0xdeadbeef), ...enc.u32(0x5fffab20), 1, 10, ...enc.str(o.account),
    1, ...enc.auth(o.owner), 1, ...enc.auth(o.active), 1, ...enc.auth(o.posting), ...stmToPub(o.memo), ...enc.str(''), 0, ...trailing])

describe('device-signed bytes are parsed back and compared before broadcast', () => {
  const plan = planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true })
  test('the exact plan passes and yields the broadcast JSON', () => {
    const tx = accountUpdateTx({ account: 'sopadevs', owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(CLIENT), memo: DEVICE.memo })
    const signed = parseSignedAccountUpdate(tx)
    expect(signed.refBlockNum).toBe(4660)
    expect(() => assertSignedMatchesPlan(signed, plan, DEVICE)).not.toThrow()
    expect(signedAccountUpdateJson(signed)).toEqual(['account_update', {
      account: 'sopadevs', owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(CLIENT), memo_key: DEVICE.memo, json_metadata: '',
    }])
  })
  test('a device that changed owner/active/memo or the posting key is not broadcast', () => {
    for (const bad of [
      { owner: single(key(7)), active: single(DEVICE.active), posting: single(CLIENT), memo: DEVICE.memo },
      { owner: single(DEVICE.owner), active: single(key(7)), posting: single(CLIENT), memo: DEVICE.memo },
      { owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(key(7)), memo: DEVICE.memo },
      { owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(CLIENT), memo: key(7) },
    ]) {
      const signed = parseSignedAccountUpdate(accountUpdateTx({ account: 'sopadevs', ...bad }))
      refused(() => assertSignedMatchesPlan(signed, plan, DEVICE), 502, /differs from the plan/)
    }
  })
  test('malformed signed bytes are refused', () => {
    const good = accountUpdateTx({ account: 'sopadevs', owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(CLIENT), memo: DEVICE.memo })
    refused(() => parseSignedAccountUpdate(good.slice(0, 40)), 502, /truncated/)
    refused(() => parseSignedAccountUpdate(Uint8Array.from([...good, 0])), 502, /trailing/)
  })
})

describe('firmware 378cf30: HiveSignAccountUpdate installs the device keys, ignoring new_*_key', () => {
  // Exactly what hive_serialize_account_update produces: the four DEVICE-derived
  // keys (owner/active/posting/memo), json_metadata "".
  const firmwareBytes = accountUpdateTx({ account: 'sopadevs', owner: single(DEVICE.owner), active: single(DEVICE.active), posting: single(DEVICE.posting), memo: DEVICE.memo })

  test('dedicate is refused up front (no vault approval, no button), with a clear firmware message', () => {
    const e = refused(() => planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: CLIENT, change: 'dedicate' }), 501, /firmware/)
    expect(e.details).toEqual({ firmwareSupportsDedicate: false })
  })

  test('the real failure: a dedicate plan vs the firmware-signed bytes → refused, diagnostics show planned vs signed posting', () => {
    const plan = planPostingAuthority({ chain: chain(), device: DEVICE, postingKey: CLIENT, change: 'dedicate', firmwareAcceptsExternalPosting: true })
    const e = refused(() => assertSignedMatchesPlan(parseSignedAccountUpdate(firmwareBytes), plan, DEVICE), 502, /differs from the plan \(posting\)/)
    expect(e.details?.mismatch).toEqual(['posting'])
    expect((e.details as any).planned.posting.key_auths).toEqual([[CLIENT, 1]])
    expect((e.details as any).signed.posting.key_auths).toEqual([[DEVICE.posting, 1]])
    expect((e.details as any).signed.json_metadata).toBe('')
    const containsPrivateKey = (data: unknown) => /(?:^|[^1-9A-HJ-NP-Za-km-z])5[1-9A-HJ-NP-Za-km-z]{50}(?![1-9A-HJ-NP-Za-km-z])/.test(JSON.stringify(data))
    expect(containsPrivateKey({ example: '5' + 'x'.repeat(50) })).toBe(true)
    expect(containsPrivateKey(e.details)).toBe(false)
  })

  test('revoke matches what the firmware signs (posting back to the KeepKey) and still passes the byte check', () => {
    const plan = planPostingAuthority({ chain: chain({ posting: single(CLIENT) }), device: DEVICE, postingKey: DEVICE.posting, change: 'revoke' })
    expect(() => assertSignedMatchesPlan(parseSignedAccountUpdate(firmwareBytes), plan, DEVICE)).not.toThrow()
  })
})

/** Execute the real approval and confirmation code with an in-memory REST handler.
 * All device, lookup and gateway responses are fixtures. No sockets are opened. */
import { mock, spyOn } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function postingReview(change: 'dedicate' | 'revoke', mode: 'normal' | 'disabled' | 'decline' | 'changed' | 'after-sign' | 'confirmed' | 'header' | 'no-review' | 'profile' = 'normal') {
  const dir = mkdtempSync(join(tmpdir(), 'vault-review-posting-'))
  const before = chain({ json_metadata: mode === 'profile' ? '{"profile":{}}' : '', posting: { ...single(DEVICE.posting), account_auths: [['fixtureapp', 1]], key_auths: [[DEVICE.posting, 1], [CLIENT, 1]] } })
  const serializedTx = accountUpdateTx({ account: before.name, owner: single(DEVICE.owner),
    active: single(DEVICE.active), posting: single(DEVICE.posting), memo: DEVICE.memo })
  const expiration = Math.floor(Date.now() / 1000) + 100
  serializedTx.set(enc.u32(expiration), 6)
  const trace: string[] = []
  const approvals: any[] = []
  let handle: any
  const server = { port: 12345, hostname: '127.0.0.1', stop() {}, timeout() {},
    requestIP: () => ({ address: '127.0.0.1' }) }
  const serve = spyOn(Bun, 'serve').mockImplementation(((opts: any) => {
    handle = opts.fetch
    return server
  }) as any)
  const gateway = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown) => {
    if (url === 'https://api.keepkey.info/api/v1/hive/tx-params') {
      return Response.json({ success: true, chainId: HIVE_MAINNET_CHAIN_ID, refBlockNum: mode === 'header' ? 1000 : 4660, refBlockPrefix: 0xdeadbeef, expirationUnix: expiration })
    }
    if (url === 'https://api.keepkey.info/api/v1/hive/broadcast-ops') {
      trace.push('simulated broadcast')
      return Response.json({ success: true, txid: hiveTxId(serializedTx) })
    }
    if (url === 'https://api.keepkey.info/api/v1/hive/account-info/' + before.name) {
      trace.push('lookup')
      const current = structuredClone(before)
      if (mode === 'changed' && trace.includes('approval') || mode === 'after-sign' && trace.includes('fixture signature')) {
        current.posting.account_auths.push(['newapp', 1])
      }
      if (trace.includes('simulated broadcast')) {
        current.posting.key_auths = [[DEVICE.posting, 1]]
        if (mode === 'confirmed') current.posting.account_auths = []
      }
      return Response.json({ success: true, exists: true, account: current })
    }
    throw new Error('Unexpected request in offline test')
  }) as any)
  mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
  mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
  mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
  const db = await import('./db')
  try {
    db.initDb()
    db.setSetting('hive_enabled', mode === 'disabled' ? '0' : '1')
    const { startRestApi } = await import('./rest-api')
    const engine: any = Object.assign(new EventEmitter(), {
      isEmulator: false, isPassphraseWallet: false, isLocked: false,
      getDeviceState: () => ({ state: 'ready', firmwareVersion: '7.17.0', deviceId: 'review-device' }),
      getCachedFeaturesSnapshot: () => undefined,
      wallet: {
        hiveGetPublicKey: async ({ addressNList }: any) => {
          trace.push('read key')
          return { publicKey: [DEVICE.owner, DEVICE.active, undefined, DEVICE.memo, DEVICE.posting][addressNList[2] - 0x80000000] }
        },
        hiveSignAccountUpdate: async () => {
          trace.push('fixture signature')
          return { serializedTx, signature: new Uint8Array(65).fill(0x1f) }
        },
      },
    })
    const auth: any = {
      requireAuth: () => ({ name: 'Fixture', url: 'https://fixture.invalid' }),
      extractBearerToken: () => 'test', validate: () => true, getAccount: () => undefined,
    }
    startRestApi(engine, auth, 0, {
      onApiLog: () => {}, onPairRequest: () => {}, getVersion: () => 'test',
      getPioneerApiBase: () => 'https://fixture.invalid',
      onSigningRequest: mode === 'no-review' ? undefined : async (info: any) => {
        trace.push('approval')
        approvals.push(approvalSummary(info))
        return { approved: mode !== 'decline' }
      },
      onSigningDismissed: () => {},
    } as any, '127.0.0.1')
    const response = await handle(new Request('http://127.0.0.1:12345/hive/posting-authority', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test', Host: '127.0.0.1:12345' },
      body: JSON.stringify({ account: before.name, change, posting_key: CLIENT, allow_drop_apps: true }),
    }), server)
    return { status: response.status, result: await response.json(), trace, approvals }
  } finally {
    db.closeDb()
    serve.mockRestore()
    gateway.mockRestore()
    mock.restore()
    rmSync(dir, { recursive: true, force: true })
  }
}

const optIn = HIVE_POSTING_AUTHORITY ? test : test.skip
const standard = HIVE_POSTING_AUTHORITY ? test.skip : test
standard('default build refuses posting changes before approval, lookup or device access', async () => {
  for (const change of ['revoke', 'dedicate'] as const) {
    const { status, trace } = await postingReview(change)
    expect(status).toBe(403)
    expect(trace).toEqual([])
  }
})

test('disabling Hive blocks revocation before approvals and key reads', async () => {
  const { status, trace } = await postingReview('revoke', 'disabled')
  expect(status).toBe(403)
  expect(trace).toEqual([])
})

optIn('review: stale Hive posting authority with a delegated app cannot confirm revocation', async () => {
  const { status, result, trace } = await postingReview('revoke')
  expect(status).toBe(200)
  expect(trace).toContain('simulated broadcast')
  expect(result.droppedApps).toEqual(['fixtureapp'])
  expect(result.confirmed).toBe(false)
}, 15_000)

optIn('review: Vault identifies the delegated app to the user before revocation', async () => {
  const { status, trace, approvals } = await postingReview('revoke')
  expect(status).toBe(200)
  expect(approvals.length).toBeGreaterThan(0)
  const summary = approvals[0]
  expect(summary.enterBlocked).toBe(true)
  expect(summary.atStake.lines).toContain('@fixtureapp')
  expect(summary.atStake.lines).toContain(CLIENT)
  expect(summary.who.addresses).toEqual([DEVICE.posting])
  expect(trace.indexOf('lookup')).toBeLessThan(trace.indexOf('approval'))
  expect(trace.indexOf('fixture signature')).toBeGreaterThan(trace.indexOf('approval'))
}, 15_000)

optIn('review: the unsupported posting-key change is refused before asking the user', async () => {
  const { status, trace } = await postingReview('dedicate')
  expect(status).toBe(501)
  expect(trace).toEqual([])
})

optIn('revoke requires fresh local consent even if caller supplied allow_drop_apps', async () => {
  for (const [mode, expected] of [['decline', 403], ['no-review', 503], ['changed', 409], ['profile', 409]] as const) {
    const { status, trace } = await postingReview('revoke', mode)
    expect({ mode, status }).toEqual({ mode, status: expected })
    expect(trace).not.toContain('fixture signature')
    expect(trace).not.toContain('simulated broadcast')
  }
})

optIn('stale signed header or a change during the device prompt stops broadcast', async () => {
  for (const [mode, expected] of [['header', 502], ['after-sign', 409]] as const) {
    const { status, trace } = await postingReview('revoke', mode)
    expect(status).toBe(expected)
    expect(trace).toContain('fixture signature')
    expect(trace).not.toContain('simulated broadcast')
  }
})

optIn('confirmed only when the complete refreshed posting authority matches the reviewed plan', async () => {
  const { status, result } = await postingReview('revoke', 'confirmed')
  expect(status).toBe(200)
  expect(result.confirmed).toBe(true)
})
