/**
 * UTXO tx builder — simplified from pioneer-sdk/txbuilder/createUnsignedUxtoTx.ts
 *
 * Uses coinselect for coin selection, Pioneer API for UTXOs + fees.
 * Returns an object ready for hdwallet's btcSignTx().
 */
import coinSelect from 'coinselect'
import { pendingUtxos } from './pending-utxos'
import { selectZcashCoins } from './zcash-coinselect'
import { prepareLitecoinSwapInputs } from './litecoin-swap-inputs'
import { changeDustLimit, foldDustChange, outputDustLimit } from './utxo-dust'
import { dustErrorMessage, formatBaseUnits } from '../../shared/utxo-dust-errors'
import coinSelectSplit from 'coinselect/split'
import { bech32, bech32m } from '@scure/base'
// @ts-ignore
import bs58check from 'bs58check'
import type { ChainDef } from '../../shared/chains'
import { ZCASH_SWAP_MEMO_UNSUPPORTED } from '../../shared/swap-deposit-routing'
import { getBtcBackend } from '../btc-backend'
import type { BtcBackend } from '../btc-backend'
import { utxoDiscoveryKey } from '../btc-backend/types'
import { assertPioneerSuccess, unwrapUtxos } from '../btc-backend/normalize'
import { filterSpendableZcashUtxos, summarizeZcashMaturity, ZCASH_MIN_CONFIRMATIONS } from '../../shared/zcash-maturity'
import { zcashBranchId, ZCASH_V6_VERSION_GROUP_ID } from '../../shared/zcash-nu7'
import { isAccountIndex, parseBip32PathStrict } from '../../shared/bip32-account'
import { balanceErrorMessage } from '../../shared/send-balance-errors'

/** BTC mainnet — the ONLY UTXO chain that routes to a self-host node; every other
 *  coin (LTC/DOGE/BCH/Dash/Zcash) stays on Pioneer. */
const BTC_NETWORK_ID = 'bip122:000000000019d6689c085ae165831e93'
const LTC_NETWORK_ID = 'bip122:12a765e31ffd4059bada1e25190f6e98'

/** Chain tip for maturity checks.
 *
 *  Pioneer's UTXO indexer may report `confirmations` directly or only `height`;
 *  without a tip the height-only case yields unknown confirmations, which the
 *  maturity helpers treat as spendable. Every other caller passes this, so the
 *  builder must too — otherwise it selects immature outputs the UI has already
 *  told the user are locked.
 *
 *  Loaded lazily: ../zcash-sidecar owns a sidecar process, and importing this
 *  builder has to stay side-effect-free (see btc-backend/pioneer.ts). */
async function zcashTipHeight(): Promise<number | null> {
  try {
    const { getScanState } = await import('../zcash-sidecar')
    return getScanState().syncedTo ?? null
  } catch {
    return null
  }
}

export { zcashBranchId }

const btcSelfHostActive = (networkId: string) =>
  networkId === BTC_NETWORK_ID && getBtcBackend().kind !== 'pioneer'

// @ts-ignore — CJS module, no types
const cashaddrLib = require('@shapeshiftoss/bitcoinjs-lib/src/cashaddr')

/** Convert a legacy BCH P2PKH/P2SH address (1... or 3...) to cashaddr format.
 *  No-op for addresses already in cashaddr format or that aren't BCH legacy addresses. */
export function normalizeBchAddress(address: string): string {
  if (!address) return address
  const lower = address.toLowerCase()
  // Already cashaddr (with or without 'bitcoincash:' prefix, or q/p bare)
  if (lower.startsWith('bitcoincash:') || lower.startsWith('q') || lower.startsWith('p')) return address
  // Attempt Base58Check decode (legacy BCH P2PKH/P2SH)
  let payload: Buffer
  try { payload = bs58check.decode(address) } catch { return address }
  if (payload.length !== 21) return address
  const version = payload[0]
  const hash = new Uint8Array(payload.slice(1))
  let type: string
  if (version === 0x00) type = 'P2PKH'
  else if (version === 0x05) type = 'P2SH'
  else return address
  try { return cashaddrLib.encode('bitcoincash', type, hash) } catch { return address }
}

/** String-based decimal→integer to avoid floating-point precision loss */
function parseDecimalToInt(amount: string, decimals: number): number {
  const [whole = '0', frac = ''] = amount.split('.')
  const padded = (frac + '0'.repeat(decimals)).slice(0, decimals)
  return Number(whole + padded)
}

const TAG = '[txbuilder:utxo]'


// Hardcoded fee overrides for chains where API is unreliable
const HARDCODED_FEES: Record<string, { slow: number; average: number; fast: number }> = {
  'bip122:00000000001a91e3dace36e2be3bf030': { slow: 10, average: 10, fast: 10 }, // DOGE
  'bip122:4da631f2ac1bed857bd968c67c913978': { slow: 100, average: 120, fast: 150 }, // DGB
}

// Default fallback fees
const DEFAULT_FEES: Record<string, { slow: number; average: number; fast: number }> = {
  'bip122:000000000019d6689c085ae165831e93': { slow: 3, average: 5, fast: 15 }, // BTC
  'bip122:12a765e31ffd4059bada1e25190f6e98': { slow: 2, average: 3, fast: 10 }, // LTC
  'bip122:00000000001a91e3dace36e2be3bf030': { slow: 10, average: 10, fast: 10 }, // DOGE
  'bip122:000000000000000000651ef99cb9fcbe': { slow: 1, average: 1, fast: 3 }, // BCH
  'bip122:000007d91d1254d60e2dd1ae58038307': { slow: 1, average: 1, fast: 3 }, // DASH
  'bip122:00040fe8ec8471911baa1db1266ea15d': { slow: 1, average: 2, fast: 5 }, // ZEC
}

// SLIP-44 coin type by chain id
const COIN_TYPE: Record<string, number> = {
  bitcoin: 0, litecoin: 2, dogecoin: 3, dash: 5, digibyte: 20, bitcoincash: 145, zcash: 133,
}

// Purpose by scriptType
const PURPOSE: Record<string, number> = {
  p2pkh: 44, 'p2sh-p2wpkh': 49, p2wpkh: 84, p2tr: 86,
}

// Reverse: purpose → scriptType (for deriving scriptType from UTXO paths)
const PURPOSE_TO_SCRIPT: Record<number, string> = {
  44: 'p2pkh', 49: 'p2sh-p2wpkh', 84: 'p2wpkh', 86: 'p2tr',
}

// Convert a segwit address of any chain (bc1, ltc1, dgb1…) to its witness
// scriptPubKey hex. Bech32 is case-insensitive: an all-upper-case address, as QR
// codes carry it, decodes the same; a mixed-case one is invalid.
export function witnessScriptPubKeyHex(address: string): string | undefined {
  try {
    // BIP173 v0 uses Bech32; BIP350 v1+ (including P2TR) uses Bech32m.
    // Decode with both, then enforce the checksum variant required by the
    // witness version so a v1 address with an old Bech32 checksum is rejected.
    const legacy = bech32.decodeUnsafe(address)
    const isBech32m = !legacy
    const decoded = legacy || bech32m.decodeUnsafe(address)
    if (!decoded) return undefined
    const version = decoded.words[0]
    if (version == null || version < 0 || version > 16) return undefined
    if ((version === 0 && isBech32m) || (version > 0 && !isBech32m)) return undefined
    const program = (isBech32m ? bech32m : bech32).fromWords(decoded.words.slice(1))
    if (program.length < 2 || program.length > 40) return undefined
    if (version === 0 && program.length !== 20 && program.length !== 32) return undefined
    const hex = Buffer.from(Uint8Array.from(program)).toString('hex')
    const versionOpcode = version === 0 ? '00' : (0x50 + version).toString(16).padStart(2, '0')
    return `${versionOpcode}${program.length.toString(16).padStart(2, '0')}${hex}`
  } catch {
    return undefined
  }
}

// Convert a Bitcoin address to its scriptPubKey hex (for matching UTXOs by script)
export function addressToScriptPubKeyHex(address: string): string | undefined {
  try {
    if (address.startsWith('bc1') || address.startsWith('tb1') ||
        address.startsWith('ltc1') || address.startsWith('tltc1')) {
      return witnessScriptPubKeyHex(address)
    }
    // Zcash t1... (P2PKH) and t3... (P2SH) — 2-byte version prefix
    if (address.startsWith('t1') || address.startsWith('t3')) {
      const payload = bs58check.decode(address)
      if (payload.length < 22) return undefined
      const hash = Buffer.from(payload.slice(2)).toString('hex')
      if (address.startsWith('t1')) return `76a914${hash}88ac`
      if (address.startsWith('t3')) return `a914${hash}87`
      return undefined
    }
    // Base58Check addresses (1..., 3..., L..., D..., X..., etc.)
    const payload = bs58check.decode(address)
    const version = payload[0]
    const hash = Buffer.from(payload.slice(1)).toString('hex')
    if (version === 0x00 || version === 0x1e || version === 0x30 || version === 0x4c) {
      // p2pkh: BTC(0x00), DOGE(0x1e), LTC(0x30), DASH(0x4c)
      return `76a914${hash}88ac`
    }
    if (version === 0x05 || version === 0x16 || version === 0x32) {
      // p2sh: BTC(0x05), DOGE(0x16), LTC(0x32)
      return `a914${hash}87`
    }
    return undefined
  } catch {
    return undefined
  }
}

// Extract scriptPubKey hex from a UTXO's embedded tx data
function getUtxoScriptPubKeyHex(utxo: any): string | undefined {
  return utxo.tx?.vout?.[utxo.vout]?.scriptPubKey?.hex
}

// Derive scriptType from xpub prefix (Pioneer SDK pattern)
function getScriptTypeFromXpub(xpub: string): string | undefined {
  // BTC
  if (xpub.startsWith('zpub')) return 'p2wpkh'
  if (xpub.startsWith('ypub')) return 'p2sh-p2wpkh'
  if (xpub.startsWith('xpub')) return 'p2pkh'
  // DOGE (dgub), BCH, DASH (drkp) — all legacy p2pkh
  if (xpub.startsWith('dgub') || xpub.startsWith('drkp')) return 'p2pkh'
  // LTC
  if (xpub.startsWith('Mtub')) return 'p2sh-p2wpkh'
  if (xpub.startsWith('Ltub')) return 'p2pkh'
  return undefined // unknown prefix — let caller fall back
}

// Derive scriptType from a BIP44/49/84 path string like "m/84'/0'/0'/0/1"
function getScriptTypeFromPath(path: string): string | undefined {
  const match = path.match(/^m\/(\d+)'\//)
  if (!match) return undefined
  return PURPOSE_TO_SCRIPT[parseInt(match[1], 10)]
}

/** Derive scriptType from an account path's purpose element. Authoritative where
 * the xpub prefix is not: BIP86 deliberately kept the ordinary `xpub` version
 * bytes, so getScriptTypeFromXpub() answers p2pkh for a Taproot account and the
 * change output would be built at m/44'. */
export function getScriptTypeFromAccountPath(accountPath?: number[]): string | undefined {
  if (!accountPath?.length) return undefined
  return PURPOSE_TO_SCRIPT[accountPath[0] - 0x80000000]
}

export interface XpubInfo {
  xpub: string
  scriptType: string
  accountPath: number[]
}

export interface BuildUtxoParams {
  to: string
  amount: string   // human-readable (e.g. "0.001")
  memo?: string
  feeLevel?: number // 1-2=slow, 3-4=avg, 5+=fast (default 5)
  isMax?: boolean
  xpub?: string    // primary xpub for UTXO lookup (single-xpub chains or change address)
  allXpubs?: XpubInfo[]  // aggregate UTXOs across script types and accounts
  scriptTypeOverride?: string // BTC multi-account: override chain default scriptType
  accountPath?: number[] // BTC multi-account: account-level path [purpose+H, coinType+H, account+H]
  satPerVByte?: number   // custom (free-form) fee rate — overrides feeLevel preset
  isSwapDeposit?: boolean
  /** Strict mode, for the watch-only PSBT build (BTC only): every chain read goes through
   *  this backend (index.ts passes getBtcBackend()), and anything the builder would
   *  otherwise guess (fee rate, change index, input path, previous tx) throws instead. */
  strictBackend?: BtcBackend
}

/** A repeated outpoint is not a second balance. Its owning account would
 * also be ambiguous, so neither MAX nor an exact deposit may use it. */
function assertUniqueOutpoints(utxos: Array<{ txid: string; vout: number }>) {
  const seen = new Set<string>()
  for (const input of utxos) {
    const id = `${input.txid.toLowerCase()}:${input.vout}`
    if (seen.has(id)) throw new Error('Duplicate unspent output in account data. Refresh your balance and try again.')
    seen.add(id)
  }
}

/** Never offer zero-satoshi outputs to ordinary UTXO coin selection.
 *
 * DigiDollar represents value in metadata attached to a zero-satoshi P2TR
 * output. Spending one as a normal DGB input destroys the associated DD. The
 * rule is safe for every UTXO chain: a zero-value input can only add fee weight.
 */
export function filterPositiveValueUtxos(utxos: any[]): any[] {
  return utxos.filter((utxo) => Number(utxo?.value) > 0)
}

/** Resolve fee rates (sat/vByte). BTC self-host reads the node; everything else
 *  uses Pioneer's fee API (sat/kB → sat/vB conversion), falling back to defaults. */
async function resolveFeeRates(
  pioneer: any, chain: ChainDef, strictBackend?: BtcBackend,
): Promise<{ slow: number; average: number; fast: number }> {
  if (HARDCODED_FEES[chain.networkId]) return HARDCODED_FEES[chain.networkId]
  if (strictBackend || btcSelfHostActive(chain.networkId)) {
    const backend = strictBackend || getBtcBackend()
    try { return await backend.feeRate(chain.networkId) }
    catch (error: any) {
      throw new Error(`${backend.kind} fee lookup failed; refusing to guess a fee rate: ${error?.message || error}`)
    }
  }
  try {
    const feeResp = pioneer.GetFeeRateByNetwork
      ? await pioneer.GetFeeRateByNetwork({ networkId: chain.networkId })
      : await pioneer.GetFeeRate({ networkId: chain.networkId })
    const data = feeResp?.data || {}
    const vals = [data.slow, data.average, data.fast, data.fastest].filter(Boolean)
    const needsConversion = vals.some((v: number) => v > 500) // sat/kB → sat/vB
    return {
      slow: (data.slow || data.average || 5) / (needsConversion ? 1000 : 1),
      average: (data.average || data.fast || 10) / (needsConversion ? 1000 : 1),
      fast: (data.fastest || data.fast || data.average || 15) / (needsConversion ? 1000 : 1),
    }
  } catch {
    return DEFAULT_FEES[chain.networkId] || { slow: 3, average: 5, fast: 15 }
  }
}

export async function selfHostChangeIndex(
  backend: Pick<BtcBackend, 'kind' | 'addressIndices'>,
  query: { network: string; xpub: string; scriptType?: string },
  needsChange: boolean,
): Promise<number> {
  if (!needsChange) return 0
  if (!backend.addressIndices) {
    throw new Error(
      `${backend.kind} cannot prove an unused change address from the current UTXO set. ` +
      `Use Blockbook for normal sends, or construct a no-change transaction. KeepKey Desktop will not reuse a guessed change index.`,
    )
  }
  const discovered = await backend.addressIndices(query)
  if (!discovered.discoveryAvailable || !Number.isSafeInteger(discovered.changeIndex) || discovered.changeIndex < 0) {
    throw new Error(`${backend.kind} did not return a trustworthy unused change index; refusing to build the transaction.`)
  }
  return discovered.changeIndex
}

/** Fetch UTXOs for a single xpub, tag each with its scriptType and source accountPath */
async function fetchUtxosForXpub(
  pioneer: any, network: string, xpub: string, defaultScriptType: string,
  sourceAccountPath?: number[], strictBackend?: BtcBackend,
): Promise<any[]> {
  console.log(`${TAG} Fetching UTXOs: network=${network}, xpub=${xpub.slice(0, 20)}...`)
  if (strictBackend || btcSelfHostActive(network)) {
    const backend = strictBackend || getBtcBackend()
    const raw = await backend.listUnspent({ network, xpub, scriptType: defaultScriptType })
    const utxos = filterPositiveValueUtxos(raw).map((u) => ({
      txid: u.txid, vout: u.vout, value: Number(u.value),
      path: u.path, address: u.address, hex: u.hex,
      scriptType: u.scriptType || (u.path ? getScriptTypeFromPath(u.path) : undefined) || defaultScriptType,
      ...(sourceAccountPath ? { _sourceAccountPath: sourceAccountPath } : {}),
    }))
    console.log(`${TAG} ${xpub.slice(0, 8)}...: ${utxos.length} UTXOs via ${backend.kind} backend, ${utxos.reduce((s, u) => s + u.value, 0) / 1e8}`)
    return utxos
  }
  const discoveryKey = utxoDiscoveryKey(xpub, defaultScriptType)
  const resp = await pioneer.ListUnspent({ network, xpub: discoveryKey })
  console.log(`${TAG} ListUnspent raw: ${JSON.stringify(resp)?.slice(0, 300)}`)
  const rawUtxos = unwrapUtxos(assertPioneerSuccess(resp, 'ListUnspent'))
  const utxos = filterPositiveValueUtxos(rawUtxos).map(u => ({ ...u }))
  if (utxos.length !== rawUtxos.length) {
    console.warn(`${TAG} Ignoring ${rawUtxos.length - utxos.length} zero-value UTXO(s); they may carry protocol assets such as DigiDollar`)
  }
  for (const u of utxos) {
    u.value = Number(u.value)
    // Litecoin issued both legacy and native SegWit addresses on m/44'/2'.
    // Only the originating key distinguishes them. Keep this through fee
    // estimation, path enrichment and the final signing payload.
    u._sourceScriptType = network === LTC_NETWORK_ID && sourceAccountPath ? defaultScriptType : undefined
    u.scriptType = u._sourceScriptType || u.scriptType || (u.path ? getScriptTypeFromPath(u.path) : undefined) || defaultScriptType
    // Tag with source xpub's account path so input preparation can rewrite correctly
    u._sourceAccountPath = sourceAccountPath
  }
  console.log(`${TAG} ${xpub.slice(0, 8)}...: ${utxos.length} UTXOs, ${utxos.reduce((s: number, u: any) => s + u.value, 0) / 1e8}`)
  return utxos
}

// coinselect sizes every input as P2PKH and every output as 25 bytes unless
// told otherwise. Script bytes beyond its 41-byte input base, in vbytes.
const INPUT_SCRIPT_VBYTES: Record<string, number> = { p2pkh: 107, 'p2sh-p2wpkh': 50, p2wpkh: 27, p2tr: 17 }

// coinselect sizes the change it adds as P2PKH (25 script bytes). A P2TR change
// script is 34 bytes; the others are smaller, and overpaying them is harmless.
const P2TR_CHANGE_EXTRA_VBYTES = 34 - 25

/** coinselect / coinselect-split with real input and output sizes, counting the
 * OP_RETURN memo output (removed again from the result: it is added at build).
 * changeScriptType is the account's own script type, which its change pays to. */
export function selectUtxoCoins(utxos: any[], to: string, satoshis: number, feeRate: number, isMax: boolean, memo?: string, changeScriptType?: string) {
  const original = new Map<any, any>()
  const inputs = utxos.map(u => {
    const sized = { ...u, script: { length: INPUT_SCRIPT_VBYTES[u.scriptType] ?? 107 } }
    original.set(sized, u)
    return sized
  })
  const spk = addressToScriptPubKeyHex(to)
  const spend: any = isMax ? { address: to } : { address: to, value: satoshis }
  if (spk) spend.script = { length: spk.length / 2 }
  const outputs: any[] = [spend]
  const memoBytes = memo?.trim() ? Buffer.byteLength(memo.trim(), 'utf8') : 0
  if (memoBytes) outputs.push({ value: 0, opReturn: true, script: { length: 1 + (memoBytes <= 75 ? 1 : memoBytes <= 255 ? 2 : 3) + memoBytes } })
  const result: any = isMax ? coinSelectSplit(inputs, outputs, feeRate) : coinSelect(inputs, outputs, feeRate)
  if (result?.outputs) result.outputs = result.outputs.filter((o: any) => !o.opReturn).map(({ script: _script, ...o }: any) => o)
  if (result?.inputs) result.inputs = result.inputs.map((i: any) => original.get(i) ?? i)
  // coinselect only adds change above 148 × rate, so it always covers the 9 vB.
  const change = result?.outputs?.find((o: any) => !o.address)
  if (change && changeScriptType === 'p2tr') {
    change.value -= P2TR_CHANGE_EXTRA_VBYTES * feeRate
    result.fee += P2TR_CHANGE_EXTRA_VBYTES * feeRate
  }
  return result
}

// DOGE consensus: 1 DOGE minimum fee; change under 0.01 DOGE is dust.
const DOGE_MIN_FEE = 100000000
const DOGE_DUST = 1000000

/** Raise a DOGE fee to the 1-DOGE minimum (mutates outputs, returns the fee).
 * Change pays first. The spend output pays only when canReduceSpend (MAX); an
 * exact amount, a swap deposit included, is never cut. */
export function enforceDogeMinFee(outputs: any[], fee: number, canReduceSpend: boolean): number {
  if (fee >= DOGE_MIN_FEE) return fee
  const increase = DOGE_MIN_FEE - fee
  const changeIdx = outputs.findIndex((o: any) => !o.address)
  if (changeIdx >= 0 && outputs[changeIdx].value >= increase) {
    outputs[changeIdx].value -= increase
    if (outputs[changeIdx].value >= DOGE_DUST) return DOGE_MIN_FEE
    const dust = outputs[changeIdx].value
    outputs.splice(changeIdx, 1)
    return DOGE_MIN_FEE + dust
  }
  const spendIdx = outputs.findIndex((o: any) => o.address)
  if (canReduceSpend && spendIdx >= 0 && outputs[spendIdx].value > increase + DOGE_DUST) {
    outputs[spendIdx].value -= increase
    return DOGE_MIN_FEE
  }
  throw new Error(balanceErrorMessage('dogeMinimumFee'))
}

/** DOGE coin selection that pays the 1-DOGE minimum fee. When an exact amount's
 * change cannot pay it, select again with the minimum added to the target and
 * return that headroom as change, so the spend output stays exactly the amount
 * (a swap router refunds a short deposit). Shared by build and estimate. */
export function selectDogeCoins(utxos: any[], to: string, satoshis: number, feeRate: number, isMax: boolean, memo?: string): any {
  const result = selectUtxoCoins(utxos, to, satoshis, feeRate, isMax, memo)
  if (!result?.inputs) return result
  try {
    result.fee = enforceDogeMinFee(result.outputs, result.fee, isMax)
    return result
  } catch (e) {
    if (isMax) throw e
  }
  const wider = selectUtxoCoins(utxos, to, satoshis + DOGE_MIN_FEE, feeRate, false, memo)
  if (!wider?.inputs) {
    // A MAX quote priced exactly this amount by spending every coin, small ones too: build it the same way.
    const all = selectDogeCoins(utxos, to, satoshis, feeRate, true, memo)
    if (all?.outputs?.length !== 1 || all.outputs[0].value !== satoshis) throw new Error(balanceErrorMessage('dogeMinimumFee'))
    return all
  }
  wider.outputs.find((o: any) => o.address).value = satoshis
  const change = wider.outputs.find((o: any) => !o.address)
  if (change) change.value += DOGE_MIN_FEE
  else wider.outputs.push({ value: DOGE_MIN_FEE })
  wider.fee = enforceDogeMinFee(wider.outputs, wider.fee, false)
  return wider
}

/** Estimate the miner fee for a UTXO send without building the full tx.
 *  Runs steps 1-3 of buildUtxoTx (fetch UTXOs + fee rate + coin selection) and
 *  returns the fee in satoshis and the net spendable amount. Returns null on any
 *  error so callers can safely degrade to no-estimate. */
/** Every spendable-looking ZEC output is still confirming. The build and the
 *  MAX estimate must tell the user the same thing: wait, nothing is missing. */
export class ZcashFundsLockedError extends Error {}
function zcashLockedError(maturity: { nextUnlockConfirmations: number | null }): ZcashFundsLockedError {
  return new ZcashFundsLockedError(
    `Zcash funds are locked while confirming ` +
    `(${maturity.nextUnlockConfirmations ?? 0}/${ZCASH_MIN_CONFIRMATIONS} blocks). ` +
    `Wait for ${ZCASH_MIN_CONFIRMATIONS} confirmations and try again.`,
  )
}

export async function estimateUtxoFee(
  pioneer: any,
  chain: ChainDef,
  params: Pick<BuildUtxoParams, 'to' | 'amount' | 'feeLevel' | 'isMax' | 'xpub' | 'allXpubs' | 'scriptTypeOverride' | 'accountPath' | 'satPerVByte' | 'memo'>,
): Promise<{ feeSat: number; netSat: number } | null> {
  try {
    const { to, feeLevel = 5, isMax = false, xpub, allXpubs, scriptTypeOverride, accountPath, satPerVByte, memo } = params
    const primaryXpub = xpub || allXpubs?.[0]?.xpub
    if (!primaryXpub) return null
    const scriptType = scriptTypeOverride || getScriptTypeFromAccountPath(accountPath)
      || getScriptTypeFromXpub(primaryXpub) || chain.scriptType || 'p2pkh'

    let utxos: any[]
    if (allXpubs && allXpubs.length > 0) {
      const settled = await Promise.allSettled(
        allXpubs.map(x => fetchUtxosForXpub(pioneer, chain.networkId, x.xpub, x.scriptType, x.accountPath))
      )
      // A partial set produces a confidently wrong fee and net-spendable figure.
      // Callers already degrade gracefully on null, so no estimate beats a lie.
      if (settled.some(r => r.status === 'rejected')) return null
      utxos = settled.flatMap(r => r.status === 'fulfilled' ? r.value : [])
      assertUniqueOutpoints(utxos)
    } else {
      utxos = await fetchUtxosForXpub(pioneer, chain.networkId, primaryXpub, scriptType, accountPath)
    }
    utxos = pendingUtxos.available(chain.networkId, utxos)
    // Quote against the same set buildUtxoTx will actually spend, or the
    // estimate covers immature outputs the build then refuses.
    if (chain.id === 'zcash') {
      const tip = await zcashTipHeight()
      const maturity = summarizeZcashMaturity(utxos, tip)
      utxos = filterSpendableZcashUtxos(utxos, tip)
      if (!utxos.length && maturity.lockedCount > 0) throw zcashLockedError(maturity)
    }
    if (!utxos.length) return null

    const feeRates = await resolveFeeRates(pioneer, chain)
    const effectiveFeeRate = satPerVByte && satPerVByte > 0
      ? Math.max(1, Math.ceil(satPerVByte))
      : Math.max(3, Math.ceil(feeLevel <= 2 ? feeRates.slow : feeLevel <= 4 ? feeRates.average : feeRates.fast))

    const satoshis = parseDecimalToInt(params.amount, chain.decimals)
    const result = chain.id === 'zcash'
      ? selectZcashCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo)
      : chain.id === 'dogecoin'
        ? selectDogeCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo)
        : selectUtxoCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo, scriptType)

    if (!result?.inputs || result.fee == null) return null
    const totalIn = result.inputs.reduce((s: number, i: any) => s + i.value, 0)
    let feeSat: number = result.fee
    // ZIP-317: coinSelectSplit uses sat/byte which produces fees far below the
    // ZIP-317 floor. Apply the same enforcement here so netSat matches what
    // buildUtxoTx will actually produce — otherwise the re-quote under-estimates
    // the fee and the deposit address is quoted for more than we can deliver.
    if (chain.id === 'zcash') {
      // Same memo-output accounting as buildUtxoTx — OP_RETURN adds a vout.
      const memoOut = memo && memo.trim() ? 1 : 0
      const logicalActions = Math.max(result.inputs.length, (result.outputs?.length ?? 1) + memoOut)
      const zip317Fee = 5000 * Math.max(2, logicalActions)
      if (feeSat < zip317Fee) feeSat = zip317Fee
    }
    return { feeSat, netSat: totalIn - feeSat }
  } catch (e) {
    if (e instanceof ZcashFundsLockedError) throw e
    return null
  }
}

export async function buildUtxoTx(
  pioneer: any,
  chain: ChainDef,
  params: BuildUtxoParams,
) {
  const { memo, feeLevel = 5, isMax = false, xpub, allXpubs, scriptTypeOverride, accountPath, satPerVByte, isSwapDeposit = false, strictBackend } = params
  if (chain.id === 'zcash' && memo?.trim()) {
    if (isSwapDeposit) throw new Error(ZCASH_SWAP_MEMO_UNSUPPORTED)
    throw new Error(balanceErrorMessage('zcashMemo'))
  }
  const strict = !!strictBackend
  if (strict && chain.networkId !== BTC_NETWORK_ID) throw new Error(`${TAG} strict build is Bitcoin mainnet only`)
  // Chain tip for ZEC maturity + consensus branch selection; null when the
  // sidecar isn't running, which transparent sends don't require.
  let zcashTip: number | null = null
  // BCH: NEAR Intents (and some other providers) return legacy P2PKH/P2SH addresses
  // (starting with '1'/'3'). The KeepKey firmware requires cashaddr format — convert.
  const to = chain.id === 'bitcoincash' ? normalizeBchAddress(params.to) : params.to
  if (to !== params.to) console.log(`${TAG} BCH address normalized: ${params.to} → ${to}`)

  if (!xpub && (!allXpubs || !allXpubs.length)) throw new Error(`${TAG} xpub required for UTXO chain ${chain.coin}`)

  // scriptType resolution: explicit override > account-path purpose > xpub prefix >
  // chain default > p2pkh. The path outranks the prefix because a BIP86 account
  // carries ordinary `xpub` bytes and would otherwise resolve to p2pkh.
  const primaryXpub = xpub || allXpubs![0].xpub
  const scriptType = scriptTypeOverride || getScriptTypeFromAccountPath(accountPath)
    || getScriptTypeFromXpub(primaryXpub) || chain.scriptType || 'p2pkh'
  console.log(`${TAG} scriptType=${scriptType} (override=${scriptTypeOverride}, account-path=${getScriptTypeFromAccountPath(accountPath)}, xpub-prefix=${getScriptTypeFromXpub(primaryXpub)}, chain-default=${chain.scriptType})`)
  const coinType = COIN_TYPE[chain.id]
  if (coinType === undefined) throw new Error(`No coin type for ${chain.coin}; refusing to guess where its change goes`)
  const purpose = PURPOSE[scriptType] ?? 84

  // Account index: extract from accountPath if provided (for BTC multi-account)
  const accountIndex = accountPath ? (accountPath[2] - 0x80000000) : 0
  if (accountPath) {
    console.log(`${TAG} Using accountPath=[${accountPath.join(',')}] → accountIndex=${accountIndex}`)
  }

  // 1. Fetch UTXOs — aggregate from all xpubs if provided, otherwise single xpub
  let utxos: any[]
  // Tolerating a failed xpub (below) keeps a send buildable, but it also means
  // `utxos` may be a strict subset of what the wallet holds. Every downstream
  // statement about the total has to know that, or it asserts a number it
  // cannot back — the same failed-fetch-reads-as-zero class as #411/#414.
  let unreachableXpubs = 0
  if (allXpubs && allXpubs.length > 0) {
    console.log(`${TAG} Multi-xpub aggregation: ${allXpubs.length} xpubs`)
    // Finding 5: tolerate individual xpub failures — use allSettled
    const settled = await Promise.allSettled(
      allXpubs.map(x => fetchUtxosForXpub(pioneer, chain.networkId, x.xpub, x.scriptType, x.accountPath))
    )
    utxos = []
    for (let i = 0; i < settled.length; i++) {
      if (settled[i].status === 'fulfilled') {
        utxos.push(...(settled[i] as PromiseFulfilledResult<any[]>).value)
      } else {
        unreachableXpubs++
        console.warn(`${TAG} ListUnspent failed for ${allXpubs[i].xpub.slice(0, 12)}...: ${(settled[i] as PromiseRejectedResult).reason?.message}`)
      }
    }
    assertUniqueOutpoints(utxos)
    // "Send max" means "spend everything". With an account we could not read,
    // the sweep would silently leave those coins behind and still call itself
    // max — a wrong amount signed by the user, not merely a wrong message.
    if (unreachableXpubs > 0 && isMax) {
      throw new Error(
        `Cannot send max: ${unreachableXpubs} of ${allXpubs.length} ${chain.coin} accounts could not be reached, ` +
        `so the full balance is unknown. Try again once the balance server responds.`,
      )
    }
  } else {
    utxos = await fetchUtxosForXpub(pioneer, chain.networkId, primaryXpub, scriptType, accountPath || undefined, strictBackend)
  }
  // Check after all the account reads complete. An earlier read can go stale
  // while another account is still loading.
  utxos = pendingUtxos.available(chain.networkId, utxos)
  if (chain.id === 'zcash') {
    zcashTip = await zcashTipHeight()
    const tipHeight = zcashTip
    const maturity = summarizeZcashMaturity(utxos, tipHeight)
    const allZcashUtxos = utxos
    utxos = filterSpendableZcashUtxos(allZcashUtxos, tipHeight)
    if (maturity.lockedCount > 0) {
      console.log(
        `${TAG} ZEC maturity: ${utxos.length} spendable, ${maturity.lockedCount} locked ` +
        `(${maturity.nextUnlockConfirmations ?? 0}/${ZCASH_MIN_CONFIRMATIONS} confirmations)`,
      )
    }
    // Distinguish "locked, come back later" from "you have nothing" — the
    // generic message below would send the user hunting for a missing balance.
    if (utxos.length === 0 && maturity.lockedCount > 0) {
      throw zcashLockedError(maturity)
    }
  }
  // An empty set means "you have nothing" only when we actually managed to look.
  // Otherwise the "still confirming" advice below invents an explanation for a
  // network failure and sends the user off to wait for a nonexistent tx.
  if (!utxos.length && unreachableXpubs > 0) {
    throw new Error(
      `Unable to read your ${chain.coin} balance — ${unreachableXpubs} account lookup(s) failed. ` +
      `This is a balance server problem, not an empty wallet. Try again in a moment.`,
    )
  }
  if (!utxos.length) throw new Error(balanceErrorMessage('noConfirmedUtxos', { coin: chain.coin, symbol: chain.symbol }))

  // Diagnostic: dump raw UTXO[0]
  if (utxos.length > 0) {
    const { tx, hex, ...utxoMeta } = utxos[0]
    console.log(`${TAG} UTXO[0] meta: ${JSON.stringify(utxoMeta)}`)
  }
  console.log(`${TAG} Found ${utxos.length} UTXOs total, ${utxos.reduce((s: number, u: any) => s + u.value, 0) / 1e8} ${chain.symbol}`)
  for (const u of utxos) {
    console.log(`${TAG}   UTXO ${u.txid?.slice(0, 12)}...:${u.vout} value=${u.value} scriptType=${u.scriptType} path=${u.path || 'NONE'} addr=${u.address || 'NONE'} hasHex=${!!u.hex || !!u.txHex}`)
  }

  // 2. Get fee rate
  const feeRates = await resolveFeeRates(pioneer, chain, strictBackend)

  const effectiveFeeRate = satPerVByte && satPerVByte > 0
    ? Math.max(1, Math.ceil(satPerVByte)) // custom rate — user's explicit choice (consensus floors still apply below)
    : Math.max(
        3, // min relay fee
        Math.ceil(feeLevel <= 2 ? feeRates.slow : feeLevel <= 4 ? feeRates.average : feeRates.fast),
      )
  console.log(`${TAG} Fee rate: ${effectiveFeeRate} sat/vB (level=${feeLevel}${satPerVByte ? ', custom' : ''})`)

  // 3. Coin selection (string-based to avoid float precision loss)
  const satoshis = parseDecimalToInt(params.amount, chain.decimals)
  // DOGE: the 1-DOGE consensus minimum fee is paid inside selection.
  const result = chain.id === 'zcash'
      ? selectZcashCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo, isSwapDeposit)
      : chain.id === 'dogecoin'
        ? selectDogeCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo)
        : selectUtxoCoins(utxos, to, satoshis, effectiveFeeRate, isMax, memo, scriptType)

  if (!result?.inputs) {
    const total = utxos.reduce((s: number, u: any) => s + u.value, 0)
    // "have X" is a claim about the whole wallet. With an unreachable account
    // it is a claim about a subset, and the user gets told they are short on a
    // wallet that is not — exactly the "Insufficient ETH ... have 0" report
    // that started this. Name the gap instead of quoting a number.
    if (total < satoshis && unreachableXpubs > 0) {
      throw new Error(
        `Cannot verify your ${chain.coin} balance — ${unreachableXpubs} account lookup(s) failed, ` +
        `so the ${total / 1e8} ${chain.symbol} found so far may not be all of it. Try again in a moment.`,
      )
    }
    if (total < satoshis) throw new Error(balanceErrorMessage('amount', { have: total / 1e8, need: satoshis / 1e8, symbol: chain.symbol }))
    throw new Error(balanceErrorMessage('amountAndUtxoFee'))
  }

  let { inputs, outputs, fee } = result

  // ZEC: enforce ZIP-317 minimum fee (NU5+ consensus rule)
  // fee = 5000 × max(grace_actions, logical_actions) where grace_actions = 2
  // logical_actions = max(transparent_inputs, transparent_outputs)
  // coinselect uses sat/byte which produces fees far below the ZIP-317 floor.
  if (chain.id === 'zcash') {
    // +1 output when a memo is present: the OP_RETURN vout is appended at
    // broadcast time (opReturnData below), AFTER coin selection — and ZIP-317
    // counts every transparent output. Missing it left memo txs exactly one
    // action unpaid → node rejects with "tx unpaid action limit exceeded".
    const memoOut = memo && memo.trim() ? 1 : 0
    const logicalActions = Math.max(inputs.length, outputs.length + memoOut)
    const zip317Fee = 5000 * Math.max(2, logicalActions)
    if (fee < zip317Fee) {
      const increase = zip317Fee - fee
      const changeIdx = outputs.findIndex((o: any) => !o.address)
      if (changeIdx >= 0 && outputs[changeIdx].value >= increase) {
        outputs[changeIdx].value -= increase
        if (outputs[changeIdx].value < 5000) {
          // Change is dust — consolidate into fee
          fee = zip317Fee + outputs[changeIdx].value
          outputs.splice(changeIdx, 1)
        } else {
          fee = zip317Fee
        }
      } else if (isMax || memo) {
        // Only reduce the spend output for sendMax or swap deposits (memo present).
        // For exact-amount user sends, fail instead of silently reducing the amount.
        const spendIdx = outputs.findIndex((o: any) => o.address)
        if (spendIdx >= 0 && outputs[spendIdx].value > increase + 5000) {
          outputs[spendIdx].value -= increase
          fee = zip317Fee
        } else {
          throw new Error(balanceErrorMessage('zcashMinimumFee', { zats: zip317Fee, actions: logicalActions }))
        }
      } else {
        throw new Error(balanceErrorMessage('zcashMinimumFeeExact', { zats: zip317Fee, actions: logicalActions }))
      }
      console.log(`${TAG} ZEC: enforced ZIP-317 fee = ${fee} zats (${logicalActions} actions, min ${zip317Fee})`)
    }
  }

  // Change below the node's dust limit makes the whole tx non-standard, and
  // coinselect's own threshold (148 × rate) sits under it at low rates. Zcash
  // selection already keeps change at 5000 zats or more.
  if (chain.id !== 'zcash') {
    const dustLimit = changeDustLimit(chain.id, scriptType)
    const folded = foldDustChange(outputs, fee, dustLimit)
    if (folded.folded > 0) {
      console.log(`${TAG} Change of ${formatBaseUnits(folded.folded, chain.decimals)} ${chain.symbol} is under the ${formatBaseUnits(dustLimit, chain.decimals)} ${chain.symbol} dust limit — added to the fee`)
      outputs = folded.outputs
      fee = folded.fee
    }

    // A spend output under the limit cannot be folded away: the node would
    // refuse the signed tx at broadcast. Coinselect never checks it for exact
    // sends, and split (MAX) only checks 148 × rate. Refuse before signing.
    for (const output of outputs) {
      if (!output.address) continue
      // addressToScriptPubKeyHex reads segwit only for lower-case bc1/tb1/ltc1/tltc1;
      // a DigiByte dgb1… or an upper-case address from a QR code would get the
      // larger P2PKH limit and a valid send would be refused (KEEPKEY-162).
      const script = addressToScriptPubKeyHex(output.address) ?? witnessScriptPubKeyHex(output.address)
      const limit = outputDustLimit(chain.id, script)
      if (output.value < limit) {
        throw new Error(dustErrorMessage(isMax ? 'maxAfterFees' : 'amount', formatBaseUnits(limit, chain.decimals), chain.symbol))
      }
    }
  }

  // 4. Get pubkey info — used for both address→path lookup AND change address index
  //    Aggregate across all xpubs when multi-xpub mode
  let changeAddressIndex = 0
  const addressToPath = new Map<string, string>()
  // BTC self-host: no Pioneer metadata. UTXOs already carry `path` (Blockbook/Core
  // provide it), so the address→path enrichment below is a no-op. Change discovery
  // must still use full address history: deriving from current UTXOs can reuse an
  // address that was previously spent. Blockbook supports it; Core scantxoutset does
  // not, so a Core transaction requiring change fails closed.
  const btcSelfHost = strict || btcSelfHostActive(chain.networkId)
  // Only the primary key supplies the change index. Litecoin swaps usually
  // have all paths from ListUnspent already, including on tracked accounts.
  const needsEnrichment = inputs.some((input: any) => !input.path)
  const queryCandidates = allXpubs?.length && (needsEnrichment || chain.id !== 'litecoin' || !isSwapDeposit)
    ? [{ xpub: primaryXpub, scriptType }, ...allXpubs.map(x => ({ xpub: x.xpub, scriptType: x.scriptType }))]
    : [{ xpub: primaryXpub, scriptType }]
  const xpubsToQuery = btcSelfHost ? [] : [...new Map(
    queryCandidates.map(q => [utxoDiscoveryKey(q.xpub, q.scriptType), q]),
  ).values()]
  if (btcSelfHost) {
    const backend = strictBackend || getBtcBackend()
    changeAddressIndex = await selfHostChangeIndex(
      backend,
      { network: chain.networkId, xpub: primaryXpub, scriptType },
      outputs.some((output: any) => !output.address),
    )
    console.log(`${TAG} Backend change index via ${backend.kind}: ${changeAddressIndex}`)
  }
  const discoveredChangeIndex = changeAddressIndex
  for (const query of xpubsToQuery) {
    const qXpub = query.xpub
    const discoveryKey = utxoDiscoveryKey(qXpub, query.scriptType)
    try {
      const pubkeyInfo = (await pioneer.GetPubkeyInfo({ network: chain.networkId, xpub: discoveryKey }))?.data
      if (pubkeyInfo?.tokens) {
        let maxUsed = -1
        for (const token of pubkeyInfo.tokens) {
          if (token.path && token.name) addressToPath.set(token.name, token.path)
          if (token.path && token.address && token.address !== token.name) {
            addressToPath.set(token.address, token.path)
          }
          // Change address index — only from primary xpub's change paths
          if (qXpub === primaryXpub && token.path && token.transfers > 0) {
            const parts = token.path.split('/')
            // A hardened or out-of-range segment is not a real change address; skip it (audit v6 H8).
            if (parts.length === 6 && parts[4] === '1' && /^\d+$/.test(parts[5])) {
              const idx = Number(parts[5])
              if (isAccountIndex(idx) && idx > maxUsed) maxUsed = idx
            }
          }
        }
        if (qXpub === primaryXpub) changeAddressIndex = maxUsed + 1
      }
    } catch {
      console.warn(`${TAG} GetPubkeyInfo failed for ${qXpub.slice(0, 12)}...`)
    }
  }
  console.log(`${TAG} Built address→path lookup: ${addressToPath.size} entries (from ${xpubsToQuery.length} xpubs)`)

  // Enrich UTXOs that lack path by matching against GetPubkeyInfo
  // Strategy 1: direct address match
  // Strategy 2: scriptPubKey hex match (robust — works even when address field missing)
  //
  // Build scriptPubKeyHex → path lookup from GetPubkeyInfo tokens
  const scriptToPath = new Map<string, string>()
  for (const [addr, path] of addressToPath) {
    const spkHex = addressToScriptPubKeyHex(addr)
    if (spkHex) scriptToPath.set(spkHex, path)
  }
  console.log(`${TAG} Built scriptPubKey→path lookup: ${scriptToPath.size} entries`)

  let enriched = 0
  for (const u of utxos) {
    if (u.path) continue // already has path

    // Strategy 1: direct address field match
    if (u.address && addressToPath.has(u.address)) {
      u.path = addressToPath.get(u.address)!
      u.scriptType = u._sourceScriptType || getScriptTypeFromPath(u.path) || u.scriptType
      enriched++
      continue
    }

    // Strategy 2: match by scriptPubKey hex from tx.vout
    const spkHex = getUtxoScriptPubKeyHex(u)
    if (spkHex && scriptToPath.has(spkHex)) {
      u.path = scriptToPath.get(spkHex)!
      u.scriptType = u._sourceScriptType || getScriptTypeFromPath(u.path) || u.scriptType
      enriched++
      console.log(`${TAG} Matched UTXO ${u.txid?.slice(0, 12)}...:${u.vout} by scriptPubKey → path=${u.path}`)
      continue
    }

    // Log what we have for debugging
    console.warn(`${TAG} Could not resolve path for UTXO ${u.txid?.slice(0, 12)}...:${u.vout} addr=${u.address || 'NONE'} spk=${spkHex?.slice(0, 20) || 'NONE'}`)
  }
  if (enriched > 0) {
    console.log(`${TAG} Enriched ${enriched}/${utxos.length} UTXOs with paths from GetPubkeyInfo`)
  }
  const stillMissing = utxos.filter((u: any) => !u.path)
  if (stillMissing.length > 0) {
    console.warn(`${TAG} WARNING: ${stillMissing.length} UTXOs still missing path`)
  }

  // Collision detection — avoid change address reusing an input path
  const MAX_GAP_LIMIT = 20
  const inputPaths = new Set(inputs.map((i: any) => i.path).filter(Boolean))
  let collisionAttempts = 0
  while (collisionAttempts < MAX_GAP_LIMIT) {
    const candidate = `m/${purpose}'/${coinType}'/${accountIndex}'/1/${changeAddressIndex}`
    if (!inputPaths.has(candidate)) break
    changeAddressIndex++
    collisionAttempts++
  }
  if (collisionAttempts >= MAX_GAP_LIMIT) {
    throw new Error(`Failed to find unused change address after ${MAX_GAP_LIMIT} attempts — gap limit exceeded`)
  }
  // Electrum's change gap limit is 10: change further out than that is invisible to a watch-only
  // wallet. Only an input collision (backend history disagreeing with its own UTXOs) moves it.
  if (strict && outputs.some((o: any) => !o.address) && changeAddressIndex > discoveredChangeIndex - 1 + 10) {
    throw new Error(`Change index ${changeAddressIndex} is more than 10 past the highest used change address (${discoveredChangeIndex - 1}); refusing`)
  }

  // The change index comes from the balance server. From 2^31 up it would become a hardened element or wrap to an
  // earlier address, so refuse instead of guessing (audit v6 H8).
  if (!isAccountIndex(changeAddressIndex)) throw new Error(`Change index ${changeAddressIndex} is out of range; refusing`)
  // Change address path — use correct account index (from accountPath or default 0)
  const changeAddressNList = accountPath
    ? [...accountPath, 1, changeAddressIndex]
    : parseBip32PathStrict(`m/${purpose}'/${coinType}'/0'/1/${changeAddressIndex}`)

  // 5. Prepare inputs/outputs for hdwallet
  const preparedInputs = inputs.map((input: any) => {
    const inputScriptType = input.scriptType || scriptType
    // Per-input accountPath: from source xpub tag (multi-xpub) or global accountPath (single-xpub)
    const inputAccountPath: number[] | undefined = input._sourceAccountPath || accountPath
    let addressNList: number[]
    if (input.path) {
      const rawNList = parseBip32PathStrict(input.path)
      if (chain.id === 'litecoin' && isSwapDeposit &&
          (rawNList.length !== 5 || rawNList[3] > 1 || !isAccountIndex(rawNList[4]))) {
        throw new Error('Invalid Litecoin input derivation path. Refresh your balance and try again.')
      }
      if (inputAccountPath && rawNList.length === 5) {
        // Blockbook returns account-0 paths — rewrite first 3 segments to the
        // UTXO's own source account path (correct for both single- and multi-xpub)
        addressNList = [...inputAccountPath, rawNList[3], rawNList[4]]
      } else {
        addressNList = rawNList
      }
    } else if (strict || (chain.id === 'litecoin' && isSwapDeposit)) {
      throw new Error(`${chain.coin} backend returned UTXO ${input.txid}:${input.vout} without its derivation path; refusing to guess one`)
    } else {
      if (chain.id === 'zcash') throw new Error('Zcash requires the selected input derivation path; the balance server did not return it.')
      // No path from API — derive from this input's scriptType + account path
      const inputPurpose = PURPOSE[inputScriptType] ?? purpose
      const fb = inputAccountPath || [inputPurpose + 0x80000000, coinType + 0x80000000, 0x80000000]
      addressNList = [...fb, 0, 0]
      console.warn(`${TAG} UTXO ${input.txid?.slice(0, 12)}...:${input.vout} missing path — using fallback from scriptType=${inputScriptType}`)
    }
    return {
      addressNList,
      scriptType: inputScriptType,
      amount: String(input.value),
      vout: input.vout,
      txid: input.txid,
      hex: input.txHex || input.hex || input.tx?.hex || '',
      ...(chain.id === 'zcash' ? {
        scriptPubkey: getUtxoScriptPubKeyHex(input)
          || (typeof input.scriptPubKey === 'string' ? input.scriptPubKey : input.scriptPubKey?.hex)
          || input.script_pubkey || (input.address ? addressToScriptPubKeyHex(input.address) : undefined),
      } : {}),
    }
  })
  if (chain.id === 'litecoin' && isSwapDeposit) {
    await prepareLitecoinSwapInputs(pioneer, chain.networkId, preparedInputs)
  }
  // Strict: every input's full previous transaction comes from the backend, never ''.
  if (strictBackend) {
    const backend = strictBackend
    const prevTxs = new Map<string, string>()
    for (const inp of preparedInputs) {
      if (!prevTxs.has(inp.txid)) {
        const hex = await backend.rawTxHex({ network: chain.networkId, txid: inp.txid })
        if (!hex) throw new Error(`${backend.kind} returned no previous transaction for ${inp.txid}; refusing to build without it`)
        prevTxs.set(inp.txid, hex)
      }
      inp.hex = prevTxs.get(inp.txid)!
    }
  }

  const preparedOutputs: any[] = outputs
    .map((output: any) => {
      if (!output.value) return null
      if (output.address) {
        return { address: output.address, amount: String(output.value), addressType: 'spend' }
      }
      if (!isMax) {
        return {
          addressNList: changeAddressNList,
          scriptType,
          isChange: true,
          amount: String(output.value),
          addressType: 'change',
        }
      }
      return null
    })
    .filter(Boolean)

  // OP_RETURN memo — pass raw UTF-8 string as top-level opReturnData ONLY.
  // hdwallet-keepkey btcSignTx() does its own base64 encoding (line 296):
  //   Buffer.from(msg.opReturnData).toString("base64")
  // Do NOT add to preparedOutputs — hdwallet creates the output internally.
  // Do NOT pre-encode (hex/base64) — causes double-encoding → garbled on-chain.
  const memoRaw = memo && memo.trim() ? memo.trim() : undefined

  // Safety validation — prevent fee burn or empty transactions
  if (!preparedInputs.length) throw new Error('No inputs selected — cannot build transaction')
  pendingUtxos.assertAvailable(chain.networkId, preparedInputs)
  if (!preparedOutputs.length) throw new Error('No outputs produced — funds would be burned as fee')

  const totalIn = inputs.reduce((s: number, i: any) => s + i.value, 0)
  const totalOut = outputs.filter((o: any) => o.value).reduce((s: number, o: any) => s + o.value, 0)
  if (totalIn - totalOut !== fee) {
    throw new Error(`Input/output mismatch: ${totalIn} in - ${totalOut} out ≠ ${fee} fee`)
  }

  // Log final signing payload summary
  console.log(`${TAG} Signing payload: coin=${chain.coin}, inputs=${preparedInputs.length}, outputs=${preparedOutputs.length}, fee=${fee}`)
  for (const inp of preparedInputs) {
    console.log(`${TAG}   INPUT txid=${inp.txid?.slice(0, 12)}... vout=${inp.vout} scriptType=${inp.scriptType} path=[${inp.addressNList.join(',')}] amount=${inp.amount} hasHex=${!!inp.hex}`)
  }
  for (const out of preparedOutputs) {
    console.log(`${TAG}   OUTPUT type=${out.addressType} scriptType=${out.scriptType || 'n/a'} amount=${out.amount} addr=${out.address || 'change'}`)
  }

  return {
    coin: chain.coin,
    inputs: preparedInputs,
    outputs: preparedOutputs,
    version: chain.coin === 'Zcash' ? 6 : 1,
    locktime: 0,
    ...(chain.coin === 'Zcash' ? {
      overwintered: true,
      zcashTransparent: true,
      versionGroupId: ZCASH_V6_VERSION_GROUP_ID,
      // Private scan progress can be stale. Use the current mainnet draft
      // branch and require a live sidecar match immediately before signing.
      branchId: zcashBranchId(null),
      expiry: 0,
    } : {}),
    fee: String(fee / 10 ** chain.decimals),
    memo,
    // opReturnData at top-level — raw UTF-8 string (hdwallet base64-encodes internally)
    ...(memoRaw ? { opReturnData: memoRaw } : {}),
  }
}
