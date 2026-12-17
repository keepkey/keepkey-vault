import { describe, expect, test } from 'bun:test'
import { getSolanaTokenBalance } from '../src/bun/solana-token'

const owner = '7RmhMArQM9E67YgYJX4vXuA5SydYV2NUWQwnRg14Q2kF'
const usdtMint = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'

describe('direct Solana token balance reconciliation', () => {
  test('sums every token account owned for the mint', async () => {
    const calls: any[] = []
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({
        result: {
          value: [
            { account: { data: { parsed: { info: { owner, mint: usdtMint, tokenAmount: { amount: '1000000', decimals: 6 } } } } } },
            { account: { data: { parsed: { info: { owner, mint: usdtMint, tokenAmount: { amount: '2500000', decimals: 6 } } } } } },
          ],
        },
      }), { status: 200 })
    }) as typeof fetch

    const result = await getSolanaTokenBalance(owner, usdtMint, 'https://solana.invalid', fetchMock)

    expect(result).toEqual({ amount: '3.5', decimals: 6 })
    expect(calls[0].method).toBe('getTokenAccountsByOwner')
    expect(calls[0].params[1]).toEqual({ mint: usdtMint })
  })
})

test('an empty account list needs verified mint decimals to prove zero', async () => {
  const mock = (async (_url: unknown, init: RequestInit) => {
    const rpc = JSON.parse(String(init.body))
    if (rpc.method === 'getTokenAccountsByOwner') return Response.json({ result: { value: [] } })
    expect(rpc.method).toBe('getAccountInfo')
    return Response.json({ result: { value: {
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      data: { parsed: { type: 'mint', info: { decimals: 6 } } },
    } } })
  }) as typeof fetch
  await expect(getSolanaTokenBalance(owner, usdtMint, 'mock', mock)).resolves.toEqual({ amount: '0', decimals: 6 })
})

test('malformed and cross-owner SPL observations cannot prove zero', async () => {
  const entry = (mint: string, address: string) => ({ pubkey: 'one', account: { data: { parsed: {
    info: { owner: address, mint, tokenAmount: { amount: '0', decimals: 6 } },
  } } } })
  for (const value of [undefined, [entry('wrong', owner)], [entry(usdtMint, 'wrong')], [entry(usdtMint, owner), entry(usdtMint, owner)]]) {
    const reply = (async () => Response.json({ result: { value } })) as typeof fetch
    await expect(getSolanaTokenBalance(owner, usdtMint, 'mock', reply)).rejects.toThrow()
  }
})
