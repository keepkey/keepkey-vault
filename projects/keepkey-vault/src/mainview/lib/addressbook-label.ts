import type { AddressBookEntry } from "../../shared/types"

// Loose on purpose: react-i18next's TFunction is generic per namespace and overloaded.
type Translate = (...args: any[]) => unknown

/** The backend seeds own entries with the English default `My <SYMBOL>` and stores
 *  it (bun/index.ts, syncOwnAddressBook). Translate that untouched default when it is
 *  shown; any label the user typed is returned as is. */
const DEFAULT_OWN_LABEL = /^My ([A-Z0-9]+)$/

const DEFAULT_TRANSPARENT_LABEL = /^My ([A-Z0-9]+) transparent address$/

const DEFAULT_UNIFIED_LABEL = /^My ([A-Z0-9]+) unified address$/

/** UTXO account keys can be in the local directory. Only payment addresses
 *  (including derived Zcash t-addresses) belong in the Send picker. */
export function isAccountPublicKey(address: string, chainFamily?: string): boolean {
	// A short Litecoin or Dogecoin address can start with the same letters.
	return chainFamily === 'utxo' && (/^[xyz]pub/i.test(address)
		|| (address.length >= 100 && /^(?:[tuv]pub|[lm]tub|dgub|drkp|drks)/i.test(address)))
}

/** An external row records where it was saved. A watch-only import (wo:)
 *  references public data, without identifying a physical KeepKey. */
export function isOtherKeepKey(entry: AddressBookEntry, senderDeviceId?: string): boolean {
	const known = (id?: string) => !!id && id !== 'unknown' && !id.startsWith('wo:')
	return entry.kind === 'own' && !entry.vault && known(senderDeviceId)
		&& known(entry.deviceId) && senderDeviceId !== entry.deviceId
}

export function addressBookLabel(entry: Pick<AddressBookEntry, "kind" | "label">, t: Translate): string | undefined {
	const label = entry.label || undefined
	const transparent = entry.kind === "own" && label ? DEFAULT_TRANSPARENT_LABEL.exec(label) : null
	if (transparent) return String(t("ownTransparent", { ns: "addressbook", symbol: transparent[1] }))
	const unified = entry.kind === "own" && label ? DEFAULT_UNIFIED_LABEL.exec(label) : null
	if (unified) return String(t("ownUnified", { ns: "addressbook", symbol: unified[1] }))
	const match = entry.kind === "own" && label ? DEFAULT_OWN_LABEL.exec(label) : null
	return match ? String(t("ownSymbol", { ns: "addressbook", symbol: match[1] })) : label
}

/** External entries record which device saved them. Searching for a device
 *  should only match the addresses that actually belong to it. */
export function matchesAddressBookSearch(entry: AddressBookEntry, query: string, t: Translate): boolean {
	return !query || !!addressBookLabel(entry, t)?.toLowerCase().includes(query)
		|| !!entry.ensName?.toLowerCase().includes(query)
		|| (entry.kind === "own" && !!entry.deviceLabel?.toLowerCase().includes(query))
		|| entry.address.toLowerCase().includes(query)
}
