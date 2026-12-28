import { describe, expect, test } from 'bun:test'
import { approvalSummary } from './approval-summary'
import { assessSigningRisk } from './clearsign-risk'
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

  test('increaseAllowance adds to the existing allowance and does not set a cap', () => {
    const req = tx({ to: USDC, data: '0x39509351' + word(OTHER) + word(5_000_000n), deviceClearSigns: true })
    const s = sum(req)
    expect(s.atStake.lines[0]).toEqual({ text: 'Increase allowance by {{amount}}', values: { amount: '5 USDC' } })
    expect(s.who.addresses).toEqual([OTHER])
    expect(s.enterBlocked).toBe(true)
    const reasons = text(assessSigningRisk(req)?.reasons)
    expect(reasons).toContain('additional 5 USDC')
    expect(reasons).not.toContain('up to 5 USDC')
    const approve = sum({ ...req, data: '0x095ea7b3' + word(OTHER) + word(5_000_000n) })
    expect(text(approve.atStake)).toContain('Up to {{amount}}')
  })

  test('only approve zero revokes. A zero increase leaves the permission unchanged', () => {
    const request = (selector: string) => tx({ to: USDC, data: selector + word(OTHER) + word(0n), deviceClearSigns: true })
    const zero = request('0x39509351'), revoke = request('0x095ea7b3')
    expect(text(sum(zero).atStake)).toContain('0 USDC')
    expect(text(assessSigningRisk(zero)?.reasons)).toContain('unchanged')
    expect(text(assessSigningRisk(revoke)?.reasons)).toContain('Removes')
    expect(text(sum(revoke).what)).toContain('Remove a spending permission')
    const large = sum(tx({ to: USDC, data: '0x39509351' + word(OTHER) + MAX, deviceClearSigns: true }))
    expect(large.danger?.text).toStartWith('Unlimited approval')
    expect(large.enterBlocked).toBe(true)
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
