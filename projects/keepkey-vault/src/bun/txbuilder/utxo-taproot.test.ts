import { describe, expect, it } from 'bun:test'
import { buildUtxoTx, filterPositiveValueUtxos } from './utxo'

const BITCOIN = {
	id: 'bitcoin',
	coin: 'Bitcoin',
	symbol: 'BTC',
	networkId: 'bip122:000000000019d6689c085ae165831e93',
	decimals: 8,
	scriptType: 'p2wpkh',
} as any

// BIP86 account 0. The xpub carries ordinary BIP32 version bytes, so the path
// is the only thing that says "Taproot".
const TAPROOT_ACCOUNT_PATH = [0x80000000 + 86, 0x80000000, 0x80000000]
const TAPROOT_XPUB = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
const TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'

function pioneerWith(utxos: any[], tokens?: any[]) {
	return {
		ListUnspent: async () => ({ data: utxos }),
		GetFeeRateByNetwork: async () => ({ data: { slow: 1, average: 2, fast: 5 } }),
		GetPubkeyInfo: async () => ({ data: tokens ? { tokens } : [] }),
	}
}

// A factory, not a constant: the builder tags UTXOs with scriptType and
// _sourceAccountPath in place, so a shared object leaks state between tests.
const taprootUtxo = () => ({
	txid: 'c00b24b617db136acba4d831e31727319e6917123934f9f8b5253c7f0e89a5b6',
	vout: 0,
	value: '500000',
	confirmations: 12,
	address: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
	path: "m/86'/0'/0'/0/0",
	hex: '00',
})

describe('Taproot transaction building', () => {
	it('never selects zero-satoshi protocol outputs as ordinary UTXOs', () => {
		const ddCarrier = { txid: 'dd', vout: 0, value: '0', scriptType: 'p2tr' }
		const feeCoin = { txid: 'dgb', vout: 1, value: '10000000', scriptType: 'p2wpkh' }
		expect(filterPositiveValueUtxos([ddCarrier, feeCoin])).toEqual([feeCoin])
	})

	it('spends P2TR inputs and returns change to the BIP86 account', async () => {
		const tx = await buildUtxoTx(pioneerWith([taprootUtxo()]), BITCOIN, {
			to: TO,
			amount: '0.001',
			xpub: TAPROOT_XPUB,
			accountPath: TAPROOT_ACCOUNT_PATH,
			scriptTypeOverride: 'p2tr',
		})

		expect(tx.inputs).toHaveLength(1)
		expect(tx.inputs[0].scriptType).toBe('p2tr')
		expect(tx.inputs[0].addressNList).toEqual([...TAPROOT_ACCOUNT_PATH, 0, 0])

		// Change must stay on m/86'. Firmware only treats an output as change when
		// its path matches the inputs up to the account (signing.c
		// check_change_bip32_path), and it excludes purpose 86 from the
		// cross-account mixed-mode allowance — so a p2pkh change path here would
		// be shown to the user as an ordinary recipient instead of suppressed.
		const change = tx.outputs.find((o: any) => o.isChange)
		expect(change).toBeDefined()
		expect(change.scriptType).toBe('p2tr')
		expect(change.addressNList.slice(0, 3)).toEqual(TAPROOT_ACCOUNT_PATH)
		expect(change.addressNList[3]).toBe(1)
	})

	it('derives Taproot from the account path when no override is passed', async () => {
		// The regression guard: BIP86 reuses `xpub` version bytes, so resolving
		// scriptType from the prefix alone yields p2pkh and builds m/44' change.
		const tx = await buildUtxoTx(pioneerWith([taprootUtxo()]), BITCOIN, {
			to: TO,
			amount: '0.001',
			xpub: TAPROOT_XPUB,
			accountPath: TAPROOT_ACCOUNT_PATH,
		})

		const change = tx.outputs.find((o: any) => o.isChange)
		expect(change.scriptType).toBe('p2tr')
		expect(change.addressNList[0]).toBe(0x80000000 + 86)
	})

	it('leaves non-Taproot accounts on their own purpose', async () => {
		const tx = await buildUtxoTx(pioneerWith([{
			...taprootUtxo(),
			address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
			path: "m/84'/0'/0'/0/0",
		}]), BITCOIN, {
			to: TO,
			amount: '0.001',
			xpub: 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs',
			accountPath: [0x80000000 + 84, 0x80000000, 0x80000000],
		})

		expect(tx.inputs[0].scriptType).toBe('p2wpkh')
		const change = tx.outputs.find((o: any) => o.isChange)
		expect(change.scriptType).toBe('p2wpkh')
		expect(change.addressNList[0]).toBe(0x80000000 + 84)
	})
})

describe('Litecoin extended-key script types', () => {
	const litecoin = { ...BITCOIN, id: 'litecoin', coin: 'Litecoin', symbol: 'LTC', networkId: 'bip122:12a765e31ffd4059bada1e25190f6e98' }
	for (const [prefix, scriptType, purpose] of [['Ltub', 'p2pkh', 44], ['Mtub', 'p2sh-p2wpkh', 49], ['zpub', 'p2wpkh', 84]] as const) {
		it(`${prefix} preserves ${scriptType} inputs and change without a caller override`, async () => {
			const tx = await buildUtxoTx(pioneerWith([{ ...taprootUtxo(), path: `m/${purpose}'/2'/0'/0/0` }]), litecoin, {
				to: TO, amount: '0.001', xpub: `${prefix}-public-key-fixture`,
			})
			expect(tx.inputs[0].scriptType).toBe(scriptType)
			expect(tx.inputs[0].addressNList.slice(0, 3)).toEqual([0x80000000 + purpose, 0x80000002, 0x80000000])
			const change = tx.outputs.find((output: any) => output.isChange)
			expect(change.scriptType).toBe(scriptType)
			expect(change.addressNList.slice(0, 3)).toEqual([0x80000000 + purpose, 0x80000002, 0x80000000])
		})
	}
	it('preserves explicit historical account paths and script overrides above prefix inference', async () => {
		const accountPath = [0x8000002c, 0x80000002, 0x80000003]
		const tx = await buildUtxoTx(pioneerWith([{ ...taprootUtxo(), path: "m/44'/2'/0'/0/0" }]), litecoin, {
			to: TO, amount: '0.001', xpub: 'zpub-historical-public-fixture', accountPath, scriptTypeOverride: 'p2wpkh',
		})
		const change = tx.outputs.find((output: any) => output.isChange)
		expect(change.scriptType).toBe('p2wpkh')
		expect(change.addressNList.slice(0, 3)).toEqual(accountPath)
		expect(tx.inputs[0].addressNList.slice(0, 3)).toEqual(accountPath)
	})
})

// Audit v6 H8: paths and change indexes from the balance server must not overflow or wrap a BIP-32 element.
describe('balance-server paths out of range', () => {
	const build = (pioneer: any) => buildUtxoTx(pioneer, BITCOIN, {
		to: TO, amount: '0.001', xpub: TAPROOT_XPUB, scriptTypeOverride: 'p2tr',
	})

	it('refuses an input path that would wrap, instead of signing for another key', async () => {
		for (const path of ["m/86'/0'/0'/0/4294967296", "m/86'/0'/0'/0/2147483648", "m/86'/0'/0'/0/x"]) {
			await expect(build(pioneerWith([{ ...taprootUtxo(), path }]))).rejects.toThrow('Unreadable derivation path')
		}
	})

	it('refuses a change index of 2^31, which would be a hardened element', async () => {
		const tokens = [{ name: 'a', path: "m/86'/0'/0'/1/2147483647", transfers: 1 }]
		await expect(build(pioneerWith([taprootUtxo()], tokens))).rejects.toThrow('Change index 2147483648 is out of range')
	})

	it('ignores a reported change index that is not a real address and keeps a valid change path', async () => {
		const tokens = [
			{ name: 'a', path: "m/86'/0'/0'/1/4", transfers: 1 },
			{ name: 'b', path: "m/86'/0'/0'/1/4294967295", transfers: 1 },
			{ name: 'c', path: "m/86'/0'/0'/1/7'", transfers: 1 },
		]
		const tx = await build(pioneerWith([taprootUtxo()], tokens))
		const change = tx.outputs.find((o: any) => o.isChange)
		expect(change.addressNList).toEqual([0x80000000 + 86, 0x80000000, 0x80000000, 1, 5])
	})
})

// Audit v9 V9-11: coinselect sizes its change output as 34 bytes (P2PKH), but a
// BIP86 account's change is P2TR (43 vB), so the fee ran 9 vB short of the rate.
describe('Taproot change is sized as P2TR', () => {
	it('pays the full rate for a 1-in P2TR, P2WPKH recipient + P2TR change tx (142 vB)', async () => {
		const tx = await buildUtxoTx(pioneerWith([taprootUtxo()]), BITCOIN, {
			to: TO,
			amount: '0.001',
			xpub: TAPROOT_XPUB,
			accountPath: TAPROOT_ACCOUNT_PATH,
			scriptTypeOverride: 'p2tr',
			satPerVByte: 10,
		})
		expect(tx.outputs.find((o: any) => o.isChange)?.scriptType).toBe('p2tr')
		expect(tx.fee).toBe(String(1420 / 1e8))
	})
})
