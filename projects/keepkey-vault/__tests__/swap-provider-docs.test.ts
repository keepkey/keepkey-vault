import { expect, test } from 'bun:test'
import { DOCS_LINKS, swapProviderDocs } from '../src/shared/docs-links'
import { resolveSwapRoute } from '../src/mainview/components/ProviderBadge'

const guides = [
  ['zeroEx', '0x'], ['oneinch', '1inch'], ['Across', 'across'], ['Balancer', 'balancer'],
  ['Chainflip', 'chainflip'], ['CoW Swap', 'cow-swap'], ['Curve', 'curve'], ['LI.FI', 'lifi'],
  ['Maya', 'maya-protocol'], ['nearIntents', 'near-intents'], ['Relay', 'relay'],
  ['shapeshiftSwap', 'shapeshift'], ['Squid', 'squid'], ['SushiSwap', 'sushi'],
  ['THORChain', 'thorchain'], ['Uniswap', 'uniswap'],
] as const

for (const [provider, section] of guides) {
  test(provider + ' has a fixed guide section for direct and aggregated quotes', () => {
    for (const route of [resolveSwapRoute(undefined, provider), resolveSwapRoute(provider, 'shapeshiftSwap')]) {
      expect(swapProviderDocs(route.primary.key)).toBe(DOCS_LINKS.swap + '#' + section)
    }
  })
}

test('the native vault and NEAR aliases keep the same identity across surfaces', () => {
  expect(resolveSwapRoute('thorchain', 'mayachain').primary.label).toBe('Maya')
  expect(resolveSwapRoute('NEAR Intents', 'near-intents').via).toBeUndefined()
  expect(resolveSwapRoute('unknown', 'nearIntents').primary.key).toBe('near')
  expect(resolveSwapRoute('0x', 'shapeshiftSwap').via?.label).toBe('ShapeShift')
})

test('unknown route names never become external URLs or NEAR claims', () => {
  for (const value of ['linear', 'constructor', 'https://example.invalid', '0x#anything', '']) {
    const { primary } = resolveSwapRoute(value)
    expect(swapProviderDocs(primary.key)).toBe(DOCS_LINKS.swap)
  }
})
