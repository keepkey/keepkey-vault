import { resolveDeviceView } from '../shared/device-view'
import { createHash } from 'node:crypto'
import type { DeviceStateInfo, UsbDiagnosticReport } from '../shared/types'
import { UNLOCK_TIMEOUT_MESSAGE } from '../shared/device-messages'
import {
  supportOptionsSchema,
  supportReportSchema,
  type SupportOptions,
  type SupportReport,
  type SupportPreview,
  type DeviceEvent,
} from '../shared/support-report-schema'
import { containsRecoveryWords } from '../shared/support-note'
import { reportError } from './device-events'

type Diagnostics = {
  events: DeviceEvent[]
  retryCount: number
  reconnectsLeft: number
  usbSeen?: boolean
  usbProductId?: number
  firstError?: string | null
  manifest: 'remote' | 'bundled' | 'fallback'
  model?: string
  initialized?: boolean
  pinSet?: boolean
  passphraseOn?: boolean
  pinCached?: boolean
  wipeCodeSet?: boolean
  lastMeasuredWaitSeconds?: number
}
interface Input {
  app: {
    version: string
    channel: string
    platform: string
    release: string
    arch: string
    offline: boolean
    apiBridge: boolean
    customServer: boolean
  }
  state: DeviceStateInfo
  diagnostics: Diagnostics
  usbCheck?: SupportReport['usbCheck']
  deviceView?: string
  appPhase?: string
}

export function buildSupportReport(input: Input, options: SupportOptions, now = Date.now()): SupportPreview {
  const { includeLabel, includeDeviceTag, note } = supportOptionsSchema.parse(options)
  const { app, state: s, diagnostics: d } = input
  const schema = supportReportSchema.shape
  const version = (value?: string) =>
    value === '0.0.0' ? undefined : schema.firmware.shape.version.safeParse(value).data
  const elapsed = (at?: number, unit = 1000) =>
    at === undefined ? undefined : Math.max(0, Math.floor((now - at) / unit))
  const verdict = (verified?: boolean, release?: string) =>
    verified === true ? 'official' : release ? 'in-house' : verified === false ? 'unofficial' : 'unknown'
  const waiting = !!s.pinUnlockWaiting && !s.pinPromptOpen
  const json = supportReportSchema.parse({
    schema: 'kk-desktop-support/1',
    createdAt: now,
    app: {
      version: version(app.version),
      channel: schema.app.shape.channel.safeParse(app.channel).data,
      platform: app.platform,
      release: app.release.match(/^\d+(?:\.\d+){0,4}/)?.[0],
      arch: schema.app.shape.arch.safeParse(app.arch).data,
      offline: app.offline,
      apiBridge: app.apiBridge,
      customServer: app.customServer,
    },
    state: s.state,
    updatePhase: s.updatePhase,
    deviceView: schema.deviceView.safeParse(input.deviceView).data ?? resolveDeviceView(s) ?? 'ready',
    appPhase: schema.appPhase.safeParse(input.appPhase).data,
    connection: {
      transport: s.activeTransport,
      usbSeen: d.usbSeen,
      usbProductId: d.usbProductId,
      retryCount: d.retryCount,
      reconnectsLeft: d.reconnectsLeft,
      linuxUdevBlocked: !!s.linuxUdevPermissionDenied,
    },
    firmware: {
      version: version(s.bootloaderMode ? s.installedFirmwareVersion : s.firmwareVersion),
      latest: version(s.latestFirmware),
      release: version(s.firmwareRelease),
      verdict: verdict(s.firmwareVerified, s.firmwareRelease),
      signaturesVerified: s.firmwareSignaturesVerified,
      variant:
        s.installedBitcoinOnly === undefined
          ? undefined
          : s.installedBitcoinOnly
          ? 'bitcoin-only'
          : 'multi-chain',
      hashPrefix:
        s.firmwareVerified !== true &&
        !/^0+$/.test(s.firmwareHash ?? '') &&
        /^[a-f\d]{64}$/i.test(s.firmwareHash ?? '')
          ? s.firmwareHash!.slice(0, 16).toLowerCase()
          : undefined,
      needsUpdate: s.activeTransport || s.bootloaderMode ? s.needsFirmwareUpdate : undefined,
    },
    bootloader: {
      version: version(s.bootloaderVersion),
      release: version(s.bootloaderRelease),
      verdict: verdict(s.bootloaderVerified, s.bootloaderRelease),
      needsUpdate: s.activeTransport || s.bootloaderMode ? s.needsBootloaderUpdate : undefined,
      manifest: d.manifest,
    },
    device: {
      deviceTag:
        includeDeviceTag && s.deviceId
          ? createHash('sha256')
              .update('keepkey-support-v1:' + s.deviceId)
              .digest('hex')
              .slice(0, 12)
          : undefined,
      label:
        includeLabel && s.label && !containsRecoveryWords(s.label)
          ? s.label.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 64)
          : undefined,
      model: schema.device.shape.model.safeParse(d.model).data,
      initialized: d.initialized,
      pinSet: d.pinSet,
      passphraseOn: d.passphraseOn,
      pinCached: d.pinCached,
      wipeCodeSet: d.wipeCodeSet,
      wipePending: s.wipePending,
      emulator: s.isEmulator,
    },
    pin: {
      waiting,
      waitingSeconds: waiting ? elapsed(s.unlockRequestedAt) : undefined,
      lastMeasuredWaitSeconds: d.lastMeasuredWaitSeconds,
      wrongPinsObserved: s.desktopPinFailures,
      minutesSinceLastWrongPin: elapsed(s.lastWrongPinAt, 60000),
      unlockTimedOut: s.error === UNLOCK_TIMEOUT_MESSAGE,
    },
    errors: {
      last: reportError(s.error),
      first: reportError(d.firstError),
      lastFailure: s.lastFailure ? { code: s.lastFailure.code, at: s.lastFailure.at } : undefined,
    },
    usbCheck: input.usbCheck,
    events: d.events,
    note: note.trim() || undefined,
  })
  return { json, text: formatSupportReport(json) }
}


/** Render only the validated fields. Copy, preview and file export all use the same text. */
export function formatSupportReport(report: SupportReport): string {
  function fields(value: object): string {
    return Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => {
        const label = key.replace(/[A-Z]/g, (letter) => ' ' + letter.toLowerCase())
        const shown = entry === null ? 'unknown' : typeof entry === 'object' ? fields(entry) : String(entry)
        return label + '=' + shown
      })
      .join(' · ')
  }

  const lines = [
    'KeepKey Desktop support report (' + report.schema + ')',
    'Created: ' + new Date(report.createdAt).toISOString(),
    'State: ' + report.state,
    'View: ' + (report.deviceView ?? 'unknown'),
    'App phase: ' + (report.appPhase ?? 'unknown'),
    'Update phase: ' + report.updatePhase,
    'Desktop: ' + fields(report.app),
    'Device: ' + fields(report.device),
    'Firmware: ' + fields(report.firmware),
    'Bootloader: ' + fields(report.bootloader),
    'Connection: ' + fields(report.connection),
    'PIN: ' + fields(report.pin),
  ]
  if (report.note) lines.push('User note: ' + report.note)
  if (report.usbCheck) lines.push('Windows USB check: ' + fields(report.usbCheck))
  const errors = fields(report.errors)
  if (errors) lines.push('Errors: ' + errors)
  lines.push('', 'Timeline (UTC)')
  for (const {at, type, ...details} of report.events) {
    lines.push([new Date(at).toISOString(), type, fields(details)].filter(Boolean).join(' · '))
  }
  return lines.join('\n')
}

export function usbCheckSummary(probe: UsbDiagnosticReport): SupportReport['usbCheck'] {
  const schema = supportReportSchema.shape
  const w = probe.windows
  if (probe.platform !== 'win32') return undefined
  return {
            seen: probe.libusbDetected ?? undefined,
            cause: probe.likelyCause,
            present: w?.probeError ? undefined : w?.pnpPresent ?? undefined,
            driver: w && !w.probeError
              ? w.boundService?.toLowerCase() === 'winusb'
                ? 'WinUSB'
                : w.boundService
                ? 'other'
                : 'none'
              : undefined,
            pnpStatus: schema.usbCheck.unwrap().shape.pnpStatus.safeParse(w?.status?.toUpperCase()).data,
            badCache: w?.osvc ? w.osvc === '00 00' : undefined,
            probeFailed: probe.libusbDetected === null || w?.firstLibusbSample === null || !!w?.probeError,
  }
}

/** Keep only a redacted summary for the USB attachment on which the query started. */
export class SupportUsbChecks {
  private latest?: { scope: number; summary: SupportReport['usbCheck'] }
  private request = 0

  get(scope: number) {
    return this.latest?.scope === scope ? this.latest.summary : undefined
  }

  async run(probe: () => Promise<UsbDiagnosticReport>, currentScope: () => number) {
    const scope = currentScope()
    const request = ++this.request
    const report = await probe()
    if (scope === currentScope() && request === this.request) {
      this.latest = { scope, summary: usbCheckSummary(report) }
    }
    return report
  }
}
