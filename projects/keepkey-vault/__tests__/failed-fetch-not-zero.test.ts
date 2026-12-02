/**
 * "A failed lookup is not a zero" — the non-EVM half of the class.
 *
 * #411/#414 fixed this for EVM (getEvmBalance, readPioneerBalance). That sweep
 * never left the EVM builders. These cover where else it lived:
 *
 *   - txbuilder/cosmos.ts — `?? '0'` on all three MAX balance reads, plus a
 *                           frontend '0' that walked past the guard
 *   - txbuilder/utxo.ts   — Promise.allSettled silently dropping an xpub whose
 *                           ListUnspent failed, after which every statement
 *                           about the total describes a subset
 *   - btc-accounts.ts     — a cached-balance filter that hid the failed account
 *                           from the builder's completeness check entirely
 *   - balance-display-state — the predicates the send form and swap dialog use
 *                           to decide what they may claim
 *
 * The screens themselves are NOT covered: there is no React render harness in
 * this repo, so the wiring from these predicates into SendForm/SwapDialog is
 * verified by reading, not by test.
 *
 * Run: bun test __tests__/failed-fetch-not-zero.test.ts
 */
import { afterEach, describe, test, expect } from 'bun:test'
import { buildCosmosTx, readCosmosBalance } from '../src/bun/txbuilder/cosmos'
import { buildUtxoTx, estimateUtxoFee, ZcashFundsLockedError } from '../src/bun/txbuilder/utxo'
import { CHAINS } from '../src/shared/chains'
import { isBalanceUnverified, selectBalanceEntry } from '../src/shared/balance-display-state'
import { BtcAccountManager } from '../src/bun/btc-accounts'

describe('readCosmosBalance', () => {
  test('reads a real balance', () => {
    expect(readCosmosBalance({ data: { balances: [{ balance: '778.25' }] } }, 'RUNE')).toBe('778.25')
  })

  test('a real zero survives — a verified empty account is not a missing one', () => {
    expect(readCosmosBalance({ data: { balances: [{ balance: '0' }] } }, 'RUNE')).toBe('0')
    expect(readCosmosBalance({ data: { balances: [{ balance: 0 }] } }, 'RUNE')).toBe('0')
  })

  test('throws on an empty balances array rather than reading 0 through it', () => {
    // The shape a partial/failed portfolio response actually produces. `?? '0'`
    // turned this into `0 - fee` → clamped to 0 → "Amount must be greater than
    // zero" on a funded account hitting MAX.
    expect(() => readCosmosBalance({ data: { balances: [] } }, 'RUNE')).toThrow('Unable to verify')
  })

  test('throws on a missing balance field', () => {
    expect(() => readCosmosBalance({ data: { balances: [{}] } }, 'RUNE')).toThrow('no balance field')
  })

  test('throws on blank and null balances', () => {
    expect(() => readCosmosBalance({ data: { balances: [{ balance: '   ' }] } }, 'RUNE')).toThrow('no balance field')
    expect(() => readCosmosBalance({ data: { balances: [{ balance: null }] } }, 'RUNE')).toThrow('no balance field')
  })

  test('throws on null/undefined shapes rather than reading through them', () => {
    expect(() => readCosmosBalance({}, 'RUNE')).toThrow('Unable to verify')
    expect(() => readCosmosBalance(undefined, 'RUNE')).toThrow('Unable to verify')
  })
})

// ── The frontend-supplied balance can bypass the guard above ─────────────────

const THOR = {
  id: 'thorchain', coin: 'THORChain', symbol: 'RUNE',
  caip: 'cosmos:thorchain-mainnet-v1/slip44:931',
  decimals: 8, denom: 'rune', chainId: 'thorchain-1',
  defaultPath: [0x8000002c, 0x800003a3, 0x80000000, 0, 0],
} as any
const THOR_FROM = 'thor1g9el7lzjwh9yun2c4jjzhy09j98vkhfxfhgnzx'
const TCY_CAIP = 'cosmos:thorchain-mainnet-v1/denom:tcy'

const cosmosPioneer = (balances: any[]) => ({
  GetAccountInfo: async () => ({ data: { account: { account_number: '17', sequence: '2' } } }),
  GetPortfolioBalances: async () => ({ data: { balances } }),
})

const tokenMax = (pioneer: any, tokenBalance?: string) => buildCosmosTx(pioneer, THOR, {
  to: THOR_FROM, amount: '0', fromAddress: THOR_FROM, isMax: true, caip: TCY_CAIP, tokenBalance,
} as any)

describe('buildCosmosTx token MAX requires live spendable data', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })
  test('missing live data fails closed even with a cached token balance', async () => {
    globalThis.fetch = (async () => Response.json({})) as typeof fetch
    await expect(tokenMax(cosmosPioneer([]), '12.5')).rejects.toThrow('Unable to verify')
  })
  test('uses chain spendable tokens instead of a stale frontend zero or positive balance', async () => {
    globalThis.fetch = (async () => Response.json({ balances: [{ denom: 'rune', amount: '100000000' }, { denom: 'tcy', amount: '5000000000' }] })) as typeof fetch
    for (const cached of ['0', '12.5']) {
      const tx = await tokenMax(cosmosPioneer([]), cached)
      expect(tx.tx.msg[0].value.amount[0].amount).toBe('5000000000')
    }
  })
})

describe('isBalanceUnverified', () => {
  test('a degraded entry is unverified', () => {
    expect(isBalanceUnverified({ syncState: 'degraded' })).toBe(true)
    expect(isBalanceUnverified({ syncState: 'confirmed' })).toBe(false)
    // Stale is old, not unknown — it has its own messaging and stays a figure.
    expect(isBalanceUnverified({ syncState: 'stale' })).toBe(false)
  })

  test('an entry with no syncState is a real number', () => {
    // Cached and legacy rows carry no syncState. Blanking them would wipe every
    // balance on a cold start, which is the opposite of the bug being fixed.
    expect(isBalanceUnverified({})).toBe(false)
  })

  test('NO entry is unverified, not zero', () => {
    // balanceDisplayState never returns 'known' without an entry, and the send
    // form has no load state to tell "still coming" from "never arrived".
    // Reachable since #410: the chain list is always visible, so Send opens for
    // a chain with no entry and `balance?.balance || '0'` printed a firm 0.
    expect(isBalanceUnverified(undefined)).toBe(true)
  })

  test('a directly-confirmed asset survives its chain being degraded', () => {
    // mergeTrustedBalanceSnapshot merges RPC-proven tokens through a degraded
    // chain, so that token's figure is real even when the aggregate is not.
    const spl = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/spl:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const degradedWithProof = { syncState: 'degraded' as const, confirmedAssetCaips: [spl] }
    expect(isBalanceUnverified(degradedWithProof, spl)).toBe(false)
    // Anything else on that chain is still unverified.
    expect(isBalanceUnverified(degradedWithProof, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501')).toBe(true)
    expect(isBalanceUnverified(degradedWithProof)).toBe(true)
  })

  test('EVM caips compare case-insensitively, non-EVM byte-for-byte', () => {
    const lower = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const mixed = 'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    expect(isBalanceUnverified({ syncState: 'degraded', confirmedAssetCaips: [lower] }, mixed)).toBe(false)
  })
})

// ── The two UI-derived states, as the screens actually compose them ──────────

const SOL_NATIVE = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501'
const SOL_USDC = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/spl:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

describe('a verified token is not proof of the native gas balance', () => {
  // SendForm and SwapDialog both derive two booleans from one entry. Sharing
  // one let a directly-confirmed SPL token clear the flag that also gated the
  // low-gas warning — so "deposit SOL to send tokens" came back for a wallet
  // whose SOL balance was still an unfetched placeholder zero.
  const degradedChainProvenToken = {
    chainId: 'solana', syncState: 'degraded' as const, confirmedAssetCaips: [SOL_USDC],
  }

  test('the token being sent is verified', () => {
    expect(isBalanceUnverified(degradedChainProvenToken, SOL_USDC)).toBe(false)
  })

  test('the native coin that pays the fee is NOT', () => {
    expect(isBalanceUnverified(degradedChainProvenToken, SOL_NATIVE)).toBe(true)
  })
})

describe('confidence is judged against the entry the amount is read from', () => {
  // SwapDialog checked its internal `balances` array but fromBalance fell
  // through to the `balance` prop. With any non-empty cache missing this chain
  // — which also makes the dialog skip its live fetch — a degraded prop passed
  // a check that never looked at it, and its zero drove Available/USD/MAX.
  const degradedProp = { chainId: 'solana', syncState: 'degraded' as const }

  test('a degraded prop is caught when the cache has no entry for the chain', () => {
    const cacheMissingSolana = [{ chainId: 'bitcoin', syncState: 'confirmed' as const }]
    const entry = selectBalanceEntry(cacheMissingSolana, degradedProp, 'solana')
    expect(entry).toBe(degradedProp)
    expect(isBalanceUnverified(entry, SOL_NATIVE)).toBe(true)
  })

  test('the cached entry still wins when it has one', () => {
    const cacheWithSolana = [{ chainId: 'solana', syncState: 'confirmed' as const }]
    const entry = selectBalanceEntry(cacheWithSolana, degradedProp, 'solana')
    expect(isBalanceUnverified(entry, SOL_NATIVE)).toBe(false)
  })

  test('a prop for a different chain is not borrowed', () => {
    const prop = { chainId: 'bitcoin', syncState: 'degraded' as const }
    expect(selectBalanceEntry([], prop, 'solana')).toBeUndefined()
  })

  test('no cache and no prop yields nothing to read or judge', () => {
    expect(selectBalanceEntry([], undefined, 'solana')).toBeUndefined()
  })
})

// ── The upstream filter that hid failures from the builder ───────────────────

describe('BtcAccountManager.getSpendableXpubs', () => {
  const seed = (xpubs: any[]) => {
    const mgr = new BtcAccountManager()
    ;(mgr as any).accounts = [{ accountIndex: 0, totalBalanceUsd: 0, xpubs }]
    return mgr
  }

  test('a cached zero is not proof of an empty account', () => {
    // This getter used to filter on `parseFloat(xp.balance) > 0` (as
    // getFundedXpubs). A degraded chain's cached balance IS '0', so the
    // account was dropped before buildUtxoTx could try it — every remaining
    // ListUnspent succeeded, unreachableXpubs stayed 0, and MAX swept a subset
    // while believing it had swept the wallet. The completeness guard added in
    // the previous commit never saw the account it was meant to catch.
    const mgr = seed([
      { xpub: 'xpub-funded', scriptType: 'p2wpkh', path: [0x80000054, 0x80000000, 0x80000000], balance: '0.5', balanceUsd: 1 },
      { xpub: 'xpub-degraded', scriptType: 'p2tr', path: [0x80000056, 0x80000000, 0x80000000], balance: '0', balanceUsd: 0 },
    ])
    expect(mgr.getSpendableXpubs().map(x => x.xpub)).toEqual(['xpub-funded', 'xpub-degraded'])
  })

  test('carries scriptType and accountPath through for each xpub', () => {
    const mgr = seed([
      { xpub: 'xpub-a', scriptType: 'p2tr', path: [0x80000056, 0x80000000, 0x80000000], balance: '0', balanceUsd: 0 },
    ])
    expect(mgr.getSpendableXpubs()).toEqual([
      { xpub: 'xpub-a', scriptType: 'p2tr', accountPath: [0x80000056, 0x80000000, 0x80000000] },
    ])
  })

  test('still skips entries with no xpub string', () => {
    const mgr = seed([
      { xpub: '', scriptType: 'p2wpkh', path: [0x80000054, 0x80000000, 0x80000000], balance: '0', balanceUsd: 0 },
    ])
    expect(mgr.getSpendableXpubs()).toEqual([])
  })
})

// ── UTXO multi-xpub partial failure ──────────────────────────────────────────

const BITCOIN = {
  id: 'bitcoin',
  coin: 'Bitcoin',
  symbol: 'BTC',
  networkId: 'bip122:000000000019d6689c085ae165831e93',
  decimals: 8,
  scriptType: 'p2wpkh',
} as any

const ACCOUNT_PATH = [0x80000000 + 86, 0x80000000, 0x80000000]
const XPUB = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
const TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
const ADDRESS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr'

// Two accounts, 0.005 BTC each. `failOnCall` rejects the Nth ListUnspent, which
// is how a single unreachable xpub reaches the builder: allSettled swallows it
// and the account's coins simply vanish from the set.
function pioneerWithFailures(failOnCall: number[]) {
  let call = 0
  return {
    ListUnspent: async () => {
      call++
      if (failOnCall.includes(call)) throw new Error('ListUnspent 503')
      return {
        data: [{
          txid: `c00b24b617db136acba4d831e31727319e6917123934f9f8b5253c7f0e89a5b${call}`,
          vout: 0,
          value: '500000',
          confirmations: 12,
          address: ADDRESS,
          path: "m/86'/0'/0'/0/0",
          hex: '00',
        }],
      }
    },
    GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 5 } }),
    GetPubkeyInfo: async () => ({ data: [] }),
  }
}

const TWO_ACCOUNTS = [
  { xpub: XPUB, scriptType: 'p2tr', accountPath: ACCOUNT_PATH },
  { xpub: XPUB, scriptType: 'p2tr', accountPath: ACCOUNT_PATH },
]

const build = (pioneer: any, extra: Record<string, unknown>) => buildUtxoTx(pioneer, BITCOIN, {
  to: TO, xpub: XPUB, allXpubs: TWO_ACCOUNTS, scriptTypeOverride: 'p2tr', accountPath: ACCOUNT_PATH,
  ...extra,
} as any)

describe('buildUtxoTx with an unreachable xpub', () => {
  test('MAX refuses to build — a sweep that cannot see every coin is not a sweep', async () => {
    // The dangerous one: this used to build a valid tx spending only the
    // visible half, and call it "max". A wrong amount, signed, no error.
    await expect(build(pioneerWithFailures([1]), { amount: '0', isMax: true }))
      .rejects.toThrow('Cannot send max')
  })

  test('does not quote "have X" when X is only the reachable subset', async () => {
    // 1 of 2 accounts answered → 0.005 visible, 0.01 actually held. The old
    // message was "Insufficient funds: have 0.005, need 0.008" — the same
    // confident, wrong figure as "Insufficient ETH ... have 0".
    const err = await build(pioneerWithFailures([1]), { amount: '0.008' }).catch((e: Error) => e)
    expect(err.message).toContain('Cannot verify')
    expect(err.message).not.toContain('Insufficient funds')
  })

  test('a total failure blames the server, not a pending confirmation', async () => {
    const err = await build(pioneerWithFailures([1, 2]), { amount: '0.001' }).catch((e: Error) => e)
    expect(err.message).toContain('Unable to read')
    // The old text invented a reason: "the transaction may still be confirming
    // — please wait and try again", for what is a balance server outage.
    expect(err.message).not.toContain('still be confirming')
  })
})

describe('buildUtxoTx with every xpub reachable (unchanged behaviour)', () => {
  test('builds normally when both accounts answer', async () => {
    const tx = await build(pioneerWithFailures([]), { amount: '0.008' })
    expect(tx.inputs.length).toBeGreaterThan(0)
  })

  test('a genuine shortfall still says "Insufficient funds" with the real total', async () => {
    // Nothing failed, so 0.01 BTC IS the whole balance and quoting it is honest.
    const err = await build(pioneerWithFailures([]), { amount: '5' }).catch((e: Error) => e)
    expect(err.message).toContain('Insufficient funds')
    expect(err.message).toContain('have 0.01')
  })
})

describe('estimateUtxoFee', () => {
  test('returns null rather than a fee quoted against a partial UTXO set', async () => {
    expect(await estimateUtxoFee(pioneerWithFailures([1]), BITCOIN, {
      to: TO, amount: '0.001', xpub: XPUB, allXpubs: TWO_ACCOUNTS,
      scriptTypeOverride: 'p2tr', accountPath: ACCOUNT_PATH,
    } as any)).toBeNull()
  })

  test('still estimates when every account answers', async () => {
    const est = await estimateUtxoFee(pioneerWithFailures([]), BITCOIN, {
      to: TO, amount: '0.001', xpub: XPUB, allXpubs: TWO_ACCOUNTS,
      scriptTypeOverride: 'p2tr', accountPath: ACCOUNT_PATH,
    } as any)
    expect(est).not.toBeNull()
    expect(est!.feeSat).toBeGreaterThan(0)
  })
})

describe('estimateUtxoFee on Zcash (NEAR Intents MAX)', () => {
  const ZCASH = CHAINS.find(c => c.id === 'zcash')!
  const zec = (confirmations: number) => ({
    ListUnspent: async () => ({ data: [{ txid: 'ab'.repeat(32), vout: 0, value: '2000000', confirmations, address: 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU', path: "m/44'/133'/0'/0/0", hex: '00' }] }),
    GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 5 } }),
    GetPubkeyInfo: async () => ({ data: [] }),
  })
  const params = { to: 't1Rv4exT7bqhZqi2j7xz8bUHDMxwosrjADU', amount: '0.02', isMax: true, xpub: XPUB, accountPath: [0x80000000 + 44, 0x80000000 + 133, 0x80000000] } as any

  test('still-confirming funds say so, instead of "cannot verify"', async () => {
    const err = await estimateUtxoFee(zec(2) as any, ZCASH, params).catch((e: Error) => e)
    expect(err).toBeInstanceOf(ZcashFundsLockedError)
    expect((err as Error).message).toBe('Zcash funds are locked while confirming (2/10 blocks). Wait for 10 confirmations and try again.')
  })

  test('confirmed funds still estimate (control)', async () => {
    const est = await estimateUtxoFee(zec(12) as any, ZCASH, params)
    expect(est).not.toBeNull()
    expect(est!.netSat).toBeGreaterThan(0)
  })
})
