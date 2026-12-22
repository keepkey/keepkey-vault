/** Seconds a normal-mode Solana tx (recent blockhash, no durable nonce) stays valid
 *  after Desktop fetches its blockhash, which it does as signing starts. A blockhash
 *  lives 150 blocks; mainnet ran 276 to 280 slots per 60 s on 12-10
 *  (getRecentPerformanceSamples), so about 32 s. Rounded down. */
export const SOLANA_SIGN_SECONDS = 30
