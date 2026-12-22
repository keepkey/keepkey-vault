import { validateAddress } from './address-validation'
import { CHAINS } from './chains'

/** Default slippage tolerance, in basis points (0.5%, as in the Skate Wallet). */
export const MAGI_SLIPPAGE_BPS = 50

export type MagiAsset = 'HIVE' | 'HBD' | 'BTC'
export const MAGI_ASSETS: readonly MagiAsset[] = ['HIVE', 'HBD', 'BTC']

/** How a route executes on the KeepKey. */
export type MagiRouteKind = 'hive-ops' | 'btc-deposit'

export interface MagiRoute {
	from: MagiAsset
	to: MagiAsset
	kind: MagiRouteKind
}

/** The six supported routes. */
export const MAGI_ROUTES: readonly MagiRoute[] = [
	{ from: 'HIVE', to: 'HBD', kind: 'hive-ops' },
	{ from: 'HBD', to: 'HIVE', kind: 'hive-ops' },
	{ from: 'HIVE', to: 'BTC', kind: 'hive-ops' },
	{ from: 'HBD', to: 'BTC', kind: 'hive-ops' },
	{ from: 'BTC', to: 'HIVE', kind: 'btc-deposit' },
	{ from: 'BTC', to: 'HBD', kind: 'btc-deposit' },
]

export function findMagiRoute(from: string, to: string): MagiRoute | null {
	return MAGI_ROUTES.find(r => r.from === from && r.to === to) ?? null
}

const bitcoin = CHAINS.find(chain => chain.id === 'bitcoin')!
export function isValidBtcAddress(address: string | undefined | null): boolean {
  return typeof address === 'string' && !!address.trim() && validateAddress(address.trim(), bitcoin).valid
}

export type HiveOpsCapability = 'supported' | 'unsupported' | 'unknown'

export interface MagiAvailability {
	available: boolean
	/** Plain-English reason shown on the route when unavailable. */
	reason?: string
}

/**
 * Whether a route can run on this device. BTC-in routes never need Hive
 * signing. Hive-out routes need HiveSignOperations for the second step, and
 * the first step (the deposit) must not be signed unless the second can be:
 * so 'unknown' blocks too, with a reason that says how to resolve it.
 */
export function magiRouteAvailability(route: MagiRoute, capability: HiveOpsCapability): MagiAvailability {
	if (route.kind === 'btc-deposit') return { available: true }
	if (capability === 'supported') return { available: true }
	if (capability === 'unsupported') {
		return { available: false, reason: 'Needs KeepKey firmware with Hive operation signing (HiveSignOperations). This firmware only signs plain Hive transfers.' }
	}
	return { available: false, reason: 'Unlock your KeepKey so Desktop can check whether its firmware signs Hive operations.' }
}

// ── Shapes shared with the webview ──────────────────────────────────

export type MagiSwapStage =
	| 'signing-deposit'      // device prompt 1
	| 'deposit-sent'         // broadcast, waiting for Magi's ledger
	| 'deposit-credited'     // in the user's Magi balance; swap not sent yet
	| 'signing-swap'         // device prompt 2
	| 'swap-sent'            // swap broadcast
	| 'complete'
	| 'needs-attention'      // funds in the user's Magi balance; retry or withdraw
	| 'cancelled'            // deposit not signed or not sent; nothing moved

export interface MagiSwapRecord {
	id: string
	username: string
	from: 'HIVE' | 'HBD'
	to: MagiAsset
	amountIn: string
	minOut: string
	recipient: string
	stage: MagiSwapStage
	depositTxId?: string
	swapTxId?: string
	submissionUnknown?: boolean
	/** Plain-English state for the user when stage is needs-attention. */
	attention?: string
	updatedAt: number
}

export type MagiRetryView = Pick<MagiSwapRecord, 'id' | 'amountIn' | 'minOut' | 'from' | 'to' | 'recipient'> & { reviewId: string }

/** A quote as the webview sees it: no operations, just what to show. */
export interface MagiQuoteView {
	quoteId: string
	provider: 'Magi'
	route: MagiRoute
	username: string
	amountIn: string
	expectedOut: string
	minOut: string
	referralBps: number
	hops: 1 | 2
	recipient: string
	blockReason?: string
	simDeferred: boolean
}
