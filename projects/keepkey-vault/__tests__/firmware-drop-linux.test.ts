import { expect, test } from 'bun:test'
import { dragMayCarryFiles, dropHasHiddenFiles, isDropCatcher, DROP_CATCHER_ATTR } from '../src/mainview/lib/file-drop'

function run(platform: string) {
  const r = Bun.spawnSync([process.execPath, import.meta.dir + '/support/firmware-drop-linux.tsx', platform], { timeout: 24000 })
  if (r.exitCode !== 0) throw new Error(r.stderr.toString() || r.stdout.toString())
}

test('Linux: a WebKitGTK file drag shows the overlay and the drop catcher routes the file', () => run('Linux x86_64'), 26000)
test('Windows: no drop catcher, URI-only drags are not file drags', () => run('Win32'), 26000)

test('dragMayCarryFiles accepts a URI list only on Linux', () => {
  expect(dragMayCarryFiles(['Files'], false)).toBe(true)
  expect(dragMayCarryFiles(['text/uri-list', 'text/html'], true)).toBe(true)
  expect(dragMayCarryFiles(['text/uri-list', 'text/html'], false)).toBe(false)
  expect(dragMayCarryFiles(['text/plain'], true)).toBe(false)
  expect(dragMayCarryFiles(undefined, true)).toBe(false)
})

test('isDropCatcher matches only the marked input', () => {
  expect(isDropCatcher(null)).toBe(false)
  expect(isDropCatcher({ hasAttribute: (a: string) => a === DROP_CATCHER_ATTR } as any)).toBe(true)
  expect(isDropCatcher({ hasAttribute: () => false } as any)).toBe(false)
  expect(isDropCatcher({} as any)).toBe(false)
})

test('dropHasHiddenFiles: only an empty URI list is a hidden file drop', () => {
  const dt = (d: Record<string, string>) => ({ types: Object.keys(d), getData: (t: string) => d[t] ?? '' }) as any
  expect(dropHasHiddenFiles(dt({ 'text/uri-list': '', 'text/html': '<a></a>' }))).toBe(true)
  expect(dropHasHiddenFiles(dt({ 'text/uri-list': 'https://example.invalid/\r\n' }))).toBe(false)
  expect(dropHasHiddenFiles(dt({ 'text/plain': 'hello' }))).toBe(false)
  expect(dropHasHiddenFiles(null)).toBe(false)
})
