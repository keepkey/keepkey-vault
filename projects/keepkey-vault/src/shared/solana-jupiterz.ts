/**
 * JupiterZ Order Engine (not the Jupiter v6 router). This is a local reading
 * of two fixed wire layouts, never evidence that a device verified a trade.
 * Keep in sync with solana_jupiter.c at 0ea746ac7 and the companion client.
 * Both applications check their own original bytes, including all account
 * roles and the full Fill suffix. No RPC, label, schema or lookup is trusted.
 */
import { ed25519 } from '@noble/curves/ed25519'
import { sha256 } from '@noble/hashes/sha256'
import { base58, hex } from '@scure/base'

export const ORDER_ENGINE = '61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH'
export const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const SYSTEM = '11111111111111111111111111111111'
const BUDGET = 'ComputeBudget111111111111111111111111111111'
const WSOL = 'So11111111111111111111111111111111111111112'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress')
const TEMP_WRAPPED = new TextEncoder().encode('temporary-wsol-token-account')
const FILL = [0xa8, 0x60, 0xb7, 0xa3, 0x5c, 0x0a, 0x28, 0xa0]
const SOL_IN = [1, 0, 9, 4, 2, 3, 7, 8, 11, 8, 5]
const SOL_OUT = [1, 0, 3, 5, 10, 4, 11, 9, 8, 9, 6, 2]
const U64_MAX = (1n << 64n) - 1n

export interface JupiterZOrder {
  messageSha256: string
  maker: string
  taker: string
  takerUsdc: string
  makerSigned: boolean
  payAsset: 'SOL' | 'USDC'
  receiveAsset: 'SOL' | 'USDC'
  payBaseUnits: string
  receiveBaseUnits: string
  pay: string
  receive: string
  expiresAt: number // UTC milliseconds
  feeLamports: string
  priorityLamports: string
}

function deriveAddress(program: string, ...seeds: Uint8Array[]): string {
  const hash = sha256.create()
  for (const seed of seeds) hash.update(seed)
  const key = base58.decode(program)
  for (let bump = 255; bump >= 0; --bump) {
    const digest = hash.clone().update(Uint8Array.of(bump)).update(key).update(PDA_MARKER).digest()
    try { ed25519.ExtendedPoint.fromHex(digest) } catch { return base58.encode(digest) }
  }
  throw new Error('Could not derive Solana account')
}

function amount(units: bigint, asset: 'SOL' | 'USDC'): string {
  const decimals = asset === 'SOL' ? 9 : 6
  const digits = units.toString().padStart(decimals + 1, '0')
  const fractional = digits.slice(-decimals).replace(/0+$/, '')
  return digits.slice(0, -decimals) + (fractional ? '.' + fractional : '') + ' ' + asset
}

/** Only legacy SPL, two writable signers, 12 distinct static keys, no ALTs.
 * Validate every length and index, including the optional ATA creation.
 * A different layout stays on normal expanded review. */
export function readJupiterZOrder(wire: Uint8Array): JupiterZOrder | undefined {
  const paySol = wire.length === 633
  if ((!paySol && wire.length !== 624) || wire[0] !== 2) return
  const message = wire.subarray(129)
  const data = new DataView(message.buffer, message.byteOffset, message.length)
  const roStart = paySol ? 5 : 6
  let offset = 0
  function take(...bytes: number[]) {
    return bytes.every(byte => message[offset++] === byte)
  }
  if (!take(0x80, 2, 0, 12 - roStart, 12)) return
  const keys = Array.from({ length: 12 }, () => {
    const key = message.subarray(offset, offset + 32)
    offset += 32
    return key
  })
  const addresses = keys.map(key => base58.encode(key))
  if (new Set(addresses).size !== 12 || addresses[11] !== SOLANA_USDC ||
      (paySol && addresses[10] !== ATA) ||
      ![SYSTEM, BUDGET, WSOL, TOKEN, ORDER_ENGINE].every((id, i) => id === addresses[roStart + i])) return
  offset += 32 // The original recent blockhash is in the signed message.
  const budget = roStart + 1
  if (!take(paySol ? 4 : 3, budget, 0, 9, 3)) return
  const price = data.getBigUint64(offset, true)
  offset += 8
  if (!take(budget, 0, 5, 2)) return
  const limit = data.getUint32(offset, true)
  offset += 4
  if (!price || !limit || limit > 1_400_000) return
  const priority = (price * BigInt(limit) + 999_999n) / 1_000_000n
  const networkFee = 10_000n + priority
  if (networkFee > U64_MAX) return
  if (paySol && !take(10, 6, 1, 2, 1, 11, 5, 8, 1, 1)) return
  const metas = paySol ? SOL_IN : SOL_OUT
  if (!take(roStart + 4, metas.length, ...metas, 37, ...FILL)) return
  const pay = data.getBigUint64(offset, true)
  const receive = data.getBigUint64(offset + 8, true)
  const expiry = data.getBigInt64(offset + 16, true)
  offset += 24
  // Exactly the five-byte 5 bps, exact-input extension and zero lookup tables.
  // Amounts are already encoded in Fill. Never subtract the fee again.
  if (!take(5, 0, 0, 0, 0, 0) || offset !== message.length ||
      !pay || !receive || expiry < 946684800n || expiry >= 4102444800n) return
  const [maker, taker] = addresses
  const token = keys[roStart + 3]
  const takerUsdc = addresses[paySol ? 2 : 3]
  if (takerUsdc !== deriveAddress(ATA, keys[1], token, keys[11]) ||
      addresses[paySol ? 3 : 5] !== deriveAddress(ATA, keys[0], token, keys[11]) ||
      addresses[4] !== deriveAddress(ATA, keys[0], token, keys[roStart + 2]) ||
      (!paySol && addresses[2] !== deriveAddress(ORDER_ENGINE, TEMP_WRAPPED, keys[0]))) return
  const payAsset = paySol ? 'SOL' : 'USDC'
  const receiveAsset = paySol ? 'USDC' : 'SOL'
  return {
    messageSha256: hex.encode(sha256(message)), maker, taker, takerUsdc,
    makerSigned: wire.subarray(1, 65).some(b => b !== 0),
    payAsset, receiveAsset, payBaseUnits: pay.toString(), receiveBaseUnits: receive.toString(),
    pay: amount(pay, payAsset), receive: amount(receive, receiveAsset),
    expiresAt: Number(expiry) * 1000, feeLamports: networkFee.toString(), priorityLamports: priority.toString(),
  }
}

export function checkOrderDeadline(order: JupiterZOrder, now = Date.now()) {
  if (!Number.isSafeInteger(now) || now >= order.expiresAt) {
    throw new Error('JupiterZ order expired. Request a new quote and review it again.')
  }
}

export function verifySolanaSignature(signature: Uint8Array, message: Uint8Array, key: Uint8Array) {
  try {
    return signature.length === 64 && !ed25519.ExtendedPoint.fromHex(key).isSmallOrder() &&
      ed25519.verify(signature, message, key, { zip215: false })
  } catch { return false }
}

/** Validate the local order at a boundary that knows the selected wallet.
 * A sign-only request can leave the maker slot blank. A submitter cannot. */
export function checkJupiterZRequest(
  wire: Uint8Array, order: JupiterZOrder, owner: string, path: number[], submit: boolean,
) {
  checkOrderDeadline(order)
  if (owner !== order.taker || !Array.isArray(path) || (path.length !== 3 && path.length !== 4) ||
      path[0] !== 0x8000002c || path[1] !== 0x800001f5 ||
      !path.every(n => Number.isInteger(n) && n >= 0x80000000 && n <= 0xffffffff)) {
    throw new Error('Select the Solana account named as taker in this JupiterZ order.')
  }
  if (wire.subarray(65, 129).some(b => b !== 0)) throw new Error('The taker signature slot is already filled.')
  if (order.makerSigned && !verifySolanaSignature(wire.subarray(1, 65), wire.subarray(129), base58.decode(order.maker))) {
    throw new Error('Invalid maker signature for this JupiterZ order.')
  }
  if (submit && !order.makerSigned) throw new Error('Missing maker signature. JupiterZ must complete this order before submission.')
}

export function orderSetup(order: JupiterZOrder) {
  return order.payAsset === 'SOL'
    ? 'You may also pay SOL rent if your USDC account needs to be created.'
    : 'The maker unwraps its wrapped SOL to pay you in native SOL.'
}
