import { describe, expect, test } from 'bun:test'
import { approvalSummary } from './approval-summary'
import type { SigningRequestInfo } from './types'

// Synthetic requests in the shapes the approval card meets.
const ME = `0x${'11'.repeat(20)}`
const OTHER = `0x${'22'.repeat(20)}`
const SAFE = `0x${'33'.repeat(20)}`
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3'
const word = (v: string | bigint) => (typeof v === 'bigint' ? v.toString(16) : v.replace(/^0x/, '')).padStart(64, '0')
const MAX = 'f'.repeat(64)

const tx = (extra: Partial<SigningRequestInfo>): SigningRequestInfo => ({
  id: 't', method: '/eth/sign-transaction', appName: 'dapp', chainId: 1, from: ME, value: '0x0',
  firmwareVersion: '7.17.0', requiresAdvancedMode: false, ...extra,
})
const unread = { needsBlindSigning: true, unverifiedOnDevice: true }
const execTransaction = (to: string, inner: string, operation: bigint) => '0x6a761202'
  + [to, 0n, 320n, operation, 0n, 0n, 0n, 0n, 0n, BigInt(352 + inner.length / 2)].map((v) => word(v)).join('')
  + word(BigInt(inner.length / 2)) + inner.padEnd(Math.ceil(inner.length / 64) * 64, '0') + word(0n)
const safeTx = (to: string, data: string, operation: string): SigningRequestInfo => tx({
  method: '/eth/sign-typed-data', typedDataDecoded: {
    operationName: 'SafeTx', primaryType: 'SafeTx', isKnownType: true, domain: { chainId: 8453, verifyingContract: SAFE },
    fields: ([['To', to], ['Value', '0'], ['Data', data], ['Operation', operation], ['Nonce', '0']] as const)
      .map(([label, raw]) => ({ label, raw, value: raw, format: 'raw' as const })),
  },
})
const text = (s: unknown) => JSON.stringify(s)
const badges = (s: NonNullable<ReturnType<typeof approvalSummary>>) => [s.what.badge, s.atStake.badge, s.who.badge]
const sum = (r: SigningRequestInfo) => approvalSummary(r)!

describe('approval card rows', () => {
  test('coin send: the device shows it, the address is not an identity, Enter approves', () => {
    const s = sum(tx({ to: OTHER, value: '0x16345785d8a0000', data: '0x' }))
    expect(badges(s)).toEqual(['device', 'device', 'none'])
    expect(s.who.addresses).toEqual([OTHER])
    expect([s.danger, s.notice, s.enterBlocked]).toEqual([null, null, false])
  })

  test('unknown firmware version never reads KeepKey verified', () => {
    expect(badges(sum(tx({ to: OTHER, value: '0x1', data: '0x', firmwareVersion: undefined })))).not.toContain('device')
  })

  test('bounded approval: no strip, but Enter is off for an unreviewed spender', () => {
    const s = sum(tx({ to: USDC, data: `0x095ea7b3${word(OTHER)}${word(100_000_000n)}`, deviceClearSigns: true }))
    expect(text(s.atStake)).toContain('100 USDC')
    expect([s.danger, s.enterBlocked]).toEqual([null, true])
  })

  test.each([[OTHER, undefined], [PERMIT2, 'Uniswap Permit2']])('unlimited approval to %s has the strip', (spender, name) => {
    const s = sum(tx({ to: USDC, data: `0x095ea7b3${word(spender)}${MAX}`, deviceClearSigns: true, recognizedSpender: name }))
    expect(s.danger?.text).toStartWith('Unlimited approval')
    expect(s.who.badge).toBe(name ? 'desktop' : 'none')
    expect(s.enterBlocked).toBe(true)
  })

  test('approve all', () => {
    expect(sum(tx({ to: OTHER, data: `0xa22cb465${word(SAFE)}${word(1n)}`, ...unread })).danger?.text).toStartWith('Approve all')
  })

  test('NFT send: no "cannot show" claim and no blind-signing words', () => {
    const s = sum(tx({ to: OTHER, data: `0x42842e0e${word(ME)}${word(SAFE)}${word(42n)}`, ...unread }))
    expect(s.who.addresses).toEqual([SAFE])
    expect(text(s)).not.toMatch(/cannot show|blind|Advanced Mode/i)
    expect(badges(s)).not.toContain('device')
  })

  test('unknown call: rows say unknown and keep the native value', () => {
    const s = sum(tx({ to: OTHER, value: '0xde0b6b3a7640000', data: '0xdeadbeef', ...unread }))
    expect([s.what.unknown, s.atStake.unknown, s.who.unknown]).toEqual([true, true, true])
    expect(text(s.atStake)).toContain('1 ETH')
    expect(s.notice).toEqual({ text: 'Not verified: check every screen on your KeepKey.' })
    expect(text(s)).not.toMatch(/blind|Advanced Mode/i)
    expect(s.enterBlocked).toBe(true)
  })

  test('older firmware: an unread call is not verified and Enter is off', () => {
    const s = sum(tx({ to: OTHER, data: '0xdeadbeef', firmwareVersion: '7.14.2', needsBlindSigning: true, requiresAdvancedMode: true }))
    expect(badges(s)).toEqual(['none', 'none', 'none'])
    expect(s.enterBlocked).toBe(true)
  })

  test('execTransaction with operation=1 says delegatecall', () => {
    const s = sum(tx({ to: SAFE, data: execTransaction(OTHER, 'deadbeef', 1n), ...unread }))
    expect(s.danger?.text).toStartWith('Delegatecall')
    expect(s.who.addresses).toEqual([SAFE, OTHER])
  })

  test('execTransaction call that adds an owner has the Safe strip; a plain one has none', () => {
    const addOwner = `0d582f13${word(OTHER)}${word(2n)}`
    expect(sum(tx({ to: SAFE, data: execTransaction(SAFE, addOwner, 0n), ...unread })).danger?.text).toBe('This changes who controls your Safe.')
    expect(sum(tx({ to: SAFE, data: execTransaction(OTHER, 'deadbeef', 0n), ...unread })).danger).toBeNull()
  })

  test('SafeTx: owner change and delegatecall strips', () => {
    expect(sum(safeTx(SAFE, `0x0d582f13${word(OTHER)}${word(2n)}`, '0')).danger?.text).toBe('This changes who controls your Safe.')
    const s = sum(safeTx(OTHER, `0xa9059cbb${word(ME)}${word(1n)}`, '1'))
    expect(s.danger?.text).toStartWith('Delegatecall')
    expect(badges(s)).not.toContain('device')
    expect(s.who.addresses).toEqual([OTHER, SAFE])
  })

  test('SafeTx token send: decoded here only', () => {
    const s = sum(safeTx(USDC, `0xa9059cbb${word(OTHER)}${word(8_000_000n)}`, '0'))
    expect(s.danger).toBeNull()
    expect([s.what.badge, s.atStake.badge]).toEqual(['desktop', 'desktop'])
  })

  test('Permit2 signature with an unlimited amount', () => {
    const s = sum(tx({ method: '/eth/sign-typed-data', typedDataDecoded: {
      operationName: 'Permit2', primaryType: 'PermitSingle', isKnownType: true, domain: { chainId: 1, verifyingContract: PERMIT2 },
      fields: [['Token', USDC], ['Amount', ((1n << 160n) - 1n).toString()], ['Spender', OTHER]]
        .map(([label, raw]) => ({ label, raw, value: raw, format: 'raw' as const })),
    } }))
    expect(s.danger?.text).toStartWith('Unlimited approval')
    expect(s.who.addresses).toEqual([OTHER])
  })

  test('login message moves nothing; a bare 32-byte code does not read that way', () => {
    const message = (messageRaw: string, messageText?: string) => sum(tx({ method: '/eth/sign',
      ethMessageDecoded: { address: ME, messageRaw, messageText, isUtf8Text: !!messageText } }))
    const login = message('0x68656c6c6f', 'hello')
    expect(login.atStake.lines).toEqual([{ text: 'Nothing leaves now. This is a signature.' }])
    expect(login.enterBlocked).toBe(false)
    const hash = message(`0x${'cd'.repeat(32)}`)
    expect([hash.atStake.unknown, hash.enterBlocked]).toEqual([true, true])
  })

  test('Solana unknown program: never "cannot move your funds", full program id', () => {
    const program = 'Fake111111111111111111111111111111111111111'
    const s = sum(tx({ method: '/solana/sign-transaction', ...unread, solanaDecoded: {
      version: 'legacy', staticAccountCount: 2, altPubkeys: [], hasUnknownProgram: true,
      instructions: [{ status: 'unknown-program', programId: program, programName: 'Fake11…1111', args: [], accounts: [] }],
    } }))
    expect(s.atStake.unknown).toBe(true)
    expect(s.who.addresses).toEqual([program])
    expect(text(s)).not.toMatch(/cannot move/i)
  })

  test('TRON unlimited approval', () => {
    const spender = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'
    const s = sum(tx({ method: '/tron/sign-transaction', tronCallShown: true, tronCall: {
      kind: 'TRC-20 approve', token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', tokenSymbol: 'USDT', spender, unlimited: true, revoke: false,
    } as any }))
    expect(s.danger?.text).toStartWith('Unlimited approval')
    expect(s.who.addresses).toEqual([spender])
  })

  test('bitcoin send shows amount and full recipient', () => {
    const address = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
    const s = sum(tx({ method: '/utxo/sign-transaction', chainId: undefined, rawRequestBody: {
      coin: 'Bitcoin', inputs: [{ amount: '20000' }], outputs: [{ address, amount: '15000' }],
    } }))
    expect(s.who.addresses).toEqual([address])
    expect(s.enterBlocked).toBe(false)
  })

  test('keeps repeated BTC payees paired to their amounts and omits verified change', () => {
    const s = sum(tx({ method: '/utxo/sign-transaction', chainId: undefined, rawRequestBody: {
      coin: 'Bitcoin', inputs: [{ amount: '20000' }], outputs: [
        { address: 'same-recipient', amount: '1000' },
        { isChange: true, addressType: 'change', addressNList: [0x80000054, 0x80000000, 0x80000000, 1, 0], amount: '10000' },
        { address: 'same-recipient', amount: '2000' },
        { address: 'other-recipient', amount: '2000', isChange: true },
      ],
    } }))
    expect(s.destinations).toEqual([
      { label: 'Recipient', address: 'same-recipient', amount: '0.00001000 BTC' },
      { label: 'Recipient', address: 'same-recipient', amount: '0.00002000 BTC' },
      { label: 'Recipient', address: 'other-recipient', amount: '0.00002000 BTC', unverified: true },
    ])
    expect(s.memo).toBeUndefined()
    expect(s.atStake.badge).not.toBe('device')
    expect(s.notice).toBeTruthy()
  })

  test('a bare hash request is unknown; Hive keeps the existing view', () => {
    expect(sum(tx({ method: '/ton/sign-transaction' })).enterBlocked).toBe(true)
    expect(approvalSummary(tx({ method: '/hive/sign-transfer' }))).toBeNull()
  })
})

describe('Safe batches: calm only when all of it is read', () => {
  const BATCH = '0x9641d764fc13c8b624c04430c7356c1c7c8102e2' // Safe's MultiSendCallOnly 1.4.1
  type Call = { op?: number; to: string; value?: bigint; data?: string }
  const pack = (calls: Call[]) => {
    const body = calls.map(({ op = 0, to, value = 0n, data = '' }) =>
      op.toString(16).padStart(2, '0') + to.slice(2) + word(value) + word(BigInt(data.length / 2)) + data).join('')
    return `8d80ff0a${word(32n)}${word(BigInt(body.length / 2))}${body.padEnd(Math.ceil(body.length / 64) * 64, '0')}`
  }
  const run = (calls: Call[], extra: Partial<SigningRequestInfo> = {}, to = BATCH) =>
    sum(tx({ to: SAFE, data: execTransaction(to, pack(calls), 1n), needsBlindSigning: true, requiresAdvancedMode: true, ...extra }))
  const usdc = (amount: bigint, to = OTHER) => ({ to: USDC, data: `a9059cbb${word(to)}${word(amount)}` })
  const coin = { to: OTHER, value: 50_000_000_000_000_000n }

  test('two payments: listed, calm, and Enter still never approves', () => {
    const s = run([usdc(250_000_000n), coin])
    expect(s.tone).toBe('calm')
    expect(s.danger).toBeNull()
    expect(s.what.lines[0]).toEqual({ text: 'Your Safe makes {{n}} payments', values: { n: 2 } })
    expect(s.calls?.map(c => [c.text.values?.amount, c.address])).toEqual([['250 USDC', OTHER], ['0.05 ETH', OTHER]])
    expect(s.who.addresses).toEqual([SAFE])
    expect(s.enterBlocked).toBe(true)
  })

  test.each<[string, Call]>([
    ['an unreadable call', { to: OTHER, data: 'deadbeef' }],
    ['a token we do not know', { to: OTHER, data: `a9059cbb${word(ME)}${word(1n)}` }],
    ['a delegatecall inside the batch', { op: 1, to: OTHER, data: 'deadbeef' }],
    ['an owner change', { to: SAFE, data: `0d582f13${word(OTHER)}${word(2n)}` }],
    ['a payment with call data', { ...usdc(1n), value: 1n }],
  ])('%s hidden after a payment is never calm', (_name, bad) => {
    const s = run([usdc(1_000_000n), bad])
    expect(s.tone).toBe('danger')
    expect(s.calls?.map(c => !!c.unread)).toEqual([false, true])
    expect(s.atStake.unknown).toBe(true)
  })

  test('an unlimited approval inside the batch keeps its own warning', () => {
    const s = run([usdc(1n), { to: USDC, data: `095ea7b3${word(OTHER)}${MAX}` }])
    expect(s.tone).toBe('danger')
    expect(s.danger?.text).toStartWith('Unlimited approval')
  })

  test('the same batch through a contract that is not Safe\'s own warns', () => {
    const s = run([usdc(1n)], {}, OTHER)
    expect(s.danger?.text).toStartWith('Delegatecall')
    expect(s.calls).toBeUndefined()
  })

  test('a gas refund or coins sent along are not in the list, so it is not calm', () => {
    const data = execTransaction(BATCH, pack([usdc(1n)]), 1n)
    const refund = data.slice(0, 10 + 64 * 6) + word(5n) + data.slice(10 + 64 * 7)
    expect(sum(tx({ to: SAFE, data: refund, ...unread })).tone).toBe('danger')
    expect(run([usdc(1n)], { value: '0x1' }).tone).toBe('danger')
  })

  describe('a harvest on Base', () => {
    const MDM = '0xe2ef6ea8cb5ef092f068416ff8f9727eb2586ec9', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = '0x4200000000000000000000000000000000000006'
    const ROUTER = '0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43', FACTORY = '0x420dd381b31aef6683db6b902084cb0ffece40da'
    const swap = (path: string[], { factory = FACTORY, least = 326_529n, to = ROUTER, paid = ME, tail = '' } = {}) => ({ to,
      data: `cac88ea9${word(5n * 10n ** 15n)}${word(least)}${word(160n)}${word(paid)}${word(1n)}${word(BigInt(path.length - 1))}${path.slice(1).map((t, i) => word(path[i]!) + word(t) + word(0n) + word(factory)).join('')}${tail}` })
    const claim = { to: OTHER, data: `51f65764${word(ME)}` }, approve = { to: MDM, data: `095ea7b3${word(ROUTER)}${word(27n * 10n ** 15n)}` }
    const known = { chainId: 8453, tokenDecimals: { [MDM]: 18 }, tokenSymbols: { [MDM]: 'MDM' } }

    test('claim, approval and swaps are read; the unidentified claim keeps it from being calm', () => {
      const s = run([claim, approve, swap([MDM, BASE_USDC]), swap([MDM, WETH, BASE_USDC], { least: 0n, paid: SAFE })], known)
      expect(s.calls?.map((c) => c.text.text)).toEqual(['Looks like a rewards claim', 'Allow spending up to {{amount}}, now and later', 'Swap {{from}} for at least {{to}}', 'Swap {{from}} for {{to}}, with no minimum'])
      expect(s.calls?.[2]).toMatchObject({ address: ME, text: { values: { from: '0.005 MDM', to: '0.326529 USDC' } } })
      expect(s.calls?.[3]?.label?.text).toBe('On Aerodrome, paid to your Safe')
      expect(s.callTokens).toEqual([{ address: MDM, symbol: 'MDM' }])
      expect([s.tone, s.danger, s.enterBlocked]).toEqual(['caution', null, true])
    })

    test('staking and deposits read as such, never as calm; each coin is found by address', () => {
      const allow = (token: string, amount: bigint) => ({ to: token, data: `095ea7b3${word(OTHER)}${word(amount)}` })
      const stake = { to: OTHER, data: `a694fc3a${word(10n ** 18n)}` }, deposit = { to: OTHER, data: `47e7ef24${word(BASE_USDC)}${word(250_000n)}` }
      const s = run([allow(MDM, 10n ** 18n), stake, allow(BASE_USDC, 250_000n), deposit], known)
      expect([s.calls?.[1]?.text, s.calls?.[3]?.text]).toEqual([{ text: 'Looks like staking {{amount}}', values: { amount: '1 MDM' } }, { text: 'Looks like a deposit of {{amount}}', values: { amount: '0.25 USDC' } }])
      expect([s.tone, s.danger, s.notice === null || typeof s.notice === 'object']).toEqual(['caution', null, true])
      expect(s.coins).toEqual([{ symbol: 'ETH', caip: 'eip155:8453/slip44:60' }, { symbol: 'USDC', caip: `eip155:8453/erc20:${BASE_USDC}` }, { symbol: 'MDM', caip: `eip155:8453/erc20:${MDM}` }])
      expect(s.calls?.map((c) => !!c.folded)).toEqual([true, false, true, false])
      expect(run([allow(BASE_USDC, 250_001n), deposit], known).calls?.[0]?.folded).toBeUndefined()
      // Nothing says what is staked, or the call goes to the Safe itself.
      expect(run([stake], known).calls?.[0]?.unread).toBe(true)
      expect(run([{ ...deposit, to: SAFE }], known).calls?.[0]?.unread).toBe(true)
    })

    test.each<[string, Call, Partial<SigningRequestInfo>]>([
      ['another router', swap([MDM, BASE_USDC], { to: OTHER }), known],
      ['another pool factory', swap([MDM, BASE_USDC], { factory: OTHER }), known],
      ['trailing bytes', swap([MDM, BASE_USDC], { tail: word(1n) }), known],
      ['another network', swap([MDM, BASE_USDC]), { ...known, chainId: 1 }],
      ['a token that did not answer', swap([MDM, BASE_USDC]), { chainId: 8453 }],
      ['a token posing as USDC', swap([MDM, BASE_USDC]), { ...known, tokenSymbols: { [MDM]: 'USDC' } }],
    ])('%s is not read, and says so in red', (_name, bad, extra) => {
      const s = run([bad], extra)
      expect(s.calls?.[0]?.unread).toBe(true)
      expect([s.tone, s.danger?.text]).toEqual(['danger', '{{n}} of {{total}} calls cannot be read. That could move anything your Safe holds.'])
    })
  })

  test('truncated or oversized call data never throws', () => {
    const data = execTransaction(BATCH, pack([usdc(1n), coin]), 1n)
    for (const bad of [data.slice(0, -200), data.slice(0, 10 + 64 * 11), data.slice(0, 138) + MAX + data.slice(202)]) {
      expect(sum(tx({ to: SAFE, data: bad, ...unread })).tone).not.toBe('calm')
    }
  })
})
