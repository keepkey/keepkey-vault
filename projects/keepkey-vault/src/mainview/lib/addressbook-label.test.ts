import { expect, test } from "bun:test"
import { addressBookLabel, isAccountPublicKey, isOtherKeepKey } from "./addressbook-label"
import { contactsForFirmware } from "../../shared/addressbook"
import type { AddressBookEntry } from "../../shared/types"

test("only known distinct KeepKeys identify a cross-device recipient", () => {
	const entry: AddressBookEntry = {
		walletId: "local", id: "fixture", deviceId: "key-B", kind: "own", chainId: "bitcoin",
		networkId: "bip122:000000000019d6689c085ae165831e93", address: "fixture", createdAt: 1, updatedAt: 1,
	}
	expect(isOtherKeepKey(entry, "key-A")).toBe(true)
	expect(isOtherKeepKey(entry, "key-B")).toBe(false)
	expect(isOtherKeepKey({ ...entry, kind: "external" }, "key-A")).toBe(false)
	expect(isOtherKeepKey(entry)).toBe(false)
	for (const id of ["", "unknown", "wo:imported"]) {
		expect(isOtherKeepKey(entry, id)).toBe(false)
		expect(isOtherKeepKey({ ...entry, deviceId: id }, "key-A")).toBe(false)
	}
})

test("the directory and certification review use the same Bitcoin-only scope", () => {
	const entries = [{ chainId: "bitcoin" }, { chainId: "ethereum" }, { chainId: "bitcoincash" }]
	expect(contactsForFirmware(entries, true)).toEqual([entries[0]])
	expect(contactsForFirmware(entries, false)).toEqual(entries)
})

test("account public keys stay out of the UTXO recipient picker", () => {
	for (const prefix of ["xpub", "ypub", "zpub", "tpub", "Ltub", "Mtub", "dgub"]) {
		expect(isAccountPublicKey(prefix + "1".repeat(107), "utxo")).toBe(true)
	}
	expect(isAccountPublicKey("Ltub" + "1".repeat(30), "utxo")).toBe(false)
	expect(isAccountPublicKey("t1derived", "utxo")).toBe(false)
	expect(isAccountPublicKey("xpub" + "1".repeat(107), "solana")).toBe(false)
})

const t = (key: string, options?: Record<string, unknown>) => `${options?.ns}:${key}:${options?.symbol}`

test("translates the untouched own-address default at render time", () => {
	expect(addressBookLabel({ kind: "own", label: "My RUNE" }, t)).toBe("addressbook:ownSymbol:RUNE")
})

test("keeps labels the user typed and labels of other entries", () => {
	expect(addressBookLabel({ kind: "own", label: "My savings" }, t)).toBe("My savings")
	expect(addressBookLabel({ kind: "own", label: "Cold storage" }, t)).toBe("Cold storage")
	expect(addressBookLabel({ kind: "own", label: "ETH #0" }, t)).toBe("ETH #0")
	expect(addressBookLabel({ kind: "external", label: "My RUNE" }, t)).toBe("My RUNE")
	expect(addressBookLabel({ kind: "own", label: undefined }, t)).toBeUndefined()
})

test("translates the seeded Zcash transparent-address default", () => {
	expect(addressBookLabel({ kind: "own", label: "My ZEC transparent address" }, t)).toBe("addressbook:ownTransparent:ZEC")
	expect(addressBookLabel({ kind: "external", label: "My ZEC transparent address" }, t)).toBe("My ZEC transparent address")
})

test("translates the seeded Zcash unified-address default (KEEPKEY-180)", () => {
	expect(addressBookLabel({ kind: "own", label: "My ZEC unified address" }, t)).toBe("addressbook:ownUnified:ZEC")
	expect(addressBookLabel({ kind: "external", label: "My ZEC unified address" }, t)).toBe("My ZEC unified address")
	expect(addressBookLabel({ kind: "own", label: "Shielded savings" }, t)).toBe("Shielded savings")
})
