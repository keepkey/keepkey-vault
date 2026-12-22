import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceView } from '../../../shared/device-view'
import type { DeviceStateInfo, PinRequestType } from '../../../shared/types'
import { DOCS_LINKS, watch } from '../../../shared/docs-links'
import { useUiTranslation } from '../../i18n/ui'
import { DocsLink } from '../DocsLink'
import { rpcRequest } from '../../lib/rpc'
import { OledPinMatrix } from '../v3/DeviceScreens'
import { DeviceStatusCard } from './DeviceStatusCard'
import './PinEntry.css'

type Props = {
  device: DeviceStateInfo
  view: DeviceView
  error?: string
  onForgot: () => void
  type: PinRequestType
  requestSeq: number
  onSubmit: (positions: string) => void
  onCancel: () => void
}

export const pinTitles = {
  current: 'pin.enterPin',
  'new-first': 'pin.createPin',
  'new-second': 'pin.confirmPin',
} as const
const descriptions = {
  current: 'pin.enterDescription',
  'new-first': 'pin.createDescription',
  'new-second': 'pin.confirmDescription',
} as const
const positions = ['7', '8', '9', '4', '5', '6', '1', '2', '3']

/** Each device request has a fresh scramble, even when its type repeats. */
export function PinEntry(props: Props) {
  return <MatrixForm key={`${props.type}-${props.requestSeq}`} {...props} />
}

function MatrixForm({ type, device, view, error, onSubmit, onCancel, onForgot }: Props) {
  const { t } = useTranslation('device')
  const uiText = useUiTranslation()
  const formId = useId()
  const form = useRef<HTMLFormElement>(null)
  const sent = useRef(false)
  const [positionsEntered, setPositionsEntered] = useState('')
  const [submitted, setSubmitted] = useState(false)
  useLayoutEffect(() => {
    const active = document.activeElement
    const dialog = active?.closest('[role="dialog"], dialog[open]')
    if (active?.closest('input, textarea, select, [contenteditable="true"]') || (dialog && !dialog.contains(form.current))) return
    form.current?.focus({ preventScroll: true })
  }, [])

  function enter(position: string) {
    if (sent.current) return
    if (positionsEntered.length === 8) form.current?.focus({ preventScroll: true })
    setPositionsEntered(previous => previous.length < 9 ? previous + position : previous)
  }
  function backspace() {
    // A disabled button drops keyboard focus. Keep typing in this form after deleting the final position.
    if (positionsEntered.length === 1) form.current?.focus({ preventScroll: true })
    setPositionsEntered(previous => previous.slice(0, -1))
  }
  function submit() {
    if (sent.current || !positionsEntered) return
    sent.current = true
    setSubmitted(true)
    setPositionsEntered('')
    onSubmit(positionsEntered)
  }
  function keyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || sent.current) return
    if ((event.target as HTMLElement).closest('input, textarea, select, a, [contenteditable="true"]')) return
    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault()
      enter(event.key)
      form.current?.focus({ preventScroll: true })
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      backspace()
    } else if (event.key === 'Enter' && event.target === form.current) {
      event.preventDefault()
      submit()
    }
  }

  const current = type === 'current'
  const step = type === 'new-first' ? 1 : 2
  const foot = <>
    <div className={current ? 'kk-pf-actions' : 'kk-pf-actions kk-pf-wrap'}>
      {current && <button type="button" className="kk-pf-cancel" onClick={onCancel}>{t('cancel', { ns: 'common' })}</button>}
      <button type="submit" form={formId} className="kk-pf-go" disabled={!positionsEntered || submitted}>
        {current ? t('pin.unlock') : t('confirm', { ns: 'common' })}
      </button>
    </div>
    {current && <button type="button" className="kk-pf-link kk-pin-forgot" onClick={onForgot} disabled={submitted}>
      {t('pin.forgotPinWipe')}
    </button>}
  </>
  return <DeviceStatusCard device={device} view={view} heading={t(pinTitles[type])} flow={{
    testId: 'pin',
    kicker: current ? uiText("Unlock your KeepKey") : t('pin.setupStep', { step }),
    keepKicker: !current,
    lede: t(descriptions[type]),
    screen: <OledPinMatrix />,
    screenLabel: uiText("Your KeepKey shows a scrambled number grid"),
    status: { text: uiText("Look at your KeepKey"), color: 'var(--gold)' },
    track: current ? { step: 'unlock' } : undefined,
    foot,
  }} actions={<>
    <div className="kk-flow-links">
      <button type="button" className="kk-pf-link" onClick={() => rpcRequest('openUrl', { url: DOCS_LINKS.pinScrambled }).catch(() => {})}>
        {t('pin.howPinWorks')}
      </button>
      <DocsLink href={watch('intro-more-forgot-pin')} label={uiText("Watch video")} />
    </div>
    <form id={formId} ref={form} className="kk-pin-form" data-pin-pad aria-label={t(pinTitles[type])}
      tabIndex={-1} onKeyDown={keyDown} onSubmit={event => { event.preventDefault(); submit() }}>
      <div className="kk-pin-grid">
        {positions.map(position => <button type="button" key={position} className="kk-pf-pos kk-pin-key"
          aria-label={t('pin.position', { position })} disabled={submitted || positionsEntered.length >= 9}
          onClick={() => enter(position)}><span aria-hidden="true" /></button>)}
      </div>
      <div className="kk-pin-side">
        <div className="kk-pin-field" data-error={error ? '' : undefined}>
          <span className="kk-pin-count" role="status" aria-atomic="true">
            {uiText("{{count}} digits entered", { count: positionsEntered.length })}
          </span>
          <span className="kk-pin-dots" aria-hidden="true">
            {Array.from({ length: positionsEntered.length }, (_, i) => <span key={i} />)}
          </span>
          <button type="button" className="kk-pin-back" onClick={backspace} disabled={!positionsEntered || submitted}
            aria-label={t('pin.backspace')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" /><path d="M12 9l6 6M18 9l-6 6" />
            </svg>
          </button>
        </div>
        {error && <p className="kk-flow-error" role="alert">{error}</p>}
      </div>
    </form>
  </>} />
}
