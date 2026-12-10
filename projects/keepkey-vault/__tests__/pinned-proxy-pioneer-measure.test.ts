/**
 * A default install has no evm_simulation_rpc_urls, so a pinned proxy is
 * measured through Pioneer's EvmReadRpc, which refuses eth_getStorageAt. This
 * drives measureLiveDeployment for Arbitrum WETH through a fake Pioneer that
 * keeps that allowlist and behaves like a TransparentUpgradeableProxy: a plain
 * implementation() call is forwarded to aeWETH and reverts.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { utils as ethersUtils } from 'ethers'

const ARB_WETH = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
// The slot reader the adapter installs; checked against arb1 on 2026-12-10.
const SLOT_READER = '0x6000355460005260206000f3'
const READ_RPC_METHODS = new Set(['eth_call', 'eth_getCode', 'eth_blockNumber', 'eth_simulateV1'])

let slotWord = ''
let overridesIgnored = false
const code: Record<string, string> = {}
const sent: string[] = []

const pioneer = {
  EvmReadRpc: async ({ method, params }: any) => {
    sent.push(method)
    const fail = (error: string) => ({ data: { success: false, error } })
    if (!READ_RPC_METHODS.has(method)) return fail(`Method not allowed: ${method}`)
    if (method === 'eth_blockNumber') return { data: { success: true, data: '0x100' } }
    if (method === 'eth_getCode') return { data: { success: true, data: code[params[0].toLowerCase()] ?? '0x' } }
    const [{ to, data }, , overrides] = params
    if (!overridesIgnored && overrides?.[to]?.code === SLOT_READER) {
      return { data: { success: true, data: data.toLowerCase() === IMPLEMENTATION_SLOT ? slotWord : `0x${'0'.repeat(64)}` } }
    }
    return fail('execution reverted')
  },
}
mock.module('../src/bun/pioneer', () => ({ getPioneer: async () => pioneer }))
mock.module('../src/bun/db', () => ({ getSetting: () => null }))

const { measureLiveDeployment } = await import('../src/bun/evm-schema-registry')
const { deploymentMismatch } = await import('../src/bun/clearsign-review')
const { findCertifiedEvmSchemaSpec } = await import('../src/bun/evm-certified-schema')

const pin = findCertifiedEvmSchemaSpec(42161, ARB_WETH, '0xd0e30db0')!.deployment!
const pinnedImplementation = pin.find((item) => item.role === 'implementation')!.address
const word = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`
// Stand-in bytecode per address; the pin is compared with these hashes.
const pinWithFakeCode = () => pin.map((item) => ({ ...item, codeHash: ethersUtils.keccak256(code[item.address]) }))

describe('pinned proxy measured through Pioneer (no simulation RPC configured)', () => {
  beforeEach(() => {
    sent.length = 0
    overridesIgnored = false
    slotWord = word(pinnedImplementation)
    code[ARB_WETH] = '0x6001'
    code[pinnedImplementation] = '0x6002'
    code[`0x${'77'.repeat(20)}`] = '0x6003'
  })

  test('the pinned implementation is measured, so the description attaches', async () => {
    const live = await measureLiveDeployment(42161, ARB_WETH)
    expect(live).toEqual([
      { address: ARB_WETH, role: 'contract', codeHash: ethersUtils.keccak256('0x6001') },
      { address: pinnedImplementation, role: 'implementation', codeHash: ethersUtils.keccak256('0x6002') },
    ])
    expect(deploymentMismatch(pinWithFakeCode(), live)).toBeUndefined()
    expect(sent).not.toContain('eth_getStorageAt')
  })

  test('a different implementation in the slot is a change', async () => {
    slotWord = word(`0x${'77'.repeat(20)}`)
    expect(deploymentMismatch(pinWithFakeCode(), await measureLiveDeployment(42161, ARB_WETH)))
      .toBe('the deployed implementation changed since the audit')
  })

  test('a node that ignores the override fails the read, and nothing attaches', async () => {
    overridesIgnored = true
    expect(deploymentMismatch(pinWithFakeCode(), await measureLiveDeployment(42161, ARB_WETH)))
      .toBe('the deployed implementation changed since the audit')
  })
})
