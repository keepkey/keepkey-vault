import { AmountField } from './AmountControls'
import { useMarketPrice } from '../hooks/useMarketPrice'
import { baseUnitsToDecimalString, decimalToBaseUnits } from '../../shared/max-send'
import { normalizeAmountInput } from '../../shared/locale'
import { useUiTranslation } from "../i18n/ui"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { chakra, Box, Button, Flex, HStack, IconButton, Input, Spinner, Text, VStack, Badge } from "@chakra-ui/react"
import { actionToneProps } from "./ui/ActionButton"
import { FaCoins, FaExternalLinkAlt, FaMinus, FaPlus, FaSyncAlt, FaCopy, FaCheck } from "react-icons/fa"
import { useTranslation } from "react-i18next"
import type { ChainDef } from "../../shared/chains"
import { requestPath } from "../../shared/chain-accounts"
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

type StakeOperation = { cancelled: boolean; timer?: ReturnType<typeof setTimeout> }
type StakeAction = 'delegate' | 'undelegate'
type StakeRequest = { validatorAddress: string; amount: string; isMax: boolean; memo?: string }
type StakeReview = StakeRequest & { fee: string; unsignedTx: BuildTxResult['unsignedTx'] }

/** Read the same Cosmos message that Sign receives. MAX is resolved after reserving the fee. */
function reviewStake(result: BuildTxResult, request: StakeRequest, action: StakeAction, chain: ChainDef, address: string): StakeReview | null {
	const { unsignedTx } = result
	const tx = unsignedTx?.tx
	const message = tx?.msg?.[0]
	const value = message?.value
	const coin = value?.amount
	const fee = tx?.fee?.amount?.[0]
	const type = action === 'delegate' ? 'cosmos-sdk/MsgDelegate' : 'cosmos-sdk/MsgUndelegate'
	if (unsignedTx?.chain_id !== chain.chainId || !Array.isArray(tx?.msg) || tx.msg.length !== 1 || message?.type !== type ||
		value?.delegator_address !== address || value.validator_address !== request.validatorAddress ||
		tx.memo !== (request.memo ?? '') || coin?.denom !== chain.denom || typeof coin?.amount !== 'string' ||
		!/^\d+$/.test(coin.amount) || !Array.isArray(tx.fee?.amount) || tx.fee.amount.length !== 1 ||
		fee?.denom !== chain.denom || typeof fee?.amount !== 'string' || !/^\d+$/.test(fee.amount)) return null

	const units = BigInt(coin.amount)
	if (units <= 0n || (!request.isMax && units !== decimalToBaseUnits(request.amount, chain.decimals))) return null
	return {
		unsignedTx, validatorAddress: value.validator_address, memo: tx.memo, isMax: request.isMax,
		amount: baseUnitsToDecimalString(units, chain.decimals),
		fee: baseUnitsToDecimalString(BigInt(fee.amount), chain.decimals),
	}
}

type StakeDialogProps = {
	onClose: () => void
	chain: ChainDef
	address: string
	priceUsd?: number
	onSuccess: () => void
	watchOnly?: boolean
}

/** Each dialog mounts for one review. Dismissing it retires its pending request
 * even when the device replies successfully after cancellation. */
function useStakeTransaction(action: StakeAction, { chain, address, watchOnly, onSuccess }: StakeDialogProps) {
	const { t } = useTranslation("staking")
	const signOnDevice = useDialogSigning()
	const [phase, setPhase] = useState<TxPhase>("input")
	const [review, setReview] = useState<StakeReview | null>(null)
	const [signed, setSigned] = useState<{ review: StakeReview; signedTx: unknown } | null>(null)
	const [txid, setTxid] = useState("")
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [signStart, setSignStart] = useState<number | null>(null)
	const active = useRef<StakeOperation | null>(null)
	useLayoutEffect(() => () => {
		clearTimeout(active.current?.timer)
		active.current = null
	}, [])

	async function build(request: StakeRequest) {
		if (watchOnly || active.current || phase !== "input") return
		const op: StakeOperation = { cancelled: false }
		active.current = op
		setLoading(true)
		setError(null)
		const failure = action === 'delegate' ? t('failedToBuildDelegation') : t('failedToBuildUndelegation')
		try {
			const { isMax, ...fields } = request
			const params = { chainId: chain.id, fromPath: requestPath(chain), ...fields }
			const result = action === 'delegate'
				? await rpcRequest<BuildTxResult>('buildDelegateTx', { ...params, isMax }, 60000)
				: await rpcRequest<BuildTxResult>('buildUndelegateTx', params, 60000)
			if (active.current !== op) return
			const built = reviewStake(result, request, action, chain, address)
			if (!built) throw new Error(failure)
			setReview(built)
			setPhase("built")
		} catch (e: any) {
			if (active.current !== op) return
			setError(describeBalanceError(e.message || '', t, getNumberLocale()) || e.message || failure)
		}
		active.current = null
		setLoading(false)
	}

	async function handleSign() {
		if (!review || watchOnly || active.current || phase !== "built") return
		const op: StakeOperation = { cancelled: false }
		op.timer = setTimeout(() => {
			if (active.current === op && !op.cancelled) setError(t('signingTimeout'))
		}, 120000)
		active.current = op
		setLoading(true)
		setError(null)
		setPhase("signing")
		setSignStart(Date.now())
		try {
			const signedTx = await signOnDevice(chain.signMethod, review.unsignedTx)
			if (active.current !== op) return
			if (op.cancelled) throw new Error('KeepKey request cancelled')
			if (!signedTx) throw new Error(t('signingFailed'))
			setError(null)
			setSigned({ review, signedTx })
			setPhase("signed")
		} catch (e) {
			if (active.current !== op) return
			setError(describeSigningError(e, t))
			setPhase("built")
		}
		clearTimeout(op.timer)
		active.current = null
		setLoading(false)
	}

	function cancelSigning() {
		if (phase !== "signing" || !active.current || active.current.cancelled) return
		active.current.cancelled = true
		void cancelDeviceSigning()
	}

	async function handleBroadcast() {
		if (!signed?.signedTx || signed.review !== review || watchOnly || active.current || phase !== "signed") return
		const op: StakeOperation = { cancelled: false }
		active.current = op
		setLoading(true)
		setError(null)
		try {
			const result = await rpcRequest<BroadcastResult>('broadcastTx', {
				chainId: chain.id, signedTx: signed.signedTx,
			}, 60000)
			if (active.current !== op) return
			setTxid(result.txid)
			setPhase("broadcast")
			onSuccess()
		} catch (e: any) {
			if (active.current !== op) return
			setError(e.message || t('broadcastFailed'))
		}
		active.current = null
		setLoading(false)
	}

	return { review, phase, loading, error, txid, signStart, build, handleSign, cancelSigning, handleBroadcast }
}

/** Review rows for a built request; a long memo or address wraps. */
function BuiltRequestRows({ request, symbol }: { request: StakeReview; symbol: string }) {
	const { t } = useTranslation("staking")
	return (
		<>
			<HStack justify="space-between">
				<Text fontSize="xs" color="kk.textMuted">{t('amount')}</Text>
				<Text fontSize="sm" color="kk.textPrimary">{request.amount} {symbol}{request.isMax && ` (${t('max')})`}</Text>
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
					<Text fontSize="xs" color="kk.textPrimary" textAlign="right" overflowWrap="anywhere" whiteSpace="pre-wrap" minW="0">{request.memo}</Text>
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

interface DelegateDialogProps extends StakeDialogProps {
	availableBalance: string
	rewardAmount?: string
	rewardUsd?: number
}

function DelegateDialog(props: DelegateDialogProps) {
	const { onClose, chain, priceUsd = 0, availableBalance, rewardAmount, rewardUsd, watchOnly } = props
	const { review, phase, loading, error, txid, signStart, build, handleSign, cancelSigning, handleBroadcast } = useStakeTransaction('delegate', props)
	const uiText = useUiTranslation()

	const { t, i18n } = useTranslation("staking")
	const { fmtCompact, locale } = useFiat()
	const [validatorAddress, setValidatorAddress] = useState("")
	const [amount, setAmount] = useState("")
	const [isMax, setIsMax] = useState(false)
	const [memo, setMemo] = useState(t('defaultDelegationMemo'))
	const [txidCopied, setTxidCopied] = useState(false)
	const expectedPrefix = getValidatorPrefix(chain.id)
	const isValidValidator = validatorAddress.startsWith(expectedPrefix)

	const canonicalAmount = normalizeAmountInput(amount, locale, i18n.language)
	const numericAmount = canonicalAmount === null ? NaN : Number(canonicalAmount)
	const canBuild = isValidValidator && (
		isMax
			? parseFloat(availableBalance) > 0
			: Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= Number(availableBalance)
	)

	const handleBuild = () => {
		if (canBuild) void build({ validatorAddress: validatorAddress.trim(), amount: isMax ? '0' : canonicalAmount!, isMax, memo: memo || undefined })
	}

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
								color="var(--text-0)"
								fontSize="sm"
								fontFamily="mono"
							/>
							{validatorAddress && !isValidValidator && (
								<Text fontSize="10px" color="red.300" mt="1">
									{t('validatorMustStartWith', { prefix: expectedPrefix })}
								</Text>
							)}
							<Box mt="2" p="3" bg="rgba(var(--tint),0.04)" border="1px solid" borderColor="kk.border" borderRadius="md">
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
								color="var(--text-0)"
								fontSize="sm"
							/>
						</Box>
					</VStack>
				)}

				{phase !== "input" && (
					<VStack align="stretch" gap="2" mb="3">
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							{review && <BuiltRequestRows request={review} symbol={chain.symbol} />}
						</Box>
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Text fontSize="xs" color="kk.textMuted">{t('fee')}</Text>
							<Text fontSize="sm" color="kk.textPrimary">{review?.fee} {chain.symbol}</Text>
						</Box>
					</VStack>
				)}

				{phase === "signing" && (
					<Box p="3" bg="rgba(var(--tint),0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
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
					<Box p="3" bg="rgba(var(--tint),0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.textPrimary" fontWeight="600" mb="1">{t('signedOnDevice')}</Text>
						<Text fontSize="xs" color="kk.textMuted">{t('reviewAndBroadcast')}</Text>
					</Box>
				)}

				{phase === "broadcast" && (
					<Box p="3" bg="rgba(var(--gold-rgb),0.08)" border="1px solid" borderColor="rgba(var(--gold-rgb),0.3)" borderRadius="md" mb="3">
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
					<Button size="sm" variant="ghost" color="kk.textSecondary" px="4" py="2" onClick={phase === "signing" ? cancelSigning : onClose}>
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

interface UndelegateDialogProps extends StakeDialogProps {
	delegations: StakingPosition[]
}

function UndelegateDialog(props: UndelegateDialogProps) {
	const { onClose, chain, priceUsd = 0, delegations, watchOnly } = props
	const { review, phase, loading, error, txid, signStart, build, handleSign, cancelSigning, handleBroadcast } = useStakeTransaction('undelegate', props)
	const { locale } = useFiat()
	const { t, i18n } = useTranslation("staking")
	const [selected, setSelected] = useState("")
	const [amount, setAmount] = useState("")
	const [memo, setMemo] = useState(t('defaultUndelegationMemo'))
	const [txidCopied, setTxidCopied] = useState(false)
	const selectedPosition = delegations.find(d => d.validatorAddress === selected)
	const unbondingPeriodKey = getUnbondingPeriod(chain.id)

	const canonicalAmount = normalizeAmountInput(amount, locale, i18n.language)
	const numericAmount = canonicalAmount === null ? NaN : Number(canonicalAmount)
	const canBuild = selectedPosition && Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= Number(selectedPosition.balance || '0')

	const handleBuild = () => {
		if (canBuild && selectedPosition) void build({ validatorAddress: selectedPosition.validatorAddress || selected, amount: canonicalAmount!, isMax: false, memo: memo || undefined })
	}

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
						<Box p="3" bg="rgba(var(--gold-rgb),0.08)" border="1px solid" borderColor="rgba(var(--gold-rgb),0.2)" borderRadius="md">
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
								color="var(--text-0)"
								fontSize="sm"
								value={selected}
								disabled={loading}
								onChange={(e: any) => { setSelected(e.target.value); setAmount("") }}
							>
								<option value="">{t('selectDelegation')}</option>
								{delegations.map((pos, idx) => (
									<option key={`${pos.validatorAddress}-${idx}`} value={pos.validatorAddress || ""} style={{ background: 'var(--ink-1)', color: 'var(--text-0)' }}>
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
								color="var(--text-0)"
								fontSize="sm"
							/>
						</Box>
					</VStack>
				)}

				{phase !== "input" && (
					<VStack align="stretch" gap="2" mb="3">
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							{review && <BuiltRequestRows request={review} symbol={chain.symbol} />}
						</Box>
						<Box p="3" bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="md">
							<Text fontSize="xs" color="kk.textMuted">{t('fee')}</Text>
							<Text fontSize="sm" color="kk.textPrimary">{review?.fee} {chain.symbol}</Text>
						</Box>
					</VStack>
				)}

				{phase === "signing" && (
					<Box p="3" bg="rgba(var(--tint),0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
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
					<Box p="3" bg="rgba(var(--tint),0.04)" border="1px solid" borderColor="kk.border" borderRadius="md" mb="3">
						<Text fontSize="xs" color="kk.textPrimary" fontWeight="600" mb="1">{t('signedOnDevice')}</Text>
						<Text fontSize="xs" color="kk.textMuted">{t('reviewAndBroadcast')}</Text>
					</Box>
				)}

				{phase === "broadcast" && (
					<Box p="3" bg="rgba(var(--gold-rgb),0.08)" border="1px solid" borderColor="rgba(var(--gold-rgb),0.3)" borderRadius="md" mb="3">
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
					<Button size="sm" variant="ghost" color="kk.textSecondary" px="4" py="2" onClick={phase === "signing" ? cancelSigning : onClose}>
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

export function StakingPanel(props: StakingPanelProps) {
	// Changing the wallet or network must discard pending dialogs and old positions.
	return <WalletStakingPanel key={`${props.chain.id}:${props.address}:${!!props.watchOnly}`} {...props} />
}

function WalletStakingPanel({ chain, address, availableBalance, priceUsd, watchOnly }: StakingPanelProps) {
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

			{showDelegate && address && <DelegateDialog
				address={address}
				priceUsd={quote}
				onClose={() => setShowDelegate(false)}
				chain={chain}
				availableBalance={availableBalance}
				rewardAmount={rewardAmount || undefined}
				rewardUsd={rewardUsd || undefined}
				onSuccess={loadPositions}
				watchOnly={watchOnly}
			/>}

			{showUndelegate && address && <UndelegateDialog
				address={address}
				priceUsd={quote}
				onClose={() => setShowUndelegate(false)}
				chain={chain}
				delegations={delegationPositions}
				onSuccess={loadPositions}
				watchOnly={watchOnly}
			/>}
		</Box>
	)
}
