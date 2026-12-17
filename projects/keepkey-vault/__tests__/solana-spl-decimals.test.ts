/**
 * Pins the SPL-token build contract that the swap path depends on.
 *
 * Pioneer's /swap/available-assets carries NO SPL tokens (verified live: the
 * only Solana entry is native SOL.SOL). So when a user swaps USDT-on-Solana the
 * backend decimals lookup (`getSwapAssets().find(a => a.caip === fromCaip)`)
 * misses, and the only source of truth is the picker asset's `decimals`, which
 * swap.ts now forwards as `params.tokenDecimals`. Without it buildTx throws
 * "tokenDecimals required for SPL token transfers" and the preview dead-ends.
 *
 * Run: bun test __tests__/solana-spl-decimals.test.ts
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { buildTx } from '../src/bun/txbuilder'
import { CHAINS } from '../src/shared/chains'
import spl from './fixtures/solana/spl-token-transfers.json'

// buildTx checks the built transfer's token program against the mint's owner on mainnet RPC. Answer that lookup
// with the captured mainnet account; any other request fails the test.
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function mainnetMintRpc() {
  const mints: string[] = []
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    const account = (spl.mintAccountInfo as Record<string, unknown>)[body.params?.[0]]
    if (String(input) !== 'https://api.mainnet-beta.solana.com' || body.method !== 'getAccountInfo' || !account) throw new Error(`unexpected fetch: ${input} ${init?.body}`)
    mints.push(body.params[0])
    return Response.json(account)
  }) as typeof fetch
  return mints
}

const solana = CHAINS.find(c => c.id === 'solana')!
const fromAddress = 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ'
const toAddress = '11111111111111111111111111111111'
// USDT mint on Solana (6 decimals).
const usdtMint = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const usdtCaip = `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${usdtMint}`

describe('Solana SPL token build', () => {
  test('encodes the amount in token base units and forwards decimals to Pioneer', async () => {
    let tokenParams: any
    const pioneer = {
      BuildSolanaTransferToken: async (params: any) => {
        tokenParams = params
        return { data: { serialized: spl.usdtClassicTransfer.rawTxBase64 } }
      },
    }
    const mints = mainnetMintRpc()

    const result = await buildTx(pioneer, solana, {
      chainId: 'solana',
      to: toAddress,
      amount: '100',
      fromAddress,
      caip: usdtCaip,
      tokenDecimals: 6,
    })

    // 100 USDT at 6 decimals = 100_000_000 base units — not 100 * 10^9 (SOL).
    expect(tokenParams.amount).toBe('100000000')
    expect(tokenParams.decimals).toBe(6)
    expect(tokenParams.token).toBe(usdtMint)
    expect(result.unsignedTx.rawTx).toBe(spl.usdtClassicTransfer.rawTxBase64)
    expect(mints).toEqual([usdtMint])
  })

  test('refuses a transfer built for a token program that does not own the mint', async () => {
    const { mint, rawTxBase64 } = spl.token2022MintBuiltForClassic
    const pioneer = { BuildSolanaTransferToken: async () => ({ data: { serialized: rawTxBase64 } }) }
    const mints = mainnetMintRpc()
    await expect(buildTx(pioneer, solana, {
      chainId: 'solana', to: toAddress, amount: '5', fromAddress,
      caip: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${mint}`, tokenDecimals: 6,
    })).rejects.toThrow(/belongs to the Token-2022 program, but the transaction was built for the classic SPL Token program/)
    expect(mints).toEqual([mint])
  })

  test('throws when decimals are absent — never guesses the scale', async () => {
    const pioneer = {
      BuildSolanaTransferToken: async () => ({ data: { serialized: 'unreachable' } }),
    }

    await expect(
      buildTx(pioneer, solana, {
        chainId: 'solana',
        to: toAddress,
        amount: '100',
        fromAddress,
        caip: usdtCaip,
        // tokenDecimals intentionally omitted — reproduces the original dead-end.
      }),
    ).rejects.toThrow(/tokenDecimals required for SPL token transfers/)
  })
})

describe('SPL MAX transfer review', () => {
  // Public captured wire, including a priority fee and the recipient ATA creation.
  const owner = 'MWinVXj3HscKfwcdrJetvSgNFmEYPqC1NDxDd7vZqPd'
  const to = 'BzgV3fQtas2mGfrUWgHbHozCvwdQn8dsE81ypfApdBBZ'
  const source = '3UB1ZqSsue4zcKFtKaTNRXjwYNaHbGH4a6yYGKnkXHdr'
  const params = { chainId: 'solana', isMax: true, amount: '0', caip: usdtCaip,
    fromAddress: owner, to, tokenDecimals: 6, tokenBalance: '42' }
  const rawTx = spl.usdtClassicTransfer.rawTxBase64
  function fixture({ amount = '126746786', decimals = 6, pubkey = source, fee = 6400 as number | null, wire = rawTx } = {}) {
    const built: string[] = []
    globalThis.fetch = (async (_input: any, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (body.method === 'getAccountInfo') {
        expect(body.params[0]).toBe(usdtMint)
        return Response.json((spl.mintAccountInfo as Record<string, unknown>)[usdtMint])
      }
      if (body.method === 'getTokenAccountsByOwner') {
        expect(body.params.slice(0, 2)).toEqual([owner, { mint: usdtMint }])
        const info = { owner, mint: usdtMint, tokenAmount: { amount, decimals } }
        return Response.json({ result: { value: [{ pubkey, account: { data: { parsed: { info } } } }] } })
      }
      if (body.method === 'getFeeForMessage') {
        expect(body.params[0]).toBe(Buffer.from(wire, 'base64').subarray(65).toString('base64'))
        return Response.json({ result: { value: fee } })
      }
      throw new Error('unexpected RPC method')
    }) as typeof fetch
    return { built, pioneer: { BuildSolanaTransferToken: async (p: { amount: string }) => {
      built.push(p.amount)
      return { data: { serialized: wire } }
    } } }
  }

  test('uses the live account, checks the wire and returns the amount and full network fee', async () => {
    const { built, pioneer } = fixture()
    const result = await buildTx(pioneer, solana, params)
    expect(built).toEqual(['126746786'])
    expect(result.sentAmount).toBe('126.746786')
    expect(result.fee).toBe('0.0000064')
  })

  test.each([{ amount: '0' }, { amount: '-1' }, { decimals: 9 }, { pubkey: owner }])('refuses an unspendable balance %o', async value => {
    const { built, pioneer } = fixture(value)
    await expect(buildTx(pioneer, solana, params)).rejects.toThrow()
    expect(built).toHaveLength(0)
  })

  test('rejects changed wire amount, recipient, memo and mint before signing', async () => {
    const wrong = /does not match the requested MAX/
    await expect(buildTx(fixture({ amount: '126746785' }).pioneer, solana, params)).rejects.toThrow(wrong)
    await expect(buildTx(fixture().pioneer, solana, { ...params, to: fromAddress })).rejects.toThrow(wrong)
    await expect(buildTx(fixture().pioneer, solana, { ...params, memo: 'required' })).rejects.toThrow(wrong)
    const wire = Buffer.from(rawTx, 'base64')
    wire[65 + 4 + 7 * 32] ^= 1 // mint key
    await expect(buildTx(fixture({ wire: wire.toString('base64') }).pioneer, solana, params)).rejects.toThrow(wrong)
    await expect(buildTx(fixture().pioneer, solana, { ...params, caip: 'solana:testnet/token:' + usdtMint })).rejects.toThrow('identity')
  })

  test('an expired message has no usable network fee', async () => {
    await expect(buildTx(fixture({ fee: null }).pioneer, solana, params)).rejects.toThrow(/network fee/)
  })
})
