import type { ChainDef } from '../../shared/chains'
import { COSMOS_REST } from './cosmos-spendable'

export type AccountTxResult = { failed: false } | { failed: true; message: string }
export type AccountTxReadDeps = {
  /** Tron full-node call (Pioneer's keyed node, TronGrid fallback). */
  tronWallet?: (method: string, body: unknown) => Promise<Response>
  solanaEndpoint?: string
}

const HEX_TXID = /^[a-fA-F0-9]{64}$/
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/
const failed = (txid: string, detail: string): AccountTxResult =>
  ({ failed: true, message: `Transaction ${txid} failed on chain${detail}. The fee may have been charged.` })

/** One read of the included result of a Cosmos, XRP, Tron or Solana tx: null
 * while no endpoint has it in a block (or none answers). Reads only, never
 * broadcasts. */
export async function readAccountTxResult(
  chain: Pick<ChainDef, 'id' | 'chainFamily'>,
  txid: string,
  deadline: number,
  deps: AccountTxReadDeps = {},
): Promise<AccountTxResult | null> {
  const timeout = () => AbortSignal.timeout(Math.max(1, Math.min(4000, deadline - Date.now())))
  if (chain.chainFamily === 'tron') {
    if (!deps.tronWallet || !HEX_TXID.test(txid) || deadline <= Date.now()) return null
    let info: any
    try {
      const response = await deps.tronWallet('gettransactioninfobyid', { value: txid })
      if (!response.ok) return null
      info = await response.json()
    } catch { return null }
    if (typeof info?.id !== 'string' || info.id.toLowerCase() !== txid.toLowerCase() || !(Number(info.blockNumber) > 0)) return null
    // Contract calls carry receipt.result (OUT_OF_ENERGY, REVERT, …); a plain
    // TRX transfer has none, and a failed one is marked result: FAILED.
    const receipt = info.receipt?.result
    if (info.result === 'FAILED' || (receipt !== undefined && receipt !== 'SUCCESS')) return failed(txid, `: ${receipt ?? 'FAILED'}`)
    return { failed: false }
  }
  if (chain.chainFamily === 'solana') {
    if (!deps.solanaEndpoint || !SOLANA_SIGNATURE.test(txid) || deadline <= Date.now()) return null
    let status: any
    try {
      const response = await fetch(deps.solanaEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignatureStatuses', params: [[txid], { searchTransactionHistory: true }] }),
        cache: 'no-store', signal: timeout(),
      })
      if (!response.ok) return null
      status = (await response.json() as any)?.result?.value?.[0]
    } catch { return null }
    if (status?.confirmationStatus !== 'confirmed' && status?.confirmationStatus !== 'finalized') return null
    if (status.err != null) return failed(txid, `: ${JSON.stringify(status.err)}`)
    return { failed: false }
  }
  if (chain.chainFamily !== 'cosmos' && chain.chainFamily !== 'xrp') return null
  if (!HEX_TXID.test(txid)) return null
  const endpoints = chain.chainFamily === 'cosmos' ? COSMOS_REST[chain.id] ?? []
    : ['https://s1.ripple.com:51234', 'https://s2.ripple.com:51234']
  for (const endpoint of endpoints) {
    if (deadline - Date.now() <= 0) break
    let body: any
    try {
      const response = await fetch(chain.chainFamily === 'cosmos'
        ? `${endpoint}/cosmos/tx/v1beta1/txs/${txid}` : endpoint, {
        ...(chain.chainFamily === 'xrp' ? { method: 'POST', body: JSON.stringify({ method: 'tx', params: [{ transaction: txid, binary: false }] }) } : {}),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        cache: 'no-store', signal: timeout(),
      })
      if (!response.ok) continue
      body = await response.json()
    } catch { continue }
    if (chain.chainFamily === 'cosmos') {
      const tx = body?.tx_response
      if (typeof tx?.txhash !== 'string' || tx.txhash.toLowerCase() !== txid.toLowerCase() || !/^[1-9]\d*$/.test(String(tx.height))) continue
      if (!/^\d+$/.test(String(tx.code))) continue
      if (Number(tx.code) !== 0) return failed(txid, ` (code ${tx.code}): ${tx.raw_log || tx.codespace || 'execution rejected'}`)
      return { failed: false }
    }
    const tx = body?.result
    if (tx?.validated !== true || typeof tx.hash !== 'string' || tx.hash.toLowerCase() !== txid.toLowerCase()) continue
    const result = tx.meta?.TransactionResult
    if (typeof result !== 'string') continue
    if (result !== 'tesSUCCESS') return failed(txid, `: ${result}`)
    return { failed: false }
  }
  return null
}

/** The txids the chain reports as failed (txid → message). Successful and
 * still-unknown txs are left out; the tx watch reads again on its next scan. */
export async function readFailedAccountTxs(
  chain: Pick<ChainDef, 'id' | 'chainFamily'>,
  txids: string[],
  deps: AccountTxReadDeps,
  timeoutMs = 8000,
): Promise<Map<string, string>> {
  const deadline = Date.now() + timeoutMs
  const failures = new Map<string, string>()
  await Promise.all([...new Set(txids)].slice(0, 20).map(async txid => {
    const result = await readAccountTxResult(chain, txid, deadline, deps)
    if (result?.failed) failures.set(txid, result.message)
  }))
  return failures
}

/** Broadcast acceptance is not execution success. Read the included result
 * before returning a completed send. Never broadcast again while checking. */
export async function confirmAccountTx(
  chain: Pick<ChainDef, 'id' | 'chainFamily'>,
  txid: string,
  options: { attempts?: number; delayMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  if (chain.chainFamily !== 'cosmos' && chain.chainFamily !== 'xrp') return
  if (!HEX_TXID.test(txid)) throw new Error('Broadcast returned an invalid transaction hash')
  const deadline = Date.now() + (options.timeoutMs ?? 20000)
  for (let attempt = 0; attempt < (options.attempts ?? 12); attempt++) {
    const result = await readAccountTxResult(chain, txid, deadline)
    if (result?.failed) throw new Error(result.message)
    if (result) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    if (attempt + 1 < (options.attempts ?? 12)) await new Promise(resolve => setTimeout(resolve, Math.min(options.delayMs ?? 1500, remaining)))
  }
  throw new Error(`Transaction ${txid} was submitted; confirmation is unknown. Check the explorer before sending again.`)
}
