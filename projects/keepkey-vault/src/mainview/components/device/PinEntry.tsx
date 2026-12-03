import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import type { PinRequestType } from '../../../shared/types'
import { DOCS_LINKS, watch } from '../../../shared/docs-links'
import { useUiTranslation } from '../../i18n/ui'
import { DocsLink } from '../DocsLink'

type Props = {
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

function MatrixForm({ type, onSubmit, onCancel }: Props) {
  const { t } = useTranslation('device')
  const uiText = useUiTranslation()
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

  return <form ref={form} aria-label={t(pinTitles[type])} tabIndex={-1} onKeyDown={keyDown}
    onSubmit={event => { event.preventDefault(); submit() }} style={{ maxWidth: 340, marginInline: 'auto' }}>
    {type !== 'current' && <Text textAlign="center" color="kk.gold" fontSize="sm">{t('pin.setupStep', { step: type === 'new-first' ? 1 : 2 })}</Text>}
    <Text textAlign="center" fontSize="sm" color="kk.textSecondary" mt="2">{t(descriptions[type])}</Text>
    <Flex justify="center" gap="3" my="3">
      <DocsLink href={DOCS_LINKS.pinScrambled} label={t('pin.howPinWorks')} />
      <DocsLink href={watch('intro-more-forgot-pin')} label={uiText('Watch video')} />
    </Flex>
    <Box aria-hidden="true" borderWidth="1px" borderColor="var(--line-2)" borderRadius="md" py="2"
      textAlign="center" fontFamily="mono" fontSize="xl" letterSpacing="6px" color="kk.gold">{'•'.repeat(positionsEntered.length) || '\u00a0'}</Box>
    <Box display="grid" gridTemplateColumns="repeat(3, 1fr)" gap="2" my="3">
      {positions.map(position => <Button type="button" key={position} variant="outline" h="12" fontSize="xl"
        aria-label={t('pin.position', { position })} disabled={submitted || positionsEntered.length >= 9}
        onClick={() => enter(position)}>•</Button>)}
    </Box>
    <Flex justify="center" gap="2" wrap="wrap">
      <Button type="button" size="sm" variant="outline" disabled={!positionsEntered || submitted}
        onClick={backspace}>{t('pin.backspace')}</Button>
      <Button type="submit" size="sm" bg="kk.gold" color="black" disabled={!positionsEntered || submitted}>{type === 'current' ? t('pin.unlock') : t('confirm', { ns: 'common' })}</Button>
      {type === 'current' && <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{t('cancel', { ns: 'common' })}</Button>}
    </Flex>
  </form>
}
