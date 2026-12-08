# Windows test: KeepKey Desktop develop (1.7.7 candidate), 2026-12-08

Not a release. Do not publish, tag, sign, commit or change code. Report back; fixes are made on the Mac side.

## Builds
- **Desktop:** the `ci-windows-unsigned` artifact from the newest successful "Build KeepKey Vault" run on
  keepkey/keepkey-vault `develop` that contains commit `c012bb155`. Check it against the run's SHA256SUMS and record the
  run URL. Do not build locally. SmartScreen warns (unsigned) and the app still says 1.7.6: both expected.
- **Extension** (tests 5 and 7): keepkey/keepkey-client `develop` at `e3e8d2b` or later. `make install` then
  `make build`, load `dist/` unpacked in Chrome. If `make` is unavailable, stop and say so.

## Rules
- A person presses the device buttons and types the PIN and words. Never ask for, type or record them.
- Test seed only, firmware 7.14.2. No sends unless the owner says so for that send.
- Only one computer can have the KeepKey. Check it is plugged into the Windows PC before reporting "not detected".
- "NOT RUN" is a valid result. Report what you saw, not what you expect.

## Tests
1. **Verify Seed, auto-lock 1 min** (failed before). Settings > Security > Protection and privacy > Verify Seed.
   Run once quickly and once taking over a minute. Pass: a result or clear failure, the button frees up, no second
   verify starts, auto-lock still reads 1 min. 7.14.2 may abort the slow run: fine if Desktop recovers cleanly.
2. **Verify Seed, auto-lock 1 h.** Pass: "Seed verified", nothing restarts.
3. **Pairing prompt at 150% scaling, smallest window**, then 125% and normal. Pass: Decline and Connect visible
   without scrolling.
4. **Pairing keys.** Enter does not approve; Esc declines.
5. **Extension pairing decline.** Pass: no new prompt by itself for 5 minutes; Connect in the extension asks again.
6. **Reinstall official firmware** (new). Hold the button while plugging in. On "Your KeepKey is in bootloader mode"
   open **Advanced > Reinstall official firmware**.
   - **Cancel** returns without flashing.
   - Install on a device already on official 7.14.2: expected to keep wallet, PIN and label. In bootloader mode
     Desktop may still show a red "may erase" warning because it cannot identify the installed firmware. Record the
     exact text. Have the recovery phrase before confirming.
   - After replug it should reach "update done" and not return to the install page. Record any hang: on the Mac,
     Desktop once gave up reconnecting after about 2 minutes.
7. **USB diagnostic** only if the KeepKey is plugged into this PC and not detected: copy the report.

## Return
PASS / FAIL / NOT RUN per test, a screenshot, and for any failure `vault-backend.log` from just before the action to
just after (UTC). Send the log for test 1 even on PASS: the original cause was never established.

## Known, do not report as new
No PIN lockout countdown (the firmware does not send one); balances not refreshing after a replug.
