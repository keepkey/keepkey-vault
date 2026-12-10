# Ledger vs KeepKey, same operations (2026-12-09)

Device: Ledger Flex-class touchscreen with the Ethereum app, Base network. Photos: /Users/highlander/Downloads/IMG_1910.jpg to IMG_1915.jpg (owner, 12-09).

## What the Ledger showed
| Operation | Screens (4 pages) | What the user could verify |
|--|--|--|
| Send GOLD (ERC-20 transfer) to the Ledger address | "Blind signing ahead: if you sign this transaction, you could lose your assets" (Back to safety / Accept risk and continue). Page 2: From = sender; To = `0x2218b3908B2f33B75241397a26fB27383cd8B35c` (the GOLD CONTRACT, not the recipient); Max fees. Page 3: Network "Base", Transaction hash. | Neither the recipient nor the amount appears anywhere. Only the hash. |
| Aerodrome swap (0.001 ETH, Universal Router `execute`) | Same blind-signing warning. Page 2: From; To = `0xcAF22ce31298CF2BF1D152862F80216478ad7c67` (router); Max fees. Page 3: Network, Transaction hash. | No amount, no output token, no minimum received. |
| Message signing | Refused until the "blind signing" setting is turned on (owner report). | n/a |
Also shown first: an "Enable Transaction Check?" prompt (third-party warning service, T&Cs at ledger.com/tx-check, "Yes, enable" / "Maybe later").

## What KeepKey showed
NOT RECORDED. The vault log shows one KeepKey GOLD send at 18:48 UTC: `ETHEREUMSIGNTX`, two BUTTON_REQUESTs, broadcast to Pioneer. The log does not say which definition (if any) was attached or what the screens said. Needs photos from the owner of the same two operations.

## Take-aways
- A Ledger blind-signs both a plain ERC-20 transfer of a custom token and the Aerodrome swap, so "no clear-sign for GOLD / Aerodrome" is parity today, not a loss.
- Ledger's "To" for a token transfer is the token contract. A reviewer cannot tell the recipient from the screens.
- KeepKey's bar to beat: show token, amount and recipient for the GOLD transfer, and amounts for the swap.
