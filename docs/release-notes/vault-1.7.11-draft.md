# KeepKey Desktop 1.7.11

This maintenance update keeps the familiar interface and improves transaction review, device switching and sending.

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

## Windows

We are investigating a report that Microsoft Defender quarantined the bundled Monero wallet RPC. This update keeps the existing Monero tools. If Defender flags a file, leave it in quarantine. When contacting support, include the app version, detection name and filename. Exclude wallet data and recovery words.
