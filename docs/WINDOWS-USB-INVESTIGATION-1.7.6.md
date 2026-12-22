# KeepKey Vault 1.7.6 Windows USB investigation

12 December 2026 · Windows x64 10.0.26300 report · source review and simulated failures on macOS

## What this ticket establishes

At 14:06:54 UTC Vault took a libusb snapshot and then ran PowerShell. Neither returned a KeepKey match. No PnP status or driver was measured for a device. The printed “none” is a placeholder. The report contains no connection timeline, chime observation, device screen state or evidence of a driver conflict.

The fixed registry key ends in 2B24 0002 0100 (vendor, product, revision). According to [Microsoft's USB registry reference](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-device-specific-registry-settings), 01 21 records a successful OS string descriptor response with vendor code 0x21. This matches '!' in keepkey-firmware/include/keepkey/board/winusb.h and the IDs in lib/board/usb.c at firmware 296aa1e2. The key is shared across matching devices. It cannot identify this unit, date the response, establish current presence, or verify a WinUSB binding. The negative 00 00 cache hypothesis has no support here.

The November 9 ticket in HANDOFF-support-tickets-2026-11-11.md had the same negative snapshots on 1.6.1 with 00 00. Grouping by “not-present” mixes different evidence. Two reports cannot establish frequency, a build regression or a common hardware fault. The June WINDOWS-USB-AUDIT.md assumption that a chime proves successful identification is unsafe. [Microsoft documents enumeration failures](https://learn.microsoft.com/windows-hardware/drivers/usbcon/case-study--troubleshooting-an-unknown-usb-device-by-using-etw-and-netmon) that create an unknown USB node without the vendor ID.

## First discriminating test

Observe Device Manager before and after connecting **only** the KeepKey. Record whether its display powers on, what it shows, whether a new node stays or vanishes, and any Windows problem code. Wait 25 seconds and run Vault diagnostics again with the device still attached. Never collect recovery words, PINs, serials or full device paths.

| Observation | Next test |
| --- | --- |
| No change | Use a known data cable verified with another device and a direct port. Change one variable at a time. Repeat on a second computer. A lit screen proves power only. |
| Unknown USB node appears and vanishes with the KeepKey | Investigate reset or descriptor failure first. Repeat cable, port and host controls. A pre-existing unknown node is insufficient evidence. |
| 2B24 appears briefly | Compare normal connection and post-reboot behavior. Capture timing relative to Vault startup and detach events. |
| PID 0002 parent only or MI_00 has a problem | Inspect the wallet function's problem code and installation history locally. Parent usbccgp and sibling HID services can be normal. PID 0001 follows legacy HID handling. |
| Stable MI_00 WinUSB, Vault still searching | Close competing wallet apps and WebUSB tabs. Compare a full Vault exit and restart with the device left attached against plugging in after 30 seconds idle. Check list, WebUSB discovery and pairing separately. |

Do not delete drivers, edit usbflags, reset the wallet or flash firmware on this evidence.

### Optional read-only support capture

Run in Windows PowerShell with KeepKey unplugged. Connect at the prompt and leave it connected. This samples present devices, reports USB problem counts even without a recognized vendor ID, and omits instance paths. Counts are system-wide. Sampling can miss short transitions. A query failure ends the capture with a fixed message. Reviewed on macOS, pending Windows execution.

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $started = $false
  $clock = [Diagnostics.Stopwatch]::StartNew()
  try {
    do {
      $nodes = @(Get-PnpDevice -PresentOnly)
      if (!$nodes.Count) { throw 'Empty PnP inventory' }
      $bad = @($nodes | Where-Object { $_.InstanceId -like 'USB\*' -and $_.Status -ne 'OK' })
      $kk = @($nodes | Where-Object { $_.InstanceId -like 'USB\VID_2B24&PID_*' })
      "ms=$($clock.ElapsedMilliseconds) USB_non_OK=$($bad.Count) KeepKey_nodes=$($kk.Count)"
      foreach ($node in $kk) {
        if ($node.InstanceId -match '^USB\\VID_2B24&PID_([0-9A-F]{4})(&MI_[0-9A-F]{2})?\\') {
          $role = $Matches[1] + $Matches[2]
          $svc = 'unknown'
          try {
            $value = (Get-PnpDeviceProperty -InstanceId $node.InstanceId -KeyName DEVPKEY_Device_Service).Data
            if ($value -match '^[A-Za-z0-9_.-]+$') { $svc = $value }
          } catch {}
          "  $role status=$($node.Status) problem=$($node.ConfigManagerErrorCode) service=$svc"
        }
      }
      if (!$started) {
        $started = $true
        'Connect KeepKey now'
        $clock.Restart()
      }
      Start-Sleep -Milliseconds 1000
    } while ($clock.Elapsed.TotalSeconds -lt 30)
  } catch { 'PnP inventory failed. Presence unknown.' }
}
```

## Failure paths verified in the release

Source locations below are relative to projects/keepkey-vault at v1.7.6. Bun replay used the tagged windows-usb-probe.ts with simulated platform, list and PowerShell output. It tests report decisions, not Windows itself.

| Simulated input with 01 21 | Observed report | Problem |
| --- | --- | --- |
| Empty list, no matching node | not-present | Same as ticket. Cannot distinguish no connection from failed identification. |
| List throws, no matching node | not-present | Enumeration exception becomes false. |
| Empty list, first service usbccgp or HidUsb | C in both runs | Recommends driver removal without checking MI_00. |
| Empty list, first service WinUSB | A | Claims an open failure without attempting an open. |
| Vendor listed, service libusbK | detected | Bypasses driver checks and claims reachability without pairing. |

1. **Probe reliability.** src/bun/windows-usb-probe.ts suppresses PowerShell errors globally. A failed Get-PnpDevice that continues to JSON output can look identical to a successful empty match. A process failure instead becomes unknown, yet the report still prints PnP “no”. Select-Object -First 1 loses interface and multi-device context. Query all present nodes with terminating errors, keep optional property failures separate, and report independent yes/no/unknown values. Use fixed error codes to avoid copying raw stderr. Match PID and interface before interpreting service. Remove driver deletion advice.
2. **Missed attach window.** Installed usb 2.17.0 src/hotplug/windows.cc uses USB device interface notifications. dist/usb/index.js schedules a device-list comparison after 500 ms. If the list still lacks the device and there is no further notification, no attach reaches Vault. src/bun/engine-controller.ts lines 579–653 and 1314–1333 already poll on Windows at startup and after recognized attach for 12 ticks at 1.5 s. An active timer does not reset on another attach. A late plug can therefore receive little or no coverage. This is a plausible race requiring a Windows trace. It cannot explain a continuously absent PnP node.
3. **Listed but inaccessible.** In a separate Bun test a synthetic 2B24:0002 device threw LIBUSB_ERROR_ACCESS from open(). Installed usb 2.17.0 webusb.requestDevice returned NotFoundError “No device selected.” dist/webusb/webusb-device.js initialize opens and reads descriptors. dist/webusb/index.js getWebDevice discards creation exceptions. The pinned hdwallet 4b77959a nodewebusb adapter uses requestDevice. Vault lines 1371–1390 record bus visibility separately but swallow discovery errors. If HID also misses, lines 1127–1159 can leave Windows disconnected without the claimed-device retry. This explains a different ticket pattern where libusb reports yes.

## Engineering order and acceptance checks

1. Correct diagnostic semantics first. Test failed queries, unknown USB deltas, parent/child permutations, legacy HID, two devices, list failures and absence of serials in copied reports. Repeat list samples around the PnP snapshot. Keep diagnostics read-only.
2. Instrument elapsed times for notification, list, adapter discovery, claim and first features read. Preserve sanitized failure categories at the USB wrapper. Avoid a second diagnostic open that could contend with pairing.
3. Test a low-frequency list-only check while disconnected on Windows, with a fresh bounded discovery window on a new arrival. Serialize scans and suspend during pairing, update, recovery, verification and wipe. Verify idle CPU and no repeated wallet prompts before shipping.
4. On Windows 10 and 11 including the reported build, compare cold start, attach at 16 s and 30 s, hub versus direct, competing app release, suspend/resume and device reboot. Record time to first features or first failed stage over repeated trials. Include a known-good wallet and cable as controls. Require recovery without restarting Vault when the interface becomes usable. Investigate firmware timing only with correlated device-side evidence.

## Windows handoff after hardening

The develop changes add two libusb samples around the PnP query, an MI_00 driver check, a sanitized last discovery result and Windows idle discovery. After the bounded startup or attach window, a disconnected engine checks the list every 5 seconds and retries a continuously listed wallet every 30 seconds. The USB library can still hide an open error. Treat listed-only as a stage, not proof of contention.

From projects/keepkey-vault on a prepared Windows checkout, run `bun test __tests__/windows-usb-probe.test.ts __tests__/device-timeout-recovery.test.ts __tests__/platform-policy.test.ts`. Confirm the PowerShell fixture runs without skipping. Then exercise the hardware matrix above. Start with an unplugged wallet, wait 30 seconds, connect directly, and compare with launching already connected. Capture the new report during a failure and after recovery. Confirm no spurious prompts during an active session and no driver removal advice for a composite parent.
