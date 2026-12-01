import type { ChainDef } from '../../shared/chains'

/** What the chain menu's "Copy address" puts on the clipboard, or null to leave it out.
 * A UTXO row can hold an xpub. A Hive row holds the active public key (STM…), which
 * nobody can pay: Hive pays account names, so copy the name or nothing. */
export function copyableAddress(chain: Pick<ChainDef, 'chainFamily'>, rowAddress: string | undefined, hiveAccountName?: string | null): string | null {
	if (chain.chainFamily === 'utxo') return null
	if (chain.chainFamily === 'hive') return hiveAccountName || null
	return rowAddress || null
}
