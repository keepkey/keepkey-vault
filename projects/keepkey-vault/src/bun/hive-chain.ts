/**
 * Read-only Hive account data for the self-serve onboarding paths
 * (KEEPKEY-187/188), from api.keepkey.info (keepkey-gateway). The vault never
 * calls Hive nodes itself. Nothing here signs or broadcasts.
 */
import { isValidHiveAccountName, parseAccountAuthorities, type HiveAccountAuthorities } from '../shared/hive-onboarding'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>
const TIMEOUT_MS = 15_000

/** GET a gateway Hive route; any failure (HTTP, network, success:false) throws. */
export async function gatewayGet<T = any>(base: string, path: string, fetchImpl: Fetch = fetch): Promise<T> {
	const res = await fetchImpl(`${base.replace(/\/$/, '')}/api/v1${path}`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
	const data: any = await res.json().catch(() => null)
	if (!res.ok || !data?.success) throw new Error(`Hive gateway ${path.split('/').slice(0, 3).join('/')} failed: ${data?.error ?? `HTTP ${res.status}`}`)
	return data as T
}

/** Authorities, metadata, ACT count and balance for one account, or null when it doesn't exist.
 *  A gateway failure throws: never read an outage as "no such account". */
export async function lookupHiveAccount(name: string, base: string, fetchImpl: Fetch = fetch): Promise<HiveAccountAuthorities | null> {
	if (!isValidHiveAccountName(name)) throw new Error('Invalid Hive account name')
	const data = await gatewayGet(base, `/hive/account-info/${encodeURIComponent(name)}`, fetchImpl)
	return data.exists && data.account?.name === name ? parseAccountAuthorities(data.account) : null
}

/** Witness-median account_creation_fee, e.g. "3.000 HIVE"; witnesses can change it. */
export async function hiveAccountCreationFee(base: string, fetchImpl: Fetch = fetch): Promise<string> {
	const data = await gatewayGet(base, '/hive/chain-properties', fetchImpl)
	return data.accountCreationFee
}
