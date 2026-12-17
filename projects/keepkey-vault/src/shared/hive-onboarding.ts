/**
 * Hive onboarding without the sponsor (KEEPKEY-187 / KEEPKEY-188).
 *
 * When Pioneer's sponsor refuses (any 409, or an error) the user is never
 * stuck. Two self-serve paths, both signed OUTSIDE the vault by a wallet that
 * already holds a Hive key (Hive Keychain, HiveSigner, …):
 *
 *  A) Pay for your own account — someone with HIVE (the user or a friend)
 *     signs `account_create` (or `create_claimed_account` when they hold an
 *     account-creation token) that installs this KeepKey's four public keys.
 *  B) Bring your Hive account (owner goal 11-29, "flow B") — one
 *     `account_update` moves owner, active and memo to this KeepKey and, by
 *     default, leaves posting (and the apps on it) exactly as it is, so the
 *     user keeps posting from Keychain / PeakD. Moving owner needs the
 *     account's current owner key or master password to sign. Keeping the old
 *     owner, or replacing posting too, are explicit choices.
 *
 * The vault never sees a private key here. It only builds the operation and
 * hands it over as a HiveSigner link, a hive-uri QR, or JSON. Every key it
 * puts in an operation is first shown on the KeepKey (hiveShowRoleKey).
 *
 * Wallet support (Skate Wallet team, 2026-11-26): the Keychain / Skate Wallet
 * EXTENSION does not open account_create or account_update from hive:// links
 * (its "keychainify" handles only transfer-type ops), so HiveSigner is the
 * primary route. Keychain MOBILE QR support for these ops is unconfirmed.
 *
 * Formats (hive-uri README, openhive-network/hive-uri; HiveSigner docs,
 * hivesigner.com/docs/sign-links):
 *   hive://sign/op/<b64u(JSON op)>              — op = [name, params]
 *   https://hivesigner.com/sign/op/<same b64u>  — HiveSigner picks the key from the op
 *   b64u = base64 with "+"→"-", "/"→"_" and "=" padding → "." (padding kept)
 */

import bs58 from 'bs58'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { secp256k1 } from '@noble/curves/secp256k1'

export type HiveRoleKeys = { owner: string; active: string; posting: string; memo: string }
export type HiveAuthority = {
	weight_threshold: number
	account_auths: [string, number][]
	key_auths: [string, number][]
}
/** The parts of condenser_api.get_accounts the two paths need. */
export type HiveAccountAuthorities = {
	name: string
	owner: HiveAuthority
	active: HiveAuthority
	posting: HiveAuthority
	memo_key: string
	json_metadata: string
	posting_json_metadata?: string
	/** Account-creation tokens (ACT) held, from condenser_api.get_accounts. */
	pending_claimed_accounts?: number
	/** Liquid balance, e.g. "12.345 HIVE". */
	balance?: string
}
export type HiveOperation = [string, Record<string, unknown>]

/** Firmware below 7.16 cuts a Hive key short on its screen, so it can't be checked there. */
export const HIVE_KEY_DISPLAY_FIRMWARE_ERROR = 'Your KeepKey needs firmware 7.16 or newer to show these keys in full. Update it, then check the keys.'

/**
 * Hive account-name rules (hived `is_valid_account_name`): 3–16 chars total,
 * dot-separated segments of ≥3 chars, each starting with a letter, then
 * lowercase letters, digits or hyphens, never ending with a hyphen.
 */
export function isValidHiveAccountName(name: string): boolean {
	if (typeof name !== 'string' || name.length < 3 || name.length > 16) return false
	return name.split('.').every(seg => /^[a-z][a-z0-9-]{1,}[a-z0-9]$/.test(seg) && !seg.includes('--'))
}

/** Normalizes user input "@Name " → "name". */
export const normalizeHiveAccountName = (input: string): string => input.trim().replace(/^@/, '').toLowerCase()

/** Single-key authority: this KeepKey's key alone satisfies it. */
export const singleKeyAuthority = (pubkey: string, accountAuths: [string, number][] = []): HiveAuthority => ({
	weight_threshold: 1,
	account_auths: sortAuths(accountAuths),
	key_auths: [[pubkey, 1]],
})

/**
 * Posting authority for this KeepKey plus, optionally, the KeepKey Client's
 * browser posting key (threshold 1: either key can post). hived orders
 * key_auths by the compressed key bytes — not the STM string — and rejects or
 * mis-verifies an unsorted authority, so the two are ordered by bytes here.
 */
export function postingAuthority(keepkeyPosting: string, browserPosting?: string, accountAuths: [string, number][] = []): HiveAuthority {
	const base = singleKeyAuthority(keepkeyPosting, accountAuths)
	if (!browserPosting || browserPosting === keepkeyPosting) return base
	if (!isValidHivePublicKey(browserPosting) || !isValidHivePublicKey(keepkeyPosting)) throw new Error('Invalid Hive posting key')
	const bytes = (k: string) => bs58.decode(k.slice(3)).slice(0, 33)
	const cmp = (a: string, b: string) => {
		const x = bytes(a), y = bytes(b)
		for (let i = 0; i < 33; i++) if (x[i] !== y[i]) return x[i] - y[i]
		return 0
	}
	return { ...base, key_auths: [[keepkeyPosting, 1] as [string, number], [browserPosting, 1] as [string, number]].sort((a, b) => cmp(a[0], b[0])) }
}

/** STM key with a valid ripemd160 checksum (the KeepKey Client shows its key in this form). */
export function isValidHivePublicKey(stm: string): boolean {
	if (typeof stm !== 'string' || !/^STM[1-9A-HJ-NP-Za-km-z]{48,52}$/.test(stm)) return false
	try {
		const raw = bs58.decode(stm.slice(3))
		if (raw.length !== 37) return false
		const pub = raw.slice(0, 33)
		secp256k1.ProjectivePoint.fromHex(pub)
		return ripemd160(pub).slice(0, 4).every((b, i) => b === raw[33 + i])
	} catch {
		return false
	}
}

// account_auths must be sorted by name or the node rejects the authority
// ("authority must be sorted"). key_auths sort by compressed-key bytes, not the
// STM string — irrelevant here because every authority built has one key.
const sortAuths = <T extends [string, number]>(auths: T[]): T[] =>
	auths.slice().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

/** get_accounts sometimes returns weights as strings; re-sent ops need numbers. */
export function normalizeAuthority(raw: any): HiveAuthority {
	const pairs = (list: any): [string, number][] =>
		Array.isArray(list) ? list.map((p: any) => [String(p?.[0] ?? ''), Number(p?.[1] ?? 0)] as [string, number]) : []
	return {
		weight_threshold: Number(raw?.weight_threshold ?? 1),
		account_auths: sortAuths(pairs(raw?.account_auths)),
		key_auths: pairs(raw?.key_auths),
	}
}

/** condenser_api.get_accounts row → the fields the two paths use. */
export function parseAccountAuthorities(raw: any): HiveAccountAuthorities {
	return {
		name: String(raw?.name ?? ''),
		owner: normalizeAuthority(raw?.owner),
		active: normalizeAuthority(raw?.active),
		posting: normalizeAuthority(raw?.posting),
		memo_key: String(raw?.memo_key ?? ''),
		json_metadata: typeof raw?.json_metadata === 'string' ? raw.json_metadata : '',
		posting_json_metadata: typeof raw?.posting_json_metadata === 'string' ? raw.posting_json_metadata : undefined,
		pending_claimed_accounts: Number(raw?.pending_claimed_accounts ?? 0),
		balance: typeof raw?.balance === 'string' ? raw.balance : undefined,
	}
}

/** Path A: the payer spends the creation fee in HIVE. */
/** Path A. `fee` is the chain's live account creation fee (never a guessed default). */
export function buildAccountCreateOp({ creator, newAccountName, keys, fee, browserPostingKey }: {
	creator: string; newAccountName: string; keys: HiveRoleKeys; fee: string; browserPostingKey?: string
}): HiveOperation {
	return ['account_create', {
		fee,
		creator,
		new_account_name: newAccountName,
		owner: singleKeyAuthority(keys.owner),
		active: singleKeyAuthority(keys.active),
		posting: postingAuthority(keys.posting, browserPostingKey),
		memo_key: keys.memo,
		json_metadata: '',
	}]
}

/** Path A, alternative: the payer spends one account-creation token (ACT), no HIVE. */
export function buildCreateClaimedAccountOp({ creator, newAccountName, keys, browserPostingKey }: {
	creator: string; newAccountName: string; keys: HiveRoleKeys; browserPostingKey?: string
}): HiveOperation {
	return ['create_claimed_account', {
		creator,
		new_account_name: newAccountName,
		owner: singleKeyAuthority(keys.owner),
		active: singleKeyAuthority(keys.active),
		posting: postingAuthority(keys.posting, browserPostingKey),
		memo_key: keys.memo,
		json_metadata: '',
		extensions: [],
	}]
}

export type KeyRotationOptions = {
	/** Leave posting, its keys and its apps untouched (omitted from the op). */
	keepPosting: boolean
	/** Move owner to the KeepKey too; the op then needs the OWNER authority. */
	moveOwner: boolean
	/** Keep accounts (apps) authorized on posting, e.g. ["ecency.app", 1]. Only when posting is replaced. */
	keepPostingAccountAuths: boolean
	/** Keep accounts authorized on active (rare: multisig / services). */
	keepActiveAccountAuths: boolean
	/** KeepKey Client browser posting key to authorize alongside the KeepKey's. */
	browserPostingKey?: string
}

/** Flow B. Account authorities are never carried over unless the user ticks them. */
export const DEFAULT_KEY_ROTATION: KeyRotationOptions = {
	keepPosting: true, moveOwner: true, keepPostingAccountAuths: false, keepActiveAccountAuths: false,
}

/**
 * Account authorities are only carried over from a plain single-signature
 * authority (threshold 1). From a multisig (threshold > 1) the new authority
 * has threshold 1, so an account that used to need a co-signer would gain
 * full control alone — those are dropped instead.
 */
const carriedAccountAuths = (auth: HiveAuthority, keep: boolean): [string, number][] =>
	keep && auth.weight_threshold === 1 ? auth.account_auths : []

/**
 * Path B. In account_update every authority is optional except memo_key; an
 * omitted one stays exactly as it is on chain. With `owner` hived requires the
 * OWNER authority, without it the ACTIVE authority
 * (get_required_active_authorities: `if( !owner )`). json_metadata is passed
 * through unchanged; posting_json_metadata is not a field of account_update.
 */
export function buildKeyRotationOp(account: HiveAccountAuthorities, keys: HiveRoleKeys, opts: KeyRotationOptions): HiveOperation {
	return ['account_update', {
		account: account.name,
		...(opts.moveOwner ? { owner: singleKeyAuthority(keys.owner) } : {}),
		active: singleKeyAuthority(keys.active, carriedAccountAuths(account.active, opts.keepActiveAccountAuths)),
		...(opts.keepPosting ? {} : { posting: postingAuthority(keys.posting, opts.browserPostingKey, carriedAccountAuths(account.posting, opts.keepPostingAccountAuths)) }),
		memo_key: keys.memo,
		json_metadata: account.json_metadata ?? '',
	}]
}

/** The device keys an operation installs, in the order the KeepKey shows them. */
export function rotationRoles(opts: Pick<KeyRotationOptions, 'keepPosting' | 'moveOwner'>): (keyof HiveRoleKeys)[] {
	return [...(opts.moveOwner ? ['owner' as const] : []), 'active', ...(opts.keepPosting ? [] : ['posting' as const]), 'memo']
}

export type KeyRotationPlan = {
	alreadyOnKeepKey: boolean
	activeKeys: number
	postingKeys: number
	memoChanges: boolean
	ownerOnKeepKey: boolean
	/** Apps on posting that can be kept (single-signature posting being replaced). */
	postingApps: [string, number][]
	/** Accounts on active that can be kept (single-signature active). */
	activeAccounts: [string, number][]
	/** Account authorities removed because their authority is multisig (threshold ≠ 1). */
	droppedForMultisig: string[]
}

/** What the rotation changes, for the review list. Only authorities the op replaces count. */
export function planKeyRotation(account: HiveAccountAuthorities, keys: HiveRoleKeys, opts: Pick<KeyRotationOptions, 'keepPosting' | 'moveOwner'>): KeyRotationPlan {
	const only = (auth: HiveAuthority, key: string) => auth.key_auths.length === 1 && auth.key_auths[0][0] === key
	const replaced = [account.active, ...(opts.keepPosting ? [] : [account.posting])]
	const dropped = replaced.filter(a => a.weight_threshold !== 1).flatMap(a => a.account_auths.map(([name]) => name))
	const keepable = (auth: HiveAuthority) => (auth.weight_threshold === 1 ? auth.account_auths : [])
	return {
		alreadyOnKeepKey: only(account.active, keys.active) && account.memo_key === keys.memo
			&& (!opts.moveOwner || only(account.owner, keys.owner))
			&& (opts.keepPosting || only(account.posting, keys.posting)),
		activeKeys: account.active.key_auths.length,
		postingKeys: account.posting.key_auths.length,
		memoChanges: account.memo_key !== keys.memo,
		ownerOnKeepKey: only(account.owner, keys.owner),
		postingApps: opts.keepPosting ? [] : keepable(account.posting),
		activeAccounts: keepable(account.active),
		droppedForMultisig: [...new Set(dropped)],
	}
}

/** Base64 of the UTF-8 bytes with the hive-uri URL-safe alphabet ("=" → "."). */
export function b64u(text: string): string {
	const bytes = new TextEncoder().encode(text)
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary).replace(/[+/=]/g, m => (m === '+' ? '-' : m === '/' ? '_' : '.'))
}

/** hive-uri (github.com/openhive-network/hive-uri): `?s=<account>` names the signer.
 *  Without it Hive Keychain mobile shows "@undefined" and can't pick the key. */
export const hiveSignUri = (op: HiveOperation, signer?: string): string =>
	`hive://sign/op/${b64u(JSON.stringify(op))}${signer ? `?s=${encodeURIComponent(signer)}` : ''}`
export const hiveSignerUrl = (op: HiveOperation): string => `https://hivesigner.com/sign/op/${b64u(JSON.stringify(op))}`
/** Pretty JSON for "copy operation" (Keychain / any broadcast tool). */
export const operationJson = (op: HiveOperation): string => JSON.stringify(op, null, 2)
