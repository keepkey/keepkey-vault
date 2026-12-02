import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { copyableAddress } from './chain-copy-address'

const STM = 'STM6LLegbAgLAy28EHrffBVuANFWcFgmqRMW13wBmTExqFE9SCkg4'

describe('chain menu "Copy address" (Audit v9 V9-10)', () => {
  test('Hive copies the account name, never the STM public key', () => {
    expect(copyableAddress({ chainFamily: 'hive' }, STM, 'alice')).toBe('alice')
    expect(copyableAddress({ chainFamily: 'hive' }, STM, null)).toBeNull()
    expect(copyableAddress({ chainFamily: 'hive' }, STM)).toBeNull()
  })
  test('UTXO rows (an xpub) copy nothing; address chains copy the full address', () => {
    expect(copyableAddress({ chainFamily: 'utxo' }, 'xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz')).toBeNull()
    const evm = '0x3f5CE5FBFe3E9af3971dD833D26bA9b5C936f0bE'
    expect(copyableAddress({ chainFamily: 'evm' }, evm)).toBe(evm)
    expect(copyableAddress({ chainFamily: 'evm' }, undefined)).toBeNull()
  })
  test('Dashboard uses it and resolves the Hive account name for the menu', () => {
    const dashboard = readFileSync(new URL('../components/Dashboard.tsx', import.meta.url), 'utf8')
    const menu = dashboard.slice(dashboard.indexOf('const chainMenuItems ='), dashboard.indexOf('const openChainMenu ='))
    expect(menu).toContain('copyableAddress(chain, bal?.address')
    expect(dashboard).toContain('"hiveGetAccount"')
  })
  test('the menu offers Receive, which opens the Receive flow to verify the address on the KeepKey (KEEPKEY-234)', () => {
    const dashboard = readFileSync(new URL('../components/Dashboard.tsx', import.meta.url), 'utf8')
    const menu = dashboard.slice(dashboard.indexOf('const chainMenuItems ='), dashboard.indexOf('const openChainMenu ='))
    expect(menu).toContain(`{ key: 'receive', label: uiText("Receive"), onSelect: () => openChainPage(chain, "receive") }`)
    // Offered for every chain, before Copy address, and Copy address stays.
    expect(menu.indexOf("key: 'receive'")).toBeLessThan(menu.indexOf("key: 'copy'"))
  })
})
