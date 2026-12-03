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

let sidecarProc: Subprocess<"pipe", "pipe", "pipe"> | null = null
let pendingRequests = new Map<number, PendingRequest>()
let nextReqId = 1
let ready = false
let transparentCapability: string | null = null
let qualifiedBuilderAtLaunch: { path: string; sha256: string } | null = null

function qualifiedBuilder(path: string): { path: string; sha256: string } {
	return { path, sha256: requireZcashNu7Builder(path) }
}
let buffer = ""
let initPromise: Promise<void> | null = null
let scanProgressCallback: ((progress: { percent: number; scannedHeight: number; tipHeight: number; blocksPerSec: number; etaSeconds: number }) => void) | null = null
let lastProgressTime = 0
let lastProgressHeight = 0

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

			// Read stderr for logs (Rust logs go to stderr)
			readStderr(sidecarProc)

			// Read the first stdout line synchronously — the ready signal.
			// We do this BEFORE starting the background reader to avoid
			// event-loop scheduling issues with Electrobun's top-level await.
			const firstLine = await readFirstLine(sidecarProc)
			console.log(`[zcash-sidecar] First stdout line: ${firstLine.slice(0, 120)}...`)
			const readyResponse: IpcResponse = JSON.parse(firstLine)

			if (!readyResponse.ok || !readyResponse.ready) {
				throw new Error("Sidecar failed to start: " + JSON.stringify(readyResponse))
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
				console.log(`[zcash-sidecar] Ready (version ${readyResponse.version}) — FVK auto-loaded, UA: ${cachedAddress?.slice(0, 20)}...`)
			} else {
				console.log(`[zcash-sidecar] Ready (version ${readyResponse.version}) — no saved FVK`)
			}

			// Now start the background stdout reader for subsequent IPC
			readStdout(sidecarProc)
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

	const reqId = nextReqId++
	const request = JSON.stringify({ cmd, _req_id: reqId, ...params }) + "\n"

	return new Promise<any>((resolve, reject) => {
		const timeout = setTimeout(() => {
			pendingRequests.delete(reqId)
			reject(new Error(`Sidecar command '${cmd}' timed out after ${timeoutMs}ms`))
		}, timeoutMs)

		pendingRequests.set(reqId, {
			resolve: (response) => {
				clearTimeout(timeout)
				if (response.ok) {
					resolve(response)
				} else {
					reject(new Error(response.error || "Sidecar command failed"))
				}
			},
			reject: (e) => { clearTimeout(timeout); reject(e) },
			timeout,
		})

		try {
			sidecarProc!.stdin.write(request)
			sidecarProc!.stdin.flush()
		} catch (e: any) {
			clearTimeout(timeout)
			pendingRequests.delete(reqId)
			reject(new Error(`Failed to write to sidecar stdin: ${e.message}`))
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
			clearTimeout(pending.timeout)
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
 * Get the scan state captured from the sidecar ready signal.
 */
export function getScanState(): { syncedTo: number | null; releaseBlock: number | null } {
	return { syncedTo: cachedSyncedTo, releaseBlock: cachedReleaseBlock }
}

/**
 * Update cached syncedTo (called after a scan completes).
 */
export function updateSyncedTo(height: number): void {
	cachedSyncedTo = height
}

/**
 * Update the cached FVK (called after set_fvk succeeds).
 */
export function setCachedFvk(address: string, fvk: { ak: string; nk: string; rivk: string }): void {
	cachedAddress = address
	cachedFvk = fvk
}

/**
 * Clear the cached FVK (call on device disconnect to prevent stale state).
 */
export function clearCachedFvk(): void {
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
 * Register a callback for scan progress events parsed from sidecar stderr.
 */
export function onScanProgress(cb: typeof scanProgressCallback): void {
	scanProgressCallback = cb
	lastProgressTime = 0
	lastProgressHeight = 0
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
async function readFirstLine(proc: Subprocess<"pipe", "pipe", "pipe">): Promise<string> {
	const reader = proc.stdout.getReader()
	const decoder = new TextDecoder()
	let buf = ""
	const deadline = Date.now() + 10000 // 10s timeout
	try {
		while (Date.now() < deadline) {
			const { done, value } = await reader.read()
			if (done) throw new Error("Sidecar stdout closed before sending ready signal")
			buf += decoder.decode(value, { stream: true })
			const nlIdx = buf.indexOf("\n")
			if (nlIdx >= 0) {
				const line = buf.slice(0, nlIdx).trim()
				// Push remainder back into the shared buffer for the background reader
				buffer = buf.slice(nlIdx + 1)
				reader.releaseLock()
				return line
			}
		}
		reader.releaseLock()
		throw new Error("Sidecar startup timeout — no newline in stdout within 10s")
	} catch (e) {
		try { reader.releaseLock() } catch { /* already released */ }
		throw e
	}
}

function readStdout(proc: Subprocess<"pipe", "pipe", "pipe">): void {
	;(async () => {
		const reader = proc.stdout.getReader()
		const decoder = new TextDecoder()
		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				buffer += decoder.decode(value, { stream: true })

				// Guard against unbounded buffer growth (malformed response without newline)
				if (buffer.length > 65536) {
					console.error("[zcash-sidecar] stdout buffer exceeded 64KB — likely malformed response, clearing")
					buffer = ""
				}

				// Parse complete NDJSON lines
				let nlIdx: number
				while ((nlIdx = buffer.indexOf("\n")) !== -1) {
					const line = buffer.slice(0, nlIdx).trim()
					buffer = buffer.slice(nlIdx + 1)

					if (!line) continue

					try {
						const response: IpcResponse = JSON.parse(line)
						// Match by request ID if present, otherwise use FIFO for startup
						const reqId = response._req_id
						if (reqId !== undefined && pendingRequests.has(reqId)) {
							const pending = pendingRequests.get(reqId)!
							pendingRequests.delete(reqId)
							pending.resolve(response)
						} else if (reqId === undefined && pendingRequests.has(0)) {
							// Startup ready signal (no req_id) — matched to id 0
							const pending = pendingRequests.get(0)!
							pendingRequests.delete(0)
							pending.resolve(response)
						} else {
							console.warn("[zcash-sidecar] Unexpected response (req_id:", reqId, "):", line.slice(0, 200))
						}
					} catch (e) {
						console.error("[zcash-sidecar] Invalid JSON from sidecar:", line.slice(0, 200))
					}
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
				clearTimeout(pending.timeout)
				pending.reject(new Error("Sidecar process exited"))
			}
			pendingRequests.clear()
			ready = false
			transparentCapability = null
			qualifiedBuilderAtLaunch = null
			sidecarProc = null
			console.log("[zcash-sidecar] Process exited")
		} else {
			console.log("[zcash-sidecar] Old process exited (already detached)")
		}
	})()
}

// Regex to parse: "Scan progress: 0.6% (1697103/3266985)"
const PROGRESS_RE = /Scan progress:\s+([\d.]+)%\s+\((\d+)\/(\d+)\)/

function readStderr(proc: Subprocess<"pipe", "pipe", "pipe">): void {
	;(async () => {
		const reader = proc.stderr.getReader()
		const decoder = new TextDecoder()
		let stderrBuf = ""
		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				stderrBuf += decoder.decode(value, { stream: true })

				// Forward complete lines as log messages
				let nlIdx: number
				while ((nlIdx = stderrBuf.indexOf("\n")) !== -1) {
					const line = stderrBuf.slice(0, nlIdx).trim()
					stderrBuf = stderrBuf.slice(nlIdx + 1)
					if (line) {
						console.log(`[zcash-sidecar] ${line}`)

						// Parse scan progress for UI updates
						const match = line.match(PROGRESS_RE)
						if (match && scanProgressCallback) {
							const percent = parseFloat(match[1])
							const scannedHeight = parseInt(match[2], 10)
							const tipHeight = parseInt(match[3], 10)

							const now = Date.now()
							let blocksPerSec = 0
							let etaSeconds = 0

							if (lastProgressTime > 0 && lastProgressHeight > 0) {
								const elapsed = (now - lastProgressTime) / 1000
								const blocksDone = scannedHeight - lastProgressHeight
								if (elapsed > 0 && blocksDone > 0) {
									blocksPerSec = Math.round(blocksDone / elapsed)
									const remaining = tipHeight - scannedHeight
									etaSeconds = blocksPerSec > 0 ? Math.round(remaining / blocksPerSec) : 0
								}
							}

							lastProgressTime = now
							lastProgressHeight = scannedHeight

							scanProgressCallback({ percent, scannedHeight, tipHeight, blocksPerSec, etaSeconds })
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
