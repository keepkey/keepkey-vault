# swaps.pro clear-sign coverage and plan to full coverage (2026-12-09)

Source: swaps.pro audit `swapPro/projects/swapspro/docs/clearsign-catalog.md` (master 59b8b53, not run). Scored by a 20-group workflow, each group assessed then challenged by a skeptic, percentage computed in code. Ground truth: live gateway catalog (6,953 entries, snapshot 12-09), alpha firmware measured on the emulator, Desktop card source.

## Score
- Actions found: 153 (14 not applicable: server-signed, provider-only or not built). Scored: 139.
- FULL 35, PARTIAL 24, BLIND 74, NONE 6.
- **Strict clear-sign coverage: 25.2%** (device shows what + who + how much). **Weighted: 33.8%** (PARTIAL counts half).
- Not volume-weighted: no traffic data for these rows. Treat as a coverage map, not a user-impact figure.

### Caveats the critic found (read before quoting the numbers)
- Some FULL rows (approve on zora, robinhood, lifi, aero-uni) rest on one emulator run with dummy addresses; the device printed `0x2222...2222` shown as a full address only because the dummy is repeated. Demote to PARTIAL until a device run shows a real full address.
- Rows swaps.pro does not emit (Aerodrome gauge, veAERO, Uniswap V2/V3 router, position manager, USDPR/sUSDai/Hyperliquid flows) are hypothetical. A swaps.pro-only percentage needs a rerun that separates emitted from generic rows.
- `splits` scored 0 actions: untraced, not covered.
- The plan's cumulative percentages double-count some rows (WETH, Permit2) and are NOT reconciled; use the action counts, not the plan's running totals.
- The Safe any-address certificates (batch 8) were not found in the public catalog and the gateway returned OPAQUE for `execTransaction` 0x6a761202 and `multiSend` 0x8d80ff0a. The alpha handoff says batch 8 is served; this must be reconciled before WP5a counts.
- Firmware packages are not priced in bytes; RC19 has about 497 B free. Everything past the no-firmware packages is alpha-only until a flash plan exists. Users are on 7.14.2, not alpha.

## Per protocol group (strict)
| Group | Scored | FULL | % |
|--|--|--|--|
| cow | 11 | 1 | 9.1 |
| lido | 3 | 0 | 0 |
| 0x | 2 | 1 | 50 |
| propass | 3 | 1 | 33.3 |
| lifi | 5 | 1 | 20 |
| pioneer-thor | 10 | 6 | 60 |
| deposit-addr | 7 | 2 | 28.6 |
| relay | 9 | 1 | 11.1 |
| hive-magi | 7 | 4 | 57.1 |
| robinhood | 5 | 1 | 20 |
| zora | 3 | 1 | 33.3 |
| batch | 10 | 4 | 40 |
| splits | 0 | 0 | n/a |
| clanker | 1 | 0 | 0 |
| meteora | 4 | 0 | 0 |
| sol-conf | 9 | 0 | 0 |
| usdpr | 16 | 5 | 31.3 |
| perps | 6 | 1 | 16.7 |
| providers | 8 | 4 | 50 |
| aero-uni | 20 | 2 | 10 |

## Non-FULL actions by fix path
- gateway-entry: 33
- signing-ceremony: 46
- desktop: 3
- firmware: 16
- protocol-change: 5
- out-of-scope: 1

## Plan (as produced; cumulative figures unreconciled, see caveats)
# swaps.pro clear-sign coverage: plan to full coverage

All percentages are strict FULL over 139 scored actions, starting at 35/139 = 25.2%. A row counts only when I expect the device screen to show everything material. Packages are ordered by cost per owner ceremony.

**Unverified items that could move numbers**
- Whether the signed-schema language supports tuple, `address[]` and `bytes[]` args. No live entry exists to copy from.
- Whether RC19 already carries embedded-call support for 0x.
- Whether the EOS-retirement branch (`release/717-retire-eos`, measured -16,440 B) is in the RC19 stack.
- The mainnet EthFlow address, and every Pro Pass, sUSDS and sUSDai address. Check each on-chain before it goes in a ceremony list.

## 1. Work packages

| # | Package | Owner | Actions closed (FULL) | Effort | Depends on | Cumulative |
|---|---|---|---|---|---|---|
| WP1 | Agent-only: Desktop plus swaps.pro builder changes. No ceremony, no firmware. | agent | 8 (below) | S-M | alpha or 7.17 for the ERC-20 rows | 43/139 = **30.9%** |
| WP2 | **Ceremony Batch A**: static EVM definitions | owner signs, agent prepares | 14 (below) | S each | none | 57 = **41.0%** |
| WP3 | Batch A, Solana part: PaperAcid (USDPR) definitions | owner signs | 3 | S | none | 60 = **43.2%** |
| WP5a | Batch A, Safe part: any-address Safe certs | owner signs | 2 | M | confirm RC19 generic Safe test | 62 = **44.6%** |
| WP6 | **Ceremony Batch B**: typed-data definitions | owner signs | 6 | S-M | none | 68 = **48.9%** |
| WP4 | **Ceremony Batch C**: router and DEX catalog, after a schema-capability spike | agent spike, then owner signs | 9 | M | spike result | 77 = **55.4%** |
| WP7 | Batch C: 0x AllowanceHolder | owner signs | 2 | M | embedded-call support in the shipping firmware | 79 = **56.8%** |
| FW-A | Solana firmware: multi-schema per tx or inert-helper handling, Token-2022 extension exception, known-message table | firmware | 13 | M | flash displacement (section 4) | 92 = **66.2%** |
| FW-B | Safe F2: decode the SafeTx inner `to`/`value`/selector | firmware | 4 | L | flash; WP2 and WP4 for the inner multisend | 96 = **69.1%** |
| FW-C | SwapRouter02 `multicall` decoder plus token-agnostic Universal Router decoder (F5/F6) | firmware | 8 | L | flash | 104 = **74.8%** |
| FW-D | Uniswap V4 PositionManager action stream, plus the Velodrome-family Universal Router decoder | firmware | 2 | L | flash | 106 = **76.3%** |
| FW-E | Small firmware asks, each separately priced (below) | firmware | 5 | S-L | flash | 111 = **79.9%** |
| T | Tail work with no firmware (below) | agent and owner | 8 | S-L | traces | 119 = **85.6%** |

**WP1 contents**
- ERC-721 position-NFT approve and `safeTransferFrom`: record the emulator screens (aero-uni).
- Permit2 off-chain typed-data rows: record the emulator screens and show the spender name in Desktop (aero-uni).
- Hive `limit_order_create`: sign it alone, then send each fee as a separate `/hive/sign-transfer`. This is a swaps.pro change, and it needs firmware 7.17 or later.
- Magi deposit: split the transfer and the `custom_json` into two broadcasts, and handle partial failure.
- THORChain native EVM swaps: build them through the pinned router `depositWithExpiry(vault, 0x0, amount, memo, expiry)`.
- NEAR Intents Bitcoin send: add a KeepKey BTC send with no memo through Desktop or BEX.
- ERC-20 transfer and approve for unlisted tokens: Desktop decimals and label polish on the native alpha path. Per-token catalog entries are not needed.

WP1 also carries the following work, which closes no rows by itself:
- The schema-capability spike for WP4: test tuple, `address[]` and `bytes[]` rendering on the emulator.
- Capturing Pioneer's real Relay `evmTx` per chain.
- Tracing the Chainflip module, the Pro Pass chain, the Robinhood bridge send and LI.FI's contracts.

**WP2 contents (Batch A, EVM, 14 rows)**
- Lido stETH `0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84`, `submit(address)` `0xa1903eab`, length 36, payable.
- WETH `deposit()` `0xd0e30db0` and `withdraw(uint256)` `0x2e1a7d4d` on every chain. This closes the two lido rows and the aero-uni WETH row.
- Permit2 `approve(address,address,uint160,uint48)` `0x87517c45`, a single address on all chains. This closes the zora, batch and aero-uni rows.
- Pro Pass `mint()` `0x1249c58b` on Base 8453. The contract is immutable with a 100 cap.
- ERC-4626 per vault: `deposit`, `redeem` and `withdraw` for sUSDS, sDAI and sUSDe. This is two rows.
- sUSDe `cooldownAssets` and `cooldownShares`, then `unstake(address)`. This is two rows.
- CoW EthFlow `createOrder{value}` and `invalidateOrder`. The EthFlow address must be verified per chain.

**WP3 contents:** `withdraw`, the `withdraw_all`/`claim_owner`/`courier_*`/`fund_courier` family, and `redeem(shares)`.

**WP5a contents:** the generic Safe `execTransaction` `0x6a761202` and `multiSend` `0x8d80ff0a` any-address certs. They also cover multisend of plain `0xa9059cbb`, `0x095ea7b3` and empty-data sends. Test these on RC19 first. WP5a adds no ceiling beyond the one-liner here.

**WP6 contents (Batch B, typed data)**
- The CoW GPv2 Order, keyed on domain name and settlement `0x9008D19f58AAbD9eD0D60971565AA8510560ab41`.
- Five Hyperliquid types: `ApproveAgent`, `Withdraw`, `UsdSend`, `SpotSend` and `UsdClassTransfer`. The resolver needs `chainId>0` and a 40-hex `verifyingContract`, and zero address passes.

**WP4 contents (Batch C)**
- Contracts: Uniswap V2 Router02, V3 SwapRouter static single-hop, NonfungiblePositionManager `mint`/`increaseLiquidity`, Aerodrome classic Router and `addLiquidity`, Aerodrome Slipstream, and veAERO.
- Universal Router execute on Base for Zora (`0x6ff5693b...b43`, 8453), using the native decoder entry.
- Robinhood 4663 bare `exactInputSingle` `0x04e45aaf`.
- All of these depend on the spike. If tuples or arrays do not render, the affected rows slide to FW-C.

**WP7 contents:** the AllowanceHolder `exec` `0x2213bc0b` embedded-call definition on chains 1, 10, 56, 137, 143, 8453, 42161 and 43114. It also closes the batch swap leg that uses 0x. The Settler action long tail (RFQ, UniswapV3, `swapFeeBps`/`swapFeeToken`) must be covered or fail closed. Users on 7.14.2 or 7.16 stay BLIND.

**FW-A contents (13 rows)**
- Seven Solana confidential-balance rows: enable, reallocate, apply pending, hide, reveal, stage proof and close proof.
- The `solana-conf-bal/v1` signMessage known-message row.
- USDPR bundled instructions.
- Meteora `swap2` buy and sell, and `createPool`.
- The USDPR Raydium swap. This one needs a v0 transaction with a lookup table (gap rank 3).

**FW-B contents (4 rows):** the SafeTx typed row, CoW TWAP steps 1 and 2 (`setFallbackHandler`, `setDomainVerifier`), and the Safe multisend with an inner swap.

**FW-C contents (8 rows):** aero-uni Universal Router any pair, aero-uni Universal Router on 137/56/43114, SwapRouter02 `multicall`, the three Robinhood multicall rows, Zora Universal Router sell (needs `PERMIT2_TRANSFER_FROM`, command `0x02`), and the NonfungiblePositionManager multicall bundle.

**FW-E contents (5 rows):**
- TWAP `createWithContext`, which needs a nested-bytes decode.
- LI.FI Solana-origin, which needs lookup-table and multi-instruction support.
- Magi `vsc.call` rendering.
- Maya memo routing to `mayachain_parseConfirmMemo`.
- Cosmos memo routing.

**T contents (8 rows, reordered by cost)**
- Chainflip Vault `xSwapNative`/`xSwapToken` schemas, after a trace.
- NEAR SOL send, which needs a swaps.pro Solana signer through Desktop.
- NEAR XRP and Cosmos-family sends.
- Pro Pass `mintWithVoucher` and sUSDai, once its contract is identified.
- Aerodrome gauge, as an any-address ABI-limited definition.
- Clanker v4 `deployToken` `0xdf40224a`, which needs a dynamic-offset ABI walker and probably nested-tuple firmware support.
- USDPR send and receive through a signed Token-2022 definition plus the recipient-owner proof.

Without any firmware beyond RC19, WP1 through WP7 plus the non-firmware tail rows reach about 60%.

## 2. Gaps a signed definition cannot close (20 actions)

The honest ceiling is 119/139 = **85.6%** strict. Closing these needs a protocol change or accepting the cap.

| Gap | Count | Why a definition cannot close it | Ceiling |
|---|---|---|---|
| CoW `OrderCancellations`, `invalidateOrder`, `setPreSignature` and TWAP `remove` | 4 | The order uid or hash is a digest, so the device cannot show what it cancels. Desktop shows the matching order. | PARTIAL |
| Relay `depositNative` and `depositErc20` (EVM and Solana), the origin-router multicall, and the Pioneer-served router | 8 | Destination chain and recipient sit inside the opaque `orderId`. The multicall is variable-length. Adding entries on more chains moves rows from BLIND to PARTIAL, which helps the weighted score but not the strict one. | PARTIAL, or refuse the route |
| LI.FI EVM swaps, EVM bridges and EVM to Solana, plus the batch swap leg through a dynamic router | 4 | Inner `swapData` callData is opaque, and selectors change per quote. | PARTIAL: receiver, `minAmount` and destination chain from the outer fields, inner call hidden |
| Solana confidential `ConfidentialTransfer` | 1 | The amount is encrypted. FULL needs the device to hold the ElGamal key, which is a new RAM-heavy firmware message. | PARTIAL |
| Meteora `createConfig` | 1 | The nested curve struct is shown only as a hash. | PARTIAL |
| NEAR sell side on TON, Sui, Aptos, Cardano, Stellar, Tron and NEAR | 1 | A KeepKey cannot sign these chains (buy side only). | out of scope |
| Deposit-address authenticity | 1 | The address is controlled by the protocol, so the device cannot tell it belongs to this swap. Desktop can show a re-fetched 1Click status card, labelled not device-verified. | PARTIAL |

If Relay publishes an `orderId` preimage that the host attests, the 6 Relay deposit rows become closable. That would raise the ceiling to 125/139 = 89.9%.

## 3. Do these three first

1. **WP1.** No ceremony and no firmware. It reaches 30.9% and also runs the schema-capability spike and the traces that unblock WP4.
2. **WP2, with WP3 and WP5a as Batch A.** One owner ceremony covers 19 rows (14 EVM, 3 Solana, 2 Safe). Cumulative is 44.6%. Gateway load waits for the owner's go.
3. **WP6 as Batch B.** It adds 6 rows at S-M effort with no firmware change, which brings the total to 48.9%.

## 4. Risks

- **Flash.** RC19 has about 497 B free, and alpha changes cost about 2.3 KB. FW-A through FW-E are L-sized and none fits as-is. Each firmware ask must name what it displaces:
  - The EOS decoder is the one large candidate (about 16 KB). Confirm it is in the RC19 stack.
  - Smaller trades are Maya and Cosmos memo routing versus the Solana known-message table.
  - Otherwise those firmware items slip to alpha, and Desktop users on 7.14.2 or 7.16 stay at the WP1 to WP7 level.
- **Firmware version split.** Users are on 7.14.2, and the Hive split, the 0x embedded call and several firmware asks need 7.17 or later. Percentages assume 7.17 or later.
- **Unproven schema language.** Tuples, `address[]` and `bytes[]` are untested. WP4 (9 rows) could drop to roughly 4 if they fail, taking the cumulative from 55.4% to about 52%.
- **Contract assumptions.** Several addresses (EthFlow, Pro Pass, vaults, sUSDai) and selectors rest on the audit rather than on a trace. A wrong pin is a signed wrong entry, so verify on-chain before each ceremony.
- **Safe generic certs.** Any-address definitions are the highest-risk class. A bug there is a blind-sign path across all Safes, and it needs a red strip plus a name record for the CoW fallback handler and ComposableCoW.
- **0x long tail.** An incomplete Settler action decode is worse than BLIND if it displays a misleading summary. It must fail closed.
- **swaps.pro changes.** Splitting the Hive and Magi broadcasts can strand a deposit with no withdraw helper (`magi.ts:142-150`). The THORChain router path must not break the fallback.
- **Coverage claims.** The 119 figure is a ceiling. Every row is still untraced and unverified on hardware, so each package needs real-device or emulator evidence before it is counted. The unit totals reconcile to 104 non-FULL actions, but the deposit-address cross-cutting row's scoring is inconsistent, so treat the figures as accurate to within one row.
- **Ceremonies.** Three or four owner batches are hand-run, so any rejected entry costs a full re-ceremony. The gateway must not deploy until the owner says go.

## Critic: defects to fix in the plan
- Cumulative math does not follow from the stated counts. WP1 says "8 actions" but lists 7 bullets plus non-closing items, and several rows are counted in more than one package: the WETH row is in WP2 and is also claimed for aero-uni, and the Permit2 rows are in WP1 and WP2. Fix: build a row-level ledger (row id -> package) and derive every cumulative figure from it. Also state the per-package action counts: WP2 says 14 but the bullets sum to about 10 to 12.
- The "about 60% without extra firmware" claim conflicts with the table. WP1 to WP7 reach 56.8% and the tail adds 8 rows, which gives 62.6%. But the tail includes Clanker, which needs firmware, and the NEAR SOL and XRP sends, which need new swaps.pro signers. Fix: recompute the no-firmware ceiling by row, and move the firmware-dependent tail rows out of it.
- Strict versus weighted score is inconsistent. The plan tracks strict only, but the stats show a weighted 33.8%. The Relay and LI.FI note says new entries help the weighted score only. Fix: report both percentages per package, and say plainly which one is the target.
- Several FULL levels look too generous. The approve spender is shown as 0x2222...2222 in the emulator notes, and the owner's hard rule is that addresses are never ellipsized. Rows that depend on one emulator run with dummy addresses should be PARTIAL until a device run shows the full address. Affected rows: zora approve, robinhood approve, lifi approve, aero-uni approve. Fix: demote them, or add a mandatory device verification step.
- Rows are counted FULL that depend on unverified preconditions. Examples: isKeepKey being set (otherwise the 29-byte suffix breaks the 68-byte approve match), Desktop routing typed data to the streamed path, and Desktop supporting wallet_sendCalls. Fix: score these as conditional, or add a WP1 verification task for each.
- Rows are planned that swaps.pro does not emit. Aerodrome gauge, veAERO, Uniswap V2/V3 router, NonfungiblePositionManager, and the USDPR/sUSDai/Hyperliquid flows have no swaps.pro code (the evidence says "grep finds no such code" and "every row describes a hypothetical flow"). Fix: separate "swaps.pro-emitted" rows from "generic dapp" rows and report coverage on emitted rows only, or mark the hypothetical rows as out of the metric.
- The ceremony ordering conflicts with constraints. WP2 lists contracts that are unverified (EthFlow per chain, Pro Pass, sUSDai, vault addresses), but Batch A is the first ceremony. Fix: move any row whose address is unverified to a later batch, and gate each ceremony on an on-chain verification checklist. Also, signing "per vault" entries means per-token signing, so define them as any-address ABI-limited entries or flag them as a per-token violation.
- Safe any-address certs (WP5a) are scored as a no-ceiling "M" item, yet they are the highest-risk class. The evidence says the batch-8 certs were not found in the catalog, the gateway returns OPAQUE for 0x6a761202 and 0x8d80ff0a, and the Safe signing path is unknown. Fix: make WP5a conditional on first confirming the batch-8 certificates exist and are served. Also stop listing "confirm RC19 generic Safe test" as a dependency without an owner and a date.
- The firmware packages ignore the flash budget. FW-A to FW-E total about 32 rows of L-sized work against about 497 B free on RC19. Only the EOS-retirement displacement (about 16 KB) is named, and it is unconfirmed for RC19. Fix: price each FW item in bytes, show that the sum fits in the EOS savings, and mark the plan beyond WP7 as alpha-only until that is shown. Also remove FW rows from the cumulative percentage for users on 7.14.2 or 7.16, who are the real user base.
- The live-signer and gateway constraint is under-specified. Nothing says who loads the signed definitions, and the plan does not say that no ceremony result goes live until the owner approves. Fix: add an explicit "owner-only" marker on every ceremony step. State that the agent prepares files only and never runs the live signer or loads the gateway.
- Weak or missing evidence for the 85.6% ceiling. The 20 non-closable actions are counted as 4+8+4+1+1+1+1 = 20, but the earlier text says 104 non-FULL actions, and the plan itself admits the deposit-address row is inconsistent. Also, 6 of the 8 Relay rows are said to be closable by an attestation, but that attestation does not exist. Fix: reconcile the 104 non-FULL count with the 20 + 84 closable rows, and drop the speculative 89.9% figure from the headline.
- Unscored or under-scored areas. The splits unit has 0 scored actions, Meteora, Clanker and Solana confidential have 0 FULL, and the 14 NA rows are not listed. Perps has no signing code, so its 6 rows are speculative. The four rows tied to Hive (limit_order_cancel, Hive-Engine) have no UI path. Fix: list the NA and unscored rows with a reason, and either trace splits or remove the unit from the claimed full coverage.

## Every action
| Group | Action | Level | Fix path | Effort | Device shows |
|--|--|--|--|--|--|
| cow | CoW gasless Order (EIP-712 signature) | PARTIAL | signing-ceremony | M | Alpha streams typed-data leaves (domain, sellToken, buyToken, receiver, sellAmount, buyAmount, validTo, appData, feeAmount, kind...) then a  |
| cow | CoW OrderCancellations (EIP-712 off-chain cancel) | PARTIAL | signing-ceremony | S | Domain leaves plus bytes[] uids as full hex, then Sign OrderCancellations. User cannot tie uid to an order. Funds cannot move. |
| cow | CoW on-chain invalidateOrder(bytes uid) on GPv2Settlement | BLIND | signing-ceremony | S | NOT VERIFIED review: destination 0x9008...ab41, selector 0x15337bc0, value 0, calldata hash. |
| cow | CoW setPreSignature(bytes orderUid,bool) on GPv2Settlement (contract wallets) | BLIND | signing-ceremony | S | NOT VERIFIED review: destination, selector 0xec6cb13f, value 0, data hash. When a Safe is the wallet it sits inside SafeTx as raw hex (gap F |
| cow | CoW VaultRelayer ERC-20 approve (exact sell amount) | FULL | none | none | Standard approve screens on alpha: full token contract, full spender (VaultRelayer), raw amount; red UNLIMITED screen for max (the code appr |
| cow | CoW EthFlow createOrder{value} (sell native) | BLIND | signing-ceremony | S | NOT VERIFIED review: destination 0xba3cb449...eadec, selector 0x322bba21, value (the one real amount), data hash. Buy token, receiver, min b |
| cow | CoW EthFlow invalidateOrder (refund unfilled native) | BLIND | signing-ceremony | S | NOT VERIFIED review: destination, selector 0x7bc41b96, value 0, data hash. Refund goes to the owner on-chain. |
| cow | CoW TWAP step 1: Safe.setFallbackHandler(handler) | BLIND | signing-ceremony | M | SafeTx typed data with the inner call as raw hex (F2), or NOT VERIFIED. Alpha any-address Safe cert coverage of 0xf08a0323 is unconfirmed. |
| cow | CoW TWAP step 2: Safe.setDomainVerifier(bytes32,address) | BLIND | signing-ceremony | M | Raw hex inside SafeTx or NOT VERIFIED. It delegates CoW domain signature validation to ComposableCoW and the device does not explain this. |
| cow | CoW TWAP step 3: ComposableCoW.createWithContext(params,factory,data,dispatch) | BLIND | firmware | L | Raw hex inside SafeTx or NOT VERIFIED. Sell/buy tokens, part amounts, count, interval and receiver are inside abi-encoded staticInput bytes. |
| cow | CoW TWAP cancel: ComposableCoW.remove(bytes32) | BLIND | signing-ceremony | S | Raw hex inside SafeTx or NOT VERIFIED. The only argument is an opaque hash. |
| lido | Lido stake: stETH submit(address referral) with native ETH value (single full-value call; the only form KeepKey can send) | BLIND | signing-ceremony | S | NOT VERIFIED review: destination stETH 0xae7ab965...7fE84 (full), selector 0xa1903eab, ETH value, data hash. No decode of the action or the  |
| lido | SwapsPro fee: plain native ETH transfer as the 2nd call of the EIP-5792 batch | NA | out-of-scope | none | Not reached on KeepKey: the fee call exists only in the wallet_sendCalls atomic-batch quote (canBatch true). |
| lido | Lido withdrawal (stETH to ETH via WithdrawalQueue requestWithdrawals / claimWithdrawal) | NA | out-of-scope | none | Not built in swaps.pro. |
| lido | wstETH wrap/unwrap | NA | out-of-scope | none | Not used by the app. |
| lido | WETH wrap: deposit() 0xd0e30db0 with ETH value (wrapNative.ts, neighbouring route; belongs to the wrapNative group) | BLIND | signing-ceremony | S | NOT VERIFIED review: WETH contract, selector 0xd0e30db0, ETH value, hash. |
| lido | WETH unwrap: withdraw(uint256) 0x2e1a7d4d (wrapNative.ts) | BLIND | signing-ceremony | S | NOT VERIFIED review: WETH contract, selector 0x2e1a7d4d, hash; amount hidden in data. |
| 0x | 0x exact ERC-20 approve to AllowanceHolder | FULL | none | none | Alpha native ERC-20 approve screens on any token (ethereum.c ~300-335): 'Unknown token contract <full 0x>', 'Allow <spender> amount or token |
| 0x | 0x AllowanceHolder.exec swap (ERC-20 sell, and native sell via msg.value) | BLIND | signing-ceremony | M | NOT VERIFIED review: To AllowanceHolder, selector 0x2213BC0B, data length, value, Ethereum Data Hash. Native sell also gets a 'Send X ETH' s |
| propass | Pro Pass mint() payable | BLIND | gateway-entry | S | NOT VERIFIED review: destination, selector 0x1249c58b, ETH value, data hash. Not what is being bought; payout Split not shown. |
| propass | Pro Pass mintWithVoucher(to,deadline,signature) | BLIND | gateway-entry | S | NOT VERIFIED review: destination, selector, value 0, data hash. Recipient 'to', deadline and voucher sig are hidden in the hash. Note mint g |
| propass | Access challenge personal_sign (SwapsPro API access) | FULL | none | none | Standard EthereumSignMessage: the whole plain-text message paged on the OLED, so the user sees what (claim API rate-limit elevation), who (o |
| propass | x402 Pro Pass EIP-3009 TransferWithAuthorization (USDC on Base) and server-signed MintVoucher | NA | out-of-scope | none | Nothing from Vault: swaps.pro never asks the Vault to sign either. The voucher is server-signed; the USDC authorization is signed by whateve |
| lifi | LI.FI ERC-20 approval to the Diamond (exact amount; also the approve(0) reset before it for USDT-style tokens) | FULL | none | none | Alpha standard-approve screens: 'Unknown token contract' with the full token address, 'Allow <full spender> amount or token ID: <raw units>' |
| lifi | LI.FI same-chain EVM swap through the Diamond (native or ERC-20 in) | BLIND | signing-ceremony | L | NOT VERIFIED review: destination (Diamond), selector, value, data hash. No token in or out, no amounts, no receiver. A native-in swap also s |
| lifi | LI.FI cross-chain bridge from an EVM source (startBridgeTokensVia* and swapAndStartBridgeTokensVia*) | BLIND | signing-ceremony | L | NOT VERIFIED review: Diamond, selector, value, hash. The destination chain and cross-chain receiver are not shown, so a swapped toAddress wo |
| lifi | LI.FI Solana-origin transaction (Solana swap, or Solana bridged out) | BLIND | firmware | L | Unverified. Whether Solana alpha shows an unknown-program review or demands AdvancedMode is not established. Either way there is no token or |
| lifi | LI.FI EVM-to-Solana route (the EVM source leg only) | BLIND | signing-ceremony | M | Same as the EVM bridge row: Diamond, selector, hash. The Solana receiver is not shown. |
| pioneer-thor | THORChain BTC swap deposit (PSBT, vault output + OP_RETURN memo) | FULL | gateway-entry | M | Vault address + amount as a normal output, then thorchain_parseConfirmMemo pages (asset, destination, limit, affiliate), or raw 'Confirm OP_ |
| pioneer-thor | THORChain EVM native swap: plain send to inbound vault with memo as calldata | BLIND | gateway-entry | S | Send screen then NOT VERIFIED review (To, selector = first 4 memo bytes, data length, value) and data hash; memo not decoded because thor_is |
| pioneer-thor | THORChain router depositWithExpiry (native or ERC-20 asset) via Pioneer evmTx | FULL | none | none | Native decoder: router label, UNVERIFIED vault full address, asset, amount, expiry, parsed memo + raw memo. Vault authenticity is not provab |
| pioneer-thor | ERC-20 approve to THORChain / Maya router (pre-step) | FULL | desktop | S | Alpha standard token screens: full token contract, full spender, raw amount; red UNLIMITED if max. Spender not named as THORChain. |
| pioneer-thor | Maya router depositWithExpiry (ETH, Arbitrum) via Pioneer evmTx | FULL | none | S | Same native decoder with mayachain_parseConfirmMemo (thortx.c:448); vault UNVERIFIED. |
| pioneer-thor | Maya BTC swap deposit (vault output + OP_RETURN Maya memo) | PARTIAL | firmware | S | Address+amount, memo parsed by the THORChain parser under a 'Thorchain swap' title (wrong network label), limit raw. |
| pioneer-thor | THORChain RUNE-origin swap: MsgDeposit with swap memo | FULL | gateway-entry | M | Amount, signer, and memo through thorchain_parseConfirmMemo (raw Memo page if unparsed). |
| pioneer-thor | Cosmos Hub send to THORChain inbound with memo (GAIA origin) | PARTIAL | firmware | S | Recipient, amount, raw Memo page; memo not parsed. |
| pioneer-thor | Chainflip BTC deposit: plain send to deposit-channel address | FULL | desktop | M | Standard output: full address and amount. Device cannot tell the address is a Chainflip channel (nor the destination asset). |
| pioneer-thor | Chainflip EVM deposit: native send or ERC-20 transfer to deposit-channel address | PARTIAL | signing-ceremony | M | If plain deposit: full recipient + amount (token contract + raw units). If Pioneer returns Chainflip Vault xSwapNative/xSwapToken calls: NOT |
| deposit-addr | NEAR Intents: EVM native send to deposit address | FULL | none | none | Native send screen: full recipient (minted deposit address), amount in native coin, chain, gas. GOLD-ALPHA-EMULATOR-RESULT shows a 'Send 0.0 |
| deposit-addr | NEAR Intents: EVM ERC-20 transfer to deposit address | FULL | firmware | S | Token transfer native decode: full token contract, full recipient (deposit address), amount in raw base units (labelled 'Unknown token contr |
| deposit-addr | NEAR Intents: Bitcoin send to deposit address (swaps.pro with KeepKey) | NONE | gateway-entry | M | Nothing: swaps.pro has no KeepKey BTC signing path. KeepKey BTC wallet is backend 'nonevm' read-only; BTC_WALLET_KIND excludes KeepKey, so a |
| deposit-addr | NEAR Intents: DOGE / LTC / BCH / ZEC sell by paying the deposit address from the user's own wallet | NA | out-of-scope | none | Not applicable: swaps.pro signs nothing for these. If the user pays from KeepKey Desktop it is a standard UTXO send outside swaps.pro. |
| deposit-addr | NEAR Intents: Solana SOL / SPL send to deposit address | NONE | gateway-entry | L | Nothing: swaps.pro Solana wallet is read-only, 'this build has no SVM signer'. |
| deposit-addr | NEAR Intents: XRP / Cosmos-family / other KeepKey-native chain sends | NONE | gateway-entry | L | Nothing from swaps.pro; no signing path exists. |
| deposit-addr | NEAR Intents: sell side on TON / Sui / Aptos / Cardano / Stellar / Tron / NEAR | NONE | out-of-scope | none | Nothing: KeepKey firmware has no signer for these chains. |
| deposit-addr | SideShift: deposit-address send (any chain) | NA | out-of-scope | none | Nothing today: integration is read-only and cannot be executed. |
| deposit-addr | Deposit address authenticity (cross-cutting, not counted in percentage) | PARTIAL | signing-ceremony | M | Full deposit address and amount, but nothing binds the address to the quoted order, venue or deadline. |
| relay | Relay ERC-20 approve (to Relay spender) | FULL | none | none | Token contract, full spender, raw amount; red UNLIMITED screens for max. Standard ERC-20 screen needs no definition. |
| relay | Relay depositNative on Ethereum (schema), Base, Arbitrum (intent) | PARTIAL | signing-ceremony | M | Signed entry: depositor, orderId (opaque 32 B) and the tx value; intent text 'Bridge {v} through Relay for {depositor}; delivery is by Relay |
| relay | Relay depositNative on OP, BSC, Polygon, Robinhood 4663, HyperEVM 999 | BLIND | gateway-entry | S | NOT VERIFIED review: destination 0x4cd0..., selector 0x49290c1c, value, data hash. |
| relay | Relay depositErc20 for the 11 pinned tokens (Base 6, Arbitrum 5) | PARTIAL | signing-ceremony | M | Intent 'Bridge {amount} through Relay for {depositor}': depositor, token, amount, orderId. Destination chain and final recipient are hidden  |
| relay | Relay depositErc20 for any other token or chain | BLIND | gateway-entry | S | NOT VERIFIED review: destination, selector, value 0, data hash. Standard ERC-20 screens do not apply (not transfer/approve). |
| relay | Relay origin-router multicall (0x0729..., Polygon/Avax/Gnosis swap-first origins) | BLIND | protocol-change | L | NOT VERIFIED review: destination, selector, value, hash. |
| relay | Relay router as served through Pioneer (allowlisted Base 0xb92fe925...) - the only path swaps.pro actually evidences | BLIND | desktop | M | NOT VERIFIED review: destination 0xb92f..., selector, value, data hash. |
| relay | Relay Solana depositNative (SOL origin) | PARTIAL | signing-ceremony | M | Signed schema fields: Amount (lamports), Order (opaque 32 B), Vault account. Destination chain and recipient are not shown. |
| relay | Relay Solana depositToken (SPL origin) | PARTIAL | signing-ceremony | M | Signed schema fields: Amount (u64 raw, no decimals), Order, Vault. The SPL mint is not a labeled field, so the device does not name which to |
| relay | swaps.pro own Relay venue (getRelayQuote, ownVenues.ts) | NA | out-of-scope | none | Nothing: shadow comparison only, never executed. |
| hive-magi | Hive market: limit_order_create (HIVE<->HBD) as swaps.pro actually broadcasts it | NONE | protocol-change | S | Bare op on fw 7.17+: 'Market Order' (@name sells X for >= Y) and 'Order Terms' (id, fill_or_kill, expiry). But swaps.pro never sends the bar |
| hive-magi | Hive market fee transfer (transfer op, 50/50 fee recipients) | FULL | protocol-change | S | Dedicated HiveSignTx 'Send Hive' screens: recipient account, amount, memo 'swappro fee'. FULL only as its own signing; cannot be combined wi |
| hive-magi | Hive market: limit_order_cancel | FULL | none | none | Cancel order #id for @name (active authority). Bare single op. |
| hive-magi | Hive: transfer_to_vesting (power up) | FULL | none | none | 'Power Up' amount, from @name, to @target (or self); contact-book check on target. |
| hive-magi | Hive: withdraw_vesting (power down / cancel power down) | FULL | none | none | 'Power Down' X VESTS from @name, or 'Stop Power Down' for zero. Amount shown in VESTS, not HP. |
| hive-magi | Magi deposit (Hive transfer to Magi gateway, ops[0]) as swaps.pro broadcasts it | NONE | protocol-change | M | Nothing: swaps.pro sends [transfer, custom_json] in ONE broadcastHiveOps; the KeepKey extension rejects any batch containing 'transfer' (420 |
| hive-magi | Magi swap (custom_json id vsc.call, active auth, ops[1]) | PARTIAL | firmware | L | 'Custom JSON Auth' (@account, Active key), 'Custom JSON ID' (vsc.call), then 'Custom JSON' = the raw JSON string (paged). The router payload |
| robinhood | ERC-20 approve to SwapRouter02 (exact-amount allowance before token-in swaps; also approve(spender,0) reset when needed) | FULL | none | none | Standard approve screens on alpha: 'Unknown token contract <full address>', 'Allow <full spender> amount or token ID: <raw base units>'. Unl |
| robinhood | Uniswap v3 swap, token out, with fee: multicall([exactInputSingle/exactInput(recipient=ADDRESS_THIS 0x...02, amountOutMin=0), sweepTokenWithFee(buyToken, minOut, taker, feeBips, feeRecipient)]) | BLIND | firmware | L | NOT VERIFIED review: to = SwapRouter02 0xcaf681a66d020601342297493863e78c959e5cb2, selector 0xac9650d8, value (only when ETH is sold), data  |
| robinhood | Uniswap v3 swap, native ETH out, with fee: multicall([swap(recipient=router), unwrapWETH9WithFee(minOut, taker, feeBips, feeRecipient)]) | BLIND | firmware | L | NOT VERIFIED review: router address, selector 0xac9650d8, value (ETH sold, if native in; otherwise 0), data hash. No tokens, amounts, unwrap |
| robinhood | Uniswap v3 swap, no fee, token out: bare exactInputSingle / exactInput | BLIND | gateway-entry | M | NOT VERIFIED review: router, selector 0x04e45aaf or 0xb858183f, value (native in), data hash. Recipient (the taker), tokens and amountOutMin |
| robinhood | Uniswap v3 swap, no fee, native ETH out: multicall([swap(recipient=router), unwrapWETH9(minOut, taker)]) | BLIND | firmware | L | NOT VERIFIED review: router, 0xac9650d8, value, data hash. Nothing about the unwrap recipient or floor. |
| robinhood | Robinhood canonical bridge depositEth() on L1 Delayed Inbox 0x1A07cc4B...7a2D | NA | none | none | Nothing, the app never builds this transaction. Hypothetically a NOT VERIFIED review on chain 1. |
| zora | ERC-20 approve(Zora coin -> Permit2), exact amount | FULL | firmware | S | Alpha standard-token screens: full coin contract (labelled Unknown token contract), spender, raw base-unit amount. Exact amounts sign withou |
| zora | Permit2.approve(token, UR router, amount, expiration) preCall | BLIND | signing-ceremony | M | NOT VERIFIED review: destination Permit2, selector 0x87517C45, value 0, data hash. No token, spender, amount or expiry. |
| zora | Universal Router execute: sell Zora coin for ETH (PERMIT2_TRANSFER_FROM + V4_SWAP via Zora hook pools) | BLIND | firmware | L | NOT VERIFIED review: router address, selector, value, data hash. No coin, amount, minimum out or recipient. |
| batch | wallet_sendCalls atomic batch dispatch (wrapper) | NA | desktop | S | Nothing of its own: the Vault has no wallet_sendCalls handler, so swaps.pro takes the method-unsupported path and sends each leg as its own  |
| batch | Exact-amount ERC-20 approve to swap spender | FULL | none | none | Alpha: full token contract, full spender, raw amount (Approve pages). Signed definitions exist for known tokens (probe on Base WETH 0x095ea7 |
| batch | Native fee transfer (value only, no data) | FULL | none | none | Standard native send: full recipient and amount. |
| batch | Burn: ERC-20 transfer to 0x...dEaD | FULL | none | none | Alpha: token contract, full recipient, raw amount. |
| batch | Batch send / airdrop: ERC-20 transfer to recipient(s) | FULL | none | none | Per transfer: token contract, full recipient, raw amount. One prompt per transfer (up to 50). |
| batch | Zora sell: Permit2 approve preCall | BLIND | gateway-entry | S | NOT VERIFIED review: destination, selector, value, data hash. |
| batch | Zora sell: trade via Zora/Uniswap Universal Router execute | BLIND | gateway-entry | S | NOT VERIFIED review: destination, selector, value, data hash. |
| batch | Swap leg via 0x AllowanceHolder exec | BLIND | gateway-entry | M | NOT VERIFIED review. |
| batch | Swap leg via Pioneer/LI.FI router (dynamic target) | BLIND | gateway-entry | M | NOT VERIFIED review unless router+selector is signed; not probed (target is dynamic). |
| batch | Safe multisend of plain transfers/approves/native sends | PARTIAL | firmware | S | Alpha: Call n of N with inner fields only if a (any-address) definition exists for each inner selector; otherwise refused or blind. |
| batch | Safe multisend containing swap/Permit2 inner call | BLIND | gateway-entry | M | Inner call without a definition refuses clear-sign; the delegatecall falls to NOT VERIFIED/AdvancedMode. |
| clanker | Clanker v4 deployToken (token launch via factory) | BLIND | signing-ceremony | L | NOT VERIFIED review: destination = Clanker factory, selector 0xdf40224a, ETH value (normally 0), data hash. Nothing about token name/symbol, |
| meteora | createConfig (partner.createConfig, DBC) | BLIND | signing-ceremony | M | NOT VERIFIED review for an unknown Solana program (program addresses only). Fee claimer, leftover receiver, quote mint and curve parameters  |
| meteora | createPool (creator.createPool, DBC) | BLIND | signing-ceremony | M | NOT VERIFIED review (program addresses only). Pool name, symbol, URI and the new base mint are not shown. |
| meteora | buy (pool.swap2, ExactIn, quote to base; includes launcher first buy) | BLIND | signing-ceremony | M | NOT VERIFIED review (program addresses only). Amount in, min out and pool are not shown. The ATA-create, SOL-wrap and unwrap helper instruct |
| meteora | sell (pool.swap2, swapBaseForQuote true) | BLIND | signing-ceremony | S | NOT VERIFIED review (program addresses only). |
| meteora | claim partner/creator trading fees and migration (treasuryWorker) | NA | out-of-scope | none | Nothing. Signed server-side by a worker key, not by a KeepKey. |
| sol-conf | signMessage key derivation (solana-conf-bal/v1) | PARTIAL | firmware | S | Plain-text Solana message screen showing the text solana-conf-bal/v1, no AdvancedMode. Does not say the signature is the master key for all  |
| sol-conf | Enable private balance (Token-2022 ConfigureAccount + pubkey-validity proof) | BLIND | signing-ceremony | M | NOT VERIFIED review, program addresses only. |
| sol-conf | Reallocate token account for ConfidentialTransferAccount extension | BLIND | signing-ceremony | S | NOT VERIFIED review, program addresses only. |
| sol-conf | Apply pending balance (fold) | BLIND | signing-ceremony | M | NOT VERIFIED review, program addresses only. |
| sol-conf | Hide: ConfidentialDeposit (public to private balance) | BLIND | signing-ceremony | S | NOT VERIFIED review, although the amount is plaintext in the data. |
| sol-conf | Private send: ConfidentialTransfer (amount encrypted) | BLIND | protocol-change | L | NOT VERIFIED review on every transaction in the multi-tx sequence; no recipient, mint or amount. |
| sol-conf | Reveal: ConfidentialWithdraw (private to public balance) | BLIND | signing-ceremony | M | NOT VERIFIED review; plaintext amount present in data but not shown. |
| sol-conf | Stage proof (ZK ElGamal proof program verify, record-account writes) | BLIND | signing-ceremony | M | NOT VERIFIED review, proof program and record program ids with large opaque data. |
| sol-conf | Close proof / context state accounts (rent reclaim) | BLIND | signing-ceremony | S | NOT VERIFIED review, program addresses only. |
| usdpr | USDPR send/receive (Token-2022 TransferChecked) | PARTIAL | signing-ceremony | S | Per fsm_msg_solana.h:214+: 'Transfer from Token-2022 account' (source token account), full mint address row ('Token mint'), destination toke |
| usdpr | Create USDPR associated token account (ATA create / create-idempotent) | FULL | none | none | Native ATA_CREATE screen showing owner and mint; only the canonical six-account form with System program and SPL Token or Token-2022 is acce |
| usdpr | PaperAcid deposit (deposit USDC or USDPR into the Reserve) | FULL | signing-ceremony | S | Signed schema 'Deposit USDC or USDPR to your Perpetual Reserve account': coin selector (0=USDC 1=USDPR), raw 6dp units, credit custody, USDC |
| usdpr | PaperAcid sync (credit deposit to ledger / mint pool shares) | FULL | none | none | Signed schema 'Credit new Perpetual Reserve deposits to a trading account': trading account, custody and pool ledger. No amount argument exi |
| usdpr | PaperAcid withdraw (withdraw collateral: USDC or USDPR) | BLIND | signing-ceremony | S | NOT VERIFIED review: program, data hash. |
| usdpr | PaperAcid withdraw_all / claim_owner / courier_withdraw / courier_withdraw_all / fund_courier | BLIND | signing-ceremony | S | NOT VERIFIED review for each. No schema exists. |
| usdpr | PaperAcid redeem (burn USDPR shares for USDC) | BLIND | signing-ceremony | S | NOT VERIFIED review. |
| usdpr | PaperAcid bundled instructions (deposit + sync, fund_courier + redeem + courier_withdraw) | BLIND | firmware | M | NOT VERIFIED when several non-inert instructions share one transaction (RC18 accepts one schema per tx). This makes the natural 'mint USDPR' |
| usdpr | USDPR swap on Raydium pool 3ApmUxkE... | BLIND | signing-ceremony | M | NOT VERIFIED review with program addresses. |
| usdpr | Approve underlying (USDS/DAI/USDe/USDai) to the vault | FULL | none | none | Standard ERC-20 approve screens: token contract, full spender, raw amount; red UNLIMITED screens for max approvals. Works on any token witho |
| usdpr | ERC-4626 deposit (sUSDS, sUSDe, sDAI, sUSDai) | BLIND | gateway-entry | S | NOT VERIFIED review: vault, selector 0x6e553f65, value, data hash. No amount or receiver. |
| usdpr | ERC-4626 redeem / withdraw (sUSDS, sDAI, sUSDe) | BLIND | gateway-entry | S | NOT VERIFIED review. Shares, receiver and owner are not shown. |
| usdpr | Ethena sUSDe cooldownAssets / cooldownShares | BLIND | gateway-entry | S | NOT VERIFIED review. |
| usdpr | Ethena sUSDe unstake (after cooldown) | BLIND | gateway-entry | S | NOT VERIFIED review. Receiver not shown. |
| usdpr | sUSDai deposit / redeem request / claim | BLIND | gateway-entry | M | Presumably NOT VERIFIED. The contract is unknown to the catalog and to swaps.pro (no 'usdai' hit in src). |
| usdpr | Send / transfer vault shares (sUSDS, sUSDe, sDAI) | FULL | none | none | Signed certified entries for transfer and transferFrom show recipient and amount, and the standard ERC-20 screens would show them anyway. |
| perps | Hyperliquid order / cancel / modify (agent-key L1 action) | NA | out-of-scope | none | Nothing; the agent key is a software key, KeepKey never signs these. |
| perps | approveAgent (user-signed EIP-712 HyperliquidTransaction:ApproveAgent) | PARTIAL | signing-ceremony | M | Generic per-leaf walk of domain and message (agent address, agentName, nonce, chain strings) then a 'Sign Typed Data / Sign with address' co |
| perps | withdraw (user-signed EIP-712 Withdraw) | PARTIAL | signing-ceremony | S | Raw leaves: destination full address, amount decimal string, time; no unit or 'bridge withdrawal' framing. |
| perps | usdSend (user-signed EIP-712 UsdSend) | PARTIAL | signing-ceremony | S | Raw leaves: destination, amount string, time. |
| perps | spotSend (user-signed EIP-712 SpotSend) | PARTIAL | signing-ceremony | S | Raw leaves: destination, token string (e.g. 'USDC:0x...'), amount, time; token not resolved. |
| perps | usdClassTransfer (perp/spot move, user-signed) | PARTIAL | signing-ceremony | S | Raw leaves: amount, toPerp boolean, nonce; meaning of toPerp not stated. |
| perps | Fund Hyperliquid: swap into Arbitrum USDC in own wallet (Deposit link) | NA | none | none | Not a distinct perps action: RiskPreview.tsx:14-15,221 only links to /swap?buy=USDC on Arbitrum; signing is the swap/bridge rows audited in  |
| perps | Deposit USDC to HL bridge by plain ERC-20 transfer (planned, not built) | FULL | none | none | Standard token screens: full token contract, full recipient, raw base units (GOLD-ALPHA-EMULATOR-RESULT.md:14, no definition needed). |
| providers | Native EVM-coin send (eth_sendTransaction, no data) | FULL | none | none | Standard send screens with full recipient, amount and chain. |
| providers | ERC-20 transfer(address,uint256), token in signed catalog (e.g. Base USDC/WETH) | FULL | none | none | Token contract, full recipient, amount. Signed definition gives symbol and decimals. |
| providers | ERC-20 transfer, token not in catalog or firmware table | PARTIAL | gateway-entry | S | Full token contract and full recipient, but the amount is raw base units with no symbol or decimals. Marked 'Unknown token contract'. |
| providers | ERC-20 approve, exact amount, token in signed catalog | FULL | desktop | S | Token, full spender and amount with symbol and decimals. |
| providers | ERC-20 approve, exact amount, unlisted token | PARTIAL | gateway-entry | S | Token contract and spender in full, amount as raw base units across split pages. The wording 'Send the message from your wallet' is wrong. |
| providers | ERC-20 approve, unlimited (MAX_UINT256) | FULL | none | none | Red UNLIMITED screens naming spender and token ('ALL your token'), then the approve screens. |
| providers | Safe provider: owner signature on a queued SafeTx (EIP-712 typed data) | PARTIAL | firmware | L | Safe domain and fields, but the inner call data is raw hex. Reported as about 280 screens for one real request. |
| providers | Safe provider: execTransaction 0x6a761202 / multiSend 0x8d80ff0a on-chain by a KeepKey owner | BLIND | signing-ceremony | M | If the any-address certificates are not loaded, only the NOT VERIFIED review with destination, selector, value and data hash, plus a DELEGAT |
| providers | Farcaster mini-app host wallet | NA | out-of-scope | none | Nothing. The host wallet signs, not a KeepKey. |
| providers | Keplr / Cosmos connect | NA | none | none | Nothing. No transaction is built. |
| aero-uni | ERC-20 approve to router / Permit2 / position manager / gauge (any token, incl. UNLIMITED) | FULL | gateway-entry | S | Alpha emulator: full token contract (labelled Unknown token contract), full spender, raw amount; red UNLIMITED screens for max approval. |
| aero-uni | Uniswap Universal Router execute() swap, curated token pair, chains 1/8453/42161/10 | FULL | gateway-entry | M | Native firmware decoder (lib/firmware/uniswap_ur.c exists in alpha): tokenIn, tokenOut, amounts, recipient, for pinned tokens only. |
| aero-uni | Uniswap Universal Router swap, any token pair NOT in curated set, or split route, on chains 1/8453/42161/10 | BLIND | gateway-entry | M | NOT VERIFIED review: destination, selector, value, data hash. |
| aero-uni | Uniswap Universal Router swap on Polygon 137, BNB 56, Avalanche 43114 | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Permit2 off-chain PermitSingle / PermitBatch typed-data signature | PARTIAL | desktop | S | EIP-712 typed data; whole spender over two screens per alpha test #8; token/amount/expiry rows unconfirmed. |
| aero-uni | Permit2 on-chain approve(token, spender, uint160 amount, uint48 expiration) 0x87517c45 | BLIND | gateway-entry | S | NOT VERIFIED review: Permit2 address, selector, hash. |
| aero-uni | Uniswap V2 Router02 swaps (0x38ed1739, 0x7ff36ab5, ...) | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Uniswap V3 SwapRouter / SwapRouter02 exactInputSingle, exactInput, exactOutputSingle | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | SwapRouter02 multicall wrapping swap + unwrapWETH9 / sweepToken | BLIND | firmware | L | NOT VERIFIED review. |
| aero-uni | Uniswap V3 NonfungiblePositionManager mint / increaseLiquidity | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Uniswap V3 NPM decreaseLiquidity, collect, burn, multicall bundle | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Uniswap V4 PositionManager modifyLiquidities and pool ops | BLIND | firmware | L | NOT VERIFIED review. |
| aero-uni | WETH wrap / unwrap (deposit 0xd0e30db0, withdraw 0x2e1a7d4d) | BLIND | gateway-entry | S | NOT VERIFIED review. |
| aero-uni | Aerodrome classic Router swaps (0xcac88ea9, 0xb7e0d4c0, ...) | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Aerodrome Router addLiquidity / addLiquidityETH / removeLiquidity | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Aerodrome Universal Router execute() (0xcAF22ce3..., Velodrome layout) | BLIND | firmware | L | NOT VERIFIED review. |
| aero-uni | Aerodrome Slipstream CL router and NPM actions | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | Aerodrome gauge deposit / withdraw / getReward | BLIND | protocol-change | L | NOT VERIFIED review. |
| aero-uni | veAERO lock and voting (createLock, increaseAmount, withdraw, vote, claim) | BLIND | gateway-entry | M | NOT VERIFIED review. |
| aero-uni | ERC-721 position NFT approve / setApprovalForAll / safeTransferFrom | PARTIAL | desktop | S | Expected Approve ALL / Revoke approval screens, but no recorded result; safeTransferFrom recipient and id unverified. |