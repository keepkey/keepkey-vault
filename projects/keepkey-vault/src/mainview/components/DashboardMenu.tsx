import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Box, Text } from '@chakra-ui/react'
import { useUiTranslation } from '../i18n/ui'
import { Z } from '../lib/z-index'

export interface DashboardMenuItem { id: string; label: string; hint: string; onSelect: () => void }

/** Everything on the dashboard that is a tool, not a balance, behind one button. */
export function DashboardMenu({ items }: { items: DashboardMenuItem[] }) {
  const uiText = useUiTranslation()
  const [open, setOpen] = useState(false)
  const id = useId()
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); trigger.current?.focus() }
  useEffect(() => {
    if (!open) return
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    const outside = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', outside)
    return () => window.removeEventListener('mousedown', outside)
  }, [open])
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return close() }
    if (event.key === 'Tab') return setOpen(false)
    const nodes = [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const at = nodes.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: nodes.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    nodes[(next + nodes.length) % nodes.length]?.focus()
  }
  if (!items.length) return null
  return <Box ref={wrap} position="relative" onKeyDown={onKeyDown}>
    <Box as="button" ref={trigger} display="flex" alignItems="center" gap="1.5" h="28px" px="3" borderRadius="full"
      fontSize="11px" fontWeight="600" color={open ? 'var(--text-0)' : 'var(--text-1)'} bg={open ? 'var(--ink-3)' : 'transparent'}
      border="1px solid var(--line)" cursor="pointer" transition="background .15s, color .15s" _hover={{ color: 'var(--text-0)', bg: 'var(--ink-2)' }}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      {uiText('Tools')}
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </Box>
    {open && <Box id={id} role="menu" aria-label={uiText('Tools')} position="absolute" top="calc(100% + 6px)" right="0" w="280px" p="1"
      bg="var(--ink-1)" border="1px solid var(--line-2)" borderRadius="12px" boxShadow="var(--shadow-2)" zIndex={Z.nav + 1}>
      {items.map(item => <Box key={item.id} as="button" role="menuitem" tabIndex={-1} display="block" w="100%" px="3" py="2.5"
        borderRadius="8px" textAlign="left" cursor="pointer" outline="none" _hover={{ bg: 'var(--ink-2)' }} _focus={{ bg: 'var(--ink-3)' }}
        onClick={() => { close(); item.onSelect() }}>
        <Text fontSize="13px" fontWeight="600" color="var(--text-0)" lineHeight="1.3">{item.label}</Text>
        <Text fontSize="11px" color="var(--text-2)" lineHeight="1.4" mt="0.5">{item.hint}</Text>
      </Box>)}
    </Box>}
  </Box>
}
