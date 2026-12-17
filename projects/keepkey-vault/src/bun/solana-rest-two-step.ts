import type { ClearSignReport } from '../shared/clearsign-report'
import { matchesNativeSolanaTransfer } from './solana-native-send'
import {
  prepareSolanaTransferReport, signSolanaTwoStep, solanaTwoStepAvailable,
  SOLANA_TWO_STEP_CAPABILITY, verifySolanaLifetime,
} from './solana-two-step'

const NETWORK = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const TTL = 120_000
type Context = {
  client: object
  wallet: any
  connection: unknown
  epoch: number | undefined
  deviceId?: string
  transport?: string | null
  capabilities?: number[]
  ready: boolean
  locked?: boolean
  hidden: boolean
  seed?: string | null
  endpoint: string
  emulator: boolean
}
type Transfer = {
  owner: string
  recipient: string
  lamports: string
  address_n: number[]
  raw_tx: string
}
type Review = {
  context: Context
  transfer: Transfer
  report: ClearSignReport
  expires: number
}

export function solanaRestSupport(ctx: Context) {
  // Never confuse an interrupted session with an older device. Only a
  // ready wallet with a known negative capability may use legacy review.
  const reason = ctx.locked ? 'locked'
    : !ctx.client || !ctx.deviceId || !ctx.connection || !ctx.transport || !ctx.ready || !Number.isSafeInteger(ctx.epoch)
      ? 'not-ready'
      : ctx.emulator || (Array.isArray(ctx.capabilities) && !ctx.capabilities.includes(SOLANA_TWO_STEP_CAPABILITY))
        ? 'unsupported'
        : !solanaTwoStepAvailable(ctx.wallet, ctx.capabilities, ctx.emulator) ? 'unavailable' : undefined
  return { version: 1, available: !reason, capability: SOLANA_TWO_STEP_CAPABILITY, network: NETWORK, ...(reason ? { reason } : {}) }
}

export function checkContext(expected: Context, now: Context) {
  if (!solanaRestSupport(now).available || expected.client !== now.client || expected.epoch !== now.epoch ||
      expected.wallet !== now.wallet || expected.connection !== now.connection || expected.deviceId !== now.deviceId || expected.transport !== now.transport ||
      expected.hidden !== now.hidden || expected.seed !== now.seed || expected.endpoint !== now.endpoint) {
    throw new Error('The wallet or connection changed. Review the SOL transfer again.')
  }
}

function validateTransfer(body: any): Transfer {
  const path = body?.address_n
  if (!body || Object.keys(body).sort().join(',') !== 'address_n,lamports,owner,raw_tx,recipient' ||
      typeof body.raw_tx !== 'string' || body.raw_tx.length !== 288 || Buffer.from(body.raw_tx, 'base64').length !== 215 ||
      typeof body.owner !== 'string' || typeof body.recipient !== 'string' ||
      typeof body.lamports !== 'string' || !/^[1-9]\d{0,19}$/.test(body.lamports) ||
      !Array.isArray(path) || path.length !== 4 || path[0] !== 0x8000002c || path[1] !== 0x800001f5 ||
      !Number.isInteger(path[2]) || path[2] < 0x80000000 || path[2] > 0xffffffff || path[3] !== 0x80000000) {
    throw new Error('Invalid two-step SOL transfer')
  }
  const n = BigInt(body.lamports)
  const amount = String(n / 1_000_000_000n) + '.' + String(n % 1_000_000_000n).padStart(9, '0')
  if (!matchesNativeSolanaTransfer({ rawTx: body.raw_tx, addressNList: path }, body.owner, body.recipient, amount, false)) {
    throw new Error('Expected one exact native SOL transfer with an empty signature slot')
  }
  return structuredClone(body)
}

function checkEffects(tx: Transfer, report: ClearSignReport) {
  const { fee, assetChanges, status } = report.simulation
  const debit = assetChanges[0]
  if (report.protectionLevel !== 'P3' || status !== 'success' || fee?.asset !== 'SOL' ||
      assetChanges.length !== 1 || debit.account !== tx.owner || debit.asset.id !== 'solana:native' ||
      debit.delta !== String(-BigInt(tx.lamports) - BigInt(fee.amount))) {
    throw new Error('Unable to verify the SOL transfer amount and fee')
  }
}

/** Prepared IDs confer no signing permission. Claim once before acquiring
 * the device. Only the corresponding paired client can consume its review. */
export class SolanaTransferReviews {
  private entries = new Map<string, Review>()
  constructor(private now = Date.now) {}

  async prepare(body: unknown, context: () => Context) {
    const transfer = validateTransfer(body)
    const start = { ...context() }
    checkContext(start, start)
    const report = await prepareSolanaTransferReport(
      { rawTx: transfer.raw_tx, addressNList: transfer.address_n }, transfer.owner, start.endpoint)
    checkContext(start, context())
    checkEffects(transfer, report)
    const reviewId = crypto.randomUUID()
    const expires = this.now() + TTL
    for (const [id, review] of this.entries) if (review.expires <= this.now()) this.entries.delete(id)
    if (this.entries.size >= 32) throw new Error('Too many pending SOL transfers')
    this.entries.set(reviewId, { context: start, transfer, report, expires })
    setTimeout(() => this.entries.delete(reviewId), TTL).unref()
    return { version: 1, reviewId, clearSignReport: structuredClone(report) }
  }

  claim(body: any, context: () => Context) {
    const review = typeof body?.reviewId === 'string' ? this.entries.get(body.reviewId) : undefined
    if (!review || Object.keys(body).length !== 1 || review.context.client !== context().client) {
      throw new Error('Missing or invalid SOL transfer review')
    }
    this.entries.delete(body.reviewId)
    const { transfer, report, context: start } = review
    const checkSession = () => {
      checkContext(start, context())
      if (this.now() >= review.expires) throw new Error('SOL transfer review expired')
    }
    checkSession()
    let attempted = false
    return {
      transfer: structuredClone(transfer),
      report: structuredClone(report),
      checkSession,
      async sign() {
        checkSession()
        if (attempted) throw new Error('SOL transfer signing already attempted')
        attempted = true
        let finalReport: ClearSignReport | undefined
        const result = await signSolanaTwoStep({
          wallet: start.wallet, unsignedTx: { rawTx: transfer.raw_tx, addressNList: transfer.address_n },
          endpoint: start.endpoint, owner: transfer.owner, preparedReport: report, checkSession,
          reviewFinal: async (_tx, final) => {
            if (!final) throw new Error('Missing refreshed SOL review')
            checkEffects(transfer, final)
            finalReport = final
          },
        })
        if (!finalReport) throw new Error('Missing refreshed SOL review')
        await verifySolanaLifetime(start.endpoint, result.lifetime)
        checkSession()
        return {
          version: 1, originalFingerprint: report.transactionFingerprint, clearSignReport: finalReport,
          serializedTx: result.serializedTx, lifetime: result.lifetime,
        }
      },
    }
  }
}
