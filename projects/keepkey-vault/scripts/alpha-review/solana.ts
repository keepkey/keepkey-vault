import bs58 from 'bs58'
import { deriveAssociatedTokenAddress } from '../../src/bun/solana-x402'
import { parseSolanaMessage, parseSolanaTx, solanaMessageSlice } from '../../src/bun/solana-tx'
import { readJupiterZOrder } from '../../src/shared/solana-jupiterz'

/** In-memory parser probes only. Never return wire transactions, copy a
 * signature into the fixture, or alter a user's replay bytes. A multisig
 * with ambiguous signer roles probes each empty slot independently. */
export function solanaProbeMessages(wire: Uint8Array, fixtureKey: Uint8Array) {
  if (fixtureKey.length !== 32) throw new Error('Invalid test key')
  const parsed = parseSolanaTx(wire)
  const order = readJupiterZOrder(wire)
  const message = solanaMessageSlice(wire, parsed)
  const decoded = parseSolanaMessage(message)
  if (parsed.sigCount !== decoded.header.numRequiredSignatures ||
      parsed.sigCount > decoded.staticAccounts.length || parsed.sigCount < 1) throw new Error('Invalid signer list')
  const slots = order ? [1] : Array.from({ length: parsed.sigCount }, (_, i) => i).filter(i =>
    !wire.subarray(parsed.sigStart + i * 64, parsed.sigStart + i * 64 + 64).some(b => b !== 0))
  const probes: Uint8Array[] = []
  for (const slot of slots) {
    const copy = Uint8Array.from(message)
    const replace = (index: number, key: Uint8Array) => {
      const account = decoded.staticAccounts[index]
      const start = account.byteOffset - message.byteOffset
      if (message.buffer !== account.buffer || start < 0 || start + 32 > copy.length) throw new Error('Invalid account offset')
      copy.set(key, start)
    }
    replace(slot, fixtureKey)
    if (order) {
      replace(order.payAsset === 'SOL' ? 2 : 3, deriveAssociatedTokenAddress(fixtureKey, decoded.staticAccounts[11]))
      const test = new Uint8Array(parsed.messageStart + copy.length)
      test[0] = 2
      test.set(copy, parsed.messageStart)
      const rebound = readJupiterZOrder(test)
      if (!rebound || rebound.taker !== bs58.encode(fixtureKey) || rebound.maker !== order.maker ||
          rebound.payBaseUnits !== order.payBaseUnits || rebound.receiveBaseUnits !== order.receiveBaseUnits) {
        throw new Error('JupiterZ role check failed')
      }
    }
    probes.push(copy)
  }
  return { probes, order: order?.payAsset }
}
