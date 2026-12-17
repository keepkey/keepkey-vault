import { utils } from 'ethers'
import bs58 from 'bs58'
import { solanaProbeMessages } from './solana'
import { readJupiterZOrder } from '../../src/shared/solana-jupiterz'
import { AlphaReview, type ReviewScreen } from '../../tests/emulator/alpha-review'
import { describeOpolisCall, findCertifiedEvmSchemaSpec, OPOLIS_PAY_ADDRESS } from '../../src/bun/evm-certified-schema'
import { firmwareClearSigns } from '../../src/bun/calldata-decoder'
import { parseSolanaMessage, parseSolanaTx, solanaMessageSlice } from '../../src/bun/solana-tx'
import { signTypedDataWithFeatures } from '../../src/bun/typed-data-sign'
import { add, families, type DescriptionCache, type HistoryRow, type Summary } from './history'

// The only wallet here is a fresh in-process emulator. Neither historical paths,
// attached metadata, callbacks, nor any REST endpoint are accepted from SQLite.
const ETH = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
const SOL = [0x8000002c, 0x800001f5, 0x80000000, 0x80000000]
const COSMOS = [0x8000002c, 0x80000076, 0x80000000, 0, 0]
function quantity(n: unknown) {
  if (typeof n === 'number' && !Number.isSafeInteger(n)) throw new Error('Invalid quantity')
  if (!/^(?:0x[\da-fA-F]{0,64}|[0-9]{1,78})$/.test(String(n))) throw new Error('Invalid quantity')
  const value = n === '0x' ? 0n : BigInt(String(n))
  if (value >= 1n << 256n) throw new Error('Invalid quantity')
  return value === 0n ? '0x' : utils.hexlify(value)
}

function plan(alpha: AlphaReview, route: string, body: any, cache: DescriptionCache) {
  const wallet = alpha.wallet as any
  if (route === '/eth/sign-transaction') {
    const chainId = Number(body.chainId), to = String(body.to || '').toLowerCase()
    const data = String(body.data || '0x').toLowerCase()
    if (!Number.isSafeInteger(chainId) || chainId <= 0 || chainId > 0xffffffff ||
      (to && !/^0x[\da-f]{40}$/.test(to)) || !/^0x(?:[\da-f]{2})*$/.test(data)) throw new Error('Invalid transaction')
    const value = quantity(body.value ?? 0)
    const opolis = describeOpolisCall(chainId, to, data, value)
    const native = firmwareClearSigns(to, data, chainId, '7.17.0', value)
    const spec = findCertifiedEvmSchemaSpec(chainId, to, data)
    const name = opolis?.method === 'approve' && native ? cache.forName(1, OPOLIS_PAY_ADDRESS) : undefined
    const payload = native ? name :
      spec && (spec.protocol !== 'Opolis' || opolis) && (value === '0x' || spec.intent?.valueRole) ? cache.forSpec(spec) : undefined
    const tx = {
      addressNList: ETH, chainId, to, data, value, nonce: quantity(body.nonce),
      gasLimit: quantity(body.gasLimit ?? body.gas),
      ...(body.maxFeePerGas != null
        ? { maxFeePerGas: quantity(body.maxFeePerGas), maxPriorityFeePerGas: quantity(body.maxPriorityFeePerGas ?? 0) }
        : { gasPrice: quantity(body.gasPrice) }),
      ...(payload ? { txMetadata: { signedPayload: payload, keyId: 128 } } : {}),
    }
    // All labels are local constants or from the checked-in catalog.
    const profile = opolis ? 'Opolis · ' + opolis.method + ' · ' + spec!.args[1].symbol :
      data === '0x' ? 'Native transfer' : spec ? (spec.protocol ?? 'Catalog') + ' · ' + spec.method :
      data.startsWith('0x095ea7b3') ? 'Approval selector' : data.startsWith('0xa9059cbb') ? 'Token transfer selector' :
      data.startsWith('0x3593564c') ? 'Router execute selector' : 'Other contract call'
    const description = name ? 'Cached signed name' : payload ? 'Cached signed schema' :
      native || (data === '0x' && to) ? 'Native decoder predicted' : spec ? 'Catalog only' : 'No matching offline description'
    return { profile, description, run: () => wallet.ethSignTx(tx) }
  }
  if (route === '/solana/sign-transaction') {
    const raw = body.raw_tx ?? body.rawTx ?? body.transactionBase64
    if (typeof raw !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('Invalid transaction')
    const wire = Uint8Array.from(Buffer.from(raw, 'base64'))
    const parsed = parseSolanaTx(wire)
    const message = solanaMessageSlice(wire, parsed)
    const decoded = parseSolanaMessage(message)
    if (parsed.sigCount !== decoded.header.numRequiredSignatures) throw new Error('Incorrect signature count')
    const order = readJupiterZOrder(wire)
    const profile = order ? 'JupiterZ · ' + order.payAsset + ' to ' + order.receiveAsset : 'Solana ' + decoded.version + (parsed.sigCount > 1 ? ' · multiple signers' : ' · single signer')
    const description = decoded.altEntries.length ? 'Lookup tables unavailable offline' : 'Original message · fixture signer'
    return { profile, description, wire, run: () => wallet.solanaSignTx({
      addressNList: SOL, rawTx: Buffer.from(message).toString('base64'),
    }) }
  }
  if (route === '/eth/sign-typed-data') {
    const typedData = typeof body.typedData === 'string' ? JSON.parse(body.typedData) : body.typedData
    if (!typedData?.types || !typedData?.message) throw new Error('Invalid typed data')
    const known = ['SafeTx', 'Permit', 'PermitSingle', 'PermitBatch', 'OrderComponents', 'ClobAuth']
    const profile = known.includes(typedData.primaryType) ? String(typedData.primaryType) : 'Other typed data'
    return { profile, description: 'Structured fields · no network lookups',
      run: () => signTypedDataWithFeatures(wallet, { addressNList: ETH, typedData }) }
  }
  if (route === '/eth/sign' || route === '/solana/sign-message') {
    if (typeof body.message !== 'string') throw new Error('Invalid message')
    const solana = route === '/solana/sign-message'
    return { profile: 'Message', description: 'Message prompt',
      run: () => solana ? wallet.solanaSignMessage({ addressNList: SOL, message: body.message, showDisplay: true })
        : wallet.ethSignMessage({ addressNList: ETH, message: body.message }) }
  }
  const doc = body.signDoc
  if (!Array.isArray(doc?.msgs) || !doc.fee) throw new Error('Invalid Amino request')
  const tx = { addressNList: COSMOS, tx: { msg: doc.msgs, fee: doc.fee, memo: doc.memo || '', signatures: [] },
    chain_id: doc.chain_id, account_number: String(doc.account_number), sequence: String(doc.sequence) }
  return { profile: 'Amino', description: 'Standard test account',
    run: () => route.startsWith('/osmosis/') ? wallet.osmosisSignTx(tx) : wallet.cosmosSignTx(tx) }
}

function failureKind(e: any) {
  const reason = String(e?.message?.message ?? e?.message ?? e?.getMessage?.() ?? e ?? '')
  if (/timeout|timed out/i.test(reason)) return 'Transport timeout'
  if (/invalid.*(signature|signer)|not.*signer|wrong.*signer|address mismatch|key mismatch/i.test(reason)) return 'Fixture signer mismatch'
  if (/metadata|schema|certificate/i.test(reason)) return 'Description refused'
  if (/reject|cancel|denied/i.test(reason)) return 'Rejected before a screen'
  if (/not supported|unsupported|not implemented/i.test(reason)) return 'Unsupported by transport'
  return 'Stopped before a screen'
}

/** Run one request per retained row, including repeats and historic failures.
 * Every database-sourced prompt is declined on screen one. No approver or
 * custom wallet can be injected via the caller, file, or DB. */
export async function reviewRows(alpha: AlphaReview, history: {
  summary: Summary; rows: HistoryRow[]; descriptions: DescriptionCache
}, progress?: (done: number, total: number) => void) {
  const { summary, rows, descriptions } = history
  const groups = new Map<string, Summary['groups'][number]>()
  let fixtureKey: Uint8Array | undefined
  let done = 0
  for (const row of rows) {
    const family = families.get(row.route) ?? 'Unrecognized route'
    const record = (outcome: string, profile = 'Unavailable', description = 'No review') => {
      const id = JSON.stringify([family, profile, description, outcome])
      const group = groups.get(id) ?? { family, profile, description, outcome, count: 0 }
      group.count++
      groups.set(id, group)
      add(summary.outcomes, outcome)
      progress?.(++done, rows.length)
    }
    if (!families.has(row.route)) { record('Unsupported route'); continue }
    if (row.oversized) { record('Oversized request'); continue }
    if (!row.body) { record('No request saved'); continue }
    let action: ReturnType<typeof plan>
    try {
      action = plan(alpha, row.route, JSON.parse(row.body), descriptions)
    } catch { record('Invalid or incomplete request'); continue }
    finally { row.body = null }
    const screens: ReviewScreen[] = []
    let outcome: string | undefined
    try {
      // No callback. The emulator sends only a negative DebugLink decision.
      await alpha.run(action.run, screens)
    } catch (e: any) {
      const first = screens[0]
      if (first) {
        const blocked = /not verified|unverified|blind.sign|blocked|raw data|unknown (contract|transaction)|unsafe|unrecognized/i.test(first.title + ' ' + first.body)
        outcome = blocked ? 'Warning · declined' : 'First screen · declined'
      } else outcome = failureKind(e)
    } finally {
      for (const screen of screens) {
        screen.pixels.fill(0)
        screen.body = screen.title = screen.sha256 = ''
      }
    }
    if (!outcome) throw new Error('Review unexpectedly completed without a rejection')
    record(outcome, action.profile, action.description)
    if (outcome === 'Transport timeout') throw new Error('Review timed out')
    if (outcome === 'Fixture signer mismatch' && 'wire' in action && action.wire) {
      const wallet = alpha.wallet as any
      fixtureKey ??= bs58.decode(await wallet.solanaGetAddress({ addressNList: SOL, showDisplay: false }))
      const { probes, order } = solanaProbeMessages(action.wire, fixtureKey)
      if (!probes.length) add(summary.fixtureProbes, 'No unsigned slot')
      for (const message of probes) {
        const frames: ReviewScreen[] = []
        let result: string | undefined
        try {
          await alpha.run(() => wallet.solanaSignTx({ addressNList: SOL, rawTx: message }), frames)
        } catch (e: any) {
          result = frames.length ? (/not verified|blind|unknown|unverified|opaque/i.test(frames[0].title + ' ' + frames[0].body)
            ? 'Warning · declined' : 'First screen · declined') : failureKind(e)
        } finally {
          message.fill(0)
          for (const f of frames) { f.pixels.fill(0); f.body = f.title = f.sha256 = '' }
        }
        if (!result || result === 'Transport timeout') throw new Error('Review stopped during a fixture probe')
        add(summary.fixtureProbes, (order ? 'JupiterZ taker · ' : probes.length > 1 ? 'Ambiguous signer · ' : 'Solana · ') + result)
      }
    }
  }
  summary.groups = Array.from(groups.values()).sort((a, b) => b.count - a.count || a.profile.localeCompare(b.profile))
  if (summary.groups.reduce((sum, g) => sum + g.count, 0) !== summary.requests) throw new Error('Incomplete history review')
  rows.length = 0
  return summary
}
