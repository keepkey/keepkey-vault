# GOLD on alpha: emulator result (2026-12-09)

Question (F10): does alpha already sign ANY ERC-20 call with useful screens, without a definition?
**Answer: yes for transfer, approve, transferFrom. F10 as a new definition class is not needed. It shrinks to screen polish.**

Setup: standalone alpha emulator `~/keepkey-toolchain/emu-alpha-57c35e780/kkemu` (alpha head 57c35e780 = 8dab94c behaviour; tests-only difference per the alpha-testing handoff),
blank flash, throwaway test mnemonic, UDP port 22940, AdvancedMode OFF, firmware 7.17.0, capabilities include 33 (unverified-tx-confirm).
Signed over hdwallet `ethSignTx`, Base (8453), to GOLD `0x2218b3908b2f33b75241397a26fb27383cd8b35c`, recipient/spender/from are dummy 0x111../0x222../0x333.. addresses. Nothing broadcast.
Probe: `~/keepkey-audit-rigs/gold-probe-20261209/zz-gold-probe.test.ts` (copy into `tests/emulator/`, run with `KK_EMU_UDP_PORT=<port> bun test`).
Not tested: Desktop's card (this run bypassed Desktop), a physical device. Screens read over DebugLink, verbatim.

| Case | Outcome | Device screens (verbatim) |
|--|--|--|
| transfer 1.5 GOLD | signed, no AdvancedMode | `Send 1/2`: Unknown token contract 0x2218b3908B2f33B75241397a26fB27383cd8B35c. `Send 2/2`: Send 1500000000000000000 base units to 0x1111111111111111111111111111111111111111? `Tx on Base`: Send the tokens from your wallet, paying up to 0.002 ETH for gas? |
| approve exact 2 GOLD | signed | `Approve 1/3`: Unknown token contract <full>. `Approve 2/3`: Allow 0x2222...2222 amount or token ID: 20000000000000. `Approve 3/3`: 00000? `Tx on Base`: Send the message from your wallet... |
| approve UNLIMITED | signed | `UNLIMITED approval 1/2`+`2/2`: Allow 0x2222...2222 to spend ALL your 0x2218b3908B2f33B75241397a26fB27383cd8B35c. Then `Approve 1/2`: Unknown token contract <full>; `Approve 2/2`: Allow <spender> to withdraw up to UNLIMITED? `Tx on Base`: Send the message from your wallet... |
| transfer with 0.001 ETH attached | signed | `Send`: Send 0.001 ETH to <GOLD contract>. `NOT VERIFIED`: Nobody has checked what this transaction does. It can take your funds. `Unverified Call`: To <contract>; Selector 0xA9059CBB / Data 68 bytes / Value 0.001 ETH. Then `Ethereum Data Hash`: 5377FFF6...FFE4EB3 |
| transferFrom 1 GOLD | signed | `Token transfer 1/3`: Contract <full>. `2/3`: From 0x3333...3333. `3/3`: To 0x1111...1111 / Base units or token ID: 1000000000000000000. `Tx on Base`: Send the message from your wallet... |

## What this settles
- Who/what for any token is already on the device: full token contract, full recipient (or spender / from), amount. Beats the Ledger (blind: only the token contract, no recipient, no amount, a hash).
- No "NOT VERIFIED" wording on a standard token call. It is labelled "Unknown token contract". "NOT VERIFIED" appears only when ETH value is attached (not a standard token call).
- Unlimited approval gets its own red "UNLIMITED approval" screens.

## Polish list (what F10 becomes)
1. **No decimals.** "1500000000000000000 base units" is unreadable. Desktop must show symbol and decimals read from the chain beside it. The device cannot know them.
2. **Wording.** Final screen says "Send the message from your wallet" for approve and transferFrom (queued fix 1). Transfer already says "Send the tokens from your wallet".
3. **Number split across pages.** The exact approve amount breaks mid-number (`20000000000000` / `00000`). A reader can miscount zeros. Keep a number on one page or add digit grouping.
4. **Label.** "Unknown token contract" is honest. Desktop upgrades it to "Desktop checked" when it confirms a real token; never "KeepKey verified" without a certificate.
5. **Native decode accepts any contract with these selectors** (the accepted look-alike risk): a contract that merely implements transfer(address,uint256) gets the same screens. Desktop is where authenticity is checked.

## Still needs a physical device
Whether the owner's real alpha unit behaves the same (alpha 8dab94c flashed). The emulator library is the same code, so expect yes; one GOLD send on the unit would confirm.
