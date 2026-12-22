import { describe, expect, test } from 'bun:test'
import { pickerRowSubtitle, stripChainSuffix } from '../src/mainview/lib/picker-row-subtitle'

describe('swap picker row subtitle', () => {
	test('a single-network list drops the chain and a token name that repeats it', () => {
		expect(pickerRowSubtitle({ name: 'Binance Bridged USDT BNB Smart Chain', chainName: 'BNB Smart Chain', kind: 'token', singleChain: true }))
			.toBe('Binance Bridged USDT · token')
		expect(pickerRowSubtitle({ name: 'USD Coin on Base', chainName: 'Base', kind: 'token', singleChain: true })).toBe('USD Coin · token')
		expect(pickerRowSubtitle({ name: 'Tether USD', chainName: 'Ethereum', kind: 'token', singleChain: true })).toBe('Tether USD · token')
	})

	test('a native asset named after its network reads only as native', () => {
		expect(pickerRowSubtitle({ name: 'Base', chainName: 'Base', kind: 'native', singleChain: true })).toBe('native')
		expect(pickerRowSubtitle({ name: 'Ethereum', chainName: 'Ethereum', kind: 'native', singleChain: false })).toBe('Ethereum · native')
	})

	test('a cross-network list keeps the chain on every row', () => {
		expect(pickerRowSubtitle({ name: 'Binance Bridged USDT BNB Smart Chain', chainName: 'BNB Smart Chain', kind: 'token', singleChain: false }))
			.toBe('Binance Bridged USDT BNB Smart Chain · BNB Smart Chain · token')
		expect(pickerRowSubtitle({ name: 'Tether USD', chainName: 'Arbitrum', kind: 'token', singleChain: false })).toBe('Tether USD · Arbitrum · token')
	})

	test('only a trailing chain name is stripped, never the whole name or a middle word', () => {
		expect(stripChainSuffix('Base', 'Base')).toBe('Base')
		expect(stripChainSuffix('Based Token', 'Base')).toBe('Based Token')
		expect(stripChainSuffix('Polygon Bridged USDC (PoS)', 'Polygon')).toBe('Polygon Bridged USDC (PoS)')
		expect(stripChainSuffix('Wrapped Ether ON ARBITRUM', 'Arbitrum')).toBe('Wrapped Ether')
		expect(stripChainSuffix('L2 Standard Bridged DAI (Base)', 'Base')).toBe('L2 Standard Bridged DAI')
		expect(stripChainSuffix('Bridged USDC (Base Network)', 'Base')).toBe('Bridged USDC (Base Network)')
	})
})
