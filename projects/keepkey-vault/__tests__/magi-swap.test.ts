import { describe, expect, test, beforeEach } from 'bun:test'
import { createHash } from 'node:crypto'
import {
	MAGI_ROUTES, findMagiRoute, isValidBtcAddress, magiRouteAvailability,
} from '../src/shared/magi-config'
import {
	truncateAmount, toRaw, fromRaw, splitMagiOps, readSwapPayload, quoteMagiHiveOut,
	isPreDepositSimArtifact, executeMagiHiveOut, previewMagiRetry, executeReviewedMagiRetry, withdrawFromMagi,
	getMagiBtcDeposit, clearMagiDepositAddressCache, HIVE_RC_PER_TX_ESTIMATE, assertMagiTerms,
	type MagiSdk, type MagiSwapRecord, type MagiExecDeps,
} from '../src/bun/swap/magi'
import { buildMagiWithdrawOp, createGatewayMagiLedger, formatMilli, type MagiLedger } from '../src/bun/swap/magi-ledger'
import { getHiveOpsCapability } from '../src/bun/hive-ops-capability'
import { assembleSignedHiveTx, hiveTxId, broadcastSignedHiveTx, HiveSubmissionUnknown } from '../src/bun/txbuilder/hive-broadcast'
import { HIVE_MAINNET_CHAIN_ID, type HiveOpTuple } from '../src/bun/txbuilder/hive-ops'
import { hiveRcReader, liquidHiveBalance, loadMagiSdk } from '../src/bun/swap/magi-sdk'

const USER = 'vladtest'
const BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'

/** Ops shaped like crosschain-sdk 0.0.3 buildQuickSwap output. */
function magiOps(params: { amount?: string; asset?: 'HIVE' | 'HBD'; assetOut?: string; recipient?: string; from?: string; rcLimit?: number; minimum?: string; referral?: { beneficiary: string; ref_bps: number } } = {}): HiveOpTuple[] {
	const from = params.from ?? USER
	const asset = params.asset ?? 'HIVE'
	return [
		['transfer', { from, to: 'vsc.gateway', amount: `${params.amount ?? '100.000'} ${asset}`, memo: `to=${from}` }],
		['custom_json', {
			required_auths: [from], required_posting_auths: [], id: 'vsc.call',
			json: JSON.stringify({
				net_id: 'vsc-mainnet', caller: `hive:${from}`, contract_id: 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45', action: 'execute',
				payload: JSON.stringify({ type: 'swap', version: '1.0.0', asset_in: asset, asset_out: params.assetOut ?? 'BTC', destination_chain: !params.assetOut || params.assetOut === 'BTC' ? 'BTC' : 'HIVE', amount_in: toRaw(params.amount ?? '100.000', asset).toString(), min_amount_out: params.minimum ?? '6096', recipient: params.recipient ?? BTC, ...params.referral }),
				rc_limit: params.rcLimit ?? 10000,
				intents: [{ type: 'transfer.allow', args: { limit: params.amount ?? '100.000', token: asset.toLowerCase() } }],
			}),
		}],
	]
}

function withRcLimit(op: HiveOpTuple, rcLimit: number): HiveOpTuple {
	const call = JSON.parse(op[1].json)
	return ['custom_json', { ...op[1], json: JSON.stringify({ ...call, rc_limit: rcLimit }) }]
}
const rcLimitOf = (op: HiveOpTuple) => JSON.parse(op[1].json).rc_limit

function fakeSdk(over: Partial<{ expectedOutput: bigint; minAmountOut: bigint; referralApplied: boolean; liquid: bigint | null; rc: any; ops: HiveOpTuple[]; referral: { beneficiary: string; ref_bps: number } }> = {}) {
	const calls: any[] = []
	const sdk: MagiSdk = {
		async buildQuickSwap(input) {
			calls.push(input)
			const applied = over.referralApplied ?? false
			const referral = over.referral
			return {
				ops: over.ops ?? magiOps({ amount: formatMilli(toRaw(String(input.amountIn), input.assetIn)), minimum: over.minAmountOut?.toString(), asset: input.assetIn, assetOut: input.assetOut, recipient: input.recipient, referral }),
				preview: { expectedOutput: over.expectedOutput ?? 6127n, minAmountOut: over.minAmountOut ?? 6096n, totalFee: 10n, hops: 1 },
				referralApplied: applied,
			}
		},
		coinAmount: (d) => d,
		getLiquidBalance: async () => (over.liquid === undefined ? 250_000n : over.liquid),
		checkSwapRc: async () => over.rc ?? { simOk: true, rcUsed: 7000n, rcAvailable: 20_000n, sufficient: true, broadcastRcLimit: 9000 },
		requiredRc: (op) => BigInt(rcLimitOf(op) || 10_000),
		withSwapOpRcLimit: withRcLimit,
		getBtcDepositAddress: async () => ({ address: '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy' }),
	}
	return { sdk, calls }
}
const richRc = { currentMana: async () => ({ current: HIVE_RC_PER_TX_ESTIMATE * 10n, max: HIVE_RC_PER_TX_ESTIMATE * 20n }) }

describe('magi config', () => {
	test('six routes, Hive-out signed on device, BTC-in as a deposit', () => {
		expect(MAGI_ROUTES).toHaveLength(6)
		expect(findMagiRoute('HIVE', 'HBD')?.kind).toBe('hive-ops')
		expect(findMagiRoute('HBD', 'BTC')?.kind).toBe('hive-ops')
		expect(findMagiRoute('BTC', 'HBD')?.kind).toBe('btc-deposit')
		expect(findMagiRoute('BTC', 'BTC')).toBeNull()
	})
	test('rejects a Bitcoin checksum typo', () => {
		expect(isValidBtcAddress(BTC.slice(0, -1) + 'z')).toBe(false)
		expect(isValidBtcAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLz')).toBe(false)
	})
	test('accepts Bitcoin addresses and rejects extended public keys', () => {
		expect(isValidBtcAddress(BTC)).toBe(true)
		expect(isValidBtcAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe(true)
		expect(isValidBtcAddress('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs')).toBe(false)
		expect(isValidBtcAddress('')).toBe(false)
	})
	test('gate: BTC-in always open; Hive-out needs HiveSignOperations, and unknown blocks', () => {
		const out = findMagiRoute('HIVE', 'BTC')!, inn = findMagiRoute('BTC', 'HIVE')!
		expect(magiRouteAvailability(inn, 'unsupported').available).toBe(true)
		expect(magiRouteAvailability(out, 'supported').available).toBe(true)
		expect(magiRouteAvailability(out, 'unsupported')).toMatchObject({ available: false, reason: expect.stringContaining('HiveSignOperations') })
		expect(magiRouteAvailability(out, 'unknown')).toMatchObject({ available: false, reason: expect.stringContaining('Unlock') })
	})
	test('firmware and signing method required, no capability probe', () => {
		let calls = 0
		const wallet = { hiveSignOperations() { calls++ } }
		const ready = { state: 'ready', firmwareVersion: '7.17.0' }
		expect(getHiveOpsCapability(ready, wallet)).toBe('supported')
		expect(getHiveOpsCapability(ready, {})).toBe('unsupported')
		expect(getHiveOpsCapability({ ...ready, firmwareVersion: '7.14.2' }, wallet)).toBe('unsupported')
		expect(getHiveOpsCapability({ ...ready, state: 'locked' }, wallet)).toBe('unknown')
		expect(calls).toBe(0)
	})
})

describe('amounts', () => {
	test('truncate, never round up', () => {
		expect(truncateAmount('1.23456', 'HIVE')).toBe('1.234')
		expect(truncateAmount('2', 'HBD')).toBe('2.000')
		expect(toRaw('1.2349', 'HIVE')).toBe(1234n)
		expect(fromRaw(6127n, 'BTC')).toBe('0.00006127')
		expect(() => truncateAmount('1e3', 'HIVE')).toThrow()
	})
})

describe('splitMagiOps', () => {
	test('splits the deposit transfer from the active vsc.call swap', () => {
		const { deposit, swap } = splitMagiOps(magiOps(), USER)
		expect(deposit[0]).toBe('transfer')
		expect(swap[1].id).toBe('vsc.call')
		expect(readSwapPayload(swap)).toMatchObject({ type: 'swap', recipient: BTC })
	})
	test('refuses anything that is not exactly [transfer to the gateway, active vsc.call by the same user]', () => {
		expect(() => splitMagiOps(magiOps().slice(0, 1), USER)).toThrow()
		expect(() => splitMagiOps(magiOps({ from: 'mallory' }), USER)).toThrow(/sender|same account/)
		const wrongTo = magiOps(); wrongTo[0] = ['transfer', { ...wrongTo[0]![1], to: 'mallory' }]
		expect(() => splitMagiOps(wrongTo, USER)).toThrow(/recipient/)
		const posting = magiOps(); posting[1] = ['custom_json', { ...posting[1]![1], required_auths: [], required_posting_auths: [USER] }]
		expect(() => splitMagiOps(posting, USER)).toThrow()
		const otherId = magiOps(); otherId[1] = ['custom_json', { ...otherId[1]![1], id: 'vsc.withdraw' }]
		expect(() => splitMagiOps(otherId, USER)).toThrow(/id/)
	})
})

describe('quoteMagiHiveOut', () => {
	const base = { hiveRc: richRc, capability: 'supported' as const, username: USER }

	test('quotes HIVE to BTC without a referral and tightens rc_limit from the simulation', async () => {
		const { sdk, calls } = fakeSdk()
		const q = await quoteMagiHiveOut({ ...base, sdk, from: 'HIVE', to: 'BTC', amount: '100', btcAddress: BTC })
		expect(calls[0]).toMatchObject({ username: USER, assetIn: 'HIVE', assetOut: 'BTC', recipient: BTC, slippageBps: 50 })
		expect(q).toMatchObject({ provider: 'Magi', expectedOut: '0.00006127', minOut: '0.00006096', referralBps: 0, simDeferred: false })
		expect(q.blockReason).toBeUndefined()
		expect(rcLimitOf(q.ops.swap)).toBe(9000)
	})
	test('HBD to HIVE: recipient is the user, no referral', async () => {
		const { sdk, calls } = fakeSdk({ expectedOutput: 4_000n, minAmountOut: 3_980n })
		const q = await quoteMagiHiveOut({ ...base, sdk, from: 'HBD', to: 'HIVE', amount: '1' })
		expect(calls[0]).toMatchObject({ assetIn: 'HBD', assetOut: 'HIVE', recipient: `hive:${USER}` })
		expect(q).toMatchObject({ referralBps: 0, expectedOut: '4.000', minOut: '3.980' })
	})
	test('keeps the quote visible but blocks it: firmware, liquid balance, Hive RC, Magi RC', async () => {
		const p = { ...base, from: 'HIVE' as const, to: 'BTC' as const, amount: '100', btcAddress: BTC }
		expect((await quoteMagiHiveOut({ ...p, sdk: fakeSdk().sdk, capability: 'unsupported' })).blockReason).toMatch(/HiveSignOperations/)
		expect((await quoteMagiHiveOut({ ...p, sdk: fakeSdk({ liquid: 50_000n }).sdk })).blockReason).toMatch(/Not enough liquid HIVE/)
		expect((await quoteMagiHiveOut({ ...p, sdk: fakeSdk().sdk, hiveRc: { currentMana: async () => ({ current: HIVE_RC_PER_TX_ESTIMATE, max: 120n * HIVE_RC_PER_TX_ESTIMATE }) } })).blockReason)
			.toMatch(/about 2\.0 billion RC short\. Power up some HIVE, or wait about 1 h/)
		const lowMagiRc = fakeSdk({ rc: { simOk: true, rcUsed: 1n, rcAvailable: 4_000n, sufficient: false, broadcastRcLimit: 9000 } })
		expect((await quoteMagiHiveOut({ ...p, sdk: lowMagiRc.sdk })).blockReason).toMatch(/Magi Resource Credits/)
	})
	test('ignores the expected pre-deposit simulation failures but blocks a real one', async () => {
		const p = { ...base, from: 'HBD' as const, to: 'BTC' as const, amount: '1', btcAddress: BTC }
		for (const rc of [
			{ simOk: false, err: 'ledger_error', errMsg: 'insufficient balance', rcAvailable: 20_000n },
			{ simOk: false, err: 'gas_limit_hit', errMsg: 'cost limit exceeded', rcAvailable: 20_000n },
		]) {
			const q = await quoteMagiHiveOut({ ...p, sdk: fakeSdk({ rc }).sdk })
			expect(q.blockReason).toBeUndefined()
			expect(q.simDeferred).toBe(true)
			expect(rcLimitOf(q.ops.swap)).toBe(10000) // untouched until the real sim
		}
		const real = await quoteMagiHiveOut({ ...p, sdk: fakeSdk({ rc: { simOk: false, err: 'contract_error', errMsg: 'min out', rcAvailable: 20_000n } }).sdk })
		expect(real.blockReason).toMatch(/Magi cannot run this swap/)
		expect(isPreDepositSimArtifact({ simOk: true })).toBe(false)
	})
	test('refuses without a Bitcoin address, without liquidity, or on a BTC-in pair', async () => {
		const { sdk } = fakeSdk()
		await expect(quoteMagiHiveOut({ ...base, sdk, from: 'HIVE', to: 'BTC', amount: '1', btcAddress: 'xpub123' })).rejects.toThrow(/valid Bitcoin address/)
		await expect(quoteMagiHiveOut({ ...base, sdk: fakeSdk({ expectedOutput: 0n }).sdk, from: 'HIVE', to: 'BTC', amount: '1', btcAddress: BTC })).rejects.toThrow(/No route/)
		await expect(quoteMagiHiveOut({ ...base, sdk, from: 'HIVE', to: 'HIVE' as any, amount: '1' })).rejects.toThrow(/no HIVE → HIVE route/)
	})
})

// ── Execution ───────────────────────────────────────────────────────

function execHarness(over: Partial<MagiExecDeps> & { sdkOver?: Parameters<typeof fakeSdk>[0]; credited?: boolean } = {}) {
	const saved: MagiSwapRecord[] = []
	const device: string[] = []
	let t = 0
	const ledger: MagiLedger = {
		getBalance: async () => ({ hive: 100_000n, hbd: 0n }),
		isDepositCredited: async () => over.credited ?? true,
		listWithdrawals: async () => [],
		buildWithdraw: buildMagiWithdrawOp,
	}
	const deps: MagiExecDeps = {
		signAndBroadcastDeposit: async (op) => { device.push(`HiveSignTx:${op[0]}`); return { txid: 'a'.repeat(40) } },
		signAndBroadcastOps: async (ops) => { device.push(`HiveSignOperations:${ops.map(o => o[0] === 'custom_json' ? o[1].id : o[0]).join(',')}`); return { txid: 'b'.repeat(40) } },
		getCapability: async () => 'supported',
		sdk: fakeSdk(over.sdkOver).sdk,
		hiveRc: richRc,
		ledger,
		save: (r) => { saved.push(r) },
		sleep: async (ms) => { t += ms },
		now: () => t,
		creditTimeoutMs: 10_000,
		...over,
	}
	return { deps, saved, device }
}

async function quote(sdkOver?: Parameters<typeof fakeSdk>[0]) {
	return quoteMagiHiveOut({ sdk: fakeSdk(sdkOver).sdk, hiveRc: richRc, capability: 'supported', username: USER, from: 'HIVE', to: 'BTC', amount: '100', btcAddress: BTC })
}

describe('executeMagiHiveOut: two device transactions', () => {
	test('deposit on HiveSignTx, then the swap on HiveSignOperations after the credit', async () => {
		const { deps, saved, device } = execHarness()
		const r = await executeMagiHiveOut(await quote(), deps, 'swap-1')
		expect(device).toEqual(['HiveSignTx:transfer', 'HiveSignOperations:vsc.call'])
		expect(r).toMatchObject({ stage: 'swap-sent', depositTxId: 'a'.repeat(40), swapTxId: 'b'.repeat(40) })
		expect(saved.map(s => s.stage)).toEqual(['signing-deposit', 'deposit-sent', 'deposit-credited', 'signing-swap', 'swap-sent'])
	})
	test('nothing is signed when the firmware cannot do step 2', async () => {
		for (const cap of ['unsupported', 'unknown'] as const) {
			const { deps, device } = execHarness({ getCapability: async () => cap })
			await expect(executeMagiHiveOut(await quote(), deps, 'x')).rejects.toThrow()
			expect(device).toEqual([])
		}
	})
	test('nothing is signed when Hive RC cannot cover both transactions', async () => {
		const { deps, device } = execHarness({ hiveRc: { currentMana: async () => ({ current: 1n, max: 1n }) } })
		await expect(executeMagiHiveOut(await quote(), deps, 'x')).rejects.toThrow(/Resource Credits/)
		expect(device).toEqual([])
	})
	test('a blocked quote never executes', async () => {
		const { deps, device } = execHarness()
		await expect(executeMagiHiveOut({ ...(await quote()), blockReason: 'nope' }, deps, 'x')).rejects.toThrow('nope')
		expect(device).toEqual([])
	})
	test('deposit cancelled on device: rethrows, nothing moved', async () => {
		const { deps, saved } = execHarness({ signAndBroadcastDeposit: async () => { throw new Error('Action cancelled') } })
		await expect(executeMagiHiveOut(await quote(), deps, 'x')).rejects.toThrow('Action cancelled')
		expect(saved.at(-1)?.stage).toBe('cancelled')
	})
	test('deposit never credited: needs attention, swap not signed', async () => {
		const { deps, device, saved } = execHarness({ credited: false })
		const r = await executeMagiHiveOut(await quote(), deps, 'x')
		expect(r.stage).toBe('needs-attention')
		expect(r.attention).toMatch(/hasn't credited/)
		expect(device).toEqual(['HiveSignTx:transfer'])
		expect(saved.at(-1)?.stage).toBe('needs-attention')
	})
	test('swap simulation fails after the credit: funds are in the Magi balance, user told', async () => {
		const { deps, device } = execHarness({ sdkOver: { rc: { simOk: false, err: 'contract_error', errMsg: 'min out not met', rcAvailable: 20_000n } } })
		const r = await executeMagiHiveOut(await quote(), deps, 'x')
		expect(r.stage).toBe('needs-attention')
		expect(r.attention).toMatch(/in your Magi balance.*withdraw/)
		expect(device).toEqual(['HiveSignTx:transfer'])
	})
	test('swap rejected on the device: needs attention, not a silent stop', async () => {
		const { deps } = execHarness({ signAndBroadcastOps: async () => { throw new Error('Action cancelled') } })
		const r = await executeMagiHiveOut(await quote(), deps, 'x')
		expect(r).toMatchObject({ stage: 'needs-attention', attention: expect.stringContaining('was not sent') })
	})
	test('the swap is signed with the rc_limit from the post-deposit simulation', async () => {
		let signed: HiveOpTuple[] = []
		const { deps } = execHarness({
			sdkOver: { rc: { simOk: true, rcUsed: 100n, rcAvailable: 20_000n, sufficient: true, broadcastRcLimit: 125 } },
			signAndBroadcastOps: async (ops) => { signed = ops; return { txid: 'c'.repeat(40) } },
		})
		await executeMagiHiveOut(await quote(), deps, 'x')
		expect(rcLimitOf(signed[0]!)).toBe(125)
	})
})

describe('recovery', () => {
	const stuck: MagiSwapRecord = { id: 's', username: USER, from: 'HIVE', to: 'BTC', amountIn: '100.000', minOut: '0.00006096', recipient: BTC, stage: 'needs-attention', depositTxId: 'a'.repeat(40), updatedAt: 0 }

	test('retry runs only step 2 with a fresh swap op', async () => {
		const { deps, device } = execHarness()
		const review = await previewMagiRetry(stuck, deps)
		expect(device).toEqual([])
		expect(review.record.minOut).toBe(stuck.minOut)
		const r = await executeReviewedMagiRetry(review, deps)
		expect(device).toEqual(['HiveSignOperations:vsc.call'])
		expect(r.stage).toBe('swap-sent')
	})
	test('withdraw builds the confirmed vsc.withdraw op, active auth, lowercase asset', () => {
		expect(buildMagiWithdrawOp({ username: USER, asset: 'HBD', amount: 87n })).toEqual(['custom_json', {
			required_auths: [USER], required_posting_auths: [], id: 'vsc.withdraw',
			json: JSON.stringify({ from: `hive:${USER}`, to: `hive:${USER}`, amount: '0.087', asset: 'hbd', net_id: 'vsc-mainnet' }),
		}])
		expect(() => buildMagiWithdrawOp({ username: USER, asset: 'HIVE', amount: 0n })).toThrow()
	})
	test('withdraw defaults to the whole balance and refuses more than is there', async () => {
		const { deps, device } = execHarness()
		expect(await withdrawFromMagi({ username: USER, asset: 'HIVE' }, deps)).toMatchObject({ amount: 100_000n })
		expect(device).toEqual(['HiveSignOperations:vsc.withdraw'])
		await expect(withdrawFromMagi({ username: USER, asset: 'HIVE', amount: 100_001n }, deps)).rejects.toThrow(/Only 100.000 HIVE/)
		await expect(withdrawFromMagi({ username: USER, asset: 'HBD' }, deps)).rejects.toThrow(/No HBD/)
	})
	test('withdraw needs HiveSignOperations too', async () => {
		const { deps } = execHarness({ getCapability: async () => 'unsupported' })
		await expect(withdrawFromMagi({ username: USER, asset: 'HIVE' }, deps)).rejects.toThrow(/HiveSignOperations/)
	})
	test('formatMilli', () => {
		expect(formatMilli(3710n)).toBe('3.710')
		expect(formatMilli(7n)).toBe('0.007')
	})
})

describe('BTC in', () => {
	beforeEach(() => clearMagiDepositAddressCache())
	test('one validated, cached address per (user, asset)', async () => {
		let n = 0
		const sdk = { getBtcDepositAddress: async (req: any) => { n++; expect(req).toEqual({ recipient: `hive:${USER}`, assetOut: 'HBD', destinationChain: 'HIVE' }); return { address: BTC } } }
		expect(await getMagiBtcDeposit(sdk, USER, 'HBD')).toEqual({ address: BTC })
		await getMagiBtcDeposit(sdk, USER, 'HBD')
		expect(n).toBe(1)
	})
	test('rejects a malformed address from the bot', async () => {
		await expect(getMagiBtcDeposit({ getBtcDepositAddress: async () => ({ address: 'nope' }) }, USER, 'HIVE')).rejects.toThrow(/invalid Bitcoin deposit address/)
	})
})

describe('binding the transaction to the quote', () => {
  test('rejects referral flags and payloads', async () => {
    await expect(quote({ referralApplied: true })).rejects.toThrow(/Invalid Magi quote/)
    await expect(quote({ referral: { beneficiary: 'hive:someone', ref_bps: 1 } })).rejects.toThrow(/referrals/)
  })
  test('refuses changes to actual spend, token, destination, contract or minimum', async () => {
    for (const mutate of [
      (o: any) => o.deposit[1].amount = '110.000 HIVE', (o: any) => o.deposit[1].memo = 'to=mallory',
      (o: any) => o.call.contract_id = 'wrong', (o: any) => o.call.intents.push(o.call.intents[0]),
      (o: any) => o.call.intents[0].args.limit = '101.000', (o: any) => o.call.intents[0].args.token = 'hbd',
      (o: any) => o.payload.amount_in = '100001', (o: any) => o.payload.asset_out = 'HBD',
      (o: any) => o.payload.min_amount_out = '0', (o: any) => o.payload.recipient = 'mallory',
    ]) {
      const [deposit, swap] = magiOps() as [HiveOpTuple, HiveOpTuple]
      const call = JSON.parse(swap[1].json), payload = readSwapPayload(swap)
      mutate({ deposit, call, payload })
      swap[1].json = JSON.stringify({ ...call, payload: JSON.stringify(payload) })
      await expect(quote({ ops: [deposit, swap] })).rejects.toThrow(/reviewed terms/)
    }
  })
})

describe('Hive broadcast via KeepKey', () => {
	const header = { refBlockNum: 1234, refBlockPrefix: 0xdeadbeef, expirationUnix: 1_790_000_000 }
	test('assembles the node JSON from the signed header', () => {
		const tx = assembleSignedHiveTx({ header, operations: [['custom_json', { id: 'x' }]], signature: 'ab'.repeat(65) })
		expect(tx).toEqual({ ref_block_num: 1234, ref_block_prefix: 0xdeadbeef, expiration: '2026-09-21T14:13:20', operations: [['custom_json', { id: 'x' }]], extensions: [], signatures: ['ab'.repeat(65)] })
		expect(() => assembleSignedHiveTx({ header, operations: [], signature: 'ab' })).toThrow(/malformed signature/)
	})
	test('txid: sha256 of the serialized tx, first 20 bytes, chain-id prefix stripped', () => {
		const body = Buffer.from('0102030405', 'hex')
		const want = createHash('sha256').update(body).digest().subarray(0, 20).toString('hex')
		expect(hiveTxId(body)).toBe(want)
		expect(hiveTxId(Buffer.concat([Buffer.from(HIVE_MAINNET_CHAIN_ID, 'hex'), body]))).toBe(want)
	})
  test('posts once and accepts success or explicit duplicate with matching local ID only', async () => {
    const tx = assembleSignedHiveTx({ header, operations: [['custom_json', { id: 'x' }]], signature: 'ab'.repeat(65) })
    const txid = 'c'.repeat(40)
    for (const [result, accepted] of [
      [{ success: true, txid }, true], [{ success: false, error: 'duplicate transaction' }, true],
      [{ success: true, txid: 'd'.repeat(40) }, false], [{ success: true }, false],
      [{ success: false, error: 'duplicate transaction', txid: 'e'.repeat(40) }, false],
    ] as const) {
      const calls: any[] = []
      const resultPromise = broadcastSignedHiveTx(tx, txid, { fetchImpl: async (url, init) => {
        calls.push([url, init.redirect, JSON.parse(String(init.body)).signature])
        return Response.json(result)
      } })
      if (accepted) expect(await resultPromise).toEqual({ txid })
      else await expect(resultPromise).rejects.toBeInstanceOf(HiveSubmissionUnknown)
      expect(calls).toEqual([['https://api.keepkey.info/api/v1/hive/broadcast-ops', 'error', 'ab'.repeat(65)]])
    }
  })
})

test('real SDK and ledger stay on the KeepKey gateway for every supported provider', async () => {
  const prior = globalThis.fetch
  const seen = new Set<string>()
  const base = 'https://api.keepkey.info/api/v1'
  const gateway = new Map<string, any>([
    ['/hive/account-info/' + USER, { success: true, exists: true, account: { name: USER, balance: '101.000 HIVE', hbd_balance: '1.500 HBD' } }],
    ['/hive/rc/' + USER, { success: true, account: USER, maxRc: '30000000000', currentMana: '20000000000' }],
    ['/magi/balance/' + USER, { success: true, account: USER, hive: '3.100', hbd: '1000' }],
    ['/magi/deposit/' + 'a'.repeat(40), { success: true, txid: 'a'.repeat(40), credited: true }],
    ['/magi/withdrawals/' + USER, { success: true, account: USER, withdrawals: [] }],
    ['/magi/indexer/v1/graphql', { data: { dex_pool_registry: [{ pool_contract: 'test', asset0: 'hive', asset1: 'hbd' }],
      dex_pool_liquidity: [{ pool_contract: 'test', reserve0: '4000000000', reserve1: '1000000000' }] } }],
    ['/magi/api/v1/graphql', { data: { getAccountRC: { account: 'hive:' + USER, amount: '1000000', max_rcs: '1000000', block_height: '10' },
      simulateContractCalls: [{ success: true, rc_used: '5000' }] } }],
    ['/magi/btc-mapping', 'address mapping created: ' + BTC],
  ])
  globalThis.fetch = (async (url: string) => {
    if (!url.startsWith(base)) throw new Error('unexpected origin')
    const path = url.slice(base.length)
    seen.add(path)
    if (!gateway.has(path)) throw new Error('unexpected gateway request ' + path)
    const data = gateway.get(path)
    return typeof data === 'string' ? new Response(data) : Response.json(data)
  }) as any
  try {
    const ledger = createGatewayMagiLedger()
    expect(await ledger.getBalance(USER)).toMatchObject({ hive: 3100n, hbd: 1000n })
    expect(await ledger.isDepositCredited('a'.repeat(40))).toBe(true)
    await expect(ledger.isDepositCredited('../bad')).rejects.toThrow()
    expect(await ledger.listWithdrawals(USER)).toEqual([])
    expect(await liquidHiveBalance(USER, 'HBD')).toBe(1500n)
    expect((await hiveRcReader.currentMana(USER))?.current).toBe(20000000000n)
    const { sdk } = await loadMagiSdk()
    const build = await sdk.buildQuickSwap({ username: USER, assetIn: 'HIVE', assetOut: 'HBD', amountIn: sdk.coinAmount('5', 'HIVE'), recipient: 'hive:' + USER })
    const ops = splitMagiOps(build.ops, USER)
    assertMagiTerms(ops, { username: USER, from: 'HIVE', to: 'HBD', amountIn: '5', minimum: build.preview.minAmountOut, recipient: 'hive:' + USER })
    expect((await sdk.checkSwapRc(USER, ops.swap)).simOk).toBe(true)
    expect((await sdk.getBtcDepositAddress({ recipient: USER, assetOut: 'HBD', destinationChain: 'HIVE' })).address).toBe(BTC)
    expect([...seen].sort()).toEqual([...gateway.keys()].sort())
    gateway.set('/hive/account-info/' + USER, { success: true, account: { name: 'mallory', balance: '101.000 HIVE' } })
    await expect(liquidHiveBalance(USER, 'HIVE')).rejects.toThrow()
    gateway.set('/magi/balance/' + USER, { success: false, hive: 0, hbd: 0 })
    await expect(ledger.getBalance(USER)).rejects.toThrow()
  } finally { globalThis.fetch = prior }
})

test('review: loss of a deposit response does not prove cancellation', async () => {
  let received = false
  const { deps, saved } = execHarness({
    signAndBroadcastDeposit: () => broadcastSignedHiveTx({ signatures: ['ab'.repeat(65)] } as any, 'd'.repeat(40), {
      fetchImpl: (async () => { received = true; throw new Error('lost reply') }) as any,
    }),
  })
  await executeMagiHiveOut(await quote(), deps, 'uncertain-deposit').catch(() => {})
  const last = saved[saved.length - 1]!
  expect(received).toBe(true)
  expect(last.stage).not.toBe('cancelled')
  expect(last.depositTxId).toBe('d'.repeat(40))
})

test('review: loss of a swap response does not prove the swap was never submitted', async () => {
  let received = false
  const { deps, saved } = execHarness({
    signAndBroadcastOps: () => broadcastSignedHiveTx({ signatures: ['ab'.repeat(65)] } as any, 'e'.repeat(40), {
      fetchImpl: (async () => { received = true; throw new Error('lost reply') }) as any,
    }),
  })
  await executeMagiHiveOut(await quote(), deps, 'uncertain-swap').catch(() => {})
  const last = saved[saved.length - 1]!
  expect(received).toBe(true)
  expect(last.attention || '').not.toContain('not sent')
  expect(last.swapTxId).toBe('e'.repeat(40))
})

test('before each prompt the final operation must still match the original quote', async () => {
  const { deps, device } = execHarness()
  const altered = await quote()
  altered.ops.deposit[1].amount = '101.000 HIVE'
  await expect(executeMagiHiveOut(altered, deps, 'tamper')).rejects.toThrow(/reviewed terms/)
  expect(device).toEqual([])
  deps.sdk.withSwapOpRcLimit = () => magiOps({ recipient: 'someone-else' })[1]!
  const record = await executeMagiHiveOut(await quote(), deps, 'tamper2')
  expect(device).toEqual(['HiveSignTx:transfer'])
  expect(record.stage).toBe('needs-attention')
  expect(record.attention).toContain('reviewed terms')
})
