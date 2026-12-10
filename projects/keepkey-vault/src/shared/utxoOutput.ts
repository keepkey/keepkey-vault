// These are the four output encodings used by KeepKey hdwallet's btcSignTx.
// Only admit shapes that describe exactly one of them.
type OutputKind = 'payment' | 'memo' | 'change' | 'transfer'
type Classification = { kind: OutputKind } | { kind: 'invalid'; error: string }

export function classifyUtxoOutput(output: Record<string, unknown>): Classification {
  const { address, addressType, isChange, addressNList, opReturnData } = output
  if (isChange != null && typeof isChange !== 'boolean')
    return { kind: 'invalid', error: 'isChange must be a boolean' }
  if (addressType != null && addressType !== 'spend' && addressType !== 'change' && addressType !== 'transfer')
    return { kind: 'invalid', error: 'Unsupported output addressType' }
  if (output.address_n != null)
    return { kind: 'invalid', error: 'Use addressNList for a device-derived output' }
  if (isChange === true || addressType === 'transfer') {
    if (address != null || opReturnData != null || !Array.isArray(addressNList) || !addressNList.length)
      return { kind: 'invalid', error: 'A device-derived output requires a path and cannot specify an address or memo' }
    if (isChange === true && addressType != null && addressType !== 'change')
      return { kind: 'invalid', error: 'isChange conflicts with addressType' }
    return { kind: isChange === true ? 'change' : 'transfer' }
  }
  if (addressNList != null || addressType === 'change' || output.multisig != null)
    return { kind: 'invalid', error: 'Only a device-derived output can specify a path, change or multisig' }
  if (opReturnData != null) {
    if (typeof opReturnData !== 'string' || address != null)
      return { kind: 'invalid', error: 'A memo requires encoded data and cannot specify a payment address' }
    return { kind: 'memo' }
  }
  if (typeof address !== 'string' || !address.trim() || address !== address.trim())
    return { kind: 'invalid', error: 'A payment requires a destination address' }
  return { kind: 'payment' }
}
