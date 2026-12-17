import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import type { PinRequestType } from '../../../shared/types'
import { DOCS_LINKS, watch } from '../../../shared/docs-links'
import { useUiTranslation } from '../../i18n/ui'
import { DocsLink } from '../DocsLink'
import { rpcRequest } from '../../lib/rpc'
import './PinEntry.css'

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

  return <form ref={form} className="kk-pin-form" aria-label={t(pinTitles[type])} tabIndex={-1} onKeyDown={keyDown}
    onSubmit={event => { event.preventDefault(); submit() }}>
    {type !== 'current' && <Flex justify="center" mb="3">
      <Text fontSize="xs" fontWeight="700" letterSpacing="0.08em" textTransform="uppercase"
        color="kk.gold" border="1px solid" borderColor="rgba(233,196,106,0.45)" borderRadius="full" px="3" py="1">
        {t('pin.setupStep', { step: type === 'new-first' ? 1 : 2 })}
      </Text>
    </Flex>}
    <Text textAlign="center" fontSize="sm" color="kk.textSecondary" mb="2">{t(descriptions[type])}</Text>
    <Flex justify="center" align="center" gap="3" mb="5">
      <button type="button" className="kk-pin-guide"
        onClick={() => rpcRequest('openUrl', { url: DOCS_LINKS.pinScrambled }).catch(() => {})}>{t('pin.howPinWorks')}</button>
      <DocsLink href={watch('intro-more-forgot-pin')} label={uiText('Watch video')} />
    </Flex>
    <Box aria-hidden="true" bg="transparent" border="1px solid" borderRadius="12px"
      borderColor={positionsEntered ? 'kk.gold' : 'rgba(255,255,255,0.10)'} px="3" py="2" mb="5" minH="48px"
      textAlign="center" fontFamily="mono" fontSize="2xl" letterSpacing="8px" color="kk.gold" transition="border-color 0.2s ease">
      {positionsEntered.length ? Array.from({ length: positionsEntered.length }, (_, i) =>
        <span className="kk-pin-mask-dot" key={i} style={{ animationDelay: `${i * 0.03}s` }}>•</span>) : '\u00a0'}
    </Box>
    <Box display="grid" gridTemplateColumns="repeat(3, minmax(0, 1fr))" maxW="324px" mx="auto" gap="3" mb="5">
      {positions.map(position => <Button type="button" key={position} w="100%" minW="0" h="clamp(52px, calc(16vh - 57px), 72px)" fontSize="xl" fontWeight="bold"
        color="kk.textPrimary" bg="rgba(255,255,255,0.03)" border="1px solid rgba(255,255,255,0.10)" borderRadius="16px"
        transition="all 0.15s ease" css={{ backdropFilter: 'blur(12px) saturate(140%)' }}
        _hover={{ borderColor: 'rgba(233,196,106,0.6)', bg: 'rgba(233,196,106,0.08)', transform: 'scale(1.05)' }}
        _active={{ bg: 'kk.gold', borderColor: 'kk.gold', color: 'black', transform: 'scale(0.95)' }}
        aria-label={t('pin.position', { position })} disabled={submitted || positionsEntered.length >= 9}
        onClick={() => enter(position)}>•</Button>)}
    </Box>
    <Flex justify="center" gap="3">
      <Button type="button" size="md" flex={1} borderRadius="12px" bg="rgba(255,255,255,0.03)"
        border="1px solid rgba(255,255,255,0.10)" color="kk.textSecondary" transition="all 0.15s ease"
        css={{ backdropFilter: 'blur(12px) saturate(140%)' }}
        _hover={{ borderColor: 'rgba(233,196,106,0.6)', color: 'kk.textPrimary', bg: 'rgba(233,196,106,0.06)' }}
        _active={{ transform: 'scale(0.97)' }} disabled={!positionsEntered || submitted}
        onClick={backspace}>{t('pin.backspace')}</Button>
      <Button type="submit" size="md" flex={1} borderRadius="12px" bg="kk.gold" color="black" fontWeight="semibold"
        transition="all 0.15s ease" _hover={{ bg: 'kk.goldHover', transform: 'scale(1.02)', boxShadow: '0 0 24px -4px rgba(233,196,106,0.5)' }}
        _active={{ transform: 'scale(0.97)' }} disabled={!positionsEntered || submitted}>
        {type === 'current' ? t('pin.unlock') : t('confirm', { ns: 'common' })}
      </Button>
    </Flex>
    {type === 'current' && <Button type="button" size="sm" variant="ghost" w="100%" mt="3" color="kk.textMuted"
      transition="color 0.15s ease" _hover={{ color: 'kk.error' }} onClick={onCancel}>{t('cancel', { ns: 'common' })}</Button>}
  </form>
}
