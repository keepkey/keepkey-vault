import { BigNumber, utils } from 'ethers'
import { randomUUID } from 'node:crypto'
import { evmAddressPath } from '../shared/chains'
import { SAFE_CREATE, SAFE_PROXY_CODE_HASHES, SAFE_SINGLETONS } from '../shared/safe-deployments'
import { safeContract } from '../shared/safe-tx'
import { safeTxHash, safeTypedData } from './safe-core'
import type { SafeTransactionQueue } from './safe-transaction-service'
import {
  SAFE_CHAIN_ID,
  SAFE_USDC,
  type SafeAccount,
  type SafeContext,
  type SafeCreateParams,
  type SafeProposal,
  type SafeTransaction,
  type SafeTransfer,
  type SafeTxReview,
  type SafeSyncResult,
  type SafeDiscoveryResult,
} from '../shared/safe-multisig'

const ZERO = '0x0000000000000000000000000000000000000000'
// ponytail: Vaults accept SafeL2 1.4.1/1.5.0 only; both sign with the chainId domain, so one version string serves.
const DOMAIN_VERSION = '1.4.1'
export const SAFE_ABI = new utils.Interface([
  'function setup(address[],uint256,address,bytes,address,address,uint256,address)',
  'function VERSION() view returns (string)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function masterCopy() view returns (address)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
])
export const FACTORY_ABI = new utils.Interface([
  'function proxyCreationCode() view returns (bytes)',
  'function createProxyWithNonce(address,bytes,uint256) returns (address)',
])
const TOKEN_ABI = new utils.Interface([
  'function transfer(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
])
function txArgs(t: SafeTransaction) {
  return [
    t.to,
    t.value,
    t.data,
    t.operation,
    t.safeTxGas,
    t.baseGas,
    t.gasPrice,
    t.gasToken,
    t.refundReceiver,
    t.nonce,
  ]
}
function address(v: unknown): string {
  if (typeof v !== 'string') throw new Error('Enter a valid Ethereum address')
  const a = utils.getAddress(v.trim())
  if (a === ZERO || a.toLowerCase() === '0x0000000000000000000000000000000000000001')
    throw new Error('Zero and sentinel addresses are not allowed')
  return a
}
function uint(v: unknown): string {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,77})$/.test(v) || BigInt(v) >= 2n ** 256n)
    throw new Error('Invalid uint256 value')
  return v
}
function label(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 60)
    throw new Error('Enter a Safe name (up to 60 characters)')
  return v.trim()
}
function same(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase()
}
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}
function exactKeys(v: any, keys: string[]) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join() !== keys.sort().join())
    throw new Error('Unsupported proposal fields')
}
/** Derive the review exclusively from signed calldata, never from imported labels. */
export function describeSafeTransfer(t: SafeTransaction): SafeTransfer {
  if (
    t.operation !== 0 ||
    t.safeTxGas !== '0' ||
    t.baseGas !== '0' ||
    t.gasPrice !== '0' ||
    t.gasToken !== ZERO ||
    t.refundReceiver !== ZERO
  ) {
    throw new Error('This release supports CALL transfers without Safe gas refunds only')
  }
  if (t.data === '0x' && BigInt(t.value) > 0n)
    return { asset: 'ETH', recipient: address(t.to), amount: utils.formatEther(t.value) }
  if (same(t.to, SAFE_USDC) && t.value === '0') {
    const [recipient, amount] = TOKEN_ABI.decodeFunctionData('transfer', t.data)
    if (
      TOKEN_ABI.encodeFunctionData('transfer', [recipient, amount]).toLowerCase() !== t.data.toLowerCase() ||
      amount.isZero()
    )
      throw new Error('Noncanonical token transfer')
    return { asset: 'USDC', recipient: address(recipient), amount: utils.formatUnits(amount, 6) }
  }
  throw new Error('Unsupported Safe transaction: only ETH and native Base USDC transfers are supported')
}
export function validateSafeProposal(input: unknown): SafeProposal {
  const p = clone(input) as SafeProposal
  exactKeys(p, [
    'format',
    'chainId',
    'safe',
    'hash',
    'transaction',
    'signatures',
    ...(p?.executionTx ? ['executionTx'] : []),
  ])
  if (p.format !== 'keepkey-safe-v1' || p.chainId !== SAFE_CHAIN_ID)
    throw new Error('Proposal must be a Base Safe proposal')
  p.safe = address(p.safe)
  exactKeys(p.transaction, [
    'to',
    'value',
    'data',
    'operation',
    'safeTxGas',
    'baseGas',
    'gasPrice',
    'gasToken',
    'refundReceiver',
    'nonce',
  ])
  const t = p.transaction
  t.to = address(t.to)
  for (const field of ['value', 'safeTxGas', 'baseGas', 'gasPrice', 'nonce'] as const)
    t[field] = uint(t[field])
  if (typeof t.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(t.data) || t.data.length > 1024)
    throw new Error('Invalid calldata')
  describeSafeTransfer(t)
  const hash = safeTxHash(SAFE_CHAIN_ID, p.safe, DOMAIN_VERSION, t)
  if (p.hash !== hash) throw new Error('Proposal hash does not match its transaction')
  if (
    !p.signatures ||
    typeof p.signatures !== 'object' ||
    Array.isArray(p.signatures) ||
    Object.keys(p.signatures).length > 20
  )
    throw new Error('Invalid signatures')
  const signatures: Record<string, string> = {}
  for (const [owner, sig] of Object.entries(p.signatures)) {
    const signer = address(owner)
    if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(sig))
      throw new Error('Expected a 65-byte EIP-712 signature')
    const v = parseInt(sig.slice(-2), 16)
    const ecdsa = v === 31 || v === 32 ? sig.slice(0, -2) + (v - 4).toString(16) : sig
    const parsed = utils.splitSignature(ecdsa)
    if (
      ![27, 28, 31, 32].includes(v) ||
      BigInt(parsed.s) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n
    )
      throw new Error('Noncanonical signature')
    const digest = v === 31 || v === 32 ? utils.hashMessage(utils.arrayify(hash)) : hash
    if (!same(utils.recoverAddress(digest, ecdsa), signer) || signatures[signer])
      throw new Error('Invalid or duplicate owner signature')
    signatures[signer] = sig
  }
  p.signatures = signatures
  // Execution status is local receipt data, never trusted from an imported file.
  delete p.executionTx
  return p
}
export interface SafeSession {
  key: string
  scope: string
  owner: string
  sessionOnly: boolean
  nestedClearSign: boolean
}
interface SafeStore {
  accounts: SafeAccount[]
  proposals: SafeProposal[]
}
interface SafeDeps {
  session: () => Promise<SafeSession>
  currentKey: () => string
  rpc: (method: string, params: any[]) => Promise<any>
  read: (scope: string) => string | null | undefined
  write: (scope: string, value: string) => void
  now?: () => number
  changed?: (session: SafeSession, accounts: SafeAccount[]) => void
  assertDestination?: (networkId: string, address: string, assetCaip: string) => void | Promise<void>
  queue?: SafeTransactionQueue
  registeredAccounts?: () => SafeAccount[]
  discover?: (owner: string) => Promise<string[]>
}
export async function inspectBaseSafe(
  rpc: (method: string, params: any[]) => Promise<any>,
  input: string,
  name: string
): Promise<SafeAccount> {
  const a = address(input)
  name = label(name)
  if (Number(await rpc('eth_chainId', [])) !== SAFE_CHAIN_ID) throw new Error('RPC is not on Base')
  const block = await rpc('eth_blockNumber', [])
  if (typeof block !== 'string' || !/^0x[0-9a-f]+$/i.test(block)) throw new Error('Invalid Base block number')
  const proxyHash = utils.keccak256(await rpc('eth_getCode', [a, block]))
  const proxyVersion = SAFE_PROXY_CODE_HASHES[proxyHash]
  if (proxyVersion !== '1.4.1' && proxyVersion !== '1.5.0')
    throw new Error('Unsupported Safe proxy bytecode on Base')
  const call = async (to: string, abi: utils.Interface, fn: string, args: any[] = []) =>
    abi.decodeFunctionResult(
      fn,
      await rpc('eth_call', [{ to, data: abi.encodeFunctionData(fn, args) }, block])
    )
  const [implementation] = await call(a, SAFE_ABI, 'masterCopy')
  // The pinned SafeL2 singleton of the same version as the proxy.
  const pinned = SAFE_SINGLETONS.find(c => same(c.address, implementation) && c.version === proxyVersion && c.chains.includes(SAFE_CHAIN_ID))
  const expected = pinned && safeContract(SAFE_CHAIN_ID, pinned.address)?.kind === 'singleton-l2'
    ? { version: proxyVersion as '1.4.1' | '1.5.0', hash: pinned.codeHash } // narrowed by the throw above
    : undefined
  if (!expected) throw new Error('Unsupported Safe implementation (requires pinned SafeL2 v1.4.1 or v1.5.0)')
  if (utils.keccak256(await rpc('eth_getCode', [implementation, block])) !== expected.hash)
    throw new Error('Safe implementation bytecode verification failed')
  const [[version], [owners], [threshold], [nonce], eth, [usdc]] = await Promise.all([
    call(a, SAFE_ABI, 'VERSION'),
    call(a, SAFE_ABI, 'getOwners'),
    call(a, SAFE_ABI, 'getThreshold'),
    call(a, SAFE_ABI, 'nonce'),
    rpc('eth_getBalance', [a, block]),
    call(SAFE_USDC, TOKEN_ABI, 'balanceOf', [a]),
  ])
  if (
    version !== expected.version ||
    !owners.length ||
    owners.length > 20 ||
    threshold.lt(1) ||
    threshold.gt(owners.length)
  )
    throw new Error('Unsupported Safe configuration')
  const normalizedOwners = owners.map(address)
  if (new Set(normalizedOwners.map((v: string) => v.toLowerCase())).size !== owners.length)
    throw new Error('Invalid duplicate Safe owners')
  return {
    address: a,
    name,
    owners: normalizedOwners,
    threshold: threshold.toNumber(),
    nonce: nonce.toString(),
    deployed: true,
    safeVersion: expected.version,
    balanceEth: utils.formatEther(eth),
    balanceUsdc: utils.formatUnits(usdc, 6),
  }
}
export class SafeMultisigService {
  private state?: { session: SafeSession; store: SafeStore }
  private discovery?: { key: string; at: number; pending: boolean; task: Promise<SafeDiscoveryResult> }
  private reviews = new Map<
    string,
    { session: string; review: SafeTxReview; busy?: boolean; txid?: string }
  >()
  private now: () => number
  constructor(private deps: SafeDeps) {
    this.now = deps.now || Date.now
  }
  clear() {
    this.state = undefined
    this.reviews.clear()
    this.discovery = undefined
  }
  private assert(s: SafeSession) {
    if (this.deps.currentKey() !== s.key) throw new Error('Wallet changed. Reopen Multisig and review again.')
  }
  private readStore(s: SafeSession): SafeStore {
    const raw = s.sessionOnly ? null : this.deps.read(s.scope)
    if (!raw) return { accounts: [], proposals: [] }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed.accounts) || !Array.isArray(parsed.proposals)) throw new Error('Invalid saved Safe data')
    return { accounts: parsed.accounts, proposals: parsed.proposals }
  }
  private async open() {
    const s = await this.deps.session()
    this.assert(s)
    if (this.state?.session.key !== s.key) {
      this.reviews.clear()
      this.state = { session: s, store: this.readStore(s) }
    }
    const store = this.state.store
    if (this.mergeRegistered(s, store)) this.save(s, store)
    return { s, store }
  }
  private mergeRegistered(s: SafeSession, store: SafeStore) {
    let restored = false
    for (const saved of this.deps.registeredAccounts?.() || []) {
      const old = store.accounts.find(a => same(a.address, saved.address))
      if (!old && !saved.owners.some(o => same(o, s.owner))) continue
      const next: SafeAccount = old ? {
        ...old, ...saved, nonce: old.nonce, balanceEth: old.balanceEth, balanceUsdc: old.balanceUsdc,
        configurationChanged: saved.configurationChanged || (old.reviewedAt === saved.reviewedAt && old.configurationChanged) || undefined,
        reviewedConfiguration: old.reviewedAt === saved.reviewedAt
          ? old.reviewedConfiguration || saved.reviewedConfiguration : saved.reviewedConfiguration,
      } : clone(saved)
      if (JSON.stringify(old) !== JSON.stringify(next)) { this.upsert(store, next); restored = true }
    }
    return restored
  }
  private save(s: SafeSession, store: SafeStore) {
    this.assert(s)
    if (!s.sessionOnly) this.deps.write(s.scope, JSON.stringify(store))
    this.deps.changed?.(s, clone(store.accounts))
  }
  private async rpc(s: SafeSession, method: string, params: any[]) {
    this.assert(s)
    const result = await this.deps.rpc(method, params)
    this.assert(s)
    return result
  }
  private async call(
    s: SafeSession,
    to: string,
    abi: utils.Interface,
    fn: string,
    args: any[] = [],
    block = 'latest'
  ) {
    const result = await this.rpc(s, 'eth_call', [{ to, data: abi.encodeFunctionData(fn, args) }, block])
    return abi.decodeFunctionResult(fn, result)
  }
  private async verifyDeployments(s: SafeSession, block = 'latest') {
    if (Number(await this.rpc(s, 'eth_chainId', [])) !== SAFE_CHAIN_ID) throw new Error('RPC is not on Base')
    await Promise.all(
      [SAFE_CREATE.factory, SAFE_CREATE.singleton, SAFE_CREATE.fallbackHandler].map(async ({ address: a, codeHash }) => {
        if (utils.keccak256(await this.rpc(s, 'eth_getCode', [a, block])) !== codeHash)
          throw new Error('Safe deployment bytecode verification failed')
      })
    )
  }
  private async inspect(s: SafeSession, a: string, name: string): Promise<SafeAccount> {
    return inspectBaseSafe((method, params) => this.rpc(s, method, params), a, name)
  }
  private upsert(store: SafeStore, a: SafeAccount) {
    const i = store.accounts.findIndex((v) => same(v.address, a.address))
    if (i >= 0) store.accounts[i] = a
    else {
      if (store.accounts.length >= 50) throw new Error('Maximum of 50 saved Safes')
      store.accounts.push(a)
    }
  }
  /** Display a verified current owner's local data without opening a signing
   * session, changing the live store, restoring accounts to disk or doing I/O
   * on the device. Actions and pre-sign checks always go through open(). */
  listSaved(s: SafeSession): SafeContext {
    this.assert(s)
    const current = this.state?.session
    const store = current?.key === s.key && current.scope === s.scope && current.sessionOnly === s.sessionOnly && same(current.owner, s.owner)
      ? clone(this.state!.store) : this.readStore(s)
    this.mergeRegistered(s, store)
    this.assert(s)
    return this.context(s, store)
  }
  async list(): Promise<SafeContext> {
    const { s, store } = await this.open()
    return this.context(s, store)
  }
  private context(s: SafeSession, store: SafeStore): SafeContext {
    const accounts = store.accounts.filter(account => account.owners.some(owner => same(owner, s.owner)))
    const owned = new Set(accounts.map(account => account.address.toLowerCase()))
    return clone({
      owner: s.owner,
      session: s.key,
      sessionOnly: s.sessionOnly,
      nestedClearSign: s.nestedClearSign,
      ...store,
      accounts,
      proposals: store.proposals.filter(proposal => owned.has(proposal.safe.toLowerCase())),
    })
  }
  /** Owner-index discovery is a hint; pinned on-chain code and current ownership are authoritative. */
  async discover(params: { force?: boolean } = {}): Promise<SafeDiscoveryResult> {
    const { s, store } = await this.open()
    const cached = this.discovery
    if (cached?.key === s.key && (cached.pending || !params.force && this.now() - cached.at < 60_000)) {
      const result = await cached.task
      this.assert(s)
      return clone(result)
    }
    const entry = { key: s.key, at: this.now(), pending: true, task: undefined as unknown as Promise<SafeDiscoveryResult> }
    entry.task = (async () => {
      const result: SafeDiscoveryResult = { session: s.key, owner: s.owner, discovered: 0, issues: [] }
      try {
        if (!this.deps.discover) throw new Error('Safe discovery is unavailable')
        const found = [...new Set((await this.deps.discover(s.owner)).map(address))]
        this.assert(s)
        if (found.length > 50) result.serviceError = 'More than 50 Safes found. Import additional addresses explicitly.'
        for (const candidate of found.slice(0, 50)) {
          try {
            const old = store.accounts.find(a => same(a.address, candidate))
            const fresh = await this.inspect(s, candidate, old?.name || 'Base Safe')
            if (old) this.preserveReview(fresh, old)
            else fresh.configurationChanged = true
            if (!fresh.owners.some(o => same(o, s.owner))) {
              if (old) { this.upsert(store, fresh); this.save(s, store) }
              throw new Error('Connected wallet is not a current Safe owner')
            }
            this.upsert(store, fresh)
            this.save(s, store)
            result.discovered++
          } catch (e) {
            this.assert(s)
            result.issues.push({ address: candidate, reason: e instanceof Error ? e.message : 'Safe verification failed' })
          }
        }
      } catch (e) {
        this.assert(s)
        result.serviceError = e instanceof Error ? e.message : 'Safe discovery is unavailable'
      }
      this.assert(s)
      return result
    })().finally(() => { entry.pending = false })
    this.discovery = entry
    const result = await entry.task
    this.assert(s)
    return clone(result)
  }
  async inspectAccount(params: { address: string; name: string }) {
    const { s } = await this.open()
    return this.inspect(s, params.address, label(params.name))
  }
  async verifyRecipient(params: { address: string; owners: string[]; threshold: number }) {
    const { s } = await this.open()
    const fresh = await this.inspect(s, params.address, 'Destination vault')
    this.assertConfiguration(fresh, params.owners, params.threshold)
  }
  private assertConfiguration(a: SafeAccount, owners: string[], threshold: number) {
    if (
      !Array.isArray(owners) ||
      owners.length !== a.owners.length ||
      threshold !== a.threshold ||
      [...owners]
        .map((v) => address(v).toLowerCase())
        .sort()
        .join() !==
        a.owners
          .map((v) => v.toLowerCase())
          .sort()
          .join()
    ) {
      throw new Error(
        'Vault owners or threshold changed. Review and confirm its configuration again before funding.'
      )
    }
  }
  async importAccount(params: {
    address: string
    name: string
    expectedOwners: string[]
    expectedThreshold: number
  }) {
    const { s, store } = await this.open()
    const account = await this.inspect(s, params.address, label(params.name))
    this.assertConfiguration(account, params.expectedOwners, params.expectedThreshold)
    const previous = store.accounts.find((a) => same(a.address, account.address))
    account.reviewedAt = Math.max(this.now(), (previous?.reviewedAt || 0) + 1)
    account.reviewedConfiguration = { owners: [...account.owners], threshold: account.threshold }
    this.upsert(store, account)
    this.save(s, store)
    return clone(account)
  }
  async refresh(params: { address: string }) {
    const { s, store } = await this.open()
    const old = store.accounts.find((a) => same(a.address, params.address))
    if (!old) throw new Error('Safe is not saved in this wallet')
    if (!old.deployed && (await this.rpc(s, 'eth_getCode', [old.address, 'latest'])) === '0x')
      return clone(old)
    const fresh = await this.inspect(s, old.address, old.name)
    this.preserveReview(fresh, old)
    this.upsert(store, fresh)
    this.save(s, store)
    return clone(fresh)
  }
  private preserveReview(fresh: SafeAccount, old: SafeAccount) {
    fresh.deploymentTx = old.deploymentTx
    fresh.reviewedAt = old.reviewedAt
    fresh.reviewedConfiguration = old.reviewedConfiguration || { owners: [...old.owners], threshold: old.threshold }
    try {
      this.assertConfiguration(fresh, fresh.reviewedConfiguration.owners, fresh.reviewedConfiguration.threshold)
    } catch {
      fresh.configurationChanged = true
    }
    if (old.configurationChanged) fresh.configurationChanged = true
  }
  /** Observe chain state automatically; accepting a changed configuration stays explicit. */
  async sync(params: { address: string }): Promise<SafeSyncResult> {
    const { s, store } = await this.open()
    const old = store.accounts.find(a => same(a.address, params.address))
    if (!old) throw new Error('Safe is not saved in this wallet')
    // A removed owner may refresh their saved record once, so membership is retired locally.
    const a = await this.refresh(params)
    this.assert(s)
    const result: SafeSyncResult = { address: a.address, checkedAt: this.now(), pending: 0, imported: 0, issues: [] }
    if (!a.deployed || !a.owners.some(o => same(o, s.owner))) return result
    try {
      if (!this.deps.queue) throw new Error('Safe Transaction Service is unavailable')
      const rows = await this.deps.queue.pending(SAFE_CHAIN_ID, a.address, a.nonce)
      this.assert(s)
      result.pending = rows.length
      for (const raw of rows) {
        const row = raw as any
        const hash = typeof row?.safeTxHash === 'string' ? row.safeTxHash : undefined
        const nonce = row?.nonce == null ? undefined : String(row.nonce)
        try {
          if (!row || !same(address(row.safe), a.address) || row.isExecuted !== false)
            throw new Error('Queue entry belongs to another Safe or is already executed')
          const transaction: SafeTransaction = {
            to: row.to, value: String(row.value), data: row.data ?? '0x', operation: row.operation,
            safeTxGas: String(row.safeTxGas), baseGas: String(row.baseGas), gasPrice: String(row.gasPrice),
            gasToken: row.gasToken, refundReceiver: row.refundReceiver, nonce: String(row.nonce),
          }
          const input = validateSafeProposal({ format: 'keepkey-safe-v1', chainId: SAFE_CHAIN_ID,
            safe: a.address, hash, transaction, signatures: {} })
          if (!Array.isArray(row.confirmations)) throw new Error('Invalid confirmation list')
          for (const confirmation of row.confirmations) {
            try {
              const validated = validateSafeProposal({ ...input, signatures: { [confirmation.owner]: confirmation.signature } })
              const signer = Object.keys(validated.signatures)[0]!
              if (!a.owners.some(o => same(o, signer))) throw new Error('Confirmation is not from a current owner')
              Object.assign(input.signatures, validated.signatures)
            } catch {
              result.issues.push({ hash, nonce, reason: 'An unsupported or invalid owner confirmation was excluded' })
            }
          }
          const { p } = await this.checkProposal(s, store, input, true)
          this.storeProposal(s, store, p)
          result.imported++
        } catch (e) {
          this.assert(s)
          result.issues.push({ hash, nonce, reason: e instanceof Error ? e.message : 'Unsupported queue entry' })
        }
      }
    } catch (e) {
      this.assert(s)
      result.serviceError = e instanceof Error ? e.message : 'Safe Transaction Service is unavailable'
    }
    this.assert(s)
    return result
  }
  async publish(params: { hash: string }) {
    const { s, store } = await this.open()
    const old = store.proposals.find(p => p.hash === params.hash)
    if (!old) throw new Error('Proposal not found')
    const { p, a } = await this.checkProposal(s, store, old)
    if (!a.owners.some(o => same(o, s.owner)) || !p.signatures[address(s.owner)])
      throw new Error('Approve this proposal with the connected KeepKey before sharing it')
    if (!this.deps.queue) throw new Error('Safe Transaction Service is unavailable')
    this.assert(s)
    await this.deps.queue.publish(p, s.owner)
    this.assert(s)
    return { hash: p.hash }
  }
  private async review(
    s: SafeSession,
    kind: 'create' | 'execute',
    safe: SafeAccount,
    to: string,
    data: string,
    extras: Partial<SafeTxReview> = {}
  ): Promise<SafeTxReview> {
    const tx = { from: s.owner, to, value: '0x0', data }
    const [estimate, price, nonce, balance] = await Promise.all([
      this.rpc(s, 'eth_estimateGas', [tx]),
      this.rpc(s, 'eth_gasPrice', []),
      this.rpc(s, 'eth_getTransactionCount', [s.owner, 'pending']),
      this.rpc(s, 'eth_getBalance', [s.owner, 'latest']),
    ])
    const gasLimit = BigNumber.from(estimate).mul(120).add(99).div(100)
    const gasPrice = BigNumber.from(price).mul(110).add(99).div(100)
    if (gasLimit.lte(0) || gasLimit.gt(10_000_000) || gasPrice.lte(0)) throw new Error('Invalid gas estimate')
    const review: SafeTxReview = {
      ...extras,
      id: randomUUID(),
      kind,
      safe: clone(safe),
      expiresAt: this.now() + 5 * 60_000,
      maximumExecutionFeeEth: utils.formatEther(gasLimit.mul(gasPrice)),
      ownerBalanceEth: utils.formatEther(balance),
      // Legacy gas avoids the existing EIP-1559 signing bug on chain IDs >= 256.
      transaction: {
        chainId: SAFE_CHAIN_ID,
        to,
        value: '0x0',
        data,
        nonce: BigNumber.from(nonce).toHexString(),
        gasLimit: gasLimit.toHexString(),
        gasPrice: gasPrice.toHexString(),
        addressNList: evmAddressPath(0),
      },
    }
    for (const [id, entry] of this.reviews)
      if (entry.review.expiresAt < this.now() && !entry.busy) this.reviews.delete(id)
    if (this.reviews.size >= 30) throw new Error('Too many pending reviews. Wait five minutes and retry.')
    this.reviews.set(review.id, { session: s.key, review: clone(review) })
    return review
  }
  async prepareCreate(params: SafeCreateParams) {
    const { s } = await this.open()
    const name = label(params.name)
    if (!Array.isArray(params.otherOwners) || params.otherOwners.length < 1 || params.otherOwners.length > 19)
      throw new Error('Add between 1 and 19 other owners')
    const owners = [address(s.owner), ...params.otherOwners.map(address)].sort((a, b) =>
      BigInt(a) < BigInt(b) ? -1 : 1
    )
    if (new Set(owners.map((a) => a.toLowerCase())).size !== owners.length)
      throw new Error('Every owner must be unique')
    if (!Number.isInteger(params.threshold) || params.threshold < 2 || params.threshold > owners.length)
      throw new Error('Choose a threshold between 2 and the owner count')
    const saltNonce = uint(params.saltNonce ?? BigInt('0x' + randomUUID().replace(/-/g, '')).toString())
    await this.verifyDeployments(s)
    const initializer = SAFE_ABI.encodeFunctionData('setup', [
      owners,
      params.threshold,
      ZERO,
      '0x',
      SAFE_CREATE.fallbackHandler.address,
      ZERO,
      0,
      ZERO,
    ])
    const [code] = await this.call(s, SAFE_CREATE.factory.address, FACTORY_ABI, 'proxyCreationCode')
    const salt = utils.keccak256(
      utils.hexConcat([
        utils.keccak256(initializer),
        utils.hexZeroPad(BigNumber.from(saltNonce).toHexString(), 32),
      ])
    )
    const initCode = utils.hexConcat([
      code,
      utils.defaultAbiCoder.encode(['address'], [SAFE_CREATE.singleton.address]),
    ])
    const predicted = utils.getCreate2Address(SAFE_CREATE.factory.address, salt, utils.keccak256(initCode))
    if ((await this.rpc(s, 'eth_getCode', [predicted, 'latest'])) !== '0x')
      throw new Error('This Safe is already deployed. Import its address instead.')
    const data = FACTORY_ABI.encodeFunctionData('createProxyWithNonce', [
      SAFE_CREATE.singleton.address,
      initializer,
      saltNonce,
    ])
    const result = await this.rpc(s, 'eth_call', [
      { from: s.owner, to: SAFE_CREATE.factory.address, data },
      'latest',
    ])
    if (!same(FACTORY_ABI.decodeFunctionResult('createProxyWithNonce', result)[0], predicted))
      throw new Error('Safe address simulation mismatch')
    return this.review(
      s,
      'create',
      {
        name,
        address: predicted,
        owners,
        threshold: params.threshold,
        nonce: '0',
        deployed: false,
        saltNonce,
      },
      SAFE_CREATE.factory.address,
      data,
      { saltNonce }
    )
  }
  async saveSetup(params: { reviewId: string }) {
    const { s, store } = await this.open()
    const entry = this.reviews.get(params.reviewId)
    if (!entry || entry.session !== s.key || entry.review.kind !== 'create' || entry.txid)
      throw new Error('Review the new Safe setup first')
    this.upsert(store, clone(entry.review.safe))
    this.save(s, store)
    return clone(entry.review.safe)
  }
  private account(store: SafeStore, a: string) {
    const safe = store.accounts.find((v) => same(v.address, address(a)))
    if (!safe?.deployed) throw new Error('Import or refresh the deployed Safe first')
    return safe
  }
  private async checkProposal(s: SafeSession, store: SafeStore, input: SafeProposal, queued = false) {
    const existing = store.proposals.find((v) => v.hash === input.hash)
    const p = validateSafeProposal({ ...input, signatures: { ...existing?.signatures, ...input.signatures } })
    const destination = describeSafeTransfer(p.transaction)
    await this.deps.assertDestination?.(
      'eip155:8453',
      destination.recipient,
      destination.asset === 'ETH' ? 'eip155:8453/slip44:60' : `eip155:8453/erc20:${SAFE_USDC}`
    )
    const old = this.account(store, p.safe)
    const a = await this.inspect(s, p.safe, old.name)
    this.preserveReview(a, old)
    try {
      this.assertConfiguration(a, old.owners, old.threshold)
      if (old.configurationChanged) throw new Error('Configuration needs review')
    } catch {
      a.configurationChanged = true
      this.upsert(store, a)
      this.save(s, store)
      throw new Error(
        'Vault owners or threshold changed. Review and confirm its configuration again before signing.'
      )
    }
    if (queued ? BigInt(p.transaction.nonce) < BigInt(a.nonce) : p.transaction.nonce !== a.nonce)
      throw new Error(`Safe nonce changed (current ${a.nonce}). Create a fresh proposal.`)
    for (const owner of Object.keys(p.signatures))
      if (!a.owners.some((v) => same(v, owner))) throw new Error('Signature is not from a current Safe owner')
    const [onchainHash] = await this.call(s, p.safe, SAFE_ABI, 'getTransactionHash', txArgs(p.transaction))
    if (onchainHash !== p.hash) throw new Error('Safe on-chain transaction hash mismatch')
    this.upsert(store, a)
    return { p, a }
  }
  private storeProposal(s: SafeSession, store: SafeStore, p: SafeProposal) {
    const old = store.proposals.find((v) => v.hash === p.hash)
    if (old) {
      p.signatures = { ...old.signatures, ...p.signatures }
      Object.assign(old, p)
    } else {
      if (store.proposals.length >= 100) throw new Error('Maximum of 100 local proposals')
      store.proposals.push(p)
    }
    this.save(s, store)
    return clone(p)
  }
  async propose(params: { safe: string } & SafeTransfer) {
    const { s, store } = await this.open()
    const old = this.account(store, params.safe)
    const a = await this.inspect(s, old.address, old.name)
    const recipient = address(params.recipient)
    await this.deps.assertDestination?.(
      'eip155:8453',
      recipient,
      params.asset === 'ETH' ? 'eip155:8453/slip44:60' : `eip155:8453/erc20:${SAFE_USDC}`
    )
    if (
      !['ETH', 'USDC'].includes(params.asset) ||
      typeof params.amount !== 'string' ||
      !/^\d+(?:\.\d+)?$/.test(params.amount) ||
      params.amount.length > 80
    )
      throw new Error('Enter a valid transfer amount')
    const amount = utils.parseUnits(params.amount, params.asset === 'ETH' ? 18 : 6)
    if (amount.lte(0)) throw new Error('Amount must be greater than zero')
    const transaction: SafeTransaction = {
      to: params.asset === 'ETH' ? recipient : utils.getAddress(SAFE_USDC),
      value: params.asset === 'ETH' ? amount.toString() : '0',
      data: params.asset === 'ETH' ? '0x' : TOKEN_ABI.encodeFunctionData('transfer', [recipient, amount]),
      operation: 0,
      safeTxGas: '0',
      baseGas: '0',
      gasPrice: '0',
      gasToken: ZERO,
      refundReceiver: ZERO,
      nonce: a.nonce,
    }
    const p: SafeProposal = {
      format: 'keepkey-safe-v1',
      chainId: SAFE_CHAIN_ID,
      safe: a.address,
      transaction,
      hash: safeTxHash(SAFE_CHAIN_ID, a.address, DOMAIN_VERSION, transaction),
      signatures: {},
    }
    await this.checkProposal(s, store, p)
    return this.storeProposal(s, store, p)
  }
  async importProposal(params: { json: string; expectedSafe?: string; expectedAsset?: 'ETH' | 'USDC' }) {
    if (typeof params.json !== 'string' || params.json.length > 40_000)
      throw new Error('Proposal file is too large')
    const { s, store } = await this.open()
    const input = validateSafeProposal(JSON.parse(params.json))
    if (params.expectedSafe && !same(input.safe, address(params.expectedSafe)))
      throw new Error('Proposal belongs to a different vault account')
    if (params.expectedAsset && describeSafeTransfer(input.transaction).asset !== params.expectedAsset)
      throw new Error('Proposal asset differs from the selected vault asset')
    const { p } = await this.checkProposal(s, store, input)
    return this.storeProposal(s, store, p)
  }
  async signingData(params: { hash: string }) {
    const { s, store } = await this.open()
    const old = store.proposals.find((p) => p.hash === params.hash)
    if (!old) throw new Error('Proposal not found')
    const { p, a } = await this.checkProposal(s, store, old)
    if (!a.owners.some((v) => same(v, s.owner))) throw new Error('Connected KeepKey is not a Safe owner')
    return { addressNList: evmAddressPath(0), typedData: safeTypedData(SAFE_CHAIN_ID, p.safe, DOMAIN_VERSION, p.transaction) }
  }
  async addSignature(params: { hash: string; signature: string }) {
    const { s, store } = await this.open()
    const old = store.proposals.find((p) => p.hash === params.hash)
    if (!old) throw new Error('Proposal not found')
    const signer = utils.recoverAddress(old.hash, params.signature)
    if (!same(signer, s.owner)) throw new Error('Signature does not match the connected KeepKey owner')
    const { p } = await this.checkProposal(s, store, {
      ...old,
      signatures: { ...old.signatures, [signer]: params.signature },
    })
    return this.storeProposal(s, store, p)
  }
  async prepareExecute(params: { hash: string }) {
    const { s, store } = await this.open()
    const old = store.proposals.find((p) => p.hash === params.hash)
    if (!old) throw new Error('Proposal not found')
    const { p, a } = await this.checkProposal(s, store, old)
    const owners = Object.keys(p.signatures).sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1))
    if (owners.length < a.threshold) throw new Error(`Need ${a.threshold} owner approvals`)
    const signatures = utils.hexConcat(owners.map((owner) => p.signatures[owner]))
    const data = SAFE_ABI.encodeFunctionData('execTransaction', [
      ...txArgs(p.transaction).slice(0, 9),
      signatures,
    ])
    const result = await this.rpc(s, 'eth_call', [{ from: s.owner, to: a.address, data }, 'latest'])
    if (SAFE_ABI.decodeFunctionResult('execTransaction', result)[0] !== true)
      throw new Error('Safe execution simulation failed')
    return this.review(s, 'execute', a, a.address, data, {
      proposal: p,
      transfer: describeSafeTransfer(p.transaction),
    })
  }
  async broadcast(params: { reviewId: string; signedTx: string }) {
    const { s, store } = await this.open()
    const entry = this.reviews.get(params.reviewId)
    if (!entry || entry.session !== s.key) throw new Error('Transaction review not found. Review again.')
    if (entry.txid) return { txid: entry.txid, safe: clone(entry.review.safe) }
    if (entry.busy) throw new Error('This transaction is already being submitted')
    if (entry.review.expiresAt < this.now())
      throw new Error('Transaction review expired. Refresh fees and review again.')
    const tx = utils.parseTransaction(params.signedTx)
    const expected = entry.review.transaction
    if (
      !tx.from ||
      !same(tx.from, s.owner) ||
      tx.chainId !== SAFE_CHAIN_ID ||
      (tx.type && tx.type !== 0) ||
      !tx.to ||
      !same(tx.to, expected.to) ||
      tx.data !== expected.data ||
      tx.value.toString() !== '0' ||
      tx.nonce !== Number(expected.nonce) ||
      !tx.gasLimit.eq(expected.gasLimit) ||
      !tx.gasPrice?.eq(expected.gasPrice)
    )
      throw new Error('Signed transaction differs from the reviewed transaction')
    entry.busy = true
    try {
      await this.verifyDeployments(s)
      if (entry.review.proposal) await this.checkProposal(s, store, entry.review.proposal)
      const simulated = await this.rpc(s, 'eth_call', [
        { from: s.owner, to: expected.to, data: expected.data, value: expected.value },
        'latest',
      ])
      if (
        entry.review.kind === 'execute' &&
        SAFE_ABI.decodeFunctionResult('execTransaction', simulated)[0] !== true
      )
        throw new Error('Safe execution simulation failed')
      if (
        entry.review.kind === 'create' &&
        !same(
          FACTORY_ABI.decodeFunctionResult('createProxyWithNonce', simulated)[0],
          entry.review.safe.address
        )
      )
        throw new Error('Safe address simulation mismatch')
      if (
        BigNumber.from(await this.rpc(s, 'eth_getTransactionCount', [s.owner, 'pending'])).toNumber() !==
        tx.nonce
      )
        throw new Error('Owner nonce changed. Review again.')
      const result = await this.rpc(s, 'eth_sendRawTransaction', [params.signedTx])
      if (typeof result !== 'string' || !same(result, utils.keccak256(params.signedTx)))
        throw new Error('RPC returned a different transaction hash. Check BaseScan before retrying.')
      entry.txid = result
      if (entry.review.kind === 'create') {
        const account = { ...entry.review.safe, deploymentTx: result }
        this.upsert(store, account)
      } else {
        const proposal = store.proposals.find((p) => p.hash === entry.review.proposal!.hash)
        if (proposal) proposal.executionTx = result
      }
      this.save(s, store)
      return { txid: result, safe: clone(entry.review.safe) }
    } finally {
      entry.busy = false
    }
  }
}
