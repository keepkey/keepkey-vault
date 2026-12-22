# Handoff: KeepKey clear-sign must beat Ledger AND Trezor. The real scope (2026-12-09)

Owner goal: more clear-sign coverage than Ledger and Trezor, by figuring out the RAM and using off-device signing.
Owner rule for this work: **no "done" without a measurement, no "possible" without an experiment.** Every claim below is tagged
MEASURED (command/file shown), READ (from a doc or source, not run) or UNMEASURED (a promise; the experiment that would settle it is listed).
Full evidence, every finding and the skeptic review: `APPENDIX.md` in this folder. Coverage rows: `~/keepkey-audit-rigs/swapspro-coverage-20261209.json`; report `docs/SWAPSPRO-CLEARSIGN-COVERAGE-20261209.md`.

## 1. Where we really are
**swaps.pro signing surface (153 actions, 139 scored): strict 25.2%, weighted 33.8%.** Strict = the device shows what + who + how much.
FULL 35, PARTIAL 24, BLIND 74, NONE 6 (14 not applicable). Not volume-weighted: there is no traffic corpus yet. Rows swaps.pro does not emit are mixed in.
Some FULL rows rest on one emulator run with dummy addresses and must be re-run with real full addresses.

**Ledger and Trezor are not the same bar** (peers research, 2026-12-09; Trezor from firmware source master 36654ae58, NOT run; Ledger Flex = the owner's photos, one sample):
| Case | Ledger | Trezor | KeepKey alpha (emulator, measured 12-09) |
|--|--|--|--|
| Unknown ERC-20 transfer | BLIND (token contract only, no recipient, no amount) | recipient + amount + unknown-token warning (source) | full token contract + full recipient + raw amount |
| Unknown ERC-20 approve | BLIND | built-in approve, unlimited threshold (source) | full token, spender, amount; red UNLIMITED |
| Unknown contract call | BLIND (setting required) | raw calldata, no decode (source) | "NOT VERIFIED" review: destination, selector, value, hash |
| EIP-712, no descriptor | blind or raw | field-by-field, no registry needed (source) | typed-data definitions only on 7.17/alpha; Desktop turns it off on 7.16 |
| Aerodrome Universal Router | BLIND (owner photo) | no descriptor; long calldata skips clear signing | not decoded (needs a native decoder, F5) |
| Solana known DEX (Jupiter, Kamino, OKX) | clear if every instruction has a descriptor (app 1.17+) | raw program+data | only programs in our signed schemas |
Takeaway: Trezor's generic ERC-20 and typed-data handling already beats Ledger's blind signing. **Our ERC-20 result only ties Trezor.** Ledger's registry (110 entities, 1,613 calldata descriptors, 354 EIP-712 files, 1,386 contracts on 152 chains at commit 292f2b586c) is an upper bound for what both vendors can show. Aerodrome, Meteora, Token-2022, Hive are not in it.
"More coverage" is not yet defined or measured: see section 6, step 8.

## 2. The RAM and flash truth (MEASURED from ELFs/bins on disk, 12-09; limit 655,321 B)
| Build | Free flash | SRAM reserve spare over the 16,384 B gate | Chain headroom |
|--|--|--|--|
| 7.14.2 official (shipping) | 61,189 B | UNMEASURED | UNMEASURED |
| 7.16 (Oct-4 build, not proven to be the shipped tag) | 5 B | 232 B | UNMEASURED |
| RC18 | 1,249 B | 2,388 B | 3,828 B |
| **RC19 af8314c** | **497 B** | **2,388 B (this gate binds)** | 3,828 B (local run, not the CI log) |
| Alpha 8dab94c | 24,161 B | 4,572 B | 7,972 B |
Facts that change the plan:
- **The EOS retirement (-16,440 B) is already spent.** It is in RC19 and alpha (0 EOS symbols). Memory/plans that count on it as free room are wrong. RC14 637,384 B grew to RC19 654,824 B (+17,440 B) as Seaport (+11,324 B), Safe multisend and Safe batch fixes landed.
- Alpha's 24 KB is NOT room for RC19: alpha lacks Seaport, Solana 24 instructions, Zcash 16 inputs and the cache cuts. A merged build does not exist. The "alpha costs ~2.3 KB to port" figure is copied from a handoff and never reproduced.
- The existing Universal Router decoder is already about 8.5 KB flash (signed_metadata_ur_feed 6,192 B + uniswap_ur helpers 2,289 B) and about 2.2 KB RAM.
- Asks priced from source, none built: Solana u16/multi-schema/known-message/lookup-table/inert helpers 1.4 to 3.0 KB; F1 to F10 plus Velodrome UR, SwapRouter02 multicall, V4 PositionManager about 5.3 to 11.6 KB in total (7.6 to 13.9 KB with the port). **These are estimates, not measurements.**
- Displacement candidates: 0x + THOR/Maya + Sablier native decoders 3,568 B of named symbols (the 5,228 B figure was not reproduced; THOR/Maya memo parsers 1,472 B probably cannot move; removing a decoder removes coverage that exists today until certificates cover it); malloc/realloc/free stack 2,904 B flash + 1,072 B RAM (unproven safe); animation 15,851 B (owner UX decision); 42 legacy ERC-20 rows 10,416 B (consumers unchecked); Monero/Hive large. Net: +1.0 KB to -6.9 KB depending on estimates. **No plan past the no-firmware work may be promised until the asks are built and measured.**

## 3. What can move out of firmware into signed data (this is the lever for "off-device signing")
Language support by version (READ from alpha source; nothing run on 7.14.2/7.16):
| Capability | 7.14.2 | 7.16 | 7.17/alpha |
|--|--|--|--|
| Flat schemas (<=8 words, one contract) | UNMEASURED | yes | yes |
| ERC-7730 programs (tuples, arrays, bytes, depth 8, 64 nodes) | **no** | yes | yes |
| Embedded calls (2 levels), typed data, zero-address definitions | no | no | yes |
| Solana schemas (one per tx, fixed-width args) | UNMEASURED | yes | yes |
The 104 non-FULL swaps.pro actions, classified (the author's source reading, not device runs):
| Class | Rows | Meaning |
|--|--|--|
| A: existing language, just a signed entry | 59 (24 EVM on 7.16, 22 EVM need 7.17, 4 Solana, 9 host-only) | no firmware; needs an owner ceremony and serving |
| B: one generic data-driven firmware extension, then all signed data | 20 (14 are Solana language features) | best lever; flash for it UNMEASURED |
| C: needs a native decoder per protocol | 7 (Maya/Cosmos memo, Magi vsc.call, UR/V4/Velodrome streams) | firmware code |
| D: impossible by design to reach FULL | 18 (order digests, opaque swapData, opaque Relay orderId, protocol-controlled deposit addresses, encrypted amounts, unsupported chains) | honest ceiling: PARTIAL |
Ceiling if A+B+C all land: about 121/139 = 87% strict (audit says 85.6%; the two disagree by 2 rows and neither is reconciled). **Do not quote a ceiling until one reconciled row ledger exists.**
Hard limit nobody planned for: **users are on 7.14.2, which has no ERC-7730 interpreter**, and 7.16 has about half of class A. Coverage gains reach users only as they take 7.17.
Top generic extensions by rows unlocked: (1) Solana several schemas / inert helpers per tx (7 rows); (2) Solana Token-2022 native-program schemas (5); (3) Solana variable-length fields (4); (4) command-stream dispatch (4, retires part of the 7,290 B uniswap_ur code). Bytes for each: UNMEASURED.

## 4. Off-device signing: the options, what each unlocks, what it costs
| Option | Built? | Rows closed of the 104 | Device cost | Key-leak consequence | D-018 / rule conflict |
|--|--|--|--|--|--|
| 1 Offline ceremony certificates (current) | yes (batches 1-8 signed; **gateway serves 0 Safe entries although batch 8 is signed: verify**) | up to 79 static-class (about 56 with no stated dependency) | none | offline issuer key; no device revocation | none |
| 2 Online delegate (alpha rehearsal Worker) | alpha only | 0 beyond offline in principle; about 4 where per-request signing matters | none | a Cloudflare-held key can mint any definition in its scope | collides with D-018 item 2 |
| 2b Per-transaction text signed live | coded once, reverted; firmware refuses | about 21 rows + part of 19 | less device decode code | false amounts possible | collides with D-018 item 1, "do not re-propose" |
| 3 Desktop-attested "Desktop checked" | label built, attestations not | 0 strict; labels for up to 19 of the uncloseable | none | false label only | none if never called "KeepKey verified" |
| 4 Signed manifest + revocation | not built | 0 itself; lets about 17 Solana rows avoid a Vault release | none | manifest key can withhold | separate key decision |
| 5b Generic interpreter + signed data | not built | UR/multicall/V4/nested-Safe family | flash UNMEASURED, 497 B free | n/a | none |
Research recommendation (not a decision): option 1 + serving + a manifest (closes the bulk with no device cost and no D-018 change); spike the schema language; decide D-018 amendments only for the two narrow per-request cases (Universal Router unlisted tokens, Solana lookup-table proofs) after firmware pricing.
**Owner decision needed:** does "use off-device signing" mean option 1 (offline certs, as today) or reopen D-018 (a live signing step, options 2/2b/2c)? Live signing closes only about 4 more rows on this list; the cost is a signing key on a server.

## 5. The promises: nothing here may be claimed until measured (ordered cheapest first)
| # | Experiment | Settles | Cost |
|--|--|--|--|
| 1 | Read RC19's CI log lines "image ... B", "SRAM reserve", "Stack depth gate"; `git diff` RC18 vs RC19 | RC19 shows +752 B growth but "pin-only" diff: which is true; the canonical SRAM numbers | minutes |
| 2 | `curl /v1/catalog` and `/v1/evm/schema` for Safe `execTransaction` 0x6a761202 and `multiSend` 0x8d80ff0a; check the capability bits (4, 28) on an RC19 emulator | whether batch 8 is served and what RC19 contains | about 1 hour |
| 3 | Run `test_717_every_multicall_step_is_clear_signed` and a real SwapRouter02 multicall replay (tx 0x27ee4abb) on an RC19-head kkemu | is SwapRouter02 multicall class A (no firmware) or needs a 1-2.5 KB decoder; avoids double counting | half a day |
| 4 | Replay the real F5 Universal Router tx (commands 0b,10,00,10,04) on the alpha emulator, log which check fails | the actual F5 blocker (it is not missing commands) | half a day |
| 5 | Sign tuple, address[], bytes[] definitions (and the Clanker ABI) on an RC19-head emulator | schema spike: gates about 4 rows | half a day |
| 6 | Merge alpha 57c35e780 into the RC19 branch and build ARM in CI | the real port cost in flash AND SRAM | 0.5 to 1 day |
| 7 | Compile out the 0x/THOR/Sablier decoders, diff the bin; replay today's real traffic first to prove certificates cover it | the real displacement | 1 day |
| 8 | Freeze a real-traffic corpus; run KeepKey (7.14.2, 7.16, RC19, alpha), Ledger (Speculos, blind signing off) and Trezor (core emulator) on every unit; add a volume weight | defines and measures "more coverage than Ledger and Trezor" | 3 to 5 days |
| 9 | Build each firmware ask on a branch off RC19 (u16, multi-schema, lookup-table cert, Safe inner call, UR split) and read CI size and stack | replaces every estimate with a number | 12-15 builds, 1 to 2 days |
| 10 | One reconciled row-level ledger with a class column and traffic weight | the ceiling and cumulative percentages | 1 day |
Also open: stub malloc to abort and run the suites (the 2,904 B displacement); SRAM for shipped 7.14.2 and 7.16 (build the tags); device (not emulator) runs of the GOLD screens with real full addresses.

## 6. Plan, with a gate on every step (a step is done only when its gate is met)
1. **Measure (experiments 1-5, 10).** Gate: a table of MEASURED numbers replaces every estimate in section 2 and 3.
2. **No-firmware coverage (class A on 7.16/7.17).** Verify and serve the signed batches (Safe), prepare Batch A (Lido, WETH, Permit2, EthFlow, Pro Pass, ERC-4626 any-address, PaperAcid) with every address checked on chain, Desktop/swaps.pro builder changes, decimals/label polish on the native ERC-20 path. The agent prepares files only; the owner runs every ceremony and approves every gateway deploy. Gate: each row replayed on the emulator with screens recorded, strict % recomputed from the ledger.
3. **Schema-language spike, then Batch B/C (typed data, routers).** Gate: experiment 5 passes.
4. **Firmware (class B/C), priced.** Only after experiments 6, 7, 9: build each extension, read CI size and stack, show the sum fits the displacement. Solana multi-schema first (14 of 20 class-B rows). Gate: the combined build is under 655,321 B with the SRAM and stack gates green on CI.
5. **Peer measurement (experiment 8)** before any claim of "more than Ledger and Trezor".
6. **Ship path:** class B/C firmware reaches users only with 7.17; 7.14.2 users get only what flat schemas and tokens give them. Plan the upgrade message.

## 7. Owner decisions needed
1. Off-device signing = offline certificates only (recommended), or reopen D-018 for the two narrow cases?
2. Approve the 3-5 day peer measurement (Speculos for Ledger, Trezor core emulator) and a real-traffic corpus (which source: your history, Pioneer analytics, swaps.pro logs)?
3. Firmware displacement choices: animation (15,851 B), legacy ERC-20 rows (10,416 B), malloc stack (2,904 B), 0x/THOR/Sablier native decoders once certificates cover them.
4. Gateway: serve batch 8 (Safe) and batch 7 (classic Aerodrome Router) after verification. Needs your explicit go.
