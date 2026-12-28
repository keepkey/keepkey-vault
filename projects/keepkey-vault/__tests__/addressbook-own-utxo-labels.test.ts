/** Own UTXO keys used to be seeded as "LTC (xpub)" four times; untouched old
 *  defaults are renamed by script type on the next sync, user labels are kept. */
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'vault-own-utxo-labels-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
const db = await import('../src/bun/db')

beforeAll(() => db.initDb())
afterAll(() => { db.closeDb(); rmSync(dir, { recursive: true, force: true }) })

const scope = { deviceId: 'dev', walletId: 'w' }

test('an unavailable database reaches interactive readers as a failure', () => {
  expect(db.getAddressBookList({ networkId: 'no-rows' }, { reportFailure: true })).toEqual([])
  db.closeDb()
  try {
    expect(() => db.getAddressBookList({}, { reportFailure: true })).toThrow('Could not read the address book')
    expect(db.getAddressBookList({})).toEqual([])
  } finally {
    db.initDb()
  }
})

const seed = (address: string, label: string, extra = {}) =>
  ({ address, networkId: 'bip122:12a765e31ffd4059bada1e25190f6e98', chainId: 'litecoin', chainFamily: 'utxo', symbol: 'LTC', label, ...extra })

test('recipient lookup distinguishes another KeepKey from a shared Bitcoin address', () => {
  const networkId = 'bip122:000000000019d6689c085ae165831e93'
  const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
  const recipient = { address, networkId, chainId: 'bitcoin', chainFamily: 'utxo', symbol: 'BTC', label: 'My BTC' }
  const keyA = { walletId: 'wallet-A', deviceId: 'A' }
  const keyB = { walletId: 'wallet-B', deviceId: 'B' }
  db.addExternalEntry({ ...recipient, ...keyA })
  expect(db.matchAddressBook(networkId, address, 'utxo', 'A')?.kind).toBe('external')
  db.syncOwnAddressBook(keyB, [recipient])
  expect(db.matchAddressBook(networkId, address, 'utxo', 'A')).toMatchObject({ kind: 'own', deviceId: 'B' })
  expect(db.matchAddressBook('eip155:1', address, 'evm', 'A')).toBeNull()
  db.syncOwnAddressBook({ ...keyA, walletId: 'wallet-A-2' }, [recipient])
  for (const deviceId of ['A', 'B']) {
    expect(db.matchAddressBook(networkId, address, 'utxo', deviceId)).toMatchObject({ deviceId, kind: 'own' })
  }
})

test('old "(xpub)" defaults get the script-type label; renamed entries stay', () => {
  db.syncOwnAddressBook(scope, [seed('Ltub-legacy', 'LTC (xpub)'), seed('Ltub-mine', 'LTC (xpub)')])
  const mine = db.getAddressBookList({ walletId: 'w', kind: 'own' }).find(e => e.address === 'Ltub-mine')!
  db.updateAddressBookEntry(mine.id, 'w', { label: 'Savings' })

  const next = { replacesLabel: 'LTC (xpub)', scriptType: 'p2pkh' }
  db.syncOwnAddressBook(scope, [seed('Ltub-legacy', 'LTC Legacy', next), seed('Ltub-mine', 'LTC Legacy', next)])
  const rows = Object.fromEntries(db.getAddressBookList({ walletId: 'w', kind: 'own' }).map(e => [e.address, e]))
  expect(rows['Ltub-legacy'].label).toBe('LTC Legacy')
  expect(rows['Ltub-legacy'].scriptType).toBe('p2pkh')
  expect(rows['Ltub-mine'].label).toBe('Savings')
})
