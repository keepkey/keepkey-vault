/**
 * The dashboard must never assert a balance it was not given.
 *
 * The failure this locks: getBalances RESOLVES on a partial portfolio response
 * (src/bun/index.ts — "failed chains will show 0"), so `loadingBalances` is
 * already false when those rows render. A two-state loading/loaded predicate
 * therefore renders "0 ETH" for a chain nobody successfully queried, and
 * because a cache exists the Pioneer error banner is deferred by
 * PIONEER_ERROR_GRACE_MS (5 minutes) — up to five minutes of unaccompanied,
 * confident, wrong zero.
 *
 * Run: bun test __tests__/balance-display-state.test.ts
 */
import { describe, test, expect } from 'bun:test'
import { balanceDisplayState, portfolioBalanceSyncState, portfolioFaultChainIds } from '../src/shared/balance-display-state'
import { mergeTrustedBalanceSnapshot } from '../src/shared/balance-reconciliation'

const base = { loadingBalances: false, initialLoaded: true }

describe('single-chain portfolio confidence', () => {
  const cached = { chainId: 'dogecoin', symbol: 'DOGE', balance: '200', balanceUsd: 20, address: 'test', syncState: 'confirmed' as const }

  test.each([
    [{ degraded: true }, 'degraded'],
    [{ failures: [{ caip: 'bip122:doge' }] }, 'degraded'],
    [{ staleChains: [{ ageMs: 60_000 }] }, 'stale'],
    [{ failures: [{}], staleChains: [{}] }, 'degraded'],
  ] as const)('partial refresh %j preserves the trusted DOGE balance', (meta, state) => {
    const incoming = { ...cached, balance: '0', balanceUsd: 0, syncState: portfolioBalanceSyncState(meta) }
    expect(incoming.syncState).toBe(state)
    expect(mergeTrustedBalanceSnapshot(cached, incoming, false)?.balance).toBe('200')
  })

  test('an explicit confirmed zero replaces a previous positive balance', () => {
    const incoming = { ...cached, balance: '0', balanceUsd: 0, syncState: portfolioBalanceSyncState({ degraded: false, failures: [], staleChains: [] }) }
    expect(mergeTrustedBalanceSnapshot(cached, incoming, false)?.balance).toBe('0')
    expect(portfolioBalanceSyncState(null)).toBe('confirmed')
  })
})

describe('balanceDisplayState', () => {
  // ── pending: an answer is genuinely still in flight ──
  test('cold start, nothing loaded yet -> pending', () => {
    expect(balanceDisplayState({ hasEntry: false, loadingBalances: false, initialLoaded: false })).toBe('pending')
  })

  test('refresh in flight, no entry yet -> pending', () => {
    expect(balanceDisplayState({ hasEntry: false, loadingBalances: true, initialLoaded: true })).toBe('pending')
  })

  test('refresh in flight but we already have a value -> known (stale-while-revalidate)', () => {
    // Do not blank out a good number just because a refresh started.
    expect(balanceDisplayState({ hasEntry: true, loadingBalances: true, initialLoaded: true })).toBe('known')
  })

  // ── known: we have a real figure, including a real zero ──
  test('a verified zero is KNOWN, not unknown — an empty wallet is a fact', () => {
    expect(balanceDisplayState({ hasEntry: true, syncState: 'confirmed', ...base })).toBe('known')
  })

  test('no syncState (cached / legacy row) is known, not unknown', () => {
    // syncState is optional; absent means "nobody flagged this", not "untrusted".
    // Treating undefined as unknown would blank every cached row on startup.
    expect(balanceDisplayState({ hasEntry: true, ...base })).toBe('known')
  })

  test("'stale' is a real number that is merely old -> known", () => {
    expect(balanceDisplayState({ hasEntry: true, syncState: 'stale', ...base })).toBe('known')
  })

  // ── unknown: the cases the two-state predicate got wrong ──
  test('settled with no entry (chunk failed / chain omitted) -> unknown, NOT zero', () => {
    expect(balanceDisplayState({ hasEntry: false, ...base })).toBe('unknown')
  })

  test('entry present but backend flagged it degraded -> unknown', () => {
    expect(balanceDisplayState({ hasEntry: true, syncState: 'degraded', ...base })).toBe('unknown')
  })

  test('a degraded row reading 0 is still unknown — the zero is not evidence', () => {
    // This is the exact shape that rendered "0 ETH" for an unreachable chain.
    expect(balanceDisplayState({ hasEntry: true, syncState: 'degraded', ...base })).not.toBe('known')
  })

  // ── liveness: no state spins forever ──
  test('once settled, nothing is pending — a degraded chain resolves to unknown, not a permanent spinner', () => {
    for (const syncState of ['confirmed', 'stale', 'degraded', undefined] as const) {
      expect(balanceDisplayState({ hasEntry: true, syncState, ...base })).not.toBe('pending')
    }
    expect(balanceDisplayState({ hasEntry: false, ...base })).not.toBe('pending')
  })
})

describe('balanceUnverifiedReason: loading is not "could not reach this chain"', () => {
  const { balanceUnverifiedReason } = require('../src/shared/balance-display-state')
  test('no entry yet is missing, not degraded', () => {
    expect(balanceUnverifiedReason(undefined, 'eip155:1/slip44:60')).toBe('missing')
  })
  test('a degraded chain is degraded', () => {
    expect(balanceUnverifiedReason({ syncState: 'degraded' }, 'eip155:1/slip44:60')).toBe('degraded')
  })
  test('a confirmed or stale entry is verified', () => {
    expect(balanceUnverifiedReason({ syncState: 'confirmed' }, 'eip155:1/slip44:60')).toBeUndefined()
    expect(balanceUnverifiedReason({ syncState: 'stale' }, 'eip155:1/slip44:60')).toBeUndefined()
  })
  test('a token proven over RPC on a degraded chain is verified', () => {
    expect(balanceUnverifiedReason({ syncState: 'degraded', confirmedAssetCaips: ['eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7'] },
      'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7')).toBeUndefined()
  })
  test('the swap dialog says "could not reach" only for degraded, and fetches a missing chain', () => {
    const src = require('fs').readFileSync(require('path').join(import.meta.dir, '../src/mainview/components/SwapDialog.tsx'), 'utf8')
    expect(src).toContain('fromBalancePending')
    expect(src).toContain("fromBalanceReason === 'missing' ? t(\"balanceMissing\"")
    expect(src).toContain("[sourceKey]: 'pending'")
    expect(src).toContain('await refreshEvmAddresses()')
  })
})

describe('portfolioFaultChainIds (audit v4 H3)', () => {
  test('chains the response itself calls failed or stale are not confirmed for the cache', () => {
    const chainFor = (caip: string) => ({ 'eip155:8453': 'base', 'cosmos:thorchain-mainnet-v1': 'thorchain' } as Record<string, string>)[caip.split('/')[0].toLowerCase()]
    const ids = portfolioFaultChainIds({
      failures: [{ caip: 'eip155:8453/slip44:60' }],
      staleChains: [{ caip: 'cosmos:thorchain-mainnet-v1/slip44:931' }, { caip: 'unknown:1/slip44:1' }],
    }, chainFor)
    expect([...ids].sort()).toEqual(['base', 'thorchain'])
    expect(portfolioFaultChainIds(undefined, chainFor).size).toBe(0)
  })
})

// OWNER rule 11-22: only ETH and Base token discovery is a wallet-wide fault. A token-only
// failure anywhere else leaves the chain confirmed (its native was verified) and is not shown.
test('token-only failures off ETH/Base are quiet; ETH/Base and real failures stay faults', async () => {
  const { quietTokenOnlyFailures, portfolioBalanceSyncState } = await import('../src/shared/balance-display-state')
  const tokensOnly = (caip: string) => ({ caip, reason: 'Token discovery unavailable', scope: 'tokens' })
  const monad = quietTokenOnlyFailures({ degraded: true, failures: [tokensOnly('eip155:143/slip44:60')], staleChains: [] })
  expect(monad.failures).toEqual([])
  expect(monad.degraded).toBe(false)
  expect(monad.quietTokenFailures.map(f => f.caip)).toEqual(['eip155:143/slip44:60'])
  expect(portfolioBalanceSyncState(monad)).toBe('confirmed')

  for (const caip of ['eip155:1/slip44:60', 'eip155:8453/slip44:60']) {
    const global = quietTokenOnlyFailures({ degraded: true, failures: [tokensOnly(caip)], staleChains: [] })
    expect(global.failures.map(f => f.caip)).toEqual([caip])
    expect(global.degraded).toBe(true)
  }
  // A real (unscoped) failure on a quiet network is still a fault, and stale data still degrades.
  const real = quietTokenOnlyFailures({ degraded: true, failures: [tokensOnly('eip155:137/slip44:60'), { caip: 'eip155:137/slip44:60', reason: 'node down' }], staleChains: [] })
  expect(real.failures).toEqual([{ caip: 'eip155:137/slip44:60', reason: 'node down' }])
  expect(real.degraded).toBe(true)
  expect(quietTokenOnlyFailures({ degraded: true, failures: [tokensOnly('eip155:143/slip44:60')], staleChains: [{ caip: 'eip155:143/slip44:60' }] }).degraded).toBe(true)
})

test('quiet failures merge distinct holdings without duplicating aliases or crossing accounts', async () => {
  const { keepLastKnownTokens, requestedTokenOwner } = await import('../src/shared/balance-display-state')
  const scope = { chainId: 'bsc', address: '0xowner' }
  const contract = '0x' + 'a'.repeat(40)
  const usdc = { caip: 'eip155:56/erc20:' + contract, balanceUsd: 25 }
  const previous = { ...scope, tokens: [usdc] }
  const dai = { caip: 'eip155:56/bep20:0xdai', balanceUsd: 5 }
  const partial = { ...scope, tokens: [dai], balanceUsd: 15 }
  expect(keepLastKnownTokens(partial, previous)).toEqual({ tokens: [dai, usdc], balanceUsd: 40, tokensIncomplete: true })
  expect(keepLastKnownTokens(partial, { ...previous, address: '0xother' }).tokens).toEqual([dai])
  // The coin had a second account until now: its tokens do not move to the one that is left.
  const account = (address: string, tokens?: any[]) => ({ path: '', address, xpub: '', scriptType: '', balance: '0', balanceUsd: 0, tokens })
  expect(keepLastKnownTokens(partial, { ...previous, breakdown: [account(previous.address), account('0xother', previous.tokens)] }).tokens).toEqual([dai])
  expect(keepLastKnownTokens(partial, { ...previous, breakdown: [account(previous.address, previous.tokens)] }).tokens).toEqual([dai, usdc])
  expect(keepLastKnownTokens(partial, { ...previous, chainId: 'ethereum' }).tokens).toEqual([dai])
  const live = { caip: 'eip155:56/bep20:' + contract, balanceUsd: 7 }
  expect(keepLastKnownTokens({ ...scope, tokens: [live], balanceUsd: 8 }, previous)).toEqual({ tokens: [live], balanceUsd: 8, tokensIncomplete: true })
  expect(keepLastKnownTokens({ ...scope, balanceUsd: 10 }, previous)).toEqual({ tokens: [usdc], balanceUsd: 35, tokensIncomplete: true })
  expect(keepLastKnownTokens({ ...scope, balanceUsd: 10 })).toEqual({ tokens: undefined, balanceUsd: 10, tokensIncomplete: true })
  expect(requestedTokenOwner(usdc, ['0xOwner'])).toBe('0xowner')
  expect(requestedTokenOwner(usdc, ['0xOwner', '0xOther'])).toBeUndefined()
  expect(requestedTokenOwner({ ...usdc, address: '0xOwner', pubkey: '0xOther' }, ['0xOwner', '0xOther'])).toBeUndefined()
  expect(requestedTokenOwner({ caip: 'solana:main/token:Mint', address: 'abc' }, ['ABC'])).toBeUndefined()
})
