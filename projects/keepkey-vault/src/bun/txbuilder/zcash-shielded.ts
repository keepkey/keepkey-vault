/**
 * Zcash Orchard-family shielded transaction builder (Ironwood from NU6.3).
 *
 * Orchestrates the three-way flow: sidecar (crypto) + device (signing) + sidecar (finalize).
 *
 * Data flow:
 *   1. Sidecar builds PCZT, extracts signing request
 *   2. Electrobun sends signing fields to device via hdwallet/protobuf
 *   3. Device returns RedPallas signatures
 *   4. Sidecar applies signatures, generates binding sig, serializes v5 tx
 *   5. Sidecar (or Pioneer API) broadcasts
 */

import { sendCommand, isSidecarReady, startSidecar, setCachedFvk, hasFvkLoaded, beginZcashSend, endZcashSend } from "../zcash-sidecar"
import { ZCASH_NU7_MIN_FIRMWARE } from '../../shared/zcash-nu7'
import { assertAccountIndex, hardenedAccount } from '../../shared/bip32-account'
import { partialSend, type SplitSendResult } from "./zcash-batching"
import { getSetting, setSetting } from "../db"
import { balanceErrorMessage } from "../../shared/send-balance-errors"

export interface ShieldedSendParams {
	/** Hex-encoded Orchard recipient address (43 bytes) */
	recipient: string
	/** Amount in zatoshis */
	amount: number
	/** Account index (default 0) */
	account?: number
	/** Optional memo */
	memo?: string
}

/**
 * Optional wrapper around the device-signing call. When the emulator is the
 * active transport, the caller passes a function that pops the user-approval
 * UI and pre-writes ButtonAck + DebugLinkDecision into the firmware's confirm
 * loop. Without this on the emulator, the firmware busy-loops in
 * confirm_helper() and the watchdog SIGKILLs the bun process.
 */
export type DeviceSignWrap = <T>(fn: () => Promise<T>) => Promise<T>

export async function displayOrchardAddressOnDevice(wallet: any, account: number = 0): Promise<{ address: string }> {
	if (typeof wallet.zcashDisplayAddress !== "function") {
		throw new Error(
			`View on device requires firmware ${ZCASH_NU7_MIN_FIRMWARE}+ with ZcashDisplayAddress and a matching hdwallet wrapper`
		)
	}

	const H = 0x80000000
	const result = await wallet.zcashDisplayAddress({
		addressNList: [H + 32, H + 133, hardenedAccount(account)],
		account,
	})
	if (!result?.address) throw new Error("Device did not return a Zcash address")
	return { address: result.address }
}

export interface SigningRequest {
	n_actions: number
	pool: "orchard" | "ironwood"
	account: number
	branch_id: number
	sighash: string
	digests: {
		header: string
		transparent: string
		orchard: string
		ironwood: string
	}
	header_fields?: {
		tx_version: number
		version_group_id: number
		lock_time: number
		expiry_height: number
	}
	bundle_meta: {
		flags: number
		value_balance: number
		anchor: string
	}
	actions: Array<{
		index: number
		alpha: string
		cv_net: string
		nullifier: string
		cmx: string
		epk: string
		enc_compact: string
		enc_memo: string
		enc_noncompact: string
		rk: string
		out_ciphertext: string
		value: number
		is_spend: boolean
		recipient?: string
		rseed?: string
		/** ZIP 374: the Unified Address the user typed (payee output only) */
		user_address?: string
	}>
	display: {
		amount: string
		fee: string
		to: string
	}
}

/**
 * Initialize the sidecar with a seed (testing/dev only — seed should not leave device in production).
 *
 * @param seedHex - 64-byte master seed (hex)
 * @param account - Account index (default 0)
 */
export async function initializeOrchardFromSeed(seedHex: string, account: number = 0): Promise<{
	fvk: { ak: string; nk: string; rivk: string }
	address: string
}> {
	if (!isSidecarReady()) {
		await startSidecar()
	}

	const result = await sendCommand("derive_fvk", { seed_hex: seedHex, account })
	return { fvk: result.fvk, address: result.address }
}

/** @deprecated Use initializeOrchardFromDevice for production */
export const initializeOrchard = initializeOrchardFromSeed

// Firmware 7.15+ asks for a button press on every export, and the device-match
// check runs before every scan and send. So each wallet's key is remembered
// under its identity, the ETH m/44'/60'/0'/0/0 address, which the device gives
// without a button. Another seed or passphrase has another address and is asked
// once. Hidden wallets stay in memory only.
const rememberedFvks = new Map<string, any>()
let fvkDiskAllowed = () => false

/** Whether a remembered key may also be saved to the settings DB. */
export function setFvkDiskAllowed(allowed: () => boolean): void {
	fvkDiskAllowed = allowed
}

async function walletIdentity(wallet: any): Promise<string | null> {
	try {
		const r = await wallet.ethGetAddress({ addressNList: [0x80000000 + 44, 0x80000000 + 60, 0x80000000, 0, 0], showDisplay: false })
		return (typeof r === "string" ? r : r?.address)?.toLowerCase() || null
	} catch {
		return null
	}
}

function savedFvk(key: string): any | null {
	const raw = getSetting(key)
	if (!raw) return null
	try {
		const { ak, nk, rivk } = JSON.parse(raw)
		return { ak: Buffer.from(ak, "hex"), nk: Buffer.from(nk, "hex"), rivk: Buffer.from(rivk, "hex") }
	} catch {
		return null
	}
}

/**
 * The Orchard viewing key already remembered for a wallet, without asking the device: null when that
 * wallet's key was never exported (this session, or saved for a standard wallet). `identity` is the
 * wallet's ETH m/44'/60'/0'/0/0 address, the same key exportOrchardFvk remembers it under.
 */
export function rememberedOrchardFvk(identity: string, account: number = 0): any | null {
	const key = `zcash_fvk_${identity.toLowerCase()}_${account}`
	return rememberedFvks.get(key) ?? (fvkDiskAllowed() ? savedFvk(key) : null)
}

/**
 * The Orchard viewing key of the connected wallet: remembered, or read from
 * the device. Every export goes through here.
 */
export async function exportOrchardFvk(wallet: any, account: number = 0): Promise<any> {
	// The device derives m/32'/133'/account': an index from 2^31 up would wrap to another account (audit v6 H8).
	assertAccountIndex(account)
	const id = await walletIdentity(wallet)
	const key = id ? `zcash_fvk_${id}_${account}` : null
	if (key) {
		const known = rememberedFvks.get(key) ?? (fvkDiskAllowed() ? savedFvk(key) : null)
		if (known) {
			rememberedFvks.set(key, known)
			return known
		}
	}
	const fvk = await readOrchardFvk(wallet, account)
	if (key && fvk?.ak && fvk?.nk && fvk?.rivk) {
		rememberedFvks.set(key, fvk)
		const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")
		if (fvkDiskAllowed()) setSetting(key, JSON.stringify({ ak: hex(fvk.ak), nk: hex(fvk.nk), rivk: hex(fvk.rivk) }))
	}
	return fvk
}

/**
 * Read the key from the device ("Export Zcash View Key"). The emulator has no
 * button, so its window must offer Confirm/Reject or the request waits forever.
 */
async function readOrchardFvk(wallet: any, account: number): Promise<any> {
	const read = () => wallet.zcashGetOrchardFVK(account)
	// Only the emulator's transport lets the host answer a button request.
	const delegate = wallet.transport?.delegate
	if (!delegate || !("onButtonRequest" in delegate)) return read()
	const { emuInteractiveConfirm } = await import("../emulator-window")
	return emuInteractiveConfirm(read, { operation: "zcashExportViewingKey", opLabel: "Export Zcash View Key", chain: "Zcash" }, delegate)
}

/**
 * Initialize Orchard from device-exported FVK.
 *
 * This is the production path — the seed never leaves the device.
 * The device exports {ak, nk, rivk} via the ZcashGetOrchardFVK protobuf message.
 *
 * @param wallet - hdwallet instance with zcashGetOrchardFvk method
 * @param account - Account index (default 0)
 */
export async function initializeOrchardFromDevice(wallet: any, account: number = 0): Promise<{
	fvk: { ak: string; nk: string; rivk: string }
	address: string
}> {
	if (!isSidecarReady()) {
		await startSidecar()
	}

	if (typeof wallet.zcashGetOrchardFVK !== "function") {
		throw new Error(
			"hdwallet does not support zcashGetOrchardFVK — " +
			"ensure keepkey-firmware with Zcash/Orchard support is flashed"
		)
	}

	// Request FVK from device — device derives internally, seed never leaves
	console.log("[zcash-shielded] Requesting Orchard FVK from device...")
	const deviceResult = await exportOrchardFvk(wallet, account)
	const { ak, nk, rivk } = deviceResult

	if (!ak || !nk || !rivk) {
		throw new Error("Device returned incomplete FVK — missing ak, nk, or rivk")
	}

	// Convert Uint8Array to hex strings for sidecar IPC
	const toHex = (buf: Uint8Array | Buffer) =>
		Buffer.from(buf).toString("hex")
	const akHex = toHex(ak)
	const nkHex = toHex(nk)
	const rivkHex = toHex(rivk)

	// Send FVK components to sidecar
	console.log("[zcash-shielded] Setting FVK on sidecar...")
	const result = await sendCommand("set_fvk", { ak: akHex, nk: nkHex, rivk: rivkHex })
	// Update the in-process cache so hasFvkLoaded() / getCachedFvk() see the
	// new FVK without each caller having to remember to call setCachedFvk().
	setCachedFvk(result.address, result.fvk)
	return { fvk: result.fvk, address: result.address }
}

/**
 * Ensure the sidecar is running and the FVK is loaded before any operation
 * that touches notes (scan, balance, build, send). Direct RPC / REST callers
 * may not have gone through the Privacy tab's auto-init path, so the FVK
 * cache could be empty even when the device supports Orchard. Without this,
 * `scanOrchardNotes` / `buildShieldedTx` etc. would hit a sidecar with no
 * FVK and fail with "No FVK set".
 */
export async function ensureFvkLoaded(wallet: any, account: number = 0): Promise<void> {
	if (!isSidecarReady()) {
		await startSidecar()
	}
	if (!hasFvkLoaded()) {
		console.log("[zcash] FVK not loaded — initializing from device before scan/send...")
		await initializeOrchardFromDevice(wallet, account)
	}
}

/**
 * Scan the Zcash chain for Orchard notes.
 * Resumes from last scan position automatically.
 */
export async function scanOrchardNotes(startHeight?: number, fullRescan?: boolean): Promise<{
	balance: number
	notes_found: number
	synced_to: number
}> {
	if (!isSidecarReady()) {
		throw new Error("Sidecar not initialized — call initializeOrchard() first")
	}

	const params: Record<string, any> = {}
	if (startHeight !== undefined) params.start_height = startHeight
	if (fullRescan) params.full_rescan = true

	return await sendCommand("scan", params)
}

/**
 * Get the current shielded balance (in zatoshis).
 *
 * `confirmed` and `notes_unspent` reflect every unspent note (regardless of
 * depth). `spendable_confirmed` and `spendable_notes_count` only count notes
 * deeper than `min_confirmations` from `synced_to` — that's the set the
 * builder will actually accept, so UI controls (Max button, available-to-send)
 * should use these.
 */
export async function getShieldedBalance(timeoutMs?: number): Promise<{
	confirmed: number
	pending: number
	notes_unspent?: number
	spendable_confirmed?: number
	spendable_notes_count?: number
	min_confirmations?: number
	synced_to?: number | null
}> {
	if (!isSidecarReady()) {
		throw new Error("Sidecar not initialized — call initializeOrchard() first")
	}

	return await sendCommand("balance", {}, timeoutMs)
}

/** How a payment splits when it needs more notes than one transaction can
 *  spend (firmware 7.15 signs at most 16 actions). Absent on old sidecars. */
export interface SpendBatchInfo {
	total_txs: number
	pay: number
	fee: number
	remaining_after: number
	fees: number[]
}

/**
 * Build a shielded transaction and get the signing request for the device.
 *
 * The caller must then send the signing request to the device,
 * collect signatures, and call finalizeShieldedTx().
 */
export async function buildShieldedTx(params: ShieldedSendParams): Promise<{
	signing_request: SigningRequest
	batch?: SpendBatchInfo
}> {
	if (!isSidecarReady()) {
		throw new Error("Sidecar not initialized — call initializeOrchard() first")
	}

	// Guard the sidecar against a background device-verify teardown while the PCZT
	// is being built (the split REST /build path doesn't go through sendShielded,
	// so it would otherwise be unguarded — reviewer#3).
	beginZcashSend()
	try {
		return await sendCommand("build_pczt", {
			recipient: params.recipient,
			amount: params.amount,
			account: params.account ?? 0,
			memo: params.memo,
		})
	} finally {
		endZcashSend()
	}
}

/**
 * Apply device signatures and produce the final broadcast-ready transaction.
 *
 * @param signatures - Array of 64-byte RedPallas signatures (hex strings), one per action
 */
export async function finalizeShieldedTx(signatures: string[]): Promise<{
	raw_tx: string
	txid: string
}> {
	if (!isSidecarReady()) {
		throw new Error("Sidecar not initialized")
	}

	// Guard the sidecar against a background device-verify teardown during finalize
	// (split REST /finalize path — reviewer#3). The build→finalize gap itself is
	// covered by the device-verified flag invariant set at /build time.
	beginZcashSend()
	try {
		return await sendCommand("finalize", { signatures })
	} finally {
		endZcashSend()
	}
}

/**
 * Broadcast a finalized transaction via lightwalletd.
 */
export async function broadcastShieldedTx(rawTxHex: string): Promise<{
	txid: string
}> {
	if (!isSidecarReady()) {
		throw new Error("Sidecar not initialized")
	}

	return await sendCommand("broadcast", { raw_tx: rawTxHex })
}

/**
 * Full shielded send flow — orchestrates sidecar + device signing.
 *
 * @param wallet - hdwallet instance with zcashSignPczt method
 * @param params - Send parameters
 * @returns Transaction ID
 */
let sendInProgress = false

export interface SendShieldedOptions {
	signWrap?: DeviceSignWrap
	onProgress?: import("./zcash-shield").TxProgressFn
	/** Called after each transaction broadcasts, with what it paid. */
	onBroadcast?: (tx: { txid: string; pay: number; fee: number }) => void
}

export async function sendShielded(
	wallet: any,
	params: ShieldedSendParams,
	opts?: SendShieldedOptions,
): Promise<SplitSendResult> {
	if (sendInProgress) {
		throw new Error(balanceErrorMessage('zcashShieldedBusy'))
	}
	sendInProgress = true
	beginZcashSend()
	try {
		return await _sendShieldedInner(wallet, params, opts)
	} finally {
		endZcashSend()
		sendInProgress = false
	}
}

async function _sendShieldedInner(
	wallet: any,
	params: ShieldedSendParams,
	opts?: SendShieldedOptions,
): Promise<SplitSendResult> {
	// 0. Ensure sidecar is running and FVK is set
	if (!isSidecarReady()) {
		await startSidecar()
	}
	// Use cached FVK if available (auto-loaded from DB), only refresh from device if missing
	const { getCachedFvk } = await import("../zcash-sidecar")
	const cached = getCachedFvk()
	if (!cached) {
		console.log("[zcash-shielded] No cached FVK — refreshing from device...")
		await initializeOrchardFromDevice(wallet, params.account ?? 0)
	} else {
		console.log("[zcash-shielded] Using cached FVK, skipping device refresh")
	}

	// 1. One transaction per batch: the sidecar spends at most 16 notes per
	// transaction and reports what is left to pay. Each batch spends disjoint
	// notes, so the next one is built right after the previous broadcasts.
	const { txidToDisplayOrder } = await import("./zcash-shield")
	const txids: string[] = []
	let remaining = params.amount
	let total = 1
	while (remaining > 0) {
		const index = txids.length + 1
		try {
			if (index > 1) opts?.onProgress?.("building", { index, total })
			console.log(`[zcash-shielded] Building PCZT for ${remaining} ZAT...`)
			const { signing_request, batch } = await buildShieldedTx({ ...params, amount: remaining })
			total = txids.length + (batch?.total_txs ?? 1)
			const progress = { index, total, fee: batch?.fee }
			console.log(`[zcash-shielded] PCZT built: ${signing_request.n_actions} actions (transaction ${progress.index} of ${progress.total})`)

			// 2. Device signs: ZcashSignPCZT → ZcashPCZTAction(s) → ZcashSignedPCZT
			opts?.onProgress?.("signing", progress)
			const signatures = opts?.signWrap
				? await opts.signWrap(() => deviceSign(wallet, signing_request))
				: await deviceSign(wallet, signing_request)
			console.log(`[zcash-shielded] Got ${signatures.length} signatures`)

			// 3. Finalize via sidecar (apply sigs + binding sig + serialize)
			const { raw_tx, txid } = await finalizeShieldedTx(signatures)

			// 4. Broadcast
			opts?.onProgress?.("broadcasting", progress)
			await broadcastShieldedTx(raw_tx)
			txids.push(txidToDisplayOrder(txid))
			console.log(`[zcash-shielded] Transaction sent: ${txids[txids.length - 1]}`)
			const after = batch ? batch.remaining_after : 0
			opts?.onBroadcast?.({ txid: txids[txids.length - 1], pay: remaining - after, fee: batch?.fee ?? 0 })
			remaining = after
		} catch (e: any) {
			if (txids.length === 0) throw e
			console.warn(`[zcash-shielded] Sent ${txids.length} transaction(s); ${remaining} ZAT was not sent: ${e?.message ?? e}`)
			return partialSend(txids, remaining, e)
		}
	}
	return { txid: txids[txids.length - 1], txids }
}

/**
 * Send signing request to device and collect signatures.
 *
 * Uses the hdwallet zcashSignPczt method which handles the full protobuf
 * message flow: ZcashSignPCZT → ZcashPCZTAction(s) → ZcashSignedPCZT.
 */
async function deviceSign(wallet: any, sr: SigningRequest): Promise<string[]> {
	if (typeof wallet.zcashSignPczt !== "function") {
		throw new Error(
			"hdwallet does not support zcashSignPczt — " +
			"ensure keepkey-firmware with Zcash support is flashed"
		)
	}

	// The hdwallet zcashSignPczt method takes the signing request directly
	// and handles the protobuf streaming internally
	const signatures = await wallet.zcashSignPczt(sr, sr.sighash)

	if (!signatures || !Array.isArray(signatures)) {
		throw new Error("Device did not return signatures")
	}

	checkShieldedSignatureCount(signatures.length, sr)

	return signatures
}

/**
 * Firmware 7.15 returns one signature per real spend; earlier release
 * candidates returned one per action. The sidecar applies either layout.
 */
export function checkShieldedSignatureCount(
	count: number,
	sr: Pick<SigningRequest, "n_actions" | "actions">,
): void {
	const spends = sr.actions.filter(a => a.is_spend).length
	if (count !== sr.n_actions && count !== spends) {
		throw new Error(
			`Signature count mismatch: got ${count} signatures for ${sr.n_actions} actions (${spends} spends)`
		)
	}
}
