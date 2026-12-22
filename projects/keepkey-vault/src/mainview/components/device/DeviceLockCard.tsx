import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceStateInfo, PinRequestType } from '../../../shared/types'
import type { DeviceView } from '../../../shared/device-view'
import { DeviceStatusCard, type ConnectionDialog } from './DeviceStatusCard'
import { PinEntry } from './PinEntry'
import { OledText } from '../v3/DeviceScreens'
import { useUiTranslation } from '../../i18n/ui'

export type DeviceLockCardProps = {
  /** Before a PIN is requested, the startup dialog can offer view-only access. */
  connection?: ConnectionDialog
  device: DeviceStateInfo
  view: DeviceView
  pinType: PinRequestType | null
  requestSeq: number
  failed: boolean
  errorDetail: { code?: number; message?: string } | null
  unlockError: string | null
  showUnlockButton: boolean
  onUnlock: () => void
  onSubmit: (pin: string) => void
  onCancel: () => void
  onWipe: () => Promise<{ deferred?: boolean } | void>
  onCancelDeferredWipe: () => Promise<unknown>
}

function StopWaiting({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation('device')
  const [confirming, setConfirming] = useState(false)
  if (!confirming) return <div className="kk-pf-actions kk-pf-wrap">
    <button type="button" className="kk-pf-outline" onClick={() => setConfirming(true)}>{t('cancel', { ns: 'common' })}</button>
  </div>
  return <div data-testid="pin-stop-confirm">
    <p className="kk-pf-note">{t('pin.stopWhileWaiting')}</p>
    <div className="kk-pf-actions kk-pf-wrap">
      <button type="button" className="kk-pf-cancel" onClick={onCancel}>{t('pin.stopAnyway')}</button>
      <button type="button" className="kk-pf-go" onClick={() => setConfirming(false)}>{t('pin.keepWaiting')}</button>
    </div>
  </div>
}

export function DeviceLockCard(props: DeviceLockCardProps) {
  const { device } = props
  // A fresh matrix invalidates any pending entry or wipe acknowledgement.
  return <LockReview key={JSON.stringify([device.deviceId, device.activeTransport, props.requestSeq])} {...props} />
}

function LockReview({ device, view, pinType, requestSeq, failed, errorDetail, unlockError, showUnlockButton,
  onUnlock, onSubmit, onCancel, onWipe, onCancelDeferredWipe, connection }: DeviceLockCardProps) {
  const { t } = useTranslation('device')
  const uiText = useUiTranslation()
  const [reviewWipe, setReviewWipe] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const [wipeError, setWipeError] = useState<string | null>(null)
  // The RPC can acknowledge a deferred wipe before the engine publishes the replug state.
  const [localDeferred, setLocalDeferred] = useState<number | null>(null)
  const pending = device.wipePending ?? (localDeferred === requestSeq ? 'replug' : undefined)
  useEffect(() => {
    setLocalDeferred(null)
    if (device.wipePending) {
      setReviewWipe(false)
      setAcknowledged(false)
      setWipeError(null)
    }
  }, [device.wipePending])

  async function wipe() {
    if (!acknowledged || working.current || pending) return
    working.current = true
    setBusy(true)
    setWipeError(null)
    try {
      const result = await onWipe()
      if (result?.deferred) setLocalDeferred(requestSeq)
      setReviewWipe(false)
      setAcknowledged(false)
    } catch (error) {
      setWipeError(error instanceof Error ? error.message : String(error))
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  async function cancelWipe() {
    if (working.current) return
    working.current = true
    setBusy(true)
    try {
      if (pending === 'replug') await onCancelDeferredWipe()
      setLocalDeferred(null)
      setReviewWipe(false)
      setAcknowledged(false)
      setWipeError(null)
    } catch (error) {
      setWipeError(error instanceof Error ? error.message : String(error))
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  const failures = device.desktopPinFailures ?? 0
  const error = failed && errorDetail?.code === 7 ? t('pin.incorrectPin') : unlockError || (failed && errorDetail?.message)
  const paused = !pinType && device.pinUnlockPaused === true
  const waiting = !pinType && view === 'pin-wait' && !paused
  const shellView = pending ? 'wipe-pending' : view
  const shellDevice = pending && !device.wipePending ? { ...device, wipePending: pending } : device
  const onForgot = () => setReviewWipe(true)

  // Never mount a keypad for a simulated device state or during a wipe.
  if (pinType && !pending && !reviewWipe) {
    return <PinEntry type={pinType} requestSeq={requestSeq} device={device} view={view}
      error={error || undefined} onSubmit={onSubmit} onCancel={onCancel} onForgot={onForgot} />
  }

  const forgot = <button type="button" className="kk-pf-link kk-pin-forgot" onClick={onForgot}>{t('pin.forgotPinWipe')}</button>
  const failureHints = <>
    {failures >= 3 && <p className="kk-pf-note">{t('pin.waitKnownFailures', { number: failures })}</p>}
    {device.retryAfterWrongPin && failures >= 4 && failures < 32 && <p className="kk-pf-note">{t('pin.waitDoubled')}</p>}
    {device.unlockRequester === 'paired-app' && <p className="kk-pf-note">{t('pin.waitRequester')}</p>}
  </>
  // Only the idle lock can be dismissed for view-only. The same owner keeps
  // the PIN failure context and any wipe review until its own action ends.
  if (connection && !pending && !reviewWipe && !waiting && !busy && !wipeError) {
    return <DeviceStatusCard device={device} view={view}
      connection={{ ...connection, unlockError: error || null }}
      actions={<>{paused && failureHints}{forgot}</>} />
  }

  const danger = !!pending || reviewWipe
  const status = pending === 'replug' ? uiText("Unplug and replug")
    : pending === 'confirm' || busy ? uiText("Confirm on the KeepKey")
    : waiting ? uiText("Waiting for your KeepKey") : uiText("Detected · locked")
  const cancel = <button type="button" className="kk-pf-cancel" onClick={cancelWipe} disabled={busy}>
    {t('cancel', { ns: 'common' })}
  </button>
  const foot = pending ? (
    pending === 'replug' && <div className="kk-pf-actions kk-pf-wrap">{cancel}</div>
  ) : reviewWipe ? <div className="kk-pf-actions kk-pf-wrap">
    {cancel}
    <button type="button" className="kk-pf-go kk-pf-go-danger" onClick={wipe} disabled={!acknowledged || busy}>
      {busy ? t('pin.wiping') : t('pin.wipeDevice')}
    </button>
  </div> : <>
    {waiting ? <StopWaiting key={device.unlockRequestedAt} onCancel={onCancel} /> : showUnlockButton && (
      <div className="kk-pf-actions kk-pf-wrap">
        <button type="button" className="kk-pf-go" onClick={onUnlock}>{t('pin.unlock')}</button>
      </div>
    )}
    {forgot}
  </>

  return <DeviceStatusCard device={shellDevice} view={shellView}
    heading={!pending && reviewWipe ? t('pin.wipeWarningTitle') : undefined}
    flow={{
      testId: shellView, kicker: uiText("Unlock your KeepKey"), track: { step: 'unlock', problem: danger || !!error },
      screen: <OledText kicker="KEEPKEY" />, screenLabel: status,
      status: { text: status, color: danger ? 'var(--rose)' : 'var(--gold)', pulse: waiting || !!pending },
      foot,
    }} actions={<>
      {!pending && (reviewWipe ? <>
        <p className="kk-flow-error">{t('pin.wipeWarningDescription')}</p>
        <label className="kk-pin-ack">
          <input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />
          {t('pin.wipeAcknowledge')}
        </label>
        {busy && <p role="status">{t('pin.wipeConfirmOnDevice')}</p>}
      </> : <>
        {error && <p className="kk-flow-error" role="alert">{error}</p>}
        {(waiting || paused) && <>
          <p className="kk-pf-note">{paused ? t('pin.stopWhileWaiting') : t('pin.waitingForDevice')}</p>
          {failureHints}
        </>}
      </>)}
      {wipeError && <p className="kk-flow-error" role="alert">{t('pin.wipeFailed', { error: wipeError })}</p>}
    </>} />
}
