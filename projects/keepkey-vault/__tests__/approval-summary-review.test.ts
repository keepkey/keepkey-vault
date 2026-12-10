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
