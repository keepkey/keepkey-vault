import { AmountField } from './AmountControls'
import { useMarketPrice } from '../hooks/useMarketPrice'
import { normalizeAmountInput } from '../../shared/locale'
import { useUiTranslation } from "../i18n/ui"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { chakra, Box, Button, Flex, HStack, IconButton, Input, Spinner, Text, VStack, Badge } from "@chakra-ui/react"
import { actionToneProps } from "./ui/ActionButton"
import { FaCoins, FaExternalLinkAlt, FaMinus, FaPlus, FaSyncAlt, FaCopy, FaCheck } from "react-icons/fa"
import { useTranslation } from "react-i18next"
import type { ChainDef } from "../../shared/chains"
import type { BuildTxResult, BroadcastResult, StakingPosition } from "../../shared/types"
import { rpcRequest } from "../lib/rpc"
import { useFiat } from "../lib/fiat-context"
import { Z } from "../lib/z-index"
import { describeSigningError } from "../lib/signing-errors"
import { describeBalanceError } from "../../shared/send-balance-errors"
import { getNumberLocale } from '../lib/number-locale'
import { cancelDeviceSigning, useDialogSigning } from "../lib/device-signing"

interface StakingPanelProps {
	chain: ChainDef
	priceUsd?: number
	address: string | null
	availableBalance: string
	watchOnly?: boolean
}

type TxPhase = "input" | "built" | "signing" | "signed" | "broadcast"

/** What was sent to the build. The review shows this, never the live form. */
type BuiltRequest = { validatorAddress: string; amount: string; isMax: boolean; memo?: string }

/** Review rows for a built request; a long memo or address wraps. */
function BuiltRequestRows({ request, symbol }: { request: BuiltRequest; symbol: string }) {
	const { t } = useTranslation("staking")
	return (
		<>
			<HStack justify="space-between">
				<Text fontSize="xs" color="kk.textMuted">{t('amount')}</Text>
				<Text fontSize="sm" color="kk.textPrimary">{request.isMax ? 'MAX' : request.amount} {symbol}</Text>
			</HStack>
			<HStack justify="space-between" mt="1">
				<Text fontSize="xs" color="kk.textMuted">{t('validator')}</Text>
				<Text fontSize="xs" fontFamily="mono" color="kk.textPrimary" textAlign="right" wordBreak="break-all" minW="0">
					{request.validatorAddress}
				</Text>
			</HStack>
			{request.memo && (
				<HStack justify="space-between" align="start" mt="1">
					<Text fontSize="xs" color="kk.textMuted">{t('memoLabelShort', { ns: 'send' })}</Text>
					<Text fontSize="xs" color="kk.textPrimary" textAlign="right" overflowWrap="anywhere" minW="0">{request.memo}</Text>
				</HStack>
			)}
		</>
	)
}

function getExplorerTxUrl(chain: ChainDef, txid: string): string | null {
	if (chain.id === "cosmos") return `https://www.mintscan.io/cosmos/tx/${txid}`
	if (chain.id === "osmosis") return `https://www.mintscan.io/osmosis/tx/${txid}`
	return null
}

function getValidatorPrefix(chainId: string): string {
	if (chainId === "osmosis") return "osmovaloper"
	if (chainId === "cosmos") return "cosmosvaloper"
	return "cosmosvaloper"
}

function getValidatorExplorerUrl(chainId: string): string | null {
	if (chainId === "osmosis") return "https://www.mintscan.io/osmosis/validators"
	if (chainId === "cosmos") return "https://www.mintscan.io/cosmos/validators"
	return null
}

function getUnbondingPeriod(chainId: string) {
	if (chainId === "osmosis") return "unbondingPeriod14"
	if (chainId === "cosmos") return "unbondingPeriod21"
	return "unbondingPeriod21"
}

interface DelegateDialogProps {
	isOpen: boolean
	onClose: () => void
	chain: ChainDef
	priceUsd?: number
	availableBalance: string
	rewardAmount?: string
	rewardUsd?: number
	onSuccess: () => void
	watchOnly?: boolean
}

function DelegateDialog({ isOpen, onClose, chain, priceUsd = 0, availableBalance, rewardAmount, rewardUsd, onSuccess, watchOnly }: DelegateDialogProps) {
  const uiText = useUiTranslation()

	const { t, i18n } = useTranslation("staking")
	const { fmtCompact, locale } = useFiat()
	const [validatorAddress, setValidatorAddress] = useState("")
	const [amount, setAmount] = useState("")
	const [isMax, setIsMax] = useState(false)
	const [memo, setMemo] = useState(t('defaultDelegationMemo'))
	const signOnDevice = useDialogSigning(isOpen)
	const [phase, setPhase] = useState<TxPhase>("input")
	const [buildResult, setBuildResult] = useState<BuildTxResult | null>(null)
	const [builtRequest, setBuiltRequest] = useState<BuiltRequest | null>(null)
	// Bumped on every open and close: a build started in an earlier session is ignored.
	const session = useRef(0)
	const [signedTx, setSignedTx] = useState<any>(null)
	const [txid, setTxid] = useState("")
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [txidCopied, setTxidCopied] = useState(false)
	const [signStart, setSignStart] = useState<number | null>(null)
	const [signTimeout, setSignTimeout] = useState<NodeJS.Timeout | null>(null)

	const expectedPrefix = getValidatorPrefix(chain.id)
	const isValidValidator = validatorAddress.startsWith(expectedPrefix)

	useEffect(() => {
		session.current++
		if (!isOpen) return
		setBuiltRequest(null)
		setValidatorAddress("")
		setAmount("")
		setIsMax(false)
		setMemo(t('defaultDelegationMemo'))
		setPhase("input")
		setBuildResult(null)
		setSignedTx(null)
		setTxid("")
		setError(null)
		setLoading(false)
		setTxidCopied(false)
		setSignStart(null)
		if (signTimeout) clearTimeout(signTimeout)
		setSignTimeout(null)
	}, [isOpen])

	const canonicalAmount = normalizeAmountInput(amount, locale, i18n.language)
	const numericAmount = canonicalAmount === null ? NaN : Number(canonicalAmount)
	const canBuild = isValidValidator && (
		isMax
			? parseFloat(availableBalance) > 0
			: Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= Number(availableBalance)
	)

	const handleBuild = useCallback(async () => {
		if (!canBuild || watchOnly) return
		const request: BuiltRequest = { validatorAddress: validatorAddress.trim(), amount: isMax ? '0' : canonicalAmount!, isMax, memo: memo || undefined }
		const started = session.current
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<BuildTxResult>('buildDelegateTx', { chainId: chain.id, ...request }, 60000)
			if (started !== session.current) return
			setBuildResult(result)
			setBuiltRequest(request)
			setPhase("built")
		} catch (e: any) {
			if (started !== session.current) return
			setError(describeBalanceError(e.message || '', t, getNumberLocale()) || e.message || t('failedToBuildDelegation'))
		}
		setLoading(false)
	}, [canBuild, watchOnly, chain.id, validatorAddress, canonicalAmount, isMax, memo, t])

	const handleSign = useCallback(async () => {
		if (!buildResult || watchOnly) return
		setLoading(true)
		setError(null)
		setPhase("signing")
		const start = Date.now()
		setSignStart(start)
		if (signTimeout) clearTimeout(signTimeout)
		const timeout = setTimeout(() => {
			setError(t('signingTimeout'))
		}, 120000)
		setSignTimeout(timeout)
		try {
			const result = await signOnDevice(chain.signMethod, buildResult.unsignedTx)
			setError(null) // the "still waiting" notice, if the user took a while
			setSignedTx(result)
			setPhase("signed")
		} catch (e: any) {
			setError(describeSigningError(e, t))
			setPhase("built")
		}
		setLoading(false)
		if (timeout) clearTimeout(timeout)
		setSignTimeout(null)
	}, [buildResult, watchOnly, chain, t])

	const handleBroadcast = useCallback(async () => {
		if (!signedTx || watchOnly) return
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<BroadcastResult>('broadcastTx', {
				chainId: chain.id,
				signedTx,
			}, 60000)
			setTxid(result.txid)
			setPhase("broadcast")
			onSuccess()
		} catch (e: any) {
			setError(e.message || t('broadcastFailed'))
		}
		setLoading(false)
	}, [signedTx, watchOnly, chain.id, onSuccess, t])

	const handleOpenExplorer = useCallback(async (txidValue: string) => {
		const url = getExplorerTxUrl(chain, txidValue)
		if (!url) return
		rpcRequest('openUrl', { url }).catch((e: any) => console.warn('[openUrl]', e?.message))
	}, [chain])

	const handleCopyTxid = useCallback(async (txidValue: string) => {
		try {
			await navigator.clipboard.writeText(txidValue)
			setTxidCopied(true)
			setTimeout(() => setTxidCopied(false), 1500)
		} catch {
			// ignore
		}
	}, [])

	if (!isOpen) return null

	return (
		<Box position="fixed" inset="0" zIndex={Z.dialog} display="flex" alignItems="center" justifyContent="center" onClick={onClose}>
			<Box position="absolute" inset="0" bg="blackAlpha.700" />
			<Box position="relative" bg="kk.cardBg" border="1px solid" borderColor="kk.border" borderRadius="xl" p="5" w="520px" maxW="92vw" maxH="88vh" overflowY="auto" onClick={(e) => e.stopPropagation()}>
				<Text fontSize="sm" fontWeight="600" color="kk.textPrimary" mb="3">{t('delegateTitle', { symbol: chain.symbol })}</Text>

				{error && (
					<Box p="3" bg="rgba(255,0,0,0.08)" border="1px solid" borderColor="red.500" borderRadius="md" mb="3">
						<Text fontSize="xs" color="red.300">{error}</Text>
					</Box>
				)}

				{phase === "input" && (
					<VStack align="stretch" gap="3">
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Flex justify="space-between">
								<Text fontSize="xs" color="kk.textMuted">{t('available')}</Text>
								<Text fontSize="xs" fontFamily="mono" color="kk.textPrimary">{availableBalance} {chain.symbol}</Text>
							</Flex>
						</Box>

						<Box>
							<Text fontSize="xs" color="kk.textMuted" mb="2">
								{t('delegateDescription')}
							</Text>
							<Text fontSize="xs" color="kk.textMuted" mb="1">{t('validatorAddress')}</Text>
							<Input
								placeholder={`${expectedPrefix}...`}
								value={validatorAddress}
								disabled={loading}
								onChange={(e) => setValidatorAddress(e.target.value)}
								bg="kk.bg"
								borderColor={!validatorAddress || isValidValidator ? "kk.border" : "red.500"}
								color="white"
								fontSize="sm"
								fontFamily="mono"
							/>
							{validatorAddress && !isValidValidator && (
								<Text fontSize="10px" color="red.300" mt="1">
									{t('validatorMustStartWith', { prefix: expectedPrefix })}
								</Text>
							)}
							<Box mt="2" p="3" bg="rgba(255,255,255,0.04)" border="1px solid" borderColor="kk.border" borderRadius="md">
								<Text fontSize="10px" color="kk.textMuted" mb="1">{t('topValidatorExamples')}</Text>
								{chain.id === "osmosis" && (
									<VStack align="start" gap="1">
										<Button
											size="xs"
											variant="ghost"
											color="kk.textSecondary"
											fontFamily="mono"
											fontSize="10px"
											p="0"
											h="auto"
											_hover={{ color: "kk.gold" }}
											disabled={loading}
											onClick={() => setValidatorAddress("osmovaloper1q5xvvmf03dx8amz66ku6z0x4u39f0aphqf42wc")}
										>{uiText("osmovaloper1q5xvvmf03dx8amz66ku6z0x4u39f0aphqf42wc (Meria)")}</Button>
										<Button
											size="xs"
											variant="ghost"
											color="kk.textSecondary"
											fontFamily="mono"
											fontSize="10px"
											p="0"
											h="auto"
											_hover={{ color: "kk.gold" }}
											disabled={loading}
											onClick={() => setValidatorAddress("osmovaloper1pxphtfhqnx9ny27d53z4052e3r76e7qq495ehm")}
										>{uiText("osmovaloper1pxphtfhqnx9ny27d53z4052e3r76e7qq495ehm (AutoStake)")}</Button>
									</VStack>
								)}
								{chain.id === "cosmos" && (
									<VStack align="start" gap="1">
										<Button
											size="xs"
											variant="ghost"
											color="kk.textSecondary"
											fontFamily="mono"
											fontSize="10px"
											p="0"
											h="auto"
											_hover={{ color: "kk.gold" }}
											disabled={loading}
											onClick={() => setValidatorAddress("cosmosvaloper1sjllsnramtg3ewxqwwrwjxfgc4n4ef9u2lcnj0")}
										>{uiText("cosmosvaloper1sjllsnramtg3ewxqwwrwjxfgc4n4ef9u2lcnj0 (Stake.fish)")}</Button>
										<Button
											size="xs"
											variant="ghost"
											color="kk.textSecondary"
											fontFamily="mono"
											fontSize="10px"
											p="0"
											h="auto"
											_hover={{ color: "kk.gold" }}
											disabled={loading}
											onClick={() => setValidatorAddress("cosmosvaloper14lultfckehtszvzw4ehu0apvsr77afvyju5zzy")}
										>{uiText("cosmosvaloper14lultfckehtszvzw4ehu0apvsr77afvyju5zzy (DokiaCapital)")}</Button>
									</VStack>
								)}
								<Button
									size="xs"
									variant="ghost"
									color="kk.gold"
									_hover={{ color: "kk.goldHover" }}
									mt="2"
									onClick={() => {
										const url = getValidatorExplorerUrl(chain.id)
										if (url) rpcRequest('openUrl', { url }).catch((e: any) => console.warn('[openUrl]', e?.message))
									}}
								>
									{t('browseAllValidators')}
								</Button>
								{rewardAmount && (
									<Text fontSize="10px" color="kk.textMuted" mt="2">
										{rewardUsd && rewardUsd > 0
											? t('rewardsAvailableWithUsd', { amount: rewardAmount, symbol: chain.symbol, fiatValue: fmtCompact(rewardUsd) })
											: t('rewardsAvailable', { amount: rewardAmount, symbol: chain.symbol })}
									</Text>
								)}
							</Box>
						</Box>

						<Box>
							<AmountField label={t('amount')} symbol={chain.symbol} decimals={chain.decimals} priceUsd={priceUsd}
								amount={amount} onAmountChange={v => { setIsMax(false); setAmount(v) }} disabled={loading}
								maxAmount={availableBalance} maxLabel={t('max')} maxActive={isMax}
								onMax={() => { setIsMax(prev => !prev); setAmount('') }} />
						</Box>

						<Box>
							<Text fontSize="xs" color="kk.textMuted" mb="1">{t('memoOptional')}</Text>
							<Input
								placeholder={t('defaultDelegationMemo')}
								value={memo}
								disabled={loading}
								onChange={(e) => setMemo(e.target.value)}
								bg="kk.bg"
								borderColor="kk.border"
								color="white"
								fontSize="sm"
							/>
						</Box>
					</VStack>
				)}

				{phase !== "input" && (
					<VStack align="stretch" gap="2" mb="3">
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							{builtRequest && <BuiltRequestRows request={builtRequest} symbol={chain.symbol} />}
						</Box>
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Text fontSize="xs" color="kk.textMuted">{t('fee')}</Text>
							<Text fontSize="sm" color="kk.textPrimary">{buildResult?.fee} {chain.symbol}</Text>
						</Box>
					</VStack>
				)}

				{phase === "signing" && (
					<Box p="3" bg="rgba(255,255,255,0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Flex align="center" gap="2">
							<Spinner size="xs" color="kk.gold" />
							<Text fontSize="xs" color="kk.textPrimary" fontWeight="600">{t('waitingForDevice')}</Text>
						</Flex>
						<Text fontSize="xs" color="kk.textMuted" mt="1">{t('confirmOnKeepKey')}</Text>
						{signStart && (
							<Text fontSize="10px" color="kk.textMuted" mt="1">
								{t('elapsed', { seconds: Math.max(0, Math.floor((Date.now() - signStart) / 1000)) })}
							</Text>
						)}
						<Text fontSize="10px" color="kk.textMuted" mt="1">
							{t('deviceTips')}
						</Text>
					</Box>
				)}

				{phase === "signed" && (
					<Box p="3" bg="rgba(255,255,255,0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.textPrimary" fontWeight="600" mb="1">{t('signedOnDevice')}</Text>
						<Text fontSize="xs" color="kk.textMuted">{t('reviewAndBroadcast')}</Text>
					</Box>
				)}

				{phase === "broadcast" && (
					<Box p="3" bg="rgba(233,196,106,0.08)" border="1px solid" borderColor="rgba(233,196,106,0.3)" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.gold" fontWeight="600" mb="1">{t('delegationSubmitted')}</Text>
						{txid ? (
							<Flex justify="space-between" align="center">
								<Text fontSize="xs" fontFamily="mono" color="kk.textPrimary" wordBreak="break-all">{txid}</Text>
								<HStack gap="1">
									<IconButton
										aria-label={t('copyTxId')}
										size="xs"
										variant="ghost"
										color={txidCopied ? "green.300" : "kk.gold"}
										onClick={() => handleCopyTxid(txid)}
									>
										{txidCopied ? <FaCheck /> : <FaCopy />}
									</IconButton>
									{getExplorerTxUrl(chain, txid) && (
										<IconButton
											aria-label={t('viewTransaction')}
											size="xs"
											variant="ghost"
											color="kk.gold"
											onClick={() => handleOpenExplorer(txid)}
										>
											<FaExternalLinkAlt />
										</IconButton>
									)}
								</HStack>
							</Flex>
						) : (
							<Text fontSize="xs" color="kk.textMuted">{t('broadcastedTxidSoon')}</Text>
						)}
					</Box>
				)}

				<Flex justify="flex-end" gap="2" mt="4">
					<Button size="sm" variant="ghost" color="kk.textSecondary" px="4" py="2" onClick={phase === "signing" ? cancelDeviceSigning : onClose}>
						{phase === "broadcast" ? t('done', { ns: 'common' }) : t('cancel', { ns: 'common' })}
					</Button>
					{phase === "input" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={!canBuild || loading || watchOnly} onClick={handleBuild}>
							{loading ? t('building') : t('build')}
						</Button>
					)}
					{phase === "built" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={loading || watchOnly} onClick={handleSign}>
							{loading ? t('signing') : t('sign')}
						</Button>
					)}
					{phase === "signing" && (
						<Button {...actionToneProps("primary")} size="sm" disabled>
							{t('signing')}
						</Button>
					)}
					{phase === "signed" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={loading || watchOnly} onClick={handleBroadcast}>
							{loading ? t('broadcasting') : t('broadcast')}
						</Button>
					)}
				</Flex>
				{watchOnly && (
					<Text fontSize="xs" color="kk.textMuted" mt="2">{t('connectToDelegate')}</Text>
				)}
			</Box>
		</Box>
	)
}

interface UndelegateDialogProps {
	isOpen: boolean
	onClose: () => void
	chain: ChainDef
	priceUsd?: number
	delegations: StakingPosition[]
	onSuccess: () => void
	watchOnly?: boolean
}

function UndelegateDialog({ isOpen, onClose, chain, priceUsd = 0, delegations, onSuccess, watchOnly }: UndelegateDialogProps) {
  const { locale } = useFiat()
	const { t, i18n } = useTranslation("staking")
	const [selected, setSelected] = useState("")
	const [amount, setAmount] = useState("")
	const [memo, setMemo] = useState(t('defaultUndelegationMemo'))
	const signOnDevice = useDialogSigning(isOpen)
	const [phase, setPhase] = useState<TxPhase>("input")
	const [buildResult, setBuildResult] = useState<BuildTxResult | null>(null)
	const [builtRequest, setBuiltRequest] = useState<BuiltRequest | null>(null)
	// Bumped on every open and close: a build started in an earlier session is ignored.
	const session = useRef(0)
	const [signedTx, setSignedTx] = useState<any>(null)
	const [txid, setTxid] = useState("")
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [txidCopied, setTxidCopied] = useState(false)
	const [signStart, setSignStart] = useState<number | null>(null)
	const [signTimeout, setSignTimeout] = useState<NodeJS.Timeout | null>(null)

	const selectedPosition = delegations.find(d => d.validatorAddress === selected)
	const unbondingPeriodKey = getUnbondingPeriod(chain.id)

	useEffect(() => {
		session.current++
		if (!isOpen) return
		setBuiltRequest(null)
		setSelected("")
		setAmount("")
		setMemo(t('defaultUndelegationMemo'))
		setPhase("input")
		setBuildResult(null)
		setSignedTx(null)
		setTxid("")
		setError(null)
		setLoading(false)
		setTxidCopied(false)
		setSignStart(null)
		if (signTimeout) clearTimeout(signTimeout)
		setSignTimeout(null)
	}, [isOpen])

	const canonicalAmount = normalizeAmountInput(amount, locale, i18n.language)
	const numericAmount = canonicalAmount === null ? NaN : Number(canonicalAmount)
	const canBuild = selectedPosition && Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= Number(selectedPosition.balance || '0')

	const handleBuild = useCallback(async () => {
		if (!canBuild || watchOnly || !selectedPosition) return
		const request: BuiltRequest = { validatorAddress: selectedPosition.validatorAddress || selected, amount: canonicalAmount!, isMax: false, memo: memo || undefined }
		const started = session.current
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<BuildTxResult>('buildUndelegateTx', {
				chainId: chain.id, validatorAddress: request.validatorAddress, amount: request.amount, memo: request.memo,
			}, 60000)
			if (started !== session.current) return
			setBuildResult(result)
			setBuiltRequest(request)
			setPhase("built")
		} catch (e: any) {
			if (started !== session.current) return
			setError(describeBalanceError(e.message || '', t, getNumberLocale()) || e.message || t('failedToBuildUndelegation'))
		}
		setLoading(false)
	}, [canBuild, watchOnly, chain.id, selectedPosition, selected, canonicalAmount, memo, t])

	const handleSign = useCallback(async () => {
		if (!buildResult || watchOnly) return
		setLoading(true)
		setError(null)
		setPhase("signing")
		const start = Date.now()
		setSignStart(start)
		if (signTimeout) clearTimeout(signTimeout)
		const timeout = setTimeout(() => {
			setError(t('signingTimeout'))
		}, 120000)
		setSignTimeout(timeout)
		try {
			const result = await signOnDevice(chain.signMethod, buildResult.unsignedTx)
			setError(null) // the "still waiting" notice, if the user took a while
			setSignedTx(result)
			setPhase("signed")
		} catch (e: any) {
			setError(describeSigningError(e, t))
			setPhase("built")
		}
		setLoading(false)
		if (timeout) clearTimeout(timeout)
		setSignTimeout(null)
	}, [buildResult, watchOnly, chain, t])

	const handleBroadcast = useCallback(async () => {
		if (!signedTx || watchOnly) return
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<BroadcastResult>('broadcastTx', {
				chainId: chain.id,
				signedTx,
			}, 60000)
			setTxid(result.txid)
			setPhase("broadcast")
			onSuccess()
		} catch (e: any) {
			setError(e.message || t('broadcastFailed'))
		}
		setLoading(false)
	}, [signedTx, watchOnly, chain.id, onSuccess, t])

	const handleOpenExplorer = useCallback(async (txidValue: string) => {
		const url = getExplorerTxUrl(chain, txidValue)
		if (!url) return
		rpcRequest('openUrl', { url }).catch((e: any) => console.warn('[openUrl]', e?.message))
	}, [chain])

	const handleCopyTxid = useCallback(async (txidValue: string) => {
		try {
			await navigator.clipboard.writeText(txidValue)
			setTxidCopied(true)
			setTimeout(() => setTxidCopied(false), 1500)
		} catch {
			// ignore
		}
	}, [])

	if (!isOpen) return null

	return (
		<Box position="fixed" inset="0" zIndex={Z.dialog} display="flex" alignItems="center" justifyContent="center" onClick={onClose}>
			<Box position="absolute" inset="0" bg="blackAlpha.700" />
			<Box position="relative" bg="kk.cardBg" border="1px solid" borderColor="kk.border" borderRadius="xl" p="5" w="520px" maxW="92vw" maxH="88vh" overflowY="auto" onClick={(e) => e.stopPropagation()}>
				<Text fontSize="sm" fontWeight="600" color="kk.textPrimary" mb="3">{t('undelegateTitle', { symbol: chain.symbol })}</Text>

				{error && (
					<Box p="3" bg="rgba(255,0,0,0.08)" border="1px solid" borderColor="red.500" borderRadius="md" mb="3">
						<Text fontSize="xs" color="red.300">{error}</Text>
					</Box>
				)}

				{phase === "input" && (
					<VStack align="stretch" gap="3">
						<Box p="3" bg="rgba(233,196,106,0.08)" border="1px solid" borderColor="rgba(233,196,106,0.2)" borderRadius="md">
							<Text fontSize="xs" color="kk.gold" fontWeight="600">{t('unbondingPeriod', { period: t(unbondingPeriodKey) })}</Text>
							<Text fontSize="xs" color="kk.textMuted">{t('tokensLockedDuringUnbonding')}</Text>
						</Box>

						<Box>
							<Text fontSize="xs" color="kk.textMuted" mb="1">{t('delegation')}</Text>
							<chakra.select
								w="100%"
								p="2"
								bg="kk.bg"
								border="1px solid"
								borderColor="kk.border"
								borderRadius="md"
								color="white"
								fontSize="sm"
								value={selected}
								disabled={loading}
								onChange={(e: any) => { setSelected(e.target.value); setAmount("") }}
							>
								<option value="">{t('selectDelegation')}</option>
								{delegations.map((pos, idx) => (
									<option key={`${pos.validatorAddress}-${idx}`} value={pos.validatorAddress || ""} style={{ background: '#1a1a2e' }}>
										{pos.validator || t('unknownValidator')} — {pos.balance} {pos.ticker || chain.symbol}
									</option>
								))}
							</chakra.select>
						</Box>

						{selectedPosition && (
							<Box>
								<AmountField key={selected} label={t('amount')} symbol={selectedPosition.ticker || chain.symbol}
									decimals={chain.decimals} priceUsd={priceUsd} amount={amount} onAmountChange={setAmount} disabled={loading}
									maxAmount={String(selectedPosition.balance || '0')} maxLabel={t('max')} />
								<Text fontSize="10px" color="kk.textMuted" mt="1">
									{t('available')}: {selectedPosition.balance} {selectedPosition.ticker || chain.symbol}
								</Text>
							</Box>
						)}

						<Box>
							<Text fontSize="xs" color="kk.textMuted" mb="1">{t('memoOptional')}</Text>
							<Input
								placeholder={t('defaultUndelegationMemo')}
								value={memo}
								disabled={loading}
								onChange={(e) => setMemo(e.target.value)}
								bg="kk.bg"
								borderColor="kk.border"
								color="white"
								fontSize="sm"
							/>
						</Box>
					</VStack>
				)}

				{phase !== "input" && (
					<VStack align="stretch" gap="2" mb="3">
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							{builtRequest && <BuiltRequestRows request={builtRequest} symbol={chain.symbol} />}
						</Box>
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Text fontSize="xs" color="kk.textMuted">{t('fee')}</Text>
							<Text fontSize="sm" color="kk.textPrimary">{buildResult?.fee} {chain.symbol}</Text>
						</Box>
					</VStack>
				)}

				{phase === "signing" && (
					<Box p="3" bg="rgba(255,255,255,0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Flex align="center" gap="2">
							<Spinner size="xs" color="kk.gold" />
							<Text fontSize="xs" color="kk.textPrimary" fontWeight="600">{t('waitingForDevice')}</Text>
						</Flex>
						<Text fontSize="xs" color="kk.textMuted" mt="1">{t('confirmOnKeepKey')}</Text>
						{signStart && (
							<Text fontSize="10px" color="kk.textMuted" mt="1">
								{t('elapsed', { seconds: Math.max(0, Math.floor((Date.now() - signStart) / 1000)) })}
							</Text>
						)}
						<Text fontSize="10px" color="kk.textMuted" mt="1">
							{t('deviceTips')}
						</Text>
					</Box>
				)}

				{phase === "signed" && (
					<Box p="3" bg="rgba(255,255,255,0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.textPrimary" fontWeight="600" mb="1">{t('signedOnDevice')}</Text>
						<Text fontSize="xs" color="kk.textMuted">{t('reviewAndBroadcast')}</Text>
					</Box>
				)}

				{phase === "broadcast" && (
					<Box p="3" bg="rgba(233,196,106,0.08)" border="1px solid" borderColor="rgba(233,196,106,0.3)" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.gold" fontWeight="600" mb="1">{t('undelegationSubmitted')}</Text>
						{txid ? (
							<Flex justify="space-between" align="center">
								<Text fontSize="xs" fontFamily="mono" color="kk.textPrimary" wordBreak="break-all">{txid}</Text>
								<HStack gap="1">
									<IconButton
										aria-label={t('copyTxId')}
										size="xs"
										variant="ghost"
										color={txidCopied ? "green.300" : "kk.gold"}
										onClick={() => handleCopyTxid(txid)}
									>
										{txidCopied ? <FaCheck /> : <FaCopy />}
									</IconButton>
									{getExplorerTxUrl(chain, txid) && (
										<IconButton
											aria-label={t('viewTransaction')}
											size="xs"
											variant="ghost"
											color="kk.gold"
											onClick={() => handleOpenExplorer(txid)}
										>
											<FaExternalLinkAlt />
										</IconButton>
									)}
								</HStack>
							</Flex>
						) : (
							<Text fontSize="xs" color="kk.textMuted">{t('broadcastedTxidSoon')}</Text>
						)}
					</Box>
				)}

				<Flex justify="flex-end" gap="2" mt="4">
					<Button size="sm" variant="ghost" color="kk.textSecondary" px="4" py="2" onClick={phase === "signing" ? cancelDeviceSigning : onClose}>
						{phase === "broadcast" ? t('done', { ns: 'common' }) : t('cancel', { ns: 'common' })}
					</Button>
					{phase === "input" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={!canBuild || loading || watchOnly} onClick={handleBuild}>
							{loading ? t('building') : t('build')}
						</Button>
					)}
					{phase === "built" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={loading || watchOnly} onClick={handleSign}>
							{loading ? t('signing') : t('sign')}
						</Button>
					)}
					{phase === "signing" && (
						<Button {...actionToneProps("primary")} size="sm" disabled>
							{t('signing')}
						</Button>
					)}
					{phase === "signed" && (
						<Button {...actionToneProps("primary")} size="sm" disabled={loading || watchOnly} onClick={handleBroadcast}>
							{loading ? t('broadcasting') : t('broadcast')}
						</Button>
					)}
				</Flex>
				{watchOnly && (
					<Text fontSize="xs" color="kk.textMuted" mt="2">{t('connectToUndelegate')}</Text>
				)}
			</Box>
		</Box>
	)
}

export function StakingPanel({ chain, address, availableBalance, priceUsd, watchOnly }: StakingPanelProps) {
	const { t } = useTranslation("staking")
	// fmtCompact is used at the totals row and per-position values below; only
	// the nested DelegateDialog called useFiat(), so any NON-EMPTY positions
	// response threw "fmtCompact is not defined" and crashed the asset page.
	// Masked until now because the staking endpoint returned [] for everyone.
	const { fmtCompact } = useFiat()
	const [positions, setPositions] = useState<StakingPosition[]>([])
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [showDelegate, setShowDelegate] = useState(false)
	const [showUndelegate, setShowUndelegate] = useState(false)
	const quote = useMarketPrice(showDelegate || showUndelegate ? chain.caip : undefined, priceUsd)

	const delegationPositions = useMemo(() => positions.filter(p => p.type === "delegation"), [positions])
	const rewardPositions = useMemo(() => positions.filter(p => p.type === "reward"), [positions])
	const totalUsd = useMemo(() => positions.reduce((sum, p) => sum + (p.valueUsd || 0), 0), [positions])
	const rewardAmount = useMemo(() => {
		const total = rewardPositions.reduce((sum, p) => sum + parseFloat(p.balance || '0'), 0)
		return total > 0 ? total.toFixed(6).replace(/\.?0+$/, '') : ''
	}, [rewardPositions])
	const rewardUsd = useMemo(() => rewardPositions.reduce((sum, p) => sum + (p.valueUsd || 0), 0), [rewardPositions])

	const loadPositions = useCallback(async () => {
		if (!address) return
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<StakingPosition[]>('getStakingPositions', {
				chainId: chain.id,
				address,
			}, 60000)
			setPositions(result || [])
		} catch (e: any) {
			setError(e.message || t('failedToLoadPositions'))
		}
		setLoading(false)
	}, [address, chain.id, t])

	useEffect(() => {
		loadPositions()
	}, [loadPositions])

	return (
		<Box>
			<Flex justify="space-between" align="center" mb="3">
				<HStack gap="2">
					<Box as={FaCoins} color="kk.gold" />
					<Text fontSize="sm" fontWeight="600" color="kk.textPrimary">{t('title')}</Text>
					{totalUsd > 0 && (
						<Badge colorPalette="yellow" variant="subtle">{fmtCompact(totalUsd)}</Badge>
					)}
				</HStack>
				<IconButton
					aria-label={t('refreshStaking')}
					size="xs"
					variant="ghost"
					color="kk.textMuted"
					_hover={{ color: "kk.gold" }}
					onClick={loadPositions}
					disabled={loading || !address}
				>
					<FaSyncAlt />
				</IconButton>
			</Flex>

			{error && (
				<Box p="3" bg="rgba(255,0,0,0.08)" border="1px solid" borderColor="red.500" borderRadius="md" mb="3">
					<Text fontSize="xs" color="red.300">{error}</Text>
				</Box>
			)}

			{loading ? (
				<Flex justify="center" py="6">
					<Spinner color="kk.gold" size="md" />
				</Flex>
			) : (
				<>
					<Flex gap="2" mb="4">
						<Button
							size="sm"
							px="4"
							py="2"
							bg="kk.cardBg"
							border="1px solid"
							borderColor="kk.border"
							color="kk.textSecondary"
							_hover={{ borderColor: "kk.gold", color: "kk.gold" }}
							onClick={() => setShowDelegate(true)}
							disabled={watchOnly || !address}
						>
							<Box as={FaPlus} fontSize="10px" mr="1" />
							{t('delegate')}
						</Button>
						<Button
							size="sm"
							px="4"
							py="2"
							bg="kk.cardBg"
							border="1px solid"
							borderColor="kk.border"
							color="kk.textSecondary"
							_hover={{ borderColor: "kk.gold", color: "kk.gold" }}
							onClick={() => setShowUndelegate(true)}
							disabled={watchOnly || delegationPositions.length === 0}
						>
							<Box as={FaMinus} fontSize="10px" mr="1" />
							{t('undelegate')}
						</Button>
						{watchOnly && (
							<Text fontSize="xs" color="kk.textMuted" alignSelf="center">{t('connectToManage')}</Text>
						)}
					</Flex>

					{positions.length === 0 ? (
						<Box p="4" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Text fontSize="sm" color="kk.textMuted">{t('noPositions')}</Text>
							<Text fontSize="xs" color="kk.textMuted" mt="1">{t('delegateToEarn', { symbol: chain.symbol })}</Text>
						</Box>
					) : (
						<VStack align="stretch" gap="2">
							{positions.map((pos, idx) => (
								<Box key={`${pos.validatorAddress}-${idx}`} p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
									<Flex justify="space-between" align="center">
										<VStack align="start" gap="0">
											<HStack gap="2">
												<Badge
													colorPalette={pos.type === 'delegation' ? 'blue' : pos.type === 'reward' ? 'green' : 'yellow'}
													variant="subtle"
													fontSize="10px"
												>
													{pos.type}
												</Badge>
												<Text fontSize="sm" color="kk.textPrimary">{pos.balance} {pos.ticker || chain.symbol}</Text>
											</HStack>
											<Text fontSize="10px" color="kk.textMuted" fontFamily="mono">
												{pos.validator || pos.validatorAddress || t('unknownValidator')}
											</Text>
										</VStack>
										<VStack align="end" gap="0">
											<Text fontSize="xs" color="kk.gold">{fmtCompact(pos.valueUsd || 0)}</Text>
											{pos.status && <Text fontSize="10px" color="kk.textMuted">{pos.status}</Text>}
										</VStack>
									</Flex>
								</Box>
							))}
						</VStack>
					)}
				</>
			)}

			<DelegateDialog
				isOpen={showDelegate}
				priceUsd={quote}
				onClose={() => setShowDelegate(false)}
				chain={chain}
				availableBalance={availableBalance}
				rewardAmount={rewardAmount || undefined}
				rewardUsd={rewardUsd || undefined}
				onSuccess={loadPositions}
				watchOnly={watchOnly}
			/>

			<UndelegateDialog
				isOpen={showUndelegate}
				priceUsd={quote}
				onClose={() => setShowUndelegate(false)}
				chain={chain}
				delegations={delegationPositions}
				onSuccess={loadPositions}
				watchOnly={watchOnly}
			/>
		</Box>
	)
}
