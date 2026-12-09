# Firmware handoff: what blocks server-side ClearSign growth (2026-12-09)

Goal (owner): coverage grows by signing and publishing definitions server-side, never by a Vault or
firmware release per program. See `docs/CLEARSIGN-LIVE-CATALOG-PLAN.md`. Firmware work is only what a
signed definition cannot express. Do not start before reading `~/keepkey-audit-rigs/issuer/batch7/FIRMWARE-GAPS.md`
(F1..F9, code locations, EVM) and `COVERAGE.md`; this file adds Solana and orders everything by REAL traffic.

Constraints: RC19 has 497 B flash free. No firmware tagging (owner only). Alpha is where risky things go first.
Everything is measured from the owner's real history (Desktop log 12-07..12-09, 149 Solana signing requests, batch 7 census).

## Ranked by real traffic

| Rank | Gap | Real evidence | Server-side after fix |
|--|--|--|--|
| 1 | Solana u16 argument type (ARG_U16, ideally labelled values for side/market/coin) | paperacid `open` (disc e4dc9b47): u8,bool,u16,u8,u64,u16,u16,u64. 8 args fit exactly once u16 exists. 5 of 16 requests on 12-09 alone | `open` schema signed in the next ceremony |
| 2 | Several schemas per Solana transaction (RC18 accepts one; everything else must be inert) | paperacid fund_courier + redeem + courier_withdraw bundled; Mint + `fill_ledger`; setup/delegate bundles | any bundle of already-signed schemas |
| 3 | Solana lookup-table accounts without a live signer (v0 with ALTs: today's per-tx LUT proof needs a delegate signature, which D-018 forbids offline) | router `routeUGWg…` swap, 3 lookup tables (12-09 15:25Z); PumpSwap router sell | swap routers become describable |
| 4 | Token / Token-2022 housekeeping (WithdrawExcessLamports 0x26, ATA close/sync) treated inert | 12-09 15:23Z batch, 6 instructions, fell to opaque path in Desktop; check whether firmware already treats it as inert | none, may only need Desktop |
| 5 | EVM F3 + F9 Base token table (USDC/WETH) | Base USDC shows "unknown token" | token list entries |
| 6 | EVM F7 "(the Safe)" instead of "NOT this wallet" | Safe batches, tx #30 | none |
| 7 | EVM F2 SafeTx inner call as to/value/selector | all SafeTx typed data shows raw hex | per-selector decode |
| 8 | EVM F5 Universal Router split routes (0x0b,0x10,0x00,0x10,0x04) | 11-01 swap signed blind; this is the Uniswap case | decoder extension; ERC-7730 cannot express a command stream |
| 9 | F4 any-address (Safe generic) | owner decided 12-08: build on alpha, limited to the Safe's own ABI | already decided |
| 10 | F1 nested batches, F6 Relay multicall tail, F8 enum limit | one-offs | |

Ranks 1-3 matter most for the "agents find new programs" loop: they make the Solana schema language
expressive enough that a signed definition is all a new program needs.

## Open questions for the firmware owner

1. Rank 4: does firmware already accept Token/Token-2022 `0x26` and ATA close as inert? Desktop's matcher said "no local
   catalog match" for the batch; confirm firmware behaviour on the emulator with the 15:23Z transaction (raw base64 in the
   Desktop log; not committed, it carries the owner's address).
2. Rank 3: is there a design where the device accepts LUT accounts bound by a cert signed in the offline ceremony (per
   table address, with expiry) instead of a per-transaction proof?
3. Flash: what must be removed to fit ranks 1-3? Batch 7 measured 5,228 B from deleting the 0x, THOR/Maya, Sablier native
   decoders after certificates match their coverage.
4. Does a manifest-driven world need any device change? Intended answer: no. The device keeps verifying certificates
   against the embedded root; the manifest is a host-side index.

## Test material

- Emulator build recipe and the library pin: `~/keepkey-toolchain/vault-cs-judge/Makefile` target `build-emulator`.
- Replay of real history: `projects/keepkey-sdk/tests/_replay-history.js` (private fixtures, never commit);
  judge: `_judge.js`; output with all 31 EVM cases: `~/keepkey-audit-rigs/clearsign-history-runs/20261209-live-57c35e780/`.
- Solana decode helper: `/private/tmp/claude-501/s/dec2.ts` (scratch; may be cleared).
- Paperacid IDL: `~/keepkey-audit-rigs/issuer/batch7/solana/work/src-f812e9f33/projects/acidpump-er/paperacid/public/paperacid-mainnet.idl.json`.

## Aerodrome Universal Router (added 12-09, from the owner's real GOLD swap)
- Router `0xcAF22ce31298CF2BF1D152862F80216478ad7c67` (Base), selector `0x3593564c` `execute(bytes commands, bytes[] inputs, uint256 deadline)`. Verified source on Sourcify, Velodrome-family UniversalRouter. Official Aerodrome ownership NOT confirmed (web search found no listing; check Aerodrome's own contracts page or deployer `0xd750E4…`).
- Not covered by batch 7: its Aerodrome leaf is the classic Router `0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43` (`swapExactTokensForTokens`), which Aerodrome's own UI does not use for ETH swaps.
- A signed definition cannot describe this call: the swap lives inside `bytes commands` + `bytes[] inputs`. Needs a native decoder (F5 family) for the Velodrome layout: WRAP_ETH 0x0b, V2_SWAP_EXACT_IN 0x08 with input (recipient, amountIn, amountOutMin, bytes path, payerIsUser, isUni), path = token(20) | stable flag(1) | token(20). Desktop already reads this shape (partial card, unverified); fixture `__tests__/fixtures/aerodrome-ur-swap.hex` in the Vault repo.
- Firmware size: the decoder must be address-pinned per router and only ship if it fits; F5 already "does not fit" on RC19.
