// Audit v9 V9-13: English that bypassed the catalog. Raw setError/JSX text is
// caught by scripts/check-i18n.ts; this covers text it cannot see: the firmware
// check screen's computed copy and the NFT errors the bun side throws.
import { describe, expect, test } from 'bun:test'
import en from '../src/mainview/i18n/locales/en/ui.json'
import pt from '../src/mainview/i18n/locales/pt/ui.json'
import { messageKey } from '../src/shared/message-key'
import { NFT_ERRORS } from '../src/shared/nfts'
import { parseNftId } from '../src/bun/nfts'

const translated = (text: string) => (en as Record<string, string>)[messageKey(text)] === text && !!(pt as Record<string, string>)[messageKey(text)]

describe('firmware check screen', () => {
  test('every verdict shows only translated text', () => {
    const run = Bun.spawnSync([process.execPath, new URL('./support/firmware-authenticity-i18n.tsx', import.meta.url).pathname], {
      cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
    })
    if (run.exitCode) throw new Error(run.stderr.toString() || run.stdout.toString())
    expect(JSON.parse(run.stdout.toString().trim().split('\n').at(-1)!)).toEqual({})
  }, 65000)
})

describe('NFT errors', () => {
  test('each error the backend throws is catalog text with a pt translation', () => {
    expect(Object.values(NFT_ERRORS).filter(text => !translated(text))).toEqual([])
    expect(translated('NFT scan failed ({{status}})')).toBe(true)
  })
  test('hand-entered ids fail with those errors', () => {
    const message = (fn: () => unknown) => { try { fn() } catch (e) { return (e as Error).message } }
    expect(message(() => parseNftId('solana:mainnet', 'nope'))).toBe(NFT_ERRORS.mint)
    expect(message(() => parseNftId('eip155:1', 'nope'))).toBe(NFT_ERRORS.evmId)
    expect(message(() => parseNftId('cosmos:cosmoshub-4', 'x'))).toBe(NFT_ERRORS.network)
  })
})
