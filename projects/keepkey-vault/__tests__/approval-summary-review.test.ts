import { expect, test } from 'bun:test'
import { approvalSummary } from '../src/shared/approval-summary'
import type { SigningRequestInfo } from '../src/shared/types'

const req = (r: Partial<SigningRequestInfo>) => approvalSummary({ id: '1', appName: 'app', chain: 'x', firmwareVersion: '7.17.0', ...r } as SigningRequestInfo)!
const word = (a: string) => a.padStart(64, '0')
const to = '0x' + 'ab'.repeat(20), evil = 'ee'.repeat(20)

test('transferFrom names the amount and recipient', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 1, to, value: '0x0', data: '0x23b872dd' + word('11'.repeat(20)) + word(evil) + word('5') })
  expect(s.who.addresses[0]).toBe('0x' + evil)
  expect(s.atStake.lines.length).toBeGreaterThan(0)
})

test('a call with nothing stated is never a calm empty row', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 1, to, value: '0x0', data: '0xa457c2d7' + word(evil) + word('5'), deviceClearSigns: true })
  expect(s.atStake.lines.length).toBeGreaterThan(0)
  expect(s.enterBlocked).toBe(true)
})

test('swap shows the payout recipient on the collapsed card', () => {
  const s = req({ method: '/api/v2/swap/execute', to, value: '1 ETH', swapOutput: { asset: 'BTC', network: 'Bitcoin', recipient: 'bc1qpayout' } })
  expect(s.who.addresses[0]).toBe('bc1qpayout')
})

test('sweep and Monero previews are not "Unknown action"', () => {
  for (const method of ['/api/v2/sweep/execute', '/monero/send']) {
    expect(req({ method, to: 'addr', value: '1000 sats' }).atStake.lines).toEqual(['1000 sats'])
  }
})

test('a fake Safe warning is the notice and removes the device badge', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 1, to, value: '0x0', data: '0x', safeProxyWarnings: ['NOT a standard Safe'] })
  expect(s.notice).toBe('NOT a standard Safe')
  expect(s.what.badge).not.toBe('device')
})

test('an unidentified Universal-Router-shaped swap reads wrap + swap but stays unknown and blocks Enter', async () => {
  const data = (await Bun.file(new URL('./fixtures/aerodrome-ur-swap.hex', import.meta.url)).text()).trim()
  const s = req({ method: '/eth/sign-transaction', chainId: 8453, to: '0xcAF22ce31298CF2BF1D152862F80216478ad7c67', value: '0x38d7ea4c68000', data: data.startsWith('0x') ? data : `0x${data}` })
  const text = JSON.stringify(s)
  expect(text).toContain('Wraps')
  expect(text).toContain('Swaps for at least')
  expect(s.what.unknown).toBe(true)
  expect(s.atStake.unknown).toBe(true)
  expect(s.enterBlocked).toBe(true)
})

test('a router call with a command we do not read gets no partial card', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 8453, to, value: '0x0', data: '0x3593564c' + '00'.repeat(64) })
  expect(s.what.lines.length).toBe(1)
  expect(JSON.stringify(s.what)).not.toContain('Looks like a swap')
})

const FOX_GNOSIS = '0x21a42669643f45bc0e086b8fc2ed70c23d67509d', RELAYER = 'c92e8bdf79f0507f65a392b0ab4667716bfe0110'
test('an approval says each fact once: the limit, who, and one short warning', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 1, to: FOX_GNOSIS, value: '0x0', recognizedSpender: 'CoW Protocol Vault Relayer',
    data: '0x095ea7b3' + word(RELAYER) + word((589833680000000000n).toString(16)) })
  expect(s.facts!.slice(0, 2)).toEqual([
    { label: { text: 'Spending limit' }, units: { amount: '589833680000000000', chainId: 1, token: FOX_GNOSIS } },
    { label: { text: 'Who can spend it' }, text: 'CoW Protocol Vault Relayer', address: '0x' + RELAYER },
  ])
  expect(JSON.stringify(s.notice ?? '')).not.toContain('0x')
})
test('an unknown spender is flagged, and an unlimited one keeps the red strip', () => {
  const s = req({ method: '/eth/sign-transaction', chainId: 1, to: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', value: '0x0', data: '0x095ea7b3' + word(evil) + 'f'.repeat(64) })
  expect(s.tone).toBe('danger')
  expect(s.enterBlocked).toBe(true)
  expect(s.facts![0]).toEqual({ label: { text: 'Spending limit' }, text: { text: 'All your {{token}}', values: { token: 'USDC' } } })
  expect(s.facts![1].flag).toEqual({ text: 'Not identified' })
})
test('a CoW order paid to another address flags that row and still blocks Enter', async () => {
  const { decodeEIP712 } = await import('../src/bun/eip712-decoder')
  const { body: { address, typedData } } = await import('./fixtures/typed-data/cow-order-swapspro-usdc-eth.json')
  const order = (receiver: string) => {
    const td = { ...typedData, message: { ...typedData.message, receiver } }
    return req({ method: '/eth/sign-typed-data', from: address, chainId: 1, typedDataDecoded: decodeEIP712(td as any, address) as any })
  }
  const other = order('0x' + evil)
  expect(other.facts![2]).toEqual({ label: { text: 'Paid to' }, address: '0x' + evil, flag: { text: 'Not your account' } })
  expect(other.notice).toEqual({ text: 'What you buy goes to another address, not to you.' })
  expect([other.tone, other.enterBlocked]).toEqual(['caution', true])
  const own = order(address)
  expect(own.facts!.map(f => f.text)).toEqual(['25,000 USDC', '9.487278979799916817 ETH', { text: 'This wallet' }, undefined])
  expect(own.notice).not.toEqual(other.notice)
})
