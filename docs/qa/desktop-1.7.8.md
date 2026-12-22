# KeepKey Desktop 1.7.8 · final QA

This candidate is for testing on `release/1.7.8`. Publishing a tag, signing installers and release approval are separate steps. Use disposable profiles and public fixtures. Never enter a customer's recovery words, PIN or passphrase. Keep broadcasting disabled. Do not flash unsigned firmware over a populated device.

## Reproduce the candidate

Record the complete Vault commit, host OS and CPU, device transport, firmware, bootloader and exact binary digest for every run. Record the observed screen order and the first divergence. Distinguish simulator evidence, packaged app tests and physical tests.

- Vault pins [HDWallet `914e7cc2ccf4031e662b09e9806df331a2e788e2`](https://github.com/keepkey/hdwallet/commit/914e7cc2ccf4031e662b09e9806df331a2e788e2) on `fix/vault-witness-parents-717`. Vault and standalone HDWallet both pin [device-protocol `339fb9cf49374f5ce138b0cde9faa13f4224ca5a`](https://github.com/keepkey/device-protocol/commit/339fb9cf49374f5ce138b0cde9faa13f4224ca5a), the 7.17 head of `keepkey/device-protocol:up/release-protocol`. Follow the [pinning SOP](../submodule-pinning-sop.md#device-protocol-keepkeydevice-protocol) while [PR #127](https://github.com/keepkey/device-protocol/pull/127) remains open.
- Verify the pins from a fresh checkout. Run `yarn install --frozen-lockfile` in `modules/hdwallet` on macOS or Linux. On Windows, stage the same protocol bindings built on Linux.
- Check standalone HDWallet, Vault and the packaged backend for capability 33 (unverified transaction confirmation), 36 (Solana two-step signing), 38 and 39 (NEAR order review), Solana messages 758–760 and NEAR order message 1714. Verify the new upstream capabilities 40 and 41 and confirm ordinary `GetAddress` requests omit optional field 6. In Desktop, capability 33 alone must leave the Solana lookup limit at eight accounts.
- Use the repository's [test workflow](../../.github/workflows/test.yml) for toolchain versions and the Electrobun devkit. Follow the [build workflow](../../.github/workflows/build.yml) for pinned sidecars and reviewed native helpers. Use the certified emulator selected by the checked-out manifest.
- After normal dependency installation and staging, run the commands below from the root. The SDK has its own lockfile and ethers version. Run its build and contracts in an isolated checkout because the build regenerates OpenAPI files.

```sh
git rev-parse HEAD
git submodule status modules/hdwallet modules/proto-tx-builder modules/device-protocol modules/electrobun
make preflight
(cd projects/keepkey-vault && bun test __tests__/device-protocol-install.test.ts __tests__/preflight-ci-status.test.ts)
node scripts/verify-certified-emulator.mjs
make test-unit
make test-solana
make test-zcash-cli
(cd projects/keepkey-vault && bun run typecheck && bun run i18n:check)
(cd projects/keepkey-sdk && npm ci --ignore-scripts && npm test && npm run test:solana-clearsign:offline && npm run test:near-clearsign:offline)
(cd projects/keepkey-vault && bun test __tests__/uniswap-runtime-envelope.test.ts)
(cd projects/keepkey-vault && bun test __tests__/swap-litecoin-funding.test.ts)
```

For the additional Apple Silicon development build, obtain the [pinned alpha library](https://github.com/BitHighlander/keepkey-firmware/actions/runs/49829860286/artifacts/17015282089) from firmware revision `007881311631db017218a6d706edf28bb30fb8d6`. Its SHA-256 must be `3d00049450e8f9d86cfc6e70cc55e74bc22f99c01209288264f44b11e76bd256`. Put it in `projects/keepkey-vault/emulator-bundle/alpha/libkkemu-macos-arm64.dylib`. Keep the normal emulator in place. From the app directory with the pinned devkit configured, run the following checks.

```sh
KEEPKEY_INCLUDE_ALPHA_EMULATOR=1 bun run build
APP="$PWD/_build/dev-macos-arm64/keepkey-vault-dev.app"
RES="$APP/Contents/Resources/app"
bun scripts/check-monero-bundle.ts "$RES" --require
bun scripts/smoke-packaged-pin.ts "$APP"
bun scripts/smoke-packaged-pin.ts "$APP" --alpha
KK_EMU_DYLIB="$RES/emulator/alpha/libkkemu-macos-arm64.dylib" \
  "$APP/Contents/MacOS/bun" "$RES/emulator/alpha/runner.js" --profile=fixtures
```

The alpha is optional and development-only. Check both PIN matrices after a deliberately incorrect attempt. Read all nine positions from the window each time. Verify unlock and clean exit. For BIP-85 check advance, cancellation and window close while a prompt is pending. Never capture child words in QA artifacts.

## Browser extension and Solana

Pair the test extension, choose the account and unlock before requesting a quote. Record the provider, route, supported firmware capabilities, input and output asset identities, signer index, payer, expiry and time remaining at review and completion. Use a local capture or mocked provider that cannot relay a transaction. Confirm the wallet and extension display the same amount and destination.

1. Exercise SOL to USDC and the reverse. For supported JupiterZ orders use `POST /solana/sign-transaction` with `raw_tx` containing the original base64 wire transaction. Keep the original message, recent blockhash, account order, and all signature slots intact.
2. Maker slot 0 pays the network fee. The wallet signs slot 1. Verify the signature against the exact original message. Compare slot 0 byte for byte on empty and pre-signed fixtures. Verify the simulated wallet delta excludes the maker's fee. An empty maker slot means the transaction is incomplete.
3. Expect two screens and one hold on the eligible alpha fixtures. Check both sides of the trade and the minimum received. Decline at each screen. Exercise changed account, amount, recipient, wire message, blockhash, timeout, duplicate submission and lost response. An expired route needs a fresh quote and fresh approval. Check settlement before a retry.
4. Separately exercise the two-step SOL transfer path with `GET /solana/two-step`, authenticated `POST /solana/two-step/prepare`, then `POST /solana/sign-transfer-two-step`. Preparation grants no approval. Refuse expired, replayed or cross-session review IDs. Check cancellation before completing the second step. The transfer review lifetime is independent of a provider's quote expiry.
5. For a multi-transaction swap, cancel between transactions and again during the second review. Inspect any completed first step independently. Record whether the browser extension correctly reports a partial result. Never classify a generic Solana route as verified solely because of the requesting site.

## Signing review and device coverage

| Area | Acceptance checks |
|---|---|
| NEAR 1Click | Keep the capability 37 ETH ↔ USDT Ethereum fixture. Compare the signed quote, network, asset, amount, deposit, recipient and deadline to all four screens. Reject wrong network, identity, amount, recipient, expired or altered evidence. |
| NEAR matched orders | Use a full alpha advertising capabilities 38 and 39 for ETH ↔ ZEC and ETH → LTC. For native ETH deposits, verify that NEAR 1CLICK (1714) appears before payment (58). Check the deposit, minimum payout, recipient, refund and gas. Reject a plain Send first, silent downgrade or repeated order. A device with only 38 should show Desktop-only review for these ETH deposits. The older ZEC preview assumes two output prompts. Verify screen content independently. |
| Swap receive address | Quote an LTC payout with a cached legacy address. Start on Native SegWit, then switch through Legacy, SegWit and Native SegWit. Check the L, M and ltc1q addresses, fresh quotes and matching BIP-44, 49 and 84 paths in review. Switch while derivation is pending and reject stale replies. For BTC, keep the selected account and offer Taproot only on supported accounts. A custom payout has no wallet path. An empty custom address must block quoting. |
| Opolis | Inspect each payroll, stake and approval fixture for USDC, DAI and USDT. Expect certified payroll only where supported. Preserve unverified stake warnings. A spender address and amount alone do not establish the spender's name. Keep test-root evidence separate. |
| History | Select a disposable profile. Every request must be counted by method and outcome. Only public fixtures get a complete screen replay. Decline historical prompts immediately. Record missing requests and incompatible signers as gaps. Stop on session change. Exclude account data and raw requests from reports. |
| LTC funding | Use a fixture where Native SegWit alone is short. Include Legacy, nested SegWit, Native SegWit and historical SegWit on the 44' branch. Compare the exact deposit, fee and 84' change in preview and on a full 7.17 emulator with broadcasting disabled. Check MAX with a tracked account. Reject duplicates, missing input paths and mismatched previous transactions before signing. |
| BTC and swaps | Pair each output with its exact amount. Check equal amounts, verified and uncertain change, multiple memos, unreadable memo and no memo. Distinguish router and recipient. Check explicit approval, cancel and retry on both ERC-20 paths. Enter must never approve. |
| Receive and amounts | Cold start, warm cache, late stale reply, verified zero, timeout, partial refresh, account switch and restart. Test asset, USD, 25%, 50% and MAX with unavailable price and fee reserves. Compare the reviewed, built and recorded base units. |
| Token ownership | Test TRC-20 USDT without native fallback, two BSC and Base owners, SPL account validation and failed USDC settlement. Reject a mismatched receipt or sender. Verify token identity and activity after restart. |
| Privacy and shared wallets | Check Zcash progress during a healthy long scan, stall and retry. Verify pool-specific balances. Reopen address book and Safe with emulator, hidden and watch-only wallets. Prevent stale data, duplicate ownership and stale approval. |
| Recovery | Use disposable 12, 18 and 24 word fixtures. Check mismatch, corrected entry, dry-run cancellation, unlock lockout, and unchanged wallet. Deny a deferred wipe and switch devices. Stop for specialist review on legacy bootloader-only devices. |

## Optional features

The new file vault, password bank rotation, guarded Solana issuer, Magi swaps and Hive posting management default to off. See [source flags](../../projects/keepkey-vault/src/shared/flags.ts). Exercise direct calls with each flag disabled before testing a separate opt-in build. Keep production services untouched.

- `FILE_VAULT` encrypts a single file up to 64 MiB. Check cancellation, wrong device, corruption, restore to a new destination and overwrite refusal. No disk volume or mounting dependency is required.
- `PASSWORD_BANK_ROTATION` needs an encrypted durable backup and explicit user review. Test rollback, wallet change and lock.
- `GUARDED_SOLANA_ISSUER` requires independent worker and issuer review. Exercise fixture-only refusals. Do not deploy.
- `MAGI_SWAPS` and `HIVE_POSTING_AUTHORITY` need disposable-account testing. Reject stale plans, keep posting grants unchanged by default and require explicit review of removed apps, keys and threshold.
- Monero is opt-in. On a new profile and on upgrade from a preview with `monero_enabled=1`, check **Settings → Feature Flags → Monero (XMR)** is visible and off. Confirm no background node, scanner, or XMR balance lookup starts. Physical signing requires capability 31. Check the disabled explanation on unsupported devices and translated error if the helper is missing.
- With a disposable standard wallet, enable Monero, check the dashboard row and **Settings → Networks**, then restart. Verify node switching, interrupted sync, subaddresses and locked versus spendable amounts. Check hidden, view-only and Bitcoin-only wallet isolation. Disable, restart and verify that Monero remains off. Keep the node configuration and pending transaction records intact.

## Outstanding release evidence

Verify the actual Windows 11 signed DLL and installer, reconnect and delayed initialization. Exercise Ubuntu installs and upgrades, USB permissions and drag-and-drop under Wayland. Check both Intel and Apple Silicon with physical hardware, including immediate quit and restart after unlock. Test multi-chain 7.14.2 and 7.17.0 RC21 separately from the alpha. Keep 7.14.3 Bitcoin-only out of multi-chain acceptance. Require a final browser-extension timing run and manual device-screen comparison. A successful development build or CI run cannot establish these results.
