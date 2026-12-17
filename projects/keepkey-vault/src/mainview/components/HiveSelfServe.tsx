import { HIVE_POSTING_AUTHORITY } from "../../shared/flags"
/**
 * Self-serve Hive onboarding (KEEPKEY-187 / KEEPKEY-188): shown whenever the
 * sponsor refuses, so the user is never stuck. Two paths, both signed OUTSIDE
 * the vault — the vault only builds the operation (see shared/hive-onboarding):
 *
 *   A) Pay for your own account  — account_create / create_claimed_account
 *   B) Bring your Hive account   — account_update moving owner/active/memo,
 *      posting kept by default (flow B)
 *
 * The keys the operation installs are listed in full; showing them on the
 * KeepKey is optional (owner 11-30: "just show the keys"). If the KeepKey ever
 * shows a different key, the sign link is withdrawn (KeyList).
 *
 * Preflight-console vocabulary (PreflightConsole) and the still SpinningDevice;
 * no new visual language. Hive's mark comes from ChainNode (official logo).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Input, Spinner } from "@chakra-ui/react"
import { useUiTranslation } from "../i18n/ui"
import { rpcRequest } from "../lib/rpc"
import { generateQRSvg } from "../lib/qr"
import { ChainNode, PreflightCheck, PreflightList, PreflightStyles, type PreflightRow } from "./preflight/PreflightConsole"
import { SpinningDevice } from "./v3/SpinningDevice"
import {
	HIVE_KEY_DISPLAY_FIRMWARE_ERROR, DEFAULT_KEY_ROTATION, buildAccountCreateOp, buildCreateClaimedAccountOp, buildKeyRotationOp,
	hiveSignUri, hiveSignerUrl, isValidHiveAccountName, isValidHivePublicKey, normalizeHiveAccountName, operationJson, planKeyRotation, rotationRoles,
	type HiveAccountAuthorities, type HiveOperation, type HiveRoleKeys,
} from "../../shared/hive-onboarding"

type Lookup = { name: string; state: "idle" | "loading" | "found" | "missing" | "error"; account?: HiveAccountAuthorities }

/** Debounced account lookup by name (read-only, via api.keepkey.info). */
function useAccountLookup(input: string): Lookup {
	const name = normalizeHiveAccountName(input)
	const [res, setRes] = useState<Lookup>({ name: "", state: "idle" })
	useEffect(() => {
		if (!isValidHiveAccountName(name)) { setRes({ name, state: "idle" }); return }
		let cancelled = false
		setRes({ name, state: "loading" })
		const t = setTimeout(() => {
			rpcRequest<{ found: boolean; account?: HiveAccountAuthorities }>("hiveLookupAccount", { name }, 15000)
				.then(r => { if (!cancelled) setRes(r.found && r.account ? { name, state: "found", account: r.account } : { name, state: "missing" }) })
				.catch(() => { if (!cancelled) setRes({ name, state: "error" }) })
		}, 400)
		return () => { cancelled = true; clearTimeout(t) }
	}, [name])
	return res
}

const balanceHive = (balance?: string): number => {
	const m = /^(\d+(?:\.\d+)?) HIVE$/.exec(balance ?? "")
	return m ? Number(m[1]) : NaN
}

export type HiveSelfServeMode = "choose" | "pay" | "bring"

export function HiveSelfServe({ keys, activeKey, initialName, onResolved, initialMode = "choose" }: {
	keys: HiveRoleKeys | null; activeKey: string; initialName?: string; onResolved: () => void
	/** "bring" when the user already said they have an account (409 copy). */
	initialMode?: HiveSelfServeMode
}) {
	const uiText = useUiTranslation()
	const [mode, setMode] = useState<HiveSelfServeMode>(initialMode)
	// The live chain fee only: a guessed default could underpay (the op fails) or misstate the cost.
	const [fee, setFee] = useState<string | null>(null)
	const [feeFailed, setFeeFailed] = useState(false)
	const loadFee = useCallback(() => {
		setFeeFailed(false)
		rpcRequest<{ fee: string }>("hiveAccountCreationFee", undefined, 15000)
			.then(r => { if (r?.fee) setFee(r.fee); else setFeeFailed(true) })
			.catch(() => setFeeFailed(true))
	}, [])
	useEffect(loadFee, [loadFee])

	return (
		<div className="kk-pf-selfserve" data-hive-selfserve={mode} style={{ display: "grid", gap: 14, marginTop: 14 }}>
			<PreflightStyles />
			{mode === "choose" && (<>
				<p className="kk-pf-sub" style={{ margin: 0 }}>{uiText("KeepKey couldn't sponsor this account. You can still get on Hive:")}</p>
				<div className="kk-pf-tl">
					<button type="button" className="kk-pf-item kk-pf-link" style={{ textDecoration: "none", color: "inherit" }} data-hive-path="pay" onClick={() => setMode("pay")}>
						<ChainNode chainId="hive" />
						<div><b>{uiText("Pay for your own account")}</b><p>{uiText("You or a friend with a Hive account pays the {{fee}} creation fee. The new account uses this KeepKey's keys.", { fee: fee ?? "…" })}</p></div>
					</button>
					<button type="button" className="kk-pf-item kk-pf-link" style={{ textDecoration: "none", color: "inherit" }} data-hive-path="bring" onClick={() => setMode("bring")}>
						<ChainNode chainId="hive" />
						<div><b>{uiText("Bring your Hive account")}</b><p>{uiText("Already have a Hive account? Move its owner and active keys to this KeepKey and keep posting as you do today.")}</p></div>
					</button>
				</div>
			</>)}
			{mode !== "choose" && (
				<button type="button" className="kk-pf-link" style={{ justifySelf: "start" }} onClick={() => setMode("choose")}>{uiText("Back")}</button>
			)}
			{mode === "pay" && <PayPath keys={keys} fee={fee} feeFailed={feeFailed} onRetryFee={loadFee} initialName={initialName} activeKey={activeKey} onResolved={onResolved} />}
			{mode === "bring" && <BringPath keys={keys} activeKey={activeKey} onResolved={onResolved} />}
		</div>
	)
}

function DeviceHeader({ title, sub }: { title: string; sub: string }) {
	return (
		<div className="kk-pf-device">
			<SpinningDevice motion="still" scale={0.3} showWordmark={false}
				screen={<div style={{ fontSize: 22, letterSpacing: ".08em", textAlign: "center", width: "100%" }}>HIVE</div>} />
			<div style={{ minWidth: 0 }}>
				<h3 className="kk-pf-h">{title}</h3>
				<p className="kk-pf-sub">{sub}</p>
			</div>
		</div>
	)
}

 type Role = keyof HiveRoleKeys
const ALL_ROLES: Role[] = ["owner", "active", "posting", "memo"]

/**
 * Lists each key the operation installs, in full. "Show keys on KeepKey" is an
 * optional check (full key, paged, then QR on the device): keys from
 * hiveGetRoleKeys are host-reported, so a device that disagrees withdraws the
 * sign link (onMismatch).
 * ponytail: optional check, owner's call 11-30; gate signing on it again if malware-swapped keys become a concern.
 */
function KeyList({ keys, roles, confirmed, onConfirmed, onMismatch }: {
	keys: HiveRoleKeys; roles: Role[]; confirmed: ConfirmedKeys; onConfirmed: (role: Role, key: string) => void; onMismatch: (role: Role, key: string) => void
}) {
	const uiText = useUiTranslation()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState("")
	const pending = roles.filter(r => !isConfirmed(confirmed, keys, r))
	const run = async () => {
		setBusy(true); setError("")
		try {
			for (const role of pending) {
				const { publicKey } = await rpcRequest<{ publicKey: string }>("hiveShowRoleKey", { role }, 180000)
				if (publicKey !== keys[role]) { onMismatch(role, keys[role]); setError(uiText("Your KeepKey showed a different key than this page. Don't sign anything.")); return }
				onConfirmed(role, publicKey)
			}
		} catch (e: any) {
			const message = e?.message ?? String(e)
			setError(message === HIVE_KEY_DISPLAY_FIRMWARE_ERROR ? uiText("Your KeepKey needs firmware 7.16 or newer to show these keys in full. Update it, then check the keys.") : message)
		} finally { setBusy(false) }
	}
	return (
		<div data-hive-keycheck style={{ display: "grid", gap: 10 }}>
			<dl className="kk-pf-facts" style={{ margin: 0 }} data-hive-keys>
				{roles.map(r => <div key={r}><dt>{r}</dt><dd style={{ wordBreak: "break-all" }}>{keys[r]}{isConfirmed(confirmed, keys, r) ? " ✓" : ""}</dd></div>)}
			</dl>
			{pending.length > 0 && <button type="button" className="kk-pf-outline" style={{ justifySelf: "start" }} disabled={busy} onClick={run} data-hive-show-keys>
				{busy ? uiText("Confirm on your KeepKey…") : uiText("Show keys on KeepKey")}
			</button>}
			{error && <p className="kk-pf-sub" role="alert" style={{ margin: 0 }}>{error}</p>}
		</div>
	)
}

// A confirmation covers one role AND the key the device showed for it: if the
// keys change (another KeepKey, another account index), they are shown again.
type ConfirmedKeys = ReadonlySet<string>
const isConfirmed = (confirmed: ConfirmedKeys, keys: HiveRoleKeys, role: Role) => confirmed.has(`${role}:${keys[role]}`)
const useConfirmedRoles = () => {
	const [confirmed, setConfirmed] = useState<ConfirmedKeys>(new Set())
	const [mismatched, setMismatched] = useState<ConfirmedKeys>(new Set())
	return [confirmed, (role: Role, key: string) => setConfirmed(prev => new Set(prev).add(`${role}:${key}`)),
		mismatched, (role: Role, key: string) => setMismatched(prev => new Set(prev).add(`${role}:${key}`))] as const
}

const fieldStyle = { bg: "var(--surface-1)", border: "1px solid", borderColor: "var(--border)", fontSize: "14px" } as const

/** Optional KeepKey Client posting key: authorized next to the KeepKey's own
 *  posting key (either can post), so the browser can publish long posts the
 *  device cannot fit. Never owner or active. */
function useBrowserPostingKey() {
	const [value, setValue] = useState("")
	const key = HIVE_POSTING_AUTHORITY ? value.trim() : ""
	const valid = !key || isValidHivePublicKey(key)
	return { value, setValue, key: key && valid ? key : undefined, invalid: !valid }
}

function BrowserPostingKeyField({ field }: { field: ReturnType<typeof useBrowserPostingKey> }) {
	const uiText = useUiTranslation()
	return (
		<label className="kk-pf-facts" style={{ gap: 6 }}>
			<span className="kk-pf-dim" style={{ fontSize: 12 }}>{uiText("KeepKey Client posting key (optional)")}</span>
			<Input {...fieldStyle} value={field.value} onChange={e => field.setValue(e.target.value)} placeholder="STM" autoCapitalize="none" autoCorrect="off" spellCheck={false} data-hive-field="browser-posting" />
			<span className="kk-pf-dim" style={{ fontSize: 11 }}>{field.invalid ? uiText("Not a valid Hive public key.") : uiText("Lets the KeepKey Client publish long posts. It can post and vote, never move funds.")}</span>
		</label>
	)
}

function PayPath({ keys, fee, feeFailed, onRetryFee, initialName, activeKey, onResolved }: { keys: HiveRoleKeys | null; fee: string | null; feeFailed: boolean; onRetryFee: () => void; initialName?: string; activeKey: string; onResolved: () => void }) {
	const uiText = useUiTranslation()
	const [confirmed, confirm, mismatched, mismatch] = useConfirmedRoles()
	const [nameInput, setNameInput] = useState(initialName ?? "")
	const [payerInput, setPayerInput] = useState("")
	const browser = useBrowserPostingKey()
	const [useToken, setUseToken] = useState(true)
	const name = normalizeHiveAccountName(nameInput)
	const [avail, setAvail] = useState<{ name: string; available: boolean } | null>(null)
	useEffect(() => {
		setAvail(null)
		if (!isValidHiveAccountName(name)) return
		let cancelled = false
		const t = setTimeout(() => {
			rpcRequest<{ available: boolean }>("hiveUsernameAvailable", { name }, 10000)
				.then(r => { if (!cancelled) setAvail({ name, available: r.available === true }) })
				.catch(() => {})
		}, 400)
		return () => { cancelled = true; clearTimeout(t) }
	}, [name])
	const payer = useAccountLookup(payerInput)
	const tokens = payer.account?.pending_claimed_accounts ?? 0
	const claimed = tokens > 0 && useToken
	const feeNumber = fee ? Number(fee.split(" ")[0]) : 0
	const shortOnHive = !claimed && payer.state === "found" && balanceHive(payer.account?.balance) < feeNumber

	const nameOk = avail?.name === name && avail.available
	// Paying in HIVE needs the live fee; an account creation token does not.
	const ready = !!keys && nameOk && payer.state === "found" && (claimed || !!fee) && !browser.invalid
	const op = useMemo<HiveOperation | null>(() => {
		if (!ready || !keys) return null
		return claimed
			? buildCreateClaimedAccountOp({ creator: payer.name, newAccountName: name, keys, browserPostingKey: browser.key })
			: buildAccountCreateOp({ creator: payer.name, newAccountName: name, keys, fee: fee!, browserPostingKey: browser.key })
	}, [ready, keys, claimed, payer.name, name, fee, browser.key])

	const rows: PreflightRow[] = []
	if (name) rows.push(nameOk
		? { key: "name", status: "ok", title: uiText("@{{name}} is available", { name }) }
		: { key: "name", status: avail ? "block" : "warn", title: avail ? uiText("That name is taken or invalid.") : uiText("Checking the name…") })
	if (payer.state === "missing") rows.push({ key: "payer", status: "block", title: uiText("Paying account not found.") })
	if (payer.state === "error") rows.push({ key: "payer", status: "block", title: uiText("Couldn't reach the Hive network. Try again shortly.") })
	if (payer.state === "found") rows.push({
		key: "payer", status: shortOnHive ? "warn" : "ok",
		title: uiText("@{{name}} pays", { name: payer.name }),
		detail: claimed ? uiText("Spends one account creation token. No HIVE is spent.")
			: !fee ? (feeFailed ? uiText("Couldn't read the account creation fee from the KeepKey server. Try again.") : uiText("Reading the account creation fee…"))
			: shortOnHive ? uiText("The paying account may not hold enough HIVE for the {{fee}} fee.", { fee })
			: uiText("Spends the {{fee}} creation fee.", { fee }),
	})
	rows.push({ key: "keys", status: "ok", title: uiText("Uses this KeepKey's keys"), detail: uiText("The new account's owner, active, posting and memo keys are this KeepKey's public keys. Only this KeepKey can sign for it.") })

	return (<>
		<DeviceHeader title={uiText("Pay for your own account")} sub={uiText("You or a friend with a Hive account pays the {{fee}} creation fee. The new account uses this KeepKey's keys.", { fee: fee ?? "…" })} />
			{!fee && feeFailed && <button type="button" className="kk-pf-go" style={{ justifySelf: "start" }} onClick={onRetryFee} data-hive-fee-retry>{uiText("Read the fee again")}</button>}
		<label className="kk-pf-facts" style={{ gap: 6 }}>
			<span className="kk-pf-dim" style={{ fontSize: 12 }}>{uiText("New account name")}</span>
			<Input {...fieldStyle} value={nameInput} onChange={e => setNameInput(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} data-hive-field="name" />
		</label>
		<label className="kk-pf-facts" style={{ gap: 6 }}>
			<span className="kk-pf-dim" style={{ fontSize: 12 }}>{uiText("The Hive account that pays (yours or a friend's)")}</span>
			<Input {...fieldStyle} value={payerInput} onChange={e => setPayerInput(e.target.value)} placeholder="@" autoCapitalize="none" autoCorrect="off" spellCheck={false} data-hive-field="payer" />
		</label>
		{HIVE_POSTING_AUTHORITY && <BrowserPostingKeyField field={browser} />}
		{tokens > 0 && (
			<PreflightCheck checked={useToken} onChange={setUseToken}>{uiText("Use an account creation token (no HIVE spent)")}</PreflightCheck>
		)}
		<PreflightList rows={rows} />
		{op && keys && <KeyList keys={keys} roles={ALL_ROLES} confirmed={confirmed} onConfirmed={confirm} onMismatch={mismatch} />}
		{op && keys && !ALL_ROLES.some(r => isConfirmed(mismatched, keys, r)) && <SignPanel op={op} signer={payer.name} activeKey={activeKey} onResolved={onResolved} />}
	</>)
}

function BringPath({ keys, activeKey, onResolved }: { keys: HiveRoleKeys | null; activeKey: string; onResolved: () => void }) {
	const uiText = useUiTranslation()
	const [input, setInput] = useState("")
	const browser = useBrowserPostingKey()
	const [keepPosting, setKeepPosting] = useState(DEFAULT_KEY_ROTATION.keepPosting)
	const [moveOwner, setMoveOwner] = useState(DEFAULT_KEY_ROTATION.moveOwner)
	const [keepApps, setKeepApps] = useState(DEFAULT_KEY_ROTATION.keepPostingAccountAuths)
	const [keepActiveAccounts, setKeepActiveAccounts] = useState(DEFAULT_KEY_ROTATION.keepActiveAccountAuths)
	const [confirmed, confirm, mismatched, mismatch] = useConfirmedRoles()
	const lookup = useAccountLookup(input)
	const account = lookup.state === "found" ? lookup.account! : null
	const choice = { keepPosting, moveOwner }
	const plan = account && keys ? planKeyRotation(account, keys, choice) : null
	const op = account && keys && plan && !plan.alreadyOnKeepKey
		&& (keepPosting || !browser.invalid)
		? buildKeyRotationOp(account, keys, { ...choice, keepPostingAccountAuths: keepApps, keepActiveAccountAuths: keepActiveAccounts, browserPostingKey: keepPosting ? undefined : browser.key })
		: null
	const roles = rotationRoles(choice)

	const rows: PreflightRow[] = []
	if (lookup.state === "missing") rows.push({ key: "acct", status: "block", title: uiText("Account not found.") })
	if (lookup.state === "error") rows.push({ key: "acct", status: "block", title: uiText("Couldn't reach the Hive network. Try again shortly.") })
	if (plan?.alreadyOnKeepKey) rows.push({ key: "done", status: "ok", title: uiText("This account already uses this KeepKey's keys.") })
	if (plan && !plan.alreadyOnKeepKey) {
		rows.push(moveOwner
			? { key: "owner", status: "warn", title: uiText("Owner key → this KeepKey"),
				detail: <>{uiText("Afterwards only this KeepKey can change the account's keys, and your KeepKey recovery sentence is the backup. For 30 days Hive's account recovery still accepts the old owner key through your recovery account.")}
					<PreflightCheck checked={moveOwner} onChange={setMoveOwner}>{uiText("Move the owner key (recommended)")}</PreflightCheck></> }
			: { key: "owner", status: "danger", title: uiText("Owner key stays as it is"),
				detail: <>{uiText("Anyone with your old master password or owner key can still take the account back from this KeepKey.")}
					<PreflightCheck checked={moveOwner} onChange={setMoveOwner}>{uiText("Move the owner key (recommended)")}</PreflightCheck></> })
		rows.push({ key: "active", status: "warn", title: uiText("Active key → this KeepKey"), detail: uiText("Replaces the current active keys. Transfers and wallet actions will need your KeepKey.") })
		rows.push(keepPosting
			? { key: "posting", status: "ok", title: uiText("Posting key stays as it is"),
				detail: <>{uiText("Posts, votes and the apps you use keep working as they do today.")}
					<PreflightCheck checked={keepPosting} onChange={setKeepPosting}>{uiText("Keep my current posting key")}</PreflightCheck></> }
			: { key: "posting", status: "warn", title: uiText("Posting key → this KeepKey"),
				detail: <>{uiText("Replaces the current posting keys. Posts, votes and comments will need your KeepKey.")}
					<PreflightCheck checked={keepPosting} onChange={setKeepPosting}>{uiText("Keep my current posting key")}</PreflightCheck></> })
		if (plan.memoChanges) rows.push({ key: "memo", status: "warn", title: uiText("Memo key → this KeepKey"),
			detail: uiText("Encrypted memos sent to the old memo key can't be read with the new one.") })
		if (plan.postingApps.length) rows.push({
			key: "apps", status: keepApps ? "warn" : "ok", title: uiText("Apps with posting access"),
			detail: <PreflightCheck checked={keepApps} onChange={setKeepApps}>{uiText("Keep {{apps}}", { apps: plan.postingApps.map(([n]) => n).join(", ") })}</PreflightCheck>,
		})
		if (plan.activeAccounts.length) rows.push({
			key: "activeAccounts", status: "warn", title: uiText("Accounts with active access"),
			detail: <PreflightCheck checked={keepActiveAccounts} onChange={setKeepActiveAccounts}>{uiText("Keep {{accounts}}", { accounts: plan.activeAccounts.map(([n]) => n).join(", ") })}</PreflightCheck>,
		})
		if (plan.droppedForMultisig.length) rows.push({
			key: "multisig", status: "danger", title: uiText("Multisig authority"),
			detail: uiText("{{accounts}} will be removed so no account gains control alone.", { accounts: plan.droppedForMultisig.join(", ") }),
		})
	}

	// One screen: name, keys, one button. The per-key choices (defaults are the
	// recommended ones) live under Options (owner 11-30: "too much text and noise").
	const OPTION_ROWS = new Set(["owner", "active", "posting", "memo", "apps", "activeAccounts"])
	const main = rows.filter(r => !OPTION_ROWS.has(r.key))
	const options = rows.filter(r => OPTION_ROWS.has(r.key))

	return (<>
		<DeviceHeader title={uiText("Bring your Hive account")} sub={uiText("Your money and account recovery move to your KeepKey. Posting can stay in the wallet you use today.")} />
		<label className="kk-pf-facts" style={{ gap: 6 }}>
			<span className="kk-pf-dim" style={{ fontSize: 12 }}>{uiText("Your Hive account")}</span>
			<Input {...fieldStyle} value={input} onChange={e => setInput(e.target.value)} placeholder="@" autoCapitalize="none" autoCorrect="off" spellCheck={false} data-hive-field="account" />
		</label>
		{HIVE_POSTING_AUTHORITY && !keepPosting && <BrowserPostingKeyField field={browser} />}
		{lookup.state === "loading" && <Spinner size="sm" />}
		{main.length > 0 && <PreflightList rows={main} />}
		{op && keys && <KeyList keys={keys} roles={roles} confirmed={confirmed} onConfirmed={confirm} onMismatch={mismatch} />}
		{op && account && keys && !roles.some(r => isConfirmed(mismatched, keys, r)) && (<>
			<p className="kk-pf-sub" style={{ margin: 0 }}>{moveOwner
				? uiText("Sign it with the account's owner key or master password, for example on HiveSigner.")
				: uiText("Sign it with the account's current active key.")}</p>
			<SignPanel op={op} signer={account.name} activeKey={activeKey} onResolved={onResolved} />
		</>)}
		{options.length > 0 && (
			<details data-hive-options>
				<summary className="kk-pf-link">{uiText("Options")}</summary>
				<PreflightList rows={options} />
			</details>
		)}
		{plan?.alreadyOnKeepKey && <ResolveWatcher activeKey={activeKey} onResolved={onResolved} />}
	</>)
}

/** Polls Pioneer's pubkey → account lookup until this KeepKey's active key controls an account. */
function ResolveWatcher({ activeKey, onResolved }: { activeKey: string; onResolved: () => void }) {
	const uiText = useUiTranslation()
	const done = useRef(false)
	const resolved = useRef(onResolved)
	resolved.current = onResolved
	useEffect(() => {
		let stopped = false
		const deadline = Date.now() + 15 * 60_000
		const tick = async () => {
			if (stopped || done.current) return
			try {
				const r = await rpcRequest<{ account?: unknown }>("hiveGetAccount", { pubkey: activeKey }, 15000)
				if (r?.account && !stopped) { done.current = true; resolved.current(); return }
			} catch { /* keep polling */ }
			if (!stopped && Date.now() < deadline) setTimeout(tick, 5000)
		}
		const first = setTimeout(tick, 3000)
		return () => { stopped = true; clearTimeout(first) }
	}, [activeKey])
	return (
		<div className="kk-pf-hint" data-hive-waiting style={{ display: "flex", gap: 8, justifyContent: "center", alignItems: "center" }}>
			<Spinner size="xs" />{uiText("Waiting for the account on chain…")}
		</div>
	)
}

/** QR (hive-uri) + HiveSigner link + copy, then wait for the account to appear. */
function SignPanel({ op, signer, activeKey, onResolved, watch = true }: { op: HiveOperation; signer: string; activeKey: string; onResolved: () => void; watch?: boolean }) {
	const uiText = useUiTranslation()
	const [copied, setCopied] = useState<"op" | null>(null)
	const uri = hiveSignUri(op, signer)
	const qr = useMemo(() => { try { return generateQRSvg(uri, 3, 2) } catch { return "" } }, [uri])
	const copy = (what: "op") => {
		navigator.clipboard?.writeText(operationJson(op)).catch(() => {})
		setCopied(what); setTimeout(() => setCopied(null), 1200)
	}
	return (
		<div data-hive-sign={op[0]} style={{ display: "grid", gap: 12 }}>
			<button type="button" className="kk-pf-go" style={{ justifySelf: "start" }} data-hive-open-hivesigner
				onClick={() => rpcRequest("openUrl", { url: hiveSignerUrl(op) }).catch(() => {})}>{uiText("Open in HiveSigner")}</button>
			<details data-hive-sign-details>
			<summary className="kk-pf-link">{uiText("Details")}</summary>
			<div style={{ display: "grid", gap: 12, marginTop: 8 }}>
			<button type="button" className="kk-pf-outline" style={{ justifySelf: "start" }} data-hive-copy-op onClick={() => copy("op")}>{copied === "op" ? uiText("Copied") : uiText("Copy operation")}</button>
			{qr && (
				<div style={{ display: "grid", justifyItems: "center", gap: 8 }}>
					<div data-hive-qr style={{ width: 200, maxWidth: "100%", borderRadius: 10, overflow: "hidden", lineHeight: 0 }}
						dangerouslySetInnerHTML={{ __html: qr.replace(/width="\d+" height="\d+"/, 'width="100%" height="100%"') }} />
					<p className="kk-pf-hint" style={{ margin: 0 }}>{uiText("Scan with a Hive mobile wallet. If your wallet can't open it, use HiveSigner or copy the operation.")}</p>
				</div>
			)}
			<dl className="kk-pf-facts" style={{ margin: 0 }}>
				<div><dt>{uiText("Signer")}</dt><dd>@{signer}</dd></div>
				<div><dt>{uiText("Operation")}</dt><dd>{op[0]}</dd></div>
			</dl>
			</div>
			</details>
			{watch && <ResolveWatcher activeKey={activeKey} onResolved={onResolved} />}
		</div>
	)
}
