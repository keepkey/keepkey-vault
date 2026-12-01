import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { secretClipboard } from '../src/bun/secret-clipboard'

function board() {
  let value = ''
  return { clears: 0, get value() { return value }, set value(v) { value = v },
    write(text: string) { value = text }, read() { return value }, clear() { this.clears++; value = '' } }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('copied passwords leave the clipboard (Audit v9 V9-7)', () => {
  test('cleared after the timeout', async () => {
    const b = board(); const clip = secretClipboard(b, 20)
    clip.copy('hunter2')
    expect(b.value).toBe('hunter2')
    await sleep(40)
    expect(b.value).toBe('')
  })

  test('something the user copied since is left alone', async () => {
    const b = board(); const clip = secretClipboard(b, 20)
    clip.copy('hunter2'); b.value = 'their own text'
    await sleep(40); clip.clear()
    expect(b.value).toBe('their own text'); expect(b.clears).toBe(0)
  })

  test('clear() (lock, quit) removes it at once', () => {
    const b = board(); const clip = secretClipboard(b, 60_000)
    clip.copy('hunter2'); clip.clear()
    expect(b.value).toBe('')
  })

  test('a clipboard that does not take the text is an error', () => {
    const clip = secretClipboard({ write() {}, read: () => '', clear() {} })
    expect(() => clip.copy('hunter2')).toThrow('Clipboard unavailable')
  })

  test('Desktop copies through it and clears it on lock and quit', () => {
    const index = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
    const copy = index.slice(index.indexOf('passwordBankCopy:'), index.indexOf('passwordBankChange:'))
    expect(copy).toContain('passwordClipboard.copy(')
    expect(copy).not.toContain('Utils.clipboardWriteText')
    expect(index).toMatch(/passwordBankLock: async \(\) => \{ passwordBank\.lock\(\); passwordClipboard\.clear\(\);/)
    const quit = index.slice(index.indexOf('function cleanupAndQuit()'))
    expect(quit.slice(0, quit.indexOf('\n}\n'))).toContain('passwordClipboard.clear()')
  })
})
