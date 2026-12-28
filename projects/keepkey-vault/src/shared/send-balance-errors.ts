/** Balance errors of the send builders: thrown in English (the REST API and logs
 *  read them as they are), shown translated by the send form (KEEPKEY-177).
 *  The builders' input errors take the same path (Audit v9 S11).
 *
 *  Every "not enough balance" a send builder throws is listed here and built with
 *  balanceErrorMessage, so the text the builder throws and the pattern the UI
 *  reads back cannot drift apart. send-balance-errors.test.ts fails if a builder
 *  throws an "Insufficient …" text of its own. */
import { CHAINS } from './chains'
import { validNumberLocale } from './locale'
import { formatBaseUnits } from './utxo-dust-errors'

export const BALANCE_ERRORS = {
  // Cosmos SDK chains
  amountAndFee: 'Insufficient {symbol} spendable balance for amount and transaction fee',
  nothingAfterFees: 'Insufficient spendable balance: amount must be greater than zero after fees',
  token: 'Insufficient spendable token balance',
  // EVM
  tokenAmount: 'Insufficient balance: {available} available, {requested} requested',
  gas: 'Insufficient {symbol} for gas: have {have}, need ~{need} {symbol}',
  gasForMax: 'Insufficient funds to cover gas fees',
  evmMaxUnverified: 'Could not verify the Max transfer after fees. Enter a smaller amount or try again.',
  amountAndGas: 'Insufficient funds: balance {have} {symbol}, need {need} {symbol} (incl gas)',
  // UTXO
  amount: 'Insufficient funds: have {have}, need {need} {symbol}',
  amountAndUtxoFee: 'Coin selection failed (possibly high fees)',
  dogeMinimumFee: 'Insufficient DOGE to cover minimum 1 DOGE network fee',
  zcashMinimumFee: 'Insufficient ZEC to cover ZIP-317 minimum fee ({zats} zats for {actions} actions)',
  zcashMinimumFeeExact: 'Insufficient ZEC to cover ZIP-317 minimum fee ({zats} zats for {actions} actions). Try sending a slightly smaller amount.',
  // XRP and TRON
  xrpReserve: 'Insufficient XRP after account reserve and transaction fee',
  tronMaxReserve: 'Insufficient TRX for max send after reserving {reserve} TRX for network fees',
  // Staking, name registration and swaps (shown by their own screens)
  staking: 'Insufficient {symbol} spendable balance for staking and transaction fee',
  registration: 'Insufficient {symbol} spendable balance for registration and transaction fee',
  solanaMaxSwap: 'Insufficient SOL for max swap: balance does not cover the Solana network fee',
  balanceUnverified: 'Unable to verify {context} balance: the balance server returned no balance field',
  // Input checks of the builders (not balance errors; shown the same way)
  amountNotPositive: 'Amount must be greater than zero',
  invalidAmount: 'Invalid amount: {amount}',
  validatorRequired: 'Validator address is required',
  undelegateMax: 'Enter the delegated amount to undelegate',
  nameUnsupported: 'Name registration not supported for chain: {chain}',
  invalidName: 'Invalid name: use 1-30 chars of a-z, A-Z, 0-9, +, _, -',
  nameYears: 'years must be a positive integer',
  registrationZero: 'Computed registration amount is zero',
  // Recipient, amount and memo checks of the other builders (KEEPKEY-208)
  tooManyDecimals: 'Too many decimal places: max {decimals}',
  evmRecipientIncomplete: 'Enter a full 0x recipient address (40 hex characters). ENS names are not supported yet.',
  evmRecipientChecksum: 'Recipient checksum mismatch — the address may contain a typo. Copy it again from the source.',
  evmRecipientRefuses: 'The recipient is a contract that refuses this transfer. Sending it would fail and still cost the network fee, so nothing was signed. Check the address with the recipient.',
  recipientIsTokenContract: "Recipient is the token contract itself, not a wallet — tokens sent there are lost. Use the recipient's wallet address.",
  tokenBalanceZero: 'Token balance is zero',
  tokenBalanceZeroMax: 'Token balance is zero — cannot send max',
  invalidTokenAmount: 'Invalid token amount',
  trxAmountTooLarge: 'TRX amount too large',
  tronNotActivated: 'Account {address} is not activated on the Tron network. Send TRX to this address first to activate it.',
  invalidTronAddress: 'Invalid TRON address: {address}',
  xrpTagRange: 'XRP destination tag must be 0-4294967295, got: {tag}',
  xrpTagNotNumber: 'XRP destination tag must be a whole number (0-4294967295). Remove any text, then try again.',
  xrpAmountDecimals: 'Invalid XRP amount: use at most six decimals',
  hiveMaxZero: 'HIVE balance is zero — cannot send max',
  hiveAmountZero: 'Resolved HIVE amount is zero',
  hiveNoAccount: 'No Hive account found for this key. Hive accounts must be created externally (e.g. via hive.blog) before sending.',
  zcashMemo: 'Zcash Nu7 transparent sends cannot include a memo in this build. Clear the memo and rebuild.',
  noConfirmedUtxos: 'No confirmed UTXOs found for {coin}. If you recently sent or received {symbol}, the transaction may still be confirming — please wait and try again.',
  tonAddressFormat: 'Invalid TON address format',
  tonAddressChecksum: 'Invalid TON address checksum: expected {expected}, got {got}',
  tonAmountNotPositive: 'TON transfer amount must be greater than zero',
  // Zcash shielded, shield, deshield and TEX sends (Privacy tab)
  zcashShieldedBusy: 'A shielded send is already in progress — wait for it to complete',
  zcashWalletNotLoaded: 'Zcash wallet not loaded — open the Privacy tab first',
  texUnsupportedBuild: 'Paying a TEX address needs a KeepKey Desktop build whose device protocol can show tex1 outputs on the device. No funds were moved.',
  texTooManyFundingTxs: 'This payment needs {count} funding transactions; a TEX payment can use at most {max}. Send a smaller amount.',
  texFundingStopped: 'Funding stopped {zat} ZAT short after {count} transaction(s) ({txids}): {reason}',
  texNoDeviceDisplay: 'This build cannot show tex1 outputs on the device',
  texPaymentWaiting: 'The payment is waiting at your one-time address #{index}: {reason}. Complete it or shield it back from the pending TEX payments list.',
  texBelowShieldFee: 'One-time address holds less than the shielding fee',
  texGapLimit: '{count} one-time addresses were reserved without being funded. Complete or return a pending TEX payment before starting another.',
  texBelowStep2Fee: 'One-time address holds less than the step-2 fee',
  texChecksum: 'TEX address checksum is invalid (bech32m)',
  zcashDeshieldBusy: 'A deshield transaction is already in progress',
  zcashInvalidTransparentAddress: 'Invalid transparent Zcash address — must be t1... (P2PKH) or t3... (P2SH)',
  zcashShieldBusy: 'A shield transaction is already in progress',
  zcashDeviceAddressFailed: 'Failed to get transparent ZEC address from device — ensure device is unlocked',
  zcashNoTransparentFunds: 'No transparent UTXOs found for shielding',
  zcashUtxosUnconfirmed: 'All {count} transparent UTXOs are within {confirmations} confirmations of the chain tip. Wait a few minutes and retry.',
  zcashShieldPartial: 'Shielded {done} of {total} transactions ({txids}); transaction {failed} failed: {reason}. Shield the rest again.',
  zcashShieldFirmware: 'Shielding requires firmware with transparent input signing support (ZcashTransparentInput). Your firmware does not implement this message type yet. KeepKey Desktop requires firmware >= {version} for Zcash; physical-device shielding is not yet qualified.',
  zcashShieldInsufficient: 'Insufficient transparent balance: can shield at most {max} ZAT after fees, asked for {amount} ZAT',
} as const

export type BalanceErrorKind = keyof typeof BALANCE_ERRORS

/** The send-namespace key of each kind. */
const KEYS: Record<BalanceErrorKind, string> = {
  amountAndFee: 'insufficientAmountAndFee',
  nothingAfterFees: 'insufficientAfterFees',
  token: 'insufficientToken',
  tokenAmount: 'insufficientTokenAmount',
  gas: 'insufficientGas',
  gasForMax: 'insufficientGasForMax',
  evmMaxUnverified: 'evmMaxUnverified',
  amountAndGas: 'insufficientAmountAndGas',
  amount: 'insufficientAmount',
  amountAndUtxoFee: 'insufficientAmountAndFeeNoSymbol',
  dogeMinimumFee: 'insufficientDogeMinimumFee',
  zcashMinimumFee: 'insufficientZcashMinimumFee',
  zcashMinimumFeeExact: 'insufficientZcashMinimumFeeExact',
  xrpReserve: 'insufficientXrpReserve',
  tronMaxReserve: 'insufficientTronMaxReserve',
  staking: 'insufficientStakingFee',
  registration: 'insufficientRegistrationFee',
  solanaMaxSwap: 'insufficientSolanaMaxSwap',
  balanceUnverified: 'balanceUnverified',
  amountNotPositive: 'amountNotPositive',
  invalidAmount: 'invalidAmountValue',
  validatorRequired: 'validatorRequired',
  undelegateMax: 'undelegateMaxUnsupported',
  nameUnsupported: 'nameRegistrationUnsupported',
  invalidName: 'nameInvalid',
  nameYears: 'nameYearsInvalid',
  registrationZero: 'registrationAmountZero',
  tooManyDecimals: 'tooManyDecimalPlaces',
  evmRecipientIncomplete: 'evmRecipientIncomplete',
  evmRecipientChecksum: 'evmRecipientChecksum',
  evmRecipientRefuses: 'evmRecipientRefuses',
  recipientIsTokenContract: 'recipientIsTokenContract',
  tokenBalanceZero: 'tokenBalanceZero',
  tokenBalanceZeroMax: 'tokenBalanceZeroMax',
  invalidTokenAmount: 'invalidTokenAmount',
  trxAmountTooLarge: 'trxAmountTooLarge',
  tronNotActivated: 'tronAccountNotActivated',
  invalidTronAddress: 'invalidTronAddress',
  xrpTagRange: 'xrpDestinationTagRange',
  xrpTagNotNumber: 'xrpDestinationTagNotNumber',
  xrpAmountDecimals: 'xrpAmountDecimals',
  hiveMaxZero: 'hiveBalanceZeroMax',
  hiveAmountZero: 'hiveAmountZero',
  hiveNoAccount: 'hiveNoAccount',
  zcashMemo: 'zcashMemoUnsupported',
  noConfirmedUtxos: 'noConfirmedUtxos',
  tonAddressFormat: 'tonAddressFormat',
  tonAddressChecksum: 'tonAddressChecksum',
  tonAmountNotPositive: 'tonAmountNotPositive',
  zcashShieldedBusy: 'zcashShieldedBusy',
  zcashWalletNotLoaded: 'zcashWalletNotLoaded',
  texUnsupportedBuild: 'texUnsupportedBuild',
  texTooManyFundingTxs: 'texTooManyFundingTxs',
  texFundingStopped: 'texFundingStopped',
  texNoDeviceDisplay: 'texNoDeviceDisplay',
  texPaymentWaiting: 'texPaymentWaiting',
  texBelowShieldFee: 'texBelowShieldFee',
  texGapLimit: 'texGapLimit',
  texBelowStep2Fee: 'texBelowStep2Fee',
  texChecksum: 'texAddressChecksum',
  zcashDeshieldBusy: 'zcashDeshieldBusy',
  zcashInvalidTransparentAddress: 'zcashInvalidTransparentAddress',
  zcashShieldBusy: 'zcashShieldBusy',
  zcashDeviceAddressFailed: 'zcashDeviceAddressFailed',
  zcashNoTransparentFunds: 'zcashNoTransparentFunds',
  zcashUtxosUnconfirmed: 'zcashUtxosUnconfirmed',
  zcashShieldPartial: 'zcashShieldPartial',
  zcashShieldFirmware: 'zcashShieldFirmware',
  zcashShieldInsufficient: 'zcashShieldInsufficient',
}

type Params = Record<string, string | number>

/** The English message a builder throws, e.g. balanceErrorMessage('amountAndFee', { symbol: 'OSMO' }). */
export function balanceErrorMessage(kind: BalanceErrorKind, params: Params = {}): string {
  return BALANCE_ERRORS[kind].replace(/\{(\w+)\}/g, (_, name: string) => {
    if (!(name in params)) throw new Error(`balanceErrorMessage(${kind}) is missing {${name}}`)
    return String(params[name])
  })
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The template as an anchored pattern; a placeholder used twice must match the same text.
 *  A value may be empty or hold spaces (an empty amount, a multi-word context). */
function pattern(template: string): RegExp {
  const seen = new Set<string>()
  const source = template.split(/(\{\w+\})/).map(part => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1]
    if (!name) return escape(part)
    if (seen.has(name)) return `\\k<${name}>`
    seen.add(name)
    return `(?<${name}>.*?)`
  }).join('')
  return new RegExp(`^${source}$`)
}

const PATTERNS = (Object.keys(BALANCE_ERRORS) as BalanceErrorKind[]).map(kind => ({ kind, re: pattern(BALANCE_ERRORS[kind]) }))

/** Which balance error a message is, with its values, or null. */
export function parseBalanceError(message: string): { kind: BalanceErrorKind; params: Record<string, string> } | null {
  for (const { kind, re } of PATTERNS) {
    // Untrimmed first: trimming 'Invalid amount: ' would drop the space before its empty value.
    const match = re.exec(message) || re.exec(message.trim())
    if (match) return { kind, params: { ...match.groups } }
  }
  return null
}

/** A plain decimal in the UI locale, every decimal kept; anything else (e.g. 1e-7) as it came. */
function localizeAmount(value: string, locale: string): string {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return value
  const decimals = value.split('.')[1]?.length ?? 0
  return Number(value).toLocaleString(validNumberLocale(locale), { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

const AMOUNTS = new Set(['have', 'need', 'available', 'requested', 'reserve'])

/** The send-namespace message for a builder balance error, or null for any other error. */
export function describeBalanceError(message: string, t: (key: any, options?: any) => any, locale = 'en-US'): string | null {
  const parsed = parseBalanceError(message)
  if (!parsed) return null
  const values: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed.params)) {
    values[name] = AMOUNTS.has(name) ? localizeAmount(value, locale) : value
  }
  // Thrown with the route id ("cosmos"); shown by the network's name.
  if (parsed.params.chain) values.chain = CHAINS.find(c => c.id === parsed.params.chain)?.coin ?? parsed.params.chain
  // The ZIP-317 fee comes in zats; people read it in ZEC.
  if (parsed.params.zats) values.fee = localizeAmount(formatBaseUnits(Number(parsed.params.zats), 8), locale)
  // A wrapped reason (partial send, pending TEX payment) may itself be one of ours.
  if (parsed.params.reason) values.reason = describeBalanceError(parsed.params.reason, t, locale) ?? parsed.params.reason
  return t(KEYS[parsed.kind], { ns: 'send', ...values })
}
