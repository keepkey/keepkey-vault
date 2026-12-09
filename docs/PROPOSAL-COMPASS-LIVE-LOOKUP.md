# Proposal: Compass, an on-demand AI lookup for unverified requests (NOT BUILT)

Status: PROPOSED 2026-12-09. Parked by the owner in favour of debugging current systems. Do not build without a go.

## Trigger (real case)
A Base swap through aerodrome.finance showed WHAT "Unknown action", AT STAKE "0.001 ETH, and possibly more",
WHO "Not identified", all "Not verified". The calldata decodes cleanly: Universal Router `execute(0x0b08)` =
WRAP_ETH 0.001 then V2_SWAP_EXACT_IN to the user's own address, min out 1.2770 GOLD, path WETH -> GOLD (volatile),
`isUni` = 0. The router `0xcAF22ce31298CF2BF1D152862F80216478ad7c67` is a Velodrome-family `UniversalRouter`
(Sourcify exact match, deployed on Base block 45003754 by 0xd750E4A9...). Whether it is Aerodrome's official router
was NOT confirmed (Aerodrome's Router/PoolFactory were deployed by 0xe83f922C..., a different deployer; a web search
found no page naming the address). A dapp cannot vouch for its own contract.

## Idea
A compass button on any "Not verified" card. Pressing it asks the gateway for a live lookup:
1. Vault shows exactly what it will send (chain, to, calldata, value; calldata can contain the user's address) and
   sends it only after the press.
2. Gateway gathers evidence: verified source (Sourcify), deployer and age, known-address lists, decoded call.
3. An AI summary returns fixed fields (what, at stake, who, risks, confidence, evidence links), shown as plain text
   under its own badge "AI lookup, not verified". Never green, never "Desktop checked". It cannot remove or lower
   a warning and cannot approve anything; Enter behaviour is unchanged. All fetched text (source, names, metadata)
   is untrusted data (prompt injection).
4. Each lookup is stored as a candidate: chain, contract, selector, calldata shape hash, AI draft, evidence.
   Agents rank by frequency, draft ERC-7730 / schemas, and send them through the review step in
   `CLEARSIGN-LIVE-CATALOG-PLAN.md`; a human signs what survives. The AI never signs.

## Open decisions
- Is sending calldata on press acceptable (with preview)?
- Gateway cost and rate limits; opt-in default.
- First candidate: the Aerodrome router above, once its address is confirmed with Aerodrome.
