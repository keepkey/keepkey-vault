import { beforeAll, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { parseAccountPath } from '../src/shared/chain-accounts'

const OWN = "m/44'/931'/0'/0/0", ONE = "m/44'/931'/1'/0/0", TWO = "m/44'/931'/2'/0/0", ODD = "m/44'/931'/0'/0/7"
let result: any
beforeAll(async () => {
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./support/path-accounts-ui.tsx', import.meta.url))], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdout: 'pipe', stderr: 'pipe',
  })
  const timer = setTimeout(() => child.kill(), 55000)
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  clearTimeout(timer)
  const line = out.split('\n').find(text => text.startsWith('PATH_ACCOUNTS_RESULT '))
  if (code || !line) throw new Error(err || out)
  result = JSON.parse(line.slice('PATH_ACCOUNTS_RESULT '.length))
}, 60000)

test('every coin with one address per path has the account picker', () => {
  expect(result.coins).toEqual({ cosmos: true, thorchain: true, mayachain: true, osmosis: true, ripple: true, solana: true, tron: true, ton: true })
})

test('the page opens on account #0 with its own amount, and lists every account with its path and amount', () => {
  expect(result.own).toEqual({ picker: `#0Account #0${OWN}`, address: 'thor1own', balance: 'account' })
  expect(result.items).toEqual([`#0Account #02.0000 RUNE${OWN}`, `#1Account #130.0000 RUNE${ONE}`])
})

test('account #1 receives at its own address and sends from its own path and amount', () => {
  expect(result.one).toEqual({ address: 'thor1one', path: parseAccountPath(ONE), label: `#1Account #1${ONE}` })
  expect(result.sendOne).toEqual({ address: 'thor1one', balance: '30', path: parseAccountPath(ONE), request: 'added' })
  // Account #0 sends as it always did: no path in the request, and the tab stays open.
  expect(result.sendOwn).toEqual({ stillOnSend: true, address: 'thor1own', balance: '2', request: 'own' })
})

test('a new account is selected at once, with its address and no amount until it is read', () => {
  // The KeepKey is not asked again: for some paths it wants a button press each time.
  expect(result.added).toEqual({ asked: { chainId: 'thorchain' }, label: `#2Account #2${TWO}`, address: `saved ${TWO}`, balance: null, read: 1, derived: 0 })
})

test('a path typed on the receive tab becomes a saved account', () => {
  expect(result.custom).toEqual({ asked: ODD, label: `Custom path${ODD}`, path: parseAccountPath(ODD), addsAccount: true })
})

test('a refused account is said and changes nothing', () => {
  expect(result.refused).toEqual({ alert: 'Action cancelled', label: true })
})

test('removing asks first, never offers the own account and returns to it', () => {
  expect(result.removeAsks).toBe(0)
  expect(result.removed).toEqual({ asked: ODD, address: 'thor1own', ownHasRemove: false })
})

test('another wallet never shows the account selected before', () => {
  expect(result.otherWallet).toEqual({ address: 'thor1own', label: `#0Account #0${OWN}` })
})

test('without a KeepKey the saved accounts are shown and none can be added', () => {
  expect(result.watchOnly).toEqual({ items: 2, add: false, custom: false })
  expect(result.watchOnlyOne).toBe('thor1one')
})

test('a token opens the account that holds it', () => {
  expect(result.token).toBe('thor1one')
})

test('a swap pays from one account: address, path and amount belong together', () => {
  expect(result.swapChoices).toEqual(['Account #0 · 2.0000 RUNE', 'Account #1 · 30.0000 RUNE'])
  expect(result.swapOne).toMatchObject({ from: 'thor1one', path: parseAccountPath(ONE) })
  expect(result.swapOne.within).toBeGreaterThan(29)
  expect(result.swapOne.within).toBeLessThan(30)
  expect(result.swapOwn).toMatchObject({ from: 'thor1own', path: null, selected: OWN })
  expect(result.swapOwn.within).toBeLessThan(2)
})
