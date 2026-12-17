import { checkOrderDeadline, SOLANA_USDC, type JupiterZOrder } from '../shared/solana-jupiterz'
import type { EffectReport } from '../shared/transaction-effects'
import type { SimulatedHoldings } from '../shared/types'
import { normalizeSolanaSimulation, solanaRpc } from './solana-effects'
import { displayHoldings, readPostHoldings } from './solana-outflow'
import { formatFeatures } from './features-format'
import { HttpError } from './auth'

// Exact Full firmware only. This is a prompt hint, never certification or
// permission to skip the warning, consent, signing or signature checks.
const TESTED_BUILDS: Readonly<Record<string, string>> = {
  dd81ae3ab16cc45b8f9aa7496a4bf066fd73185e: '2dd21faa0089f84fdd01890729b0901af995751e33d3f7d735b0edafab2c86d9',
  '0ea746ac7dc06101bec8f7b401df13f42d2b6253': '25ea36ef4b8617fbd26bcacd3d2a0b5004f261a98dc8df3bcdc08dc7f22ff28c',
  d36397cf4797245c3b56f02065f4f8c71a966b22: '3a868282d0ebe09c673e0bb1ac68e5f2a7eecbd9ce60f20a0eec685b71f202c9',
}

export function jupiterZBuildMatched(features: unknown): boolean {
  if (!features) return false
  const f = formatFeatures(features)
  return !!f.revision && !!f.firmware_hash && TESTED_BUILDS[f.revision] === f.firmware_hash
}

export function requireLiveOrder(order?: JupiterZOrder) {
  if (!order) return
  try { checkOrderDeadline(order) } catch (e: any) {
    throw new HttpError(409, e.message, { code: 'SOLANA_ORDER_EXPIRED' })
  }
}

export async function awaitSolanaApproval<T>(
  order: JupiterZOrder, signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  requireLiveOrder(order)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  // Do not overflow the platform timer for offline orders dated years ahead.
  const remaining = order.expiresAt - Date.now()
  const timer = remaining < 0x7fffffff ? setTimeout(cancel, Math.max(0, remaining)) : undefined
  try {
    if (signal.aborted) throw new HttpError(499, 'Signing request cancelled', { code: 'SOLANA_REQUEST_CANCELLED' })
    const decision = await request(controller.signal)
    requireLiveOrder(order)
    if (controller.signal.aborted) throw new HttpError(499, 'Signing request cancelled', { code: 'SOLANA_REQUEST_CANCELLED' })
    return decision
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

/** Ask for just the wallet and its canonical USDC account in the same RPC
 * that returns pre/post effects. This covers a newly created ATA, which a
 * list of existing token accounts cannot see. Never replace this blockhash. */
export async function simulateOrder(
  rawTx: string, order: JupiterZOrder, endpoint: string, offline: boolean, project: boolean,
): Promise<{ effects: EffectReport; holdings?: SimulatedHoldings }> {
  requireLiveOrder(order)
  const addresses = [order.taker, order.takerUsdc]
  const unavailable = (reason: string) => ({
    effects: {
      version: 1, chain: 'Solana', transactionFingerprint: order.messageSha256, stateReference: { endpoint },
      status: 'unavailable', assetChanges: [], authorityChanges: [], invokedCode: [], warnings: [],
      unknowns: [{ code: 'SIMULATION_UNAVAILABLE', message: reason, severity: 'danger' }],
      completeness: { accountCoverage: 'unknown', innerExecution: 'unknown', tokenCoverage: 'unknown', authorityCoverage: 'unknown' },
    } as EffectReport,
    holdings: project ? displayHoldings(order.taker, { tokensAfter: [], unavailable: reason }) : undefined,
  })
  if (offline) return unavailable('Offline mode is on.')
  try {
    const result = await solanaRpc(endpoint, 'simulateTransaction', [rawTx, {
      encoding: 'base64', commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: false,
      innerInstructions: true, ...(project ? { accounts: { encoding: 'base64', addresses } } : {}),
    }], Math.max(1, Math.min(1500, order.expiresAt - Date.now())))
    requireLiveOrder(order)
    const value = result?.value
    if (!value || !('err' in value)) return unavailable('No simulation result.')
    const effects = normalizeSolanaSimulation(rawTx, order.taker, endpoint, result.context?.slot, value)
    for (const { asset, account } of effects.assetChanges) {
      if (asset.id === SOLANA_USDC && account === order.takerUsdc && asset.decimals === 6) asset.symbol = 'USDC'
    }
    const holdings = project ? displayHoldings(order.taker,
      readPostHoldings(value, order.taker, addresses, SOLANA_USDC),
      [{ mint: SOLANA_USDC, symbol: 'USDC', decimals: 6 }]) : undefined
    return { effects, holdings }
  } catch (e) {
    if (e instanceof HttpError) throw e
    requireLiveOrder(order)
    return unavailable('The RPC could not simulate the original order in time.')
  }
}
