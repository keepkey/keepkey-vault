/**
 * POST /system/info/get-features body: the device's Features.capabilities
 * reach REST callers, so a hardware suite can see which 7.15/7.16 features the
 * connected firmware claims instead of inferring them from behaviour.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { deviceModel, formatFeatures } from './features-format'

describe('formatFeatures', () => {
  test('passes Features.capabilities through as a plain array', () => {
    const list = [4, 5, 13, 17, 18, 25, 26, 27]
    const out = formatFeatures({ majorVersion: 7, minorVersion: 16, patchVersion: 0, capabilitiesList: list })
    expect(out.capabilities).toEqual(list)
    expect(out.capabilities).not.toBe(list)
    expect(out.major_version).toBe(7)
  })

  test('leaves capabilities absent when the firmware reports none', () => {
    expect(formatFeatures({ majorVersion: 7, minorVersion: 14, patchVersion: 1 }).capabilities).toBeUndefined()
  })

  test('still decodes hashes and policies as before', () => {
    const out = formatFeatures({
      firmwareHash: Buffer.from('99eb', 'hex').toString('base64'),
      policiesList: [{ policyName: 'AdvancedMode', enabled: false }],
    })
    expect(out.firmware_hash).toBe('99eb')
    expect(out.policies).toEqual([{ policy_name: 'AdvancedMode', enabled: false }])
  })

  // Audit v9 V9-17: firmware puts the git commit in revision as ASCII text
  // (SCM_REVISION "@GIT_SHA1@"), so it is shown as that text, not hex of it.
  test('shows an ASCII commit id in revision as the commit id', () => {
    const sha = 'f443f1356a1b2c3d4e5f60718293a4b5c6d7e8f9'
    expect(formatFeatures({ revision: Buffer.from(sha, 'ascii').toString('base64') }).revision).toBe(sha)
    expect(formatFeatures({ revision: new Uint8Array(Buffer.from(sha.toUpperCase(), 'ascii')) }).revision).toBe(sha)
  })

  test('keeps a binary revision and the hashes as hex', () => {
    const raw = Buffer.from('f443f1356a1b2c3d4e5f60718293a4b5c6d7e8f9', 'hex')
    expect(formatFeatures({ revision: raw.toString('base64') }).revision).toBe(raw.toString('hex'))
    const asciiHash = Buffer.from('ab'.repeat(20), 'ascii')
    const out = formatFeatures({ bootloaderHash: asciiHash, firmwareHash: asciiHash })
    expect(out.bootloader_hash).toBe(asciiHash.toString('hex'))
    expect(out.firmware_hash).toBe(asciiHash.toString('hex'))
  })
})

// KEEPKEY-239: firmware answers "Unknown" when no model number was written to OTP.
describe('device model', () => {
  test('"Unknown" and empty mean not set; the REST body leaves model out', () => {
    for (const m of ['Unknown', 'unknown', ' Unknown ', '', '  ', undefined, null, 7]) expect(deviceModel(m)).toBeUndefined()
    expect(formatFeatures({ model: 'Unknown' }).model).toBeUndefined()
    expect(formatFeatures({ model: '' }).model).toBeUndefined()
  })

  test('a real model number passes through unchanged', () => {
    expect(deviceModel('K1-14AM')).toBe('K1-14AM')
    expect(formatFeatures({ model: 'K1-14AM' }).model).toBe('K1-14AM')
    expect(formatFeatures({ model: 'KeepKey' }).model).toBe('KeepKey')
  })

  test('the device report uses the same rule, so it never prints "Model: Unknown"', () => {
    const reports = readFileSync(new URL('./reports.ts', import.meta.url), 'utf8')
    expect(reports).toContain('const model = deviceModel(features.model)')
    expect(reports).not.toContain('Model: ${features.model}')
  })
})
