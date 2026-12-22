// The actual SwapDialog review → approve → swap path with synthetic RPC replies: no wallet, device or network.
import { JSDOM } from 'jsdom'
import { mock } from 'bun:test'
import { retryWhileDeviceBusy } from '../../src/shared/device-access-error'
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const BUSY = 'KeepKey is busy with another request. Wait for it to finish, then try again.'
const owner = '0x000000000000000000000000000000000000dEaD'
const token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const usdc = { asset: 'BASE.USDC', chainId: 'base', symbol: 'USDC', name: 'USD Coin', chainFamily: 'evm', decimals: 6, caip: `eip155:8453/erc20:${token}`, contractAddress: token }
const eth = { asset: 'BASE.ETH', chainId: 'base', symbol: 'ETH', name: 'Ethereum', chainFamily: 'evm', decimals: 18, caip: 'eip155:8453/slip44:60' }
const spender = '0x0000000000001ff3684f28c67538d4d072c22734'
let serial = 0
let reducedOutput: string | undefined
const quote = () => {
  const n = ++serial
  return {
    quoteId: `quote-${n}`, quoteCreatedAt: Date.now(), quoteExpiresAt: Date.now() + 60_000,
    expectedOutput: reducedOutput ?? (0.04 + n / 10_000).toFixed(4), minimumOutput: '0.039', inboundAddress: spender, memo: '',
    fees: { affiliate: '0', outbound: '0', totalBps: 0 }, estimatedTime: 30, slippageBps: 100,
    integration: 'zeroex', swapper: '0x', relayTx: { to: spender, data: `0x2213bc0b${String(n).padStart(8, '0')}`, value: '0', chainId: 8453 },
    risk: { tier: 'small', blocked: false, warning: false, requiresAcknowledgment: false, quoteMaxAgeMs: 60_000, allowancePct: 1 },
  }
}
const approveTx = { chainId: 8453, to: token, data: '0x095ea7b3' + spender.slice(2).padStart(64, '0') + (100_000_000).toString(16).padStart(64, '0'), value: '0x0', gasLimit: '0x13880', nonce: '0x1' }
const preview = (params: any) => ({
  approveTx, unsignedTx: { chainId: 8453, to: spender, data: params.relayTx?.data, value: '0x0', gasLimit: '0xaae60', nonce: '0x2' },
  allowance: { current: '0', required: '100', sufficient: false, spender, tokenContract: token },
  balance: { current: '1000', required: '100', sufficient: true, tokenContract: token },
})

const calls: { method: string; params: any; at: number }[] = []
let previewBusy = 0
let previewGate: Promise<void> | undefined
let execute: Array<() => Promise<unknown>> = []
let acceptCancel = true
let state: any = null
const listeners: Record<string, ((message: any) => void) | undefined> = {}
// The real rpcRequest waits out a busy KeepKey until the caller's isCurrent() is false.
const reply = async (method: string, params: any) => {
    calls.push({ method, params, at: Date.now() })
    switch (method) {
      case 'getSwapAssets': return [usdc, eth]
      case 'getBalances': case 'getCustomTokens': return []
      case 'getCachedBalances': return null
      case 'getSwapHealth': return { fetchedAt: Date.now(), integrations: [] }
      case 'getSwapQuote': return quote()
      case 'previewSwapBuild':
        if (previewBusy > 0) { previewBusy--; throw new Error(BUSY) }
        if (previewGate) await previewGate
        return preview(params)
      case 'executeSwap': { const next = execute.shift(); if (!next) throw new Error('unexpected executeSwap'); return next() }
      case 'cancelForegroundDeviceOperation': return { ok: acceptCancel }
      default: return {}
    }
}
mock.module('../../src/mainview/lib/rpc', () => ({
  rpcRequest: (method: string, params: any, _timeoutMs?: number, isCurrent: () => boolean = () => true, onBusy?: () => void) =>
    retryWhileDeviceBusy(() => reply(method, params), isCurrent, 500, onBusy),
  rpcFire(method: string, payload: any) { if (method === 'publishSwapUiState') state = payload },
  onRpcMessage: (name: string, handler: (message: any) => void) => { listeners[name] = handler; return () => { if (listeners[name] === handler) listeners[name] = undefined } },
}))
// Hook results are stable across renders, as the real hooks' state is.
const evm = { evmAddresses: { addresses: [{ addressIndex: 0, address: owner }], selectedIndex: 0, totalBalanceUsd: 0 }, initialLoaded: true, refresh: async () => {}, selectIndex() {} }
const deviceState = { firmwareVersion: '7.14.2' }
mock.module('../../src/mainview/hooks/useEvmAddresses', () => ({ useEvmAddresses: () => evm }))
mock.module('../../src/mainview/hooks/useDeviceState', () => ({ useDeviceState: () => deviceState }))
const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n')
const { SwapDialog } = await import('../../src/mainview/components/SwapDialog')

const container = document.createElement('div'); document.body.appendChild(container)
const root = createRoot(container)
const text = () => container.textContent || ''
const seen: string[] = [] // everything the dialog ever showed, sampled while waiting
const settle = async (ms = 50) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }); seen.push(text(), String(state?.error ?? '')) }
const until = async (condition: () => boolean, label: string, ms = 15_000) => {
  for (const started = Date.now(); !condition();) {
    if (Date.now() - started > ms) throw new Error(`Timed out waiting for ${label}; phase=${state?.phase} error=${state?.error}`)
    await settle()
  }
}
const command = async (cmd: any) => { await act(async () => { listeners['swap-cmd']!(cmd) }); await settle() }
const reviewButton = () => container.querySelector<HTMLButtonElement>('[data-swap-review] .kk-pf-foot button.kk-pf-go')
const updatedQuoteReady = () => {
  const button = reviewButton()
  return !!button && button.hasAttribute('data-confirm-updated-quote') && button.textContent?.trim() === 'Confirm updated quote'
    && !button.disabled && button.getAttribute('aria-disabled') === 'false'
    && button.getAttribute('aria-busy') !== 'true' && !button.querySelector('.kk-pf-spin')
    && !state.error && !/Dismiss/i.test(text())
}
const confirmLocally = async () => {
  const button = reviewButton()
  if (!button || button.disabled) throw new Error('Local swap confirmation is unavailable')
  await act(async () => { button.click() })
  await settle()
}
const count = (method: string) => calls.filter(call => call.method === method).length
const shown = (needle: RegExp) => seen.some(sample => needle.test(sample))
const toReview = async () => {
  seen.length = 0
  await command({ kind: 'set', fromAssetDefinition: usdc, fromAsset: usdc.asset, toAssetDefinition: eth, toAsset: eth.asset, amount: '100', inputMode: 'crypto' })
  await until(() => !!state?.quote?.quoteId && state.phase === 'input', 'a quote')
  await command({ kind: 'advance' })
  await until(() => state?.phase === 'review' && !!state?.previewBuild?.unsignedTx, 'a built payload')
}
const result: Record<string, unknown> = {}
let closed = 0
try {
  await act(async () => { root.render(<ChakraProvider value={defaultSystem}><SwapDialog open onClose={() => { closed++ }} /></ChakraProvider>) })
  await until(() => !!listeners['swap-cmd'], 'the swap command listener')

  // 1. The reported failure: the payload build meets a KeepKey still held by another request.
  previewBusy = 2
  const previewsBefore = count('previewSwapBuild')
  await toReview()
  result.previewWaitsOutBusyDevice = count('previewSwapBuild') - previewsBefore === 3
  result.previewBusyNeverShown = !shown(/Build preview failed|busy with another request/)

  // 2. Execute meets a busy KeepKey, then the quote ages out while the approval confirms.
  const reviewed = state.quote
  const quotesBefore = count('getSwapQuote')
  execute = [
    async () => { throw new Error(BUSY) },
    async () => {
      for (const stage of ['approve-signing', 'approve-broadcasting', 'approve-waiting-receipt', 'swap-signing']) await act(async () => { listeners['swap-substage']?.({ stage }) })
      throw new Error('The approval was sent, but the swap quote expired while it confirmed. Get a new quote to finish the swap.')
    },
  ]
  seen.length = 0
  await confirmLocally()
  await until(() => state?.phase === 'review' && state?.quote?.quoteId !== reviewed.quoteId && !!state?.previewBuild?.unsignedTx, 'a fresh quote to review')
  const executes = calls.filter(call => call.method === 'executeSwap')
  result.executeWaitsOutBusyDevice = executes.length === 2 && executes[0].params.quoteId === reviewed.quoteId && executes[1].params.quoteId === reviewed.quoteId
  result.agedQuoteRequotedOnce = count('getSwapQuote') - quotesBefore === 1
  const rebuilt = calls.filter(call => call.method === 'previewSwapBuild' && call.at >= executes[1].at)
  result.payloadBuiltOnlyForFreshQuote = rebuilt.length === 1 && rebuilt[0].params.relayTx.data === state.quote.relayTx.data
  result.reviewAsksForOneConfirm = updatedQuoteReady()
  result.expiryAndBusyNeverShown = !shown(/quote expired|quote has expired|busy with another request/i)

  // 3. Cancel while waiting for a busy KeepKey: no execution starts afterwards.
  const updatedId = state.quote.quoteId
  execute = Array.from({ length: 50 }, () => async () => { throw new Error(BUSY) })
  const executesBeforeCancel = count('executeSwap')
  seen.length = 0
  await confirmLocally()
  await until(() => state?.phase === 'approving' && count('executeSwap') - executesBeforeCancel >= 2, 'an execution waiting on the KeepKey')
  result.localClickUsesUpdatedQuote = calls.filter(call => call.method === 'executeSwap').slice(executesBeforeCancel)
    .every(call => call.params.quoteId === updatedId)
  const cancel = container.querySelector('button[aria-label="Cancel"]')
  await act(async () => { cancel?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await until(() => state?.phase === 'review', 'the cancelled review')
  const afterCancel = count('executeSwap')
  await settle(1_200)
  result.cancelEndsDeviceWait = !!cancel && count('executeSwap') === afterCancel
  result.busyOwnerUntouched = count('cancelForegroundDeviceOperation') === 0
  result.cancelMessageKept = /Swap cancelled/.test(String(state.error)) && !shown(/busy with another request/)

  // 4. Cancel aged the quote. The replacement pays less and needs its own preview and click.
  await until(() => !!state?.previewBuild?.unsignedTx, 'the rebuilt payload after cancel')
  execute = []
  const staleQuote = state.quote, executesBeforeStale = count('executeSwap')
  reducedOutput = '0.0392'
  let releasePreview!: () => void
  previewGate = new Promise<void>(resolve => { releasePreview = resolve })
  await confirmLocally()
  await until(() => state?.quote?.quoteId !== staleQuote.quoteId && !!reviewButton()?.querySelector('.kk-pf-spin'), 'the rebuilding quote')
  const rebuilding = reviewButton()!
  result.lockedDuringRebuild = rebuilding.disabled && rebuilding.getAttribute('aria-busy') === 'true'
  await act(async () => { rebuilding.click(); releasePreview() })
  await until(() => state?.phase === 'review' && state?.quote?.quoteId !== staleQuote.quoteId && !!state?.previewBuild?.unsignedTx, 'a refreshed quote')
  result.agedConfirmRefreshesWithoutExecuting = count('executeSwap') === executesBeforeStale
  const drop = ((1 - Number(reducedOutput) / Number(staleQuote.expectedOutput)) * 100).toFixed(2)
  result.dropRequiresNewConfirm = updatedQuoteReady() && text().includes(`dropped ${drop}%`)

  // 5. Other failures are still reported and never retried.
  const reducedId = state.quote.quoteId
  execute = [async () => { throw new Error('Insufficient funds for gas') }]
  await confirmLocally()
  await until(() => state?.phase === 'review' && /Not enough gas/.test(String(state?.error)), 'the gas error')
  result.otherErrorsSurface = count('executeSwap') - executesBeforeStale === 1
    && calls.filter(call => call.method === 'executeSwap').at(-1)?.params.quoteId === reducedId

  // 6. A held confirmation is a device timeout. Never repeat its execution.
  await until(() => !!state?.previewBuild?.unsignedTx, 'payload after the gas error')
  const beforeHold = count('executeSwap')
  await confirmLocally()
  await until(() => state?.quote?.quoteId !== reducedId && updatedQuoteReady(), 'new review before device wait')
  execute = [async () => { throw new Error('KeepKey device timed out during device response after 300000ms. Unplug and reconnect your KeepKey before trying again.') }]
  await confirmLocally()
  await until(() => state?.phase === 'review' && !!state?.error, 'held confirmation timed out')
  result.heldReviewRequiresHistoryCheck = /KeepKey review timed out.*check History/i.test(state.error)
    && !/network error|no transaction was sent/i.test(state.error) && count('executeSwap') === beforeHold + 1

  // 7. Sending a Cancel is not proof that a signing request has finished.
  const holdExecution = async () => {
    const previous = state.quote.quoteId
    await until(() => !!state?.previewBuild?.unsignedTx, 'payload before another device wait')
    await confirmLocally()
    await until(() => state?.quote?.quoteId !== previous && updatedQuoteReady(), 'refreshed order before signing')
    let reject!: (reason: Error) => void
    let resolve!: (receipt: { txid: string }) => void
    execute = [() => new Promise((ok, fail) => { resolve = ok; reject = fail })]
    await confirmLocally()
    await until(() => state?.phase === 'approving', 'an admitted signing request')
    return { resolve, reject, id: state.quote.quoteId }
  }
  const cancelButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')
  const held = await holdExecution()
  await act(async () => { cancelButton()?.click() })
  const sent = calls.filter(c => c.method === 'cancelForegroundDeviceOperation')
  result.scopedToSigningQuote = sent.length === 1 && sent[0]?.params?.swapQuoteId === held.id
  result.waitsForDevice = state.phase === 'approving' && /Cancelling/.test(text()) && /do not confirm/i.test(text())
    && !/Swap cancelled/i.test(text()) && !cancelButton()
  await act(async () => { held.reject(new Error('Action cancelled')) })
  await until(() => state.phase === 'review', 'device acknowledged Cancel')
  result.acknowledgedCancel = /Swap cancelled/.test(state.error)

  // 8. A token approval is already on the network. Keep the next prompt
  // visible, then let Escape cancel that prompt and wait for acknowledgement.
  const closeButton = () => container.querySelector<HTMLButtonElement>('[data-swap-close]')!
  const escape = async () => act(async () => {
    container.querySelector('[data-swap-panel]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  const closing = await holdExecution()
  await command({ kind: 'close' })
  for (const stage of ['approve-broadcasting', 'approve-waiting-receipt']) {
    await act(async () => { listeners['swap-substage']?.({ stage, quoteId: closing.id }) })
    if (!closeButton().disabled) throw Error('Approval could leave an unattended signing request')
    await act(async () => { closeButton().click() })
    await escape()
  }
  result.approvalKeepsOwner = closed === 0 && count('cancelForegroundDeviceOperation') === sent.length
  await act(async () => { listeners['swap-substage']?.({ stage: 'swap-signing', quoteId: closing.id }) })
  await escape()
  await escape()
  const cancelled = calls.filter(c => c.method === 'cancelForegroundDeviceOperation')
  result.escapeAwaitsCancellation = closed === 0 && closeButton().disabled && !!container.querySelector('[data-swap-cancelling]') &&
    cancelled.length === sent.length + 1 && cancelled.at(-1)?.params?.swapQuoteId === closing.id
  await act(async () => { closing.reject(new Error('KeepKey request cancelled')) })
  await until(() => closed === 1 && state.phase === 'input' && !state.quote, 'close after confirmed cancellation')
  await toReview()

  // 9. Do not claim cancellation if the backend no longer owns this request.
  // A receipt that beats a close request must still appear.
  execute = [async () => { throw Error('Insufficient funds for gas') }]
  await confirmLocally()
  await until(() => state.phase === 'review' && !!state.error, 'fresh review after closing')
  const racing = await holdExecution()
  acceptCancel = false
  await act(async () => { closeButton().click() })
  result.refusalVisible = closed === 1 && state.phase === 'approving' && /could not confirm cancellation/i.test(text()) && !/Swap cancelled/i.test(text())
  await act(async () => { listeners['swap-substage']?.({ stage: 'swap-broadcasting', quoteId: racing.id }) })
  result.broadcastCannotCancel = !cancelButton() && /Broadcasting/i.test(text())
  await act(async () => { racing.resolve({ txid: 'f'.repeat(64) }) })
  await until(() => state.phase === 'submitted', 'receipt won a race with Cancel')
  result.receiptWins = closed === 1 && state.txid === 'f'.repeat(64) && !/Swap cancelled/i.test(text())
  const beforeReceiptClose = count('cancelForegroundDeviceOperation')
  await act(async () => { closeButton().click() })
  result.receiptCloseLeavesDeviceAlone = closed === 2 && count('cancelForegroundDeviceOperation') === beforeReceiptClose
} catch (error: any) {
  result.error = error?.message || String(error)
} finally {
  await act(async () => root.unmount())
}
console.log('SWAP_DIALOG_DEVICE_WAIT_RESULT ' + JSON.stringify(result))
