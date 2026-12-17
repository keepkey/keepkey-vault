/**
 * Zcash CLI sidecar manager — spawns and communicates with the Rust zcash-cli process.
 *
 * Uses NDJSON (newline-delimited JSON) over stdin/stdout for IPC.
 * The sidecar handles chain scanning, PCZT construction, Halo2 proving,
 * and transaction finalization. It NEVER opens the KeepKey device.
 */

import { Subprocess } from "bun"
import { join, dirname, resolve } from "path"
import { existsSync } from "fs"
import type { ZcashScanProgress } from '../shared/zcash-privacy'
import { requireZcashNu7Builder, ZCASH_NU7_BUILDER_CAPABILITY } from './zcash-nu7-binary'

interface IpcResponse {
	ok: boolean
	_req_id?: number
	[key: string]: any
}

type PendingRequest = {
	resolve: (value: IpcResponse) => void
	reject: (error: Error) => void
	timeout: ReturnType<typeof setTimeout>
}

// The Rust command loop is serial. Its stderr progress lines carry no request
// ID, so only one scan may own them, even across UI, REST and scheduled scans.
let activeScan: { reqId: number; lastTime: number; progress: ZcashScanProgress | null } | null = null

// Keep a failed scan distinct from idle with a previously saved height.
let lastScanFailed = false
let sidecarProc: Subprocess<"pipe", "pipe", "pipe"> | null = null
let pendingRequests = new Map<number, PendingRequest>()
let nextReqId = 1
let ready = false
let transparentCapability: string | null = null
let qualifiedBuilderAtLaunch: { path: string; sha256: string } | null = null

function qualifiedBuilder(path: string): { path: string; sha256: string } {
	return { path, sha256: requireZcashNu7Builder(path) }
}
let initPromise: Promise<void> | null = null
let scanProgressCallback: ((progress: ZcashScanProgress) => void) | null = null
let scanFinishedCallback: ((result: { syncedTo: number; notesFound: number } | { error: string }) => void) | null = null

/** Cached FVK + address from auto-load or set_fvk */
let cachedAddress: string | null = null
let cachedFvk: { ak: string; nk: string; rivk: string } | null = null
/** Scan state from sidecar ready signal */
let cachedSyncedTo: number | null = null
let cachedReleaseBlock: number | null = null

/**
 * Resolve the path to the zcash-cli binary.
 *
 * Search order:
 *  1. ZCASH_CLI_BIN env var (explicit override)
 *  2. Source-tree dev build (zcash-cli/target/release/)
 *  3. Source-tree debug build (zcash-cli/target/debug/)
 *  4. Bundled alongside the app (production)
 *
 * Throws if the binary cannot be found anywhere.
 */
function getBinaryCandidates(): string[] {
	// On Windows, Rust produces zcash-cli.exe
	const isWin = process.platform === "win32"
	const bin = isWin ? "zcash-cli.exe" : "zcash-cli"

	const candidates: string[] = []
	if (process.env.ZCASH_CLI_BIN) candidates.push(process.env.ZCASH_CLI_BIN)

	// 1. cwd-relative (works if cwd is the project root)
	const cwdRoot = process.cwd()
	candidates.push(join(cwdRoot, "zcash-cli", "target", "release", bin))
	candidates.push(join(cwdRoot, "zcash-cli", "target", "debug", bin))

	// 2. Walk up from app bundle to source project root.
	//    Dev:  _build/dev-macos-arm64/keepkey-vault-dev.app/Contents/Resources/app/bun/
	//    → 7 levels reaches _build/, 8 levels reaches project root
	for (const depth of [7, 8, 9]) {
		const fromBundle = resolve(import.meta.dir, ...Array(depth).fill(".."))
		candidates.push(join(fromBundle, "zcash-cli", "target", "release", bin))
		candidates.push(join(fromBundle, "zcash-cli", "target", "debug", bin))
	}

	// 3. Relative to import.meta.dir for non-bundled dev (running bun directly from src/bun/)
	const srcRelRoot = dirname(dirname(import.meta.dir))
	candidates.push(join(srcRelRoot, "zcash-cli", "target", "release", bin))

	// 4. Production: Electrobun copies into app/ dir, bun code runs from app/bun/
	const appDir = resolve(import.meta.dir, "..")
	candidates.push(join(appDir, bin))

	// 5. Fallback: walk further up in case bundle structure differs
	const appBundleDir = resolve(import.meta.dir, "..", "..", "..")
	candidates.push(join(appBundleDir, bin))
	return candidates
}

/** Resolve the sidecar without throwing. Release capability checks use this
 * before advertising Orchard support; an x64 macOS bundle intentionally has
 * no sidecar and must degrade to transparent Zcash instead of exposing a
 * privacy-engine button that can only fail. */
export function findZcashCliBinary(): string | undefined {
	return getBinaryCandidates().find(p => existsSync(p))
}

function getBinaryPath(): string {
	const candidates = getBinaryCandidates()

	console.log(`[zcash-sidecar] Searching for binary (cwd=${process.cwd()}, import.meta.dir=${import.meta.dir})`)
	for (const p of candidates) {
		console.log(`[zcash-sidecar]   ${existsSync(p) ? 'FOUND' : 'miss'}: ${p}`)
	}

	const found = findZcashCliBinary()
	if (found) {
		console.log(`[zcash-sidecar] Found binary: ${found}`)
		return found
	}

	const searched = candidates.map(p => `  - ${p}`).join("\n")
	throw new Error(
		`zcash-cli binary not found. Build it with: cd zcash-cli && cargo build --release\n` +
		`Searched:\n${searched}`
	)
}

/**
 * Start the Zcash sidecar process.
 * Guards against concurrent startup calls.
 */
export async function startSidecar(options?: { transparentOnly?: boolean }): Promise<void> {
	if (sidecarProc && ready) {
		if (options?.transparentOnly && transparentCapability !== ZCASH_NU7_BUILDER_CAPABILITY) {
			throw new Error('The running Zcash builder does not support the required transparent mode. Restart the updated KeepKey Desktop before sending ZEC.')
		}
		if (options?.transparentOnly) {
			if (!qualifiedBuilderAtLaunch || qualifiedBuilder(qualifiedBuilderAtLaunch.path).sha256 !== qualifiedBuilderAtLaunch.sha256) {
				throw new Error('The running Zcash builder has not been qualified for Nu7 transparent sends. Restart the updated KeepKey Desktop before sending ZEC.')
			}
		}
		return
	}
	// Prevent concurrent startSidecar() calls
	if (initPromise) {
		await initPromise
		return startSidecar(options)
	}

	// Publish startup ownership before synchronous preflight can reject. Otherwise
	// its finally clears null, then assignment retains a rejected promise forever.
	initPromise = Promise.resolve().then(async () => {
		try {
			const binPath = getBinaryPath()
			// Older CLIs ignore unknown arguments and would open the normal wallet
			// profile. Verify the reviewed binary before ever launching native mode.
			let qualified: { path: string; sha256: string } | null = null
			try { qualified = qualifiedBuilder(binPath) }
			catch (error) { if (options?.transparentOnly) throw error }
			console.log(`[zcash-sidecar] Starting: ${binPath}`)

			sidecarProc = Bun.spawn([binPath, ...(options?.transparentOnly ? ['--transparent-only'] : [])], {
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...process.env,
					RUST_LOG: "info",
				},
			})
			qualifiedBuilderAtLaunch = qualified

			// Parse progress without forwarding private wallet diagnostics.
			readStderr(sidecarProc)

			// Read the first stdout line synchronously — the ready signal.
			// We do this BEFORE starting the background reader to avoid
			// event-loop scheduling issues with Electrobun's top-level await.
			const launched = sidecarProc
			const { firstLine, remainder } = await readFirstLine(launched)
			if (launched !== sidecarProc) throw new Error("Sidecar stopped during startup")
			const readyResponse: IpcResponse = JSON.parse(firstLine)

			if (!readyResponse.ok || !readyResponse.ready) {
				throw new Error("Zcash helper did not report ready")
			}
			transparentCapability = readyResponse.transparent_capability ?? null
			if (options?.transparentOnly && (transparentCapability !== ZCASH_NU7_BUILDER_CAPABILITY || readyResponse.transparent_only !== true)) {
				stopSidecar()
				throw new Error('This Zcash builder does not support Nu7 transparent sends. Update KeepKey Desktop before sending ZEC.')
			}

			ready = true

			// Capture scan state from ready signal
			cachedSyncedTo = readyResponse.synced_to ?? null
			cachedReleaseBlock = readyResponse.keepkey_release_block ?? null

			// Capture auto-loaded FVK if the sidecar had one persisted
			if (readyResponse.fvk_loaded && readyResponse.address) {
				cachedAddress = readyResponse.address
				cachedFvk = readyResponse.fvk || null
				console.log(`[zcash-sidecar] Ready (version ${readyResponse.version}) — FVK auto-loaded`)
			} else {
				console.log(`[zcash-sidecar] Ready (version ${readyResponse.version}) — no saved FVK`)
			}

			// Now start the background stdout reader for subsequent IPC
			readStdout(sidecarProc, remainder)
		} catch (error) {
			// A bad or missing ready message must not keep the wallet DB open.
			if (sidecarProc && !ready) stopSidecar()
			throw error
		} finally {
			initPromise = null
		}
	})

	return initPromise
}

/**
 * Send a command to the sidecar and wait for the response.
 * Uses request IDs to correctly match responses to requests.
 */
export async function sendCommand(cmd: string, params: Record<string, any> = {}, timeoutMs: number = 300000): Promise<any> {
	if (!sidecarProc || !ready) {
		throw new Error("Sidecar not running — call startSidecar() first")
	}
	if (cmd === "scan" && activeScan) {
		throw new Error("A Zcash scan is already running. Wait for it to finish before starting another.")
	}

	const reqId = nextReqId++
	const request = JSON.stringify({ cmd, _req_id: reqId, ...params }) + "\n"

	return new Promise<any>((resolve, reject) => {
		// A first scan can take many minutes. For scans this timer measures
		// inactivity between completed block ranges, not total wall time.
		const timeout = setTimeout(() => {
			const pending = pendingRequests.get(reqId)
			if (!pending) return
			if (cmd === "scan") {
				pending.reject(new Error("Zcash scan stopped making progress. Check your connection and refresh to resume from the last saved block."))
				// An idle scanner still owns the native command loop. Retire it
				// so retry can reopen the persisted cursor. Never tear down a send.
				if (!isZcashSendInFlight() && !pendingRequests.size) stopSidecar()
			} else {
				pending.reject(new Error(`Sidecar command '${cmd}' timed out after ${timeoutMs}ms`))
			}
		}, timeoutMs)

		if (cmd === "scan") activeScan = { reqId, lastTime: 0, progress: null }
		const finish = (response?: IpcResponse, error?: Error) => {
			clearTimeout(timeout)
			pendingRequests.delete(reqId)
			if (activeScan?.reqId !== reqId) return
			activeScan = null
			// A 100% log line only marks the last block range. The response
			// confirms the wallet query succeeded, including zero-block scans.
			if (response?.ok && response.synced_to != null) {
				lastScanFailed = false
				cachedSyncedTo = response.synced_to
				scanFinishedCallback?.({ syncedTo: response.synced_to, notesFound: response.notes_found ?? 0 })
			} else {
				lastScanFailed = true
				scanFinishedCallback?.({ error: error?.message || response?.error || "Zcash scan failed" })
			}
		}
		pendingRequests.set(reqId, {
			resolve: (response) => {
				if (cmd === "scan" && response.ok && (!Number.isSafeInteger(response.synced_to) || response.synced_to <= 0)) {
					const error = new Error("Zcash scan returned no valid block height")
					finish(undefined, error)
					reject(error)
					return
				}
				finish(response)
				if (response.ok) {
					resolve(response)
				} else {
					reject(new Error(response.error || "Sidecar command failed"))
				}
			},
			reject: (e) => { finish(undefined, e); reject(e) },
			timeout,
		})

		try {
			sidecarProc!.stdin.write(request)
			sidecarProc!.stdin.flush()
		} catch (e: any) {
			pendingRequests.get(reqId)?.reject(new Error(`Failed to write to sidecar stdin: ${e.message}`))
		}
	})
}

/**
 * Stop the sidecar process.
 *
 * Clears every piece of cached state alongside the process so a subsequent
 * `startSidecar()` boots into a clean slate. Without this, a privacy-disable
 * → enable cycle (or an emulator wipe → reseed where the new device has a
 * different FVK) would leave `cachedAddress` / `cachedFvk` / `cachedSyncedTo`
 * pointing at the old wallet's state — `hasFvkLoaded()` would return true,
 * `getShieldedBalance()` would short-circuit, and the dashboard would render
 * stale numbers for whoever the new device belongs to.
 */
export function stopSidecar(): void {
	ready = false
	transparentCapability = null
	qualifiedBuilderAtLaunch = null
	const procToKill = sidecarProc
	sidecarProc = null
	if (procToKill) {
		// Reject every in-flight request bound to this proc up-front. The new
		// sidecar (if started after this stop) gets a fresh `pendingRequests`
		// map and isn't aware of these req_ids, so leaving them in place would
		// hang callers until their per-request timeout fires.
		for (const [, pending] of pendingRequests) {
			pending.reject(new Error("Sidecar stopped"))
		}
		pendingRequests.clear()

		try {
			// Send quit command gracefully
			procToKill.stdin.write('{"cmd":"quit"}\n')
			procToKill.stdin.flush()
		} catch { /* already dead */ }

		// Force kill after 2s. Capture the local proc reference so a
		// stop → start cycle within 2 seconds doesn't kill the new sidecar
		// when the old timeout fires.
		setTimeout(() => {
			try { procToKill.kill() } catch { /* already dead */ }
		}, 2000)

		console.log("[zcash-sidecar] Stopping")
	}
	// Always clear cached state, even if the process was already gone.
	lastScanFailed = false
	cachedAddress = null
	cachedFvk = null
	cachedSyncedTo = null
	cachedReleaseBlock = null
}

/**
 * Delete the sidecar's on-disk wallet database (~/.keepkey/zcash_wallet.db).
 *
 * The sidecar persists the FVK + scanned notes between sessions and auto-loads
 * them on startup. After a seed change (different mnemonic, passphrase change,
 * or hidden-wallet activation) the persisted FVK belongs to the wrong wallet,
 * and the auto-load would re-populate the in-process cache with stale state
 * even after `stopSidecar()` clears it. Wipe the DB so the next start boots
 * with no FVK and `ensureFvkLoaded()` re-derives from the device.
 *
 * Caller must `stopSidecar()` first — the file is locked while the sidecar
 * holds it open.
 */
export function wipeSidecarWalletDb(): void {
	try {
		const home = process.env.HOME || process.env.USERPROFILE
		if (!home) {
			console.warn("[zcash-sidecar] Cannot wipe wallet DB: HOME / USERPROFILE not set")
			return
		}
		const dbPath = `${home}/.keepkey/zcash_wallet.db`
		const f = Bun.file(dbPath)
		if (f.size > 0) {
			// Use the synchronous filesystem API. unlinkSync would be ideal but
			// keep the dep on bun's standard runtime by routing through node:fs.
			// (Bun.file has no remove method; use require for consistency with
			// the rest of this file.)
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			const fs = require("node:fs")
			fs.unlinkSync(dbPath)
			console.log(`[zcash-sidecar] Wiped wallet DB at ${dbPath}`)
		}
	} catch (e: any) {
		console.warn(`[zcash-sidecar] Failed to wipe wallet DB (non-fatal): ${e?.message || e}`)
	}
}

/**
 * Check if the sidecar is running and ready.
 */
export function isSidecarReady(): boolean {
	return ready && sidecarProc !== null
}

/**
 * Check if the sidecar has a FVK loaded (either auto-loaded from DB or set via device).
 */
export function hasFvkLoaded(): boolean {
	return cachedAddress !== null
}

/**
 * Get the cached address + FVK (from auto-load or set_fvk).
 */
export function getCachedFvk(): { address: string; fvk: { ak: string; nk: string; rivk: string } } | null {
	if (!cachedAddress || !cachedFvk) return null
	return { address: cachedAddress, fvk: cachedFvk }
}

/**
 * The last completed scan height (initially from the ready signal) and live scan state.
 */
export function getScanState() {
	return {
		syncedTo: cachedSyncedTo, releaseBlock: cachedReleaseBlock,
		scanning: activeScan !== null, scanProgress: activeScan?.progress ?? null,
		scanFailed: !activeScan && lastScanFailed,
	}
}

/**
 * Update the cached FVK (called after set_fvk succeeds).
 */
export function setCachedFvk(address: string, fvk: { ak: string; nk: string; rivk: string }): void {
	if (cachedAddress !== address) lastScanFailed = false
	cachedAddress = address
	cachedFvk = fvk
}

/**
 * Clear the cached FVK (call on device disconnect to prevent stale state).
 */
export function clearCachedFvk(): void {
	lastScanFailed = false
	cachedAddress = null
	cachedFvk = null
}

// ── Send-in-flight guard (P2-B: sidecar teardown race) ────────────────
// Counts shielded send/shield/deshield operations that are mid build→sign→
// finalize→broadcast. The fire-and-forget background device-verify consults
// this so it never stop/wipe/restart-s the sidecar (and deletes its in-memory
// PCZT state) underneath an in-flight send build.
let sendInFlight = 0
export function beginZcashSend(): void { sendInFlight++ }
export function endZcashSend(): void { sendInFlight = Math.max(0, sendInFlight - 1) }
export function isZcashSendInFlight(): boolean { return sendInFlight > 0 }

/**
 * Observe all scans, including those started outside the current webview.
 */
export function onScanProgress(cb: typeof scanProgressCallback, finished: typeof scanFinishedCallback = null): void {
	scanProgressCallback = cb
	scanFinishedCallback = finished
}

// ── Transaction history & memo helpers ───────────────────────────────────

/**
 * Get all Orchard notes with decoded memos for transaction history.
 */
export async function getZcashTransactions(): Promise<any> {
	return sendCommand("get_transactions", {}, 30000)
}

/**
 * Fetch full transactions for notes missing memos and decrypt them.
 * This backfills memos that compact scanning couldn't retrieve.
 */
export async function backfillMemos(): Promise<{ backfilled: number }> {
	return sendCommand("backfill_memos", {}, 300000) // 5 min — network I/O per note
}

/**
 * Run anchor diagnostic on a specific shard index.
 * Cross-validates subtree roots, tree state, and leaf-computed hashes.
 */
export async function diagnoseAnchor(shardIndex?: number): Promise<any> {
	return sendCommand("diagnose_anchor", { shard_index: shardIndex ?? 0 }, 600000)
}

// ── Shield transaction helpers ──────────────────────────────────────────

/**
 * Build a shield PCZT via the sidecar (transparent → Orchard).
 * Returns signing request with both transparent and Orchard fields.
 */
export async function buildShieldPczt(params: {
	transparent_inputs: Array<{ txid: string; vout: number; value: number; script_pubkey: string }>
	amount: number
	fee?: number
	account?: number
}): Promise<any> {
	return sendCommand("build_shield_pczt", params, 600000) // Halo2 proof can be slow
}

/**
 * Finalize a shield transaction with device signatures.
 * Returns raw tx hex and txid.
 */
export async function finalizeShield(params: {
	transparent_signatures: string[]
	orchard_signatures: string[]
}): Promise<{ raw_tx: string; txid: string }> {
	return sendCommand("finalize_shield", params)
}

// ── Internal I/O ────────────────────────────────────────────────────────

/** Read the first complete NDJSON line from stdout. Used for startup ready signal. */
async function readFirstLine(proc: Subprocess<"pipe", "pipe", "pipe">): Promise<{ firstLine: string; remainder: string }> {
	const reader = proc.stdout.getReader()
	const decoder = new TextDecoder()
	let buf = ""
	// Race the read itself: a silent process may never produce even one byte.
	let timer: ReturnType<typeof setTimeout> | undefined
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("Zcash helper did not start within 10 seconds")), 10_000)
	})
	try {
		while (true) {
			const { done, value } = await Promise.race([reader.read(), deadline])
			if (done) throw new Error("Sidecar stdout closed before sending ready signal")
			buf += decoder.decode(value, { stream: true })
			const nlIdx = buf.indexOf("\n")
			if (nlIdx >= 0) return { firstLine: buf.slice(0, nlIdx).trim(), remainder: buf.slice(nlIdx + 1) }
			if (buf.length > MAX_RESPONSE_LENGTH) throw new Error("Invalid Zcash helper startup message")
		}
	} finally {
		clearTimeout(timer)
		reader.releaseLock()
	}
}

const MAX_RESPONSE_LENGTH = 65_536

function readStdout(proc: Subprocess<"pipe", "pipe", "pipe">, buffer: string): void {
	;(async () => {
		const reader = proc.stdout.getReader()
		const decoder = new TextDecoder()
		let discardingLine = false
		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				if (sidecarProc !== proc) continue
				buffer += decoder.decode(value, { stream: true })

				// A scan can unblock many queued reads at once. Bound each NDJSON
				// record, not the entire pipe read (which may contain many replies).
				let nlIdx: number
				while ((nlIdx = buffer.indexOf("\n")) !== -1) {
					if (discardingLine || nlIdx > MAX_RESPONSE_LENGTH) {
						console.error("[zcash-sidecar] Oversized response, skipping line")
						buffer = buffer.slice(nlIdx + 1)
						discardingLine = false
						continue
					}
					const line = buffer.slice(0, nlIdx).trim()
					buffer = buffer.slice(nlIdx + 1)

					if (!line) continue

					try {
						const response: IpcResponse = JSON.parse(line)
						const pending = pendingRequests.get(response._req_id ?? 0)
						if (pending) pending.resolve(response)
						else console.warn("[zcash-sidecar] Unexpected response (req_id:", response._req_id, ")")
					} catch (e) {
						console.error("[zcash-sidecar] Invalid JSON from sidecar")
					}
				}
				if (discardingLine || buffer.length > MAX_RESPONSE_LENGTH) {
					discardingLine = true
					buffer = ""
				}
			}
		} catch (e) {
			console.error("[zcash-sidecar] stdout reader error:", e)
		}
		try { reader.releaseLock() } catch { /* already released */ }

		// Process exited. Only mutate global state if THIS proc is still the
		// current one — `stopSidecar()` may have already detached us (new proc
		// started in the meantime), in which case it has its own
		// `pendingRequests` ownership and `ready` flag tied to the new proc.
		// Touching them here would clear the new sidecar's in-flight requests
		// and silently mark it not-ready.
		if (sidecarProc === proc) {
			for (const [, pending] of pendingRequests) {
				pending.reject(new Error("Sidecar process exited"))
			}
			pendingRequests.clear()
			ready = false
			transparentCapability = null
			qualifiedBuilderAtLaunch = null
			sidecarProc = null
			clearCachedFvk()
			cachedSyncedTo = null
			cachedReleaseBlock = null
			console.log("[zcash-sidecar] Process exited")
		} else {
			console.log("[zcash-sidecar] Old process exited (already detached)")
		}
	})()
}

// Regex to parse: "Scan progress: 0.6% (1697103/3266985)"
const PROGRESS_RE = /Scan progress:\s+(\d+(?:\.\d+)?)%\s+\((\d+)\/(\d+)\)/

function readStderr(proc: Subprocess<"pipe", "pipe", "pipe">): void {
	;(async () => {
		const reader = proc.stderr.getReader()
		const decoder = new TextDecoder()
		let stderrBuf = ""
		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				if (sidecarProc !== proc) continue
				stderrBuf += decoder.decode(value, { stream: true })

				// Older helpers write notes, amounts and viewing-key material to stderr.
				// Only validated numeric progress belongs in the desktop log.
				let nlIdx: number
				while ((nlIdx = stderrBuf.indexOf("\n")) !== -1) {
					const line = stderrBuf.slice(0, nlIdx).trim()
					stderrBuf = stderrBuf.slice(nlIdx + 1)
					if (line) {
						// Progress keeps only the native scan alive. This also applies
						// to headless scans with no UI listener.
						const match = line.match(PROGRESS_RE)
						if (match && activeScan) {
							const percent = parseFloat(match[1])
							const scannedHeight = parseInt(match[2], 10)
							const tipHeight = parseInt(match[3], 10)
							const previous = activeScan.progress
							if (!Number.isFinite(percent) || percent < 0 || percent > 100 ||
								!Number.isSafeInteger(scannedHeight) || !Number.isSafeInteger(tipHeight) ||
								scannedHeight <= (previous?.scannedHeight ?? 0) || scannedHeight > tipHeight) continue
							pendingRequests.get(activeScan.reqId)?.timeout.refresh()
							console.log(`[zcash-sidecar] Scan progress: ${percent}% (${scannedHeight}/${tipHeight})`)

							const now = Date.now()
							let blocksPerSec = 0
							let etaSeconds = 0

							if (previous) {
								const elapsed = (now - activeScan.lastTime) / 1000
								const blocksDone = scannedHeight - previous.scannedHeight
								if (elapsed > 0 && blocksDone > 0) {
									blocksPerSec = Math.round(blocksDone / elapsed)
									const remaining = tipHeight - scannedHeight
									etaSeconds = blocksPerSec > 0 ? Math.round(remaining / blocksPerSec) : 0
								}
							}

							activeScan.lastTime = now
							activeScan.progress = { percent, scannedHeight, tipHeight, blocksPerSec, etaSeconds }
							scanProgressCallback?.(activeScan.progress)
						}
					}
				}

				// Prevent unbounded growth
				if (stderrBuf.length > 4096) stderrBuf = stderrBuf.slice(-2048)
			}
		} catch (e) {
			console.error("[zcash-sidecar] stderr reader error:", e)
		}
		try { reader.releaseLock() } catch { /* already released */ }
	})()
}
