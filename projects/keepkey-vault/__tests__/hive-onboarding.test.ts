// KEEPKEY-187: self-serve Hive account creation when the sponsor refuses.
// The operation is signed outside the vault, so its JSON and the hive-uri
// bytes must be exact — pinned here against an independently computed vector.
import { describe, expect, test } from 'bun:test'
import {
	DEFAULT_KEY_ROTATION, b64u, buildAccountCreateOp, buildCreateClaimedAccountOp, buildKeyRotationOp,
	hiveSignUri, hiveSignerUrl, isValidHiveAccountName, isValidHivePublicKey, normalizeAuthority, normalizeHiveAccountName,
	operationJson, parseAccountAuthorities, planKeyRotation, rotationRoles, type HiveRoleKeys,
} from '../src/shared/hive-onboarding'
import { hiveAccountCreationFee, lookupHiveAccount } from '../src/bun/hive-chain'

const KEYS: HiveRoleKeys = {
	owner: 'STM5ownerKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
	active: 'STM6activeKeyBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
	posting: 'STM7postingKeyCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
	memo: 'STM8memoKeyDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
}
const auth = (k: string) => `{"weight_threshold":1,"account_auths":[],"key_auths":[["${k}",1]]}`

// Computed with Python's json.dumps(separators=(',',':')) + base64, then the hive-uri alphabet.
const ACCOUNT_CREATE_JSON = `["account_create",{"fee":"3.000 HIVE","creator":"skatehive","new_account_name":"sopadevs","owner":${auth(KEYS.owner)},"active":${auth(KEYS.active)},"posting":${auth(KEYS.posting)},"memo_key":"${KEYS.memo}","json_metadata":""}]`
const ACCOUNT_CREATE_B64U = 'WyJhY2NvdW50X2NyZWF0ZSIseyJmZWUiOiIzLjAwMCBISVZFIiwiY3JlYXRvciI6InNrYXRlaGl2ZSIsIm5ld19hY2NvdW50X25hbWUiOiJzb3BhZGV2cyIsIm93bmVyIjp7IndlaWdodF90aHJlc2hvbGQiOjEsImFjY291bnRfYXV0aHMiOltdLCJrZXlfYXV0aHMiOltbIlNUTTVvd25lcktleUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBIiwxXV19LCJhY3RpdmUiOnsid2VpZ2h0X3RocmVzaG9sZCI6MSwiYWNjb3VudF9hdXRocyI6W10sImtleV9hdXRocyI6W1siU1RNNmFjdGl2ZUtleUJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkIiLDFdXX0sInBvc3RpbmciOnsid2VpZ2h0X3RocmVzaG9sZCI6MSwiYWNjb3VudF9hdXRocyI6W10sImtleV9hdXRocyI6W1siU1RNN3Bvc3RpbmdLZXlDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0MiLDFdXX0sIm1lbW9fa2V5IjoiU1RNOG1lbW9LZXlEREREREREREREREREREREREREREREREREREREREREREREREREREQiLCJqc29uX21ldGFkYXRhIjoiIn1d'

describe('path A builders', () => {
	test('account_create: exact JSON with the four KeepKey keys', () => {
		const op = buildAccountCreateOp({ creator: 'skatehive', newAccountName: 'sopadevs', keys: KEYS, fee: '3.000 HIVE' })
		expect(JSON.stringify(op)).toBe(ACCOUNT_CREATE_JSON)
	})

	test('account_create carries the live fee when given', () => {
		const op = buildAccountCreateOp({ creator: 'a-payer', newAccountName: 'sopadevs', keys: KEYS, fee: '2.500 HIVE' })
		expect(op[1].fee).toBe('2.500 HIVE')
	})

	test('create_claimed_account: exact JSON, no fee, empty extensions', () => {
		const op = buildCreateClaimedAccountOp({ creator: 'skatehive', newAccountName: 'sopadevs', keys: KEYS })
		expect(JSON.stringify(op)).toBe(`["create_claimed_account",{"creator":"skatehive","new_account_name":"sopadevs","owner":${auth(KEYS.owner)},"active":${auth(KEYS.active)},"posting":${auth(KEYS.posting)},"memo_key":"${KEYS.memo}","json_metadata":"","extensions":[]}]`)
	})

	test('hive-uri and HiveSigner link encode the exact bytes', () => {
		const op = buildAccountCreateOp({ creator: 'skatehive', newAccountName: 'sopadevs', keys: KEYS, fee: '3.000 HIVE' })
		expect(hiveSignUri(op)).toBe(`hive://sign/op/${ACCOUNT_CREATE_B64U}`)
		expect(hiveSignUri(op, 'xvlad')).toBe(`hive://sign/op/${ACCOUNT_CREATE_B64U}?s=xvlad`)
		expect(hiveSignerUrl(op)).toBe(`https://hivesigner.com/sign/op/${ACCOUNT_CREATE_B64U}`)
		// Round-trip through the hive-uri decoder rules.
		const decoded = Buffer.from(ACCOUNT_CREATE_B64U.replace(/[-_.]/g, m => (m === '-' ? '+' : m === '_' ? '/' : '=')), 'base64').toString('utf8')
		expect(JSON.parse(decoded)).toEqual(op)
	})

	test('copy operation is the same op as pretty JSON', () => {
		const op = buildAccountCreateOp({ creator: 'skatehive', newAccountName: 'sopadevs', keys: KEYS, fee: '3.000 HIVE' })
		expect(JSON.parse(operationJson(op))).toEqual(JSON.parse(ACCOUNT_CREATE_JSON))
	})
})

describe('b64u (hive-uri alphabet)', () => {
	test('padding becomes "." and is kept', () => {
		expect(b64u('a')).toBe('YQ..')
		expect(b64u('ab')).toBe('YWI.')
		expect(b64u('abc')).toBe('YWJj')
	})
	test('"+" → "-" and "/" → "_"', () => {
		expect(Buffer.from('??>').toString('base64')).toBe('Pz8+')
		expect(b64u('??>')).toBe('Pz8-')
		expect(b64u('???')).toBe('Pz8_')
	})
	test('UTF-8, not Latin-1', () => {
		expect(b64u('ã')).toBe(Buffer.from('ã', 'utf8').toString('base64').replace(/=/g, '.'))
	})
})

describe('account names', () => {
	test('valid names', () => {
		for (const n of ['sopadevs', 'abc', 'skate-hive', 'a1b', 'name.two', 'abcdefghijklmnop']) expect(isValidHiveAccountName(n), n).toBe(true)
	})
	test('invalid names', () => {
		for (const n of ['ab', 'abcdefghijklmnopq', '1abc', 'abc-', 'Abc', 'ab.cd', 'a--b', 'abc..def', '', 'ab_c']) expect(isValidHiveAccountName(n), n).toBe(false)
	})
	test('normalizes "@Name " input', () => {
		expect(normalizeHiveAccountName(' @SopaDevs ')).toBe('sopadevs')
	})
})

const RAW_ACCOUNT = {
	name: 'sopadev', memo_key: 'STM8oldMemo', json_metadata: '{"profile":{"name":"Sopa"}}', posting_json_metadata: '{"profile":{}}',
	pending_claimed_accounts: '2', balance: '12.345 HIVE',
	owner: { weight_threshold: 1, account_auths: [], key_auths: [['STM5oldOwner', 1]] },
	active: { weight_threshold: '1', account_auths: [], key_auths: [['STM6oldActive', '1']] },
	posting: { weight_threshold: 1, account_auths: [['peakd.app', '1'], ['ecency.app', 1]], key_auths: [['STM7oldPosting', 1]] },
}

describe('get_accounts normalization', () => {
	test('string weights become numbers, account_auths sorted by name', () => {
		expect(normalizeAuthority(RAW_ACCOUNT.posting)).toEqual({ weight_threshold: 1, account_auths: [['ecency.app', 1], ['peakd.app', 1]], key_auths: [['STM7oldPosting', 1]] })
		const parsed = parseAccountAuthorities(RAW_ACCOUNT)
		expect(parsed.active).toEqual({ weight_threshold: 1, account_auths: [], key_auths: [['STM6oldActive', 1]] })
		expect(parsed.pending_claimed_accounts).toBe(2)
		expect(parsed.balance).toBe('12.345 HIVE')
	})
})

describe('path B: flow B (owner, active, memo to the KeepKey; posting kept)', () => {
	const account = parseAccountAuthorities(RAW_ACCOUNT)
	const META = `"json_metadata":"{\\"profile\\":{\\"name\\":\\"Sopa\\"}}"`

	test('default: one account_update with owner, active and memo, and no posting field', () => {
		const op = buildKeyRotationOp(account, KEYS, DEFAULT_KEY_ROTATION)
		expect(JSON.stringify(op)).toBe(`["account_update",{"account":"sopadev","owner":${auth(KEYS.owner)},"active":${auth(KEYS.active)},"memo_key":"${KEYS.memo}",${META}}]`)
		// Omitted on chain = unchanged: the posting key and peakd/ecency stay.
		expect('posting' in op[1]).toBe(false)
		expect('posting_json_metadata' in op[1]).toBe(false)
		expect(rotationRoles(DEFAULT_KEY_ROTATION)).toEqual(['owner', 'active', 'memo'])
	})

	test('keeping the old owner leaves owner out, so the active key can sign', () => {
		const op = buildKeyRotationOp(account, KEYS, { ...DEFAULT_KEY_ROTATION, moveOwner: false })
		expect(Object.keys(op[1])).toEqual(['account', 'active', 'memo_key', 'json_metadata'])
		expect(rotationRoles({ keepPosting: true, moveOwner: false })).toEqual(['active', 'memo'])
	})

	test('replacing posting too: apps are dropped unless ticked', () => {
		const replace = { ...DEFAULT_KEY_ROTATION, keepPosting: false }
		expect(buildKeyRotationOp(account, KEYS, replace)[1].posting).toEqual({ weight_threshold: 1, account_auths: [], key_auths: [[KEYS.posting, 1]] })
		expect((buildKeyRotationOp(account, KEYS, { ...replace, keepPostingAccountAuths: true })[1].posting as any).account_auths).toEqual([['ecency.app', 1], ['peakd.app', 1]])
		expect(rotationRoles(replace)).toEqual(['owner', 'active', 'posting', 'memo'])
	})

	test('defaults carry no account authority over', () => {
		expect(DEFAULT_KEY_ROTATION).toEqual({ keepPosting: true, moveOwner: true, keepPostingAccountAuths: false, keepActiveAccountAuths: false })
		const withActiveAuths = { ...account, active: normalizeAuthority({ weight_threshold: 1, account_auths: [['service', 1]], key_auths: [['STM6oldActive', 1]] }) }
		expect((buildKeyRotationOp(withActiveAuths, KEYS, DEFAULT_KEY_ROTATION)[1].active as any).account_auths).toEqual([])
	})

	test('multisig active: its account auths are dropped and listed, never offered to keep', () => {
		const multisig = { ...account, active: { weight_threshold: 2, account_auths: [['cosigner', 1]] as [string, number][], key_auths: [['STM6a', 1], ['STM6b', 1]] as [string, number][] } }
		const op = buildKeyRotationOp(multisig, KEYS, { ...DEFAULT_KEY_ROTATION, keepActiveAccountAuths: true })
		expect(op[1].active).toEqual({ weight_threshold: 1, account_auths: [], key_auths: [[KEYS.active, 1]] })
		expect(planKeyRotation(multisig, KEYS, DEFAULT_KEY_ROTATION)).toMatchObject({ droppedForMultisig: ['cosigner'], activeAccounts: [] })
	})

	test('multisig posting: untouched when kept; when replaced, dropped and not offered as "Keep"', () => {
		const multisigPosting = { ...account, posting: { weight_threshold: 2, account_auths: [['peakd.app', 1]] as [string, number][], key_auths: [['STM7a', 1], ['STM7b', 1]] as [string, number][] } }
		expect(planKeyRotation(multisigPosting, KEYS, DEFAULT_KEY_ROTATION)).toMatchObject({ droppedForMultisig: [], postingApps: [] })
		expect(planKeyRotation(multisigPosting, KEYS, { keepPosting: false, moveOwner: true })).toMatchObject({ droppedForMultisig: ['peakd.app'], postingApps: [] })
	})

	test('plan: apps only show when posting is replaced', () => {
		expect(planKeyRotation(account, KEYS, DEFAULT_KEY_ROTATION)).toMatchObject({ alreadyOnKeepKey: false, memoChanges: true, ownerOnKeepKey: false, postingApps: [] })
		expect(planKeyRotation(account, KEYS, { keepPosting: false, moveOwner: true }).postingApps).toEqual([['ecency.app', 1], ['peakd.app', 1]])
	})

	test('plan: already migrated means owner, active and memo are the KeepKey, whatever posting is', () => {
		const single = (k: string) => normalizeAuthority({ weight_threshold: 1, key_auths: [[k, 1]] })
		const migrated = { ...account, owner: single(KEYS.owner), active: single(KEYS.active), memo_key: KEYS.memo }
		expect(planKeyRotation(migrated, KEYS, DEFAULT_KEY_ROTATION).alreadyOnKeepKey).toBe(true)
		expect(planKeyRotation(migrated, KEYS, { keepPosting: false, moveOwner: true }).alreadyOnKeepKey).toBe(false)
		// Old owner still listed next to the KeepKey's: not on the KeepKey.
		const shared = { ...migrated, owner: normalizeAuthority({ weight_threshold: 1, key_auths: [[KEYS.owner, 1], ['STM5oldOwner', 1]] }) }
		expect(planKeyRotation(shared, KEYS, DEFAULT_KEY_ROTATION)).toMatchObject({ alreadyOnKeepKey: false, ownerOnKeepKey: false })
	})
})

describe('hive-chain (read-only, through the gateway)', () => {
	const BASE = 'https://gw.test'
	const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

	test('reads the account from the gateway, never a Hive node', async () => {
		const seen: string[] = []
		const fake = async (url: string) => { seen.push(url); return respond({ success: true, exists: true, account: RAW_ACCOUNT }) }
		const account = await lookupHiveAccount('sopadev', BASE, fake as any)
		expect(seen).toEqual(['https://gw.test/api/v1/hive/account-info/sopadev'])
		expect(account?.posting.account_auths).toEqual([['ecency.app', 1], ['peakd.app', 1]])
	})

	test('a missing account is null; an invalid name never hits the network', async () => {
		expect(await lookupHiveAccount('nobody-here', BASE, (async () => respond({ success: true, exists: false })) as any)).toBeNull()
		let called = false
		await expect(lookupHiveAccount('No_Such', BASE, (async () => { called = true; return respond({}) }) as any)).rejects.toThrow('Invalid Hive account name')
		expect(called).toBe(false)
	})

	test('a gateway failure throws: an outage is never "no such account"', async () => {
		await expect(lookupHiveAccount('sopadev', BASE, (async () => respond({ success: false, error: 'All Hive nodes failed' }, 502)) as any)).rejects.toThrow('All Hive nodes failed')
		await expect(lookupHiveAccount('sopadev', BASE, (async () => { throw new Error('offline') }) as any)).rejects.toThrow('offline')
	})

	test('creation fee from the gateway; a failure throws', async () => {
		expect(await hiveAccountCreationFee(BASE, (async () => respond({ success: true, accountCreationFee: '3.000 HIVE' })) as any)).toBe('3.000 HIVE')
		await expect(hiveAccountCreationFee(BASE, (async () => respond({ success: false, error: 'down' }, 502)) as any)).rejects.toThrow('down')
	})
})

test('Hive keys are shown on the device only from firmware 7.16 (7.15 cuts them short)', async () => {
	const { firmwareShowsFullHiveKeys } = await import('../src/shared/firmware-versions')
	expect([firmwareShowsFullHiveKeys('7.15.0'), firmwareShowsFullHiveKeys('7.16.0'), firmwareShowsFullHiveKeys('7.17.0'), firmwareShowsFullHiveKeys(undefined)]).toEqual([false, true, true, false])
})

describe('browser posting key (KeepKey Client) in the self-serve ops', () => {
	// Real STM keys: the order check needs genuine compressed points.
	const { secp256k1 } = require('@noble/curves/secp256k1')
	const { pubToStm, stmToPub } = require('../src/bun/hive-posting-authority')
	const stm = (n: number) => pubToStm(secp256k1.getPublicKey(new Uint8Array(32).fill(n), true))
	const REAL = { owner: stm(1), active: stm(2), posting: stm(3), memo: stm(4) }
	const BROWSER = stm(9)
	const byBytes = (a: string, b: string) => {
		const x = stmToPub(a), y = stmToPub(b)
		for (let i = 0; i < 33; i++) if (x[i] !== y[i]) return x[i] - y[i]
		return 0
	}
	const expectedKeyAuths = [[REAL.posting, 1], [BROWSER, 1]].sort((a: any, b: any) => byBytes(a[0], b[0]))

	test('account_create: posting = KeepKey + browser key, threshold 1, sorted by key bytes; owner/active untouched', () => {
		const op = buildAccountCreateOp({ fee: '3.000 HIVE', creator: 'payer', newAccountName: 'newbie', keys: REAL, browserPostingKey: BROWSER })
		expect(op[1].posting).toEqual({ weight_threshold: 1, account_auths: [], key_auths: expectedKeyAuths })
		expect(op[1].owner).toEqual({ weight_threshold: 1, account_auths: [], key_auths: [[REAL.owner, 1]] })
		expect(op[1].active).toEqual({ weight_threshold: 1, account_auths: [], key_auths: [[REAL.active, 1]] })
		expect(op[1].memo_key).toBe(REAL.memo)
	})

	test('create_claimed_account carries the same posting authority', () => {
		const op = buildCreateClaimedAccountOp({ creator: 'payer', newAccountName: 'newbie', keys: REAL, browserPostingKey: BROWSER })
		expect((op[1].posting as any).key_auths).toEqual(expectedKeyAuths)
	})

	test('without a browser key nothing changes', () => {
		const op = buildAccountCreateOp({ fee: '3.000 HIVE', creator: 'payer', newAccountName: 'newbie', keys: REAL })
		expect((op[1].posting as any).key_auths).toEqual([[REAL.posting, 1]])
	})

	test('bring-your-account rotation keeps apps and adds the browser key', () => {
		const account = parseAccountAuthorities({ ...RAW_ACCOUNT })
		const op = buildKeyRotationOp(account, REAL, { keepPosting: false, moveOwner: false, keepPostingAccountAuths: true, keepActiveAccountAuths: true, browserPostingKey: BROWSER })
		expect(op[1].posting).toEqual({ weight_threshold: 1, account_auths: [['ecency.app', 1], ['peakd.app', 1]], key_auths: expectedKeyAuths })
		expect((op[1].active as any).key_auths).toEqual([[REAL.active, 1]])
		expect('owner' in op[1]).toBe(false)
	})

	test('isValidHivePublicKey checks the shape and length', () => {
		expect(isValidHivePublicKey(BROWSER)).toBe(true)
		expect(isValidHivePublicKey(BROWSER.slice(0, -1) + (BROWSER.endsWith('a') ? 'b' : 'a'))).toBe(false)
		expect(() => buildAccountCreateOp({ fee: '3.000 HIVE', creator: 'payer', newAccountName: 'newbie', keys: REAL, browserPostingKey: 'STMnope' })).toThrow()
		expect(isValidHivePublicKey('STMnope')).toBe(false)
		expect(isValidHivePublicKey('')).toBe(false)
	})
})
