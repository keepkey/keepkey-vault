import { expect, test } from 'bun:test'
import { SafeTransactionService } from './safe-transaction-service'
import type { SafeProposal } from '../shared/safe-multisig'

const base = 'https://api.safe.global/tx-service/base'
const queue = 'https://api.safe.global/queue'
const safe = '0x1111111111111111111111111111111111111111'
const sender = '0x2222222222222222222222222222222222222222'
const hash = '0x' + 'ab'.repeat(32)
const signature = '0x' + '12'.repeat(65)
const proposal: SafeProposal = { format: 'keepkey-safe-v1', chainId: 8453, safe, hash, transaction: { nonce: '0', to: sender, data: '0x', value: '1', operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: '0x' + '0'.repeat(40), refundReceiver: '0x' + '0'.repeat(40) }, signatures: { [sender]: signature } }
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })
function client(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const request = (async (input: any, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init })
    if (url.startsWith('https://safe-config.safe.global/'))
      return json({ results: [{ chainId: '8453', transactionService: base }], next: null })
    return handler(url, init)
  }) as typeof fetch
  return { service: new SafeTransactionService(request, 'test-api-key'), calls }
}
// The fields a pending transaction has in the Safe Queue Service, as it answered on 30 December 2026.
const row = (over: object = {}) => ({ safeTxHash: hash, chainId: '8453', safe, nonce: '0', proposer: sender, proposedVia: 'OWNER', proposedBy: null,
  to: sender, value: '1', data: null, operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: null, refundReceiver: null,
  failed: null, notes: null, originName: 'KeepKey Vault', originUrl: null, txHash: null, executor: null,
  created: '2026-12-24T11:37:14.836342Z', modified: '2026-12-24T11:37:14.836342Z', confirmations: [{ owner: sender, signature }], ...over })
test('the pending queue is read from the queue service, every page, with optional bearer authentication', async () => {
  // Its page links name the port.
  const c = client(url => url.includes('offset=1') ? json({ results: [row({ nonce: '1' })], next: null })
    : json({ results: [row()], next: `https://api.safe.global:443/queue/api/v1/multisig-transactions/queue?safes=${safe}%3A8453&offset=1&limit=1` }))
  expect((await c.service.pending(8453, safe, '0')).map((r: any) => r.nonce)).toEqual(['0', '1'])
  expect(c.calls[0]!.url).toBe(`${queue}/api/v1/multisig-transactions/queue?safes=${safe}:8453&nonceOrder=asc&limit=20`)
  expect(c.calls[0]!.init?.headers).toMatchObject({ Authorization: 'Bearer test-api-key' })
  expect(c.calls.every(c => c.init?.redirect === 'error')).toBe(true)
})
test('a queue row keeps the names callers verify: not executed, zero addresses, submission date', async () => {
  const c = client(() => json({ results: [row(), row({ txHash: '0x' + 'cd'.repeat(32) }), row({ txHash: undefined })], next: null }))
  const rows = await c.service.pending(8453, safe, '0') as any[]
  const zero = '0x' + '0'.repeat(40)
  expect(rows[0]).toMatchObject({ isExecuted: false, gasToken: zero, refundReceiver: zero, submissionDate: '2026-12-24T11:37:14.836342Z' })
  // Executed, or not said: neither is taken as pending.
  expect(rows.slice(1).map(r => r.isExecuted)).toEqual([true, true])
})
test('a nonce the chain has already used is left out, a malformed one is kept for the caller to report', async () => {
  const c = client(() => json({ results: [row({ nonce: '4' }), row({ nonce: '5' }), row({ nonce: null }), null], next: null }))
  expect((await c.service.pending(8453, safe, '5')).map((r: any) => r?.nonce)).toEqual(['5', null, undefined])
})
test('owner discovery uses the v2 owner endpoint, canonicalizes addresses and deduplicates results', async () => {
  const c = client(() => json({ results: [{ address: safe }, { address: safe.toLowerCase() }], next: null }))
  expect(await c.service.ownedSafes(8453, sender)).toEqual([safe])
  expect(c.calls[1]!.url).toBe(`${base}/api/v2/owners/${sender}/safes/`)
})
test('cross-service pagination is rejected before credentials or data leave the service', async () => {
  for (const next of ['https://attacker.invalid/api/steal', `${queue}/../other/api/steal`, `${queue}/api/../../other/api/steal`, `${base}/api/steal`, 'http://api.safe.global/queue/api/steal']) {
    const c = client(() => json({ results: [], next }))
    await expect(c.service.pending(8453, safe, '0')).rejects.toThrow('outside its service')
    expect(c.calls).toHaveLength(1)
  }
})
test('cycles, malformed pages and partial pagination fail visibly', async () => {
  const cycle = client(url => json({ results: [], next: url }))
  await expect(cycle.service.pending(8453, safe, '0')).rejects.toThrow('repeated a page')
  const malformed = client(() => json({ count: 0 }))
  await expect(malformed.service.pending(8453, safe, '0')).rejects.toThrow('Invalid')
  let page = 0
  const cap = client(() => json({ results: [], next: `${queue}/api/v1/queue?offset=${++page}` }))
  await expect(cap.service.pending(8453, safe, '0')).rejects.toThrow('pagination limit')
})
test('a new proposal goes to the queue service with its chain, Safe and signature in the body', async () => {
  const c = client((_url, init) => init?.method === 'POST' ? json(row(), 201) : json({ detail: 'MultisigTransaction not found.' }, 404))
  await c.service.publish(proposal, sender)
  expect(c.calls.map(c => c.url)).toEqual([`${queue}/api/v1/multisig-transactions/${hash}`, `${queue}/api/v1/multisig-transactions`])
  expect(JSON.parse(String(c.calls[1]!.init?.body))).toEqual({ ...proposal.transaction, data: null, chainId: 8453, safe, signatures: [signature], originName: 'KeepKey Vault' })
  // Real calldata is sent as it is.
  await c.service.publish({ ...proposal, transaction: { ...proposal.transaction, data: '0xa9059cbb' } }, sender)
  expect(JSON.parse(String(c.calls.at(-1)!.init?.body)).data).toBe('0xa9059cbb')
})
test('a proposal the service already has gets this confirmation instead', async () => {
  // Known before the write, and proposed by someone else between the lookup and the write.
  for (const lookup of [200, 404]) {
    const c = client((url, init) => init?.method !== 'POST' ? json({}, lookup)
      : url.endsWith('/signatures') ? json([{ owner: sender, signature }], 201) : json({ detail: 'exists' }, 409))
    await c.service.publish(proposal, sender)
    expect(c.calls.at(-1)!.url).toBe(`${queue}/api/v1/multisig-transactions/${hash}/signatures`)
    expect(JSON.parse(String(c.calls.at(-1)!.init?.body))).toEqual({ signatures: [signature] })
  }
})
test('sharing the same approval twice succeeds; a rejected one is reported', async () => {
  const again = client((_url, init) => init?.method === 'POST' ? json({ detail: 'already confirmed' }, 409) : json({}))
  await again.service.publish(proposal, sender)
  await expect(client(() => json({ detail: 'Invalid signature' }, 422)).service.confirm(hash, signature)).rejects.toThrow('422: {"detail":"Invalid signature"}')
})
test('missing approval and service failures do not cause a write or an alternate-route retry', async () => {
  const c = client(() => json({}, 429))
  await expect(c.service.publish({ ...proposal, signatures: {} }, sender)).rejects.toThrow('Approve')
  expect(c.calls).toHaveLength(0)
  await expect(c.service.publish(proposal, sender)).rejects.toThrow('429')
  expect(c.calls.some(c => c.init?.method === 'POST')).toBe(false)
})
