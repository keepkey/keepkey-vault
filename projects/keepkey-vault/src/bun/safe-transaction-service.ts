import { utils } from 'ethers'
import type { SafeProposal } from '../shared/safe-multisig'
import { SAFE_QUEUE_API, checkChainId, checkSafeHash, confirmations, pendingRow, queueIdentity, safeHeaders, type PendingQueueTx, type QueueConfirmation } from './safe-queue'

const TRANSACTIONS = SAFE_QUEUE_API + '/multisig-transactions'
const queueError = (response: Response) => new Error(`Safe Queue Service HTTP ${response.status}`)
const CONFIG_URL = 'https://safe-config.safe.global/api/v1/chains/?limit=200'
const missingConfirmation = 'Safe Queue Service did not return this confirmation. Refresh the queue.'
function includesApproval(rows: QueueConfirmation[], owner: string, signature: string) {
  return rows.some(c => c.owner === owner && c.signature?.toLowerCase() === signature.toLowerCase())
}

export interface SafeTransactionQueue {
  pending(chainId: number, safe: string, nonce: string): Promise<unknown[]>
  publish(proposal: SafeProposal, sender: string): Promise<void>
}

/** Discovery and transport only. All transaction and owner checks belong to the caller. */
export class SafeTransactionService implements SafeTransactionQueue {
  private cache?: { at: number; services: Map<number, string> }
  constructor(private request: typeof fetch = fetch, private apiKey?: string) {}
  async services(signal = AbortSignal.timeout(10_000)): Promise<Map<number, string>> {
    if (this.cache && Date.now() - this.cache.at < 3_600_000) return this.cache.services
    const resp = await this.request(CONFIG_URL, { signal, redirect: 'error' })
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
  private async pages(first: string, label: string): Promise<unknown[]> {
    const scope = new URL(first)
    const results: unknown[] = []
    const visited = new Set<string>()
    let url: URL | null = scope
    for (let page = 0; url && page < 20; page++) {
      // Keep pagination within the original resource, including its gateway prefix.
      if (url.origin !== scope.origin || url.pathname !== scope.pathname || url.username || url.password || url.hash)
        throw new Error(`${label} sent a page link outside its service`)
      if (visited.has(url.href)) throw new Error(`${label} repeated a page`)
      visited.add(url.href)
      const resp = await this.request(url.href, { headers: safeHeaders(this.apiKey), redirect: 'error', signal: AbortSignal.timeout(15_000) })
      if (!resp.ok) throw new Error(`${label} HTTP ${resp.status}`)
      const body = await resp.json() as { results?: unknown[]; next?: unknown }
      if (!Array.isArray(body?.results) || (body.next != null && (typeof body.next !== 'string' || !body.next)))
        throw new Error(`Invalid ${label} response`)
      results.push(...body.results)
      url = typeof body.next === 'string' ? new URL(body.next, url) : null
    }
    if (url) throw new Error('Safe queue exceeds the pagination limit. Review it on Safe.')
    return results
  }

  async ownedSafes(chainId: number, owner: string): Promise<string[]> {
    const base = await this.base(chainId)
    const rows = await this.pages(`${base}/api/v2/owners/${utils.getAddress(owner)}/safes/`, 'Safe Transaction Service')
    return [...new Set(rows.map(row => utils.getAddress((row as { address: string }).address)))]
  }

  async message(chainId: number, hash: string, signal: AbortSignal) {
    checkSafeHash(hash)
    // Only send the hash for a supported network. Discovery and lookup share one timeout.
    if (!(await this.services(signal)).has(chainId)) return
    return this.request(`${SAFE_QUEUE_API}/messages/${hash}`, {
      headers: safeHeaders(this.apiKey), redirect: 'error', signal,
    })
  }

  async pending(chainId: number, safe: string, nonce: string): Promise<PendingQueueTx[]> {
    checkChainId(chainId)
    if (!/^\d+$/.test(nonce)) throw new Error('Invalid Safe nonce')
    const address = utils.getAddress(safe), floor = BigInt(nonce)
    const rows = await this.pages(`${TRANSACTIONS}/queue?safes=${address}:${chainId}&nonceOrder=asc&limit=100`, 'Safe Queue Service')
    const pending: PendingQueueTx[] = []
    for (const row of rows) {
      const tx = pendingRow(row, chainId, address, floor)
      if (tx) pending.push(tx)
    }
    return pending
  }

  private queueRequest(path: string, body?: object) {
    return this.request(TRANSACTIONS + path, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: safeHeaders(this.apiKey), redirect: 'error', signal: AbortSignal.timeout(15_000),
    })
  }

  private async lookup(chainId: number, hash: string, safe: string) {
    const response = await this.queueRequest('/' + hash)
    if (response.status === 404) return null
    if (!response.ok) throw queueError(response)
    const { row, executed } = queueIdentity(await response.json(), chainId, safe, hash)
    if (executed) throw new Error('This Safe transaction has already been executed')
    return confirmations(row.confirmations)
  }

  async confirm(chainId: number, hash: string, signature: string, requested: { safe: string; owner: string }) {
    checkChainId(chainId)
    checkSafeHash(hash)
    const safe = utils.getAddress(requested.safe), owner = utils.getAddress(requested.owner)
    const response = await this.queueRequest(`/${hash}/signatures`, { signatures: [signature] })
    if (response.status === 409) {
      const saved = await this.lookup(chainId, hash, safe)
      if (saved && includesApproval(saved, owner, signature)) return
    }
    if (!response.ok) throw queueError(response)
    const added = confirmations(await response.json())
    if (!includesApproval(added, owner, signature)) throw new Error(missingConfirmation)
  }

  async publish(p: SafeProposal, sender: string) {
    const signer = utils.getAddress(sender)
    const signature = p.signatures[signer]
    if (!signature) throw new Error('Approve this proposal with the connected KeepKey before sharing it')
    checkChainId(p.chainId)
    checkSafeHash(p.hash)
    const safe = utils.getAddress(p.safe)
    let existing = await this.lookup(p.chainId, p.hash, safe)
    if (existing === null) {
      const response = await this.queueRequest('', {
        ...p.transaction, safe, chainId: p.chainId, signatures: [signature], originName: 'KeepKey Vault',
      })
      if (response.ok) {
        const { row, executed } = queueIdentity(await response.json(), p.chainId, safe, p.hash)
        if (executed) throw new Error('This Safe transaction has already been executed')
        // Vault shares as a direct owner. Safe stores a direct owner's proposal signature.
        if (!includesApproval(confirmations(row.confirmations), signer, signature)) throw new Error(missingConfirmation)
        return
      }
      // Another owner can publish between the GET and POST. Never blindly retry a write.
      if (response.status !== 409) throw queueError(response)
      existing = await this.lookup(p.chainId, p.hash, safe)
      if (!existing) throw queueError(response)
    }
    const prior = existing.find(c => c.owner === signer)
    if (prior?.signature?.toLowerCase() === signature.toLowerCase()) return
    if (prior) throw new Error('This owner already confirmed with a different signature. Refresh the queue.')
    return this.confirm(p.chainId, p.hash, signature, { safe, owner: signer })
  }
}

export const safeTransactionService = new SafeTransactionService(fetch, process.env.SAFE_TRANSACTION_SERVICE_API_KEY)
