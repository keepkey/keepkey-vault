import { describe, expect, test, beforeAll } from 'bun:test'
import { getAsset, isAssetMapReady, isKnownAsset } from '../src/shared/assetLookup'
import { isSymbolSquatter } from '../src/shared/symbolSquatter'

// Swap discovery folds BSC tokens to `/erc20:`; the catalog keys them as `/bep20:`.
const BSC_USDT_BEP20 = 'eip155:56/bep20:0x55d398326f99059ff775485246999027b3197955'
const BSC_USDT_ERC20 = 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
const BSC_UNKNOWN_ERC20 = 'eip155:56/erc20:0x000000000000000000000000000000000000dead'

beforeAll(async () => {
  getAsset(BSC_USDT_BEP20) // kicks off the lazy catalog load
  for (let i = 0; i < 200 && !isAssetMapReady(); i++) await new Promise(r => setTimeout(r, 10))
  expect(isAssetMapReady()).toBe(true)
})

describe('BSC tokens in the asset catalog', () => {
  test('a catalogued BSC token is known in both CAIP forms', () => {
    expect(isKnownAsset(BSC_USDT_BEP20)).toBe(true)
    expect(isKnownAsset(BSC_USDT_ERC20)).toBe(true)
  })

  test('real BSC USDT is not flagged as a squatter in the swap picker', () => {
    expect(isSymbolSquatter(BSC_USDT_ERC20, 'BSC-USD', 'Binance Bridged USDT BNB Smart Chain')).toBe(false)
  })

  test('an uncatalogued BSC token wearing BNB is still flagged', () => {
    expect(isKnownAsset(BSC_UNKNOWN_ERC20)).toBe(false)
    expect(isSymbolSquatter(BSC_UNKNOWN_ERC20, 'BNB', 'BNB')).toBe(true)
  })

  test('the alias only applies to BSC', () => {
    expect(isKnownAsset('eip155:1/bep20:0x55d398326f99059ff775485246999027b3197955')).toBe(false)
  })
})

test('checksummed BSC contracts remain catalogued after swap normalization', async () => {
  const { utils } = await import('ethers')
  const { canonicalizeCaip } = await import('../src/shared/swap-discovery')
  const contract = utils.getAddress(BSC_USDT_BEP20.split(':').pop()!)
  const caip = canonicalizeCaip('eip155:56/bep20:' + contract)
  expect(isSymbolSquatter(caip, 'BSC-USD', 'Binance Bridged USDT BNB Smart Chain')).toBe(false)
  expect(isKnownAsset(caip)).toBe(true)
  expect(getAsset(caip)?.symbol).toBe(getAsset(BSC_USDT_BEP20)?.symbol)
})
