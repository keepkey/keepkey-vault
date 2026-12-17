import { describe, expect, test } from 'bun:test'
import { assetHeaderFiat } from '../src/mainview/lib/asset-header-fiat'

describe('asset page header fiat', () => {
	test('0 BNB with $0.42 of tokens: no native value, the $0.42 is labelled as the total', () => {
		expect(assetHeaderFiat({ nativeBalanceUsd: 0, chainTotalUsd: 0.42, tokensUsd: 0.42 })).toEqual({ nativeUsd: null, totalUsd: 0.42 })
	})
	test('native only: one figure, next to the native amount', () => {
		expect(assetHeaderFiat({ nativeBalanceUsd: 12.5, chainTotalUsd: 12.5, tokensUsd: 0 })).toEqual({ nativeUsd: 12.5, totalUsd: null })
		expect(assetHeaderFiat({ chainTotalUsd: 12.5, tokensUsd: 0 })).toEqual({ nativeUsd: 12.5, totalUsd: null })
	})
	test('native and tokens: both, the total labelled', () => {
		expect(assetHeaderFiat({ nativeBalanceUsd: 10, chainTotalUsd: 15.2, tokensUsd: 5.2 })).toEqual({ nativeUsd: 10, totalUsd: 15.2 })
	})
	test('without a native figure and with tokens, the total is never passed off as native', () => {
		expect(assetHeaderFiat({ chainTotalUsd: 15.2, tokensUsd: 5.2 })).toEqual({ nativeUsd: null, totalUsd: 15.2 })
	})
})
