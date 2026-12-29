# Desktop 1.7.11 release review

28 December 2026 · [Pull requests](https://github.com/keepkey/keepkey-vault/pulls) · [Issues](https://github.com/keepkey/keepkey-vault/issues)

**Keep the current interface for the release candidate.** The highest priority is the signing shortcut. On an ordinary transfer, Enter on the focused Reject button used to run the approval callback. The next deadline is Safe's [19 January 2027 service shutdown](https://safe.global/blog/new-queue-service-multichain-by-default). Qualify the migration before that date.

Use `release/1.7.11` for the patch. It starts at `bc5d28a90` on `fix/release-tron-safe-20261228`, before the refresh. The public develop snapshot reviewed was [f5ec03eec](https://github.com/keepkey/keepkey-vault/commit/f5ec03eec1d5c3acff16d5b4ed7edb8c0cdd0863). Local `develop` at `f9c6bfc61` includes #829 for the planned 1.8.0 work. Avoid merging that branch into the patch. See the [draft release notes](../../release-notes/vault-1.7.11-draft.md).

**Publishing is a separate decision.** Pushing `release/1.7.11` starts [the platform build workflow](../../../.github/workflows/build.yml). The release job derives `v1.7.11` from the branch and can create a draft. A green draft job does not establish that the Windows installer has been signed or tested. Record the exact commit, platform, build ID, artifact hashes and test results before promoting any build.

## Decisions on all seven open items

| Item | Decision | Reason and verification |
| --- | --- | --- |
| [#824 · Safe](https://github.com/keepkey/keepkey-vault/issues/824) | Include and qualify with Safe | Migrated pending transactions in both readers, proposal sharing, co-signatures and original-message lookup. Keep owner discovery on the Transaction Service. See `611fa4a14` and `5e08546c1`. |
| [#830 · TRC-20](https://github.com/keepkey/keepkey-vault/issues/830) | Include | Counting the penalty twice refused affordable transfers. The builder now uses the simulated total once. See `1c262c9c0`. |
| [#831 · EVM fee floor](https://github.com/keepkey/keepkey-vault/pull/831) | Already included locally | Head `b10293700` and correction `258139e42` distinguish the live minimum from a higher suggested price. Check Base, Optimism and Arbitrum, including fractional gwei. |
| [#832 · Contract recipients](https://github.com/keepkey/keepkey-vault/pull/832) | Already included locally | Head `d68315804` and correction `05355422a` size gas for recipients that execute code and check the net Max payment after reserving gas. Avoid applying the original PRs again. |
| [#829 · Redesign](https://github.com/keepkey/keepkey-vault/pull/829) | Keep separate | Head `80054dda5` touches 256 files and changes transaction review, saved dashboards, address reads and application graphics. Only fixes needed by the existing interface are included here. |
| [#821 · ZEC explorer](https://github.com/keepkey/keepkey-vault/pull/821) | Include consistent routing, hold provider change | Head `ebc7a2960` changes templates but the transparent receipt used different catalog data. `39f897344` aligns the receipt, catalog, activity and public transaction links on Blockchair. ZecBlock was checked with synthetic URLs only. Approve provider, availability and privacy separately. |
| [#815 · Bitpont](https://github.com/keepkey/keepkey-vault/issues/815) | Defer listing | A vendor requested a quote shortcut. The report covers simulated discovery only. Review the [Explore](https://docs.keepkey.com/docs/desktop/explore) listing, fees, destination ownership, pairing, cancellation and hardware behavior before adding a link. |

## Reproduced release problems

- **Keyboard decision** · `881f3e163`. A bubbling Enter on Reject was intercepted as approval. The mounted component now leaves buttons, links and text entry to their own controls. The ordinary shortcut ignores repeated, modified, composing and already handled keys. Guarded requests still refuse Enter on Continue. The fixture recorded one callback for approval before the change, then zero approvals and one rejection after it. The fixture stops at the UI decision.
- **Amounts and permissions** · `d5c9c5e93` and `5655def99`. A CoW order selling 100 units plus a separate 1-unit fee can debit 101. Show that total, distinguish allowance increases from final caps, retain each item of a mixed Permit2 batch, and show native payments attached to contract calls. The correction changes the review text, leaving transaction inputs intact.
- **Wallet switch** · `dd19633a6`. A first wallet's response could repopulate balances after a second device connected, while the prior token page stayed open. Retire the old request, menu, asset, activity, swap and report views on a reset. A reconciliation triggered by the bulk read itself keeps that read. The dashboard also masks pending swap amounts in private mode and drops token and balance debug dumps.
- **TRON resources** · [The simulation reference](https://developers.tron.network/reference/triggerconstantcontract) describes the penalty as a component of the total. In the fixture, 64,285 energy includes 49,635 penalty. At 100 sun per unit and with bandwidth available, the estimate is 6.4285 TRX. The 20% reserve is 7.7142 TRX. A wallet with 10 TRX builds, 7,714,199 sun fails, and an invalid simulation falls back to the [fee limit](https://developers.tron.network/docs/set-feelimit). Actual network costs vary.
- **Dependency consistency** · `9e169b5ce` and `54ff22e04`. Vault's Bun installation missed HDWallet's existing Hyperliquid patch and resolved an incompatible Base58 API for HDWallet. A 7.14.1 approval failed, and a string Solana mint and owner serialized differently from their raw bytes. The frozen install now applies the same patch and resolves the declared decoder for all three HDWallet paths. The app's own decoder is unchanged. Re-test the installed dependencies and the packaged backend independently because the backend also resolves linked Yarn builds. These findings were reproduced on the Bun path. Exposure in a specific shipped installer is unconfirmed.

## Backports onto the current interface

- `11c04b7ab` and `99fbc7954` keep provider verification in Swap. A regular Send no longer offers to check a recipient with the swap provider. Watch-only Activity keeps the transaction and failure details without presenting a provider review.
- `e60b450c8` uses the connected device and firmware variant in the address book and Send. The five conflicts were resolved in the existing Add Address, address book, Dashboard, Asset and Send screens. The patch retains the current layout and token controls. A known different KeepKey gets the transfer hint. Shared or uncertain ownership gets neutral wording. Account public keys cannot be selected as payment addresses.
- `8f2f3df40` makes the cancellation test use the transport's own copy of HDWallet core. `499381856` adds the Activity, network scope, device labels and recipient lookup regressions to `make test-unit`. When reconciling the release with the refreshed UI, keep its versions of the four backports and carry over the test coverage.

## Checks before release

1. **Run both keyboard paths in the native app.** With a synthetic review, Tab to Reject, Details and Continue. Enter on Reject must reject once. Details must expand without approving. Hold Enter, exercise IME composition and retry with an unknown contract. A guarded Continue must never be activated by Enter. Repeat on the redesigned screen only when qualifying that separate branch.
2. **Exercise a wallet switch.** Start a refresh with a token page open, switch test devices and deliver the first reply last. Check the overview, search, pending swaps and the Bitcoin-only view. No previous balance, address, draft or pending swap should return. Repeat a normal reconnect and receive refresh.
3. **Verify Safe interoperability.** Use a dedicated test Safe with no real assets and the integration's normal API configuration. Check discovery, pagination, queued entries, a different owner confirming, duplicate handling, and retrieval of a known message. Confirm the client preserves decimal strings, null addresses and chain, Safe, hash and owner checks. A failed write must prompt a refresh without a blind retry. Stop before execution. See the [migration guide](https://docs.safe.global/core-api/safe-queue-service-migration).
4. **Verify transaction review on hardware.** Compare both CoW amounts, allowance changes, mixed permission limits, attached value and recipient with the fixture. Exercise a below-floor quote, a valid custom fee below the suggestion, contract Max, a reverting recipient, TRC-20 energy and bandwidth, and a Solana mint with known display bytes. Cancel without broadcasting.
5. **Check the shipping artifact on Windows.** Use the [three-PC checks](#windows-monero-pause) with the signed offline installer. The [reported quarantine](https://github.com/keepkey/keepkey-vault/blob/d04e144e12ba5cc1fe43130b56344a0fb7b08cad/docs/handoffs/windows-compact-monero-20261227/defender.md) of `monero-wallet-rpc.exe` under `Trojan:Win32/Wacatac.A!ml` remains unresolved. Preserve quarantine and protection settings.
6. **Exercise the recipient paths on two test KeepKeys.** On Bitcoin-only firmware open Add Address from an empty book. Only Bitcoin should be available. Save a recipient, filter to zero results, clear the filter and simulate an unavailable book. Empty, filtered and unreadable states must be distinguishable. Retry should recover. Check that Receive and account keys are explained separately. Change devices with a draft open. The draft must clear. A known address on the other device should say “You’re sending between your KeepKeys.” A shared address, an unknown device or a vault must never get that claim. Switch back to standard firmware and check another network.
7. **Compare Send with Swap.** On ordinary Bitcoin Send, paste a valid third-party address and then one saved to the other test device. Check for both the absence of the provider action and the absence of a provider lookup. Try a quoted swap with a mismatched deposit address and confirm the swap still blocks. Review a failed swap on a watch-only device. Keep the receipt and failure visible.
8. **Check the release packages.** Run `make preflight` from a connected clean worktree. Verify the platform builds, the signed macOS update archives and manifests, notarized disk images, Windows signing, and Linux packages against the same commit. Test a clean install and a 1.7.10 upgrade using disposable profiles. Check that saved contacts, network mode and balance refresh still work. Stop on a mismatched hash, unexpected signing action, stale recipient, or Defender quarantine.

9. **Verify macOS emulator storage in an isolated login.** Deny the first Keychain write for an empty test emulator. The error should suggest checking Keychain access. The error, logs and support export must omit the key and command arguments. Allow a retry, save the test wallet, restart and check the same public address. A locked Keychain must leave existing storage intact. The unit test uses a stand-in for the Keychain utility. Use a disposable macOS login for the real check because changing `HOME` alone does not isolate the login Keychain. Carry this fix forward to the 1.8.0 branch.

## Windows Monero pause

1.7.11 defers XMR pending signed firmware. The [packaging policy](../../monero-release-packaging.md) applies to every public platform. The Windows installer keeps offline WebView2. Discard build results for earlier commits when qualifying this change. The [CI installation test](../../../projects/keepkey-vault/scripts/test-windows-monero-upgrade.ts) uses inert files for the previous layout. Real Windows checks still apply.

| PC | Check on the same signed installer |
| --- | --- |
| 1 · EV token | Follow the [Windows signing SOP](../../WINDOWS-BUILD-AND-SIGN.md) on the verified tag and matching draft. Independently download the result, verify SHA-256, publisher, timestamp and signature, install and relaunch. |
| 2 · upgrade | Quit 1.7.10 with a disposable profile. Leave any quarantined file alone. Install over it. Check the address book and preferences, including a previous XMR opt-in if available. Confirm pending records and node data remain untouched without opening or sharing them. |
| 3 · clean profile | Install with standard protections. Check launch, USB reconnect, Bitcoin-only address selection and device switching. Uninstall on the disposable profile. |

On each PC check after install and relaunch that `Resources\app` contains no `monero-cli.exe`, `monero-tools` or `monero-device` from Vault. Investigate unexpected files without deleting unrelated content. No Monero toggle, asset, send or receive flow should appear, and Vault must start no XMR process. Record the installer byte count and hash, Windows build, Defender versions, protection state and any detection. Run the SOP's Smart App Control check on a PC already in enforcement mode. Stop on a warning, a leftover executable or a signature mismatch. Do not make a real transfer.

## Local reproduction

Use a clean worktree with the pinned submodules built. Run `make test-unit` at the repository root. The following commands in `projects/keepkey-vault` cover the most important paths for a focused rerun. Use an isolated test profile.

```sh
bun install --frozen-lockfile
bun test src/bun/emulator-keychain.test.ts
bun test --isolate __tests__/addressbook-local.test.ts __tests__/addressbook-own-utxo-labels.test.ts __tests__/add-address-dialog.test.ts src/bun/bitcoin-only-boundary.test.ts
bun test --isolate __tests__/send-form-safety.test.ts __tests__/send-form-self-send-match.test.ts __tests__/activity-panel-i18n.test.ts __tests__/near-deposit-identity.test.ts
bun test --isolate __tests__/signing-review-ui.test.ts __tests__/approval-summary-review.test.ts __tests__/dashboard-balance-ui.test.ts
bun test --isolate __tests__/evm-base-fee-floor.test.ts __tests__/evm-recipient-gas.test.ts __tests__/evm-max-send.test.ts __tests__/tron-token-send-gates.test.ts
bun test --isolate src/bun/safe-transaction-service.test.ts src/bun/safe-multisig.test.ts __tests__/safe-message-original.test.ts
bun test --isolate src/bun/typed-data-sign.test.ts __tests__/solana-hdwallet-contract.test.ts __tests__/send-form-zcash-explorer.test.tsx src/mainview/lib/activity-explorer.test.ts
node node_modules/typescript/bin/tsc --noEmit
bun scripts/check-i18n.ts
node node_modules/vite/bin/vite.js build
bun scripts/bundle-backend.ts
```

The standalone swap support checks used to exit the entire Bun runner with status 0 even when an earlier test failed. A deliberate failure in a temporary fixture reproduced the false success. The script now throws on failed checks and lets Bun report the final status. `make test-unit` also runs the Safe Queue Service and activity explorer tests. When running a selection, compare the files reported by Bun with the list requested.

Use one copy of Google Protobuf for the app's installed packages. Manually linking two independently installed module trees in local tests yielded four false failures on scripted device responses. A frozen install with the normal dependency layout resolved the three 7.16 failures. The separate Hyperliquid failure required the pinned compatibility patch.

The large JavaScript entry chunk and existing untranslated keys remain cleanup work. Localization checks enforce the current baseline. They cannot replace a native-language review. The script fixtures for Windows signing, Monero metadata and macOS updates use test data and mocked publication. No live wallet, signing hardware, Windows installer, external post or broadcast was used for local verification.
