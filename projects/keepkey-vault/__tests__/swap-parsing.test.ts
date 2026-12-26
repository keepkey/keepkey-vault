/**
 * Tests for Pioneer SDK response parsing in swap.ts
 *
 * These test the pure parsing functions (parseQuoteResponse, parseAssetsResponse)
 * against real Pioneer response fixtures to catch field extraction regressions.
 *
 * Run: bun test __tests__/swap-parsing.test.ts
 */
import { describe, test, expect } from 'bun:test'
import {
  assertSwapMemoFitsSource,
  parseQuoteResponse,
  parseAssetsResponse,
  parseSwapQuoteError,
  nearIntentsDepositFindings,
  nearIntentsSaysUnknownAddress,
  swapDepositAddressFromTx,
  swapDepositFindings,
} from '../src/bun/swap-parsing'

describe('quote error response parsing', () => {
  const message = 'THORChain has paused trading for this route. No alternative swap route is currently available.'
  const body = { error: { code: 'swap_error', message } }

  test('unwraps gateway errors from structured and JSON response bodies', () => {
    expect(parseSwapQuoteError({ response: { body } })).toBe(message)
    expect(parseSwapQuoteError({ response: { body: JSON.stringify(body) } })).toBe(message)
    expect(parseSwapQuoteError({ response: { text: JSON.stringify(body) } })).toBe(message)
  })

  test('retains Pioneer top-level messages and plain text diagnostics', () => {
    expect(parseSwapQuoteError({ response: { body: { message: 'amount less than min swap amount' } } })).toBe('amount less than min swap amount')
    expect(parseSwapQuoteError({ responseError: { message: 'Quote request timed out' } })).toBe('Quote request timed out')
    expect(parseSwapQuoteError({ response: { text: 'upstream unavailable' } })).toBe('upstream unavailable')
  })

  test('falls through empty or malformed bodies without hiding a later diagnostic', () => {
    expect(parseSwapQuoteError({ response: { body: {}, text: JSON.stringify(body) } })).toBe(message)
    expect(parseSwapQuoteError({ response: { body: { message: { unexpected: true } }, text: 'HTTP 502' } })).toBe('HTTP 502')
    expect(parseSwapQuoteError({ response: { body: { error: { code: 'swap_error' } } } })).toBeNull()
    expect(parseSwapQuoteError(null)).toBeNull()
  })
})

// ── Fixtures: Real Pioneer SDK response shapes ──────────────────────

/** BASE → ETH swap via Pioneer (THORChain integration) */
const FIXTURE_BASE_TO_ETH_QUOTE = {
  data: {
    success: true,
    data: [{
      integration: 'thorchain',
      quote: {
        buyAmount: '0.00245',
        amountOutMin: '0.00238',
        inbound_address: null,
        router: null,
        memo: null,
        raw: {
          inbound_address: '0xabc123vault',
          router: '0x1b3e6daa08e7a2e29e2ff23b6c40abe79a15a17a',
          expected_amount_out: '0.00245',
          expiry: 1710000000,
          fees: {
            total_bps: 150,
            outbound: '0.0001',
            affiliate: '0.00005',
            slippage_bps: 42,
          },
          warning: 'Streaming swap: may take longer',
          inbound_confirmation_seconds: 120,
        },
        txs: [{
          txParams: {
            memo: '=:ETH.ETH:0xdest123:245000/3/0:kk:0',
            recipientAddress: '0x1b3e6daa08e7a2e29e2ff23b6c40abe79a15a17a',
            vaultAddress: '0xabc123vault',
          },
        }],
      },
    }],
  },
}

/** BTC → ETH swap — Pioneer wraps THORNode data differently */
const FIXTURE_BTC_TO_ETH_QUOTE = {
  data: [{
    integration: 'thorchain',
    quote: {
      buyAmount: '1.25',
      raw: {
        inbound_address: 'bc1qvaultaddress',
        router: undefined,
        expected_amount_out: '1.25',
        expiry: 0,
        fees: {
          total_bps: 200,
          outbound: '0.001',
          affiliate: '0',
          slippage_bps: 85,
        },
        total_swap_seconds: 900,
      },
      txs: [{
        txParams: {
          memo: '=:ETH.ETH:0xdest456:125000',
          vaultAddress: 'bc1qvaultaddress',
        },
      }],
    },
  }],
}

/** Minimal quote response — fields at top level, no raw/txs nesting */
const FIXTURE_MINIMAL_QUOTE = {
  data: {
    data: [{
      integration: 'shapeshift',
      quote: {
        buyAmount: '500',
        memo: 'swap:ETH.ETH:0xdest',
        inbound_address: '0xvault789',
        router: '0xrouter789',
        expiry: 1710000001,
        fees: {
          totalBps: 100,
          outbound: '0.05',
          affiliate: '0.01',
          slippageBps: 50,
        },
        estimatedTime: 300,
      },
    }],
  },
}

/** Quote response where data is a single object, not array */
const FIXTURE_SINGLE_QUOTE = {
  data: {
    integration: 'chainflip',
    quote: {
      buyAmount: '0.5',
      inbound_address: '0xsingle_vault',
      memo: 'cf:swap',
      fees: {
        totalBps: 75,
        outbound: '0.002',
        affiliate: '0',
      },
      estimatedTime: 180,
    },
  },
}

/** Assets response from Pioneer GetAvailableAssets — every entry includes
 *  caip per pioneer-server's swap-config controller contract (the response is
 *  built from a CAIP-keyed whitelist). The token-without-caip fixture below
 *  pins the malformed-response defense. */
const FIXTURE_ASSETS_RESPONSE = {
  data: {
    success: true,
    data: {
      assets: [
        { asset: 'BTC.BTC', symbol: 'BTC', name: 'Bitcoin', decimals: 8,
          caip: 'bip122:000000000019d6689c085ae165831e93/slip44:0' },
        { asset: 'ETH.ETH', symbol: 'ETH', name: 'Ethereum', decimals: 18,
          caip: 'eip155:1/slip44:60' },
        { asset: 'ETH.USDT-0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', name: 'Tether USD', decimals: 6,
          caip: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7' },
        { asset: 'GAIA.ATOM', symbol: 'ATOM', name: 'Cosmos Hub', decimals: 6,
          caip: 'cosmos:cosmoshub-4/slip44:118' },
        { asset: 'BASE.ETH', symbol: 'ETH', name: 'Base ETH', decimals: 18,
          caip: 'eip155:8453/slip44:60' },
        { asset: 'UNKNOWN.FOO', symbol: 'FOO' }, // unknown chain — should be filtered out
      ],
    },
  },
}

/** Assets response with flat array (no wrapper) */
const FIXTURE_ASSETS_FLAT = {
  data: [
    { asset: 'BTC.BTC', symbol: 'BTC', name: 'Bitcoin' },
    { asset: 'ETH.ETH', symbol: 'ETH', name: 'Ethereum' },
  ],
}

// ── Quote parsing tests ─────────────────────────────────────────────

describe('parseQuoteResponse', () => {
  test('carries a complete signed Solana swap descriptor into the prebuilt transaction', () => {
    const payload = Buffer.from('KKSOLSW1-test-payload').toString('base64')
    const signature = Buffer.alloc(64, 0x5a).toString('base64')
    const resp = {
      data: [{
        integration: 'shapeshiftSwap',
        quote: {
          swapper: 'Relay',
          buyAmount: '100',
          amountOutMin: '95',
          txs: [{
            txParams: {
              serializedTx: Buffer.from([0, 1, 2, 3]).toString('base64'),
              recipientAddress: 'TRecipient',
              solanaSwapMetadata: { payload, signature, signerKeyId: 2 },
            },
          }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, {
      fromCaip: 'solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp/slip44:501',
      toCaip: 'tron:0x2b6653dc/slip44:195',
      slippageBps: 500,
    })
    expect(result.relayTx?.solanaSwapMetadata).toEqual({
      payload,
      signature,
      signerKeyId: 2,
    })
  })

  test('rejects partial Solana ClearSign metadata instead of downgrading to blind signing', () => {
    const resp = {
      data: [{
        integration: 'shapeshiftSwap',
        quote: {
          swapper: 'Relay',
          buyAmount: '100',
          txs: [{
            txParams: {
              serializedTx: Buffer.from([0, 1, 2, 3]).toString('base64'),
              recipientAddress: 'TRecipient',
              solanaSwapMetadata: {
                payload: Buffer.from('KKSOLSW1-test').toString('base64'),
                signerKeyId: 0,
              },
            },
          }],
        },
      }],
    }
    expect(() => parseQuoteResponse(resp, {
      fromCaip: 'solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp/slip44:501',
      toCaip: 'tron:0x2b6653dc/slip44:195',
      slippageBps: 500,
    })).toThrow('missing signature')
  })

  // CAIP-only — Pioneer's Quote endpoint is the source of truth for routing.
  const baseParams = { fromCaip: 'eip155:8453/slip44:60', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }

  test('chooses the highest-output buildable provider, even when Pioneer lists it second', () => {
    const fixture = JSON.parse(JSON.stringify(FIXTURE_BASE_TO_ETH_QUOTE))
    const better = JSON.parse(JSON.stringify(fixture.data.data[0]))
    better.integration = 'shapeshift'
    better.quote.buyAmount = '0.00270'
    better.quote.amountOutMin = '0.00260'
    fixture.data.data.push(better)
    const result = parseQuoteResponse(fixture, baseParams)
    expect(result.integration).toBe('shapeshift')
    expect(result.expectedOutput).toBe('0.00270')
  })

  test('BASE → ETH: extracts memo from txParams', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.memo).toBe('=:ETH.ETH:0xdest123:245000/3/0:kk:0')
  })

  test('THORChain recommended_min_amount_in converts 1e8 base units to decimal minAmountIn', () => {
    // 27472 sats input got refunded on-chain ("Emit asset less than price
    // limit") because nothing enforced THORNode's floor. 50000 base units of
    // the sell asset = 0.0005 decimal — a unit slip here (comparing 1e8
    // against a human amount) would make the guard block every swap.
    const fixture = JSON.parse(JSON.stringify(FIXTURE_BASE_TO_ETH_QUOTE))
    fixture.data.data[0].quote.raw.recommended_min_amount_in = '50000'
    const result = parseQuoteResponse(fixture, baseParams)
    expect(result.minAmountIn).toBe('0.0005')
  })

  test('recommended_min_amount_in ignored for non-THORChain swappers (unknown units)', () => {
    const fixture = JSON.parse(JSON.stringify(FIXTURE_BASE_TO_ETH_QUOTE))
    fixture.data.data[0].integration = 'relay'
    fixture.data.data[0].quote.raw.recommended_min_amount_in = '50000'
    const result = parseQuoteResponse(fixture, baseParams)
    expect(result.minAmountIn).toBeUndefined()
  })

  test('BASE → ETH: extracts router from raw', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.router).toBe('0x1b3e6daa08e7a2e29e2ff23b6c40abe79a15a17a')
  })

  test('BASE → ETH: extracts inboundAddress from raw', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.inboundAddress).toBe('0xabc123vault')
  })

  test('BASE → ETH: extracts expiry from raw', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.expiry).toBe(1710000000)
  })

  test('BASE → ETH: extracts expectedOutput', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.expectedOutput).toBe('0.00245')
  })

  test('BASE → ETH: extracts fees from raw.fees', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.fees.totalBps).toBe(150)
    expect(result.fees.outbound).toBe('0.0001')
    expect(result.fees.affiliate).toBe('0.00005')
  })

  test('BASE → ETH: extracts slippageBps from raw.fees', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.slippageBps).toBe(42)
    expect(result.quotedSlippageBps).toBe(42)
  })

  test('direct Uniswap retains the affiliate fee and does not present user tolerance as measured slippage', () => {
    const response = { data: [{ integration: 'uniswap', quote: {
      source: 'uniswap', swapper: 'Uniswap', amountOut: '29.9306', amountOutMin: '29.0326',
      raw: { fees: { total_bps: 30, affiliate: '0.090062', outbound: '0' } },
      txs: [{ type: 'EVM', txParams: { to: '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad', data: '0x3593564c1234', value: '13118195000000000', chainId: 1 } }],
    } }] }
    const result = parseQuoteResponse(response, { fromCaip: 'eip155:1/slip44:60', toCaip: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7', slippageBps: 300 })
    expect(result.fees).toMatchObject({ totalBps: 30, affiliate: '0.090062', outbound: '0', reportedTotalBps: 30 })
    expect(result.fees.items).toEqual([expect.objectContaining({ kind: 'affiliate', assetCaip: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7', symbol: 'USDT', amount: '0.090062' })])
    expect(result.quotedSlippageBps).toBeUndefined()
    expect(result.requestedSlippageBps).toBe(300)
    expect(result.slippageBps).toBe(300)
  })

  test('reported zero slippage is distinct from absent or malformed measurements', () => {
    for (const [reported, expected] of [[0, 0], ['0', 0], [undefined, undefined], ['', undefined], ['bad', undefined], [-1, undefined]] as const) {
      const fixture = structuredClone(FIXTURE_BASE_TO_ETH_QUOTE)
      ;(fixture.data.data[0].quote.raw.fees as any).slippage_bps = reported
      const result = parseQuoteResponse(fixture, baseParams)
      expect(result.quotedSlippageBps).toBe(expected)
      expect(result.slippageBps).toBe(expected ?? baseParams.slippageBps)
    }
  })

  test('BASE → ETH: extracts warning from raw', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.warning).toBe('Streaming swap: may take longer')
  })

  test('BASE → ETH: extracts estimatedTime from raw', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.estimatedTime).toBe(120)
  })

  test('BASE → ETH: extracts integration', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.integration).toBe('thorchain')
  })

  test('BASE → ETH: actual memo limit takes precedence over normalized amountOutMin', () => {
    const result = parseQuoteResponse(FIXTURE_BASE_TO_ETH_QUOTE, baseParams)
    expect(result.minimumOutput).toBe('0.00245')
    expect(result.minimumOutputSource).toBe('memo')
  })

  // BTC → ETH (no router, memo in txParams)
  test('BTC → ETH: extracts memo from txParams', () => {
    const params = { fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_BTC_TO_ETH_QUOTE, params)
    expect(result.memo).toBe('=:ETH.ETH:0xdest456:125000')
  })

  test('BTC → ETH: inboundAddress from txParams.vaultAddress', () => {
    const params = { fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_BTC_TO_ETH_QUOTE, params)
    expect(result.inboundAddress).toBe('bc1qvaultaddress')
  })

  test('BTC → ETH: router is undefined (UTXO chains have no router)', () => {
    const params = { fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_BTC_TO_ETH_QUOTE, params)
    expect(result.router).toBeUndefined()
  })

  test('BTC → ETH: estimatedTime from raw.total_swap_seconds', () => {
    const params = { fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_BTC_TO_ETH_QUOTE, params)
    expect(result.estimatedTime).toBe(900)
  })

  test('BTC → ETH: displays the actual memo limit even when much looser than the quote', () => {
    const params = { fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_BTC_TO_ETH_QUOTE, params)
    // This fixture encodes 125000 / 1e8; substituting a calculated limit hid the real risk.
    expect(result.minimumOutput).toBe('0.00125')
  })

  test('BTC → USDT: skips an overlong full-contract memo for a compact route', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const usdtCaip = 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7'
    const destination = `0x${'a'.repeat(40)}`
    const fullMemo = `=:ETH.USDT-0XDAC17F958D2EE523A2206206994597C13D831EC7:${destination}:323592379572:keep:30`
    const compactMemo = `=:ETH.USDT:${destination}:323592379572:keep:30`
    const quote = (memo: string, buyAmount: string) => ({
      integration: 'thorchain',
      quote: {
        buyAmount,
        raw: { inbound_address: 'bc1qvaultaddress' },
        txs: [{ txParams: { memo, vaultAddress: 'bc1qvaultaddress' } }],
      },
    })

    expect(Buffer.byteLength(fullMemo, 'utf8')).toBeGreaterThan(80)
    expect(Buffer.byteLength(compactMemo, 'utf8')).toBeLessThanOrEqual(80)
    const result = parseQuoteResponse(
      { data: [quote(fullMemo, '100'), quote(compactMemo, '99')] },
      { fromCaip: btcCaip, toCaip: usdtCaip, slippageBps: 300 },
    )
    expect(result.memo).toBe(compactMemo)
    expect(result.expectedOutput).toBe('99')
  })

  test('UTXO memo limit is measured in bytes, not JavaScript characters', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    expect(() => assertSwapMemoFitsSource('a'.repeat(80), btcCaip)).not.toThrow()
    // XRP leaves out a blank memo and trims the rest: what is checked must be what is signed.
    for (const memo of [' ', ' =:ETH.ETH:0xother:1']) expect(() => assertSwapMemoFitsSource(memo, 'xrpl:0/slip44:144')).toThrow('spaces')
    expect(() => assertSwapMemoFitsSource('é'.repeat(41), btcCaip))
      .toThrow(/82 bytes; maximum 80/)
  })

  // Minimal response (fields at top-level quote, no raw/txs)
  test('minimal: extracts fields from top-level quote properties', () => {
    const params = { fromCaip: 'eip155:1/slip44:60', toCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_MINIMAL_QUOTE, params)
    expect(result.memo).toBe('swap:ETH.ETH:0xdest')
    expect(result.inboundAddress).toBe('0xvault789')
    expect(result.router).toBe('0xrouter789')
    expect(result.expiry).toBe(1710000001)
    expect(result.expectedOutput).toBe('500')
    expect(result.estimatedTime).toBe(300)
    expect(result.integration).toBe('shapeshift')
  })

  // Single object (not array)
  test('single object response: wraps in array and parses', () => {
    const params = { fromCaip: 'eip155:1/slip44:60', toCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0', slippageBps: 300 }
    const result = parseQuoteResponse(FIXTURE_SINGLE_QUOTE, params)
    expect(result.expectedOutput).toBe('0.5')
    expect(result.memo).toBe('cf:swap')
    expect(result.inboundAddress).toBe('0xsingle_vault')
    expect(result.integration).toBe('chainflip')
  })

  // Error cases
  test('throws on empty response', () => {
    expect(() => parseQuoteResponse(null, baseParams))
      .toThrow('Pioneer Quote returned empty response')
  })

  test('throws on missing output amount', () => {
    const badResp = { data: [{ quote: { inbound_address: '0x123' } }] }
    expect(() => parseQuoteResponse(badResp, baseParams))
      .toThrow(/No quote output for/)
  })

  test('throws on zero output amount (Pioneer schema drift / no liquidity)', () => {
    const badResp = { data: [{ quote: { buyAmount: '0', inbound_address: '0x123' } }] }
    expect(() => parseQuoteResponse(badResp, baseParams))
      .toThrow(/No quote output for/)
  })

  test('accepts new Pioneer field names (expectedAmountOut, amount_out)', () => {
    const camel = { data: [{ quote: { expectedAmountOut: '2.5', inbound_address: '0xv', memo: '=:ETH.ETH:0xdest' } }] }
    expect(parseQuoteResponse(camel, baseParams).expectedOutput).toBe('2.5')
    const snake = { data: [{ quote: { amount_out: '3.7', inbound_address: '0xv', memo: '=:ETH.ETH:0xdest' } }] }
    expect(parseQuoteResponse(snake, baseParams).expectedOutput).toBe('3.7')
  })

  test('throws on missing inbound address', () => {
    const badResp = { data: [{ quote: { buyAmount: '1.0' } }] }
    expect(() => parseQuoteResponse(badResp, baseParams))
      .toThrow('Quote response missing inbound address')
  })

  test('native THORChain RUNE deposit: missing inbound is OK (uses MsgDeposit)', () => {
    // The check that previously string-compared `params.fromAsset === 'THOR.RUNE'`
    // is now CAIP-driven. Pin the canonical CAIP so anyone who renames or moves
    // the constant in swap-parsing.ts has to also update this test.
    const RUNE_CAIP = 'cosmos:thorchain-mainnet-v1/slip44:931'
    const resp = { data: [{ quote: { buyAmount: '1.0' } }] }
    const params = { fromCaip: RUNE_CAIP, toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    expect(() => parseQuoteResponse(resp, params)).not.toThrow()
  })

  test('native Mayachain CACAO deposit: missing inbound is OK (uses MsgDeposit)', () => {
    const CACAO_CAIP = 'cosmos:mayachain-mainnet-v1/slip44:931'
    const resp = { data: [{ quote: { buyAmount: '1.0' } }] }
    const params = { fromCaip: CACAO_CAIP, toCaip: 'eip155:1/slip44:60', slippageBps: 300 }
    expect(() => parseQuoteResponse(resp, params)).not.toThrow()
  })

  test('error message uses CAIPs (not THORChain asset strings)', () => {
    // The "Unsupported THORChain chain" class of errors is gone — vault is
    // CAIP-native — so error messages must reference CAIPs.
    const params = {
      fromCaip: 'eip155:1/slip44:60',
      toCaip: 'eip155:10/erc20:0x9560e827af36c94d2ac33a39bce1fe78631088db', // VELO
      slippageBps: 300,
    }
    const noOutput = { data: [{ quote: { inbound_address: '0xv' } }] }
    expect(() => parseQuoteResponse(noOutput, params))
      .toThrow(/eip155:10\/erc20:0x9560/)
  })

  // ── Deposit-channel protocols (Chainflip, NEAR Intents EVM side) ───

  // Shape of the failed BTC→ETH quote captured from the backend log. Chainflip
  // registers the destination when opening the channel; the Bitcoin transfer
  // has no OP_RETURN memo and must not be treated as a prebuilt EVM transaction.
  const chainflipBtcQuote = {
    data: [{
      integration: 'shapeshift',
      quote: {
        swapper: 'Chainflip',
        buyAmount: '3.993470534033437561',
        amountOutMin: '3.873666418012434434',
        inbound_address: 'bc1pgshqpgqesasxaqas8tt82aj7enlnmllxff8064zpefjyhkmzyz6s67lvsg',
        txs: [{
          type: 'transfer',
          chain: 'bip122:000000000019d6689c085ae165831e93',
          txParams: {
            to: 'bc1pgshqpgqesasxaqas8tt82aj7enlnmllxff8064zpefjyhkmzyz6s67lvsg',
            recipientAddress: 'bc1pgshqpgqesasxaqas8tt82aj7enlnmllxff8064zpefjyhkmzyz6s67lvsg',
            vaultAddress: 'bc1pgshqpgqesasxaqas8tt82aj7enlnmllxff8064zpefjyhkmzyz6s67lvsg',
            value: '11670258',
            amount: '0.11670258',
            memo: '',
          },
        }],
      },
    }],
  }
  const chainflipBtcParams = {
    fromCaip: 'bip122:000000000019d6689c085ae165831e93/slip44:0',
    toCaip: 'eip155:1/slip44:60',
    slippageBps: 300,
  }

  test('Chainflip BTC→ETH: accepts the memo-less Bitcoin channel deposit', () => {
    const result = parseQuoteResponse(chainflipBtcQuote, chainflipBtcParams)
    expect(result.swapper).toBe('Chainflip')
    expect(result.inboundAddress).toBe(chainflipBtcQuote.data[0].quote.inbound_address)
    expect(result.expectedOutput).toBe('3.993470534033437561')
    expect(result.minimumOutput).toBe('3.873666418012434434')
    expect(result.memo).toBe('')
    expect(result.relayTx).toBeUndefined()
  })

  test('Chainflip BTC→ETH competes with memo-based routes on quoted output', () => {
    const result = parseQuoteResponse({
      data: [...FIXTURE_BTC_TO_ETH_QUOTE.data, ...chainflipBtcQuote.data],
    }, chainflipBtcParams)
    expect(result.swapper).toBe('Chainflip')
    expect(result.expectedOutput).toBe('3.993470534033437561')
  })

  test('Chainflip BTC→ETH still rejects an EVM deposit address', () => {
    const quote = structuredClone(chainflipBtcQuote)
    quote.data[0].quote.inbound_address = '0x1234567890123456789012345678901234567890'
    expect(() => parseQuoteResponse(quote, chainflipBtcParams)).toThrow(/valid deposit address for this chain/)
  })

  test('Chainflip BTC→ETH still requires a deposit address', () => {
    const quote = { data: [{ integration: 'shapeshift', quote: { swapper: 'Chainflip', buyAmount: '1' } }] }
    expect(() => parseQuoteResponse(quote, chainflipBtcParams)).toThrow(/missing inbound address/)
  })

  test('unknown and memo-based providers cannot use memo-less Bitcoin deposits', () => {
    for (const swapper of ['Unknown Provider', 'Thorchain', 'Relay']) {
      const quote = structuredClone(chainflipBtcQuote)
      quote.data[0].quote.swapper = swapper
      expect(() => parseQuoteResponse(quote, chainflipBtcParams)).toThrow(/No supported routes/)
    }
  })

  test('Chainflip ETH→BTC: data="0x" creates deposit-channel relayTx (not rejected)', () => {
    // The real Pioneer response for ETH→BTC when THORChain is offline: Chainflip
    // via ShapeShift. Chainflip uses a deposit-channel model — the BTC destination
    // was registered when the quote was created; the user just sends a plain ETH
    // transfer to the deposit contract address. `data = '0x'` is intentional.
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [{
        integration: 'shapeshiftSwap',
        quote: {
          swapper: 'Chainflip',
          buyAmount: '0.0002685',
          txs: [{ txParams: {
            to: '0xd054199c7c2d30a38cebae7a9c1ca238f932be80',
            data: '0x',
            value: '10000000000000000',
          } }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: btcCaip, slippageBps: 300 })
    expect(result.relayTx).toBeDefined()
    expect(result.relayTx!.data).toBe('0x')
    expect(result.relayTx!.isDepositChannel).toBe(true)
    expect(result.swapper).toBe('Chainflip')
  })

  test('NEAR Intents ETH→BTC: EVM source treated as deposit channel', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: {
          swapper: 'NEAR Intents',
          buyAmount: '0.002',
          txs: [{ txParams: { data: '0x', to: '0xnear_deposit', value: '10000000000000000' } }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: btcCaip, slippageBps: 300 })
    expect(result.swapper).toBe('NEAR Intents')
    expect(result.relayTx?.to).toBe('0xnear_deposit')
    expect(result.relayTx?.isDepositChannel).toBe(true)
  })

  test('direct NEAR quote retains exact settlement terms and source refund wallet', () => {
    const meta = { depositAddress: '0xdeposit', refundTo: '0xsender', recipient: '0xrecipient', originAsset: 'nep141:eth', destinationAsset: 'nep141:arb', sourceDecimals: 18, destinationDecimals: 18 }
    const result = parseQuoteResponse({ data: [{ integration: 'nearIntents', quote: {
      swapper: 'NEAR Intents', buyAmount: '0.123456789123456789', amountOutMin: '0.120000000000000001', meta,
      txs: [{ txParams: { data: '0x', to: '0xdeposit', value: '10000000000000000' } }],
    } }] }, { fromCaip: 'eip155:1/slip44:60', toCaip: 'eip155:42161/slip44:60', slippageBps: 300 })
    expect(result.minimumOutput).toBe('0.120000000000000001')
    expect(result.nearIntentsRefundTo).toBe('0xsender')
    expect(result.nearIntentsTracking).toEqual({ ...meta, minimumAmountOut: '0.120000000000000001' })
  })

  test('Relay with data="0x" is NOT a deposit channel — no relayTx created', () => {
    // Relay is a pure calldata protocol; empty calldata = malformed quote.
    // Without isDepositChannel, the guard in buildRelaySwapTx will catch it.
    const ethCaip = 'eip155:1/slip44:60'
    const usdcCaip = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: {
          swapper: 'Relay',
          buyAmount: '100.0',
          memo: 'MEMO',
          inbound_address: '0xvault',
          txs: [{ txParams: { data: '0x', to: '0xdest', value: '1000' } }],
        },
      }],
    }
    // data='0x' with swapper=Relay → not a deposit channel, relayTx not created
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: usdcCaip, slippageBps: 100 })
    expect(result.relayTx).toBeUndefined()
    // Memo path used instead
    expect(result.memo).toBe('MEMO')
  })

  test('NEAR Intents BTC→ETH (UTXO source, no memo) — memoless transfer succeeds', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: {
          swapper: 'NEAR Intents',
          buyAmount: '0.05',
          inbound_address: 'bc1qnearintentsdeposit',
          txs: [{ txParams: { to: 'bc1qnearintentsdeposit', senderAddress: 'bc1qmysender' } }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: btcCaip, toCaip: ethCaip, slippageBps: 300 })
    expect(result.swapper).toBe('NEAR Intents')
    expect(result.inboundAddress).toBe('bc1qnearintentsdeposit')
    expect(result.memo).toBe('')
    expect(result.relayTx).toBeUndefined()
    expect(result.nearIntentsRefundTo).toBe('bc1qmysender')
  })

  test('NEAR Intents ZEC→ETH (UTXO source) — extracts nearIntentsRefundTo from senderAddress', () => {
    const zecCaip = 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
    const ethCaip = 'eip155:1/slip44:60'
    const userZecAddr = 't1Rv7QGamKCVGQgUvJNLYYaxPMq5t4cBgua'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: {
          swapper: 'NEAR Intents',
          buyAmount: '0.05',
          inbound_address: 'zec_deposit_addr',
          txs: [{ txParams: { to: 'zec_deposit_addr', senderAddress: userZecAddr } }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: zecCaip, toCaip: ethCaip, slippageBps: 300 })
    expect(result.swapper).toBe('NEAR Intents')
    expect(result.nearIntentsRefundTo).toBe(userZecAddr)
  })

  test('NEAR Intents SPL→ETH (Solana source, no memo) — memoless transfer succeeds', () => {
    const solUsdcCaip = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const ethCaip = 'eip155:1/slip44:60'
    const depositAddress = 'ALUVVWPJb2XY1AXzh3mxAnGVGxgwbLvYZKufs5hk1kzK'
    const userSolAddr = 'A8cBVxWP6FUAp9K24Ge6Bb43qwqmQaMBBHqJCbFWb6Yt'
    const resp = {
      data: [{
        integration: 'nearIntents',
        quote: {
          source: 'near-intents',
          swapper: 'NEAR Intents',
          amountOut: 0.0149715747000598,
          amountOutMin: 0.014821858953059201,
          buyAmount: 0.0149715747000598,
          txs: [{
            type: 'SOLANA',
            chain: 'solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp',
            txParams: {
              recipientAddress: depositAddress,
              senderAddress: userSolAddr,
              amount: '24.856901',
            },
          }],
          meta: {
            depositAddress,
            depositMemo: null,
          },
          raw: {
            quote: {
              depositAddress,
              amountOutFormatted: '0.014971574700059801',
            },
          },
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: solUsdcCaip, toCaip: ethCaip, slippageBps: 100 })
    expect(result.swapper).toBe('NEAR Intents')
    expect(result.integration).toBe('nearIntents')
    expect(result.inboundAddress).toBe(depositAddress)
    expect(result.memo).toBe('')
    expect(result.relayTx).toBeUndefined()
    expect(result.nearIntentsDepositAddress).toBe(depositAddress)
    expect(result.nearIntentsRefundTo).toBe(userSolAddr)
  })

  test('selects a higher-output Chainflip route over first-listed NEAR Intents', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [
        {
          integration: 'shapeshift',
          quote: { swapper: 'NEAR Intents', buyAmount: '0.0001', txs: [{ txParams: { data: '0x', to: '0xnear' } }] },
        },
        {
          integration: 'shapeshiftSwap',
          quote: {
            swapper: 'Chainflip',
            buyAmount: '0.0002685',
            txs: [{ txParams: { to: '0xchainflip_deposit', data: '0x', value: '10000000000000000' } }],
          },
        },
      ],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: btcCaip, slippageBps: 300 })
    expect(result.swapper).toBe('Chainflip')
    expect(result.relayTx?.isDepositChannel).toBe(true)
  })

  // ── Buildable-quote selection (scan past unbuildable head quotes) ──

  test('unbuildable NEAR Intents head quote — falls through to buildable quotes[1]', () => {
    // NEAR memoless with no deposit address and no calldata on a non-UTXO
    // source is unbuildable. Previously quotes[0] was taken unconditionally,
    // so this killed the pair even with a buildable Chainflip route behind it.
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [
        {
          integration: 'shapeshift',
          // inbound_address present but no memo, no txParams.to (no deposit
          // channel), no calldata, non-UTXO source → "No supported routes"
          quote: { swapper: 'NEAR Intents', buyAmount: '0.0003', inbound_address: 'near_deposit_addr', txs: [{ txParams: {} }] },
        },
        {
          integration: 'shapeshiftSwap',
          quote: {
            swapper: 'Chainflip',
            buyAmount: '0.0002685',
            txs: [{ txParams: { to: '0xchainflip_deposit', data: '0x', value: '10000000000000000' } }],
          },
        },
      ],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: btcCaip, slippageBps: 300 })
    expect(result.swapper).toBe('Chainflip')
    expect(result.relayTx?.isDepositChannel).toBe(true)
  })

  test('NEAR Intents is the ONLY quote and unbuildable — still throws No supported routes', () => {
    const btcCaip = 'bip122:000000000019d6689c085ae165831e93/slip44:0'
    const ethCaip = 'eip155:1/slip44:60'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: { swapper: 'NEAR Intents', buyAmount: '0.0003', inbound_address: 'near_deposit_addr', txs: [{ txParams: {} }] },
      }],
    }
    expect(() => parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: btcCaip, slippageBps: 300 }))
      .toThrow(/No supported routes for this pair.*NEAR Intents/)
  })

  test('zero-output head quote — falls through to buildable quotes[1]', () => {
    const ethCaip = 'eip155:1/slip44:60'
    const usdcCaip = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const resp = {
      data: [
        { integration: 'thorchain', quote: { buyAmount: '0', memo: 'MEMO', inbound_address: '0xvault' } },
        {
          integration: 'shapeshift',
          quote: {
            swapper: 'Relay',
            buyAmount: '100.0',
            txs: [{ txParams: { data: '0x12345678000000000000000000000000000000000000000000', to: '0xrelayRouter', value: '0', chainId: 1 } }],
          },
        },
      ],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: usdcCaip, slippageBps: 300 })
    expect(result.swapper).toBe('Relay')
    expect(result.expectedOutput).toBe('100.0')
  })

  test('relayTx with real calldata to EVM destination is still accepted', () => {
    // Relay ETH → USDC (same chain, EVM destination) should work fine.
    const ethCaip = 'eip155:1/slip44:60'
    const usdcCaip = 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const resp = {
      data: [{
        integration: 'shapeshift',
        quote: {
          swapper: 'Relay',
          buyAmount: '100.0',
          txs: [{ txParams: {
            data: '0x12345678000000000000000000000000000000000000000000',
            to: '0xrelayRouter', value: '1000000000000000',
            chainId: 1, gasLimit: '300000',
          } }],
        },
      }],
    }
    const result = parseQuoteResponse(resp, { fromCaip: ethCaip, toCaip: usdcCaip, slippageBps: 300 })
    expect(result.relayTx).toBeDefined()
    expect(result.relayTx!.isDepositChannel).toBeUndefined()
    expect(result.relayTx!.data).toBe('0x12345678000000000000000000000000000000000000000000')
  })

  test('carries a provider-signed ERC-7730 catalog into the real Relay swap transaction', () => {
    const id = `0x${'11'.repeat(32)}`
    const resp = { data: [{
      integration: 'shapeshift',
      quote: {
        swapper: 'Relay', buyAmount: '0.01',
        txs: [{ txParams: {
          data: '0x12aa3caf00', to: '0x111111125421ca6dc452d289314280a0f8842a65', value: '0', chainId: 1,
          erc7730: { primaryDefinitionId: id, definitions: [{
            definitionId: id, envelope: '0x4b3737330201', kind: 1, chainId: 1,
            contractAddress: '0x111111125421ca6dc452d289314280a0f8842a65', selectorOrTypeHash: '0x12aa3caf',
          }] },
        } }],
      },
    }] }
    const result = parseQuoteResponse(resp, {
      fromCaip: 'eip155:1/slip44:60',
      toCaip: 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      slippageBps: 100,
    })
    expect(result.relayTx?.erc7730?.primaryDefinitionId).toBe(id)
    expect(result.relayTx?.erc7730?.definitions[0]?.selectorOrTypeHash).toBe('0x12aa3caf')
  })

  test('rejects malformed provider ERC-7730 metadata instead of silently downgrading', () => {
    const resp = { data: [{ integration: 'shapeshift', quote: {
      swapper: 'Relay', buyAmount: '0.01', txs: [{ txParams: {
        data: '0x12aa3caf00', to: '0x111111125421ca6dc452d289314280a0f8842a65', value: '0', chainId: 1,
        erc7730: { primaryDefinitionId: '0xdead', definitions: [] },
      } }],
    } }] }
    expect(() => parseQuoteResponse(resp, {
      fromCaip: 'eip155:1/slip44:60', toCaip: 'eip155:1/slip44:60', slippageBps: 100,
    })).toThrow(/Invalid ERC-7730 catalog/)
  })
})

// ── Assets parsing tests ────────────────────────────────────────────

describe('parseAssetsResponse', () => {
  test('parses double-wrapped response with assets array', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    expect(assets.length).toBe(5) // 5 known chains, 1 unknown filtered
  })

  test('maps BTC.BTC to bitcoin chain', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const btc = assets.find(a => a.asset === 'BTC.BTC')
    expect(btc).toBeTruthy()
    expect(btc!.chainId).toBe('bitcoin')
    expect(btc!.symbol).toBe('BTC')
    expect(btc!.chainFamily).toBe('utxo')
  })

  test('maps ETH.ETH to ethereum chain', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const eth = assets.find(a => a.asset === 'ETH.ETH')
    expect(eth).toBeTruthy()
    expect(eth!.chainId).toBe('ethereum')
    expect(eth!.chainFamily).toBe('evm')
  })

  test('extracts ERC-20 contract address', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const usdt = assets.find(a => a.asset.startsWith('ETH.USDT'))
    expect(usdt).toBeTruthy()
    expect(usdt!.contractAddress).toBe('0xdAC17F958D2ee523a2206206994597C13D831ec7')
    expect(usdt!.decimals).toBe(6)
  })

  test('maps GAIA.ATOM to cosmos chain', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const atom = assets.find(a => a.asset === 'GAIA.ATOM')
    expect(atom).toBeTruthy()
    expect(atom!.chainId).toBe('cosmos')
    expect(atom!.chainFamily).toBe('cosmos')
  })

  test('maps BASE.ETH to base chain', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const base = assets.find(a => a.asset === 'BASE.ETH')
    expect(base).toBeTruthy()
    expect(base!.chainId).toBe('base')
    expect(base!.chainFamily).toBe('evm')
  })

  test('filters out unknown chains', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const unknown = assets.find(a => a.asset === 'UNKNOWN.FOO')
    expect(unknown).toBeUndefined()
  })

  test('preserves token caip from pioneer-server (case-sensitive)', () => {
    // pioneer-server's swap-config controller emits caip with lowercase
    // contract for EVM tokens (CAIP-19 spec) — vault must NOT silently
    // fall back to the native chain CAIP when raw.caip is present.
    const assets = parseAssetsResponse(FIXTURE_ASSETS_RESPONSE)
    const usdt = assets.find(a => a.symbol === 'USDT' && a.contractAddress)
    expect(usdt).toBeTruthy()
    expect(usdt!.caip).toBe('eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7')
    expect(usdt!.caip).not.toBe('eip155:1/slip44:60') // would be the bug — token attached to native CAIP
  })

  test('drops malformed token assets (missing caip) instead of falling back to native', () => {
    // If pioneer-server ever emits a token entry without caip, the previous
    // `raw.caip || chainDef.caip` fallback would make the token quote against
    // the chain's NATIVE CAIP — silent corruption. Defense: drop + warn.
    const malformed = {
      data: {
        success: true,
        data: {
          assets: [
            { asset: 'ETH.ETH', symbol: 'ETH', decimals: 18,
              caip: 'eip155:1/slip44:60' }, // native — fine
            { asset: 'ETH.USDT-0xdAC17F958D2ee523a2206206994597C13D831ec7',
              symbol: 'USDT', decimals: 6 }, // token without caip — should be dropped
          ],
        },
      },
    }
    const assets = parseAssetsResponse(malformed)
    expect(assets.length).toBe(1)
    expect(assets[0].asset).toBe('ETH.ETH')
    // The token was dropped, not silently keyed under native CAIP.
    expect(assets.find(a => a.symbol === 'USDT')).toBeUndefined()
  })

  test('parses flat array response (single unwrap)', () => {
    const assets = parseAssetsResponse(FIXTURE_ASSETS_FLAT)
    expect(assets.length).toBe(2)
    expect(assets[0].asset).toBe('BTC.BTC')
    expect(assets[1].asset).toBe('ETH.ETH')
  })

  test('throws on empty response', () => {
    expect(() => parseAssetsResponse(null))
      .toThrow('Pioneer GetAvailableAssets returned empty response')
  })

  test('throws on non-array response', () => {
    expect(() => parseAssetsResponse({ data: { data: 'not-an-array' } }))
      .toThrow('unexpected response shape')
  })
})

// Shape of a real 1Click /v0/status answer (Base ETH → ZEC, 2026-10-11),
// reduced to the fields read. The recipient is a placeholder.
describe('swap deposit address on the report card', () => {
  const DEPOSIT = '0x44f8EfADc1d700EE7e22AF3813880378A50f1eCD'
  const FROM = '0x909Ef6B32DfDc12CA86aA710b54c991af3C5F82E'
  const RECIPIENT = 't1RecipientPlaceholder'
  const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  const status = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
    status: 'PENDING_DEPOSIT',
    quoteResponse: {
      quoteRequest: {
        refundTo: FROM, refundType: 'ORIGIN_CHAIN', recipient: RECIPIENT, recipientType: 'DESTINATION_CHAIN',
        deadline: '2026-10-11T06:20:44.388Z', ...over,
      },
      quote: { depositAddress: DEPOSIT },
    },
    ...top,
  })
  const expected = { depositAddress: DEPOSIT.toLowerCase(), from: FROM.toLowerCase(), recipient: RECIPIENT, now: Date.parse('2026-10-11T06:00:00Z') }
  const codes = (lines: { code: string }[]) => lines.map((l) => l.code)
  const transfer = (to: string) => `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, '0')}${'5f5e100'.padStart(64, '0')}`

  test('the paid address comes from the bytes: the coin destination, or a transfer on the source token itself', () => {
    expect(swapDepositAddressFromTx({ to: DEPOSIT, data: '0x', value: '0x2386f26fc10000' }, 'eip155:8453/slip44:60')).toBe(DEPOSIT)
    expect(swapDepositAddressFromTx({ to: USDC, data: transfer(DEPOSIT), value: '0x0' }, `eip155:8453/erc20:${USDC}`)).toBe(DEPOSIT.toLowerCase())
  })

  test('a transfer on some other contract, a call, or a transfer that also moves coin is not a deposit', () => {
    const other = '0x1111111111111111111111111111111111111111'
    expect(swapDepositAddressFromTx({ to: other, data: transfer(DEPOSIT), value: '0x0' }, `eip155:8453/erc20:${USDC}`)).toBeUndefined()
    expect(swapDepositAddressFromTx({ to: USDC, data: transfer(DEPOSIT), value: '0x1' }, `eip155:8453/erc20:${USDC}`)).toBeUndefined()
    expect(swapDepositAddressFromTx({ to: DEPOSIT, data: '0xdeadbeef' }, 'eip155:8453/slip44:60')).toBeUndefined()
    expect(swapDepositAddressFromTx({ to: USDC, data: transfer(DEPOSIT) }, 'eip155:8453/slip44:60')).toBeUndefined()
  })

  test('every deposit swap names its provider and says the device cannot verify the owner', () => {
    const r = swapDepositFindings('Chainflip')
    expect(r.findings[0].message).toContain('through Chainflip')
    expect(codes(r.limitations)).toEqual(['DEPOSIT_ADDRESS_NOT_DEVICE_VERIFIED'])
  })

  test('repeats what NEAR Intents has on record', () => {
    const r = nearIntentsDepositFindings(status(), expected)
    expect(r.findings.map((l) => l.message)).toEqual([
      `NEAR Intents confirms this deposit address pays out to ${RECIPIENT} (yours).`,
      `NEAR Intents confirms this deposit address refunds to ${FROM} (yours).`,
    ])
    expect(r.limitations).toEqual([])
  })

  test('a payout or refund to someone else, or kept inside NEAR Intents, is a danger line', () => {
    for (const over of [{ recipient: 't1SomeoneElse' }, { refundTo: 'keepkey.near' }, { recipientType: 'INTENTS' }, { refundType: 'INTENTS' }, { recipient: undefined }]) {
      const r = nearIntentsDepositFindings(status(over), expected)
      expect(r.findings.filter((l) => l.severity === 'danger').length).toBe(1)
    }
  })

  test('a used address, another address, or a deadline that passed or cannot be read is a danger line', () => {
    const danger = (r: ReturnType<typeof nearIntentsDepositFindings>) => r.findings.filter((l) => l.severity === 'danger').map((l) => l.code)
    expect(danger(nearIntentsDepositFindings(status({}, { status: 'SUCCESS' }), expected))).toEqual(['NEAR_INTENTS_NOT_WAITING'])
    expect(danger(nearIntentsDepositFindings(status(), { ...expected, depositAddress: '0x1111111111111111111111111111111111111111' }))).toEqual(['NEAR_INTENTS_ADDRESS_MISMATCH'])
    expect(danger(nearIntentsDepositFindings(status(), { ...expected, now: Date.parse('2026-10-11T07:00:00Z') }))).toEqual(['NEAR_INTENTS_QUOTE_EXPIRED'])
    expect(danger(nearIntentsDepositFindings(status({ deadline: undefined }), expected))).toEqual(['NEAR_INTENTS_QUOTE_EXPIRED'])
  })

  test('with no address of ours to compare, it never says "yours"', () => {
    const r = nearIntentsDepositFindings(status(), { ...expected, recipient: undefined })
    expect(r.findings[0]).toMatchObject({ code: 'NEAR_INTENTS_UNCOMPARED', severity: 'warning' })
  })

  test('a Bitcoin Cash address matches with or without its prefix', () => {
    const r = nearIntentsDepositFindings(status({ recipient: 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a' }), { ...expected, recipient: 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a' })
    expect(r.findings[0].code).toBe('NEAR_INTENTS_CONFIRMED')
  })

  test('an address NEAR Intents does not know is a danger line, not "could not be asked"', () => {
    const r = nearIntentsDepositFindings(null, expected)
    expect(r.findings).toEqual([{ code: 'NEAR_INTENTS_UNKNOWN_ADDRESS', message: 'NEAR Intents does not know this deposit address. Do not sign.', severity: 'danger' }])
    expect(r.limitations).toEqual([])
  })

  test('only the "address not found" 404 counts as an answer (both bodies are real, 2026-10-11)', () => {
    expect(nearIntentsSaysUnknownAddress(404, { message: 'Deposit address 0x1111111111111111111111111111111111111111 not found', error: 'Not Found', statusCode: 404 })).toBe(true)
    expect(nearIntentsSaysUnknownAddress(404, { message: 'Cannot GET /v0/statusX?depositAddress=0x1111111111111111111111111111111111111111', error: 'Not Found', statusCode: 404 })).toBe(false)
    expect(nearIntentsSaysUnknownAddress(404, undefined)).toBe(false)
    expect(nearIntentsSaysUnknownAddress(500, { message: 'Deposit address 0x11 not found' })).toBe(false)
  })

  test('no answer from NEAR Intents is said plainly, never read as a confirmation', () => {
    const r = nearIntentsDepositFindings(undefined, expected)
    expect(r.findings).toEqual([])
    expect(codes(r.limitations)).toEqual(['NEAR_INTENTS_UNCONFIRMED'])
  })
})
