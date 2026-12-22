# Solana durable nonce for opaque swaps (2026-12-09)

Branch `feat/solana-durable-nonce-develop`, base develop `2b32be7d3` (Vault 1.7.6). First built on
`79aee10e7` (`fd99bb3f8`) and re-applied to develop's preflight-console SwapDialog: the "Signing
window" row sits in the review terms list, the "No rush" banner in the signing column.

## Why

A blind-sign review on the KeepKey can outlast a Solana blockhash (about 60-90 s), so a slow review
expires the swap. A durable nonce replaces the blockhash with a value that stays valid until the
nonce is advanced.

## What shipped

- `src/bun/solana-tx.ts`: `prependAdvanceNonce` rewrites a wire tx or bare message (legacy or v0,
  ALT-aware) to `AdvanceNonce` + the original instructions, with the nonce value as blockhash.
  Single signer only; every unsupported shape throws `SolanaNonceRewriteError` with a code.
- `src/bun/solana-nonce.ts`: deterministic nonce address (`createAccountWithSeed`, seed
  `keepkey-durable-nonce`, base = owner, owner program = System, authority = owner, no extra keypair),
  `getNonceStatus`, `buildNonceSetupTx`, the one-in-flight lock, and `planNonceRewrite`
  (the swap-time decision).
- `src/bun/swap.ts`: `buildRelaySolanaSwapTx` runs the rewrite after the certified lookup and before
  the outflow simulation, decode, consent, and signing, so all of them see the final bytes.
  `executeSwap` holds the nonce lock until broadcast finishes or fails. `previewSwapBuild` shows the
  final bytes without holding the lock. `setupSolanaNonce` is the one-time setup (RPC `setupSolanaNonce`).
- UI (`SwapDialog.tsx`): `SOLANA_NONCE_SETUP_REQUIRED` shows a consent card (rent, refundable, one
  device signature, "Use normal mode instead"); a short note shows while nonce mode is active.
- REST `/api/v2/swap/execute` accepts `solanaNonceMode` and defaults to `'off'`: a headless caller
  cannot see the consent card. There is no REST setup route yet.

## Behavior

| Case | Result |
|---|---|
| Certified route (a certified proof applies) | Provider tx unchanged. See firmware ask below. |
| Opaque route, nonce ready | Rewritten; `solanaNonce: {active: true}` |
| Opaque route, no nonce account | `SOLANA_NONCE_SETUP_REQUIRED {address, rentLamports, feeLamports}` before anything is signed |
| User picks normal mode, balance too low, RPC failure, nonce not initialized or authority != signer, tx over 1232 bytes, multi-signer, rewrite precondition fails, nonce busy | Provider tx unchanged; `solanaNonce: {active: false, reason}` |

Setup is blind-signed (firmware does not parse CreateAccountWithSeed), so the device needs
AdvancedMode on; the card says so if the device refuses. Rent is about 0.00144768 SOL, refundable
by closing the nonce account (no close flow is built).

## One nonce = one in-flight tx

An in-process lock covers rewrite, signing, broadcast, and then the time the signed tx can still land.
After a signed swap (broadcast or not) the lock is kept until the on-chain nonce (confirmed, polled
every 2 s) differs from the value the tx used, or the account is gone, or 90 s pass. A swap that
fails before the device signs releases at once. On the 90 s cap the lock is released and
`getAmbiguousNonceTx(address)` records that a signed tx may still be valid (also logged; no UI yet).
A second concurrent swap falls back to its provider tx. The review screen says an unsent
nonce-signed swap stays valid until the nonce is used.

## Safety rules added after review

- Setup rent: the RPC value must be in [1,447,680 ; 3x that] lamports, and must equal the rent the
  consent card showed (`setupSolanaNonce(ctx, rentLamports)`); otherwise nothing is signed.
- A provider tx whose instruction 0 is already System AdvanceNonce is not rewritten (`ALREADY_DURABLE`),
  and its blockhash (the provider's nonce value) is never refreshed (`replaceSolanaBlockhash` refuses).
- Order with the fresh blockhash (integrated branch): refresh first, then the certified lookup, then the
  nonce decision. The LUT proof signs sha256(message), blockhash included, so the proof must be fetched
  over the refreshed bytes. A nonce rewrite then overwrites that blockhash with the nonce value.
- Only opaque txs get a nonce: not certified routes, and not txs 7.17 firmware reviews natively
  (a native tx near the RC15 limits of 24 instructions / 64 static accounts would turn opaque).
- Lookup tables are read (same RPC) before a rewrite: if a table loads the System program, the
  recent-blockhashes sysvar or the nonce account, or a table cannot be read, the provider tx is kept
  (`alt-conflict` / `alt-unresolved`).
- A lamport-only System account at the derived address counts as `missing` (setup still offered).
  CAVEAT: the System program may refuse CreateAccount on an address that already holds lamports
  (`AccountAlreadyInUse`); that would fail on chain and cost the fee, and setup would report "not
  ready". The robust fix is Transfer + AllocateWithSeed + AssignWithSeed + InitializeNonce; not built.

## Firmware ask (7.17 RC19+)

RC18 `schema_applies` in `solana.c` rejects an AdvanceNonce companion, so a certified route that was
rewritten would lose clear-signing. That is why certified routes are excluded. Ask: allow System
`AdvanceNonce` with authority == signer as an inert companion in `schema_applies`, and mirror it in
the ClearSign worker `isCertifiedCompanion`. Then certified routes can use the nonce too.

## Unverified

- Provider acceptance of a modified tx (Relay/Jupiter may check what they built). Not tested live.
- `simulateTransaction` with `replaceRecentBlockhash: true` on a nonce tx (`solana-outflow.ts`,
  `solana-effects.ts`): not changed and not verified against a live node. If the node rejects it, the
  outflow check reports "unavailable" with the reason, never a figure.
- No close/refund flow for the nonce account (rent is refundable only in principle).
- REST setup route absent: headless callers default to `solanaNonceMode: 'off'` and cannot set up.
- Lamport-only (griefed) address: whether CreateAccountWithSeed succeeds on chain is unverified (see caveat).
- No live device or mainnet run. The SwapDialog notes (reason line, unsent-stays-valid, max-SOL) are
  checked structurally only, not rendered.
- The 90 s cap is a guess at "the tx can no longer land"; the ambiguity record is not shown to the user.

## Tests

`make test-solana` (includes `__tests__/solana-nonce-execute.test.ts`, run in its own bun process because it uses `mock.module`; also `__tests__/solana-nonce-rewrite.test.ts`, `src/bun/solana-nonce.test.ts`,
`__tests__/solana-nonce-swap.test.ts`), `make test-i18n`. i18n: 21 English keys in `en/swap.json`, translated in
`pt/swap.json` (a complete catalog), other locales recorded as known-untranslated in `scripts/i18n-baseline.json`.
