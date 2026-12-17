/**
 * Tests for getTxReceiptOnce — the single-shot EVM receipt poll used by
 * swap-tracker's revert detection. Because the function intentionally swallows
 * all errors as null (so transient RPC failures stay in the "still pending"
 * state instead of mis-flagging swaps as failed), the boundary between
 * "no receipt yet", "success", "revert", and "RPC threw" is exactly what we
 * want to lock in tests.
 *
 * Run: bun test __tests__/evm-rpc-receipt.test.ts
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { ethers } from 'ethers'
import { pioneerEvmRpc } from '../src/bun/pioneer-evm'
import { getTxReceiptOnce, waitForApprovalReceipt, broadcastEvmTx, EvmBroadcastMismatchError } from '../src/bun/evm-rpc'

const ORIG_FETCH = globalThis.fetch
const TX = '0x' + 'ab'.repeat(32)
const URL = 'https://rpc.example/'

function mockFetch(jsonResponse: any, opts?: { rejectWith?: Error }) {
  globalThis.fetch = (async () => {
    if (opts?.rejectWith) throw opts.rejectWith
    return new Response(JSON.stringify(jsonResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as any
}

describe('getTxReceiptOnce', () => {
  beforeEach(() => { /* reset between tests */ })
  afterEach(() => { globalThis.fetch = ORIG_FETCH })

  test('returns null when the receipt is not yet available (RPC returns null)', async () => {
    mockFetch({ jsonrpc: '2.0', id: 1, result: null })
    const r = await getTxReceiptOnce(URL, TX)
    expect(r).toBeNull()
  })

  test('decodes a successful receipt (status 0x1)', async () => {
    mockFetch({
      jsonrpc: '2.0', id: 1,
      result: { transactionHash: TX, status: '0x1', gasUsed: '0x5208', blockNumber: '0x1f4' },
    })
    const r = await getTxReceiptOnce(URL, TX)
    expect(r).not.toBeNull()
    expect(r!.status).toBe(true)
    expect(r!.gasUsed).toBe(21000n)
    expect(r!.blockNumber).toBe(500)
  })

  test('decodes a reverted receipt (status 0x0) — the case driving revert detection', async () => {
    mockFetch({
      jsonrpc: '2.0', id: 1,
      result: { transactionHash: TX, status: '0x0', gasUsed: '0x5208', blockNumber: '0x2710' },
    })
    const r = await getTxReceiptOnce(URL, TX)
    expect(r).not.toBeNull()
    expect(r!.status).toBe(false)
    expect(r!.blockNumber).toBe(10000)
  })

  test('returns null when the RPC throws (transient — caller will poll again)', async () => {
    mockFetch(undefined, { rejectWith: new Error('connect ECONNRESET') })
    const r = await getTxReceiptOnce(URL, TX)
    // Critical: a thrown fetch must NOT be propagated. The contract is
    // "null until we have a definitive answer" so the swap stays pending
    // through transient outages instead of being mis-marked failed.
    expect(r).toBeNull()
  })

  test('returns null on JSON-RPC error (e.g. RPC method not supported)', async () => {
    mockFetch({ jsonrpc: '2.0', id: 1, error: { message: 'method not found', code: -32601 } })
    const r = await getTxReceiptOnce(URL, TX)
    expect(r).toBeNull()
  })

  test('ignores another transaction even when it succeeded', async () => {
    mockFetch({ jsonrpc: '2.0', id: 1, result: { transactionHash: '0x' + 'ce'.repeat(32), status: '0x1' } })
    expect(await getTxReceiptOnce(URL, TX)).toBeNull()
  })

  test('handles missing gasUsed/blockNumber gracefully (defensive)', async () => {
    mockFetch({ jsonrpc: '2.0', id: 1, result: { transactionHash: TX, status: '0x1' } })
    const r = await getTxReceiptOnce(URL, TX)
    expect(r).not.toBeNull()
    expect(r!.status).toBe(true)
    expect(r!.gasUsed).toBe(0n)
    expect(r!.blockNumber).toBe(0)
  })
})

describe('approval receipt binding', () => {
  const sender = '0x' + '12'.repeat(20)
  const receipt = { transactionHash: TX, status: '0x1', from: sender, gasUsed: '0x5208', blockNumber: '0x1f4' }
  afterEach(() => { globalThis.fetch = ORIG_FETCH })

  test('gateway adapter keeps the returned hash and sender without substituting the query', async () => {
    const pioneer = { LookupTx: async () => ({ data: { data: { receipt } } }) }
    const result = await pioneerEvmRpc(pioneer, 'eip155:1', 'eth_getTransactionReceipt', ['0x' + 'f0'.repeat(32)])
    expect(result).toEqual(receipt)
  })
  test('pending or mismatched approvals do not advance the swap', async () => {
    for (const result of [null, { ...receipt, from: undefined }, { ...receipt, from: '0x' + 'de'.repeat(20) },
      { ...receipt, transactionHash: '0x' + '01'.repeat(32) }, { ...receipt, blockNumber: null }]) {
      mockFetch({ result })
      await expect(waitForApprovalReceipt(URL, TX, sender, 6, 2)).rejects.toThrow(/unconfirmed/)
    }
  })
  test('distinguishes a mined revert from a successful approval', async () => {
    mockFetch({ result: { ...receipt, status: '0x0' } })
    await expect(waitForApprovalReceipt(URL, TX, sender, 100, 1)).rejects.toThrow(/reverted/)
    mockFetch({ result: receipt })
    expect((await waitForApprovalReceipt(URL, TX, sender, 100, 1)).status).toBe(true)
  })
  test('a provider cannot replace the transaction hash returned to the caller', async () => {
    const signer = new ethers.Wallet('0x' + '11'.repeat(32))
    const raw = await signer.signTransaction({ chainId: 1, to: sender, gasPrice: 1, gasLimit: 21000, value: 0, nonce: 0 })
    mockFetch({ result: TX })
    await expect(broadcastEvmTx(URL, raw, signer.address)).rejects.toBeInstanceOf(EvmBroadcastMismatchError)
    mockFetch({ result: ethers.utils.keccak256(raw) })
    expect(await broadcastEvmTx(URL, raw, signer.address)).toBe(ethers.utils.keccak256(raw))
  })
})
