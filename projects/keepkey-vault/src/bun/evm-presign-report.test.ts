/**
 * POST /clearsign/report must give the verdict the Desktop signing overlay
 * gives for the same bytes. Real Base transactions from 2026-10-04: a Uniswap
 * Universal Router swap and the Across depositV3 of a cross-chain swap.
 * Network is cut (fetch throws): simulation is honestly "unavailable", and the
 * certified lookups fail closed, as they do offline in the app.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { SigningRequestInfo } from '../shared/types'
import { assessSigningRisk } from '../shared/clearsign-risk'
import { buildEvmPresignReport, evmSigningVerdict, prepareEvmTxSigningInfo } from './evm-presign-report'
import { simulateEvmEffects } from './evm-effects'
import { uniswapReportFindingsWithState } from './uniswap-report'
import { resolvePromotedEvmArtifact } from './clearsign-artifact-resolver'
import { ClearSignReportResponse } from './schemas'
import { buildClearSignReport, clearSignReportNeedsAttention, namedProviderLine, runtimeProviderLine, swapReportNeedsAttention } from '../shared/clearsign-report'

import { testCertifiedEnvelope, trustTestRoot } from '../../__tests__/support/clearsign-test-root'

const swap = require('../../__tests__/fixtures/uniswap/base-ur-usdc-to-eth-swap.json')
// Certified envelopes here are signed under a TEST root, trusted for this file.
let restoreRoot = () => {}
beforeAll(() => { restoreRoot = trustTestRoot() })
afterAll(() => restoreRoot())
const SIGNER = '0x909ef6b32dfdc12ca86aa710b54c991af3c5f82e'
const ACROSS = {
  chainId: 8453, from: SIGNER, to: '0x09aea4b2242abc8bb4bb78d537a67a245a7bec64', value: '0x189e6105b7a8de7',
  data: '0x7b939232000000000000000000000000909ef6b32dfdc12ca86aa710b54c991af3c5f82e000000000000000000000000909ef6b32dfdc12ca86aa710b54c991af3c5f82e0000000000000000000000004200000000000000000000000000000000000006000000000000000000000000c02aaa39b223fe8d0a0e5c4f27ead9083c756cc20000000000000000000000000000000000000000000000000189e6105b7a8de70000000000000000000000000000000000000000000000000189bfc0793fe6f50000000000000000000000000000000000000000000000000000000000000001000000000000000000000000394311a6aaa0d8e3411d8b62de4578d41322d1bd000000000000000000000000000000000000000000000000000000006ac2c7bb000000000000000000000000000000000000000000000000000000006ac2e3db000000000000000000000000000000000000000000000000000000000000000c000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000000001dc0de00410000000c',
}
const UR = { chainId: swap.chainId, from: swap.from, to: swap.to, value: swap.value, data: swap.data }

const originalFetch = globalThis.fetch
beforeEach(() => { globalThis.fetch = (async () => { throw new Error('offline') }) as unknown as typeof fetch })
afterEach(() => { globalThis.fetch = originalFetch })

type Tx = { chainId: number; from: string; to: string; value: string; data: string }

/** What the route does, minus HTTP. */
async function report(tx: Tx, firmwareVersion: string | undefined) {
  const endpoint = 'http://127.0.0.1:9/'
  const signingInfo: SigningRequestInfo = {
    id: 'report', method: '/eth/sign-transaction', appName: 'report', chain: 'eth',
    from: tx.from, to: tx.to, value: tx.value, chainId: tx.chainId, data: tx.data, firmwareVersion,
  }
  await prepareEvmTxSigningInfo(signingInfo, tx, firmwareVersion)
  return buildEvmPresignReport({
    signingInfo,
    deviceConnected: Boolean(firmwareVersion),
    simulation: await simulateEvmEffects(tx, endpoint),
    universalRouterFindings: await uniswapReportFindingsWithState(tx.data, tx.chainId, tx.to, tx.from, endpoint),
    artifactResolution: resolvePromotedEvmArtifact(tx.chainId, tx.to, tx.data),
  })
}

/** The Desktop risk bar for the same request, built by the signing path. */
async function desktopRisk(tx: Tx, firmwareVersion: string) {
  const s: SigningRequestInfo = { id: 'd', method: '/eth/sign-transaction', appName: 'app', from: tx.from, to: tx.to, value: tx.value, chainId: tx.chainId, data: tx.data, firmwareVersion }
  await prepareEvmTxSigningInfo(s, tx, firmwareVersion)
  return assessSigningRisk(s)!
}

const risk = (r: Awaited<ReturnType<typeof report>>) => r.findings.filter((f) => f.code.startsWith('RISK_')).map((f) => f.message)
const rows = (r: Awaited<ReturnType<typeof report>>) => r.findings.filter((f) => f.code === 'DECODED_FIELD').map((f) => f.message)

describe('POST /clearsign/report — Desktop parity', () => {
  test('Uniswap UR swap on Base: P2, named, Desktop risk lines verbatim, swap rows', async () => {
    const r = await report(UR, '7.15.0')
    expect(ClearSignReportResponse.safeParse(r).success).toBe(true)
    expect(r.simulation.status).toBe('unavailable')
    expect(r.protectionLevel).toBe('P2')
    expect(r.headline).toBe('Decoded on this computer; not authenticated by KeepKey')
    expect(r.descriptor).toMatchObject({ source: 'none', authenticated: false, label: 'Uniswap Universal Router swap', resolution: 'reviewed-decoder' })
    const desktop = await desktopRisk(UR, '7.15.0')
    expect(risk(r)).toEqual(desktop.reasons.map((x) => x.text))
    expect(r.findings[0].message).toContain('Swaps 300 USDC for at least 0.108123518386717195 ETH through the Uniswap Universal Router')
    expect(r.findings[0].message).toContain('cannot show this swap on the device yet')
    expect(rows(r)).toContain('Action: Swap 300 USDC for at least 0.108123518386717195 ETH')
    expect(rows(r)).toContain('Minimum output: 0.108123518386717195 ETH')
    expect(rows(r).some((x) => x.startsWith('Deadline: '))).toBe(true)
    expect(r.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('Across depositV3 Base → Ethereum: P2, named, blind truth kept', async () => {
    const r = await report(ACROSS, '7.15.0')
    expect(ClearSignReportResponse.safeParse(r).success).toBe(true)
    expect(r.protectionLevel).toBe('P2')
    expect(r.descriptor).toMatchObject({ label: 'Across bridge deposit', resolution: 'reviewed-decoder' })
    const desktop = await desktopRisk(ACROSS, '7.15.0')
    expect(risk(r)).toEqual(desktop.reasons.map((x) => x.text))
    expect(r.findings[0].message).toContain('Across bridge deposit to the Across SpokePool on Base, a contract KeepKey knows')
    expect(r.findings[0].severity).not.toBe('danger')
    expect(rows(r)).toContain('Action: Across bridge deposit: Base → Ethereum (chain id 1)')
    expect(rows(r).some((x) => x.startsWith('Recipient gets: '))).toBe(true)
    expect(r.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('no device: same decode, says the firmware was not checked', async () => {
    const r = await report(UR, undefined)
    expect(r.protectionLevel).toBe('P2')
    expect(r.descriptor.label).toBe('Uniswap Universal Router swap')
    const codes = r.limitations.map((l) => l.code)
    expect(codes).toContain('DEVICE_NOT_CONNECTED')
    expect(codes).not.toContain('DEVICE_SHOWS_RAW_DATA')
    expect(r.findings[0].message).toContain('cannot show this swap on the device yet')
  })

  test('an ERC-20 transfer the firmware decodes itself: P4, as on the Desktop', async () => {
    const USDC = { chainId: 1, from: SIGNER, to: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', value: '0x0',
      data: `0xa9059cbb${'11'.repeat(20).padStart(64, '0')}${(25_000_000).toString(16).padStart(64, '0')}` }
    const r = await report(USDC, '7.16.0')
    expect(ClearSignReportResponse.safeParse(r).success).toBe(true)
    expect(r.protectionLevel).toBe('P4')
    expect(r.headline).toBe('KeepKey ClearSign ready')
    expect(r.descriptor).toMatchObject({ source: 'native', authenticated: true, format: 'FIRMWARE_NATIVE' })
    expect((await desktopRisk(USDC, '7.16.0')).tier).toBe('green')
    expect(r.limitations.map((l) => l.code)).not.toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('a caller runtime-signer blob on an unknown call: the report still says the device shows raw data', async () => {
    const tx = { chainId: 1, from: SIGNER, to: `0x${'42'.repeat(20)}`, value: '0x0', data: `0xdeadbeef${'1'.padStart(64, '0')}` }
    const signingInfo: SigningRequestInfo = { id: 'r', method: '/eth/sign-transaction', appName: 'app', ...tx, firmwareVersion: '7.16.0' }
    await prepareEvmTxSigningInfo(signingInfo, { ...tx, txMetadata: { signedPayload: '00112233', keyId: 1 } }, '7.16.0')
    expect(signingInfo.needsBlindSigning).toBe(true)
    const r = buildEvmPresignReport({
      signingInfo, deviceConnected: true,
      simulation: await simulateEvmEffects(tx, 'http://127.0.0.1:9/'),
      universalRouterFindings: { complete: false, findings: [], limitations: [] },
      artifactResolution: resolvePromotedEvmArtifact(tx.chainId, tx.to, tx.data),
    })
    expect(r.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('a review names the provider the sign step pins even with no report card up', () => {
    const named = { alias: 'Acme Labs', fingerprint: '656B0D303F6BBDBD', publicKeyHex: '02', keyId: 2 }
    const line = runtimeProviderLine({ alias: 'Acme Labs', fingerprint: '656B0D303F6BBDBD', status: 'requested' })
    // No card (addressNList REST caller, or an ordinary swap behind the attention gate).
    expect(namedProviderLine(named, undefined)).toBe(line)
    expect(namedProviderLine(named, { descriptor: { source: 'none', authenticated: false } } as any)).toBe(line)
    // A shown card that already names it: not twice. No provider: nothing.
    expect(namedProviderLine(named, { descriptor: { source: 'none', authenticated: false, provider: { alias: 'Acme Labs', status: 'requested' } } } as any)).toBeUndefined()
    expect(namedProviderLine(null)).toBeUndefined()
    // Both Desktop reviews that pin a provider render the line.
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const ui = (f: string) => readFileSync(`${import.meta.dir}/../mainview/components/${f}`, 'utf8')
    expect(ui('SwapDialog.tsx')).toContain('namedProviderLine(previewBuild?.runtimeProvider, report && swapReportNeedsAttention(report) ? report : undefined)')
    expect(ui('device/SigningApproval.tsx')).toContain('namedProviderLine(request.runtimeProvider, request.clearSignReport)')
  })

  test('the card names a third-party describer, as the device does, and never as KeepKey', async () => {
    const requested = runtimeProviderLine({ alias: 'Acme Labs', fingerprint: '656B0D303F6BBDBD', status: 'requested' })!
    expect(requested).toContain("'Acme Labs' (656B0D303F6BBDBD)")
    expect(requested).toContain('NOT verified by KeepKey')
    expect(runtimeProviderLine({ keyId: 2, status: 'supplied' })).toBe('Description from the signer in slot 2 of your KeepKey. NOT verified by KeepKey.')
    expect(runtimeProviderLine(undefined)).toBeUndefined()
    expect(runtimeProviderLine({ keyId: 0x80, status: 'supplied' })).toBeUndefined()
    for (const line of [requested, runtimeProviderLine({ keyId: 1, status: 'supplied' })!]) {
      expect(line.replace('NOT verified by KeepKey', '')).not.toMatch(/certified|verified/i)
    }

    // A caller's runtime blob names its device slot on the card; a certified
    // envelope (keyId 0x80) names no third party.
    const tx = { chainId: 1, from: SIGNER, to: `0x${'42'.repeat(20)}`, value: '0x0', data: `0xdeadbeef${'1'.padStart(64, '0')}` }
    const s: SigningRequestInfo = { id: 'r', method: '/eth/sign-transaction', appName: 'app', ...tx, firmwareVersion: '7.16.0' }
    const sim = await simulateEvmEffects(tx, 'http://127.0.0.1:9/')
    expect(evmSigningVerdict(s, { txMetadata: { signedPayload: '00', keyId: 1 } }, sim, false).descriptor.provider).toEqual({ keyId: 1, status: 'supplied' })
    expect(evmSigningVerdict(s, { txMetadata: { signedPayload: '00', keyId: 0x80 } }, sim, false).descriptor.provider).toBeUndefined()
    expect(evmSigningVerdict(s, {}, sim, false).descriptor.provider).toBeUndefined()
    const report = buildClearSignReport({
      ...evmSigningVerdict(s, { txMetadata: { signedPayload: '00', keyId: 1 } }, sim, false), simulation: sim,
    })
    expect(ClearSignReportResponse.safeParse(report).success).toBe(true)
  })

  test('the same swap calldata to an unknown contract stays P1, unnamed, no rows', async () => {
    const r = await report({ ...UR, to: '0x1111111111111111111111111111111111111111' }, '7.15.0')
    expect(r.protectionLevel).toBe('P1')
    expect(r.headline).toBe('Unknown transaction — review it yourself')
    expect(r.descriptor.label).toBeUndefined()
    expect(r.descriptor.resolution).toBe('no-artifact')
    expect(rows(r)).toEqual([])
    expect(risk(r)[0]).toContain('Nobody can check it for you')
  })
})

// ── In-app swap card (buildEvmReportForTx, signerVerdict) ──────────────────
// Real Relay transactions on Base (Blockscout, 2026-10-05) and the approve the
// in-app swap builds before them (encodeApprove(relay.to, amount)).
const relayFixtures = require('../../__tests__/fixtures/relay/depository-deposits.json')
const RELAY = '0x4cd00e387622c35bddb9b4c962c136462338bc31'
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const DEPOSIT = relayFixtures.transactions.find((t: any) => t.hash.startsWith('0xb397762233'))
const APPROVE = {
  chainId: 8453, from: DEPOSIT.from, to: BASE_USDC, value: '0x0',
  data: `0x095ea7b3${RELAY.slice(2).padStart(64, '0')}${'2d4760d'.padStart(64, '0')}`,
}

/** The ClearSign service for reviewed shapes: the real catalog body, signed
 * under the TEST root (Desktop attaches only an envelope that verifies). */
function catalogService(sent: any[]) {
  const { findCertifiedEvmSchemaByShape, buildEvmSchemaBody, evmEntryId } = require('./evm-certified-schema')
  return (async (url: any, init: any) => {
    if (!String(url).endsWith('/v1/evm/schema')) throw new Error('offline')
    const body = JSON.parse(init.body)
    sent.push(body)
    const spec = findCertifiedEvmSchemaByShape(body.chainId, body.contract, body.selector, body.calldataLength, body.spender, body.token)
    if (!spec) return Response.json({ classification: 'OPAQUE' }, { status: 422 })
    return Response.json({
      classification: 'VERIFIED', keyId: 0x80, entry: evmEntryId(spec), method: spec.method,
      chainId: spec.chainId, contract: spec.contract, selector: spec.selector, expectedCalldataLength: spec.expectedCalldataLength,
      signedPayload: testCertifiedEnvelope(buildEvmSchemaBody(spec).toString('hex')),
    })
  }) as unknown as typeof fetch
}

const inApp = async (tx: Tx, firmwareVersion: string | undefined) => {
  const { buildEvmReportForTx } = await import('./evm-presign-report')
  return (await buildEvmReportForTx({ tx, firmwareVersion, endpoint: 'http://127.0.0.1:9/', signerVerdict: true, measure: async () => { throw new Error('offline') } })).report
}

describe('in-app swap card — the Desktop signing verdict for the same bytes', () => {
  test('approve of reviewed Base USDC to the Relay Depository: certified, P4, spender named', async () => {
    const sent: any[] = []
    globalThis.fetch = catalogService(sent)
    const r = await inApp(APPROVE, '7.16.0')
    expect(ClearSignReportResponse.safeParse(r).success).toBe(true)
    expect(r.protectionLevel).toBe('P4')
    expect(r.headline).toBe('Your KeepKey checks the signed description')
    expect(r.descriptor).toMatchObject({ source: 'certified', authenticated: true, format: 'EVM_METADATA', label: 'approve' })
    expect(sent).toEqual([{ chainId: 8453, contract: BASE_USDC, selector: '0x095ea7b3', calldataLength: 68, spender: RELAY }])
    // The risk bar names reviewed Base tokens (was "47478285 units of token …").
    expect(risk(r).join('\n')).toContain(`Lets ${RELAY} (the Relay Depository) spend up to 47.478285 USDC`)
    expect(r.limitations.map((l) => l.code)).not.toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('real Relay depositErc20 on Base: certified per-token entry, P4, decoded rows', async () => {
    const sent: any[] = []
    globalThis.fetch = catalogService(sent)
    const tx = { chainId: 8453, from: DEPOSIT.from, to: RELAY, value: '0x0', data: DEPOSIT.data }
    const r = await inApp(tx, '7.16.0')
    expect(r.protectionLevel).toBe('P4')
    expect(r.descriptor).toMatchObject({ source: 'certified', authenticated: true, label: 'Relay deposit (depositErc20)', resolution: 'no-artifact' })
    // Only the shape and the token that selects the entry leave the host.
    expect(sent).toEqual([{ chainId: 8453, contract: RELAY, selector: '0xe8017952', calldataLength: 132, token: BASE_USDC }])
    expect(risk(r)[0]).toBe('Relay deposit on Base: sends 47.478285 USDC to the Relay Depository, credited to your account. Your KeepKey shows this deposit from a KeepKey-certified description and refuses it if that description is not genuine. Check the amount there.')
    expect(risk(r).join('\n')).toContain("set by Relay's off-chain order")
    // Certified and nothing red: the swap screen shows no report.
    expect(clearSignReportNeedsAttention(r)).toBe(false)
    expect(rows(r)).toContain('Action: Relay deposit on Base: 47.478285 USDC')
    expect(rows(r)).toContain(`Credited to (depositor): ${DEPOSIT.from}`)
    expect(rows(r).some((x) => x.startsWith('Relay order id: 0x001c161a'))).toBe(true)
  })

  test('service unreachable: the deposit stays blind and says so, but is decoded (P2)', async () => {
    const tx = { chainId: 8453, from: DEPOSIT.from, to: RELAY, value: '0x0', data: DEPOSIT.data }
    const r = await inApp(tx, '7.16.0')
    expect(r.protectionLevel).toBe('P2')
    expect(r.descriptor).toMatchObject({ authenticated: false, label: 'Relay deposit', resolution: 'reviewed-decoder' })
    expect(risk(r)[0]).toContain('cannot show Relay deposits on the device yet')
    expect(r.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
    const approve = await inApp(APPROVE, '7.16.0')
    expect(approve.protectionLevel).toBe('P1')
    expect(approve.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('native deposit states its amount once, not "msg.value"', async () => {
    const tx = { chainId: 8453, from: DEPOSIT.from, to: RELAY, value: '0x8b0be503af0800',
      data: `0x49290c1c${DEPOSIT.from.slice(2).toLowerCase().padStart(64, '0')}${'c3'.repeat(32)}` }
    const r = await inApp(tx, '7.16.0')
    expect(rows(r)).toContain('Action: Relay deposit on Base: 0.0391381 ETH')
    expect(rows(r)).toContain('You send: 0.0391381 ETH')
    expect(risk(r).filter((x) => x.includes('0.0391381 ETH'))).toHaveLength(1)
  })

  test('7.15 firmware: no certified path, never P4', async () => {
    globalThis.fetch = catalogService([])
    const r = await inApp({ chainId: 8453, from: DEPOSIT.from, to: RELAY, value: '0x0', data: DEPOSIT.data }, '7.15.0')
    expect(r.protectionLevel).toBe('P2')
    expect(r.descriptor.authenticated).toBe(false)
  })

  test('Uniswap UR swap: the same verdict and words as the Desktop overlay', async () => {
    const r = await inApp(UR, '7.15.0')
    expect(r.protectionLevel).toBe('P2')
    expect(r.descriptor).toMatchObject({ source: 'none', authenticated: false, label: 'Uniswap Universal Router swap' })
    const desktop = await desktopRisk(UR, '7.15.0')
    expect(risk(r)).toEqual(desktop.reasons.map((x) => x.text))
    expect(rows(r)).toContain('Action: Swap 300 USDC for at least 0.108123518386717195 ETH')
  })

  // THORChain-path approve (buildEvmSwapTx): encodeApprove(router, amount) on
  // the token, then depositWithExpiry on the router.
  const thorApprove = (chainId: number, token: string, router: string) => ({
    chainId, from: DEPOSIT.from, to: token, value: '0x0',
    data: `0x095ea7b3${router.slice(2).padStart(64, '0')}${'2d4760d'.padStart(64, '0')}`,
  })

  test('THORChain approve of a reviewed Base token: the certified generic approve, router in full', async () => {
    const sent: any[] = []
    globalThis.fetch = catalogService(sent)
    const BASE_THOR_ROUTER = '0x00dc6100103bc402d490aee3f9a5560cbd91f1d4'
    const tx = thorApprove(8453, BASE_USDC, BASE_THOR_ROUTER)
    // What buildEvmSwapTx now attaches before the device sees the approve.
    const { resolveEvmSchema } = await import('./evm-schema-registry')
    const schema = await resolveEvmSchema(8453, tx.to, tx.data, true)
    expect(schema).toMatchObject({ method: 'approve', keyId: 0x80, source: 'certified-service' })
    const r = await inApp(tx, '7.16.0')
    expect(r.protectionLevel).toBe('P4')
    expect(r.descriptor).toMatchObject({ source: 'certified', authenticated: true, label: 'approve' })
    expect(sent[0]).toEqual({ chainId: 8453, contract: BASE_USDC, selector: '0x095ea7b3', calldataLength: 68, spender: BASE_THOR_ROUTER })
    expect(risk(r).join('\n')).toContain(`spend up to 47.478285 USDC`)
  })

  test('THORChain approve on Ethereum: no certified entry; native token table or honestly blind', async () => {
    globalThis.fetch = catalogService([])
    const { resolveEvmSchema } = await import('./evm-schema-registry')
    const ETH_THOR_ROUTER = '0xd37bbe5744d730a1d98d8dc97c42f0ca46ad7146'
    // USDC is in the firmware's own token table: the device decodes the approve.
    const usdc = thorApprove(1, '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ETH_THOR_ROUTER)
    expect(await resolveEvmSchema(1, usdc.to, usdc.data, true)).toBeUndefined()
    expect((await inApp(usdc, '7.16.0')).descriptor).toMatchObject({ source: 'native', format: 'FIRMWARE_NATIVE' })
    // WBTC has neither a reviewed identity nor a firmware entry: the card says blind.
    const wbtc = thorApprove(1, '0x2260fac5e5542a773aa44fbcfeb4b9c62b8f6b3d', ETH_THOR_ROUTER)
    expect(await resolveEvmSchema(1, wbtc.to, wbtc.data, true)).toBeUndefined()
    const r = await inApp(wbtc, '7.16.0')
    expect(r.protectionLevel).toBe('P1')
    expect(r.descriptor.authenticated).toBe(false)
    expect(r.limitations.map((l) => l.code)).toContain('DEVICE_SHOWS_RAW_DATA')
  })

  test('THORChain native deposit on Base: named and decoded (P2), not "unknown contract"', async () => {
    globalThis.fetch = catalogService([])
    // Shape of the 2026-10-12 Base→TRON.TRX swap (handoff-thorchain-base-router-pin-716.md).
    const memo = Buffer.from('=:TRON.TRX:TMoUJ2EqVESgcaD5eJdvphkkn8K3ucXdTp:5740830833:keep:30').toString('hex')
    const w = (hex: string) => hex.padStart(64, '0')
    const tx = {
      chainId: 8453, from: DEPOSIT.from, to: '0x00dc6100103bc402d490aee3f9a5560cbd91f1d4', value: '0x90c5e8ba98e000',
      data: `0x44bc937b${w('718f6c9df785bc4e323086de024ca822efbe8ab9')}${w('0')}${w('90c5e8ba98e000')}${w('a0')}${w('ffffffff')}${w((memo.length / 2).toString(16))}${memo.padEnd(128, '0')}`,
    }
    // 7.14.2 pins no router and 7.15+ pins Base: the device shows this deposit itself.
    for (const fw of ['7.14.2', '7.16.0']) {
      const native = await inApp(tx, fw)
      expect(native.protectionLevel).toBe('P4')
      expect(native.descriptor).toMatchObject({ source: 'native', authenticated: true })
      expect(risk(native).join('\n')).toContain('via THORChain. Your KeepKey shows this deposit on its screen; check it there.')
      expect(native.limitations.map((l) => l.code)).not.toContain('DEVICE_SHOWS_RAW_DATA')
    }
    // 7.13 has no Base pin: decoded here, raw on the device.
    const r = await inApp(tx, '7.13.0')
    expect(r.protectionLevel).toBe('P2')
    expect(r.headline).not.toContain('Unknown')
    expect(r.descriptor).toMatchObject({ authenticated: false, label: 'THORChain deposit' })
    const lines = risk(r).join('\n')
    expect(lines).toContain('Swap 0.04075 ETH on Base for at least 57.40830833 TRX on TRON via THORChain. KeepKey firmware 7.13.0 cannot show this deposit on the device yet')
    expect(lines).not.toContain('Nobody can check it for you')
    // Blind on this firmware is not news in our own swap: no report box.
    expect(swapReportNeedsAttention(r)).toBe(false)
  })

  test('the swap dialog shows the report only when the swap is not what was quoted', () => {
    const base = { findings: [], limitations: [] }
    const line = (code: string, severity: 'info' | 'warning' | 'danger') => ({ code, message: code, severity })
    expect(swapReportNeedsAttention({ ...base, findings: [line('RISK_HIGH', 'danger')], limitations: [line('DEVICE_SHOWS_RAW_DATA', 'warning')] })).toBe(false)
    expect(swapReportNeedsAttention({ ...base, findings: [line('NEAR_INTENTS_UNKNOWN_ADDRESS', 'danger')] })).toBe(true)
    expect(swapReportNeedsAttention({ ...base, limitations: [line('NEAR_INTENTS_UNCONFIRMED', 'warning')] })).toBe(true)
    expect(swapReportNeedsAttention({ ...base, findings: [line('NEAR_INTENTS_CONFIRMED', 'info')] })).toBe(false)
    expect(swapReportNeedsAttention({ ...base, rating: { riskLevel: 'critical' } as any })).toBe(true)
  })

  test('the overlay and the card share one verdict function', async () => {
    const { evmSigningVerdict } = await import('./evm-presign-report')
    globalThis.fetch = catalogService([])
    const s: SigningRequestInfo = { id: 'd', method: '/eth/sign-transaction', appName: 'app', from: APPROVE.from, to: APPROVE.to, value: APPROVE.value, chainId: 8453, data: APPROVE.data, firmwareVersion: '7.16.0' }
    await prepareEvmTxSigningInfo(s, APPROVE, '7.16.0')
    const overlay = evmSigningVerdict(s, {}, await simulateEvmEffects(APPROVE, 'http://127.0.0.1:9/'), false)
    const card = await inApp(APPROVE, '7.16.0')
    expect(card.protectionLevel).toBe(overlay.requestedLevel)
    expect(card.descriptor).toMatchObject(overlay.descriptor)
  })
})

describe('Relay Depository decode — real calls', () => {
  const { decodeRelayDeposit } = require('../shared/relayDeposit')
  test('every exact-width deposit decodes; trailing bytes and other contracts do not', () => {
    for (const t of relayFixtures.transactions) {
      const d = decodeRelayDeposit(RELAY, t.data, t.chainId)
      const width = (t.data.length - 2) / 2
      if (width === 132 || width === 68) {
        expect(d?.kind).toBe(width === 132 ? 'erc20' : 'native')
        expect(d.depositor).toMatch(/^0x[0-9a-f]{40}$/)
        if (d.kind === 'erc20') expect(BigInt(`0x${t.data.slice(138, 202)}`)).toBe(d.amount)
      } else expect(d).toBeNull()
      expect(decodeRelayDeposit('0x1111111111111111111111111111111111111111', t.data, t.chainId)).toBeNull()
      expect(decodeRelayDeposit(RELAY, t.data, 100)).toBeNull()
    }
  })
})

describe('a plain transfer (a swap deposit to an address, no call data)', () => {
  const DEPOSIT: Tx = { chainId: 8453, from: SIGNER, to: '0x44f8efadc1d700ee7e22af3813880378a50f1ecd', value: '0x2386f26fc10000', data: '0x' }

  test('reads as a send the device shows itself, with no contract-call errors', async () => {
    const r = await report(DEPOSIT, '7.16.0')
    expect(ClearSignReportResponse.safeParse(r).success).toBe(true)
    expect(r.protectionLevel).toBe('P4')
    expect(r.headline).toBe('KeepKey ClearSign ready')
    expect(risk(r)).toEqual([`Sends 0.01 ETH to ${DEPOSIT.to}.`])
    expect(r.limitations.map((l) => l.code)).toEqual(['PLAIN_TRANSFER_NOT_SIMULATED'])
    // Clear on the device, nothing to warn about: the swap screen shows no report.
    expect(clearSignReportNeedsAttention(r)).toBe(false)
    // The owner caveat every deposit carries does not bring the box back…
    const caveat = { code: 'DEPOSIT_ADDRESS_NOT_DEVICE_VERIFIED', message: 'x', severity: 'warning' as const }
    expect(clearSignReportNeedsAttention({ ...r, limitations: [...r.limitations, caveat] })).toBe(false)
    // …but a red line anywhere, an unrun check, or a badly rated contract does.
    expect(clearSignReportNeedsAttention({ ...r, findings: [...r.findings, { code: 'NEAR_INTENTS_MISMATCH', message: 'x', severity: 'danger' }] })).toBe(true)
    expect(clearSignReportNeedsAttention({ ...r, limitations: [{ code: 'CLEARSIGN_DEFINITION_REFUSED', message: 'x', severity: 'danger' }] })).toBe(true)
    expect(clearSignReportNeedsAttention({ ...r, limitations: [{ code: 'NEAR_INTENTS_UNCONFIRMED', message: 'x', severity: 'warning' }] })).toBe(true)
    expect(clearSignReportNeedsAttention({ ...r, rating: { riskLevel: 'high' } as any })).toBe(true)
    expect(clearSignReportNeedsAttention({ ...r, rating: { riskLevel: 'low' } as any })).toBe(false)
  })

  test('a contract call with the same destination is still not promoted', async () => {
    const r = await report({ ...DEPOSIT, data: '0xdeadbeef' }, '7.16.0')
    expect(r.protectionLevel).toBe('P1')
    expect(clearSignReportNeedsAttention(r)).toBe(true)
  })
})

