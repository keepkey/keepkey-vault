/**
 * The KeepKey accepts any address as a Safe (an any-address ERC-7730
 * definition, or a SafeTx's verifyingContract), so Desktop checks it on chain:
 * the code is Safe's own proxy (shared/safe-deployments), and the singleton in
 * its storage slot 0 is a canonical Safe or SafeL2 (shared/safe-tx). Slot 0 is
 * read with masterCopy(), which that proxy code answers from slot 0 itself;
 * Pioneer serves eth_call but not eth_getStorageAt. A warning for the approval
 * card, never a block, and a lookup that fails is a warning too.
 */
import { utils as ethersUtils } from 'ethers'
import type { SigningRequestInfo } from '../shared/types'
import { SAFE_PROXY_CODE_HASHES } from '../shared/safe-deployments'
import { safeContract } from '../shared/safe-tx'
import { ERC7730_ANY_ADDRESS } from '../shared/erc7730-support'
import { readErc7730Envelope } from './erc7730-resolver'

const MASTER_COPY = '0xa619486e'
type Rpc = (chainId: number, method: string, params: unknown[]) => Promise<any>

const configuredRpc: Rpc = async (chainId, method, params) => {
  const [{ getEvmSimulationEndpoint }, { evmRpc }] = await Promise.all([import('./evm-simulation-config'), import('./evm-effects')])
  return evmRpc(getEvmSimulationEndpoint(chainId), method, params)
}

/** Why `address` is not shown to be a standard Safe, or undefined when it is. */
export async function safeProxyWarning(chainId: number, address: string, rpc: Rpc = configuredRpc, timeoutMs = 4_000): Promise<string | undefined> {
  const check = async () => {
    const code = await rpc(chainId, 'eth_getCode', [address, 'latest'])
    if (typeof code !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(code)) throw new Error('invalid code')
    if (!SAFE_PROXY_CODE_HASHES[ethersUtils.keccak256(code)]) return false
    const word = await rpc(chainId, 'eth_call', [{ to: address, data: MASTER_COPY }, 'latest'])
    if (typeof word !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(word)) throw new Error('invalid singleton')
    const kind = safeContract(chainId, `0x${word.slice(26)}`)?.kind
    return kind === 'singleton' || kind === 'singleton-l2'
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const safe = await Promise.race([check(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs) })])
    return safe ? undefined : `NOT a standard Safe: ${address} does not run Safe's own code. Your KeepKey may describe this as a Safe action anyway.`
  } catch (error: any) {
    console.warn(`[safe-proxy-check] chain ${chainId} ${address}: ${error?.message || error}`)
    return `Could not check that ${address} is a Safe. Your KeepKey does not check it either.`
  } finally {
    clearTimeout(timer)
  }
}

/** The addresses this request treats as a Safe on the KeepKey's word alone:
 *  each call an any-address definition describes, and a SafeTx's Safe. */
export async function attachSafeProxyWarnings(info: SigningRequestInfo, rpc?: Rpc): Promise<void> {
  const safes = new Set<string>()
  for (const d of info.erc7730?.definitions ?? []) {
    const header = readErc7730Envelope(Uint8Array.from(Buffer.from(d.envelope.replace(/^0x/i, ''), 'hex')))
    if (d.kind === 1 && header?.contract === ERC7730_ANY_ADDRESS && d.contractAddress) safes.add(d.contractAddress.toLowerCase())
  }
  const typed = info.typedDataDecoded
  if (typed?.primaryType === 'SafeTx') safes.add(String(typed.domain.verifyingContract ?? '').toLowerCase())
  if (!safes.size) return
  const chainId = Number(typed?.domain.chainId ?? info.chainId)
  const warnings = await Promise.all([...safes].map((safe) =>
    Number.isSafeInteger(chainId) && chainId > 0 && /^0x[0-9a-f]{40}$/.test(safe)
      ? safeProxyWarning(chainId, safe, rpc)
      : Promise.resolve('Could not check the Safe: the request names no valid chain and address.')))
  const found = warnings.filter((w): w is string => !!w)
  if (found.length) info.safeProxyWarnings = found
}
