import { useUiTranslation } from "../../i18n/ui"
import { useState, useEffect, useCallback } from "react"
import { Box, Text, VStack, Flex, Button } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import type { DeviceStateInfo, PinRequestType } from "../../../shared/types"
import { KeepKeyUILogo } from "../logo/keepkey-ui"
import { Z } from "../../lib/z-index"
import { rpcRequest } from "../../lib/rpc"
import { DOCS_LINKS, watch } from "../../../shared/docs-links"
import { DocsLink } from "../DocsLink"

type WaitInfo = Pick<DeviceStateInfo, "desktopPinFailures" | "unlockRequestedAt" | "unlockRequester" | "retryAfterWrongPin">

function PinWait({ info }: { info?: WaitInfo }) {
	const { t } = useTranslation("device")
	const [now, setNow] = useState(Date.now)
	const [total, setTotal] = useState("")
	const start = info?.unlockRequestedAt
	useEffect(() => {
		if (start === undefined) return
		const timer = window.setInterval(() => setNow(Date.now()), 1000)
		return () => window.clearInterval(timer)
	}, [start])
	const elapsed = start === undefined ? undefined : Math.max(0, Math.floor((now - start) / 1000))
	const seconds = /^\d{1,10}$/.test(total) ? Number(total) : 0
	const hasTotal = seconds > 0 && seconds <= 0xffffffff
	const failures = info?.desktopPinFailures ?? 0
	return (
		<VStack gap="2" mb="3" fontSize="sm" color="kk.textSecondary" textAlign="center">
			<Text>{t("pin.waitingForDevice", { defaultValue: "Keep your KeepKey plugged in while you wait for its PIN grid." })}</Text>
			{failures >= 3 && <Text>{t("pin.waitKnownFailures", { number: failures, defaultValue: "Desktop observed {{number}} incorrect PIN entries on this KeepKey." })}</Text>}
			{info?.retryAfterWrongPin && failures >= 4 && failures < 32 && <Text>{t("pin.waitDoubled", { defaultValue: "The next PIN wait is twice as long." })}</Text>}
			{info?.unlockRequester === "paired-app" && <Text>{t("pin.waitRequester", { defaultValue: "A paired app requested this unlock." })}</Text>}
			{elapsed !== undefined && <>
				<Text>{t("pin.waitElapsed", { seconds: elapsed, defaultValue: "Waiting {{seconds}} s" })}</Text>
				<label>
					{t("pin.waitTotal", { defaultValue: "Wait time shown on your KeepKey (seconds)" })}
					<input type="number" min="1" max="4294967295" step="1" inputMode="numeric" autoComplete="off"
						style={{ width: "7em", marginInlineStart: "0.5em", border: "1px solid currentColor", borderRadius: 4, paddingInline: 6 }}
						value={total} onChange={e => setTotal(e.currentTarget.value)} />
				</label>
				{hasTotal && <Text>{t("pin.waitRemaining", { seconds: Math.max(0, seconds - elapsed), defaultValue: "Approximately {{seconds}} s remaining" })}</Text>}
			</>}
		</VStack>
	)
}

interface PinEntryProps {
	waitInfo?: WaitInfo
	type?: PinRequestType
	failed?: boolean
	/** Device's Failure for the last PIN sent; code 7 = Failure_PinInvalid. */
	errorDetail?: { code?: number; message?: string } | null
	/** Bumps on every device PinMatrixRequest (new scramble). */
	requestSeq?: number
	onSubmit: (pin: string) => void
	onCancel: () => void
	/** Resolves `{ deferred: true }` when the wipe waits for the replug (device-wipe.ts). */
	onWipe?: () => Promise<{ deferred?: boolean } | void>
	wipeDeferred?: boolean
	onCancelDeferredWipe?: () => Promise<void>
	/** False while the device counts down after wrong PINs: it reads nothing, so typed PINs are lost. */
	deviceAsking?: boolean
}

const TITLE_KEYS = {
	"current": "pin.enterPin",
	"new-first": "pin.createPin",
	"new-second": "pin.confirmPin",
} as const satisfies Record<PinRequestType, string>

const DESCRIPTION_KEYS = {
	"current": "pin.enterDescription",
	"new-first": "pin.createDescription",
	"new-second": "pin.confirmDescription",
} as const satisfies Record<PinRequestType, string>

const PIN_ANIMATIONS = `
	@keyframes pinFadeIn {
		0%   { opacity: 0; transform: scale(0.92); }
		100% { opacity: 1; transform: scale(1); }
	}
	@keyframes pinOverlayFadeIn {
		0%   { opacity: 0; }
		100% { opacity: 1; }
	}
	@keyframes pinDotPop {
		0%   { transform: scale(0.5); opacity: 0; }
		60%  { transform: scale(1.2); }
		100% { transform: scale(1); opacity: 1; }
	}
	@keyframes pinLogoGlow {
		0%, 100% { filter: drop-shadow(0 0 2px rgba(233,196,106, 0.3)); }
		50%      { filter: drop-shadow(0 0 6px rgba(233,196,106, 0.6)); }
	}
	@keyframes pinShake {
		0%, 100% { transform: translateX(0); }
		10%, 50%, 90% { transform: translateX(-4px); }
		30%, 70% { transform: translateX(4px); }
	}
	@keyframes pinErrorFadeIn {
		0%   { opacity: 0; transform: translateY(-4px); }
		100% { opacity: 1; transform: translateY(0); }
	}
`

/**
 * PIN entry pad matching KeepKey's scrambled 3x3 layout.
 * The device screen shows scrambled numbers; the user taps
 * position-based buttons (1-9) on this grid.
 */
export function PinEntry({ waitInfo, type = "current", failed, errorDetail, requestSeq, onSubmit, onCancel, onWipe, deviceAsking = true, wipeDeferred = false, onCancelDeferredWipe }: PinEntryProps) {
  const uiText = useUiTranslation()

	const { t } = useTranslation("device")
	const [pin, setPin] = useState("")
	const [showError, setShowError] = useState(false)
	const [showWipeConfirm, setShowWipeConfirm] = useState(false)
	const [wipeAcknowledged, setWipeAcknowledged] = useState(false)
	const [wiping, setWiping] = useState(false)
	const [wipeError, setWipeError] = useState<string | null>(null)
	// The wipe waits for the replug. Known here as soon as the wipe call returns,
	// before (or without) the engine's wipePending push.
	const [deferredHere, setDeferredHere] = useState(false)
	useEffect(() => { if (!wipeDeferred) setDeferredHere(false) }, [wipeDeferred])
	const deferred = wipeDeferred || deferredHere
	// Cancel during the countdown asks first: stopping can cost a whole new wait.
	const [confirmStop, setConfirmStop] = useState(false)
	const showingWipe = showWipeConfirm || deferred
	useEffect(() => { if (deviceAsking) setConfirmStop(false) }, [deviceAsking])

	// Show error banner when failed prop becomes true
	useEffect(() => {
		if (failed) setShowError(true)
	}, [failed])

	// The device re-scrambles on every PinMatrixRequest, so a partial entry is stale.
	useEffect(() => { setPin("") }, [requestSeq])

	// Reset pin when type changes (e.g. new-first -> new-second)
	useEffect(() => {
		setPin("")
		setShowWipeConfirm(false)
		setWipeAcknowledged(false)
	}, [type])

	const handleWipe = useCallback(async () => {
		if (!onWipe) return
		setWiping(true)
		setWipeError(null)
		try {
			if ((await onWipe())?.deferred) setDeferredHere(true)
		} catch (e: any) {
			console.error("wipeDevice from PIN:", e)
			setWipeError(e?.message || String(e))
		} finally {
			setWiping(false)
		}
	}, [onWipe])

	const handleDigit = useCallback((digit: string) => {
		if (!deviceAsking) return
		setShowError(false)
		setPin((p) => (p.length < 9 ? p + digit : p))
	}, [deviceAsking])

	const handleBackspace = useCallback(() => {
		setPin((p) => p.slice(0, -1))
	}, [])

	const handleSubmit = useCallback(() => {
		if (pin.length > 0 && deviceAsking) {
			onSubmit(pin)
			setPin("")
		}
	}, [pin, onSubmit, deviceAsking])

	// Keyboard support: 1-9 digits, backspace, enter
	useEffect(() => {
		if (showingWipe) return
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key >= "1" && e.key <= "9") {
				handleDigit(e.key)
			} else if (e.key === "Backspace") {
				handleBackspace()
			} else if (e.key === "Enter") {
				handleSubmit()
			}
		}
		window.addEventListener("keydown", onKeyDown)
		return () => window.removeEventListener("keydown", onKeyDown)
	}, [showingWipe, handleDigit, handleBackspace, handleSubmit])

	// KeepKey PIN pad layout: 7 8 9 / 4 5 6 / 1 2 3
	const rows = [
		["7", "8", "9"],
		["4", "5", "6"],
		["1", "2", "3"],
	]

	return (
		<Flex
			position="fixed"
			top={0}
			left={0}
			w="100vw"
			h="100vh"
			bg="rgba(11,11,14,0.28)"
			align="center"
			justify="center"
			zIndex={Z.overlay + 10}
			backdropFilter="blur(20px) saturate(140%)"
			style={{ animation: "pinOverlayFadeIn 0.25s ease-out" }}
		>
			<style>{PIN_ANIMATIONS}</style>
			<Box
				borderRadius="22px"
				p="8"
				maxH="100vh"
				overflowY="auto"
				maxW="360px"
				w="90%"
				border="1px solid rgba(255,255,255,0.10)"
				style={{
					animation: "pinFadeIn 0.3s ease-out",
					// True glass: barely-tinted dark fill so the blurred backdrop
					// shows through, paired with a stronger blur and a gold halo
					// so the modal still reads as a focused, important surface.
					background:
						"linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.015)), rgba(16,16,21,0.62)",
					backdropFilter: "blur(32px) saturate(160%)",
					WebkitBackdropFilter: "blur(32px) saturate(160%)",
					boxShadow:
						"0 0 0 1px rgba(233,196,106,0.22), 0 0 40px -6px rgba(233,196,106,0.18), 0 24px 60px -16px rgba(0,0,0,0.8), 0 4px 12px -4px rgba(0,0,0,0.5)",
				}}
			>
				{/* Setting a PIN is two entries; users who skim miss that and get stuck. */}
				{type !== "current" && (
					<Flex justify="center" mb="3">
						<Text fontSize="xs" fontWeight="700" letterSpacing="0.08em" textTransform="uppercase"
							color="kk.gold" border="1px solid" borderColor="rgba(233,196,106,0.45)" borderRadius="full" px="3" py="1">
							{t("pin.setupStep", { step: type === "new-first" ? 1 : 2 })}
						</Text>
					</Flex>
				)}
				<Text fontSize="xl" fontWeight="bold" mb="2" textAlign="center" color="kk.textPrimary">
					{!showingWipe && (deviceAsking ? t(TITLE_KEYS[type]) : t("status.waitForPin", { ns: "nav", defaultValue: "Waiting for your KeepKey to ask for the PIN" }))}
				</Text>
				<Text color="kk.textSecondary" fontSize="sm" mb="2" textAlign="center">
					{deviceAsking && t(DESCRIPTION_KEYS[type])}
				</Text>
				{/* openUrl RPC: target="_blank" is a dead click in Electrobun. */}
				<Flex justify="center" align="center" gap="3" mb="5">
					<Box as="button" type="button" fontSize="xs" color="kk.gold" textDecoration="underline"
						onClick={() => rpcRequest("openUrl", { url: DOCS_LINKS.pinScrambled }).catch(() => {})}>
						{t("pin.howPinWorks")}
					</Box>
					<DocsLink href={watch('intro-more-forgot-pin')} label={uiText("Watch video")} />
				</Flex>

				{!showingWipe && (<>
				{/* Incorrect PIN error banner */}
				{showError && type === "current" && (deviceAsking || errorDetail?.code !== 7) && (
					<Box
						bg="rgba(255, 59, 48, 0.08)"
						borderRadius="md"
						border="1px solid"
						borderColor="rgba(255, 59, 48, 0.3)"
						px="3"
						py="2"
						mb="4"
						textAlign="center"
						style={{ animation: "pinErrorFadeIn 0.25s ease-out" }}
					>
						<Text fontSize="sm" fontWeight="600" color="kk.error">
							{t("pin.incorrectPin")}
						</Text>
						<Text fontSize="xs" color="kk.textSecondary" mt="1">
							{errorDetail?.code !== undefined && errorDetail.code !== 7 && errorDetail.message
								? `Device: ${errorDetail.message}`
								: t("pin.tryAgainDescription")}
						</Text>
					</Box>
				)}

				{/* PIN display - masked dots, transparent so the glass card shows through */}
				<Box
					bg="transparent"
					borderRadius="12px"
					border="1px solid"
					borderColor={showError ? "rgba(255, 59, 48, 0.5)" : pin.length > 0 ? "kk.gold" : "rgba(255,255,255,0.10)"}
					p="3"
					mb="5"
					textAlign="center"
					fontFamily="mono"
					fontSize="2xl"
					letterSpacing="8px"
					minH="48px"
					color={showError ? "kk.error" : "kk.gold"}
					transition="border-color 0.2s ease, color 0.2s ease"
					style={showError ? { animation: "pinShake 0.4s ease-out" } : undefined}
				>
					{pin.length > 0
						? pin.split("").map((_, i) => (
							<Box
								key={i}
								as="span"
								display="inline-block"
								style={{ animation: `pinDotPop 0.15s ease-out ${i * 0.03}s both` }}
							>
								{"\u2022"}
							</Box>
						))
						: "\u00A0"
					}
				</Box>

				{!deviceAsking && <PinWait key={waitInfo?.unlockRequestedAt} info={waitInfo} />}

				{/* 3x3 PIN pad */}
				<VStack gap="3" mb="5" opacity={deviceAsking ? 1 : 0.4}>
					{rows.map((row, i) => (
						<Flex key={i} gap="3" justifyContent="center">
							{row.map((digit) => (
								<Button
									key={digit}
									onClick={() => handleDigit(digit)}
									w="72px"
									h="72px"
									bg="rgba(255,255,255,0.03)"
									border="1px solid"
									borderColor="rgba(255,255,255,0.10)"
									color="kk.textPrimary"
									fontSize="xl"
									fontWeight="bold"
									borderRadius="16px"
									transition="all 0.15s ease"
									_hover={{ borderColor: "rgba(233,196,106,0.6)", bg: "rgba(233,196,106,0.08)", transform: "scale(1.05)" }}
									_active={{ bg: "kk.gold", borderColor: "kk.gold", color: "black", transform: "scale(0.95)" }}
									disabled={pin.length >= 9 || !deviceAsking}
									css={{ backdropFilter: "blur(12px) saturate(140%)" }}
								>
									{"\u2022"}
								</Button>
							))}
						</Flex>
					))}
				</VStack>

				{/* Action buttons */}
				<Flex gap="3" justifyContent="center">
					<Button
						onClick={handleBackspace}
						size="md"
						bg="rgba(255,255,255,0.03)"
						border="1px solid rgba(255,255,255,0.10)"
						borderRadius="12px"
						color="kk.textSecondary"
						transition="all 0.15s ease"
						_hover={{ borderColor: "rgba(233,196,106,0.6)", color: "kk.textPrimary", bg: "rgba(233,196,106,0.06)" }}
						_active={{ transform: "scale(0.97)" }}
						disabled={pin.length === 0}
						flex={1}
						css={{ backdropFilter: "blur(12px) saturate(140%)" }}
					>
						{t("pin.backspace")}
					</Button>
					<Button
						onClick={handleSubmit}
						size="md"
						bg="kk.gold"
						color="black"
						fontWeight="semibold"
						borderRadius="12px"
						transition="all 0.15s ease"
						_hover={{ bg: "kk.goldHover", transform: "scale(1.02)", boxShadow: "0 0 24px -4px rgba(233,196,106,0.5)" }}
						_active={{ transform: "scale(0.97)" }}
						disabled={pin.length === 0 || !deviceAsking}
						flex={1}
					>
						{type === "current" ? t("pin.unlock") : t("confirm", { ns: "common" })}
					</Button>
				</Flex>
			</>)}

				{type === "current" && !showingWipe && confirmStop && !deviceAsking && (
					<VStack gap="2" mt="3" data-testid="pin-stop-confirm">
						<Text fontSize="sm" color="kk.warning" textAlign="center">
							{t("pin.stopWhileWaiting", { defaultValue: "If your KeepKey shows a wait, leave it plugged in. You can resume this request with Unlock." })}
						</Text>
						<Button size="sm" bg="kk.gold" color="black" w="100%" onClick={() => setConfirmStop(false)}>
							{t("pin.keepWaiting", { defaultValue: "Keep waiting" })}
						</Button>
						<Button size="sm" variant="ghost" color="kk.textMuted" w="100%" onClick={onCancel}>
							{t("pin.stopAnyway", { defaultValue: "Stop anyway" })}
						</Button>
					</VStack>
				)}

				{type === "current" && !showingWipe && !(confirmStop && !deviceAsking) && (
					<>
						<Button
							onClick={deviceAsking ? onCancel : () => setConfirmStop(true)}
							size="sm"
							variant="ghost"
							color="kk.textMuted"
							transition="color 0.15s ease"
							_hover={{ color: "kk.error" }}
							w="100%"
							mt="3"
						>
							{t("cancel", { ns: "common" })}
						</Button>
						{onWipe && (
							<Text
								fontSize="xs"
								color="kk.textMuted"
								textAlign="center"
								mt="2"
								cursor="pointer"
								transition="color 0.15s ease"
								_hover={{ color: "kk.error" }}
								onClick={() => setShowWipeConfirm(true)}
							>
								{t("pin.forgotPinWipe")}
							</Text>
						)}
					</>
				)}

				{/* Wipe confirmation panel */}
				{showingWipe && (
					<Box
						mt="4"
						p="4"
						bg="rgba(255, 59, 48, 0.06)"
						borderRadius="lg"
						border="1px solid"
						borderColor="rgba(255, 59, 48, 0.3)"
					>
						<Text fontSize="sm" fontWeight="600" color="kk.error" mb="2">
							{t("pin.wipeWarningTitle")}
						</Text>
						<Text fontSize="xs" color="kk.textSecondary" mb="3" lineHeight="1.5">
							{t("pin.wipeWarningDescription")}
						</Text>
						<Flex
							as="label"
							align="flex-start"
							gap="2"
							mb="3"
							cursor="pointer"
							userSelect="none"
						>
							<Box
								as="input"
								type="checkbox"
								checked={wipeAcknowledged}
								onChange={(e: any) => setWipeAcknowledged(e.target.checked)}
								mt="1"
								accentColor="var(--gold)"
							/>
							<Text fontSize="xs" color="kk.textSecondary" lineHeight="1.4">
								{t("pin.wipeAcknowledge")}
							</Text>
						</Flex>
						<Flex gap="2">
							<Button
								size="sm"
								variant="outline"
								borderColor="rgba(233,196,106, 0.2)"
								color="kk.textSecondary"
								_hover={{ borderColor: "kk.gold", color: "kk.textPrimary" }}
								flex={1}
								onClick={async () => {
									try {
										if (deferred) await onCancelDeferredWipe?.()
										setDeferredHere(false)
										setShowWipeConfirm(false)
										setWipeAcknowledged(false)
										setWipeError(null)
									} catch (e: any) { setWipeError(e?.message || String(e)) }
								}}
								disabled={wiping}
							>
								{t("cancel", { ns: "common" })}
							</Button>
							<Button
								size="sm"
								bg="kk.error"
								color="white"
								fontWeight="600"
								_hover={{ opacity: 0.85 }}
								_active={{ transform: "scale(0.97)" }}
								flex={1}
								onClick={handleWipe}
								disabled={!wipeAcknowledged || wiping || deferred}
							>
								{wiping ? t("pin.wiping") : t("pin.wipeDevice")}
							</Button>
						</Flex>
						{wiping && (
							<Text fontSize="xs" color="kk.gold" mt="3">
								{t("pin.wipeConfirmOnDevice")}
							</Text>
						)}
						{deferred && !wipeError && <Text fontSize="xs" color="kk.gold" mt="3">{t("replugToWipe", { ns: "nav" })}</Text>}
						{wipeError && (
							<Text fontSize="xs" color="kk.error" mt="3">
								{t("pin.wipeFailed", { error: wipeError })}
							</Text>
						)}
					</Box>
				)}

				<Flex justify="flex-end" mt="3">
					<Box
						w="28px"
						h="28px"
						p="3px"
						borderRadius="md"
						border="1px solid"
						borderColor="rgba(233,196,106, 0.3)"
						style={{ animation: "pinLogoGlow 3s ease-in-out infinite" }}
					>
						<KeepKeyUILogo style={{ opacity: 0.5 }} />
					</Box>
				</Flex>
			</Box>
		</Flex>
	)
}
