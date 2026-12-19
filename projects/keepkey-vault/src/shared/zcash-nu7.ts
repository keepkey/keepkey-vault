import { versionCompare } from './firmware-versions'

export const ZCASH_NU7_BRANCH_ID = 0x77190ad9
export const ZCASH_NU7_ACTIVATION_HEIGHT = 3_543_405
// ZIP 280 retains v6 and changes the branch committed by the header and signatures.
export const ZCASH_NU8_BRANCH_ID = 0x42e13092
export const ZCASH_NU8_ACTIVATION_HEIGHT = 3_685_000
export const ZCASH_NU7_MIN_FIRMWARE = '7.17.0'
export const ZCASH_V6_VERSION_GROUP_ID = 0xd884b698
export const ZCASH_NU7_UNSUPPORTED_MESSAGE = 'Your KeepKey needs firmware 7.17 or later to send Zcash.'

/** Mainnet inclusion heights, newest first. A null height is only a draft
 * estimate. Signing must check the sidecar's live target height. */
const ZCASH_BRANCH_IDS = [
  { activationHeight: ZCASH_NU8_ACTIVATION_HEIGHT, branchId: ZCASH_NU8_BRANCH_ID },
  { activationHeight: ZCASH_NU7_ACTIVATION_HEIGHT, branchId: ZCASH_NU7_BRANCH_ID },
  { activationHeight: 3_428_143, branchId: 0x37a5165b }, // NU6.3 Ironwood
  { activationHeight: 3_364_600, branchId: 0x5437f330 }, // NU6.2
  { activationHeight: 3_146_400, branchId: 0x4dec4df0 }, // NU6.1
  { activationHeight: 2_726_400, branchId: 0xc8e71055 }, // NU6
  { activationHeight: 1_687_104, branchId: 0xc2d6d0b4 }, // NU5
]

export function zcashBranchId(targetHeight: number | null): number {
  if (targetHeight === null) return ZCASH_BRANCH_IDS[0].branchId
  const upgrade = ZCASH_BRANCH_IDS.find(u => targetHeight >= u.activationHeight)
  if (!Number.isSafeInteger(targetHeight) || targetHeight > 0xffffffff || !upgrade) throw new Error('Invalid Zcash mainnet target height')
  return upgrade.branchId
}

export function zcashNu7SupportError(firmwareVersion: string | undefined, sidecarAvailable = true, admittedAlphaWallet = false): string | undefined {
  if (!admittedAlphaWallet) return ZCASH_NU7_UNSUPPORTED_MESSAGE
  if (!firmwareVersion || !/^v?\d+\.\d+\.\d+$/.test(firmwareVersion)
    || versionCompare(firmwareVersion.replace(/^v/, ''), ZCASH_NU7_MIN_FIRMWARE) < 0) {
    return ZCASH_NU7_UNSUPPORTED_MESSAGE
  }
  if (!sidecarAvailable) return 'This KeepKey Desktop build does not include the Zcash NU8 transaction builder. Update KeepKey Desktop before sending ZEC.'
  return undefined
}

export function assertZcashNu7Support(firmwareVersion: string | undefined, sidecarAvailable = true, admittedAlphaWallet = false): void {
  const error = zcashNu7SupportError(firmwareVersion, sidecarAvailable, admittedAlphaWallet)
  if (error) throw new Error(error)
}
