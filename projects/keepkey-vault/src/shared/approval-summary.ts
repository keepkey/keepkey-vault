/**
 * The approval card's three rows (What / At stake / Who), derived from the
 * facts the signing request already carries. No lookups. Anything not stated
 * by those facts reads as unknown, and a row says "KeepKey verified" only when
 * the device itself shows it.
 */
import { orderSetup } from './solana-jupiterz'
import { assessSigningRisk, BOUND_LIMIT, EVM_TOKENS, units, type DangerKind, type RiskAssessment } from './clearsign-risk'
import { CHAINS } from './chains'
import { cosmosDepositPreview } from './cosmosDepositPreview'
import { cosmosTxPreview } from './cosmosTxPreview'
import { evmMaxFee, evmNativeValue } from './evmFeePreview'
import { evmSignedChainId } from './certified-evm-envelope'
import { decodeMultiSend, safeContract } from './safe-tx'
import { signingReviewGuide, signingNetworkName } from './signing-review-guide'
import { NATIVE_IDENTITIES } from './symbolSquatter'
import { typedDataSpendAmounts } from './typedDataRows'
import { utxoPreview, UNREADABLE_MEMO, type UiMessage, type UtxoPreview } from './utxoPreview'
import type { SigningRequestInfo } from './types'

export type ApprovalBadge = 'device' | 'desktop' | 'none'
/** A string is request data or an English risk sentence, shown as is; a
 *  UiMessage is translated. */
export type ApprovalLine = string | UiMessage
export interface ApprovalRow { lines: ApprovalLine[]; badge: ApprovalBadge; unknown?: boolean; addresses: string[]
  /** What each address is, when they are different things. */
  labels?: UiMessage[] }
export interface ApprovalDestination {
  address: string
  label: 'Recipient' | 'Router'
  amount?: string
  unverified?: boolean
}
/** One call inside a Safe transaction, in the order it runs. */
export interface ApprovalCall {
  text: UiMessage
  address: string
  name?: string
  /** What `address` is to this call, when the text does not say. */
  label?: UiMessage
  /** This computer cannot say what this call does. */
  unread?: true
  /** Named by its function only: the contract is not identified. */
  guess?: true
  /** An allowance the next call to the same contract uses in full: that call's row says both. */
  folded?: true
  /** Runs other code as the Safe. */
  delegate?: true
  /** Tokens outside the reviewed list that this call names. */
  tokens?: string[]
}
/** One labelled line of a request that has its own reading (a swap order).
 *  These replace the stake and who rows on the card. */
export interface ApprovalFact {
  label: UiMessage
  text?: ApprovalLine
  address?: string
  /** An amount of a token this computer has not reviewed. `decimals` is what the token itself reports. */
  units?: { amount?: string; chainId: number; token: string; decimals?: number }
  /** Unix seconds. */
  time?: number
  /** Why this line deserves a second look. */
  flag?: UiMessage
}
/** calm: nothing stands out. caution: something is unknown or needs a second
 *  look. danger: it can lose what the account or Safe holds. */
export type ApprovalTone = 'calm' | 'caution' | 'danger'
/** The notice for a request the device blind-signs. The Advanced Mode button says the same, so the card can drop it there. */
export const DEVICE_CANNOT_SHOW = 'Your KeepKey cannot show everything in this request.'
export interface ApprovalSummary {
  tone: ApprovalTone
  facts?: ApprovalFact[]
  /** The calls of a Safe transaction, when they parse. */
  calls?: ApprovalCall[]
  /** Unreviewed tokens the calls name, once each, with the symbol the token gives itself. */
  callTokens?: { symbol: string; address: string }[]
  /** The coins this request names, for their logos. Found by address, never by symbol. */
  coins?: { symbol: string; caip: string }[]
  /** Keep output order, including repeated addresses. A memo is separate from verified output facts. */
  destinations?: ApprovalDestination[]
  memo?: string
  memos?: UtxoPreview['memos']
  what: ApprovalRow
  atStake: ApprovalRow
  who: ApprovalRow
  /** The one red strip. */
  danger: UiMessage | null
  /** The one amber line. */
  notice: ApprovalLine | null
  /** Dangerous or unknown: the Enter key must not approve it. */
  enterBlocked: boolean
}

const DANGER: [DangerKind, string][] = [
  ['delegatecall', 'Delegatecall: other code runs as your Safe and can take everything it holds.'],
  ['lookalike', 'Look-alike address: this is not the address it imitates. This is a common scam.'],
  ['vault', 'Wrong swap vault: this payment does not go to an active vault. The funds can be lost.'],
  ['safeChange', 'This changes who controls your Safe.'],
  ['approveAll', 'Approve all: that address can take every NFT in this collection.'],
  ['unlimited', 'Unlimited approval: that address can take all of this token, at any time.'],
]

const msg = (text: string, values?: UiMessage['values']): UiMessage => ({ text, ...(values ? { values } : {}) })
const WHAT_UNKNOWN = msg('Unknown action. We cannot read what this does.')
const STAKE_UNKNOWN = msg('Unknown. It could move anything this account can move.')
const NO_FUNDS = msg('Nothing leaves now. This is a signature.')
const NOT_IDENTIFIED = msg('Not identified')
/** Risk sentences about the device's screens, not about what is at stake. */
const ABOUT_SCREENS = /^(Your KeepKey|This computer decodes|This computer does not predict)/
/** Said by the rows themselves ("Unknown ..."), so never the amber line. */
const SAID_BY_ROWS = /cannot show what this call|cannot read|Nobody can check|cannot confirm what your KeepKey/

type Partial3 = Record<'what' | 'atStake' | 'who', { lines: ApprovalLine[]; unknown?: boolean; addresses?: string[]; labels?: UiMessage[]; badge?: ApprovalBadge }>
  & { calls?: ApprovalCall[]; facts?: ApprovalFact[]
    /** The risk sentence the facts already say, and the short line shown in its place. Any other serious sentence still wins. */
    said?: { risk: RegExp; notice: UiMessage } }

const unknownAction = (to?: string, value?: string): Partial3 => ({
  what: { lines: [WHAT_UNKNOWN], unknown: true },
  atStake: { lines: [value ? msg('{{amount}}, and possibly more.', { amount: value }) : STAKE_UNKNOWN], unknown: true },
  who: { lines: [NOT_IDENTIFIED], unknown: true, addresses: to ? [to] : [] },
})

/** A recipient or spender: its name only when this computer has one. */
function party(address: string | undefined, name?: string): Partial3['who'] {
  return {
    lines: [name ?? NOT_IDENTIFIED], addresses: address ? [address] : [],
    badge: name ? 'desktop' : 'none', unknown: !address,
  }
}

function nameOf(req: SigningRequestInfo, address: string): string | undefined {
  const known = req.knownAddresses?.find((k) => k.address.toLowerCase() === address.toLowerCase())
  return known?.name || undefined
}

/** Risk sentences that say what happens, for requests with no row builder. */
const facts = (risk: RiskAssessment | null) => (risk?.reasons ?? []).filter((r) => !ABOUT_SCREENS.test(r.text)).map((r) => r.text)


/** Best-effort read of a Universal-Router-shaped execute(commands, inputs, deadline) sent to a contract we have not
 *  identified: WRAP_ETH (0x0b) and V2_SWAP_EXACT_IN (0x08) only. Returns what the bytes say, nothing about what the
 *  contract does with them, so every row stays unknown. */
function routerGuess(data: string, chainId: number | undefined): Partial3 | undefined {
  const w = (o: number) => data.slice(10 + o * 2, 10 + o * 2 + 64)
  const n = (o: number) => (/^[0-9a-f]{64}$/.test(w(o)) ? Number(BigInt(`0x${w(o)}`)) : -1)
  const body = data.length - 10
  const arr = (rel: number) => { // [count, offsets..., items] of a dynamic array, bounds-checked
    if (rel < 0 || rel + 32 > body / 2) return undefined
    const count = n(rel); return count >= 0 && count <= 16 ? { count, base: rel + 32 } : undefined
  }
  const cmdOff = n(0), inOff = n(32)
  const cmdLen = n(cmdOff); if (cmdLen < 1 || cmdLen > 16 || cmdOff + 32 + cmdLen > body / 2) return undefined
  const cmds = data.slice(10 + (cmdOff + 32) * 2, 10 + (cmdOff + 32 + cmdLen) * 2)
  const inputs = arr(inOff); if (!inputs || inputs.count !== cmdLen) return undefined
  const item = (i: number) => { // offsets are relative to the start of the array content
    const at = inputs.base + n(inputs.base + 32 * i); const len = n(at); return len >= 0 && at + 32 + len <= body / 2 ? { at: at + 32, len } : undefined
  }
  const lines: ApprovalLine[] = []; const who: string[] = []
  for (let i = 0; i < cmdLen; i++) {
    const op = parseInt(cmds.slice(i * 2, i * 2 + 2), 16) & 0x3f; const it = item(i); if (!it) return undefined
    if (op === 0x0b && it.len >= 64) lines.push(msg('Wraps {{amount}}', { amount: evmNativeValue(String(BigInt(`0x${w(it.at + 32)}`)), chainId) ?? '' }))
    else if (op === 0x08 && it.len >= 160) {
      const recipient = `0x${w(it.at).slice(24)}`; const min = BigInt(`0x${w(it.at + 64)}`)
      const pathAt = it.at + n(it.at + 96); const pathLen = n(pathAt)
      const out = pathLen >= 41 ? `0x${data.slice(10 + (pathAt + 32 + pathLen - 20) * 2, 10 + (pathAt + 32 + pathLen) * 2)}` : undefined
      const t = out ? EVM_TOKENS[`${chainId}:${out}`] : undefined
      lines.push(msg('Swaps for at least {{amount}}', { amount: t ? `${units(min.toString(), t.decimals)} ${t.symbol}` : `${min} base units of ${out ?? 'an unknown token'}` }))
      who.push(recipient)
    } else return undefined // anything else we do not read: say nothing rather than half of it
  }
  return lines.length ? { what: { lines: [msg('Looks like a swap. Read from the call data; the contract is not identified.')], unknown: true },
    atStake: { lines: [...lines, STAKE_UNKNOWN], unknown: true }, who: { lines: [NOT_IDENTIFIED], unknown: true, addresses: who } } : undefined
}

/** Aerodrome's own Router and pool factory on Base (aerodrome.finance, contracts repository). */
const AERODROME = '0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43'
const AERODROME_FACTORY = '420dd381b31aef6683db6b902084cb0ffece40da'

/** swapExactTokensForTokens(amountIn, amountOutMin, routes[], to, deadline) at that Router, through that factory only,
 *  each hop starting where the last one ended. Anything else, trailing bytes included, is not read. */
function aerodromeSwap(chainId: number, to: string, data: string) {
  if (chainId !== 8453 || to !== AERODROME || !data.startsWith('0xcac88ea9')) return undefined
  const w = data.slice(10).match(/.{64}/g) ?? [], hops = w.length > 5 ? Number(BigInt(`0x${w[5]}`)) : 0
  if (hops < 1 || hops > 5 || data.length !== 10 + 64 * (6 + 4 * hops) || BigInt(`0x${w[2]}`) !== 160n) return undefined
  const address = (word: string) => (/^0{24}/.test(word) ? `0x${word.slice(24)}` : undefined)
  const recipient = address(w[3]!), from = address(w[6]!)
  let at = from
  for (let i = 0; i < hops; i++) {
    const [a, b, stable, factory] = w.slice(6 + 4 * i, 10 + 4 * i)
    if (!at || address(a!) !== at || !/^0{63}[01]$/.test(stable!) || factory !== AERODROME_FACTORY.padStart(64, '0')) return undefined
    at = address(b!)
  }
  return recipient && from && at ? { amount: BigInt(`0x${w[0]}`), least: BigInt(`0x${w[1]}`), recipient, from, into: at } : undefined
}

/** A reviewed token, or what an unreviewed one says of itself. One wearing the name of a coin we know is not named. */
function callToken(req: SigningRequestInfo, chainId: number, address: string): { symbol: string; decimals: number } | undefined {
  const known = EVM_TOKENS[`${chainId}:${address}`]
  if (known) return known
  const symbol = req.tokenSymbols?.[address], decimals = req.tokenDecimals?.[address]
  if (!symbol || decimals === undefined) return undefined
  const taken = symbol.toUpperCase()
  return NATIVE_IDENTITIES.has(taken) || Object.values(EVM_TOKENS).some((t) => t.symbol.toUpperCase() === taken) ? undefined : { symbol, decimals }
}

/** The network's own coin, and each token whose address is in the signed data. A symbol two of them share gets no logo. */
function requestCoins(req: SigningRequestInfo): { symbol: string; caip: string }[] {
  const chainId = Number(req.typedDataDecoded?.domain?.chainId ?? req.chainId)
  const native = CHAINS.find((c) => c.chainFamily === 'evm' && Number(c.chainId) === chainId)
  if (!native || !/^\/eth\//.test(req.method)) return []
  const signed = `${req.to ?? ''} ${typeof req.data === 'string' ? req.data : ''} ${req.typedDataDecoded ? JSON.stringify(req.typedDataDecoded, (_k, v) => (typeof v === 'bigint' ? String(v) : v)) : ''}`.toLowerCase()
  const tokens = [...Object.entries(EVM_TOKENS).flatMap(([key, t]) => (key.startsWith(`${chainId}:`) ? [[key.split(':')[1]!, t.symbol] as const] : [])), ...Object.entries(req.tokenSymbols ?? {})]
    .filter(([address]) => signed.includes(address.slice(2).toLowerCase()))
  const all = [{ symbol: native.symbol, caip: native.caip }, ...tokens.map(([address, symbol]) => ({ symbol, caip: `eip155:${chainId}/erc20:${address.toLowerCase()}` }))]
  return all.filter((c) => all.every((o) => o.caip === c.caip || o.symbol !== c.symbol))
}

type InnerCall = { operation: number; to: string; value: bigint; data: string }
/** One call a Safe makes, only from what its bytes say about contracts we
 *  know. Anything else is unread: the caller must not call it calm. */
function safeCallLine(req: SigningRequestInfo, chainId: number, call: InnerCall, before: InnerCall[] = []): ApprovalCall {
  const unread: ApprovalCall = { text: msg('A call we cannot read'), address: call.to, unread: true }
  const named = (address: string) => { const name = nameOf(req, address); return name ? { name } : {} }
  if (call.operation !== 0) return { ...unread, delegate: true }
  if (call.data === '0x') {
    const amount = evmNativeValue(call.value.toString(), chainId)
    return amount && call.value > 0n ? { text: msg('Send {{amount}}', { amount }), address: call.to, ...named(call.to) } : unread
  }
  if (call.value !== 0n) return unread
  const swap = aerodromeSwap(chainId, call.to, call.data)
  if (swap) {
    const from = callToken(req, chainId, swap.from), into = callToken(req, chainId, swap.into)
    const tokens = [swap.from, swap.into].filter((t) => !EVM_TOKENS[`${chainId}:${t}`])
    if (!from || !into) return { ...unread, tokens }
    const values = { from: `${units(swap.amount.toString(), from.decimals)} ${from.symbol}`, to: `${units(swap.least.toString(), into.decimals)} ${into.symbol}` }
    const own = swap.recipient === req.to?.toLowerCase()
    return { text: swap.least > 0n ? msg('Swap {{from}} for at least {{to}}', values) : msg('Swap {{from}} for {{to}}, with no minimum', { ...values, to: into.symbol }),
      label: msg(own ? 'On Aerodrome, paid to your Safe' : 'On Aerodrome, paid to'), address: swap.recipient, ...named(swap.recipient), ...(tokens.length ? { tokens } : {}) }
  }
  // Only the function's name is known, not whose contract it is: claimCapitalRewards(address), deposit(token, amount), stake(amount).
  const guess = (text: UiMessage, tokens?: string[]): ApprovalCall => ({ text, label: msg('A contract we do not know'), address: call.to, ...named(call.to), guess: true, ...(tokens ? { tokens } : {}) })
  const [, claim, put, putAmount, stake] = /^0x(?:(51f65764)0{24}[0-9a-f]{40}|47e7ef240{24}([0-9a-f]{40})([0-9a-f]{64})|a694fc3a([0-9a-f]{64}))$/.exec(call.data) ?? []
  if ((claim || put || stake) && call.to !== req.to?.toLowerCase() && !EVM_TOKENS[`${chainId}:${call.to}`]) {
    if (claim) return guess(msg('Looks like a rewards claim'))
    // stake() names no token; the allowance given to the same contract for the same amount does.
    const into = put ? `0x${put}` : before.find((c) => c.data === `0x095ea7b3${call.to.slice(2).padStart(64, '0')}${stake}`)?.to
    const token = into && callToken(req, chainId, into), tokens = into && !EVM_TOKENS[`${chainId}:${into}`] ? [into] : undefined
    if (!token) return { ...unread, ...(tokens ? { tokens } : {}) }
    return guess(msg(put ? 'Looks like a deposit of {{amount}}' : 'Looks like staking {{amount}}', { amount: `${units(BigInt(`0x${putAmount ?? stake}`).toString(), token.decimals)} ${token.symbol}` }), tokens)
  }
  const args = /^0x(a9059cbb|095ea7b3)0{24}([0-9a-f]{40})([0-9a-f]{64})$/.exec(call.data)
  if (!args) return unread
  const reviewed = !!EVM_TOKENS[`${chainId}:${call.to}`], token = callToken(req, chainId, call.to)
  if (!token) return { ...unread, tokens: [call.to] }
  const raw = BigInt(`0x${args[3]}`), address = `0x${args[2]}`
  const amount = `${units(raw.toString(), token.decimals)} ${token.symbol}`
  const own = reviewed ? {} : { tokens: [call.to] }
  if (args[1] === 'a9059cbb') return { text: msg('Send {{amount}}', { amount }), address, ...named(address), ...own }
  return { address, ...(chainId === 8453 && address === AERODROME ? { name: 'Aerodrome Router' } : named(address)), ...own, text: raw === 0n ? msg('No longer allowed to spend {{token}}', { token: token.symbol })
    : raw >= BOUND_LIMIT ? msg('Allow spending all your {{token}}, now and later', { token: token.symbol })
      : msg('Allow spending up to {{amount}}, now and later', { amount }) }
}

/** The calls of execTransaction(to, value, data, operation, safeTxGas, baseGas,
 *  gasPrice, gasToken, refundReceiver, signatures). Undefined when they do not
 *  parse, when a delegatecall is not to Safe's own batch contract, or when the
 *  Safe would also pay a gas refund: that payment is not in the list. */
function safeExecCalls(req: SigningRequestInfo, chainId: number, data: string): ApprovalCall[] | undefined {
  const word = (i: number) => data.slice(10 + 64 * i, 74 + 64 * i)
  if (!/^0x[0-9a-f]+$/.test(data) || !/^0{24}/.test(word(0)) || !/^0{63}[01]$/.test(word(3)) || !/^0{64}$/.test(word(6))) return undefined
  const offset = BigInt(`0x${word(2)}`)
  if (offset > BigInt(data.length)) return undefined
  const at = 10 + Number(offset) * 2, lengthWord = data.slice(at, at + 64)
  if (lengthWord.length !== 64 || BigInt(`0x${lengthWord}`) > BigInt(data.length)) return undefined
  const size = Number(BigInt(`0x${lengthWord}`)) * 2, inner = data.slice(at + 64, at + 64 + size)
  if (inner.length !== size) return undefined
  const to = `0x${word(0).slice(24)}`, value = BigInt(`0x${word(1)}`)
  if (word(3).endsWith('0')) return [safeCallLine(req, chainId, { operation: 0, to, value, data: `0x${inner}` })]
  const kind = safeContract(chainId, to)?.kind
  const calls = kind === 'multisend' || kind === 'multisend-call-only' ? decodeMultiSend(`0x${inner}`) : null
  const read = calls?.map((call, i) => safeCallLine(req, chainId, call, calls.slice(0, i)))
  return read?.map((call, i) => {
    const next = read[i + 1]
    return call.text.text === 'Allow spending up to {{amount}}, now and later' && next?.guess && next.address === call.address
      && next.text.values?.amount === call.text.values?.amount ? { ...call, folded: true as const } : call
  })
}

function evmTransaction(req: SigningRequestInfo, risk: RiskAssessment | null): Partial3 {
  const chainId = evmSignedChainId(req.chainId)
  const to = req.to
  const data = (typeof req.data === 'string' && req.data !== '' ? req.data : '0x').toLowerCase()
  const native = evmNativeValue(req.value ?? '0', chainId)
  const sends = native !== null && !/^0 /.test(native) ? native : undefined
  const maxFee = evmMaxFee(req.rawRequestBody, req.chainId)
  const fee: ApprovalLine[] = maxFee ? [msg('Network fee up to {{fee}}', { fee: maxFee })] : []
  const word = (i: number) => data.slice(10 + 64 * i, 74 + 64 * i)
  const addr = (i: number) => (/^0{24}[0-9a-f]{40}$/.test(word(i)) ? `0x${word(i).slice(24)}` : undefined)
  const num = (i: number) => (/^[0-9a-f]{64}$/.test(word(i)) ? BigInt(`0x${word(i)}`) : undefined)
  const token = to ? EVM_TOKENS[`${chainId}:${to.toLowerCase()}`] : undefined
  const tokenName = token?.symbol ?? `${to}`
  const amount = (raw: bigint) => (token ? `${units(raw.toString(), token.decimals)} ${token.symbol}` : `${raw} (${to})`)
  const sel = data.slice(0, 10)
  const stake = (...lines: ApprovalLine[]) => ({ lines: [...lines, ...(sends && data !== '0x' ? [sends] : []), ...fee] })

  if (data === '0x') {
    if (!to || native === null) return unknownAction(to, sends)
    return { what: { lines: [msg('Send')] }, atStake: { lines: [native, ...fee] }, who: party(to, nameOf(req, to)) }
  }
  if (sel === '0xa9059cbb' && data.length === 138 && addr(0) && num(1) !== undefined) {
    return { what: { lines: [msg('Send tokens')] }, atStake: stake(amount(num(1)!)), who: party(addr(0), req.recognizedRecipient ?? nameOf(req, addr(0)!)),
      ...(token || sends ? {} : { facts: [
        { label: msg('Amount'), units: unlisted(req, chainId ?? 0, to!, String(num(1))) },
        { label: msg('To'), ...((n) => (n ? { text: n } : {}))(req.recognizedRecipient ?? nameOf(req, addr(0)!)), address: addr(0) },
        ...(maxFee ? [{ label: msg('Network fee, at most'), text: maxFee }] : []),
      ] }) }
  }
  if ((sel === '0x095ea7b3' || sel === '0x39509351') && data.length === 138 && addr(0) && num(1) !== undefined) {
    const v = num(1)!
    const revoke = v === 0n && sel === '0x095ea7b3'
    return {
      what: { lines: [msg(revoke ? 'Remove a spending permission' : 'Let another address spend your tokens')] },
      atStake: stake(revoke ? msg('No longer allowed to spend {{token}}', { token: tokenName })
        : v >= BOUND_LIMIT ? msg('All your {{token}}, now and later', { token: tokenName })
          : msg('Up to {{amount}}, now and later', { amount: amount(v) })),
      who: party(addr(0), req.recognizedSpender),
      ...(revoke ? {} : spending([v >= BOUND_LIMIT ? { text: token ? msg('All your {{token}}', { token: tokenName }) : msg('All of this token'), ...(token ? {} : { units: unlisted(req, chainId ?? 0, to!) }) }
        : token ? { text: amount(v) } : { units: unlisted(req, chainId ?? 0, to!, String(v)) }], addr(0), req.recognizedSpender, SPEND_AGAIN, maxFee ?? undefined)),
    }
  }
  if (sel === '0xa22cb465' && data.length === 138 && addr(0) && num(1) !== undefined) {
    const revoke = num(1) === 0n
    return {
      what: { lines: [msg(revoke ? 'Remove a spending permission' : 'Let another address move all your NFTs in a collection')] },
      atStake: stake(revoke ? msg('No longer allowed to spend {{token}}', { token: to! }) : msg('Every NFT in collection {{collection}}', { collection: to! })),
      who: party(addr(0), req.recognizedSpender),
    }
  }
  if (sel === '0x42842e0e' && data.length === 202 && addr(1)) {
    return {
      what: { lines: [msg('Move an NFT')] },
      atStake: stake(msg('Token ID {{id}}', { id: String(num(2)) }), msg('Collection {{collection}}', { collection: to! })),
      who: party(addr(1), nameOf(req, addr(1)!)),
    }
  }
  if (sel === '0x6a761202' && data.length >= 10 + 64 * 11) {
    const delegatecall = word(3).endsWith('1')
    const calls = to && chainId !== undefined ? safeExecCalls(req, chainId, data) : undefined
    const ownCode = delegatecall && chainId !== undefined && addr(0) ? safeContract(chainId, addr(0)!) : undefined
    // ETH this account sends along is not one of the Safe's calls.
    if (calls && !sends && calls.every((c) => !c.unread && !c.guess)) {
      const payments = calls.every((c) => c.text.text === 'Send {{amount}}')
      return {
        calls,
        what: { lines: [calls.length === 1 ? msg(payments ? 'Your Safe makes a payment' : 'Your Safe makes a call')
          : msg(payments ? 'Your Safe makes {{n}} payments' : 'Your Safe makes {{n}} calls', { n: calls.length })] },
        atStake: { lines: fee },
        who: party(to, nameOf(req, to!)),
      }
    }
    return {
      ...(calls ? { calls } : {}),
      what: { lines: [calls && calls.length > 1 ? msg('Your Safe makes {{n}} calls', { n: calls.length }) : msg('Run a Safe transaction')] },
      // The list and the line above it already say it.
      atStake: { lines: calls && !sends ? fee : [delegatecall ? msg('Everything your Safe holds') : msg('Unknown. It could move anything your Safe holds.'), ...fee], unknown: true },
      who: calls && !sends ? party(to, nameOf(req, to!)) : { ...party(to, to ? nameOf(req, to) : undefined), addresses: [to!, ...(addr(0) ? [addr(0)!] : [])],
        labels: [msg('Your Safe'), ownCode ? msg('Runs Safe’s own {{name}}', { name: `${ownCode.name} ${ownCode.version}` })
          : msg(delegatecall ? 'Code it runs' : 'Contract it calls')] },
    }
  }
  if (sel === '0x23b872dd' && data.length === 202 && addr(0) && addr(1) && num(2) !== undefined) {
    // ERC-20 amount or NFT token ID: same selector, so an unlisted token shows the raw number.
    return {
      what: { lines: [msg('Send tokens')] },
      atStake: stake(amount(num(2)!)),
      who: { ...party(addr(1), nameOf(req, addr(1)!)), addresses: [addr(1)!, addr(0)!] },
    }
  }
  const field = (n: string) => req.calldataDecoded?.fields.find((f) => f.name === n)?.value
  if (field('Action')?.startsWith('Swap ') && field('Input amount') && field('Minimum output')) {
    const recipient = field('Output destination') ?? field('Recipient')
    const bare = recipient?.match(/0x[0-9a-fA-F]{40}/)?.[0]
    return {
      what: { lines: [msg('Swap')] },
      atStake: stake(field('Input amount')!, msg('Receive at least {{amount}}', { amount: field('Minimum output')! })),
      who: { ...party(to, field('Protocol')), addresses: [to!, ...(recipient ? [bare ?? recipient] : [])] },
      ...(req.calldataDecoded!.source === 'local' && req.calldataDecoded!.functionType === 'swap' && bare === recipient && bare && req.from ? decodedSwap(req, field, bare, chainId ?? 0, maxFee ?? undefined) : {}),
    }
  }
  const d = req.erc7730Description
  if (req.erc7730 && d) {
    return {
      what: { lines: [d.summary ?? d.intent] },
      atStake: stake(...d.fields.map((f) => `${f.label}: ${f.value}`)),
      who: party(to, d.protocol?.name),
    }
  }
  // Protocols this computer decodes (bridges, router deposits): its own sentences.
  const lines = facts(risk)
  if (req.certifiedEvmSchema || req.deviceClearSigns || (risk && risk.tier !== 'red')) {
    return {
      what: { lines: [req.calldataDecoded?.method && req.calldataDecoded.source !== 'none' ? `${req.calldataDecoded.dappName}: ${req.calldataDecoded.method}` : msg('Contract call')] },
      // Nothing stated is unknown, never a calm empty row.
      atStake: lines.length ? stake(...lines) : { ...stake(STAKE_UNKNOWN), unknown: true },
      who: party(to, req.recognizedSpender),
    }
  }
  if (sel === '0x3593564c') {
    const g = routerGuess(data, chainId)
    if (g) { g.who.addresses = [to!, ...(g.who.addresses ?? [])]; return g }
  }
  return unknownAction(to, sends)
}

/** An amount of a token outside the reviewed list, with the decimals read from the token when it answered. */
const unlisted = (req: SigningRequestInfo, chainId: number, token: string, amount?: string): NonNullable<ApprovalFact['units']> => {
  const decimals = req.tokenDecimals?.[token.toLowerCase()]
  return { ...(amount !== undefined ? { amount } : {}), chainId, token, ...(decimals !== undefined ? { decimals } : {}) }
}

/** A swap this computer decoded in full at a pinned contract, paid out on this chain. */
function decodedSwap(req: SigningRequestInfo, field: (n: string) => string | undefined, recipient: string, chainId: number, fee?: string): Partial<Partial3> & Pick<Partial3, 'what'> {
  const own = recipient.toLowerCase() === req.from!.toLowerCase()
  const amount = (text: string): Pick<ApprovalFact, 'text' | 'units'> => {
    const raw = /^(\d+) base units of token (0x[0-9a-fA-F]{40})$/.exec(text)
    return raw ? { units: unlisted(req, chainId, raw[2]!, raw[1]!) } : { text }
  }
  const validUntil = field('Valid until')
  return {
    what: { lines: [msg('Swap on {{app}}', { app: req.calldataDecoded!.dappName })] },
    facts: [
      { label: msg('You pay'), ...amount(field('Input amount')!) },
      { label: msg('You receive, at least'), ...amount(field('Minimum output')!) },
      own ? { label: msg('Paid to'), text: msg('This wallet') } : { label: msg('Paid to'), address: recipient, flag: msg('Not your account') },
      ...(validUntil ? [{ label: msg('Valid until'), text: validUntil }] : []),
      ...(fee ? [{ label: msg('Network fee, at most'), text: fee }] : []),
    ],
    ...(own ? {} : { said: { risk: /^The swap output goes to 0x[0-9a-f]{40}, which is NOT the account signing this/, notice: msg('What you buy goes to another address, not to you.') } }),
  }
}

/** A spending permission: how much, and who may take it. */
function spending(limit: Pick<ApprovalFact, 'text' | 'units'>[], spender: string | undefined, name: string | undefined, notice: UiMessage, fee?: ApprovalLine): Pick<Partial3, 'facts' | 'said'> {
  return {
    facts: [
      ...limit.map((l): ApprovalFact => ({ label: msg('Spending limit'), ...l })),
      { label: msg('Who can spend it'), ...(name ? { text: name } : { flag: NOT_IDENTIFIED }), ...(spender ? { address: spender } : {}) },
      ...(fee ? [{ label: msg('Network fee, at most'), text: fee }] : []),
    ],
    said: { risk: /^Lets .+ (spend|take) .+(without asking you again|no transaction from you is needed)\.$/, notice },
  }
}
const SPEND_AGAIN = msg('It can spend this now and later, without asking you again.')

/** A CoW order the decoder matched at the pinned settlement: who pays what, to whom, until when. */
function cowOrder(req: SigningRequestInfo, lines: string[]): Partial3 {
  const d = req.typedDataDecoded!
  const field = (label: string) => d.fields.find((f) => f.label === label)
  const sell = field('Sell') ?? field('Sell at most'), buy = field('Receive at least') ?? field('Receive')
  const receiver = String(field('Receiver')?.raw ?? '')
  const own = /^0x0{40}$/.test(receiver) || (!!req.from && receiver.toLowerCase() === req.from.toLowerCase())
  const amount = (f: typeof sell, token: string): Pick<ApprovalFact, 'text' | 'units'> => (/ base units of token /.test(f?.value ?? '')
    ? { units: unlisted(req, Number(d.domain.chainId), String(field(token)?.raw ?? ''), String(f!.raw)) } : { text: f?.value ?? '' })
  const fee = field('Fee')
  return {
    what: { lines: [msg('Swap on {{app}}', { app: 'CoW Protocol' })] },
    atStake: { lines },
    who: party(receiver, d.operationName),
    facts: [
      { label: msg(field('Sell') ? 'You pay' : 'You pay, at most'), ...amount(sell, 'Sell Token') },
      { label: msg(field('Receive') ? 'You receive' : 'You receive, at least'), ...amount(buy, 'Buy Token') },
      own ? { label: msg('Paid to'), text: msg('This wallet') } : { label: msg('Paid to'), address: receiver, flag: msg('Not your account') },
      { label: msg('Valid until'), time: Number(field('Valid Until')?.raw) },
      ...(/^(0x)?0*$/.test(String(fee?.raw ?? '0')) ? [] : [{ label: msg('Fee, taken from what you pay'), ...amount(fee, 'Sell Token') }]),
    ],
    ...(own ? {} : { said: { risk: /^The tokens bought go to 0x[0-9a-f]{40}, which is NOT the account signing this/, notice: msg('What you buy goes to another address, not to you.') } }),
  }
}

function typedData(req: SigningRequestInfo, risk: RiskAssessment | null): Partial3 {
  const d = req.typedDataDecoded
  if (!d) return unknownAction()
  const field = (label: string) => d.fields.find((f) => f.label === label)
  const contract = d.domain.verifyingContract
  const lines = facts(risk)
  if (d.primaryType === 'SafeTx') {
    const delegatecall = risk?.reasons.some((r) => r.danger === 'delegatecall')
    const unreadable = risk?.reasons.some((r) => SAID_BY_ROWS.test(r.text))
    const target = String(field('To')?.raw ?? '')
    // A token transfer or approval is about its recipient or spender, not the token.
    const data = String(field('Data')?.raw ?? '').toLowerCase()
    const payee = delegatecall ? undefined : /^0x(?:a9059cbb|095ea7b3)0{24}([0-9a-f]{40})[0-9a-f]{64}$/.exec(data)?.[1]
    const who = payee ? `0x${payee}` : target
    return {
      what: { lines: [msg('Run a Safe transaction')] },
      atStake: { lines: delegatecall ? [msg('Everything your Safe holds'), ...lines] : lines, unknown: delegatecall || unreadable || lines.length === 0 },
      who: { ...party(who, nameOf(req, who)), addresses: [...new Set([who, target, ...(contract ? [contract] : [])])] },
    }
  }
  if (/^Permit/.test(d.primaryType) || contract?.toLowerCase() === '0x000000000022d473030f116ddee9f6b43ac78ba3') {
    const spender = String(field('Spender')?.raw ?? '')
    const amounts = typedDataSpendAmounts(d)
    const unlimited = risk?.reasons.some((r) => r.danger === 'unlimited')
    const token = [...new Set(amounts.map((a) => a.symbol).filter(Boolean))].join(', ') || String(field('Token')?.raw ?? contract ?? '')
    return {
      what: { lines: [msg('Sign a permission to spend your tokens')] },
      atStake: { lines: unlimited ? [msg('All your {{token}}, now and later', { token })]
        : amounts.length ? amounts.map((a) => msg('Up to {{amount}}, now and later', { amount: a.text })) : lines },
      who: party(spender || undefined, req.recognizedSpender),
      ...(amounts.length || unlimited ? spending(unlimited ? [{ text: msg('All your {{token}}', { token }) }] : amounts.map((a) => (a.unlisted && !a.unlimited ? { units: unlisted(req, Number(d.domain.chainId), a.unlisted, String(a.raw)) } : { text: a.text })), spender || undefined, req.recognizedSpender,
        msg(/TransferFrom$/.test(d.primaryType) ? 'It can take this once. Your signature alone is enough.' : 'It can spend this now and later. Your signature alone is enough.')) : {}),
    }
  }
  if (d.operationName === 'CoW Protocol Order' && d.isKnownType) return cowOrder(req, lines)
  return {
    what: { lines: [msg('Sign data: {{type}}', { type: d.primaryType })] },
    atStake: { lines: lines.length ? lines : [STAKE_UNKNOWN], unknown: !lines.length || !d.isKnownType },
    who: party(contract, d.protocolIdentityVerified ? d.operationName : undefined),
  }
}

function message(req: SigningRequestInfo, risk: RiskAssessment | null): Partial3 {
  const m = req.ethMessageDecoded ?? req.solanaMessageDecoded
  const guide = signingReviewGuide(req)
  const text = guide.fields.find((f) => f.label === 'Message')?.value
  const raw = String(req.ethMessageDecoded?.messageRaw ?? '')
  // A bare 32-byte code, transaction-shaped bytes or unreadable data can
  // authorize anything: only readable text is "nothing leaves now".
  const opaque = !guide.noFundsMove || text === undefined || /^0x[0-9a-fA-F]{64}$/.test(raw)
    || req.solanaMessageDecoded?.classification === 'binary-message'
    || (risk?.reasons.some((r) => r.level === 'critical' || r.level === 'high') ?? false)
  return {
    what: { lines: [msg('Sign a message'), ...(text !== undefined ? [text] : [m && 'messageHex' in m ? m.messageHex : raw])], unknown: text === undefined },
    atStake: { lines: [opaque ? STAKE_UNKNOWN : NO_FUNDS], unknown: opaque },
    who: req.appOrigin ? { lines: [req.appOrigin], badge: 'desktop' } : { lines: [NOT_IDENTIFIED] },
  }
}

function solana(req: SigningRequestInfo, risk: RiskAssessment | null): Partial3 {
  const d = req.solanaDecoded
  if (!d) return unknownAction()
  const order = d.jupiterZ
  if (order && req.from === order.taker && d.feePayer === order.maker) {
    return {
      what: { lines: ['JupiterZ (5 bps)  ·  Pay ' + order.pay + '  →  Receive ' + order.receive] },
      atStake: {
        lines: [
          orderSetup(order),
          'Maker pays ' + BigInt(order.feeLamports).toLocaleString('en-US') +
            ' lamports, including ' + BigInt(order.priorityLamports).toLocaleString('en-US') + ' priority.',
          ...facts(risk).filter(line => !line.startsWith('Network fee up to ') && !line.startsWith('JupiterZ program code')),
        ],
      },
      who: { lines: [order.makerSigned ? 'Maker and fee payer · signature checked' : 'Maker and fee payer · signature pending'], addresses: [order.maker] },
    }
  }
  const steps = d.instructions.filter((i) => i.programName !== 'Compute Budget Program' && !i.programId.startsWith('ComputeBudget'))
  const read = steps.filter((i) => i.status === 'known')
  const unread = steps.filter((i) => i.status !== 'known')
  // The risk sentences shorten addresses; the card shows every one in full.
  const keys = [...d.instructions.flatMap((i) => [i.programId, ...i.accounts.map((a) => a.pubkey)]), ...Object.values(d.tokenAccounts ?? {}).map((t) => t.owner)]
  const full = (line: string) => line.replace(/([1-9A-HJ-NP-Za-km-z]{4,6})…([1-9A-HJ-NP-Za-km-z]{4})/g,
    (short, head, tail) => keys.find((k) => k.startsWith(head) && k.endsWith(tail)) ?? short)
  const payees = read.flatMap((i) => i.accounts.filter((a) => /^(to|destination|recipient|delegate)$/i.test(a.label ?? ''))
    .map((a) => d.tokenAccounts?.[a.pubkey]?.owner ?? a.pubkey))
  const addresses = [...new Set([...payees, ...unread.map((i) => i.programId)])]
  return {
    what: {
      lines: [...read.map((i) => `${i.programName}: ${i.instructionName}`),
        ...(unread.length || !steps.length ? [read.length ? msg('Plus {{n}} actions we cannot read', { n: unread.length }) : WHAT_UNKNOWN] : [])],
      unknown: unread.length > 0 || steps.length === 0,
    },
    atStake: {
      lines: [...(unread.length || d.altResolutionIncomplete ? [STAKE_UNKNOWN] : []), ...facts(risk).map(full)],
      unknown: unread.length > 0 || !!d.altResolutionIncomplete,
    },
    who: { lines: [NOT_IDENTIFIED], addresses, unknown: unread.length > 0 },
  }
}

function tron(req: SigningRequestInfo, risk: RiskAssessment | null): Partial3 {
  const t = req.tronDecoded
  if (t) {
    return {
      what: { lines: [msg('Send')] },
      atStake: { lines: [t.amount, ...(t.feeLimit ? [msg('Network fee up to {{fee}}', { fee: t.feeLimit })] : [])] },
      who: party(t.to),
    }
  }
  const c = req.tronCall
  if (!c) return unknownAction(req.to)
  if (c.kind === 'TRC-20 approve') {
    const token = c.tokenSymbol ?? c.token
    return {
      what: { lines: [msg(c.revoke ? 'Remove a spending permission' : 'Let another address spend your tokens')] },
      atStake: { lines: [c.revoke ? msg('No longer allowed to spend {{token}}', { token })
        : c.unlimited ? msg('All your {{token}}, now and later', { token }) : msg('Up to {{amount}}, now and later', { amount: String(c.amount) })] },
      who: party(c.spender, c.spenderName),
      ...(c.revoke ? {} : spending([{ text: c.unlimited ? msg('All your {{token}}', { token }) : String(c.amount) }], c.spender, c.spenderName, SPEND_AGAIN)),
    }
  }
  if (c.kind === 'Contract call' && !c.contractName) return unknownAction(c.contract, c.callValue)
  return {
    what: { lines: [c.kind] },
    atStake: { lines: facts(risk) },
    who: 'contract' in c ? party(c.contract, c.contractName) : { lines: [NOT_IDENTIFIED] },
  }
}

function cosmos(req: SigningRequestInfo): Partial3 | undefined {
  const deposit = req.method === '/thorchain/sign-amino-deposit' ? cosmosDepositPreview(req.rawRequestBody, 'THORChain')
    : req.method === '/mayachain/sign-amino-deposit' ? cosmosDepositPreview(req.rawRequestBody, 'Maya') : undefined
  if (deposit) {
    return {
      what: { lines: [msg('Swap')] },
      atStake: { lines: [`${deposit.inputAmount} ${deposit.inputAsset}`, ...(deposit.minimum ? [msg('Receive at least {{amount}}', { amount: `${deposit.minimum} ${deposit.outputAsset ?? ''}` })] : [])] },
      who: { lines: [NOT_IDENTIFIED], addresses: deposit.destination ? [deposit.destination] : [] },
    }
  }
  const tx = cosmosTxPreview(req.method, req.rawRequestBody)
  if (!tx || tx.messages.length === 0) return undefined
  const rows = tx.messages.flatMap((m) => m.rows)
  const stake = rows.filter((r) => /amount|token|coin|funds/i.test(r.label)).map((r) => r.value)
  const payees = rows.filter((r) => /^(to address|receiver|recipient|grantee|validator address|validator dst address|contract)$/i.test(r.label)).map((r) => r.value)
  return {
    what: { lines: tx.messages.map((m) => m.type) },
    atStake: { lines: [...(stake.length ? stake : [STAKE_UNKNOWN]), ...(tx.fee ? [msg('Network fee up to {{fee}}', { fee: tx.fee })] : [])], unknown: !stake.length },
    who: { lines: [NOT_IDENTIFIED], addresses: payees },
  }
}

/** null: no three-row reading for this request type (Hive, which the existing
 *  view draws screen for screen). */
export function approvalSummary(req: SigningRequestInfo): ApprovalSummary | null {
  if (req.method === '/hive/posting-authority' && req.hivePostingReview) {
    const { account, droppedApps, droppedKeys, postingKey, previousThreshold } = req.hivePostingReview
    return {
      tone: 'danger',
      what: { badge: 'desktop', lines: [msg('Return Hive posting access to KeepKey'), '@' + account], addresses: [] },
      atStake: {
        badge: 'desktop',
        lines: [
          msg('Posting threshold'), previousThreshold + ' → 1',
          ...(droppedApps.length ? [msg('Apps losing access'), ...droppedApps.map(name => '@' + name)] : []),
          ...(droppedKeys.length ? [msg('Keys losing access'), ...droppedKeys] : []),
        ],
        addresses: [],
      },
      who: { badge: 'desktop', lines: [msg('Only this posting key will remain')], addresses: [postingKey] },
      danger: msg('Review every removal here. The device only shows the account.'),
      notice: null, enterBlocked: true,
    }
  }
  if (req.method.startsWith('/hive/')) return null
  const risk = assessSigningRisk(req)
  const utxo = req.method === '/utxo/sign-transaction' ? utxoPreview(req.rawRequestBody) : undefined
  let rows: Partial3
  let destinations: ApprovalDestination[] | undefined
  if (utxo) {
    destinations = utxo.sends.map((send) => ({ ...send, label: 'Recipient' }))
    rows = {
      what: { lines: [msg('Send')] },
      atStake: { lines: [...utxo.sends.map((s) => s.amount), ...(utxo.fee ? [msg('Network fee up to {{fee}}', { fee: utxo.fee })] : [])] },
      who: { lines: [NOT_IDENTIFIED], addresses: utxo.sends.map((s) => s.address) },
    }
  } else if (req.solanaMessageDecoded || req.ethMessageDecoded) rows = message(req, risk)
  else if (req.solanaDecoded || req.method.startsWith('/solana/')) rows = solana(req, risk)
  else if (req.method === '/eth/sign-typed-data') rows = typedData(req, risk)
  else if (req.method === '/eth/sign-transaction') rows = evmTransaction(req, risk)
  else if (req.method === '/tron/sign-transaction') rows = tron(req, risk)
  else if (req.swapOutput && req.value) {
    const { asset, network, recipient, expectedOutput } = req.swapOutput
    destinations = [{ address: recipient, label: 'Recipient' }]
    if (req.to) destinations.push({ address: req.to, label: 'Router' })
    rows = {
      what: { lines: [msg('Swap')] },
      atStake: { lines: [req.value, ...(expectedOutput ? [msg("Expected receive"), `${expectedOutput} ${asset} (${network})`] : [`→ ${asset} (${network})`])] },
      who: { lines: [NOT_IDENTIFIED], addresses: [recipient, ...(req.to ? [req.to] : [])] },
    }
  } else {
    // Previews Desktop builds itself already carry their units.
    const ownPreview = /sweep\/execute|monero\/send|zcash\/shielded/.test(req.method)
    rows = cosmos(req) ?? (req.value && (ownPreview || (req.to && /sign-transaction|sign-transfer/.test(req.method)))
      ? { what: { lines: [msg('Send')] }, atStake: { lines: [ownPreview ? req.value : `${req.value} ${signingNetworkName(req) ?? ''}`.trim()] }, who: party(req.to) }
      : unknownAction(req.to))
  }

  // "KeepKey verified" needs the device to show it from the bytes it signs. Any
  // gate, warning or unknown firmware means it does not.
  const gated = req.firmwareCannotSign || req.unverifiedOnDevice || req.needsBlindSigning
    || req.requiresAdvancedMode || req.requiresBlindSigningConsent
  const utxoShown = !!utxo && utxo.sends.length > 0 && utxo.sends.every((s) => !s.unverified)
  const shown = !req.solanaDecoded?.jupiterZ && !gated && !req.safeProxyWarnings?.length && !!req.firmwareVersion && (utxoShown || !!risk?.shownOnDevice)
  const row = (r: Partial3['what'], isWho = false): ApprovalRow => ({
    lines: r.lines, addresses: r.addresses ?? [], ...(r.unknown ? { unknown: true } : {}),
    ...(r.labels ? { labels: r.labels } : {}),
    badge: r.unknown ? 'none' : isWho ? r.badge ?? 'none' : shown ? 'device' : 'desktop',
  })
  const result = { what: row(rows.what), atStake: row(rows.atStake), who: row(rows.who, true) }
  // A sentence about what only this computer (or nobody) checked is not the device's.
  if (result.atStake.badge === 'device' && rows.atStake.lines.some((l) => typeof l === 'string' && /This computer|this computer|off-chain order/.test(l))) result.atStake.badge = 'desktop'
  // The Safe case states what is at stake even though the call is not read.
  if (rows.atStake.lines.some((l) => typeof l !== 'string' && l.text === 'Everything your Safe holds')) result.atStake.badge = 'desktop'

  const dangers = new Set(risk?.reasons.map((r) => r.danger))
  // Safe's own batch contract with every call read: the list says it all. A
  // delegatecall inside the batch is never read, so it keeps its warning.
  const safeCallsRead = !!rows.calls && !rows.atStake.unknown && rows.calls.every((c) => !c.unread)
  const unreadCalls = rows.calls?.filter((c) => c.unread).length ?? 0
  // Safe's own batch code is not the danger; a call in it that nobody can read is.
  const batched = dangers.has('delegatecall') && !!rows.calls && !rows.calls.some((c) => c.delegate) && rows.calls.some((c) => c.unread || c.guess)
  if (safeCallsRead || batched) dangers.delete('delegatecall')
  const kind = DANGER.find(([k]) => dangers.has(k))
  const danger = kind ? msg(kind[1]) : batched && unreadCalls ? msg('{{n}} of {{total}} calls cannot be read. That could move anything your Safe holds.', { n: unreadCalls, total: rows.calls!.length }) : null
  const alarms = (risk?.reasons ?? []).filter((r) => !r.danger && (r.level === 'high' || r.level === 'critical') && !SAID_BY_ROWS.test(r.text))
  const serious = alarms.find((r) => !rows.said?.risk.test(r.text))
  const expired = !!risk?.reasons.some((r) => /\bEXPIRED\b/.test(r.text))
  // The card reports unreadable data next to each affected output.
  const utxoNotice = utxo?.warnings.find(w => w.text !== UNREADABLE_MEMO)
  const notice: ApprovalLine | null = req.firmwareCannotSign ? msg('This KeepKey firmware cannot sign this.')
    : req.safeProxyWarnings?.length ? req.safeProxyWarnings[0]
    : serious ? serious.text
      : alarms.length ? rows.said!.notice
      : expired ? msg('This quote has expired.')
      : signingReviewGuide(req).warnings.some((w) => w.text.includes('hidden or direction-changing')) ? msg('Hidden characters change how this message reads.')
        : utxoNotice ? utxoNotice
          : req.unverifiedOnDevice ? msg('Not verified: check every screen on your KeepKey.')
            : req.requiresAdvancedMode || req.needsBlindSigning || req.requiresBlindSigningConsent
              ? msg(DEVICE_CANNOT_SHOW) : null
  const callTokens = [...new Set(rows.calls?.flatMap((c) => (c.unread ? [] : c.tokens ?? [])))].map((address) => ({ address, symbol: req.tokenSymbols?.[address] ?? '' }))
  const coins = requestCoins(req)
  const enterBlocked = !!rows.calls || !!utxo?.memos.some(m => !m.text) || !!req.solanaDecoded?.jupiterZ || !!danger || !!gated || expired || risk?.level === 'high' || risk?.level === 'critical'
    || Object.values(result).slice(0, 2).some((r) => r.unknown)
  const caution = !!notice && !(typeof notice !== 'string' && notice.text === DEVICE_CANNOT_SHOW)
  const tone: ApprovalTone = danger ? 'danger' : caution || rows.calls?.some((c) => c.guess) || result.what.unknown || result.atStake.unknown ? 'caution' : 'calm'
  return {
    ...result, tone, ...(rows.calls ? { calls: rows.calls } : {}), ...(callTokens.length ? { callTokens } : {}), ...(coins.length ? { coins } : {}), ...(rows.facts ? { facts: rows.facts } : {}), danger, notice, enterBlocked,
    ...(destinations ? { destinations } : {}),
    ...(utxo?.memos.length ? { memos: utxo.memos, memo: utxo.memo } : {}),
  }
}
