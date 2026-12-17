/** Public, reproducible review input for the offline issuer. No signing, USB or HTTP.
 * bun scripts/alpha-review/opolis-catalog.ts > opolis.json
 * bun scripts/alpha-review/opolis-catalog.ts opolis.json [returned-batch.json] */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { utils } from 'ethers'
import { readFileSync } from 'node:fs'
import {
  OPOLIS_PAY_ADDRESS, OPOLIS_SOURCE, opolisEntries, findEvmNameRecord,
  buildEvmSchemaBody, buildEvmNameBody, certifiedEvmEnvelopeVerifies, evmEntryId,
} from '../../src/bun/evm-certified-schema'
import { PRODUCTION_ROOT_PUBLIC_KEY } from '../../src/bun/clearsign-alpha-ceremony'
import payroll from '../../__tests__/fixtures/alpha-opolis-payroll.json'

function description(body: Buffer) {
  assert.equal(body.readUInt32BE(1), 1)
  return { kind: 1, scope: 1, version: body[0], entry_hex: body.toString('hex'),
    digest_hex: createHash('sha256').update(Uint8Array.from(body)).digest('hex') }
}

function verifyEnvelope(payload: string, expected: string) {
  assert.match(payload, /^(0x)?(?:[0-9a-f]{2})+$/i)
  assert.equal(payload.replace(/^0x/i, '').slice(280, -130).toLowerCase(), expected, 'Description bytes differ')
  assert.ok(certifiedEvmEnvelopeVerifies(payload, PRODUCTION_ROOT_PUBLIC_KEY), 'Invalid production certificate or body signature')
  const hex = payload.replace(/^0x/i, '').toLowerCase()
  const recovery = parseInt(hex.slice(-2), 16)
  assert.ok(recovery === 0 || recovery === 1)
  const hash = createHash('sha256').update(expected, 'hex').digest('hex')
  const recovered = utils.recoverPublicKey('0x' + hash, { r: '0x' + hex.slice(-130, -66), s: '0x' + hex.slice(-66, -2), v: 27 + recovery })
  assert.equal(utils.computePublicKey(recovered, true).slice(2).toLowerCase(), hex.slice(86, 152), 'Recovery ID differs from the delegate')
}

export function opolisIssuerReview() {
  const entries = opolisEntries().map(spec => {
    const approval = spec.method === 'approve'
    const token = spec.args[1].symbol!
    const request = { chainId: 1, contract: spec.contract, selector: spec.selector, calldataLength: spec.expectedCalldataLength,
      ...(approval ? { spender: spec.args[0].pinned } : { token: spec.args[0].pinned }) }
    const body = description(buildEvmSchemaBody(spec))
    const result = { id: evmEntryId(spec), method: spec.method, token, decimals: spec.args[1].decimals,
      route: '/v1/evm/schema', request, intent: spec.intent, ...body }
    if (spec.method !== 'payPayroll') return result
    const ref = payroll.find(row => row.label === 'payPayroll-' + token)!
    verifyEnvelope(ref.payload, body.entry_hex)
    return { ...result, productionEnvelope: ref.payload }
  })
  const record = findEvmNameRecord(1, OPOLIS_PAY_ADDRESS)!
  const name = { id: 'eip155:1:' + record.address + ':name', name: record.name, route: '/v1/evm/name',
    request: { chainId: 1, address: record.address }, ...description(buildEvmNameBody(record)) }
  const reference = entries.filter(row => row.method === 'payPayroll')
  const proposed = [...entries.filter(row => row.method !== 'payPayroll'), name]
  assert.equal(new Set([...reference, ...proposed].map(row => row.digest_hex)).size, 10)
  assert.equal(reference.length, 3)
  assert.equal(proposed.length, 7)
  return { contract: OPOLIS_PAY_ADDRESS, chainId: 1, source: OPOLIS_SOURCE, productionRoot: PRODUCTION_ROOT_PUBLIC_KEY,
    reference, proposed }
}

/** Accept a dedicated return batch only. Reject omissions, additions, duplicate
 * entries, wrong scopes and any signature from an emulator-only root. */
export function verifyOpolisBatch(input: unknown) {
  const rows = (input as any)?.entries
  const expected = new Map(opolisIssuerReview().proposed.map(row => [row.digest_hex, row.entry_hex]))
  assert.ok(Array.isArray(rows) && rows.length === expected.size, 'Expected seven proposed entries')
  for (const row of rows) {
    const body = expected.get(row?.digest_hex)
    assert.ok(body && row.kind === 1 && row.scope === 1 && row.entry_hex === body, 'Unexpected or duplicate entry')
    assert.match(row.certified_payload_hex, /^[0-9a-f]+$/)
    verifyEnvelope(row.certified_payload_hex, body)
    const bytes = row.certified_payload_hex
    assert.equal(bytes.slice(2, 280), (input as any).certificates?.['1'])
    assert.equal(bytes.slice(-130, -2), row.signature_hex)
    assert.equal(parseInt(bytes.slice(-2), 16), row.recovery)
    assert.ok(row.recovery === 0 || row.recovery === 1)
    assert.equal(bytes.slice(2 + 42 * 2, 2 + 75 * 2), (input as any).delegate_pubkeys?.['1'])
    expected.delete(row.digest_hex)
  }
  assert.equal(expected.size, 0)
}

if (import.meta.main) {
  const [path, batch] = process.argv.slice(2)
  const review = opolisIssuerReview()
  if (!path) console.log(JSON.stringify(review, null, 2))
  else {
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), review, 'Review differs from Vault encoders or reference certificates')
    console.log('Verified 3 production payroll references and 7 unsigned proposals against Vault encoders.')
    if (batch) {
      verifyOpolisBatch(JSON.parse(readFileSync(batch, 'utf8')))
      console.log('Verified 7 returned production envelopes. No entries were published.')
    }
  }
}
