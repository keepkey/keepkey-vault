// The actual SwapDialog input → review path with synthetic RPC replies: no wallet, device or network.
// Audit v4 H1 (recipient), V1 (slippage), V6 (own custom recipient), V14 (output switch), V15 (opacity), H7 (degraded MAX).
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const owner = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const second = '0x2222222222222222222222222222222222222222'
const external = '0x1111111111111111111111111111111111111111'
const usdcArb = '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
const baseEth = { asset: 'BASE.ETH', chainId: 'base', symbol: 'ETH', name: 'Ethereum', chainFamily: 'evm', decimals: 18, caip: 'eip155:8453/slip44:60' }
const arbEth = { asset: 'ARB.ETH', chainId: 'arbitrum', symbol: 'ETH', name: 'Ethereum', chainFamily: 'evm', decimals: 18, caip: 'eip155:42161/slip44:60' }
const arbUsdc = { asset: 'ARB.USDC', chainId: 'arbitrum', symbol: 'USDC', name: 'USD Coin', chainFamily: 'evm', decimals: 6, caip: `eip155:42161/erc20:${usdcArb}`, contractAddress: usdcArb }
const eth = { ...baseEth, asset: 'ETH.ETH', chainId: 'ethereum', caip: 'eip155:1/slip44:60' }
const usdt = { ...arbUsdc, asset: 'ETH.USDT', chainId: 'ethereum', name: 'Tether', symbol: 'USDT',
  contractAddress: '0xdac17f958d2ee523a2206206994597c13d831ec7', caip: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7' }
const zec = { asset: 'ZEC.ZEC', chainId: 'zcash', name: 'Zcash', symbol: 'ZEC', chainFamily: 'utxo', decimals: 8,
  caip: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133' }
const zecPayout = 't1Rv7QGamKCVGQgUvJNLYYaxPMq5t4cBgua'
const ltc = { ...zec, asset: 'LTC.LTC', chainId: 'litecoin', name: 'Litecoin', symbol: 'LTC',
  caip: 'bip122:12a765e31ffd4059bada1e25190f6e98/slip44:2' }
const btc = { ...zec, asset: 'BTC.BTC', chainId: 'bitcoin', name: 'Bitcoin', symbol: 'BTC',
  caip: 'bip122:000000000019d6689c085ae165831e93/slip44:0' }
const ltcAddresses: Record<string, string> = {
  p2pkh: 'LKVsu3q4F1qVREZ4mxMgL5ZcCH88KhzivD', 'p2sh-p2wpkh': 'M8B5sGRdfNmF46qEpo2KJL7BTHe1jVH8tZ',
  p2wpkh: 'ltc1qqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrspz4sk',
}
const btcNative = [
  'bc1qqgpqyqszqgpqyqszqgpqyqszqgpqyqsz4desz8', 'bc1qqyqszqgpqyqszqgpqyqszqgpqyqszqgpyfl4f3',
  'bc1qqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcr5ac3gx', 'bc1qqszqgpqyqszqgpqyqszqgpqyqszqgpqy5dl506',
]
let btcDelay: Promise<string> | undefined, addBtcReply: Promise<unknown> | undefined
const btcAccount = (taproot: boolean, indices = [0, 1, 2]) => ({
  selectedXpub: { accountIndex: 2, scriptType: 'p2sh-p2wpkh' },
  accounts: indices.map(accountIndex => ({ accountIndex,
    xpubs: ['p2pkh', 'p2sh-p2wpkh', 'p2wpkh', ...(taproot && accountIndex === 2 ? ['p2tr'] : [])].map(scriptType => ({ scriptType })),
  })),
})
let legacyDelay: Promise<string> | undefined, failNative = false
const FEE_GATE = 'Swap amount too low: quoted fees (20.79%) meet or exceed the slippage allowance (1.00%), so the protocol would refund this swap on-chain — minus another network fee. Increase the amount or choose Custom slippage above 20.79%.'

let signingGate: Promise<void> | undefined
let expiration: string | undefined
let serial = 0
let viaShapeShift = false
let nearPreview: { address: string; network: string; verdict: string } | undefined
let retryIdentity: typeof nearPreview
let relayOrderRecipient: ((params: any) => string | undefined) | undefined
const quote = (params: any) => {
  const n = ++serial
  if (params.toCaip === arbUsdc.caip) throw new Error(FEE_GATE)
  return {
    expectedOutput: '0.0099', minimumOutput: '0.0098', inboundAddress: '', memo: '',
    fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 30, slippageBps: 50,
    integration: 'relay', swapper: 'relay', executionMode: 'relay-solver-deposit',
    relayTx: { to: '0x4cd00e387622c35bddb9b4c962c136462338bc31', data: '0x49290c1c' + '0'.repeat(128), value: '10000000000000000', chainId: 8453 },
    relayOrder: { recipient: relayOrderRecipient ? relayOrderRecipient(params) : params.toAddress },
    relayOrderRecipient: relayOrderRecipient ? relayOrderRecipient(params) : params.toAddress,
    quoteId: `quote-${n}`, quoteCreatedAt: Date.now(), quoteExpiresAt: Date.now() + 60_000,
    ...(viaShapeShift ? {
      integration: 'shapeshiftSwap', swapper: '0x', executionMode: undefined,
      relayOrder: undefined, relayOrderRecipient: undefined,
    } : {}),
    ...(nearPreview ? {
      integration: 'nearIntents', swapper: 'NEAR Intents', executionMode: undefined,
      nearIntentsDepositAddress: second, relayOrder: undefined, relayOrderRecipient: undefined,
      relayTx: { to: second, data: '0x', value: '10000000000000000', chainId: params.fromCaip === eth.caip ? 1 : 8453 },
    } : {}),
    ...(nearPreview && params.fromCaip === ltc.caip ? {
      inboundAddress: nearPreview.address, nearIntentsDepositAddress: nearPreview.address,
      nearDepositIdentity: nearPreview, relayTx: undefined,
      ...(params.toCaip === btc.caip ? { expectedOutput: '0.00021569', minimumOutput: '0.00021353' } : {}),
    } : {}),
    ...(nearPreview && deviceState.capabilities.includes(38) && (params.fromCaip === zec.caip ||
        (params.fromCaip === eth.caip && [zec.caip, ltc.caip].includes(params.toCaip) && deviceState.capabilities.includes(39))) ? {
      inboundAddress: nearPreview.address, nearIntentsDepositAddress: nearPreview.address,
      nearDepositIdentity: nearPreview, relayTx: params.fromCaip === zec.caip ? undefined :
        { to: second, data: '0x', value: '10000000000000000', chainId: 1, isDepositChannel: true },
      nearOrderReview: { proofHash: 'b'.repeat(64), amountOut: '0.0099', minimum: '0.0098',
        expiresAt: Date.now() + 599_000, slippageBps: 100 },
    } : {}),
    // The backend binds the signed order only after selecting NEAR.
    ...(nearPreview && params.fromCaip === eth.caip && params.toCaip === usdt.caip && deviceState.capabilities.includes(37) ? {
      expectedOutput: '15', minimumOutput: '14.85', integration: 'nearIntents', swapper: 'NEAR Intents',
      inboundAddress: second, nearIntentsDepositAddress: second, relayOrder: undefined, relayOrderRecipient: undefined,
      relayTx: { to: second, data: '0x', value: '10000000000000000', chainId: 1, isDepositChannel: true },
      oneClickReview: { proofHash: 'a'.repeat(64), amountOut: '15', minimum: '14.85', withdrawFee: '0.02',
        refundFee: '0.0001', expiresAt: Date.now() + 59_000, slippageBps: 100 },
    } : {}),
    risk: { tier: 'small', blocked: false, warning: false, requiresAcknowledgment: false, quoteMaxAgeMs: 60_000, allowancePct: 1 },
  }
}
const calls: { method: string; params: any }[] = []
let state: any = null
const listeners: Record<string, ((message: any) => void) | undefined> = {}
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: async (method: string, params: any) => {
    calls.push({ method, params })
    switch (method) {
      case 'getSwapAssets': return [baseEth, arbEth, arbUsdc, eth, usdt, zec, ltc, btc]
      case 'getBtcAccounts': return btcAccount(false)
      case 'addBtcAccount': return addBtcReply ?? btcAccount(true, [0, 1, 2, 3])
      case 'getUtxoAccounts': return { accounts: [0, 2] }
      case 'addUtxoAccount': return { saved: 4, account: params.level }
      case 'btcGetAddress':
        if (params.coin === 'Litecoin') {
          if (params.scriptType === 'p2pkh' && legacyDelay) return legacyDelay
          if (params.scriptType === 'p2wpkh' && failNative) return ltcAddresses.p2pkh
          if (params.scriptType === 'p2wpkh' && params.addressNList[2] === 0x80000002) return 'ltc1qqgpqyqszqgpqyqszqgpqyqszqgpqyqsz33r56h'
          return { address: ltcAddresses[params.scriptType] }
        }
        if (params.coin === 'Bitcoin' && params.scriptType === 'p2wpkh') {
          const index = params.addressNList[2] - 0x80000000
          return index === 0 && btcDelay ? btcDelay : btcNative[index]
        }
        if (params.coin === 'Bitcoin') return params.scriptType === 'p2tr' ?
          'bc1pqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsvk87xn' : '31xwZP1fiFupFbZLiv2yUgrn8b3Zf2otfV'
        return { address: zecPayout }
      case 'getBalances': return [
        { chainId: 'zcash', address: zecPayout, symbol: 'ZEC', balance: '2', balanceUsd: 500, syncState: 'verified' },
        { chainId: 'litecoin', address: ltcAddresses.p2pkh, symbol: 'LTC', balance: '1', balanceUsd: 45, syncState: 'verified' },
      ]
      case 'getCustomTokens': return []
      case 'getCachedBalances': return null
      case 'getSwapHealth': return { fetchedAt: Date.now(), integrations: [] }
      case 'getSwapQuote': return quote(params)
      case 'recheckNearSwapDeposit': return retryIdentity ?? nearPreview
      case 'cancelForegroundDeviceOperation': return { ok: true }
      case 'previewSwapBuild': return { nearDepositIdentity: nearPreview, unsignedTx: { chainId: params.relayTx?.chainId, to: params.relayTx?.to, data: params.relayTx?.data, value: '0x2386f26fc10000', gasLimit: '0x7fb9', nonce: '0x1' } }
      case 'executeSwap':
        if (signingGate) await signingGate
        if (expiration) throw Error(expiration)
        return { txid: '0x' + 'e'.repeat(64) }
      // The on-chain native read (Pioneer EvmReadRpc in the real handler).
      case 'verifyTokenBalance': return { balance: params.owner.toLowerCase() === owner.toLowerCase() ? '0.5' : '0.25' }
      default: return {}
    }
  },
  rpcFire(method: string, payload: any) { if (method === 'publishSwapUiState') state = payload },
  onRpcMessage: (name: string, handler: (message: any) => void) => { listeners[name] = handler; return () => { if (listeners[name] === handler) listeners[name] = undefined } },
}))
// Pioneer's portfolio is degraded: neither account's Base row vouches for its ETH.
const degraded = (address: string) => ({ base: { chainId: 'base', symbol: 'ETH', balance: '0', balanceUsd: 0, address, syncState: 'degraded' } })
const evm = {
  evmAddresses: { addresses: [{ addressIndex: 0, address: owner, chainBalances: degraded(owner) }, { addressIndex: 1, address: second, chainBalances: degraded(second) }], selectedIndex: 0, totalBalanceUsd: 0 },
  initialLoaded: true, refresh: async () => {}, selectIndex() {},
}
const deviceState = { firmwareVersion: '7.17.0', capabilities: [] as number[], isHiddenWallet: false }
mock.module('../../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => evm }))
mock.module('../../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => deviceState }))

// A 30% tolerance saved by an older build must not come back.
localStorage.setItem('swap.slippageBps', '3000')

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { SwapDialog } = await import('../../src/mainview/components/SwapDialog')

const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const text = () => container.textContent || ''
const settle = async (ms = 50) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
const until = async (condition: () => boolean, label: string, ms = 10_000) => {
  for (const started = Date.now(); !condition();) {
    if (Date.now() - started > ms) throw new Error(`Timed out waiting for ${label}; phase=${state?.phase} error=${state?.error}`)
    await settle()
  }
}
const command = async (cmd: any) => { await act(async () => { listeners['swap-cmd']!(cmd) }); await settle() }
const count = (method: string) => calls.filter(call => call.method === method).length
const click = async (el: Element | null | undefined) => { await act(async () => { el?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }); await settle() }
const confirmButton = () => Array.from(container.querySelectorAll('button')).find(b => /Confirm|Swap|Review|Waiting|Refresh|payload|Relay|slippage/i.test(b.textContent || '') && b.getAttribute('aria-disabled') !== null)
const recipientRow = () => container.querySelector('[data-trade-recipient]')
const toInput = async (fields: any) => {
  await command({ kind: 'set', fromAssetDefinition: baseEth, fromAsset: baseEth.asset, toAssetDefinition: arbEth, toAsset: arbEth.asset, amount: '0.01', inputMode: 'crypto', useCustomAddress: false, customToAddress: '', ...fields })
}
const toReview = async (fields: any = {}) => {
  await toInput(fields)
  await until(() => !!state?.quote?.quoteId && state.phase === 'input', 'a quote')
  await command({ kind: 'advance' })
  await until(() => state?.phase === 'review' && !!container.querySelector('[data-trade-summary]'), 'the review')
  await settle(100)
}
const result: Record<string, unknown> = {}
try {
  await act(async () => { root.render(<ChakraProvider value={defaultSystem}><SwapDialog open onClose={() => {}} /></ChakraProvider>) })
  await until(() => !!listeners['swap-cmd'], 'the swap command listener')
  await settle(100)

  // V1: the stored 30% is not restored.
  result.storedHighSlippageIgnored = state?.slippageBps === 100

  // V15: the dialog hides the page under it (no reliance on backdrop-filter).
  const alpha = (el: Element | null) => {
    const m = /rgba?\(([^)]+)\)/.exec(el ? getComputedStyle(el).backgroundColor : '')
    // jsdom cannot compute color-mix(theme colour N%, transparent), so read the element's own rule.
    // A plain --ink colour is opaque: every theme defines them as hex (styles/tokens.css).
    if (!m && el) {
      const rules = Array.from(el.ownerDocument.styleSheets).flatMap(sheet => Array.from(sheet.cssRules)).map(rule => rule.cssText)
      const own = rules.filter(rule => Array.from(el.classList).some(name => rule.startsWith(`.${name} {`))).join('')
      const mix = /background(?:-color)?: color-mix\(in srgb, var\(--ink-\d\) (\d+)%, transparent\)/.exec(own)
      return mix ? Number(mix[1]) / 100 : /background(?:-color)?: var\(--ink-\d\)/.test(own) ? 1 : 0
    }
    const parts = m ? m[1].split(',').map(Number) : []
    return parts.length === 4 ? parts[3] : parts.length === 3 ? 1 : 0
  }
  const backdrop = container.ownerDocument.querySelector('[data-testid="swap-backdrop"]')
  result.backdropOpaqueEnough = alpha(backdrop) >= 0.7
  result.panelOpaque = alpha(container.ownerDocument.querySelector('[data-swap-panel]')) >= 0.95

  // H7: Base ETH while Pioneer's portfolio is degraded — the on-chain read gives MAX and the account list a figure.
  await toInput({})
  await settle(300)
  const max = Array.from(container.querySelectorAll('button')).find(b => (b.textContent || '').trim() === 'MAX' || (b.textContent || '').trim() === 'Max')
  result.maxEnabledFromOnChainRead = !!max && !(max as HTMLButtonElement).disabled
  const options = Array.from(container.querySelectorAll('select option')).map(o => o.textContent || '')
  result.accountOptionsShowOnChainBalance = options.length === 2 && options[0].includes('0.5') && options[1].includes('0.25') && !options.some(o => /unverified/i.test(o))

  // H1: zero and burn custom recipients never reach a quote.
  for (const burn of ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dEaD']) {
    await toInput({ useCustomAddress: true, customToAddress: burn })
    await settle(400)
    result[`burnRefused_${burn.slice(-4)}`] = !calls.some(c => c.method === 'getSwapQuote' && c.params.toAddress === burn) && /burn address/i.test(text())
  }

  // V3: a mis-cased (mistyped) EVM custom recipient is refused with the translated checksum text.
  const badChecksum = '0x5aaeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
  await toInput({ useCustomAddress: true, customToAddress: badChecksum })
  await settle(400)
  result.badChecksumRefused = !calls.some(c => c.method === 'getSwapQuote' && c.params.toAddress === badChecksum)
    && text().includes('Checksum mismatch') && !text().includes('invalidEvmChecksum')

  // H1: own-address review shows the full recipient, not as custom.
  await toReview()
  result.ownRecipientRowShown = !!recipientRow() && (recipientRow()!.textContent || '').includes(owner) && recipientRow()!.getAttribute('data-custom-recipient') === 'false'
  result.relayCopyTruthful = !text().includes("destination terms are shown in this app") && text().includes(`The Relay order pays out to ${owner}`)

  if (container.querySelector('[data-near-deposit]')) throw Error('NEAR label on a Relay swap')
  nearPreview = { address: second, network: 'eip155:8453', verdict: 'verified' }
  await toReview()
  await until(() => !!container.querySelector('[data-near-deposit="verified"]'), 'the signed deposit')
  if (container.querySelector('[data-near-deposit] bdi')?.textContent !== second) throw Error('Wrong public deposit')
  if (!recipientRow()?.textContent?.includes(owner)) throw Error('Deposit replaced the payout')
  nearPreview = { ...nearPreview, address: external }
  await toReview()
  await until(() => !!container.querySelector('[data-near-deposit="mismatch"]'), 'a changed paid address')
  if (!container.querySelector<HTMLButtonElement>('.kk-pf-go')?.disabled) throw Error('Mismatched deposit was executable')
  if (count('checkNearDepositAddress')) throw Error('Duplicate 1Click RPC from swap review')
  // Rechecking a registered LTC deposit is read-only, and cannot replace the
  // original address, payout, quote or expiry, or start a device request.
  nearPreview = { address: ltcAddresses.p2pkh, network: ltc.caip.split('/')[0], verdict: 'unverified' }
  await toReview({ fromAssetDefinition: ltc, fromAsset: ltc.asset, toAssetDefinition: btc, toAsset: btc.asset, amount: '0.25' })
  const recheck = () => container.querySelector('[data-recheck-near-deposit]')
  const ltcConfirm = () => container.querySelector<HTMLButtonElement>('[data-swap-review] button.kk-pf-go')
  if (!ltcConfirm()?.disabled || !recheck() || !text().includes('1Click signature')) throw Error('Unverified Litecoin deposit was executable')
  const ltcOrder = state.quote
  const ltcRecipient = state.toAddress
  const quoteCount = count('getSwapQuote')
  await click(recheck())
  if (!ltcConfirm()?.disabled || !recheck() || !text().includes('still unverified')) throw Error('An unsigned retry enabled a deposit')
  for (const change of [{ network: btc.caip.split('/')[0] }, { address: ltcAddresses.p2wpkh }]) {
    retryIdentity = { ...nearPreview, verdict: 'verified', ...change }
    await click(recheck())
    if (!ltcConfirm()?.disabled || !recheck()) throw Error('A different deposit enabled signing')
  }
  retryIdentity = { ...nearPreview, verdict: 'verified' }
  await click(recheck())
  await until(() => !!container.querySelector('[data-near-deposit="verified"]') && !!ltcConfirm() && !ltcConfirm()?.disabled, 'the valid recheck')
  const retries = calls.filter(c => c.method === 'recheckNearSwapDeposit')
  result.litecoinRecheck = retries.length === 4 && retries.every(c => c.params.quoteId === ltcOrder.quoteId && Object.keys(c.params).length === 1)
    && !recheck() && count('getSwapQuote') === quoteCount && !count('executeSwap')
    && state.quote.quoteId === ltcOrder.quoteId && state.toAddress === ltcRecipient
    && state.quote.quoteExpiresAt === ltcOrder.quoteExpiresAt && state.quote.inboundAddress === ltcOrder.inboundAddress
  nearPreview = undefined
  const otherBtc = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
  const customBtc = { fromAssetDefinition: ltc, fromAsset: ltc.asset, toAssetDefinition: btc, toAsset: btc.asset,
    amount: '0.25', useCustomAddress: true, customToAddress: otherBtc }
  await toInput(customBtc)
  if (!container.querySelector('[data-recipient-warning]')?.textContent?.includes('hasn’t verified')) throw Error('Missing custom BTC caution')
  await toReview(customBtc)
  result.customBitcoinOwnershipUnknown = !!recipientRow()?.textContent?.includes(otherBtc)
    && !!recipientRow()?.textContent?.includes('wallet ownership unverified') && !/not your KeepKey|external address/i.test(text())
    && !container.querySelector('[data-trade-receive-type]') && count('executeSwap') === 0

  const checkRoute = async (name: string, fragment: string, via?: string) => {
    const route = container.querySelector('[data-trade-terms] [data-trade-route]')
    const link = route?.querySelector('a')
    const icon = link?.querySelector('img')
    const href = 'https://docs.keepkey.com/docs/desktop/swap#' + fragment
    if (link?.textContent?.trim() !== name || link.getAttribute('href') !== href ||
        !icon?.src || icon.width < 32 || icon.height < 32 || via && !route?.textContent?.includes(via)) {
      throw Error('Missing route name, logo or guide for ' + name)
    }
    const prior = count('openUrl')
    const quoteId = state.quote.quoteId
    await click(link)
    if (count('openUrl') !== prior + 1 || calls.filter(c => c.method === 'openUrl').at(-1)?.params.url !== href ||
        state.phase !== 'review' || state.quote.quoteId !== quoteId || count('executeSwap')) throw Error('Guide changed the swap')
  }
  viaShapeShift = true
  await toReview({ amount: '0.015' })
  await checkRoute('0x', '0x', 'via ShapeShift')
  viaShapeShift = false

  // A capable device doesn't force NEAR ahead of other providers. On a
  // selected NEAR route the verified proof should flow straight to review.
  const mainnet = { fromAsset: eth.asset, fromAssetDefinition: eth, toAsset: usdt.asset, toAssetDefinition: usdt }
  const oneClick = () => container.querySelector('[data-near-oneclick]')
  const rerender = async () => {
    await act(async () => { root.render(<ChakraProvider value={defaultSystem}><SwapDialog open onClose={() => {}} /></ChakraProvider>) })
    await settle()
  }
  const newQuote = async (previous: string) => until(() => state.phase === 'input' && !!state.quote?.quoteId
    && state.quote.quoteId !== previous, 'a freshly selected route')
  const beforeNear = count('executeSwap')
  const priorId = state.quote.quoteId
  deviceState.capabilities = [37]
  await toInput(mainnet)
  await newQuote(priorId)
  if (state.quote.swapper !== 'relay' || text().includes('NEAR 1Click')) throw Error('1Click offered for Relay')
  const relayId = state.quote.quoteId
  deviceState.capabilities = []
  nearPreview = { address: second, network: 'eip155:1', verdict: 'verified' }
  await toInput({ ...mainnet, amount: '0.02' })
  await newQuote(relayId)
  if (state.quote.swapper !== 'NEAR Intents' || text().includes('NEAR 1Click')) throw Error('1Click offered without firmware support')
  const olderId = state.quote.quoteId
  deviceState.capabilities = [37]
  await rerender()
  await newQuote(olderId)
  if (!oneClick() || Array.from(container.querySelectorAll('label')).some(label => label.textContent?.includes('NEAR 1Click'))) {
    throw Error('Expected automatic 1Click review without an opt-in')
  }
  if (calls.some(c => c.method === 'getSwapQuote' && c.params.preferNearOneClick)) throw Error('Bypassed route selection')
  await command({ kind: 'advance' })
  await until(() => !!container.querySelector('[role="timer"]') && !!container.querySelector('[data-near-deposit="verified"]'), 'signed order review')
  if (!text().includes('14.85 USDT') || !text().includes('0.02 USDT') || !text().includes('0.0001 ETH')) {
    throw Error('Missing 1Click minimum, withdrawal or refund fee')
  }
  if (!calls.filter(c => c.method === 'previewSwapBuild').at(-1)?.params.oneClickReview) throw Error('Preview lost the 1Click proof reference')
  if (!container.querySelector('[data-near-device="clearsign"]') || !text().includes('Ed25519')) throw Error('Missing device and signature evidence')
  await checkRoute('NEAR Intents', 'near-intents')
  const signedId = state.quote.quoteId
  deviceState.capabilities = []
  await rerender()
  await newQuote(signedId)
  if (oneClick() || state.quote.oneClickReview || container.querySelector('[role="timer"]')) throw Error('Kept 1Click after firmware change')
  if (count('executeSwap') !== beforeNear) throw Error('1Click initiated signing without confirmation')
  result.automaticOneClick = true
  nearPreview = undefined

  // H1: an external recipient is red-flagged at the top of the review.
  await toReview({ useCustomAddress: true, customToAddress: external })
  result.customRecipientRowShown = !!recipientRow() && (recipientRow()!.textContent || '').includes(external)
    && recipientRow()!.getAttribute('data-custom-recipient') === 'true' && /Custom recipient · wallet ownership unverified/.test(recipientRow()!.textContent || '')

  // H1: a Relay order that does not pay the entered recipient keeps Confirm locked.
  relayOrderRecipient = () => second
  await toReview({ useCustomAddress: true, customToAddress: external })
  const executesBeforeMismatch = count('executeSwap')
  await click(confirmButton())
  result.relayMismatchLocked = count('executeSwap') === executesBeforeMismatch && confirmButton()?.getAttribute('aria-disabled') === 'true'
  relayOrderRecipient = undefined

  // V6: the user's own KeepKey address pasted as the custom recipient is not "external".
  await toInput({ useCustomAddress: true, customToAddress: owner.toLowerCase() })
  await settle(300)
  result.ownCustomNotExternal = !container.querySelector('[data-recipient-warning]') && text().includes('This is your own KeepKey address')
  await toReview({ useCustomAddress: true, customToAddress: owner.toLowerCase() })
  result.ownCustomReviewNotFlagged = recipientRow()?.getAttribute('data-custom-recipient') === 'false'

  // V1: only tolerances up to 3% are remembered.
  await command({ kind: 'set', slippageBps: 3000 })
  result.highSlippageNotPersisted = localStorage.getItem('swap.slippageBps') !== '3000'
  await command({ kind: 'set', slippageBps: 200 })
  result.lowSlippagePersisted = localStorage.getItem('swap.slippageBps') === '200'

  // V1: above 5% the swap needs an explicit confirmation, then the custom value resets.
  await toReview({ slippageBps: 600 })
  const executesBeforeSlippage = count('executeSwap')
  await click(confirmButton())
  result.highSlippageNeedsConfirm = count('executeSwap') === executesBeforeSlippage
  const ack = container.querySelector('[data-high-slippage-ack] input[type="checkbox"]')
  await click(ack)
  await click(confirmButton())
  await until(() => count('executeSwap') > executesBeforeSlippage, 'the swap after confirming slippage')
  // Bun enforces the same confirmation (swap-quote-lease): the dialog must say it was given.
  result.slippageAckSent = calls.filter(c => c.method === 'executeSwap').at(-1)?.params?.slippageAcknowledged === true
  await settle(200)
  result.customSlippageResetAfterSwap = state?.slippageBps === 100 && localStorage.getItem('swap.slippageBps') !== '600'

  // V14: a fee-gate error for one output clears when the output changes.
  await command({ kind: 'close' })
  await act(async () => { root.render(<ChakraProvider value={defaultSystem}><SwapDialog open onClose={() => {}} /></ChakraProvider>) })
  await settle(200)
  await command({ kind: 'set', fromAssetDefinition: baseEth, fromAsset: baseEth.asset, toAssetDefinition: arbUsdc, toAsset: arbUsdc.asset, amount: '0.01', inputMode: 'crypto' })
  await until(() => /Swap amount too low/.test(text()), 'the fee-gate error')
  await command({ kind: 'set', toAssetDefinition: arbEth, toAsset: arbEth.asset })
  await until(() => !!state?.quote?.quoteId, 'the new pair quote')
  result.outputSwitchClearsError = !/Swap amount too low/.test(text()) && !state?.error
  await toReview({ useCustomAddress: true, customToAddress: external })
  const button = container.querySelector<HTMLButtonElement>('button.kk-pf-go')
  const preparedQuote = state.quote.quoteId
  const beforeLocalClick = count('executeSwap')
  await command({ kind: 'confirm' }) // An old command delivered to this renderer is inert.
  result.localReviewRequired = !!button && !button.disabled && state.phase === 'review'
    && count('executeSwap') === beforeLocalClick
  result.reviewedOutput = container.querySelector('[data-trade-output]')?.textContent?.trim()
  result.reviewedNetwork = container.querySelector('[data-trade-to-network]')?.textContent?.trim()
  result.reviewedRecipient = recipientRow()?.querySelector('dd')?.firstChild?.textContent
  await click(button)
  const signed = calls.filter(c => c.method === 'executeSwap').at(-1)?.params
  result.localClickSignsReviewedQuote = count('executeSwap') === beforeLocalClick + 1
    && signed?.quoteId === preparedQuote && signed?.toCaip === arbEth.caip
    && signed?.toChainId === arbEth.chainId && signed?.toAddressOverride === external


  // Older firmware has Vault-only verification for ETH → ZEC. Keep the
  // signed ETH deposit and the ZEC payout visible and separate.
  await command({ kind: 'close' })
  await rerender()
  deviceState.capabilities = [37]
  const zecFields = { ...mainnet, toAssetDefinition: zec, toAsset: zec.asset }
  nearPreview = { address: second, network: 'eip155:1', verdict: 'unverified' }
  await toReview(zecFields)
  const go = () => container.querySelector<HTMLButtonElement>('[data-swap-review] button.kk-pf-go')
  if (!go()?.disabled || !container.querySelector('[data-near-deposit="unverified"]') ||
      container.querySelector('[data-near-device]')) throw Error('Unverified ETH deposit did not block signing')
  nearPreview = { ...nearPreview, verdict: 'verified' }
  await toReview({ ...zecFields, amount: '0.012' })
  const visibleProof = () => !!container.querySelector('[data-near-device="vault-only"]') &&
    container.querySelector('[data-near-deposit="verified"] bdi')?.textContent === second &&
    text().includes('Ed25519') && !container.querySelector('[data-near-device="clearsign"]')
  if (!visibleProof() || !recipientRow()?.textContent?.includes(zecPayout) ||
      go()?.disabled || state.quote.oneClickReview) throw Error('Missing separate ETH deposit and ZEC payout')
  let release!: () => void
  signingGate = new Promise<void>(resolve => { release = resolve })
  await click(go())
  result.nearEthZec = state.phase === 'signing' && visibleProof()
  await act(async () => { release() })

  // On matched-deposit firmware the same pair must be reviewed on KeepKey.
  // A capability change discards the previous quote, even when 38 stays set.
  await command({ kind: 'close' })
  deviceState.capabilities = [38]
  await rerender()
  await toReview(zecFields)
  if (!visibleProof() || state.quote.nearOrderReview) throw Error('Capability 38 alone enabled matched ETH signing')
  const fallbackId = state.quote.quoteId
  const beforeMatched = count('executeSwap')
  deviceState.capabilities = [38, 39]
  await rerender()
  await newQuote(fallbackId)
  if (!oneClick() || !state.quote.nearOrderReview || state.quote.oneClickReview) throw Error('Missing automatic ETH to ZEC order')
  const proofHash = state.quote.nearOrderReview.proofHash
  const matchedInstructions = () => !!container.querySelector('[data-near-device="clearsign"]') &&
    text().includes('“NEAR 1CLICK” and “Verified deposit” first') && !text().includes('Zcash Output') &&
    !text().includes('One confirmation on the device') && !text().includes('all four screens')
  await command({ kind: 'advance' })
  await until(matchedInstructions, 'deposit-first ETH → ZEC instructions')
  if (go()?.disabled || !recipientRow()?.textContent?.includes(zecPayout) ||
      container.querySelector('[data-near-deposit] bdi')?.textContent !== second ||
      calls.filter(c => c.method === 'previewSwapBuild').at(-1)?.params.nearOrderReview?.proofHash !== proofHash ||
      count('executeSwap') !== beforeMatched) throw Error('ETH to ZEC review lost its order, deposit or payout')
  signingGate = new Promise<void>(resolve => { release = resolve })
  await click(go())
  await act(async () => { listeners['swap-substage']?.({ stage: 'swap-signing',
    tx: { chainId: 1, to: second, value: '0x2386f26fc10000', data: '0x', gasLimit: '0x5208', gasPrice: '0x1', clearSign: false } }) })
  const execution = calls.filter(c => c.method === 'executeSwap').at(-1)?.params
  result.nearEthZecMatched = state.phase === 'signing' && matchedInstructions() && !container.querySelector('[data-device-mirror]') &&
    count('executeSwap') === beforeMatched + 1 && execution.nearOrderReview?.proofHash === proofHash && execution.quoteId === state.quote.quoteId
  await act(async () => { release() })

  await command({ kind: 'close' })
  await rerender()
  await toReview(zecFields)
  const matchedId = state.quote.quoteId
  deviceState.capabilities = [38]
  await rerender()
  await newQuote(matchedId)
  if (oneClick() || state.quote.nearOrderReview || count('executeSwap') !== beforeMatched + 1) throw Error('Stale ETH order survived capability change')

  // Cached LTC is legacy. Selecting a script requests that exact path even
  // on retry, and a slow response cannot overwrite a newer selection.
  await command({ kind: 'close' })
  await rerender()
  const ltcFields = { ...mainnet, toAssetDefinition: ltc, toAsset: ltc.asset }
  const picker = () => container.querySelector<HTMLSelectElement>('[data-swap-receive-type]')
  const accountPicker = () => container.querySelector<HTMLSelectElement>('[data-swap-receive-account]')
  const addButton = () => container.querySelector<HTMLButtonElement>('[data-swap-add-account]')
  const changeSelection = async (input: HTMLSelectElement, value: string) => {
    await act(async () => {
      input.value = value
      input.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await settle()
  }
  const changeScript = (script: string) => changeSelection(picker()!, script)
  const changeAccount = (index: number) => changeSelection(accountPicker()!, String(index))
  const latest = (method: string) => calls.filter(c => c.method === method).at(-1)?.params
  const checkPath = (purpose: number, coin: number, account: number) => {
    const query = latest('btcGetAddress')
    const path = [0x80000000 + purpose, 0x80000000 + coin, 0x80000000 + account, 0, 0]
    if (query.showDisplay || JSON.stringify(query.addressNList) !== JSON.stringify(path)) throw Error('Wrong swap receive path')
  }
  await toInput(ltcFields)
  await newQuote('')
  checkPath(84, 2, 0)
  if (picker()?.value !== 'p2wpkh' || picker()?.options.length !== 3 || state.toAddress !== ltcAddresses.p2wpkh ||
      !container.querySelector('[data-near-desktop-only]') || oneClick()) throw Error('LTC cache or old firmware overrode the selection')
  const initialId = state.quote.quoteId, initialQuotes = count('getSwapQuote')
  let releaseLegacy!: (address: string) => void
  legacyDelay = new Promise(resolve => { releaseLegacy = resolve })
  await changeScript('p2pkh')
  checkPath(44, 2, 0)
  if (state.quote || state.toAddress) throw Error('Previous LTC quote survived the pending derivation')
  await changeScript('p2sh-p2wpkh')
  checkPath(49, 2, 0)
  await act(async () => { releaseLegacy(ltcAddresses.p2pkh) })
  await newQuote(initialId)
  if (count('getSwapQuote') !== initialQuotes + 1 || state.toAddress !== ltcAddresses['p2sh-p2wpkh'] ||
      latest('getSwapQuote').receiveAccount?.scriptType !== 'p2sh-p2wpkh') throw Error('Stale receive address won')
  failNative = true
  await changeScript('p2wpkh')
  await settle(850)
  if (state.quote || state.toAddress || count('getSwapQuote') !== initialQuotes + 1) throw Error('Accepted the wrong script type')
  failNative = false
  await click(Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Get Quote'))
  await newQuote('')
  checkPath(84, 2, 0)
  await changeAccount(2)
  await newQuote('')
  checkPath(84, 2, 2)
  if (accountPicker()?.value !== '2' || state.toAddress !== 'ltc1qqgpqyqszqgpqyqszqgpqyqszqgpqyqsz33r56h' ||
      latest('getSwapQuote').receiveAccount?.accountIndex !== 2) throw Error('Wrong tracked Litecoin account')
  await click(addButton())
  checkPath(84, 2, 3)
  if (accountPicker()?.value !== '3' || latest('addUtxoAccount').level !== 3) throw Error('Failed to add Litecoin account')
  deviceState.isHiddenWallet = true
  await rerender()
  checkPath(84, 2, 0)
  if (accountPicker()?.options.length !== 1 || addButton()) throw Error('Hidden wallet inherited tracked Litecoin accounts')
  deviceState.isHiddenWallet = false
  await rerender()
  result.litecoinReceiveAccounts = true
  await toInput({ ...ltcFields, useCustomAddress: true, customToAddress: ltcAddresses.p2pkh })
  await newQuote('')
  if (picker() || accountPicker() || addButton() || latest('getSwapQuote').receiveAccount || state.toAddress !== ltcAddresses.p2pkh) throw Error('Custom address inherited wallet path')
  result.receiveScriptSelection = true

  deviceState.capabilities = [38, 39]
  await rerender()
  await toInput(ltcFields)
  await newQuote('')
  if (!oneClick() || !state.quote.nearOrderReview || !text().includes('NEAR ClearSign')) throw Error('No ETH to LTC device review')
  await changeScript('p2sh-p2wpkh')
  await newQuote('')
  const ltcId = state.quote.quoteId
  await command({ kind: 'advance' })
  await until(matchedInstructions, 'ETH → LTC matched review')
  const details = container.querySelector('[data-trade-receive-type]')?.textContent
  if (!details?.includes("m/49'/2'/0'/0/0") || !recipientRow()?.textContent?.includes(ltcAddresses['p2sh-p2wpkh']) ||
      latest('previewSwapBuild').toAddressOverride !== ltcAddresses['p2sh-p2wpkh'] || go()?.disabled) throw Error('Wrong LTC review')
  await click(go())
  const ltcExecution = latest('executeSwap')
  result.nearEthLtcMatched = ltcExecution?.quoteId === ltcId && ltcExecution?.receiveAccount?.scriptType === 'p2sh-p2wpkh' &&
    !!ltcExecution?.nearOrderReview && ltcExecution.toAddressOverride === ltcAddresses['p2sh-p2wpkh']

  await command({ kind: 'close' })
  await rerender()
  await toInput({ ...mainnet, toAssetDefinition: btc, toAsset: btc.asset })
  await newQuote('')
  checkPath(49, 0, 2)
  if (picker()?.value !== 'p2sh-p2wpkh' || picker()?.options.length !== 3) throw Error('Bitcoin account or Taproot gate ignored')
  await act(async () => { listeners['btc-accounts-update']?.(btcAccount(true)) })
  await changeScript('p2tr')
  await newQuote('')
  checkPath(86, 0, 2)
  result.bitcoinReceiveAccount = state.toAddress.startsWith('bc1p') && latest('getSwapQuote').receiveAccount?.accountIndex === 2 &&
    count('setBtcSelectedXpub') === 0

  // A late response for account 0 must not replace account 1. Account 0
  // lacks Taproot, so switching to it also changes to its native path.
  const previousBtc = state.quote.quoteId, btcQuotes = count('getSwapQuote')
  let releaseBtc!: (address: string) => void
  btcDelay = new Promise(resolve => { releaseBtc = resolve })
  await changeAccount(0)
  checkPath(84, 0, 0)
  if (picker()?.value !== 'p2wpkh' || picker()?.options.length !== 3 || state.quote || state.toAddress) throw Error('Stale Taproot quote')
  await changeAccount(1)
  await act(async () => { releaseBtc(btcNative[0]) })
  await newQuote(previousBtc)
  checkPath(84, 0, 1)
  if (state.toAddress !== btcNative[1] || latest('getSwapQuote').toAddress !== btcNative[1] ||
      count('getSwapQuote') !== btcQuotes + 1) throw Error('Late Bitcoin account won')
  await changeScript('p2sh-p2wpkh')
  checkPath(49, 0, 1)
  await changeScript('p2wpkh')
  await newQuote('')
  await act(async () => { listeners['btc-accounts-update']?.(btcAccount(true)) })
  if (accountPicker()?.value !== '1' || picker()?.value !== 'p2wpkh') throw Error('Asset page overrode swap choice')

  let finishAdd!: (value: unknown) => void
  addBtcReply = new Promise(resolve => { finishAdd = resolve })
  await click(addButton())
  if (!accountPicker()?.disabled || !addButton()?.disabled || state.toAddress || state.quote) throw Error('Previous recipient visible while adding')
  await act(async () => { finishAdd(btcAccount(true)) }) // No new account returned.
  await settle(850)
  if (state.toAddress || state.quote || accountPicker()?.value !== '' || !text().includes('Account unavailable')) throw Error('Failed add fell back to old address')
  addBtcReply = undefined
  await click(addButton())
  await newQuote('')
  checkPath(84, 0, 3)
  if (state.toAddress !== btcNative[3] || accountPicker()?.value !== '3') throw Error('Failed to use new Bitcoin account')
  result.addReceiveAccount = true

  nearPreview = { address: ltcAddresses.p2pkh, network: ltc.caip.split('/')[0], verdict: 'verified' }
  await toInput({ fromAssetDefinition: ltc, fromAsset: ltc.asset, toAssetDefinition: btc, toAsset: btc.asset, amount: '0.25' })
  await changeAccount(1)
  await newQuote('')
  checkPath(84, 0, 1)
  const selectedQuote = state.quote.quoteId
  const exactInput = container.querySelector('[data-expected-output]')?.textContent === '0.00021569 BTC' &&
    container.querySelector('[data-swap-min-receive]')?.textContent?.includes('0.00021353 BTC')
  await command({ kind: 'advance' })
  await until(() => !!go() && !go()?.disabled, 'LTC to BTC account review')
  const btcSummary = container.querySelector('[data-trade-receive-type]')?.textContent
  result.bitcoinPayoutPrecision = exactInput && container.querySelector('[data-trade-output]')?.textContent === '0.00021569 BTC' &&
    container.querySelector('[data-trade-terms]')?.textContent?.includes('0.00021353 BTC')
  if (!btcSummary?.includes("m/84'/0'/1'/0/0") || !btcSummary.includes('Account 1') ||
      !recipientRow()?.textContent?.includes(btcNative[1])) throw Error('Bitcoin review lost the selected account')
  const paymentOnly = () => container.querySelector('[data-near-device="vault-only"]')?.textContent?.includes('without a separate NEAR confirmation')
  if (!paymentOnly()) throw Error('Missing payment-only explanation for Litecoin')
  let rejectPayment!: (reason: Error) => void
  signingGate = new Promise<void>((_, reject) => { rejectPayment = reject })
  await click(go())
  for (const method of ['getSwapQuote', 'previewSwapBuild', 'executeSwap']) {
    const params = latest(method)
    if (params.receiveAccount?.accountIndex !== 1 || params.receiveAccount.scriptType !== 'p2wpkh' ||
        (method === 'getSwapQuote' ? params.toAddress : params.toAddressOverride) !== btcNative[1]) throw Error('Wrong destination for ' + method)
  }
  result.ltcToBitcoinAccountReview = latest('executeSwap').quoteId === selectedQuote && count('setBtcSelectedXpub') === 0
  const close = () => container.querySelector<HTMLButtonElement>('button[data-swap-close]')
  const deviceSide = container.querySelector('[data-swap-signing] .kk-pf-left')
  const payment = deviceSide?.querySelector('[data-oled-screen]')?.textContent
  result.litecoinPaymentSketch = payment === 'Send 0.25 LTC to' + ltcAddresses.p2pkh &&
    !deviceSide?.textContent?.includes('BTC') && !deviceSide?.textContent?.includes('CONFIRM SWAP')
  if (state.phase !== 'signing' || !paymentOnly() || close()?.querySelector('path')?.getAttribute('d') !== 'm6 6 12 12M18 6 6 18' ||
      !close()?.title.includes('cancel the signing request') || text().includes('Closing this view does not cancel')) throw Error('Missing signing X or incorrect instructions')
  await click(close())
  await click(close())
  result.litecoinCloseWaitsForDevice = state.phase === 'signing' && !!container.querySelector('[data-swap-cancelling]') &&
    close()?.disabled && count('cancelForegroundDeviceOperation') === 1 && latest('cancelForegroundDeviceOperation')?.swapQuoteId === selectedQuote
  await act(async () => { rejectPayment(new Error('Action cancelled')) })
  await until(() => state.phase === 'input' && !state.quote && !state.txid, 'Litecoin prompt cancelled and quote cleared')
  signingGate = undefined

  // A ZEC order can expire after approval. Neither a fresh quote nor a new
  // preview may launch until the user explicitly requests a replacement.
  await command({ kind: 'close' })
  deviceState.capabilities = [38]
  await rerender()
  nearPreview = { address: 't1UQj3VcPE37vxXNmBJzKxDkW8LNX9bGTEc', network: zec.caip.split('/')[0], verdict: 'verified' }
  for (const reason of ['NEAR_ZCASH_REVIEW_EXPIRED', 'Swap quote has expired. Review a new quote before signing.']) {
    const matched = reason.startsWith('NEAR_')
    deviceState.capabilities = matched ? [38, 39] : [38]
    expiration = reason
    await toReview({ fromAsset: zec.asset, fromAssetDefinition: zec, toAsset: eth.asset, toAssetDefinition: eth })
    if ((matched ? !matchedInstructions() : !text().includes('Zcash Output')) || !text().includes('Verified deposit') || text().includes('One confirmation on the device') ||
        !container.querySelector('[data-near-device="clearsign"]') || !go() || go()?.disabled) throw Error('Missing Zcash review instructions')
    const oldId = state.quote.quoteId
    const quotes = count('getSwapQuote'), previews = count('previewSwapBuild'), executions = count('executeSwap')
    await click(go())
    await until(() => !!container.querySelector('[data-near-expired] [role="alert"]'), 'NEAR expiration')
    await settle(450)
    if (state.quote || state.previewBuild || go() || !text().includes('expired') ||
        text().includes('did not broadcast') !== reason.startsWith('NEAR_') ||
        count('getSwapQuote') !== quotes || count('previewSwapBuild') !== previews ||
        count('executeSwap') !== executions + 1) throw Error('NEAR expiration silently retried or retained stale information')
    await click(container.querySelector('[data-near-expired] .kk-pf-go'))
    await newQuote(oldId)
    if (count('getSwapQuote') !== quotes + 1 || count('executeSwap') !== executions + 1)
      throw Error('Explicit requote must not sign')
  }
  result.nearZecExpiry = true
} catch (error: any) {
  result.error = error?.message || String(error)
} finally {
  await act(async () => root.unmount())
}
console.log('SWAP_DIALOG_REVIEW_RESULT ' + JSON.stringify(result))
