import { describe, expect, test } from 'bun:test'
import bs58 from 'bs58'
import { solanaSignTx } from '@keepkey/hdwallet-keepkey/dist/solana'

describe('pinned hdwallet certified Solana contract', () => {
	test('installed HDWallet encodes a Base58 mint and owner exactly like their 32 bytes', async () => {
		const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
		const wire = async (address: Uint8Array | string) => {
			let frame: Uint8Array | undefined
			const stop = new Error('Fixture stops at serialization')
			const transport = {
				lockDuring: (run: () => Promise<unknown>) => run(),
				call: async (_: number, message: { serializeBinary(): Uint8Array }) => {
					frame = message.serializeBinary()
					throw stop
				},
			} as unknown as Parameters<typeof solanaSignTx>[0]
			try {
				await solanaSignTx(transport, { addressNList: [], rawTx: new Uint8Array([0]),
					tokenInfo: [{ mint: address, symbol: 'FIX', decimals: 6 }], tokenRecipientOwners: [address] })
			} catch (error) {
				if (error !== stop) throw error
			}
			if (!frame) throw new Error('No serialized frame')
			return Buffer.from(frame)
		}
		const bytes = await wire(key)
		expect(bytes.includes(key)).toBe(true)
		expect(await wire(bs58.encode(key))).toEqual(bytes)
	})

	test('keeps schema and certificate mandatory while LUT evidence remains optional', async () => {
		// This source-contract test guards the parent gitlink itself. A Vault-only
		// policy test cannot detect an older hdwallet pin silently dropping the
		// certified envelope before the protobuf message reaches firmware.
		const [coreSolana, keepkeySolana] = await Promise.all([
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-core/src/solana.ts', import.meta.url)).text(),
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-keepkey/src/solana.ts', import.meta.url)).text(),
		])

		expect(coreSolana).toMatch(/lutProof\?:/)
		expect(coreSolana).toMatch(/schema\?:/)
		expect(coreSolana).toMatch(/certificate\?:/)
		expect(keepkeySolana).toContain('if (msg.lutProof)')
		expect(keepkeySolana).toMatch(/encodeLengthDelimited\(5, (?:toSolanaPubkey\(account, "lut account"\)|accountBytes)\)/)
		expect(keepkeySolana).toMatch(/encodeLengthDelimited\(6, (?:toBytes\(msg\.lutProof\.signature\)|lutSignature)\)/)
		expect(keepkeySolana).toContain('encodeVarintField(7, msg.lutProof.signerKeyId)')
		expect(keepkeySolana).toContain('encodeLengthDelimited(13, certificate)')
		expect(keepkeySolana).not.toContain('msg.swapMetadata')
	})

	test('forwards certified token identities, including their delegate signature', async () => {
		// Certified TOKEN_AMOUNT display depends on SolanaSignTx.token_info (4)
		// carrying SolanaTokenInfo.signature (4) and signer_key_id (5). A pin
		// that dropped either would silently fall back to raw amounts.
		const [coreSolana, keepkeySolana] = await Promise.all([
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-core/src/solana.ts', import.meta.url)).text(),
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-keepkey/src/solana.ts', import.meta.url)).text(),
		])
		expect(coreSolana).toMatch(/tokenInfo\?: SolanaTokenInfo\[\]/)
		expect(coreSolana).toMatch(/signature\?: Uint8Array \| string/)
		expect(coreSolana).toMatch(/signerKeyId\?: number/)
		expect(keepkeySolana).toContain('extraFields.push(encodeLengthDelimited(4, encodeSolanaTokenInfo(tokenInfo)))')
		expect(keepkeySolana).toContain('fields.push(encodeLengthDelimited(4, signature))')
		expect(keepkeySolana).toContain('fields.push(encodeVarintField(5, info.signerKeyId))')
	})

	test('forwards host-resolved lookup accounts (7.17) in field 5 with no LUT signature', async () => {
		// Desktop sends lutAccounts to 7.17+; a pin without them would drop the
		// list and the device would show the swap undecoded.
		const [coreSolana, keepkeySolana] = await Promise.all([
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-core/src/solana.ts', import.meta.url)).text(),
			Bun.file(new URL('../../../modules/hdwallet/packages/hdwallet-keepkey/src/solana.ts', import.meta.url)).text(),
		])
		expect(coreSolana).toMatch(/lutAccounts\?: Array<Uint8Array \| string>/)
		expect(keepkeySolana).toContain('if (msg.lutAccounts)')
		expect(keepkeySolana).toMatch(/for \(const account of msg\.lutAccounts\) \{\s*extraFields\.push\(encodeLengthDelimited\(5, toSolanaPubkey\(account, "lut account"\)\)\)/)
	})
})
