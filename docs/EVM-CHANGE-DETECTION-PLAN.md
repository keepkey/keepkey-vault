# EVM deposit detection without polling Zerion (12-09)

## Diagnosis
- The gateway deliberately does not discover incoming EVM payments (`keepkey-gateway/docs/ZERION-USAGE.md`: "A push-based EVM notification source is separate work"; EVM-only watches report `backgroundMonitoring: false`). So an EVM deposit has NO push today. UTXO has Blockbook sockets; EVM has nothing.
- Desktop's fallback is its own wallet-watch, which reads Zerion history through the gateway in `cache-only` mode. Result on 12-09: every chain returned "History is partial" or an expired-snapshot 409, six failures in a row, then the watcher went quiet until new activity.
- Desktop's event-stream client logged nothing since 11-04, so whether the stream ever connects was invisible (logging added, feat/clearsign `6c4aa774c`-line).

## Free change detectors (checked 12-09 against a public address, never an owner address)
| Source | Call | Gives | Chains |
|--|--|--|--|
| ShapeShift Unchained | `GET api.<chain>.shapeshift.com/api/v1/account/<addr>/txs?pageSize=1` | newest tx id incl. ERC-20 transfers (~0.7 s) | eth, op, bsc, gnosis, polygon, base, arb, avax (hosts already in `container/src/evm-tokens.ts`) |
| same | `/api/v1/account/<addr>` | native balance, nonce, token list in one call | Ethereum mainnet returns 400 "too many ERC20 balances" for very large wallets |
| JSON-RPC | `eth_getLogs` topics `[Transfer, null, [addr1, addr2, ...]]` from the last seen block | incoming ERC-20 for ALL watched addresses on a chain in one call | monad, hyperliquid, robinhood (no Unchained host) |
| JSON-RPC | `eth_getBalance` / `eth_getTransactionCount` | native change / outgoing | all (already in `container/src/evm.ts`) |
Not usable alone: nonce (outgoing only), native balance (misses tokens).

## Design
1. Detect (free): a per-chain cursor per watched address = newest tx id. A change means something happened. Poll only while a client holds a live subscription; ~30 s; only chains where the address has ever had activity.
2. Rectify (one Zerion call): on a detected change, emit `tx:incoming` to the stream, and let the existing `wallet-open` read refresh the portfolio once. Never poll Zerion.
3. Desktop: treat a push as new activity (already restarts stopped chains), and stop counting "partial" history toward the six-failure give-up.
4. Cost: N chains x M addresses free calls per tick, zero Zerion calls when nothing changed.

## Not decided
- Cadence (30 s?), and whether the gateway or Desktop runs the detector (gateway keeps keys and privacy in one place).
- Coverage when a free host is down: fall back to `eth_getLogs`.
