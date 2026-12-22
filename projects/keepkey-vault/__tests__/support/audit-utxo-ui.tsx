// The actual Audit with synthetic RPC replies: no wallet, device or network.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).fetch = async () => { throw new Error('Network access is forbidden in this Audit fixture') }
import assert from 'node:assert/strict'
import { CHAINS } from '../../src/shared/chains'
import { pathToBip32, utxoAccountScriptPaths } from '../../src/bun/chain-scan'
import { auditUtxoAccount } from '../../src/bun/audit-utxo'

let chain = CHAINS.find(c => c.id === 'litecoin')!
const snapshot = { chains: [], degradedChainIds: [], staleChainIds: [], unresolvedFaultCount: 0 }
const accounts = await Promise.all([0, 1].map(level => auditUtxoAccount(chain, level, utxoAccountScriptPaths(chain, level),
  async paths => paths.map((_, i) => ({ xpub: `synthetic-owner-${level}-${i}` })),
  async owners => ({ entries: owners.map((owner, i) => ({ ...owner, balance: ['1.00000001', '2', '3', '0'][i] })) }))))
const tracked: number[] = []
const btc = CHAINS.find(c => c.id === 'bitcoin')!
const btcAccounts = await Promise.all([0, 1, 2].map(level => auditUtxoAccount(btc, level, utxoAccountScriptPaths(btc, level),
  async paths => paths.map(p => ({ xpub: `synthetic-btc-${level}-${p.scriptType}` })),
  async owners => ({ entries: owners.map(owner => ({ ...owner, balance: owner.pubkey === 'synthetic-btc-1-p2wpkh' ? '0.00001234' : '0' })) }))))
let btcCount = 1, refreshes = 0, addAttempts = 0
let btcMode = 'no-progress'
const loaded = () => ({ totalBalance: btcCount > 1 && btcMode !== 'mismatch' ? '0.00001234' : '0',
  accounts: btcAccounts.slice(0, btcCount).map((a, accountIndex) => ({
  accountIndex, xpubs: a.xpubs!.map(x => ({ ...x, balance: btcMode === 'mismatch' ? '0' : x.balance })),
})) })
let copied = '', incomplete = false, covered: boolean | null = true
const finds: string[] = []
Object.assign(navigator, { clipboard: { writeText: async (s: string) => { copied = s } } })
// Frames are queued, not run, so the slow reveal scroll never loops; runFrames()
// runs the queued ones once to see where the dialog scrolls.
let frames: FrameRequestCallback[] = []
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => { frames.push(cb); return 0 }
const smoothScrolls: unknown[] = []
;(window.HTMLElement.prototype as any).scrollTo = function (opts: any) { if (opts?.behavior === 'smooth') smoothScrolls.push(opts) }
function runFrames() { const queued = frames; frames = []; for (const cb of queued) cb(0) }
mock.module('../../src/mainview/lib/rpc', () => ({
  onRpcMessage: () => () => {},
  rpcRequest: async (method: string, params: any) => {
    switch (method) {
      case 'auditStart': return { auditId: 'test' }
      case 'auditGetStatus': return { status: 'complete', chains: [{ chainId: chain.id, family: 'utxo', symbol: chain.symbol, balanceUsd: 0, coverage: 'funded' }] }
      case 'auditScanUtxoAccounts': return { results: chain === btc ? btcAccounts : accounts }
      case 'getBtcAccounts': return loaded()
      case 'addBtcAccount':
        addAttempts++
        if (btcMode !== 'no-progress') btcCount++
        return loaded()
      case 'getBalance':
        assert.deepEqual(params, { chainId: 'bitcoin', forceRefresh: true })
        refreshes++
        return { chainId: 'bitcoin', balance: btcMode === 'zero-row' ? '0' : loaded().totalBalance,
          syncState: btcMode === 'stale' ? 'stale' : 'confirmed' }
      case 'auditDeriveCustom':
        assert.equal(params.chainId, 'bitcoin')
        assert.equal(params.scriptType, 'p2wpkh')
        assert.equal(pathToBip32(params.addressNList), "m/84'/0'/1'/0/1")
        if (btcMode === 'empty-path') return { ...params, pathStr: pathToBip32(params.addressNList),
          address: 'synthetic-receive', native: '0', symbol: 'BTC', hasBalance: false, explorerUrl: null }
        return { ...params, pathStr: pathToBip32(params.addressNList), address: 'synthetic-receive',
          native: '0.00001234', symbol: 'BTC', hasBalance: true, explorerUrl: null }
      case 'auditScanPaths': return { results: params.paths.map((path: number[]) => {
        const funded = params.scriptType === 'p2pkh' && path[4] === 4
        return { pathStr: pathToBip32(path), addressNList: path, address: 'synthetic-address', symbol: 'LTC',
          native: funded ? '1' : '0', hasBalance: funded, explorerUrl: 'https://example.invalid' }
      }) }
      case 'addUtxoAccount':
        assert.equal(params.auditId, 'test')
        tracked.push(params.level)
        if (params.find) finds.push(`${pathToBip32(params.find.addressNList)} ${params.find.scriptType}`)
        return { refreshed: incomplete ? null : accounts[params.level].xpubs, covered: params.find ? covered : undefined }
      default: throw new Error(method)
    }
  },
}))

const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
const { default: i18n } = await import('../../src/mainview/i18n')
const { AuditDialog } = await import('../../src/mainview/components/AuditDialog')
const container = document.createElement('div')
document.body.appendChild(container)
const root = createRoot(container)
const text = () => container.textContent || ''
const button = (label: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)
async function click(label: string) {
  const target = button(label)
  assert.ok(target, 'Missing button ' + label)
  await act(async () => { target.click() })
}
async function waitFor(label: string) {
  for (let i = 0; i < 80 && !button(label); i++) await act(async () => { await Bun.sleep(40) })
}
try {
  for (const hidden of [false, true]) {
    await act(async () => root.render(<ChakraProvider value={defaultSystem}>
      <AuditDialog key={String(hidden)} onClose={() => {}} snapshot={snapshot} isHidden={hidden} chainCatalog={[chain]} chainAddresses={{}} />
    </ChakraProvider>))
    await waitFor('Walk me through it')
    await click('Walk me through it')
    for (let i = 0; i < 40 && !text().includes('Combined total'); i++) await act(async () => { await Bun.sleep(40) })
    assert.ok(text().includes('Account #0 · Combined total6.00000001 LTC'))
    assert.ok(text().includes("Legacy · m/44'/2'/0'1.00000001 LTC"))
    assert.ok(text().includes("Native SegWit · m/44'/2'/0'0 LTC"))
    if (hidden) assert.ok(!button('Refresh account #0') && !button('track'))
    else {
      await click('Refresh account #0')
      assert.ok(text().includes('Portfolio refreshed for account #0'))
      await click('track')
      assert.ok(text().includes('Portfolio refreshed for account #1'))
    }
    await click('Scan uncommon paths')
    await click('Scan uncommon paths (older KeepKey Desktop versions)')
    for (let i = 0; i < 2; i++) await click('Check the next addresses')
    if (hidden) assert.ok(!button('Track account') && !button('track account'))
    else {
      const inline = button('Track account')!
      assert.ok(inline.parentElement?.textContent?.includes('explorer'))
      assert.ok(inline.parentElement?.parentElement?.textContent?.includes("m/44'/2'/0'/0/4"))
      await click('Track account')
      assert.ok(text().includes('Portfolio refreshed for account #0'))
      // The Legacy branch total (1.00000001) covers the 1 LTC find, but the
      // provider's address list for that key does not include the address.
      // Coverage is not a failed balance: the summary must not say balances
      // could not be verified, and the support handoff opens and is scrolled to.
      const unverified = 'Some balances could not be verified.'
      assert.ok(!text().includes(unverified))
      covered = false
      frames = []; smoothScrolls.length = 0
      await click('Track account')
      assert.ok(text().includes('outside the range the portfolio scans') && !text().includes('Portfolio refreshed'))
      assert.ok(text().includes('Copy report'), 'support handoff opens')
      assert.ok(!button('Still missing? →'), 'the handoff replaces the link')
      runFrames()
      assert.ok(smoothScrolls.length > 0, 'dialog scrolls down to the handoff')
      assert.ok(!text().includes(unverified), 'coverage warning is not an unverified balance')
      await click('Refresh account #0')
      assert.ok(text().includes('outside the range the portfolio scans'))
      covered = true
      await click('Track account')
      assert.ok(!text().includes('outside the range the portfolio scans'))
      // A failed address-list lookup leaves coverage unconfirmed: still a warning, not a failed balance.
      covered = null
      await click('Track account')
      assert.ok(text().includes('Couldn’t confirm this address is counted') && !text().includes('Portfolio refreshed'))
      assert.ok(!text().includes('outside the range the portfolio scans'), 'the previous note is replaced')
      assert.ok(!text().includes(unverified))
      // A real failure still marks the audit as unverified.
      covered = true
      incomplete = true
      await click('Refresh account #0')
      assert.ok(text().includes('Couldn’t verify this account') && !text().includes('Portfolio refreshed'))
      assert.ok(text().includes(unverified), 'a real failure is still reported')
      // End on a coverage warning, so the report and the finish screen below must carry it.
      covered = false
      incomplete = false
      // Raised while Portuguese is on: the screen follows the language, but the
      // support report (all English) must still get the English text.
      const track = button('Track account')!
      await act(async () => { await i18n.changeLanguage('pt') })
      await act(async () => { track.click() })
      assert.ok(text().includes('fora do intervalo que o portfólio verifica'), 'screen is translated')
      await act(async () => { await i18n.changeLanguage('en') })
      assert.ok(text().includes('outside the range the portfolio scans') && !text().includes('Couldn’t verify this account'))
      assert.ok(!text().includes('fora do intervalo'), 'screen follows the language change')
    }
    if (button('Still missing? →')) await click('Still missing? →')
    await click('Copy report')
    assert.ok(copied.includes('Account #0 combined total: 6.00000001 LTC'))
    assert.ok(copied.includes("Legacy · m/44'/2'/0': 1.00000001 LTC"))
    const payload = JSON.parse(Buffer.from(copied.split('?audit=')[1], 'base64url').toString())
    assert.equal(payload.results[0].branches.length, 4)
    if (hidden) assert.ok(!/synthetic-(owner|address)/.test(copied + JSON.stringify(payload)))
    assert.equal(copied.includes('Coverage: This address is outside the range the portfolio scans'), !hidden)
    assert.ok(!copied.includes('fora do intervalo'), 'report stays in English')
    // The finish row must not call Litecoin "verified" after a coverage warning.
    await click('Finish')
    const row = Array.from(container.querySelectorAll('div')).map(d => d.textContent || '')
      .filter(t => t.includes('Litecoin') && /verified|confirm in wallet/.test(t)).sort((x, y) => x.length - y.length)[0] || ''
    assert.ok(row.includes(hidden ? 'verified' : 'confirm in wallet') && (hidden || !row.includes('verified')), row)
  }
  assert.deepEqual(tracked, [0, 1, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(finds, Array(5).fill("m/44'/2'/0'/0/4 p2pkh"))

  chain = btc
  await act(async () => root.render(<ChakraProvider value={defaultSystem}>
    <AuditDialog key="bitcoin" onClose={() => {}} snapshot={snapshot} isHidden={false} chainCatalog={[btc]} chainAddresses={{}} />
  </ChakraProvider>))
  await waitFor('Walk me through it')
  await click('Walk me through it')
  await waitFor('track')
  await click('Scan a custom path')
  const plus = Array.from(container.querySelectorAll('button')).filter(b => b.textContent === '+')
  for (const stepper of plus) await act(async () => stepper.click())
  btcMode = 'empty-path'
  await click('Check this path')
  assert.ok(text().includes('1 account · 1 address') && !text().includes('2 more accounts'))
  assert.ok(!button('track account'))
  btcMode = 'no-progress'
  await click('Check this path')
  assert.ok(text().includes("m/84'/0'/1'/0/1"))
  assert.ok(!text().includes('1 account · 1 address'), 'a retry must replace the previous empty result')
  assert.ok(button('track account') && !button('Sweep to main wallet'))
  for (btcMode of ['no-progress', 'stale', 'mismatch', 'zero-row']) {
    await click('track account')
    assert.ok(text().includes('Couldn’t verify this account in the portfolio') && !text().includes('Portfolio refreshed'))
  }
  btcMode = 'ok'
  await click('track account')
  assert.ok(text().includes('Portfolio refreshed for account #1'))
  assert.equal(addAttempts, 2, 'one stalled add, one successful add and no duplicates')
  assert.equal(refreshes, 4, 'fresh Bitcoin balance on each retry after the add')
} finally {
  await act(async () => root.unmount())
  dom.window.close()
}
