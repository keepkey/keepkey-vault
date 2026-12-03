import { Box, Button, Text } from '@chakra-ui/react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceStateInfo } from '../../shared/types'
import type { DeviceView } from '../../shared/device-view'
import type { VaultIdentity } from '../../shared/vault-identity'
import { IS_WINDOWS } from '../lib/platform'
import { DeviceStatusCard } from './device/DeviceStatusCard'
import { DeviceGrid } from './DeviceGrid'
import { SplashScreen } from './SplashScreen'
import { LinuxUdevWarning } from './LinuxUdevWarning'
import { WindowsUsbTroubleshooter } from './WindowsUsbTroubleshooter'
import { actionToneProps } from './ui/ActionButton'
import { NAV_HEIGHT } from '../layout'

interface Props {
  device: DeviceStateInfo
  view: DeviceView
  lockCard?: ReactNode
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

export function PreReadyScreen(p: Props) {
  const { t } = useTranslation()
  const unlock = p.view === 'locked' || p.view === 'passphrase'
  const retry = ['error', 'cant-open', 'not-answering', 'no-device', 'emulator-error'].includes(p.view)
  const showWallets = retry || unlock || p.view === 'pin-wait' || p.view === 'connecting'
  const wallets = showWallets && !p.enteringCredential && <DeviceGrid onOpenVault={p.onOpenVault} onViewPortfolio={p.onViewPortfolio}
    emulatorEnabled={p.emulatorEnabled} bitcoinOnly={p.bitcoinOnly} />
  if (p.lockCard && p.view !== 'passphrase') {
    return <Box as="main" className="kk-pin-stage" top={NAV_HEIGHT}>
      <div className="kk-pin-stage-content">{p.lockCard}{wallets}</div>
    </Box>
  }
  return <SplashScreen statusText="" variant="claimed" childrenReady isBitcoinOnly={p.bitcoinOnly}>
      {p.lockCard ?? <DeviceStatusCard device={p.device} view={p.view} onInstall={p.onInstall} actions={<>
        {unlock && p.showUnlockButton && <Box mt="3">
          <Button {...actionToneProps('primary')} size="sm" onClick={p.onUnlock}>{t('pin.unlock', { ns: 'device' })}</Button>
          {p.unlockError && <Text role="alert" mt="2" color="kk.error">{p.unlockError}</Text>}
        </Box>}
        {retry && <Button mt="3" size="sm" onClick={p.onRetry}>{t('retry', { ns: 'common' })}</Button>}
        {IS_WINDOWS && p.view === 'no-device' && <WindowsUsbTroubleshooter />}
        {p.view === 'linux-udev-blocked' && <LinuxUdevWarning />}
      </>} />}
      {wallets}
    </SplashScreen>
}
