/**
 * Audit v9 V9-2: the REST Zcash shielded send / shield / deshield routes make
 * the device sign, so they must open the same approval card as every other
 * signing route before the device is touched, and show the amount in ZEC, the
 * full recipient and the memo.
 */
import { beforeAll, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { SIGNING_ROUTES, requiredSigningFields } from '../src/bun/signing-routes'

const UA = 'u1' + 'q'.repeat(210)
const TADDR = 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU'
const ROUTES = ['/api/zcash/shielded/send', '/api/zcash/shielded/shield', '/api/zcash/shielded/deshield']
const NOTHING_RAN = { fvk: 0, sends: 0, shields: 0, deshields: 0 }

let results: Record<string, any>
beforeAll(async () => {
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./support/rest-zcash-shielded-approval.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdout: 'pipe', stderr: 'pipe',
  })
  const timer = setTimeout(() => child.kill(), 20_000)
  const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  clearTimeout(timer)
  if (exit) throw new Error(err || out || `REST Zcash approval fixture exited ${exit}`)
  results = JSON.parse(out.trim().split('\n').at(-1)!)
}, 25_000)

test.each(ROUTES)('%s is a gated signing route with a probe fingerprint', route => {
  expect(SIGNING_ROUTES.has(route)).toBe(true)
  expect(requiredSigningFields(route)).toEqual(route.endsWith('/shield') ? ['amount'] : ['recipient', 'amount'])
})

test('a shielded send shows ZEC, the full recipient and the memo, and a rejection never reaches the device', () => {
  const r = results['send-rejected']
  expect(r.status).toBe(403)
  expect(r.counts).toEqual({ approvals: 1, preSendGates: 0 })
  expect(r.handler).toEqual(NOTHING_RAN)
  expect(r.shown.chain).toBe('zcash')
  expect(r.shown.to).toBe(UA)
  expect(r.shown.value).toBe('0.01 ZEC')
  expect(r.shown.data).toContain(UA)
  expect(r.shown.data).toContain('memo: thanks for lunch')
  expect(results['send-no-memo'].shown.value).toBe('0.00000001 ZEC')
  expect(results['send-no-memo'].shown.data).toContain('memo: (none)')
})

test('a deshield shows the transparent recipient and the ZEC amount', () => {
  const r = results['deshield-rejected']
  expect(r.status).toBe(403)
  expect(r.handler).toEqual(NOTHING_RAN)
  expect(r.shown.chain).toBe('zcash')
  expect(r.shown.to).toBe(TADDR)
  expect(r.shown.value).toBe('1.5 ZEC')
  expect(r.shown.data).toContain(TADDR)
})

test('a shield shows the amount going to this wallet', () => {
  const r = results['shield-rejected']
  expect(r.status).toBe(403)
  expect(r.handler).toEqual(NOTHING_RAN)
  expect(r.shown.chain).toBe('zcash')
  expect(r.shown.value).toBe('0.00012345 ZEC')
  expect(r.shown.to).toBe("This wallet's shielded (Orchard) address")
  expect(r.shown.data).toContain('transparent to shielded')
})

test.each([['send-approved', 'sends', 'broadcast'], ['shield-approved', 'shields', 'shield'], ['deshield-approved', 'deshields', 'unshield']])(
  '%s runs the pre-send gate and the device step once and records one activity row', (name, step, activityType) => {
    const r = results[name]
    expect(r.status).toBe(200)
    expect(r.counts).toEqual({ approvals: 1, preSendGates: 1 })
    expect(r.handler[step]).toBe(1)
    expect(r.activity).toHaveLength(1)
    expect(r.activity[0]).toMatchObject({ chain: 'ZEC', activityType, txid: 'ab'.repeat(32) })
  })

test.each(['send-empty-probe', 'shield-empty-probe'])('%s keeps the gate diagnostic and opens no card', name => {
  const r = results[name]
  expect(r.status).toBe(400)
  expect(r.data.error).toMatch(/Missing signing payload|Empty or invalid signing payload/)
  expect(r.counts.approvals).toBe(0)
  expect(r.handler).toEqual(NOTHING_RAN)
})

test('authentication still comes first', () => {
  expect(results['send-unauthenticated'].status).toBe(401)
  expect(results['send-unauthenticated'].counts.approvals).toBe(0)
})

test.each([
  ['send-privacy-disabled', 403, 'Zcash privacy feature is disabled'],
  ['send-old-firmware', 503, 'Zcash requires firmware >= 7.17.0'],
  ['send-fractional-amount', 400, 'positive integer zatoshis'],
  ['deshield-no-recipient', 400, 'recipient (string)'],
  ['shield-other-account', 400, 'Only account 0 is supported'],
] as const)('%s is refused before the approval card opens', (name, status, error) => {
  const r = results[name]
  expect(r.status).toBe(status)
  expect(r.data.error).toContain(error)
  expect(r.counts.approvals).toBe(0)
  expect(r.handler).toEqual(NOTHING_RAN)
})
