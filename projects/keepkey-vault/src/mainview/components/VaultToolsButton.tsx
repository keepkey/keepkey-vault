import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import { usePasswordManagerEnabled } from '../hooks/usePasswordManagerEnabled'
import { usePasskeysEnabled } from '../hooks/usePasskeysEnabled'
import { useUiTranslation } from '../i18n/ui'
import { Z } from '../lib/z-index'
import { Bip85VaultDialog } from './Bip85VaultDialog'
import { PasswordBankView } from './PasswordBankView'
import { PasskeysView } from './PasskeysView'
import { FileVaultView } from './FileVaultView'

/** One entry for password and seed tools; feature switches never add
 * another global navigation tab. */
import { inSupportDialog } from '../lib/support-dialog'

export function VaultToolsButton({ isEmulator, seedVaultAvailable, passwordsAvailable = true, passkeysAvailable = false, filesAvailable = false, trigger: renderTrigger }: {
  isEmulator?: boolean; seedVaultAvailable: boolean; passwordsAvailable?: boolean; passkeysAvailable?: boolean; filesAvailable?: boolean
  /** Draw your own way in. Called with null when this device has none of these tools. */
  trigger?: (tools: { label: string; open: () => void } | null) => ReactNode
}) {
  const uiText = useUiTranslation()
  const passwordFlag = usePasswordManagerEnabled()
  const passwords = passwordFlag && passwordsAvailable
  const [open, setOpen] = useState(false)
  const passkeys = usePasskeysEnabled() && passkeysAvailable
  const firstSection = passwords ? 'passwords' : passkeys ? 'passkeys' : seedVaultAvailable ? 'seeds' : 'files'
  const [section, setSection] = useState<'passwords' | 'passkeys' | 'seeds' | 'files'>(firstSection)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = () => { setOpen(false); trigger.current?.focus() }
  useEffect(() => {
    const available = { passwords, passkeys, seeds: seedVaultAvailable, files: filesAvailable }
    if (!available[section]) {
      if (available[firstSection]) setSection(firstSection)
      else setOpen(false)
    }
  }, [firstSection, passwords, passkeys, section, seedVaultAvailable, filesAvailable])
  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    // A completed operation can remove its focused button. Escape must still
    // close the panel when the browser has returned focus to the document.
    const escape = (event: KeyboardEvent) => {
      if (inSupportDialog(event)) return
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      setOpen(false); trigger.current?.focus()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [open])
  if (!seedVaultAvailable && !passwords && !passkeys && !filesAvailable) return renderTrigger ? <>{renderTrigger(null)}</> : null
  const label = filesAvailable ? uiText('Vault tools') : passwords || passkeys ? uiText('Passwords and seed vault') : uiText('BIP-85 Seed Vault')
  const show = () => { setSection(firstSection); setOpen(true) }
  return <>
    {renderTrigger ? renderTrigger({ label, open: show }) : <>
    {/* Room at the end of the dashboard so its last rows scroll clear of this
        button and the Activity pill under it, which overlap the centred column
        on narrower windows. */}
    <Box aria-hidden="true" flexShrink={0} h="112px" display={{ base: "block", xl: "none" }} />
    <Button ref={trigger} position="fixed" bottom="76px" right="28px" w="52px" h="52px" minW="52px" p="0"
      borderRadius="full" bg="rgba(var(--gold-rgb),0.22)" border="1.5px solid rgba(var(--gold-rgb),0.7)"
      boxShadow="0 0 16px rgba(var(--gold-rgb),0.25)" zIndex={10}
      _hover={{ bg: 'rgba(var(--gold-rgb),0.32)', borderColor: 'kk.gold' }}
      aria-label={label} title={label}
      onClick={show}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {/* Padlock by owner choice (11-14): it reads as "the vault". */}
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
    </Button>
    </>}
    {open && <>
      <Box position="fixed" inset="0" bg="blackAlpha.700" zIndex={Z.dialog} onClick={close} />
      <Box ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={uiText('Vault')}
        position="fixed" top="50%" left="50%" transform="translate(-50%, -50%)"
        w="760px" maxW="94vw" h="600px" maxH="88vh"
        bg="kk.bg" border="1px solid" borderColor="kk.border" borderRadius="xl" zIndex={Z.dialog + 1}
        display="flex" flexDirection="column" overflow="hidden"
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close() }
          if (event.key !== 'Tab') return
          const nodes = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]') || [])].filter(n => n.offsetParent !== null)
          const first = nodes[0], last = nodes[nodes.length - 1]
          if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first?.focus() }
        }}>
        <Flex px="5" py="3" align="center" justify="space-between" gap="3" borderBottom="1px solid" borderColor="kk.border">
          <Text fontSize="lg" fontWeight="600">{uiText('Vault')}</Text>
          <Button size="xs" variant="ghost" color="kk.textSecondary" aria-label={uiText('Close vault')} onClick={close}>×</Button>
        </Flex>
        <Flex as="nav" aria-label={uiText('Vault tools')} overflowX="auto" flexShrink={0} gap="2" px="5" py="3" borderBottom="1px solid" borderColor="kk.border">
          {passwords && <Button size="sm" color={section === 'passwords' ? 'kk.textPrimary' : 'kk.textSecondary'} variant={section === 'passwords' ? 'solid' : 'ghost'} aria-pressed={section === 'passwords'} onClick={() => setSection('passwords')}>{uiText('Passwords')}</Button>}
          {passkeys && <Button size="sm" color={section === 'passkeys' ? 'kk.textPrimary' : 'kk.textSecondary'} variant={section === 'passkeys' ? 'solid' : 'ghost'} aria-pressed={section === 'passkeys'} onClick={() => setSection('passkeys')}>{uiText('Passkeys')}</Button>}
          {seedVaultAvailable && <Button size="sm" color={section === 'seeds' ? 'kk.textPrimary' : 'kk.textSecondary'} variant={section === 'seeds' ? 'solid' : 'ghost'} aria-pressed={section === 'seeds'} onClick={() => setSection('seeds')}>{uiText('Seed vault (BIP-85)')}</Button>}
          {filesAvailable && <Button size="sm" color={section === 'files' ? 'kk.textPrimary' : 'kk.textSecondary'} variant={section === 'files' ? 'solid' : 'ghost'} aria-pressed={section === 'files'} onClick={() => setSection('files')}>{uiText('File vault')}</Button>}
        </Flex>
        <Box overflow="auto" minH="0">
          {section === 'passwords' && passwords && <PasswordBankView />}
          {section === 'passkeys' && passkeys && <PasskeysView />}
          {section === 'seeds' && seedVaultAvailable && <Bip85VaultDialog embedded isEmulator={isEmulator} onClose={close} />}
          {section === 'files' && filesAvailable && <FileVaultView />}
        </Box>
      </Box>
    </>}
  </>
}
