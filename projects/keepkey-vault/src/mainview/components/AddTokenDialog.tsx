import { useState, useCallback } from "react"
import { useTranslation } from "react-i18next"
import { useUiTranslation } from "../i18n/ui"
import { CHAINS } from "../../shared/chains"
import { rpcRequest } from "../lib/rpc"
import { Z } from "../lib/z-index"
import { PreflightActions, PreflightStyles } from "./preflight/PreflightConsole"
import type { CustomToken } from "../../shared/types"

interface AddTokenDialogProps {
	defaultChainId?: string
	onClose: () => void
	onAdded?: (token: CustomToken) => void
}

const evmChains = CHAINS.filter(c => c.chainFamily === 'evm')

export function AddTokenDialog({ defaultChainId, onClose, onAdded }: AddTokenDialogProps) {
	const uiText = useUiTranslation()
	const { t } = useTranslation("dialogs")
	const [chainId, setChainId] = useState(defaultChainId || evmChains[0]?.id || '')
	const [contractAddress, setContractAddress] = useState('')
	const [loading, setLoading] = useState(false)
	const [result, setResult] = useState<(CustomToken & { holdings?: Array<{ address: string; balance: string }> }) | null>(null)
	const [error, setError] = useState<string | null>(null)

	const isValidAddress = /^0x[a-fA-F0-9]{40}$/.test(contractAddress.trim())

	const handleLookup = useCallback(async () => {
		if (!isValidAddress) return
		setLoading(true)
		setError(null)
		setResult(null)
		try {
			const token = await rpcRequest<CustomToken & { holdings?: Array<{ address: string; balance: string }> }>('addCustomToken', {
				chainId,
				contractAddress: contractAddress.trim(),
			}, 30000)
			setResult(token)
			onAdded?.(token)
		} catch (e: any) {
			setError(e.message || t('addToken.failedToAdd'))
		}
		setLoading(false)
	}, [chainId, contractAddress, isValidAddress, onAdded])

	const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
		if (e.key === 'Enter' && isValidAddress && !loading) handleLookup()
		if (e.key === 'Escape') onClose()
	}, [handleLookup, onClose, isValidAddress, loading])

	// The console's small dialog (as the swap's route details): kicker and title,
	// fields on hairlines, the found token as facts, actions in the foot.
	const chain = evmChains.find(c => c.id === chainId)
	return (
		<div className="kk-sd-overlay" style={{ zIndex: Z.dialog }} onClick={onClose} data-add-token>
			<PreflightStyles />
			<div className="kk-sd-panel kk-sd-narrow" role="dialog" aria-modal="true" aria-label={t('addToken.title')} onClick={(e) => e.stopPropagation()}>
				<div className="kk-sd-head">
					<div>
						{chain && <div className="kk-pf-kicker">{chain.coin}</div>}
						<h2>{t('addToken.title')}</h2>
					</div>
					<button type="button" className="kk-sd-x" aria-label={uiText("Close")} onClick={onClose}>×</button>
				</div>
				<div className="kk-sd-body" style={{ display: 'grid', gap: 16 }}>
					<label style={{ display: 'grid', gap: 4 }}>
						<span className="kk-pf-dim" style={{ fontSize: 12 }}>{t('addToken.chain')}</span>
						<select className="kk-pf-field kk-pf-sm" value={chainId} style={{ fontFamily: 'var(--font-ui-sans)', background: 'var(--ink-0)' }}
							onChange={(e) => { setChainId(e.target.value); setResult(null); setError(null) }}>
							{evmChains.map(c => <option key={c.id} value={c.id}>{c.coin} ({c.symbol})</option>)}
						</select>
					</label>
					<label style={{ display: 'grid', gap: 4 }}>
						<span className="kk-pf-dim" style={{ fontSize: 12 }}>{t('addToken.contractAddress')}</span>
						<input className="kk-pf-field kk-pf-sm" placeholder={t('addToken.contractPlaceholder')} value={contractAddress} autoFocus spellCheck={false}
							aria-invalid={(contractAddress.trim() !== '' && !isValidAddress) || undefined}
							onChange={(e) => { setContractAddress(e.target.value); setResult(null); setError(null) }}
							onKeyDown={handleKeyDown} />
					</label>

					{result && (
						<div data-add-token-result>
							<dl className="kk-pf-facts">
								<div><dt>{uiText("Symbol")}</dt><dd style={{ color: 'var(--gold)' }}>{result.symbol}</dd></div>
								<div><dt>{uiText("Name")}</dt><dd>{result.name}</dd></div>
								<div><dt>{t('addToken.decimals')}</dt><dd>{result.decimals}</dd></div>
							</dl>
							{result.holdings && (result.holdings.length === 0
								? <p className="kk-pf-detail" style={{ margin: '8px 0 0' }}>{uiText("None of your tracked addresses hold this token.")}</p>
								: result.holdings.map(h => (
									<p key={h.address} className="kk-pf-detail" style={{ margin: '8px 0 0', fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>
										{h.balance} {result.symbol} {uiText("at")} {h.address}
									</p>)))}
						</div>
					)}

					{error && <p className="kk-pf-detail" role="alert" style={{ margin: 0, color: 'var(--rose)' }}>{error}</p>}
				</div>
				<div className="kk-sd-foot">
					{result
						? <div className="kk-pf-actions" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}><button type="button" className="kk-pf-go" onClick={onClose}>{t('done', { ns: 'common' })}</button></div>
						: <PreflightActions cancelLabel={t('cancel', { ns: 'common' })} onCancel={onClose}
							goLabel={<>{loading && <span className="kk-pf-spin" aria-hidden="true" />}{loading ? t('addToken.lookingUp') : t('addToken.addToken')}</>}
							onGo={handleLookup} goDisabled={!isValidAddress || loading} />}
				</div>
			</div>
		</div>
	)
}
