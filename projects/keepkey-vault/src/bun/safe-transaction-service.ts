import { utils } from 'ethers'
import type { SafeProposal } from '../shared/safe-multisig'

const CONFIG_URL = 'https://safe-config.safe.global/api/v1/chains/?limit=200'
/**
 * Proposals, confirmations and messages, for every chain at one address. Safe
 * removes the same endpoints from the per-chain Transaction Service on
 * 19 January 2027; owner discovery stays there.
 */
export const SAFE_QUEUE_URL = 'https://api.safe.global/queue'
const ZERO_ADDRESS = '0x' + '0'.repeat(40)

/** A queue row under the names the callers verify. The service leaves out
 *  `isExecuted` and answers null for an address that is not set. */
function queueRow(row: any): any {
  if (!row || typeof row !== 'object') return row
  return { ...row, to: row.to ?? ZERO_ADDRESS, gasToken: row.gasToken ?? ZERO_ADDRESS, refundReceiver: row.refundReceiver ?? ZERO_ADDRESS,
    isExecuted: row.txHash !== null, submissionDate: row.created ?? null }
}
export interface SafeTransactionQueue {
  pending(chainId: number, safe: string, nonce: string): Promise<unknown[]>
  publish(proposal: SafeProposal, sender: string): Promise<void>
}

/** Discovery and transport only. All transaction and owner checks belong to the caller. */
export class SafeTransactionService implements SafeTransactionQueue {
  private cache?: { at: number; services: Map<number, string> }
  constructor(private request: typeof fetch = fetch, private apiKey?: string) {}
  async services(): Promise<Map<number, string>> {
    if (this.cache && Date.now() - this.cache.at < 3_600_000) return this.cache.services
    const resp = await this.request(CONFIG_URL, { signal: AbortSignal.timeout(10_000) })
    if (!resp.ok) throw new Error(`Safe chain config HTTP ${resp.status}`)
    const body = await resp.json() as any
    if (!Array.isArray(body.results) || body.next) throw new Error('Incomplete Safe chain configuration')
    const services = new Map<number, string>()
    for (const c of body.results) {
      if (typeof c.transactionService === 'string' && /^https:\/\//.test(c.transactionService))
        services.set(Number(c.chainId), c.transactionService.replace(/\/+$/, ''))
    }
    this.cache = { at: Date.now(), services }
    return services
  }
  private async base(chainId: number) {
    const base = (await this.services()).get(chainId)
    if (!base) throw new Error(`Safe does not support chain ${chainId}`)
    return base
  }
  private headers() {
    return { 'Content-Type': 'application/json', ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}) }
  }
  private async all(base: string, path: string): Promise<any[]> {
    const results: any[] = []
    let url: string | null = `${base}/api${path}`
    const visited = new Set<string>()
    for (let page = 0; url && page < 20; page++) {
      // Keep both credentials and requests inside the configured service's exact path.
      if (!new URL(url).href.startsWith(`${base}/api/`) || new URL(url).origin !== new URL(base).origin)
        throw new Error('Safe sent a page link outside its service')
      if (visited.has(url)) throw new Error('Safe repeated a page')
      visited.add(url)
      const resp = await this.request(url, { headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(15_000) })
      if (!resp.ok) throw new Error(`Safe HTTP ${resp.status}`)
      const body = await resp.json() as any
      if (!Array.isArray(body.results) || (body.next != null && typeof body.next !== 'string'))
        throw new Error('Invalid Safe response')
      results.push(...body.results)
      url = body.next ?? null
    }
    if (url) throw new Error('Safe queue exceeds the pagination limit; review it on Safe')
    return results
  }
  private post(path: string, body: object) {
    return this.request(`${SAFE_QUEUE_URL}/api${path}`, {
      method: 'POST', headers: this.headers(), body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
  }
  private async failed(resp: Response) {
    return new Error(`Safe Queue Service HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`)
  }
  async confirm(hash: string, signature: string) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Invalid Safe transaction hash')
    const resp = await this.post(`/v1/multisig-transactions/${hash}/signatures`, { signatures: [signature] })
    // 409: this owner's confirmation is already there.
    if (!resp.ok && resp.status !== 409) throw await this.failed(resp)
  }
  async pending(chainId: number, safe: string, nonce: string) {
    if (!/^\d+$/.test(nonce)) throw new Error('Invalid Safe nonce')
    const rows = await this.all(SAFE_QUEUE_URL, `/v1/multisig-transactions/queue?safes=${utils.getAddress(safe)}:${chainId}&nonceOrder=asc&limit=20`)
    // The service filters by the nonce it knows, which can be behind the chain's.
    return rows.filter(row => !/^\d+$/.test(String(row?.nonce)) || BigInt(row.nonce) >= BigInt(nonce)).map(queueRow)
  }
  async ownedSafes(chainId: number, owner: string): Promise<string[]> {
    const rows = await this.all(await this.base(chainId), `/v2/owners/${utils.getAddress(owner)}/safes/`)
    return [...new Set(rows.map(row => utils.getAddress(row.address)))]
  }
  async publish(p: SafeProposal, sender: string) {
    const signer = utils.getAddress(sender)
    const signature = p.signatures[signer]
    if (!signature) throw new Error('Approve this proposal with the connected KeepKey before sharing it')
    const existing = await this.request(`${SAFE_QUEUE_URL}/api/v1/multisig-transactions/${p.hash}`, {
      headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
    if (existing.ok) return this.confirm(p.hash, signature)
    if (existing.status !== 404) throw await this.failed(existing)
    // The service computes the hash itself: a different one makes the signature invalid (422).
    const { data, ...transaction } = p.transaction
    const created = await this.post('/v1/multisig-transactions', {
      ...transaction, data: data === '0x' ? null : data, chainId: p.chainId, safe: utils.getAddress(p.safe),
      signatures: [signature], originName: 'KeepKey Vault',
    })
    // 409: another owner proposed it since the lookup.
    if (created.status === 409) return this.confirm(p.hash, signature)
    if (!created.ok) throw await this.failed(created)
  }
}

export const safeTransactionService = new SafeTransactionService(fetch, process.env.SAFE_TRANSACTION_SERVICE_API_KEY)
