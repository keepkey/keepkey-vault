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

## F10: generic ERC-20 definition at any token address (added 12-09, owner decision)
Owner: sign per CONTRACT (the DEX router), never per token. Every ERC-20 on Aerodrome and Uniswap must get at least who/what.

**Problem.** `entry_is_for()` in `lib/firmware/signed_metadata.c` does an exact `memcmp` of the definition's contract address against `msg->to`
(then selector, then chain id). Host code cannot change that, so each token needs its own signed entry. Measured on 12-09: the gateway
serves 297 Base transfer entries (299-token Pioneer snapshot); the owner's GOLD (`0x2218b3908b2f33b75241397a26fb27383cd8b35c`) has none, so a
plain transfer goes to the device blind. The Ledger Flex also blind-signs it (To = token contract, no recipient, no amount), so this is the
chance to beat it.

**Ask.** A blank-address ("any contract") definition class limited to three ERC-20 shapes: `transfer(address,uint256)` 0xa9059cbb (68 B),
`approve(address,uint256)` 0x095ea7b3 (68 B), `transferFrom(address,address,uint256)` 0x23b872dd (100 B). Same idea as the Safe generic
definitions already decided for alpha (see `feedback-safe-any-address-clearsign`). Check first whether alpha's blank-address Safe code can be reused.

**Device screen (no symbol, no decimals; the device cannot query the chain).**
1. Action: "Token transfer" / "Token approval".
2. Token: the full contract address (`msg->to`), paged, NEVER ellipsized.
3. Recipient (or Spender; From for transferFrom): full address.
4. Amount: raw integer units, labelled "units" so nobody reads it as whole tokens. Approve with max uint256 shown as "Unlimited".
Desktop shows symbol and decimals read from the chain on its own card, marked as read by Desktop, not by the device.

**Safety constraints.**
- Value must be zero (an ERC-20 call with ETH attached is not this shape); reject otherwise.
- Calldata length exactly 68 / 100; no trailing bytes.
- Not for contracts where the same selector means something else: the device cannot know. Risk accepted by the owner (look-alike contract), as for Safes.
- Desktop does the web checks (is it a real token, is the recipient new) and shows "token not reviewed" when it is not in the registry.

**Flash.** RC18 had 1,249 B free; F10 likely needs a few hundred bytes of code and no per-token data. Candidate trade: the native decoders that signed
certificates already cover (see Open question 3).

**What does NOT need firmware.** Signing the router contracts themselves: classic Aerodrome Router, Uniswap V2/V3 routers (per-contract entries).
The Universal Router (`0xcAF2…7c67` on Base, Uniswap's own UR on each chain) still needs the F5-family decoder above, because the swap is packed in `commands`/`inputs`.

**Test.** Emulator: transfer GOLD on Base to an address; expect the screens above and no blind-sign prompt. Negative: nonzero value, 69-byte calldata, a `Transfer` selector on a non-token contract (must still show the generic screens, which is the accepted risk).

### F10 revision (12-09, after the vault-v11-agent-1 review)
- **Status: HOLD until the alpha GOLD test.** Alpha 8dab94c51 may already sign standard token calls on any token through the per-transaction
  "NOT VERIFIED" review (capability 33, unverified-tx-confirm). If its screens already show token + recipient + amount, F10 shrinks to "improve those
  screens": no new definition class, no flash cost. Test: GOLD transfer on Base (`0x2218b3908b2f33b75241397a26fb27383cd8b35c`) on the flashed alpha unit; record
  the exact screens. NOT YET RUN: the owner's unit was on a non-alpha build when the Ledger photos were taken, and this session cannot see the device screen.
- **Trust label (replaces the "certified blank-address definition" ask).** A signed blank-address definition would carry "KeepKey verified" for any look-alike
  contract implementing `transfer(address,uint256)`. Instead: native decode labelled "token not verified"; upgrade to "Desktop checked" only when Desktop
  confirms a real token; "KeepKey verified" stays for certified contracts and registry hits. The Safe risk decision does not extend to a badge on any contract.
- **Flash.** The "few hundred bytes" figure is unmeasured and wrong to rely on: RC19 has 497 B free and today's alpha changes were about 2.3 KB.
- **Added negative tests.** value > 0 (reject); `transferFrom` with from = a Safe (the queued "your <token>" wording); raw units must always have Desktop's decimals row beside them.
- **Ledger evidence for "blind-signs it".** `docs/LEDGER-COMPARISON-20261209.md` (commit cba58e653) and the six owner photos `/Users/highlander/Downloads/IMG_1910.jpg`..`IMG_1915.jpg`:
  GOLD transfer shows "Blind signing ahead", To = token contract, no recipient, no amount, only a hash. Same for the Aerodrome swap.

### F10 RESULT (12-09, emulator): shrinks to screen polish. See `GOLD-ALPHA-EMULATOR-RESULT.md` (commit 315b321a3).
Alpha signs GOLD transfer/approve/transferFrom with AdvancedMode off and shows the full token contract, full recipient and raw amount. No new definition class, no flash for one.
Remaining firmware asks: keep a number on one page, "message" wording on approve/transferFrom. Desktop owns symbol+decimals and the "Desktop checked" upgrade.
