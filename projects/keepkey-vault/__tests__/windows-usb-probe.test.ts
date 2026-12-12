import { expect, test } from "bun:test"
import { runUsbDiagnostic, WINDOWS_USB_INVENTORY } from "../src/bun/windows-usb-probe"

const empty = { pnpPresent: false, walletInterfaces: 0, legacyPresent: false, usbProblemCount: 0, osvc: "01 21" }
const wallet = { ...empty, pnpPresent: true, walletInterfaces: 1, boundService: "WinUSB", status: "OK" }
function probe(inventory: object, ...samples: (boolean | null)[]) {
  return runUsbDiagnostic("test", "listed-only", {
    platform: "win32",
    list: () => samples.length ? samples.shift()! : false,
    query: async () => {
      if (inventory instanceof Error) throw inventory
      return JSON.stringify(inventory)
    },
  })
}

test("the ticket is an ID miss with a historical cache entry", async () => {
  const r = await probe(empty)
  expect(r.likelyCause).toBe("not-present")
  expect(r.text).toContain("01 21")
  expect(r.guidance).toContain("Unknown USB Device")
  expect(r.text).not.toContain("driver: none")
})

test("failed queries and malformed results never become absence or expose raw output", async () => {
  for (const input of [new Error("secretSerial"), {}, { ...empty, pnpPresent: "false" }]) {
    const r = await probe(input)
    expect(r.likelyCause).toBe("unknown")
    expect(r.windows?.pnpPresent).toBeNull()
    expect(r.text).toContain("Windows PnP present: unknown")
    expect(r.text).not.toContain("secretSerial")
  }
  for (const pair of [[null, false], [false, null], [false, true], [true, false], [true, true]]) {
    expect((await probe(empty, ...pair)).likelyCause).toBe("unknown")
  }
})

test("only one modern wallet interface can identify a driver", async () => {
  for (const extra of [{ walletInterfaces: 0 }, { walletInterfaces: 2 }, { legacyPresent: true, walletInterfaces: 0 }]) {
    const r = await probe({ ...wallet, ...extra, boundService: "usbccgp" })
    expect(r.windows?.boundService).toBeNull()
    expect(r.likelyCause).toBe("unknown")
  }
  const other = await probe({ ...wallet, boundService: "privateSerial", status: "privateSerial" })
  expect(other.likelyCause).toBe("C")
  expect(other.text).not.toContain("privateSerial")
  expect(other.text).not.toContain("Uninstall")
})

test("cache cannot override current driver or establish access", async () => {
  const r = await probe({ ...wallet, osvc: "00 00" }, true, true)
  expect(r.likelyCause).toBe("detected")
  expect(r.text).toContain("cannot confirm access")
  expect(r.text).toContain("listed-only")
  expect((await probe(wallet)).likelyCause).toBe("A")
  expect((await probe({ ...wallet, status: "Error" })).likelyCause).toBe("unknown")
})

test("other platforms skip Windows inventory", async () => {
  let calls = 0
  const report = await runUsbDiagnostic("test", "unavailable", {
    platform: "darwin", list: () => false, query: async () => { calls++; return "" },
  })
  expect(report.windows).toBeUndefined()
  expect(calls).toBe(0)
})

// Exercise the real PnP filter with a composite parent first, plus a HID
// sibling and an unrelated failed USB node. No hardware or registry access.
const shell = Bun.which(process.platform === "win32" ? "powershell.exe" : "pwsh")
test.skipIf(!shell)("PowerShell selects MI_00 and fails closed on a broken inventory", () => {
  const fixture = String.raw`
function Get-PnpDevice {
  param([switch]$PresentOnly)
  if (!$PresentOnly) { throw 'must exclude historical nodes' }
  [pscustomobject]@{ InstanceId='USB\VID_2B24&PID_0002\privateSerial'; Status='OK' }
  [pscustomobject]@{ InstanceId='USB\VID_2B24&PID_0002&MI_01\sibling'; Status='OK' }
  [pscustomobject]@{ InstanceId='USB\VID_2B24&PID_0002&MI_00\wallet'; Status='OK' }
  [pscustomobject]@{ InstanceId='USB\VID_0000&PID_0000\unknown'; Status='Error' }
}
function Get-PnpDeviceProperty {
  param($InstanceId, $KeyName)
  if ($InstanceId -notlike '*MI_00*') { throw 'wrong interface' }
  [pscustomobject]@{ Data='WinUSB' }
}
function Get-Item { throw 'registry unavailable' }
`
  const run = (prefix: string) => Bun.spawnSync([shell!, "-NoProfile", "-NonInteractive", "-Command", prefix + WINDOWS_USB_INVENTORY])
  const ok = run(fixture)
  expect(ok.exitCode).toBe(0)
  expect(ok.stdout.toString()).not.toContain("privateSerial")
  expect(JSON.parse(ok.stdout.toString())).toMatchObject({
    walletInterfaces: 1, legacyPresent: false, boundService: "WinUSB", status: "OK", usbProblemCount: 1, osvc: null,
  })
  expect(run("function Get-PnpDevice { Write-Error 'failed' }\n").exitCode).not.toBe(0)
}, 15000)
