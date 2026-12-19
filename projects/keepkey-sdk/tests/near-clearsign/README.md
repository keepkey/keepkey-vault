# NEAR 1Click ClearSign screen test

Replay a fixed public **transparent ZEC → ETH on Ethereum** order over USB. The device button works on the verified deposit screen. The test cancels automatically at the following Zcash output. It makes no quote or status requests. It never supplies the required transaction input, constructs a signed transaction, or broadcasts anything.

## Run on a KeepKey

Use a test KeepKey with **NearSwapOrder capability 38** and **Zcash NU8** support. Firmware version alone does not establish support. This test needs Bun and the adjacent `projects/keepkey-vault` checkout with its dependencies installed. It reuses Vault's signed order fixture, verifier, encoder and USB adapter. No extra SDK dependencies are needed.

1. Unlock one test KeepKey in Desktop. Quit Desktop completely to release USB. Leave the KeepKey connected.
2. On macOS, double-click **Test NEAR ClearSign.command** in this directory. Alternatively, run `npm run test:near-clearsign:hardware` from `projects/keepkey-sdk`.
3. Check the fixture details in Terminal. Type `RUN` to start. The runner never asks for a PIN, passphrase or recovery words.
4. Use the device button to advance through the two external address warnings and the Zcash summary. **Only this fixed test** uses the public fixture's payout and refund addresses. Never fund the example or treat those warnings as expected for a real payment to your wallet.
5. **Compare the device with the last image below.** Check **NEAR 1CLICK**, **Verified deposit**, the exact amount and the full Zcash address. If everything matches, press the KeepKey button once to finish. A regular Zcash Output screen may flash briefly while the test cancels. No further button press is needed.
6. If you see only a basic Zcash output, or any detail differs, press Ctrl+C in Terminal. The runner also requests cancellation after three minutes waiting on a button. Wait for the result before reopening Vault.

## Reference screens

Captured on a disposable 7.17.0 NU8 alpha emulator. Pagination may vary by firmware.

| Step | Device display |
| --- | --- |
| 1 · Public ETH payout | ![Payout warning](screens/01-1714.png) |
| 2 · Public Zcash refund | ![Refund warning](screens/02-1714.png) |
| 3 · Zcash summary | ![Fee and input count](screens/03-1300.png) |
| 4 · Zcash summary | ![Output count](screens/04-1300.png) |
| **5 · Check and press once** | ![NEAR 1CLICK verified deposit](screens/05-1310.png) |

## What this checks

The SDK's standard REST path cannot preload a Zcash swap order. This opt-in test uses the main USB interface directly and runs separately from the SDK device sweep. It checks the historical signature at the fixture's capture time without changing the system clock or live signing policy. It omits wallet ownership paths. The device treats both addresses as external and verifies the deposit against the signed order.

The wire sequence is GetFeatures → NearSwapOrder (1714) → ZcashSignPCZT (1300) → ZcashTransparentOutput (1310) → Cancel (20). The test enables the button on the deposit screen. It then requires a second output prompt and sends Cancel without enabling that last prompt. An immediate request for a transaction input fails the test. Normal USB cannot read the screen text, so the visual check is yours. A pass records the expected prompt sequence and confirmed cancellation. Passing this test covers the device review path. Desktop routing, account ownership, quote freshness, signing and settlement require separate checks.

For an offline check with no USB device, run `npm run test:near-clearsign:offline` from `projects/keepkey-sdk`.
