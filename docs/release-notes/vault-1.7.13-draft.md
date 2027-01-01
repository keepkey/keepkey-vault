# KeepKey Desktop 1.7.13 prerelease

This build is for testing. Stable users can stay on 1.7.10. It replaces the 1.7.12 prerelease. Use the DMG for your Mac below. The update archives are for the updater.

## Platforms

- macOS 13 or later on Apple Silicon (`arm64`) and Intel (`x86_64`)
- Windows x64, starting at Windows 10 build 17763, with a single Setup EXE
- Linux x64, targeting glibc 2.35, with AppImage and Debian installers

These are build targets. Testing the public downloads is the next step before a stable release. Report your OS, version, installer filename and the step that failed. Keep wallet information and device identifiers private.

## Changes since 1.7.10

This maintenance update keeps the familiar interface. It also removes unused website images from the package while retaining the Osmosis transaction codec.

## New since 1.7.12

- Setup, recovery and Verify Seed no longer stop after 5 minutes while the KeepKey waits for your button press or your next letter.
- On macOS, Desktop keeps looking for a KeepKey that briefly lost its USB connection. You no longer have to replug it a second time.
- **Verify Seed** works when the KeepKey was showing its screensaver. On firmware 7.14.2 the letters disappeared after a second and the check could not continue. If your KeepKey locks itself sooner than after 1 hour, it first asks to change that to 1 hour, so it stays awake during the check. The new time stays; you can change it back in Settings.

## Review transactions

- Pressing Enter with **Reject** selected now rejects the request. Opening transaction details leaves the decision with you.
- CoW orders show the total including a separate sell-token fee. Approval reviews distinguish an increase from a spending limit and show funds sent with a contract call.
- Safe uses the Queue Service for pending transactions, proposals, confirmations and original message details.

## Switch devices and choose recipients

- Switching KeepKeys clears the previous device’s draft and prevents late refreshes from bringing back its balances.
- On Bitcoin-only firmware, Add Address offers Bitcoin only. The address book explains how to save a recipient and where to find your own receiving address. If the book cannot load, you can retry.
- Send distinguishes addresses on another known KeepKey from addresses saved as yours. Swap-specific address checks stay in Swap.
- On macOS, an error while saving a new emulator key now explains how to check Keychain access and omits the key from the error.

## Send funds

- EVM transfers account for the current network fee floor and the gas needed by contract recipients. Max checks the actual amount left after gas.
- TRC-20 transfers count the simulated energy penalty once, avoiding incorrect insufficient-balance warnings.
- Zcash receipts and Activity now open the same block explorer.

## Monero preview

Desktop pauses the Monero preview while we prepare signed KeepKey firmware with XMR support. The app no longer includes the Monero wallet tools. Existing settings, local wallet data and pending transaction records stay on disk. You cannot view or send XMR in this version. If a previous send has an unknown outcome, check its status before attempting another payment.

On Windows, Setup removes the old bundled Monero tools during an upgrade. If Microsoft Defender quarantined a file, leave it in quarantine. When contacting support, include the app version, detection name and filename. Exclude wallet data and recovery words.
