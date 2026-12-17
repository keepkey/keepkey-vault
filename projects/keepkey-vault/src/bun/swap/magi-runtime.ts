/**
 * Magi swaps wired to the connected KeepKey: account, capability, quotes kept
 * server-side, the two signing paths, gateway broadcast and persisted records.
 *
 * The webview never sends operations to sign. It asks for a quote, gets a
 * quoteId, and executes that id; the ops come from this process's own copy,
 * already split and checked by splitMagiOps.
 */
import { magiRead, magiAccount } from './magi-gateway'
import { hiveRolePath } from '../../shared/chains'
import type { MagiAsset, MagiQuoteView } from '../../shared/magi-config'
import { getHiveOpsCapability } from '../hive-ops-capability'
import { assembleSignedHiveTx, broadcastSignedHiveTx, hiveTxId } from '../txbuilder/hive-broadcast'
import {
	expectedHiveSignTxTransferBytes, HIVE_MAINNET_CHAIN_ID, serializeHiveOpsTx,
	type HiveOpTuple, type HiveTxHeader,
} from '../txbuilder/hive-ops'
import {
	executeMagiHiveOut, getMagiBtcDeposit, quoteMagiHiveOut, previewMagiRetry, executeReviewedMagiRetry, toRaw, withdrawFromMagi,
	type MagiExecDeps, type MagiQuote, type MagiSwapRecord,
} from './magi'
import { formatMilli, type MagiHiveAsset } from './magi-ledger'
import { hiveRcReader, loadMagiLedger, loadMagiSdk } from './magi-sdk'

export interface MagiRuntimeContext {
	wallet: any
	deviceState: { deviceId?: string; firmwareVersion?: string; initialized?: boolean; bootloaderMode?: boolean; state?: string }
	session: string
	walletScope: string
	assertCurrent(): void
	/** Wraps a device prompt (emulator confirm gate; plain call on a real device). */
	signOp<T>(fn: () => Promise<T>, details: { operation: string; chain: string; to?: string; value?: string }): Promise<T>
	/** Persisted state; null for passphrase wallets (nothing written to disk). */
	store: { get(key: string): string | null; set(key: string, value: string): void } | null
}

const QUOTE_TTL_MS = 60_000
const quotes = new Map<string, { quote: MagiQuote; expires: number; session: string }>()

function keepQuote(quote: MagiQuote, session: string): string {
	const now = Date.now()
	for (const [k, v] of quotes) if (v.expires <= now) quotes.delete(k)
	const id = crypto.randomUUID()
	quotes.set(id, { quote, session, expires: now + QUOTE_TTL_MS })
	return id
}

function takeQuote(id: string, session: string): MagiQuote {
	const row = quotes.get(id)
	quotes.delete(id) // single use
	if (!row || row.session !== session || row.expires <= Date.now()) throw new Error('This Magi quote expired. Get a new quote.')
	return row.quote
}

// ── Account ──────────────────────────────────────────────────────────

/** The Hive account controlled by the device's active key (account 0). */
export async function resolveMagiAccount(ctx: MagiRuntimeContext): Promise<string> {
	ctx.assertCurrent()
	const key = await ctx.wallet.hiveGetPublicKey({ addressNList: hiveRolePath('active', 0), showDisplay: false })
	if (!key?.publicKey) throw new Error('Could not read the Hive key from your KeepKey')
	const data = await magiRead('/hive/account/' + encodeURIComponent(key.publicKey))
	ctx.assertCurrent()
	const name = data?.account?.name
	if (!name) throw new Error('No Hive account found for this KeepKey')
	magiAccount(name)
	return name
}

// ── Capability ───────────────────────────────────────────────────────

export async function magiCapability(ctx: MagiRuntimeContext) {
	ctx.assertCurrent()
	return getHiveOpsCapability(ctx.deviceState, ctx.wallet)
}

async function txHeader(ctx: MagiRuntimeContext): Promise<HiveTxHeader> {
	ctx.assertCurrent()
	const r = await magiRead('/hive/tx-params')
	if (r.chainId !== HIVE_MAINNET_CHAIN_ID || !Number.isInteger(r.refBlockNum) || !Number.isInteger(r.refBlockPrefix) ||
		!Number.isSafeInteger(r.expirationUnix)) throw new Error('Invalid Hive transaction header')
	ctx.assertCurrent()
	return { refBlockNum: r.refBlockNum, refBlockPrefix: r.refBlockPrefix, expirationUnix: r.expirationUnix, chainId: HIVE_MAINNET_CHAIN_ID }
}

function stripChainId(bytes: Uint8Array, chainId: string): Buffer {
	const b = Buffer.from(bytes)
	return b.length > 32 && b.subarray(0, 32).toString('hex') === chainId.toLowerCase() ? b.subarray(32) : b
}

/** Step 1: the deposit transfer on the dedicated HiveSignTx path. */
export async function signAndBroadcastDeposit(ctx: MagiRuntimeContext, op: HiveOpTuple, beforeSend?: (id: string) => Promise<void>): Promise<{ txid: string }> {
	if (op[0] !== 'transfer') throw new Error('Only a transfer can go through HiveSignTx')
	const t = op[1] as { from: string; to: string; amount: string; memo?: string }
	const m = /^(\d+)\.(\d{3}) (HIVE|HBD)$/.exec(t.amount)
	if (!m || BigInt(m[1]) * 1000n + BigInt(m[2]) > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Malformed deposit amount')
	const header = await txHeader(ctx)
	const signed: any = await ctx.signOp(() => ctx.wallet.hiveSignTx({
		addressNList: hiveRolePath('active', 0),
		chainId: header.chainId,
		refBlockNum: header.refBlockNum,
		refBlockPrefix: header.refBlockPrefix,
		expiration: header.expirationUnix,
		from: t.from, to: t.to,
		amount: Number(BigInt(m[1]!) * 1000n + BigInt(m[2]!)),
		decimals: 3,
		assetSymbol: m[3],
		memo: t.memo ?? '',
	}), { operation: 'hiveSignTx', chain: 'Hive', to: t.to, value: t.amount })
	if (!signed?.signature || !signed?.serializedTx) throw new Error('KeepKey returned no Hive signature')

	// The node re-serializes the JSON we send; it must be the exact bytes signed.
	const deviceBytes = stripChainId(signed.serializedTx, header.chainId)
	const expected = expectedHiveSignTxTransferBytes({ ...header, from: t.from, to: t.to, amount: t.amount, memo: t.memo })
	if (deviceBytes.toString("hex") !== expected.toString("hex")) throw new Error('The KeepKey signed different bytes than expected for this deposit. Nothing was sent.')

	const txid = hiveTxId(deviceBytes, header.chainId)
	const tx = assembleSignedHiveTx({ header, operations: [op], signature: signed.signature })
	ctx.assertCurrent()
	await beforeSend?.(txid)
	ctx.assertCurrent()
	return broadcastSignedHiveTx(tx, txid)
}

/** Step 2 (and withdrawals): custom_json through HiveSignOperations. */
export async function signAndBroadcastOps(ctx: MagiRuntimeContext, ops: HiveOpTuple[], beforeSend?: (id: string) => Promise<void>): Promise<{ txid: string }> {
	const header = await txHeader(ctx)
	const serialized = serializeHiveOpsTx({ ...header, operations: ops })
	if (serialized.tier !== 'active') throw new Error('Magi operations must be signed with the active key')
	const signed: any = await ctx.signOp(() => ctx.wallet.hiveSignOperations({
		addressNList: hiveRolePath('active', 0),
		chainId: header.chainId,
		serializedTx: new Uint8Array(serialized.serializedTx),
	}), { operation: 'hiveSignOperations', chain: 'Hive', to: String(ops[0]?.[1]?.id ?? ''), value: '' })
	if (!signed?.signature) throw new Error('KeepKey returned no Hive signature')
	const txid = hiveTxId(serialized.serializedTx, header.chainId)
	const tx = assembleSignedHiveTx({ header, operations: ops, signature: signed.signature })
	ctx.assertCurrent()
	await beforeSend?.(txid)
	ctx.assertCurrent()
	return broadcastSignedHiveTx(tx, txid)
}

// ── Records ──────────────────────────────────────────────────────────

const inFlight = new Set<string>()
async function exclusive<T>(ctx: MagiRuntimeContext, perform: () => Promise<T>): Promise<T> {
	ctx.assertCurrent()
	if (inFlight.has(ctx.walletScope)) throw new Error('A Magi transaction is already in progress')
	const pending = listMagiRecords(ctx).find(r => r.submissionUnknown)
	if (pending) throw new Error('Verify the previous transaction before sending again: ' + (pending.swapTxId || pending.depositTxId))
	inFlight.add(ctx.walletScope)
	try { return await perform() } finally { inFlight.delete(ctx.walletScope) }
}

const recordsKey = (ctx: MagiRuntimeContext) => 'magi_swaps:' + ctx.walletScope
const memoryRecords = new Map<string, MagiSwapRecord>()
let memorySession: string | undefined

export function listMagiRecords(ctx: MagiRuntimeContext): MagiSwapRecord[] {
	ctx.assertCurrent()
	if (!ctx.store) {
		if (memorySession !== ctx.session) memoryRecords.clear()
		memorySession = ctx.session
		return [...memoryRecords.values()]
	}
	const records = JSON.parse(ctx.store.get(recordsKey(ctx)) || '[]')
	if (!Array.isArray(records)) throw new Error('Unreadable Magi history')
	return records
}

function saveRecord(ctx: MagiRuntimeContext, record: MagiSwapRecord) {
	const all = listMagiRecords(ctx).filter(r => r.id !== record.id)
	if (!ctx.store) { memoryRecords.set(record.id, { ...record }); return }
	all.unshift(record)
	const json = JSON.stringify(all.slice(0, 50))
	ctx.store.set(recordsKey(ctx), json)
	if (ctx.store.get(recordsKey(ctx)) !== json) throw new Error('Could not save Magi history')
}

async function execDeps(ctx: MagiRuntimeContext): Promise<MagiExecDeps> {
	const [{ sdk }, ledger] = await Promise.all([loadMagiSdk(), loadMagiLedger()])
	return {
		signAndBroadcastDeposit: (op, save) => signAndBroadcastDeposit(ctx, op, save),
		signAndBroadcastOps: (ops, save) => signAndBroadcastOps(ctx, ops, save),
		getCapability: () => magiCapability(ctx),
		sdk, hiveRc: hiveRcReader, ledger,
		save: (r) => saveRecord(ctx, r),
	}
}

// ── Public operations (RPC handlers call these) ──────────────────────


export async function getMagiQuote(ctx: MagiRuntimeContext, params: { from: MagiHiveAsset; to: MagiAsset; amount: string; btcAddress?: string }): Promise<MagiQuoteView> {
	const [{ sdk }, username, capability] = await Promise.all([loadMagiSdk(), resolveMagiAccount(ctx), magiCapability(ctx)])
	const quote = await quoteMagiHiveOut({ sdk, hiveRc: hiveRcReader, capability, username, from: params.from, to: params.to, amount: params.amount, btcAddress: params.btcAddress })
	ctx.assertCurrent()
	const quoteId = keepQuote(quote, ctx.session)
	const { ops: _ops, ...view } = quote
	return { ...view, quoteId }
}

export async function executeMagiQuote(ctx: MagiRuntimeContext, quoteId: string): Promise<MagiSwapRecord> {
	return exclusive(ctx, async () => {
		const quote = takeQuote(quoteId, ctx.session)
		if (await resolveMagiAccount(ctx) !== quote.username) throw new Error('The Hive account changed')
		return executeMagiHiveOut(quote, await execDeps(ctx), crypto.randomUUID())
	})
}

type Retry = Awaited<ReturnType<typeof previewMagiRetry>>
const retries = new Map<string, { review: Retry; session: string; expires: number }>()

async function credited(ctx: MagiRuntimeContext, id: string, deps: MagiExecDeps) {
  const record = listMagiRecords(ctx).find(r => r.id === id)
  if (!record || record.swapTxId || record.submissionUnknown || !record.depositTxId ||
      !['needs-attention', 'deposit-credited'].includes(record.stage)) throw new Error('No confirmed deposit to retry')
  if (await resolveMagiAccount(ctx) !== record.username) throw new Error('The Hive account changed')
  if (!await deps.ledger.isDepositCredited(record.depositTxId)) throw new Error('Waiting for the original deposit')
  const balance = await deps.ledger.getBalance(record.username)
  if ((record.from === 'HBD' ? balance.hbd : balance.hive) < toRaw(record.amountIn, record.from)) {
    throw new Error('The original deposit is not available in the Magi balance')
  }
  ctx.assertCurrent()
  return record
}

export async function reviewMagiRetry(ctx: MagiRuntimeContext, id: string) {
  const deps = await execDeps(ctx)
  const record = await credited(ctx, id, deps)
  const review = await previewMagiRetry(record, deps)
  ctx.assertCurrent()
  for (const [key, r] of retries) if (r.expires <= Date.now() || r.review.record.id === id) retries.delete(key)
  const reviewId = crypto.randomUUID()
  retries.set(reviewId, { review, session: ctx.session, expires: Date.now() + QUOTE_TTL_MS })
  return { reviewId, id, minOut: review.record.minOut, amountIn: record.amountIn, from: record.from, to: record.to, recipient: record.recipient }
}

export async function retryMagiRecord(ctx: MagiRuntimeContext, reviewId: string): Promise<MagiSwapRecord> {
	return exclusive(ctx, async () => {
		const saved = retries.get(reviewId)
		retries.delete(reviewId)
		if (!saved || saved.session !== ctx.session || saved.expires <= Date.now()) throw new Error('Review a fresh minimum before retrying')
		const deps = await execDeps(ctx)
		const current = await credited(ctx, saved.review.record.id, deps)
		if (current.updatedAt !== saved.review.record.updatedAt || saved.expires <= Date.now()) throw new Error('Swap changed. Review it again.')
		return executeReviewedMagiRetry(saved.review, deps)
	})
}

export async function getMagiBalance(ctx: MagiRuntimeContext) {
	const [ledger, username] = await Promise.all([loadMagiLedger(), resolveMagiAccount(ctx)])
	const b = await ledger.getBalance(username)
	return { username, hive: formatMilli(b.hive), hbd: formatMilli(b.hbd) }
}

export async function withdrawMagi(ctx: MagiRuntimeContext, params: { asset: MagiHiveAsset; amount?: string }) {
	return exclusive(ctx, async () => {
		if (params.asset !== 'HIVE' && params.asset !== 'HBD') throw new Error('Invalid withdrawal asset')
		const [deps, username] = await Promise.all([execDeps(ctx), resolveMagiAccount(ctx)])
		const amount = params.amount ? toRaw(params.amount, params.asset) : undefined
		const r = await withdrawFromMagi({ username, asset: params.asset, amount }, deps)
		return { txid: r.txid, amount: formatMilli(r.amount), asset: params.asset }
	})
}

/** BTC → HIVE/HBD: the deposit address, only when the user continues. */
export async function getMagiBtcDepositAddress(ctx: MagiRuntimeContext, assetOut: MagiHiveAsset) {
	const [{ sdk }, username] = await Promise.all([loadMagiSdk(), resolveMagiAccount(ctx)])
	if (assetOut !== 'HIVE' && assetOut !== 'HBD') throw new Error('Invalid payout asset')
	const { address } = await getMagiBtcDeposit(sdk, username, assetOut)
	ctx.assertCurrent()
	return { address, username, assetOut }
}
