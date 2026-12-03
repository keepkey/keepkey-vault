import { useEffect, useRef, useState } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import type { DeviceStateInfo, PinRequestType } from '../../../shared/types'
import type { DeviceView } from '../../../shared/device-view'
import { DeviceStatusCard } from './DeviceStatusCard'
import { PinEntry, pinTitles } from './PinEntry'

export type DeviceLockCardProps = {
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
  if (!confirming) return <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>{t('cancel', { ns: 'common' })}</Button>
  return <Box>
    <Text fontSize="sm" mb="2">{t('pin.stopWhileWaiting')}</Text>
    <Flex gap="2" wrap="wrap" justify="center">
      <Button type="button" size="sm" onClick={() => setConfirming(false)}>{t('pin.keepWaiting')}</Button>
      <Button type="button" size="sm" variant="outline" onClick={onCancel}>{t('pin.stopAnyway')}</Button>
    </Flex>
  </Box>
}

export function DeviceLockCard(props: DeviceLockCardProps) {
  const { device } = props
  // A fresh matrix invalidates any pending entry or wipe acknowledgement.
  return <LockReview key={JSON.stringify([device.deviceId, device.activeTransport, props.requestSeq])} {...props} />
}

function LockReview({ device, view, pinType, requestSeq, failed, errorDetail, unlockError, showUnlockButton,
  onUnlock, onSubmit, onCancel, onWipe, onCancelDeferredWipe }: DeviceLockCardProps) {
  const { t } = useTranslation('device')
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
  const heading = !pending && (reviewWipe ? t('pin.wipeWarningTitle') : pinType ? t(pinTitles[pinType]) : undefined)
  return <DeviceStatusCard lockScreen device={shellDevice} view={shellView} heading={heading || undefined} actions={
    <Box mt={pinType ? "2" : "3"}>
      {pending ? (
        pending === 'replug' && <Button type="button" size="sm" variant="outline" onClick={cancelWipe} disabled={busy}>{t('cancel', { ns: 'common' })}</Button>
      ) : reviewWipe ? <Box bg="rgba(255,59,48,0.06)" borderWidth="1px" borderColor="rgba(255,59,48,0.3)" borderRadius="lg" p="4" textAlign="start">
        <Text fontSize="sm" mb="3">{t('pin.wipeWarningDescription')}</Text>
        <label style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />
          {t('pin.wipeAcknowledge')}
        </label>
        <Flex mt="3" gap="2" justify="center">
          <Button type="button" size="sm" variant="outline" onClick={cancelWipe} disabled={busy}>{t('cancel', { ns: 'common' })}</Button>
          <Button type="button" size="sm" colorPalette="red" onClick={wipe} disabled={!acknowledged || busy}>{busy ? t('pin.wiping') : t('pin.wipeDevice')}</Button>
        </Flex>
        {busy && <Text role="status" mt="2">{t('pin.wipeConfirmOnDevice')}</Text>}
      </Box> : <>
        {error && <Text role="alert" color="kk.error" bg="rgba(255,59,48,0.08)" border="1px solid rgba(255,59,48,0.3)"
          borderRadius="md" fontSize="sm" fontWeight="600" px="3" py="2" mb="3">{error}</Text>}
        {(waiting || paused) && <>
          <Text fontSize="sm" mb="2">{paused ? t('pin.stopWhileWaiting') : t('pin.waitingForDevice')}</Text>
          {failures >= 3 && <Text fontSize="sm">{t('pin.waitKnownFailures', { number: failures })}</Text>}
          {device.retryAfterWrongPin && failures >= 4 && failures < 32 && <Text fontSize="sm">{t('pin.waitDoubled')}</Text>}
          {device.unlockRequester === 'paired-app' && <Text fontSize="sm">{t('pin.waitRequester')}</Text>}
        </>}
        {pinType ? <PinEntry type={pinType} requestSeq={requestSeq} onSubmit={onSubmit} onCancel={onCancel} />
          : waiting ? <StopWaiting key={device.unlockRequestedAt} onCancel={onCancel} />
          : showUnlockButton && <Button type="button" size="sm" bg="kk.gold" color="black" onClick={onUnlock}>{t('pin.unlock')}</Button>}
        {(!pinType || pinType === 'current') && <Button type="button" size="xs" variant="ghost" color="kk.textMuted" fontWeight="normal" mt="1" onClick={() => setReviewWipe(true)}>{t('pin.forgotPinWipe')}</Button>}
      </>}
      {wipeError && <Text role="alert" color="kk.error" mt="2">{t('pin.wipeFailed', { error: wipeError })}</Text>}
    </Box>
  } />
}
