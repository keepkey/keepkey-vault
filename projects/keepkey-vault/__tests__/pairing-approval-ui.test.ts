import { expect, test } from 'bun:test'
import { pairingOrigin, pairingOriginMismatch } from '../src/shared/pairing-origin'

test('pairing origin: extensions, sites, localhost, none', () => {
  expect(pairingOrigin('chrome-extension://iilbclbaojnjbeokklgbakballmfppnm/')).toEqual({ kind: 'extension', label: 'iilbclbaojnjbeokklgbakballmfppnm', extensionId: 'iilbclbaojnjbeokklgbakballmfppnm' })
  expect(pairingOrigin('https://swaps.pro/app')).toEqual({ kind: 'web', label: 'swaps.pro' })
  expect(pairingOrigin('http://localhost:3000')).toMatchObject({ kind: 'local' })
  expect(pairingOrigin('http://[::1]:3000')).toMatchObject({ kind: 'local' })
  expect(pairingOrigin('')).toEqual({ kind: 'none', label: '' })
})

test('pairing origin mismatch: the URL the app sends against the Origin Desktop saw', () => {
  const ext = 'chrome-extension://iilbclbaojnjbeokklgbakballmfppnm'
  expect(pairingOriginMismatch('https://swaps.pro/app', 'https://swaps.pro')).toBe(false)
  expect(pairingOriginMismatch(ext + '/', ext)).toBe(false)
  expect(pairingOriginMismatch('', 'https://swaps.pro')).toBe(false)
  expect(pairingOriginMismatch('https://swaps.pro', 'https://swaps-pro.example')).toBe(true)
  expect(pairingOriginMismatch('https://swaps.pro', 'http://swaps.pro')).toBe(true)
  expect(pairingOriginMismatch('https://swaps.pro', ext)).toBe(true)
  expect(pairingOriginMismatch(ext + '/', 'chrome-extension://otherextensionid')).toBe(true)
  expect(pairingOriginMismatch('https://swaps.pro', '')).toBe(true)
})

test('pairing dialog: website origin said plainly, only a press on Connect connects (no Enter/Space, no focus), Esc declines', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/pairing-approval-ui.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  const line = run.stdout.toString().split('\n').find(l => l.startsWith('PAIRING_RESULT '))
  if (!line) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(line.slice('PAIRING_RESULT '.length))).toEqual({
    extensionWarned: true, observedOriginShown: true, neverVault: true, glyphNotDisc: true, actionsPinned: true, fitsWindow: true, noOldCopy: true,
    keysNeverConnect: true, connectNotFocused: true, clickConnects: true, escDeclines: true, websiteSaidPlainly: true, claimedUrlOnlyInDetails: true, iconShown: true,
    mismatchWarned: true, extensionFromOrigin: true, urlClaimNotTrusted: true, localWarned: true, oauthMarked: true,
  })
}, 35000)
