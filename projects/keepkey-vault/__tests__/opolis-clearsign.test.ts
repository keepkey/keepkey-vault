import { describe, test, expect } from 'bun:test'
import { utils } from 'ethers'
import {
  buildEvmSchemaBody, describeOpolisCall, evmEntryId, expectedEvmScreens, findCertifiedEvmSchemaSpec,
  findEvmNameRecord, findReviewedUniversalRouter, opolisEntries, OPOLIS_PAY_ADDRESS,
} from '../src/bun/evm-certified-schema'
import { resolveEvmSchema } from '../src/bun/evm-schema-registry'

const opolis = OPOLIS_PAY_ADDRESS
const usdt = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const other = '0x1111111111111111111111111111111111111111'
const abi = new utils.Interface(['function memberStake(address,uint256,uint256)',
  'function payPayroll(address,uint256,uint256)', 'function approve(address,uint256)'])
const stake = abi.encodeFunctionData('memberStake', [usdt, 25_000_000, 42])

describe('Ethereum Opolis Pay v3', () => {
  test('each token and action selects a distinct serializable description and screen sequence', () => {
    const entries = opolisEntries()
    expect(new Set(entries.map(evmEntryId)).size).toBe(9)
    for (const spec of entries) {
      const isApproval = spec.method === 'approve'
      const amount = utils.parseUnits('25', spec.args[1].decimals)
      const data = abi.encodeFunctionData(spec.method, isApproval ? [opolis, amount] : [spec.args[0].pinned, amount, 42])
      expect(findCertifiedEvmSchemaSpec(1, spec.contract, data)).toEqual(spec)
      expect(buildEvmSchemaBody(spec).length).toBeGreaterThan(50)
      const screens = expectedEvmScreens(spec, 'KeepKey Alpha', '01234567')!
      expect(screens[0].title).toBe(spec.intent!.title)
      expect(screens[0].body).toContain('25 ' + spec.args[1].symbol)
      expect(screens[1].title).toBe('Limits')
      if (!isApproval) expect(screens[4].title).toBe(spec.method === 'memberStake' ? 'memberId' : 'payrollId')
      const decoded = describeOpolisCall(1, spec.contract, data, '0x0')!
      expect(decoded.method).toBe(spec.method)
      expect(decoded.fields[2].value).toBe('25 ' + spec.args[1].symbol)
      if (!isApproval) expect(decoded.fields[3].value).toBe('42')
    }
    expect(findEvmNameRecord(1, opolis)?.name).toBe('Opolis Pay')
    expect(findReviewedUniversalRouter(1, opolis)).toBeUndefined()
    expect(findEvmNameRecord(8453, opolis)).toBeUndefined()
  })
  test('no recognition of changed or native staking calls, zero IDs or changed spender', async () => {
    expect(stake.slice(0, 10)).toBe('0xae12f971')
    for (const args of [[other, 25, 42], [usdt, 0, 42], [usdt, 25, 0], ['0x' + 'ee'.repeat(20), 1, 42]]) {
      const data = abi.encodeFunctionData('memberStake', args)
      expect(findCertifiedEvmSchemaSpec(1, opolis, data)).toBeUndefined()
      expect(describeOpolisCall(1, opolis, data)).toBeUndefined()
    }
    for (const invalid of [stake + '00', stake.slice(0, -2), stake.slice(0, 10) + 'ff' + stake.slice(12)]) {
      expect(findCertifiedEvmSchemaSpec(1, opolis, invalid)).toBeUndefined()
    }
    expect(describeOpolisCall(1, opolis, stake, '0x1')).toBeUndefined()
    expect(await resolveEvmSchema(1, opolis, stake, true, '7.17.0', '0x1')).toBeUndefined()
    expect(findCertifiedEvmSchemaSpec(10, opolis, stake)).toBeUndefined()
    expect(findCertifiedEvmSchemaSpec(1, other, stake)).toBeUndefined()
    expect(describeOpolisCall(1, usdt, abi.encodeFunctionData('approve', [other, 1]))).toBeUndefined()
    expect(describeOpolisCall(1, other, abi.encodeFunctionData('approve', [opolis, 1]))).toBeUndefined()
    const unlimited = abi.encodeFunctionData('approve', [opolis, '0x' + 'ff'.repeat(32)])
    expect(describeOpolisCall(1, usdt, unlimited)?.fields[2].value).toBe('UNLIMITED USDT')
  })
  test('service receives public shape only and an outage supplies no certificate', async () => {
    const sent: any[] = []
    const original = globalThis.fetch
    try {
      globalThis.fetch = (async (_url: any, init: any) => {
        sent.push(JSON.parse(init.body))
        return Response.json({ classification: 'UNAVAILABLE' }, { status: 503 })
      }) as any
      expect(await resolveEvmSchema(1, opolis, stake, true, '7.17.0', '0')).toBeUndefined()
      expect(sent).toEqual([{ chainId: 1, contract: opolis, selector: '0xae12f971', calldataLength: 100, token: usdt }])
    } finally { globalThis.fetch = original }
  })
})
