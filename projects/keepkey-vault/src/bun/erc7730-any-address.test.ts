/**
 * Any-address (zero header contract) definitions for a Safe's own functions,
 * the 7.17 allowance and refund rules, and the on-chain Safe check that goes
 * with them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { utils } from 'ethers'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  fetchErc7730CalldataDefinition, forgetRefusedErc7730Definitions, isErc7730Refusal, resolveErc7730InnerDefinition,
  SAFE_REFUSED_MESSAGE, safeRefusalStops, signWithErc7730Fallback,
} from './erc7730-resolver'
import { describeErc7730Call, planErc7730EmbeddedCalls } from './erc7730-describe'
import { attachSafeProxyWarnings, safeProxyWarning } from './safe-proxy-check'
import { withoutErc7730Description } from './evm-presign-report'
import { assessSigningRisk } from '../shared/clearsign-risk'
import { ERC7730_ANY_ADDRESS, erc7730CalldataSkipReason } from '../shared/erc7730-support'
import fixtures from './erc7730-embedded.fixtures.json'
import safeCode from './safe-v150.contracts.fixture.json'
import { testErc7730Envelope, trustTestRoot } from '../../__tests__/support/clearsign-test-root'
import type { SigningRequestInfo } from '../shared/types'

let restore: () => void
beforeAll(() => { restore = trustTestRoot() })
afterAll(() => restore())
beforeEach(() => forgetRefusedErc7730Definitions())

const tx = fixtures.transactions.safe_exec_transfer
/** Every fixture definition re-signed under the unit-test root, so one can be patched. */
const resign = (d: (typeof fixtures.definitions)['safe_exec_a'], patch?: (program: Buffer) => void) => {
  const envelope = testErc7730Envelope(d.envelope, patch)
  return { ...d, envelope, definitionId: createHash('sha256').update(envelope, 'hex').digest('hex') }
}
const defs = Object.values(fixtures.definitions).map((d) => resign(d))
/** The Safe exec definition with a zero header contract. */
const blank = resign(fixtures.definitions.safe_exec_a, (program) => program.fill(0, 18, 38))
const blankAnswer = { ...blank, contractAddress: ERC7730_ANY_ADDRESS }

/** A service with the fixture's definitions except the Safe's own, plus the blank one. */
function service(opts: { exact?: boolean } = {}) {
  const asked: string[] = []
  const fetchImpl = (async (url: any) => {
    const q = new URL(String(url)).searchParams
    const key = `${q.get('contract')}:${q.get('selector')}`
    asked.push(key)
    if (key === `${ERC7730_ANY_ADDRESS}:0x6a761202`) return Response.json(blankAnswer)
    const hit = defs.find((d) => `${d.contractAddress}:${d.selectorOrTypeHash}` === key
      && (opts.exact || d.selectorOrTypeHash !== '0x6a761202'))
    return hit ? Response.json(hit) : new Response(null, { status: 404 })
  }) as unknown as typeof fetch
  return { asked, fetchImpl }
}

describe('any-address Safe definitions', () => {
  it('are asked for only after the exact address has none, and attached on 7.17', async () => {
    const s = service()
    const catalog = await fetchErc7730CalldataDefinition(tx.chainId, tx.to, tx.data, s.fetchImpl, '7.17.0', tx.value)
    expect(s.asked.slice(0, 2)).toEqual([`${tx.to.toLowerCase()}:0x6a761202`, `${ERC7730_ANY_ADDRESS}:0x6a761202`])
    // The catalog entry names the real callee: that is what the device asks for.
    expect(catalog?.definitions[0].contractAddress).toBe(tx.to.toLowerCase())
    expect(describeErc7730Call(catalog!.definitions[0].envelope,
      { ...tx, from: '0x9858effd232b4033e47d90003d41ec34ecaeda94', firmwareVersion: '7.17.0' }, catalog!.definitions)).toBeDefined()

    const exact = service({ exact: true })
    await fetchErc7730CalldataDefinition(tx.chainId, tx.to, tx.data, exact.fetchImpl, '7.17.0', tx.value)
    expect(exact.asked.some((k) => k.startsWith(ERC7730_ANY_ADDRESS))).toBe(false)
  })

  it('never reach 7.16, another selector, or another chain', async () => {
    const s = service()
    expect(await fetchErc7730CalldataDefinition(tx.chainId, tx.to, tx.data, s.fetchImpl, '7.16.0', tx.value)).toBeUndefined()
    expect(s.asked).toHaveLength(1)
    const lying = (async () => Response.json({ ...blankAnswer, selectorOrTypeHash: undefined })) as unknown as typeof fetch
    expect(await resolveErc7730InnerDefinition(tx.chainId, tx.to, '0xa9059cbb', lying)).toBeUndefined()
    expect(await resolveErc7730InnerDefinition(10, tx.to, '0x6a761202', service().fetchImpl)).toBeUndefined()
  })

  it('answer the inner calls the device asks for', async () => {
    const other = `0x${'ab'.repeat(20)}`
    const entry = await resolveErc7730InnerDefinition(tx.chainId, other, '0x6a761202', service().fetchImpl)
    expect(entry?.contractAddress).toBe(other)
    expect(entry?.definitionId).toBe(`0x${blank.definitionId}`)
  })
})

describe('Safe refusals', () => {
  const refunded = `${tx.data.slice(0, 10 + 64 * 6)}${'1'.padStart(64, '0')}${tx.data.slice(10 + 64 * 7)}`

  it('predicts the refund refusal, so nothing is attached', async () => {
    expect(planErc7730EmbeddedCalls(blank.envelope, { ...tx, data: refunded }, []).refused).toBe('Safe call or refund not shown')
    expect(await fetchErc7730CalldataDefinition(tx.chainId, tx.to, refunded, service().fetchImpl, '7.17.0', tx.value)).toBeUndefined()
  })

  it('falls back without offering AdvancedMode', () => {
    const info = { id: '1', method: '/eth/sign-transaction', appName: 'x', chainId: 1, to: tx.to, data: tx.data, firmwareVersion: '7.17.0' } as SigningRequestInfo
    for (const reason of ['Safe call or refund not shown', "Not the Safe's call"]) {
      expect(isErc7730Refusal(new Error(reason))).toBe(true)
      const again = withoutErc7730Description({ ...info, advancedModeEnabled: false }, reason)
      expect(again.firmwareCannotSign).toBe(true)
      expect(assessSigningRisk(again)!.reasons.map((r) => r.text).join(' ')).not.toMatch(/advanced mode/i)
      // Already on: the ordinary blind card, still the user's choice.
      expect(withoutErc7730Description({ ...info, advancedModeEnabled: true }, reason).firmwareCannotSign).toBeUndefined()
    }
  })

  it('NOT VERIFIED firmware (capability 33) signs it after its warning: not "will not sign", never AdvancedMode', () => {
    const info = { id: '1', method: '/eth/sign-transaction', appName: 'x', chainId: 1, to: tx.to, data: tx.data, firmwareVersion: '7.17.0' } as SigningRequestInfo
    for (const reason of ['Safe call or refund not shown', "Not the Safe's call", 'Value too long to clear-sign']) {
      for (const advancedModeEnabled of [false, true, undefined]) {
        const again = withoutErc7730Description({ ...info, advancedModeEnabled }, reason, [1, 4, 33])
        expect(again.firmwareCannotSign).toBeUndefined()
        expect(again.unverifiedOnDevice).toBe(true)
        expect(assessSigningRisk(again)!.reasons.map((r) => r.text).join(' ')).not.toMatch(/advanced mode/i)
      }
    }
  })

  // vault-rpc ethSignTx has no Desktop card: its fallback gate is safeRefusalStops.
  it('no-card path: a refused Safe call stops only on firmware without the NOT VERIFIED review, with AdvancedMode not on', async () => {
    const catalog = { primaryDefinitionId: '0x' + '11'.repeat(32), definitions: [] }
    const signFor = (reason: string, advancedMode: boolean | undefined, caps: number[]) => {
      const sent: any[] = []
      return signWithErc7730Fallback({ to: tx.to, data: tx.data, erc7730: catalog } as any, async (m: any) => {
        sent.push(m)
        if (m.erc7730) throw new Error(reason)
        return 'signed'
      }, (_plain: any, why: string) => {
        if (safeRefusalStops(why, advancedMode, caps)) throw new Error(SAFE_REFUSED_MESSAGE)
      }, '[test]', undefined, caps).then((r) => ({ r, sent }))
    }
    for (const reason of ['Safe call or refund not shown', "Not the Safe's call"]) {
      for (const advancedMode of [false, undefined]) {
        forgetRefusedErc7730Definitions()
        const signed = await signFor(reason, advancedMode, [1, 4, 33])
        expect(signed.r).toBe('signed')
        expect(signed.sent.map((m) => Boolean(m.erc7730))).toEqual([true, false])
        forgetRefusedErc7730Definitions()
        await expect(signFor(reason, advancedMode, [1, 4])).rejects.toThrow(SAFE_REFUSED_MESSAGE)
      }
      expect(safeRefusalStops(reason, true, [1, 4])).toBe(false)
    }
    expect(safeRefusalStops('Value too long to clear-sign', false, [1, 4])).toBe(false)
    const src = readFileSync(join(import.meta.dir, 'index.ts'), 'utf8')
    expect(src).toContain('if (safeRefusalStops(reason, getAdvancedModeEnabled(), engine.getDeviceState().capabilities)) throw new Error(SAFE_REFUSED_MESSAGE)')
    expect(src).not.toMatch(/isSafeRefusal\(reason\) && getAdvancedModeEnabled\(\)/)
  })
})

describe('top-level approvals', () => {
  const approve = `0x095ea7b3${'11'.repeat(20).padStart(64, '0')}${'5'.padStart(64, '0')}`
  it('get a definition on 7.17 only, and never a malformed one', () => {
    expect(erc7730CalldataSkipReason(approve)).toMatch(/approval/)
    expect(erc7730CalldataSkipReason(approve, true)).toBeUndefined()
    expect(erc7730CalldataSkipReason(`0x095ea7b3${'11'.repeat(32)}${'5'.padStart(64, '0')}`, true)).toBe('malformed approval')
    expect(erc7730CalldataSkipReason(`0x095ea7b3${'0'.repeat(64)}`, true)).toBe('malformed approval')
  })
})

describe('the on-chain Safe check', () => {
  const safe = `0x${'ab'.repeat(20)}`
  const singleton = '0x41675c099f32341bf84bfc5382af534df5c7461a'
  const rpc = (code: string, word = utils.hexZeroPad(singleton, 32)) => async (_c: number, method: string) =>
    method === 'eth_getCode' ? code : word

  it('passes only Safe proxy code pointing at a canonical singleton', async () => {
    expect(await safeProxyWarning(1, safe, rpc(safeCode.proxy))).toBeUndefined()
    expect(await safeProxyWarning(1, safe, rpc('0x6000'))).toMatch(/NOT a standard Safe/)
    expect(await safeProxyWarning(1, safe, rpc('0x'))).toMatch(/NOT a standard Safe/)
    expect(await safeProxyWarning(1, safe, rpc(safeCode.proxy, utils.hexZeroPad(safe, 32)))).toMatch(/NOT a standard Safe/)
  })

  it('warns, never passes, when the lookup fails or hangs', async () => {
    expect(await safeProxyWarning(1, safe, async () => { throw new Error('down') })).toMatch(/Could not check/)
    expect(await safeProxyWarning(1, safe, () => new Promise(() => {}), 10)).toMatch(/Could not check/)
    expect(await safeProxyWarning(1, safe, rpc(safeCode.proxy, '0x'))).toMatch(/Could not check/)
  })

  it('puts the warning on the card for an any-address definition and a SafeTx', async () => {
    const catalog = await fetchErc7730CalldataDefinition(tx.chainId, tx.to, tx.data, service().fetchImpl, '7.17.0', tx.value)
    const info = { id: '1', method: '/eth/sign-transaction', appName: 'x', chainId: tx.chainId, to: tx.to, data: tx.data, erc7730: catalog } as SigningRequestInfo
    await attachSafeProxyWarnings(info, rpc('0x6000'))
    expect(info.safeProxyWarnings).toHaveLength(1)
    const risk = assessSigningRisk(info)!
    expect(risk.tier).toBe('red')
    expect(risk.reasons.some((r) => r.text.includes('NOT a standard Safe'))).toBe(true)

    const typed = { id: '2', method: '/eth/sign-typed-data', appName: 'x',
      typedDataDecoded: { primaryType: 'SafeTx', domain: { chainId: 1, verifyingContract: safe }, fields: [] } } as unknown as SigningRequestInfo
    await attachSafeProxyWarnings(typed, rpc('0x6000'))
    expect(typed.safeProxyWarnings).toHaveLength(1)

    // An exact-address definition was reviewed for that address: no lookup.
    const exactInfo = { ...info, safeProxyWarnings: undefined, erc7730: await fetchErc7730CalldataDefinition(tx.chainId, tx.to, tx.data, service({ exact: true }).fetchImpl, '7.17.0', tx.value) }
    await attachSafeProxyWarnings(exactInfo, async () => { throw new Error('must not be asked') })
    expect(exactInfo.safeProxyWarnings).toBeUndefined()
  })
})
