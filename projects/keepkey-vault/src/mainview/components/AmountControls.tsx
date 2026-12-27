import { useEffect, useRef, useState, type InputHTMLAttributes, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { decimalAmount, normalizeAmountInput, usdToCryptoAmount } from '../../shared/locale'
import { fractionOfMax, normalizeDecimals } from '../../shared/max-send'
import { useUiTranslation } from '../i18n/ui'
import { useFiat } from '../lib/fiat-context'
import './AmountControls.css'

type ControlsProps = {
  symbol: string
  decimals: number | null | undefined
  hasPrice: boolean
  usd: boolean
  onUnitChange: (usd: boolean) => void
  maxAmount?: string | null
  onFraction: (value: string) => void
  onMax: () => void
  maxLabel: string
  maxActive?: boolean
  maxDisabled?: boolean
  maxTitle?: string
  disabled?: boolean
  /** Only the unit switch, or only 25% / 50% / Max. Both by default. */
  part?: 'unit' | 'shares'
}

/** Select after React commits the new value, so typing replaces the whole
 * converted amount even when the previous value came from Max. */
export function selectAmountInput(ref: RefObject<HTMLInputElement | null>) {
  queueMicrotask(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.select()
  })
}

/** Display only. Keep a positive sub-cent amount visible when changing units. */
export function usdInputValue(native: string, price: number) {
  if (!native || price <= 0) return ''
  const usd = Number(native) * price
  if (!Number.isFinite(usd) || usd < 0) return ''
  return (usd > 0 && usd < 0.01) || usd >= 1e21 ? decimalAmount(usd) : usd.toFixed(2)
}

export function AmountControls({ symbol, decimals, hasPrice, usd, onUnitChange, maxAmount,
  onFraction, onMax, maxLabel, maxActive, maxDisabled, maxTitle, disabled, part }: ControlsProps) {
  const uiText = useUiTranslation()
  const canConvert = hasPrice && normalizeDecimals(decimals) !== null
  return (
    <div className="kk-amount-controls electrobun-webkit-app-region-no-drag" role="group" aria-label={uiText('Amount')}>
      {part !== 'shares' && <span>
        <button type="button" aria-pressed={!usd} disabled={disabled} onClick={() => onUnitChange(false)}>{symbol}</button>
        <button type="button" aria-pressed={usd} disabled={disabled || !canConvert}
          title={canConvert ? undefined : uiText('USD price unavailable')} onClick={() => onUnitChange(true)}>USD</button>
      </span>}
      {part !== 'unit' && <span>
        {([25, 50] as const).map(percent => {
          const value = fractionOfMax(maxAmount, decimals, percent)
          return <button key={percent} type="button" disabled={disabled || maxDisabled || !value}
            onClick={() => value && onFraction(value)}>{percent}%</button>
        })}
        <button data-amount-max="" type="button" disabled={disabled || maxDisabled}
          aria-pressed={maxActive} title={maxTitle} onClick={onMax}>{maxLabel}</button>
      </span>}
    </div>
  )
}

type FieldProps = Omit<ControlsProps, 'usd' | 'hasPrice' | 'onUnitChange' | 'onFraction' | 'onMax' | 'decimals'> & {
  decimals: number
  priceUsd: number
  amount: string
  onAmountChange: (value: string) => void
  onMax?: () => void
  label: string
  inputProps?: InputHTMLAttributes<HTMLInputElement> & { [key: `data-${string}`]: string }
}

/** The parent owns the exact native amount used for review and signing. Only
 * keep a USD draft while typing, so switching units never rounds a payment. */
export function AmountField({ priceUsd, amount, onAmountChange, onMax, label, inputProps, ...controls }: FieldProps) {
  const { locale, fmtCompact } = useFiat()
  const { i18n } = useTranslation()
  const { symbol, decimals, maxActive, maxAmount, disabled } = controls
  const input = useRef<HTMLInputElement>(null)
  const [useUsd, setUseUsd] = useState(false)
  const [draft, setDraft] = useState<{ native: string; usd: string } | null>(null)
  const hasPrice = Number.isFinite(priceUsd) && priceUsd > 0
  const usd = useUsd && hasPrice && !maxActive
  const valueUsd = Number(amount) * priceUsd
  const converted = usdInputValue(amount, priceUsd)
  const value = usd ? (draft?.native === amount ? draft.usd : converted) : amount
  const canonical = normalizeAmountInput(value, locale, i18n.language)

  const setNative = (native: string) => {
    setDraft(null)
    onAmountChange(native)
  }
  const toNative = (usdText: string) => {
    const normalized = normalizeAmountInput(usdText, locale, i18n.language)
    const converted = normalized ? usdToCryptoAmount(normalized, priceUsd, decimals) : ''
    return converted === '0' ? '' : converted
  }
  // A new price re-converts the USD draft while the field is editable; a
  // disabled field (building or signing) keeps the amount it was built with.
  useEffect(() => {
    if (!usd || disabled || !draft || draft.native !== amount) return
    const native = toNative(draft.usd)
    if (native === amount) return
    setDraft({ native, usd: draft.usd })
    onAmountChange(native)
  }, [usd, disabled, draft, amount, priceUsd])
  const change = (text: string) => {
    const normalized = normalizeAmountInput(text, locale, i18n.language)
    if (!usd) return setNative(normalized ?? text)
    const native = toNative(text)
    setDraft({ native, usd: normalized ?? text })
    onAmountChange(native)
  }
  const selectUnit = (next: boolean) => {
    if (maxActive) setNative('')
    if (usd !== next) setDraft(null)
    setUseUsd(next)
    selectAmountInput(input)
  }
  return (
    <div className="kk-amount-field">
      <div className="kk-amount-heading">
        <span>{label}</span>
        <AmountControls {...controls} hasPrice={hasPrice} usd={usd} onUnitChange={selectUnit}
          onFraction={setNative} maxDisabled={controls.maxDisabled || (!onMax && !(Number(maxAmount) > 0))}
          onMax={() => {
            setDraft(null)
            if (onMax) { setUseUsd(false); onMax() }
            else if (maxAmount) setNative(maxAmount)
          }} />
      </div>
      <input {...inputProps} ref={input} inputMode="decimal" type="text" autoComplete="off"
        aria-label={`${label} (${usd ? 'USD' : symbol})`}
        aria-invalid={!maxActive && value !== '' && canonical === null || undefined}
        placeholder={usd ? '0.00' : inputProps?.placeholder ?? '0.00'}
        value={maxActive ? controls.maxLabel : value} disabled={disabled}
        onFocus={e => { if (maxActive) e.currentTarget.select() }}
        onChange={e => change(e.target.value)} />
      {hasPrice && !maxActive && canonical && Number.isFinite(valueUsd) && valueUsd > 0 && (
        <button type="button" className="kk-amount-equivalent" disabled={disabled} onClick={() => selectUnit(!usd)}>
          ≈ {usd ? `${amount} ${symbol}` : fmtCompact(valueUsd)}
        </button>
      )}
    </div>
  )
}
