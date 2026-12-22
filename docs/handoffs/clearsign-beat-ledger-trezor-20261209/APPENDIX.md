# Appendix: full research reports and the skeptic review (2026-12-09)

Raw output of the four research agents and the critic. Numbers marked UNMEASURED are promises, not facts. Row indices refer to `~/keepkey-audit-rigs/swapspro-coverage-20261209.json`.


## Flash and RAM truth for KeepKey clear-sign growth: per-build headroom, byte price of each firmware ask, what can be displaced, and the honest net (measured 2026-12-09)

**Scope statement:** In scope and done: I read the flash and RAM numbers directly from the ELFs, bins and map files on disk (RC19 af8314c, alpha 8dab94c, 7.14.2 official bin, the Oct-4 7.16 build), re-ran the repo's own stack-depth tool locally on RC19 and alpha, symbol-diffed the two builds, and priced each firmware ask from source and from the gap docs. Not in scope or not possible: I did not build, flash or run anything on a device or emulator. I did not build any of the asks, so every ask price is an estimate (the gap doc's own, or mine, marked as such). I did not run CI, so the stack figures are local, not the CI gate output. SRAM for the shipped 7.14.2 and 7.16 is unknown (no ELF). I did not verify that displacing 0x, THOR/Maya or Sablier is safe, only that they exist and how big their named symbols are. The 2.3 KB alpha-to-RC19 port cost is from a handoff and was not reproduced. Alpha and RC19 are different feature sets (alpha lacks Seaport, Solana 24, Zcash 16, the cache cuts), so alpha's 24 KB free is not extra room for RC19.

### Per-build flash and SRAM (limit 655,321 B; SRAM gate: reserve >= 16,384 B, chain headroom >= 1,024 B)

| Build | Bin (B) | Free flash (B) | Reserve _stack-_ebss (B) | Reserve spare (B) | Worst chain + irq (B) | Chain headroom (B) | Source |
|--|--|--|--|--|--|--|--|
| 7.14.2 official | 594,132 | 61,189 | UNMEASURED | UNMEASURED | UNMEASURED | UNMEASURED | ~/Downloads/keepkey-7.14.2-official bin only |
| 7.16 (Oct-4 build-fw716-fixtk, not proven to be v7.16.0) | 655,316 | 5 | 16,616 | 232 | UNMEASURED | UNMEASURED | bin + map file |
| RC13 (with EOS) | 653,760 | 1,561 | n/a | n/a | n/a | n/a | bin; memory |
| RC14 (EOS retired) | 637,384 | 17,937 | n/a (gap 17,656) | 1,272 | 14,816 | n/a | memory fw-717-ram-plan (CI 47224504152) |
| RC17 | 653,144 | 2,177 | 18,932 | 2,548 | 14,944 | 3,988 | bin; memory (CI) |
| RC18 | 654,072 | 1,249 | 18,772 | 2,388 | n/a | 3,828 | bin; memory (CI) |
| RC19 af8314c | 654,824 | 497 | 18,772 | 2,388 | 14,944 | 3,828 | ELF + local check_stack_depth |
| Alpha 8dab94c | 631,160 | 24,161 | 20,956 | 4,572 | 12,984 | 7,972 | ELF + local check_stack_depth |

Alpha is NOT RC19 plus extras: it lacks Seaport, Solana 24, Zcash 16, cache cuts. Its free space is not comparable.

### Firmware asks priced (flash B / RAM B; E = estimate from source, D = gap-doc estimate, M = measured)

| Ask | Flash | RAM or stack | Basis |
|--|--|--|--|
| Solana u16 (+labelled values later) | 60-150 | 0 | E, 4 switch sites in solana.c |
| Solana multi-schema / inert helpers | 300-800 | +0 to about 460 per held schema (stack) | E; SolanaInstrSchema about 460 B |
| Solana known-message table | 200-500 | 0 | E |
| Solana lookup tables bound by an offline cert | 800-1,500 | +0 to 600 stack | E, low confidence |
| Solana 0x26 / ATA close inert | 50-150 (maybe 0) | 0 | E |
| F1 nested batches | 300-600 | few hundred | D |
| F2 SafeTx inner call (narrow) | 300-500 | small | D (full: 1.5 KB or more) |
| F3 Base USDC/WETH | 80 | 0 | D (about 40 B per token) |
| F4 any-address Safe | 120-250 | 0 | D (decided, built on alpha) |
| F5 UR split route | 500+ (est. to 1,000) | 0-300 | D |
| F6 / F7 / F8 | about 60 / about 60 / small | 0 | D |
| F10 screen polish | 50-200 | 0 | E |
| Velodrome UR layout | 400-800 | 0-300 | E |
| SwapRouter02 multicall decoder | 1,000-2,500 | 0-300 | E |
| V4 PositionManager | 1,000-2,500 | 0-300 | E |
| Schema nesting / arrays / tuples | 0 if the spike passes; otherwise a redesign | 64-node and 7-struct limits | ABI engine already has TUPLE/ARRAY |
| Alpha-to-RC19 port | about 2,300 | n/a | handoff; not reproduced |
| TOTAL | 5,280-11,600 (7,580-13,900 with the port) | about 200-2,300 | |

### Displaceable (present in RC19 and alpha unless noted)

| Item | Flash | RAM | Status |
|--|--|--|--|
| EOS retirement | 16,440 | +1,772 SRAM | ALREADY SPENT (in RC19 and alpha) |
| 0x native decoders (zxswap, zxappliquid, zxliquidtx, zxtransERC20) | 1,660 named | 0 | present; needs certs, 6-B unsigned |
| THOR/Maya EVM router decoder (thortx.c) | 1,796 named | 0 | present; memo parsers (1,472) probably cannot move |
| Sablier (saproxy) | 112 named | 0 | present |
| Sum of the three above (doc says 5,228 B) | 3,568 named | 0 | present |
| malloc/realloc/free stack | 2,904 | 1,072 | only printf internals call it; unverified safe |
| Confirming animation (64 frames) | 15,851 | 0 | owner UX decision |
| 42 legacy ERC-20 rows in coins[] | 10,416 | 0 | consumers unchecked |
| Monero / Hive (named symbols) | 20,152 / 13,360 | n/a | product decision |
| Session caches cut (bip39 4->1, bip32 10->5) | 0 | 2,075 | already in RC19, not in alpha |
| decoys on arena | 0 | 2,040 | unbuilt, owner called arena moves risky |

### Honest net (flash)
No-regret budget = 497 + 3,568 to 5,228 + 2,904 = 6,969 to 8,629 B.
Ask 7,580 to 13,900 B (with the port) gives a net of +1,049 B at best and -6,931 B at worst. Mid case: -2,900 B.
Without the port: ask 5,280 to 11,600 B, net +3,349 to -4,631 B.
The high end of the ask does not fit without an owner-level trade.

### Findings
- [MEASURED] The flash limit is 655,321 B. RC19 (af8314c) has 497 B free. Alpha 8dab94c has 24,161 B free, but alpha does not contain RC19's features, so the two numbers cannot be compared. (RC19 497 B free; alpha 24,161 B free (different feature set))
  - evidence: ROM LENGTH = 0x100000-0x60000-39 = 655,321 (fw-alpha-57c35e780/tools/firmware/keepkey.ld:11). Bin sizes from ~/Downloads: RC19 firmware.keepkey.v7.17.0-af8314c-full-firmware.keepkey.bin 654,824 B, so 497 free. Alpha 8dab94c full-firmware bin 631,160 B, so 24,161 free. RC18 654,072 (1,249 free). RC17 653,144 (2,177 free). af8314c differs from 0d628f450 only by the python-keepkey pin (git diff --stat in ~/keepkey-audit-rigs/rc18), so RC19 code is the same.
  - how to measure: stat -f %z <bin>; free = 655321 - size. For the CI figure read the 'image ... B' line of the firmware build step.
- [MEASURED] RC19 and alpha have already used the EOS retirement. It cannot be spent a second time. (EOS displacement still available: 0 B)
  - evidence: nm -C of the RC19 and alpha ELFs shows 0 EOS symbols. strings on the bins finds 12 EOS strings in RC13 and 11 in 7.14.2, and 0 in RC19 and alpha. Memory fw-eos-retired-alpha-20261203 measured -16,440 B (RC13 653,760 to retire-eos 637,320). RC17 at 653,144 B shows the savings were then spent: RC14 637,384 -> RC17 653,144 (+15,760, the Seaport branch +11,324 B plus other items) -> RC18 654,072 (+928, Safe MultiSend calldata) -> RC19 654,824 (+752, Safe batch fixes). The coverage plan (SWAPSPRO doc section 4) asks to 'confirm EOS is in the RC19 stack'. Answer: it is in, and it is gone as headroom.
  - how to measure: arm-none-eabi-nm -C <elf> | grep -ci eos
- [MEASURED] RC19 SRAM: reserve between _ebss and _stack is 18,772 B. The 16,384 B reserve gate leaves 2,388 B spare, and this gate binds first. The worst stack chain is 14,944 B including interrupts, which leaves 3,828 B of headroom against the 1,024 B gate, so 2,804 B can still be spent on stack. (RC19 reserve spare 2,388 B (binds); chain spare 2,804 B)
  - evidence: nm of the RC19 ELF: _ebss 0x2001aea4, _stack 0x2001f7f8, so 18,772 B. tools/sram-budgets.json: reserve_min 16,384, frame_margin 4,096. I ran tools/check_stack_depth.py (alpha tree copy, alpha's stack-depth.json, pyelftools installed in scratchpad) on the RC19 ELF: worst thread chain 14,752 B plus 192 B interrupt = 14,944 B, headroom 3,828 B. This matches the RC18 CI numbers in memory (reserve 18,772, headroom 3,828). It is a local run, not the CI artifact. Largest frame: fsm_msgSolanaSignTx subtracts 9,024+12 B from SP (R.dis).
  - how to measure: Read CI log lines 'SRAM reserve' and 'Stack depth gate' of the RC19 firmware build. Locally: arm-none-eabi-objdump -d --no-show-raw-insn <elf> > x.dis; PYTHONPATH=<pyelftools> python3 tools/check_stack_depth.py --elf <elf> --disasm x.dis --config tools/stack-depth.json
- [MEASURED] Alpha 8dab94c SRAM: reserve 20,956 B (4,572 B spare over the gate). Worst chain 12,984 B, headroom 7,972 B. The alpha RAM picture is NOT comparable to RC19. Alpha lacks RC19's Solana 24 instructions, Zcash 16 inputs, the cache cuts and Seaport. Alpha also keeps the memcmp_s decoys on the stack (2,088 B inside the worst chain), while RC19 holds them as 2,040 B of static RAM (decoys.2). (alpha reserve spare 4,572 B; chain headroom 7,972 B (before porting RC19's pieces))
  - evidence: nm of the alpha ELF: _ebss 0x2001a61c, _stack 0x2001f7f8, so 20,956 B. check_stack_depth on the alpha ELF: worst chain fsm_msgSolanaSignTx > fsm_getDerivedNode > ... > nested confirm > ... > fsm_msgInitialize@9,912 > session_clear > storage_isPinCorrect_impl > memcmp_s@10,392 > memcmp_cst@12,480 = 12,840 B plus 144 B interrupt. Symbol diff: RC19 bip39_cache 385 B vs alpha 1,540 B; private_ckd_cache 920 vs 1,840; signing_session_arena 8,352 vs 5,952; Solana SignTx frame 9,036 vs 7,764. The 8dab94c vs 57c35e780 difference is tests only (alpha-testing handoff).
  - how to measure: Same commands as above on the alpha ELF. For a like-for-like figure: merge alpha into the RC19 branch, build ARM in CI, read the SRAM and stack gate lines.
- [MEASURED] Shipping builds: 7.14.2 official has 61,189 B free flash. A 7.16 build has 5 B free. SRAM for the shipped 7.14.2 and 7.16 images is not measured here. (7.14.2 61,189 B free; 7.16 (Oct-4 build) 5 B free)
  - evidence: 7.14.2: ~/Downloads/keepkey-7.14.2-official/firmware.keepkey.bin 594,132 B, so 61,189 free. 7.16: ~/keepkey-toolchain/build-fw716-fixtk/bin/firmware.keepkey.bin is 655,316 B (5 free, Oct 4), and its map gives _ebss 0x2001b710, so reserve 16,616 B (232 B over the gate). That matches memory fw-rom-budget-716. That Oct-4 build is not proven to be the shipped v7.16.0 tag (4f94a63b6, Oct 15), and no v7.16.0 ELF is on disk. No 7.14.2 ELF exists, so its SRAM is unknown.
  - how to measure: Build tags v7.14.2 and v7.16.0 for ARM with the pinned toolchain (or fetch the CI artifacts), then run arm-none-eabi-size and nm on _ebss/_stack. The 7.14.2 and 7.16 SRAM figures stay UNMEASURED until then.
- [MEASURED] The cost of what already exists in the Universal Router decoder (reference for pricing F5/F6, Velodrome and V4 PositionManager). (UR decoder about 8.5 KB flash, about 2.2 KB RAM (stream 224 + stored_metadata 1,976))
  - evidence: Named symbols in the RC19 ELF: signed_metadata_ur_feed 6,192 B (the UR decoder is inlined into it) plus uniswap_ur.c helpers 2,289 B named, so about 8.5 KB total (lower bound, since LTO inlines). In alpha the helpers are 1,379 B. RAM: ur_stream 224 B, stored_metadata 1,976 B (holds the UrPlan), and UR_MAX_STEPS 8. The decoder already has the commands 0x00 V3 in, 0x01, 0x04 sweep, 0x05, 0x06, 0x08, 0x09, 0x0a, 0x0b, 0x0c and 0x10 V4_SWAP (uniswap_ur.c COMMANDS), so F5's split route (0b,10,00,10,04) is made of known commands. The blocker is not shown as missing commands. It is either the certified format-1 path or the summarizer rules, and I did not find which.
  - how to measure: Replay the real tx #8 fixture (commands 0x0b,0x10,0x00,0x10,0x04) on the alpha emulator and log which check fails (ur_stream_feed / ur_summarize / the certified path). Then build the fix and diff arm-none-eabi-size.
- [UNMEASURED] Price of the Solana asks (rank 1-4 of the gaps handoff plus the known-message table). Estimated total 1.4-3.0 KB flash. Stack grows only if schemas are held at the same time (about 460 B each). (1,360-2,950 B flash; stack +0 to about 2,000 B)
  - evidence: u16 type: SOL_SCHEMA_ARG_U8 appears in 4 switch sites in solana.c (lines 1120, 1158, 1862, 2208) and in schemaArgWidth, so a u16 case is about 60-150 B (estimate). Labelled values is a separate, larger item. Multi-schema or inert helpers: solana.c:1395-1415 enforces 'every other instruction must be inert' around one matched schema. Allowing several schemas means a loop plus review, estimate 300-800 B. SolanaInstrSchema is about 460 B by hand count of solana.h:276-299 (program id 32, disc 8, 2 x 21 names, 8 args x ~24, 4 accounts x 18, intent 97). It sits on the stack of fsm_msgSolanaSignTx (fsm_msg_solana.h:882). Known-message table 200-500 B. Lookup tables bound by an offline cert instead of a per-tx proof: 800-1,500 B plus up to about 600 B stack (low confidence). Token 0x26/ATA close inert: 50-150 B. All of these are estimates read from source, none built.
  - how to measure: Implement each on a branch off RC19 and report the CI image size and 'Stack depth' headroom; first run the 12-09 15:23Z batch (rank 4) on the emulator to see whether firmware already treats 0x26 as inert (it may cost 0 B).
- [READ-FROM-DOC] Price of the EVM asks, using the gap handoff's own estimates (FIRMWARE-GAPS.md: 'sizes are estimates from reading the code; none was built or measured') and my estimates where the doc has none. (EVM F1-F10 about 1.7-3.8 KB; Velodrome 0.4-0.8; multicall 1.0-2.5; V4 PM 1.0-2.5 KB)
  - evidence: Doc: F1 nested batches 300-600 B flash plus a few hundred B RAM; F2 narrow 300-500 B (full 1.5 KB or more does not fit); F3 Base tokens about 40 B each, or 400-800 B for a fetch path; F4 any-address 120-250 B; F5 UR split route 500 B or more; F6 about 60 B; F7 about 60 B; F8 small; F10 shrank to screen polish (GOLD-ALPHA-EMULATOR-RESULT.md). Measured anchors: the RC17 to RC18 Safe MultiSend calldata change cost 928 B and the RC18 to RC19 Safe fixes 752 B (bin sizes). My estimates: Velodrome UR layout (router pin, 6-field V2 swap, 41 B path stride) 400-800 B; SwapRouter02 multicall decoder 1.0-2.5 KB (comparable: safe_batch 396 B alpha, plus inner decoders); V4 PositionManager action stream 1.0-2.5 KB (comparable: the V4 swap code inside the UR decoder, about a quarter of its 8.5 KB). Schema language tuple/array/nesting: firmware already has ABI TUPLE and ARRAY nodes, depth 8, 64 nodes, 64 elements (erc7730_abi.h:10-26), so the spike may cost 0 B. The hard limits (64 nodes in 6 bits, EIP712_MAX_STRUCTS 7) need a redesign if hit.
  - how to measure: Per item: branch off RC19, build, diff firmware.keepkey.bin size and the CI SRAM lines. The tuple/array spike: sign a definition with tuple, address[] and bytes[] args on the alpha emulator.
- [UNMEASURED] Total ask against RC19's 497 B: roughly 5.3-11.6 KB of flash for the coverage plan's firmware items, and 7.6-13.9 KB if the 2.3 KB alpha-to-RC19 port is added. Possible double count of up to about 250 B (F4 may already be in the 2.3 KB). (ask 5.3-11.6 KB (7.6-13.9 KB with the alpha port))
  - evidence: Sum of the item ranges above: Solana 1,360-2,950; F1 300-600; F2 narrow 300-500; F3a 80; F4 120-250; F5 500-1,000; F6/F7 120; F8 50-100; F10 polish 50-200; Velodrome 400-800; multicall 1,000-2,500; V4 PM 1,000-2,500 gives 5,280-11,600. Adding the alpha port, read from the alpha-testing handoff ('these changes add about 2.3 KB'; not reproduced, since no merged build exists), gives 7,580-13,900. The ranges are mostly my own estimates, so treat the totals as an order of magnitude.
  - how to measure: Merge alpha 57c35e780 into the RC19 branch, build ARM in CI, diff the bin against 654,824 for the real port cost. Then add the items one at a time.
- [MEASURED] Displaceable flash that exists in RC19 and alpha today: certificate-covered native decoders 3,568 B named (the doc says 5,228 B), and the malloc stack 2,904 B flash plus 1,072 B RAM. Other displacements are product or UX decisions, not free. (3,568 B (doc 5,228 B) + 2,904 B flash; 1,072 B RAM)
  - evidence: Named symbols in the RC19 ELF: zxswap.c 504 + zxappliquid.c 680 + zxliquidtx.c 476 (zxtransERC20 inlined; alpha 258) = 1,660 B for 0x; thortx.c 1,796 B (alpha 2,584); saproxy (Sablier) 112 B; total 3,568 B. Strings and inlined code are not counted, so the real figure is higher, and the 5,228 B in issuer/batch7/COVERAGE.md:29 ('Measured') has no recorded method, so I could not reproduce it. The memo parsers thorchain_parseConfirmMemo 700 B and mayachain_parseConfirmMemo 772 B are shared with native THORChain/Maya signing and the doc says they probably cannot move. All of these are still present in RC19 and alpha. Removal is only valid after certificates give equal coverage, and 0x only once 6-B is signed. Malloc: _malloc_r 1,368 + _realloc_r 988 + _free_r 512 + _sbrk_r 36 = 2,904 B flash and __malloc_av_ 1,032 + mallinfo 40 = 1,072 B RAM. objdump shows the only callers are newlib's _svfiprintf_r and __ssprint_r, with no firmware caller. Whether printf ever reaches malloc at runtime is an open question from memory fw-717-ram-plan.
  - how to measure: Build RC19 with ethereum_contracts/{zx*,thortx,saproxy}.c and their callers compiled out, and diff the bin size. For malloc: stub _malloc_r/_realloc_r/_free_r to abort, then run the full emulator and pyk suite plus a printf stress test.
- [MEASURED] Larger candidates that need an owner decision: the confirming animation 15,851 B, 42 legacy ERC-20 rows in the coins table 10,416 B, and the Monero (about 20.2 KB named) and Hive (about 13.4 KB named) features. None of these is free. (animation 15,851; coins ERC-20 rows 10,416; Monero 20,152; Hive 13,360 B)
  - evidence: Sum of the 64 confirming_NN_data symbols = 15,851 B in both RC19 and alpha (nm). coins[] is 21,328 B for 86 rows (coins.def 44 + tokens.def 42), which is 248 B per row, so the 42 tokens.def rows = 10,416 B. They are old tokens (Golem, Gnosis, SingularDTV and so on). Their consumers (tokenByChainAddress in ethereum_tokens.c:74, GetCoinTable) were not checked, so removal may change the host protocol. Dormant UTXO rows: memory says about 22 rows (about 5.5 KB at 248 B per row) but I did not re-identify them. Monero named symbols in RC19: monero.c 1,232 + monero_tx.c 10,341 + monero_key_image.c 1,575 + fsm_msg_monero.h 7,004 = 20,152 B. Hive: hive.c 3,848 + fsm_msg_hive.h 9,512 = 13,360 B. These sizes are lower bounds, and removing a shipped chain is a product decision.
  - how to measure: Remove each in a branch and diff the bin; for coins rows grep consumers of coins[] with has_contract_address and run the pyk coin-table tests.
- [UNMEASURED] Honest net for flash: the no-regret displacements (6.5-8.1 KB) plus 497 B free give a budget of 7.0-8.6 KB. Against the ask of 7.6-13.9 KB the net runs from +1.0 KB (best case) to -6.9 KB (worst case). The no-regret items can cover only the low end. (net +1.0 KB to -6.9 KB (mid -2.9 KB))
  - evidence: Budget = 497 + (3,568 or 5,228) + 2,904 = 6,969 to 8,629 B. Net best = 8,629 - 7,580 = +1,049. Net worst = 6,969 - 13,900 = -6,931. Without the alpha port: ask 5,280-11,600, net +3,349 best and -4,631 worst. The mid case (ask 10,740 vs budget 7,799) is about -2,900 B. Closing the high case needs an owner-level trade such as the animation (15,851 B) or the 42 legacy tokens (10,416 B). The ask is mostly my estimates, and the displacement is unbuilt, so the net is a range, not a plan.
  - how to measure: After building each ask on a branch and each displacement on another, add the real byte deltas from CI image sizes. Do not claim fit until the combined RC19 build is under 655,321.
- [UNMEASURED] RAM ask against RC19's spare: 0.2-2.3 KB (stack mostly) against 2,388 B of static spare and 2,804 B of chain spare. It fits only if the asks stay small and nothing else claims the spare. (RAM ask about 0.2-2.3 KB vs spare 2,388 (static) / 2,804 (chain))
  - evidence: Solana multi-schema 0 to about 920 B stack (2 extra held schemas at about 460 B); Solana cert-bound lookup tables 0 to 600 B (estimate); F1 nested batches 'a few hundred B' (doc; I use 200-500); UR/V4/multicall mostly reuses ur_stream 224 + stored_metadata 1,976, add 0-300 B. Binding rules: static RAM growth X must be <= 2,388 and X + stack growth must be <= 2,804. The worst chain (fsm_msgSolanaSignTx, own frame 9,036 B) spends 2,816 B in the tail fsm_msgInitialize@11,936 > session_clear > storage_commit > storage_secMigrate > mnemonic_to_seed > ecdsa_verify_digest > bn_cmov (from check_stack_depth output). Cutting that tail would be a structural reclaim, but it only helps the chain gate, not the reserve gate.
  - how to measure: CI firmware build lines 'SRAM reserve' and 'Stack depth' per branch; arm-none-eabi-nm -S --size-sort for the bss deltas; check_stack_depth --top 10 for the chains.
- [MEASURED] RAM that is displaceable and measured today: malloc 1,072 B, the decoys 2,040 B (static in RC19), and the session caches (already cut in RC19, still big in alpha). The owner said arena moves are 'spooky to touch'. (malloc 1,072 B + decoys 2,040 B available; caches 2,075 B already spent in RC19)
  - evidence: RC19 nm: decoys.2 2,040 B (bss), __malloc_av_ 1,032 + mallinfo 40, bip39_cache 385 B (alpha 1,540), private_ckd_cache 920 B (alpha 1,840), signing_session_arena 8,352 B (alpha 5,952, Zcash 16 inputs +2,400). So the cache cuts of memory fw-717-ram-plan are already in RC19 (2,075 B) and not in alpha. canvas_buffer 16,384, frame_arena 12,302, decode_buffer 10,832 are the big holders. 4-bit canvas (8,192 B) is a rewrite of every draw primitive. Memory says do not touch it for an RC.
  - how to measure: CI SRAM line before and after each change; a decoys-on-arena change must run the PIN timing and memcmp_s tests.
- [MEASURED] Worst-case stack chains on RC19: the Solana SignTx path 14,944 B total, then GetFeatures 14,200, SolanaSignMessage 13,400, u2fhid_read 12,356, ERC-7730 ClearSignDefinitionChunk 11,832, EthTxAck 10,200, TypedDataValueAck 9,424. On alpha the order differs: SolanaSignTx 12,984, ClearSignDefinitionChunk 12,800, TypedDataValueAck 11,984, ClearsignAttestorSign 11,552. (RC19 14,944 B; alpha 12,984 B)
  - evidence: check_stack_depth.py top roots from R.depth and A.depth (scratchpad). RC19 worst chain starts reset_handler > main > exec > usbPoll > ... > handle_usb_rx > fsm_msgSolanaSignTx@344 > solana_buildIntentReview@9,416 > review_limits@10,176 > solana_review_emit@10,880 > confirm ... > fsm_msgInitialize@11,936 > session_clear > ... > bn_cmov. It is a static upper bound, not a device high-water mark (memory fw-stack-worst-chains). The memory note says ERC-7730 and Solana were about 12 KB on alpha c2028cbc1, and that is consistent with 12.8 KB now. The local run used alpha's stack-depth.json on the RC19 ELF with 5 'matches no function' notes. It passed, but CI's own config is the canonical one.
  - how to measure: check_stack_depth.py --top 10 on the CI ELF with the matching tools/stack-depth.json (CI step 'Stack depth gate'). Real high-water on a device needs instrumentation: UNMEASURED.
- [READ-FROM-DOC] Standing limits that cap coverage regardless of bytes: D-018 means no live per-transaction signer in releases, so Solana lookup-table accounts without a delegate signature (rank 3) need a new offline-cert path in firmware. Any-address (Safe) certificates reduce but do not remove the per-contract ceremony. The 20 'definition cannot close' rows cap strict coverage at 85.6%. Users are on 7.14.2/7.16, which get none of the 7.17 results. (strict ceiling 85.6% (119/139); today 25.2% strict, 33.8% weighted)
  - evidence: vault-cs-judge docs SWAPSPRO-CLEARSIGN-COVERAGE-20261209.md section 2 and the firmware-gaps README rank 3. The coverage plan prices no firmware item in bytes ('Firmware packages are not priced in bytes', its caveats). Its 56.8% for WP1-WP7 and the percentages after WP7 assume 7.17 or later. On 7.14.2 (61,189 B free but frozen) nothing new can be added. 7.16 has 5 B free.
  - how to measure: Recompute the percentage per firmware version from a row-level ledger (the plan's own critic asks for this). Replay the real history on 7.14.2, RC19 and alpha emulators.

### Unmeasured promises
- Any firmware ask fits in RC19: nothing was built, all ask prices are estimates (5.3-11.6 KB, or 7.6-13.9 KB with the alpha port)
- The 5,228 B displacement of 0x, THOR/Maya and Sablier native decoders: my named-symbol sum is 3,568 B and the doc gives no method
- The 2.3 KB alpha-to-RC19 port cost: no merged build exists
- SRAM and stack of the shipped 7.14.2 and v7.16.0 images: no ELF on disk
- Whether the malloc stack can be removed safely (printf-at-runtime question) and whether the 42 legacy ERC-20 coin rows have host consumers
- Whether the signed-schema language renders tuple, address[] and bytes[] (the firmware ABI engine supports them, the schema/compiler side is untested)
- Real device stack high-water mark (the 14,944 B figure is a static upper bound)
- Why the F5 split-route tx is refused although every command exists in uniswap_ur.c: not diagnosed, needs the emulator replay
- Whether Solana 0x26 / ATA-close housekeeping already passes as inert in firmware (could cost 0 B)

## What the signed-definition language can express vs what needs native firmware code (EVM 0x02/0x05/0x06/0x07, ERC-7730 programs, typed data, Solana KKSOLSC1) and classification of the 104 non-FULL swaps.pro actions

**Scope statement:** IN SCOPE (read, measured where noted): the language the device accepts, taken from the alpha firmware source 57c35e780 (headers and parsers for flat schemas 0x02/0x05, 0x06 names, 0x07 UR decoder, ERC-7730 programs, typed-data definitions, Solana KKSOLSC1), the Desktop builders, the production signed catalog sizes, and every one of the 104 non-FULL scored actions assigned to exactly one class. NOT in scope or NOT proven: I did not run a device or emulator, did not build any extension, did not measure flash or RAM for any proposed feature, did not read a 7.14.2 or 7.16 release source (7.16 behaviour comes from Desktop's version gates and the stale Oct-16 reference tree), and did not confirm what RC19 contains (embedded calls, capability 28, Safe any-address). The class of each row is my reading of the source against the row text, not a device result. The percentages are arithmetic from the classification, not measured coverage. The real answer to 'how much can move from firmware into signed data': A (59 rows, of which 22 need 7.17 and 9 are host-only) needs no new firmware; B (20 rows) needs a small number of generic extensions, 14 of them in the Solana language; C (7 rows) is genuine native code; D (18 rows) can never be FULL. Under the standing decisions users on 7.14.2 get none of the ERC-7730 rows and users on 7.16 get only about half of A.

## Language by firmware version (what a signed entry can say)

| Capability | 7.14.2 | 7.16 | 7.17 / alpha |
|--|--|--|--|
| Flat schema 0x02/0x05 (<=8 words, exact length, one contract) | UNMEASURED | yes (certified 0x03 envelope) | yes |
| 0x06 name, 0x07 UR decoder (<=4 tokens per entry), 0x04 Portals | UNMEASURED | yes | yes |
| ERC-7730 calldata program: tuples, arrays, bytes, strings, depth 8, 64 nodes, 64 elements, 64 display instr, 16 KiB | no | yes | yes |
| Embedded call (2 levels, also inside iteration), RECIPIENT/TX_VALUE flags | no | no | yes |
| Typed-data (EIP-712) definitions + settlement (Seaport) | no | no (Desktop turns it off) | yes |
| Zero-address definitions (13 hard-coded selectors; no token/amount scaling) | no | no | yes |
| Safe typed-call inner review (capability 28) | no | no | alpha; RC19 UNMEASURED |
| Solana KKSOLSC1 v1-3: one schema per tx, fixed-width args (u64,u8,pubkey,opaque32,lamports,token_amount,duration), <=8 args, <=4 accounts, <=256 B | UNMEASURED | yes | yes |

## Class counts (104 non-FULL scored actions)

| Class | Rows | Share |
|--|--|--|
| A existing language, signed entry only | 59 | 56.7% |
| B generic data-driven extension | 20 | 19.2% |
| C native decoder per protocol | 7 | 6.7% |
| D impossible by design (FULL) | 18 | 17.3% |

A split: 24 EVM feasible on 7.16 | 22 EVM need 7.17 | 4 Solana | 9 host-only (device already shows it).

## Rows by class (index = position in swapspro-coverage-20261209.json rows)

| Class | Row indices | What they are |
|--|--|--|
| A, EVM 7.16-feasible (24) | 11,15,16,19,20,71,78,138,111,112,113,139,142,145,146,147,149,151,84,37,79,136,125,127 | Lido submit, WETH deposit/withdraw, Pro Pass mint/voucher, Permit2.approve, sUSDe cooldown/unstake, V2 Router02 (address[]), NPM mint/increase, Aerodrome Router (Route[]), veAERO, Clanker (nodes UNMEASURED), Chainflip if Vault calls, UR entries per pair/chain, unlisted ERC-20 via token defs |
| A, EVM needs 7.17 (22) | 0,116,117,118,119,120 (typed data); 5,6,18,80,65,66,68,141,143 (embedded/flags); 7,82,83,129,130 (Safe); 109,110 (ERC-4626 any-address) | CoW order, Hyperliquid 5 types, EthFlow, 0x exec, SwapRouter02/Robinhood multicall, Safe batch and SafeTx, ERC-4626 |
| A, Solana (4) | 99,103,104,105 | USDPR token def, PaperAcid withdraw/claim/redeem |
| A, host-only (9) | 29,40,42,43,53,57,62,137,152 | THOR router build, NEAR sends, Relay router capture, Hive/Magi splits, Permit2 off-chain, NFT approve |
| B (20) | 26,85,86,87,88,91,92,93,94,96,97,98,106,107 (Solana language); 8,150 (any-address flag); 67,140 (packed path); 90 (known message); 9 (bytes-as-ABI) | see feature ranking |
| C (7) | 33,35,63,72,135,144,148 | Maya/Cosmos memo wiring, Magi vsc.call, UR/V4/Velodrome command streams |
| D (18) | 1,2,3,10,24,25,27,81,44,46,48,49,50,51,52,54,55,95 | digests, opaque swapData, opaque orderId, protocol-controlled address, encrypted amount, unsupported chain |

## Feature ranking (rows unlocked in the 104; bytes UNMEASURED)

| # | Feature | Rows | Row indices |
|--|--|--|--|
| 1 | Solana: several schemas / inert helpers per tx | 7 | 26,87,88,91,97,98,106 |
| 2 | Solana: native-program (Token-2022) schemas, 2-byte disc, opaque proof tail | 5 | 91,92,93,94,96 |
| 3 | Solana: variable-length fields (string/vec/option) | 4 | 85,86,96,26 |
| 4 | Command-stream dispatch (moves C to B, retires part of 7,290 B uniswap_ur) | 4 | 72,135,144,148 |
| 5 | Hash-preimage binding (D to B, recipe per protocol; Relay UNMEASURED) | up to 10 | 1,2,3,10,48,49,50,51,54,55 |
| 6 | Signed any-address flag (replace 13-selector table) | 2 | 8,150 |
| 7 | Packed-bytes path / slice formatter | 2 | 67,140 |
| 8 | Solana per-table LUT certificate (no live signer) | 2 | 26,107 |
| 9 | signMessage known-message table | 1 | 90 |
| 10 | bytes-as-ABI blob decode | 1 | 9 |

## Measured sizes

| Item | Value | Source |
|--|--|--|
| ERC-7730 production programs | 9,588 (9,304 calldata, 284 typed) | worker shared/production-erc7730-batch*.json |
| Program size | 317-1,756 B, median 434, p95 567 | same |
| Certified envelope | 663-2,261 B, median 1,002 | same |
| Live flat catalog | 6,953 entries (5,921 schema, 918 UR, 51 intent, 34 name, 29 Solana) | live-catalog-fresh.json 2026-12-09 |
| ERC-7730 interpreter object text | about 39.7 KB (indicative, Oct-30 branch build) | arm-settle-new .obj sizes |
| uniswap_ur / signed_metadata / solana object text | 7,290 / 11,956 / 14,342 B | same |
| sizeof (host 64-bit) Erc7730Workflow / SignedMetadata / SolanaInstrSchema | 5,344 / 1,976 / 448 B | sz.c on alpha headers |

### Findings
- [MEASURED] Four separate signed-definition languages exist on EVM, not one. They differ a lot in power. (1) Flat schema 0x02/0x05: at most 8 args, calldata must be exactly 4+32n bytes, every arg is one 32-byte word, one fixed contract address. (2) ERC-7730 program (calldata, kind 1): tuples, static and dynamic arrays, bytes, strings, depth 8, 64 type nodes, 64 array elements, 64 display instructions, 16 KiB program. (3) ERC-7730 typed data (kind 2). (4) Native decoder selectors (0x04 Portals, 0x07 Uniswap UR, pinned Safe MultiSend), which are firmware code picked by a signed id. 
  - evidence: Flat: lib/firmware/signed_metadata.c decode_v2_args (expected = 4+32*num_args, initial chunk must equal total) and include/keepkey/firmware/signed_metadata.h:12 (METADATA_MAX_ARGS 8). ARG formats there: raw, address, amount, bytes (one word), string, token_amount (<=10-char symbol), pinned address; arg value max 44 B, intent <=96 chars, title <=20. Program: include/keepkey/firmware/erc7730_abi.h:10-13 (MAX_NODES 64, MAX_DEPTH 8, MAX_ARRAY_ELEMENTS 64, MAX_PATH 16); erc7730_catalog.h:12 (PROGRAM_MAX_SIZE 16 KiB), :29 (MAX_DISPLAY_INSTRUCTIONS 64), :13 (transport chunk 1024); erc7730_capabilities.h (formatters 1 raw,2 amount,3 tokenAmount,4 nftName,5 date,6 duration,7 unit,8 enum,10 addressName,13 embedded call; display ops incl. iteration over one array; path steps index and every-element; slices NOT executed; conditions only 'optional', always shown). Alpha tree 57c35e780.
- [MEASURED] Answer to the coverage doc's open question 'does the schema language support tuple, address[] and bytes[]': the flat 0x02/0x05 schema does NOT. The ERC-7730 program language DOES, on 7.16 and later for calldata. So the 'schema-capability spike' (WP4) should target ERC-7730 programs, not 0x05 flat schemas. Uniswap V2 address[] path, Aerodrome Route[] and static-tuple exactInputSingle, veAERO arrays, and Clanker nested dynamic tuples (UNMEASURED node count) are all inside the existing program language. 
  - evidence: Flat parser reads one 32-byte word per arg (signed_metadata.c parse_v2_args, decode_v2_args); no tuple or array node. Program ABI node kinds include TUPLE and ARRAY (erc7730_abi.h:19-30, 'Arrays have exactly one child', dynamic arrays via UINT16_MAX). Production catalog already holds 9,304 calldata programs (317-1,756 B) in the worker's production-erc7730-batch*.json. Coverage doc 'Unverified items' and WP4 text claimed this was untested.
- [READ-FROM-DOC] Version split of the language (this is the real scope limit for current users). 7.16.0: ERC-7730 calldata programs, one level, no embedded calls, no typed data. 7.17.0: typed-data definitions, embedded calls (2 levels, also inside an array iteration), formatter flags RECIPIENT and TX_VALUE, zero-address 'any contract' definitions for a hard-coded selector list, Seaport-style settlement flag, Safe typed-call review (capability 28, alpha). Alpha adds nothing in the language beyond 7.17 except capability 28 and the alpha Safe pieces. 7.14.2: no ERC-7730 interpreter at all (first with it is 7.16.0). 
  - evidence: vault-cs-judge/projects/keepkey-vault/src/shared/erc7730-support.ts:18 ERC7730_MIN_FW='7.16.0', :33 ERC7730_TYPED_DATA_MIN_FW='7.17.0' (typed data OFF on 7.16 by owner decision 2026-10-16: 4.2x screens), :41 ERC7730_EMBEDDED_MIN_FW='7.17.0' ('7.16 refuses both'). erc7730-embedded.test.ts:101 'the service flag alone never lets an embedded definition reach 7.16'. Oct-16 reference tree /Users/highlander/keepkey-audit-rigs/issuer/fw has no EMBED_MAX_DEPTH and no settle/typed-iteration. alpha erc7730_workflow.h:121 ERC7730_EMBED_MAX_DEPTH 2. 7.14.2 behaviour of flat schemas is UNMEASURED (no 7.14.2 source here).
  - how to measure: Flash the emulator built from the 7.14.2 and 7.16 release tags and send a certified 0x03 flat entry plus a kind-1 program; read Features.capabilities (bit 4 = ERC-7730 runtime, bit 28 = Safe typed calls).
- [READ-FROM-DOC] The coverage doc's claim that SwapRouter02 / Robinhood / NPM multicall needs a native firmware decoder (FW-C) is contradicted by firmware tests: a real SwapRouter02 multicall (each bytes[] element an embedded call with its own signed definition) is clear-signed by the existing ERC-7730 language on 7.17. Same for 0x AllowanceHolder.exec into Settler, CoW EthFlow, Safe creation, and a Safe running a multicall two levels deep. These are signed-data only, but need 7.17, one definition per inner selector, and the inner definitions fetched at signing time. 
  - evidence: deps/python-keepkey/tests/test_msg_ethereum_erc7730_runtime.py:2279 test_717_every_multicall_step_is_clear_signed (and :2268 refuses an 'extended' definition); unittests/firmware/erc7730_catalog.cpp:3344 'G02: the real SwapRouter02 multicall (tx 0x27ee4abb...)' and :3389 depth limit test; catalog verifier comment erc7730_catalog.c:871 '7.17: an embedded call in an iteration (a multicall's bytes[])'. Desktop fixtures src/bun/erc7730-embedded.fixtures.json: 15 TEST-root programs, 586-1,019 B each (safe_factory 644, router02_multicall 674, zeroex_exec 658, cow_ethflow 851, safe_exec 1,019). Not run on a physical device by me.
  - how to measure: Run scripts/emulator/test_safe_clearsign.py and the test_717_* tests against a kkemu built from the RC19 head; count screens through DebugLink.
- [MEASURED] Hard-coded firmware tables still sit inside the 'data' path. Zero-address (any contract) definitions work only for 13 selectors compiled into firmware: 9 Safe functions (6a761202, 0d582f13, f8dc5dd9, e318b52b, 694e80c3, 610b5925, e009cfde, e19a9dd9, f08a0323) and the ERC-4626 four (6e553f65, 94bf804d, b460af94, ba087652). Any-address definitions may NOT name a token, scale an amount, or use unit/ticker; ERC-4626 amounts are raw. So Safe.setDomainVerifier (0x3365582c), Aerodrome gauge calls, and any new generic class need a firmware change today, and ERC-4626 rows can reach FULL only with raw-unit amounts. 
  - evidence: erc7730_catalog.c:1659 any_address_selector, :766 vault_selector, :777-790 any_address_formatter_ok. 0x3365582c is absent from both lists. The coverage JSON 'unverified' list itself asks whether the Safe any-address certificate covers setDomainVerifier 0x3365582c.
- [MEASURED] Solana language limits (alpha): ONE schema applies per transaction and every other instruction must be inert or a signer-account companion; schema args are fixed-width only (u64, u8, pubkey, opaque32, lamports, token_amount, duration), max 8 args, 4 shown accounts, discriminator <=8 B, template <=96 chars, payload <=256 B, data must be consumed exactly. No u16/u32/bool/i64, no string/vec/option, no tail. Schemas never override native decoders, so Token-2022 extension opcodes cannot be described. Lookup-table accounts require a per-transaction signature over the tx hash (KeepKeySolanaTxAccounts/1), which is a live per-tx signer and conflicts with D-018; max 8 LUT accounts. Alpha SOL_MAX_INSTRUCTIONS is 16 (release candidates were raised to 24 per owner memory). 
  - evidence: lib/firmware/solana.c schema_applies (match rules, 'Discriminator + args must consume the data EXACTLY', 'Schemas never override a native decoder', ambiguity returns false), solana_schemaArgWidth, solana_lut_accounts_verify (kTag 'KeepKeySolanaTxAccounts/1' + sha256 of tx). include/keepkey/firmware/solana.h:39 SOL_MAX_LUT_ACCOUNTS 8, :43 SOL_MAX_INSTRUCTIONS 16, :255-261 limits. Desktop builder src/bun/solana-certified-schema.ts:48-66 (MAX_ARGS_V2 8, MAX_ACCOUNTS 4, MAX_PAYLOAD_BYTES 256, ARG_* types 1..7). Memory fw-717-ram-plan: Solana 24 decided 12-03.
- [MEASURED] Per-entry size on the wire (measured from the live signed artifacts): ERC-7730 production programs 9,588 total (calldata 9,304, typed data 284); program 317-1,756 B, median 434, 95th percentile 567; certified envelope 663-2,261 B, median 1,002. Fixtures for embedded calls 586-1,019 B envelope. Live flat catalog: 6,953 entries (5,921 evm schema, 918 uniswap-ur, 51 intent, 34 name, 29 Solana). The 16 KiB program ceiling is about 9x the largest signed program, so size is not what limits the language. 
  - evidence: Computed from /Users/highlander/keepkey-toolchain/worker-b78/worker/shared/production-erc7730-batch{4,4b,5-B,5-C,6-A,7-A,7-B,7-C,8}.json (program_hex, certified_envelope_hex) and /private/tmp/claude-501/s/029307675772/scratchpad/live-catalog-fresh.json (fetched 2026-12-09 18:33).
- [MEASURED] Per-entry RAM at parse/review time. Host (64-bit) sizeof on alpha 57c35e780 headers: Erc7730Workflow 5,344 B (contains loader 848 and ABI stream 1,672 via its members as separate statics/lease; ARM CI figure for active_workflow was 3,792 B on RC), Erc7730CatalogVerifier 1,016, SignedMetadata 1,976 (ARM CI stored_metadata 1,656), SolanaInstrSchema 448, SolanaParsedTx 6,328, SolanaParsedInstruction 264. The binding RAM constraints are NOT per-entry: reserve gate 16,384 B (spare 1,896 on RC13-retire-EOS, 1,272 after RC14), worst stack chain about 12.1-12.3 KB (ERC-7730 definition chunk, Solana SignTx). A bigger language costs static RAM once, not per entry. 
  - evidence: Compiled sizeof probe /private/tmp/claude-501/s/029307675772/scratchpad/sz.c (host clang, 64-bit pointers, so ARM is smaller where pointers appear; NOT an ARM measurement). ARM numbers READ from memory notes fw-717-ram-plan-20261203.md and fw-stack-worst-chains.md (CI ELF, RC13/RC14, not alpha 57c35e780).
  - how to measure: Build alpha for ARM in CI and run tools/check_sram_budget.py plus arm-none-eabi-nm --size-sort on the ELF; static-analyse stack chains as in fw-stack-worst-chains.
- [MEASURED] Flash cost of the language (indicative only, not alpha): ERC-7730 interpreter object text about 39.7 KB (catalog 10,003; workflow 8,749; settle 4,935; program 4,114; field 3,179; abi_stream 2,772; abi 2,530; format 1,393; capabilities 1,216; condition 550; tx 288). Native UR decoder uniswap_ur.c 7,290 B; signed_metadata.c 11,956; solana.c 14,342 (all Solana, not only schemas); eip712_stream.c 20,681. A feature the size of the Seaport settle module is about 4.9 KB, which is more than twice what RC19 has free (497 B). 
  - evidence: arm-none-eabi-size on /Users/highlander/keepkey-toolchain/arm-settle-new/lib/firmware/CMakeFiles/kkfirmware.dir/*.c.obj (a Seaport-settle branch ARM build dated 2026-10-30, per-object text incl. rodata, pre-link, not LTO). Not the alpha 57c35e780 or RC19 image. RC19 497 B free and alpha +2.3 KB come from the task statement and memory fw-717-rc18 (1,249 B free on RC18).
  - how to measure: Same objdump/size method on a CI ARM build of alpha 57c35e780 and RC19; batch 7 used this method for its -5,228 B figure.
- [READ-FROM-DOC] CLASSIFICATION RESULT of the 104 scored non-FULL actions (the 14 NA rows excluded; 153 rows = 35 FULL + 104 non-FULL scored + 14 NA). A = expressible today: 59. B = needs a generic data-driven language extension: 20. C = needs a native decoder for one protocol: 7. D = impossible by design (FULL unreachable): 18. A is split: 24 EVM rows feasible on 7.16 (flat or program), 22 EVM rows that need 7.17 (typed data, embedded calls, any-address), 4 Solana rows, 9 rows that need only host changes because the device's native decoders already show them. (A 59 / B 20 / C 7 / D 18)
  - evidence: Row-by-row table in tables, built from /Users/highlander/keepkey-audit-rigs/swapspro-coverage-20261209.json (rows with level != FULL and != NA, 104 of them, all assigned) against the firmware limits above; script /private/tmp/claude-501/s/029307675772/scratchpad/cls.py. Class is my reading of the source, not a device run: every A/B/C row is unverified on hardware.
- [READ-FROM-DOC] Strict-coverage arithmetic implied (NOT measured coverage, an upper bound from the classification): 35 FULL today / 139 scored = 25.2%. Doing every A row gives 94/139 = 67.6% (all 22 7.17-only rows assume users are on 7.17). For users on 7.16 only the 24 EVM-7.16 rows, 4 Solana rows and 9 host-only rows are reachable: 72/139 = 51.8%. A+B+C = 121/139 = 87.1% is the language ceiling; D = 18 rows cannot be FULL. The audit's own ceiling was 119/139 = 85.6%, so the two agree within 2 rows, but they split firmware work differently: the audit lists 18 'firmware' rows; by my classification only 7 are native decoders and 20 are a few generic extensions. (A-only 67.6% (7.17), 51.8% (7.16); A+B+C ceiling 87.1%)
  - evidence: Counts above plus coverage doc section 2 ('honest ceiling 119/139 = 85.6%'). Each row is untraced and unverified on hardware per the coverage doc's own risk note.
- [READ-FROM-DOC] Where the audit and my classification DISAGREE (so the owner is not told 'firmware needed' when data suffices): (1) multicall rows 65,66,68,141,143 are A on 7.17, not firmware. (2) Clanker deployToken (84) is A (program nested dynamic tuples), node budget 64 UNMEASURED. (3) SafeTx inner decode (row 129; F2) already exists on alpha as capability 28, and RC19 status is UNMEASURED. (4) Safe any-address list already includes setFallbackHandler f08a0323 (row 7) but not setDomainVerifier (row 8). (5) 0x (rows 18, 80) is A but only on 7.17; 7.14.2/7.16 users stay BLIND. Opposite direction: the audit counts Solana multi-schema, Token-2022 and strings as 'signing-ceremony' work, but each needs a firmware change first (class B). 
  - evidence: Sources in findings 3-6 and 9; coverage doc WP lists FW-A to FW-E and row fixes for rows 7,8,65,66,68,84,129,141,143.
- [READ-FROM-DOC] Class B (20 rows) collapses into FEW features. Solana language extensions cover 14 of the 20: (S2) several schemas / inert helpers per tx [rows 26,87,88,91,97,98,106 = 7]; (S4) Token-2022 and other native-program instruction schemas with a 2-byte discriminator and opaque proof tail [91,92,93,94,96 = 5]; (S5) variable-length fields string/vec/option [85,86,96,26 = 4]; (S3) per-table lookup-table certificate without a live signer [26,107 = 2, plus the router-swap LUT rows outside the 153-row table]. The other 6: signed any-address flag replacing the hard-coded selector list [8,150]; packed-bytes path/slice formatter for Uniswap exactInput paths [67,140]; signed signMessage known-message table [90]; bytes-as-ABI blob decode for TWAP staticInput [9]. 
  - evidence: Row assignments in tables. Solana row facts: coverage rows 85-88, 91-98, 106-107, 26. u16/u32/bool types (gap rank 1, 5 of 16 requests on 12-09) unlock 0 of the 104 because PaperAcid 'open' is not a row in the 153-action audit: the audit and the owner's real-traffic gap list are different universes.
- [UNMEASURED] Ranking of language features by rows unlocked (rows within the 104). Bytes per feature are UNMEASURED; nothing has been built. 1) Solana multi-schema/inert helpers: 7 rows. 2) Token-2022 extension schemas + opaque tail: 5 rows. 3) Solana variable-length fields: 4 rows. 4) Command-stream dispatch (byte array selects an ABI program for the parallel bytes[] element; would turn the 4 native UR/V4 rows 72,135,144,148 plus Velodrome UR into data and could retire part of uniswap_ur.c 7,290 B, but cross-command safety checks (recipient, amount continuity) still need a constraint language, so this is a real design, not a table): 4 rows. 5) Hash-preimage binding (device hashes a host-supplied struct and checks it equals the digest/orderId field, then shows the struct; needs the exact hash recipe per protocol, Relay's orderId recipe is UNMEASURED): up to 10 D rows (CoW 1,2,3,10; Relay 48,49,50,51,54,55). 6) any-address signed flag: 2 rows. 7) packed-path formatter: 2 rows. 8) per-table LUT cert: 2 rows. 9) known-message table: 1. 10) bytes-as-ABI: 1. By rows per feature the Solana bundle (S2+S4+S5+S3) is by far the best: 14 rows from one Solana-language change. 
  - evidence: Counts from tables. Size analogs only: Seaport settle module 4,935 B object text; batch 7 measured 5,228 B freed by deleting 0x, THOR/Maya, Sablier native decoders (handoff clearsign-firmware-gaps README, open question 3); RC19 has 497 B free.
  - how to measure: Prototype each extension on alpha as its own branch, ARM-build in CI, record flash/SRAM/stack deltas against alpha 57c35e780 with check_sram_budget.py (one feature per branch, as done for the 7.17 limit raises).
- [READ-FROM-DOC] Class C (7 rows) is small: Maya BTC memo routing (33) and Cosmos memo routing (35) are wiring to parsers that already exist; Magi vsc.call custom_json renderer (63); Uniswap/Aerodrome command-stream decoders: token-agnostic UR (135), Zora PERMIT2_TRANSFER_FROM (72), V4 PositionManager action stream (144), Velodrome-layout UR (148). The UR family can be moved to B only if a dispatch language is designed (feature 4 above). 
  - evidence: Coverage rows 33,35,63,72,135,144,148; gaps README row 8 and 'Aerodrome Universal Router' section (commands 0x0b, 0x08, packed path token|flag|token); include/keepkey/firmware/uniswap_ur.h (UR_MAX_STEPS 8, UR_MAX_HOOKS 3, UR_V4_MAX_PATH 4); signed_metadata.h METADATA_MAX_TOKENS 4 means one 0x07 entry names at most 4 tokens, so 'any pair' via entries is per-pair, never generic.
- [READ-FROM-DOC] Class D (18 rows): FULL is impossible because the device cannot see what the value means. CoW uid/hash rows 1,2,3,10 (digest); LI.FI rows 24,25,27 and batch dynamic-router row 81 (inner swapData callData is opaque and changes per quote); Relay deposit family 48,49,50,51,52,54,55 (destination and recipient sit in an opaque orderId; multicall is variable length); deposit-address authenticity 46 (protocol controls the address); confidential transfer 95 (amount is encrypted); NEAR sell side on unsupported chains 44 (not a language question; the device has no signer). Most can still move BLIND to PARTIAL with class-A entries; only the hash-preimage feature (previous finding) could change some to FULL. (18)
  - evidence: Coverage doc section 2 'Gaps a signed definition cannot close (20 actions)' lists the same families; classification in tables. Row 37 (Chainflip) is A only if Pioneer emits Vault calls rather than a plain send to a channel address (UNMEASURED).
- [READ-FROM-DOC] Limits that are NOT in the language but cap coverage under the standing decisions: (a) sign-per-contract means ERC-20 rows 125 and 127 (unlisted tokens) can only reach FULL with a per-token signed TOKEN definition, or Desktop-only decimals (device shows raw base units; the device cannot know decimals). (b) D-018 forbids the only existing Solana LUT mechanism (per-tx attestation), so LUT-dependent swaps (Jupiter/Raydium/PumpSwap routers) are blocked until a per-table certificate is designed. (c) Embedded, typed-data, any-address and Seaport features are 7.17 only, and typed data is deliberately OFF on 7.16. (d) RC19 has 497 B free, so any B or C feature needs a named displacement. (e) Display cost: an iteration shows its fields once per element (up to 64 elements, 64 instructions) and Safe MultiSend is capped at 64 calls; the screen count per transaction has no constant bound and is UNMEASURED. 
  - evidence: erc7730-support.ts:18-41; solana.c solana_lut_accounts_verify; erc7730_abi.h:12; safe_batch.c (64-call limit); GOLD-ALPHA-EMULATOR-RESULT.md (raw base units, no decimals); standing decisions in the task.
  - how to measure: Screen count: run the worst real multicall and the 64-call MultiSend vector on the emulator and count DebugLink screens.

### Unmeasured promises
- Nothing in class A, B or C has been run on a device or emulator by this analysis; every row class is a source reading. Measure by running each row's real transaction on a kkemu built from the RC19 head and recording DebugLink screens.
- What RC19 actually contains (embedded calls, capability 28 Safe typed review, any-address list) is UNMEASURED; read Features.capabilities from an RC19 emulator.
- 7.14.2 and 7.16 release behaviour of flat 0x03 certified entries is UNMEASURED (no release source read here); build kkemu from each release tag and send one entry.
- Flash and SRAM cost of every proposed extension (Solana bundle, dispatch, preimage binding, any-address flag, packed path, known-message, per-table LUT cert) is UNMEASURED; only analogies exist (settle 4.9 KB, batch-7 5,228 B freed, RC19 497 B free). Prototype one branch per feature and ARM-build in CI.
- Clanker deployToken fitting in 64 ABI nodes is UNMEASURED; compile the real ABI with python-keepkey erc7730_compiler and run the capability check.
- Worst-case screen count for iteration programs (64 elements, 64 display instructions, 64-call MultiSend) is UNMEASURED; run the worst vector and count screens.
- Relay orderId and CoW uid hash recipes (needed for preimage binding) are UNMEASURED; Relay has not published the preimage structure in anything I read.
- Whether Pioneer emits Chainflip Vault calls (row 37), whether the Raydium USDPR swap uses a v0 lookup table (row 107), and the sUSDai contract and ABI (row 113) are UNMEASURED.
- How many production ERC-7730 programs contain embedded calls was not counted; count with programHasEmbeddedCall in worker/shared/erc7730-catalog.ts.
- The strict percentages (67.6%, 51.8%, 87.1%) are classification arithmetic, not measured coverage; they assume every row reaches FULL once its feature exists, and the audit itself says the figures are accurate only to within one row.

## Ledger and Trezor clear-signing baseline (measured 2026-12-09) and a measurable definition of "more coverage than Ledger and Trezor"

**Scope statement:** In scope and done: file-level counts of the public ERC-7730 registry at one commit (292f2b586c, 2026-12-09); a source read of Trezor's firmware (trezor-firmware master 36654ae58, 2026-12-09) for Ethereum clear signing, typed data and Solana; the public Ledger and Trezor docs and blogs (fetched 2026-12-09); and the owner's Ledger photos (12-09, via the comparison doc). Not done: no Ledger or Trezor device or emulator run (no Speculos or Trezor emulator), no read of Ledger's app-ethereum or app-solana source, no check of what each vendor actually deploys to devices (registry contents are only an upper bound), no check of the Trezor definitions server, no real-traffic corpus, and no KeepKey screens for the GOLD and Aerodrome operations. The Ledger Flex result is one sample at an unrecorded app version. Trezor firmware master may be ahead of the shipped 2.12.x. I did not read the full swaps.pro audit table or the architecture docs, and the audit's 25.2% and 33.8% are not volume-weighted. Nothing was edited, committed, pushed or sent externally; the only network use was public web pages and cloning two public repos into the scratchpad.

## Dated comparison (2026-12-09). Method: M = measured by me (registry clone / Trezor source), D = read from vendor docs, O = owner photo, ? = not verified

| Case | Ledger (Ethereum / Solana app) | Trezor (Safe 3/5/7, Model T, fw 2.12.4+) | Source |
|--|--|--|--|
| Unknown ERC-20 transfer | BLIND + warning; To = token contract; no recipient or amount (O, GOLD on Flex). Tokens in Ledger's own list are clear (D) | Built-in transfer format: recipient shown, amount shown, unknown-token warning when no definition (M, not run) | LEDGER-COMPARISON-20261209.md; trezor-firmware clear_signing_definitions.py |
| Unknown ERC-20 approve | BLIND (D, design-guidelines example) | Built-in approve format with unlimited threshold (M) | Ledger design guidelines; Trezor source |
| Unknown contract call | BLIND, setting must be enabled (D, O) | Not clear-signed: raw calldata chunks shown, then ETH amount (M); Trezor guide says 'hash / Data Present' | sign_tx.py; Trezor guide |
| Known contract with a registry descriptor | Clear, after Ledger's scheduled update (D) | Clear if its server signs the definition (M source path; coverage count ?) | Ledger validate-submit; Trezor find_display_format |
| EIP-712, no descriptor | Blind or raw values (D, README) | Field-by-field generic display, no registry needed (M) | app-ethereum README; sign_typed_data.py |
| Aerodrome Universal Router execute | BLIND (O); no registry descriptor (M) | No registry descriptor (M); long calldata skips clear signing (M) | registry grep; sign_tx.py:176 |
| Solana known DEX (Jupiter v6, Kamino, OKX) | Clear when every instruction has a descriptor (D, app 1.17.0+) | Raw program id + data + accounts (M) | Ledger blog 2026-11-16; Trezor instructions.py |
| Solana unknown program | Whole transaction BLIND (D) | Raw view, optional blind-skip (M) | same |
| Token-2022 | ? not found in Ledger sources | Program id is in Trezor's native list (M); extensions ? | trezor instructions.py |
| Hive | Community Ledger app, 2022 (D, not current-checked) | Not supported (D) | trezor.io hive pages |

## Registry coverage of swaps.pro protocols (registry at 292f2b586c; upper bound for both vendors)

| Protocol | In registry? | Detail |
|--|--|--|
| Lido | Yes | stETH, wstETH (+L2), WithdrawalQueue |
| LI.FI | Yes | Diamond, 53 deployments, 74 formats |
| 0x | Partial | AllowanceHolder filed under 'socket': 6 chains (1, 10, 130, 8453, 42161, 57073), 1 format. Settler: not found |
| Uniswap | Partial | V2 Router02, V3 SwapRouter / Router02, NFT manager, Permit2; no Universal Router |
| Permit2 | Yes | approve on 10 chains; plus an EIP-712 file |
| Safe | Yes (outer call) | execTransaction for 1.3.0 / 1.4.1 / 1.5.0 on 7 chains; inner decode unverified |
| CoW | Partial | EthFlow mainnet only; no GPv2 Order typed data (the 'ophis' file is a different contract set) |
| THORChain | Partial | Router on chain 1 only |
| Relay | Partial | RelayDepository on chain 1 only (9 formats) |
| Hyperliquid | Partial | 1 EIP-712 type (Withdraw) + CCTP extension on 42161 |
| Aerodrome | No | only AERO / VELO permit token files |
| Meteora, Token-2022, Hive | No | outside ERC-7730 |

## Measured counts
| Item | Value | Source |
|--|--|--|
| Entities | 110 | registry/ dirs at 292f2b586c |
| Calldata descriptor files | 1,613 | same |
| EIP-712 descriptor files | 354 | same |
| Unique contract addresses / chains | 1,386 / 152 | scripted parse |
| Trezor built-in Solana programs | 8 | trezor instructions.py |
| Ledger Solana corpus | 57,324 tx / 40 programs | Ledger blog 2026-11-16 |
| swaps.pro audit | 35 FULL / 24 PARTIAL / 74 BLIND / 6 NONE of 139 | SWAPSPRO-CLEARSIGN-COVERAGE-20261209.md |

Sources: https://github.com/ethereum/clear-signing-erc7730-registry ; https://developers.ledger.com/docs/clear-signing/overview ; https://developers.ledger.com/docs/device-app/integration/design-guidelines/transactions ; https://github.com/LedgerHQ/app-ethereum ; https://www.ledger.com/blog-solana-clear-signing ; https://donjon.ledger.com/lsb/024/ ; https://trezor.io/blog/news/clear-signing-comes-to-trezor-our-flagship-security-feature-of-2026 ; https://trezor.io/guides/sending-receiving-staking-funds/interacting-with-smart-contracts/clear-signing-on-trezor ; https://docs.trezor.io/trezor-firmware/common/ethereum-definitions.html ; https://github.com/trezor/trezor-firmware

### Findings
- [MEASURED] The shared ERC-7730 registry (stewardship moved from Ledger to the Ethereum Foundation on 2026-05-12) is large but narrow: 110 entities, 1,613 calldata descriptor files, 354 EIP-712 descriptor files, 25 common files. (110 entities / 1,613 calldata + 354 EIP-712 files / 1,386 unique contract addresses on 152 chains)
  - evidence: MEASURED by cloning ethereum/clear-signing-erc7730-registry at commit 292f2b586c (committed 2026-12-09T10:48Z) and counting files under registry/*/. Scripted count of context.contract.deployments: 2,176 (chainId,address) pairs, 1,386 unique addresses, 152 chains; 344 EIP-712 deployment pairs; 1,917 format entries (function or message formats). The count is skewed by per-vault morpho files and per-token permit files. Ledger docs: https://developers.ledger.com/docs/clear-signing/overview. Repo: https://github.com/ethereum/clear-signing-erc7730-registry
  - how to measure: Re-clone and rerun a count of registry/*/calldata-*.json and eip712-*.json plus deployments. Script is at /private/tmp/claude-501/s/029307675772/scratchpad/count.py. Re-run on a fixed date.
- [UNMEASURED] Which descriptors reach a Ledger or Trezor device is NOT the same as what is in the registry. Ledger says a merged descriptor reaches Ledger Wallet 'after the next scheduled update'. Trezor serves signed definitions from its own server. 
  - evidence: READ-FROM-DOC: Ledger docs (validate-submit, how-does-it-work, searched 2026-12-09) give no review time and no count of descriptors actually deployed to devices. Trezor guide https://trezor.io/guides/sending-receiving-staking-funds/interacting-with-smart-contracts/clear-signing-on-trezor says a contract needs a published ERC-7730 descriptor, otherwise it falls back to hash / 'Data Present'. Trezor firmware master (36654ae58, 2026-12-09) find_display_format tries built-ins, then definitions in the request, then a definition request over the wire, and decodes them with decode_definition (signed-blob path). I could not read the host-side service, so which registry entries Trezor signs is unknown.
  - how to measure: Take a fixed list of real contract+selector pairs. Run each through Ledger Wallet and Trezor Suite on a real or emulated device, and record clear / partial / blind. Alternatively call Trezor's definitions endpoint with chainId + address + selector and count hits.
- [MEASURED] Registry coverage of the swaps.pro protocols (the registry is the upper bound for what Ledger and Trezor can show). Covered: Lido (stETH, wstETH, withdrawal queue), LI.FI Diamond (53 deployments, 74 formats), Permit2 (calldata approve on 10 chains, plus an EIP-712 file), Uniswap V2 Router02 / V3 SwapRouter / V3 Router02 (1 chain) / NFT position manager, Safe 1.3.0/1.4.1/1.5.0 execTransaction (via common-Safe.json, 7 chains), WETH (4 chains), 0x-family AllowanceHolder (filed under entity socket: 6 chains, 1 format, address 0x50c4E75a...), CoW EthFlow (1 chain: mainnet), THORChain router (mainnet only, deposit/depositWithExpiry), Relay RelayDepository (mainnet only, 9 formats), Hyperliquid (1 EIP-712 type Withdraw on chains 1 and 42161, plus the CCTP extension on 42161). NOT found: Universal Router (no 'execute(bytes commands' descriptor; the router addresses 0xcaf22ce3... and 0x66a9893c... appear only in test fixtures), Aerodrome / Velodrome (only AERO and VELO permit-token files), CoW GPv2 Order typed data (only an unrelated 'ophis' GPv2 file for chains 10/130/4663/5042), Meteora and Jupiter (Solana is outside ERC-7730), Hive. 
  - evidence: MEASURED by grep and JSON parse of the registry clone at 292f2b586c. Paths: registry/lido/, registry/lifi/calldata-LIFIDiamond.json, registry/uniswap/, registry/safe/common-Safe.json, registry/cow-protocol/calldata-CoWSwapEthFlow.json, registry/thorchain/calldata-THORChainRouter.json, registry/relay/calldata-RelayDepository.json, registry/hyperliquid/, registry/socket/calldata-AllowanceHolder.json. Whether a given descriptor passes Ledger's or Trezor's device limits is UNVERIFIED.
  - how to measure: For each swaps.pro action row (153 in /Users/highlander/keepkey-audit-rigs/swapspro-coverage-20261209.json) record the real (chainId, to, selector) and test membership in the registry index. Count the share of rows matched. This gives an upper bound for Ledger and Trezor on swaps.pro traffic.
- [READ-FROM-DOC] Owner evidence 12-09: on a Ledger Flex-class device, a GOLD ERC-20 transfer and an Aerodrome Universal Router swap were both BLIND. Neither recipient nor amount appeared; the 'To' line was the token contract or the router, and only a transaction hash was shown. Message signing was refused until blind signing was enabled. 
  - evidence: READ-FROM-DOC: /Users/highlander/keepkey-toolchain/vault-cs-judge/docs/LEDGER-COMPARISON-20261209.md (photos IMG_1910 to IMG_1915). This matches the registry result: the Universal Router has no descriptor. KeepKey's screens for the same two operations were NOT RECORDED, so there is no like-for-like KeepKey result yet. One sample, one device, one app version (version not recorded).
  - how to measure: Photograph the same two operations on KeepKey alpha and on 7.14.2/7.16, and record the Ledger Ethereum app version and Trezor firmware version.
- [READ-FROM-DOC] Ledger unknown ERC-20 transfer or approve: blind signing with a warning, behind a blind-signing setting that is off by default. 
  - evidence: Ledger design guidelines (https://developers.ledger.com/docs/device-app/integration/design-guidelines/transactions, fetched 2026-12-09) require a standard blind-signing warning sequence and the setting off by default. The page's example is an unknown ERC-20 approve where 'the user cannot understand that they are signing a token approval'. The hw-app-eth library notes that unresolved token metadata falls back to blind signing. Tokens with metadata in Ledger's own token list are clear-signed; I did not verify the size of that list.
  - how to measure: Send a transfer of a token outside Ledger's list (GOLD is such a case, per the owner photos) and record the screens. Done once on 12-09.
- [MEASURED] Trezor unknown ERC-20 transfer: the firmware has a built-in transfer(address,uint256) and approve(address,uint256) display format that works with no registry entry. It shows 'To' and an amount, and for an unknown token shows an unknown-token warning (require_confirm_unknown_token). So the recipient IS shown, which the Ledger did not do for GOLD. The amount is raw units or 'Wei' because decimals are unknown. 
  - evidence: MEASURED from source: trezor-firmware master 36654ae58 (2026-12-09), core/src/apps/ethereum/clear_signing_definitions.py (TRANSFER_DISPLAY_FORMAT, APPROVE_DISPLAY_FORMAT with an unlimited threshold), clear_signing.py TokenAmountFormatter, layout.py:132. Token info comes from signed Ethereum definitions built from CoinGecko (https://docs.trezor.io/trezor-firmware/common/ethereum-definitions.html, searched 2026-12-09). NOT run on a device.
  - how to measure: Run Trezor's emulator (core/emu) with the GOLD transfer. Record whether the recipient is shown and what amount text appears.
- [MEASURED] Trezor unknown contract call: after clear signing fails, the firmware streams and confirms the raw calldata in chunks (_confirm_data_chunks), then shows the ETH amount. Raw data is visible but not decoded. Trezor's own guide calls this fallback 'blind signing (hash / Data Present) with the usual warning'. 
  - evidence: MEASURED from source: core/src/apps/ethereum/sign_tx.py lines 140-235 (try_confirm, then data chunks). READ-FROM-DOC: the Trezor guide URL above. Clear signing cannot stream long calldata: 'if len(initial_data) < data_length: clear_signed = False', so large calldata (for example, Universal Router with big command bytes) skips clear signing in this version.
  - how to measure: Feed the Trezor emulator a Universal Router execute call and record the screens.
- [MEASURED] Trezor has a generic on-device ERC-7730 interpreter with nested calldata and multicall subcalls ('Subcall #1', '#2'), host-delivered signed display formats, and four built-in families (ERC-20 approve/transfer, WETH wrap/unwrap, staking, yielding vaults). This is the closest architecture to KeepKey's signed-definition model. 
  - evidence: MEASURED from source: core/src/apps/ethereum/clear_signing.py (1,672 lines; _expand_calldata_field), clear_signing_definitions.py (276 lines), yielding.py, yielding_vaults.py, staking.py at trezor-firmware 36654ae58. The launch post is dated 2026-09-07 (https://trezor.io/blog/news/clear-signing-comes-to-trezor-our-flagship-security-feature-of-2026). The guide lists Model T, Safe 3, Safe 5 and Safe 7 on Universal firmware 2.12.4 or later; Model One is excluded. Launch protocols named: 1inch, Aave, Benqi, Corestake, Ethena, Hyperliquid, Lido, LiFi, Lombard, OpenCover, YieldXYZ, Kiln, P2P. No coverage count is published; master may be ahead of the shipped 2.12.x.
  - how to measure: Diff the shipped firmware tag against master. Query the definitions service for the swaps.pro (chain, to, selector) list.
- [MEASURED] EIP-712 typed data: Trezor's firmware shows typed data field by field for any schema, with no registry needed. It has a per-value confirm (confirm_typed_value), an optional message hash, and confirm_typed_data_final. Ledger shows fields only when a filtering descriptor exists; per the app-ethereum README, without one 'every value is shown raw, which is blind signing'. Ledger's own EIP-712 coverage (Permit2 and others) depends on registry eip712 files. 
  - evidence: MEASURED from source: trezor-firmware core/src/apps/ethereum/sign_typed_data.py (confirm_typed_value at lines 383-424). READ-FROM-DOC: https://github.com/LedgerHQ/app-ethereum README (fetched 2026-12-09). Ledger docs say an eip712 descriptor is required, otherwise a blind-signing fallback. Trezor disclosed an EIP-712 domain-spoofing issue (reported 2026-03-21): https://trezor.io/vulnerability/eip-712-domain-spoofing-via-double-fetch. Whether this is fixed in the shipped firmware is UNVERIFIED. The exact Ledger Flex prompt for an unknown typed message was NOT reproduced.
  - how to measure: Sign a CoW GPv2Order, a Hyperliquid UsdSend and a Permit2 PermitSingle on a Ledger and a Trezor emulator or device, and record what each shows.
- [MEASURED] Safe: the registry has execTransaction descriptors for Safe 1.3.0, 1.4.1 and 1.5.0 (7 chains), so Ledger and Trezor can show the outer Safe call: to, value, data, operation and gas fields. Whether the inner call is decoded is unproven; the descriptors have no calldata-typed nested field for 'data' that I verified. Safe typed-data signing (SafeTx EIP-712) has eip712-Safe files. 
  - evidence: MEASURED: registry/safe/common-Safe.json (formats include execTransaction and the owner-management functions) and registry/safe/eip712-Safe-*.json at 292f2b586c. The Trezor firmware has nested-calldata support (see earlier finding), so a Safe inner call can be decoded there if a descriptor uses the calldata format. I did not check this. No Ledger or Trezor device run was done.
  - how to measure: Run a Safe execTransaction with a multiSend of an ERC-20 transfer on both emulators.
- [READ-FROM-DOC] Ledger Solana (app 1.17.0 or later, blog dated 2026-11-16): clear signing covers Jupiter Aggregator v6, Jupiter Perps, Jupiter Lend, Kamino Lending and the Kamino swap wrapper, and OKX DEX Router. DFlow and Orca Whirlpool show only partially. The rule is 'whole transaction or nothing': one instruction without a descriptor makes the whole transaction blind. Ledger's corpus was 57,324 transactions across 40 programs. Per Ledger's developer docs, simple system/token transfers are supported. Meteora, Token-2022 extensions and Hive are not mentioned. Hive has a separate community-built Ledger app (2022 source), which I did not verify as current. 
  - evidence: READ-FROM-DOC: https://www.ledger.com/blog-solana-clear-signing (fetched 2026-12-09); https://solanacompass.com/news/ledger-brings-clear-signing-to-solana-starting-with-jupiter-and-kamino. A secondary article's '18 of 22 core actions' figure did NOT appear on the Ledger page, so I treat it as unverified. Percentages such as 'Jupiter v6 reviewed as a single intent 40%' are Ledger's own, on its corpus.
  - how to measure: Use the swaps.pro Solana rows (meteora, sol-conf, usdpr, Token-2022) and test each against the Ledger Solana app on the emulator (Speculos) with blind signing off.
- [MEASURED] Trezor Solana: the firmware natively decodes 8 programs: System, Stake, ComputeBudget, SPL Token, Token-2022, Associated Token Account, and two Memo programs. It adds predefined transaction handling for token transfer, stake, unstake and claim. For any other program it shows the program id on its own screen, then 'Show details' with raw instruction data and per-account lists. A blind-signing mode skips review. There is no registry-style decoding of Jupiter, Kamino or Meteora. 
  - evidence: MEASURED from source: trezor-firmware core/src/apps/solana/transaction/instructions.py (program-id list), sign_tx.py (confirm_solana_blind_signing, unsupported-instruction paths), layout.py:225-320, predefined_transaction.py at 36654ae58. Trezor's clear-signing announcement does not mention Solana (https://trezor.io/blog/news/clear-signing-comes-to-trezor-our-flagship-security-feature-of-2026). Token-2022 extension handling was not checked.
  - how to measure: Run the swaps.pro Solana rows through the Trezor emulator and classify each as decoded, raw-visible or skipped.
- [READ-FROM-DOC] Ledger Transaction Check is a third-party warning service (enabled by prompt on Flex). It is a risk screen, not decoding. It cannot make a blind transaction readable. Ledger's Ethereum app had a Generic Parser clear-signing bypass, fixed in app 1.22.3 (Ledger bulletin dated 2026-08-27). 
  - evidence: READ-FROM-DOC: https://developers.ledger.com/docs/clear-signing/overview ('screens transactions for suspicious patterns'); the Ledger Security Bulletin 024 at https://donjon.ledger.com/lsb/024/ (found via search; not fetched in full). Owner photo of the 'Enable Transaction Check?' prompt is in LEDGER-COMPARISON-20261209.md.
  - how to measure: Read the bulletin text directly. Count how many of the swaps.pro rows Transaction Check flags (needs a device).
- [UNMEASURED] PROPOSED MEASURABLE DEFINITION. 'More coverage than Ledger and Trezor' means: on a frozen real-traffic corpus, KeepKey's strict-clear rate (the device shows WHAT action, WHO/recipient or spender, and HOW MUCH including token, with no raw hex and no blind-signing step) is higher than the better of Ledger's and Trezor's strict-clear rate, with a lead whose confidence interval excludes zero, AND KeepKey is never worse on any one chain family. Count units as distinct (chain, contract, selector) or (domain, primaryType) or (program, instruction set), weighted by real transaction count. Report four levels per row: FULL (what + who + how much), PARTIAL, RAW (visible but undecoded), BLIND (hash only or warning). The count of rows that are RAW or BLIND is the headline number. 
  - evidence: Design drawn from the findings above. The existing audit already uses FULL/PARTIAL/BLIND/NONE (35 FULL / 24 PARTIAL / 74 BLIND / 6 NONE over 139 scored rows: strict 25.2%, weighted 33.8%; /Users/highlander/keepkey-toolchain/vault-cs-judge/docs/SWAPSPRO-CLEARSIGN-COVERAGE-20261209.md) but it is NOT volume-weighted, has no Ledger or Trezor column, and contains rows swaps.pro does not emit. So it cannot yet say 'more than Ledger or Trezor'. Trezor's RAW level counts as visible but is not clear-signed; keep it separate or the comparison flatters Trezor.
  - how to measure: 1) Freeze a corpus: N real transactions and signing requests from swaps.pro and Desktop logs (counts per chain, contract, selector, typed-data domain, Solana program), with owner addresses and amounts removed. 2) Normalise each to a unit. 3) For each unit, record the result on KeepKey alpha, KeepKey 7.14.2/7.16, Ledger (Ethereum app and Solana app, blind signing OFF) and Trezor (Safe 7 or emulator, firmware 2.12.x or later), by emulator where possible (Speculos for Ledger, Trezor core emulator) and by photograph on real devices otherwise. 4) Publish the table, with app and firmware versions and date, plus the re-measure script. 5) Re-run at every release and every registry commit. Reporting: strict% and RAW+BLIND count per vendor, by chain family and by volume.
- [READ-FROM-DOC] What KeepKey must beat, from the evidence: (a) Trezor already shows recipient for any ERC-20 transfer and has typed-data field display for any schema, so 'blind' parity with Ledger on those rows is not the bar. (b) On Solana, Ledger wins on Jupiter, Kamino and OKX and Trezor on nothing beyond the 8 base programs. (c) Both vendors depend on the same community registry, in which Universal Router, Aerodrome, CoW typed data and Meteora do not exist. Those are the places KeepKey can lead, and the swaps.pro audit says 46 of the non-FULL rows are signing-ceremony work and 16 need firmware. 
  - evidence: Derived from the measured registry gaps and firmware source above, plus the audit's 'Non-FULL actions by fix path' table (gateway-entry 33, signing-ceremony 46, desktop 3, firmware 16, protocol-change 5, out-of-scope 1). The standing constraints (RC19 has about 497 B flash free; alpha changes cost about 2.3 KB; users are on 7.14.2/7.16) limit the lead to what the signed-definition path can do without firmware until a flash plan exists. I did not re-measure those figures.
  - how to measure: Build the corpus table described in the definition row; the lead per row is read straight off it.

### Unmeasured promises
- That Ledger and Trezor devices actually show every descriptor present in the registry: needs device or emulator runs per unit.
- Ledger's exact behaviour for unknown EIP-712 (CoW order, Hyperliquid, Permit2) on a Flex with blind signing off: not reproduced.
- Whether Safe execTransaction inner calls are decoded on Ledger or Trezor: no run.
- Trezor's token-transfer screens for GOLD (recipient shown? amount in wei?): inferred from source, not run.
- Trezor's definitions service content and size: not queried.
- Ledger's Token-2022, Meteora, and Hive support today: not verified (Hive Ledger app is a 2022 community source).
- The 'more than Ledger and Trezor' claim itself: it needs the frozen real-traffic corpus and a KeepKey/Ledger/Trezor result per unit; none exists yet.
- KeepKey's own screens for the GOLD transfer and the Aerodrome swap: not recorded.
- Volume weighting of the swaps.pro audit: no traffic data attached to the 153 rows.

## Off-device signing options for KeepKey clear-sign coverage: what each unlocks, what it costs, where it collides with D-018

**Scope statement:** In scope and actually read or measured: the coverage JSON (153 rows, 104 non-FULL, counted by fixPath), the live production gateway status and catalog fetched read-only on 2026-12-09 (no owner addresses or amounts sent), the alpha firmware source tree (certificate and expiry code, certified-envelope acceptance rule, runtime tier), the alpha rehearsal worker and production worker source and README, DECISIONS.md D-018/D-019, the live-catalog plan, Compass proposal, firmware-gaps and GOLD emulator handoffs, ceremony logs and signed catalog sizes. Not in scope or not done: no emulator or device run, no firmware build or byte pricing, no read of .env or signer keys, no edits. Row-to-option mapping beyond fixPath (the 56/4/19 split and the 'about 4 extra rows' for online signing) is my reading of the audit's own fix text and is not emulator-verified. RC19 SRAM numbers and per-row firmware flash/RAM cost are not measured. Ledger's signing custody is not established. The coverage audit has known defects (unreconciled cumulative percentages, hypothetical rows swaps.pro does not emit, Safe certs unserved), so the counts are a coverage map, not user-traffic-weighted impact. Standing decisions (per-contract not per-token, Safe any-address certs, 7.17 next, D-018) were taken as given and only reported where they limit coverage.

| Option | Built? | Rows closed of 104 non-FULL (upper bound) | Device RAM/flash | Key-leak consequence | D-018 / owner-rule conflict |
|--|--|--|--|--|--|
| 1 Offline ceremony certs | Yes (batches 1-8 signed; 7/8 not all served) | up to 79 static-class (about 56 with no stated dependency) | none | Offline issuer key; delegate per chain; no device revocation except firmware expiry floor (2026-08-21 floor, no clock) | None |
| 2 Online delegate (device-decoded schemas) | Alpha rehearsal Worker only | 0 beyond offline in principle; about 4 (86, 87, 18, 71) where per-request signing matters | none (device verifies the same envelope) | Cloudflare-held key mints any definition on its chain scopes until a firmware release; can mislabel, cannot change decoded values | Collides with D-018 item 2 (key off Cloudflare) |
| 2b Per-tx v1 text | Coded once, reverted; firmware refuses | about 21 firmware+protocol rows plus part of 19 more | less device decode code | False amounts possible | Collides with D-018 item 1 and 'do not re-propose' |
| 2c LUT attestation signer | Alpha worker builds it; production refuses LUT | 2 (18, 71) and both need firmware multi-schema | firmware work needed regardless | Server binds which accounts the device trusts | Needs D-018 amendment; plan says isolated signer or HSM |
| 3 Host-attested 'Desktop checked' | Label built; attestations not | 0 strict; labels for up to 19 of the 20 uncloseable | none | False 'checked' label only | None if never 'KeepKey verified' |
| 4 Signed manifest + revocation | Not built | 0 by itself; unblocks about 17 Solana rows from needing a Vault release | none | Manifest key can withhold or reorder, device still refuses mismatches; revocation is host-side only | None (manifest key is a separate decision) |
| 5a ERC-7730 compiled at request time | Offline compile exists | same class as 1 | large payloads (23.7 MB for 8 entries in batch7-A) | same as 1 or 2 depending on custody | None offline |
| 5b Generic interpreter + signed data | Not built | UR/multicall/V4/nested-Safe family (8+2 rows in audit FW-C/D) | flash UNMEASURED; 497 B free | n/a | None |
| 5c Contract-scoped certs, per-cert revocation | Not built | reduces risk of 2 | UNMEASURED | smaller blast radius | None |
| 5d Runtime provider tier (AdvancedMode) | In firmware | 0 clear-sign | existing | RAM-only key | Conflicts with AdvancedMode-workaround rules |

Recommendation (not a choice): option 1 plus Desktop/gateway serving and a manifest, because it is the only path that closes the bulk of rows with no device cost and no D-018 change. Basis: 79 of 104 rows are static-definition class; live gateway serves 0 Safe entries although batch 8 is signed; Solana new programs still need a Vault release. Sequence: spike the schema language, serve signed batches, then decide D-018 amendments only for the two narrow per-request cases (UR unlisted tokens, LUT proofs) after firmware pricing.

### Findings
- [MEASURED] Off-device signing does NOT remove the on-device decode, RAM or flash cost. The firmware refuses signer-supplied values inside a certified envelope, so every signer (offline ceremony or online delegate) can only hand the device a schema the device decodes itself. (16 firmware rows + 5 protocol-change rows of the 104 non-FULL rows stay blocked under any signing custody)
  - evidence: fw-alpha-57c35e780/lib/firmware/signed_metadata.c process_certified (~line 1007-1030): comment 'LOAD-BEARING: inner MUST be a device-decoded schema... v1 values are signer-supplied and could show any amount'; accepts only SCHEMA, DYNAMIC_SCHEMA, SCHEMA_INTENT, NAME, DECODER, else METADATA_MALFORMED. DECISIONS.md D-018 item 1 keeps v1 out for the same reason.
- [MEASURED] Of the 104 non-FULL coverage rows, 79 are 'signed static definition' class (46 signing-ceremony + 33 gateway-entry). They need no new firmware and no online key; custody (offline vs online) does not change which of them are closable. The other 25: 16 firmware, 5 protocol-change, 3 Desktop, 1 out-of-scope. (79 / 104 closable by signed static definitions)
  - evidence: keepkey-audit-rigs/swapspro-coverage-20261209.json rows where level in BLIND/PARTIAL/NONE (74+24+6=104). Counter by fixPath: signing-ceremony 46, gateway-entry 33, firmware 16, protocol-change 5, desktop 3, out-of-scope 1. Coverage doc: strict 25.2% (35/139), weighted 33.8%, own ceiling 119/139 = 85.6% with 20 actions not closable by any definition.
- [UNMEASURED] Within the 79 static-class rows, only about 56 carry no stated dependency in the row's fix text; about 4 depend on the unproven schema-language spike (tuple, address[], bytes[], Route[]); about 19 mention a firmware, host-attestation, lookup-table, 7.17 or opaque-orderId dependency. This split is a keyword pass over the audit's own fix text, not an emulator result. 
  - evidence: Keyword classification of rows[].fix in swapspro-coverage-20261209.json. Spike rows (0-based among the 104): 44,73,90,97. Dependent rows: 2,3,13,15,16,28,29,31,35,42,52,53,58,60,61,63,64,71,85. Coverage doc section 4 says WP4 could drop from 9 rows to about 4 if tuples/arrays do not render.
  - how to measure: Run the WP1 schema-capability spike on the alpha emulator (tuple, address[], bytes[] signed definitions) and replay each of the 79 rows' real calldata, recording the device screens. Until then treat 56 as an upper bound, not a promise.
- [MEASURED] Option 1, offline ceremony certificates (current): ceremony throughput is not the bottleneck. The bottleneck is authoring/verification, loading into the gateway, and Desktop knowing to ask. Signed Safe certificates are not served today. (0 Safe execTransaction/multiSend entries served; 6,953 entries live)
  - evidence: One catalog held 2,796 entries (worker-b78/worker/shared/production-catalog-batch3a-A.json). Batches 7-A/B/C/solana were signed 12-08, 7-D and batch 8 the same evening (memory clearsign-batch7-signing-list-20261208). Ceremony log issue_batch8.log: 'PIN_REQUESTED ... 4 screens' = one PIN and one 4-screen comparison per batch. Live gateway fetched 2026-12-09 21:50Z: build 684087e7 (2026-12-08 23:33Z), /v1/catalog 6,953 entries (schema 5,921; uniswap-ur 918; intent 51; name 34; solana 29); entries with selector 0x6a761202 or 0x8d80ff0a: 0.
- [READ-FROM-DOC] Offline ceremony: what it cannot cover even with unlimited signing. Same 20-action list the audit calls non-closable by a definition: CoW cancels/invalidate/preSign (4), Relay deposits and multicall (8, destination sits in an opaque orderId), LI.FI inner swapData (4), Solana ConfidentialTransfer amount (1), Meteora createConfig (1), NEAR sell-side chains (1), deposit-address authenticity (1). (20 actions; ceiling 119/139 = 85.6% strict)
  - evidence: SWAPSPRO-CLEARSIGN-COVERAGE-20261209.md section 2 'Gaps a signed definition cannot close (20 actions)'; UR command streams cannot be expressed in ERC-7730 (batch7 RUNBOOK-7CD.md 'Left out').
- [MEASURED] Offline ceremony, trust and key-leak: a leaked delegate lets an attacker mint definitions for the whole chain scope it is certified for, and nothing on the device can expire or revoke it except a firmware release. The device has no clock; certificate expiry is compared only to a hard-coded floor of 2026-08-21. 
  - evidence: clearsign_root.c ~line 140: '/* No clock: this checks against the release floor, not now */ if (be32(expiry) <= KK_CLEARSIGN_MIN_EXPIRY) return false'. clearsign_root.h ~78-83: 'Expiry floor: the only revocation lever ... A device that never updates never revokes.' signed_metadata.c ~1688: 'no expiry is shown (the device has no clock)'. Certificate body is version, flags, alias, scope (chain id), expiry, delegate pubkey (clearsign_root_cert_delegate; MAY_SUPPRESS_RAW mandatory). Production certs.json not_after 1823714713 and per-chain delegate keys (1,10,56,100,130,137,... each a different key) limit blast radius to one chain. The alpha worker README claim 'certificates expire 2026-12-31' is therefore not enforced by the device.
- [MEASURED] Option 2, online-delegate path (alpha worker): BUILT in the alpha rehearsal Worker, deliberately not deployable to production. It signs, per request and from a catalog compiled into the Worker: EVM schemas (/v1/evm/schema, /sign), name records (/v1/evm/name), Uniswap Universal Router decoder entries with the token identities named in the request (/v1/evm/swap), Solana KKSOLSC1 schemas (/v1/solana/certify) and, for v0 transactions, a per-transaction lookup-table attestation. It never signs v1 per-tx text. 
  - evidence: vault-cs-judge/projects/keepkey-vault/clearsign-worker/src/index.ts: env CLEARSIGN_DELEGATE_PRIVATE_KEY (Worker secret, ~lines 63, 245-253); routes at ~400-480; Solana route ~484-590 incl. resolveCanonicalLutAccounts + signCertifiedSolanaLutAttestation (~565-580). One alpha delegate (a9531b9d, alias 'KeepKey Alpha 716') under the alpha root 02de9231...; README status banner: 'not deployable to production'. Production worker worker-b78/worker/README.md: 'Never add a private key, delegate key, or signing code to this Worker'; production /v1/solana/certify returns LOOKUP_TABLES_UNSUPPORTED for any transaction with lookup tables (src/index.ts ~575-580).
- [READ-FROM-DOC] Option 2, what online adds beyond an offline ceremony: structurally almost nothing in the 104 rows. Every static schema can also be signed offline. It only helps where signing must happen per request: (a) unbounded token identities in Uniswap UR swaps (live gateway already carries 918 per-token uniswap-ur entries), (b) Solana v0 lookup-table proofs bound to one transaction (rows 18 LI.FI Solana, 71 USDPR/Raydium; both also need firmware multi-schema or v0 work), (c) speed. Upper bound beyond offline: about 4 of the 104 rows. (about 4 rows (86, 87, 18, 71) beyond offline)
  - evidence: Live /v1/catalog: 918 uniswap-ur entries, each naming one token (sample entries carry a single token address). Coverage rows: UR any-pair rows 86 and 87 are 'gateway-entry: sign pair entries', row 99 and 45 are firmware. LUT rows: 18 and 71 (fix text mentions lookup tables/v0). docs/CLEARSIGN-LIVE-AUDITING.md: lookup-table certification 'requires an isolated online signer or HSM, not a reusable delegate key in the edge worker'. Alpha already signs unknown-token transfer/approve/transferFrom natively with full contract, recipient and raw amount (GOLD-ALPHA-EMULATOR-RESULT.md), so per-token ERC-20 signing is not needed.
- [MEASURED] Option 2, trust if the online key leaks: worse than offline because the key sits in a Cloudflare secret and can mint any definition on demand, on every chain whose certificate names it (alpha: one delegate across all certified scopes), until a firmware release raises the floor. The device still decodes real values, so the attacker can mislabel (wrong labels, hide arguments, suppress the raw review via MAY_SUPPRESS_RAW) but not change the amounts the device derives from calldata. Firmware pins only the Portals decoder identity in code; there is no contract-scoped certificate. 
  - evidence: D-018 rationale (DECISIONS.md line ~97-118): 'with device decoding they can only mislabel'. signed_metadata.c ~560-575: Portals decoder pinned to chain, router, selector 'so the hot delegate must not be able to assign it to an arbitrary contract'; no such pin for generic schemas. Memory feedback-meet-or-exceed-ledger-trezor: 'cert scope = whole chain, no per-cert revocation... contract-scoped certs / per-cert revocation proposed for 7.17'.
- [READ-FROM-DOC] Collision with D-018, stated plainly. D-018 (ACTIVE) item 2 says recipes, names, token identities and Uniswap decoder entries are signed OFFLINE and 'the delegate key comes off Cloudflare'; item 1 and the 'Do not re-propose' line forbid an online per-transaction signer for the certified tier. So: (i) the alpha online-delegate path is already outside D-018 for releases; (ii) per-tx v1 text is outside D-018 and also refused by firmware; (iii) a lookup-table attestation signer is a per-transaction online signature, so it needs an explicit D-018 amendment (D-019 already amended item 3 once). 
  - evidence: vault-cs-judge/docs/DECISIONS.md D-018 and D-019; CLEARSIGN-LIVE-CATALOG-PLAN.md principle 1 and 'online-delegate path stays alpha-only'; memory clearsign-architecture-timeline.md D-018 paragraph.
- [READ-FROM-DOC] Option 2b, per-transaction v1 descriptions (the strongest form of off-device signing): would let a server describe anything, including the 16 firmware rows and some of the 19 firmware-dependent rows, with almost no device decode code. But the device would show server-supplied values it cannot verify, so a stolen key or decoder bug shows false amounts. Firmware refuses it today, D-018 forbids it, and it would not meet the 'device derives the values' standard that Ledger and Trezor keep. (upper bound about 21 rows (16 firmware + 5 protocol) plus part of 19; values would be signer-attested, not device-verified)
  - evidence: signed_metadata.c process_certified refusal (above); DECISIONS.md D-018 'Why' and 'Ledger and Trezor both keep the device deriving the values'; memory timeline: re-enabling is about 1 firmware line plus flipping SignerSuppliedV1ValuesAreRefused plus amending SRS R-1.4. Prior art: HW-proven 08-15 with a provider live server (v1).
- [READ-FROM-DOC] Option 3, host-attested decode ('Desktop checked'): BUILT as a label only. ApprovalCard has three badges, 'KeepKey verified' (device), 'Desktop checked', 'Not verified'. It adds no device RAM or flash and no key. It cannot raise a row to FULL by the audit's definition (device shows what, who, how much), but it is the only option for the rows no definition can close, and for polish (symbol/decimals beside raw base units). Not built: Relay orderId preimage attestation, deposit-address re-fetch card, Compass live lookup (PROPOSED, parked by the owner). (0 additional strict FULL rows; up to 19 of the 20 uncloseable rows get a labelled Desktop explanation)
  - evidence: vault-cs-judge/projects/keepkey-vault/src/mainview/components/device/ApprovalCard.tsx lines 4-8; src/shared/approval-summary.ts badge assignment (~65, 266, 388). 17 of the 104 rows have Desktop-side work in their fix text (rows 0,1,2,3,8,9,16,17,28,29,33,40,52,62,72,77,88). Coverage doc: Relay closure needs 'a Relay-published orderId preimage the host attests'; none is known to exist. PROPOSAL-COMPASS-LIVE-LOOKUP.md: 'NOT BUILT', 'AI lookup, not verified. Never green'.
- [READ-FROM-DOC] Option 3, trust and rules: no device trust is extended; a compromised Desktop or lying lookup shows a false 'checked' label, but the device screen remains the final word. No D-018 conflict as long as the label never reads 'KeepKey verified' and never lowers a warning. Consistent with the F10 revision: 'KeepKey verified stays for certified contracts'. 
  - evidence: GOLD-ALPHA-EMULATOR-RESULT.md polish item 4; firmware-gaps README F10 revision 'Trust label'; Compass proposal item 3.
- [MEASURED] Option 4, signed manifests and revocation (live-catalog plan): NOT BUILT. No manifest, sequence number, expiry or revoked.json exists in the production worker or Vault. It would remove the Vault release step that every new Solana program needs today (the compiled CERTIFIED_SOLANA_CATALOG gates whether Desktop even asks the service: 16 Solana requests since 04:35Z all signed blind although deposit and sync were signed in batch 7). It creates no device coverage by itself and revocation is host-side only: the device never sees the manifest, so a malicious host can still present any validly signed blob. (Solana ceremony-class rows gated on this: about 17 (rows 53-56, 58-65, 66-69, 71))
  - evidence: grep for manifest/revoked/sequence in worker-b78/worker/src and shared found only discovery revocation in publication.ts and SUPERSEDED_DIGESTS (production-catalog.ts:76). Plan doc 'Status: PLAN... Nothing here is built' and 'Problem (measured today)'. The only device-enforced revocation is the firmware expiry floor (clearsign_root.h).
- [READ-FROM-DOC] Option 5a, ERC-7730 descriptors compiled at request time: same coverage class as offline definitions (it only changes when compilation happens); it can express static ABI calls, typed data and embedded calls but not Universal Router command streams. Compiled definitions are large: production-erc7730-batch7-A.json is 23,749,283 bytes for 8 entries, and the device processes the definition in chunks with a worst stack chain of about 12.1 KB (alpha) plus 3,792 B ERC-7730 workflow RAM. 
  - evidence: worker-b78/worker/shared sizes (python count: batch7-A 8 entries, 23.7 MB); memory fw-stack-worst-chains ('ERC-7730 definition chunk ~12.1 KB'); fw-717-ram-plan (active_workflow 3,792 B); RUNBOOK-7CD.md 'Left out: Uniswap Universal Router ... ERC-7730 cannot show it truthfully'.
- [MEASURED] Option 5b, a generic interpreter in firmware plus signed data (to cover UR command streams, SwapRouter02 multicall, V4 action streams, nested Safe batches): this is a firmware feature, so signing custody is irrelevant to its cost. Flash cost is UNMEASURED and the flash is nearly gone: RC19 has about 497 B free, alpha changes cost about 2.3 KB, and F5 already 'does not fit on RC19'. Between RC14 and RC18 the image grew 16,688 B (637,384 to 654,072) while the cap is 655,321 B (654,072 + 1,249 free), so the roughly 16.4 KB freed by retiring EOS has already been spent. (16,688 B spent RC14 to RC18; 497 B free on RC19)
  - evidence: memory fw-717-rc18-safe-delegatecall-handoff (image 654,072 B, 1,249 free, SRAM reserve 18,772, stack headroom 3,828); fw-717-ram-plan (RC14 image 637,384 B, 17,937 free, 12-03); user-provided RC19 497 B; firmware-gaps README F5 'does not fit on RC19'; coverage doc FW-C/D rows (8+2) unpriced.
- [UNMEASURED] RAM and flash per option, honestly: none of options 1-4 changes device RAM or flash, because the device already verifies certified envelopes today. Only firmware work does. SRAM facts: reserve gate is 16,384 B and binds (RC18 reserve 18,772 B, spare about 2,388 B; RC14 spare was 1,272 B on the 12-03 measurement); worst stack chains are Solana SignTx about 12.3 KB (own frame 7.8 KB) and the ERC-7730 chunk about 12.1 KB. Solana instruction limit is 16 in the alpha header (owner approved 24 for 7.17, +248 B stack each). Per-row RAM/flash cost of the 16 firmware rows is not priced anywhere. 
  - evidence: memory fw-717-ram-plan-20261203, fw-stack-worst-chains, fw-717-rc18 handoff; alpha include/keepkey/firmware/solana.h SOL_MAX_INSTRUCTIONS 16, SOL_MAX_LUT_ACCOUNTS 8; signed_metadata.h METADATA_MAX_ARGS 8, MAX_KEYS 4. Coverage doc section 4: 'Firmware packages are not priced in bytes'. RC19 SRAM numbers not re-measured here.
  - how to measure: For each firmware row (8,18,21,22,39,40,41,43,45,50,57,70,84,92,95,99) build it on a branch off RC19 and read flash free, SRAM reserve, largest frame and worst chain from CI tools/check_sram_budget.py output; list the displacement (what is deleted) in the same table.
- [MEASURED] Option 5c, other designs that reduce key-leak damage and need device changes: contract-scoped certificates, a keep-raw flag, per-cert revocation, and a LUT binding certificate signed per table address offline (firmware-gaps open question 2). None is built. Lookup tables are mutable (can be extended or closed) and the device has no clock, so an offline per-table certificate would need an expiry/epoch design; the 08-13 roadmap decided epochs not time but that mechanism is not in the alpha code (grep 'epoch' in clearsign_root.c and signed_metadata.c found nothing). 
  - evidence: clearsign-firmware-gaps README 'Open questions' 1-4; memory feedback-meet-or-exceed-ledger-trezor; fw-alpha docs/security/clearsign-key-delegation-roadmap.md D2 'Freshness is out of scope; the ratchet is epochs only'; grep result empty in alpha lib/firmware.
- [MEASURED] Option 5d, the runtime provider tier (host loads a RAM-only signer, AdvancedMode required, additive text, heading-only template, does not suppress raw review) exists in firmware (ring of 4 runtime keys, METADATA_TIER_RUNTIME). It adds descriptions only behind AdvancedMode, so it collides with the owner rules 'never suggest AdvancedMode as a workaround' and the 12-08 'unknown tx = NOT VERIFIED one-off, not AdvancedMode'. It adds no clear-sign coverage in the owner's sense. 
  - evidence: signed_metadata.c lines ~882-925, 974-999, 1722-1745 (is_loaded && !storage_isPolicyEnabled('AdvancedMode')); handoff-clearsign-attestor-and-trust-model.md banner: runtime metadata is additive, requires Advanced Mode, 'no longer suppresses EVM raw calldata'.
- [READ-FROM-DOC] Competitor model, for the 'meet or exceed' framing: Trezor delivers definitions from the host, signed as a Merkle root by 3 CoSi Ed25519 keys (threshold 1); Ledger CAL signs per-contract TLV records. Both keep the device deriving the values. Whether Ledger's CAL signing happens online per request is not established in the repo. 
  - evidence: docs/research/hw-wallet-comparison-20261004.md rows 2, 3 and 'Who signs' (dated 2026-10-04, from trezor-firmware main and LedgerHQ/app-ethereum).
  - how to measure: Read Ledger's CAL service/signing docs and app-ethereum PKI usage with a dated URL; check whether descriptor signatures are produced at build time or per request.
- [READ-FROM-DOC] Where the owner's ask (more coverage via off-device signing) collides with D-018, and the decision needed. The ask has two readings: (A) sign faster and more with the same offline key custody, which does not collide and covers up to 79 of 104 rows; (B) let a server key sign on demand, which collides with D-018 items 1 and 2 and adds at most about 4 rows beyond (A) while moving key-leak risk from an offline device to a Cloudflare secret with no device-side revocation. Neither reading gives device RAM or flash relief; the 25 non-static rows need firmware (16), protocol changes (5), Desktop work (3) or are out of scope (1). Decision for the owner: (1) keep D-018 and fund the ceremony+serve+Desktop pipeline (no collision, no device cost, most rows); (2) amend D-018 narrowly for a per-transaction lookup-table attestation signer on isolated hardware/HSM (about 2 rows, needs firmware first); (3) amend D-018 for an online delegate that signs device-decoded schemas, with contract-scoped certificates first (about 2 more rows, UR unlisted tokens; needs a firmware cert change, unpriced); (4) accept host-attested 'Desktop checked' for the uncloseable 19-20 rows, never 'KeepKey verified'; (5) per-tx v1 text stays rejected unless the owner explicitly reverses D-018 and accepts false-amount risk. (79 (offline, no collision) vs about 4 extra (online) vs 0 extra strict (host-attested))
  - evidence: Synthesis of the findings above; row counts from swapspro-coverage-20261209.json; D-018 text from DECISIONS.md.

### Unmeasured promises
- That the 56 'no stated dependency' static rows actually render FULL on device: needs the schema-capability spike (tuple, address[], bytes[]) and per-row emulator replay.
- That any firmware row (16 rows) fits: per-row flash, SRAM reserve and worst-stack cost are not priced; RC19 has about 497 B free.
- That a contract-scoped certificate or lookup-table binding certificate can be done offline without a clock: no design or byte cost exists.
- That Relay or LI.FI can publish an orderId preimage or stable receiver data for host attestation.
- Row counts by traffic share: the 153 rows have no volume weights; 'about 4 extra rows' for online signing is by row count, not users affected.
- Whether Ledger's descriptor signing is online or offline.
- That Safe any-address certs (batch 8) work end to end: signed, but 0 served on the live gateway, and the alpha Desktop request path for blank-address definitions is not confirmed.
- Physical-device behavior of the alpha GOLD screens (emulator only).

## Skeptic review (most dangerous first)

SKEPTIC REVIEW (no experiments run; this is a read of the four reports only). Items are most dangerous first.

1. **Claim: the flash ask is 5.3-11.6 KB (7.6-13.9 KB with the port). Net is +1.0 KB to -6.9 KB.**
   - Why it may be false: nothing was built. Most prices are the author's own estimates or the gap doc's, which says none was built or measured. The net rests on these estimates and on the displacements below, so it is an order of magnitude and not a plan.
   - Settle it: build each ask on a branch off RC19 and read the CI image size. Do the same for each displacement. Add the deltas and require the combined build to be under 655,321 B.
   - Cost: roughly 12-15 CI builds, about 1-2 days.

2. **Claim: the alpha-to-RC19 port costs about 2.3 KB.**
   - Why it may be false: it is copied from the alpha-testing handoff and was never reproduced. The Flash report admits no merged build exists. Alpha lacks Seaport, Solana 24, Zcash 16 and the cache cuts, so the merge could conflict in RAM and not only in flash. Possible double count with F4.
   - Settle it: merge alpha 57c35e780 into the RC19 branch and build ARM in CI. Diff the bin against 654,824 and read the SRAM and stack gate lines.
   - Cost: 1 CI run plus conflict resolution, half a day to a day.

3. **Claim: displacing 0x, THOR/Maya and Sablier frees 5,228 B.**
   - Why it may be false:
     - The Flash report measured only 3,568 B of named symbols and could not reproduce the doc's figure; no method is recorded.
     - THOR/Maya memo parsers (1,472 B) are shared with native signing and "probably cannot move".
     - 0x is only removable once 6-B is signed, and 0x rows are class A only on 7.17.
     - Removing a native decoder also removes coverage that exists today.
   - Settle it: compile out ethereum_contracts/{zx*,thortx,saproxy}.c and their callers, then diff the bin. Replay today's real 0x, THOR and Sablier traffic on the emulator to prove the certificates cover it first.
   - Cost: 1 build plus a replay, about 1 day.

4. **Claim: the malloc stack (2,904 B flash, 1,072 B RAM) is no-regret displacement.**
   - Why it may be false: only newlib printf internals call it, but nobody has shown printf never reaches malloc at runtime. Memory fw-717-ram-plan lists this as open. The 6,969-8,629 B "budget" counts it as safe.
   - Settle it: stub _malloc_r, _realloc_r and _free_r to abort. Run the full emulator and pyk suites plus a printf stress test with long strings and floats.
   - Cost: 1 build and a test run, about half a day.

5. **Contradiction: the Language report says the "schema spike" should target ERC-7730 programs, which already support tuples and arrays. The coverage doc and the Off-device report treat the spike as unproven and gate about 4 rows on it.**
   - Why it may be false: "language supports it" was read from the ABI headers. The compiler and schema side is untested, and Clanker's node count (64-node limit) is unmeasured. The Flash report also lists "0 B if the spike passes" for tuples and arrays.
   - Settle it: sign definitions with tuple, address[] and bytes[] args, plus the Clanker ABI, on an RC19-head emulator.
   - Cost: about half a day.

6. **Claim: 59 of the 104 non-FULL rows are class A, "expressible today", so 67.6% strict (7.17) and 51.8% (7.16) are reachable.**
   - Why it may be false:
     - It is the author's source reading and no row was run on a device or emulator.
     - 22 of the A rows need 7.17, and the owner memory says users are on 7.14.2 and 7.16. 7.14.2 has no ERC-7730 interpreter at all.
     - The "7.16-feasible" list includes Clanker with an unmeasured node count and Chainflip, which is conditional on how Pioneer builds the call.
     - Screen count per transaction is unbounded: up to 64 elements and a 64-call MultiSend.
   - Settle it: replay the real calldata of each row on emulators built from the 7.14.2, 7.16 and RC19 tags, and record the DebugLink screens.
   - Cost: 3 emulator builds plus a replay harness over 59+ rows, 2-3 days.

7. **Contradiction: the Language report says SwapRouter02, Robinhood and NPM multicall are class A on 7.17 with no new firmware. The coverage plan's FW-C and the Flash report price a "SwapRouter02 multicall decoder" at 1.0-2.5 KB.**
   - Why it may be false: the evidence for "A" is firmware unit tests (erc7730_catalog.cpp:3344) and a python test. Neither was run, and a physical-device run is not claimed. The gaps README says F5 "does not fit on RC19". If the language already does it, the Flash report double-counts about 1-2.5 KB. If it does not, the Language report overstates class A.
   - Settle it: run test_717_every_multicall_step_is_clear_signed and a real tx 0x27ee4abb replay on an RC19-head kkemu.
   - Cost: about half a day.

8. **Claim: RC19 (af8314c) has 497 B free, its code equals RC18 plus the pin change, and the SRAM figures (reserve spare 2,388, chain headroom 3,828) hold.**
   - Why it may be false:
     - The Flash report says RC19 differs from 0d628f450 only by the python-keepkey pin, yet the bin grew 752 B from RC18 (654,072 to 654,824). A pin-only change should not grow the image.
     - The SRAM and stack figures come from a local run with alpha's stack-depth.json and 5 "matches no function" notes. CI's own config is canonical.
     - RC19 is "RC18 plus Safe batch fixes" in one place and "pin only" in another.
   - Settle it: read the RC19 CI log lines "image ... B", "SRAM reserve" and "Stack depth gate". Run git diff between the RC18 and RC19 commits.
   - Cost: minutes.

9. **Claim: the 16 firmware rows and F1-F10 fit once priced. The Solana prices (1.4-3.0 KB) are source-reading estimates.**
   - Why it may be false: the Language report says the Solana bundle is 14 of the 20 class-B rows. That is the best lever, but it is exactly the most expensive and least priced item. Stack for multi-schema is about +460 B per held schema against a 2,804 B chain spare. The Solana SignTx chain is already the worst chain, and the "u16 unlocks 0 of the 104 rows" finding shows the owner's gap list and the audit are different universes.
   - Settle it: build u16, multi-schema and the lookup-table cert on branches and read the CI flash and stack lines.
   - Cost: about 3 builds, 1-2 days.

10. **Contradiction: the Flash and Language reports disagree about what is in RC19.**
    - Flash says RC19 lacks the 2.3 KB alpha pieces and Safe any-address F4 may overlap.
    - Language says it does not know whether RC19 contains embedded calls, capability 28 or the any-address list. Safe execTransaction and multiSend entries are also not served (0 entries live on the gateway), even though batch 8 is signed.
    - The Off-device report calls the Safe cert "decided, built on alpha".
    - Settle it: read Features.capabilities (bit 4, bit 28) from an RC19 emulator. Hit /v1/catalog for 0x6a761202 and 0x8d80ff0a.
    - Cost: about an hour.

11. **Claim: "more coverage than Ledger and Trezor" is achievable and measurable.**
    - Why it may be false:
      - There is no corpus, no volume weighting, no Ledger or Trezor column, and no KeepKey screens for GOLD or Aerodrome.
      - The Ledger comparison is one sample on one device at an unrecorded app version.
      - Trezor results are inferred from firmware master and were not run. Master may be ahead of shipped 2.12.x.
      - The registry is only an upper bound for both vendors.
      - Trezor already shows the recipient for any ERC-20 and typed data field by field with no registry, so KeepKey must beat a higher bar than Ledger's blind result.
    - Settle it: freeze a real-traffic corpus, then run KeepKey (7.14.2, 7.16, RC19, alpha), Ledger (Speculos, blind signing off) and Trezor (core emulator) on each unit and tabulate.
    - Cost: 3-5 days.

12. **Contradiction: the coverage ceiling.**
    - The audit says 119/139 = 85.6%, with 20 actions not closable. The Language report says A+B+C = 121/139 = 87.1% with D = 18.
    - Both agree "within 2 rows", but they split firmware work differently: the audit lists 18 firmware rows, the Language report says 7 native decoders plus 20 generic extensions. The Off-device report says 16 firmware rows.
    - The audit's own cumulative percentages are unreconciled, it contains rows swaps.pro does not emit, and it is not volume-weighted.
    - Settle it: one reconciled row-level ledger with a single class column and a traffic weight. Do not quote any ceiling before it exists.
    - Cost: about 1 day.

13. **Claim: Off-device signing adds about 4 rows beyond offline, and the 79-row static class "needs no firmware and no online key".**
    - Why it may be false:
      - The 79 is a count of the audit's fixPath labels. About 56 have no stated dependency, and that split is a keyword pass.
      - The "about 4 rows (86, 87, 18, 71)" are partly firmware-dependent, since lookup-table rows need multi-schema.
      - The row indices differ between reports (0-based among 104 versus the JSON row index), so the same row numbers may point at different rows.
    - Settle it: re-map by stable row id and replay.
    - Cost: about half a day.

14. **Claim: custody (offline versus online) changes nothing about device RAM or flash.**
    - Why it may be false: this is true for certified envelopes, but contract-scoped certificates, per-cert revocation and a lookup-table binding cert are all unpriced firmware changes. With no device clock, an offline per-table cert needs an epoch design that is not in the alpha code (grep for "epoch" found nothing).
    - Settle it: spec the cert format, then price it in a build.
    - Cost: 1-2 days for the design plus a build.

15. **Assumption about the owner: D-018 amendments.**
    - The Off-device report proposes amending D-018 for lookup-table attestation, an online delegate with contract-scoped certs, and the per-tx v1 reversal. Each is an owner decision.
    - The handoff must not assume approval. Safe any-address certs (12-08) and "unknown tx = one-off NOT verified review" are standing rulings. "Desktop checked" labels and AdvancedMode-gated runtime provider text conflict with the owner's rule never to suggest AdvancedMode as a workaround.
    - Settle it: ask the owner for explicit yes or no on each option before it appears as a plan item.
    - Cost: one conversation.

16. **Claim: Monero (20.2 KB), Hive (13.4 KB), the 15,851 B animation and the 42 legacy ERC-20 rows (10,416 B) are displacement candidates.**
    - Why it may be false: each is a product or UX decision, not free. Removing a coin row may change the host protocol, and consumers (tokenByChainAddress, GetCoinTable) were not checked. The 42-row figure is 248 B per row times 42 and the dormant UTXO row count was not re-identified. The owner has rulings on Hive and XMR, and "7.17 pre-release: never defer to 7.18" cuts against deferring.
    - Settle it: get an owner decision first. Then grep the consumers and run the pyk coin-table tests.
    - Cost: one conversation, then about half a day.

17. **Claim: the confirming animation is "15,851 B" and can be removed or traded.**
    - Why it may be false: the number is a symbol sum, and the removal effect on the UX flow and on the 4-bit canvas change is untested. Memory says canvas and arena moves are risky for an RC.
    - Settle it: build without the animation and diff the bin. Owner UX sign-off is needed.
    - Cost: 1 build plus a decision.

18. **Claim: RC19's SRAM reserve spare is 2,388 B and the chain spare 2,804 B. The ask is 0.2-2.3 KB, "fits only if nothing else claims the spare".**
    - Why it may be false: the stack figure is a static upper bound, and the RAM ask is mostly estimates. Static growth must fit in 2,388 and static plus stack in 2,804, so a 2.3 KB ask leaves almost nothing for the 2.3 KB alpha port. Two bounds are being mixed (a reserve gate and a chain gate). The decoys-on-arena move is unbuilt and the owner called arena moves "spooky".
    - Settle it: read the CI lines per branch, and add the port plus asks in one build.
    - Cost: part of item 1.

19. **Claim: Universal Router F5 split route is "made of known commands", so the blocker is not missing commands.**
    - Why it may be false: nobody diagnosed which check fails (certified format-1 path or summarizer rules). The price of 500-1,000 B is a guess.
    - Settle it: replay real tx #8 (commands 0x0b, 0x10, 0x00, 0x10, 0x04) on the alpha emulator and log the failing check.
    - Cost: about 2 hours.

20. **Claim: the cost of the Seaport settle module is "about 4.9 KB, more than twice RC19's free space".**
    - Why it may be false: it comes from an Oct-30 pre-link, non-LTO object build on a different branch. Per-object text includes rodata and is not the alpha or RC19 image. It is used as a size analogy only.
    - Settle it: size from a CI ARM build of RC19.
    - Cost: part of item 1.

21. **Claim: 7.14.2 has 61,189 B free and 7.16 has 5 B free, so "nothing can be added on 7.14.2/7.16".**
    - Why it may be false: the 7.14.2 figure is from an official bin, so it is fine for flash. The 7.16 figure is an Oct-4 build that is not proven to be the shipped v7.16.0 tag. SRAM for both is unmeasured. A frozen release can still take a Desktop-side change. The "users get none of the 7.17 results" framing depends on the owner's decision about when users move.
    - Settle it: fetch the CI artifact for the v7.16.0 and v7.14.2 tags and run nm and size.
    - Cost: about 1 hour.

22. **Claim: the Ledger Solana app covers Jupiter, Kamino and OKX, and Trezor Solana has 8 base programs.**
    - Why it may be false: the Ledger numbers come from a blog dated 2026-11-16 and secondary articles (the "18 of 22" figure was not confirmed). Token-2022 extension handling on both vendors is unchecked. Hive's Ledger app is a 2022 community source.
    - Settle it: test the swaps.pro Solana rows against Speculos and the Trezor emulator.
    - Cost: 1-2 days.

23. **Claim: "KeepKey screens for the same two operations were NOT RECORDED."**
    - The only like-for-like data point is one-sided, so the owner cannot be told "we beat Ledger on GOLD or Aerodrome" yet. Alpha emulator results exist for GOLD (GOLD-ALPHA-EMULATOR-RESULT.md) but not on shipped firmware or a real device.
    - Settle it: photograph both operations on 7.14.2, 7.16 and alpha hardware.
    - Cost: about 1 hour with the device.

24. **Claim: the online delegate "adds no rows beyond offline in principle", but Relay and LI.FI closure "needs a Relay-published preimage; none is known".**
    - Why it may be false: hash-preimage binding is listed as unlocking up to 10 rows (feature 5) and the Language report puts those same rows in class D (impossible). The same rows are therefore counted both as impossible and as potentially closable.
    - Settle it: find out whether a Relay orderId recipe and a CoW uid recipe are published. If not, class D stands.
    - Cost: about 2 hours of reading.

25. **Claim: the strict ceiling and "today" numbers: 25.2% strict, 33.8% weighted (35/139).**
    - Why it may be false: the audit is not volume-weighted, and the owner's real-traffic gap list is a different universe from the 153 rows. "u16 type unlocks 0 of 104" shows the two disagree.
    - Settle it: build the traffic-weighted row ledger from item 12.
    - Cost: part of item 12.

CONTRADICTIONS BETWEEN REPORTS (summary):
- Multicall, SwapRouter02 and V4 (Language: class A or C on existing language) versus the Flash price of 1.0-2.5 KB for each as new decoders. Both cannot be true.
- The Language report says Safe any-address already includes setFallbackHandler but not setDomainVerifier. The Off-device report says Safe certs are signed but 0 are served. The Flash report treats F4 as built on alpha. Which of these is in RC19 is unmeasured.
- Row indices: the Language and Off-device reports number rows differently (stable id versus 0-based among 104).
- Firmware row count: 16 (audit) versus 18 (Language, which counts rows that are not firmware) versus 7+20 (Language split).
- Class D versus hash-preimage binding (item 24).
- The RC19 delta of +752 B versus "pin only" (item 8).
- Stack headroom: alpha 7,972 B versus RC19 3,828 B, and the alpha 2.3 KB port plus Seaport and Solana 24 will eat most of that.

WHAT THE HANDOFF CAN SAFELY CLAIM TODAY:
- The measured baselines: RC19 has 497 B free flash, with SRAM reserve spare 2,388 B and chain spare 2,804 B (confirm against the CI log lines first, see item 8). Alpha has 24,161 B free but is a different feature set. The EOS savings are already spent.
- The registry counts and Trezor/Ledger behaviors, labeled as source reads or docs, not device runs.
- The class A/B/C/D split as a source-reading hypothesis, with the "closable" rows labeled UNVERIFIED on hardware.
- Offline custody collides with nothing in D-018. Per-tx v1 text is refused by firmware.
- Custody choice does not change device RAM or flash.

WHAT IT CANNOT SAFELY CLAIM TODAY:
- That the firmware asks fit. The net is -6.9 KB to +1.0 KB, built from unbuilt estimates and unmeasured displacements.
- Any "more coverage than Ledger and Trezor" claim, or any percentage (67.6%, 51.8%, 87.1%, 85.6%). There is no corpus, no comparison column and no volume weighting.
- That the A rows are "expressible today". None were replayed, 22 need 7.17, and users are on 7.14.2/7.16.
- That any D-018 amendment, any displacement of Monero, Hive, animation or legacy tokens, or any product trade is approved.
- That off-device signing relieves RAM or flash.