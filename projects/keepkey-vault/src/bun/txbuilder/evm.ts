/**
 * EVM tx builder — simplified from pioneer-sdk/txbuilder/createUnsignedEvmTx.ts
 *
 * Fetches gas price + nonce from Pioneer API.
 * Returns object ready for hdwallet's ethSignTx().
 * Supports native ETH transfers and ERC-20 token transfers.
 */
import type { ChainDef } from '../../shared/chains'
import { evmAddressPath } from '../../shared/chains'
import { decimalToBaseUnitsStrict, l1DataFeeBufferWei, tokenMaxSpendableBaseUnits } from '../../shared/max-send'
import { isEvmAddress } from '../../shared/address-validation'
import { GAS_PRICE_ERROR } from '../../shared/gas-price-errors'
import { decimalAmount } from '../../shared/locale'
import { ARBITRUM_ONE_RPC, estimateGas, getEvmGasPrice, getEvmNonce, getEvmBalance } from '../evm-rpc'
import { pioneerBaseFee } from '../pioneer-evm'
import { readRecipientCode, recipientGasLimit } from './evm-recipient-gas'
import { swapGasMinimumWei } from '../swap-gas-floor'
import { balanceErrorMessage } from '../../shared/send-balance-errors'

const TAG = '[txbuilder:evm]'

/** String-based decimal→BigInt to avoid floating-point precision loss */
export function parseUnits(amount: string, decimals: number): bigint {
  const [whole = '0', frac = ''] = amount.split('.')
  if (frac.length > decimals) throw new Error(balanceErrorMessage('tooManyDecimals', { decimals }))
  const padded = (frac + '0'.repeat(decimals)).slice(0, decimals)
  return BigInt(whole + padded)
}

/** L2s whose base fee is read live: Pioneer's quote there can lag under it. */
const LIVE_BASE_FEE_CHAIN_IDS = new Set([8453, 10, 42161]) // Base, Optimism, Arbitrum One

/** Least gas price to sign over a live base fee: 50% headroom, rounded up, since
 *  the fee can rise while the user reviews on the device. */
const baseFeeFloorWei = (baseFee: bigint) => (baseFee * 3n + 1n) / 2n
const quoteOverBaseFee = (quote: bigint, baseFee: bigint) => {
  const floor = baseFeeFloorWei(baseFee)
  return quote > floor ? quote : floor
}

/** Pioneer's gas price answer and, on the L2s above, the live base fee (0n
 *  elsewhere). Read together so the second adds no wait; either failing throws. */
async function readPioneerGas(pioneer: any, chain: ChainDef): Promise<{ data: any; baseFee: bigint }> {
  const [resp, baseFee] = await Promise.all([
    pioneer.GetGasPriceByNetwork({ networkId: chain.networkId }),
    LIVE_BASE_FEE_CHAIN_IDS.has(Number(chain.chainId)) ? pioneerBaseFee(pioneer, chain.networkId) : 0n,
  ])
  return { data: resp?.data, baseFee }
}

/** The quote for a fee level in wei, from Pioneer's answer in gwei (plain or by speed). */
function gasQuoteWei(data: any, feeLevel: number): bigint {
  let gwei: number
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    gwei = feeLevel <= 2
      ? parseFloat(data.slow || data.average)
      : feeLevel >= 8
        ? parseFloat(data.fastest || data.fast || data.average)
        : parseFloat(data.average || data.fast)
  } else {
    gwei = parseFloat(data)
  }
  if (!(gwei > 0)) throw new Error(`no gas price in Pioneer response: ${JSON.stringify(data)}`)
  return BigInt(Math.round(gwei * 1e9))
}

/** The gas price the send form suggests, in gwei. Where the base fee is read it
 *  is the price a Normal send signs, and it throws when that cannot be checked;
 *  other networks get Pioneer's answer as is. */
export async function suggestedGasPrice(pioneer: any, chain: ChainDef): Promise<unknown> {
  const { data, baseFee } = await readPioneerGas(pioneer, chain)
  if (baseFee === 0n) return data
  return String(Number(quoteOverBaseFee(gasQuoteWei(data, 5), baseFee)) / 1e9)
}

/** Sanity bound for a user-typed gas price against the network quote.
 *  ponytail: quote/2 approximates the base fee (eth_gasPrice = base + tip).
 *  Where the base fee was read, it is a hard minimum too, and it replaces a
 *  lower quote as the reference so the default price is never "10x too high". */
export function checkCustomGasPrice(custom: bigint, quote: bigint, baseFee = 0n): void {
  const network = quote > baseFee ? quote : baseFee
  if (custom < baseFee) throw new Error(`${GAS_PRICE_ERROR.tooLow} (~${decimalAmount(Number(baseFee) / 1e9)} gwei) — the transaction would never confirm`)
  const gwei = decimalAmount(Number(network) / 1e9)
  if (custom >= network * 10n) throw new Error(`${GAS_PRICE_ERROR.tooHigh} (${gwei} gwei)`)
  if (custom < network / 2n) throw new Error(`${GAS_PRICE_ERROR.tooLow} (~${gwei} gwei) — the transaction would never confirm`)
}

/** Pull a balance string out of a Pioneer balance response, or throw.
 *
 *  A response that arrives with no balance field is a FAILED LOOKUP, not an
 *  empty account. Every caller here feeds a signing decision, so the two must
 *  never be conflated: `|| '0'` is how a funded wallet ends up reported as
 *  "have 0" — or worse, on the relay path, as "your quote was built for a
 *  different address". Callers catch this and fall through to their own
 *  "unable to verify" error. */
/** GetTokenBalance answers `{ data: "<formatted amount>" }`, which the client
 *  puts under `.data`. Its error answer pairs `success: false` with a
 *  placeholder `data: '0'`, and that must never read as an empty account. */
export function readPioneerTokenBalance(resp: any, context: string): string {
  const body = resp?.data
  if (body == null || body.success === false) {
    throw new Error(`Pioneer could not read ${context}: ${body?.message || body?.error || 'no response'}`)
  }
  const raw = typeof body === 'object' ? body.data : body
  const value = raw == null ? '' : String(raw).trim()
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`no token balance in Pioneer response for ${context}`)
  return value
}

export function readPioneerBalance(resp: any, context: string): string {
  // Try both field names before giving up — the old `a || b || '0'` chain fell
  // through a blank `nativeBalance` to `balance`, and only the `'0'` tail was
  // wrong. Keep the fallthrough, drop the invented zero. A numeric 0 is a
  // VERIFIED empty account and must survive.
  for (const raw of [resp?.data?.nativeBalance, resp?.data?.balance]) {
    if (raw == null) continue
    const s = String(raw).trim()
    if (s !== '') return s
  }
  throw new Error(`no balance field in Pioneer response for ${context}`)
}

export const toHex = (value: bigint | number): string => {
  let hex = BigInt(value).toString(16)
  if (hex.length % 2) hex = '0' + hex
  return '0x' + hex
}

/** Encode ERC-20 approve(spender, amount) call data */
export function encodeApprove(spender: string, amount: bigint): string {
  const selector = '095ea7b3' // approve(address,uint256)
  const spenderPad = spender.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const amountPad = amount.toString(16).padStart(64, '0')
  return '0x' + selector + spenderPad + amountPad
}

/** Encode ERC-20 transfer(address,uint256) call data */
function encodeTransferData(toAddress: string, amountBaseUnits: bigint): string {
  const selector = 'a9059cbb' // transfer(address,uint256)
  const addrPadded = toAddress.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const amtPadded = amountBaseUnits.toString(16).padStart(64, '0')
  return '0x' + selector + addrPadded + amtPadded
}

/**
 * Encode THORChain router depositWithExpiry(address,address,uint256,string,uint256)
 * Selector: 0x44bc937b
 *
 * For native ETH swaps: asset = 0x0...0, value = amount
 * For ERC-20 swaps: asset = token contract, value = 0 (requires prior approval)
 */
export function encodeDepositWithExpiry(
  vault: string,
  asset: string, // 0x0...0 for native, token address for ERC-20
  amount: bigint,
  memo: string,
  expiry: number,
): string {
  const selector = '44bc937b'
  const vaultPad = vault.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const assetPad = asset.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const amountPad = amount.toString(16).padStart(64, '0')
  // String offset: 5 head words × 32 bytes = 160 = 0xa0
  const stringOffset = (5 * 32).toString(16).padStart(64, '0')
  const expiryPad = BigInt(expiry).toString(16).padStart(64, '0')

  // Encode memo string: length prefix + UTF-8 bytes padded to 32-byte boundary
  // Empty memo is valid ABI — zero length + no data words
  const memoBytes = Buffer.from(memo, 'utf8')
  const memoLen = memoBytes.length.toString(16).padStart(64, '0')
  const memoPadded = memoBytes.length === 0
    ? '' // zero-length string: only the length word (0x00...00) is needed
    : memoBytes.toString('hex').padEnd(Math.ceil(memoBytes.length / 32) * 64, '0')

  return '0x' + selector + vaultPad + assetPad + amountPad + stringOffset + expiryPad + memoLen + memoPadded
}

/** Extract contract address from CAIP-19 like "eip155:1/erc20:0xdac17f..." */
function extractContractFromCaip(caip: string): string {
  const match = caip.match(/\/erc20:(0x[a-fA-F0-9]{40})/)
  if (!match) throw new Error(`Cannot extract contract address from CAIP: ${caip}`)
  return match[1]
}

export interface BuildEvmParams {
  to: string
  amount: string    // human-readable (e.g. "0.1")
  memo?: string
  feeLevel?: number // 1=slow, 5=avg, 10=fast
  isMax?: boolean
  fromAddress: string
  caip?: string     // Token CAIP-19 — triggers ERC-20 mode when contains 'erc20'
  tokenDecimals?: number // token decimals from frontend
  rpcUrl?: string   // Direct RPC URL — bypasses Pioneer for custom chains
  addressIndex?: number  // EVM multi-address: derivation index (default 0)
  gasPriceGwei?: string  // custom (free-form) legacy gas price in gwei — overrides feeLevel
  gasLimit?: string      // custom (free-form) gas limit (gas units) — overrides the default
}

export async function buildEvmTx(
  pioneer: any,
  chain: ChainDef,
  params: BuildEvmParams,
) {
  const { memo, feeLevel = 5, isMax = false, fromAddress, caip, tokenDecimals: frontendDecimals, rpcUrl, addressIndex, gasPriceGwei: gasPriceGweiOverride, gasLimit: gasLimitOverrideStr } = params
  // Address validation trims, so a pasted " 0x…" passes review; hdwallet then
  // refuses the untrimmed string at signing ("invalid hexadecimal string").
  // Build exactly the address that was validated, and refuse anything else here.
  const to = String(params.to ?? '').trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error(balanceErrorMessage('evmRecipientIncomplete'))
  if (!isEvmAddress(to)) throw new Error(balanceErrorMessage('evmRecipientChecksum'))
  const amountNum = parseFloat(params.amount)
  const chainId = parseInt(chain.chainId || '1', 10)
  const isErc20 = !!(caip && caip.includes('erc20'))
  // Built-in chains have no rpcUrl (Pioneer has no estimate endpoint), so
  // Arbitrum — whose L1 data cost makes fixed limits fail — estimates against
  // the same sequencer RPC it broadcasts to.
  const gasRpc = rpcUrl || (chainId === 42161 ? ARBITRUM_ONE_RPC : undefined)

  // Custom gas-limit override (free-form). Floored at 21000 (the native minimum) to
  // avoid building an obviously invalid tx; the UI validates above this too.
  let gasLimitOverride: bigint | null = null
  if (gasLimitOverrideStr) {
    try {
      const gl = BigInt(gasLimitOverrideStr)
      if (gl >= 21000n) gasLimitOverride = gl
    } catch { /* ignore non-numeric override */ }
  }

  // Derive addressNList from addressIndex (multi-address) or fall back to chain.defaultPath.
  // MUST be evmAddressPath (account-hardened, m/44'/60'/N'/0/0): the from-address,
  // nonce and balance are resolved at that path — a mismatched signing path makes
  // the device sign as a different address and the tx never lands for the user.
  const addressNList = addressIndex != null
    ? evmAddressPath(addressIndex)
    : chain.defaultPath

  if (isErc20) console.log(`${TAG} ERC-20 token transfer: ${caip}`)

  // 1. Gas price (shared for native + ERC-20)
  console.log(`${TAG} Fetching gas price for ${chain.coin}...`)
  let gasPrice: bigint
  let baseFee = 0n // stays 0n where it is not read
  // No quote is never replaced by a guess (a 2 gwei default was ~300x the Base
  // price): without the network price there is no fee to sign or bound.
  const noQuote = () => new Error(`${GAS_PRICE_ERROR.quoteUnavailable}, so Desktop will not guess a fee. Try again in a moment.`)
  if (rpcUrl) {
    // Direct RPC path — custom chains bypass Pioneer
    try {
      gasPrice = await getEvmGasPrice(rpcUrl)
    } catch {
      console.warn(`${TAG} Direct RPC gas price failed`)
      throw noQuote()
    }
  } else {
    try {
      // An unreadable base fee refuses the send like a missing quote does.
      const gas = await readPioneerGas(pioneer, chain)
      baseFee = gas.baseFee
      gasPrice = gasQuoteWei(gas.data, feeLevel)
    } catch (e: any) {
      console.warn(`${TAG} Gas price API failed: ${e?.message}`)
      throw noQuote()
    }
  }

  const quotedGasPrice = gasPrice
  if (feeLevel <= 2) gasPrice = gasPrice * 80n / 100n
  else if (feeLevel >= 8) gasPrice = gasPrice * 150n / 100n

  // Preserve quoted sub-gwei gas prices on L2s. Chains without a configured
  // minimum use the quote itself as the floor: eth_gasPrice is the base fee
  // plus a small tip, so the slow discount would bid under the base fee
  // (Arbitrum rejects that transaction; OP Stack chains leave it unmined).
  // The old 3 gwei (BSC) and 25 gwei (Avalanche) floors were 10–30× the quote
  // (audit v6 B12). BSC: the quote is the floor, never under its validators'
  // minimum (0.05 gwei, bsc miner.GasPrice default), so the slow level cannot
  // sign under the quote and leave the tx stuck (KEEPKEY-164); the same rule
  // as swaps, from swap-gas-floor.ts, so the two cannot drift. Avalanche has
  // no fixed minimum since ACP-176: the quote (base fee + tip) is the floor,
  // with 25% headroom, since its legacy tx stalls if the base fee rises past
  // it while the user reviews on the device. Polygon keeps 30 gwei: its nodes
  // refuse tips under 25 gwei (PIP-35). Base, Optimism and Arbitrum: the quote
  // can be under the live base fee (KEEPKEY-310), so the base fee plus headroom
  // is a floor too.
  const POLYGON_MIN_GAS_WEI = BigInt(30e9)
  const minGas =
    chainId === 43114 ? quotedGasPrice * 125n / 100n // Avalanche
    : chainId === 56 ? swapGasMinimumWei('bsc', quotedGasPrice)
    : chainId === 137 ? POLYGON_MIN_GAS_WEI
    : quoteOverBaseFee(quotedGasPrice, baseFee)
  if (gasPrice < minGas) {
    console.log(`${TAG} Gas price ${gasPrice} below floor ${minGas} — using floor`)
    gasPrice = minGas
  }

  // Custom gas price (free-form) — overrides the feeLevel preset and the floor above,
  // within checkCustomGasPrice's bounds (never under a live base fee).
  // Always legacy gasPrice (this builder never emits EIP-1559), so it sidesteps the
  // chainId>=256 firmware signing bug that affects maxFeePerGas/maxPriorityFeePerGas.
  if (gasPriceGweiOverride) {
    const gwei = parseFloat(gasPriceGweiOverride)
    if (isFinite(gwei) && gwei > 0) {
      gasPrice = BigInt(Math.round(gwei * 1e9))
      checkCustomGasPrice(gasPrice, quotedGasPrice, baseFee)
      console.log(`${TAG} Custom gas price: ${gwei} gwei (${gasPrice} wei)`)
    }
  }

  // Native sends without an estimate RPC: does the recipient run code on receipt?
  // Read alongside the nonce and balance. It never rejects.
  const recipientCode = !isErc20 && !gasRpc ? readRecipientCode(pioneer, chain.networkId, to) : null

  // 2. Nonce
  let nonce: number | undefined
  if (rpcUrl) {
    try { nonce = await getEvmNonce(rpcUrl, fromAddress) } catch (e: any) {
      console.warn(`${TAG} Direct RPC nonce failed: ${e.message}`)
    }
  }
  if (nonce === undefined) {
    try {
      const nonceData = await pioneer.GetNonceByNetwork({ networkId: chain.networkId, address: fromAddress })
      const n = nonceData?.data?.nonce
      if (n != null) nonce = n
    } catch (e: any) {
      console.warn(`${TAG} Nonce API failed: ${e.message}`)
    }
  }
  if (nonce === undefined) {
    throw new Error(`Failed to fetch nonce for ${fromAddress} on ${chain.coin} — cannot safely build transaction`)
  }

  // 3. Native balance (needed for gas in both native and ERC-20 paths).
  //    A failed fetch is NOT a zero balance — fall back to Pioneer, then fail
  //    loudly rather than reporting a funded account as empty.
  let nativeBalance: bigint | undefined
  if (rpcUrl) {
    try { nativeBalance = await getEvmBalance(rpcUrl, fromAddress) } catch { console.warn(`${TAG} Direct RPC balance failed`) }
  }
  if (nativeBalance === undefined) {
    try {
      const balData = await pioneer.GetBalanceAddressByNetwork({ networkId: chain.networkId, address: fromAddress })
      // A fetched balance may carry more decimals than the chain: truncate, never throw.
      nativeBalance = decimalToBaseUnitsStrict(readPioneerBalance(balData, fromAddress), 18)
    } catch {
      console.warn(`${TAG} Balance API failed`)
    }
  }
  if (nativeBalance === undefined) {
    throw new Error(`Unable to verify ${chain.symbol} balance for ${fromAddress} — cannot safely build transaction`)
  }

  // ── ERC-20 token transfer ───────────────────────────────────────────
  if (isErc20) {
    const contractAddress = extractContractFromCaip(caip!)
    if (to.toLowerCase() === contractAddress.toLowerCase()) {
      throw new Error(balanceErrorMessage('recipientIsTokenContract'))
    }

    // Use frontend-provided decimals when available, otherwise fetch from API
    let tokenDecimals: number
    if (frontendDecimals != null && frontendDecimals >= 0 && frontendDecimals <= 36) {
      tokenDecimals = frontendDecimals
      console.log(`${TAG} Token decimals (from frontend): ${tokenDecimals}`)
    } else {
      try {
        const decimalsResp = await pioneer.GetTokenDecimals({
          networkId: chain.networkId,
          contractAddress,
        })
        tokenDecimals = Number(decimalsResp?.data?.decimals)
        if (isNaN(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 36) {
          throw new Error(`Invalid decimals value: ${decimalsResp?.data?.decimals}`)
        }
        console.log(`${TAG} Token decimals (from API): ${tokenDecimals}`)
      } catch (e: any) {
        throw new Error(`Cannot build ERC-20 tx: failed to fetch decimals for ${contractAddress} — ${e.message}`)
      }
    }

    // Compute token amount in base units
    let amountBaseUnits: bigint

    // Read at send time, never the page's cached figure: the page shows the
    // last-known balance without waiting on the network, so it can be stale.
    let tokBalStr: string
    try {
      const tokBalResp = await pioneer.GetTokenBalance({
        networkId: chain.networkId,
        address: fromAddress,
        contractAddress,
      })
      tokBalStr = readPioneerTokenBalance(tokBalResp, `${contractAddress} balance`)
      console.log(`${TAG} Token balance at send: ${tokBalStr}`)
    } catch (e: any) {
      throw new Error(`Cannot verify token balance before sending: ${e.message}`)
    }
    const available = decimalToBaseUnitsStrict(tokBalStr, tokenDecimals) // fetched: truncate extra decimals
    if (isMax) {
      amountBaseUnits = tokenMaxSpendableBaseUnits(tokBalStr, tokenDecimals) ?? 0n
      if (amountBaseUnits <= 0n) throw new Error(balanceErrorMessage('tokenBalanceZero'))
    } else {
      if (isNaN(amountNum) || amountNum <= 0) throw new Error(balanceErrorMessage('invalidTokenAmount'))
      amountBaseUnits = parseUnits(String(params.amount), tokenDecimals)
      if (amountBaseUnits > available) throw new Error(balanceErrorMessage('tokenAmount', { available: tokBalStr, requested: params.amount }))
    }

    console.log(`${TAG} ERC-20 transfer: ${amountBaseUnits} base units → ${contractAddress}`)

    const txData = encodeTransferData(to, amountBaseUnits)

    // ERC-20 transfers need ~45-65k on L1; 100k is the floor. Estimate the real
    // call (Arbitrum adds L1 data gas on top) and only honor an override that
    // RAISES the limit — never let a custom value lower it into an out-of-gas revert.
    const erc20Floor = 100000n
    const estimated = gasRpc
      ? await estimateGas(gasRpc, { from: fromAddress, to: contractAddress, data: txData, value: '0x0' }, erc20Floor)
      : erc20Floor
    const minimumGas = estimated > erc20Floor ? estimated : erc20Floor
    const gasLimit = gasLimitOverride && gasLimitOverride > minimumGas ? gasLimitOverride : minimumGas
    const gasFee = gasPrice * gasLimit

    // Validate native balance covers gas
    if (nativeBalance < gasFee) {
      throw new Error(balanceErrorMessage('gas', {
        symbol: chain.symbol, have: Number(nativeBalance) / 1e18, need: Number(gasFee) / 1e18,
      }))
    }

    return {
      chainId,
      addressNList,
      nonce: toHex(nonce),
      gasLimit: toHex(gasLimit),
      gasPrice: toHex(gasPrice),
      to: contractAddress,  // send to contract, NOT recipient
      value: '0x0',         // no ETH value for token transfers
      data: txData,
      fee: String(Number(gasFee) / 1e18),
    }
  }

  // ── Native ETH transfer ─────────────────────────────────────────────
  const memoBytes = memo ? Buffer.from(memo, 'utf8') : null
  const memoGas = memoBytes ? memoBytes.reduce((sum: bigint, b: number) => sum + (b === 0 ? 4n : 16n), 0n) : 0n
  // Intrinsic gas for THIS payload (base + calldata). A custom override must
  // never go below it — a memo arriving via URI/deep link would otherwise build
  // an under-gassed tx that reverts. Clamp up to intrinsic; honor higher values.
  const intrinsicGas = 21000n + memoGas
  // Arbitrum accounts for additional L1/data overhead even on a plain ETH
  // transfer, so its sequencer rejects the Ethereum-only 21,000 limit.
  const networkFloor = chainId === 42161 ? 30000n + memoGas : intrinsicGas
  const requestedValue = isMax ? '0x0' : toHex(parseUnits(String(params.amount), 18))
  const memoData = memo ? '0x' + memoBytes!.toString('hex') : '0x'
  const estimatedGas = gasRpc
    ? await estimateGas(gasRpc, {
        from: fromAddress,
        to,
        data: memoData,
        value: requestedValue,
      }, networkFloor)
    : await recipientGasLimit(pioneer, chain.networkId, {
        code: await recipientCode,
        from: fromAddress,
        to,
        value: isMax ? nativeBalance : BigInt(requestedValue),
        balance: nativeBalance,
        data: memoData,
        floor: networkFloor,
        requested: gasLimitOverride,
      })
  const minimumGas = estimatedGas > networkFloor ? estimatedGas : networkFloor
  const gasLimit = gasLimitOverride !== null && gasLimitOverride > minimumGas ? gasLimitOverride : minimumGas
  const gasFee = gasPrice * gasLimit

  let amountWei: bigint
  if (isMax) {
    // 10% gas buffer, rounded up, plus the L1 data fee OP-stack chains (Base,
    // Optimism) charge outside gasPrice × gasLimit (same buffer the swap max uses).
    const gasReserve = (gasFee * 110n + 99n) / 100n + l1DataFeeBufferWei(chain.id)
    if (nativeBalance <= gasReserve) throw new Error(balanceErrorMessage('gasForMax'))
    amountWei = nativeBalance - gasReserve
    if (amountWei <= 0n) throw new Error(balanceErrorMessage('gasForMax'))
  } else {
    amountWei = parseUnits(String(params.amount), 18)
    // No `&& nativeBalance > 0n` escape hatch. That guard existed to keep a
    // failed balance fetch (which used to land as 0n) from blocking a send —
    // an unverifiable balance now throws above, so the only way to reach here
    // with 0n is a genuinely empty account, which must fail this check.
    if (amountWei + gasFee > nativeBalance) {
      throw new Error(balanceErrorMessage('amountAndGas', {
        symbol: chain.symbol, have: Number(nativeBalance) / 1e18, need: Number(amountWei + gasFee) / 1e18,
      }))
    }
  }

  return {
    chainId,
    addressNList,
    nonce: toHex(nonce),
    gasLimit: toHex(gasLimit),
    gasPrice: toHex(gasPrice),
    to,
    value: toHex(amountWei),
    data: memoData,
    fee: String(Number(gasFee) / 1e18),
  }
}
