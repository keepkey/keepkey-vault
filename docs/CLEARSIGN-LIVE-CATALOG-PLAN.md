# ClearSign live catalog: grow coverage without a Vault or firmware release

Status: PLAN, 2026-12-09. Nothing here is built. Builds on `CLEARSIGN-LIVE-AUDITING.md`
(demand signal, P0-P5) and D-018 (no live per-tx signing; offline ceremony).

## Problem (measured today)

- 16 Solana requests since 04:35Z all signed on the blind path. 14 are paperacid; `deposit`
  and `sync` are already signed in batch 7, yet Desktop never asked the service, because
  `CERTIFIED_SOLANA_CATALOG` is compiled into Vault (`solana-certified-registry.ts`:
  "no local catalog match -> opaque path"). Same shape on EVM: Universal Router, Safe batches.
- Adding a program therefore costs: Vault release + (sometimes) firmware release.
- The worker's own `/v1/catalog` is also built from the same compiled code, so even the
  service redeploys from source.

## Principles (already decided; do not reopen)

1. D-018: no online per-tx signer. Certificates and schemas are signed OFFLINE in a ceremony and
   served as static files. The delegate key never lives on Cloudflare.
2. The device verifies every certificate against its embedded root. Desktop and the service are
   untrusted routers; they can only fail toward "NOT VERIFIED", never toward a false "verified".
3. Safes: generic any-address definitions, Desktop does authenticity checks.
4. Unknown tx = one-off NOT VERIFIED review (capability 33), never AdvancedMode.

Today's worker (`clearsign-worker/src/index.ts`, `/v1/solana/certify`) signs schemas ONLINE with an alpha
delegate key held as a Worker secret, from a catalog compiled into the worker. That is the alpha path. The
production path is the ceremony-signed batches (batch 7 Solana: owner signed 12-08, not yet loaded to the
gateway). The manifest design serves pre-signed artifacts only; the online-delegate path stays alpha-only.

## The loop

```
 DISCOVER ──► DRAFT ──► REVIEW ──► SIGN (batch ceremony) ──► PUBLISH ──► SYNC ──► DEVICE VERIFIES
 (agents)    (agents)   (human +     (offline issuer)         (R2/KV,     (Desktop,
                         2nd agent)                           manifest)   cached)
```

### 1. Discover (agents, continuous)
- Inputs: Desktop demand telemetry (hashed program/contract + selector/discriminator + count, no
  addresses of the user), the gateway's own tx history feeds, block explorers, Solana
  `getProgramAccounts` and IDL registries, Sourcify/Etherscan verified source, ERC-7730 registry.
- Output: ranked "unknown shapes" list (chain, program, selector, weekly volume, source quality).
- Ranking = real traffic (owner rule: "scope from real dapp traffic"), not guesswork.

### 2. Draft (agents)
- Per shape: fetch IDL/ABI/verified source, produce an ERC-7730 file (EVM) or KKSOLSC1 schema
  (Solana), plus the human text (who / what / at stake).
- Fit check against firmware limits BEFORE anyone spends review time: arg types the firmware can
  render (no u16 yet), one schema per transaction (RC18), 2,048-byte Solana message, address
  lookup tables. Output a verdict `fits | needs-firmware(F-n) | needs-site-change`.
- Auto-generate replay fixtures from real history requests (the replay rig exists).

### 3. Review
- Replay on the emulator (SDK review tape) and run the LLM judge (`_judge.js`): rows must say
  what / at stake / who, no shortened hex, warning only for the dangerous classes.
- A second agent re-derives the facts from source, blind to the first draft.
- Human sign-off on anything touching approvals, owners/modules, delegatecall, or funds movement.

### 4. Sign
- Batches, offline, on the issuer machine. Unchanged. Batch size is a cadence knob (weekly), not a
  per-tx event.
- Revocation: signed revocation list with expiry, same ceremony.

### 5. Publish
- Static, versioned, immutable objects on R2 behind the gateway: `manifest.json`, per-entry
  schema + certificate, `revoked.json`. Manifest itself is signed (separate manifest key, pinned
  in Desktop) with a monotonically increasing sequence number to stop rollback.
- The manifest is an INDEX only: chain, program/contract (or `*` for generic Safe), selector or
  discriminator, schema id, certificate hash, min firmware, min Desktop, status, replaces.

### 6. Sync (Desktop)
- Fetch manifest at start and every few hours; cache on disk; work offline from the cache.
- Matching stays LOCAL against the cached manifest (privacy: the service sees no transactions that
  do not match). Fetch the schema + certificate by id only when matched.
- Floor: the compiled catalog remains as the offline baseline. The manifest can add and revoke
  entries, never silently remove the floor's safety checks.
- Reject manifests with a bad signature, lower sequence, or expired validity; keep the last good.
- Add a user-visible "coverage version" in Desktop settings for support.

### 7. Device verifies
- Unchanged. Certificate against embedded root. Wrong cache, hostile service, stale manifest all
  end as the NOT VERIFIED review.

## What cannot be server-side (be honest)

The signed schema must be something firmware can render. Known firmware gaps (COVERAGE.md):
u16 argument type (paperacid `open`), several schemas per transaction (bundled paperacid, Mint +
fill_ledger), Solana v4 / lookup accounts without a live signer (PumpSwap router, `routeUGWg…`),
Universal Router split routes, nested Safe batches, Relay multicall. The Draft step labels each shape
so we know which firmware work unlocks how much real traffic, and in what order.

## Build order

1. Desktop reads a manifest and merges with the compiled floor; ship with the entries it already
   has (no new trust). Add `deposit` + `sync` as the first server-side-only entries. [Vault release, last
   one needed for these]
2. Worker serves the manifest and objects from R2 instead of compiling them in; `/v1/catalog`
   becomes a view of it.
3. Manifest signing key + rollback/expiry rules + revocation list; tests with a hostile server.
4. Telemetry for unknown shapes (hashed, opt-out, no user addresses) feeding Discover.
5. Agent pipeline: Discover and Draft with fit check, replay, judge; produces the ceremony batch
   file and a review report. Humans only review and sign.
6. Firmware backlog ordered by measured traffic share (u16, multi-schema).

## Decisions needed from the owner

1. Manifest signing key: separate from the certificate root? (Recommended: yes, an online-capable
   key that can only add INDEX entries pointing to already ceremony-signed schemas.)
2. Telemetry: what leaves the machine (hashed shapes only?) and the default.
3. Cadence of the ceremony (weekly? on-demand for urgent revocations).
4. Which agents get write access to R2 (none; they open PRs/draft batches, humans publish).

## Risks

- A manifest key compromise lets an attacker withhold or reorder coverage, or route a tx to a wrong
  entry; the device still refuses mismatched schemas, so the worst case is NOT VERIFIED screens.
  Test that explicitly.
- A signed schema stays valid if the program upgrades and changes behaviour (paperacid upgraded 12-07/08
  several times). Manifest entries carry a program-hash/upgrade-authority check where the chain allows,
  and an expiry.
- Agent-drafted text can be wrong: that is why the judge, the second-agent re-derivation and the
  human sign-off are mandatory for the Sign step.
