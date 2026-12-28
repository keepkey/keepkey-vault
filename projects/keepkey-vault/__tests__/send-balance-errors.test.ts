// KEEPKEY-177 (Audit v7 S11): send builders' balance errors reached the UI in
// English ("Insufficient OSMO spendable balance for amount and transaction fee"),
// and nothing warned while the amount was typed that it did not cover the fee.
import { afterEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BALANCE_ERRORS, balanceErrorMessage, describeBalanceError, parseBalanceError, type BalanceErrorKind } from '../src/shared/send-balance-errors'
import { amountPlusFeeExceedsBalance, cosmosDisplayFee, cosmosSendFee } from '../src/shared/cosmos-fee'
import { dustErrorMessage } from '../src/shared/utxo-dust-errors'
import { buildCosmosNameRegTx, buildCosmosStakingTx, readCosmosBalance } from '../src/bun/txbuilder/cosmos'
import { solanaTransferLamportsForAmount } from '../src/bun/txbuilder/solana'
import { buildEvmTx, parseUnits } from '../src/bun/txbuilder/evm'
import { buildXrpTx } from '../src/bun/txbuilder/xrp'
import { buildHiveTransfer } from '../src/bun/txbuilder/hive'
import { parseTonAddress, tonV4R2Address } from '../src/bun/txbuilder/ton'
import { buildUtxoTx } from '../src/bun/txbuilder/utxo'
import { buildTx } from '../src/bun/txbuilder'
import { CHAINS } from '../src/shared/chains'
import { planShieldBatches } from '../src/bun/txbuilder/zcash-batching'
import { EPHEMERAL_GAP_LIMIT, decodeTexAddress, emptyTexState, reserveEphemeral, texPayout } from '../src/bun/txbuilder/zcash-tex'
import { fakeTronGrid } from './fixtures/fake-trongrid'

const t = (key: string, options: Record<string, unknown> = {}) =>
  [key, ...Object.entries(options).filter(([k]) => k !== 'ns').map(([k, v]) => `${k}=${v}`)].join('|')

const SAMPLES: Record<BalanceErrorKind, Record<string, string | number>> = {
  amountAndFee: { symbol: 'OSMO' },
  nothingAfterFees: {},
  token: {},
  tokenAmount: { available: '80.923336', requested: '100' },
  gas: { symbol: 'ETH', have: 0.001, need: 0.0021 },
  gasForMax: {},
  amountAndGas: { symbol: 'BNB', have: 0.5, need: 0.5002 },
  amount: { have: 0.005, need: 0.008, symbol: 'BTC' },
  amountAndUtxoFee: {},
  dogeMinimumFee: {},
  zcashMinimumFee: { zats: 15000, actions: 3 },
  zcashMinimumFeeExact: { zats: 15000, actions: 3 },
  xrpReserve: {},
  tronMaxReserve: { reserve: 30 },
  staking: { symbol: 'ATOM' },
  registration: { symbol: 'RUNE' },
  solanaMaxSwap: {},
  balanceUnverified: { context: 'RUNE' },
  amountNotPositive: {},
  invalidAmount: { amount: '1,5' },
  validatorRequired: {},
  undelegateMax: {},
  nameUnsupported: { chain: 'cosmos' },
  invalidName: {},
  nameYears: {},
  registrationZero: {},
  tooManyDecimals: { decimals: 6 },
  evmRecipientIncomplete: {},
  evmRecipientChecksum: {},
  evmRecipientRefuses: {},
  evmMaxUnverified: {},
  recipientIsTokenContract: {},
  tokenBalanceZero: {},
  tokenBalanceZeroMax: {},
  invalidTokenAmount: {},
  trxAmountTooLarge: {},
  tronNotActivated: { address: 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax' },
  invalidTronAddress: { address: 'Tbad' },
  xrpTagRange: { tag: '4294967296' },
  xrpTagNotNumber: {},
  xrpAmountDecimals: {},
  hiveMaxZero: {},
  hiveAmountZero: {},
  hiveNoAccount: {},
  zcashMemo: {},
  noConfirmedUtxos: { coin: 'Bitcoin', symbol: 'BTC' },
  tonAddressFormat: {},
  tonAddressChecksum: { expected: 'ab12', got: 'cd34' },
  tonAmountNotPositive: {},
  zcashShieldedBusy: {},
  zcashWalletNotLoaded: {},
  texUnsupportedBuild: {},
  texTooManyFundingTxs: { count: 9, max: 8 },
  texFundingStopped: { zat: 12000, count: 2, txids: 'aa, bb', reason: 'Broadcast failed: timeout' },
  texNoDeviceDisplay: {},
  texPaymentWaiting: { index: 3, reason: 'Broadcast failed. Try again' },
  texBelowShieldFee: {},
  texGapLimit: { count: 5 },
  texBelowStep2Fee: {},
  texChecksum: {},
  zcashDeshieldBusy: {},
  zcashInvalidTransparentAddress: {},
  zcashShieldBusy: {},
  zcashDeviceAddressFailed: {},
  zcashNoTransparentFunds: {},
  zcashUtxosUnconfirmed: { count: 4, confirmations: 10 },
  zcashShieldPartial: { done: 1, total: 3, txids: 'aa', failed: 2, reason: 'Broadcast rejected: bad-txns' },
  zcashShieldFirmware: { version: '7.15.0' },
  zcashShieldInsufficient: { max: 90000, amount: 100000 },
}

describe('send balance errors', () => {
  test('every builder message reads back as its own kind and values', () => {
    for (const kind of Object.keys(BALANCE_ERRORS) as BalanceErrorKind[]) {
      const parsed = parseBalanceError(balanceErrorMessage(kind, SAMPLES[kind]))
      expect(parsed?.kind).toBe(kind)
      expect(parsed?.params).toEqual(Object.fromEntries(Object.entries(SAMPLES[kind]).map(([k, v]) => [k, String(v)])))
    }
  })

  test('keeps the English text the REST API, tests and the swap dialog already read', () => {
    expect(balanceErrorMessage('amountAndFee', { symbol: 'OSMO' })).toBe('Insufficient OSMO spendable balance for amount and transaction fee')
    expect(balanceErrorMessage('tokenAmount', { available: '80.923336', requested: '100' })).toBe('Insufficient balance: 80.923336 available, 100 requested')
    expect(balanceErrorMessage('gas', { symbol: 'ETH', have: 0.001, need: 0.0021 })).toBe('Insufficient ETH for gas: have 0.001, need ~0.0021 ETH')
    expect(balanceErrorMessage('amountAndUtxoFee')).toBe('Coin selection failed (possibly high fees)')
    expect(() => balanceErrorMessage('amountAndFee')).toThrow('missing {symbol}')
  })

  test('the UI shows the translated message with the values in the UI locale', () => {
    expect(describeBalanceError('Insufficient OSMO spendable balance for amount and transaction fee', t, 'pt-BR')).toBe('insufficientAmountAndFee|symbol=OSMO')
    expect(describeBalanceError('Insufficient funds: have 0.005, need 0.008 BTC', t, 'pt-BR')).toBe('insufficientAmount|have=0,005|need=0,008|symbol=BTC')
    expect(describeBalanceError('Insufficient ETH for gas: have 1e-7, need ~0.0021 ETH', t, 'pt-BR')).toBe('insufficientGas|symbol=ETH|have=1e-7|need=0,0021')
    expect(describeBalanceError(balanceErrorMessage('zcashMinimumFee', { zats: 15000, actions: 3 }), t, 'en-US')).toBe('insufficientZcashMinimumFee|zats=15000|actions=3|fee=0.00015')
  })

  test('any other error is left alone', () => {
    expect(describeBalanceError('Network unreachable', t)).toBeNull()
    expect(describeBalanceError(dustErrorMessage('amount', '0.00000546', 'BTC'), t)).toBeNull()
    // The same symbol twice must match: a mangled message is not read as a balance error.
    expect(parseBalanceError('Insufficient ETH for gas: have 1, need ~2 BNB')).toBeNull()
  })

  test('no send builder throws a balance error text of its own', () => {
    const dir = join(import.meta.dir, '../src/bun/txbuilder')
    const offenders: string[] = []
    for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      readFileSync(join(dir, file), 'utf8').split('\n').forEach((line, i) => {
        if (/Error\(\s*[`'"](Insufficient|Coin selection failed)/.test(line) ) offenders.push(`${file}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

// Audit v9 S11: the Cosmos staking/name builders and the Solana amount parser
// threw English of their own, which the send, staking and name screens showed as is.
describe('builder input errors are translated', () => {
  const thrown = async (fn: () => unknown) => { try { await fn() } catch (e) { return (e as Error).message } }
  const send = (lang: string) => JSON.parse(readFileSync(join(import.meta.dir, `../src/mainview/i18n/locales/${lang}/send.json`), 'utf8'))
  const en = send('en'), pt = send('pt')
  const noPioneer = new Proxy({}, { get: () => () => { throw new Error('Pioneer must not be called') } })
  const atom = { id: 'cosmos', coin: 'Cosmos', symbol: 'ATOM', decimals: 6, chainId: 'cosmoshub-4' } as any
  const rune = { ...atom, id: 'thorchain', coin: 'THORChain', symbol: 'RUNE' }

  test('each message the builders throw reads back as a known kind', async () => {
    const messages = [
      await thrown(() => buildCosmosStakingTx(noPioneer, atom, { validatorAddress: '', amount: '1', fromAddress: 'cosmos1x', type: 'delegate' })),
      await thrown(() => buildCosmosStakingTx(noPioneer, atom, { validatorAddress: 'cosmosvaloper1x', amount: '0', fromAddress: 'cosmos1x', type: 'delegate' })),
      await thrown(() => buildCosmosNameRegTx(noPioneer, atom, { name: 'kk', years: 1, fromAddress: 'cosmos1x' })),
      await thrown(() => buildCosmosNameRegTx(noPioneer, rune, { name: 'bad name!', years: 1, fromAddress: 'thor1x' })),
      await thrown(() => buildCosmosNameRegTx(noPioneer, rune, { name: 'kk', years: 0, fromAddress: 'thor1x' })),
      await thrown(() => readCosmosBalance({ data: { balances: [] } }, 'RUNE')),
      await thrown(() => solanaTransferLamportsForAmount('1,5')),
    ]
    expect(messages.map(m => parseBalanceError(m!)?.kind)).toEqual(['validatorRequired', 'amountNotPositive', 'nameUnsupported', 'invalidName', 'nameYears', 'balanceUnverified', 'invalidAmount'])
  })

  test('every kind has en and pt text with the same values', () => {
    for (const kind of Object.keys(BALANCE_ERRORS) as BalanceErrorKind[]) {
      const key = describeBalanceError(balanceErrorMessage(kind, SAMPLES[kind]), t)!.split('|')[0]!
      expect([kind, typeof en[key], typeof pt[key]]).toEqual([kind, 'string', 'string'])
    }
    expect(describeBalanceError('Invalid amount: 1,5', t)).toBe('invalidAmountValue|amount=1,5')
  })

  test('an empty value, or one with spaces, still reads back (Audit v9 S11)', async () => {
    expect(parseBalanceError((await thrown(() => solanaTransferLamportsForAmount('')))!)?.kind).toBe('invalidAmount')
    expect(describeBalanceError(balanceErrorMessage('invalidAmount', { amount: '' }), t)).toBe('invalidAmountValue|amount=')
    expect(describeBalanceError(balanceErrorMessage('invalidAmount', { amount: '1 000' }), t)).toBe('invalidAmountValue|amount=1 000')
    expect(describeBalanceError(balanceErrorMessage('balanceUnverified', { context: 'RUNE send' }), t)).toBe('balanceUnverified|context=RUNE send')
  })

  test('the UI names the network, never the route id; the thrown English is unchanged', async () => {
    const message = (await thrown(() => buildCosmosNameRegTx(noPioneer, atom, { name: 'kk', years: 1, fromAddress: 'cosmos1x' })))!
    expect(message).toBe('Name registration not supported for chain: cosmos')
    expect(describeBalanceError(message, t)).toBe('nameRegistrationUnsupported|chain=Cosmos')
  })
})

describe('Cosmos amount + fee while typing', () => {
  test('the shared fee is the one the builder signs', () => {
    expect(cosmosSendFee('osmosis', 3)).toEqual({ gas: '1500000', amount: [{ denom: 'uosmo', amount: '15000' }] })
    expect(cosmosDisplayFee('osmosis', 6, cosmosSendFee('osmosis', 3))).toBe('0.015')
    expect(cosmosDisplayFee('osmosis', 6, cosmosSendFee('osmosis', 1))).toBe('0.01')
    expect(cosmosDisplayFee('cosmos', 6, cosmosSendFee('cosmos', 10))).toBe('0.01')
    expect(cosmosDisplayFee('thorchain', 8, cosmosSendFee('thorchain', 3))).toBe('0.02')
  })

  test('compares in base units, so a float sum never warns wrongly', () => {
    expect(0.2 + 0.1 > 0.3).toBe(true) // the float trap
    expect(amountPlusFeeExceedsBalance('0.2', '0.1', '0.3', 6)).toBe(false)
    expect(amountPlusFeeExceedsBalance('0.200001', '0.1', '0.3', 6)).toBe(true)
    expect(amountPlusFeeExceedsBalance('abc', '0.01', '0.3', 6)).toBe(false)
  })

  test('SendForm warns on OSMO amount + fee over the balance and shows the build error translated', () => {
    const run = Bun.spawnSync([process.execPath, new URL('./support/send-form-balance-errors.tsx', import.meta.url).pathname], {
      cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
    })
    if (run.exitCode !== 0) throw new Error(run.stderr.toString() || run.stdout.toString())
    expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({
      overByFee: { withFee: true, overBalance: false },
      exactlyBalance: { withFee: false, overBalance: false },
      underBalance: { withFee: false, overBalance: false },
      overBalance: { withFee: false, overBalance: true },
      buildError: true,
    })
  }, 35000)
})

// KEEPKEY-208 (Audit v8 S11): the EVM, TRON, XRP, Hive, UTXO and TON builders
// threw English of their own for recipient, amount, memo and balance checks,
// which the send form showed as is.
describe('the other builders\' errors are translated (KEEPKEY-208)', () => {
  const thrown = async (fn: () => unknown) => { try { await fn() } catch (e) { return (e as Error).message } return 'did not throw' }
  const chain = (id: string) => CHAINS.find(c => c.id === id)!
  const noPioneer = new Proxy({}, { get: () => () => { throw new Error('Pioneer must not be called') } })
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

  test('each message the builders throw reads back as a known kind', async () => {
    const eth = chain('ethereum')
    const tonAddress = tonV4R2Address('11'.repeat(32))
    const badTonChecksum = tonAddress.slice(0, 20) + (tonAddress[20] === 'A' ? 'B' : 'A') + tonAddress.slice(21)
    const xrpPioneer = { GetAccountInfo: async () => ({ data: { Sequence: 7, ledger_index_current: 900, Balance: '50000000', OwnerCount: 0 } }) }
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/hive/tx-params')) return json({ success: true, ref_block_num: 1, ref_block_prefix: 2, expiration: '2026-12-09T00:00:00' })
      if (url.includes('/hive/account/')) return json(url.includes('/STMnone') ? { success: true, noAccount: true } : { success: true, account: { name: 'alice', hive: '0.000 HIVE' } })
      return json({ result: { state: { validated_ledger: { reserve_base: 1000000, reserve_inc: 200000 } } } })
    }) as unknown as typeof fetch
    const hive = { fromPublicKey: 'STM1', to: 'bob', pioneerBaseUrl: 'http://pioneer.test', addressNList: [] }
    const messages = {
      tooManyDecimals: await thrown(() => parseUnits('1.1234567', 6)),
      evmRecipientIncomplete: await thrown(() => buildEvmTx(noPioneer as any, eth, { to: '0x1234', amount: '1', fromAddress: '0x0000000000000000000000000000000000000001' } as any)),
      evmRecipientChecksum: await thrown(() => buildEvmTx(noPioneer as any, eth, { to: '0x52908400098527886e0F7030069857D2E4169EE7', amount: '1', fromAddress: '0x0000000000000000000000000000000000000001' } as any)),
      xrpTagNotNumber: await thrown(() => buildXrpTx(xrpPioneer, chain('ripple'), { to: 'rRecipient', amount: '1', fromAddress: 'rSender', memo: 'tag 12' })),
      xrpTagRange: await thrown(() => buildXrpTx(xrpPioneer, chain('ripple'), { to: 'rRecipient', amount: '1', fromAddress: 'rSender', memo: '4294967296' })),
      xrpAmountDecimals: await thrown(() => buildXrpTx(xrpPioneer, chain('ripple'), { to: 'rRecipient', amount: '1.0000001', fromAddress: 'rSender' })),
      hiveMaxZero: await thrown(() => buildHiveTransfer({ ...hive, amount: '0', isMax: true })),
      hiveAmountZero: await thrown(() => buildHiveTransfer({ ...hive, amount: '0.0004' })),
      hiveNoAccount: await thrown(() => buildHiveTransfer({ ...hive, fromPublicKey: 'STMnone', amount: '1' })),
      zcashMemo: await thrown(() => buildUtxoTx(noPioneer as any, chain('zcash'), { to: 't1x', amount: '1', memo: 'hi' } as any)),
      tonAddressFormat: await thrown(() => parseTonAddress('not-a-ton-address')),
      tonAddressChecksum: await thrown(() => parseTonAddress(badTonChecksum)),
    }
    for (const [kind, message] of Object.entries(messages)) expect([kind, parseBalanceError(message!)?.kind]).toEqual([kind, kind])
    expect(describeBalanceError(messages.xrpTagRange!, t)).toBe('xrpDestinationTagRange|tag=4294967296')
  })

  test('a TRON account that is not activated is not hidden behind "Tron tx build failed"; server text keeps the prefix', async () => {
    const tron = chain('tron')
    const from = 'TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax'
    const grid = fakeTronGrid({ balanceSun: 50_000_000 })
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/createtransaction')
      ? json({ Error: 'class org.tron.core.exception.ContractValidateException : Validate TransferContract error, no OwnerAccount.' })
      : grid.handler(input, init)) as typeof fetch
    const message = await thrown(() => buildTx({}, tron, { chainId: 'tron', to: from, amount: '1', fromAddress: from }))
    expect(message).toBe(balanceErrorMessage('tronNotActivated', { address: from }))
    expect(describeBalanceError(message, t)).toBe(`tronAccountNotActivated|address=${from}`)

    // A server error that happens to read like one of ours is not shown as ours.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/createtransaction')
      ? json({ Error: 'Amount must be greater than zero' })
      : grid.handler(input, init)) as typeof fetch
    const serverMessage = await thrown(() => buildTx({}, tron, { chainId: 'tron', to: from, amount: '1', fromAddress: from }))
    expect(serverMessage).toBe('Tron tx build failed: Amount must be greater than zero')
    expect(describeBalanceError(serverMessage, t)).toBeNull()
  })

  test('the Zcash shield and TEX builders throw known kinds; a wrapped reason stays readable', async () => {
    // Reserve unfunded one-time addresses until the gap limit refuses one.
    let state = emptyTexState(), gapError = 'did not throw'
    for (let i = 0; i < EPHEMERAL_GAP_LIMIT + 2 && gapError === 'did not throw'; i++) {
      try { state = reserveEphemeral(state, { tex: 'tex1x', amount: 1000, account: 0, now: i }).state } catch (e) { gapError = (e as Error).message }
    }
    const messages = {
      zcashShieldInsufficient: await thrown(() => planShieldBatches(Array.from({ length: 9 }, () => ({ value: 1000 })), 1_000_000)),
      texGapLimit: gapError,
      texBelowStep2Fee: await thrown(() => texPayout({ funding: [{ value: 1 } as any] })),
      texChecksum: await thrown(() => decodeTexAddress('tex1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')),
    }
    for (const [kind, message] of Object.entries(messages)) expect([kind, parseBalanceError(message!)?.kind]).toEqual([kind, kind])
    // The outer message is matched whole, even when its reason has its own ". ".
    const waiting = balanceErrorMessage('texPaymentWaiting', { index: 3, reason: 'Broadcast failed. Try again' })
    expect(describeBalanceError(waiting, t)).toBe('texPaymentWaiting|index=3|reason=Broadcast failed. Try again')
    // A reason that is itself one of ours is translated too, not left in English.
    const nested = balanceErrorMessage('texPaymentWaiting', { index: 3, reason: balanceErrorMessage('texBelowStep2Fee') })
    expect(describeBalanceError(nested, t)).toBe('texPaymentWaiting|index=3|reason=texBelowStep2Fee')
  })

  test('the Privacy tab shows builder errors through the same table', () => {
    const source = readFileSync(join(import.meta.dir, '../src/mainview/components/ZcashPrivacyTab.tsx'), 'utf8')
    for (const setter of ['setTexError', 'setSendError', 'setShieldError', 'setDeshieldError']) {
      expect([setter, new RegExp(`catch \\(e: any\\) \\{ ${setter}\\(builderError\\(e,`).test(source)]).toEqual([setter, true])
    }
  })

  test('no builder throws one of these texts of its own, on one line or across lines', () => {
    // The fixed part of each template, before its first value. Short or generic
    // ones (e.g. "Invalid amount: ") are skipped: other, unrelated errors share them.
    const fixed = (Object.keys(BALANCE_ERRORS) as BalanceErrorKind[])
      .map(kind => BALANCE_ERRORS[kind].split('{')[0]!)
      .filter(text => text.length >= 20 && !/^Insufficient/.test(text))
    const dir = join(import.meta.dir, '../src/bun/txbuilder')
    const offenders: string[] = []
    for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const source = readFileSync(join(dir, file), 'utf8')
      // Up to the quote that opened the string, so "recipient's" does not end it early.
      for (const match of source.matchAll(/Error\(\s*([`'"])((?:(?!\1)[^\\]|\\.)*)/g)) {
        if (fixed.some(text => match[2]!.replace(/\\(.)/g, '$1').startsWith(text))) offenders.push(`${file}:${source.slice(0, match.index).split('\n').length}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
