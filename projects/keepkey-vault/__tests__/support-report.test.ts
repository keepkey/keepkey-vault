import { describe, expect, test } from 'bun:test'
import { buildSupportReport, usbCheckSummary, SupportUsbChecks } from '../src/bun/support-report'
import { DeviceEvents } from '../src/bun/device-events'
import { containsRecoveryWords } from '../src/shared/support-note'
import { supportReportSchema } from '../src/shared/support-report-schema'
import type { DeviceState, DeviceStateInfo } from '../src/shared/types'

const options = { includeLabel: false, includeDeviceTag: true, note: '' }
const deviceId = 'a12b34c56deadbeef'
const label = 'office device'
const input = {
  app: {
    version: '1.7.5',
    channel: 'stable',
    platform: 'win32',
    release: '10.0.1',
    arch: 'x64',
    offline: false,
    apiBridge: true,
    customServer: false,
  },
  diagnostics: {
    retryCount: 0,
    reconnectsLeft: 3,
    manifest: 'bundled' as const,
    events: [],
    firstError: 'C:\\Users\\SecretUser\\api_log',
  },
  state: {
    state: 'needs_pin',
    activeTransport: 'webusb',
    updatePhase: 'idle',
    bootloaderMode: false,
    isEmulator: false,
    deviceId,
    label,
    firmwareVersion: '7.14.2',
    error: 'LIBUSB_ERROR_BUSY serial=a12b34c56deadbeef C:\\Users\\SecretUser',
    balance: '$98.42',
    xpub: 'xpubSensitive',
    address: '0x1ab384',
    isHiddenWallet: true,
  } as DeviceStateInfo,
}
describe('Desktop support report', () => {
  test('loading the note guard preserves standard BIP39 checksum validation', async () => {
    const { validateMnemonic } = await import('bip39')
    expect(containsRecoveryWords('abandon abandon abandon')).toBe(true)
    expect(validateMnemonic('abandon '.repeat(11) + 'about')).toBe(true)
  })

  for (const state of [
    'disconnected',
    'connected_unpaired',
    'error',
    'bootloader',
    'needs_firmware',
    'needs_init',
    'needs_pin',
    'needs_passphrase',
    'ready',
  ] as DeviceState[]) {
    test('validated, exact preview for ' + state, () => {
      const report = buildSupportReport({ ...input, state: { ...input.state, state } }, options)
      expect(supportReportSchema.parse(JSON.parse(JSON.stringify(report.json)))).toEqual(report.json)
      expect(report.text).toContain('KeepKey Desktop support report')
      expect(report.text).toContain('State: '+state)
      expect(report.json.state).toBe(state)
    })
  }
  test('only allowlisted telemetry leaves the process', () => {
    const report = buildSupportReport(input, options)
    for (const privateValue of [
      deviceId,
      label,
      'SecretUser',
      'api_log',
      'xpubSensitive',
      '$98.42',
      '0x1ab384',
      'isHiddenWallet',
    ])
      expect(report.text).not.toContain(privateValue)
    expect(report.json.errors.last).toEqual({ kind: 'in-use', code: 'LIBUSB_ERROR_BUSY' })
    expect(report.json.device.deviceTag).toMatch(/^[a-f0-9]{12}$/)
    const other = buildSupportReport(input, { ...options, includeLabel: true })
    expect(other.json.device.deviceTag).toBe(report.json.device.deviceTag)
    expect(other.json.device.label).toBe(label)
    expect(
      buildSupportReport(input, { ...options, includeDeviceTag: false }).json.device.deviceTag
    ).toBeUndefined()
  })
  test('bootloader version is never reported as installed firmware', () => {
    expect(
      buildSupportReport(
        { ...input, state: { ...input.state, bootloaderMode: true, firmwareVersion: '1.1.0' } },
        options
      ).json.firmware.version
    ).toBeUndefined()
  })
  test('unknown versions and absent firmware are omitted', () => {
    const report = buildSupportReport(
      { ...input, state: { ...input.state, firmwareVersion: '0.0.0', firmwareHash: '0'.repeat(64) } },
      options
    )
    expect(report.json.firmware.version).toBeUndefined()
    expect(report.json.firmware.hashPrefix).toBeUndefined()
  })
  test('a failed USB read leaves device visibility unknown', () => {
    const usbCheck = usbCheckSummary({
      platform: 'win32', libusbDetected: null, likelyCause: 'unknown',
      windows: { pnpPresent: null, firstLibusbSample: null, probeError: 'failed' },
    } as any)
    const report = buildSupportReport({ ...input, usbCheck }, options)
    expect(report.json.usbCheck?.seen).toBeUndefined()
    expect(report.json.usbCheck?.present).toBeUndefined()
    expect(report.json.usbCheck?.probeFailed).toBe(true)
  })
  test('redacts driver and probe error details', () => {
    const report = buildSupportReport(
      {
        ...input,
        usbCheck: usbCheckSummary({
          platform: 'win32',
          windows: {
            pnpPresent: true,
            status: 'unknown',
            boundService: 'SERIAL-PRIVATE',
            probeError: 'C:\\Users\\SecretUser',
          },
          likelyCause: 'C',
          libusbDetected: false,
        } as any),
      },
      options
    )
    expect(report.text).not.toContain('SERIAL-PRIVATE')
    expect(report.text).not.toContain('SecretUser')
    expect(report.json.usbCheck?.driver).toBeUndefined()
    expect(report.json.usbCheck?.present).toBeUndefined()
  })
  test('USB check results belong to the attachment that started the query',async () => {
    const checks = new SupportUsbChecks()
    const probe = {platform:'win32', libusbDetected:true, likelyCause:'detected'} as any
    let attachment = 1
    await checks.run(async () => probe, () => attachment)
    expect(checks.get(1)?.cause).toBe('detected')
    attachment++
    expect(checks.get(attachment)).toBeUndefined()
    await checks.run(async () => { attachment++; return probe }, () => attachment)
    expect(checks.get(attachment)).toBeUndefined()
  })
  test('partial recovery sentence blocks the report at the RPC boundary', () => {
    expect(containsRecoveryWords('ABANDON, ability\nable')).toBe(true)
    expect(containsRecoveryWords('unplugged KeepKey')).toBe(false)
    expect(() => buildSupportReport(input, { ...options, note: 'abandon ability able' })).toThrow()
  })
  test('only the last 50 events are retained', () => {
    const events = new DeviceEvents()
    for (let n = 0; n < 60; n++) events.record({ type: 'failure', code: n })
    expect(events.snapshot().length).toBe(50)
    expect(events.snapshot()[0]).toMatchObject({ type: 'failure', code: 10 })
  })
})
