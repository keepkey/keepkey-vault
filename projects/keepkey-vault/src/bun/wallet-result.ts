import { BTCInputScriptType } from '@keepkey/hdwallet-core'

/** Account keys use the standard xpub encoding for multisig. */
export function publicKeyScriptType(value?: string): BTCInputScriptType | undefined {
  if (!value) return undefined
  if (value === 'p2wsh' || value === 'p2sh-p2wsh') return BTCInputScriptType.SpendAddress
  const known = Object.values(BTCInputScriptType).find(type => type === value)
  if (!known) throw new Error('Unsupported public key script type')
  return known
}

/** Older adapters return an address object. Never persist a missing address as a string. */
export function deviceAddress(value: unknown): string {
  const address = value && typeof value === 'object' && 'address' in value ? value.address : value
  if (typeof address !== 'string' || !address.trim()) throw new Error('Device returned no address')
  return address
}
