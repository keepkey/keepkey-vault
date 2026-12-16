/** KEEPKEY-279: Solana USDC survives a gateway error; a retry checks settlement before submitting again. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import bs58 from 'bs58'
import { retainHeldSplTokens } from '../src/shared/solana-retain'
import { createSolanaSubmissions, readSolanaSignatureStatus, solanaTxSignature, SolanaSubmissionUnknownError, SOLANA_PENDING_WINDOW_MS, type SolanaSignatureStatus } from '../src/bun/solana-submission'

const NET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const USDC: any = { symbol: 'USDC', name: 'USD Coin', caip: `${NET}/token:${MINT}`, balance: '12.5', balanceUsd: 12.5, priceUsd: 1, decimals: 6, type: 'token', contractAddress: MINT, networkId: NET }

describe('Portfolio/Send keep USDC after a gateway error', () => {
	test('a "confirmed" read without the token (gateway skipped token accounts) keeps USDC with its mint, decimals and on-chain holdings', async () => {
		const reads: string[] = []
		const out = await retainHeldSplTokens([USDC], [], async mint => { reads.push(mint); return { amount: '12.5', decimals: 6 } })
		expect(reads).toEqual([MINT])
		expect(out.tokens).toHaveLength(1)
		expect(out.tokens![0]).toMatchObject({ caip: `${NET}/token:${MINT}`, contractAddress: MINT, decimals: 6, balance: '12.5', balanceUsd: 12.5 })
		expect(out.keptUsd).toBe(12.5)
		expect(out.unverified).toEqual([])
		// Send builds an SPL transfer from this row: mint from the CAIP, decimals from the row.
		expect(out.tokens![0].caip.match(/\/(token|spl):([A-Za-z0-9]+)/)?.[2]).toBe(MINT)
	})

	test('the chain check fails too: the last verified row is kept unchanged and reported unverified', async () => {
		const out = await retainHeldSplTokens([USDC], [], async () => { throw new Error('rpc down') })
		expect(out.tokens).toEqual([USDC])
		expect(out.unverified).toEqual([USDC.caip])
	})

	test('on chain the token is really gone: it is dropped (no zombie token)', async () => {
		const out = await retainHeldSplTokens([USDC], [], async () => ({ amount: '0', decimals: 6 }))
		expect(out.tokens).toEqual([])
		expect(out.keptUsd).toBe(0)
	})

	test('a read that has the token (either CAIP form) is taken as is, with no chain check', async () => {
		let reads = 0
		const fresh = { ...USDC, caip: `${NET}/spl:${MINT}`, balance: '7' }
		const out = await retainHeldSplTokens([USDC], [fresh], async () => { reads++; return { amount: '99', decimals: 6 } })
		expect(reads).toBe(0)
		expect(out.tokens).toEqual([fresh])
	})

	test('both balance paths check dropped SPL tokens on chain', () => {
		const src = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
		expect(src.match(/retainHeldSplTokens\(/g)?.length).toBe(2)
		expect(src).toContain("if (chain.chainFamily === 'solana') await solanaSubmissions.beforeBuild(")
		expect(src).toContain('solanaSubmissions.submit(solanaSignature,')
	})
})

/** A wire transaction: shortvec(1) + 64-byte signature + a stand-in message. */
const wire = (sig: Uint8Array) => Buffer.concat([Buffer.from([1]), Buffer.from(sig), Buffer.from([1, 0, 1, 2, 3])]).toString('base64')

describe('signature and status', () => {
	test('the txid is the first signature, known before submission; an unsigned tx has none', () => {
		const sig = new Uint8Array(64).map((_, i) => i + 1)
		expect(solanaTxSignature(wire(sig))).toBe(bs58.encode(sig))
		expect(solanaTxSignature(wire(new Uint8Array(64)))).toBeNull()
		expect(solanaTxSignature('')).toBeNull()
	})

	test('getSignatureStatuses: no entry = unknown, processed or later = landed, err = failed, node error throws', async () => {
		const fake = (value: any, ok = true) => (async () => new Response(JSON.stringify(value), { status: ok ? 200 : 503 })) as any
		expect(await readSolanaSignatureStatus('s', 'http://rpc', fake({ result: { value: [null] } }))).toEqual({ state: 'unknown' })
		expect(await readSolanaSignatureStatus('s', 'http://rpc', fake({ result: { value: [{ confirmationStatus: 'processed', err: null }] } }))).toEqual({ state: 'landed', failed: false, err: undefined })
		expect(await readSolanaSignatureStatus('s', 'http://rpc', fake({ result: { value: [{ confirmationStatus: 'confirmed', err: { InstructionError: [0, 'x'] } }] } }))).toMatchObject({ state: 'landed', failed: true })
		await expect(readSolanaSignatureStatus('s', 'http://rpc', fake({}, false))).rejects.toThrow()
		await expect(readSolanaSignatureStatus('s', 'http://rpc', fake({ error: { message: 'busy' } }))).rejects.toThrow('busy')
	})
})

describe('submission: settlement is checked before any retry', () => {
	const SIG = '5'.repeat(88)
	const setup = (statuses: Array<SolanaSignatureStatus | Error>, clock = { t: 1_000 }) => {
		let i = 0
		const readStatus = async () => { const s = statuses[Math.min(i++, statuses.length - 1)]; if (s instanceof Error) throw s; return s }
		return createSolanaSubmissions({ readStatus, now: () => clock.t, sleep: async () => {}, settleChecks: 2 })
	}
	const unknown: SolanaSignatureStatus = { state: 'unknown' }
	const landed: SolanaSignatureStatus = { state: 'landed', failed: false }

	test('gateway error but the transfer landed: success with the txid, sent once', async () => {
		let sends = 0
		const subs = setup([unknown, unknown, landed])
		const result = await subs.submit(SIG, { chainId: 'solana' }, async () => { sends++; throw new Error('Broadcast failed: 502') })
		expect(result.txid).toBe(SIG)
		expect(sends).toBe(1)
		expect(subs.pending()).toEqual([])
	})

	test('gateway error and not seen yet: "may still go through" (not "failed"), then Retry finds it settled and does NOT submit again', async () => {
		let sends = 0
		const send = async () => { sends++; throw new Error('Broadcast failed: 502') }
		const subs = setup([unknown, unknown, unknown, landed])
		const first = await subs.submit(SIG, { chainId: 'solana', from: 'owner' }, send).catch(e => e)
		expect(first).toBeInstanceOf(SolanaSubmissionUnknownError)
		expect(first.message).toContain('may still go through')
		expect(subs.pending().map(p => p.signature)).toEqual([SIG])
		const retry = await subs.submit(SIG, { chainId: 'solana', from: 'owner' }, send)
		expect(retry).toEqual({ txid: SIG, alreadySettled: true })
		expect(sends).toBe(1)
		expect(subs.pending()).toEqual([])
	})

	test('a retry of a transfer that landed and failed on chain reports the failure without resubmitting', async () => {
		let sends = 0
		const subs = setup([{ state: 'landed', failed: true, err: { InstructionError: [0, 'x'] } }])
		await expect(subs.submit(SIG, { chainId: 'solana' }, async () => { sends++; return { txid: SIG } })).rejects.toThrow('failed on chain')
		expect(sends).toBe(0)
	})

	test('re-signing while a transfer may still land is blocked; it is released once settled or provably expired', async () => {
		const clock = { t: 1_000 }
		const failSend = async () => { throw new Error('gateway timeout') }
		// pending, still unknown inside the blockhash window
		let subs = setup([unknown], clock)
		await subs.submit(SIG, { chainId: 'solana', from: 'owner' }, failSend).catch(() => {})
		await expect(subs.beforeBuild({ chainId: 'solana', from: 'owner' })).rejects.toThrow('may still go through')
		await expect(subs.beforeBuild({ chainId: 'bitcoin' })).resolves.toBeUndefined() // other chains unaffected
		// past the window and still unknown: it can never land → released
		clock.t += SOLANA_PENDING_WINDOW_MS + 1
		await expect(subs.beforeBuild({ chainId: 'solana', from: 'owner' })).resolves.toBeUndefined()
		expect(subs.pending()).toEqual([])

		// pending, then it lands: the new build is refused (it would be a second send)
		subs = setup([unknown, unknown, unknown, landed], { t: 1_000 })
		await subs.submit(SIG, { chainId: 'solana' }, failSend).catch(() => {})
		await expect(subs.beforeBuild({ chainId: 'solana' })).rejects.toThrow('went through')
		expect(subs.pending()).toEqual([])

		// the status check itself fails: never assume it did not land
		subs = setup([unknown, unknown, unknown, new Error('rpc down')], { t: 1_000 })
		await subs.submit(SIG, { chainId: 'solana' }, failSend).catch(() => {})
		await expect(subs.beforeBuild({ chainId: 'solana' })).rejects.toThrow('Could not check')
	})
})
