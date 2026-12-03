import { type DeviceEvent, errorCode } from '../shared/support-report-schema'
import { usbConnectionErrorKind } from '../shared/usb-connection-error'

export function reportError(raw?: string | null) {
  if (!raw) return undefined
  const tokens = raw.match(/[A-Z][A-Z_0-9]*/g) ?? []
  return {
    kind: usbConnectionErrorKind(raw),
    code: tokens.map((value) => errorCode.safeParse(value)).find((result) => result.success)?.data,
  }
}

type WithoutTime<T> = T extends { at: number } ? Omit<T, 'at'> : never
export class DeviceEvents {
  private events: DeviceEvent[] = []

  record(event: WithoutTime<DeviceEvent>) {
    if (this.events.length === 50) this.events.shift()
    this.events.push({ ...event, at: Date.now() })
  }

  snapshot() {
    return this.events.slice()
  }
}
