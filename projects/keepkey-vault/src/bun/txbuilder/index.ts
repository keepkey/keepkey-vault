/**
 * TX builder dispatcher — routes to chain-family builder, signs, broadcasts.
 */
import { isTokenCaip, type ChainDef } from '../../shared/chains'
import type { BuildTxParams } from '../../shared/types'
import { baseUnitsToDecimalString, decimalToBaseUnitsStrict, tokenMaxSpendableAmount, tokenMaxPrecisionReserveUnits } from '../../shared/max-send'
import { buildUtxoTx, type XpubInfo } from './utxo'
import { signUtxoTx } from './zcash-transparent'
import { isBroadcastTimeout, pendingUtxos } from './pending-utxos'
import { buildEvmTx } from './evm'
import { confirmAccountTx } from './confirm-account-tx'
import { buildCosmosTx } from './cosmos'
import { buildXrpTx } from './xrp'
import { buildTonTransfer, tonSendAmountNano, assembleTonSignedBoc, getTonSeqno, getTonWalletState, broadcastTonBoc, type TonBuildResult } from './ton'
import { buildHiveTransfer, broadcastHiveTx } from './hive'
import { associatedTokenAccount, verifySplMaxTransfer, SOLANA_LAMPORTS_PER_SIGNATURE, solanaTransferFeeLamports, solanaTransferLamportsForAmount, solanaTransferTokenProgram } from './solana'
import { signSolanaWireTransaction, validateSolanaV1SigningRequest } from '../solana-signing'
import { createRpcAltFetcher, DEFAULT_SOLANA_RPC_ENDPOINT } from '../solana-alt'
import { getSetting } from '../db'
import { getBtcBackend } from '../btc-backend'
import { canonicalTronAddress, decodeTronTransfer } from '../tron-preview'
import { getPioneerApiBase } from '../pioneer'
import { ARBITRUM_ONE_RPC } from '../evm-rpc'
import { broadcastHttpRejectionReason, broadcastRejectionReason } from './broadcast-error'
import { assertTronFeeAffordable, tronTrc20BurnSun, tronTxBandwidthBytes } from './tron-energy'
import { balanceErrorMessage } from '../../shared/send-balance-errors'

/** BTC mainnet — the only UTXO chain that broadcasts via a self-host node. */
const BTC_NETWORK_ID = 'bip122:000000000019d6689c085ae165831e93'
// Pioneer SDK instance is passed as parameter to buildTx()

export type { BuildTxParams }
export { SOLANA_LAMPORTS_PER_SIGNATURE, solanaTransferLamportsForAmount } from './solana'
export { normalizeBchAddress } from './utxo'

const TRON_SUN_PER_TRX = 1_000_000n
const TRON_NATIVE_MAX_RESERVE_SUN = TRON_SUN_PER_TRX * 11n / 10n
// `erc20` too: `tron:…/erc20:T…` CAIPs exist in swap data (swap-parsing.ts).
const TRON_TOKEN_CAIP_RE = /^tron:[^/]+\/(?:token|trc20|erc20):(.+)$/i
const KNOWN_TRON_CONTRACTS_BY_LOWERCASE = new Map([
  ['tr7nhqjekqxgtci8q8zy4pl8otszgjlj6t', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
])
// USDT on TRON; pinned so a case-damaged CAIP for it stays sendable.
// ponytail: one-entry map, add a token here only if Pioneer lowercases it too.
const TRON_FEE_LIMIT_SUN = 100_000_000n

/** Base58 is case-sensitive: return the checksum-valid spelling, or null. */
export function canonicalTronContract(supplied: string): string | null {
  return canonicalTronAddress(supplied) ?? KNOWN_TRON_CONTRACTS_BY_LOWERCASE.get(supplied.toLowerCase()) ?? null
}

/** Repair a TRON token CAIP whose base58 contract arrived case-damaged from
 * Pioneer (G3). Tries the entry's own `contract` field (if it is the same
 * address, correctly cased), then the pinned map. Unrecoverable → returned
 * as-is and logged; the builder refuses to send it. */
export function canonicalizeTronTokenCaip(caip: string, contractHint?: string): string {
  const match = caip.match(TRON_TOKEN_CAIP_RE)
  if (!match || canonicalTronAddress(match[1])) return caip
  const hinted = contractHint && contractHint.toLowerCase() === match[1].toLowerCase() ? canonicalTronAddress(contractHint) : null
  const fixed = hinted ?? KNOWN_TRON_CONTRACTS_BY_LOWERCASE.get(match[1].toLowerCase())
  if (!fixed) {
    console.warn(`[tokens] TRON contract in ${caip} is not checksum-valid base58 — sends of it will be refused`)
    return caip
  }
  return caip.slice(0, caip.length - match[1].length) + fixed
}

/** Resolve a case-sensitive TRON token contract without ever falling back to
 * TRX: null ONLY for native intent (no CAIP / slip44); any token CAIP either
 * resolves to a checksum-valid contract or throws. */
export function tronTokenContractFromCaip(caip?: string): string | null {
  if (!isTokenCaip(caip)) return null
  const match = caip!.match(TRON_TOKEN_CAIP_RE)
  if (!match) throw new Error(`Unrecognized TRON token CAIP — refusing to send as TRX: ${caip}`)
  const contract = canonicalTronContract(match[1])
  if (!contract) throw new Error(`Invalid case-sensitive TRON token contract in CAIP: ${caip}`)
  return contract
}

/** Token CAIP shapes each family's builder actually parses. A token CAIP that
 * doesn't match its family must throw — before this, an unmatched one fell
 * through to the NATIVE path (signed TRX while the UI said USDT). */
const TOKEN_CAIP_BY_FAMILY: Record<string, RegExp> = {
  evm: /\/erc20:0x[0-9a-fA-F]{40}$/,
  cosmos: /\/(?:denom|bank):.+$/,
  solana: /\/(?:token|spl):[A-Za-z0-9]+$/,
  tron: TRON_TOKEN_CAIP_RE,
}

/** G2: decode the exact bytes the device will sign and compare them to the
 * send the user reviewed. Any mismatch blocks signing, naming the field. */
export function assertTronPayload(rawHex: string, expected: {
  owner: string; to: string; units: bigint; tokenContract?: string; memo?: string
}): void {
  let decoded
  try { decoded = decodeTronTransfer(rawHex) } catch (e: any) {
    throw new Error(`TRON payload rejected before signing: ${e.message}`)
  }
  const isToken = !!expected.tokenContract
  const checks: Array<[string, unknown, unknown]> = [
    ['transfer type', isToken ? 'TRC-20 transfer' : 'TRX transfer', decoded.kind],
    ['owner', expected.owner, decoded.owner],
    ['recipient', expected.to, decoded.to],
    ['amount', expected.units, decoded.units],
    ['token contract', expected.tokenContract, decoded.tokenContract],
    ['memo', expected.memo || undefined, decoded.memo?.toString('utf8')],
    ['fee_limit', isToken ? TRON_FEE_LIMIT_SUN : undefined, decoded.feeLimit],
  ]
  for (const [field, want, got] of checks) {
    if (want !== got) throw new Error(`TRON payload mismatch on ${field} (expected ${String(want)}, got ${String(got)}) — refusing to sign`)
  }
}

// TRON full-node calls go through Pioneer's keyed node: keyless TronGrid caps
// each user IP at 3 rps, which a single TRC-20 build preview exceeds. TronGrid
// direct stays as the fallback for a Pioneer that is down or predates the route.
// The response is verified before signing either way (assertTronPayload).
export async function tronWalletFetch(method: string, body: unknown = {}): Promise<Response> {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  try {
    const resp = await fetch(`${getPioneerApiBase()}/api/v1/tron/wallet/${method}`, { ...init, signal: AbortSignal.timeout(15_000) })
    if (resp.ok) return resp
  } catch { /* fall through to TronGrid */ }
  return fetch(`https://api.trongrid.io/wallet/${method}`, init)
}

async function fetchTronTokenDecimals(owner: string, contract: string): Promise<number> {
  const resp = await tronWalletFetch('triggerconstantcontract', { owner_address: owner, contract_address: contract, function_selector: 'decimals()', parameter: '', visible: true })
  const data = await resp.json() as any
  if (data?.Error) throw new Error(data.Error)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  const hex = data?.constant_result?.[0]
  const decimals = hex ? Number(BigInt(`0x${hex}`)) : NaN
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error(`invalid decimals() result: ${hex}`)
  return decimals
}

async function fetchTronNativeBalanceSun(address: string): Promise<bigint> {
  const resp = await tronWalletFetch('getaccount', { address, visible: true })
  const data = await resp.json() as any
  if (data?.Error) throw new Error(data.Error)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return BigInt(data?.balance ?? 0)
}

/**
 * Inject a memo into a TronGrid `triggersmartcontract` response so the
 * THORChain swap memo lands in `Transaction.raw_data.data`. Returns a
 * shallow-cloned `tronGridTx` with `raw_data_hex`, `raw_data.data`, and
 * `txID` updated.
 *
 * Why protobuf splicing instead of a TronGrid parameter: `createtransaction`
 * exposes `extra_data` which sets `raw_data.data` natively, but
 * `triggersmartcontract` silently drops it. We have to inject the field
 * ourselves, AND it must be in canonical tag-order position (field 10,
 * before contract/11) — appending at the end produces a different sha256
 * than what TronGrid computes after canonicalization, so the device's
 * signature would not verify at broadcast time.
 */
export async function injectTronMemo(tronGridTx: any, memo: string): Promise<any> {
  const protobuf = (await import('protobufjs/light')).default
  const memoBytes = Buffer.from(memo, 'utf8')
  const origBytes = Buffer.from(tronGridTx.raw_data_hex, 'hex')

  // Walk top-level wire format to find where field >= 11 starts (canonical
  // insertion point for field 10). All TRON Transaction.raw fields below 10
  // must precede us; everything from contract(11) onwards must follow.
  const reader = new protobuf.Reader(origBytes)
  let insertAt: number | null = null
  while (reader.pos < reader.len) {
    const fieldStart = reader.pos
    const tag = reader.uint32()
    const fieldNum = tag >>> 3
    const wireType = tag & 7
    // TRON has no protobuf groups. Reject them before skipType can recurse
    // through an upstream payload with attacker-controlled nesting depth.
    if (wireType === 3 || wireType === 4) throw new Error('Unsupported TRON protobuf group')
    if (fieldNum >= 11 && insertAt === null) {
      insertAt = fieldStart
      break
    }
    reader.skipType(wireType)
  }
  if (insertAt === null) insertAt = origBytes.length

  const writer = new protobuf.Writer()
  writer.uint32((10 << 3) | 2).bytes(memoBytes) // field 10, wire type 2 (length-delimited bytes)
  const dataFieldBytes = Buffer.from(writer.finish())

  const newBytes = Buffer.concat([
    origBytes.subarray(0, insertAt),
    dataFieldBytes,
    origBytes.subarray(insertAt),
  ])
  const newTxID = Buffer.from(await crypto.subtle.digest('SHA-256', newBytes)).toString('hex')

  return {
    ...tronGridTx,
    raw_data_hex: newBytes.toString('hex'),
    raw_data: { ...tronGridTx.raw_data, data: memoBytes.toString('hex') },
    txID: newTxID,
  }
}

/**
 * Build an unsigned transaction for any supported chain.
 * Requires the from address + xpub (for UTXO chains) to be pre-resolved by the caller.
 */
export async function buildTx(
  pioneer: any,
  chain: ChainDef,
  params: BuildTxParams & { fromAddress?: string; xpub?: string; allXpubs?: XpubInfo[]; rpcUrl?: string; accountPath?: number[]; evmAddressIndex?: number; publicKeyHex?: string; pioneerBaseUrl?: string; depositAsset?: string },
): Promise<import('../../shared/types').BuildTxResult> {
  if (isTokenCaip(params.caip) && !TOKEN_CAIP_BY_FAMILY[chain.chainFamily]?.test(params.caip!)) {
    throw new Error(`Unsupported ${chain.coin} token CAIP — refusing to send as native ${chain.symbol}: ${params.caip}`)
  }
  switch (chain.chainFamily) {
    case 'utxo': {
      const utxoResult = await buildUtxoTx(pioneer, chain, {
        to: params.to,
        amount: params.amount,
        memo: params.memo,
        feeLevel: params.feeLevel,
        isMax: params.isMax,
        xpub: params.xpub,
        allXpubs: params.allXpubs,
        scriptTypeOverride: params.scriptTypeOverride,
        accountPath: params.accountPath,
        satPerVByte: params.satPerVByte,
        isSwapDeposit: params.isSwapDeposit,
      })
      const { fee: utxoFee, ...utxoTx } = utxoResult
      return { unsignedTx: utxoTx, fee: utxoFee }
    }

    case 'evm': {
      if (!params.fromAddress) throw new Error('fromAddress required for EVM chains')
      const evmResult = await buildEvmTx(pioneer, chain, {
        to: params.to,
        amount: params.amount,
        memo: params.memo,
        feeLevel: params.feeLevel,
        isMax: params.isMax,
        fromAddress: params.fromAddress,
        caip: params.caip,
        tokenDecimals: params.tokenDecimals,
        rpcUrl: params.rpcUrl,
        addressIndex: params.evmAddressIndex,
        gasPriceGwei: params.gasPriceGwei,
        gasLimit: params.gasLimit,
      })
      // Strip non-tx metadata so only hdwallet-compatible fields reach ethSignTx
      const { fee, ...unsignedTx } = evmResult
      return { unsignedTx, fee }
    }

    case 'cosmos': {
      if (!params.fromAddress) throw new Error('fromAddress required for Cosmos chains')
      const cosmosResult = await buildCosmosTx(pioneer, chain, {
        to: params.to,
        amount: params.amount,
        memo: params.memo,
        feeLevel: params.feeLevel,
        isMax: params.isMax,
        isSwapDeposit: params.isSwapDeposit,
        fromAddress: params.fromAddress,
        caip: params.caip,
        tokenBalance: params.tokenBalance,
        tokenDecimals: params.tokenDecimals,
        depositAsset: params.depositAsset,
      })
      const { fee: cosmosFee, ...cosmosTx } = cosmosResult
      return { unsignedTx: cosmosTx, fee: cosmosFee }
    }

    case 'xrp': {
      if (!params.fromAddress) throw new Error('fromAddress required for XRP')
      const xrpResult = await buildXrpTx(pioneer, chain, {
        to: params.to,
        amount: params.amount,
        memo: params.memo,
        isMax: params.isMax,
        fromAddress: params.fromAddress,
      })
      const { fee: xrpFee, ...xrpTx } = xrpResult
      return { unsignedTx: xrpTx, fee: xrpFee }
    }

    case 'solana': {
      // Pioneer builds the wire transaction with slots for the required signatures.
      if (!params.fromAddress) throw new Error('fromAddress required for Solana')

      // Detect SPL token send from CAIP: "solana:.../token:MintAddress" or "solana:.../spl:MintAddress"
      const splMintMatch = params.caip?.match(/^solana:[^/]+\/(token|spl):([1-9A-HJ-NP-Za-km-z]{32,44})$/)
      if (params.caip && params.caip !== chain.caip && (!splMintMatch || params.caip.split('/')[0] !== chain.caip.split('/')[0])) {
        throw new Error('Invalid Solana token identity')
      }
      let sentAmount: string
      const isSplToken = !!splMintMatch
      const splMintAddress = splMintMatch?.[2]

      console.debug(`[buildTx:solana] isSPL=${isSplToken} isMax=${params.isMax}${splMintAddress ? ` mint=${splMintAddress}` : ''}`)

      let rawTx: string
      let maxFee: bigint | undefined

      if (isSplToken && splMintAddress) {
        // SPL token transfer — Pioneer builds the ATA-aware transfer instruction
        if (params.tokenDecimals == null) throw new Error('tokenDecimals required for SPL token transfers')
        const tokenDecimals = params.tokenDecimals
        const endpoint = getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT
        let sendAmount = params.amount
        let maxProgram: string | undefined
        if (params.isMax) {
          const { getSolanaTokenBalance, getMintInfo } = await import('../solana-token')
          const mint = await getMintInfo(endpoint, splMintAddress)
          if (!mint || mint.decimals !== tokenDecimals) throw new Error('Cannot verify SPL mint and decimals. Refresh the asset before sending.')
          maxProgram = mint.owner
          const source = associatedTokenAccount(params.fromAddress, splMintAddress, maxProgram)
          const live = await getSolanaTokenBalance(params.fromAddress, splMintAddress, endpoint, fetch, source)
          if (live.decimals !== tokenDecimals) throw new Error('SPL token decimals changed. Refresh the asset before sending.')
          sendAmount = tokenMaxSpendableAmount(live.amount, tokenDecimals)
        }
        const units = decimalToBaseUnitsStrict(sendAmount, tokenDecimals)
        if (units <= 0n) throw new Error(balanceErrorMessage(params.isMax ? 'tokenBalanceZeroMax' : 'amountNotPositive'))
        if (units > 0xffffffffffffffffn) throw new Error('SPL transfer amount exceeds the token account limit')
        const tokenAmountBase = units.toString()
        sentAmount = baseUnitsToDecimalString(units, tokenDecimals)

        console.debug(`[buildTx:solana] SPL token: decimals=${tokenDecimals}`)
        try {
          const resp = await pioneer.BuildSolanaTransferToken({
            from: params.fromAddress,
            to: params.to,
            amount: tokenAmountBase,
            token: splMintAddress,
            decimals: tokenDecimals,
            memo: params.memo || undefined,
          })
          const data = resp?.data as any
          if (data?.success === false) {
            throw new Error(data?.error || data?.message || 'Build failed')
          }
          rawTx = data?.serialized
          if (!rawTx) throw new Error('Pioneer did not return serialized tx for SPL token transfer')
          console.debug(`[buildTx:solana] SPL tx built OK, rawTx length=${rawTx.length}`)
          // A transfer built for the wrong token program is refused by the network after it is signed. Catch it before the device.
          const calls = solanaTransferTokenProgram(rawTx)
          const owns = maxProgram ?? (calls ? await (await import('../solana-token')).getSolanaMintProgram(splMintAddress, endpoint) : null)
          if (maxProgram) {
            const bytes = verifySplMaxTransfer(rawTx, {
              program: maxProgram, owner: params.fromAddress, to: params.to, mint: splMintAddress,
              units, decimals: tokenDecimals, memo: params.memo,
            })
            // The message can contain a priority fee in addition to the signature fee.
            const feeResponse = await fetch(endpoint, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getFeeForMessage',
                params: [Buffer.from(bytes).toString('base64'), { commitment: 'confirmed' }] }),
              signal: AbortSignal.timeout(8000),
            })
            const quote = await feeResponse.json() as any
            const value = quote?.result?.value
            if (!feeResponse.ok || quote?.error || !Number.isSafeInteger(value) || value < Number(SOLANA_LAMPORTS_PER_SIGNATURE)) {
              throw new Error('Could not verify the Solana network fee. Rebuild the transfer.')
            }
            maxFee = BigInt(value)
          }
          if (calls && owns && calls !== owns) throw new Error(`this token belongs to the ${owns.startsWith('Tokenz') ? 'Token-2022' : 'classic SPL Token'} program, but the transaction was built for the ${calls.startsWith('Tokenz') ? 'Token-2022' : 'classic SPL Token'} program. Nothing was signed`)
        } catch (e: any) {
          throw new Error(`SPL token tx build failed: ${e.message}`)
        }
      } else {
        // Native SOL transfer — convert to lamports (9 decimals). For regular
        // Send MAX the UI submits amount='0' + isMax=true, so resolve the
        // native balance here before subtracting the signature fee.
        let solAmount = params.amount
        if (params.isMax) {
          try {
            // Pioneer's GetBalanceAddressByNetwork uses the /evm/balance/ endpoint
            // which rejects non-Ethereum addresses. Use Solana JSON-RPC directly.
            const rpcResp = await fetch(getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: AbortSignal.timeout(8000),
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [params.fromAddress, { commitment: 'confirmed' }] }),
            })
            const rpcJson = await rpcResp.json() as any
            if (rpcJson.error) throw new Error(rpcJson.error.message || String(rpcJson.error))
            const lamports = rpcJson.result?.value
            if (!rpcResp.ok || !Number.isSafeInteger(lamports) || lamports < 0) throw new Error('Solana RPC returned no valid lamport balance')
            // Integer arithmetic to avoid floating-point precision loss
            const whole = Math.floor(lamports / 1_000_000_000)
            const frac = String(lamports % 1_000_000_000).padStart(9, '0')
            solAmount = `${whole}.${frac}`
          } catch (e: any) {
            throw new Error(`Cannot fetch live SOL balance for max send: ${e.message}`)
          }
        }
        const solAmountLamports = String(solanaTransferLamportsForAmount(solAmount, !!params.isMax))
        sentAmount = baseUnitsToDecimalString(BigInt(solAmountLamports), 9)

        console.debug(`[buildTx:solana] Native SOL transfer${params.isMax ? ` (max, reserved ${SOLANA_LAMPORTS_PER_SIGNATURE} lamports for fee)` : ''}`)
        try {
          const resp = await pioneer.BuildSolanaTransfer({
            from: params.fromAddress,
            to: params.to,
            amount: solAmountLamports,
            memo: params.memo || undefined,
          })
          const data = resp?.data as any
          console.debug(`[buildTx:solana] Pioneer response: success=${data?.success !== false}`)
          if (data?.success === false) {
            throw new Error(data?.error || data?.message || 'Build failed')
          }
          rawTx = data?.serialized
          if (!rawTx) throw new Error('Pioneer did not return serialized tx for Solana')
          console.debug(`[buildTx:solana] Native tx built OK, rawTx length=${rawTx.length}`)
        } catch (e: any) {
          throw new Error(`Solana tx build failed: ${e.message}`)
        }
      }

      const unsignedTx = {
        addressNList: chain.defaultPath,
        rawTx,
      }
      console.debug(`[buildTx:solana] unsignedTx ready, rawTx length=${rawTx.length}`)
      return { unsignedTx, sentAmount, fee: baseUnitsToDecimalString(maxFee ?? solanaTransferFeeLamports(rawTx), 9) }
    }

    case 'tron': {
      // Tron — TronGrid builds the raw protobuf tx (raw_data_hex), device signs.
      // Two paths:
      //   • TRC-20 token (caip contains `/token:T...` or `/trc20:T...`) — triggersmartcontract
      //     calling `transfer(address,uint256)` on the token contract. Used for
      //     USDT THORChain swaps.
      //   • Native TRX — createtransaction (TransferContract).
      // For both, an optional `params.memo` (THORChain swap memo) is written
      // into `Transaction.raw_data.data` via TronGrid's `extra_data` field.
      if (!params.fromAddress) throw new Error('fromAddress required for Tron')

      // TRC-20 detection: pioneer-router quote returns `txParams.token: "USDT-T..."`
      // for tokens, and upstream CAIPs may use `tron:.../token:T...` or
      // `tron:.../trc20:T...`.
      const tokenContractFromCaip = tronTokenContractFromCaip(params.caip)
      const isTrc20 = !!tokenContractFromCaip

      // ── TRC-20 path (TriggerSmartContract → transfer(address,uint256)) ──
      if (isTrc20) {
        // The contract's own decimals() is the truth — a hard-coded 6 signed
        // the wrong amount for every non-USDT token. A caller-supplied value
        // that disagrees means the review screen used the wrong scale: refuse.
        let tokenDecimals: number
        try {
          tokenDecimals = await fetchTronTokenDecimals(params.fromAddress, tokenContractFromCaip)
        } catch (e: any) {
          throw new Error(`Cannot build TRC-20 tx: failed to read decimals for ${tokenContractFromCaip} — ${e.message}`)
        }
        if (params.tokenDecimals != null && params.tokenDecimals !== tokenDecimals) {
          throw new Error(`TRC-20 decimals mismatch for ${tokenContractFromCaip}: asset list says ${params.tokenDecimals}, contract says ${tokenDecimals}`)
        }

        // ABI-encode the `transfer(address,uint256)` parameter pair.
        // TronGrid's `function_selector` field tells it to prepend the 4-byte
        // selector (0xa9059cbb) automatically, so `parameter` is just the
        // 64 hex chars of the address slot + 64 hex chars of the amount slot.
        // TRON's base58check address: [0x41][20 bytes hash][4 byte checksum].
        // Strip prefix + checksum to get the 20-byte EVM-style address slot.
        const base58 = await import('bs58')
        const tronAddressHashHex = (address: string): string => {
          const decoded = base58.default.decode(address)
          if (decoded.length !== 25 || decoded[0] !== 0x41) {
            throw new Error(balanceErrorMessage('invalidTronAddress', { address }))
          }
          return Buffer.from(decoded.slice(1, 21)).toString('hex')
        }

        let tokenAmountBase: bigint
        if (params.isMax) {
          const ownerHashHex = tronAddressHashHex(params.fromAddress)
          const ownerParameter = ownerHashHex.padStart(64, '0')
          try {
            const resp = await tronWalletFetch('triggerconstantcontract', {
              owner_address: params.fromAddress,
              contract_address: tokenContractFromCaip,
              function_selector: 'balanceOf(address)',
              parameter: ownerParameter,
              visible: true,
            })
            const respJson = await resp.json() as any
            if (respJson?.Error) throw new Error(respJson.Error)
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
            const balanceHex = respJson?.constant_result?.[0]
            if (respJson.result?.result === false || !Array.isArray(respJson.constant_result) || respJson.constant_result.length !== 1 ||
              typeof balanceHex !== 'string' || !/^[a-fA-F0-9]{64}$/.test(balanceHex)) throw new Error('missing or invalid balanceOf result')
            tokenAmountBase = BigInt(`0x${balanceHex}`) - tokenMaxPrecisionReserveUnits(tokenDecimals)
          } catch (e: any) {
            throw new Error(`Cannot fetch TRC-20 balance for max send: ${e.message}`)
          }
          if (tokenAmountBase <= 0n) throw new Error(balanceErrorMessage('tokenBalanceZeroMax'))
        } else {
          tokenAmountBase = decimalToBaseUnitsStrict(params.amount, tokenDecimals)
          if (tokenAmountBase <= 0n) throw new Error(balanceErrorMessage('amountNotPositive'))
        }

        const recipientHashHex = tronAddressHashHex(params.to)
        const amountHex = tokenAmountBase.toString(16).padStart(64, '0')
        const parameter = recipientHashHex.padStart(64, '0') + amountHex

        // fee_limit caps the energy/TRX a smart contract call can burn — it is
        // a CEILING, not a price: only actual consumption is charged. A USDT
        // transfer to a zero-USDT recipient is ~130k energy PLUS the
        // dynamic-energy penalty (USDT sits over getDynamicEnergyThreshold;
        // the factor moves every maintenance cycle, up to 3.4x) — at peak
        // that's >300k energy = >30 TRX, so the old 30 TRX limit made those
        // sends revert on-chain as "Failed — Out of Energy" while still
        // burning the full 30 TRX (e.g. tx c105241a…, 2026-07-02). 100 TRX
        // covers the worst case (~57 TRX at max factor) and matches
        // TronLink's current USDT default.
        const FEE_LIMIT_SUN = Number(TRON_FEE_LIMIT_SUN)

        let tronGridTx: any
        try {
          console.debug(`[buildTx] TRON triggersmartcontract: USDT.transfer(${params.to}, ${tokenAmountBase.toString()}) at ${tokenContractFromCaip}`)
          const resp = await tronWalletFetch('triggersmartcontract', {
            owner_address: params.fromAddress,
            contract_address: tokenContractFromCaip,
            function_selector: 'transfer(address,uint256)',
            parameter,
            fee_limit: FEE_LIMIT_SUN,
            call_value: 0,
            visible: true,
          })
          const respJson = await resp.json() as any
          if (respJson?.Error) throw new Error(respJson.Error)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          // triggersmartcontract returns { transaction: {...}, ... }
          tronGridTx = respJson.transaction
          if (!tronGridTx?.raw_data_hex) {
            throw new Error('TronGrid triggersmartcontract did not return a transaction with raw_data_hex')
          }
        } catch (e: any) {
          throw new Error(`Tron TRC-20 build failed: ${e.message}`)
        }

        // Inject memo into raw_data.data. TronGrid's `triggersmartcontract`
        // endpoint silently ignores `extra_data` (unlike `createtransaction`),
        // so we have to splice the protobuf ourselves. The memo MUST land in
        // canonical tag-order position (field 10, before contract/11) — if we
        // appended at the end, TronGrid would re-canonicalize and the txID it
        // computes would not match the one the device signed, breaking
        // signature verification.
        if (params.memo) {
          tronGridTx = await injectTronMemo(tronGridTx, params.memo)
        }

        // Estimate the REAL fee for display — showing the 100 TRX ceiling as
        // "the fee" would 4-10x overstate a typical transfer. Simulate the
        // call for its energy cost and price it at the chain's getEnergyFee.
        // The balance, resources and chain prices are required: without them
        // the TRX-affordability check below cannot run, so the build stops.
        const [sim, chainParams, balanceSun, resources] = await Promise.all([
          tronWalletFetch('triggerconstantcontract', {
            owner_address: params.fromAddress,
            contract_address: tokenContractFromCaip,
            function_selector: 'transfer(address,uint256)',
            parameter,
            visible: true,
          }).then(r => r.json() as any).catch((e: any) => {
            console.warn(`[buildTx] TRON energy simulation failed, counting the whole fee_limit: ${e.message}`)
            return undefined
          }),
          tronWalletFetch('getchainparameters').then(r => r.json() as any),
          fetchTronNativeBalanceSun(params.fromAddress),
          tronWalletFetch('getaccountresource', { address: params.fromAddress, visible: true }).then(r => r.json() as any),
        ]).catch((e: any) => { throw new Error(`Cannot verify TRX balance for the energy fee: ${e.message}`) })
        const chainParam = (key: string) => Number(chainParams?.chainParameter?.find((p: any) => p.key === key)?.value)
        // TriggerConstantContract includes energy_penalty in energy_used. The
        // burn check below already reserves a margin for dynamic energy drift.
        const total = sim?.energy_used
        const energyUsed = typeof total === 'number' || typeof total === 'string' ? Number(total) : NaN
        const energyPriceSun = chainParam('getEnergyFee')
        let energyEstimate: { used: number; priceSun: number } | undefined
        let displayFeeTrx = String(FEE_LIMIT_SUN / 1_000_000) // ponytail: fallback = ceiling (upper bound, honest as "max fee")
        if (!sim?.Error && sim?.result?.result !== false && Number.isSafeInteger(energyUsed) && energyUsed > 0
          && Number.isSafeInteger(energyPriceSun) && energyPriceSun > 0) {
          displayFeeTrx = String(Math.min(energyUsed * energyPriceSun, FEE_LIMIT_SUN) / 1_000_000)
          energyEstimate = { used: energyUsed, priceSun: energyPriceSun }
        }
        // Refuse before signing when the possible burn (energy with a margin,
        // or the whole fee_limit without an estimate, plus bandwidth) exceeds
        // the TRX balance: a short account reverts and still burns its TRX.
        assertTronFeeAffordable(tronTrc20BurnSun({
          estimate: energyEstimate,
          feeLimitSun: FEE_LIMIT_SUN,
          txBytes: tronTxBandwidthBytes(tronGridTx.raw_data_hex),
          bytePriceSun: chainParam('getTransactionFee'),
          resources,
        }), balanceSun)

        // Firmware 7.15+ parses TriggerSmartContract directly from raw_data,
        // including the TRC-20 recipient, uint256 amount, owner, fee limit, and
        // memo. Do not add host hint fields: the signed protobuf remains the
        // single source of truth for ClearSign.
        assertTronPayload(tronGridTx.raw_data_hex, {
          owner: params.fromAddress, to: params.to, units: tokenAmountBase,
          tokenContract: tokenContractFromCaip, memo: params.memo,
        })
        const tronUnsignedTx = {
          addressNList: chain.defaultPath,
          rawTx: tronGridTx.raw_data_hex,
          tronGridTx,
        }
        return { unsignedTx: tronUnsignedTx, fee: displayFeeTrx, sentAmount: baseUnitsToDecimalString(tokenAmountBase, tokenDecimals) }
      }

      // ── Native TRX path (TransferContract) ──
      // Convert TRX amount to sun (6 decimals)
      const sunAmountBig = params.isMax
        ? await (async () => {
            const balanceSun = await fetchTronNativeBalanceSun(params.fromAddress!)
            const spendableSun = balanceSun - TRON_NATIVE_MAX_RESERVE_SUN
            if (spendableSun <= 0n) {
              throw new Error(balanceErrorMessage('tronMaxReserve', { reserve: Number(TRON_NATIVE_MAX_RESERVE_SUN) / 1_000_000 }))
            }
            return spendableSun
          })()
        : decimalToBaseUnitsStrict(params.amount, 6)
      if (sunAmountBig <= 0n) throw new Error(balanceErrorMessage('amountNotPositive'))
      if (sunAmountBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(balanceErrorMessage('trxAmountTooLarge'))
      // Keep as Number — TronGrid expects integer, and TRX max supply (99B) fits safely in Number.
      const sunAmount = Number(sunAmountBig)

      let tronGridTx: any
      try {
        // Use TronGrid's createtransaction — it returns raw_data_hex (serialized protobuf)
        // which is exactly what the KeepKey firmware needs to sign. `extra_data`
        // (when present) lands in `raw_data.data` verbatim — that's where THORChain's
        // TRON observer reads the swap memo from.
        console.debug(`[buildTx] TRON createtransaction: amount=${sunAmount} SUN${params.memo ? `, memo=${params.memo.length}b` : ''}`)
        const body: any = {
          owner_address: params.fromAddress,
          to_address: params.to,
          amount: sunAmount,
          visible: true,
        }
        if (params.memo) body.extra_data = params.memo
        const resp = await tronWalletFetch('createtransaction', body)
        tronGridTx = await resp.json() as any
        if (tronGridTx?.Error) {
          if (tronGridTx.Error.includes('no OwnerAccount')) {
            throw new Error(balanceErrorMessage('tronNotActivated', { address: params.fromAddress }))
          }
          throw new Error(tronGridTx.Error)
        }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        if (!tronGridTx?.raw_data_hex) throw new Error('TronGrid did not return raw_data_hex')
      } catch (e: any) {
        // Our own "not activated" message goes out as is, so the send form can translate it;
        // anything the server said keeps the prefix and is never read as one of ours.
        if (e?.message === balanceErrorMessage('tronNotActivated', { address: params.fromAddress })) throw e
        throw new Error(`Tron tx build failed: ${e.message}`)
      }

      assertTronPayload(tronGridTx.raw_data_hex, {
        owner: params.fromAddress, to: params.to, units: sunAmountBig, memo: params.memo,
      })
      const tronUnsignedTx = {
        addressNList: chain.defaultPath,
        rawTx: tronGridTx.raw_data_hex,
        // Display metadata for clear-sign on device
        toAddress: params.to,
        amount: String(sunAmount),
        // Store full TronGrid response — broadcasttransaction needs raw_data JSON
        tronGridTx,
      }
      // Never show 0: with no free bandwidth left the transfer burns TRX, and a
      // new recipient costs 1 TRX to activate. Show the same upper bound max-send reserves.
      return { unsignedTx: tronUnsignedTx, fee: String(Number(TRON_NATIVE_MAX_RESERVE_SUN) / 1_000_000) }
    }

    case 'ton': {
      // TON — build v4r2 wallet transfer, device signs cell hash
      if (!params.fromAddress) throw new Error('fromAddress required for TON')


      // Check wallet state — uninitialized wallets need StateInit in first tx
      let walletState: { initialized: boolean; balance: string }
      let destinationState: { initialized: boolean; balance: string }
      let seqno: number
      try {
        ;[seqno, walletState, destinationState] = await Promise.all([
          getTonSeqno(params.fromAddress),
          getTonWalletState(params.fromAddress),
          getTonWalletState(params.to),
        ])
      } catch (e: any) {
        throw new Error(`TON network error — cannot determine wallet state: ${e.message}`)
      }

      const needsDeploy = !walletState.initialized
      const nanoTon = tonSendAmountNano(params.amount, !!params.isMax, walletState.balance, needsDeploy)
      console.debug(`[buildTx] TON wallet state: initialized=${walletState.initialized}, seqno=${seqno}, needsDeploy=${needsDeploy}`)
      if (needsDeploy && !params.publicKeyHex) {
        throw new Error('TON wallet not initialized — public key required for deployment')
      }

      const expireAt = Math.floor(Date.now() / 1000) + 300 // 5 minutes — hardware wallet confirm needs time

      const tonBuild = buildTonTransfer({
        fromAddress: params.fromAddress,
        to: params.to,
        amountNano: nanoTon,
        memo: params.memo,
        seqno,
        expireAt,
        needsDeploy,
        publicKeyHex: params.publicKeyHex,
        bounce: destinationState.initialized ? undefined : false,
      })

      const tonUnsignedTx = {
        addressNList: chain.defaultPath,
        rawTx: tonBuild.rawTx, // cell hash (32 bytes hex) — firmware signs this
        seqno: tonBuild.seqno,
        expireAt: tonBuild.expireAt,
        toAddress: tonBuild.toAddress,
        amount: tonBuild.amountNano,
        workchain: 0,
        // Clear-sign fields — sent to firmware for future body reconstruction + verification
        bounce: tonBuild._internal.bounce,
        memo: tonBuild._internal.memo,
        isDeploy: tonBuild.needsDeploy,
        // Store build result for BOC assembly after signing
        tonBuildResult: tonBuild,
      }
      // TON fees: ~0.005 TON for simple transfers, ~0.01 for deploy+transfer
      return { unsignedTx: tonUnsignedTx, fee: needsDeploy ? '0.01' : '0.005' }
    }

    case 'hive': {
      if (!params.fromAddress) throw new Error('fromAddress (STM public key) required for Hive')
      return buildHiveTransfer({
        fromPublicKey: params.fromAddress,
        to: params.to,
        amount: params.amount,
        memo: params.memo,
        isMax: params.isMax,
        pioneerBaseUrl: params.pioneerBaseUrl || 'https://api.keepkey.info',
        addressNList: chain.defaultPath,
      })
    }

    default:
      throw new Error(`Unsupported chain family: ${chain.chainFamily}`)
  }
}

/**
 * Sign a transaction using hdwallet.
 */
export async function signTx(
  wallet: any,
  chain: ChainDef,
  unsignedTx: any,
): Promise<any> {
  switch (chain.chainFamily) {
    case 'utxo':
      if ((chain.id === 'zcash' || unsignedTx?.coin === 'Zcash') && (chain.id !== 'zcash' || unsignedTx?.coin !== 'Zcash')) {
        throw new Error('Zcash transaction does not match the selected signing network')
      }
      return signUtxoTx(wallet, unsignedTx)
    case 'evm':
      return wallet.ethSignTx(unsignedTx)
    case 'cosmos': {
      // hdwallet method names: cosmosSignTx, thorchainSignTx, mayachainSignTx, osmosisSignTx
      if (!wallet[chain.signMethod]) throw new Error(`Wallet missing method: ${chain.signMethod}`)
      return wallet[chain.signMethod](unsignedTx)
    }
    case 'xrp':
      return wallet.rippleSignTx(unsignedTx)
    case 'solana': {
      // A firmware-version cache miss can contact the device. Check the message
      // size first, then use SolanaSignTx for every transaction version.
      validateSolanaV1SigningRequest(Buffer.from(unsignedTx.rawTx, 'base64'))
      const firmwareVersion = (await wallet.getFirmwareVersion?.())?.replace(/^v/, '')
      return signSolanaWireTransaction(
        unsignedTx,
        (deviceParams) => wallet.solanaSignTx(deviceParams),
        async (addressNList) => {
          const derived = await wallet.solanaGetAddress({ addressNList, showDisplay: false })
          const address = typeof derived === 'string' ? derived : derived?.address
          if (!address) throw new Error('Device returned no Solana signer address')
          return address
        },
        'signTx:solana',
        () => firmwareVersion,
        createRpcAltFetcher(getSetting('solana_rpc_endpoint') || DEFAULT_SOLANA_RPC_ENDPOINT),
      )
    }
    case 'tron': {
      // hdwallet returns { signature, serializedTx, ... } but does NOT echo
      // tronGridTx — and broadcastTx() reassembles the broadcast envelope by
      // splicing the signature into tronGridTx. Without re-merging here, the
      // swap orchestrator hits "Tron broadcast requires tronGridTx and
      // signature" because tronGridTx was lost between build and broadcast.
      const tronResult = await wallet.tronSignTx(unsignedTx)
      return { ...tronResult, tronGridTx: unsignedTx.tronGridTx }
    }
    case 'ton': {
      // Same pattern as Tron: preserve tonBuildResult through signing so the
      // BOC-assembly step in broadcastTx has the build context it needs.
      const tonResult = await wallet.tonSignTx(unsignedTx)
      return { ...tonResult, tonBuildResult: unsignedTx.tonBuildResult }
    }
    case 'hive': {
      const hiveResult = await (wallet as any).hiveSignTx(unsignedTx)
      return { ...hiveResult, hiveBuildResult: unsignedTx.hiveBuildResult }
    }
    case 'zcash-shielded':
      // Shielded signing is handled by the zcash-shielded module (sidecar + device)
      // The full flow is orchestrated by sendShielded() — this should not be called directly
      throw new Error('Zcash shielded transactions use sendShielded() — not the standard sign flow')
    default:
      throw new Error(`Cannot sign for chain family: ${chain.chainFamily}`)
  }
}

/**
 * Broadcast a signed transaction via Pioneer API.
 */
export async function broadcastTx(
  pioneer: any,
  chain: ChainDef,
  signedTx: any,
): Promise<{ txid: string }> {
  console.debug(`[broadcast] Broadcasting ${chain.coin} tx (networkId=${chain.networkId})`)

  // Extract serialized tx from signed result
  // XRP: hdwallet returns { value: { signatures: [{ serializedTx: "base64" }] } }
  // EVM/UTXO: hdwallet returns { serializedTx: "hex" }
  // Cosmos: proto-tx-builder returns { serialized: "base64" } — must convert to hex for Pioneer
  // Solana: hdwallet returns { signature: Uint8Array } — pass signature to Pioneer for assembly
  // TON: assemble signed BOC and broadcast via TON Center
  if (chain.chainFamily === 'ton') {
    const tonBuildResult = signedTx?.tonBuildResult as TonBuildResult | undefined
    const sigHex = signedTx?.signature
    if (!tonBuildResult || !sigHex) throw new Error('TON broadcast requires tonBuildResult and signature')

    const sigBuf = Buffer.from(typeof sigHex === 'string' ? sigHex : Buffer.from(sigHex).toString('hex'), 'hex')
    if (sigBuf.length !== 64) throw new Error(`TON signature must be 64 bytes, got ${sigBuf.length}`)
    const { boc: bocBase64, extMsgHash } = assembleTonSignedBoc(tonBuildResult, sigBuf)

    console.debug(`[broadcast] TON BOC assembled: needsDeploy=${tonBuildResult.needsDeploy}, seqno=${tonBuildResult.seqno}`)

    // Broadcast directly to TON Center (Pioneer's TON relay has issues)
    try {
      await broadcastTonBoc(bocBase64)
    } catch (e: any) {
      // Include diagnostic info in error
      throw new Error(`TON broadcast failed (needsDeploy=${tonBuildResult.needsDeploy}, seqno=${tonBuildResult.seqno}): ${e.message}`)
    }
    return { txid: extMsgHash }
  }

  // Tron: broadcast via TronGrid's broadcasttransaction (JSON format, needs raw_data + signature)
  if (chain.chainFamily === 'tron') {
    const tronGridTx = signedTx?.tronGridTx
    const rawSig = signedTx?.signature
    if (!tronGridTx || !rawSig) throw new Error('Tron broadcast requires tronGridTx and signature')

    // hdwallet's tronSignTx returns `signature` as a Uint8Array. TronGrid
    // expects a hex string in the `signature` array — JSON.stringify on a
    // Uint8Array produces `{"0":n,"1":n,...}` (array-like-as-object), which
    // TronGrid's parser chokes on with a Java NullPointerException. Normalize
    // to lowercase hex regardless of the input shape.
    const sigHex =
      rawSig instanceof Uint8Array || Buffer.isBuffer(rawSig)
        ? Buffer.from(rawSig).toString('hex')
        : typeof rawSig === 'string'
          ? rawSig.replace(/^0x/, '')
          : null
    if (!sigHex || !/^[0-9a-fA-F]+$/.test(sigHex)) {
      throw new Error(`Tron broadcast: signature is malformed (got ${typeof rawSig}, length=${(rawSig as any)?.length ?? 'n/a'})`)
    }

    const broadcastBody = { ...tronGridTx, signature: [sigHex] }
    const resp = await tronWalletFetch('broadcasttransaction', broadcastBody)
    const data = await resp.json() as any
    if (data?.result === true && data?.txid) return { txid: data.txid }
    // A node that already holds this exact signed tx answers DUP_TRANSACTION_ERROR.
    // With node failover a retry can land after the first node accepted it, and
    // reporting that as a failure invites a second, real send.
    if (data?.code === 'DUP_TRANSACTION_ERROR' && tronGridTx.txID) return { txid: tronGridTx.txID }

    // Diagnostic: TronGrid uses several error shapes:
    //   { result: false, code: "CONTRACT_VALIDATE_ERROR", message: "<hex>" }
    //   { result: false, message: "<hex or utf8>" }
    //   { Error: "..." }                  (uppercase, validation failure)
    //   { code: "...", message: "<hex>" }
    //   { error: "..." }                   (generic HTTP-style)
    // The hex-encoded `message` is the human-readable failure reason.
    // Falling back to JSON.stringify so we never throw a bare "Unknown error".
    const errMsgFromHexMessage = (() => {
      const raw = data?.message
      if (typeof raw !== 'string' || raw.length === 0) return null
      // Hex string: even-length, all 0-9a-fA-F
      if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0) {
        try {
          const decoded = Buffer.from(raw, 'hex').toString('utf8')
          if (decoded && /[\x20-\x7e]/.test(decoded)) return decoded
        } catch { /* fall through */ }
      }
      return raw
    })()
    const errMsg =
      errMsgFromHexMessage ||
      data?.Error ||                                           // capitalized: validation
      data?.error ||                                           // generic
      data?.code ||                                            // category
      (resp.status !== 200 ? `HTTP ${resp.status} ${resp.statusText}` : null) ||
      `unparseable response: ${JSON.stringify(data).slice(0, 240)}`
    console.error('[broadcast:tron] TronGrid rejected. body:', JSON.stringify(broadcastBody).slice(0, 400))
    console.error('[broadcast:tron] TronGrid response:', JSON.stringify(data).slice(0, 400))
    throw new Error(`Tron broadcast failed: ${errMsg}`)
  }

  if (chain.chainFamily === 'hive') {
    return broadcastHiveTx(signedTx)
  }

  let serializedTx: string
  if (chain.chainFamily === 'solana') {
    // Solana: solanaSignTx RPC handler assembles full signed tx (base64)
    if (signedTx?.serializedTx) {
      serializedTx = signedTx.serializedTx
      console.debug(`[broadcast:solana] Using assembled serializedTx (len=${serializedTx.length})`)
    } else if (signedTx?.signature) {
      // Fallback: just the signature — Pioneer may handle assembly
      const sig = signedTx.signature
      serializedTx = sig instanceof Uint8Array ? Buffer.from(sig).toString('base64')
        : typeof sig === 'string' ? sig : String(sig)
      console.debug(`[broadcast:solana] Fallback: using raw signature as serializedTx`)
    } else {
      throw new Error('Solana signing did not return a signature or serializedTx')
    }
    console.debug(`[broadcast:solana] Sending to Pioneer.Broadcast(networkId=${chain.networkId})`)
  } else if (typeof signedTx === 'string') {
    serializedTx = signedTx
  } else if (signedTx?.value?.signatures?.[0]?.serializedTx) {
    // XRP signed response — serializedTx is already base64 (what Pioneer expects)
    serializedTx = signedTx.value.signatures[0].serializedTx
  } else if (signedTx?.serializedTx) {
    serializedTx = signedTx.serializedTx
  } else if (signedTx?.serialized) {
    // hdwallet-keepkey returns { serialized: "0xf86c..." } for EVM (hex with 0x prefix)
    // proto-tx-builder returns { serialized: "CpQB..." } for Cosmos (base64)
    // Cosmos/Tendermint: Pioneer expects base64 — do NOT convert to hex
    // EVM: already hex, pass through
    const raw = signedTx.serialized
    if (chain.chainFamily === 'cosmos') {
      // proto-tx-builder output is base64 — Pioneer passes it to Tendermint RPC as-is
      serializedTx = raw
    } else {
      const stripped = raw.startsWith('0x') ? raw.slice(2) : raw
      if (stripped && /^[0-9a-fA-F]*$/.test(stripped)) {
        serializedTx = raw
      } else {
        serializedTx = Buffer.from(raw, 'base64').toString('hex')
      }
    }
  } else {
    throw new Error(`Cannot extract serialized tx from signed result: ${JSON.stringify(signedTx).slice(0, 200)}`)
  }

  // EVM chains: Pioneer's broadcast calls ethers arrayify() which requires 0x prefix.
  // hdwallet's ethSignTx returns raw hex without 0x — add it here.
  if (chain.chainFamily === 'evm' && serializedTx && !serializedTx.startsWith('0x')) {
    serializedTx = '0x' + serializedTx
  }

  // Pioneer's Arbitrum broadcaster historically returned success:true plus a
  // locally calculated hash even when the sequencer rejected the transaction.
  // Submit to the sequencer RPC and require its accepted hash instead.
  if (chain.chainFamily === 'evm' && chain.chainId === '42161') {
    const rpcUrl = ARBITRUM_ONE_RPC
    const resp = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [serializedTx] }),
    })
    const rpc = await resp.json() as { result?: string; error?: { code?: number; message?: string } }
    if (!resp.ok || rpc.error) {
      throw new Error(`Arbitrum broadcast rejected: ${rpc.error?.message || `HTTP ${resp.status}`}`)
    }
    if (!rpc.result || !/^0x[0-9a-fA-F]{64}$/.test(rpc.result)) {
      throw new Error('Arbitrum broadcast failed: sequencer returned no transaction hash')
    }
    const { utils } = await import('ethers')
    const expectedHash = utils.keccak256(serializedTx)
    if (rpc.result.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new Error(`Arbitrum broadcast failed: sequencer hash ${rpc.result} does not match signed transaction ${expectedHash}`)
    }
    return { txid: rpc.result }
  }

  const submit = () => broadcastSerialized(pioneer, chain, serializedTx)
  return chain.chainFamily === 'utxo' ? pendingUtxos.submit(chain.networkId, serializedTx, submit) : submit()
}

async function broadcastSerialized(pioneer: any, chain: ChainDef, serializedTx: string): Promise<{ txid: string }> {
  // BTC self-host: broadcast via the node, not Pioneer (no auto-fallback).
  if (chain.networkId === BTC_NETWORK_ID && getBtcBackend().kind !== 'pioneer') {
    const backend = getBtcBackend()
    console.log(`[broadcast] BTC via self-host ${backend.kind}, len=${serializedTx.length}`)
    return await backend.broadcast({ network: chain.networkId, rawTxHex: serializedTx })
  }

  console.log(`[broadcast] Sending to Pioneer: networkId=${chain.networkId}, format=${chain.chainFamily === 'cosmos' ? 'base64' : 'hex'}, len=${serializedTx.length}`)
  let result: any
  try {
    result = await pioneer.Broadcast({ networkId: chain.networkId, serialized: serializedTx })
  } catch (error: any) {
    // Swagger rejects non-2xx responses before the ordinary result parser runs.
    // A gateway timeout is not a node rejection, even when it has a JSON body.
    if (chain.chainFamily === 'utxo' && isBroadcastTimeout(error)) {
      throw new Error('Request timed out. Check Activity before sending again.')
    }
    const reason = broadcastHttpRejectionReason(error)
    if (reason) throw new Error(`Broadcast rejected: ${reason}`)
    const message = typeof error?.message === 'string' ? error.message : typeof error === 'string' ? error : ''
    throw new Error(`Broadcast failed: ${message.trim().slice(0, 2_000) || 'provider request failed'}`)
  }
  const data = result?.data
  console.log(`[broadcast] Pioneer response: ${JSON.stringify(data).slice(0, 500)}`)

  // Tendermint: detect on-chain broadcast failure even if txid is present
  const txResponse = data?.results?.raw?.tx_response
  if (txResponse && txResponse.code != null && String(txResponse.code) !== '0') {
    const rawLog = txResponse.raw_log || 'Broadcast failed'
    throw new Error(`Broadcast rejected: ${rawLog}`)
  }

  // Detect broadcast failure — Pioneer wraps errors in { success: false, error: ... }
  if (data && typeof data === 'object' && data.success === false) {
    const errMsg = broadcastRejectionReason(data) || JSON.stringify(data.error || data)
    throw new Error(`Broadcast rejected: ${errMsg}`)
  }

  const txid = data?.txid || data?.tx_hash || data?.hash || (typeof data === 'string' && data.length >= 32 ? data : undefined)
  if (txid) {
    // Accepted is recorded now; execution is checked in the background (the
    // tx watcher follows the recorded row). A failed check must never erase it.
    confirmAccountTx(chain, txid).catch(error => console.error(`[broadcast] ${error?.message || error}`))
    return { txid }
  }

  // If we get here, the response is unexpected — don't pretend it's a txid
  console.error(`[broadcast] Unexpected response:`, JSON.stringify(data).slice(0, 500))
  throw new Error(`Broadcast failed: unexpected response — ${JSON.stringify(data).slice(0, 200)}`)
}
