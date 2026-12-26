/**
 * chain-scan pure-helper tests — the family-aware derivation + parsing the
 * per-chain Audit walkthrough relies on. Uses synthetic owner rows without a database or device.
 *
 * Run: bun test __tests__/chain-scan.test.ts
 */
import { auditUtxoAccount, trackUtxoKeys } from '../src/bun/audit-utxo'
import { describe, test, expect } from 'bun:test'
import {
  chainLevelPath, deriveAddressParams, extractAddress, parseNativeScanResult, parseEvmScanResult, utxoAccountScriptPaths,
  explorerAddressUrl, pathToBip32, parseBip32Path, chainSupportsDeepScan, chainSupportsLevelScan,
} from '../src/bun/chain-scan'
import { EVM_KNOWN_SCHEMES } from '../src/shared/evm-paths'
import { auditTrackLevel, bitcoinAuditMatchesPortfolio, bitcoinAuditParent } from '../src/shared/audit-recovery'
import type { AuditDerivedAddress, BtcAccountSet, ChainBalance } from '../src/shared/types'
import type { ChainDef } from '../src/shared/chains'

// Minimal ChainDef fixtures (only the fields the helpers read).
const ETH = { id: 'ethereum', symbol: 'ETH', coin: 'Ethereum', chainFamily: 'evm', rpcMethod: 'ethGetAddress', networkId: 'eip155:1', defaultPath: [0x8000002C, 0x8000003C, 0x80000000, 0, 0], explorerAddressUrl: 'https://etherscan.io/address/{{address}}' } as ChainDef
const ATOM = { id: 'cosmos', symbol: 'ATOM', coin: 'Cosmos', chainFamily: 'cosmos', rpcMethod: 'cosmosGetAddress', networkId: 'cosmos:cosmoshub-4', defaultPath: [0x8000002C, 0x80000076, 0x80000000, 0, 0] } as ChainDef
const XRP = { id: 'ripple', symbol: 'XRP', coin: 'Ripple', chainFamily: 'xrp', rpcMethod: 'xrpGetAddress', networkId: 'ripple:0', defaultPath: [0x8000002C, 0x80000090, 0x80000000, 0, 0] } as ChainDef
const TON = { id: 'ton', symbol: 'TON', coin: 'Ton', chainFamily: 'ton', rpcMethod: 'tonGetAddress', networkId: 'ton:0', defaultPath: [0x8000002C, 0x8000025F, 0x80000000] } as ChainDef
const BTC = { id: 'bitcoin', symbol: 'BTC', coin: 'Bitcoin', chainFamily: 'utxo', rpcMethod: 'btcGetAddress', networkId: 'bip122:x', defaultPath: [0x80000054, 0x80000000, 0x80000000, 0, 0], scriptType: 'p2wpkh' } as ChainDef
const ZEC_SHIELDED = { id: 'zcash-shielded', symbol: 'ZEC', coin: 'Zcash', chainFamily: 'zcash-shielded', rpcMethod: 'zcashGetOrchardFvk', networkId: 'x', defaultPath: [] } as ChainDef
const HIVE = { id: 'hive', symbol: 'HIVE', coin: 'Hive', chainFamily: 'hive', rpcMethod: 'hiveGetPublicKey', networkId: 'x', defaultPath: [0x8000002C, 0x800004FB, 0x80000000, 0, 0] } as ChainDef

describe('Bitcoin Audit account tracking', () => {
  const pathStr = "m/84'/0'/1'"
  const branch = { xpub: 'synthetic-owner', scriptType: 'p2wpkh' as const, pathStr, balance: '0.00001234' }
  const address: AuditDerivedAddress = { address: 'synthetic-address', symbol: 'BTC', native: branch.balance,
    pathStr: pathStr + '/0/1', addressNList: parseBip32Path(pathStr + '/0/1')!, scriptType: branch.scriptType,
    hasBalance: true, explorerUrl: null }
  const account: AuditDerivedAddress = { address: '', symbol: 'BTC', native: branch.balance,
    level: 1, xpubs: [branch], pathStr: 'Account #1 combined total', hasBalance: true, explorerUrl: null }

  test('the custom address links only to the already scanned and funded account branch', () => {
    expect(bitcoinAuditParent(address, [account])).toBe(account)
    expect(bitcoinAuditParent(address, [])).toBeUndefined()
    expect(bitcoinAuditParent(address, [{ ...account, balanceError: true }])).toBeUndefined()
    expect(bitcoinAuditParent(address, [{ ...account, level: 0 }])).toBeUndefined()
    expect(bitcoinAuditParent(address, [{ ...account, xpubs: [{ ...branch, balance: '0' }] }])).toBeUndefined()
    expect(bitcoinAuditParent({ ...address, scriptType: 'p2pkh' }, [account])).toBeUndefined()
    for (const path of ["m/84'/0'/1'/0/20", "m/84'/0'/1'/2/1", "m/84'/0'/9999999'/0/1", "m/84'/2'/1'/0/1"]) {
      expect(bitcoinAuditParent({ ...address, pathStr: path, addressNList: parseBip32Path(path)! }, [account])).toBeUndefined()
    }
  })

  test('a refresh must confirm the correct account keys and their balances', () => {
    const xpub = { ...branch, purpose: 84, path: parseBip32Path(pathStr)!, xpubPrefix: 'zpub' as const, balanceUsd: 0 }
    const set: BtcAccountSet = { accounts: [{ accountIndex: 1, xpubs: [xpub], totalBalanceUsd: 0 }],
      totalBalance: branch.balance, totalBalanceUsd: 0 }
    const row: ChainBalance = { chainId: 'bitcoin', symbol: 'BTC', balance: branch.balance, balanceUsd: 0, address: '', syncState: 'confirmed' }
    expect(bitcoinAuditMatchesPortfolio(account, row, set)).toBe(true)
    // A successful RPC with a zero Dashboard total is still a failed recovery.
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, balance: '0' }, set)).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, balance: '' }, set)).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, row, { ...set, totalBalance: '0' })).toBe(false)
    const other = { ...set.accounts[0], accountIndex: 0, xpubs: [{ ...xpub, xpub: 'first', balance: '1' }] }
    const combined = { ...set, accounts: [other, ...set.accounts], totalBalance: '1.00001234' }
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, balance: '1.00001234' }, combined)).toBe(true)
    expect(bitcoinAuditMatchesPortfolio(account, row, combined)).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, balance: '0' }, { ...set, totalBalance: '0' })).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, row, { ...set, restoreIncomplete: true })).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, syncState: 'stale' }, set)).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, { ...row, txPending: true }, set)).toBe(false)
    expect(bitcoinAuditMatchesPortfolio(account, row, { ...set, accounts: [] })).toBe(false)
    for (const mismatch of [{ balance: '0' }, { xpub: 'other' }, { scriptType: 'p2pkh' }]) {
      expect(bitcoinAuditMatchesPortfolio({ ...account, xpubs: [{ ...branch, ...mismatch }] }, row, set)).toBe(false)
    }
  })
})

describe('Litecoin address-level Audit recovery', () => {
  const chain = { chainId: 'litecoin', family: 'utxo' as const }
  const H = 0x80000000
  const cases = [
    { path: "m/84'/2'/0'/0/0", scriptType: 'p2wpkh' },
    { path: "m/44'/2'/0'/0/1", scriptType: 'p2pkh' },
    { path: "m/44'/2'/0'/0/4", scriptType: 'p2pkh' },
  ]

  test('all reported paths belong to trackable account 0, not custom unsupported accounts', () => {
    for (const c of cases) {
      const find = { addressNList: parseBip32Path(c.path)!, scriptType: c.scriptType }
      const level = auditTrackLevel(chain, find, false)
      expect(level).toBe(0)
      // The same account operation used by Track includes this exact branch.
      expect(utxoAccountScriptPaths({ ...BTC, id: 'litecoin', defaultPath: [H + 84, H + 2, H, 0, 0] }, level!))
        .toContainEqual({ scriptType: c.scriptType, path: find.addressNList.slice(0, 3) })
    }
  })

  test('the hardened account, not the receive/change index, is tracked', () => {
    expect(auditTrackLevel(chain, { addressNList: [H + 49, H + 2, H + 3, 1, 42], scriptType: 'p2sh-p2wpkh' }, false)).toBe(3)
    expect(auditTrackLevel(chain, { addressNList: [H + 44, H + 2, H + 1, 0, 4], scriptType: 'p2wpkh' }, false)).toBe(1)
  })

  test('never persists a passphrase wallet through the standard-wallet cache', () => {
    for (const c of cases) expect(auditTrackLevel(chain, { addressNList: parseBip32Path(c.path)!, scriptType: c.scriptType }, true)).toBeNull()
    expect(auditTrackLevel(chain, { level: 0 }, true)).toBeNull()
  })

  test('unsupported path/script combinations retain the support handoff', () => {
    for (const path of [[H + 44, H, H, 0, 4], [H + 44, H + 2, 0, 0, 4], [H + 44, H + 2, H, 2, 4], [H + 44, H + 2, H, 0, H], [H + 44, H + 2, H, 0, 4, 0], [H + 44, H + 2, H, 0, NaN]]) {
      expect(auditTrackLevel(chain, { addressNList: path, scriptType: 'p2pkh' }, false)).toBeNull()
    }
    expect(auditTrackLevel(chain, { addressNList: [H + 84, H + 2, H, 0, 4], scriptType: 'p2pkh' }, false)).toBeNull()
    expect(auditTrackLevel(chain, { addressNList: [H + 84, H + 2, H, 0, 4] }, false)).toBeNull()
  })

  test('existing account scans retain their tracking behavior', () => {
    expect(auditTrackLevel(chain, { level: 2 }, false)).toBe(2)
    expect(auditTrackLevel({ chainId: 'bitcoin', family: 'utxo' }, { level: 2 }, true)).toBe(2)
    expect(auditTrackLevel({ chainId: 'ethereum', family: 'evm' }, { level: 2 }, true)).toBe(2)
    expect(auditTrackLevel({ chainId: 'cosmos', family: 'cosmos' }, { level: 2 }, false)).toBeNull()
  })
})

describe('chainLevelPath — family-aware', () => {
  test('EVM uses evmAddressPath — the shared EVM key at index [2] (matches addEvmAddressIndex)', () => {
    expect(chainLevelPath(ETH, 5)).toEqual([0x8000002C, 0x8000003C, 0x80000000 + 5, 0, 0])
  })
  test('non-EVM bumps the BIP44 account element [2]', () => {
    expect(chainLevelPath(ATOM, 3)).toEqual([0x8000002C, 0x80000076, 0x80000000 + 3, 0, 0])
  })
  test('account bump is hardened (0x80000000 + N)', () => {
    expect(chainLevelPath(ATOM, 3)[2]).toBe(0x80000000 + 3)
    expect(chainLevelPath(BTC, 2)[2]).toBe(0x80000000 + 2)
  })
  test('level 0 returns the default path', () => {
    expect(chainLevelPath(ATOM, 0)).toEqual(ATOM.defaultPath)
    expect(chainLevelPath(ETH, 0)).toEqual(ETH.defaultPath)
  })
})

describe('deriveAddressParams — method + quirks', () => {
  test('XRP uses rippleGetAddress, not the schema rpcMethod', () => {
    expect(deriveAddressParams(XRP, XRP.defaultPath).method).toBe('rippleGetAddress')
  })
  test('other chains use rpcMethod verbatim', () => {
    expect(deriveAddressParams(ETH, ETH.defaultPath).method).toBe('ethGetAddress')
    expect(deriveAddressParams(ATOM, ATOM.defaultPath).method).toBe('cosmosGetAddress')
  })
  test('BTC includes scriptType', () => {
    expect(deriveAddressParams(BTC, BTC.defaultPath).params.scriptType).toBe('p2wpkh')
  })
  test('TON sets bounceable=false', () => {
    expect(deriveAddressParams(TON, TON.defaultPath).params.bounceable).toBe(false)
  })
  test('non-BTC has no scriptType', () => {
    expect(deriveAddressParams(ETH, ETH.defaultPath).params.scriptType).toBeUndefined()
  })
})

describe('extractAddress', () => {
  test('handles string, .address, .publicKey', () => {
    expect(extractAddress('addr1')).toBe('addr1')
    expect(extractAddress({ address: 'addr2' })).toBe('addr2')
    expect(extractAddress({ publicKey: 'pk3' })).toBe('pk3')
    expect(extractAddress(null)).toBe('')
  })
})

describe('parseNativeScanResult — native balance from cross-family portfolio entries', () => {
  const XRP_CAIP = 'ripple:4109c6f2045fc7eff4cde8f9905d19c2/slip44:144'
  test('reads the native entry for the caip (XRP — the chain that was hitting the EVM endpoint)', () => {
    const entries = [{ caip: XRP_CAIP, balance: '12.5', valueUsd: 7 }]
    expect(parseNativeScanResult(entries, XRP_CAIP)).toEqual({ native: '12.5', hasBalance: true })
  })
  test('empty / zero → not funded (caller maps degraded → balanceError)', () => {
    expect(parseNativeScanResult([], XRP_CAIP)).toEqual({ native: '0', hasBalance: false })
    expect(parseNativeScanResult([{ caip: XRP_CAIP, balance: '0' }], XRP_CAIP)).toEqual({ native: '0', hasBalance: false })
    expect(parseNativeScanResult(undefined as any, XRP_CAIP)).toEqual({ native: '0', hasBalance: false })
  })
  test('matches by chain prefix and ignores tokens / other-chain entries', () => {
    const entries = [
      { caip: 'eip155:1/erc20:0xabc', balance: '500' },                 // token, different chain
      { caip: 'bip122:000.../slip44:0', balance: '1' },                 // different chain native
      { caip: XRP_CAIP, balance: '3.3' },                               // the one we want
    ]
    expect(parseNativeScanResult(entries, XRP_CAIP)).toEqual({ native: '3.3', hasBalance: true })
  })
  test('falls back to any native entry on the chain when exact caip differs', () => {
    // same chain prefix, slightly different asset part → still the native balance
    const entries = [{ caip: 'cosmos:cosmoshub-4/slip44:118', balance: '9' }]
    expect(parseNativeScanResult(entries, 'cosmos:cosmoshub-4/native:uatom')).toEqual({ native: '9', hasBalance: true })
  })
})

describe('parseEvmScanResult — native + tokens classifier (takes unwrapped entries)', () => {
  const native = (bal: string) => ({ caip: 'eip155:1/slip44:60', balance: bal, valueUsd: 1 })
  const token = (sym: string, bal: string, usd: number, contract = '0xabc') =>
    ({ caip: `eip155:1/erc20:${contract}`, symbol: sym, name: sym, balance: bal, valueUsd: usd })

  test('separates native from tokens; funded when native > 0', () => {
    const r = parseEvmScanResult([native('1.5'), token('USDC', '500', 500)])
    expect(r.native).toBe('1.5')
    expect(r.hasBalance).toBe(true)
    expect(r.tokens).toEqual([{ symbol: 'USDC', name: 'USDC', balance: '500', balanceUsd: 500, caip: 'eip155:1/erc20:0xabc' }])
  })
  test('token-only account (0 native, funded token) is funded — never a false empty', () => {
    const r = parseEvmScanResult([native('0'), token('USDT', '250', 250)])
    expect(r.native).toBe('0')
    expect(r.hasBalance).toBe(true)
    expect(r.tokens.length).toBe(1)
  })
  test('truly empty → hasBalance false, no tokens (caller maps degraded → balanceError)', () => {
    const r = parseEvmScanResult([native('0')])
    expect(r.hasBalance).toBe(false)
    expect(r.tokens).toEqual([])
  })
  test('drops zero-balance tokens', () => {
    const r = parseEvmScanResult([native('0'), token('SPAM', '0', 0)])
    expect(r.hasBalance).toBe(false)
    expect(r.tokens).toEqual([])
  })
  test('empty/non-array entries → empty, never throws', () => {
    expect(parseEvmScanResult([]).hasBalance).toBe(false)
    expect(parseEvmScanResult(undefined as any).hasBalance).toBe(false)
  })
  test('classifies native by slip44/native asset part, token otherwise', () => {
    expect(parseEvmScanResult([{ caip: 'eip155:42161/slip44:60', balance: '0.2' }]).native).toBe('0.2')
    expect(parseEvmScanResult([{ caip: 'eip155:1/native:eth', balance: '0.3' }]).native).toBe('0.3')
    // type:'token' flag classifies a contract entry even without an erc20 caip
    const r = parseEvmScanResult([{ caip: 'eip155:1/slip44:60', balance: '0' }, { type: 'token', symbol: 'X', balance: '5', valueUsd: 9, caip: 'eip155:1/foo:bar' }])
    expect(r.tokens.length).toBe(1)
    expect(r.native).toBe('0')
  })
})

describe('explorerAddressUrl', () => {
  test('substitutes {{address}}; null when no template/address', () => {
    expect(explorerAddressUrl(ETH, '0xabc')).toBe('https://etherscan.io/address/0xabc')
    expect(explorerAddressUrl(ATOM, 'cosmos1xyz')).toBeNull() // no template
    expect(explorerAddressUrl(ETH, '')).toBeNull()
  })
})

describe('parseBip32Path', () => {
  test('parses hardened (apostrophe or h) and non-hardened', () => {
    expect(parseBip32Path("m/44'/60'/0'/0/5")).toEqual([0x8000002C, 0x8000003C, 0x80000000, 0, 5])
    expect(parseBip32Path("44h/60h/0h/0/5")).toEqual([0x8000002C, 0x8000003C, 0x80000000, 0, 5])
  })
  test('rejects malformed / out-of-range / too short / too long', () => {
    expect(parseBip32Path('not a path')).toBeNull()
    expect(parseBip32Path('m/44/')).toBeNull()
    expect(parseBip32Path("m/44'")).toBeNull() // length 1
    expect(parseBip32Path("m/" + Array(11).fill("0").join('/'))).toBeNull() // length 11
    expect(parseBip32Path("m/2147483648/0")).toBeNull() // >= 0x80000000 before hardening
  })
})

describe('pathToBip32', () => {
  test('round-trips a path to string form', () => {
    expect(pathToBip32([0x8000002C, 0x8000003C, 0x80000000, 0, 5])).toBe("m/44'/60'/0'/0/5")
  })
})

describe('chainSupportsDeepScan (custom paths)', () => {
  test('excludes zcash-shielded and hive, allows the rest including BTC', () => {
    expect(chainSupportsDeepScan(ZEC_SHIELDED)).toBe(false)
    expect(chainSupportsDeepScan(HIVE)).toBe(false)
    expect(chainSupportsDeepScan(ETH)).toBe(true)
    expect(chainSupportsDeepScan(ATOM)).toBe(true)
    expect(chainSupportsDeepScan(BTC)).toBe(true) // custom paths (with scriptType) are valid for BTC
  })
})

describe('EVM_KNOWN_SCHEMES (MyEtherWallet-style grid)', () => {
  const H = 0x80000000
  test('BIP44/MetaMask varies the LAST element (receive index)', () => {
    const s = EVM_KNOWN_SCHEMES.find(x => x.key === 'bip44')!
    expect(s.path(0)).toEqual([H + 44, H + 60, H + 0, 0, 0])
    expect(s.path(3)).toEqual([H + 44, H + 60, H + 0, 0, 3])
  })
  test('Ledger Live varies the account element [2]', () => {
    const s = EVM_KNOWN_SCHEMES.find(x => x.key === 'ledger-live')!
    expect(s.path(2)).toEqual([H + 44, H + 60, H + 2, 0, 0])
  })
  test('Ledger Legacy/MEW is the 4-element m/44\'/60\'/0\'/i', () => {
    const s = EVM_KNOWN_SCHEMES.find(x => x.key === 'ledger-legacy')!
    expect(s.path(5)).toEqual([H + 44, H + 60, H + 0, 5])
  })
  test('every scheme yields a valid 2-10 element non-negative path at indices 0..3', () => {
    for (const s of EVM_KNOWN_SCHEMES) {
      for (let i = 0; i <= 3; i++) {
        const p = s.path(i)
        expect(p.length).toBeGreaterThanOrEqual(2)
        expect(p.length).toBeLessThanOrEqual(10)
        expect(p.every(n => Number.isInteger(n) && n >= 0)).toBe(true)
      }
    }
  })
  test('scheme keys are unique', () => {
    const keys = EVM_KNOWN_SCHEMES.map(s => s.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('chainSupportsLevelScan (per-account single-address scan)', () => {
  test('ALSO excludes UTXO — single-address scan would misread a funded account tree as empty', () => {
    expect(chainSupportsLevelScan(BTC)).toBe(false)
    expect(chainSupportsLevelScan(ZEC_SHIELDED)).toBe(false)
    expect(chainSupportsLevelScan(HIVE)).toBe(false)
    expect(chainSupportsLevelScan(ETH)).toBe(true)
    expect(chainSupportsLevelScan(ATOM)).toBe(true)
    expect(chainSupportsLevelScan(XRP)).toBe(true)
  })
})

describe('utxoAccountScriptPaths — per-account xpub paths for UTXO altcoins', () => {
  const DOGE = { id: 'dogecoin', scriptType: 'p2pkh', defaultPath: [0x8000002C, 0x80000003, 0x80000000, 0, 0] } as ChainDef
  // Real production LTC def: BIP84 native segwit (p2wpkh on 84').
  const LTC = { id: 'litecoin', scriptType: 'p2wpkh', defaultPath: [0x80000054, 0x80000002, 0x80000000, 0, 0] } as ChainDef

  test('single script type (DOGE p2pkh/44) varies only the account element, keeps coinType 3', () => {
    expect(utxoAccountScriptPaths(DOGE, 0)).toEqual([{ scriptType: 'p2pkh', path: [0x8000002C, 0x80000003, 0x80000000] }])
    expect(utxoAccountScriptPaths(DOGE, 2)).toEqual([{ scriptType: 'p2pkh', path: [0x8000002C, 0x80000003, 0x80000002] }])
  })

  test('DigiByte account 0 also reads Bitcoin\'s account, where releases up to 1.7.9 sent its change', () => {
    const DGB = { id: 'digibyte', scriptType: 'p2pkh', defaultPath: [0x8000002C, 0x80000014, 0x80000000, 0, 0] } as ChainDef
    const own = (n: number) => ({ scriptType: 'p2pkh', path: [0x8000002C, 0x80000014, 0x80000000 + n] })
    expect(utxoAccountScriptPaths(DGB, 0)).toEqual([own(0), { scriptType: 'p2pkh', path: [0x8000002C, 0x80000000, 0x80000000] }])
    expect(utxoAccountScriptPaths(DGB, 1)).toEqual([own(1)])
  })

  test('Litecoin walks all three script types (44/49/84) at coinType 2, plus the historical p2wpkh-on-44 branch', () => {
    const r = utxoAccountScriptPaths(LTC, 1)
    expect(r.map(x => x.scriptType)).toEqual(['p2pkh', 'p2sh-p2wpkh', 'p2wpkh', 'p2wpkh'])
    expect(r.map(x => x.path[0])).toEqual([0x8000002C, 0x80000031, 0x80000054, 0x8000002C]) // 44'/49'/84'/44'
    expect(r.every(x => x.path[1] === 0x80000002 && x.path[2] === 0x80000001)).toBe(true) // coin 2, account 1
    // Historical entry must be LAST: the (device,chain,path)-keyed pubkey
    // cache upsert keeps the final write when it shares m/44'/2'/N' with p2pkh.
    expect(r[r.length - 1]).toEqual({ scriptType: 'p2wpkh', path: [0x8000002C, 0x80000002, 0x80000001] })
  })

  test('a chain whose receive convention matches a standard entry gets no duplicate', () => {
    expect(utxoAccountScriptPaths(DOGE, 0)).toHaveLength(1)
  })

  test('Bitcoin BIP86 is capability-gated and uses m/86\'/0\'/account\'', () => {
    expect(utxoAccountScriptPaths(BTC, 2).map(x => x.scriptType)).toEqual(['p2pkh', 'p2sh-p2wpkh', 'p2wpkh'])
    const enabled = utxoAccountScriptPaths(BTC, 2, true)
    expect(enabled.map(x => x.scriptType)).toEqual(['p2pkh', 'p2sh-p2wpkh', 'p2wpkh', 'p2tr'])
    expect(enabled[3].path).toEqual([0x80000056, 0x80000000, 0x80000002])
  })
})

describe('UTXO Audit verification', () => {
  const paths = utxoAccountScriptPaths(BTC, 0, true)
  const keys = paths.map((_, i) => ({ xpub: `owner-${i}` }))
  test('hidden, switched and partially derived accounts cannot write any keys', async () => {
    const ltc = { ...BTC, id: 'litecoin', defaultPath: [0x80000054, 0x80000002, 0x80000000, 0, 0] }
    const scripts = utxoAccountScriptPaths(ltc, 0)
    const writes: string[] = []
    let current = false
    const deps = { isCurrentStandardWallet: () => current, save: (key: { path: string }) => writes.push(key.path) }
    await expect(trackUtxoKeys(ltc, scripts, { ...deps, derive: async () => keys })).rejects.toThrow()
    current = true
    await expect(trackUtxoKeys(ltc, scripts, { ...deps, derive: async () => keys.slice(1) })).rejects.toThrow()
    await expect(trackUtxoKeys(ltc, scripts, { ...deps, derive: async () => { current = false; return keys } })).rejects.toThrow()
    expect(writes).toEqual([])
    current = true
    await trackUtxoKeys(ltc, scripts, { ...deps, derive: async () => keys })
    expect(writes).toEqual(scripts.map(script => pathToBip32(script.path)))
  })

  test('derivation failures remain visible without sending a partial owner set', async () => {
    let calls = 0
    for (const derive of [async () => keys.slice(1), async () => [null, ...keys.slice(1)],
      async () => [keys[1], ...keys.slice(1)], async () => { throw new Error('device disconnected') }]) {
      const result = await auditUtxoAccount(BTC, 0, paths, derive, async () => { calls++; return { entries: [] } })
      expect(result).toMatchObject({ level: 0, balanceError: true, native: '', hasBalance: false })
    }
    expect(calls).toBe(0)
  })
  test('rejects stale and degraded positive batches, accepts a raw Taproot response for its qualified query', async () => {
    const chain = { ...BTC, caip: 'bip122:x/slip44:0' }
    const entries = keys.map(k => ({ caip: chain.caip, pubkey: k.xpub, balance: '1e-8' }))
    for (const meta of [{ degraded: true }, { failures: [{}] }, { staleChains: [{}] }, null]) {
      const result = await auditUtxoAccount(chain, 0, paths, async () => keys, async owners => {
        expect(owners[3].pubkey).toBe('tr(owner-3)')
        return { entries, meta }
      })
      expect(result.balanceError).toBe(!!meta)
      expect(result.native).toBe(meta ? '' : '0.00000004')
    }
  })
})
