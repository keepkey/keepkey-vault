import { expect, test } from 'bun:test'
import { SafeTransactionService } from './safe-transaction-service'
import type { SafeProposal } from '../shared/safe-multisig'

const base = 'https://api.safe.global/tx-service/base'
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
const queue = 'https://api.safe.global/queue/api/v1/multisig-transactions'
const pending = `${queue}/queue?safes=${safe}:8453&nonceOrder=asc&limit=100`
const existing = `${queue}/${hash}`
const confirmation = { owner: sender, signature }
const requested = { owner: sender, safe }
const row = {
  ...proposal.transaction, chainId: '8453', safe, safeTxHash: hash, txHash: null, confirmations: [],
  to: null, gasToken: null, refundReceiver: null, data: null, created: '2026-12-28T12:00:00Z',
}
const page = (results: unknown[], next: string | null = null) => json({ count: results.length, results, next, previous: null })
const postBody = (call: { init?: RequestInit }) => JSON.parse(String(call.init?.body))

test('pending uses only the Queue Service, follows pages and normalizes the documented response', async () => {
  const next = pending + '&offset=100'
  const c = client(url => url === pending ? page([row, { ...row, nonce: '1' }], next)
    : page([{ ...row, nonce: '9007199254740993', value: '9007199254740997', confirmations: [confirmation] }]))
  const results = await c.service.pending(8453, safe, '1')
  expect(c.calls.map(c => c.url)).toEqual([pending, next])
  expect(c.calls.every(c => c.init?.redirect === 'error' && new Headers(c.init.headers).get('authorization') === 'Bearer test-api-key')).toBe(true)
  expect(results.map(t => t.nonce)).toEqual(['1', '9007199254740993'])
  const zero = '0x' + '0'.repeat(40)
  expect(results[0]).toMatchObject({ isExecuted: false, submissionDate: row.created, gasToken: zero, refundReceiver: zero, to: zero, data: null })
  expect(results[1]).toMatchObject({ value: '9007199254740997', confirmations: [confirmation] })
})
test('owner discovery stays on the configured v2 owner endpoint and deduplicates all pages', async () => {
  const path = `${base}/api/v2/owners/${sender}/safes/`
  const c = client(url => page([{ address: safe }], url === path ? path + '?offset=1' : null))
  expect(await c.service.ownedSafes(8453, sender)).toEqual([safe])
  expect(c.calls.slice(1).map(c => c.url)).toEqual([path, path + '?offset=1'])
  const invalid = client(() => page([], pending))
  await expect(invalid.service.ownedSafes(8453, sender)).rejects.toThrow('outside its service')
})
test('page links cannot switch service or path', async () => {
  for (const next of ['https://example.invalid/page', `${queue}/../other`, `${base}/api/queue`, existing]) {
    const c = client(() => page([], next))
    await expect(c.service.pending(8453, safe, '0')).rejects.toThrow('outside its service')
    expect(c.calls).toHaveLength(1)
  }
})
test('cycles, malformed pages and partial pagination fail visibly', async () => {
  const cycle = client(url => page([], url))
  await expect(cycle.service.pending(8453, safe, '0')).rejects.toThrow('repeated a page')
  const malformed = client(() => json({ count: 0 }))
  await expect(malformed.service.pending(8453, safe, '0')).rejects.toThrow('Invalid')
  let n = 0
  const cap = client(() => page([], pending + '&offset=' + ++n))
  await expect(cap.service.pending(8453, safe, '0')).rejects.toThrow('pagination limit')
  expect(cap.calls).toHaveLength(20)
})
test('the queue cannot silently change the chain, Safe, execution state or integer precision', async () => {
  for (const change of [{ chainId: '1' }, { safe: sender }, { txHash: undefined }, { nonce: '1.5' },
    { nonce: 9007199254740992 }, { value: 9007199254740992 }, { gasToken: undefined }, { confirmations: null }]) {
    const c = client(() => page([{ ...row, ...change }]))
    await expect(c.service.pending(8453, safe, '0')).rejects.toThrow()
  }
  const c = client(() => page([{ ...row, txHash: hash }, { ...row, nonce: '15' }]))
  expect((await c.service.pending(8453, safe, '0')).map(t => t.nonce)).toEqual(['15'])
})
test('new proposals send the selected signature and original decimal amounts under Queue Service field names', async () => {
  const c = client(url => url === existing ? json({}, 404) : json({ ...row, confirmations: [confirmation] }, 201))
  const transaction = { ...proposal.transaction, value: '9007199254740993' }
  await c.service.publish({ ...proposal, transaction, signatures: { ...proposal.signatures, [safe]: 'other' } }, sender)
  expect(c.calls.map(c => c.url)).toEqual([existing, queue])
  expect(c.calls[1]!.init?.method).toBe('POST')
  expect(postBody(c.calls[1]!)).toEqual({ ...transaction, safe, chainId: 8453, signatures: [signature], originName: 'KeepKey Vault' })
  expect(c.calls.every(c => c.init?.redirect === 'error')).toBe(true)
})
test('shared proposals and direct approvals send a signatures array to the hash endpoint', async () => {
  for (const direct of [false, true]) {
    const c = client(url => url === existing ? json(row) : json([confirmation], 201))
    if (direct) await c.service.confirm(8453, hash, signature, requested)
    else await c.service.publish(proposal, sender)
    expect(c.calls.map(c => c.url)).toEqual([...(direct ? [] : [existing]), existing + '/signatures'])
    expect(postBody(c.calls.at(-1)!)).toEqual({ signatures: [signature] })
  }
})
test('a proposal already confirmed by this signer needs no duplicate write', async () => {
  const c = client(() => json({ ...row, confirmations: [confirmation] }))
  await c.service.publish(proposal, sender)
  expect(c.calls.map(c => c.url)).toEqual([existing])
})
test('a duplicate confirmation is accepted only when the queue contains the exact signature', async () => {
  for (const alreadySigned of [true, false]) {
    const c = client(url => url === existing ? json({ ...row, confirmations: alreadySigned ? [confirmation] : [] }) : json({}, 409))
    const run = c.service.confirm(8453, hash, signature, requested)
    if (alreadySigned) await run
    else await expect(run).rejects.toThrow('409')
    expect(c.calls.map(c => c.url)).toEqual([existing + '/signatures', existing])
  }
})
test('an empty response cannot be shown as a confirmed signature', async () => {
  const c = client(() => json([]))
  await expect(c.service.confirm(8453, hash, signature, requested)).rejects.toThrow('did not return')
})
test('proposal and confirmation receipts must include the submitting owner and signature', async () => {
  for (const receipt of [[], [{ ...confirmation, owner: safe }], [{ owner: sender }]]) {
    const create = client(url => url === existing ? json({}, 404) : json({ ...row, confirmations: receipt }, 201))
    await expect(create.service.publish(proposal, sender)).rejects.toThrow('did not return')
    expect(create.calls.map(c => c.url)).toEqual([existing, queue])
    const confirm = client(() => json(receipt, 201))
    await expect(confirm.service.confirm(8453, hash, signature, requested)).rejects.toThrow('did not return')
    expect(confirm.calls).toHaveLength(1)
  }
})
test('duplicate confirmation recovery checks the requested Safe and owner', async () => {
  for (const changed of [{ safe: sender }, { confirmations: [{ ...confirmation, owner: safe }] }]) {
    const c = client(url => url === existing ? json({ ...row, confirmations: [confirmation], ...changed }) : json({}, 409))
    await expect(c.service.confirm(8453, hash, signature, requested)).rejects.toThrow()
    expect(c.calls.map(c => c.url)).toEqual([existing + '/signatures', existing])
  }
})
test('a racing proposal is re-read once and only the still-missing confirmation is posted', async () => {
  let reads = 0
  const c = client(url => url === existing ? (++reads === 1 ? json({}, 404) : json(row))
    : url === queue ? json({ detail: 'exists' }, 409) : json([confirmation], 201))
  await c.service.publish(proposal, sender)
  expect(c.calls.map(c => c.url)).toEqual([existing, queue, existing, existing + '/signatures'])
})
test('refuses a stale or unrelated hash lookup and detects a mismatched create response', async () => {
  for (const data of [{ chainId: '1' }, { safe: sender }, { txHash: hash }, { safeTxHash: '0x' + 'cc'.repeat(32) }]) {
    const c = client(() => json({ ...row, ...data }))
    await expect(c.service.publish(proposal, sender)).rejects.toThrow()
    expect(c.calls).toHaveLength(1)
  }
  const c = client(url => url === existing ? json({}, 404) : json({ ...row, safeTxHash: '0x' + 'cc'.repeat(32) }, 201))
  await expect(c.service.publish(proposal, sender)).rejects.toThrow()
  expect(c.calls).toHaveLength(2)
})
test('missing approval, invalid input and service failures never trigger an alternate route', async () => {
  const c = client(() => json({}, 429))
  await expect(c.service.publish({ ...proposal, signatures: {} }, sender)).rejects.toThrow('Approve')
  await expect(c.service.publish({ ...proposal, hash: 'bad' }, sender)).rejects.toThrow('hash')
  await expect(c.service.pending(8453, safe, '1.5')).rejects.toThrow('nonce')
  await expect(c.service.confirm(8453, 'bad', signature, requested)).rejects.toThrow('hash')
  expect(c.calls).toHaveLength(0)
  await expect(c.service.publish(proposal, sender)).rejects.toThrow('429')
  expect(c.calls.some(c => c.init?.method === 'POST')).toBe(false)
  for (const status of [422, 503]) {
    const failed = client(url => url === existing ? json({}, 404) : json({ detail: 'failed' }, status))
    await expect(failed.service.publish(proposal, sender)).rejects.toThrow(String(status))
    expect(failed.calls).toHaveLength(2)
  }
})
