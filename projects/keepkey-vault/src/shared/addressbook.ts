import type { AddressBookEntry } from './types'

/** Firmware capability for certifying non-EVM contacts. */
export const ALL_CHAIN_CONTACT_CAPABILITY = 32

/** Apply the same device scope to the displayed directory and its certification review. */
export function contactsForFirmware<T extends Pick<AddressBookEntry, 'chainId'>>(rows: T[], bitcoinOnly: boolean): T[] {
  return bitcoinOnly ? rows.filter(row => row.chainId === 'bitcoin') : rows
}
