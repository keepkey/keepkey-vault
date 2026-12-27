import { useUiTranslation } from "../i18n/ui"
import { SecurityTips } from "./SecurityTips"
import { useState, useCallback, useEffect, useRef } from "react"
import { MAX_NEW_BTC_ADDRESSES } from "../lib/btc-receive"
import { describeVerifyAddressError } from "../lib/verify-address-error"
import { useTranslation } from "react-i18next"
import { chakra, Box, Text, Flex } from "@chakra-ui/react"
import { FaCopy, FaCheck, FaEye, FaSpinner, FaPlus, FaMinus } from "react-icons/fa"
import { generateQRSvg } from "../lib/qr"
import { rpcRequest } from "../lib/rpc"
import { pathToString } from "../lib/bip44"
import { PathEditDialog } from "./PathEditDialog"
import { DocsLink } from "./DocsLink"
import { DOCS_LINKS, watch } from "../../shared/docs-links"
import type { ChainDef } from "../../shared/chains"
import { receivePaymentUri } from '../../shared/receive-payment-uri'

interface ReceiveViewProps {
	chain: ChainDef
	address: string | null
	assetCaip?: string
	loading: boolean
	error?: string | null
	currentPath: number[]
	onDerive: (path?: number[]) => void
	scriptType?: string
	xpub?: string
	// BTC change/index controls (only passed for Bitcoin)
	isBtc?: boolean
	btcChangeIndex?: 0 | 1
	btcAddressIndex?: number
	btcAddressWarning?: string
	/** Highest index "+" may reach (see btcAddressIndexLimit). Defaults to MAX_NEW_BTC_ADDRESSES past index 0. */
	btcAddressIndexLimit?: number
	onBtcChangeIndex?: (v: 0 | 1) => void
	onBtcAddressIndex?: (v: number) => void
	// TON bounceable toggle
	isTon?: boolean
	tonBounceable?: boolean
	onTonBounceableChange?: (bounceable: boolean) => void
	// Watch-only: no device — hide device-required actions (verify-on-device, derive/retry).
	watchOnly?: boolean
	/** Watch-only with a connected KeepKey that holds this wallet: verify-on-device goes through this. */
	onShowOnDevice?: () => Promise<void>
	/** False for chains whose firmware fixes the account path (Monero): no path editor. */
	pathEditable?: boolean
	/** An edited path becomes a saved account (shared/chain-accounts.ts), not a look at one address. */
	pathAddsAccount?: boolean
	/** Account and network identifiers are available separately for simplified asset flows. */
	showDetails?: boolean
}

/** Eyebrow + ink-0 mono block + copy chip on the right.
 *  Click anywhere on the block (or the chip) to copy. */
function CopyableField({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
	const { t } = useTranslation("common")
	const [copied, setCopied] = useState(false)
	const copy = () => {
		navigator.clipboard.writeText(value)
			.then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
			.catch(() => console.warn('[CopyableField] Clipboard not available'))
	}
	return (
		<Box w="100%">
			<Flex align="center" justify="space-between" mb="2">
				<Text
					fontSize="10px"
					color="var(--text-3)"
					textTransform="uppercase"
					letterSpacing="0.18em"
					fontWeight="500"
				>
					{label}
				</Text>
				<Box
					as="button"
					onClick={copy}
					cursor="pointer"
					color={copied ? "var(--teal)" : "var(--text-2)"}
					_hover={{ color: copied ? "var(--teal)" : "var(--text-0)" }}
					transition="color 0.15s"
					display="flex"
					alignItems="center"
					gap="1.5"
					fontSize="11px"
					letterSpacing="0.04em"
					textTransform="uppercase"
					fontFamily="mono"
					className="electrobun-webkit-app-region-no-drag"
				>
					<Box as={copied ? FaCheck : FaCopy} fontSize="10px" />
					{copied ? t("copied") : t("copy")}
				</Box>
			</Flex>
			<Box
				as="button"
				onClick={copy}
				w="100%"
				textAlign="left"
				bg="var(--ink-0)"
				border="1px solid var(--line)"
				borderRadius="12px"
				px="3.5"
				py="3"
				cursor="pointer"
				_hover={{ borderColor: "var(--line-2)" }}
				transition="border-color 0.15s"
				className="electrobun-webkit-app-region-no-drag"
			>
				<Text
					fontSize="13px"
					fontFamily={mono ? "mono" : undefined}
					color="var(--text-0)"
					wordBreak="break-all"
					lineHeight="1.5"
					letterSpacing="0.02em"
				>
					{value}
				</Text>
			</Box>
		</Box>
	)
}

/** Inline pill toggle — used for BTC receive/change and TON bounceable controls. */
function PillToggle<T extends string | number>({
	options, value, onChange,
}: {
	options: ReadonlyArray<{ value: T; label: string }>
	value: T
	onChange: (v: T) => void
}) {
	return (
		<Flex gap="2px" bg="var(--ink-0)" border="1px solid var(--line)" p="2px" borderRadius="999px">
			{options.map(opt => {
				const isActive = value === opt.value
				return (
					<Box
						key={String(opt.value)}
						as="button"
						className="electrobun-webkit-app-region-no-drag"
						onClick={() => onChange(opt.value)}
						px="3.5"
						py="1.5"
						borderRadius="999px"
						fontSize="11px"
						fontWeight="500"
						letterSpacing="-0.005em"
						color={isActive ? "var(--on-gold)" : "var(--text-2)"}
						bg={isActive ? "var(--gold-fill)" : "transparent"}
						_hover={isActive ? {} : { color: "var(--text-0)", bg: "var(--ink-3)" }}
						transition="all 0.18s"
						cursor="pointer"
					>
						{opt.label}
					</Box>
				)
			})}
		</Flex>
	)
}

export function ReceiveView({
	chain, address, assetCaip, loading, error, currentPath, onDerive, scriptType, xpub,
	isBtc, btcChangeIndex = 0, btcAddressIndex = 0, btcAddressWarning, btcAddressIndexLimit = MAX_NEW_BTC_ADDRESSES, onBtcChangeIndex, onBtcAddressIndex,
	isTon, tonBounceable = false, onTonBounceableChange, watchOnly = false, onShowOnDevice, pathEditable = true, pathAddsAccount, showDetails = true,
}: ReceiveViewProps) {
  const uiText = useUiTranslation()

	const { t } = useTranslation("receive")
	const [showing, setShowing] = useState(false)
	const [pathDialogOpen, setPathDialogOpen] = useState(false)

	// A failed check must say so: an unconfirmed address that looks verified is the risk (audit v6 U3).
	// The error belongs to the address it was for and is only shown while that address is.
	const verifyKey = [address, currentPath?.join('/'), chain.id, scriptType, isTon, tonBounceable].join('|')
	const verifyKeyRef = useRef(verifyKey)
	verifyKeyRef.current = verifyKey
	const [verifyError, setVerifyError] = useState<{ key: string; message: string } | null>(null)
	const shownVerifyError = verifyError?.key === verifyKey ? verifyError.message : null
	// Moving to another address drops the old failure (it is never shown against the new one, see
	// shownVerifyError); so does a new derive, e.g. after reconnecting, which re-reads the address.
	useEffect(() => { setVerifyError(null) }, [verifyKey])
	useEffect(() => { if (loading) setVerifyError(null) }, [loading])

	const showOnDevice = useCallback(async () => {
		const key = verifyKeyRef.current
		setShowing(true)
		setVerifyError(null)
		try {
			if (onShowOnDevice) {
				await onShowOnDevice()
			} else {
				const params: any = {
					addressNList: currentPath,
					showDisplay: true,
					coin: chain.chainFamily === 'evm' ? 'Ethereum' : chain.coin,
				}
				const st = scriptType || chain.scriptType
				if (st) params.scriptType = st
				if (isTon) params.bounceable = tonBounceable
				// The user compares the address on the device before confirming; give it the same
				// time as the watch-only check rather than calling a slow read "no answer".
				await rpcRequest(chain.rpcMethod, params, 120000)
			}
		} catch (e) {
			console.error("showOnDevice:", e)
			// A reply for an address no longer shown is dropped.
			if (verifyKeyRef.current === key) setVerifyError({ key, message: describeVerifyAddressError(e, t) })
		}
		// The device is free again either way.
		setShowing(false)
	}, [chain, currentPath, scriptType, isTon, tonBounceable, onShowOnDevice, t])

	const handlePathApply = useCallback((newPath: number[]) => {
		setPathDialogOpen(false)
		onDerive(newPath)
	}, [onDerive])

	const handleNextAddress = useCallback(() => {
		if (!onBtcAddressIndex || btcAddressIndex >= btcAddressIndexLimit) return
		onBtcAddressIndex(btcAddressIndex + 1)
	}, [onBtcAddressIndex, btcAddressIndex, btcAddressIndexLimit])

	const handlePrevAddress = useCallback(() => {
		if (!onBtcAddressIndex || btcAddressIndex <= 0) return
		onBtcAddressIndex(btcAddressIndex - 1)
	}, [onBtcAddressIndex, btcAddressIndex])

	if (!address && !loading) {
		// Watch-only with no cached address: the device isn't here to derive one, so
		// the retry/derive buttons would only re-fail. Show a plain explanation instead.
		if (watchOnly) {
			return (
				<Flex direction="column" align="center" py="10" gap="4">
					<Text fontSize="13px" color={error ? "var(--rose)" : "var(--text-2)"} letterSpacing="-0.005em">{error || t("watchOnlyNoAddress")}</Text>
				</Flex>
			)
		}
		return (
			<Flex direction="column" align="center" py="10" gap="4">
				{error ? (
					<>
						<Text fontSize="13px" color="var(--rose)" letterSpacing="-0.005em">{error}</Text>
						<Box
							as="button"
							className="electrobun-webkit-app-region-no-drag"
							onClick={() => onDerive()}
							bg="var(--gold-fill)"
							color="var(--on-gold)"
							fontWeight="600"
							fontSize="13px"
							px="5"
							py="2.5"
							borderRadius="12px"
							cursor="pointer"
							_hover={{ bg: "var(--gold-fill-2)" }}
							transition="all 0.18s"
						>
							{t("retry", { ns: "common" })}
						</Box>
					</>
				) : (
					<>
						<Text fontSize="13px" color="var(--text-2)" letterSpacing="-0.005em">{t("noAddressDerived")}</Text>
						<Box
							as="button"
							className="electrobun-webkit-app-region-no-drag"
							onClick={() => onDerive()}
							bg="var(--gold-fill)"
							color="var(--on-gold)"
							fontWeight="600"
							fontSize="13px"
							px="5"
							py="2.5"
							borderRadius="12px"
							cursor="pointer"
							_hover={{ bg: "var(--gold-fill-2)" }}
							transition="all 0.18s"
						>
							{t("deriveAddress")}
						</Box>
					</>
				)}
			</Flex>
		)
	}

	if (loading) {
		return (
			<Flex align="center" justify="center" py="10" gap="2">
				<Box as={FaSpinner} fontSize="12px" color="var(--gold)" style={{ animation: "v3-spin 1s linear infinite" }} />
				<Text fontSize="12px" color="var(--text-2)" letterSpacing="-0.005em">{t("derivingAddress")}</Text>
			</Flex>
		)
	}

	let qrContent: string
	try { qrContent = receivePaymentUri(chain, address!, assetCaip || chain.caip) }
	catch { return <Text role="alert" color="red.300">{uiText("The receive asset and account network do not match. Select the asset again.")}</Text> }
	const qrSvg = generateQRSvg(qrContent, 4, 2)
	const remaining = Math.max(0, btcAddressIndexLimit - btcAddressIndex)

	return (
		<>
			<Flex gap={{ base: "5", md: "8" }} py="2" align="flex-start" direction={{ base: "column", sm: "row" }}>
				{/* Left column: framed QR + verify chip */}
				<Flex direction="column" align="center" gap="3" flexShrink={0}>
					<Box
						role="img"
						aria-label={`Receive QR for ${assetCaip || chain.caip}`}
						bg="white"
						borderRadius="12px"
						p="3"
						boxShadow="var(--shadow-2)"
						w="184px"
						h="184px"
					>
						<Box
							w="100%"
							h="100%"
							dangerouslySetInnerHTML={{ __html: qrSvg }}
							css={{ '& svg': { width: '100%', height: '100%', display: 'block' } }}
						/>
					</Box>
					{/* Verify-on-device requires the device — in watch-only only via onShowOnDevice (matching KeepKey). */}
					{(!watchOnly || onShowOnDevice) && (
					<chakra.button
						className="electrobun-webkit-app-region-no-drag"
						onClick={showOnDevice}
						disabled={showing}
						display="flex"
						alignItems="center"
						justifyContent="center"
						gap="2"
						w="184px"
						py="2"
						borderRadius="999px"
						bg="var(--ink-3)"
						border="1px solid var(--line)"
						color="var(--text-1)"
						fontSize="12px"
						fontWeight="500"
						letterSpacing="-0.005em"
						_hover={showing ? {} : { color: "var(--gold)", borderColor: "rgba(var(--gold-rgb),0.3)" }}
						transition="all 0.18s"
						cursor={showing ? "default" : "pointer"}
					>
						<Box as={showing ? FaSpinner : FaEye} fontSize="11px" style={showing ? { animation: "v3-spin 1s linear infinite" } : undefined} />
						{showing ? t("checkDevice") : t("verifyOnDevice")}
					</chakra.button>
					)}
					{shownVerifyError && (
						<Text role="alert" data-verify-error fontSize="11px" color="var(--rose)" maxW="240px" textAlign="center" lineHeight="1.45" letterSpacing="-0.005em">
							{shownVerifyError}
						</Text>
					)}
				</Flex>

				{/* Right column: address + xpub + path + chips */}
				<Flex direction="column" gap="4" flex="1" minW="0" w="100%">
					<Flex align="center" justify="space-between" gap="3" flexWrap="wrap">
						<Text fontSize="13px" color="var(--text-2)" letterSpacing="-0.005em">
							{t("sendToAddress", { symbol: chain.symbol })}
						</Text>
						<Flex gap="3">
							<DocsLink href={DOCS_LINKS.receive} />
							<DocsLink href={watch('course-04-receive')} label={uiText("Watch video")} />
						</Flex>
					</Flex>

					{/* BTC: receive/change toggle + index stepper — needs the device to derive
					    each index, so hidden in watch-only (cached address only). */}
					{!watchOnly && isBtc && onBtcChangeIndex && (
						<Flex direction="column" align="flex-start" gap="2">
							<Flex align="center" gap="3" flexWrap="wrap">
								<PillToggle
									options={[
										{ value: 0, label: t("receive") },
										{ value: 1, label: t("change", { ns: "common" }) },
									]}
									value={btcChangeIndex}
									onChange={(v) => onBtcChangeIndex(v as 0 | 1)}
								/>

								{onBtcAddressIndex && (
									<Flex align="center" gap="2">
									<Text fontSize="10px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em" fontWeight="500">
										{t("index")}
									</Text>
									<chakra.button
										className="electrobun-webkit-app-region-no-drag"
										onClick={handlePrevAddress}
										disabled={btcAddressIndex <= 0}
										w="26px"
										h="26px"
										borderRadius="full"
										display="grid"
										placeItems="center"
										cursor={btcAddressIndex <= 0 ? "not-allowed" : "pointer"}
										opacity={btcAddressIndex <= 0 ? 0.3 : 1}
										color="var(--text-2)"
										bg="transparent"
										_hover={btcAddressIndex > 0 ? { bg: "var(--ink-3)", color: "var(--text-0)" } : {}}
										transition="all 0.15s"
									>
										<Box as={FaMinus} fontSize="9px" />
									</chakra.button>
									<Box
										bg="var(--ink-0)"
										border="1px solid var(--line)"
										borderRadius="8px"
										px="2.5"
										py="0.5"
										minW="36px"
										textAlign="center"
									>
										<Text fontSize="12px" fontFamily="mono" fontWeight="500" color="var(--gold)" letterSpacing="0.02em">
											{btcAddressIndex}
										</Text>
									</Box>
									<chakra.button
										className="electrobun-webkit-app-region-no-drag"
										onClick={handleNextAddress}
										disabled={remaining <= 0}
										w="26px"
										h="26px"
										borderRadius="full"
										display="grid"
										placeItems="center"
										cursor={remaining <= 0 ? "not-allowed" : "pointer"}
										opacity={remaining <= 0 ? 0.3 : 1}
										color="var(--text-2)"
										bg="transparent"
										_hover={remaining > 0 ? { bg: "var(--ink-3)", color: "var(--text-0)" } : {}}
										transition="all 0.15s"
									>
										<Box as={FaPlus} fontSize="9px" />
									</chakra.button>
									<Text fontSize="10px" fontFamily="mono" color="var(--text-3)" letterSpacing="0.02em">
										({t("remaining", { remaining })})
									</Text>
									</Flex>
								)}
							</Flex>
							{btcAddressWarning && (
								<Text fontSize="11px" color="orange.300" lineHeight="1.45">
									{btcAddressWarning}
								</Text>
							)}
						</Flex>
					)}

					{/* TON: bounceable / non-bounceable — re-derives via device, hidden offline */}
					{!watchOnly && isTon && onTonBounceableChange && (
						<Box>
							<Text fontSize="10px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em" fontWeight="500" mb="2">{uiText("Address Type")}</Text>
							<PillToggle
								options={[
									{ value: 0, label: uiText("UQ (Safe)") },
									{ value: 1, label: uiText("EQ (Bounceable)") },
								]}
								value={tonBounceable ? 1 : 0}
								onChange={(v) => onTonBounceableChange(v === 1)}
							/>
							{!tonBounceable && (
								<Text fontSize="11px" color="var(--text-3)" mt="2" letterSpacing="-0.005em">{uiText("Non-bounceable — funds won't bounce back if wallet is uninitialized")}</Text>
							)}
							{tonBounceable && (
								<Text fontSize="11px" color="var(--gold)" mt="2" letterSpacing="-0.005em">{uiText("Bounceable — funds will bounce back if wallet contract is not deployed")}</Text>
							)}
						</Box>
					)}

					{/* Address + (UTXO) xpub */}
					<CopyableField label={t("address")} value={address!} />
					{xpub && (
						<CopyableField label={t("extendedPublicKey")} value={xpub} />
					)}

					{/* Derivation path and network identifiers */}
					{showDetails && <Box data-receive-technical="">
					<Box>
						<Text fontSize="10px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.18em" fontWeight="500" mb="2">
							{t("path")}
						</Text>
						<Flex align="center" gap="2">
							<Text fontSize="12px" fontFamily="mono" color="var(--text-1)" letterSpacing="0.02em">
								{pathToString(currentPath)}
							</Text>
							{/* Editing the path re-derives on the device — hidden in watch-only. */}
							{!watchOnly && pathEditable && (
							<Box
								as="button"
								className="electrobun-webkit-app-region-no-drag"
								onClick={() => setPathDialogOpen(true)}
								cursor="pointer"
								color="var(--text-3)"
								_hover={{ color: "var(--gold)", bg: "var(--ink-2)" }}
								transition="all 0.15s"
								title={String(t("editDerivationPath"))}
								display="grid"
								placeItems="center"
								w="22px"
								h="22px"
								borderRadius="6px"
								bg="transparent"
							>
								<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
									<path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/>
									<path d="M18.5 2.5a2.121 2.121 0 113 3L12 15l-4 1 1-4 9.5-9.5z"/>
								</svg>
							</Box>
							)}
						</Flex>
					</Box>

					{/* Chain identifier chips — caip + slip44 (informational) */}
					<Flex gap="2" mt="1" flexWrap="wrap">
						{chain.caip && (
							<Text
								fontSize="10px"
								fontFamily="mono"
								color="var(--text-3)"
								bg="var(--ink-3)"
								border="1px solid var(--line)"
								px="2.5"
								py="1"
								borderRadius="999px"
								letterSpacing="0.02em"
								maxW="100%"
								overflowWrap="anywhere"
							>
								{chain.caip}
							</Text>
						)}
						{(scriptType || chain.scriptType) && (
							<Text
								fontSize="10px"
								fontFamily="mono"
								color="var(--text-3)"
								bg="var(--ink-3)"
								border="1px solid var(--line)"
								px="2.5"
								py="1"
								borderRadius="999px"
								letterSpacing="0.02em"
							>
								{scriptType || chain.scriptType}
							</Text>
						)}
					</Flex>
					</Box>}
				</Flex>
			</Flex>

			<SecurityTips kind="receive" />

			{pathDialogOpen && (
				<PathEditDialog
					path={currentPath}
					onApply={handlePathApply}
					onClose={() => setPathDialogOpen(false)}
					addsAccount={pathAddsAccount}
				/>
			)}
		</>
	)
}
