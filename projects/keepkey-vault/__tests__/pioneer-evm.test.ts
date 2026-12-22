import { describe, expect, test } from 'bun:test'

import { pioneerEvmRpc } from '../src/bun/pioneer-evm'

describe('Pioneer EVM adapter', () => {
  test('an older Pioneer without EvmReadRpc fails explicitly, never a direct node', async () => {
    await expect(pioneerEvmRpc({}, 'eip155:1', 'eth_call', [{
      to: '0x23617e59a5925b2a4bf75d73ff6711cd0b29de85',
      input: `0x3593564c${'00'.repeat(32)}`,
    }, 'latest'])).rejects.toThrow('Pioneer does not expose eth_call (server has no EvmReadRpc)')
    await expect(pioneerEvmRpc({}, 'eip155:8453', 'eth_simulateV1', [{}])).rejects.toThrow('server has no EvmReadRpc')
  })

  test('simulation reads go through EvmReadRpc on Pioneer', async () => {
    const sent: any[] = []
    const pioneer = { EvmReadRpc: async (body: any) => { sent.push(body); return { data: { success: true, data: body.method === 'eth_blockNumber' ? '0x10' : ['ok'] } } } }
    const call = [{ to: '0x00dc6100103bc402d490aee3f9a5560cbd91f1d4', input: '0x44bc937b' }, 'latest']
    expect(await pioneerEvmRpc(pioneer, 'eip155:8453', 'eth_blockNumber', [])).toBe('0x10')
    expect(await pioneerEvmRpc(pioneer, 'eip155:8453', 'eth_call', call)).toEqual(['ok'])
    expect(sent.map((b) => b.method)).toEqual(['eth_blockNumber', 'eth_call'])
    expect(sent[1]).toEqual({ networkId: 'eip155:8453', method: 'eth_call', params: call })
    await expect(pioneerEvmRpc({ EvmReadRpc: async () => ({ data: { success: false, error: 'execution reverted' } }) }, 'eip155:8453', 'eth_getCode', ['0x0', 'latest']))
      .rejects.toThrow('Pioneer EvmReadRpc failed: execution reverted')
  })

  test('a storage slot is read with an eth_call that overrides only the code', async () => {
    const sent: any[] = []
    const word = `0x${'0'.repeat(24)}${'8b'.repeat(20)}`
    const pioneer = { EvmReadRpc: async (body: any) => { sent.push(body); return { data: { success: true, data: word } } } }
    const address = '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'
    const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
    expect(await pioneerEvmRpc(pioneer, 'eip155:42161', 'eth_getStorageAt', [address, slot, '0x100'])).toBe(word)
    expect(sent).toEqual([{ networkId: 'eip155:42161', method: 'eth_call',
      params: [{ to: address, data: slot }, '0x100', { [address]: { code: '0x6000355460005260206000f3' } }] }])
    const empty = { EvmReadRpc: async () => ({ data: { success: true, data: '0x' } }) }
    await expect(pioneerEvmRpc(empty, 'eip155:42161', 'eth_getStorageAt', [address, slot, 'latest'])).rejects.toThrow('invalid storage word')
    await expect(pioneerEvmRpc(pioneer, 'eip155:42161', 'eth_getStorageAt', [address, '0x0', 'latest'])).rejects.toThrow('Invalid storage slot')
  })

  test('rejects calls with neither data nor input', async () => {
    await expect(pioneerEvmRpc({}, 'eip155:1', 'eth_call', [{
      to: '0x23617e59a5925b2a4bf75d73ff6711cd0b29de85',
    }, 'latest'])).rejects.toThrow('Invalid EVM call data')
  })
})

 test('gateway gas and bounded diagnostics use the Pioneer node pool', async () => {
   const sent: any[] = []
   const pioneer = { EvmReadRpc: async (body: any) => { sent.push(body); return { data: { success: true, data: '0x5208' } } } }
   for (const method of ['eth_estimateGas', 'eth_feeHistory', 'debug_traceCall']) {
     expect(await pioneerEvmRpc(pioneer, 'eip155:1', method, [])).toBe('0x5208')
   }
   expect(sent.map(body => body.method)).toEqual(['eth_estimateGas', 'eth_feeHistory', 'debug_traceCall'])
   await expect(pioneerEvmRpc({}, 'eip155:1', 'eth_estimateGas', [{}])).rejects.toThrow('server has no EvmReadRpc')
 })
