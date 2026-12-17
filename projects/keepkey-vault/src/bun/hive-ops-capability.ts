import { firmwareSupportsHiveOperations } from '../shared/firmware-versions'
import type { HiveOpsCapability } from '../shared/magi-config'

/** Never issue a signing command as a discovery probe. */
export function getHiveOpsCapability(state: {
  state?: string; firmwareVersion?: string; bootloaderMode?: boolean
}, wallet: any): HiveOpsCapability {
  if (!wallet || state.state !== 'ready' || state.bootloaderMode || !state.firmwareVersion) return 'unknown'
  return firmwareSupportsHiveOperations(state.firmwareVersion) &&
    typeof wallet.hiveSignOperations === 'function' ? 'supported' : 'unsupported'
}
