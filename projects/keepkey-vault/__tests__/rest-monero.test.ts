/**
 * Monero over REST (for the browser extension): sign or nothing. While Desktop
 * has XMR off every /monero/ route answers 501 before the device lease, the
 * approval card or any wallet call; a send opens Desktop's approval card with
 * the prepared review before the device signs it.
 */
import { beforeAll, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { SIGNING_ROUTES, requiredSigningFields } from '../src/bun/signing-routes'

const NOTHING = { acquisitions: 0, approvals: 0, status: 0, addresses: 0, prepares: 0, sends: 0 }
const ROUTES = ['status', 'address', 'prepare-send', 'send']
const RECIPIENT = '4' + 'A'.repeat(94)

let results: Record<string, any>
let notInBuild: string
beforeAll(async () => {
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./support/rest-monero.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdout: 'pipe', stderr: 'pipe',
  })
  const timer = setTimeout(() => child.kill(), 20_000)
  const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  clearTimeout(timer)
  if (exit) throw new Error(err || out || `REST Monero fixture exited ${exit}`)
  ;({ results, notInBuild } = JSON.parse(out.trim().split('\n').at(-1)!))
}, 25_000)

test('/monero/send is a gated signing route keyed by its prepareId', () => {
  expect(SIGNING_ROUTES.has('/monero/send')).toBe(true)
  expect(requiredSigningFields('/monero/send')).toEqual(['prepareId'])
})

test.each(ROUTES)('%s answers 501 when this build has no Monero, touching nothing', route => {
  const r = results[`not-in-build/${route}`]
  expect(r.last.status).toBe(501)
  expect(r.last.data.error).toBe(notInBuild)
  expect(notInBuild).toBe('Monero is not enabled in this KeepKey Desktop build')
  expect(r.counts).toEqual(NOTHING)
})

test.each(ROUTES)('%s answers 501 with Desktop\'s reason when Monero is off, touching nothing', route => {
  const r = results[`turned-off/${route}`]
  expect(r.last.status).toBe(501)
  expect(r.last.data.error).toBe('Monero is turned off in KeepKey Desktop Settings')
  expect(r.counts).toEqual(NOTHING)
})

test.each(ROUTES)('%s requires a paired app before anything else', route => {
  const r = results[`unauthenticated/${route}`]
  expect(r.last.status).toBe(401)
  expect(r.counts).toEqual(NOTHING)
})

test('status returns the wallet status without the device lease', () => {
  const r = results.status
  expect(r.last.status).toBe(200)
  expect(r.last.data.available).toBe(true)
  expect(r.counts).toEqual({ ...NOTHING, status: 1 })
})

test('address returns the address and minor index through the device lease', () => {
  const r = results.address
  expect(r.last).toEqual({ status: 200, data: { address: '8' + 'B'.repeat(94), minor: 3 } })
  expect(r.counts).toEqual({ ...NOTHING, acquisitions: 1, addresses: 1 })
  expect(results['address-bad-minor'].last.status).toBe(400)
  expect(results['address-bad-minor'].counts).toEqual(NOTHING)
})

test('prepare-send returns the review and signs nothing', () => {
  const r = results.prepare
  expect(r.last.status).toBe(200)
  expect(r.last.data).toMatchObject({ prepareId: 'cd'.repeat(16), recipient: RECIPIENT, amountAtomic: '1500000000000', feeAtomic: '30000000', totalAtomic: '1500030000000' })
  expect(r.counts).toEqual({ ...NOTHING, prepares: 1 })
  expect(results['prepare-both-amount-and-max'].last.status).toBe(400)
  expect(results['prepare-both-amount-and-max'].counts).toEqual(NOTHING)
  expect(results['prepare-wallet-refuses'].last).toEqual({ status: 409, data: { error: 'Enter a valid Monero mainnet address' } })
})

test('an approved send opens one card with the review, then signs once', () => {
  const r = results.approved
  expect(r.responses.map((x: any) => x.status)).toEqual([200, 200])
  expect(r.last.data).toEqual({ txid: 'ef'.repeat(32) })
  expect(r.counts).toEqual({ ...NOTHING, prepares: 1, approvals: 1, sends: 1, acquisitions: 1 })
  expect(r.order).toEqual(['approval', 'send'])
  const [card] = r.shown
  expect(card.chain).toBe('monero')
  expect(card.to).toBe(RECIPIENT)
  expect(card.value).toBe('1.500000000000 XMR')
  expect(card.data).toContain(`to: ${RECIPIENT}`)
  expect(card.data).toContain('amount: 1.500000000000 XMR')
  expect(card.data).toContain('network fee: 0.000030000000 XMR')
  expect(card.data).toContain('total: 1.500030000000 XMR')
})

test('a denied send is 403 and nothing is signed', () => {
  const r = results.denied
  expect(r.last.status).toBe(403)
  expect(r.last.data.error).toBe('Signing rejected by user')
  expect(r.counts.approvals).toBe(1)
  expect(r.counts.sends).toBe(0)
})

test('a send with no prepared review is refused before the card opens', () => {
  const r = results['send-unprepared']
  expect(r.last.status).toBe(409)
  expect(r.counts).toEqual(NOTHING)
})

test('a review is signed at most once', () => {
  const r = results['send-twice']
  expect(r.responses.map((x: any) => x.status)).toEqual([200, 200, 409])
  expect(r.counts.approvals).toBe(1)
  expect(r.counts.sends).toBe(1)
})

test('an empty send probe keeps the gate diagnostic and opens no card', () => {
  const r = results['send-empty-probe']
  expect(r.last.status).toBe(400)
  expect(r.last.data.error).toContain('Missing signing payload')
  expect(r.counts.approvals).toBe(0)
  expect(r.counts.sends).toBe(0)
})
