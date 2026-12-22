import { expect, test } from 'bun:test'
import { handleSwapRoute } from '../src/bun/rest-swap'
import { blocksSwapUiCommand } from '../src/shared/swap-ui-control'
const json = (data: unknown, status = 200) => Response.json(data, { status })
for (const phase of ['approving', 'signing', 'broadcasting', 'submitted']) {
  for (const command of ['open', 'set', 'requote', 'advance']) {
    test(`${phase}: REST ${command} cannot change an active operation or receipt`, async () => {
      const sent: any[] = []
      const response = await handleSwapRoute(`/api/v2/swap/${command}`, 'POST',
        new Request(`http://localhost/api/v2/swap/${command}`, { method: 'POST', body: JSON.stringify({ amount: '0.003' }) }),
        { requireAuth: () => ({}) } as any, json, {
          getSwapUiState: () => ({ state: { phase }, updatedAt: 1 }), sendSwapCmd: (cmd: any) => sent.push(cmd),
        } as any)
      expect(response?.status).toBe(409)
      expect(sent).toEqual([])
      expect(blocksSwapUiCommand(phase, command)).toBe(true)
    })
  }
  if (phase === 'approving' || phase === 'signing') test(`${phase}: REST cannot hide or cancel a local prompt`, async () => {
    const sent: unknown[] = []
    const response = await handleSwapRoute('/api/v2/swap/close', 'POST',
      new Request('http://localhost/api/v2/swap/close', { method: 'POST' }), { requireAuth: () => ({}) } as any, json,
      { getSwapUiState: () => ({ state: { phase }, updatedAt: 1 }), sendSwapCmd: (cmd: unknown) => sent.push(cmd) } as any)
    expect(response?.status).toBe(409)
    expect(await response?.json()).toMatchObject({ error: expect.stringContaining('KeepKey Desktop') })
    expect(sent).toEqual([])
  })
  else test(`${phase}: closing remains available`, () => {
    expect(blocksSwapUiCommand(phase, 'close')).toBe(false)
  })
}
test('remote dialog controls stop at review even when a quote is ready', async () => {
  const sent: unknown[] = []
  const callbacks = { getSwapUiState: () => ({ state: { phase: 'review' }, updatedAt: 1 }), sendSwapCmd: (cmd: unknown) => sent.push(cmd) }
  for (const [command, status] of [['advance', 200], ['confirm', 403]] as const) {
    const path = `/api/v2/swap/${command}`
    const response = await handleSwapRoute(path, 'POST', new Request(`http://localhost${path}`, { method: 'POST' }),
      { requireAuth: () => ({}) } as any, json, callbacks as any)
    expect(response?.status).toBe(status)
  }
  expect(sent).toEqual([{ kind: 'advance' }])
})
test('input updates still work before review or signing', async () => {
  const sent: any[] = []
  const response = await handleSwapRoute('/api/v2/swap/set', 'POST',
    new Request('http://localhost/api/v2/swap/set', { method: 'POST', body: JSON.stringify({ amount: '0.003' }) }),
    { requireAuth: () => ({}) } as any, json, { getSwapUiState: () => ({ state: { phase: 'input' }, updatedAt: 1 }), sendSwapCmd: (cmd: any) => sent.push(cmd) } as any)
  expect(response?.status).toBe(200)
  expect(sent).toEqual([{ kind: 'set', amount: '0.003' }])
})
test('the busy response does not bypass authentication', async () => {
  await expect(handleSwapRoute('/api/v2/swap/set', 'POST', new Request('http://localhost/api/v2/swap/set'),
    { requireAuth: () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }) } } as any, json,
    { getSwapUiState: () => ({ state: { phase: 'signing' }, updatedAt: 1 }) } as any)).rejects.toMatchObject({ status: 401 })
})
