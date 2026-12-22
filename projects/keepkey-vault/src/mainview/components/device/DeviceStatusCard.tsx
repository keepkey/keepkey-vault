import { useEffect, useState, type ReactNode } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import { useTranslation } from 'react-i18next'
import type { DeviceView } from '../../../shared/device-view'
import type { DeviceStateInfo } from '../../../shared/types'
import { DEVICE_UNRESPONSIVE_MESSAGE, UNLOCK_TIMEOUT_MESSAGE } from '../../../shared/device-messages'
import { usbConnectionErrorKind } from '../../../shared/usb-connection-error'
import { deviceErrorCode, deviceErrorCopy } from '../../lib/device-error-copy'
import { openSupportDialog } from '../../lib/support-dialog'
import { useUiTranslation } from '../../i18n/ui'
import { BootloaderModeView } from '../BootloaderModeView'
import { FlowFrame, type FlowFrameProps } from '../flow/FlowFrame'
import { ConnectDock, ConnectFlow, type ConnectFlowProps } from '../flow/ConnectFlow'
import './DeviceLockCard.css'

export type ConnectionDialog = Omit<ConnectFlowProps, 'title' | 'lede' | 'aside' | 'children' | 'errorStatus'> & {
  closed: boolean
  onOpen: () => void
}

type Props = {
  device: DeviceStateInfo
  view: DeviceView
  compact?: boolean
  heading?: string
  actions?: ReactNode
  onInstall?: () => void
  flow?: Omit<FlowFrameProps, 'title' | 'children' | 'aside' | 'embedded'>
  connection?: ConnectionDialog
}

function ElapsedWait({ start }: { start: number }) {
  const { t } = useTranslation('nav')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <Text>{t('status.elapsed', { defaultValue: 'Waiting for {{seconds}} s', seconds: Math.max(0, Math.floor((now - start) / 1000)) })}</Text>
}

export function DeviceStatusCard({ device: d, view, actions, compact, flow, connection, heading, onInstall }: Props) {
  const { t } = useTranslation('nav')
  const uiText = useUiTranslation()
  const nav = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const setup = (key: string, fallback: string) => t(key, { ns: 'setup', defaultValue: fallback })
  const unknown = nav('bootloaderMode.unknown', 'Unknown')
  const official = nav('bootloaderMode.official', 'Official')
  const unrecognised = nav('bootloaderMode.notRecognised', 'Not recognised')
  const verdict = (verified: boolean | undefined) => verified === true ? official : verified === false ? unrecognised : unknown
  const copy = deviceErrorCopy(d.error === DEVICE_UNRESPONSIVE_MESSAGE ? UNLOCK_TIMEOUT_MESSAGE : d.error, d.state === 'connected_unpaired')
  const bootloader = view === 'bootloader-official' ? 'official' : view === 'bootloader-empty' ? 'no-firmware'
    : view === 'bootloader-inhouse' ? 'in-house' : view === 'bootloader-unrecognised' || view === 'bootloader-unknown' ? 'unrecognised' : null

  function message(): [string, string?] {
    if (d.usbNeedsReplug && (d.state === 'connected_unpaired' || d.state === 'error') && view !== 'wipe-pending' && !d.wipePending && d.updatePhase === 'idle') {
      return [
        nav('deviceErrorNotResponding', 'Your KeepKey stopped responding'),
        nav('deviceErrorStuckUsbHint', 'If your KeepKey shows a PIN countdown, leave it plugged in until the countdown ends. Once the device is idle, unplug it and plug it back in.'),
      ]
    }
    switch (view) {
      case 'flashing': return [setup('bootloader.followDeviceTitle', 'Follow the instructions on your KeepKey'), setup('firmware.doNotDisconnect', 'Do not disconnect your device during the update')]
      case 'awaiting-replug-after-flash': return [nav('status.waitToReplug', 'Keep your KeepKey connected until its screen asks you to unplug it.'), nav('status.replugWhenAsked', 'When prompted, unplug it and plug it back in without holding the button.')]
      case 'linux-udev-blocked': return [uiText("KeepKey detected, but Linux is blocking access"),
        uiText("Your KeepKey is plugged in, but this user account doesn't have permission to talk to it. Linux requires a one-time udev rule to grant USB access to the device.")]
      case 'no-device': return connection
        ? [uiText("Plug in your KeepKey"), uiText("Use the USB cable that came with it. KeepKey Desktop finds it on its own.")]
        : [nav('searchingForKeepKey', 'Searching for KeepKey'), uiText("Plug in your KeepKey to sign live, or open a saved wallet in view-only mode.")]
      case 'connecting': return d.error
        ? [nav(copy.status, copy.statusDefault), nav(copy.hint, copy.hintDefault)]
        : [nav('keepkeyDetectedConnecting', 'KeepKey detected — connecting'), uiText("Keep it plugged in. This takes a few seconds.")]
      case 'cant-open': return [nav('deviceErrorCantOpen', "Can't open your KeepKey"), nav('deviceErrorCantOpenHint', copy.hintDefault)]
      case 'not-answering': case 'emulator-error': case 'error': return [nav(copy.status, copy.statusDefault), nav(copy.hint, copy.hintDefault)]
      case 'wipe-pending':
        return d.wipePending === 'replug' ? [nav('replugToWipe', 'Unplug your KeepKey and plug it back in to wipe it')]
          : d.wipePending === 'confirm' ? [nav('confirmWipeOnDevice', 'Confirm the wipe on your KeepKey'), nav('unplugToCancelWipe', 'Changed your mind? Unplug your KeepKey to cancel.')]
          : [nav(copy.status, copy.statusDefault), nav(copy.hint, copy.hintDefault)]
      case 'pin-wait': return [nav('status.waitForPin', 'Waiting for your KeepKey to ask for the PIN')]
      case 'locked': return [nav('unlockYourKeepKey', 'Unlock your KeepKey'), !connection ? undefined
        : d.pinUnlockPaused ? t('pin.stopWhileWaiting', { ns: 'device' }) : uiText("Enter your PIN using the scrambled grid on your KeepKey’s screen.")]
      case 'passphrase': return [nav('passphraseRequired', 'Passphrase required'), connection ? uiText("Your KeepKey uses a passphrase. Enter it to open this wallet.") : undefined]
      case 'bootloader-empty': return [nav('bootloaderMode.noFirmwareTitle', 'Your KeepKey has no firmware')]
      case 'bootloader-unknown': return [nav('bootloaderMode.unconfirmedTitle', "KeepKey Desktop can't confirm this firmware")]
      case 'bootloader-official': case 'bootloader-inhouse': case 'bootloader-unrecognised':
        return [nav('bootloaderMode.title', 'Your KeepKey is in update mode')]
      case 'firmware-update': return [setup('firmware.title', 'Firmware Update'), d.factoryFirmware
        ? setup('firmware.oobDescription', 'Your device has factory firmware. A critical update is required.')
        : setup('firmware.description', 'A firmware update is available for your device.')]
      case 'bitcoin-only-locked': return [setup('btcOnlyLock.reinstall', 'Reinstall Bitcoin-only firmware'), setup('btcOnlyLock.hidden', 'This KeepKey still holds its Bitcoin-only wallet.')]
      case 'not-set-up': return [d.erasedAfterPinFailure ? nav('status.erased', 'This KeepKey was erased after the PIN entry.') : setup('stepDescriptions.initChoose', 'Choose your setup method')]
      default: return view satisfies never
    }
  }

  const [statusTitle, hint] = message()
  const title = heading ?? statusTitle
  const help = <Button type="button" size="xs" variant="ghost" onClick={openSupportDialog}>{nav('status.help', 'Get help with this')}</Button>
  const flashing = view === 'flashing' || view === 'awaiting-replug-after-flash'
  function knownVersion(version?: string) {
    return !flashing && version && version !== '0.0.0' && !version.includes('undefined') ? version : undefined
  }
  function versionFact(version: string | undefined, badge: string) {
    if (flashing || (!version && badge === unknown)) return unknown
    return [version || unknown, badge].join(' · ')
  }
  const fwVersion = knownVersion(d.bootloaderMode ? d.installedFirmwareVersion : d.firmwareVersion)
  // Unrecognised installed hashes can only get a version from an earlier firmware-mode snapshot.
  const snapshotVersion = d.bootloaderMode && fwVersion && d.firmwareVerified === false && !d.firmwareRelease
  const firmware = snapshotVersion ? t('status.lastVersion', { defaultValue: 'Last seen: {{version}}', version: fwVersion }) : fwVersion
  if (compact) {
    const summary = [title, d.label, firmware, d.activeTransport?.toUpperCase()].filter(Boolean).join(' · ')
    return <Flex data-device-view={view} aria-label={title} px="5" align="center" justify="space-between" gap="2"><Text fontSize="sm" role="status">{summary}</Text>{help}</Flex>
  }
  const fwVerdict = d.firmwareVerified !== true && d.firmwareRelease ? nav('bootloaderMode.developerBuild', 'Developer build') : verdict(d.firmwareVerified)
  const cachedLabel = !d.label && d.lastFirmwareModeIdentity?.label
  const label = d.label || (cachedLabel ? t('status.lastSeen', { defaultValue: 'Last connected as {{name}}', name: cachedLabel }) : unknown)
  const lock = d.state === 'needs_pin' || d.state === 'needs_passphrase' ? uiText("Locked") : d.state === 'ready' ? uiText("Unlocked") : unknown
  const facts = [
    [t('label', { ns: 'settings', defaultValue: 'Label' }), label],
    [nav('bootloaderMode.firmware', 'Firmware'), versionFact(firmware, fwVerdict)],
    [nav('bootloaderMode.bootloader', 'Bootloader'), versionFact(knownVersion(d.bootloaderVersion), verdict(d.bootloaderVerified))],
    [uiText("Connection"), d.activeTransport?.toUpperCase() || unknown],
    [uiText("Lock"), lock],
  ]
  const details = (
    <div className={flow || connection ? 'kk-device-info' : undefined}>
      <details open={bootloader ? true : undefined}>
        <summary style={{ cursor: 'pointer' }}>{uiText("Details")}</summary>
        <Box as="dl" display="grid" gridTemplateColumns="minmax(0, max-content) minmax(0, 1fr)" overflowWrap="anywhere" columnGap="4" rowGap="1" mt="2">
          {facts.map(([name, value]) => <div key={name} style={{ display: 'contents' }}><dt>{name}</dt><dd>{value}</dd></div>)}
        </Box>
        {d.error && <Text fontSize="xs" overflowWrap="anywhere">{t('deviceErrorDetail', { defaultValue: 'Error code: {{code}}', code:
          d.error === DEVICE_UNRESPONSIVE_MESSAGE ? 'DEVICE_UNRESPONSIVE' : usbConnectionErrorKind(d.error) + ' · ' + deviceErrorCode(d.error) })}</Text>}
        {d.connectionRetries !== undefined && <Text fontSize="xs">{t('status.retries', { defaultValue: 'Connection attempts: {{count}}', count: d.connectionRetries })}</Text>}
      </details>
      <Box mt={flow || connection ? 0 : "2"}>{help}</Box>
    </div>
  )
  const content = <>
    {view === 'pin-wait' && !heading && d.unlockRequestedAt !== undefined && <ElapsedWait start={d.unlockRequestedAt} />}
    {(d.usbDeviceCount ?? 0) > 1 && <Text mt="2" fontSize="sm">{nav('status.multiple', 'More than one KeepKey is connected.')}</Text>}
    {actions}
  </>

  if (connection) {
    const { closed, onOpen, ...dialog } = connection
    if (closed) return <ConnectDock view={dialog.view} errorStatus={title} onOpen={onOpen} />
    const frame = (heading: string, body?: ReactNode) => (
      <section data-device-view={view} aria-label={heading}>
        <ConnectFlow {...dialog} title={heading} lede={bootloader ? undefined : hint} errorStatus={title} aside={details}>
          {body}
          {content}
        </ConnectFlow>
      </section>
    )
    return bootloader && onInstall
      ? <BootloaderModeView embedded view={bootloader} device={d} onInstall={onInstall} frame={frame} />
      : frame(title)
  }
  if (flow) {
    return <section className="kk-device-flow" data-device-view={view} aria-label={title}>
      <FlowFrame {...flow} embedded title={title} lede={flow.lede ?? hint} aside={details}>
        {content}
      </FlowFrame>
    </section>
  }
  return (
    <Box as="section" data-device-view={view} aria-label={title} w="100%"
      borderWidth="1px" borderColor="var(--line-2)" borderRadius="lg" bg="var(--ink-1)" maxW="640px" p="5" mb="4">
      {bootloader && onInstall ? <BootloaderModeView embedded view={bootloader} device={d} onInstall={onInstall} /> : <>
        <Text as="h2" fontWeight="600" fontSize="lg" role="status">{title}</Text>
        {hint && <Text mt="2" fontSize="sm" color="var(--text-1)">{hint}</Text>}
      </>}
      {content}
      <Box mt="3" fontSize="sm">{details}</Box>
    </Box>
  )
}
