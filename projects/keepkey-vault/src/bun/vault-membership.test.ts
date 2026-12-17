import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { requireVaultAsset } from '../shared/vault-asset-account'
import { BASE_ETH_CAIP, BASE_NETWORK, safeVaultIdentity } from '../shared/vault-identity'
import type { VaultWalletKey } from '../shared/vault-wallet-links'

// Execute the production RPC helpers with synthetic sessions, without loading
// index.ts's windows, USB, persistence or network startup.
const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
function production<T>(name: string, context: Record<string, unknown>): T {
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!
  const compiled = ts.transpile(fn.getText(ast), { target: ts.ScriptTarget.ES2020 })
  return Function(...Object.keys(context), `${compiled}; return ${name}`)(...Object.values(context)) as T
}
const owner = '0x' + '1'.repeat(40), other = '0x' + '2'.repeat(40)

function handler(name: string, context: Record<string, unknown>) {
  let value: ts.Expression | undefined
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === name && ts.isArrowFunction(node.initializer)) value = node.initializer
    if (!value) ts.forEachChild(node, visit)
  }
  visit(ast)
  const compiled = ts.transpile('const handler = ' + value!.getText(ast), { target: ts.ScriptTarget.ES2020 })
  return Function(...Object.keys(context), compiled + '; return handler')(...Object.values(context))
}

test('address book returns contacts and directory vaults without accessing a pending emulator', async () => {
  const contact = { kind: 'external', address: other, networkId: BASE_NETWORK, label: 'Saved' }
  const vault = { kind: 'external', address: owner, networkId: BASE_NETWORK, label: 'Shared', vault: { id: 'shared' } }
  let liveRequests = 0
  const rpc = handler('listAddressBook', {
    engine: { getDeviceState: () => ({ state: 'ready', isEmulator: true }), isPassphraseWallet: false },
    seedOwnFromCache: () => {}, getDeviceLabelMap: () => ({}), isBitcoinOnlyVariant: () => false,
    getAddressBookList: ({ kind }: any) => kind === 'own' ? [] : [contact, { ...contact, address: owner }],
    multisigFeature: { enabled: true }, getDb: () => true, syncBitcoinVaultBook: () => {},
    vaultAddressEntries: (_id: string, every: boolean) => every ? [vault] : [],
    listRegisteredVaults: async () => { liveRequests++; throw new Error('Pending prompt') },
  })
  expect((await rpc({})).map((row: any) => row.label)).toEqual(['Saved', 'Shared'])
  expect(liveRequests).toBe(0)
})

test('Safe browsing can reuse the current owner, never the authorization check or an old session', async () => {
  let valid = true, fresh = 0, saved = 0
  const rpc = handler('safeList', {
    localSafeSession: () => valid ? { key: 'current' } : null,
    safeSessionKey: () => 'current',
    safeMultisig: {
      listSaved: ({ key }: any) => { saved++; return { session: key, accounts: ['shared'] } },
      list: async () => { fresh++; throw new Error('Device busy') },
    },
    getEvmSimulationEndpoint: () => 'eip155:8453',
    cachedPioneerEvmReadSupport: () => undefined,
    getPioneer: () => { throw new Error('Must not initialize Pioneer') },
  })
  expect((await rpc({ saved: true })).accounts).toEqual(['shared'])
  expect(fresh).toBe(0)
  await expect(rpc()).rejects.toThrow('Device busy')
  valid = false
  await expect(rpc({ saved: true })).rejects.toThrow('Device busy')
  expect(saved).toBe(1)
  expect(fresh).toBe(2)
})

test('active vault keys exclude stale managers and disconnected or locked wallets', () => {
  let state = 'ready', liveSeed = owner, stamp = other
  const engine = { wallet: {}, getDeviceState: () => ({ state }), get sessionSeedForDisplay() { return liveSeed } }
  const keys = () => production<() => VaultWalletKey[]>('activeVaultWalletKeys', {
    engine, managersSeedOwner: stamp,
    evmAddresses: { toAddressSet: () => ({ addresses: [{ address: other }] }) },
    btcAccounts: { toAccountSet: () => ({ accounts: [{ xpubs: [{ xpub: 'current-account-xpub' }] }] }) },
  })()
  expect(keys()).toEqual([{ family: 'evm', address: owner, xpub: '' }])
  stamp = owner
  expect(keys().map(k => k.address || k.xpub)).toEqual([owner, other, 'current-account-xpub'])
  liveSeed = '0x' + '3'.repeat(40)
  expect(keys()).toEqual([{ family: 'evm', address: liveSeed, xpub: '' }])
  for (state of ['disconnected', 'needs_pin', 'needs_passphrase']) expect(keys()).toEqual([])
})

test('vaultAccountGet refuses non-cosigners before RPC and retires membership lost during a read', async () => {
  const account = { address: '0x' + '4'.repeat(40), name: 'Shared', owners: [owner, other], threshold: 2,
    nonce: '0', deployed: true, safeVersion: '1.5.0' as const }
  const vault = safeVaultIdentity(account, false)
  const request = { vaultId: vault.id, networkId: BASE_NETWORK, assetCaip: BASE_ETH_CAIP }
  let allowed = false, reads = 0
  const handler = production<(input: typeof request) => Promise<unknown>>('readVaultAssetAccount', {
    activitySessionEpoch: 1, watchOnlyViewBtcOnly: false, isBitcoinOnlyVariant: () => false,
    engine: { getDeviceState: () => ({ firmwareVariant: 'multi' }) }, requireVaultAsset,
    walletRegisteredVaults: () => allowed ? [vault] : [],
    readConfiguredSafeRpc: () => { throw new Error('Network forbidden') },
    inspectBaseSafe: async () => { reads++; allowed = false; return account },
  })
  await expect(handler(request)).rejects.toThrow('no longer registered')
  expect(reads).toBe(0)
  allowed = true
  await expect(handler(request)).rejects.toThrow('no longer registered')
  expect(reads).toBe(1)
})
