# Handoff: open PRs + Audit v10 fixes on develop, 2026-12-06

Develop is the build to test. It holds everything below, on top of v1.7.6 (develop 0ea136c43) and #791.

## 1. What landed on develop

Six contributor PRs, merged on develop (GitHub shows them merged):

| PR | What | Note |
| --- | --- | --- |
| #789 | Firmware "Unknown" model is treated as not set (REST features + device report) | |
| #782 | Receive added to the sidebar chain right-click menu | |
| #783 | An unanswered pairing prompt expires after 2 minutes (was 10) | Broke `window-approval-focus` (timer found by 600000); fixed in ec03b282e |
| #788 | Red "Transaction failed" toast when a watched tx fails on chain | Only watched txs, once per tx per run |
| #777 | API spec routes match the server; 6 dead routes removed | |
| #775 | Monero switch and node-settings errors translated | |

Audit v10 (Highlander's bucket), branches `fix/audit10-swaps` and `fix/audit10-auth`:

| Finding | Fix |
| --- | --- |
| V10-1 | NEAR Intents UTXO deposit check reads `amount` (BigInt) and must match the quote exactly. A MAX swap the fee leaves short is refused before signing ("enter a smaller amount"), instead of a 1Click refund. |
| V10-2 + V9-4 | A Relay route from any source other than EVM or Solana is refused (nothing binds its deposit); another route is picked. Pioneer only offers Relay from EVM and Solana today. |
| V10-4 | Relay reserves gas for every approve (reset + approve), computed before the native-balance check. |
| V10-12 | Relay ERC-20 via a spender with no EVM service or unreadable decimals is refused instead of skipping the approve. |
| (found) | Relay ERC-20 with too little token balance is refused instead of signing a swap that reverts. |
| H12 | Pairing prompt: Enter no longer connects, nothing is auto-focused (click Connect, or Tab then press), a website Origin is labelled with a warning. The window still comes to the front (owner 12-06, restored in 8f31a2b52). |
| V10-5 | Seed verify on 7.14.2 with auto-lock under 1 h raises it to 2 h first and restores the user's value afterwards (one press each). The 1 h default is left alone. |
| S4 | A certified-contact proof the KeepKey rejects no longer aborts a native send; it continues uncertified, like EVM. |
| V10-8 | Certificates saved by 1.7.4 (no device id) show "certify contacts again" in the Address Book. |

Declined (owner decisions already on record): V10-3 (pairings never expire, 12-01), S8 / V10-9 (WalletConnect always on, 11-26), F9-3 (passkeys on a locked device: keep and document).

## 2. Tested

- Local: full `make test-unit` green on the merged tree except `nu7-release-assets` (needs the emulator dylib, which CI has); `make test-i18n` green.
- CI: run 47718916804 on 1c2cc4282 green on every job (macOS arm64/x64, Linux, Windows unsigned, Intel smoke); develop run 47726658717 green.
- Real KeepKey, firmware 7.14.2, macOS dev build: **seed verify (V10-5) passed** with a short auto-lock; the device asked to raise it before the dry run and restore it after.

## 3. Windows test (this handoff's main ask)

Build: the `ci-windows-unsigned` artifact from the develop CI run for the commit that adds this file (Actions → Build KeepKey Vault → branch develop → newest run). Unsigned, so SmartScreen will warn.

Use a test KeepKey on 7.14.2. Check, in order:

1. **Seed verify, short auto-lock:** set auto-lock to 1 minute, run Verify Seed (12 or 24 words). Expect a press to raise auto-lock, all words accepted past the 1 minute mark, then a press to restore. Settings shows the original value afterwards. Repeat at the 1 h default: no extra presses.
2. **Pairing prompt (H12 + #783):** turn on the Local API, start a pairing from a browser page (any site) and from an app.
   - Desktop comes to the front.
   - Enter does nothing; Esc declines; only a click on Connect connects.
   - A browser request reads "Request from the website …" with the warning row.
   - An unanswered prompt disappears after 2 minutes and the app gets "Pairing request timed out".
3. **Sidebar Receive (#782):** right-click a chain (or Shift+F10): Receive opens the Receive view; Show on KeepKey works.
4. **Failed tx toast (#788):** only if a failed tx is at hand.
5. **Windows scaling:** 125% and 150% display scaling, small window: the connect flow, PIN card and pairing prompt fit (never tested before 1.7.6 shipped).
6. **Recovery past 10 minutes:** a 12-word restore taking over 10 minutes completes (fixed in 1.7.6; re-check on this build).

Report: per item pass/fail, a screenshot for any fail, and `%APPDATA%` backend log lines around it.

## 4. Open, needs the owner

- **S3, Passkeys on Windows:** Windows hides FIDO HID devices from normal apps, so the Passkeys tab is forced off on win32. Either build a webauthn.dll path or accept it is off on Windows for now (the "never one platform" rule says that is a bug).
- **Close PRs** (closing is blocked for agents): #781 (landed as bea33b7c6 + afaf147d2), #753 / #754 (Hive, changes requested, out of release).
- **#784** (draft, unified device state): conflicts with develop; its PIN fixes already landed via #781/#791 and its pre-ready screen overlaps the connect flow (#785/#791). Decide: rebase what is still new, or close.
- **#786** (draft, Solana version 1 transactions): CI green, mergeable; stays draft until a v1 tx is signed through the app on a device or emulator.
- **Emulator build gate:** a fresh checkout cannot `make dev` until `make refresh-alpha-emulator` runs (bundled emulator must equal the live fork-alpha head). Owner rule: firmware never blocks Vault; the gate should fall back to the last certified artifact.
- **Firmware, next 7.17 RC:** F9-1 (Hive account_update screen should say every authority is replaced), F9-2 (measure stack depth).
- Audit v10 items assigned to Vlad (15) and louzoshi (17) are theirs.

## 5. Where things are

- Integration worktree (develop head): `/Users/highlander/keepkey-toolchain/vault-pr-review-20261206` (branch `integration/pr-review-20261206`, pushed to keepkey). Its `emulator-bundle/manifest.json` is locally refreshed and must not be committed.
- Audit worktrees: `/Users/highlander/keepkey-toolchain/audit10-swaps`, `/Users/highlander/keepkey-toolchain/audit10-auth`.
- New tests: `projects/keepkey-vault/__tests__/audit10-swaps.test.ts`; additions in `recovery-autolock.test.ts`, `pairing-approval-ui.test.ts`, `addressbook-clearsign.test.ts`, `native-contact-proof.test.ts`, `rest-pair-cancel.test.ts`.
- Next release: cut 1.7.7 from develop after the Windows pass (pre-release, never Latest; keepkey-vault-release skill).
