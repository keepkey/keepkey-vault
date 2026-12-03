import { useEffect, useRef, useState } from 'react'
import { Button, Flex, Text } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import { containsRecoveryWords } from '../../shared/support-note'
import type { SupportPreview } from '../../shared/support-report-schema'
import { IS_WINDOWS } from '../lib/platform'
import { rpcRequest } from '../lib/rpc'
import { SUPPORT_DIALOG_EVENT } from '../lib/support-dialog'
import './SupportDialog.css'

type Context = { deviceView?: string; appPhase?: string; headline?: string }

export function SupportDialogHost() {
  const [context, setContext] = useState<Context | null>(null)
  useEffect(() => {
    const open = (event?: Event) => {
      const source = event?.target instanceof HTMLElement ? event.target : null
      const card = source?.closest<HTMLElement>('[data-device-view]') ?? document.querySelector<HTMLElement>('[data-device-view]')
      setContext({
        deviceView: card?.dataset.deviceView,
        appPhase: (card?.closest<HTMLElement>('[data-app-phase]') ?? document.querySelector<HTMLElement>('[data-app-phase]'))?.dataset.appPhase,
        headline:
          card?.getAttribute('aria-label') || card?.querySelector('[role=status]')?.textContent || undefined,
      })
    }
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'h') {
        event.preventDefault()
        open()
      }
    }
    window.addEventListener(SUPPORT_DIALOG_EVENT, open)
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener(SUPPORT_DIALOG_EVENT, open)
      window.removeEventListener('keydown', shortcut)
    }
  }, [])
  return context ? <SupportDialog context={context} close={() => setContext(null)} /> : null
}

export function supportUrl(json: SupportPreview['json']) {
  const bytes = new TextEncoder().encode(JSON.stringify(json))
  const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return 'https://support.keepkey.com/#report=' + encoded
}

export function SupportDialog({ context, close }: { context: Context; close: () => void }) {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDialogElement>(null)
  const [includeLabel, setIncludeLabel] = useState(false)
  const [includeDeviceTag, setIncludeDeviceTag] = useState(true)
  const [note, setNote] = useState('')
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; preview: SupportPreview } | null>(null)
  const [message, setMessage] = useState<'copied' | 'saved' | 'error' | null>(null)
  const [busy, setBusy] = useState(false)
  const blocked = containsRecoveryWords(note)
  const key = JSON.stringify({ context, includeLabel, includeDeviceTag, note, revision })
  const preview = !blocked && result?.key === key ? result.preview : null

  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])
  useEffect(() => {
    let active = true
    setMessage(null)
    if (blocked) return
    const timer = setTimeout(() => {
      rpcRequest<SupportPreview>('getSupportReport', {
        deviceView: context.deviceView,
        appPhase: context.appPhase,
        includeLabel,
        includeDeviceTag,
        note,
      })
        .then((preview) => {
          if (active) setResult({ key, preview })
        })
        .catch(() => {
          if (active) setMessage('error')
        })
    }, 100)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [key])

  async function act(action: 'copy' | 'save' | 'open' | 'probe') {
    if (busy || (!preview && action !== 'probe')) return
    setBusy(true)
    setMessage(null)
    try {
      if (action === 'probe') {
        await rpcRequest('runUsbDiagnostic', undefined, 20000)
        refresh((value) => value + 1)
      } else if (preview) {
        if (action === 'copy') {
          await navigator.clipboard.writeText(preview.text)
          setMessage('copied')
        }
        if (action === 'save') {
          await rpcRequest('saveSupportReport', { json: preview.json })
          setMessage('saved')
        }
        if (action === 'open') await rpcRequest('openUrl', { url: supportUrl(preview.json) })
      }
    } catch {
      setMessage('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="kk-support-dialog"
      aria-labelledby="support-title"
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <Flex justify="space-between" align="center">
        <h2 id="support-title">{t('supportReport.title', { defaultValue: 'Get help' })}</h2>
        <Button size="sm" variant="ghost" onClick={close}>
          {t('close')}
        </Button>
      </Flex>
      <label htmlFor="support-note">
        {t('supportReport.happening', { defaultValue: "What's happening?" })}
      </label>
      {preview && (
        <Text fontSize="sm">
          {t('supportReport.state', { defaultValue: 'Device state' })} ·{' '}
          {context.headline ??
            (preview.json.state === 'ready'
              ? t('connected', { ns: 'nav', defaultValue: 'Connected' })
              : preview.json.deviceView ?? preview.json.state)}
        </Text>
      )}
      <textarea
        id="support-note"
        rows={2}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
      {blocked && (
        <p role="alert">
          {t('supportReport.words', { defaultValue: 'Remove recovery words before sharing.' })}
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={includeDeviceTag}
          onChange={(e) => setIncludeDeviceTag(e.target.checked)}
        />{' '}
        {t('supportReport.tag', { defaultValue: 'Include an ID that links your support requests' })}
      </label>
      <label>
        <input type="checkbox" checked={includeLabel} onChange={(e) => setIncludeLabel(e.target.checked)} />{' '}
        {t('supportReport.label', { defaultValue: 'Include my KeepKey’s name' })}
      </label>
      <p>
        {t('supportReport.privacy', {
          defaultValue:
            'Diagnostics exclude recovery words, PINs, passphrases, keys, addresses, balances, transactions, paired apps and raw logs. Check your note before sharing.',
        })}
      </p>
      <pre tabIndex={0} aria-label={t('supportReport.preview', { defaultValue: 'Report preview' })}>
        {preview?.text ?? ''}
      </pre>
      <Flex gap="2" wrap="wrap">
        <Button disabled={!preview || busy} onClick={() => act('copy')}>
          {t('supportReport.copy', { defaultValue: 'Copy report' })}
        </Button>
        <Button variant="outline" disabled={!preview || busy} onClick={() => act('save')}>
          {t('supportReport.save', { defaultValue: 'Save to Downloads' })}
        </Button>
        <Button variant="outline" disabled={!preview || busy} onClick={() => act('open')}>
          {t('supportReport.open', { defaultValue: 'Open support with report' })}
        </Button>
        {IS_WINDOWS && (
          <Button variant="outline" disabled={busy} onClick={() => act('probe')}>
            {t('supportReport.usb', { defaultValue: 'Run USB check' })}
          </Button>
        )}
      </Flex>
      <p role="status">
        {message === 'copied'
          ? t('copied')
          : message === 'saved'
          ? t('supportReport.saved', { defaultValue: 'Saved to Downloads' })
          : message === 'error'
          ? t('supportReport.error', { defaultValue: 'The action failed. Try again.' })
          : ''}
      </p>
    </dialog>
  )
}
