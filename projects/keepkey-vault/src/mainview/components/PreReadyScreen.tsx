import { useState, type ReactNode } from 'react'
import type { AppPhase } from '../../shared/app-phase'
import { connectView } from '../../shared/connect-flow'
import { useTranslation } from 'react-i18next'
import type { DeviceStateInfo } from '../../shared/types'
import type { DeviceView } from '../../shared/device-view'
import type { VaultIdentity } from '../../shared/vault-identity'
import { IS_WINDOWS } from '../lib/platform'
import { DeviceStatusCard } from './device/DeviceStatusCard'
import { DeviceGrid } from './DeviceGrid'
import { DeviceLockCard, type DeviceLockCardProps } from './device/DeviceLockCard'
import { ConnectHome } from './flow/ConnectFlow'
import { OledText } from './v3/DeviceScreens'
import { LinuxUdevWarning } from './LinuxUdevWarning'
import { WindowsUsbTroubleshooter } from './WindowsUsbTroubleshooter'

interface Props {
  device: DeviceStateInfo
  view: DeviceView
  phase: AppPhase
  unlocking: boolean
  lock?: DeviceLockCardProps
  passphrase?: ReactNode
  enteringCredential?: boolean
  bitcoinOnly: boolean
  emulatorEnabled: boolean
  showUnlockButton: boolean
  unlockError: string | null
  onUnlock: () => void
  onRetry: () => void
  onInstall: () => void
  onOpenVault: (vault: VaultIdentity) => void
  onViewPortfolio: (id: string, label: string) => void
}

/** The 1.7.7 connection dialog sits over the saved wallets. An active
 * credential prompt or device operation owns the screen until it finishes. */
export function PreReadyScreen(p: Props) {
  const { t } = useTranslation('device')
  const [closedFor, setClosedFor] = useState<DeviceView | null>(null)
  const { device, view } = p
  const step = view === 'connecting' ? 'connecting' : connectView({
    phase: p.phase, state: device.state, linuxUdevBlocked: device.linuxUdevPermissionDenied, wipePending: device.wipePending,
  })
  const active = p.enteringCredential || view === 'pin-wait' || view === 'wipe-pending' || !!device.wipePending ||
    view === 'flashing' || view === 'awaiting-replug-after-flash'
  // Dismissing one step must not suppress a later prompt, even on the same device.
  if (closedFor && (closedFor !== view || active)) setClosedFor(null)
  const closed = !active && closedFor === view
  const connection = step && !active ? {
    view: step, closed, onClose: () => setClosedFor(view), onOpen: () => setClosedFor(null),
    onRetry: p.onRetry, onUnlock: p.onUnlock, unlocking: p.unlocking,
    unlockError: p.unlockError, showUnlockButton: p.showUnlockButton, bitcoinOnly: p.bitcoinOnly,
    troubleshooter: view === 'linux-udev-blocked' ? <LinuxUdevWarning />
      : IS_WINDOWS && view === 'no-device' ? <WindowsUsbTroubleshooter /> : undefined,
    // The other bootloader verdicts already offer their own guarded setup path.
    onReinstallOfficial: view === 'bootloader-official' && device.updatePhase === 'idle' ? p.onInstall : undefined,
  } : undefined

  // Keep this owner mounted while a PIN transitions into wipe review. No wallet
  // controls are mounted behind a live credential or a pending device wipe.
  const inline = !connection || !!p.lock
  return <>
    {connection && <ConnectHome covered={!closed}>
      <DeviceGrid onOpenVault={p.onOpenVault} onViewPortfolio={p.onViewPortfolio}
        emulatorEnabled={p.emulatorEnabled} bitcoinOnly={p.bitcoinOnly} />
    </ConnectHome>}
    <main className={inline && !closed ? 'kk-pin-stage' : undefined}>
      <div className={inline && !closed ? 'kk-pin-stage-content' : undefined}>
        {p.passphrase ?? (p.lock ? <DeviceLockCard {...p.lock} connection={connection} />
          : connection ? <DeviceStatusCard device={device} view={view} connection={connection} onInstall={p.onInstall} />
          : <DeviceStatusCard device={device} view={view} onInstall={p.onInstall} flow={{
            testId: view, kicker: 'KeepKey', screen: <OledText kicker="KEEPKEY" />, screenLabel: 'KeepKey',
            status: { text: t('keepkeyDetected', { ns: 'nav' }), color: 'var(--gold)', pulse: true },
          }} />)}
      </div>
    </main>
  </>
}
