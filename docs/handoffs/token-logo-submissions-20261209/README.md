# Handoff: get the DegenQuest token logos listed (GOLD, DQS)

Written 2026-12-09 for the agent that will do the submissions. The owner decides what is submitted. Do not submit anything until the owner has approved the exact logo, description and links.

## Why
GOLD shows a grey "G" placeholder in KeepKey Desktop (Base tokens list), and its price has a red "!" (unverified). Desktop fills custom-token logos from public sources, so the fix is to get the token listed where those sources read.

## The tokens
| | GOLD | DQS |
|--|--|--|
| Name | DegenQuest Gold | DegenQuest (confirm exact name on chain) |
| Chain | Base (eip155:8453) | Solana |
| Address | `0x2218b3908b2f33b75241397a26fb27383cd8b35c` | mint `2kma6VS71GtVthg7eg7nm1r3HCDLEeXWPtVWbsH5dyZg` |
| Decimals | 18 | read from the mint |
| Liquidity | Aerodrome only (no Uniswap pool on Base) | Jupiter route; DexScreener pool GFzcu8... |
| Trade link | https://aerodrome.finance | https://jup.ag |
The owner's Desktop already has both as dashboard tiles with DexScreener chart links (owner DB, not in any repo). Ask the owner for the pool addresses, logo master file, website, X/Discord/Telegram, and a one-paragraph description.

## Where to submit (from memory, NOT re-verified: open each page and read the current rules first)
1. CoinGecko: token listing request (biggest reach; wallets and data providers, probably Zerion, read it).
2. Trust Wallet assets: GitHub PR `blockchains/base/assets/<checksummed contract>/logo.png` (+ info.json). Their rules for new tokens may have tightened.
3. Base / Superchain token list and Uniswap token list: own inclusion criteria.
4. DexScreener token profile: paid; helps trading-site visibility only.
5. KeepKey's own logo host (gateway, R2 bucket `keepkey-coins` behind `coins.keepkey.info`): fixes it for every KeepKey user without a third party. Separate gateway task, needs the owner's go (gateway deploys are production changes). Not done.

## Image requirements to check per site
Square PNG, usually 256x256 up to 512x512, transparent or solid background, under the site's size limit. Use the same master everywhere.

## Verify
- In Desktop: Base asset page, Tokens list: GOLD icon replaces the grey G after the source picks it up (Desktop resolves icons in `src/bun/evm-token-icons.ts`; a local override exists via the pencil icon, which is per-install only).
- Record each submission (URL, date, status) in this folder's README.

## Rules
- No AI attribution in commits, PR text or submission forms.
- Never use the owner's wallet keys, seed or the KeepKey for anything; none is needed. No signing, no funds.
- No PR to a third-party repo or paid listing without the owner's explicit yes for that specific action.
- Do not publish the owner's personal addresses; only the token contracts above.
