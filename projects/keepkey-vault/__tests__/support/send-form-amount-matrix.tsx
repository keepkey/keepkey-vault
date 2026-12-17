// KEEPKEY-294 fixture matrix: for every asset, entry and price state, the amount the form
// shows equals the amount handed to buildTx and the amount on the review screen, in base
// units, and never exceeds the balance. Synthetic builds only: no device, network or signing.
import { chainById, mount, unmount, render, setRecipient, setInput, button, press, lastBuild, complete, calls, query } from './send-form-fixture'
const { decimalToBaseUnits, fractionOfMax } = await import('../../src/shared/max-send')
const { usdToCryptoAmount } = await import('../../src/shared/locale')

type Asset = {
  name: string; chain: string; decimals: number; symbol: string; balance: string; price: number
  address: string; recipient: string; token?: { contract: string }
  crypto: string; usd: string; min: string // a typical entry, a USD entry and one base unit
}
const evmOwner = '0x' + '11'.repeat(20), evmTo = '0x' + '33'.repeat(20)
const ASSETS: Asset[] = [
  { name: 'ETH 18', chain: 'ethereum', decimals: 18, symbol: 'ETH', balance: '1.5', price: 2000, address: evmOwner, recipient: evmTo,
    crypto: '0.123456789012345678', usd: '100', min: '0.000000000000000001' },
  { name: 'USDC 6', chain: 'ethereum', decimals: 6, symbol: 'USDC', balance: '250.5', price: 0.9997, address: evmOwner, recipient: evmTo,
    token: { contract: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }, crypto: '12.345678', usd: '10', min: '0.000001' },
  { name: 'DAI 18', chain: 'ethereum', decimals: 18, symbol: 'DAI', balance: '1.000000000000000001', price: 1.0001, address: evmOwner, recipient: evmTo,
    token: { contract: '0x6b175474e89094c44da98b954eedeac495271d0f' }, crypto: '1.000000000000000001', usd: '0.5', min: '0.000000000000000001' },
  { name: 'BTC 8', chain: 'bitcoin', decimals: 8, symbol: 'BTC', balance: '0.5', price: 97345.12, address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', crypto: '0.12345678', usd: '12.34', min: '0.00000001' },
  { name: 'SOL 9', chain: 'solana', decimals: 9, symbol: 'SOL', balance: '3', price: 150.25, address: 'So11111111111111111111111111111111111111112',
    recipient: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T', crypto: '1.123456789', usd: '25', min: '0.000000001' },
  { name: 'ATOM 6', chain: 'cosmos', decimals: 6, symbol: 'ATOM', balance: '12', price: 8.5, address: 'cosmos1hsk6jryyqjfhp5dhc55tc9jtckygx0eph6dd02',
    recipient: 'cosmos15cenya0tr7nm3tz2wn3h3zwkht2rxrq7q7h3dj', crypto: '1.234567', usd: '5', min: '0.000001' },
  { name: 'Base ETH (L1 fee)', chain: 'base', decimals: 18, symbol: 'ETH', balance: '0.12', price: 2000, address: evmOwner, recipient: evmTo,
    crypto: '0.05', usd: '20', min: '0.000000000000000001' },
]
const ENTRIES = ['crypto', 'usd', '25%', '50%', 'max', 'min'] as const
const PRICES = ['normal', 'absent', 'changing'] as const

const props = (a: Asset, price: number) => {
  const chain = chainById(a.chain)
  const nativeUsd = a.token ? 1000 : Number(a.balance) * price
  return {
    chain, address: a.address,
    balance: { chainId: a.chain, balance: a.token ? '1' : a.balance, balanceUsd: nativeUsd, nativeBalanceUsd: nativeUsd, address: 'x', syncState: 'confirmed' },
    ...(a.token ? { token: { caip: `${chain.networkId}/erc20:${a.token.contract}`, contractAddress: a.token.contract, symbol: a.symbol,
      name: a.symbol, balance: a.balance, balanceUsd: Number(a.balance) * price, priceUsd: price, decimals: a.decimals } } : {}),
  }
}
const units = (value: string, decimals: number) => decimalToBaseUnits(value, decimals)
const field = () => query('input[aria-label^="amount ("]') as HTMLInputElement
const reviewText = () => query('[data-send-review-amount]')?.textContent?.trim() ?? ''
// Review amount in base units. The device prints tiny ETH amounts in Wei ("1 Wei").
const reviewUnits = (decimals: number) => {
  const [, value, unit] = reviewText().match(/(\d+(?:\.\d+)?)\s*(\S*)/) ?? []
  return value === undefined ? null : unit === 'Wei' ? BigInt(value) : units(value, decimals)
}

const rows: Array<Record<string, unknown>> = []
const failures: string[] = []
for (const a of ASSETS) for (const entry of ENTRIES) for (const priceState of PRICES) {
  const startPrice = priceState === 'absent' ? 0 : a.price
  const finalPrice = priceState === 'changing' ? a.price * 2 : startPrice
  await mount(props(a, startPrice))
  await setRecipient(a.recipient)
  const usdButton = button('USD')
  let usdTyped: string | null = null
  if (entry === 'crypto') await setInput('amountPlaceholder', a.crypto)
  else if (entry === 'min') await setInput('amountPlaceholder', a.min)
  else if (entry === 'max') await press(button('max'))
  else if (entry === 'usd') {
    if (usdButton.disabled) await setInput('amountPlaceholder', a.crypto) // no price: USD is not offered
    else { await press(usdButton); await setInput('0.00', a.usd); usdTyped = a.usd }
  } else await press(button(entry))
  if (priceState === 'changing') await render(props(a, finalPrice))

  const shownUnit = field().getAttribute('aria-label')!.slice('amount ('.length, -1)
  const shownValue = field().value
  const before = calls.length
  await press(button('buildTransaction'))
  const built = calls.length > before ? lastBuild()!.params : null
  const row: Record<string, unknown> = { asset: a.name, entry, price: priceState, usdOffered: !usdButton.disabled, shown: `${shownValue} ${shownUnit}`, built: built?.amount }
  const fail = (why: string) => failures.push(`${a.name} / ${entry} / ${priceState}: ${why} ${JSON.stringify(row)}`)
  if (priceState === 'absent' && !usdButton.disabled) fail('USD offered without a price')
  if (!built) { fail('no build'); await unmount(); continue }

  if (entry === 'max') {
    if (!built.isMax || built.amount !== '0') fail('MAX not forwarded as isMax')
    // The builder decides what MAX sends; the review must show exactly that.
    const sent = a.token ? a.balance : String(Number(a.balance) / 2)
    await complete(lastBuild()!, { fee: '0.0001', sentAmount: sent, unsignedTx: {} })
    row.review = reviewText()
    if (reviewUnits(a.decimals) !== units(sent, a.decimals)) fail('review differs from the built MAX')
  } else {
    const builtUnits = units(built.amount, a.decimals)
    if (builtUnits === null || builtUnits <= 0n) fail('built amount is not a positive amount at the asset precision')
    else if (builtUnits > units(a.balance, a.decimals)!) fail('built amount exceeds the balance')
    // What is on screen is what is built: the native value, or the USD value at today's price.
    if (shownUnit === 'USD') {
      const expected = usdTyped !== null ? usdToCryptoAmount(usdTyped, finalPrice, a.decimals)
        : entry === '25%' || entry === '50%' ? fractionOfMax(a.balance, a.decimals, Number(entry.slice(0, -1)) as 25 | 50) : null
      if (expected === null || units(expected, a.decimals) !== builtUnits) fail('USD field does not match the built amount')
      if (usdTyped !== null && shownValue !== usdTyped) fail('typed USD changed')
    } else if (units(shownValue, a.decimals) !== builtUnits) fail('native field does not match the built amount')
    if (entry === '25%' || entry === '50%') {
      if (builtUnits !== units(fractionOfMax(a.balance, a.decimals, Number(entry.slice(0, -1)) as 25 | 50)!, a.decimals)) fail('fraction moved')
    }
    if (entry === 'crypto' && built.amount !== a.crypto) fail('typed crypto changed')
    if (entry === 'min' && builtUnits !== 1n) fail('one base unit is not one base unit')
    await complete(lastBuild()!, { fee: '0.0001', unsignedTx: {} })
    row.review = reviewText()
    if (reviewUnits(a.decimals) !== builtUnits) fail('review differs from the built amount')
  }
  rows.push(row)
  await unmount()
}
console.log(JSON.stringify({ rows: rows.length, failures }))
