import { BinaryWriter } from 'google-protobuf'
import { KeepKeyHDWallet, type Transport } from '@keepkey/hdwallet-keepkey'
import { MessageType } from '@keepkey/device-protocol/lib/messages_pb'
import { deviceOperationContext } from './device-operation'

export const NEAR_SWAP_ORDER = 1714

/** Already verified by the host against the intended payment and fresh order.
 * Omit a path for an external address. The device derives every supplied path. */
export interface NearSwapOrderProof {
  managerSignature: Uint8Array
  projection: Uint8Array
  payoutAddressN?: readonly number[]
  payoutScriptType?: number
  refundAddressN?: readonly number[]
  refundScriptType?: number
  signingMessage?: 1300 | 58
  assertCurrent?: () => void
  sent?: () => void
  signal?: AbortSignal
}

function writePath(writer: BinaryWriter, field: number, path: readonly number[] = [], script?: number) {
  if (!Array.isArray(path) || path.length > 8 || !Array.from(path).every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)
    || (script !== undefined && ![0, 3, 4, 5].includes(script))) {
    throw new Error('Invalid NEAR 1Click address path or script type')
  }
  if (path.length) writer.writePackedUint32(field, [...path])
  if (script !== undefined) writer.writeEnum(field + 1, script)
}

/** NearSwapOrder, protocol c5bf9706. The new wire message still uses version 1. */
export function encodeNearSwapOrder(proof: NearSwapOrderProof): Uint8Array {
  const { managerSignature, projection } = proof
  if (!(managerSignature instanceof Uint8Array) || managerSignature.length !== 64 ||
    !(projection instanceof Uint8Array) || !projection.length || projection.length > 1536) {
    throw new Error('Invalid NEAR 1Click order signature or projection')
  }
  const writer = new BinaryWriter()
  writer.writeUint32(1, 1)
  writer.writeBytes(2, managerSignature)
  writer.writeBytes(3, projection)
  writePath(writer, 4, proof.payoutAddressN, proof.payoutScriptType)
  writePath(writer, 6, proof.refundAddressN, proof.refundScriptType)
  return writer.getResultBuffer()
}

type CallOptions = { msgTimeout?: number; omitLock?: boolean; debugLink?: boolean; noWait?: boolean }
type WireMessage = { serializeBinary(): Uint8Array; toObject(): unknown }
type OrderTransport = {
  lockDuring<T>(fn: () => Promise<T>): Promise<T>
  call(type: number, message: WireMessage, options: CallOptions): Promise<any>
  readResponse?(debugLink: boolean): Promise<any>
}

/** Run exactly one signing exchange. The caller must use the supplied wallet.
 * A GetFeatures or metadata preload after 1714 discards the firmware's proof.
 * Reserve the real transport once. The SDK's inner lockDuring runs on a private
 * adapter, so neither a nested lock nor the shared contact hook can intervene. */
export async function withNearSwapOrder<T>(
  wallet: { transport: OrderTransport }, proof: NearSwapOrderProof,
  sign: (signer: KeepKeyHDWallet) => Promise<T>,
): Promise<T> {
  const transport = wallet?.transport
  const { signingMessage = 1300, assertCurrent, sent, signal } = proof
  if (!transport || typeof transport.call !== 'function' || typeof transport.lockDuring !== 'function'
    || (signingMessage !== 1300 && signingMessage !== 58)) throw new Error('NEAR 1Click signing unavailable')
  const bytes = encodeNearSwapOrder(proof)
  const check = () => {
    signal?.throwIfAborted()
    deviceOperationContext.getStore()?.assertCurrent()
    if (wallet.transport !== transport) throw new Error('KeepKey transport changed during NEAR 1Click review')
    assertCurrent?.()
  }
  check()
  return transport.lockDuring(async () => {
    check()
    let closed = false
    let signing = false
    let busy = false
    let pendingPczt = false
    const unexpected = (): never => {
      closed = true
      throw new Error('Unexpected device operation during NEAR 1Click signing')
    }
    const adapter = {
      lockDuring: async <R>(action: () => Promise<R>) => action(),
      async call(type: number, message: WireMessage, options: CallOptions = {}) {
        if (closed || busy || pendingPczt || options.noWait || options.debugLink) return unexpected()
        busy = true
        try {
          if (!signing) {
            if (type !== signingMessage) return unexpected()
            check()
            sent?.()
            const ack = await transport.call(NEAR_SWAP_ORDER, {
              serializeBinary: () => bytes, toObject: () => ({ version: 1 }),
            }, { msgTimeout: 65_000, omitLock: true })
            if (ack?.message_enum !== MessageType.MESSAGETYPE_SUCCESS) throw new Error('KeepKey did not accept the NEAR 1Click order')
            if (closed) return unexpected()
            check()
            signing = true
          } else if (!(signingMessage === 58 ? type === 60 : [1301, 1306, 1310].includes(type))) {
            return unexpected()
          }
          const reply = await transport.call(type, message, { ...options, omitLock: true })
          pendingPczt = signingMessage === 1300 && reply?.message_enum === MessageType.MESSAGETYPE_ZCASHTRANSPARENTSIGNED
          return reply
        } catch (error) {
          closed = true
          throw error
        } finally {
          busy = false
        }
      },
      // hdwallet reads ZcashSignedPCZT immediately after ZcashTransparentSigned.
      async readResponse(debugLink: boolean) {
        if (closed || busy || debugLink || !pendingPczt || !transport.readResponse) return unexpected()
        pendingPczt = false
        return transport.readResponse(false)
      },
    }
    try {
      const result = await sign(new KeepKeyHDWallet(adapter as Transport))
      if (closed || busy || !signing || pendingPczt) return unexpected()
      check()
      return result
    } finally {
      closed = true
    }
  })
}
