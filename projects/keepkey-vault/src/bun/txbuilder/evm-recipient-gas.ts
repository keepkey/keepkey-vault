/**
 * Gas limit for a native send whose recipient may have code (KEEPKEY-324).
 *
 * A plain transfer uses 21,000 gas, but a contract or an EIP-7702 wallet runs code
 * on receipt: with the fixed limit the transaction fails and its fee is lost.
 * Pioneer refuses eth_estimateGas, so the transfer is run with eth_simulateV1.
 */
import { balanceErrorMessage } from '../../shared/send-balance-errors'
import { pioneerEvmRpc } from '../pioneer-evm'

const TAG = '[txbuilder:evm-gas]'
const CODE_TIMEOUT_MS = 5_000 // answers in 1-2 s
// Optimism and Polygon take about 6 s to simulate; the other networks about 1 s. Giving up
// early signs the safe limit without knowing whether the recipient takes the transfer.
const SIMULATION_TIMEOUT_MS = 15_000
/** Over a plain transfer when the real cost is unknown: 100,000 in all, before any memo. */
const SAFE_EXTRA_GAS = 79_000n
/** No transfer needs this much; a larger figure is not a measurement. */
const MAX_PLAUSIBLE_GAS = 30_000_000n
/** Monad charges the gas limit, not the gas used, and reports the limit as gasUsed. */
const MONAD = 'eip155:143'

async function read(pioneer: any, networkId: string, method: string, params: any[], timeoutMs: number): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      pioneerEvmRpc(pioneer, networkId, method, params),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${method} timed out after ${timeoutMs}ms`)), timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The recipient's code ("0x" when it has none), or null when it could not be read.
 *  Never rejects, so it can run alongside the other reads. An EIP-7702 delegation
 *  counts as code here, unlike in hasContractCode: it runs on receipt too. */
export async function readRecipientCode(pioneer: any, networkId: string, to: string, timeoutMs = CODE_TIMEOUT_MS): Promise<string | null> {
  try {
    const code = await read(pioneer, networkId, 'eth_getCode', [to, 'latest'], timeoutMs)
    if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(code)) throw new Error('invalid code')
    return code
  } catch (e: any) {
    console.warn(`${TAG} Recipient code unavailable: ${e?.message}`)
    return null
  }
}

/** A fixed amount can use a fallback limit. For Max to a known contract, the
 *  limit changes the amount, so check the net value before returning it. */
export async function recipientGasLimit(pioneer: any, networkId: string, tx: {
  code: string | null
  from: string
  to: string
  value: bigint | ((gasLimit: bigint) => bigint)
  balance: bigint
  data: string
  floor: bigint // plain transfer plus memo
  requested: bigint | null // limit typed by the user
}, timeoutMs = SIMULATION_TIMEOUT_MS): Promise<bigint> {
  if (tx.code === '0x') return tx.floor
  const safe = tx.floor + SAFE_EXTRA_GAS
  if (tx.code === null) return safe

  const chargesLimit = networkId === MONAD
  const minimum = chargesLimit ? safe : tx.floor
  const initialLimit = tx.requested !== null && tx.requested > minimum ? tx.requested : minimum
  const hex = (n: bigint) => `0x${n.toString(16)}`
  const simulate = async (value: bigint, cap?: bigint) => {
    try {
      const blocks = await read(pioneer, networkId, 'eth_simulateV1', [{
        blockStateCalls: [{
          stateOverrides: { [tx.from]: { balance: hex(tx.balance > value ? tx.balance : value) } },
          calls: [{ from: tx.from, to: tx.to, value: hex(value), data: tx.data, ...(cap ? { gas: hex(cap) } : {}) }],
        }],
      }, 'latest'], timeoutMs)
      // Read the call's gas use, not the block's.
      const { status, gasUsed } = blocks?.[0]?.calls?.[0] ?? {}
      const used = typeof gasUsed === 'string' && /^0x[0-9a-f]+$/i.test(gasUsed) ? BigInt(gasUsed) : 0n
      return { status, used }
    } catch (e: any) {
      console.warn(`${TAG} Transfer simulation unavailable: ${e?.message}`)
      return null
    }
  }
  const value = typeof tx.value === 'function' ? tx.value(initialLimit) : tx.value
  const result = await simulate(value, chargesLimit ? initialLimit : undefined)
  if (result?.status === '0x0') throw new Error(balanceErrorMessage('evmRecipientRefuses'))
  // Monad charges the exact cap supplied to the first call, so the amount is final.
  if (result?.status === '0x1' && chargesLimit) return initialLimit
  if (result?.status !== '0x1' || result.used < 21_000n || result.used > MAX_PLAUSIBLE_GAS) {
    if (typeof tx.value === 'function') throw new Error(balanceErrorMessage('evmMaxUnverified'))
    console.warn(`${TAG} Transfer simulation unreadable; using gas limit ${safe}`)
    return safe
  }
  // Gas used is net of refunds. Keep the headroom or the higher user limit.
  const buffered = (result.used * 3n + 1n) / 2n
  const limit = buffered > initialLimit ? buffered : initialLimit
  if (typeof tx.value === 'function' && limit !== initialLimit) {
    // Freeze the limit and check the resulting Max amount once. Re-estimating
    // the limit here would change that amount again.
    const final = await simulate(tx.value(limit), limit)
    if (final?.status !== '0x1' || final.used < 21_000n || final.used > limit) {
      throw new Error(balanceErrorMessage('evmMaxUnverified'))
    }
  }
  return limit
}
