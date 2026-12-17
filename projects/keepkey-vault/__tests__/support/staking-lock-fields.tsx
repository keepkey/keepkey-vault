// KEEPKEY-306: the real StakingPanel stake/unstake dialogs. While a build is pending no
// field can change; the review shows exactly what was built (validator, amount, memo);
// a build from a closed session is ignored. Deferred synthetic builds; no device or network.
import { JSDOM } from 'jsdom'
import { stakingBuild } from './staking-build'
import { expect, mock } from 'bun:test'
import * as React from 'react'
import { CHAINS } from '../../src/shared/chains'

const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'localStorage']) {
  ;(globalThis as any)[key] = key === 'window' ? dom.window : (dom.window as any)[key]
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const A = 'cosmosvaloper1sjllsnramtg3ewxqwwrwjxfgc4n4ef9u2lcnj0'
const B = 'cosmosvaloper14lultfckehtszvzw4ehu0apvsr77afvyju5zzy'
let positions = [
  { type: 'delegation', validatorAddress: 'cosmosvaloper1first', validator: 'First', balance: '3', ticker: 'ATOM' },
  { type: 'delegation', validatorAddress: 'cosmosvaloper1second', validator: 'Second', balance: '5', ticker: 'ATOM' },
]
const builds: Array<{ method: string; params: any; resolve: (value: any) => void; reject: (error: Error) => void }> = []
const signs: typeof builds = []
const broadcasts: typeof builds = []
let positionReads = 0
let signingTimeout: (() => void) | undefined
const originalTimeout = globalThis.setTimeout
globalThis.setTimeout = ((fn: () => void, ms: number, ...args: unknown[]) => {
  if (ms === 120000) signingTimeout = fn
  return originalTimeout(fn, ms, ...args)
}) as typeof setTimeout
const unexpected: string[] = []
mock.module('../../src/mainview/lib/rpc', () => ({
  onRpcMessage: () => () => {},
  rpcRequest: async (method: string, params: any) => {
    switch (method) {
      case 'getStakingPositions': positionReads++; return positions
      case 'cancelForegroundDeviceOperation': return { ok: true }
      case 'cosmosSignTx': case 'broadcastTx':
        return new Promise((resolve, reject) => (method === 'cosmosSignTx' ? signs : broadcasts).push({ method, params, resolve, reject }))
      case 'buildDelegateTx': case 'buildUndelegateTx':
        return new Promise((resolve, reject) => builds.push({ method, params, resolve, reject }))
      default: unexpected.push(method); throw new Error(method)
    }
  },
}))
globalThis.fetch = (() => { throw new Error('Unexpected network request') }) as typeof fetch
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ChakraProvider, defaultSystem } = await import('@chakra-ui/react')
await import('../../src/mainview/i18n/index')
const { StakingPanel } = await import('../../src/mainview/components/StakingPanel')
const host = document.querySelector('main')!
const root = createRoot(host)
const cosmos = CHAINS.find(c => c.id === 'cosmos')!
await act(async () => {
  root.render(<ChakraProvider value={defaultSystem}><StakingPanel chain={cosmos} priceUsd={8} address="cosmos1test" availableBalance="12" /></ChakraProvider>)
})
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
await settle()
const buttons = () => [...document.querySelectorAll('button')]
const find = (label: string) => buttons().find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)
  ?? buttons().find(b => b.textContent?.trim().startsWith(label))
const click = async (label: string) => { const b = find(label); if (!b) throw new Error(`Missing ${label}`); await act(async () => { b.click() }); await settle() }
const amountField = () => document.querySelector<HTMLInputElement>('.kk-amount-field input')!
const validatorField = () => document.querySelector<HTMLInputElement>('input[placeholder="cosmosvaloper..."]')!
const memoField = (memo: string) => document.querySelector<HTMLInputElement>(`input[placeholder="${memo}"]`)!
const select = () => document.querySelector<HTMLSelectElement>('select')!
const set = (el: HTMLInputElement | HTMLSelectElement, value: string, event = 'input') => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event(event, { bubbles: true }))
})
/** The value next to a review label, e.g. Amount → "1 ATOM". */
const review = (label: string) => {
  const node = [...document.querySelectorAll('p, span, div')].find(n => n.children.length === 0 && n.textContent?.trim() === label && n.nextElementSibling)
  return node?.nextElementSibling?.textContent
}
const reviewOf = () => ({ amount: review('Amount'), validator: review('Validator'), memo: review('Memo') ?? null, sign: !!find('Sign') })
const out: Record<string, unknown> = {}

// ── Stake ──
await click('Delegate')
await click(A.slice(0, 20))
await set(amountField(), '1')
await set(memoField('Delegation via KeepKey Desktop'), 'first memo')
await click('Build')
const delegateLocked = {
  validator: validatorField().disabled, examples: buttons().filter(b => b.textContent?.startsWith('cosmosvaloper1')).every(b => b.disabled),
  memo: memoField('Delegation via KeepKey Desktop').disabled, amount: amountField().disabled,
}
// Try every field anyway: React must not apply any of it.
await set(validatorField(), B)
const example = buttons().find(b => b.textContent?.startsWith(B.slice(0, 20)))!
await act(async () => { example.click() })
await set(memoField('Delegation via KeepKey Desktop'), 'changed memo')
await set(amountField(), '2')
await act(async () => builds.at(-1)!.resolve(stakingBuild(builds.at(-1)!))); await settle()
out.delegate = { locked: delegateLocked, built: { validator: builds.at(-1)!.params.validatorAddress, amount: builds.at(-1)!.params.amount, memo: builds.at(-1)!.params.memo }, review: reviewOf() }
await click('Cancel')

// Close during a pending build, reopen: the old build lands nowhere (success and failure).
for (const outcome of ['resolve', 'reject'] as const) {
  await click('Delegate')
  await click(A.slice(0, 20)); await set(amountField(), '1'); await click('Build')
  await click('Cancel')
  await click('Delegate')
  const stale = builds.at(-1)!
  await act(async () => outcome === 'resolve' ? stale.resolve(stakingBuild(stale)) : stale.reject(new Error('stale failure'))); await settle()
  out[`delegateStale_${outcome}`] = { sign: !!find('Sign'), error: document.body.textContent!.includes('stale failure'), building: !!find('Building...'), validator: validatorField()?.value ?? null }
  await click('Cancel')
}

// ── Unstake ──
await click('Undelegate')
await set(select(), 'cosmosvaloper1first', 'change')
await set(amountField(), '1')
await set(memoField('Undelegation via KeepKey Desktop'), 'unstake memo')
await click('Build')
const undelegateLocked = { delegation: select().disabled, memo: memoField('Undelegation via KeepKey Desktop').disabled, amount: amountField().disabled }
await set(select(), 'cosmosvaloper1second', 'change')
await set(memoField('Undelegation via KeepKey Desktop'), 'changed memo')
await act(async () => builds.at(-1)!.resolve(stakingBuild(builds.at(-1)!))); await settle()
const built = builds.at(-1)!.params
out.undelegate = { locked: undelegateLocked, built: { validator: built.validatorAddress, amount: built.amount, memo: built.memo }, review: reviewOf() }
// The delegation list reloads while the review is open and the built delegation is gone.
positions = [positions[1]]
await click('Refresh staking')
out.undelegateAfterReload = reviewOf()
await click('Cancel')

for (const outcome of ['resolve', 'reject'] as const) {
  await click('Undelegate')
  await set(select(), 'cosmosvaloper1second', 'change'); await set(amountField(), '1'); await click('Build')
  await click('Cancel')
  await click('Undelegate')
  const stale = builds.at(-1)!
  await act(async () => outcome === 'resolve' ? stale.resolve(stakingBuild(stale)) : stale.reject(new Error('stale failure'))); await settle()
  out[`undelegateStale_${outcome}`] = { sign: !!find('Sign'), error: document.body.textContent!.includes('stale failure'), building: !!find('Building...'), selected: select()?.value ?? null }
  await click('Cancel')
}

// A MAX review must use the precise message and fee produced by the real builder.
await click('Delegate')
await click(A.slice(0, 20))
await click('MAX')
await set(memoField('Delegation via KeepKey Desktop'), '  a   b  ')
await click('Build')
const noFetch = globalThis.fetch
globalThis.fetch = (async () => Response.json({ balances: [{ denom: 'uatom', amount: '12000000' }] })) as typeof fetch
const { buildCosmosStakingTx } = await import('../../src/bun/txbuilder/cosmos')
const { fee, ...unsignedTx } = await buildCosmosStakingTx({
  GetAccountInfo: async () => ({ data: { account: { account_number: '1', sequence: '1' } } }),
}, cosmos, { ...builds.at(-1)!.params, fromAddress: 'cosmos1test', type: 'delegate' })
globalThis.fetch = noFetch
await act(async () => builds.at(-1)!.resolve({ fee, unsignedTx }))
expect(reviewOf()).toEqual({ amount: '11.99 ATOM (MAX)', validator: A, memo: '  a   b  ', sign: true })
expect(review('Fee')).toBe('0.005 ATOM')
await click('Cancel')

async function prepare(action: 'Delegate' | 'Undelegate', amount: string) {
  await click(action)
  if (action === 'Delegate') await click((amount === '1' ? A : B).slice(0, 20))
  else await set(select(), 'cosmosvaloper1second', 'change')
  await set(amountField(), amount)
  await click('Build')
  return builds.at(-1)!
}
async function openReview(action: 'Delegate' | 'Undelegate', amount: string) {
  const call = await prepare(action, amount)
  const built = stakingBuild(call)
  await act(async () => call.resolve(built))
  expect(review('Amount')).toBe(amount + ' ATOM')
  return built.unsignedTx
}
const dismiss = (button: string) => act(async () => {
  // Click the dialog backdrop while a device request is pending.
  find(button)!.parentElement!.parentElement!.previousElementSibling!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
})
for (const action of ['Delegate', 'Undelegate'] as const) {
  const wrong = await prepare(action, '1')
  const changed = stakingBuild(wrong)
  changed.unsignedTx.tx.msg[0].value.validator_address = 'other'
  await act(async () => wrong.resolve(changed))
  expect(find('Sign')).toBeUndefined()
  expect(find('Build')?.disabled).toBe(false)
  await click('Cancel')

  // Simulate a signature already in transit when the user cancels.
  await openReview(action, '1')
  await click('Sign')
  await click('Cancel')
  await act(async () => signs.at(-1)!.resolve({ tag: 'cancelled' }))
  expect(find('Broadcast')).toBeUndefined()
  expect(find('Sign')?.disabled).toBe(false)
  await click('Cancel')

  for (const outcome of ['resolve', 'reject'] as const) {
    await openReview(action, '1')
    await click('Sign')
    const staleSign = signs.at(-1)!
    const staleTimeout = signingTimeout!
    await dismiss('Signing...')
    const current = await openReview(action, '2')
    await act(async () => {
      staleTimeout()
      if (outcome === 'resolve') staleSign.resolve({ tag: 'old signature' })
      else staleSign.reject(new Error('old signing failure'))
    })
    expect(document.body.textContent).not.toContain('Still waiting')
    expect(document.body.textContent).not.toContain('old signing failure')
    expect(find('Broadcast')).toBeUndefined()
    await click('Sign')
    expect(signs.at(-1)!.params).toBe(current)
    const signature = { tag: 'current signature' }
    await act(async () => signs.at(-1)!.resolve(signature))
    await click('Broadcast')
    const staleBroadcast = broadcasts.at(-1)!
    expect(staleBroadcast.params.signedTx).toBe(signature)
    await dismiss('Broadcasting...')
    await openReview(action, '1')
    const before = positionReads
    await act(async () => {
      if (outcome === 'resolve') staleBroadcast.resolve({ txid: 'old transaction id' })
      else staleBroadcast.reject(new Error('old broadcast failure'))
    })
    expect(positionReads).toBe(before)
    expect(find('Sign')?.disabled).toBe(false)
    expect(document.body.textContent).not.toContain('old broadcast failure')
    expect(document.body.textContent).not.toContain('old transaction id')
    await click('Cancel')
  }
}
globalThis.setTimeout = originalTimeout

out.unexpected = unexpected
await act(async () => { root.unmount() })
dom.window.close()
console.log(JSON.stringify(out))
