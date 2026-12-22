// Read-only. No open/claim, device paths, serials, raw process errors or wallet data.
import { usb } from "usb"
import type { UsbDiagnosticReport, UsbDiscoveryResult } from "../shared/types"

type Windows = NonNullable<UsbDiagnosticReport["windows"]>
type Signal = boolean | null

// Only the modern wallet function can tell us the driver. A composite parent,
// sibling HID and legacy PID 0001 are all valid and have different services.
export const WINDOWS_USB_INVENTORY = String.raw`
$ErrorActionPreference = 'Stop'
$all = @(Get-PnpDevice -PresentOnly)
if (!$all.Count) { throw 'Empty inventory' }
$nodes = @($all | Where-Object { $_.InstanceId -like 'USB\VID_2B24&PID_*' })
$main = @($nodes | Where-Object { $_.InstanceId -like 'USB\VID_2B24&PID_0002&MI_00\*' })
$legacy = @($nodes | Where-Object { $_.InstanceId -like 'USB\VID_2B24&PID_0001*' })
$bad = @($all | Where-Object { $_.InstanceId -like 'USB\*' -and $_.Status -ne 'OK' })
$svc = $null
$status = $null
if ($main.Count -eq 1) {
  $status = [string]$main[0].Status
  try {
    $svc = (Get-PnpDeviceProperty -InstanceId $main[0].InstanceId -KeyName DEVPKEY_Device_Service).Data
  } catch {}
}
$osvc = $null
try {
  $v = (Get-Item 'HKLM:\SYSTEM\CurrentControlSet\Control\usbflags\2B2400020100').GetValue('osvc')
  if ($v.Length -eq 2) { $osvc = [BitConverter]::ToString($v).Replace('-', ' ') }
} catch {}
[pscustomobject]@{
  pnpPresent = ($nodes.Count -gt 0)
  walletInterfaces = $main.Count
  legacyPresent = ($legacy.Count -gt 0)
  usbProblemCount = $bad.Count
  status = $status
  boundService = $svc
  osvc = $osvc
} | ConvertTo-Json -Compress
`

async function queryWindows(): Promise<string> {
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_USB_INVENTORY], {
    stdout: "pipe", stderr: "ignore",
  })
  const timer = setTimeout(() => {
    try { proc.kill() } catch { /* already exited */ }
  }, 8000)
  try {
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    if (code !== 0) throw new Error("PnP query failed")
    return out
  } finally {
    clearTimeout(timer)
  }
}

function listed(): Signal {
  try {
    return usb.getDeviceList().some(d => d.deviceDescriptor.idVendor === 0x2b24)
  } catch {
    return null
  }
}

function parseInventory(out: string) {
  const r = JSON.parse(out)
  if (typeof r.pnpPresent !== "boolean" || typeof r.legacyPresent !== "boolean" ||
      !Number.isSafeInteger(r.walletInterfaces) || r.walletInterfaces < 0 ||
      !Number.isSafeInteger(r.usbProblemCount) || r.usbProblemCount < 0 ||
      (!r.pnpPresent && (r.walletInterfaces || r.legacyPresent))) throw new Error("Invalid inventory")
  const single = r.walletInterfaces === 1
  return {
    pnpPresent: r.pnpPresent as boolean,
    walletInterfaces: r.walletInterfaces as number,
    legacyPresent: r.legacyPresent as boolean,
    usbProblemCount: r.usbProblemCount as number,
    status: single && ["OK", "Error", "Degraded", "Unknown"].includes(r.status) ? String(r.status) : null,
    boundService: single && typeof r.boundService === "string" && r.boundService
      ? (/^(winusb|libusbK|libusb0|HidUsb|usbccgp)$/i.test(r.boundService) ? r.boundService : "other") : null,
    osvc: typeof r.osvc === "string" && /^[0-9A-F]{2} [0-9A-F]{2}$/.test(r.osvc) ? r.osvc : null,
    probeError: null,
  }
}

const retry = "Leave the device connected for 25 seconds and run diagnostics again. If this persists, copy the report for support."
const checkPort = "Watch Device Manager while reconnecting. Look for a new Unknown USB Device. Try a verified data cable and a direct USB port."

function classify(list: Signal, w: Windows): Pick<UsbDiagnosticReport, "likelyCause" | "headline" | "guidance"> {
  if (w.probeError || list === null || w.firstLibusbSample === null) {
    return { likelyCause: "unknown", headline: "A USB check failed. The results are incomplete.", guidance: retry }
  }
  if (list !== w.firstLibusbSample || (list && !w.pnpPresent)) {
    return { likelyCause: "unknown", headline: "The USB checks disagree or the connection changed.", guidance: retry }
  }
  if (!w.pnpPresent) {
    return { likelyCause: "not-present", headline: "Windows returned no matching KeepKey ID.",
      guidance: checkPort + " " + retry }
  }
  if ((w.walletInterfaces ?? 0) > 1 || (w.legacyPresent && w.walletInterfaces)) {
    return { likelyCause: "unknown", headline: "Multiple KeepKey interfaces were found.", guidance: "Connect one KeepKey at a time. " + retry }
  }
  if (w.legacyPresent) {
    return { likelyCause: "unknown", headline: "Windows lists a legacy KeepKey using HID.", guidance: retry }
  }
  if (w.boundService && w.boundService.toLowerCase() !== "winusb") {
    return { likelyCause: "C", headline: "The wallet interface uses a driver other than WinUSB.",
      guidance: "Check the wallet interface status in Device Manager and send this report to support before changing drivers." }
  }
  if (w.status === "Error" || w.status === "Degraded") {
    return { likelyCause: "unknown", headline: "Windows reports a problem with the wallet interface.",
      guidance: "Record the problem code in Device Manager and send it with this report to support." }
  }
  if (!w.boundService) {
    return { likelyCause: "unknown", headline: "Windows lists a KeepKey, but its wallet driver could not be verified.", guidance: retry }
  }
  return { likelyCause: list ? "detected" : "A",
    headline: list ? "KeepKey Desktop lists a KeepKey. This check cannot confirm access." : "Windows lists WinUSB, but KeepKey Desktop did not find the device.",
    guidance: "Close other wallet apps and browser tabs using KeepKey. " + retry }
}

const signal = (v: Signal) => v === null ? "unknown" : v ? "yes" : "no"

export async function runUsbDiagnostic(appVersion: string, lastDiscovery: UsbDiscoveryResult = "unavailable",
  deps = { platform: process.platform as string, query: queryWindows, list: listed }): Promise<UsbDiagnosticReport> {
  const os = await import("node:os")
  const { platform } = deps
  const timestamp = Date.now()
  const osVersion = `${os.release()} (${os.arch()})`
  const firstLibusbSample = deps.list()
  let windows: Windows | undefined
  if (platform === "win32") {
    try {
      windows = { firstLibusbSample, lastDiscovery, ...parseInventory(await deps.query()) }
    } catch {
      windows = { firstLibusbSample, lastDiscovery, pnpPresent: null, walletInterfaces: null, legacyPresent: null,
        usbProblemCount: null, status: null, boundService: null, osvc: null, probeError: "Windows inventory unavailable" }
    }
  }
  const libusbDetected = windows ? deps.list() : firstLibusbSample
  const result = windows ? classify(libusbDetected, windows) : {
    likelyCause: libusbDetected ? "detected" as const : "non-windows" as const,
    headline: libusbDetected ? "KeepKey Desktop lists a KeepKey." : "USB driver diagnostics are only available on Windows.",
    guidance: "Follow the on-screen guidance for your platform.",
  }
  const lines = ["KeepKey Desktop — USB diagnostic", `Time: ${new Date(timestamp).toISOString()}`,
    `App: ${appVersion}`, `OS: ${platform} ${osVersion}`, `Visible to app (libusb): ${signal(libusbDetected)}`]
  if (windows) {
    lines.push(`Initial libusb sample: ${signal(firstLibusbSample)}`, `Last engine discovery: ${lastDiscovery}`,
      `Windows PnP present: ${signal(windows.pnpPresent)}`, `Wallet interfaces (MI_00): ${windows.walletInterfaces ?? "unknown"}`,
      `Legacy HID: ${signal(windows.legacyPresent)}`, `Wallet status: ${windows.status ?? "n/a"}`,
      `Wallet driver: ${windows.boundService ?? "unknown"}`, `System-wide USB nodes outside OK: ${windows.usbProblemCount ?? "unknown"}`,
      `MS OS cache (historical, PID 0002 rev 0100): ${windows.osvc ?? "n/a"}`)
    if (windows.probeError) lines.push(`Probe error: ${windows.probeError}`)
  }
  lines.push(`Likely cause: ${result.likelyCause}`, `Summary: ${result.headline}`, `Suggested: ${result.guidance}`)
  return { timestamp, appVersion, platform, osVersion, libusbDetected, windows, ...result, text: lines.join("\n") }
}
