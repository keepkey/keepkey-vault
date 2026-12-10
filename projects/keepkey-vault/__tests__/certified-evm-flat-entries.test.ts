/**
 * Batch 10-A's 13 flat 0x05 wrap/unwrap entries (kind 1): Desktop's specs are
 * read from the signed bytes, so a call Desktop has a spec for asks the worker
 * for exactly the entry it signed, and nothing else resolves to one.
 *
 * fixtures/clearsign-production-erc7730-batch10-A.json is a verbatim copy of
 * the worker's worker/shared/production-erc7730-batch10-A.json;
 * src/bun/certified-evm-flat-entries.json must re-derive from it.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'

import batch from './fixtures/clearsign-production-erc7730-batch10-A.json'
import refusalVectors from './fixtures/definition-refusal-retry.json'
import flat from '../src/bun/certified-evm-flat-entries.json'
import {
  buildEvmSchemaBody, CERTIFIED_EVM_CATALOG, describeCertifiedEvmCall, evmEntryId, findCertifiedEvmSchemaSpec, type EvmSchemaSpec,
} from '../src/bun/evm-certified-schema'
import { findCertifiedEvmSchema, resolveEvmSchema } from '../src/bun/evm-schema-registry'
import { configureProductionRootTrust } from '../src/shared/certified-evm-envelope'

const WORKER_BATCH = '/Users/highlander/keepkey-toolchain/worker-b78/worker/shared/production-erc7730-batch10-A.json'
const CHAIN_RAW = '/Users/highlander/keepkey-audit-rigs/clearsign-coverage-20261209/batch10-staging/tokens/independent/work/chain-raw.json'

const DEPOSIT = '0xd0e30db0'
const WITHDRAW = '0x2e1a7d4d'
const OP_BASE = '0x4200000000000000000000000000000000000006'
// What batch 10-A covers (Ethereum WETH deposit() is an ERC-7730 program, batch 4).
const EXPECTED: Array<[number, string, string]> = [
  [1, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', WITHDRAW],
  ...[
    [10, OP_BASE], [8453, OP_BASE],
    [56, '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
    [137, '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270'],
    [42161, '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'],
    [43114, '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7'],
  ].flatMap(([chainId, contract]) => [DEPOSIT, WITHDRAW].map((selector): [number, string, string] => [chainId as number, contract as string, selector])),
]

const signed = batch.entries.filter((entry) => entry.kind === 1) as Array<(typeof batch.entries)[number] & { certified_payload_hex: string }>
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const AMOUNT = 10n ** 16n // 0.01 of an 18-decimal token
const calldataFor = (selector: string) => (selector === WITHDRAW ? `${selector}${word(AMOUNT)}` : selector)
const header = (hex: string) => {
  const body = Buffer.from(hex, 'hex')
  return { chainId: body.readUInt32BE(1), contract: `0x${body.subarray(5, 25).toString('hex')}`, selector: `0x${body.subarray(25, 29).toString('hex')}` }
}

beforeAll(() => configureProductionRootTrust(() => true, () => undefined))

describe('the signed bytes Desktop reads its specs from', () => {
  test('the runtime entries re-derive from the batch: every kind-1 entry, byte for byte, in order', () => {
    expect(signed).toHaveLength(13)
    expect(flat.entries).toEqual(signed.map((entry) => ({ batch: batch.fingerprint, digest_hex: entry.digest_hex, entry_hex: entry.entry_hex })))
    for (const entry of signed) {
      expect(createHash('sha256').update(Buffer.from(entry.entry_hex, 'hex')).digest('hex')).toBe(entry.digest_hex)
      // 0x03 | certificate(139) | body | signature(65): the body is the entry.
      const envelope = Buffer.from(entry.certified_payload_hex, 'hex')
      expect(envelope.subarray(140, -65).toString('hex')).toBe(entry.entry_hex)
      expect(envelope.readUInt32BE(3)).toBe(entry.scope)
    }
  })

  test.skipIf(!existsSync(WORKER_BATCH))('the fixture is the worker\'s batch file, byte for byte', () => {
    expect(readFileSync(new URL('./fixtures/clearsign-production-erc7730-batch10-A.json', import.meta.url), 'utf8'))
      .toBe(readFileSync(WORKER_BATCH, 'utf8'))
  })

  test('they cover exactly the listed chain, contract and selector triples', () => {
    expect(signed.map((entry) => header(entry.entry_hex)).map((h) => [h.chainId, h.contract, h.selector]).sort())
      .toEqual([...EXPECTED].sort())
  })

  test.skipIf(!existsSync(CHAIN_RAW))('each unwrap amount names the symbol and decimals the contract reports on chain', () => {
    const raw = JSON.parse(readFileSync(CHAIN_RAW, 'utf8')) as any[]
    for (const entry of signed.filter((e) => header(e.entry_hex).selector === WITHDRAW)) {
      const { chainId, contract } = header(entry.entry_hex)
      const onChain = raw.find((r) => r.chain === chainId && r.address === contract)
      const arg = findCertifiedEvmSchemaSpec(chainId, contract, calldataFor(WITHDRAW))!.args[0]
      expect([arg.symbol, arg.decimals]).toEqual([onChain['symbol()'].value, onChain['decimals()'].value])
    }
  })
})

describe('each of the 13 resolves to its signed entry', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  for (const entry of signed) {
    const { chainId, contract, selector } = header(entry.entry_hex)
    test(`${chainId} ${contract} ${selector}`, async () => {
      const data = calldataFor(selector)
      const spec = findCertifiedEvmSchemaSpec(chainId, contract, data)!
      expect(spec).toBeDefined()
      expect(CERTIFIED_EVM_CATALOG[`${chainId}:${contract}:${selector}`]).toBe(spec)
      expect(buildEvmSchemaBody(spec).toString('hex')).toBe(entry.entry_hex)
      // The worker's answer for this shape (worker/src/index.ts /v1/evm/schema).
      let asked: any
      globalThis.fetch = (async (_url: any, init: any) => {
        asked = JSON.parse(init.body)
        return Response.json({
          success: true, classification: 'VERIFIED', version: 3, entry: evmEntryId(spec as EvmSchemaSpec),
          signedPayload: `0x${entry.certified_payload_hex}`, keyId: 0x80, method: spec.method,
          chainId, contract, selector, expectedCalldataLength: 4 + 32 * spec.args.length,
        })
      }) as unknown as typeof fetch
      // Arbitrum WETH (a proxy) is measured against its pin; a plain contract never is.
      let measured = 0
      const measure = async () => { measured++; if (!spec.deployment) throw new Error('offline'); return spec.deployment }
      expect(Boolean(spec.deployment)).toBe(chainId === 42161)
      const found = spec.deployment
        ? await findCertifiedEvmSchema(chainId, contract, data, measure)
        : await resolveEvmSchema(chainId, contract, data, true, '7.17.0')
      if (!spec.deployment) expect(await findCertifiedEvmSchema(chainId, contract, data, measure)).toMatchObject({ method: spec.method })
      expect(measured).toBe(spec.deployment ? 1 : 0)
      expect(asked).toEqual({ chainId, contract, selector, calldataLength: data.length / 2 - 1 })
      expect(found).toMatchObject({ method: spec.method, signedPayload: `0x${entry.certified_payload_hex}`, source: 'certified-service' })
      // What the card reads from that envelope.
      const described = describeCertifiedEvmCall(found!.signedPayload, { to: contract, data, value: selector === DEPOSIT ? '0x2386f26fc10000' : '0x0', chainId })!
      expect(described.dappName).toBe(spec.intent!.title)
      expect(described.fields[0].value).toMatch(selector === DEPOSIT ? /^Wrap 0\.01 \S+ into W\S+, one for one$/ : /^Unwrap 0\.01 W\S+ back into \S+, one for one$/)
    })
  }
})

describe('Arbitrum WETH is an upgradeable proxy: its description holds only for the pinned implementation', () => {
  const originalFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = originalFetch })

  const ARB_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'
  const IMPLEMENTATION = '0x8b194beae1d3e0788a1a35173978001acdfba668'

  test.skipIf(!existsSync(CHAIN_RAW))('the pin is the implementation the audit measured; no other entry is a proxy', () => {
    const raw = JSON.parse(readFileSync(CHAIN_RAW, 'utf8')) as any[]
    for (const [chainId, contract, selector] of EXPECTED) {
      const onChain = raw.find((r) => r.chain === chainId && r.address === contract)
      const pinned = findCertifiedEvmSchemaSpec(chainId, contract, calldataFor(selector))!.deployment
      const implementation = onChain.eip1967_implementation.value
      expect(onChain.eip1967_beacon.value).toBeNull()
      expect(pinned?.find((item) => item.role === 'implementation')?.address ?? null).toBe(implementation)
      if (pinned) expect(pinned.find((item) => item.role === 'contract')?.codeHash).toBe(`0x${onChain.code.keccak256}`)
    }
  })

  for (const selector of [DEPOSIT, WITHDRAW]) {
    const data = calldataFor(selector)
    const spec = findCertifiedEvmSchemaSpec(42161, ARB_WETH, data)!
    const entry = signed.find((e) => header(e.entry_hex).chainId === 42161 && header(e.entry_hex).selector === selector)!
    const serve = () => {
      let asked = 0
      globalThis.fetch = (async () => {
        asked++
        return Response.json({ success: true, classification: 'VERIFIED', version: 3, entry: evmEntryId(spec), signedPayload: `0x${entry.certified_payload_hex}`,
          keyId: 0x80, method: spec.method, chainId: 42161, contract: ARB_WETH, selector, expectedCalldataLength: spec.expectedCalldataLength })
      }) as unknown as typeof fetch
      return () => asked
    }

    test(`${spec.method}: the pinned implementation attaches, and a match is not re-measured within the window`, async () => {
      const asked = serve()
      let measured = 0
      const measure = async () => { measured++; return spec.deployment }
      for (let i = 0; i < 2; i++) {
        expect(await findCertifiedEvmSchema(42161, ARB_WETH, data, measure))
          .toMatchObject({ method: spec.method, signedPayload: `0x${entry.certified_payload_hex}` })
      }
      expect([measured, asked()]).toEqual([1, 2])
    })

    test(`${spec.method}: a different implementation, or a read that fails, attaches nothing`, async () => {
      const contract = spec.deployment!.find((item) => item.role === 'contract')!
      const implementation = spec.deployment!.find((item) => item.role === 'implementation')!
      const upgraded = [contract, { role: 'implementation', address: `0x${'ab'.repeat(20)}`, codeHash: `0x${'cd'.repeat(32)}` }]
      const sameAddressNewCode = [contract, { ...implementation, codeHash: `0x${'ef'.repeat(32)}` }]
      // The slot read failed and implementation() reverted: only the proxy is measured.
      const slotUnread = [contract]
      const MEASURES: Array<[string, () => Promise<unknown>]> = [
        ['upgraded', async () => upgraded],
        ['same address, new code', async () => sameAddressNewCode],
        ['slot unread', async () => slotUnread],
        ['beacon added', async () => [...spec.deployment!, { role: 'beacon', address: `0x${'12'.repeat(20)}`, codeHash: `0x${'34'.repeat(32)}` }]],
        ['RPC failure', async () => { throw new Error('RPC_-32000') }],
      ]
      for (const [, measure] of MEASURES) {
        const asked = serve()
        let measured = 0
        const counted = async () => { measured++; return measure() }
        // A change or failure is never remembered: each lookup measures again.
        expect(await findCertifiedEvmSchema(42161, ARB_WETH, data, counted)).toBeUndefined()
        expect(await findCertifiedEvmSchema(42161, ARB_WETH, data, counted)).toBeUndefined()
        expect(measured).toBe(2)
        expect(asked()).toBe(0)
      }
      expect(implementation.address).toBe(IMPLEMENTATION)
    })
  }
})

describe('nothing else resolves to them', () => {
  test('another chain, contract or selector has no spec', () => {
    for (const [chainId, contract, selector] of EXPECTED) {
      const data = calldataFor(selector)
      expect(findCertifiedEvmSchemaSpec(chainId === 1 ? 10 : 1, contract, data)).toBeUndefined()
      expect(findCertifiedEvmSchemaSpec(chainId, `0x${'12'.repeat(20)}`, data)).toBeUndefined()
      const other = `0x${(parseInt(selector.slice(2), 16) ^ 1).toString(16).padStart(8, '0')}`
      expect(findCertifiedEvmSchemaSpec(chainId, contract, `${other}${data.slice(10)}`)).toBeUndefined()
    }
    // Ethereum WETH deposit(): an ERC-7730 program (batch 4), no flat spec.
    expect(findCertifiedEvmSchemaSpec(1, '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', DEPOSIT)).toBeUndefined()
    // One address on Optimism and Base: each chain gets its own signed entry.
    expect(findCertifiedEvmSchemaSpec(8453, OP_BASE, calldataFor(WITHDRAW))!.chainId).toBe(8453)
    expect(findCertifiedEvmSchemaSpec(10, OP_BASE, calldataFor(WITHDRAW))!.chainId).toBe(10)
  })
})

describe('trailing bytes: no description, so the device reviews the call itself', () => {
  const originalFetch = globalThis.fetch
  afterAll(() => { globalThis.fetch = originalFetch })

  const W = refusalVectors.wethWithdraw
  const CASES: Array<[string, number, string, string]> = [
    ['withdraw + one byte (the refusal-retry vector)', W.chainId, W.to, W.data],
    ['withdraw + a word', 8453, OP_BASE, `${calldataFor(WITHDRAW)}${word(1n)}`],
    ['withdraw, short a byte', 8453, OP_BASE, calldataFor(WITHDRAW).slice(0, -2)],
    ['deposit + one byte', 8453, OP_BASE, `${DEPOSIT}00`],
    ['deposit + a word', 56, '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', `${DEPOSIT}${word(1n)}`],
  ]

  for (const [name, chainId, to, data] of CASES) {
    test(name, async () => {
      expect(findCertifiedEvmSchemaSpec(chainId, to, data)).toBeUndefined()
      // Even a service that answers with the signed entry for the exact shape
      // is a review lookup here, and an answer without a published review is no description.
      const selector = data.slice(0, 10)
      const entry = signed.find((e) => header(e.entry_hex).chainId === chainId && header(e.entry_hex).contract === to.toLowerCase()
        && header(e.entry_hex).selector === selector)!
      const spec = findCertifiedEvmSchemaSpec(chainId, to, calldataFor(selector))!
      for (const answer of [
        () => Response.json({ classification: 'OPAQUE', code: 'NOT_IN_SIGNED_CATALOG' }, { status: 422 }),
        () => Response.json({ success: true, classification: 'VERIFIED', version: 3, entry: evmEntryId(spec), signedPayload: `0x${entry.certified_payload_hex}`,
          keyId: 0x80, method: spec.method, chainId, contract: to, selector, expectedCalldataLength: spec.expectedCalldataLength }),
      ]) {
        let asked = 0
        globalThis.fetch = (async () => { asked++; return answer() }) as unknown as typeof fetch
        expect(await findCertifiedEvmSchema(chainId, to, data)).toBeUndefined()
        expect(await resolveEvmSchema(chainId, to, data, true, '7.17.0')).toBeUndefined()
        expect(asked).toBe(2)
      }
      // The card never reads the signed sentence onto calldata it does not account for.
      expect(describeCertifiedEvmCall(`0x${entry.certified_payload_hex}`, { to, data, chainId })).toBeUndefined()
    })
  }
})
