/**
 * EVM operations. Built-in chains pass a CAIP-2 network ID and use Pioneer.
 * Only explicitly configured custom chains pass a direct RPC URL.
 */
import { matchesEvmReceipt } from './evm-confirmation-watch'
import { pioneerEvmRpc, pioneerTokenMetadata } from './pioneer-evm'

/** Arbitrum One sequencer RPC — used for gas estimates and broadcast (Pioneer's
 * Arbitrum broadcaster reported success on rejected txs). */
export const ARBITRUM_ONE_RPC = 'https://arb1.arbitrum.io/rpc'
export const isPioneerEvmSource = (source: string): boolean => source.startsWith('eip155:')

export async function ethCall(rpcUrl: string, to: string, data: string): Promise<string> {
  return (await ethRpc(rpcUrl, 'eth_call', [{ to, data }, 'latest'])) || '0x'
}

export async function ethGetCode(rpcUrl: string, address: string): Promise<string> {
  return (await ethRpc(rpcUrl, 'eth_getCode', [address, 'latest'])) || '0x'
}

/** Deployed contract code. An EIP-7702 delegation (0xef0100 + address) is still a user's wallet. */
export function hasContractCode(code: string): boolean {
  const hex = String(code || '').toLowerCase()
  if (!/^0x[0-9a-f]*$/.test(hex) || /^0x0*$/.test(hex)) return false
  return !/^0xef0100[0-9a-f]{40}$/.test(hex)
}

export async function ethRpc(rpcUrl: string, method: string, params: any[]): Promise<any> {
  if (isPioneerEvmSource(rpcUrl)) {
    const { getPioneer } = await import('./pioneer')
    try {
      return await pioneerEvmRpc(await getPioneer(), rpcUrl, method, params)
    } catch (error: any) {
      throw new Error(`Pioneer ${method} (${rpcUrl}): ${error?.message || error}`)
    }
  }
  const resp = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const json = await resp.json() as { result?: any; error?: { message: string } }
  if (json.error) throw new Error(json.error.message)
  return json.result
}

function decodeString(hex: string): string {
  if (!hex || hex === '0x' || hex.length < 130) return ''
  // ABI-encoded string: offset (32 bytes) + length (32 bytes) + data
  const stripped = hex.startsWith('0x') ? hex.slice(2) : hex
  const lenHex = stripped.slice(64, 128)
  const len = parseInt(lenHex, 16)
  if (isNaN(len) || len === 0 || len > 256) return ''
  const dataHex = stripped.slice(128, 128 + len * 2)
  // Decode UTF-8 from hex
  const bytes = new Uint8Array(dataHex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(dataHex.slice(i * 2, i * 2 + 2), 16)
  return new TextDecoder().decode(bytes)
}

// ERC-20 function selectors
const SYMBOL_SIG = '0x95d89b41'
const NAME_SIG = '0x06fdde03'
const DECIMALS_SIG = '0x313ce567'

export async function getTokenMetadata(rpcUrl: string, contractAddress: string): Promise<{ symbol: string; name: string; decimals: number }> {
  if (isPioneerEvmSource(rpcUrl)) {
    const { getPioneer } = await import('./pioneer')
    return pioneerTokenMetadata(await getPioneer(), rpcUrl, contractAddress)
  }
  const [symbolHex, nameHex, decimalsHex] = await Promise.all([
    ethCall(rpcUrl, contractAddress, SYMBOL_SIG),
    ethCall(rpcUrl, contractAddress, NAME_SIG),
    ethCall(rpcUrl, contractAddress, DECIMALS_SIG),
  ])

  // Reject contracts that don't actually implement ERC-20 metadata. The
  // previous fallbacks (`'UNKNOWN'`, `18`) made every successful eth_call —
  // even ones returning empty data for an EOA or a non-token contract that
  // happens to live at this address on this chain — look like a valid token.
  // The asset picker's multi-chain probe then surfaced an "UNKNOWN/UNKNOWN"
  // row for every chain that didn't error, even when the contract genuinely
  // doesn't exist there. Throw on missing data so the caller's per-chain
  // catch can drop the hit.
  const symbol = decodeString(symbolHex)
  if (!symbol) {
    throw new Error(`No ERC-20 symbol() at ${contractAddress} — not a token here`)
  }
  if (!decimalsHex || decimalsHex === '0x') {
    throw new Error(`No ERC-20 decimals() at ${contractAddress} — not a token here`)
  }
  const decimals = parseInt(decimalsHex, 16)
  if (isNaN(decimals)) {
    throw new Error(`Malformed ERC-20 decimals() at ${contractAddress}`)
  }
  const name = decodeString(nameHex) || symbol

  return { symbol, name, decimals }
}

/** Check ERC-20 allowance(owner, spender) via eth_call */
export async function getErc20Allowance(rpcUrl: string, tokenContract: string, owner: string, spender: string): Promise<bigint> {
  const selector = 'dd62ed3e' // allowance(address,address)
  const ownerPad = owner.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const spenderPad = spender.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const data = '0x' + selector + ownerPad + spenderPad
  const result = await ethCall(rpcUrl, tokenContract, data)
  return BigInt(result || '0x0')
}

/** Check ERC-20 balanceOf(owner) via eth_call */
export async function getErc20Balance(rpcUrl: string, tokenContract: string, owner: string): Promise<bigint> {
  const selector = '70a08231' // balanceOf(address)
  const ownerPad = owner.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const data = '0x' + selector + ownerPad
  const result = await ethCall(rpcUrl, tokenContract, data)
  return BigInt(result || '0x0')
}

/** Get ERC-20 decimals via eth_call. Throws if the call fails or returns empty — caller must handle. */
export async function getErc20Decimals(rpcUrl: string, tokenContract: string): Promise<number> {
  const result = await ethCall(rpcUrl, tokenContract, '0x313ce567') // decimals()
  if (!result || result === '0x' || result === '0x0') {
    throw new Error(`ERC-20 decimals() returned empty for ${tokenContract} — contract may not implement decimals()`)
  }
  return Number(BigInt(result))
}

// ── EVM operations (Pioneer network ID or explicit custom RPC URL) ────

export async function getEvmBalance(rpcUrl: string, address: string): Promise<bigint> {
  const result = await ethRpc(rpcUrl, 'eth_getBalance', [address, 'latest'])
  // No `|| '0x0'` fallback: a missing result means the RPC failed, not that the
  // account is empty. Reporting it as zero surfaced as "Insufficient ETH:
  // need 1.65, have 0" on funded accounts. Throw so callers can fall back.
  if (typeof result !== 'string') throw new Error(`eth_getBalance returned no result for ${address}`)
  return BigInt(result)
}

export async function getEvmGasPrice(rpcUrl: string): Promise<bigint> {
  const result = await ethRpc(rpcUrl, 'eth_gasPrice', [])
  return BigInt(result || '0x0')
}

/** EIP-1559 fee data — uses eth_feeHistory to derive maxFeePerGas + priority fee.
 *  Falls back to null on chains that don't support it; caller uses legacy gasPrice.
 *
 *  Buffer policy: maxFeePerGas = nextBaseFee * 3 + priorityFee, with the priority
 *  fee floored at 1.5 gwei and sampled at the 60th percentile of recent blocks.
 *
 *  The 3x base-fee multiplier covers ~9 blocks of 12.5% growth (1.125^9 ≈ 2.88),
 *  vs ~6 blocks at 2x. Important because of a reflexive failure mode: if every
 *  wallet ships 2x and a wave of txs broadcasts together, the next-block base
 *  fee jumps and the whole wave becomes non-includable simultaneously — every
 *  user gets stuck for hours waiting for base fee to come back down. 3x leaves
 *  enough headroom for the network to absorb its own demand without orphaning
 *  the txs that triggered it. Real-world incident: 2026-05-11, network base
 *  fee climbed from ~1.3 to 4.5 gwei within minutes, all 2x-buffer txs stalled. */
export async function getEvmFeeData(rpcUrl: string): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null> {
  // Pioneer currently exposes gas price, not feeHistory. Relay quotes retain
  // their EIP-1559 fields; other callers use Pioneer's legacy gas price.
  if (isPioneerEvmSource(rpcUrl)) return null
  try {
    const hist = await ethRpc(rpcUrl, 'eth_feeHistory', ['0x4', 'latest', [60]])
    const baseFees = (hist?.baseFeePerGas || []).map((h: string) => BigInt(h))
    const priorityFees = (hist?.reward || []).map((blk: string[]) => BigInt(blk?.[0] || '0x0'))
    if (baseFees.length === 0) return null
    // Next-block base fee — last feeHistory entry is the predicted next block.
    const nextBaseFee = baseFees[baseFees.length - 1]
    // 60th-percentile priority fee, floored at 1.5 gwei. 1.5 gwei is the typical
    // ETH-mainnet inclusion tip in normal conditions; 1 gwei was leaving us
    // behind faster txs whenever the mempool warmed up.
    const sortedPriority = [...priorityFees].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const p60 = sortedPriority[Math.floor(sortedPriority.length * 0.6)] ?? 0n
    const minPriority = BigInt(1_500_000_000) // 1.5 gwei
    const maxPriorityFeePerGas = p60 > minPriority ? p60 : minPriority
    // 3x next base fee — see policy note above.
    const maxFeePerGas = nextBaseFee * 3n + maxPriorityFeePerGas
    return { maxFeePerGas, maxPriorityFeePerGas }
  } catch {
    return null
  }
}

export async function getEvmNonce(rpcUrl: string, address: string): Promise<number> {
  const result = await ethRpc(rpcUrl, 'eth_getTransactionCount', [address, 'latest'])
  if (typeof result !== 'string' || !/^0x[0-9a-f]+$/i.test(result)) throw new Error('EVM nonce lookup returned no valid result')
  const nonce = Number(BigInt(result))
  if (!Number.isSafeInteger(nonce)) throw new Error('EVM nonce exceeds the supported range')
  return nonce
}

/** Estimate gas for a tx, returning fallback on failure. Adds 20% buffer. */
export async function estimateGas(
  rpcUrl: string,
  tx: { to: string; from: string; data: string; value?: string },
  fallbackGas: bigint,
): Promise<bigint> {
  // Updated gateways expose estimation through EvmReadRpc. Older servers
  // retain the caller's fallback when the method is unavailable.
  try {
    const result = await ethRpc(rpcUrl, 'eth_estimateGas', [tx])
    const estimated = BigInt(result || '0x0')
    return estimated > 0n ? (estimated * 120n + 99n) / 100n : fallbackGas // 20% buffer
  } catch {
    return fallbackGas
  }
}

/**
 * Assert that a device-signed transaction actually recovers to the account we
 * asked the device to sign for. Throws (before any broadcast) when it doesn't.
 *
 * This is not paranoia about a compromised device — it catches signatures that
 * are cryptographically valid over the *wrong pre-image*. KeepKey firmware
 * 7.x.0 through 7.14.0 hashes the EIP-1559 empty access-list byte (0xC0) too
 * early, so for any tx whose calldata exceeds the 1024-byte single-chunk limit
 * the byte lands mid-stream instead of closing the RLP body. The resulting
 * signature passes every check an RPC node makes, so the broadcast is
 * ACCEPTED — and then the tx is dropped from the mempool forever, because the
 * address it recovers to has no balance and the wrong nonce. Fixed in
 * firmware 7.14.1; the stable release channel still ships an affected build,
 * so the guard has to live here.
 *
 * Failing loudly before broadcast turns a silently-stuck transaction (and, on
 * a swap, a spent approval with no swap) into an actionable error.
 */
export class EvmSignerVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvmSignerVerificationError'
  }
}

export class EvmBroadcastMismatchError extends Error {
  constructor(readonly expectedHash: string) {
    super('Unconfirmed EVM submission. The returned hash differs from the signed transaction. Check ' + expectedHash + ' before retrying.')
    this.name = 'EvmBroadcastMismatchError'
  }
}

export async function verifyEvmSigner(signedTxHex: string, expectedFrom: string): Promise<void> {
  const hex = signedTxHex.startsWith('0x') ? signedTxHex : `0x${signedTxHex}`
  const { ethers } = await import('ethers')

  let recovered: string
  try {
    recovered = ethers.utils.parseTransaction(hex).from ?? ''
  } catch (e: any) {
    throw new EvmSignerVerificationError(
      `Refusing to broadcast: the signed transaction could not be parsed (${e?.message ?? e}). ` +
      `This usually means the device returned a malformed signature.`,
    )
  }

  if (!recovered || recovered.toLowerCase() !== expectedFrom.toLowerCase()) {
    throw new EvmSignerVerificationError(
      `Refusing to broadcast: recovered signer ${recovered || '(none)'} ≠ expected ${expectedFrom}. ` +
      `The signed bytes do not represent a transaction from your account. ` +
      `If this transaction has large contract data, update your KeepKey to firmware 7.14.1 or later.`,
    )
  }
}

/**
 * Broadcast a signed EVM transaction.
 *
 * `expectedFrom` is required on purpose: every caller here is broadcasting
 * bytes that came back from the device, and a silently mis-signed tx is
 * unrecoverable once it leaves. Making the parameter mandatory means a new
 * broadcast path cannot forget the check — see verifyEvmSigner for why.
 */
export async function broadcastEvmTx(rpcUrl: string, signedTxHex: string, expectedFrom: string): Promise<string> {
  const hex = signedTxHex.startsWith('0x') ? signedTxHex : `0x${signedTxHex}`
  await verifyEvmSigner(hex, expectedFrom)
  const { ethers } = await import('ethers')
  const expectedHash = ethers.utils.keccak256(hex)
  const result = await ethRpc(rpcUrl, 'eth_sendRawTransaction', [hex])
  if (typeof result !== 'string' || result.toLowerCase() !== expectedHash) {
    throw new EvmBroadcastMismatchError(expectedHash)
  }
  return expectedHash
}

/** Poll for tx receipt, returning null if not mined within maxWaitMs */
/** One-shot receipt check — does NOT wait. Returns null if tx isn't mined yet,
 *  the receipt {status, gasUsed} once it is. `status: false` means the tx
 *  reverted on-chain (call exception, allowance failure, etc.) — caller should
 *  surface this as a swap failure instead of waiting forever for a confirmation
 *  that already happened. */
export async function getTxReceiptOnce(
  rpcUrl: string,
  txHash: string,
): Promise<{ status: boolean; gasUsed: bigint; blockNumber: number } | null> {
  try {
    const receipt = await ethRpc(rpcUrl, 'eth_getTransactionReceipt', [txHash])
    if (!matchesEvmReceipt(receipt, txHash)) return null
    return {
      status: Number(receipt.status) === 1,
      gasUsed: BigInt(receipt.gasUsed || '0x0'),
      blockNumber: Number(BigInt(receipt.blockNumber || '0x0')),
    }
  } catch {
    return null
  }
}

export async function waitForTxReceipt(
  rpcUrl: string,
  txHash: string,
  maxWaitMs = 60_000,
  pollMs = 3_000,
  expectedFrom?: string,
): Promise<{ status: boolean; gasUsed: bigint } | null> {
  const start = Date.now()
  while (Date.now() - start < maxWaitMs) {
    try {
      const receipt = await ethRpc(rpcUrl, 'eth_getTransactionReceipt', [txHash])
      if (matchesEvmReceipt(receipt, txHash, expectedFrom) && receipt.blockNumber != null && BigInt(receipt.blockNumber) > 0n) {
        return {
          status: Number(receipt.status) === 1,
          gasUsed: BigInt(receipt.gasUsed || '0x0'),
        }
      }
    } catch { /* not mined yet */ }
    await new Promise(r => setTimeout(r, pollMs))
  }
  return null // timed out
}

/** Re-signing a swap after a lost approval receipt can produce a second approval
 * or a deposit with the wrong nonce. Require a receipt from the approved sender. */
export async function waitForApprovalReceipt(source: string, txHash: string, sender: string, maxWaitMs = 180_000, pollMs = 3_000) {
  const receipt = await waitForTxReceipt(source, txHash, maxWaitMs, pollMs, sender)
  if (!receipt) throw new Error(`Approval unconfirmed. Swap stopped before the deposit. Check ${txHash} before retrying.`)
  if (!receipt.status) throw new Error(`ERC-20 approve tx reverted on-chain (txid: ${txHash}). Swap aborted — no deposit was sent.`)
  return receipt
}

export async function getEvmChainId(rpcUrl: string): Promise<number> {
  const result = await ethRpc(rpcUrl, 'eth_chainId', [])
  return Number(BigInt(result || '0x0'))
}
