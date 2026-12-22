import { expect, test } from 'bun:test'
import { explainTronHalt } from '../src/bun/swap-provider-reasons'
import { parseSwapQuoteError } from '../src/bun/swap-parsing'
const message = 'THORChain has paused trading for this route. No alternative swap route is currently available.'
const params = { fromCaip: 'tron:0x2b6653dc/slip44:195', toCaip: 'tron:0x2b6653dc/token:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', amount: '44.2942' }
test('reads the actual minimum and ignores internal gateway diagnostics', () => {
  const details = { reason: 'trading_halted', providers: ['thorchain'], attempts: [
    { provider: 'nearIntents', status: 'unavailable', reason: 'NEAR Intents: provider HTTP 400: Temporary swap limits: minimum swap amount is $125' },
    { provider: 'relay', status: 'unavailable', reason: 'https://private-host/' }] }
  expect(parseSwapQuoteError({ response: { text: JSON.stringify({ error: { message, details } }) } })).toBe('THORChain reported a trading pause for this pair. NEAR 1Click requires at least $125 for this swap.')
})
test('legacy halt uses the exact TRX input in an anonymous dry quote', async () => {
  let body: any
  const fetcher = async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body))
    return Response.json({ message: 'Temporary swap limits: minimum swap amount is $100' }, { status: 400 })
  }
  const reason = await explainTronHalt(message, params, 100, fetcher as typeof fetch)
  expect(body).toMatchObject({ dry: true, amount: '44294200', slippageTolerance: 100 })
  expect(reason).toContain('NEAR 1Click requires at least $100')
})
test('diagnostic timeout and successful dry quote both preserve the execution refusal', async () => {
  expect(await explainTronHalt(message, params, 100, (async () => {throw Error('timeout')}) as typeof fetch)).toBe(message)
  expect(await explainTronHalt(message, params, 100, (async () => Response.json({quote:{}})) as typeof fetch)).toBe(message)
})
