import { afterEach, expect, test } from 'bun:test'
import { CHAINS } from '../src/shared/chains'
import { nearNetwork, sameNearDeposit } from '../src/shared/near-deposit'
import { depositVerdict, oneClickOrigin, readNearDeposit, readNearEvmDeposit } from '../src/bun/near-deposit-identity'
import { signedOneClickDeposit, signedOneClickProof } from '../src/bun/one-click-signature'
import { swapDepositAddressFromTx } from '../src/bun/swap-parsing'
// Public SDK fixtures, commit 414467b879863661e736eab338b316f567db68fe. See fixtures/LICENSE-1click.txt.
import { NON_DRY_QUOTE, DRY_QUOTE, STATUS_QUOTE_RESPONSE } from './fixtures/one-click-staging.json'
import bitcoinPayout from './fixtures/near-ltc-btc-deposit.json'
import renamedOrders from './fixtures/near-renamed-orders.json'

const staging = '5J5tkaxyPoR3Q9S8LXfo5bWnXK5Z2bctJ4mB9gENh7co'
const btc = CHAINS.find(c => c.id === 'bitcoin')!
const eth = CHAINS.find(c => c.id === 'ethereum')!
const sol = CHAINS.find(c => c.id === 'solana')!
const address = '0xabcdef0123456789abcdef0123456789abcdef01'
const second = '0x1111111111111111111111111111111111111111'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function reply(status: number, body: unknown) {
  const calls: { url: string; options: RequestInit }[] = []
  globalThis.fetch = (async (url: any, options: RequestInit) => {
    calls.push({ url: String(url), options })
    if (body instanceof Error) throw body
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }) as typeof fetch
  return calls
}

test('both official non-dry vectors identify the signed BTC deposit only with the SDK staging key', () => {
  for (const q of [NON_DRY_QUOTE, STATUS_QUOTE_RESPONSE]) {
    const proof = signedOneClickDeposit(q, staging)
    expect(proof).toEqual({ address: q.quote.depositAddress, originAsset: '1cs_v1:btc:native:coin' })
    expect(depositVerdict(proof, q.quote.depositAddress, btc.networkId)).toBe('verified')
    expect(depositVerdict(proof, second, btc.networkId)).toBe('mismatch')
    expect(depositVerdict(proof, q.quote.depositAddress, eth.networkId)).toBe('mismatch')
    expect(signedOneClickDeposit(q)).toBeUndefined()
  }
})

test('a dry quote cannot authenticate an injected deposit, even with a valid dry signature', () => {
  const q = { ...DRY_QUOTE, quote: { ...DRY_QUOTE.quote, depositAddress: address } }
  expect(signedOneClickDeposit(q, staging)).toBeUndefined()
})

for (const [name, edit] of Object.entries({
  'address': (q: any) => { q.quote.depositAddress = address },
  'source network': (q: any) => { q.quoteRequest.originAsset = 'nep141:eth.omft.near' },
  'internal deposit': (q: any) => { q.quoteRequest.depositType = 'INTENTS' },
  'missing dry flag': (q: any) => { delete q.quoteRequest.dry },
  'dry string': (q: any) => { q.quoteRequest.dry = 'false' },
  'tagged deposit': (q: any) => { q.quote.depositMemo = '12345' },
  'numeric tag': (q: any) => { q.quote.depositMemo = 0 },
  'timestamp': (q: any) => { q.timestamp += '0' },
  'missing signature': (q: any) => { delete q.signature },
  'forged signature': (q: any) => { q.signature = '1'.repeat(64) },
  'oversized signature': (q: any) => { q.signature = '1'.repeat(50000) },
  'nested signed field': (q: any) => { q.quote.depositAddress = { value: address } },
  'invalid prefix': (q: any) => { q.signature = 'secp256k1:' + q.signature },
})) test('no signature credit for ' + name, () => {
  const q = structuredClone(NON_DRY_QUOTE)
  edit(q)
  expect(signedOneClickDeposit(q, staging)).toBeUndefined()
})

test('address recognition compares the source network, never a token symbol or an unsigned alternate address', () => {
  const proof = { address: '0x' + address.slice(2).toUpperCase(), originAsset: 'nep141:eth.omft.near' }
  expect(depositVerdict(proof, address, eth.networkId)).toBe('verified')
  expect(depositVerdict(proof, address, 'eip155:8453')).toBe('mismatch')
  expect(depositVerdict(proof, address, 'eip155:999999')).toBe('unverified')
  expect(depositVerdict({ ...proof, originAsset: 'nep141:eth.omft.near.example' }, address, eth.networkId)).toBe('unverified')
  expect(sameNearDeposit(sol.networkId, 'So1Something', 'so1Something')).toBe(false)
  const bch = CHAINS.find(c => c.id === 'bitcoincash')!.networkId
  expect(sameNearDeposit(bch, 'bitcoincash:qabc', 'qabc')).toBe(true)
  expect(sameNearDeposit(sol.networkId, 'bitcoincash:qabc', 'qabc')).toBe(false)
  expect(sameNearDeposit(eth.networkId, '0xdead', '0xdead')).toBe(false)
  const q = structuredClone(NON_DRY_QUOTE)
  Object.assign(q.quote, { chainDepositAddresses: [{ address }] })
  expect(signedOneClickDeposit(q, staging)?.address).toBe(NON_DRY_QUOTE.quote.depositAddress)
})

test('reviewed 1Click origin formats map only to their own networks', () => {
  for (const [id, origin] of [
    ['ethereum', 'nep141:eth-' + address + '.omft.near'],
    ['base', '1cs_v1:base:erc20:' + address],
    ['bsc', 'nep141:bnb.omdep.near'],
    ['bsc', '1cs_v1:bsc:bep20:' + address],
    ['optimism', 'nep245:v2_1.omni.hot.tg:10_11111111111111111111'],
    ['solana', 'nep141:sol-' + address + '.omdep.near'],
    ['solana', '1cs_v1:sol:spl:3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG'],
    ['ripple', 'nep141:xrp.omft.near'], ['tron', 'nep141:tron.omft.near'],
  ]) expect(oneClickOrigin(origin)).toBe(nearNetwork(CHAINS.find(c => c.id === id)!.networkId))
  expect(nearNetwork('tron:27Lqcw')).toBe('tron')
  for (const fake of ['eth', 'nep141:eth.bridge.near', 'nep141:btc.omft.near.fake', '1cs_v1:btc:native:coin\n',
    'nep141:eth-0x111.omft.near', 'nep245:v2_1.omni.hot.tg:1100_11111111111111111111']) {
    expect(oneClickOrigin(fake)).toBeUndefined()
  }
})

test('swap lookup only sends the deposit address and refuses redirects', async () => {
  const calls = reply(200, { status: 'SUCCESS', quoteResponse: { ...NON_DRY_QUOTE, managerPublicKey: staging } })
  const { identity: result } = await readNearDeposit(NON_DRY_QUOTE.quote.depositAddress, btc.caip)
  expect(result).toEqual({ address: NON_DRY_QUOTE.quote.depositAddress, network: btc.networkId, verdict: 'unverified' })
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('https://1click.chaindefuser.com/v0/status?depositAddress=' + NON_DRY_QUOTE.quote.depositAddress)
  expect(calls[0].options).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' })
  expect(calls[0].options.body).toBeUndefined()
  expect(calls[0].options.signal).toBeInstanceOf(AbortSignal)
})

test('malformed EVM swap deposits and unsupported networks never leave the wallet', async () => {
  const calls = reply(200, {})
  for (const input of ['', 'this.near', address + '&recipient=other', address + ' ', '0x0123', address.repeat(200)]) {
    expect(await readNearEvmDeposit({ to: input, chainId: 1 }, eth.caip, eth.networkId)).toBeUndefined()
  }
  const unsupported = await readNearEvmDeposit({ to: address, chainId: 999999 }, 'eip155:999999/slip44:60', 'eip155:999999')
  expect(unsupported?.identity.verdict).toBe('mismatch')
  expect(calls).toHaveLength(0)
})

test('only an explicit 1Click rejection for this exact address is a negative', async () => {
  reply(404, { message: 'Deposit address ' + address + ' not found', statusCode: 404, error: 'Not Found' })
  const record = await readNearDeposit(address, eth.caip)
  expect(record.identity.verdict).toBe('not-found')
  expect(record.status).toBeNull()
  expect((await readNearDeposit(second, eth.caip)).status).toBeUndefined()
})

for (const [name, code, body] of [
  ['generic 404', 404, { message: 'Not found' }],
  ['different address', 404, { message: 'Deposit address ' + second + ' not found' }],
  ['rate limit', 429, { message: 'Deposit address ' + address + ' not found' }],
  ['bad gateway', 502, 'bad gateway'], ['no record', 200, null], ['bad JSON', 200, '{'],
  ['network timeout', 0, new Error('timeout')],
  ['unsigned status', 200, { quoteResponse: { quote: { depositAddress: address } } }],
  ['untrusted staging key', 200, { quoteResponse: NON_DRY_QUOTE, managerPublicKey: staging, verified: true }],
] as const) test('inconclusive lookup stays unverified for ' + name, async () => {
  reply(code, body)
  expect((await readNearDeposit(address, eth.caip)).identity.verdict).toBe('unverified')
})

test('EVM checks send the decoded address once and never send a wrong-network, malformed or approval call', async () => {
  const caip = 'eip155:1/erc20:' + second
  const data = '0xa9059cbb' + '0'.repeat(24) + address.slice(2) + '0'.repeat(63) + '1'
  const tx = { chainId: 1, to: second, value: '0x0', data }
  const calls = reply(404, { message: 'Deposit address ' + address + ' not found' })
  expect((await readNearEvmDeposit(tx, caip, 'eip155:8453'))?.identity.verdict).toBe('mismatch')
  expect((await readNearEvmDeposit({ ...tx, chainId: 10 }, caip, eth.networkId))?.identity.verdict).toBe('mismatch')
  expect(await readNearEvmDeposit({ ...tx, data: data + 'ff' }, caip, eth.networkId)).toBeUndefined()
  expect(await readNearEvmDeposit({ ...tx, data: data.replace('a9059cbb', '095ea7b3') }, caip, eth.networkId)).toBeUndefined()
  expect(calls).toHaveLength(0)
  const result = await readNearEvmDeposit(tx, caip, eth.networkId)
  expect(result?.identity).toEqual({ address, network: eth.networkId, verdict: 'not-found' })
  expect(calls.map(c => c.url)).toEqual(['https://1click.chaindefuser.com/v0/status?depositAddress=' + address])
})

test('EVM review takes only the canonical payment recipient, including ERC-20 transfer padding', () => {
  const caip = 'eip155:1/erc20:' + second
  const data = '0xa9059cbb' + '0'.repeat(24) + address.slice(2) + '0'.repeat(63) + '1'
  const tx = { to: second, value: '0x0', data }
  expect(swapDepositAddressFromTx(tx, caip)).toBe(address)
  expect(swapDepositAddressFromTx({ to: address, data: '0x' }, eth.caip)).toBe(address)
  for (const bad of [data.slice(0, 10) + '1' + data.slice(11), data + '00', data.slice(0, -1) + 'g', data.replace('a9059cbb', '095ea7b3')]) {
    expect(swapDepositAddressFromTx({ ...tx, data: bad }, caip)).toBeUndefined()
  }
  expect(swapDepositAddressFromTx({ to: 'bad' }, eth.caip)).toBeUndefined()
  expect(swapDepositAddressFromTx({ ...tx, to: address }, caip)).toBeUndefined()
})

// Unfunded production quotes for public test-seed addresses, 24 December 2026.
// 1Click echoes the old ID of a renamed coin but signs the new one (SDK issue 25).
for (const [pair, id, field, signedId] of [
  ['btc-eth', 'bitcoin', 'originAsset', '1cs_v1:btc:native:coin'], ['eth-btc', 'ethereum', 'destinationAsset', '1cs_v1:btc:native:coin'],
  ['doge-btc', 'dogecoin', 'destinationAsset', '1cs_v1:btc:native:coin'], ['eth-avax', 'ethereum', 'destinationAsset', 'nep141:avax.omdep.near'],
  ['bnb-eth', 'bsc', 'originAsset', 'nep141:bnb.omdep.near'], ['eth-pol', 'ethereum', 'destinationAsset', 'nep141:pol.omdep.near'],
] as const) {
  test('a real ' + pair + ' order is recognized under both 1Click names of the renamed coin', async () => {
    const order = renamedOrders[pair], chain = CHAINS.find(c => c.id === id)!
    const deposit = order.quote.depositAddress
    reply(200, { status: 'PENDING_DEPOSIT', quoteResponse: order })
    expect((await readNearDeposit(deposit, chain.caip)).identity.verdict).toBe('verified')
    // The device receives the bytes 1Click signed, not the echoed name.
    const signed = JSON.parse(new TextDecoder().decode(signedOneClickProof(order)!.projection))
    expect(signed).toMatchObject({ originAsset: order.quoteRequest.originAsset, destinationAsset: order.quoteRequest.destinationAsset,
      [field]: signedId })
    for (const edit of [
      (q: any) => { q.quote.depositAddress = q.quoteRequest.refundTo },
      (q: any) => { q.quote.amountOut = q.quote.amountOut + '0' },
      (q: any) => { q.quoteRequest.refundTo = q.quote.depositAddress },
      (q: any) => { q.quoteRequest.recipient = q.quote.depositAddress },
      (q: any) => { q.quoteRequest.originAsset = 'nep141:ltc.omft.near' },
      (q: any) => { q.quoteRequest.destinationAsset = 'nep141:ltc.omft.near' },
      (q: any) => { q.quoteRequest.destinationAsset += '.fake' },
      (q: any) => { q.signature = 'ed25519:' + '2'.repeat(88) },
    ]) {
      const changed = structuredClone(order)
      edit(changed)
      expect(signedOneClickDeposit(changed)).toBeUndefined()
    }
  })
}

test('a Bitcoin payment is verified for the quoted order only', async () => {
  const { assertNearIntentsPlainDeposit } = await import('../src/bun/near-intents-deposit')
  const { quoteRequest: request, quote, timestamp } = renamedOrders['btc-eth']
  const order = { depositAddress: quote.depositAddress, fromCaip: btc.caip, toCaip: eth.caip, from: request.refundTo,
    recipient: request.recipient, amount: quote.amountInFormatted, expectedOutput: quote.amountOutFormatted,
    minimumOutput: String(Number(quote.amountOutFormatted) * Number(quote.minAmountOut) / Number(quote.amountOut)) }
  const originalNow = Date.now
  try {
    Date.now = () => Date.parse(timestamp) + 1000
    reply(200, { status: 'PENDING_DEPOSIT', quoteResponse: renamedOrders['btc-eth'] })
    expect(await assertNearIntentsPlainDeposit(order)).toEqual({ address: quote.depositAddress, network: btc.networkId, verdict: 'verified' })
    // The wallet pays what was entered: one satoshi less is an order NEAR never completes.
    const sats = Number(quote.amountIn)
    for (const [amount, verdict] of [[sats - 1, 'unverified'], [sats + 1, 'unverified'], [sats, 'verified']] as const) {
      expect((await assertNearIntentsPlainDeposit({ ...order, amount: (amount / 1e8).toFixed(8) })).verdict).toBe(verdict)
    }
    await expect(assertNearIntentsPlainDeposit({ ...order, recipient: second })).rejects.toThrow(/pays out to/)
    await expect(assertNearIntentsPlainDeposit({ ...order, from: quote.depositAddress })).rejects.toThrow(/refund/i)
    Date.now = () => Date.parse(request.deadline) + 1
    await expect(assertNearIntentsPlainDeposit(order)).rejects.toThrow(/passed|expired/)
  } finally { Date.now = originalNow }
})

// Unfunded 1Click response for synthetic LTC and BTC addresses, December 2026.
// Keep the original manager signature and the legacy identifier echoed by status.
test('an LTC → BTC order must also match the quoted assets and amounts', async () => {
  const { assertNearIntentsPlainDeposit } = await import('../src/bun/near-intents-deposit')
  const ltc = CHAINS.find(c => c.id === 'litecoin')!
  const { quoteRequest: request, quote } = bitcoinPayout
  const order = { depositAddress: quote.depositAddress, fromCaip: ltc.caip, toCaip: btc.caip,
    from: request.refundTo, recipient: request.recipient, amount: '0.25', expectedOutput: '0.00021569', minimumOutput: '0.0002135331' }
  const originalNow = Date.now
  try {
    Date.now = () => Date.parse(bitcoinPayout.timestamp) + 1000
    const check = (record: typeof bitcoinPayout, override: Partial<typeof order> = {}) => {
      reply(200, { status: 'PENDING_DEPOSIT', quoteResponse: record })
      return assertNearIntentsPlainDeposit({ ...order, ...override })
    }
    expect(await check(bitcoinPayout)).toEqual({ address: quote.depositAddress, network: ltc.networkId,
      verdict: 'verified', signedMinimumOutput: '0.00021353' })
    expect((await check(bitcoinPayout, { minimumOutput: '0.00021353' })).verdict).toBe('verified')
    await expect(check(bitcoinPayout, { fromCaip: btc.caip })).rejects.toThrow(/network mismatch/)
    for (const change of [
      { toCaip: eth.caip }, { toCaip: btc.networkId + '/slip44:2' },
      { amount: '0.250000001' }, { amount: '0.26' }, { expectedOutput: '0.00021568' },
      { minimumOutput: '0.00021354' }, { minimumOutput: '0.00021352' }, { minimumOutput: undefined },
    ]) expect((await check(bitcoinPayout, change)).verdict).toBe('unverified')
    for (const edit of [
      (r: typeof bitcoinPayout) => { r.signature = 'ed25519:' + '2'.repeat(88) },
      (r: typeof bitcoinPayout) => { r.timestamp += '0' },
      (r: typeof bitcoinPayout) => { r.quoteRequest.destinationAsset += '.fake' },
      (r: typeof bitcoinPayout) => { r.quoteRequest.originAsset = 'nep141:doge.omft.near' },
      (r: typeof bitcoinPayout) => { r.quoteRequest.amount = '26000000' },
      (r: typeof bitcoinPayout) => { r.quoteRequest.dry = true },
      (r: typeof bitcoinPayout) => { r.quote.amountOut = '21570' },
      (r: typeof bitcoinPayout) => { r.quote.minAmountOut = '21354' },
      (r: typeof bitcoinPayout) => { r.quote.depositAddress = 'LKVsu3q4F1qVREZ4mxMgL5ZcCH88KhzivD' },
      (r: typeof bitcoinPayout) => { r.quoteRequest.refundTo = quote.depositAddress },
      (r: typeof bitcoinPayout) => { r.quoteRequest.recipient = 'bc1qqgpqyqszqgpqyqszqgpqyqszqgpqyqsz4desz8' },
    ]) {
      const changed = structuredClone(bitcoinPayout)
      edit(changed)
      // Even when the local comparison values agree, the original signature must fail.
      expect((await check(changed, { from: changed.quoteRequest.refundTo, recipient: changed.quoteRequest.recipient,
        depositAddress: changed.quote.depositAddress })).verdict).toBe('unverified')
    }
    await expect(check(bitcoinPayout, { recipient: 'bc1qqgpqyqszqgpqyqszqgpqyqszqgpqyqsz4desz8' })).rejects.toThrow(/pays out to/)
    await expect(check(bitcoinPayout, { from: quote.depositAddress })).rejects.toThrow(/refund/i)
    Date.now = () => Date.parse(request.deadline) + 1
    await expect(check(bitcoinPayout)).rejects.toThrow(/passed|expired/)
  } finally { Date.now = originalNow }
})

test('a plain deposit can be verified again without trusting a previous response', async () => {
  const { nearOrderFixture } = await import('./fixtures/near-swap-order-fixture')
  const { assertNearIntentsPlainDeposit } = await import('../src/bun/near-intents-deposit')
  const { status, expected, now, terms } = nearOrderFixture('zec-eth')
  const order = { ...expected, depositAddress: expected.deposit, minimumOutput: String(Number(terms.minAmountOut) / 1e18) }
  const originalNow = Date.now
  try {
    Date.now = () => now
    const changed = structuredClone(status)
    changed.quoteResponse.signature = 'ed25519:' + '2'.repeat(88)
    reply(200, changed)
    expect((await assertNearIntentsPlainDeposit(order)).verdict).toBe('unverified')
    const calls = reply(200, status)
    expect((await assertNearIntentsPlainDeposit(order)).verdict).toBe('verified')
    expect(calls).toHaveLength(1)
    reply(200, { ...status, status: 'SUCCESS' })
    await expect(assertNearIntentsPlainDeposit(order)).rejects.toThrow(/not waiting/)
  } finally { Date.now = originalNow }
})

test('native ETH deposit identity is independent of the payout asset and rechecked before signing', async () => {
  const { oneClickFixture } = await import('./fixtures/near-oneclick')
  const { assertNearEthDeposit } = await import('../src/bun/near-intents-deposit')
  const { status, tx, spec, now } = oneClickFixture('eth')
  const originalNow = Date.now
  try {
    // A public, expired ETH-input order. Only its historical time is used here.
    Date.now = () => now
    const calls = reply(200, status)
    const payment = { ...tx, to: spec.deposit }
    const q = status.quoteResponse.quote
    const terms = { fromCaip: spec.fromCaip, toCaip: spec.toCaip, amount: q.amountInFormatted, expectedOutput: q.amountOutFormatted,
      minimumOutput: String(Number(q.amountOutFormatted) * Number(q.minAmountOut) / Number(q.amountOut)) }
    const preview = await readNearEvmDeposit(payment, spec.fromCaip, eth.networkId)
    expect(preview?.identity).toEqual({ address: spec.deposit, network: eth.networkId, verdict: 'verified' })
    await assertNearEthDeposit(payment, spec.from, spec.recipient, terms)
    expect(calls).toHaveLength(2)
    // No other payout can reuse that order, even though the ETH address is genuine.
    await expect(assertNearEthDeposit(payment, spec.from, 't1Rv7QGamKCVGQgUvJNLYYaxPMq5t4cBgua', terms)).rejects.toThrow(/match this swap/)
    await expect(assertNearEthDeposit(payment, second, spec.recipient, terms)).rejects.toThrow(/match this swap/)
    for (const changed of [{ to: second }, { chainId: 8453 }, { data: '0x12345678' }]) {
      await expect(assertNearEthDeposit({ ...payment, ...changed }, spec.from, spec.recipient, terms)).rejects.toThrow(/signature/)
    }
    reply(200, { ...status, status: 'SUCCESS' })
    await expect(assertNearEthDeposit(payment, spec.from, spec.recipient, terms)).rejects.toThrow(/pending/)
    status.quoteResponse.quote.depositAddress = second
    reply(200, status)
    await expect(assertNearEthDeposit({ ...payment, to: second }, spec.from, spec.recipient, terms)).rejects.toThrow(/signature/)
    reply(503, {})
    await expect(assertNearEthDeposit(payment, spec.from, spec.recipient, terms)).rejects.toThrow(/signature/)
  } finally {
    Date.now = originalNow
  }
})
