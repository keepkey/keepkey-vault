import { describe, expect, it } from 'bun:test'
import { markUnverifiedTx } from './unverified-tx'
import { assessSigningRisk } from './clearsign-risk'
import { firmwareClearSigns } from '../bun/calldata-decoder'

const blind = (method: string, extra: object = {}) => ({ id: '1', method, appName: 'a', needsBlindSigning: true, ...extra }) as any
const marked = (info: any, caps: number[] | undefined = [33]) => { markUnverifiedTx(info, caps); return info.unverifiedOnDevice === true }

describe('unverified-tx-confirm (capability 33)', () => {
  it('marks only EVM, Solana and TRON transactions on a device that reports it', () => {
    for (const m of ['/eth/sign-transaction', '/solana/sign-transaction', '/solana/sign-and-send', '/tron/sign-transaction']) {
      expect(marked(blind(m))).toBe(true)
      expect(marked(blind(m), [1, 32])).toBe(false)
      expect(marked(blind(m), [])).toBe(false)
    }
    expect(marked(blind('/api/v2/swap/execute', { chain: 'eip155:1' }))).toBe(true)
    expect(marked(blind('/api/v2/swap/execute-solana-two-step', { chain: 'solana' }), [33, 36])).toBe(true)
    expect(marked(blind('/api/v2/swap/execute-solana-two-step', { chain: 'solana' }), [36])).toBe(false)
    for (const m of ['/ton/sign-transaction', '/solana/sign-message', '/eth/sign-typed-data', '/eth/sign', '/tron/sign-typed-hash']) {
      expect(marked(blind(m))).toBe(false)
    }
  })

  it('leaves a verified transaction and a firmware refusal alone', () => {
    expect(marked(blind('/eth/sign-transaction', { needsBlindSigning: false }))).toBe(false)
    expect(marked(blind('/solana/sign-transaction', { firmwareCannotSign: true }))).toBe(false)
    expect(marked(blind('/eth/sign-transaction', { firmwareCannotSign: true }))).toBe(true)
  })

  it('never says Advanced Mode on a marked card', () => {
    const info = blind('/tron/sign-transaction', { chain: 'tron', requiresAdvancedMode: true, firmwareVersion: '7.17.0',
      tronDecoded: { kind: 'TRC-20 transfer', owner: 'T1', to: 'T2', amount: '1', tokenContract: 'T3' } })
    markUnverifiedTx(info, [33])
    expect(JSON.stringify(assessSigningRisk(info))).not.toContain('Advanced Mode')
  })

  it('shows standard token and NFT calls natively only with the capability', () => {
    const to = `0x${'11'.repeat(20)}`
    const addr = '0'.repeat(24) + '22'.repeat(20)
    const num = (n: number) => n.toString(16).padStart(64, '0')
    const calls = [
      `0xa9059cbb${addr}${num(5)}`, `0x095ea7b3${addr}${num(5)}`, `0xa22cb465${addr}${num(1)}`,
      `0x39509351${addr}${num(5)}`, `0xa457c2d7${addr}${num(5)}`,
      `0x23b872dd${addr}${addr}${num(5)}`, `0x42842e0e${addr}${addr}${num(5)}`,
    ]
    for (const data of calls) {
      expect(firmwareClearSigns(to, data, 1, '7.17.0', '0x0', [33])).toBe(true)
      expect(firmwareClearSigns(to, data, 1, '7.17.0', '0x0')).toBe(false)
      expect(firmwareClearSigns(to, data, 1, '7.17.0', '0x1', [33])).toBe(false)
      expect(firmwareClearSigns(to, `${data}00`, 1, '7.17.0', '0x0', [33])).toBe(false)
    }
    expect(firmwareClearSigns(to, `0xa22cb465${addr}${num(2)}`, 1, '7.17.0', '0x0', [33])).toBe(false)
    expect(firmwareClearSigns(to, `0x23b872dd${addr}${'f'.repeat(64)}${num(5)}`, 1, '7.17.0', '0x0', [33])).toBe(false)
  })
})
