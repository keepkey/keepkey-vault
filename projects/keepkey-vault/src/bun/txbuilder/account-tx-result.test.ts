// Audit v9 V9-8: a tx that was accepted and then failed on chain must be read as
// failed, for Tron (out-of-energy reverts) and Solana too, not only Cosmos/XRP.
import { afterEach, expect, test } from 'bun:test'
import { readAccountTxResult, readFailedAccountTxs } from './confirm-account-tx'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const hex = 'a'.repeat(64)
const sig = '5'.repeat(88)
const later = () => Date.now() + 5000
const tron = { id: 'tron', chainFamily: 'tron' } as any
const solana = { id: 'solana', chainFamily: 'solana' } as any
const tronWallet = (body: unknown) => async (method: string, req: any) => {
  expect(method).toBe('gettransactioninfobyid')
  expect(req).toEqual({ value: hex })
  return Response.json(body)
}

test('a Tron contract call that ran out of energy is failed', async () => {
  const result = await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({ id: hex, blockNumber: 70_000_000, receipt: { result: 'OUT_OF_ENERGY', energy_fee: 27_000_000 } }) })
  expect(result).toMatchObject({ failed: true })
  expect((result as any).message).toMatch(new RegExp(`${hex} failed on chain: OUT_OF_ENERGY`))
})

test('a Tron tx the chain marks FAILED is failed even without a receipt result', async () => {
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({ id: hex, blockNumber: 1, result: 'FAILED', receipt: {} }) })).toMatchObject({ failed: true })
})

test('Tron success, and a Tron tx not in a block yet is unknown', async () => {
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({ id: hex, blockNumber: 1, receipt: { result: 'SUCCESS' } }) })).toEqual({ failed: false })
  // A native TRX transfer has no receipt result at all.
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({ id: hex, blockNumber: 1, receipt: { net_usage: 268 } }) })).toEqual({ failed: false })
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({}) })).toBeNull()
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: tronWallet({ id: 'b'.repeat(64), blockNumber: 1, result: 'FAILED' }) })).toBeNull()
})

const solanaRpc = (value: unknown) => {
  globalThis.fetch = (async (url: any, init: any) => {
    expect(String(url)).toBe('https://solana.example')
    const body = JSON.parse(init.body)
    expect(body.method).toBe('getSignatureStatuses')
    expect(body.params).toEqual([[sig], { searchTransactionHistory: true }])
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { value: [value] } })
  }) as unknown as typeof fetch
  return readAccountTxResult(solana, sig, later(), { solanaEndpoint: 'https://solana.example' })
}

test('a Solana tx whose execution erred is failed', async () => {
  const result = await solanaRpc({ slot: 1, confirmations: null, err: { InstructionError: [0, 'Custom'] }, confirmationStatus: 'finalized' })
  expect(result).toMatchObject({ failed: true })
  expect((result as any).message).toMatch(/failed on chain: .*InstructionError/)
})

test('Solana success needs a confirmed status; processed or missing is unknown', async () => {
  expect(await solanaRpc({ slot: 1, err: null, confirmationStatus: 'confirmed' })).toEqual({ failed: false })
  expect(await solanaRpc({ slot: 1, err: { InstructionError: [0, 'Custom'] }, confirmationStatus: 'processed' })).toBeNull()
  expect(await solanaRpc(null)).toBeNull()
})

test('an unreachable endpoint is unknown, never success', async () => {
  globalThis.fetch = (async () => { throw new TypeError('offline') }) as unknown as typeof fetch
  expect(await readAccountTxResult(solana, sig, later(), { solanaEndpoint: 'https://solana.example' })).toBeNull()
  expect(await readAccountTxResult(tron, hex, later(), { tronWallet: async () => { throw new TypeError('offline') } })).toBeNull()
})

test('the tx watch gets only the failed txids, with the reason', async () => {
  const ok = 'b'.repeat(64)
  const failures = await readFailedAccountTxs(tron, [hex, ok, 'c'.repeat(64)], {
    tronWallet: async (_method: string, req: any) => Response.json(
      req.value === hex ? { id: hex, blockNumber: 1, receipt: { result: 'REVERT' } }
        : req.value === ok ? { id: ok, blockNumber: 1, receipt: { result: 'SUCCESS' } } : {}),
  })
  expect([...failures.keys()]).toEqual([hex])
  expect(failures.get(hex)).toMatch(/failed on chain: REVERT/)
})
